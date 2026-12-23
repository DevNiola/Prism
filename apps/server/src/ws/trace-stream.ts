import { WebSocketServer, WebSocket } from "ws";
import { logger } from "../logger";

export interface TraceStreamMessage {
  type:
    | "trace_started"
    | "trace_node"
    | "resource_update"
    | "state_diff_entry"
    | "trace_completed"
    | "trace_error";
  trace_id?: string;
  [key: string]: any;
}

interface AuthenticatedWebSocket extends WebSocket {
  isAlive: boolean;
  missedPings: number;
  sessionId?: string;
}

/** All active subscribers keyed by txHash. */
const activeSessions = new Map<string, Set<AuthenticatedWebSocket>>();

/**
 * Emit a trace message to all subscribers of txHash.
 * @param traceId  HTTP-layer trace_id that originated this emission.
 *                 Included in the WS frame so clients can correlate frames
 *                 with the originating request's logs.
 */
export function emitTraceMessage(
  txHash: string,
  message: TraceStreamMessage,
  traceId?: string,
): void {
  const enriched = {
    ...message,
    tx_hash: txHash,
    ...(traceId ? { trace_id: traceId } : {}),
  };

  const subscribers = activeSessions.get(txHash);
  if (!subscribers) return;

  const payload = JSON.stringify(enriched);
  for (const ws of subscribers) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }
}

export function createTraceStream(port: number) {
  const wss = new WebSocketServer({ port });

  wss.on("connection", (rawWs: WebSocket) => {
    const ws = rawWs as AuthenticatedWebSocket;
    ws.isAlive = true;
    ws.missedPings = 0;

    logger.info("New trace stream client connected");

    ws.on("message", (data: Buffer) => {
      try {
        const message = JSON.parse(data.toString());

        if (message.type === "subscribe" && message.tx_hash) {
          const txHash: string = message.tx_hash;
          ws.sessionId = txHash;

          if (!activeSessions.has(txHash)) {
            activeSessions.set(txHash, new Set());
          }
          activeSessions.get(txHash)!.add(ws);

          logger.info(`Client subscribed to trace: ${txHash}`, {
            tx_hash: txHash,
          });

          ws.send(
            JSON.stringify({
              type: "subscribed",
              tx_hash: txHash,
            }),
          );
        }
      } catch (err) {
        logger.error("Failed to parse WebSocket message", { error: String(err) });
      }
    });

    ws.on("close", () => {
      logger.info("Trace stream client disconnected");
      if (ws.sessionId) {
        activeSessions.get(ws.sessionId)?.delete(ws);
        if (activeSessions.get(ws.sessionId)?.size === 0) {
          activeSessions.delete(ws.sessionId);
        }
      }
    });

    ws.on("error", (err) => {
      logger.error("WebSocket error", { error: String(err) });
    });

    ws.on("pong", () => {
      ws.isAlive = true;
      ws.missedPings = 0;
    });
  });

  logger.info(`Trace stream WebSocket server listening on port ${port}`, { port });
  return wss;
}
