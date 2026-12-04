import { expect, test } from 'claude-code/testing'

import { checkState, collect, readConfig } from '../hooks/register'

const PANE = {
  plugin: 'erp-code-tracking',
  component: 'Pane',
  requestId: 'erp-code-tracking',
  props: { title: 'Code tracking', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

const NOW = Date.parse('2026-12-04T19:00:00Z')

function answer(argv: readonly string[], cwd: string | undefined): string {
  const a = argv.join(' ')
  if (a.includes('issue list')) return JSON.stringify([{ number: 31, title: 'Faster search', assignees: [{ login: 'teammate' }], url: 'https://github.com/acme/app/issues/31', updatedAt: '2026-12-04T18:30:00Z' }])
  if (a.includes('--state open')) return JSON.stringify([{ number: 22, title: 'Login page', headRefName: 'login-page', mergeable: 'CONFLICTING', url: 'https://github.com/acme/app/pull/22', statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] }])
  if (a.includes('--state merged')) return JSON.stringify([{ number: 21, headRefName: 'old-export' }])
  if (a.includes('rev-parse --short')) return '09e63694\n'
  if (a.includes('worktree list')) return 'worktree /p/app\n\nworktree /p/app-search\n\nworktree /p/app-export\n'
  if (a.includes('--abbrev-ref')) return cwd?.endsWith('search') ? 'faster-search\n' : 'old-export\n'
  if (a.includes('log -1')) return '2026-12-04T18:00:00Z\n'
  if (a.includes('--left-right')) return '9\t1\n'
  return ''
}

const OPTIONS = { repository: 'acme/app', label: 'in flight', branch: 'live', checkout: '/p/app' }

test('a read finds the in-flight issue, the failing pull request and only the unfinished worktree', async () => {
  const run = async (argv: readonly string[], init?: { cwd?: string }) => ({ exitCode: 0, stdout: answer(argv, init?.cwd), stderr: '' })
  const snap = await collect(run, NOW, readConfig(OPTIONS), '/')
  expect(snap.problems).toEqual([])
  expect(snap.liveTip).toBe('09e63694')
  expect(snap.inFlight[0]).toMatchObject({ number: 31, title: 'Faster search', who: 'teammate' })
  expect(snap.prs[0]).toMatchObject({ number: 22, conflicts: true, check: 'check failed' })
  expect(snap.worktrees.map(w => w.branch)).toEqual(['faster-search'])
  expect(snap.finishedCount).toBe(1)
})

test('the check result reads GitHub rollups', () => {
  expect(checkState(undefined)).toBe('no check')
  expect(checkState([{ status: 'IN_PROGRESS', conclusion: null }])).toBe('check running')
  expect(checkState([{ status: 'COMPLETED', conclusion: 'SUCCESS' }])).toBe('check passed')
  expect(checkState([{ status: 'COMPLETED', conclusion: 'FAILURE' }])).toBe('check failed')
})

test('settings are read with defaults', () => {
  expect(readConfig({})).toEqual({ repo: '', label: 'in flight', branch: 'main', checkout: '' })
  expect(readConfig({ repository: ' acme/app ', label: '', branch: '', checkout: '/p' })).toEqual({ repo: 'acme/app', label: 'in flight', branch: 'main', checkout: '/p' })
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
