export type InFlight = { change: string; who: string; branch: string; reaches: string; record: string; review: string; state: string }
export type OpenPr = { number: number; title: string; branch: string; conflicts: boolean; url: string }
export type Worktree = { folder: string; path: string; branch: string; lastCommit: string; ahead: number; behind: number; pr: string }
export type Note = { author: string; at: string; text: string; url: string }
export type Snapshot = {
  at: number
  liveTip: string
  inFlight: InFlight[]
  prs: OpenPr[]
  worktrees: Worktree[]
  finishedCount: number
  notes: Note[]
  problems: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'erp-code-tracking': { snapshot: Shaped<Snapshot | null>; busy: Shaped<boolean>; open: Shaped<string>; said: Shaped<string> }
  }
}
