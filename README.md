# Commit Bot

Generate Conventional Commit messages in VS Code using Codex, Claude, or a custom CLI.

## Generate a commit message

Open a Git repository in a trusted workspace and run **Commit Bot: Generate Commit Message with Commit Bot** from the Command Palette. If several repositories are open, choose the one you want. Review the generated subject in the commit message box, edit it if needed, then commit when ready.

| Repository state | What Commit Bot summarizes |
| --- | --- |
| Any changes are staged | Only the staged diff. For a partially staged file, this includes only the staged hunks. |
| Nothing is staged | Unstaged changes to tracked files and new, untracked files that Git’s ignore rules allow. This also works when every change is a new file. |
| No eligible changes | Commit Bot logs the reason and skips the CLI call. |

For example, if you stage a bug fix and leave a new `notes.md` untracked, the subject describes the fix. If you unstage the fix, both changes are eligible. The CLI receives a short file overview and excerpts from the selected files. Source changes take priority over build artifacts. Lockfile excerpts are included for lockfile-only changes or when a dependency manifest also changes.

Commit Bot pauses generation when Git reports unresolved conflicts. Resolve them and stage the resolved files, then generate again.

New UTF-8 files share a 48 KiB preview budget per scan, with up to eight files read at once. Unreadable new files, symbolic links, and common binary artifacts contribute paths only. The filename rules in `commitBot.untrackedNameOnlyPatterns` also apply to staged and tracked changes, including deletions and both sides of a rename or copy. Matching files such as `.env.local` and `*.pem` contribute paths only. These rules match filenames and cannot detect secrets inside other files.

### Reuse a message or restore a draft

Each open repository keeps up to four recent subjects in memory. Generating again with the same selected changes and settings reuses the matching subject, including when switching back to an earlier selection. To request a fresh result, run **Commit Bot: Regenerate Commit Message** from the Command Palette.

If generation replaced your draft, run **Commit Bot: Restore Previous Draft**. Repeated generation preserves that draft. If you have since edited the generated subject, save your edits elsewhere and clear the box before restoring. Closing the repository or reloading the window clears its history.

The status bar shows a spinner and the current step while Commit Bot reads changes, generates the subject, and checks for edits. Click it to cancel. If multiple repositories are generating messages, choose which one to cancel. Fast requests may finish before the spinner appears.

Open **Output → Commit Bot** for progress, timing, and skipped requests. Missing settings use the extension defaults. Invalid provider settings and excessive CLI output offer **Open Settings**. Git reads and CLI generation each have a two-minute timeout. **Retry** starts a new request using the current changes in the same repository.

Run **Commit Bot: Cancel Generation** from the Command Palette to stop an active request. Before filling the box, Commit Bot checks the selected changes and the current message again. If either changed, it keeps your text and logs why it skipped the update.

### Choose a generator in the commit message box

The input-box menu uses the VS Code proposal `contribSourceControlInputBoxMenu`. On a build that supports it, run **Preferences: Configure Runtime Arguments** and add `"leonwgc.vscode-commit-bot"` to the `"enable-proposed-api"` array. If the key is absent, add `"enable-proposed-api": ["leonwgc.vscode-commit-bot"]`. Fully quit and reopen VS Code.

With changes present, open the arrow beside the commit message box and choose **Generate Commit Message with Commit Bot**. VS Code remembers the last action you use. To switch back, choose the original **Generate Commit Message** action (✨) from the same menu. The Command Palette also works when the proposal is disabled.

## Commit conventions

Write one English subject that names the main change, such as `feat: include unstaged changes` or `fix: preserve edited commit messages`. Start the summary with a lowercase imperative verb and omit the trailing period. The default target is 50 characters or fewer for the whole subject, with up to 72 when needed for clarity. Add a scope when it identifies the affected area, and use `!` before the colon only for a breaking change.

When source files share a module, Commit Bot suggests it as an optional scope. It removes common wrappers such as code fences, quotes, and a leading `Commit message:` label. It also normalizes a capitalized first word and removes trailing sentence punctuation. An invalid header, multiple subjects, or a subject longer than 72 characters leaves the current message intact.

| Type | Purpose |
| --- | --- |
| `feat` | Add a feature |
| `fix` | Fix a bug |
| `docs` | Update documentation only |
| `refactor` | Restructure code while preserving its behavior |
| `perf` | Improve performance |
| `test` | Add or update tests |
| `build` | Change the build, packaging, or dependencies |
| `ci` | Update continuous integration workflows or scripts |
| `chore` | Perform other routine maintenance |
| `style` | Change code formatting only, such as indentation or spacing |

## Installation

In the VS Code Extensions view, open the **…** menu, choose **Install from VSIX…**, and select `vscode-commit-bot-0.1.17.vsix`. To build and install locally, make sure the VS Code CLI (`code`) is on your PATH and run the following command from the repository root.

```sh
npm run package
```

After a successful build, the postpackage hook installs and verifies the new VSIX, then asks windows running Commit Bot 0.1.16 or later to reload after pending requests finish. Reloading also restarts other extensions in those windows. The hook keeps the three highest-versioned packages. If installation fails, run `npm run postpackage` to retry with the existing VSIX.

## CLI settings

With the default Codex executable, lightweight mode reuses one local Codex process for up to five minutes of inactivity. Each request starts a separate ephemeral, read-only session in a fresh temporary directory. Concurrent requests from other repositories use `codex exec`. If the server cannot start, Commit Bot falls back to `codex exec` before sending any changes. Once a request has been submitted, retrying requires an explicit action. Setting a custom executable or disabling lightweight mode selects one process per request.

Commit Bot uses your current Codex CLI session by default. To use your ChatGPT plan, run `codex login status` with that CLI to confirm the sign-in method. On macOS, the extension looks for the CLI bundled with ChatGPT.app first, then uses `codex` from your PATH. For remote workspaces, install the CLI on the workspace host.

| Setting | Purpose |
| --- | --- |
| `commitBot.command` | Set the CLI executable name or absolute path. |
| `commitBot.provider` | Choose `codex` (default), `claude`, or `custom`. |
| `commitBot.model` | Select the Codex or Claude model. Leave empty to use the CLI default. |
| `commitBot.codexLightweight` | Speed up Codex requests by skipping apps, plugins, and shell snapshots for this invocation. Turn this off if you rely on plugin hooks or need the CLI's usual feature settings. |
| `commitBot.codexReasoningEffort` | Use `low` for Codex generation by default. Select `default` to inherit the CLI setting, including for models without low-effort support. |
| `commitBot.instructions` | Customize the language and style of generated subjects. |
| `commitBot.untrackedNameOnlyPatterns` | List filenames to show by path only across all Git states. Patterns replace the defaults, match case-insensitively in any directory, and support `*`. |
| `commitBot.maxDiffLines` | Send up to 300 diff lines by default, with a 48 KiB size limit. Set to 0 to use the size limit alone. |
| `commitBot.customArgs` | Pass arguments to a custom CLI. It must read the prompt from standard input and write one subject line to standard output. |
