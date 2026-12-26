# Contributing to Grat

We welcome contributions to Grat!

For a directory-by-directory orientation to the codebase, see the
[Workspace Map](./docs/workspace-map.mdx).

## Code of Conduct

By participating, you agree to follow our [Code of Conduct](./CODE_OF_CONDUCT.md).

## How to Contribute

1. Fork the repository and create your feature branch.
2. Contributions to the **error taxonomy database** are highly encouraged.
3. For code changes, run the relevant checks under Testing.
4. Document any new features or API changes.
5. Open a Pull Request with a clear description of your work.

## Development setup

Run the commands from the repository root unless indicated. Install Rust through rustup, Node.js 24, pnpm 9.15.9, and Docker with the Compose plugin. See the [Quickstart](./docs/quickstart.mdx) and [source installation guide](./docs/installation.mdx) for the CLI and source-build prerequisites.

### Build the workspace

```sh
rustup toolchain install stable --component rustfmt --component clippy --target wasm32-unknown-unknown
npm install --global pnpm@9.15.9
pnpm install --no-frozen-lockfile
cargo build --workspace --all-features
cargo run --bin grat -- --help
cargo install wasm-pack --locked
wasm-pack build crates/wasm --target web --release
pnpm run build:server
pnpm run build:web
pnpm run build:vscode
```

The Rust toolchain settings come from `rust-toolchain.toml`. The WASM package is written to `crates/wasm/pkg`. The `build:web` script generates the web taxonomy before building Next.js. Use `--no-frozen-lockfile` to install against the current manifests when they differ from the checked-in lockfile.

### Run the local stack

Build and start Redis, the API server, and the frontend with Compose.

```sh
docker compose up --build
```

The frontend is at `http://localhost:3000`, the API health endpoint is at `http://localhost:3001/health`, and Redis is on port `6379`. Run `docker compose down` to stop the stack while keeping the Redis volume.

For hot reload and API requests that invoke the local `grat` binary, start just Redis in Compose. Run the server and frontend in separate terminals from the repository root. Stop the full Compose stack first if it is running.

```sh
docker compose up -d redis
REDIS_URL=redis://127.0.0.1:6379 GRAT_BINARY="$PWD/target/debug/grat" pnpm run dev:server
```

```sh
pnpm run build:taxonomy
NEXT_PUBLIC_API_URL=http://localhost:3001 pnpm run dev:web
```

### Testing

The Cargo workspace command runs the Rust unit, integration, and documentation suites. Run the remaining commands for TypeScript, browser WASM coverage, taxonomy validation, and benchmarks.

| Check | Command |
| --- | --- |
| Full Rust suite | `cargo test --workspace --all-features` |
| Rust unit tests for library and binary targets | `cargo test --workspace --all-features --lib --bins` |
| Rust integration tests | `cargo test --workspace --all-features --tests` |
| Core library doctests | `cargo test -p grat-core --doc` |
| Server unit and API integration tests | `pnpm --filter grat-server exec vitest run` |
| Web unit tests | `pnpm --filter grat-web exec vitest run` |
| Browser end-to-end tests | `pnpm --filter grat-web exec playwright install chromium`, then `pnpm --filter grat-web exec playwright test` |
| WASM browser tests (requires Chrome or Chromium) | `wasm-pack test --headless --chrome crates/wasm` |
| Taxonomy lint | `bash scripts/lint_taxonomy.sh` |
| Core benchmarks | `cargo bench -p grat-core` |

The web test configs require development dependencies that are missing from the
current `grat-web` manifest. Install them in your local checkout before running
the web unit and end-to-end commands.

```sh
pnpm --filter grat-web add -D vitest @vitejs/plugin-react jsdom @playwright/test
```

This updates the local web manifest and lockfile. On Linux, use
`playwright install --with-deps chromium` if Chromium system libraries are needed.

### Install Git Hooks

Install `pre-commit` with pipx (install pipx with your OS package manager if needed), then install project dependencies and Rust lint components and enable the repository hooks:

```sh
pipx install pre-commit
pnpm install
rustup component add rustfmt clippy
pre-commit install
```

Hooks run Rust formatting and Clippy for staged Rust changes, and Prettier and the workspace ESLint scripts for staged TypeScript changes. To run them manually against all supported files:

```sh
pre-commit run --all-files
```

## Pre-Commit Hooks

We enforce consistent code formatting and linting across Rust and TypeScript via `pre-commit`.

### 1. Install Pre-Commit:
```bash
# Via pip:
pip install pre-commit

# Or via Homebrew (macOS):
brew install pre-commit
```

### 2. Install Git Hooks:
```bash
pre-commit install

# Or using pnpm shortcut:
pnpm run hooks:install
```

### 3. Run Manually:
```bash
# Run against all files:
pre-commit run --all-files

# Or using pnpm shortcut:
pnpm run hooks:run
```

The hooks automatically verify:
- **`rustfmt`**: Formats all workspace Rust crates (`cargo fmt --check`).
- **`clippy`**: Runs Clippy linter with `-D warnings` on all targets and features.
- **`prettier`**: Formats TypeScript, JavaScript, JSON, YAML, and Markdown files.
- **`eslint`**: Runs ESLint across all workspace packages (`pnpm -r lint`).
- **Hygiene**: Trailing whitespace, end-of-file fixer, TOML and YAML syntax.

## Documentation PR checklist

When opening a pull request that adds or edits documentation pages, run through
the checklist defined in the [Documentation Standards](./docs/documentation-standards.mdx)
page before requesting review:

- [ ] Frontmatter includes `title`, `sidebarTitle`, and `description`.
- [ ] Filename is kebab-case; extension is `.mdx` for navigable pages.
- [ ] File is registered in both `docs/docs.json` and `docs/mint.json`.
- [ ] Headings use only `##` and `###` (no `#` in body, no `####`).
- [ ] Code blocks have a language identifier.
- [ ] `<Card>` elements are wrapped in `<CardGroup>`.
- [ ] Commands listed in the page have been verified as runnable.
- [ ] Any new guide is linked from a related page or from the introduction.

## License

Contributions are licensed under the project's MIT License.

## Required checks and branch protection

See the [branch protection policy](.github/branch-protection.md) for the required GitHub Actions checks and the administrator setup command.

## Stale issue and PR policy

We use the [actions/stale](https://github.com/actions/stale) bot to keep the issue tracker tidy. The policy is configured in [`.github/stale.yml`](.github/stale.yml).

### Lifecycle

| Stage | Trigger | Action |
|-------|---------|--------|
| Warning | 30 days of inactivity | `stale` label added; warning comment posted |
| Close | 7 more days without activity | Item closed; closing comment posted |

### How to prevent auto-close

Any of the following prevents an issue or PR from being marked stale or closed:

- **Leave a comment** — any activity resets the inactivity timer and removes the `stale` label automatically.
- **Add an exempt label** — `pinned`, `security`, `dependencies`, `roadmap`, or `blocked`.
- **Assign to a milestone** — items with an open milestone are never touched.
- **Remove the `stale` label** manually.

### Exempt authors

Commits or comments from `dependabot[bot]`, `renovate[bot]`, and `github-actions[bot]` do not reset the inactivity timer, and those authors' own PRs are never auto-closed.

### Security and pinned issues

Issues labelled `security` or `pinned` are permanently exempt and will never be auto-closed.
## Code Ownership

This repository uses [CODEOWNERS](.github/CODEOWNERS) to route review requests automatically.

### Ownership map

| Path | Description |
| ---- | ----------- |
| `crates/core/**` | Core Rust decode and taxonomy logic |
| `crates/wasm/**` | WASM bridge crate |
| `crates/cli/**` | CLI binary |
| `taxonomy/**` | Error taxonomy spec and TOML definitions |
| `apps/server/src/routes/**` | Server HTTP routes |
| `apps/server/src/ws/**` | WebSocket handlers |
| `apps/server/src/middleware/**` | Auth and request middleware |
| `apps/web/**` | Web frontend |
| `.github/workflows/**` | CI/CD pipelines |
| `deploy/**` | Kubernetes and Terraform infrastructure |
| `docs/**`, `*.md` | Documentation |

### Conventions

- Every PR that touches a path listed in CODEOWNERS will automatically request a review from the mapped owner(s).
- Sensitive paths (taxonomy spec, release workflows, deploy infrastructure, auth routes) require at least one owner approval before merge.
- If you are adding a new top-level directory or crate, add a matching rule to `.github/CODEOWNERS` in the same PR.
- Ownership questions or escalations: open an issue or ping the default owner (`@RuggedDogo`).
