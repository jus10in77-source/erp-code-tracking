import { expect, test } from 'claude-code/testing'

import { collect, readConfig } from '../hooks/register'

const PANE = {
  plugin: 'erp-code-tracking',
  component: 'Pane',
  requestId: 'erp-code-tracking',
  props: { title: 'Code tracking', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const PAGE_BODY = [
  'intro',
  '### In flight',
  '',
  '| Change | Who | Branch | Reaches | Record no. | Review no. | State |',
  '|---|---|---|---|---|---|---|',
  '| 12: Faster search | Claude session "X" | `faster-search` | Search | **66** | 12 | waits for the merge |',
  '',
  'Open but idle, no claim: pull requests 11, 18, 20.',
].join('\n')

const NOW = Date.parse('2026-12-04T19:00:00Z')

function answer(argv: readonly string[], cwd: string | undefined): string {
  const a = argv.join(' ')
  if (a.includes('issue view')) return PAGE_BODY
  if (a.includes('/comments')) return JSON.stringify([{ author: 'teammate', at: '2026-12-04T18:30:00Z', text: 'Claim request: invoice screen tidy-up', url: 'https://github.com/acme/app/issues/7#c1' }])
  if (a.includes('--state open')) return JSON.stringify([{ number: 22, title: 'Login page', headRefName: 'login-page', mergeable: 'CONFLICTING', url: 'https://github.com/acme/app/pull/22' }])
  if (a.includes('--state merged')) return JSON.stringify([{ number: 21, headRefName: 'old-export' }])
  if (a.includes('rev-parse --short')) return '09e63694\n'
  if (a.includes('worktree list')) return 'worktree /p/app\n\nworktree /p/app-search\n\nworktree /p/app-export\n'
  if (a.includes('--abbrev-ref')) return cwd?.endsWith('search') ? 'faster-search\n' : 'old-export\n'
  if (a.includes('log -1')) return '2026-12-04T18:00:00Z\n'
  if (a.includes('--left-right')) return '9\t1\n'
  return ''
}

const OPTIONS = { repository: 'acme/app', page: 7, branch: 'live', checkout: '/p/app' }

test('a read with settings finds the in-flight line, the conflicting pull request and only the unfinished worktree', async () => {
  const run = async (argv: readonly string[], init?: { cwd?: string }) => ({ exitCode: 0, stdout: answer(argv, init?.cwd), stderr: '' })
  const snap = await collect(run, NOW, readConfig(OPTIONS), '/')
  expect(snap.problems).toEqual([])
  expect(snap.liveTip).toBe('09e63694')
  expect(snap.inFlight[0]?.change).toBe('12: Faster search')
  expect(snap.inFlight[0]?.record).toBe('66')
  expect(snap.prs[0]?.conflicts).toBe(true)
  expect(snap.notes[0]?.text).toContain('invoice screen')
  expect(snap.worktrees.map(w => w.branch)).toEqual(['faster-search'])
  expect(snap.finishedCount).toBe(1)
})

test('settings are read with defaults', () => {
  expect(readConfig({})).toEqual({ repo: '', page: 0, branch: 'main', checkout: '' })
  expect(readConfig({ repository: ' acme/app ', page: 7, branch: '', checkout: '/p' })).toEqual({ repo: 'acme/app', page: 7, branch: 'main', checkout: '/p' })
})

test('with no repository set, the pane says what to set', async ($, on) => {
  on('command.register', () => ({ value: { command: 'erp-tracking' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ deny: 'no timers in the test' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.log', () => ({ value: undefined }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.command.run({ command: 'erp-tracking' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Set the GitHub repository/ })).toBeTruthy()
  await ui.unmount()
})
