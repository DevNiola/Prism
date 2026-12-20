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

---

## Commit Message Conventions

Prism uses [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) as the authoritative commit format. The [`@semantic-release/commit-analyzer`](https://github.com/semantic-release/commit-analyzer) plugin reads every commit on `main` and determines the next version automatically.

### Format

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

```
chore(release): <version> [skip ci]
```

The `[skip ci]` trailer prevents an infinite CI loop.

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
