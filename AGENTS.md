# Commit Bot development guide

Use Chinese in chat with the user. Write extension UI text, user documentation, and commit subjects in English. Follow the [commit conventions](README.md#commit-conventions) when asked to commit.

Work in the existing checkout on its current branch. Check `git status --short --branch` before editing and preserve existing work. Commit, push, or publish only when the user requests it.

## Implementation

- [package.json](package.json) declares the CommonJS entry point, settings, and `commitBot.generate` command. The robot belongs in `scm/inputBox`. Keep the Command Palette entry available when the proposed menu API is disabled, and preserve the original generator as a separate choice.
- [changes.js](changes.js) selects the [changes to summarize](README.md#generate-a-commit-message). Return early for a staged diff, including partial staging. In the fallback path, use the Git executable supplied by VS Code and respect Git’s standard ignore rules. Bound new-file previews and skip symlink targets.
- [extension.js](extension.js) selects the repository and handles cancellation. Allow one pending request per repository. Before writing to the input box, recheck the diff, untracked-file revision, and original input text.
- [generator.js](generator.js) passes the prompt to the selected CLI on standard input. Keep the byte and line limits, cancellation, and single-line header validation common to all providers. Update the README when changing supported types or settings.
- [diff-summary.js](diff-summary.js) budgets the file overview and excerpts. Use the full selected changes for the final input check.

## Verification and packaging

After JavaScript changes, run these syntax checks from the repository root. Run tests when the task calls for them.

```sh
node --check extension.js
node --check changes.js
node --check diff-summary.js
node --check generator.js
```

For documentation changes, check relative links, referenced commands, and `git diff --check`.

After every extension update, run [npm run package](README.md#installation) from the repository root. The [postpackage hook](scripts/postpackage.js) installs the VSIX in VS Code, verifies the installed version, and keeps the three latest packages. Confirm the output reports `Verified leonwgc.vscode-commit-bot@<version>` matching [package.json](package.json). If installation fails, fix the cause and retry with `npm run postpackage`.
