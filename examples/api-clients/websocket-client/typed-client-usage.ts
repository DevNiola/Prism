/**
 * Example: using the generated typed Prism API client.
 *
 * This module shows how the @prism/api-client package can replace hand-written
 * fetch calls in consumers of the Prism server API.
 *
 * Run (after `pnpm install` from the workspace root):
 *   npx tsx examples/api-clients/websocket-client/typed-client-usage.ts
 */

import { createPrismClient } from "../../../packages/api-client/src/index.js";

const BASE_URL = process.env.API_URL ?? "http://localhost:3001";

async function main() {
  const client = createPrismClient({ baseUrl: BASE_URL });

  // Health check — typed return: { status: string; version: string }
  console.log("Checking server health…");
  const health = await client.health.get();
  console.log(`Server status: ${health.status} (v${health.version})`);

  // Create a debug session — typed request body enforced at compile time
  console.log("\nCreating debug session…");
  const session = await client.session.create({
    txHash: "0xexample",
    network: "testnet",
    wsUrl: `ws://localhost:3001/ws`,
  });
  console.log(`Session ID: ${session.sessionId}`);

  // Heartbeat
  if (session.sessionId) {
    const beat = await client.session.heartbeat(session.sessionId);
    console.log(`Heartbeat acknowledged at: ${beat.updatedAt}`);

    // Clean up
    await client.session.delete(session.sessionId);
    console.log("Session closed.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
