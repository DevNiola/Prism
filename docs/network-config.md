# Network Configuration

This document explains how Prism resolves and manages network connections for the Stellar Soroban ecosystem, covering the `NetworkConfig` structure, built-in network types, the CLI `--network` flag, the config file format, and how to add a custom local or private network.

---

## NetworkConfig Structure

`NetworkConfig` is defined in `crates/core/src/network/config.rs`. It holds everything Prism needs to talk to a Soroban RPC node and its associated history archives.

```rust
pub struct NetworkConfig {
    /// The logical network identity (Mainnet, Testnet, Futurenet, or Custom).
    pub network: Network,

    /// The Soroban JSON-RPC endpoint URL.
    pub rpc_url: String,

    /// The network passphrase used to sign and verify transactions.
    pub network_passphrase: String,

    /// Ordered list of Stellar History Archive base URLs used for state reconstruction.
    pub archive_urls: Vec<String>,

    /// Optional API key sent as a header on all RPC requests.
    pub api_key: Option<String>,

    /// Seconds before an RPC request times out. Default: 30.
    pub request_timeout_secs: u64,

    /// When true, every request bypasses the local disk cache.
    pub no_cache: bool,

    /// Expected Soroban protocol version for this preset.
    /// Populated automatically for built-in networks; absent for custom ones.
    pub protocol_version_hint: Option<u32>,
}
```

| Field | Type | Default | Description |
|---|---|---|---|
| `network` | `Network` | `Testnet` | Logical network identifier |
| `rpc_url` | `String` | Network-specific | Soroban RPC endpoint |
| `network_passphrase` | `String` | Network-specific | Stellar network passphrase |
| `archive_urls` | `Vec<String>` | Network-specific | History archive base URLs |
| `api_key` | `Option<String>` | `None` | Bearer token for private RPC nodes |
| `request_timeout_secs` | `u64` | `30` | Request timeout in seconds |
| `no_cache` | `bool` | `false` | Bypass local cache when `true` |
| `protocol_version_hint` | `Option<u32>` | Preset-specific | Expected protocol version; drives startup sanity check |

---

## Network Enum

The `Network` enum identifies the target network. It serializes and deserializes as a plain string, making it suitable for TOML config files and JSON API responses.

```rust
pub enum Network {
    Mainnet,
    Testnet,   // default
    Futurenet,
    Custom(String),
}
```

### Built-in Network Constants

| Network | RPC URL | Network Passphrase |
|---|---|---|
| **Mainnet** | `https://soroban-mainnet.stellar.org` | `Public Global Stellar Network ; September 2015` |
| **Testnet** | `https://soroban-testnet.stellar.org` | `Test SDF Network ; September 2015` |
| **Futurenet** | `https://rpc-futurenet.stellar.org` | `Test SDF Future Network ; October 2022` |
| **Local** (`Custom("local")`) | `http://127.0.0.1:8000/rpc` | `Standalone Network ; February 2017` |

---

## Network Name Aliases

The `Network::parse()` function accepts several aliases and is case-insensitive:

| Input | Resolved Network |
|---|---|
| `mainnet`, `main`, `pubnet`, `public` | `Network::Mainnet` |
| `testnet`, `test` | `Network::Testnet` |
| `futurenet`, `future` | `Network::Futurenet` |
| `local`, `localhost`, `standalone` | `Network::Custom("local")` |
| `http://...` or `https://...` | `Network::Custom(<url>)` (URL used as both name and RPC endpoint) |
| any other string | `Network::Custom(<string>)` (name only — you must supply RPC details in config) |

---

## CLI `--network` Flag

Every Prism command accepts a global `--network` flag (short: `-n`). The default is `testnet`.

```
grat [--network <NETWORK>] [--rpc-url <URL>] [--no-cache] [--config-path <PATH>] <SUBCOMMAND>
```

### Examples

**Decode an error on mainnet:**
```bash
prism --network mainnet decode <TX_HASH>
```

**Use testnet (default):**
```bash
prism decode <TX_HASH>
# equivalent to:
prism --network testnet decode <TX_HASH>
```

**Use futurenet:**
```bash
prism --network futurenet trace <TX_HASH>
```

**Point directly at a custom RPC node by URL:**
```bash
prism --network http://127.0.0.1:8000/rpc decode <TX_HASH>
```

**Override only the RPC URL while keeping the named network's passphrase and archives:**
```bash
prism --network testnet --rpc-url https://my-testnet-rpc.example.com decode <TX_HASH>
```

**Bypass cache for a fresh fetch:**
```bash
prism --network mainnet --no-cache decode <TX_HASH>
```

### Resolution Order

When Prism resolves the final `NetworkConfig` for a command:

1. `--network` value is parsed into a `Network` variant (aliases applied).
2. The built-in defaults for that variant are loaded (RPC URL, passphrase, archives).
3. If `--rpc-url` is provided, it **overrides** the network's default `rpc_url`.
4. If `--no-cache` is set, `NetworkConfig::no_cache` is set to `true`.
5. If a matching named network entry exists in `~/.grat/config.toml`, those values are used instead of built-in defaults.

---

## Config File (`~/.grat/config.toml`)

Prism reads a TOML config file at `~/.grat/config.toml` on startup. Use `--config-path` to specify an alternate path.

```bash
prism --config-path /path/to/custom-config.toml decode <TX_HASH>
```

### Full Config File Structure

```toml
# The network used when no --network flag is given.
default_network = "testnet"

# Directory for the local cache. Defaults to OS cache directory.
# cache_dir = "/tmp/grat-cache"

# Maximum cache size in megabytes.
max_cache_size_mb = 512

# ─── Built-in network overrides ──────────────────────────────────────────────
# You can override any field of a built-in network. Fields you omit keep their
# default values.

[[networks]]
network = "testnet"
rpc_url = "https://soroban-testnet.stellar.org"
network_passphrase = "Test SDF Network ; September 2015"
archive_urls = ["https://history.stellar.org/prd/core-testnet/core_testnet_001"]
request_timeout_secs = 30

[[networks]]
network = "mainnet"
rpc_url = "https://soroban-mainnet.stellar.org"
network_passphrase = "Public Global Stellar Network ; September 2015"
archive_urls = ["https://history.stellar.org/prd/core-live/core_live_001"]
request_timeout_secs = 30

[[networks]]
network = "futurenet"
rpc_url = "https://rpc-futurenet.stellar.org"
network_passphrase = "Test SDF Future Network ; October 2022"
archive_urls = ["https://history-futurenet.stellar.org"]
request_timeout_secs = 30
# Optional: override the compiled protocol version hint.
# Set this if the futurenet has rolled a new version ahead of a Prism release.
# protocol_version_hint = 23
```

---

## Adding a Custom Network

A **custom network** is any network whose name is not one of the three built-ins. This is useful for:

- A local Stellar Quickstart node during development
- A private devnet or staging environment
- A third-party RPC provider with a non-standard URL

### Example 1 — Local Quickstart Node

Run the standard Stellar Quickstart Docker image:

```bash
docker run --rm -it \
  -p 8000:8000 \
  stellar/quickstart:latest \
  --standalone \
  --enable-soroban-rpc
```

Add the following to `~/.grat/config.toml`:

```toml
default_network = "local"

[[networks]]
network = "local"
rpc_url = "http://127.0.0.1:8000/rpc"
network_passphrase = "Standalone Network ; February 2017"
archive_urls = []
request_timeout_secs = 10
no_cache = true
```

Then run any Prism command against it:

```bash
prism --network local decode <TX_HASH>
# or, since default_network = "local":
prism decode <TX_HASH>
```

### Example 2 — Private Devnet

```toml
default_network = "devnet"

[[networks]]
network = "devnet"
rpc_url = "https://rpc.devnet.example.com"
network_passphrase = "My Private Devnet ; 2024"
archive_urls = ["https://archives.devnet.example.com"]
api_key = "sk-your-private-api-key"
request_timeout_secs = 60
```

```bash
prism --network devnet trace <TX_HASH>
```

### Example 3 — Inline URL Without a Config Entry

For a quick one-off test, pass the RPC URL directly as the network name:

```bash
prism --network https://rpc.devnet.example.com decode <TX_HASH>
```

Prism will use that URL as both the network identifier and the RPC endpoint. The network passphrase and archive URLs will be empty; if you need them for replay commands, use a full config entry instead.

---

## Config File Precedence

| Source | Wins over |
|---|---|
| `--rpc-url` flag | Everything — always overrides the resolved `rpc_url` |
| Named entry in `~/.grat/config.toml` | Built-in network defaults |
| Built-in network defaults | Nothing — lowest priority |

---

## `GratConfig` Reference

The top-level config struct (`crates/core/src/types/config.rs`) that maps to the TOML file:

```rust
pub struct GratConfig {
    /// Fallback network when --network is not specified.
    pub default_network: Network,

    /// Per-network configuration entries.
    pub networks: Vec<NetworkConfig>,

    /// Override for the local cache directory.
    pub cache_dir: Option<String>,

    /// Maximum disk space the local cache may use (megabytes).
    pub max_cache_size_mb: u64,
}
```

Default values when no config file exists:

| Field | Default |
|---|---|
| `default_network` | `testnet` |
| `networks` | testnet, mainnet, futurenet, local (all with built-in defaults) |
| `cache_dir` | OS cache directory |
| `max_cache_size_mb` | `512` |

---

## Verifying Network Connectivity

Prism can probe a network's health before running a command. This is done automatically in some scenarios, but you can also run it manually via the Rust API:

```rust
use grat_core::network::config::{NetworkConfig, validate_network};

let config = NetworkConfig::testnet();
let is_healthy = validate_network(&config).await;
println!("Testnet reachable: {is_healthy}");
```

The probe sends a `getHealth` JSON-RPC call to the configured `rpc_url` and returns `true` if the node responds successfully.

---

## Preset Sanity Checks

Every built-in preset (mainnet, testnet, futurenet) carries a **protocol version hint** — a `u32` derived from the `SOROBAN_PROTOCOL_VERSION` constant compiled into the Prism binary. When Prism starts (unless `--offline` is set), it spawns a background task that probes the preset's RPC endpoint with `getLatestLedger` and compares the live `protocolVersion` field against the hint.

| Preset | Protocol version hint |
|---|---|
| `mainnet` | `SOROBAN_PROTOCOL_VERSION` (the version Prism was compiled against) |
| `testnet` | `SOROBAN_PROTOCOL_VERSION` (testnet tracks the same release as mainnet) |
| `futurenet` | `SOROBAN_PROTOCOL_VERSION + 1` (futurenet previews the next version) |
| `local` / custom | none (check is skipped) |

### Mismatch behaviour

If the live RPC reports a different protocol version than the hint, Prism prints a warning to stderr:

```
Warning: Preset mismatch for 'futurenet': expected protocol v22, RPC reports v23.
         The preset may be outdated or you may be pointing at the wrong network.
```

This is a **non-fatal warning** — Prism continues normally. The check is designed to catch cases where:

- The futurenet has rolled a new protocol version that the current Prism binary does not yet decode natively.
- A config override or `--rpc-url` flag has pointed the named preset at the wrong network.
- SDF has updated the public RPC endpoint's protocol while the Prism release is pending.

The check is always skipped for custom networks (no hint) and when the RPC endpoint is unreachable (the probe uses a 5-second timeout so it never blocks startup).

### Overriding the hint in config

You can set a custom `protocol_version_hint` in `~/.grat/config.toml` to silence a mismatch or pin a custom network to a specific version:

```toml
[[networks]]
network = "futurenet"
rpc_url = "https://rpc-futurenet.stellar.org"
network_passphrase = "Test SDF Future Network ; October 2022"
archive_urls = ["https://history-futurenet.stellar.org"]
protocol_version_hint = 23   # override the compiled default
```

Set `protocol_version_hint` to the version your futurenet node currently runs.
Leave the field absent (or omit the whole `[[networks]]` entry) to use the compiled default.

### Rust API

```rust
use grat_core::network::config::{NetworkConfig, run_sanity_check, SanityCheckOutcome};

let config = NetworkConfig::futurenet();
match run_sanity_check(&config).await {
    SanityCheckOutcome::Ok { protocol_version } => {
        println!("futurenet OK: protocol v{protocol_version}");
    }
    SanityCheckOutcome::Mismatch { expected, actual } => {
        eprintln!("futurenet mismatch: expected v{expected}, got v{actual}");
    }
    SanityCheckOutcome::Skipped { reason } => {
        println!("check skipped: {reason}");
    }
}
```

---

## Taxonomy Protocol Updater and Network Presets

The taxonomy updater (`grat_core::taxonomy::updater`) scans for error codes in the Soroban host that the taxonomy database does not yet cover. When a new protocol version is introduced, error codes from that version need to be stamped with the correct `since_protocol` value.

By default the updater uses `CURRENT_PROTOCOL` — the protocol version the Prism binary was compiled against. This is correct for mainnet and testnet. For **futurenet**, the live node runs `CURRENT_PROTOCOL + 1` (the preview version), so template entries should be stamped with that higher version.

Prism wires this automatically at startup: it passes the resolved network's `protocol_version_hint` to `check_and_update_for_network`, so futurenet drift reports always carry the preview protocol number rather than the mainnet version.

### Targeting a preset from the Rust API

```rust
use grat_core::taxonomy::updater::{
    diff_host_codes_against_taxonomy_for_protocol,
    check_and_update_for_network,
    CURRENT_PROTOCOL,
};
use grat_core::network::config::NetworkConfig;
use grat_core::taxonomy::loader::TaxonomyDatabase;

// Use the futurenet preset's protocol hint so template entries carry
// the preview version number.
let futurenet_protocol = NetworkConfig::futurenet()
    .protocol_version_hint
    .unwrap_or(CURRENT_PROTOCOL + 1);

// Drift check with the futurenet protocol.
let db = TaxonomyDatabase::load_embedded().unwrap();
let report = diff_host_codes_against_taxonomy_for_protocol(&db, &[], futurenet_protocol);
println!("Checked against protocol v{}", report.protocol_version);

// Background taxonomy update targeted at futurenet.
check_and_update_for_network(false, Some(futurenet_protocol)).await.unwrap();
```

### Protocol version used per preset

| Preset | Protocol version passed to taxonomy updater |
|---|---|
| `mainnet` | `SOROBAN_PROTOCOL_VERSION` |
| `testnet` | `SOROBAN_PROTOCOL_VERSION` |
| `futurenet` | `SOROBAN_PROTOCOL_VERSION + 1` |
| `local` / custom | `SOROBAN_PROTOCOL_VERSION` (falls back to `CURRENT_PROTOCOL`) |

---

## Troubleshooting

**`Warning: Preset mismatch for 'futurenet': expected protocol vN, RPC reports vM`**
Prism's compiled protocol version hint for the futurenet preset does not match what the live RPC reports. This is expected when SDF rolls a new protocol on futurenet ahead of a Prism release. Prism continues normally. To silence the warning, add a `protocol_version_hint = M` override to your `~/.grat/config.toml` futurenet entry (see [Preset Sanity Checks](#preset-sanity-checks)), or upgrade to a newer Prism build.

**`error: network selector cannot be empty`**
You passed an empty string to `--network`. Specify a valid network name or URL.

**RPC requests time out immediately on `--network local`**
Make sure your local node is running and listening on `http://127.0.0.1:8000/rpc`. If you changed the port, update `rpc_url` in your config file or use `--rpc-url`.

**`Unknown network, defaulting to testnet`** (warning log)
Prism could not find a config entry for the requested custom network name. It fell back to testnet. Add a matching `[[networks]]` entry to your config file.

**`Failed to parse config file … as TOML`**
Your config file has a syntax error. Validate it with `taplo lint ~/.grat/config.toml` or check the TOML spec at <https://toml.io>.

---

## Server Environment Configuration & Validation

The Prism HTTP/WebSocket server (`apps/server/src/config.ts`) validates all environment variables at startup and fails fast with a `ConfigValidationError` listing **every** offending key.

### Production Security Requirements

When `NODE_ENV=production`, the server refuses to start unless all required security settings are configured:

| Environment Variable | Required in Production | Notes |
| --- | --- | --- |
| `REDIS_URL` | Yes | Must use `redis://` or `rediss://`. |
| `JWT_SECRET` | Yes | Must be at least 32 characters and cannot equal the development default. |
| `CORS_ORIGINS` | Yes | Explicit comma-separated `http://` or `https://` origins; wildcard `*` is rejected. |
| `DISABLE_SESSION_AUTH` | Must be `false` | Session authentication cannot be disabled in production. |

### CLI Validation & Redacted Support Dump

Validate your environment without starting the HTTP listener:

```bash
pnpm --filter grat-server config:validate
```

Print a redacted configuration and schema dump for support diagnostics (all secrets, API keys, and embedded URL credentials are replaced with `[REDACTED]`):

```bash
npx tsx apps/server/src/config.ts --dump-config
```

The same redacted snapshot and environment schema are exposed at runtime on `GET /api/config/diagnostics`.
