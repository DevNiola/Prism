# Caching Architecture

Prism uses a multi-tier caching strategy split across two layers: the **core Rust library** (`crates/core`) and the **Node.js server** (`apps/server`). The core layer handles persistent storage for decoded ledger data, compiled WASM modules, and contract specs. The server layer uses Redis to cache AI-generated responses (decode explanations, error profiles) and avoid redundant LLM calls.

The two layers are independent — they cache different kinds of data and do not share a backend — but they share the same invalidation philosophy: entries are keyed on content (bytecode hash, prompt version + fingerprint) so that changes to underlying data automatically produce cache misses rather than requiring explicit purges.

---

## Tier Overview

```
┌─────────────────────────────────────────────────────────────────────────┐
│                           Consumer Code                                  │
│           (decoder, replayer, spec resolver, AI route handler)           │
└───────┬──────────────────────────────────────────┬───────────────────────┘
        │  Rust core (crates/core)                  │  Node.js server (apps/server)
        ▼                                           ▼
┌───────────────────────────────────┐   ┌──────────────────────────────────┐
│          CacheProvider trait      │   │        Redis Cache Manager        │
│  ┌───────────┐  ┌──────────────┐  │   │  key: grat:cache:{type}:{ver}:   │
│  │MemoryCache│  │  DiskCache   │  │   │       {fingerprint}               │
│  │ (DashMap) │  │   (sled)     │  │   │  TTL: decodeTtl / profileTtl     │
│  └───────────┘  └──────┬───────┘  │   └────────────────┬─────────────────┘
│                         │         │                     │
│           ┌─────────────┘         │          ┌──────────┘
│           ▼                       │          ▼
│  ┌──────────────────┐             │   ┌──────────────────────┐
│  │   AsyncCache     │             │   │  In-Memory Fallback   │
│  │  (wraps Disk,    │             │   │  (Map<string,string>) │
│  │   adds metrics)  │             │   │  circuit breaker only │
│  └──────────────────┘             │   └──────────────────────┘
│                                   │
│  ┌────────────────┐               │
│  │  WasmCache     │               │
│  │ (SHA-256 key,  │               │
│  │  wraps any     │               │
│  │  CacheProvider)│               │
│  └────────────────┘               │
│                                   │
│  ┌────────────────┐               │
│  │  CacheStore    │               │
│  │ (filesystem,   │               │
│  │  LRU eviction, │               │
│  │  categories)   │               │
│  └────────────────┘               │
└───────────────────────────────────┘
```

---

## Core Caches (crates/core/src/cache/)

### 1. MemoryCache

**File:** `crates/core/src/cache/memory.rs`

An in-process cache backed by [`DashMap`](https://docs.rs/dashmap), a concurrent sharded hash map. Data lives on the process heap and is lost when the process exits.

#### When to use

- Repeated lookups within a single CLI invocation or HTTP request lifetime.
- Deserialized structs that are expensive to reconstruct from raw bytes.
- Any case where persistence across restarts is not needed.

#### Properties

| Property | Value |
|---|---|
| Backend | `DashMap<String, Arc<[u8]>>` |
| Serialization | `bincode` |
| Persistence | None — process-lifetime only |
| Thread safety | Lock-free for distinct keys; shard-level locking for the same key |
| Clone cost | Cheap — clones share the same `Arc<DashMap>` |
| Size limit | None — grows to heap limit |

#### Key scheme

Caller-supplied strings. Common patterns:

| Data | Key pattern | Example |
|---|---|---|
| Ledger entry | `"<strkey>:<ledger_seq>"` | `"GABC...XYZ:12345"` |
| Transaction result | Transaction hash (hex) | `"deadbeef..."` |
| Contract spec | Contract ID (strkey) | `"CABC...XYZ"` |

#### TTL

None. Entries live until `clear()` is called or the process exits.

#### Invalidation triggers

- Process exit — entire cache is dropped.
- Explicit `cache.remove(key)` or `cache.clear()` by the caller.
- Taxonomy update — callers that hold a `MemoryCache` for decoded results should call `clear()` after a taxonomy DB update.

#### Sizing guidance

No built-in size limit. Suitable for CLI workloads (short-lived processes) or as an L1 layer in front of `DiskCache`. For long-running server processes, pair it with `DiskCache` and implement a size budget in the calling code, or prefer `AsyncCache`.

```rust
use grat_core::cache::memory::MemoryCache;
use grat_core::cache::provider::CacheProvider;

let cache = MemoryCache::new();
cache.put("ledger:12345:entry", &my_ledger_entry).await?;
let entry: Option<LedgerEntry> = cache.get("ledger:12345:entry").await?;
cache.remove("ledger:12345:entry").await?;
cache.clear().await?;
```

---

### 2. DiskCache

**File:** `crates/core/src/cache/disk.rs`

A persistent cache backed by [`sled`](https://docs.rs/sled), an embedded lock-free B+tree database. Entries survive process restarts.

#### When to use

- Ledger state and transaction results fetched from Stellar RPC — immutable once confirmed, expensive to re-fetch.
- Compiled contract specs from WASM metadata.
- Any data that is slow to obtain but cheap to store, and needs to persist across CLI invocations.

#### Properties

| Property | Value |
|---|---|
| Backend | `sled` embedded B+tree |
| Serialization | `bincode` (with `TtlEntry` wrapper for TTL-aware entries) |
| Persistence | Survives process restarts |
| Async I/O | `tokio::task::spawn_blocking` to avoid blocking the executor |
| Concurrent access | `sled` is internally lock-free; `DiskCache` is `Clone` |
| Size limit | None built-in; use `CacheStore` for size-bounded storage |

#### Default locations

```
Linux:   ~/.cache/grat/disk_cache/
macOS:   ~/Library/Caches/dev.grat.grat/disk_cache/
Windows: C:\Users\<User>\AppData\Local\grat\grat\cache\disk_cache\
```

#### Key scheme

Plain string keys for the `CacheProvider` interface. For ledger-scoped entries, a binary compound key is used internally:

```
<big-endian u32 ledger_sequence>:<key_string>
```

This layout enables efficient prefix scans during `prune_older_than()`.

| Data | Key | Ledger-scoped? |
|---|---|---|
| Ledger entries | `"<strkey>"` | Yes — `Some(ledger_seq)` |
| Transaction results | Transaction hash | No |
| Contract specs | Contract ID | No |
| WASM modules (via WasmCache) | SHA-256 hex | No |

#### TTL

Per-entry TTL via `put_with_ttl`. Each entry stores a `TtlEntry { value: Vec<u8>, expires_at: Option<u64> }` serialized with bincode alongside the payload.

- Lazy eviction: expired entries are detected and discarded on `get`.
- Background eviction: `start_eviction_sweep(cache, interval)` starts a Tokio task that periodically calls `sweep_expired()`.

```rust
// 7-day TTL for a WASM module
cache.put_with_ttl("sha256hex", &compiled, None, Some(Duration::from_secs(7 * 86_400))).await?;

// No TTL — persists until pruned or cleared
cache.put("GABC...XYZ", &ledger_entry, Some(12345)).await?;

// Prune ledger entries older than ledger 50000
cache.prune_older_than(50000).await?;
```

#### Invalidation triggers

| Trigger | Mechanism |
|---|---|
| Ledger sequence pruning | `prune_older_than(seq)` removes all entries with ledger_sequence < seq |
| Explicit removal | `cache.remove(key, ledger_seq)` |
| TTL expiry | Lazy on `get`, or periodic via `start_eviction_sweep` |
| Taxonomy update | Caller must `clear()` or selectively remove affected keys |

#### Sizing guidance

No built-in size cap. For disk-bounded deployments use `CacheStore` instead, or periodically call `prune_older_than` to discard old ledger data. `sled` itself can be tuned via its own configuration (flush frequency, cache size) — see the [sled documentation](https://docs.rs/sled).

---

### 3. WasmCache

**File:** `crates/core/src/cache/wasm.rs`

A content-addressed cache for compiled WebAssembly modules. It wraps any `CacheProvider` and derives cache keys from the **SHA-256 hash of the raw bytecode** rather than from contract identifiers.

#### When to use

When invoking `soroban-env-host` with contract WASM — compilation is expensive and the bytecode rarely changes for a deployed contract.

#### Properties

| Property | Value |
|---|---|
| Key derivation | SHA-256 of raw bytecode bytes → 64-char lowercase hex string |
| Invalidation | Automatic on bytecode change — no explicit invalidation needed |
| TTL | Inherited from backing `CacheProvider`; `WasmCache` itself sets none |
| Backing provider | Any `CacheProvider` (typically `DiskCache` or `MemoryCache`) |

#### Key scheme

```
sha256(bytecode_bytes) → "a3f2d1c8e9..."  (64 hex chars)
```

Two calls with identical bytecode always produce the same key; a one-byte difference in the bytecode produces a completely different key.

#### Invalidation on redeployment

```
Contract C (address A) deployed with bytecode B1:
  key = sha256(B1) = "a3f2..."
  cache["a3f2..."] = compiled_B1

Contract C redeployed (same address A) with bytecode B2:
  key = sha256(B2) = "7c91..."   ← different key
  cache["7c91..."] → None        ← miss: fresh compilation triggered
  cache["7c91..."] = compiled_B2

Old entry "a3f2..." remains until TTL or LRU eviction, but is never served for B2.
```

No explicit invalidation step is needed on redeployment. The old compiled entry ages out naturally.

#### Sizing guidance

Compiled WASM modules are typically 1–50 MB per contract version. For production deployments, back `WasmCache` with `DiskCache` (unlimited, persistent) and optionally set a 7–30 day TTL to reclaim space for contracts that are never redeployed.

```rust
// Back with DiskCache for persistence
let wasm_cache = WasmCache::new(DiskCache::default_location()?);
wasm_cache.put(bytecode, compiled).await?;
let cached: Option<Vec<u8>> = wasm_cache.get(bytecode).await?;
```

---

### 4. CacheStore

**File:** `crates/core/src/cache/store.rs`

A filesystem cache with LRU eviction and category-based directory layout. Used by CLI commands and core modules that need fine-grained control over storage layout and size limits.

#### When to use

- Large raw file storage (WASM blobs, raw transaction bytes) that must stay within a size budget.
- Multi-category storage where different data types need separate directories for clean management.
- Workloads where the simplicity of plain files is preferable to an embedded database.

#### Properties

| Property | Value |
|---|---|
| Backend | Filesystem (one file per cache entry) |
| Serialization | Raw bytes; TTL stored as an 8-byte big-endian header prepended to each file |
| Eviction | LRU — oldest by `atime`/`mtime`; `atime` updated explicitly on `get` |
| Size limit | Configurable `max_size` in MB (or exact bytes via `with_max_size_bytes`) |
| Default size | 512 MB |
| Thread safety | Concurrent reads safe; writes use filesystem atomicity |

#### Categories and directory layout

| Category | Constant | Directory | Contents |
|---|---|---|---|
| WASM blob | `CacheCategory::WasmBlob` | `<cache_dir>/wasm/` | Raw WASM bytecode |
| Contract spec | `CacheCategory::ContractSpec` | `<cache_dir>/spec/` | Parsed ABI specs |
| Ledger entry | `CacheCategory::LedgerEntry` | `<cache_dir>/ledger/<seq>/` | Ledger key-value pairs |
| Transaction result | `CacheCategory::TransactionResult` | `<cache_dir>/tx/` | Raw transaction results |

Ledger-scoped entries are further nested under a directory named by the ledger sequence number, enabling `prune_older_than` to remove entire subtrees efficiently.

#### Key scheme

```
<cache_dir>/<category>/<key>              (non-ledger-scoped)
<cache_dir>/<category>/<ledger_seq>/<key> (ledger-scoped)
```

#### TTL

Per-entry TTL via `put_with_ttl`. The first 8 bytes of each file store a big-endian Unix timestamp (seconds). A value of `0` means no expiry. Lazy eviction on `get`; no background sweep.

#### LRU eviction

When a new entry would cause total usage to exceed `max_size`, the store evicts the file with the oldest `max(atime, mtime)` timestamp until enough space is free. Access timestamps are explicitly updated on each `get` call even when the filesystem disables `atime` updates.

#### Invalidation triggers

| Trigger | Mechanism |
|---|---|
| Ledger sequence pruning | `store.prune_older_than(CacheCategory::LedgerEntry, seq)` |
| Size limit reached | LRU eviction of least-recently-accessed file |
| TTL expiry | Lazy — expired entries removed on `get` |
| Taxonomy update | `store.clear_category(CacheCategory::ContractSpec)` or `store.clear()` |
| Explicit removal | `store.remove(category, key, ledger_seq)` |

#### Sizing guidance

Default 512 MB. For production servers decoding high transaction volumes, 2–10 GB is typical. Adjust via:

```rust
let store = CacheStore::new(PathBuf::from("/data/prism/cache"), 2048)?; // 2 GB
// or in exact bytes:
let store = CacheStore::with_max_size_bytes(PathBuf::from("/data/prism/cache"), 2_147_483_648)?;
```

#### Stats

```rust
let (hits, misses, evictions) = store.stats();
```

---

### 5. AsyncCache

**File:** `crates/core/src/cache/async_cache.rs`

A thin async wrapper around `DiskCache` that adds per-instance metrics and a `get_or_compute` cache-aside helper. It is the preferred interface when callers need observability into cache performance.

#### Properties

| Property | Value |
|---|---|
| Backing store | `DiskCache` (wrapped in `Arc`) |
| Async dispatch | `tokio::task::spawn_blocking` for all `DiskCache` operations |
| Clone behavior | Cheap — all clones share the same `Arc<DiskCache>` and `Arc<CacheMetrics>` |

#### Metrics

`AsyncCache` tracks four `AtomicU64` counters on a shared `CacheMetrics` struct:

| Counter | Type | Meaning |
|---|---|---|
| `total_hits` | `AtomicU64` | Cumulative successful cache reads (key found, not expired) |
| `total_misses` | `AtomicU64` | Cumulative cache reads that returned `Ok(None)` |
| `total_read_duration_micros` | `AtomicU64` | Total microseconds spent in `get` calls (including spawn_blocking overhead) |
| `total_write_duration_micros` | `AtomicU64` | Total microseconds spent in `put` calls |

Metrics are updated atomically with `Ordering::Relaxed` — suitable for monitoring/alerting where precise cross-thread ordering is not required.

```rust
let metrics = async_cache.metrics();
let hits   = metrics.total_hits.load(Ordering::Relaxed);
let misses = metrics.total_misses.load(Ordering::Relaxed);
let read_us  = metrics.total_read_duration_micros.load(Ordering::Relaxed);
let write_us = metrics.total_write_duration_micros.load(Ordering::Relaxed);
```

#### get_or_compute pattern (cache-aside)

```rust
let value = async_cache
    .get_or_compute("my_key", || async {
        // Called only on a cache miss
        expensive_computation().await
    })
    .await?;
```

The pattern is:

```
get("key") → Some(v)  →  return v                (cache hit)
get("key") → None     →  compute()               (cache miss)
                       →  put("key", result)
                       →  return result
```

If `put` fails (e.g. disk full), the computed value is still returned — `put` failures are silently swallowed to avoid propagating storage errors to callers.

#### spawn_blocking rationale

`sled` performs synchronous disk I/O. All `DiskCache` operations are wrapped in `tokio::task::spawn_blocking` so they run on the blocking thread pool without stalling the async executor. `AsyncCache` encapsulates this pattern so callers never need to do it manually.

#### Sizing guidance

Inherits from the underlying `DiskCache`. No separate size limit at the `AsyncCache` level. For bounded storage, build an `AsyncCache` on a `DiskCache` path that is periodically pruned, or run `start_eviction_sweep` for TTL-based cleanup.

---

### 6. CacheProvider Trait

**File:** `crates/core/src/cache/provider.rs`

All async core backends implement this trait, making them interchangeable:

```rust
pub trait CacheProvider: Send + Sync {
    fn get<V>(&self, key: &str) -> impl Future<Output = GratResult<Option<V>>> + Send
    where V: DeserializeOwned + Send;

    fn put<V>(&self, key: &str, value: &V) -> impl Future<Output = GratResult<()>> + Send
    where V: Serialize + Sync;

    fn remove(&self, key: &str) -> impl Future<Output = GratResult<()>> + Send;
    fn clear(&self) -> impl Future<Output = GratResult<()>> + Send;
}
```

**A cache miss is not an error.** `get` returns `Ok(None)` on a miss. `Err` is returned only for backend failures (I/O errors, deserialization mismatches).

---

## Server Cache (apps/server/src/cache/)

### Redis Cache Manager

**File:** `apps/server/src/cache/manager.ts`
**Backend:** Redis via `ioredis` (with in-memory circuit-breaker fallback)

The server cache stores AI-generated results (error decode explanations, error profiles) so that identical requests served within the TTL window do not trigger LLM API calls.

#### Redis client and circuit breaker

**File:** `apps/server/src/redis/client.ts`

The Redis client uses an in-process circuit breaker with three states:

```
CLOSED  →  normal operation; all reads/writes go to Redis
           (trips to OPEN after 3 consecutive failures)

OPEN    →  Redis unreachable; reads/writes fall back to inMemoryStore (Map)
           (after CIRCUIT_RESET_TIMEOUT_MS = 10 s, transitions to HALF_OPEN)

HALF_OPEN  →  next operation tries Redis; success → CLOSED, failure → OPEN
```

The fallback `inMemoryStore` is a `Map<string, { value: string; expiresAt?: number }>` that handles TTL client-side. It is not shared across server instances — distributed consistency is maintained only by Redis.

#### Key scheme

```
grat:cache:{type}:{promptVersion}:{fingerprint}
```

| Segment | Source | Purpose |
|---|---|---|
| `type` | `CacheEntryType` enum | Entry category — `decode`, `explain`, or `profile` |
| `promptVersion` | `PROMPT_VERSION_HASH` (from `prompts.ts`) | Hash of the current prompt template; changes on any prompt edit |
| `fingerprint` | Caller-supplied | Hash of the request content (tx hash + network + request type) |

**Example:** `grat:cache:decode:a1b2c3:7f4e9d`

The prompt version is embedded in the key rather than stored as a field. When a prompt template is updated, `PROMPT_VERSION_HASH` changes, the old keys no longer match, and all old entries effectively expire on the next TTL cycle. No explicit purge is needed.

#### Entry types and TTLs

| Entry type | Description | Default TTL | Env variable |
|---|---|---|---|
| `decode` | AI explanation of a decoded XDR error | 300 s (5 min) | `CACHE_DECODE_TTL` |
| `explain` | Detailed error explanation | 300 s (5 min) | `CACHE_DECODE_TTL` |
| `profile` | Transaction profiling result | 3600 s (1 h) | `CACHE_PROFILE_TTL` |

TTLs are set as Redis `EX` seconds on `SET`. When the TTL expires Redis removes the key automatically; no background sweep is needed server-side.

#### Public API

```typescript
// Store a value
await setCache("decode", fingerprint, jsonString);

// Retrieve a value (returns null on miss or TTL expiry)
const cached: string | null = await getCache("decode", fingerprint);

// Invalidate by exact key
await invalidateByKey("grat:cache:decode:a1b2c3:7f4e9d");

// Invalidate by type + fingerprint (current prompt version only)
await invalidateKey("decode", fingerprint);

// Invalidate across all prompt versions (use after a rollback)
await invalidateEntry("decode", fingerprint);

// Invalidate all entries for a transaction hash (all types, all versions)
await invalidateByTxHash(txHash);

// Clear all entries of one type (e.g. after taxonomy update)
await clearByType("decode");

// Clear the entire AI cache
await clearAll();
```

---

## Observability

### Core: AsyncCache metrics

`AsyncCache.metrics()` returns an `Arc<CacheMetrics>` with four `AtomicU64` fields:

| Metric | Description |
|---|---|
| `total_hits` | Cumulative `get` calls that returned a value |
| `total_misses` | Cumulative `get` calls that returned `None` |
| `total_read_duration_micros` | Total wall-clock time (µs) across all `get` calls |
| `total_write_duration_micros` | Total wall-clock time (µs) across all `put` calls |

Metrics accumulate for the lifetime of the `AsyncCache` instance. To expose them in a Prometheus scrape endpoint, read them on the metrics handler interval and report as counters or gauges.

```rust
let m = cache.metrics();
let hit_rate = {
    let h = m.total_hits.load(Ordering::Relaxed);
    let total = h + m.total_misses.load(Ordering::Relaxed);
    if total == 0 { 0.0 } else { h as f64 / total as f64 }
};
```

### Core: CacheStore stats

```rust
let (hits, misses, evictions) = store.stats();
```

Three `AtomicU64` counters tracking hits, misses, and LRU/TTL evictions.

### Server: in-process stats

**File:** `apps/server/src/cache/manager.ts`

```typescript
// Point-in-time snapshot
const stats: CacheStats = getCacheStats();
// { hits: number, misses: number, sets: number, invalidations: number }

// Hit/miss ratio
const { ratio, hits, misses } = getHitMissRatio();
// ratio is a 4-decimal-place float: hits / (hits + misses), or 0 if no requests

// Reset counters (useful in tests)
resetCacheStats();
```

### Server: Prometheus counters

**File:** `apps/server/src/metrics/index.ts`

| Metric name | Type | Labels | Description |
|---|---|---|---|
| `prism_cache_hits_total` | Counter | — | Total Redis cache hits since process start |
| `prism_cache_misses_total` | Counter | — | Total Redis cache misses since process start |

Incremented in `getCache()` on every hit or miss. Exposed by the `/metrics` endpoint (Prometheus scrape format).

---

## Cross-layer Interaction

The core Rust caches and the server Redis cache operate independently but handle different parts of the same request pipeline:

```
Incoming HTTP request (decode transaction error)
        │
        ▼
Server Redis Cache ──────────────────────────────────────────────────────────┐
  getCache("decode", fingerprint)                                             │
        │                                                                     │
   Cache HIT ───────────────────────────────────────────────────► Return AI  │
        │                                                           result    │
   Cache MISS                                                                 │
        │                                                                     │
        ▼                                                                     │
  grat binary invoked (Rust process)                                          │
        │                                                                     │
        ▼                                                                     │
  AsyncCache.get_or_compute("tx:<hash>:decode")                               │
        │                                                                     │
   Disk HIT  ─────────────────────────────► decoded XDR result               │
        │                                        │                            │
   Disk MISS ─► WasmCache / RPC fetch ──────────┘                            │
        │                                        │                            │
        ▼                                        ▼                            │
  Decoded result returned to server ─────────────────────────────────────────┘
        │
        ▼
  AI explanation generated
        │
        ▼
  setCache("decode", fingerprint, aiResult)  ← store in Redis for next time
```

The two layers are logically separate: the Rust binary caches the raw XDR decoding result; the server caches the AI-generated explanation of that result. A cold start hits both; a warm server hits only the Redis cache.

---

## Invalidation Flows

### Taxonomy update

A taxonomy update changes how XDR error codes are decoded and displayed. After such an update, cached explanations for old taxonomy may be incorrect.

```
Taxonomy DB updated
        │
        ├─► Server: clearByType("decode")   ← removes all decode/explain AI results
        │          clearByType("explain")
        │
        ├─► Core: MemoryCache.clear()        ← removes in-process decoded structs
        │                                       (if held by a running server process)
        │
        └─► Core: CacheStore.clear_category(CacheCategory::ContractSpec)
                   (optional, only if spec format changed)
```

`clearByType` scans for keys matching `grat:cache:{type}:*` and deletes them. It does not affect `profile` entries (transaction profiling does not depend on the error taxonomy).

Ledger data (`DiskCache` ledger-scoped entries, `CacheStore` `LedgerEntry` entries) is **not** affected by a taxonomy update — ledger data is raw and taxonomy-independent.

### Contract redeployment

```
Contract C redeployed with new bytecode B2
        │
        ├─► WasmCache: automatic miss
        │   sha256(B2) ≠ sha256(B1) → different cache key → cache miss
        │   → fresh WASM compilation triggered automatically
        │
        ├─► CacheStore / DiskCache: spec entries for old bytecode remain
        │   but are keyed on the old contract spec content.
        │   New bytecode produces a new spec → new cache key.
        │
        └─► Server Redis: entries keyed on tx hashes remain valid.
            Only entries for transactions that invoked the old code version
            should be purged if the new version changes observable behavior.
            Use: invalidateByTxHash(txHash) for specific transactions.
```

### Ledger sequence pruning

```
Historical ledger data no longer needed beyond ledger N
        │
        ├─► DiskCache: cache.prune_older_than(N)
        │   Removes all entries with ledger_sequence < N via prefix scan
        │   on the internal ledger_index sled tree.
        │
        └─► CacheStore: store.prune_older_than(CacheCategory::LedgerEntry, N)
            Walks <cache_dir>/ledger/<seq>/ directories, removes those with seq < N.
```

### Prompt version change

When a prompt template in `apps/server/src/ai/prompts.ts` is edited, `PROMPT_VERSION_HASH` changes automatically. No explicit cache invalidation is needed: the new prompt version produces keys with a different version segment (`grat:cache:{type}:{newVersion}:{fingerprint}`), so old entries with the old version are never matched. They expire naturally at their TTL.

If an emergency rollback requires purging both old and new versions for a specific entry, use `invalidateEntry(type, fingerprint)`, which scans `grat:cache:{type}:*:{fingerprint}` across all version segments.

---

## TTL Reference

| Tier | Default TTL | Configurable? | Expiry mechanism |
|---|---|---|---|
| `MemoryCache` | None (process lifetime) | No | `clear()` or process exit |
| `DiskCache` | None (persists forever) | Yes — per entry via `put_with_ttl` | Lazy on `get`; periodic via `start_eviction_sweep` |
| `CacheStore` | None (persists forever) | Yes — per entry via `put_with_ttl` | Lazy on `get`; LRU runs on size overflow |
| `WasmCache` | Inherits from backing provider | Indirectly | Delegated to backing `DiskCache` or `MemoryCache` |
| Redis `decode` / `explain` | 300 s | Yes — `CACHE_DECODE_TTL` | Redis built-in TTL (`EX`) |
| Redis `profile` | 3600 s | Yes — `CACHE_PROFILE_TTL` | Redis built-in TTL (`EX`) |
| In-memory fallback (circuit breaker) | Inherits from Redis TTL | No | Client-side timestamp on `Map<string, CacheItem>` |

### Recommended TTLs by data category

| Data | Recommended TTL | Rationale |
|---|---|---|
| Ledger entries | No TTL — prune by ledger sequence | Immutable; use `prune_older_than` |
| Transaction results | No TTL | Transactions are final once confirmed |
| WASM compiled modules | No TTL (or 7–30 days) | Auto-invalidated by bytecode hash; TTL only for storage reclamation |
| Contract specs | No TTL | Derived from WASM; invalidates with bytecode |
| AI decode / explain results | 300 s | Balance freshness against LLM cost |
| AI profile results | 3600 s | Profiling is expensive; results stable over hours |

---

## Sizing Guidance

| Tier | Default limit | Recommended production limit | Notes |
|---|---|---|---|
| `MemoryCache` | None | Depends on process heap budget | Short-lived CLI: typically <100 MB; server processes: add an explicit cap in calling code |
| `DiskCache` | None | No hard limit — prune via ledger sequence | Use on SSDs; `sled` handles its own page cache |
| `CacheStore` | 512 MB | 2–10 GB for active decoders | Increase `max_size` proportionally to transaction volume |
| `AsyncCache` | Inherits `DiskCache` | Same as `DiskCache` guidance | No additional overhead |
| `WasmCache` | Inherits backing provider | 1–5 GB if backed by `DiskCache` | Each compiled contract version: 1–50 MB |
| Redis | Redis instance RAM | Size Redis to hold `(avg_entry_size) × (expected_unique_requests / TTL)` | TTL-based expiry handles reclamation; no manual eviction needed |

---

## Configuration Reference

### Core caches

```rust
// DiskCache at a custom path
let cache = DiskCache::new("/var/cache/prism/sled")?;

// DiskCache at platform default
let cache = DiskCache::default_location()?;

// CacheStore: custom path, 2 GB limit
let store = CacheStore::new(PathBuf::from("/data/prism/cache"), 2048)?;

// CacheStore: exact byte limit
let store = CacheStore::with_max_size_bytes(PathBuf::from("/data/prism/cache"), 2_147_483_648)?;

// AsyncCache wrapping DiskCache
let cache = AsyncCache::new(DiskCache::default_location()?);

// WasmCache backed by DiskCache
let wasm_cache = WasmCache::new(DiskCache::default_location()?);

// Background TTL sweep every 5 minutes
let handle = start_eviction_sweep(disk_cache.clone(), Duration::from_secs(300));
// Stop it when no longer needed:
handle.abort();
```

### Server caches (environment variables)

| Variable | Default | Description |
|---|---|---|
| `REDIS_URL` | `redis://localhost:6379` | Redis connection URL |
| `REDIS_PASSWORD` | — | Inserted into `REDIS_URL` as the password component |
| `CACHE_DECODE_TTL` | `300` | TTL in seconds for `decode` and `explain` entries |
| `CACHE_PROFILE_TTL` | `3600` | TTL in seconds for `profile` entries |

---

## Choosing the Right Backend

| Scenario | Recommended backend |
|---|---|
| Short-lived CLI invocation, single process | `MemoryCache` |
| Persistent decoded results across CLI restarts | `DiskCache` or `AsyncCache` |
| L1/L2 pattern (memory over disk) | `MemoryCache` + `DiskCache` |
| WASM module compilation caching | `WasmCache<DiskCache>` |
| Large raw file storage with size budget | `CacheStore` |
| AI response caching across server replicas | Redis cache manager |
| Custom distributed backend | Implement `CacheProvider` trait |
