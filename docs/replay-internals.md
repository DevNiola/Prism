# Replay Engine Internals

This document describes the internals of Prism's replay engine: the execution sandbox, historical ledger state reconstruction, diff semantics, resource profiling, and the trace granularity model. It is intended for contributors working on the replay pipeline and for advanced users building tooling on top of the replay API.

---

## Table of Contents

1. [Overview](#overview)
2. [Replay Request Flow](#replay-request-flow)
3. [Execution Sandbox](#execution-sandbox)
   - [Capabilities](#capabilities)
   - [Hard Limits](#hard-limits)
   - [Unsupported Operations](#unsupported-operations)
4. [Ledger State Reconstruction](#ledger-state-reconstruction)
   - [Hot Path](#hot-path-recent-ledgers)
   - [Cold Path](#cold-path-historical-ledgers)
   - [Reconstruction Decision](#reconstruction-decision)
   - [Pruning Behavior](#pruning-behavior)
5. [LedgerStateInjector and StateGuard](#ledgerstateinjector-and-stateguard)
6. [Diff Generation Semantics](#diff-generation-semantics)
   - [Key Normalization](#key-normalization)
   - [Value Encoding](#value-encoding)
   - [Change Types](#change-types)
   - [Ordering](#ordering)
7. [Diff Computation Pipeline](#diff-computation-pipeline)
8. [Resource Profiler](#resource-profiler)
9. [Trace Granularity](#trace-granularity)

---

## Overview

The replay engine reconstructs the ledger state at the ledger immediately before a historical transaction and re-executes that transaction inside an instrumented Soroban host. The result is a detailed execution trace, a ledger state diff, and a resource profile — without touching mainnet state.

The three main stages are:

1. **State reconstruction** — Fetch or restore the exact set of ledger entries the transaction read and wrote.
2. **Sandbox execution** — Re-run the host function inside a budget-constrained, trace-instrumented host.
3. **Analysis** — Compute diffs and resource hotspots from the execution result.

---

## Replay Request Flow

```
Client
  │
  │  POST /replay  { transaction_xdr, ledger_sequence }
  ▼
┌──────────────────────────────────────────────────────┐
│  Replay Worker                                       │
│                                                      │
│  1. Deserialize InvocationInput from XDR fields      │
│  2. Determine reconstruction path (hot vs cold)      │
│  3. Fetch ledger entries → LedgerState               │
│  4. Construct Budget from cpu_instructions_limit     │
│  5. invoke_host_function_with_trace_hook(...)        │
│  6. Collect SandboxResult (final_state + events)     │
│  7. compute_diff(pre_state, result) → StateDiff      │
│  8. extract_host_function_hotspots(...) → Hotspots   │
└──────────────────────────────────────────────────────┘
  │
  │  Response: { trace, diff, hotspots }
  ▼
Client
```

The worker runs in a Tokio task pool. Each replay is fully independent; no shared mutable state exists between concurrent replays.

---

## Execution Sandbox

### Capabilities

The sandbox wraps `soroban_env_host::e2e_invoke::invoke_host_function_with_trace_hook`. It supports the full Soroban host function surface that was available at the `protocol_version` recorded in `InvocationInput`, including:

- Contract-to-contract calls (cross-contract invocation)
- Token interface (SAC transfers, approvals, balances)
- Cryptographic host functions (hash, verify, recover)
- Authorization context evaluation (auth entries injected from `auth_entries_xdr`)
- Ledger entry reads from the pre-loaded `LedgerState`
- Deterministic pseudo-random operations (seeded from the recorded transaction context)

The trace hook fires on every host function call and return, capturing the full call tree.

### Hard Limits

| Resource | Limit | Source |
|---|---|---|
| CPU instructions | `cpu_instructions_limit` from `InvocationInput` | Copied from the original mainnet transaction's resource footprint |
| Memory bytes | `mem_cost_params` from `InvocationInput` | Copied from the original transaction |
| Ledger entry reads | `read_only_keys` + `read_write_keys` count | Declared in the original transaction's `SorobanResources` |
| Ledger entry writes | `read_write_keys` count | Declared in the original transaction's `SorobanResources` |

The CPU and memory budgets are set to the exact values from the original mainnet transaction. This guarantees that any transaction that succeeded on mainnet will never be cut short by budget exhaustion during replay. If the original transaction failed due to budget exhaustion, the replay will fail at the same point.

The budget is constructed via `soroban_env_host::budget::Budget` and passed to the host before invocation.

### Unsupported Operations

The following operations behave differently during replay compared to live execution, or are not supported:

| Operation | Behavior in Sandbox |
|---|---|
| **Network I/O** | Not available. The host cannot make outbound connections. Any host function that would trigger network access is not wired up. |
| **Ledger entry fetches beyond the declared footprint** | Fail. The sandbox only has the entries present in `LedgerState.entries`. Reads for undeclared keys return not-found, matching the behavior enforced by validators on mainnet. |
| **Current ledger timestamp** | Injected from `InvocationInput.timestamp`, not from a live clock. The value is frozen at the recorded value. |
| **Current ledger sequence** | Injected from `InvocationInput` (`ledger_sequence`). |
| **Base reserve** | Fixed at `BASE_RESERVE_STROOPS` (5,000,000 stroops). This constant is not re-fetched from the network; it matches the protocol-level constant used at the time of the original transaction. |
| **TTL extension** | TTL values are injected from `InvocationInput.ttl_by_key`. TTL extension writes are recorded in the diff but have no effect on the injected state. |
| **Events emitted to the network** | Captured in the trace but not broadcast anywhere. |
| **Footprint enforcement** | Read keys not in `read_only_keys` or `read_write_keys` are treated as not-found (same as mainnet validators). |
| **WASM upload / `Wasm` LedgerEntry creation** | The entry must already exist in `LedgerState.entries`. The sandbox does not support fetching WASM blobs on demand. |

---

## Ledger State Reconstruction

`LedgerState` is the central data structure for a replay:

```
LedgerState {
    ledger_sequence:     u32,
    entries:             HashMap<String, Vec<u8>>,   // base64(LedgerKey XDR) → raw LedgerEntry XDR
    reconstruction_path: ReconstructionPath,
    invocation:          InvocationInput,
}
```

`InvocationInput` carries all fields needed to configure the host: `host_function_xdr`, `resources_xdr`, `source_account_xdr`, `auth_entries_xdr`, `read_only_keys`, `read_write_keys`, `ttl_by_key`, `cpu_cost_params`, `mem_cost_params`, `network_id`, `protocol_version`, `timestamp`, `base_reserve`, `min_temp_entry_ttl`, `min_persistent_entry_ttl`, `max_entry_ttl`, and `cpu_instructions_limit`. All XDR fields are pre-encoded before being passed to `soroban-env-host`.

### Hot Path (Recent Ledgers)

**Condition:** `tip_ledger_sequence − target_ledger_sequence < 50_000` (the `HOT_PATH_THRESHOLD`).

```
ReconstructionPath::HotPath
```

The reconstructor calls Soroban RPC `getLedgerEntries` with the `read_only_keys` and `read_write_keys` from the transaction's `SorobanResources`. The RPC node returns the entry values as they exist at the current ledger tip.

For recent transactions this is accurate because the Soroban RPC node retains full ledger entry history within its retention window (~50k ledgers on a typical archive node). Entries that have been evicted or deleted since the transaction will not match the original values; this is a known limitation of the hot path.

Advantages: low latency, no additional infrastructure.

### Cold Path (Historical Ledgers)

**Condition:** `tip_ledger_sequence − target_ledger_sequence ≥ 50_000`.

```
ReconstructionPath::ColdPath
```

For older transactions the Soroban RPC node no longer holds the entry values from that point in history. The reconstructor falls back to Stellar History Archives combined with Captive Core:

1. Download the ledger checkpoint bucket files from the History Archive that covers `ledger_sequence`.
2. Spin up an ephemeral Captive Core instance to apply buckets and replay ledger closes up to `ledger_sequence − 1`.
3. Extract the required ledger entries from the resulting in-memory ledger state.
4. Shut down Captive Core.

This path is slower (seconds to minutes depending on archive proximity and checkpoint distance) but accurate for any ledger that exists in the History Archive.

### Reconstruction Decision

```
                      ┌─────────────────────────────────┐
                      │  Is (tip − target) < 50,000?    │
                      └─────────────┬───────────────────┘
                                    │
               YES ─────────────────┤──────────────── NO
               │                                        │
               ▼                                        ▼
  ┌────────────────────────┐           ┌──────────────────────────────┐
  │  HotPath               │           │  ColdPath                    │
  │                        │           │                              │
  │  Soroban RPC           │           │  History Archive download    │
  │  getLedgerEntries      │           │  + Captive Core replay       │
  │  (low latency)         │           │  (slower, fully historical)  │
  └────────────┬───────────┘           └───────────────┬──────────────┘
               │                                        │
               └───────────────┬────────────────────────┘
                               ▼
                    ┌──────────────────────┐
                    │  LedgerState.entries │
                    │  HashMap<b64Key, XDR>│
                    └──────────────────────┘
```

### Pruning Behavior

Ledger entries are stored only for the duration of a single replay request. There is no persistent ledger entry cache between requests. The `LedgerState` struct is dropped at the end of the replay worker task, releasing all fetched entry data.

Implications:
- Consecutive replays of the same transaction each pay the full reconstruction cost.
- No stale entry data can leak between unrelated replay requests.
- TTL-expired entries present in the fetched state are included as-is; the sandbox does not enforce expiry independently.

---

## LedgerStateInjector and StateGuard

`LedgerStateInjector` allows callers to override specific ledger entries before execution — the primary mechanism for "what-if" replay scenarios (e.g., replaying a transaction with a modified contract state or a different token balance).

```
LedgerStateInjector {
    overrides: HashMap<String, Vec<u8>>   // base64(LedgerKey XDR) → raw LedgerEntry XDR bytes
}
```

Calling `injector.apply(ledger_state)` does the following:

1. For each key in `overrides`, save the original value from `ledger_state.entries` (or record its absence).
2. Write the override value into `ledger_state.entries`.
3. Return a `StateGuard` that holds the saved originals.

`StateGuard` is an RAII guard. When it is dropped, it automatically restores `ledger_state.entries` to the original values recorded in step 1 — removing any injected entries that did not previously exist and writing back any that were replaced.

```
StateGuard::restore()   // explicit early restoration
// or:
drop(guard)             // implicit restoration on scope exit
```

This pattern ensures that "what-if" execution cannot corrupt the base `LedgerState`, regardless of whether the sandbox execution panics, returns an error, or succeeds normally.

Typical usage:

```rust
let injector = LedgerStateInjector { overrides: my_overrides };
let guard = injector.apply(&mut ledger_state);
let result = sandbox.execute(&ledger_state, &invocation)?;
drop(guard); // ledger_state is now restored to its pre-injection values
```

---

## Diff Generation Semantics

After sandbox execution, `compute_diff(pre_state, result)` compares `pre_state.entries` against `result.final_state` and returns a `StateDiff` — a list of `LedgerEntryDiff` records.

```
LedgerEntryDiff {
    key:         String,          // normalized human-readable key
    before:      Option<String>,  // hex-encoded raw XDR bytes, None if Created
    after:       Option<String>,  // hex-encoded raw XDR bytes, None if Deleted
    change_type: ChangeType,      // Created | Updated | Deleted | Unchanged
}
```

### Key Normalization

Raw keys in `LedgerState.entries` are base64-encoded XDR `LedgerKey` values. Before appearing in a diff, each key is passed through `normalize_ledger_key` (defined in `state.rs`), which decodes the base64, deserializes the XDR, and formats the result as a human-readable string — for example:

```
Contract(CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4)
Account(GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4CQCS3EXWNIJXS3BQVSB)
ContractData(CAAAA..., key=U3ltYm9s, durability=Persistent)
```

The normalized key is used only in the diff output. Internally (in `LedgerState.entries` and `SandboxResult.final_state`) the base64 XDR form is always used.

### Value Encoding

Both `before` and `after` values are `hex::encode` of the raw `LedgerEntry` XDR bytes. No schema-aware decoding is applied at the diff layer. Callers that need structured values should decode the hex string as a `LedgerEntry` XDR.

### Change Types

The differ iterates every key in `pre_state.entries` and every key in `result.final_state`:

| Condition | `change_type` | `before` | `after` |
|---|---|---|---|
| Key in pre, same value in final | `Unchanged` | Some(hex) | Some(hex) |
| Key in pre, different value in final | `Updated` | Some(hex) | Some(hex) |
| Key in pre, absent from final | `Deleted` | Some(hex) | None |
| Key absent from pre, present in final | `Created` | None | Some(hex) |

An `Unchanged` entry is included in the diff to give a complete view of every entry the transaction touched. Callers that only care about mutations can filter to `Updated`, `Created`, and `Deleted`.

### Ordering

Diff entries are not guaranteed to follow any particular ordering. The underlying iteration is over a `HashMap`. Callers that require a stable order should sort by `key` after receiving the diff.

---

## Diff Computation Pipeline

```
  pre_state.entries                    result.final_state
  HashMap<b64Key, XDR>                 HashMap<b64Key, XDR>
         │                                      │
         └──────────────┬───────────────────────┘
                        ▼
            ┌───────────────────────┐
            │  For each key in      │
            │  pre_state.entries:   │
            │                       │
            │  present in final?    │
            │   yes → same value?   │
            │         yes → Unchanged│
            │         no  → Updated │
            │   no  → Deleted       │
            └──────────┬────────────┘
                       │
                       ▼
            ┌───────────────────────┐
            │  For each key in      │
            │  final_state NOT in   │
            │  pre_state:           │
            │    → Created          │
            └──────────┬────────────┘
                       │
                       ▼
            ┌───────────────────────┐
            │  normalize_ledger_key │
            │  (base64 XDR → str)   │
            │                       │
            │  hex::encode values   │
            └──────────┬────────────┘
                       │
                       ▼
                  StateDiff
            Vec<LedgerEntryDiff>
```

---

## Resource Profiler

`extract_host_function_hotspots(events, total_cpu, total_memory)` processes the ordered list of `TraceEvent`s from the sandbox and returns `Vec<ResourceHotspot>`, one entry per distinct host function name.

**Algorithm:**

A `call_stack: Vec<(func_name, start_cpu, start_mem)>` is maintained as events are processed in order:

- On `TraceEvent::HostFunctionCall { name, cpu_at_entry, mem_at_entry }`: push `(name, cpu_at_entry, mem_at_entry)` onto the stack.
- On `TraceEvent::HostFunctionReturn { cpu_at_return, mem_at_return }`: pop the top of the stack and compute:
  - `cpu_diff = cpu_at_return − start_cpu`
  - `mem_diff = mem_at_return − start_mem`
  - Accumulate into `FnStats { call_count, total_cpu, total_mem }` keyed by function name.

If the call stack is non-empty after all events are processed (indicating calls interrupted by budget exhaustion or a trap), the remaining frames use `total_cpu` and `total_memory` as their `cpu_at_return` / `mem_at_return` values.

**Output structure:**

```
ResourceHotspot {
    function_name: String,
    call_count:    u64,
    total_cpu:     u64,     // sum of cpu_diff across all calls to this function
    total_mem:     u64,     // sum of mem_diff across all calls to this function
}
```

Hotspots are reported at function-name granularity. Nested calls each contribute their own `cpu_diff`/`mem_diff` based on the budget meter readings at their own entry and return points, so the numbers reflect the cost of each function's own work (including any host functions it calls further down the stack, since the budget meter is monotonically increasing).

---

## Trace Granularity

Prism traces at the **host function boundary**, not at Rust source lines or WASM bytecode offsets.

**Why:** Production WASM contract blobs have DWARF debug symbols stripped. There are no source-level line mappings available at runtime. Attempting to trace at the instruction or source-line level would yield only raw byte offsets with no useful context.

The host function boundary is the natural observability point for Soroban contracts: every meaningful operation (ledger read, ledger write, cross-contract call, cryptographic operation, token operation) crosses a host function boundary. The trace hook fires on `HostFunctionCall` and `HostFunctionReturn` events, giving a complete call tree at that granularity.

**Trace granularity hierarchy:**

```
contract invocation
  └─ host function call  (e.g., ledger_get_contract_data)
       └─ nested contract invocation
            └─ host function call  (e.g., token_transfer)
                 └─ host function call  (e.g., ledger_put_contract_data)
```

`TraceGranularity` in the codebase reflects this choice: the unit is a host function call frame, not a Rust function, not a WASM opcode, and not a source line.

For contracts compiled with debug symbols (e.g., local development builds), no additional configuration is needed — the trace granularity remains at the host function boundary, and source-level information is not surfaced even when DWARF data is present. This keeps the trace format consistent between development and production replays.
