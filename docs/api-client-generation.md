# API Client Generation

The Prism server exposes its full API surface as an [OpenAPI 3.1
document](../apps/server/openapi.json) (`apps/server/openapi.json`).  A typed
TypeScript client is generated from that schema via
[openapi-typescript](https://openapi-ts.dev/) and committed to
`packages/api-client/src/generated.ts`.

## Generating the client locally

```bash
./scripts/generate-api-client.sh
```

Commit the updated `packages/api-client/src/generated.ts` alongside any schema
change.  CI runs the same generation and fails with a diff if the committed
file is stale.

## Using the client

```typescript
import { createPrismClient } from "@prism/api-client";

const client = createPrismClient({ baseUrl: "http://localhost:3001" });

// Health check
const health = await client.health.get();

// Create a session
const session = await client.session.create({
  txHash: "0xabc123",
  network: "mainnet",
  wsUrl: "ws://localhost:3001/ws",
});

// Use the session token for authenticated calls
const authedClient = createPrismClient({
  baseUrl: "http://localhost:3001",
  token: session.token,
});
await authedClient.session.heartbeat(session.sessionId!);
```

See `examples/api-clients/websocket-client/typed-client-usage.ts` for a
runnable end-to-end example.

## CI enforcement

The `openapi-client-check` job in `.github/workflows/ts-ci.yml` regenerates
the client and runs `git diff --exit-code` on the output file.  Any schema
change that is not accompanied by a regenerated client fails the build.

## Third-party integrators

Point `openapi-typescript` at the published schema URL or at a local copy of
`openapi.json`:

```bash
# From a local copy
npx openapi-typescript ./openapi.json --output src/prism-api.ts

# From the running server
npx openapi-typescript http://localhost:3001/v1/openapi.json --output src/prism-api.ts
```

The generated file is a pure-TypeScript module with no runtime dependencies.
Pair it with any fetch wrapper you prefer.
