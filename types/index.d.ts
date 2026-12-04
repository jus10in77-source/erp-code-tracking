export type InFlight = { number: number; title: string; who: string; url: string; updatedAt: string }
export type OpenPr = { number: number; title: string; branch: string; conflicts: boolean; check: string; url: string }
export type Worktree = { folder: string; path: string; branch: string; lastCommit: string; ahead: number; behind: number; pr: string }
export type Snapshot = {
  at: number
  liveTip: string
  inFlight: InFlight[]
  prs: OpenPr[]
  worktrees: Worktree[]
  finishedCount: number
  problems: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'erp-code-tracking': { snapshot: Shaped<Snapshot | null>; busy: Shaped<boolean>; open: Shaped<string> }
  }
}
