import { WebSocketServer, WebSocket } from "ws";
import { logger } from "../logger";
import { budgetWarningEmitter } from "../budget";
import type { BudgetAlertEvent } from "../budget";

/** WebSocket close code used for authentication failures on subscribe. */
export const TRACE_AUTH_FAILURE_CLOSE_CODE = 4001;

/** Credentials verifier subset of {@link SessionStore}. */
export interface TraceAuthStore {
  verifyToken(sessionId: string, token: string): Promise<boolean>;
}

export interface TraceStreamMessage {
  type:
    | "trace_started"
    | "trace_node"
    | "resource_update"
    | "state_diff_entry"
    | "trace_completed"
    | "trace_error"
    | "budget_alert";
  trace_id?: string;
  [key: string]: any;
}

interface AuthenticatedWebSocket extends WebSocket {
  isAlive: boolean;
  missedPings: number;
  sessionId?: string;
}
void ({} as AuthenticatedWebSocket);

let wss: WebSocketServer | null = null;
const activeConnections = new Set<WebSocket>();

export function broadcastTraceMessage(message: TraceStreamMessage): number {
  const payload = JSON.stringify(message);
  let sent = 0;
  for (const client of activeConnections) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
      sent++;
    }
  }
  return sent;
}

export function createTraceStream(port: number) {
  wss = new WebSocketServer({ port });

  // Broadcast budget_alert events to all connected clients.
  budgetWarningEmitter.on("budget_alert", (event: BudgetAlertEvent) => {
    const message = JSON.stringify({ type: "budget_alert", ...event });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  });

  wss.on("connection", (ws: WebSocket) => {
    activeConnections.add(ws);
    logger.info("New trace stream client connected");

    ws.on("message", (data: Buffer) => {
      try {
        const message = JSON.parse(data.toString());

        if (message.type === "subscribe" && message.tx_hash) {
          const sessionId: string | undefined = message.session_id;
          const token: string | undefined = message.token;

          if (!sessionId || !token) {
            logger.warn("Rejected trace subscribe without session credentials", {
              tx_hash: message.tx_hash,
            });
            ws.close(
              TRACE_AUTH_FAILURE_CLOSE_CODE,
              "subscribe requires session_id and token",
            );
            return;
          }

          void Promise.resolve(
            store ? store.verifyToken(sessionId, token) : Promise.resolve(false),
          ).then((valid) => {
            if (!valid) {
              logger.warn("Rejected trace subscribe with invalid token", {
                tx_hash: message.tx_hash,
              });
              ws.close(
                TRACE_AUTH_FAILURE_CLOSE_CODE,
                "invalid session token",
              );
              return;
            }

            logger.info(`Client subscribed to trace: ${message.tx_hash}`, {
              tx_hash: message.tx_hash,
            });

            ws.send(
              JSON.stringify({
                type: "subscribed",
                tx_hash: message.tx_hash,
              }),
            );
          });
        }
      } catch (err) {
        logger.error("Failed to parse WebSocket message", { error: String(err) });
      }
    });

    ws.on("close", () => {
      activeConnections.delete(ws);
      logger.info("Trace stream client disconnected");
    });

    ws.on("error", (err) => {
      logger.error("WebSocket error", { error: String(err) });
    });
  });

  logger.info(`Trace stream WebSocket server listening on port ${port}`, { port });
  return wss;
}

/**
 * Gracefully shuts down the trace-stream WebSocket server:
 * 1. Broadcasts a server_shutdown message to all open clients.
 * 2. Calls wss.close() to stop accepting new connections.
 * 3. Waits drainMs for clients to close voluntarily.
 * 4. Force-terminates any remaining open connections.
 */
export async function shutdownTraceStream(drainMs: number = 500): Promise<void> {
  if (!wss) {
    return;
  }

  const shutdownMessage = JSON.stringify({
    type: "trace_error",
    reason: "server_shutdown",
    message: "Server is shutting down",
  });

  for (const ws of activeConnections) {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(shutdownMessage);
      } catch (err) {
        logger.warn("Failed to send shutdown message to client", { error: String(err) });
      }
    }
  }

  await new Promise<void>((resolve) => {
    wss!.close(() => resolve());
  });

  await new Promise<void>((resolve) => setTimeout(resolve, drainMs));

  for (const ws of activeConnections) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.terminate();
    }
  }

  activeConnections.clear();
  logger.info("Trace stream WebSocket server shut down");
}
