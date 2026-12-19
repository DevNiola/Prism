# WASM Bridge

The `crates/wasm` crate compiles the Prism core engine to WebAssembly so the web application can decode Soroban transaction errors entirely in the browser — no server round-trip required. `apps/web/src/lib/wasm.ts` provides a TypeScript wrapper that handles lazy loading, fallbacks, and input validation on top of the raw WASM bindings.

For a complete build and third-party embedding walkthrough, see the [integration guide](guides/integration.mdx).

---

## Overview

```
┌─────────────────────────────────────────────────────────┐
│              Browser / Node.js                          │
│                                                         │
│  import { prettyPrintXdr } from "@/lib/wasm";           │
│  await initWasm();                                      │
│  const json = await prettyPrintXdr(base64, "ScVal");    │
└────────────────────┬────────────────────────────────────┘
                     │  TypeScript bridge (apps/web/src/lib/wasm.ts)
                     ▼
┌─────────────────────────────────────────────────────────┐
│  wasm.ts: initWasm / prettyPrintXdr / validateScVal /   │
│           parseScValJson / decodeError                   │
└────────────────────┬────────────────────────────────────┘
                     │  wasm-bindgen JS glue (/wasm/grat_wasm.js)
                     ▼
┌─────────────────────────────────────────────────────────┐
│          grat-wasm (Rust compiled to WASM)              │
│                                                         │
│  decode_error / decode_xdr / validate_contract_imports  │
│  resolve_contract_error / version / init                │
│         ↓ delegates to grat-core                        │
│  serde-wasm-bindgen → JsValue                           │
└─────────────────────────────────────────────────────────┘
```

The crate acts as a thin adapter: it accepts strings and byte slices from JavaScript, delegates business logic to `grat-core`, and serializes results back to JS objects using `serde-wasm-bindgen`.

---

## Exported API

### Rust exports (`crates/wasm/src/lib.rs`)

All functions annotated with `#[wasm_bindgen]` are callable from JavaScript after the module is initialized.

| Function | Signature | Returns | Status |
|---|---|---|---|
| `init` | `() → void` | — | Stable |
| `decode_error` | `(tx_result_json: &str) → JsValue` | `DiagnosticReport` object | Stable |
| `decode_xdr` | `(xdr_type: &str, bytes: &[u8]) → String` | Pretty-printed JSON string | Stable |
| `validate_contract_imports` | `(wasm_bytes: &[u8]) → JsValue` | Validation result object | Stable |
| `resolve_contract_error` | `(wasm_bytes: &[u8], error_code: u32) → JsValue` | Status object | **Not implemented** |
| `version` | `() → String` | Semver string | Stable |

---

#### `init()`

```rust
#[wasm_bindgen(start)]
pub fn init() {}
```

Runs automatically when the WASM module loads. The `(start)` attribute guarantees it executes before any other export is callable. No explicit call is required from JavaScript.

```js
import init from "/wasm/grat_wasm.js";
await init(); // init() fires automatically; await only needed to know when load completes
```

---

#### `decode_error(tx_result_json: &str)`

```rust
#[wasm_bindgen]
pub fn decode_error(tx_result_json: &str) -> Result<JsValue, JsValue>
```

The primary entry point. Accepts a JSON string describing a failed Soroban transaction and returns a serialized `DiagnosticReport`.

**Input JSON fields:**

| Field | JS type | Required | Description |
|---|---|---|---|
| `errorType` | `string` | Yes | Error category (`"Budget"`, `"Storage"`, `"Auth"`, `"ContractError"`, etc.) |
| `errorCode` | `number` | Yes | Numeric error code |
| `isContractError` | `boolean` | Yes | `true` if the error originated from contract logic |
| `contractId` | `string` | No | Strkey-encoded contract ID |
| `rawData` | `object` | No | Raw XDR result data |
| `diagnosticEventsXdr` | `string[]` | No | Base64-encoded XDR diagnostic events |
| `rootCauses` | `object[]` | No | Pre-computed root causes (overrides auto-analysis) |
| `suggestedFixes` | `object[]` | No | Pre-computed fix suggestions (overrides auto-analysis) |
| `txHash` | `string` | No | Transaction hash |
| `ledgerSequence` | `number` | No | Ledger sequence number |
| `functionName` | `string` | No | Invoked function name |
| `returnValue` | `string` | No | Encoded return value |

**Returns:** A `DiagnosticReport` JS object (serialized via `serde-wasm-bindgen`).

**Throws:** A string exception on parse failure or internal error.

```js
import init, { decode_error } from "/wasm/grat_wasm.js";
await init();

try {
  const report = decode_error(JSON.stringify({
    errorType: "Budget",
    errorCode: 10,
    isContractError: false,
    rawData: {}
  }));
  console.log(report.human_readable);
  console.log(report.suggested_fixes);
} catch (e) {
  // e is a string: "invalid JSON input: ..."
  console.error("decode_error failed:", e);
}
```

> **Note:** The TypeScript bridge wrapper `decodeError()` in `wasm.ts` currently returns a stub `{ status: "not_yet_implemented", txResultXdr }` and does **not** call this WASM function. See [Limitations](#limitations).

---

#### `decode_xdr(xdr_type: &str, bytes: &[u8])`

```rust
#[wasm_bindgen]
pub fn decode_xdr(xdr_type: &str, bytes: &[u8]) -> Result<String, JsValue>
```

Decodes raw XDR bytes into a pretty-printed JSON string.

**Supported `xdr_type` values:**

| Value | Description |
|---|---|
| `"TransactionEnvelope"` | Full transaction envelope |
| `"TransactionResult"` | Transaction result |
| `"TransactionMeta"` | Transaction metadata |
| `"DiagnosticEvent"` | Diagnostic event |
| `"ScVal"` | Soroban contract value |

Any other value throws `"Unsupported Stellar XDR type."`.

**Limits:**
- Maximum payload: **4 MiB**
- Maximum decode depth: **64 levels**

**Returns:** A pretty-printed JSON string.

**Throws:** A string exception for unsupported types, oversized inputs, or malformed XDR.

```js
import init, { decode_xdr } from "/wasm/grat_wasm.js";
await init();

// bytes is a Uint8Array of raw XDR
const json = decode_xdr("ScVal", bytes);
console.log(JSON.parse(json));
```

---

#### `validate_contract_imports(wasm_bytes: &[u8])`

```rust
#[wasm_bindgen]
pub fn validate_contract_imports(wasm_bytes: &[u8]) -> Result<JsValue, JsValue>
```

Inspects a contract WASM binary and checks whether it imports only host functions permitted by the Soroban environment.

**Returns one of:**

```js
// All imports valid
{ valid: true, disallowed: [] }

// Invalid imports found
{
  valid: false,
  disallowed: [{ module: string, name: string, reason: string }],
  taxonomy_ref: "host.wasm.invalid_module"
}
```

**Throws:** A string exception on parse failure.

```js
import init, { validate_contract_imports } from "/wasm/grat_wasm.js";
await init();

const bytes = new Uint8Array(await file.arrayBuffer());
const result = validate_contract_imports(bytes);

if (!result.valid) {
  for (const item of result.disallowed) {
    console.warn(`Disallowed import: ${item.module}::${item.name} — ${item.reason}`);
  }
}
```

---

#### `resolve_contract_error(wasm_bytes: &[u8], error_code: u32)`

```rust
#[wasm_bindgen]
pub fn resolve_contract_error(wasm_bytes: &[u8], error_code: u32) -> Result<JsValue, JsValue>
```

Intended to resolve a numeric contract error code to its human-readable name by inspecting WASM metadata. Currently a placeholder.

**Returns:** `{ status: "not_yet_implemented" }` unconditionally.

```js
const result = resolve_contract_error(wasmBytes, 3);
// { status: "not_yet_implemented" }
```

> **Limitation:** This function is not yet implemented. Do not use it in production logic.

---

#### `version()`

```rust
#[wasm_bindgen]
pub fn version() -> String
```

Returns the crate version from `Cargo.toml`, embedded at compile time via `CARGO_PKG_VERSION`.

```js
import init, { version } from "/wasm/grat_wasm.js";
await init();
console.log(version()); // e.g. "0.3.1"
```

---

### TypeScript bridge (`apps/web/src/lib/wasm.ts`)

The TypeScript bridge provides lazy loading, graceful fallback when WASM is unavailable, and higher-level helpers used by the web app.

| Function / Symbol | Description |
|---|---|
| `initWasm(forceReload?)` | Lazy singleton loader; tries `/wasm/grat_wasm.js`, falls back to stub |
| `reloadWasm()` | Forces a fresh load (`initWasm(true)`) |
| `isWasmLoaded()` | Returns `true` if WASM loaded without error |
| `getWasmError()` | Returns the last init `Error`, or `null` |
| `decodeError(txResultXdr)` | **Stub** — returns `{ status: "not_yet_implemented", txResultXdr }` |
| `prettyPrintXdr(source, type)` | Base64 input → calls `wasm.decode_xdr` → pretty JSON string |
| `readXdrBase64(source)` | Strips whitespace, validates base64, enforces ≤ 4 MiB |
| `validateScVal(value, type)` | Inline validation; returns error string or `null` |
| `parseScValJson(source, type)` | Parses editor fields; `u32`/`i32` → `Number`, `u64`+ → `BigInt.toString()` |
| `setSimulateWasmFailure(simulate)` | Test helper to simulate a load failure |
| `WasmLoadError` | `Error` subclass thrown when WASM is unavailable at call time |

**Types:**

```ts
type StellarXdrType =
  | "TransactionEnvelope"
  | "TransactionResult"
  | "TransactionMeta"
  | "DiagnosticEvent"
  | "ScVal";

type SorobanValueType =
  | "bool" | "u32" | "i32" | "u64" | "i64"
  | "u128" | "i128" | "u256" | "i256"
  | "address" | "bytes" | "string" | "symbol"
  | "vec" | "map" | "void";
```

#### `initWasm(forceReload?: boolean): Promise<unknown>`

Loads the WASM module once and caches the result. Subsequent calls return the cached instance. Pass `true` to bypass the cache and reload.

Internally tries `import("/wasm/grat_wasm.js")`. If that fails, the bridge falls back to a stub so the rest of the app can still function.

```ts
import { initWasm, isWasmLoaded, getWasmError } from "@/lib/wasm";

await initWasm();

if (!isWasmLoaded()) {
  console.warn("WASM unavailable:", getWasmError()?.message);
}
```

#### `prettyPrintXdr(source: string, type: StellarXdrType): Promise<string>`

Accepts a base64-encoded XDR string, decodes it via `readXdrBase64`, then calls `wasm.decode_xdr`. Returns the pretty-printed JSON string.

Throws `WasmLoadError` if `decode_xdr` is not available. Throws `Error` if decoding fails.

```ts
import { initWasm, prettyPrintXdr } from "@/lib/wasm";

await initWasm();
const json = await prettyPrintXdr(base64EncodedXdr, "TransactionMeta");
console.log(json);
```

#### `readXdrBase64(source: string): string`

Strips whitespace from a base64 string and validates it. Throws if:
- The string is not valid base64.
- The decoded byte length exceeds **4 MiB** (`Math.ceil((4 * 1024 * 1024) / 3) * 4` base64 characters).

#### `validateScVal(value: string, type: SorobanValueType): string | null`

Validates a stringified Soroban value for a given type without calling WASM. Returns an error description string on failure, or `null` if valid.

#### `parseScValJson(source: string, type: SorobanValueType): ParsedScVal`

Parses a Soroban value from an editor field:
- `u32` / `i32` → `Number`
- `u64` / `i64` / `u128` / `i128` / `u256` / `i256` → `BigInt.toString()`
- Logs a warning for unsafe integers in `vec` / `map` payloads.

---

## Type Marshalling

The bridge uses [`serde-wasm-bindgen`](https://docs.rs/serde-wasm-bindgen) to convert Rust values to JS objects directly on the JS heap, without an intermediate JSON string round-trip.

| Rust type | JS type | Notes |
|---|---|---|
| `String` | `string` | UTF-8; invalid sequences are replaced |
| `u32`, `i32` | `number` | Safe integer range |
| `u64`, `i64` | `number` | May lose precision above 2⁵³−1; prefer `BigInt` wrappers in callers |
| `f64` | `number` | |
| `bool` | `boolean` | |
| `Option<T>` | `T \| null` | `None` → `null` |
| `Vec<T>` | `Array` | Elements follow the same rules |
| `struct { field: T }` | `{ field: T }` | Field names follow `#[serde(rename)]` attributes |
| `enum Variant(T)` | `{ "Variant": T }` | Default; use `#[serde(tag = "type")]` for tagged unions |
| `HashMap<K, V>` | `object` | Keys must be strings or string-convertible |
| `&[u8]` (input) | `Uint8Array` | Copied into WASM linear memory |

Input strings are passed by reference (`&str`); byte slices (`&[u8]`) are copied from the JS `Uint8Array` into WASM linear memory on each call.

---

## Limitations

### XDR decoding

- **Supported types only.** `decode_xdr` accepts exactly five XDR type strings: `TransactionEnvelope`, `TransactionResult`, `TransactionMeta`, `DiagnosticEvent`, and `ScVal`. Any other value throws `"Unsupported Stellar XDR type."` immediately, without attempting to decode.
- **4 MiB size cap.** Both the Rust `decode_xdr` function and the TypeScript `readXdrBase64` helper reject payloads whose decoded byte length exceeds 4 MiB. The TypeScript check fires before the bytes reach WASM.
- **64-level depth limit.** The XDR decoder aborts if the structure nests deeper than 64 levels.

### Unimplemented functions

- **`resolve_contract_error`** always returns `{ status: "not_yet_implemented" }`. Do not branch on its output for production logic.
- **`decodeError` (TypeScript)** always returns `{ status: "not_yet_implemented", txResultXdr }`. It does not call the Rust `decode_error` export. The underlying Rust function is functional, but the TS bridge has not been wired up yet.

### Threading

- **WASM is not thread-safe.** `JsValue` does not implement `Send`. Do not use `tokio::spawn` or any multi-threaded executor with `JsValue` arguments or return values. All WASM calls must stay on the main thread (or a single worker thread if isolated).

### Async exports

- Rust functions exported via `#[wasm_bindgen]` cannot have an `async` signature directly. Use `wasm_bindgen_futures::future_to_promise` to return a `js_sys::Promise`, which JavaScript can `await`.

---

## Error Surfaces

Errors propagate from Rust to JavaScript as thrown exceptions. The pattern used throughout `lib.rs` is:

```rust
Err(JsValue::from_str("descriptive error message"))
```

`wasm-bindgen` converts an `Err(JsValue)` return value into a thrown JavaScript exception. The thrown value is a plain string (not an `Error` object) unless you explicitly construct one with `js_sys::Error`.

**What this means in practice:**

```js
try {
  decode_xdr("UnknownType", bytes);
} catch (e) {
  // typeof e === "string"
  // e === "Unsupported Stellar XDR type."
}
```

The TypeScript bridge wraps some of these into typed errors. `prettyPrintXdr` re-throws decode failures as `Error` instances, and throws `WasmLoadError` specifically when the WASM module is not loaded.

**Common error strings from the Rust layer:**

| Origin | Error string |
|---|---|
| `decode_xdr` | `"Unsupported Stellar XDR type."` |
| `decode_xdr` | `"XDR payload exceeds 4 MiB limit"` |
| `decode_error` | `"invalid JSON input: ..."` |
| `validate_contract_imports` | `"failed to parse WASM binary: ..."` |
| Any serialization failure | `"serialization error: ..."` |

---

## Integration Snippets

### Browser (ES module)

```html
<!doctype html>
<html>
<head><meta charset="utf-8" /></head>
<body>
<script type="module">
  import init, { decode_xdr, validate_contract_imports, version }
    from "/wasm/grat_wasm.js";

  // Load the WASM module; init() runs automatically via #[wasm_bindgen(start)]
  await init();

  console.log("grat-wasm version:", version());

  // Decode a base64-encoded ScVal
  const base64 = "AAAAAQAAAAE="; // example
  const raw = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  try {
    const json = decode_xdr("ScVal", raw);
    console.log(JSON.parse(json));
  } catch (e) {
    console.error("XDR decode failed:", e);
  }

  // Validate a contract binary
  const response = await fetch("/contracts/my_contract.wasm");
  const bytes = new Uint8Array(await response.arrayBuffer());
  const result = validate_contract_imports(bytes);
  if (result.valid) {
    console.log("Contract imports are valid.");
  } else {
    console.warn("Invalid imports:", result.disallowed);
  }
</script>
</body>
</html>
```

### Node.js (CommonJS)

```js
const { readFileSync } = require("fs");

// wasm-pack --target nodejs produces a CommonJS module
const wasm = require("./pkg/grat_wasm.js");

async function main() {
  // In the nodejs target, init() is called synchronously during require().
  // No explicit await init() is needed, but it is harmless to call it.

  console.log("version:", wasm.version());

  // Decode XDR from a file
  const xdrBytes = readFileSync("./sample.xdr");
  try {
    const json = wasm.decode_xdr("TransactionResult", xdrBytes);
    console.log(JSON.parse(json));
  } catch (e) {
    console.error("decode_xdr error:", e);
  }

  // Validate a contract
  const contractBytes = readFileSync("./my_contract.wasm");
  const result = wasm.validate_contract_imports(contractBytes);
  console.log("valid:", result.valid);
}

main().catch(console.error);
```

### TypeScript bridge (Next.js / Vite)

```ts
import { initWasm, prettyPrintXdr, isWasmLoaded, WasmLoadError } from "@/lib/wasm";

export async function decodeXdrField(base64: string) {
  await initWasm();

  if (!isWasmLoaded()) {
    return { error: "WASM module failed to load" };
  }

  try {
    const json = await prettyPrintXdr(base64, "TransactionMeta");
    return { data: JSON.parse(json) };
  } catch (e) {
    if (e instanceof WasmLoadError) {
      return { error: "WASM unavailable: " + e.message };
    }
    return { error: String(e) };
  }
}
```

---

## Build Reproducibility

### Prerequisites

```bash
# Install wasm-pack (one-time)
curl https://rustwasm.github.io/wasm-pack/installer/init.sh -sSf | sh

# Or via cargo
cargo install wasm-pack

# Ensure the WASM target is present
rustup target add wasm32-unknown-unknown
```

### Build targets

| Target | Use case | Command |
|---|---|---|
| `web` | ES module loaded via dynamic `import()` in a browser | `wasm-pack build --target web --release` |
| `bundler` | Webpack, Vite, or Rollup pipelines | `wasm-pack build --target bundler --release` |
| `nodejs` | Node.js (CommonJS) | `wasm-pack build --target nodejs --release` |
| `no-modules` | Plain `<script>` tags without a bundler | `wasm-pack build --target no-modules --release` |

The web app uses the `web` target. Output lands in `crates/wasm/pkg/`:

| File | Description |
|---|---|
| `grat_wasm_bg.wasm` | Compiled WASM binary |
| `grat_wasm.js` | JS glue (imports / exports / memory init) |
| `grat_wasm.d.ts` | TypeScript type definitions |
| `package.json` | npm package metadata |

### Release vs development

```bash
# Release — enables wasm-opt (Binaryen), strips debug info, full optimizations
wasm-pack build --target web --release

# Development — faster compilation, includes debug symbols, no wasm-opt
wasm-pack build --target web --dev
```

The `--release` build runs `wasm-opt` automatically via `wasm-pack`, which typically reduces binary size by 30–50%.

### `wasm-compat` feature

The `grat-core` crate gates heavy native dependencies (such as `sled` and `reqwest`) behind the `wasm-compat` feature flag. This keeps the WASM binary small and avoids crates that do not support `wasm32-unknown-unknown`.

```toml
# crates/wasm/Cargo.toml
[dependencies]
grat-core = { workspace = true, features = ["wasm-compat"] }
```

Do not remove this feature flag: doing so will likely fail to compile for the WASM target.

### CI workflow

The `wasm-build` GitHub Actions workflow (`.github/workflows/wasm-build.yml`) builds all four targets on every relevant push to verify that the crate compiles cleanly for `wasm32-unknown-unknown`. Check that workflow for the exact `rustup` toolchain version pinned for reproducible builds.

---

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| `the trait Send is not implemented for JsValue` | `JsValue` is not thread-safe | Keep all WASM calls on the main thread; never pass `JsValue` into `tokio::spawn` |
| `error: proc-macro crate is not available for target wasm32` | A proc-macro dependency does not support WASM | Enable the `wasm-compat` feature to exclude the offending dependency |
| `wasm-opt not found` | Missing Binaryen tooling | `wasm-pack` bundles its own `wasm-opt`; ensure `wasm-pack` is up to date (`cargo install wasm-pack --force`) |
| `RuntimeError: unreachable` at runtime | Rust `panic!` reached | Add `console_error_panic_hook` (see below) to surface panic messages in the browser console |
| `WasmLoadError` thrown by TypeScript bridge | `/wasm/grat_wasm.js` not found or failed to parse | Confirm the `wasm-pack` output is copied to `apps/web/public/wasm/` before starting the dev server |
| `"Unsupported Stellar XDR type."` thrown | Passed an XDR type string not in the supported list | Use one of the five supported values: `TransactionEnvelope`, `TransactionResult`, `TransactionMeta`, `DiagnosticEvent`, `ScVal` |
| `"XDR payload exceeds 4 MiB limit"` | Input is too large | Split or truncate the payload before passing it to `decode_xdr` |

### Surfacing panic messages in development

```rust
// crates/wasm/src/lib.rs
#[wasm_bindgen(start)]
pub fn init() {
    #[cfg(debug_assertions)]
    console_error_panic_hook::set_once();
}
```

```toml
# crates/wasm/Cargo.toml
[dependencies]
console_error_panic_hook = { version = "0.1", optional = true }

[features]
default = ["console-panic"]
console-panic = ["dep:console_error_panic_hook"]
```

This prints panic backtraces to the browser's developer console instead of the cryptic `RuntimeError: unreachable`.
