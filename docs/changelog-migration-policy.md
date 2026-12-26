# Changelog and Migration Policy

This document defines how Prism versions its public surfaces, what constitutes a breaking change, how long consumers have before a breaking change takes effect, and how to write migration notes that appear in the changelog.

---

## Table of Contents

- [Commit Message Conventions](#commit-message-conventions)
- [Version Bump Rules](#version-bump-rules)
- [Breaking-Change Policy](#breaking-change-policy)
  - [CLI Flags and Commands](#cli-flags-and-commands)
  - [Report JSON Schema](#report-json-schema)
  - [WebSocket Protocol](#websocket-protocol)
- [DiagnosticReport Schema Versioning](#diagnosticreport-schema-versioning)
- [Migration Note Template](#migration-note-template)
- [Related Documents](#related-documents)
This document explains how Prism versions its releases, what constitutes a breaking change on each public surface, how long users can expect a deprecation warning before removal, and how release-note authors should document migrations.

Related references:
- [`CHANGELOG.md`](../CHANGELOG.md) — the auto-generated version history
- [`.releaserc.json`](../.releaserc.json) — semantic-release configuration
- [`docs/release-process.md`](release-process.md) — the full release workflow

---

## Commit Message Conventions

Prism uses [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) as the authoritative commit format. The [`@semantic-release/commit-analyzer`](https://github.com/semantic-release/commit-analyzer) plugin reads every commit on `main` and determines the next version automatically.

### Format
Prism uses [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) as its sole source of truth for version bumps and changelog generation. The `@semantic-release/commit-analyzer` plugin reads every commit on `main` and determines the next version automatically.

### Version bump rules

| Commit type | CHANGELOG section | Version bump |
|---|---|---|
| `feat` | **Features** | Minor (`1.x.0`) |
| `fix` | **Bug Fixes** | Patch (`1.0.x`) |
| `perf` | **Performance Improvements** | Patch |
| `revert` | **Reverts** | Patch |
| `docs`, `style`, `refactor`, `test`, `chore`, `ci`, `build` | *(not included)* | None |
| Any type with `BREAKING CHANGE:` in the footer, **or** a `!` after the type | **Breaking Changes** (auto-prepended) | Major (`x.0.0`) |

The `@semantic-release/release-notes-generator` plugin produces the release notes using Angular commit-message sections. If no commit in a release window bumps the version, semantic-release skips the release entirely.

### Commit message anatomy

```
<type>(<scope>): <short description>

[optional body]

[optional footer(s)]
```

### Recognized types

| Type | Description | Version bump |
|------|-------------|--------------|
| `feat` | A new feature visible to users or consumers | **minor** |
| `fix` | A bug fix | **patch** |
| `perf` | A performance improvement with no API change | **patch** |
| `refactor` | Internal restructuring with no behavior change | none |
| `docs` | Documentation changes only | none |
| `chore` | Build process, tooling, dependency updates | none |
| `ci` | CI/CD configuration changes | none |
| `test` | Adding or correcting tests | none |
| `revert` | Reverting a previous commit | patch |

> **Breaking change** — any type may carry a breaking change footer (see below), which always produces a **major** bump regardless of the type prefix.

### Breaking change footer

Append a `BREAKING CHANGE:` footer to the commit body, or add a `!` after the type/scope:

```
feat(cli)!: rename --output-format flag to --format

BREAKING CHANGE: The --output-format flag has been renamed to --format.
Consumers must update their scripts before upgrading to v2.0.0.
```

Both forms are equivalent; the `!` shorthand is preferred for single-line summaries.

### Scopes

Scopes are optional but help readers filter the changelog. Recognized scopes in this repo:

| Scope | Surface |
|-------|---------|
| `cli` | `prism` CLI binary |
| `api` | HTTP REST API / JSON report schema |
| `ws` | WebSocket protocol |
| `replay` | Replay engine |
| `decode` | Decode pipeline |
| `wasm` | WASM bridge / `grat-wasm` package |
| `vscode` | VS Code extension |
| `server` | Backend server |
| `core` | `grat-core` library |
| `docs` | Documentation |
| `ci` | CI/CD |

---

## Version Bump Rules

The release tooling ([`.releaserc.json`](../.releaserc.json)) runs `@semantic-release/commit-analyzer` against all commits since the last release tag and applies the highest bump found:

| Commits present | Next version |
|-----------------|--------------|
| At least one `BREAKING CHANGE` | **major** (`x+1.0.0`) |
| At least one `feat` (no breaking change) | **minor** (`x.y+1.0`) |
| Only `fix` / `perf` / `revert` | **patch** (`x.y.z+1`) |
| None of the above | No release |

The generated changelog is written to [`CHANGELOG.md`](../CHANGELOG.md) by `@semantic-release/changelog` and committed back to `main` with:
[optional body — longer explanation, may span multiple lines]

[optional footers]
BREAKING CHANGE: <description of what breaks and why>
Closes #<issue>
```

**Type** must be one of: `feat`, `fix`, `perf`, `revert`, `docs`, `style`, `refactor`, `test`, `build`, `ci`, `chore`.

**Scope** is optional but strongly encouraged. Use the component name: `cli`, `core`, `wasm`, `server`, `web`, `ws`, `schema`, `auth`, `replay`, `deploy`.

**BREAKING CHANGE footer** triggers a major bump regardless of type. The description after the colon is included verbatim in the changelog's Breaking Changes section and in the release body on GitHub.

### Examples

```
feat(cli): add --max-depth flag to decode command
```
→ minor bump, appears under **Features**.

```
fix(server): prevent duplicate subscribed acknowledgements on reconnect
```
→ patch bump, appears under **Bug Fixes**.

```
feat(schema)!: rename `error_name` to `error_identifier` in DiagnosticReport

BREAKING CHANGE: The `error_name` field in the DiagnosticReport JSON output has
been renamed to `error_identifier`. Consumers reading `--output json` must update
their field references. See the migration note in this release.
```
→ major bump, appears under **Breaking Changes**.

### Release commit

After publishing, semantic-release pushes a commit with:

```
chore(release): <version> [skip ci]
```

The `[skip ci]` trailer prevents an infinite CI loop.
This commit updates `CHANGELOG.md` and is excluded from subsequent analysis by the `[skip ci]` tag and by being typed `chore`.

---

## Breaking-Change Policy

A **breaking change** is any modification that requires consumers to update their code, scripts, or configuration to continue working correctly. This includes removals, renames, type changes, and semantic behavior changes.

### Notice period

Prism follows a **one-major-version deprecation window** for all public surfaces:

1. **Deprecation release** (`vN`): The old interface still works but emits a deprecation warning (CLI: stderr notice; API: `Deprecation` response header; WS: `deprecated` field in the message). The commit footer documents the replacement.
2. **Removal release** (`vN+1`): The deprecated interface is removed in the next major version. A `BREAKING CHANGE:` footer is mandatory.

Emergency security fixes may skip the deprecation window. When they do, the release notes must say so explicitly.

---

### CLI Flags and Commands

**What is covered:** Every flag, subcommand, positional argument, and exit code produced by the `prism` binary.

**Deprecation procedure:**

1. Add a `[deprecated: use --new-flag instead]` note to the flag's `--help` text.
2. Print a warning to `stderr` when the deprecated flag is used:
   ```
   warning: --output-format is deprecated and will be removed in v3.0.0. Use --format instead.
   ```
3. Record the deprecation in `CHANGELOG.md` under a `### Deprecated` heading.
4. In `vN+1`, remove the flag and add a `BREAKING CHANGE:` footer.

**What does NOT require a deprecation window:**

- Adding a new optional flag (additive).
- Changing an internal implementation detail with no observable output change.
- Fixing a flag that was documented as experimental or unstable.

**Exit codes** are part of the public contract. Changes require the full deprecation window.

---

### Report JSON Schema

**What is covered:** The JSON object emitted by `prism decode`, `prism inspect`, and the `/v1/decode` REST endpoint — collectively referred to as `DiagnosticReport`.

**Allowed without a breaking change:**

- Adding a new optional field (consumers must tolerate unknown fields).
- Adding a new enum variant to an existing field when the field is documented as extensible.
- Adding a new top-level array when the array is empty by default.

**Requires a deprecation window:**

- Removing any field.
- Renaming any field.
- Changing the type of any field (e.g., `string` → `object`).
- Changing the meaning of an existing enum variant.
- Reordering fields in a way that breaks positional decoders.

**Deprecation procedure:**

1. Keep the old field present but add a `"_deprecated": true` sibling or a `deprecated_<field>` alias that mirrors the old value.
2. Document the transition in the release notes.
3. Remove the old field in `vN+1`.

---

### WebSocket Protocol

**What is covered:** All message types sent over the `/v1/trace-stream` WebSocket endpoint — message type strings, payload field names, and sequencing semantics.

See [`docs/websocket-protocol.md`](./websocket-protocol.md) for the full message reference.

**Allowed without a breaking change:**

- Adding a new optional field to an existing message type.
- Adding a new message type (clients must ignore unknown types).
- Increasing the precision of a numeric field.

**Requires a deprecation window:**

- Removing a message type.
- Removing or renaming a field within a message type.
- Changing the ordering or timing guarantees of message delivery.
- Changing the authentication or subscription handshake.

**Deprecation procedure:**

1. Add a `"deprecated": true` field to affected messages in `vN`.
2. Announce the removal timeline in the release notes.
3. Remove in `vN+1` with a `BREAKING CHANGE:` footer.

---

## DiagnosticReport Schema Versioning

`DiagnosticReport` carries an explicit `schema_version` field so consumers can branch on the format without inspecting the Prism binary version:

```json
{
  "schema_version": "1",
  "error_category": "budget",
  "error_name": "CPUExceeded",
A *breaking change* is any modification that requires a user to change their invocation, scripts, or integration code to preserve existing behavior. The policy differs by surface because they carry different migration costs.

### Surface 1: CLI flags and subcommand interface

The CLI surface includes all flags documented in [`docs/cli-reference.md`](cli-reference.md): global flags (`--output`, `--network`, `--rpc-url`, `--verbose`, `--save`, `--config-path`, `--quiet`, `--no-color`, `--offline`, `--no-cache`), all subcommand names (`decode`, `trace`, `inspect`, `diff`, `replay`, `whatif`, `batch`, `export`, `history`, `auth`, `clean`, `db`, `serve`, `search-error`, `config:validate`, `completions`), and their positional arguments and flags.

**What counts as breaking:**
- Renaming or removing a flag or subcommand
- Changing the semantics of a flag in an incompatible way (e.g., reversing a boolean default)
- Removing a positional argument or changing its position
- Changing an output format value accepted by `--output`

**Notice period:** At least one full **major version** of deprecation warning before removal.

The deprecated flag or subcommand must:
1. Continue to work without error for the entire deprecation window.
2. Print a human-readable `[DEPRECATED]` warning to stderr on every invocation that uses it. The warning must name the replacement and the planned removal version:
   ```
   [DEPRECATED] --old-flag is deprecated and will be removed in v3.0.0. Use --new-flag instead.
   ```
3. Be listed in the release notes with a migration note (see [Migration Note Template](#migration-note-template) below).
4. Have a `BREAKING CHANGE:` footer in the commit that removes it in the next major.

**Additive changes** (new flags, new subcommands, new accepted values for existing enum flags) are non-breaking and may ship in a minor release.

---

### Surface 2: Report JSON schema (`DiagnosticReport`)

The JSON emitted by `prism --output json` and `prism --output compact` is consumed by CI pipelines, scripts, and downstream tooling. The authoritative Rust type is [`DiagnosticReport`](../crates/core/src/types/report.rs) in `crates/core/src/types/report.rs`.

**Current top-level fields** (as of v1.7.0):

| Field | Type | Stability |
|---|---|---|
| `error_category` | `string` | Stable |
| `error_code` | `number` | Stable |
| `error_name` | `string` | Stable |
| `summary` | `string` | Stable |
| `detailed_explanation` | `string` | Stable |
| `severity` | `"info" \| "warning" \| "error" \| "fatal"` | Stable |
| `root_causes` | `RootCause[]` | Stable |
| `suggested_fixes` | `SuggestedFix[]` | Stable |
| `contract_error` | `ContractErrorInfo \| null` | Stable |
| `transaction_context` | `TransactionContext \| null` | Stable |
| `related_errors` | `string[]` | Stable |
| `cross_contract_attribution` | `FailureAttribution \| null` | Stable |
| `auth_signatures` | `string[]` | Stable |
| `auth_entries` | `AuthEntryInfo[]` | Stable |
| `failing_contract_id` | `string \| null` | Stable |
| `call_chain` | `CallChain \| null` | Stable |
| `call_graph` | `CallGraph \| null` | Stable |
| `resource_diagnostics` | `ResourceDiagnostics \| null` | Stable |
| `operation_index` | `number \| null` | Stable |
| `operation_count` | `number \| null` | Stable |
| `is_first_failure` | `boolean \| null` | Stable |
| `call_depth` | `number \| null` | Stable |
| `nested_reports` | `DiagnosticReport[]` | Stable |
| `protocol_version` | `number \| null` | Stable |
| `learn_more` | `string` | Stable |

**What counts as breaking:**
- Removing a field that was previously always present
- Renaming a field
- Changing a field's type (e.g., `number` → `string`)
- Narrowing an enum value set (removing a `severity` variant)
- Changing the serialization of an existing field (e.g., altering the string format of `error_category`)

**What is not breaking (additive changes):**
- Adding a new optional field (`#[serde(skip_serializing_if = "Option::is_none")]`)
- Adding a new variant to an enum that is documented as open (new `severity` values, new `change_type` options)
- Adding new fields to nested types (`SuggestedFix`, `RootCause`, etc.) when they are optional

**Notice period:** At least one full **major version** of deprecation before a stable field is removed or renamed.

During the deprecation window:
1. The old field is kept in the output alongside the new field under its new name.
2. The Rust field is annotated with `#[deprecated]` or a doc comment marking it as superseded.
3. The release notes for the deprecating release must include a migration note.

**Schema versioning guidance:**

Prism does not currently emit a top-level `schema_version` field. When the schema reaches a point where breaking changes are unavoidable in a single major release, add a `schema_version` field as the first key in the JSON output:

```json
{
  "schema_version": 2,
  "error_category": "...",
  ...
}
```

### Rules

| Rule | Detail |
|------|--------|
| `schema_version` is a **string integer** | Avoids JSON number precision issues for large future values. |
| Additive changes keep the same version | Adding new optional fields does not increment `schema_version`. |
| Structural changes increment the version | Any removal, rename, or type change bumps `schema_version` by 1. |
| Old versions are supported for one major release | The server may serve `schema_version: "1"` responses when a consumer sends `Accept-Schema-Version: 1`. |
| The current version is always the default | Omitting `Accept-Schema-Version` returns the latest `schema_version`. |

### Requesting a specific schema version (REST)

```http
GET /v1/decode/TXHASH
Accept-Schema-Version: 1
```

### Requesting a specific schema version (CLI)

```bash
prism decode --schema-version 1 <TX_HASH>
```
Rules for `schema_version`:
- It starts at `1` (backfilled for all pre-versioning releases) or is omitted on v1.
- It increments by 1 for each major release that contains a breaking schema change.
- It does **not** change for additive (minor) schema changes.
- Consumers should treat an absent `schema_version` as `1`.
- The schema version is independent of the Prism semver version — it only advances when the schema itself breaks.

Add `schema_version` to the Rust struct with `#[serde(default = "default_schema_version")]` so that old reports deserialized from disk remain valid.

---

### Surface 3: WebSocket trace stream protocol

The WebSocket protocol served at `ws[s]://<host>:<port>/ws/trace` is documented in full at [`docs/websocket-protocol.md`](websocket-protocol.md). Its public surface is the set of JSON message types and their fields: `subscribe`, `subscribed`, `trace_started`, `trace_node`, `resource_update`, `state_diff_entry`, `trace_completed`, `trace_error`.

**What counts as breaking:**
- Removing a message type
- Renaming the `type` discriminant value of an existing message
- Removing a field that clients depend on from any message
- Changing the type of an existing field
- Changing the event delivery order guarantee (see [Event Order Guarantee](websocket-protocol.md#event-order-guarantee))
- Changing authentication requirements in a way that breaks existing clients

**What is not breaking:**
- Adding a new optional field to an existing message
- Adding a new message type (clients that don't handle it may ignore it)
- Increasing or decreasing the `resource_update` emission interval
- Adjusting the ping/pong keepalive timing (30 s ping, 10 s pong timeout)

**Notice period:** At least one full **major version** of protocol-level deprecation before a message type or field is removed.

During the deprecation window:
1. The deprecated message type or field continues to be sent.
2. A `deprecated_fields` advisory key may be added to affected messages (optional, informational only):
   ```json
   {
     "type": "trace_node",
     "_deprecation_notice": "The `cpu_instructions` field will be removed in v3.0.0. Use `resource_update` for budget data."
   }
   ```
3. The protocol version is documented in a `X-Prism-Protocol-Version` HTTP header on the WebSocket upgrade response. Breaking protocol changes increment this value.

**Protocol versioning:**

The trace stream protocol follows its own integer version, independent of the Prism semver version. The current protocol version is **1**. The server emits the protocol version as an HTTP response header during the WebSocket upgrade:

```
HTTP/1.1 101 Switching Protocols
X-Prism-Protocol-Version: 1
```

Clients that need to handle multiple server versions should read this header before the first message and branch accordingly.

---

## Migration Note Template

When a release contains a breaking change or deprecation, include a **Migration** section in the release notes. Copy and fill in the template below.

````markdown
### Migration: <Short description of what changed>

**Affects:** <!-- CLI / JSON schema / WS protocol — pick all that apply -->
**Removed in:** <!-- vX.0.0 -->
**Deprecated since:** <!-- vY.0.0, or "this release" if no prior warning -->

#### What changed

<!-- One paragraph describing the old behavior and the new behavior. -->

#### Before

```bash
# or JSON / code snippet showing the old usage
Every release that introduces a deprecation or a breaking change must include a migration note in the GitHub Release body and in `CHANGELOG.md`. Use this template as a starting point:

```markdown
### ⚠️ Migration: <Short description of the change>

**Surface:** CLI flags | JSON schema | WebSocket protocol  
**Removed / changed in:** v<X.0.0>  
**Deprecated since:** v<X-1.0.0>

#### What changed

<One or two sentences describing the old behavior and the new behavior.>

#### Who is affected

<Describe which users, scripts, or integrations need to act. Be specific — if the
change only affects `--output json` consumers, say so.>

#### Before

```<language>
<Code or invocation showing the old, now-broken usage.>
```

#### After

```bash
# or JSON / code snippet showing the new usage
```

#### Steps to migrate

1. <!-- Step 1 -->
2. <!-- Step 2 -->

#### Why this changed

<!-- Brief rationale — helps consumers understand it was intentional. -->
````

---

## Related Documents

- [`CHANGELOG.md`](../CHANGELOG.md) — auto-generated version history
- [`.releaserc.json`](../.releaserc.json) — semantic-release plugin configuration
- [`docs/release-process.md`](./release-process.md) — full release checklist, tagging, and publishing steps
- [`docs/websocket-protocol.md`](./websocket-protocol.md) — WebSocket message reference
```<language>
<Code or invocation showing the correct new usage.>
```

#### Migration steps

1. <Step one — usually "find all places you use X".>
2. <Step two — replace or update.>
3. <Step three — verify (e.g., re-run your CI pipeline).>

#### Automated assistance

<Optional. If a sed one-liner, codemod, or script can handle most cases, include it here.>
```

**Guidelines for filling in the template:**

- Write "Before" and "After" examples for every affected surface (CLI invocation, JSON consumer code, WebSocket client code) that might need updating.
- If the change affects the JSON schema, include a minimal JSON snippet showing the old and new structure.
- If a compatibility shim is available (e.g., the old flag is aliased to the new one), state its removal timeline explicitly.
- Keep the migration note in the release body even after the deprecated surface is removed — users upgrading across multiple major versions need the full history.

---

## Deprecation Checklist for Contributors

When you open a PR that deprecates or removes something on a public surface:

- [ ] The PR title uses `feat!:` or `fix!:` (or includes `BREAKING CHANGE:` in the footer) so semantic-release generates a major bump.
- [ ] The old behavior is preserved and emits a deprecation warning (CLI: stderr; WS: `_deprecation_notice` advisory field).
- [ ] A migration note using the template above is included in the PR description under a `## Migration` heading.
- [ ] The affected surface's section in `docs/cli-reference.md` or `docs/websocket-protocol.md` is updated to mark the deprecation.
- [ ] If it is a schema change, the Rust struct in `crates/core/src/types/report.rs` has a doc comment explaining the supersession and the target removal version.
- [ ] The issue or PR number that introduced the original behavior is referenced so reviewers can assess the deprecation window.

---

## Stability Tiers

Not every Prism output is subject to the full deprecation policy. The table below defines which surfaces carry which guarantees.

| Surface | Stability | Policy applies |
|---|---|---|
| `--output json` (`DiagnosticReport`) | **Stable** | Full policy — one major version notice |
| `--output compact` | **Stable** | Full policy |
| `--output human` | **Best-effort** | May change without notice; not for machine consumption |
| `--output short` | **Best-effort** | May change without notice |
| CLI flags and subcommands | **Stable** | Full policy |
| WebSocket message types and fields | **Stable** | Full policy |
| REST API (`/v1/...`) endpoints | **Stable** | Full policy |
| OpenAPI spec at `/v1/openapi.json` | **Stable** | Full policy |
| Internal Rust crate APIs (`grat-core`) | **Unstable** | No policy; semver covers the CLI and JSON output, not the library API |
| WASM bindings (`@grat-soroban/grat-wasm`) | **Beta** | Best-effort; breaking changes in minor versions until `1.0.0` |

---

## Cross-References

| Document | Purpose |
|---|---|
| [`CHANGELOG.md`](../CHANGELOG.md) | Generated version history with Features / Bug Fixes sections |
| [`.releaserc.json`](../.releaserc.json) | semantic-release plugin chain: commit-analyzer → release-notes-generator → changelog → github → git |
| [`docs/release-process.md`](release-process.md) | Manual steps for tagging, publishing crates, WASM, and the VS Code extension |
| [`docs/websocket-protocol.md`](websocket-protocol.md) | Full WebSocket message reference |
| [`docs/cli-reference.md`](cli-reference.md) | Complete CLI flag and subcommand reference |
| [`crates/core/src/types/report.rs`](../crates/core/src/types/report.rs) | Authoritative Rust definition of `DiagnosticReport` |
