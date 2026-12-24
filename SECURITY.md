# Security Policy

The [docs site security page](docs/security.mdx) mirrors this policy. Update both when the reporting process or security practices change.

## Reporting a Vulnerability

We prioritize the security of our users. If you find a security vulnerability in Grat, please report it privately.

### How to Report

Please do NOT open public issues for security vulnerabilities. Send an email to the project maintainers.

### Security Best Practices

- **Read-Only Operations**: Grat is a read-only diagnostic tool and never handles private keys or signs transactions.
- **Isolated Sandbox**: Transaction replay occurs in an isolated local sandbox with no network access.
- **Validation**: All external inputs (XDR, WASM metadata) are validated before processing.

### Automated Security Scanning

We run continuous automated security scanning via GitHub Actions (`.github/workflows/security.yml`):

1. **Rust Dependencies**: Audited using `cargo-audit` against the RustSec Advisory Database.
2. **JavaScript/TypeScript Dependencies**: Audited using `pnpm audit` with strict enforcement on high and critical severity findings.
3. **Static Application Security Testing (SAST)**: GitHub CodeQL semantic analysis scans code on every pull request and weekly schedule.
4. **Vulnerability & Misconfiguration Scanning**: Trivy scanner audits filesystem configurations, secrets, and container manifests.
5. **Quality Gate**: Pull requests containing high-severity security findings are blocked from merging.

## Container Image Signing & Verification

Published container images (`ghcr.io/devniola/prism-server` and `ghcr.io/devniola/prism-web`) are signed automatically during release builds using **Sigstore Cosign keyless signing** backed by GitHub Actions OIDC and recorded in the public Rekor transparency log. No long-lived static signing private keys are stored in CI.

### Trusted Signing Identity

| Parameter | Expected Value |
| --- | --- |
| **Signing Mechanism** | Sigstore Cosign keyless (Fulcio + Rekor) |
| **OIDC Issuer** | `https://token.actions.githubusercontent.com` |
| **Certificate Identity (SAN)** | `^https://github\.com/DevNiola/Prism/\.github/workflows/container-build\.yml@refs/tags/v.*$` |
| **Transparency Log** | `https://rekor.sigstore.dev` |

### Verifying Published Images

Verify an image before deploying with `cosign` or the repository verification script (`deploy/scripts/verify-image.sh`):

```bash
cosign verify \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  --certificate-identity-regexp "^https://github\.com/DevNiola/Prism/\.github/workflows/container-build\.yml@refs/tags/v.*$" \
  ghcr.io/devniola/prism-server:latest
```

For Kubernetes admission enforcement, apply the Kyverno `ClusterPolicy` at `deploy/k8s/policies/verify-prism-images.yaml`.

