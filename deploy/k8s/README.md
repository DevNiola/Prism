# Kubernetes deployment

The Kustomize production overlay deploys the web app, API server, and a
persistent single-node Redis instance:

```sh
kubectl apply -k deploy/k8s/overlays/production
```

Before applying it, update `overlays/production/ingress-patch.yaml` with your
public hostname and configure the TLS issuer annotation in `base/ingress.yaml`
for the cert-manager `ClusterIssuer` installed in your cluster. The overlay
expects an NGINX Ingress controller. DNS for the hostname must point to that
controller.

Build and publish the web and server images as
`ghcr.io/devniola/prism-web:0.1.0` and
`ghcr.io/devniola/prism-server:0.1.0`, or change the image names and tags in the
production overlay to match your registry. Ensure the server image includes
the app's compiled `dist/index.js` and its production Node dependencies.

Set the optional AI provider key in `base/secret.yaml` before applying, or
replace the Secret through your cluster's secret-management tooling. The
included value is empty and enables deployments that do not use AI features.
Redis data is stored in an 8 GiB persistent volume; the cluster must provide a
default StorageClass or the claim must be configured with a `storageClassName`.

## Staging rollout

Build and publish a server image that includes `/v1/health/ready` and `/metrics`.
Update the staging image tag to that immutable build before applying the
overlay.

```sh
kubectl apply -k deploy/k8s/overlays/staging
kubectl -n prism-staging rollout status deployment/prism-server --timeout=10m
```

Staging adds one replacement pod at a time and keeps both existing replicas
available until a replacement has been ready for 30 seconds. Each replacement
checks dependency readiness and the Prometheus uptime sample through localhost.
A rollout that stops making progress is marked failed after 10 minutes. Use
`kubectl -n prism-staging rollout undo deployment/prism-server` to restore the
previous revision if needed.

## Verifying container image signatures

All official Prism container images (`ghcr.io/devniola/prism-server` and
`ghcr.io/devniola/prism-web`) are signed in CI using Sigstore Cosign keyless
OIDC signing bound to the GitHub Actions release workflow.

### Manual verification

Run the verification script against the latest images (or pass specific tags /
digests as arguments):

```sh
./deploy/scripts/verify-image.sh
./deploy/scripts/verify-image.sh ghcr.io/devniola/prism-server:1.7.0
```

Or run `cosign verify` directly:

```sh
cosign verify \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  --certificate-identity-regexp "^https://github\.com/DevNiola/Prism/\.github/workflows/container-build\.yml@refs/tags/v.*$" \
  ghcr.io/devniola/prism-server:latest
```

### Kubernetes admission verification (Kyverno)

To enforce signature verification at admission time in Kubernetes clusters
running Kyverno, apply the bundled policy:

```sh
kubectl apply -f deploy/k8s/policies/verify-prism-images.yaml
```

The policy blocks unsigned or tampered `prism-server` and `prism-web` images
and mutates mutable tags to verified immutable `sha256` digests.
