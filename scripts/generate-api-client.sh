#!/usr/bin/env bash
# generate-api-client.sh — Generate a typed TypeScript client from the OpenAPI schema.
#
# Usage:
#   ./scripts/generate-api-client.sh
#
# Requires: npx (Node.js), openapi-typescript installed via pnpm dlx.
#
# The generated file is committed to source control.  CI fails when the schema
# changes without regenerating (checked via git diff --exit-code).

set -euo pipefail

SCHEMA="apps/server/openapi.json"
OUT="packages/api-client/src/generated.ts"

echo "→ Generating TypeScript client from ${SCHEMA}…"
mkdir -p "$(dirname "$OUT")"

pnpm dlx openapi-typescript "$SCHEMA" --output "$OUT"

echo "✓ Client written to ${OUT}"
echo ""
echo "If this ran in CI and the diff check fails, regenerate locally:"
echo "  ./scripts/generate-api-client.sh"
echo "then commit the updated generated.ts."
