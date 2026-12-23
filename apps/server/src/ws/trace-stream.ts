import { WebSocketServer, WebSocket } from "ws";
import { logger } from "../logger";
import { getRedis } from "../redis";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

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

/** A frame stored in the per-session replay buffer. */
export interface BufferedFrame {
  seq: number;
  message: TraceStreamMessage;
}

/** Sent to the client when the requested gap exceeds the buffer window. */
export interface GapMarker {
  type: "gap";
  from_seq: number;
  to_seq: number;
  reason: "buffer_overflow";
}

interface AuthenticatedWebSocket extends WebSocket {
  isAlive: boolean;
  missedPings: number;
  sessionId?: string;
  /** Last sequence number successfully delivered to this client. */
  lastSeq: number;
}

// ---------------------------------------------------------------------------
// Configuration (defaults – override via environment variables)
// ---------------------------------------------------------------------------

/** Maximum number of frames kept per session in Redis. */
export const REPLAY_BUFFER_SIZE =
  parseInt(process.env.REPLAY_BUFFER_SIZE ?? "200", 10) || 200;

/** Redis key TTL for the buffer (seconds). */
export const REPLAY_BUFFER_TTL_SECONDS =
  parseInt(process.env.REPLAY_BUFFER_TTL_SECONDS ?? "300", 10) || 300;

// ---------------------------------------------------------------------------
// Redis buffer helpers
// ---------------------------------------------------------------------------

function bufferKey(txHash: string): string {
  return `grat:replay-buffer:${txHash}`;
}

function seqKey(txHash: string): string {
  return `grat:replay-seq:${txHash}`;
}

/**
 * Atomically increment the per-session sequence counter and return the new value.
 */
export async function nextSeq(txHash: string): Promise<number> {
  const redis = getRedis();
  const seq = await redis.incr(seqKey(txHash));
  // Refresh TTL on the counter whenever a frame is emitted.
  await redis.expire(seqKey(txHash), REPLAY_BUFFER_TTL_SECONDS);
  return seq;
}

/**
 * Append a frame to the circular buffer in Redis:
 *   - RPUSH the JSON-serialised frame.
 *   - LTRIM to keep at most REPLAY_BUFFER_SIZE entries.
 *   - Refresh the key's TTL.
 */
export async function bufferFrame(txHash: string, frame: BufferedFrame): Promise<void> {
  const redis = getRedis();
  const key = bufferKey(txHash);
  const pipeline = redis.pipeline();
  pipeline.rpush(key, JSON.stringify(frame));
  pipeline.ltrim(key, -REPLAY_BUFFER_SIZE, -1);
  pipeline.expire(key, REPLAY_BUFFER_TTL_SECONDS);
  await pipeline.exec();
}

/**
 * Retrieve buffered frames with sequence number > afterSeq.
 * Returns the frames in order, or null when the buffer no longer covers
 * the requested starting point (gap exceeded).
 */
export async function getBufferedFrames(
  txHash: string,
  afterSeq: number,
): Promise<BufferedFrame[] | null> {
  const redis = getRedis();
  const raw = await redis.lrange(bufferKey(txHash), 0, -1);
  if (raw.length === 0) return null;

  const frames: BufferedFrame[] = raw.map((r) => JSON.parse(r) as BufferedFrame);
  const oldest = frames[0].seq;

  // If the client's last-seen seq predates the oldest buffered frame we
  // cannot replay the gap completely → signal the caller to emit a gap marker.
  if (afterSeq > 0 && afterSeq < oldest - 1) {
    return null;
  }

  return frames.filter((f) => f.seq > afterSeq);
}

/**
 * Delete the buffer and sequence counter for a session (clean-up after
 * trace_completed / trace_error).
 */
export async function clearBuffer(txHash: string): Promise<void> {
  const redis = getRedis();
  await redis.del(bufferKey(txHash), seqKey(txHash));
}

// ---------------------------------------------------------------------------
// Emit helper used by the replay worker / test harness
// ---------------------------------------------------------------------------

/** All active WebSocket servers, keyed by port (for multi-port setups). */
const activeSessions = new Map<string, Set<AuthenticatedWebSocket>>();

/**
 * Emit a trace message to all subscribers of txHash.
 * Also sequences and buffers the frame so reconnecting clients can replay the gap.
 */
export async function emitTraceMessage(
  txHash: string,
  message: TraceStreamMessage,
): Promise<void> {
  const seq = await nextSeq(txHash);
  const frame: BufferedFrame = { seq, message: { ...message, seq, tx_hash: txHash } };
  await bufferFrame(txHash, frame);

  const subscribers = activeSessions.get(txHash);
  if (subscribers) {
    const payload = JSON.stringify(frame.message);
    for (const ws of subscribers) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(payload);
        ws.lastSeq = seq;
      }
    }
  }
}

// ---------------------------------------------------------------------------
// WebSocket server factory
// ---------------------------------------------------------------------------

export function createTraceStream(port: number) {
  const wss = new WebSocketServer({ port });

  wss.on("connection", (rawWs: WebSocket) => {
    const ws = rawWs as AuthenticatedWebSocket;
    ws.isAlive = true;
    ws.missedPings = 0;
    ws.lastSeq = 0;

    logger.info("New trace stream client connected");

    ws.on("message", async (data: Buffer) => {
      try {
        const message = JSON.parse(data.toString());

        // ------------------------------------------------------------------
        // subscribe – initial subscription or first connection
        // ------------------------------------------------------------------
        if (message.type === "subscribe" && message.tx_hash) {
          const txHash: string = message.tx_hash;
          ws.sessionId = txHash;

          if (!activeSessions.has(txHash)) {
            activeSessions.set(txHash, new Set());
          }
          activeSessions.get(txHash)!.add(ws);

          logger.info(`Client subscribed to trace: ${txHash}`, { tx_hash: txHash });

          ws.send(JSON.stringify({ type: "subscribed", tx_hash: txHash }));
        }

        // ------------------------------------------------------------------
        // resume – reconnecting client sends last received seq number
        // ------------------------------------------------------------------
        if (message.type === "resume" && message.tx_hash != null) {
          const txHash: string = message.tx_hash;
          const clientLastSeq: number = typeof message.last_seq === "number" ? message.last_seq : 0;
          ws.sessionId = txHash;
          ws.lastSeq = clientLastSeq;

          if (!activeSessions.has(txHash)) {
            activeSessions.set(txHash, new Set());
          }
          activeSessions.get(txHash)!.add(ws);

          logger.info(`Client resuming trace: ${txHash} after seq ${clientLastSeq}`, {
            tx_hash: txHash,
            last_seq: clientLastSeq,
          });

          const frames = await getBufferedFrames(txHash, clientLastSeq);

          if (frames === null) {
            // Buffer does not cover the gap – send an explicit gap marker.
            const redis = getRedis();
            const raw = await redis.lrange(bufferKey(txHash), 0, 0);
            const toSeq = frames === null ? clientLastSeq : 0;
            const fromSeq = raw.length > 0 ? (JSON.parse(raw[0]) as BufferedFrame).seq : 0;

            const gap: GapMarker = {
              type: "gap",
              from_seq: clientLastSeq + 1,
              to_seq: fromSeq > 0 ? fromSeq - 1 : clientLastSeq + 1,
              reason: "buffer_overflow",
            };
            ws.send(JSON.stringify(gap));
            logger.warn(`Gap marker sent to client for trace ${txHash}`, {
              tx_hash: txHash,
              from_seq: gap.from_seq,
              to_seq: gap.to_seq,
            });
          } else {
            // Replay the buffered frames in order.
            for (const frame of frames) {
              ws.send(JSON.stringify(frame.message));
              ws.lastSeq = frame.seq;
            }
            logger.info(
              `Replayed ${frames.length} frames to reconnecting client for trace ${txHash}`,
              { tx_hash: txHash, replayed: frames.length },
            );
          }

          ws.send(JSON.stringify({ type: "resumed", tx_hash: txHash, last_seq: ws.lastSeq }));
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

  // Heartbeat interval – detect dead connections.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients as Set<AuthenticatedWebSocket>) {
      if (!ws.isAlive) {
        ws.missedPings = (ws.missedPings || 0) + 1;
        if (ws.missedPings >= 2) {
          ws.terminate();
          continue;
        }
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);

  wss.on("close", () => clearInterval(heartbeat));

  logger.info(`Trace stream WebSocket server listening on port ${port}`, { port });
  return wss;
}
