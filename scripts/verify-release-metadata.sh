#!/usr/bin/env bash
# Verify that every release artifact has a valid SHA-256 checksum and a
# CycloneDX SBOM, and optionally render a Markdown release-notes digest table.
#
# Usage:
#   ./scripts/verify-release-metadata.sh <artifact-dir> [--notes-out <path>]
#
# Rules enforced:
#   - Every primary artifact (*.tar.gz, *.tgz, *.zip, *.wasm, *.bin) MUST have:
#       1) <artifact>.sha256 matching its computed SHA-256 digest
#       2) <artifact>.cdx.json with valid CycloneDX JSON ("bomFormat": "CycloneDX")
#   - Every standalone SBOM (e.g. container image SBOM *.cdx.json) MUST have:
#       1) Valid CycloneDX JSON ("bomFormat": "CycloneDX")
#       2) <sbom>.sha256 matching its computed SHA-256 digest
#   - Exits non-zero if ANY artifact lacks a checksum or valid SBOM.
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <artifact-dir> [--notes-out <markdown-file>]" >&2
  exit 2
fi

ARTIFACT_DIR="$1"
shift
NOTES_OUT=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --notes-out)
      NOTES_OUT="${2:-}"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

if [[ ! -d "${ARTIFACT_DIR}" ]]; then
  echo "::error::Artifact directory '${ARTIFACT_DIR}' does not exist." >&2
  exit 1
fi

is_valid_cyclonedx() {
  local sbom_file="$1"
  if [[ ! -s "${sbom_file}" ]]; then
    return 1
  fi
  if command -v jq >/dev/null 2>&1; then
    jq -e '.bomFormat == "CycloneDX" and (.specVersion | type == "string")' "${sbom_file}" >/dev/null 2>&1
  else
    grep -q '"bomFormat"[[:space:]]*:[[:space:]]*"CycloneDX"' "${sbom_file}"
  fi
}

verify_checksum_file() {
  local target_file="$1"
  local checksum_file="${target_file}.sha256"
  if [[ ! -s "${checksum_file}" ]]; then
    echo "::error::Missing checksum file for $(basename "${target_file}"): expected $(basename "${checksum_file}")" >&2
    return 1
  fi

  local expected actual
  expected="$(awk '{print $1}' "${checksum_file}" | head -n 1)"
  actual="$(sha256sum "${target_file}" | awk '{print $1}')"
  if [[ -z "${expected}" || "${expected}" != "${actual}" ]]; then
    echo "::error::Checksum mismatch for $(basename "${target_file}") (expected=${expected}, actual=${actual})" >&2
    return 1
  fi
  return 0
}

shopt -s nullglob
all_files=("${ARTIFACT_DIR}"/*)
shopt -u nullglob

if [[ ${#all_files[@]} -eq 0 ]]; then
  echo "::error::No release artifacts found in '${ARTIFACT_DIR}'." >&2
  exit 1
fi

errors=0
verified_count=0
declare -a table_rows=()

for filepath in "${all_files[@]}"; do
  [[ -f "${filepath}" ]] || continue
  filename="$(basename "${filepath}")"

  # Skip checksum index files themselves from requiring nested metadata
  if [[ "${filename}" == *.sha256 || "${filename}" == "SHA256SUMS.txt" || "${filename}" == "wasm-sha256sums.txt" ]]; then
    continue
  fi

  # Case 1: CycloneDX SBOM file (either paired with an archive or standalone image SBOM)
  if [[ "${filename}" == *.cdx.json ]]; then
    if ! is_valid_cyclonedx "${filepath}"; then
      echo "::error::Invalid CycloneDX SBOM: ${filename}" >&2
      errors=$((errors + 1))
    fi
    if ! verify_checksum_file "${filepath}"; then
      errors=$((errors + 1))
    else
      digest="$(sha256sum "${filepath}" | awk '{print $1}')"
      table_rows+=("| \`${filename}\` | \`${digest}\` | CycloneDX SBOM |")
      verified_count=$((verified_count + 1))
    fi
    continue
  fi

  # Case 2: Primary release artifact (binary tarball, npm tarball, WASM bundle, etc.)
  sbom_file="${filepath}.cdx.json"
  if [[ ! -f "${sbom_file}" ]]; then
    echo "::error::Missing CycloneDX SBOM for release artifact '${filename}' (expected '$(basename "${sbom_file}")')" >&2
    errors=$((errors + 1))
  elif ! is_valid_cyclonedx "${sbom_file}"; then
    echo "::error::Invalid CycloneDX SBOM '$(basename "${sbom_file}")' for artifact '${filename}'" >&2
    errors=$((errors + 1))
  fi

  if ! verify_checksum_file "${filepath}"; then
    errors=$((errors + 1))
  else
    digest="$(sha256sum "${filepath}" | awk '{print $1}')"
    table_rows+=("| \`${filename}\` | \`${digest}\` | \`$(basename "${sbom_file}")\` |")
    verified_count=$((verified_count + 1))
  fi
done

if [[ "${verified_count}" -eq 0 ]]; then
  echo "::error::No verifiable release artifacts or SBOMs were found in '${ARTIFACT_DIR}'." >&2
  exit 1
fi

if [[ "${errors}" -gt 0 ]]; then
  echo "::error::Release metadata gate failed with ${errors} error(s)." >&2
  exit 1
fi

if [[ -n "${NOTES_OUT}" ]]; then
  {
    echo "## Release Artifacts, Checksums & SBOMs"
    echo ""
    echo "Every release artifact is accompanied by a SHA-256 checksum (\`.sha256\` / \`SHA256SUMS.txt\`) and a CycloneDX SBOM (\`.cdx.json\`)."
    echo ""
    echo "| Artifact | SHA-256 Digest | SBOM |"
    echo "| --- | --- | --- |"
    for row in "${table_rows[@]}"; do
      echo "${row}"
    done
  } > "${NOTES_OUT}"
fi

echo "Release supply-chain gate passed: verified ${verified_count} artifact(s) with checksums and CycloneDX SBOMs."
