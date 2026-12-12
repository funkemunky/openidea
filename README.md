# OpenIDEA

OpenIDEA is a desktop Git manager built with Rust, Tauri and React. Open a local repository or clone one to review changes, stage and commit files, inspect history and manage branches, remotes, stashes and worktrees. The application includes diff and merge views for reviewing repository changes.

## Development

Install Rust, Node.js 22.22.2 or later on the 22.x line, pnpm, and the platform prerequisites for Tauri 2. Then run:

```sh
pnpm install
pnpm tauri dev
```

The development launcher isolates its app data and ports by worktree. Use `pnpm dev:status` to find the running worktree's ports.

Frontend checks include `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm build`. Rust checks include `cargo fmt --all --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo nextest run --workspace`. See [AGENTS.md](AGENTS.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for the contributor workflow.

## License

[Apache 2.0](LICENSE). Bundled third-party assets are listed in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
