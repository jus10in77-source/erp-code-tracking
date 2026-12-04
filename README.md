# erp-code-tracking

A Claude Code pane beside the chat for a team that builds several changes to one repository at once:

- **In flight**: the lines of a pinned GitHub issue that lists every change being built (who, branch, what it reaches, numbers, state). Click a line for details or to ask Claude where it stands.
- **Start a change**: type what should change in plain words; the pane puts a ready request in the chat box that tells Claude to read the In flight issue and claim a line before the first edit.
- **Open pull requests**, with the ones that conflict marked.
- **Worktrees with work not yet merged** in your local clone.
- **Notes between sessions**: the comments on the In flight issue, and a box to post one (under your own GitHub account).

It reads GitHub with the `gh` command line (signed in) and your clone with `git`, every 2 minutes and on Refresh. `/erp-tracking` reopens the pane.

## Install

At the prompt of a terminal session:

```
/plugin install erp-code-tracking --marketplace jus10in77-source/erp-code-tracking
```

Answer `y` to add the marketplace, then choose a scope (user is first). The install then asks for the settings below.

From a shell:

```
claude plugin install erp-code-tracking --marketplace jus10in77-source/erp-code-tracking
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `jus10in77-source/erp-code-tracking`, then Add plugin.

## Settings

| Setting | What to put |
|---|---|
| GitHub repository | `owner/name` of the repository being changed |
| In flight issue number | the pinned issue that lists the changes in flight |
| Branch that goes live | the branch changes merge into |
| Local checkout folder | a local clone of that repository (blank = the session's own folder) |

Change them later with `/config`.
