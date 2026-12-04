import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { InFlight, Note, OpenPr, Snapshot, Worktree } from '../types'

const PANE = 'erp-code-tracking'
const TITLE = 'Code tracking'
const GIT = '/usr/bin/git'
const GH_PATHS = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', 'gh']
const EVERY_MS = 2 * 60_000
const RECENT_DAYS = 14

const snapshot = atom({ plugin: 'erp-code-tracking', key: 'snapshot' } as const, null, { shape: 'snapshot-2' })
// The row the person opened (one at a time), and the last line the pane said back after a press.
const open = atom({ plugin: 'erp-code-tracking', key: 'open' } as const, '')
const said = atom({ plugin: 'erp-code-tracking', key: 'said' } as const, '')
const busy = atom({ plugin: 'erp-code-tracking', key: 'busy' } as const, false)

// What the person set for this mod (the install asks; /config changes it).
export type Config = { repo: string; page: number; branch: string; checkout: string }
let cfg: Config = { repo: '', page: 0, branch: 'main', checkout: '' }
let sessionFolder = ''

export function readConfig(options: Readonly<Record<string, unknown>>): Config {
  const str = (k: string, d: string) => (typeof options[k] === 'string' ? String(options[k]).trim() : d)
  const page = Number(options.page ?? 0)
  return { repo: str('repository', ''), page: Number.isFinite(page) ? page : 0, branch: str('branch', 'main') || 'main', checkout: str('checkout', '') }
}

type Run = (argv: readonly string[], init?: { cwd?: string; timeoutMs?: number }) =>
  Promise<{ exitCode: number; stdout: string; stderr: string }>

// The rows of the "### In flight" table on the pinned page.
export function parseInFlight(body: string): InFlight[] {
  const start = body.indexOf('### In flight')
  if (start < 0) return []
  const rows: InFlight[] = []
  for (const line of body.slice(start).split('\n')) {
    const t = line.trim()
    if (!t.startsWith('|') || t.startsWith('|---') || t.startsWith('| Change |')) {
      if (rows.length > 0 && !t.startsWith('|')) break
      continue
    }
    const c = t.slice(1, -1).split('|').map(s => s.trim().replaceAll('**', '').replaceAll('`', ''))
    if (c.length < 7) continue
    rows.push({ change: c[0] ?? '', who: c[1] ?? '', branch: c[2] ?? '', reaches: c[3] ?? '', record: c[4] ?? '', review: c[5] ?? '', state: c[6] ?? '' })
  }
  return rows
}

async function gh(run: Run, args: string[]): Promise<{ ok: boolean; out: string }> {
  for (const bin of GH_PATHS) {
    try {
      const r = await run([bin, ...args], { timeoutMs: 30_000 })
      return { ok: r.exitCode === 0, out: r.exitCode === 0 ? r.stdout : r.stderr }
    } catch {
      // not at this path: try the next
    }
  }
  return { ok: false, out: 'the GitHub command line (gh) was not found' }
}

export async function collect(run: Run, now: number, c: Config, sessionDir: string): Promise<Snapshot> {
  const problems: string[] = []
  const REPO = c.repo
  const PAGE = c.page
  const MAIN_CHECKOUT = c.checkout || sessionDir
  const live = `origin/${c.branch}`
  const git = (args: string[], cwd = MAIN_CHECKOUT) => run([GIT, ...args], { cwd, timeoutMs: 60_000 })

  await git(['fetch', '-q', 'origin']).catch(() => problems.push('could not fetch from GitHub; local view shown'))
  const tip = await git(['rev-parse', '--short', live]).catch(() => null)
  const liveTip = tip?.stdout.trim() ?? '?'

  let inFlight: InFlight[] = []
  if (REPO === '') {
    problems.push('Set the GitHub repository in this mod\'s settings (/config, or reinstall).')
    return { at: now, liveTip, inFlight, prs: [], worktrees: [], finishedCount: 0, notes: [], problems }
  }
  const page = PAGE <= 0 ? { ok: false, out: 'no page number set in this mod\'s settings' } : await gh(run, ['issue', 'view', String(PAGE), '--repo', REPO, '--json', 'body', '--jq', '.body'])
  if (page.ok) inFlight = parseInFlight(page.out)
  else problems.push(`In flight page: ${page.out.trim().slice(0, 120)}`)

  let prs: OpenPr[] = []
  const prsByBranch = new Map<string, string>()
  const open = await gh(run, ['pr', 'list', '--repo', REPO, '--state', 'open', '--limit', '50', '--json', 'number,title,headRefName,mergeable,url'])
  if (open.ok) {
    prs = (JSON.parse(open.out) as { number: number; title: string; headRefName: string; mergeable: string; url: string }[])
      .map(p => ({ number: p.number, title: p.title, branch: p.headRefName, conflicts: p.mergeable === 'CONFLICTING', url: p.url }))
      .sort((a, b) => b.number - a.number)
    for (const p of prs) prsByBranch.set(p.branch, `#${p.number} open`)
  } else problems.push(`Pull requests: ${open.out.trim().slice(0, 120)}`)
  const merged = await gh(run, ['pr', 'list', '--repo', REPO, '--state', 'merged', '--limit', '200', '--json', 'number,headRefName'])
  if (merged.ok) for (const p of JSON.parse(merged.out) as { number: number; headRefName: string }[]) {
    if (!prsByBranch.has(p.headRefName)) prsByBranch.set(p.headRefName, `#${p.number} merged`)
  }

  const worktrees: Worktree[] = []
  let finishedCount = 0
  const list = await git(['worktree', 'list', '--porcelain']).catch(() => null)
  const folders = (list?.stdout ?? '').split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9))
  // The first entry is always the repository's main checkout: it holds no change of its own.
  for (const folder of folders.slice(1)) {
    const head = await git(['rev-parse', '--abbrev-ref', 'HEAD'], folder).catch(() => null)
    const branch = head?.stdout.trim() ?? '?'
    const pr = prsByBranch.get(branch) ?? ''
    const last = await git(['log', '-1', '--format=%cI'], folder).catch(() => null)
    const lastCommit = last?.stdout.trim() ?? ''
    const counts = await git(['rev-list', '--left-right', '--count', `HEAD...${live}`], folder).catch(() => null)
    const [ahead, behind] = (counts?.stdout.trim().split(/\s+/) ?? ['0', '0']).map(Number)
    const recent = lastCommit !== '' && now - Date.parse(lastCommit) < RECENT_DAYS * 86_400_000
    const notLive = branch !== 'HEAD' && !pr.endsWith('merged') && ahead > 0 && recent
    if (notLive) worktrees.push({ folder: folder.split('/').pop() ?? folder, path: folder, branch, lastCommit, ahead: ahead ?? 0, behind: behind ?? 0, pr })
    else finishedCount += 1
  }
  worktrees.sort((a, b) => b.lastCommit.localeCompare(a.lastCommit))

  let notes: Note[] = []
  const talk = PAGE <= 0 ? { ok: true, out: '[]' } : await gh(run, ['api', `repos/${REPO}/issues/${PAGE}/comments?per_page=100`, '--jq', '[.[] | {author: .user.login, at: .created_at, text: .body, url: .html_url}]'])
  if (talk.ok) { try { notes = (JSON.parse(talk.out || '[]') as Note[]).slice(-6).reverse() } catch { problems.push('Notes: could not be read') } }
  else problems.push(`Notes: ${talk.out.trim().slice(0, 120)}`)

  return { at: now, liveTip, inFlight, prs, worktrees, finishedCount, notes, problems }
}

function ago(iso: string | number, now: number): string {
  const t = typeof iso === 'number' ? iso : Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const m = Math.round((now - t) / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

// One read at a time: a second ask while a read runs waits for that read.
let reading: Promise<void> | null = null

async function readAll($: EngineInterface): Promise<void> {
  await update($, busy, () => true)
  try {
    const now = await $.clock.now()
    const snap = await collect((argv, init) => $.process.run(argv, init), now, cfg, sessionFolder)
    await update($, snapshot, () => snap)
  } catch (err) {
    $.ui.log(`erp-code-tracking: ${String(err)}`, { to: 'debug' })
  } finally {
    await update($, busy, () => false)
  }
}

async function refresh($: EngineInterface): Promise<void> {
  if (reading === null) reading = readAll($).finally(() => { reading = null })
  await reading
}

// What the box under "Start a change" puts in the chat: the person's words and the rules, ready to send.
export function changePrompt(words: string): string {
  return [
    `New change: ${words.trim()}`,
    '',
    `Follow the rules for several changes at once: read the pinned page "In flight now" (https://github.com/${cfg.repo}/issues/${cfg.page}),`,
    'work out from the code what this change reaches (screens, records, shared spots, whether it needs a records migration),',
    'and tell me in plain words: started, waiting behind which change and why, or one change with another. Claim the line before the first edit.',
  ].join('\n')
}

async function postNote($: EngineInterface, words: string): Promise<void> {
  const text = words.trim()
  if (text === '') return
  const r = await gh((argv, init) => $.process.run(argv, init), ['issue', 'comment', String(cfg.page), '--repo', cfg.repo, '--body', text])
  await update($, said, () => (r.ok ? 'Note posted on the In flight page.' : `The note was not posted: ${r.out.trim().slice(0, 120)}`))
  if (r.ok) void refresh($)
}

async function toggle($: EngineInterface, key: string): Promise<void> {
  await update($, open, now => (now === key ? '' : key))
}

export const register: Register = (on, options) => {
  cfg = readConfig(options)
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    sessionFolder = e.cwd ?? ''
    await $.command.register({ name: 'erp-tracking', description: 'Show code tracking (in-flight changes, pull requests, worktrees) in a pane' })
    void $.ui.open({ id: PANE, title: TITLE })
    void refresh($)
    $.clock.every(EVERY_MS, () => refresh($))
    return started
  })

  on('command.run', { command: 'erp-tracking' }, async $ => {
    await $.ui.open({ id: PANE, title: TITLE })
    await refresh($)
    return { text: 'Code tracking pane opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link, Input } = $.ui.resolve(e)
    const snap = await read($, snapshot)
    const isBusy = await read($, busy)
    const opened = await read($, open)
    const lastSaid = await read($, said)
    const now = await $.clock.now()

    if (snap === null) return <Text dimColor>{isBusy ? 'Reading GitHub and the worktrees…' : 'Nothing read yet.'}</Text>
    const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text dimColor>Live branch at {snap.liveTip} · read {ago(snap.at, now)}</Text>
          <Button key="refresh" label={isBusy ? 'Reading…' : 'Refresh'} onPress={() => { void refresh($) }} />
        </Box>

        <Box flexDirection="column">
          <Text bold>Start a change</Text>
          <Input
            key="new-change"
            placeholder="What should change, in plain words"
            submitLabel="put in chat"
            rows={2}
            onSubmit={value => {
              if (value.trim() === '') return
              void $.prompt.fill({ text: changePrompt(value) })
              void update($, said, () => 'The request is in the chat box: read it, then press Enter to send.')
            }}
          />
        </Box>

        <Box flexDirection="column">
          <Text bold>In flight ({snap.inFlight.length})</Text>
          {snap.inFlight.length === 0 && <Text dimColor>Nothing claimed.</Text>}
          {snap.inFlight.map(r => {
            const key = `if-${r.change.slice(0, 40)}`
            const isOpen = opened === key
            return (
              <Box key={key} flexDirection="column" marginTop={1}>
                <Button key={`btn-${key}`} label={`${isOpen ? '▾' : '▸'} ${short(r.change, 80)}`} onPress={() => { void toggle($, key) }} />
                <Text dimColor>{r.who}{r.record && r.record !== 'none' ? ` · record no. ${r.record}` : ''} · {short(r.state, 90)}</Text>
                {isOpen && (
                  <Box flexDirection="column" paddingX={1}>
                    <Text>{r.change}</Text>
                    <Text dimColor>Branch: {r.branch}</Text>
                    <Text dimColor>Reaches: {r.reaches}</Text>
                    <Text dimColor>Review no.: {r.review || '—'}</Text>
                    <Text dimColor>State: {r.state}</Text>
                    <Button key={`ask-${key}`} label="Ask Claude where this stands" onPress={() => { void $.prompt.fill({ text: `Where does this change stand, and what is waiting on me? "${r.change}" (branch ${r.branch}, on the In flight page).` }) }} />
                  </Box>
                )}
              </Box>
            )
          })}
          {cfg.page > 0 && <Link href={`https://github.com/${cfg.repo}/issues/${cfg.page}`} label="Open the In flight page" />}
        </Box>

        <Box flexDirection="column">
          <Text bold>Open pull requests ({snap.prs.length})</Text>
          {snap.prs.map(p => (
            <Box key={`pr-${p.number}`} flexDirection="row" gap={1}>
              <Link href={p.url} label={`#${p.number}`} />
              <Text color={p.conflicts ? 'error' : undefined}>{p.conflicts ? 'conflicts · ' : ''}{short(p.title, 60)}</Text>
              <Button key={`ask-pr-${p.number}`} label="Ask" onPress={() => { void $.prompt.fill({ text: `What does pull request #${p.number} ("${p.title}") need before it can merge?` }) }} />
            </Box>
          ))}
        </Box>

        <Box flexDirection="column">
          <Text bold>Worktrees with work not yet live ({snap.worktrees.length})</Text>
          {snap.worktrees.map(w => (
            <Box key={`wt-${w.folder}`} flexDirection="column">
              <Box flexDirection="row" justifyContent="space-between">
                <Text>{w.branch}{w.pr ? ` (${w.pr})` : ''}</Text>
                <Button key={`show-${w.folder}`} label="Show folder" onPress={() => { void $.process.run(['/usr/bin/open', w.path]) }} />
              </Box>
              <Text dimColor>{w.folder} · {w.ahead} ahead, {w.behind} behind {cfg.branch} · last commit {ago(w.lastCommit, now)}</Text>
            </Box>
          ))}
          <Text dimColor>{snap.finishedCount} other worktrees hold finished or old work.</Text>
        </Box>

        <Box flexDirection="column">
          <Text bold>Notes between sessions</Text>
          {snap.notes.length === 0 && <Text dimColor>No notes yet on the In flight page.</Text>}
          {snap.notes.map(n => (
            <Box key={`note-${n.url}`} flexDirection="column" marginTop={1}>
              <Box flexDirection="row" gap={1}>
                <Text bold>{n.author}</Text>
                <Link href={n.url} label={ago(n.at, now)} />
              </Box>
              <Text>{short(n.text.replace(/\s+/g, ' '), 200)}</Text>
            </Box>
          ))}
          <Input key="new-note" placeholder="Write a note for the other side (posted on GitHub under your account)" submitLabel="post" onSubmit={value => { void postNote($, value) }} />
        </Box>

        {lastSaid !== '' && <Text color="success">{lastSaid}</Text>}
        {snap.problems.map(p => <Text color="warning">{p}</Text>)}
      </Box>
    )
  })
}
