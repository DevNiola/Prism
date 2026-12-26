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

## Scaling and availability

The base kustomization includes HPAs and PodDisruptionBudgets (PDBs) for the
server and web deployments. Staging and production inherit these resources
through `../../base`; production additionally raises replica bounds and uses a
longer scale-down window.

### HorizontalPodAutoscaler

Both workloads scale between 2 and 6 replicas in base. HPAs target 70% average
CPU and 80% average memory utilization. Production raises the server range to
3–12 replicas and the web range to 3–10. Scale-up can add up to two pods per
minute; scale-down waits for five minutes of low utilization in base and ten
minutes in production.

The server HPA uses CPU and memory now. Queue-depth scaling requires a metric
exporter and a custom metrics adapter that exposes the queue metric through
Kubernetes; add a `Pods`-type HPA metric after that API is available. Until
then, CPU and memory scaling remain active.

Inspect autoscaler status with:

## Dev overlay (local cluster)

The dev overlay at `overlays/dev/` provides a cheap cluster profile for local development against kind or minikube.

**Prerequisites**
- [kind](https://kind.sigs.k8s.io/) or [minikube](https://minikube.sigs.k8s.io/)
- `kubectl` ≥ 1.27
- `kustomize` ≥ 5 (or `kubectl` with built-in kustomize support)

**Apply the dev overlay**

```sh
# Create a local cluster if you don't have one:
kind create cluster --name prism-dev
# or: minikube start --profile prism-dev

make k8s-dev-up
```

**Tear it down**

```sh
make k8s-dev-down
```

**What the dev overlay changes from base**

| Setting | Base / Production | Dev |
|---------|------------------|-----|
| Replicas (server + web) | 2–3 | 1 each |
| Server CPU request | 250 m | 50 m |
| Server memory request | 256 Mi | 128 Mi |
| Redis persistence | AOF on PVC | emptyDir, no AOF |
| Network | Mainnet/custom RPC | Stellar testnet |
| CORS origins | Restricted | `*` (open) |
| `NODE_ENV` | production | development |

Redis runs without authentication and without a PersistentVolumeClaim so no StorageClass is required.

## Scaling

### HorizontalPodAutoscaler

Both the `prism-server` and `prism-web` deployments are managed by HPAs defined in `base/hpa.yaml`.

| Knob | Base | Production overlay |
|------|----- |--------------------|
| `minReplicas` (server) | 2 | 3 |
| `maxReplicas` (server) | 6 | 12 |
| `minReplicas` (web) | 2 | 3 |
| `maxReplicas` (web) | 6 | 10 |
| CPU scale-up threshold | 70 % | 70 % |
| Memory scale-up threshold | 80 % | 80 % |
| Scale-down stabilization | 5 min | 10 min |

**Custom queue-depth metric**: the server HPA includes a comment showing where to add a `Pods`-type custom metric once a Prometheus Adapter or KEDA ScaledObject is in place.

To inspect live HPA status:
```sh
kubectl -n prism get hpa
kubectl -n prism describe hpa prism-server-hpa
```

### PodDisruptionBudget

The base PDBs require at least one ready server and web pod to remain available
during voluntary disruptions such as node drains and cluster upgrades. Staging
and production inherit the same minimum.

### Resource requests and limits

| Workload | Base requests | Base limits | Production requests | Production limits |
|----------|---------------|-------------|---------------------|-------------------|
| Server | 250m CPU / 256Mi | 1000m CPU / 1Gi | 500m CPU / 512Mi | 2000m CPU / 2Gi |
| Web | 100m CPU / 128Mi | 500m CPU / 512Mi | 250m CPU / 256Mi | 1000m CPU / 1Gi |

Limits are higher than requests to leave short-lived burst headroom; requests
also provide the denominator used by the HPA utilization targets.

These are starting values, not benchmark results: no Kubernetes workload
benchmark report is checked into the repository. Compare live requests and
limits with staging/production usage before tuning them:

```sh
kubectl -n prism top pods
kubectl -n prism describe deployment prism-server
```

Update base values in `base/server-deployment.yaml` and
`base/web-deployment.yaml`; production overrides are in
`overlays/production/patches/resources.yaml`.
PDBs in `base/pdb.yaml` guarantee `minAvailable: 1` for both workloads during voluntary disruptions (node drains, cluster upgrades). The staging overlay relaxes this to `minAvailable: 0` so single-pod staging environments can be drained freely.

### Resource requests and limits

Resource requests and limits are set directly in the deployment manifests (`base/server-deployment.yaml`, `base/web-deployment.yaml`) and are overridden in the production overlay (`overlays/production/patches/resources.yaml`).

| Workload | Base requests | Base limits | Production requests | Production limits |
|----------|--------------|-------------|--------------------|--------------------|
| server | 250 m CPU / 256 Mi | 1000 m / 1 Gi | 500 m / 512 Mi | 2000 m / 2 Gi |
| web | 100 m CPU / 128 Mi | 500 m / 512 Mi | 250 m / 256 Mi | 1000 m / 1 Gi |

Requests are sized from observed p50 usage in staging; limits cap runaway memory allocation. Adjust requests in `base/` and limits in `overlays/production/patches/resources.yaml` as profiling data evolves.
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
