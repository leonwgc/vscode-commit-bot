# Commit Bot

Generate Conventional Commit messages in VS Code using Codex, Claude, or a custom CLI.

## Generate a commit message

Open a Git repository in a trusted workspace and run **Commit Bot: Generate Commit Message with Commit Bot** from the Command Palette. If several repositories are open, choose the one you want. Review the generated subject in the commit message box, edit it if needed, then commit when ready.

| Repository state | What Commit Bot summarizes |
| --- | --- |
| Any changes are staged | Only the staged diff. For a partially staged file, this includes only the staged hunks. |
| Nothing is staged | Unstaged changes to tracked files and new, untracked files that Git’s ignore rules allow. This also works when every change is a new file. |
| No eligible changes | Commit Bot logs the reason and skips the model request. |

For example, if you stage a bug fix and leave a new `notes.md` untracked, the subject describes the fix. If you unstage the fix, both changes are eligible. The CLI receives a short file overview and excerpts from the selected files. Commit Bot adjusts excerpt size to the number of files and changed sections. Implementation files get more space than supporting changes such as documentation, tests, configuration, or build artifacts. Documentation-only and test-only changes still get excerpts. Excerpts skip duplicate lines and most standalone punctuation, and limit each line to 512 bytes. Lockfile excerpts are included for lockfile-only changes or when a dependency manifest also changes.

Commit Bot pauses generation when Git reports unresolved conflicts. Resolve them and stage the resolved files, then generate again. If the selected Git diff exceeds 8 MiB or the fallback scan finds more than 10,000 untracked files, Commit Bot keeps your draft and asks you to stage a smaller set.

New UTF-8 files share a 48 KiB preview budget per scan, with up to eight files read at once. Unreadable new files, symbolic links, and common binary artifacts contribute paths only. The filename rules in `commitBot.untrackedNameOnlyPatterns` also apply to staged and tracked changes, including deletions and both sides of a rename or copy. Matching files such as `.env.local` and `*.pem` contribute paths only. Before sending excerpts to any provider, Commit Bot masks common password, token, and API key assignments, recognizable credentials in URLs and authorization headers, and some token formats. It skips excerpts containing private key markers. Detection is best effort. Use the filename rules for sensitive files, especially if credentials span multiple lines.

### Reuse a message or restore a draft

With the default writing instructions and a built-in provider using its default executable, Commit Bot can generate a subject locally for a pure rename, unchanged files moved between the same two directories, or a single version change in the root `package.json`. Dependency changes qualify when the diff shows the dependency section and only the numeric version changes. Mixed or ambiguous edits go to the configured generator. For example, it can produce `refactor: rename cache.js to store.js` without sending changes to a model.

Each open repository keeps up to four recent subjects in memory. Generating again with the same selected changes and settings reuses the matching subject, including when switching back to an earlier selection. Staging the same tracked edits can reuse a subject. New files can also match across staging when their entire text and file mode are available. Partial staging that changes the selected content requires a different match. To bypass both the cache and local shortcuts, run **Commit Bot: Regenerate Commit Message** from the Command Palette.

If generation replaced your draft, run **Commit Bot: Restore Previous Draft**. Repeated generation preserves that draft. If you have since edited the generated subject, save your edits elsewhere and clear the box before restoring. Closing the repository or reloading the window clears its history.

The status bar shows a spinner, the current step, and elapsed time while Commit Bot reads changes, generates the subject, and checks for edits. Click the status bar item or run **Generate Commit Message with Commit Bot** again in the same repository to cancel. If multiple repositories are generating messages, the timer tracks the oldest active request. Click to choose which one to cancel. Fast requests may finish before the spinner appears.

Open **Output → Commit Bot** for progress, timing, and skipped requests. Missing settings use the extension defaults. Invalid provider settings and excessive CLI output offer **Open Settings**. Git reads and CLI generation each have a two-minute timeout. **Retry** starts a new request using the current changes in the same repository.

Run **Commit Bot: Cancel Generation** from the Command Palette to stop an active request. While the generator runs, Git updates and saved files trigger a check. Commit Bot stops the request if the selected changes differ. Editing an unstaged file leaves a staged request running. Before filling the box, Commit Bot checks the selected changes, current message, and generation settings again. If any changed, it keeps your text and logs why it skipped the update.

### Choose a generator in the commit message box

The input-box menu uses the VS Code proposal `contribSourceControlInputBoxMenu`. On a build that supports it, run **Preferences: Configure Runtime Arguments** and add `"leonwgc.vscode-commit-bot"` to the `"enable-proposed-api"` array. If the key is absent, add `"enable-proposed-api": ["leonwgc.vscode-commit-bot"]`. Fully quit and reopen VS Code.

With changes present, open the arrow beside the commit message box and choose **Generate Commit Message with Commit Bot**. VS Code remembers the last action you use. To switch back, choose the original **Generate Commit Message** action (✨) from the same menu. The Command Palette also works when the proposal is disabled.

## Commit conventions

Write one English subject that names the main change, such as `feat: include unstaged changes` or `fix: preserve edited commit messages`. Start the summary with a lowercase imperative verb and omit the trailing period. The default target is 50 characters or fewer for the whole subject, with up to 72 when needed for clarity. Add a scope when it identifies the affected area, and use `!` before the colon only for a breaking change.

With the default instructions, Commit Bot looks at up to 24 recent non-merge subjects locally. If at least four follow the commit format, it adapts the target length and scope preference. Only style hints and relevant module names go into the prompt. Previous subjects stay local.

When source files share a module, Commit Bot suggests it as an optional scope. It removes common wrappers such as code fences, quotes, and a leading `Commit message:` label. It also normalizes a capitalized first word and removes trailing sentence punctuation. Commit Bot preserves your draft if the result has an invalid header, contains multiple subjects, exceeds 72 characters, or matches a vague phrase such as `chore: update files`.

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

In the VS Code Extensions view, open the **…** menu, choose **Install from VSIX…**, and select `vscode-commit-bot-0.1.19.vsix`. To build and install locally, make sure the VS Code CLI (`code`) is on your PATH and run the following command from the repository root.

```sh
npm run package
```

After a successful build, the postpackage hook installs and verifies the new VSIX, then asks windows running Commit Bot 0.1.16 or later to reload after pending requests finish. Reloading also restarts other extensions in those windows. The hook keeps the three highest-versioned packages. If installation fails, run `npm run postpackage` to retry with the existing VSIX.

## CLI settings

With the default Codex executable, lightweight mode starts initializing Codex while Git reads changes and reuses the process for up to five minutes of inactivity. Initialization sends no changes and may run even when a cached or local subject is available. Each request starts a separate ephemeral, read-only session in a fresh temporary directory. Concurrent requests from other repositories use `codex exec`. If the server cannot start, Commit Bot falls back to `codex exec` before sending any changes. Once a request has been submitted, retrying requires an explicit action. Setting a custom executable or disabling lightweight mode selects one process per request.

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
| `commitBot.maxDiffLines` | Allow up to 300 diff lines by default. Set to 0 to use only the adaptive byte limit (up to 48 KiB). |
| `commitBot.customArgs` | Pass arguments to a custom CLI. It must read the prompt from standard input and write one subject line to standard output. |
