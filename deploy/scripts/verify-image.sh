#!/usr/bin/env bash
# Verify Sigstore/Cosign keyless signatures on published Prism container images.
#
# Usage:
#   ./deploy/scripts/verify-image.sh
#   ./deploy/scripts/verify-image.sh ghcr.io/devniola/prism-server:latest
#   ./deploy/scripts/verify-image.sh ghcr.io/devniola/prism-server:1.7.0 ghcr.io/devniola/prism-web:1.7.0
#
# Environment overrides:
#   PRISM_REPO               GitHub repository slug (default: DevNiola/Prism)
#   COSIGN_OIDC_ISSUER       Expected Fulcio OIDC issuer (default: https://token.actions.githubusercontent.com)
#   COSIGN_IDENTITY_REGEXP   Expected workflow identity regexp
set -euo pipefail

PRISM_REPO="${PRISM_REPO:-DevNiola/Prism}"
OIDC_ISSUER="${COSIGN_OIDC_ISSUER:-https://token.actions.githubusercontent.com}"
DEFAULT_IDENTITY_REGEXP="^https://github\\.com/${PRISM_REPO}/\\.github/workflows/container-build\\.yml@refs/tags/v.*$"
IDENTITY_REGEXP="${COSIGN_IDENTITY_REGEXP:-$DEFAULT_IDENTITY_REGEXP}"

if ! command -v cosign >/dev/null 2>&1; then
  echo "Error: cosign is not installed or not in PATH." >&2
  echo "Install cosign from https://docs.sigstore.dev/cosign/system_config/installation/" >&2
  exit 1
fi

if [[ $# -eq 0 ]]; then
  repo_lower="${PRISM_REPO,,}"
  IMAGES=(
    "ghcr.io/${repo_lower}-server:latest"
    "ghcr.io/${repo_lower}-web:latest"
  )
else
  IMAGES=("$@")
fi

failed=0
for image in "${IMAGES[@]}"; do
  echo "Verifying Cosign keyless signature for: ${image}"
  echo "  OIDC issuer:      ${OIDC_ISSUER}"
  echo "  Identity pattern: ${IDENTITY_REGEXP}"

  if cosign verify \
    --certificate-oidc-issuer "${OIDC_ISSUER}" \
    --certificate-identity-regexp "${IDENTITY_REGEXP}" \
    "${image}" >/dev/null; then
    echo "  PASS: ${image} carries a valid Sigstore OIDC signature."
  else
    echo "  FAIL: Signature verification failed for ${image}." >&2
    failed=1
  fi
done

if [[ "${failed}" -ne 0 ]]; then
  exit 1
fi

echo "All container image signatures verified successfully."
