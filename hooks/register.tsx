import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { InFlight, OpenPr, Snapshot, Worktree } from '../types'

const PANE = 'erp-code-tracking'
const TITLE = 'Code tracking'
const GIT = '/usr/bin/git'
const GH_PATHS = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', 'gh']
const EVERY_MS = 2 * 60_000
const RECENT_DAYS = 14

const snapshot = atom({ plugin: 'erp-code-tracking', key: 'snapshot' } as const, null, { shape: 'snapshot-3' })
// The row the person opened (one at a time).
const open = atom({ plugin: 'erp-code-tracking', key: 'open' } as const, '')
const busy = atom({ plugin: 'erp-code-tracking', key: 'busy' } as const, false)

// What the person set for this mod (the install asks; /config changes it).
export type Config = { repo: string; label: string; branch: string; checkout: string }
let cfg: Config = { repo: '', label: 'in flight', branch: 'main', checkout: '' }
let sessionFolder = ''

export function readConfig(options: Readonly<Record<string, unknown>>): Config {
  const str = (k: string, d: string) => (typeof options[k] === 'string' ? String(options[k]).trim() || d : d)
  return { repo: str('repository', ''), label: str('label', 'in flight'), branch: str('branch', 'main'), checkout: str('checkout', '') }
}

type Run = (argv: readonly string[], init?: { cwd?: string; timeoutMs?: number }) =>
  Promise<{ exitCode: number; stdout: string; stderr: string }>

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

// The automatic check's result on a pull request, from GitHub's rollup of its checks.
export function checkState(rollup: readonly { conclusion?: string | null; status?: string | null }[] | undefined): string {
  if (!rollup || rollup.length === 0) return 'no check'
  if (rollup.some(c => typeof c.status === 'string' && c.status !== 'COMPLETED')) return 'check running'
  if (rollup.every(c => c.conclusion === 'SUCCESS' || c.conclusion === 'SKIPPED' || c.conclusion === 'NEUTRAL')) return 'check passed'
  return 'check failed'
}

export async function collect(run: Run, now: number, c: Config, sessionDir: string): Promise<Snapshot> {
  const problems: string[] = []
  const checkout = c.checkout || sessionDir
  const live = `origin/${c.branch}`
  const git = (args: string[], cwd = checkout) => run([GIT, ...args], { cwd, timeoutMs: 60_000 })

  await git(['fetch', '-q', 'origin']).catch(() => problems.push('could not fetch from GitHub; local view shown'))
  const tip = await git(['rev-parse', '--short', live]).catch(() => null)
  const liveTip = tip?.stdout.trim() ?? '?'

  if (c.repo === '') {
    problems.push('Set the GitHub repository in this mod\'s settings (/config, or reinstall).')
    return { at: now, liveTip, inFlight: [], prs: [], worktrees: [], finishedCount: 0, problems }
  }

  let inFlight: InFlight[] = []
  const issues = await gh(run, ['issue', 'list', '--repo', c.repo, '--label', c.label, '--state', 'open', '--limit', '100', '--json', 'number,title,assignees,author,url,updatedAt'])
  if (issues.ok) {
    try {
      inFlight = (JSON.parse(issues.out || '[]') as { number: number; title: string; assignees?: { login: string }[]; author?: { login: string }; url: string; updatedAt: string }[])
        .map(i => ({ number: i.number, title: i.title, who: (i.assignees ?? []).map(a => a.login).join(', ') || (i.author?.login ?? ''), url: i.url, updatedAt: i.updatedAt }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    } catch { problems.push('In flight: could not be read') }
  } else problems.push(`In flight: ${issues.out.trim().slice(0, 120)}`)

  let prs: OpenPr[] = []
  const prsByBranch = new Map<string, string>()
  const openPrs = await gh(run, ['pr', 'list', '--repo', c.repo, '--state', 'open', '--limit', '50', '--json', 'number,title,headRefName,mergeable,url,statusCheckRollup'])
  if (openPrs.ok) {
    try {
      prs = (JSON.parse(openPrs.out || '[]') as { number: number; title: string; headRefName: string; mergeable: string; url: string; statusCheckRollup?: { conclusion?: string | null; status?: string | null }[] }[])
        .map(p => ({ number: p.number, title: p.title, branch: p.headRefName, conflicts: p.mergeable === 'CONFLICTING', check: checkState(p.statusCheckRollup), url: p.url }))
        .sort((a, b) => b.number - a.number)
      for (const p of prs) prsByBranch.set(p.branch, `#${p.number} open`)
    } catch { problems.push('Pull requests: could not be read') }
  } else problems.push(`Pull requests: ${openPrs.out.trim().slice(0, 120)}`)
  const merged = await gh(run, ['pr', 'list', '--repo', c.repo, '--state', 'merged', '--limit', '200', '--json', 'number,headRefName'])
  if (merged.ok) {
    try {
      for (const p of JSON.parse(merged.out || '[]') as { number: number; headRefName: string }[]) {
        if (!prsByBranch.has(p.headRefName)) prsByBranch.set(p.headRefName, `#${p.number} merged`)
      }
    } catch { /* the open list still stands */ }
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
    const notLive = branch !== 'HEAD' && !pr.endsWith('merged') && (ahead ?? 0) > 0 && recent
    if (notLive) worktrees.push({ folder: folder.split('/').pop() ?? folder, path: folder, branch, lastCommit, ahead: ahead ?? 0, behind: behind ?? 0, pr })
    else finishedCount += 1
  }
  worktrees.sort((a, b) => b.lastCommit.localeCompare(a.lastCommit))

  return { at: now, liveTip, inFlight, prs, worktrees, finishedCount, problems }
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

async function toggle($: EngineInterface, key: string): Promise<void> {
  await update($, open, now => (now === key ? '' : key))
}

export const register: Register = (on, options) => {
  cfg = readConfig(options)
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    sessionFolder = e.cwd ?? ''
    await $.command.register({ name: 'erp-tracking', description: 'Show code tracking (changes in flight, pull requests, worktrees) in a pane' })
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
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const snap = await read($, snapshot)
    const isBusy = await read($, busy)
    const opened = await read($, open)
    const now = await $.clock.now()

    if (snap === null) return <Text dimColor>{isBusy ? 'Reading GitHub and the worktrees…' : 'Nothing read yet.'}</Text>
    const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s)
    const checkColor = (c: string) => (c === 'check passed' ? 'success' : c === 'check failed' ? 'error' : undefined)

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text dimColor>{cfg.branch} at {snap.liveTip} · read {ago(snap.at, now)}</Text>
          <Button key="refresh" label={isBusy ? 'Reading…' : 'Refresh'} onPress={() => { void refresh($) }} />
        </Box>

        <Box flexDirection="column">
          <Text bold>In flight ({snap.inFlight.length})</Text>
          {snap.inFlight.length === 0 && <Text dimColor>No open "{cfg.label}" issues.</Text>}
          {snap.inFlight.map(i => (
            <Box key={`if-${i.number}`} flexDirection="column" marginTop={1}>
              <Link href={i.url} label={`#${i.number} ${short(i.title, 80)}`} />
              <Text dimColor>{i.who} · updated {ago(i.updatedAt, now)}</Text>
            </Box>
          ))}
        </Box>

        <Box flexDirection="column">
          <Text bold>Open pull requests ({snap.prs.length})</Text>
          {snap.prs.map(p => {
            const key = `pr-${p.number}`
            const isOpen = opened === key
            return (
              <Box key={key} flexDirection="column">
                <Button key={`btn-${key}`} label={`${isOpen ? '▾' : '▸'} #${p.number} ${short(p.title, 70)}`} onPress={() => { void toggle($, key) }} />
                <Text color={checkColor(p.check)}>{p.check}{p.conflicts ? ' · conflicts with the live branch' : ''}</Text>
                {isOpen && (
                  <Box flexDirection="column" paddingX={1}>
                    <Text dimColor>Branch: {p.branch}</Text>
                    <Link href={p.url} label="Open on GitHub" />
                  </Box>
                )}
              </Box>
            )
          })}
        </Box>

        <Box flexDirection="column">
          <Text bold>Worktrees with work not yet merged ({snap.worktrees.length})</Text>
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

        {snap.problems.map(p => <Text color="warning">{p}</Text>)}
      </Box>
    )
  })
}
