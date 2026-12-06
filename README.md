# Commit Bot

Generate Conventional Commit messages in VS Code using Codex, Claude, or a custom CLI.

## Generate a commit message

Open a Git repository in a trusted workspace and run **Commit Bot: Generate Commit Message with Commit Bot** from the Command Palette. If several repositories are open, choose the one you want. Review the generated subject in the commit message box, edit it if needed, then commit when ready.

| Repository state | What Commit Bot summarizes |
| --- | --- |
| Any changes are staged | Only the staged diff. For a partially staged file, this includes only the staged hunks. |
| Nothing is staged | Unstaged changes to tracked files and new, untracked files that Git’s ignore rules allow. This also works when every change is a new file. |
| No eligible changes | Commit Bot shows a notification and skips the CLI call. |

For example, if you stage a bug fix and leave a new `notes.md` untracked, the subject describes the fix. If you unstage the fix, both changes are eligible. The CLI receives a short file overview and excerpts from the selected files. Source changes take priority over build artifacts. Lockfile excerpts are included for lockfile-only changes or when a dependency manifest also changes.

New UTF-8 files share a 48 KiB preview read budget per scan. Unreadable files, symbolic links, common binary artifacts, and untracked files matching `commitBot.untrackedNameOnlyPatterns` contribute paths only. The default patterns cover files such as `.env.local` and `*.pem`. Staged and tracked diffs follow the usual selection rules.

The progress notification shows the selected scope, the CLI being used, and the final check. Open **Output → Commit Bot** to see phase durations in milliseconds. Missing settings use the extension defaults. Invalid provider settings and excessive CLI output offer **Open Settings**. Git reads and CLI generation each have a two-minute timeout. **Retry** starts a new request using the current changes in the same repository.

Select **Cancel** in the progress notification to stop generation. Before filling the box, Commit Bot checks the selected changes and the current message again. If either changed, it keeps your text and asks you to generate a fresh subject.

### Choose a generator in the commit message box

The input-box menu uses the VS Code proposal `contribSourceControlInputBoxMenu`. On a build that supports it, run **Preferences: Configure Runtime Arguments** and add `"leonwgc.vscode-commit-bot"` to the `"enable-proposed-api"` array. If the key is absent, add `"enable-proposed-api": ["leonwgc.vscode-commit-bot"]`. Fully quit and reopen VS Code.

With changes present, open the arrow beside the commit message box and choose **Generate Commit Message with Commit Bot**. VS Code remembers the last action you use. To switch back, choose the original **Generate Commit Message** action (✨) from the same menu. The Command Palette also works when the proposal is disabled.

## Commit conventions

Write one English subject that names the main change, such as `feat: include unstaged changes` or `fix: preserve edited commit messages`. Start the summary with a lowercase imperative verb and omit the trailing period. The default target is 50 characters or fewer for the whole subject, with up to 72 when needed for clarity. Add a scope when it identifies the affected area, and use `!` before the colon only for a breaking change.

Choose the type that describes the main purpose of the changes. If the CLI returns an unsupported type or an invalid header, Commit Bot reports the error and preserves the current message.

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

In the VS Code Extensions view, open the **…** menu, choose **Install from VSIX…**, and select `vscode-commit-bot-0.1.12.vsix`. To build the package locally, run the following command from the repository root.

```sh
npm run package
```

After a successful build, the repository keeps the three highest-versioned Commit Bot VSIX packages and removes older ones.

## CLI settings

Commit Bot uses your current Codex CLI session by default. To use your ChatGPT plan, run `codex login status` with that CLI to confirm the sign-in method. On macOS, the extension looks for the CLI bundled with ChatGPT.app first, then uses `codex` from your PATH. For remote workspaces, install the CLI on the workspace host.

| Setting | Purpose |
| --- | --- |
| `commitBot.command` | Set the CLI executable name or absolute path. |
| `commitBot.provider` | Choose `codex` (default), `claude`, or `custom`. |
| `commitBot.model` | Select the Codex or Claude model. Leave empty to use the CLI default. |
| `commitBot.instructions` | Customize the language and style of generated subjects. |
| `commitBot.untrackedNameOnlyPatterns` | List untracked filenames whose contents should be skipped. Use `*` to match part of a filename. |
| `commitBot.maxDiffLines` | Send up to 300 diff lines by default, with a 48 KiB size limit. Set to 0 to use the size limit alone. |
| `commitBot.customArgs` | Pass arguments to a custom CLI. It must read the prompt from standard input and write one subject line to standard output. |
