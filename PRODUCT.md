# Product

<!-- impeccable:product-schema 1 -->

## Platform

OpenIDEA is a Tauri desktop Git manager for macOS, Windows and Linux. Its React interface runs in the system webview and uses the design tokens and components documented in [DESIGN.md](DESIGN.md).

## Users and purpose

People who work with Git need a clear view of repositories, changes and history. OpenIDEA helps them open or clone a repository, review and stage changes, commit, work with branches and remotes, and resolve conflicts. Diffs and merge views support those Git workflows.

## Product principles

- Keep repository status and the next Git action easy to find.
- Make operations and their results understandable, including errors and conflicts.
- Keep keyboard access and visible focus throughout the application.
- Respect the user's working tree and Git configuration; do not make unrelated changes to files.
- Use the existing themes, shared UI primitives and design tokens consistently.
- Keep startup and background work appropriate for a Git manager.

## Constraints

User-visible text uses the text catalog and has English and Chinese entries. Components use CSS Modules and shared tokens, and icons come from the UI icon registry. The frontend must remain compatible with the project's WebKit floor. Git operations must respect cancellation and the existing IPC contracts.
