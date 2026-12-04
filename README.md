# erp-code-tracking

A Claude Code pane beside the chat for a team that builds several changes to one repository at once. It only shows; you type nothing into it.

- **In flight**: the open issues with one label (default `in flight`), one issue per change being built, with who has it.
- **Open pull requests**, each with its automatic check result (passed, failed, running) and whether it conflicts with the live branch.
- **Worktrees with work not yet merged** in your local clone.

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
| In flight label | the label on the open issues that list changes being built (default `in flight`) |
| Branch that goes live | the branch changes merge into |
| Local checkout folder | a local clone of that repository (blank = the session's own folder) |

Change them later with `/config`.
