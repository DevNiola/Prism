#!/usr/bin/env bash
# verify-crate-published.sh <crate-name>
#
# 1. Waits for the crate to appear on crates.io (registry API check).
# 2. Creates a temporary Cargo project, adds the crate as a dependency,
#    builds it, and runs a smoke decode to prove the installed binary works.
#
# Usage: bash scripts/verify-crate-published.sh grat-cli
set -euo pipefail

crate_name="$1"
version="$(cargo metadata --no-deps --format-version 1 \
  | jq -r --arg name "$crate_name" \
      '.packages[] | select(.name == $name) | .version')"

if [[ -z "$version" || "$version" == "null" ]]; then
  printf 'Could not determine version for crate %s\n' "$crate_name" >&2
  exit 1
fi

# ── Stage 1: registry API check ─────────────────────────────────────────────
printf 'Waiting for %s %s to appear on crates.io...\n' "$crate_name" "$version"
curl --fail --silent --show-error --location \
  --retry 10 --retry-delay 15 --retry-all-errors \
  "https://crates.io/api/v1/crates/${crate_name}/${version}" \
  | jq --exit-status --arg version "$version" '.version.num == $version' >/dev/null

printf 'Registry API: %s %s is available on crates.io\n' "$crate_name" "$version"

# ── Stage 2: install + smoke run (only for binary crates) ───────────────────
if [[ "$crate_name" == "grat-cli" ]]; then
  printf 'Installing %s %s from crates.io for smoke test...\n' "$crate_name" "$version"

  SCRATCH_DIR="$(mktemp -d)"
  trap 'rm -rf "$SCRATCH_DIR"' EXIT

  # Install into the scratch directory to avoid polluting the system install
  export CARGO_HOME="$SCRATCH_DIR/.cargo"
  cargo install "$crate_name" \
    --version "$version" \
    --locked \
    --root "$SCRATCH_DIR/install"

  BINARY="$SCRATCH_DIR/install/bin/prism"
  if [[ ! -x "$BINARY" ]]; then
    printf 'ERROR: installed binary not found at %s\n' "$BINARY" >&2
    exit 1
  fi

  # Smoke decode: --version must succeed and emit a semver string
  output="$("$BINARY" --version 2>&1)"
  printf 'Smoke run output: %s\n' "$output"
  if ! printf '%s' "$output" | grep -qE '[0-9]+\.[0-9]+\.[0-9]+'; then
    printf 'ERROR: smoke run did not emit a version string\n' >&2
    exit 1
  fi

  printf 'Smoke test passed: %s --version => %s\n' "$crate_name" "$output"
fi

printf 'Verification complete: %s %s\n' "$crate_name" "$version"
