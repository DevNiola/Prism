# Replay Engine Internals

## Overview

The replay engine reconstructs historical ledger state and re-executes
transactions in an instrumented sandbox to produce execution traces.
It underpins both Tier 2 (trace) and Tier 3 (time-travel / what-if) diagnostics.

The five source modules live in `crates/core/src/replay/`:

| Module | Responsibility |
|---|---|
| `state.rs` | Fetches ledger entries and builds `LedgerState` |
| `sandbox.rs` | Runs the instrumented `soroban-env-host` invocation |
| `differ.rs` | Computes pre/post ledger entry diffs |
| `profiler.rs` | Derives CPU/memory hotspots from trace events |
| `trace.rs` | Assembles the hierarchical invocation tree |

---

## Two-Path State Reconstruction

Replay begins by fetching the transaction envelope and the ledger state it
observed at consensus time.  Which path is taken depends on how old the
transaction is.

### Hot path (recent transactions — age ≤ 50 000 ledgers)

1. `getTransaction` retrieves the envelope, ledger sequence, and resource
   declarations from the Soroban RPC node.
2. `getLedgerEntries` fetches current on-chain data for every key in the
   transaction's declared footprint **plus** three network config settings:
   `ContractCostParamsCpuInstructions`, `ContractCostParamsMemoryBytes`, and
   `StateArchival`.
3. The close time of the transaction's ledger is approximated by the latest
   ledger's close time (the only observable difference: time-sensitive contract
   logic using `ledger_timestamp()` may see a slightly newer value than it did
   at consensus).
4. The base reserve (`5 000 000 stroops`) is a protocol constant; it is not
   fetched from the network.

> **Known limitation.** When a footprint key did not exist on-chain at the
> time of execution (e.g. storage a contract created for the first time), that
> key is simply absent from `getLedgerEntries`.  The sandbox handles missing
> keys correctly: it treats them as "does not exist yet" and lets the contract
> create them.

### Cold path (archived transactions — age > 50 000 ledgers)

Cold-path reconstruction from Stellar History Archives + Captive Core is **not
yet implemented**.  Attempting to replay a transaction older than 50 000 ledgers
returns an explicit error:

```
Cold-path (archived) ledger reconstruction for ledger N is not yet implemented
— only transactions within the last 50 000 ledgers can be replayed
```

The two paths produce identical `LedgerState` shapes, so the sandbox and all
downstream components are path-agnostic.

---

## Execution Sandbox

### What the sandbox does

The sandbox wraps `soroban_env_host::e2e_invoke::invoke_host_function_with_trace_hook`
with a custom `TraceHook` closure.  Before each hook call the closure reads the
running CPU-instruction and memory-byte counters from the host's `Budget` and
stamps them onto the event.

### Sandbox limits

| Resource | Limit | Source |
|---|---|---|
| CPU instructions | Exactly the value declared in `SorobanResources.instructions` for the original transaction | Fetched from the transaction envelope |
| Memory bytes | 500 MiB fixed ceiling | Constant in `sandbox.rs` (`MEM_BYTES_CEILING`) — deliberately generous so tracing is never cut short by an artificial memory limit |

A transaction that succeeded on mainnet with its original instruction budget
will never be cut short during replay.  Setting the CPU limit to the recorded
value is what makes replay deterministic.

### What is not supported

- **Transactions older than 50 000 ledgers** — cold-path state reconstruction
  is not implemented.
- **Non-Soroban operations** — `InvokeHostFunction` operations are the only
  supported operation type; classic Stellar operations return an error.
- **Pre-Soroban V0 transaction envelopes** — `TransactionV0` envelopes predate
  Soroban and cannot invoke a host function.
- **Fee-bump outer transaction metadata** — the outer fee-bump envelope is
  unwrapped transparently; the inner transaction is replayed.
- **DWARF-level source line traces** — production WASM blobs have debug symbols
  stripped.  Granularity is at the host function boundary, not Rust source lines.

### Trace granularity

Events are captured at the host function boundary:

```
contract invocation → host function call → nested invocation
```

Each `TraceEvent` carries:

- `event_type` — one of `InvocationStart`, `InvocationEnd`, `HostFunctionCall`,
  `HostFunctionReturn`, `StorageRead`, `StorageWrite`, `AuthCheck`, `EventEmit`,
  `BudgetCheckpoint`.
- `timestamp_us` — microseconds elapsed since sandbox start (wall clock).
- `data` — a JSON object with event-specific fields plus the running
  `cpu_insns` and `mem_bytes` counters at the moment the hook fired.

### What-if / state injection

`LedgerStateInjector` overrides specific ledger entries before sandbox
execution and restores the originals afterward via a RAII `StateGuard`.
This powers "what-if" re-simulation: callers override one or more entries,
run the sandbox, and get back a full `SandboxResult` without permanently
mutating the base `LedgerState`.

---

## Replay Request Flow

```
                       ┌──────────────────────────────────┐
                       │       reconstruct_state()        │
                       │  (state.rs)                      │
                       │                                  │
         age ≤ 50k     │  getTransaction  ─► envelope     │
        ─────────────► │  getLedgerEntries ─► entries     │
         ledgers       │  network config   ─► cost params │
                       └────────────────┬─────────────────┘
                                        │ LedgerState
                                        ▼
                       ┌──────────────────────────────────┐
                       │   execute_with_tracing()         │
                       │  (sandbox.rs)                    │
                       │                                  │
                       │  build Budget from cost params   │
                       │  build LedgerInfo                │
                       │  invoke_host_function_with_      │
                       │    trace_hook()                  │
                       │  collect TraceEvents             │
                       └────────────────┬─────────────────┘
                                        │ SandboxResult
                              ┌─────────┴──────────┐
                              ▼                     ▼
              ┌───────────────────────┐  ┌─────────────────────┐
              │   compute_diff()      │  │  build_trace_tree() │
              │  (differ.rs)          │  │  (trace.rs)         │
              └──────────┬────────────┘  └──────────┬──────────┘
                         │ StateDiff                 │ TraceTree
                         └──────────────┬────────────┘
                                        ▼
                       ┌──────────────────────────────────┐
                       │   generate_profile()             │
                       │  (profiler.rs)                   │
                       │                                  │
                       │  hotspots + resource totals      │
                       └──────────────────────────────────┘
```

---

## Diff Generation

`differ.rs` computes a `StateDiff` by comparing `LedgerState.entries` (the
pre-execution snapshot) against `SandboxResult.final_state` (which the sandbox
updates from `invoke_result.ledger_changes`).

Each `LedgerEntryDiff` has:

- `key` — a canonical human-readable string produced by `normalize_ledger_key()`.
- `before` / `after` — hex-encoded raw XDR bytes, or `None` for created/deleted
  entries.
- `change_type` — `Created`, `Updated`, `Deleted`, or `Unchanged`.

### Key normalization

`normalize_ledger_key()` decodes the base64-encoded `LedgerKey` XDR and renders
it as `<kind>/<discriminating-fields>`:

| Variant | Format |
|---|---|
| Account | `account/<base32-account-id>` |
| TrustLine | `trustline/<account-id>/<asset>` |
| ContractData | `contract_data/<contract-id>/<key-hex>` |
| ContractCode | `contract_code/<wasm-hash-hex>` |
| ConfigSetting | `config_setting/<id>` |
| Ttl | `ttl/<key-hash-hex>` |
| Other / invalid | `raw/<original-base64>` |

The same XDR bytes always produce the same string, making normalized keys safe
for use as stable diff map keys across runs.

### Ordering

Entries appear in the diff in map-iteration order (not sorted).  Consumers that
need a stable order must sort the `entries` slice themselves.

---

## Key Components

1. **State Reconstructor** (`state.rs`) — Fetches ledger entries and assembles
   the `InvocationInput` and `LedgerState` the sandbox requires.
2. **Execution Sandbox** (`sandbox.rs`) — Modified `soroban-env-host` invocation
   with trace hooks; also hosts `LedgerStateInjector` and `StateGuard` for
   what-if scenarios.
3. **Trace Collector** (`trace.rs`) — Builds a hierarchical invocation tree from
   the flat event stream.
4. **State Differ** (`differ.rs`) — Compares pre/post execution state to produce
   a `StateDiff`.
5. **Resource Profiler** (`profiler.rs`) — Derives per-function CPU/memory
   hotspots from trace events and state-diff byte counts.
