# Examples

This page indexes every bundled example project under [`examples/`](../examples/). Each example is self-contained with its own README and run instructions.

---

## `api-clients/websocket-client`

**Purpose**: Connect to the `grat-server` WebSocket API and stream real-time trace data, resource updates, and state diffs for a Soroban transaction.

**When to use**: Building an IDE extension, CI dashboard, or any client that needs live trace events pushed over WebSocket rather than polled.

**Prerequisites**:
- Node.js 18+
- `pnpm` installed
- `grat-server` running (`pnpm --filter grat-server dev`)

**Run**:
```bash
cd examples/api-clients/websocket-client
pnpm install
pnpm start <transaction_hash>
```

[→ Full README](../examples/api-clients/websocket-client/README.md)

---

## `api-clients/mock-replay-submitter`

**Purpose**: Submit a transaction hash for replay via the REST API and poll for job completion. Demonstrates the full submit → poll → result lifecycle.

**When to use**: CI/CD pipelines and scripts that need to trigger a replay and wait for the result without a WebSocket connection.

**Prerequisites**:
- Node.js 18+ (uses native `fetch`; no npm install needed)
- `grat-server` running (`pnpm --filter grat-server dev`)

**Run**:
```bash
cd examples/api-clients/mock-replay-submitter
npm start <transaction_hash>
```

[→ Full README](../examples/api-clients/mock-replay-submitter/README.md)

---

## `core-integration/fetch-taxonomy`

**Purpose**: Parse the core Rust engine's TOML taxonomy files and write a flattened JSON dictionary (`taxonomy.json`) keyed by numeric error code.

**When to use**: Keeping the web frontend's error dictionary in sync with `crates/core/src/taxonomy/data/contract.toml` without manually copying data. Run this as a build step or pre-commit hook.

**Prerequisites**:
- Node.js 18+
- `pnpm` installed

**Run**:
```bash
cd examples/core-integration/fetch-taxonomy
pnpm install
npm start          # writes taxonomy.json
npm test           # runs unit tests for the flattening logic
```

[→ Full README](../examples/core-integration/fetch-taxonomy/README.md)

---

## `cli-automation/cli-integration`

**Purpose**: Invoke the `grat` Rust binary from Node.js via `child_process.execFile`, parse its JSON output, and surface Rust panics as structured `GratCliError` objects with exit code and duration.

**When to use**: IDE extensions, web-app backends, or CI pipelines that need to call the CLI programmatically and handle errors in a structured way.

**Prerequisites**:
- Node.js 18+
- Rust binary built locally: `cargo build` from the monorepo root (produces `target/debug/grat`)

**Run**:
```bash
cd examples/cli-automation/cli-integration
npm start <base64_xdr_string>
```

[→ Full README](../examples/cli-automation/cli-integration/README.md)

---

## Directory layout

```
examples/
├── api-clients/
│   ├── websocket-client/        # WebSocket trace stream consumer
│   └── mock-replay-submitter/   # REST API replay submission + polling
├── core-integration/
│   └── fetch-taxonomy/          # Taxonomy TOML → JSON flattener
└── cli-automation/
    └── cli-integration/         # Node.js wrapper for the grat CLI binary
```

---

## Related

- [CONTRIBUTING](../CONTRIBUTING.md) — how to contribute a new example
- [Integration Guide](INTEGRATION-GUIDE.md) — deeper walkthrough of integrating with grat-server
- [CLI Reference](docs.json) — full CLI command documentation
