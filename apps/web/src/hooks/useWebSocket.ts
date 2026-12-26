import { useEffect, useRef, useState, useCallback } from "react";

export interface TraceNode {
  node: any;
  path: number[];
}

export interface ResourceUpdate {
  cpu_used: number;
  memory_used: number;
  cpu_limit: number;
  memory_limit: number;
  read_bytes: number;
  read_limit: number;
  write_bytes: number;
  write_limit: number;
}

export interface StateDiffEntry {
  key: string;
  before?: string;
  after?: string;
  change_type: string;
}

/** Emitted by the server when the buffer does not cover the missed gap. */
export interface GapMarker {
  type: "gap";
  from_seq: number;
  to_seq: number;
  reason: "buffer_overflow";
}

export interface TraceStreamCallbacks {
  onTraceStarted?: (data: { tx_hash: string; ledger_sequence: number }) => void;
  onTraceNode?: (data: TraceNode) => void;
  onResourceUpdate?: (data: ResourceUpdate) => void;
  onStateDiffEntry?: (data: StateDiffEntry) => void;
  onTraceCompleted?: (data: { total_nodes: number; duration_ms: number }) => void;
  onTraceError?: (data: { error: string }) => void;
  /**
   * Called when the server signals that the replay buffer does not cover the
   * gap between the last received frame and the current head of the stream.
   * The UI should indicate that some frames were missed and offer a full reload.
   */
  onGap?: (data: GapMarker) => void;
}

const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_RECONNECT_ATTEMPTS = 10;

export function useWebSocket(
  url: string,
  txHash?: string,
  callbacks?: TraceStreamCallbacks,
) {
  const wsRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * The sequence number of the last successfully received frame.
   * Stored in a ref so the reconnect closure always reads the current value
   * without triggering extra renders.
   */
  const lastSeqRef = useRef<number>(0);
  const reconnectAttemptRef = useRef<number>(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);

  const connect = useCallback(() => {
    if (!url || unmountedRef.current) return;

    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      if (unmountedRef.current) return;
      reconnectAttemptRef.current = 0;
      setConnected(true);
      setError(null);

      // If this is a reconnect (lastSeq > 0) and we know the txHash, send a
      // resume message so the server can replay any missed frames.
      if (txHash) {
        if (lastSeqRef.current > 0) {
          ws.send(
            JSON.stringify({
              type: "resume",
              tx_hash: txHash,
              last_seq: lastSeqRef.current,
            }),
          );
        } else {
          ws.send(JSON.stringify({ type: "subscribe", tx_hash: txHash }));
        }
      }
    };

    ws.onmessage = (event) => {
      if (unmountedRef.current) return;
      try {
        const message = JSON.parse(event.data as string);

        // Track sequence number for reconnect resume.
        if (typeof message.seq === "number" && message.seq > lastSeqRef.current) {
          lastSeqRef.current = message.seq;
        }

        switch (message.type) {
          case "trace_started":
            callbacks?.onTraceStarted?.(message);
            break;
          case "trace_node":
            callbacks?.onTraceNode?.(message);
            break;
          case "resource_update":
            callbacks?.onResourceUpdate?.(message);
            break;
          case "state_diff_entry":
            callbacks?.onStateDiffEntry?.(message);
            break;
          case "trace_completed":
            callbacks?.onTraceCompleted?.(message);
            break;
          case "trace_error":
            callbacks?.onTraceError?.(message);
            setError(message.error);
            break;
          case "gap":
            callbacks?.onGap?.(message as GapMarker);
            break;
          case "subscribed":
          case "resumed":
            // Acknowledgement frames – no action needed.
            break;
          default:
            console.warn("Unknown message type:", message.type);
        }
      } catch (err) {
        console.error("Failed to parse WebSocket message:", err);
      }
    };

    ws.onerror = (event) => {
      if (unmountedRef.current) return;
      console.error("WebSocket error:", event);
      setError("WebSocket connection error");
    };

    ws.onclose = () => {
      if (unmountedRef.current) return;
      setConnected(false);

      // Exponential back-off reconnect.
      const attempt = reconnectAttemptRef.current;
      if (attempt < MAX_RECONNECT_ATTEMPTS) {
        const delay = Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_BACKOFF_MS);
        reconnectAttemptRef.current += 1;
        reconnectTimerRef.current = setTimeout(connect, delay);
      } else {
        setError("WebSocket connection lost after maximum reconnect attempts.");
      }
    };
  }, [url, txHash, callbacks]);

  useEffect(() => {
    unmountedRef.current = false;
    connect();
    return () => {
      unmountedRef.current = true;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
      }
      wsRef.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, txHash]);

  const sendMessage = useCallback((message: any) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(message));
    } else {
      console.warn("WebSocket is not connected");
    }
  }, []);

  const requestTrace = useCallback(
    (hash: string) => {
      sendMessage({ type: "subscribe", tx_hash: hash });
    },
    [sendMessage],
  );

  return {
    connected,
    error,
    sendMessage,
    requestTrace,
    /** Current sequence number, useful for debugging. */
    lastSeq: lastSeqRef.current,
  };
}
