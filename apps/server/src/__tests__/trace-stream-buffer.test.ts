/**
 * Tests for issue #676:
 *   - Frame buffering & sequence numbering
 *   - Reconnect with gap replay
 *   - Gap marker when buffer is exceeded
 *   - Buffer expiry / clearing
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock Redis
// ---------------------------------------------------------------------------

const store = new Map<string, string[]>();
const counters = new Map<string, number>();
const expiresAt = new Map<string, number>();

function redisMock() {
  return {
    async incr(key: string) {
      const v = (counters.get(key) ?? 0) + 1;
      counters.set(key, v);
      return v;
    },
    async expire(key: string, ttl: number) {
      expiresAt.set(key, Date.now() + ttl * 1000);
      return 1;
    },
    pipeline() {
      const ops: Array<() => Promise<unknown>> = [];
      const pipe = {
        rpush(key: string, value: string) {
          ops.push(async () => {
            const list = store.get(key) ?? [];
            list.push(value);
            store.set(key, list);
            return list.length;
          });
          return pipe;
        },
        ltrim(key: string, start: number, end: number) {
          ops.push(async () => {
            const list = store.get(key) ?? [];
            const trimmed = list.slice(start === 0 ? 0 : list.length + start);
            store.set(key, trimmed);
            return "OK";
          });
          return pipe;
        },
        expire(key: string, ttl: number) {
          ops.push(async () => {
            expiresAt.set(key, Date.now() + ttl * 1000);
            return 1;
          });
          return pipe;
        },
        async exec() {
          const results: unknown[] = [];
          for (const op of ops) {
            results.push([null, await op()]);
          }
          return results;
        },
      };
      return pipe;
    },
    async lrange(key: string, start: number, end: number) {
      const list = store.get(key) ?? [];
      if (end === -1) return list.slice(start);
      return list.slice(start, end + 1);
    },
    async del(...keys: string[]) {
      let count = 0;
      for (const k of keys) {
        if (store.delete(k) || counters.delete(k)) count++;
      }
      return count;
    },
  };
}

vi.mock("../redis", () => ({
  getRedis: vi.fn(() => redisMock()),
}));

// ---------------------------------------------------------------------------
// Import SUT after mocks are set up
// ---------------------------------------------------------------------------

import {
  bufferFrame,
  getBufferedFrames,
  nextSeq,
  clearBuffer,
  REPLAY_BUFFER_SIZE,
  type BufferedFrame,
} from "../ws/trace-stream";

beforeEach(() => {
  store.clear();
  counters.clear();
  expiresAt.clear();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("nextSeq", () => {
  it("returns monotonically increasing sequence numbers", async () => {
    const a = await nextSeq("tx-abc");
    const b = await nextSeq("tx-abc");
    const c = await nextSeq("tx-abc");
    expect(a).toBe(1);
    expect(b).toBe(2);
    expect(c).toBe(3);
  });

  it("maintains independent counters per txHash", async () => {
    const a1 = await nextSeq("tx-aaa");
    const b1 = await nextSeq("tx-bbb");
    const a2 = await nextSeq("tx-aaa");
    expect(a1).toBe(1);
    expect(b1).toBe(1);
    expect(a2).toBe(2);
  });
});

describe("bufferFrame / getBufferedFrames", () => {
  it("stores frames and retrieves them after a given seq", async () => {
    const txHash = "tx-buf1";
    for (let i = 1; i <= 5; i++) {
      await bufferFrame(txHash, { seq: i, message: { type: "trace_node", id: i } as any });
    }

    const frames = await getBufferedFrames(txHash, 2);
    expect(frames).not.toBeNull();
    expect(frames!.map((f) => f.seq)).toEqual([3, 4, 5]);
  });

  it("returns all frames when afterSeq is 0", async () => {
    const txHash = "tx-buf2";
    for (let i = 1; i <= 3; i++) {
      await bufferFrame(txHash, { seq: i, message: { type: "trace_node" } as any });
    }
    const frames = await getBufferedFrames(txHash, 0);
    expect(frames).toHaveLength(3);
  });

  it("returns empty array when client is already up to date", async () => {
    const txHash = "tx-buf3";
    for (let i = 1; i <= 3; i++) {
      await bufferFrame(txHash, { seq: i, message: { type: "trace_node" } as any });
    }
    const frames = await getBufferedFrames(txHash, 3);
    expect(frames).toHaveLength(0);
  });

  it("returns null (gap marker signal) when client seq predates buffer", async () => {
    const txHash = "tx-gap";
    // Simulate buffer starting at seq 100 (earlier frames evicted).
    for (let i = 100; i <= 110; i++) {
      await bufferFrame(txHash, { seq: i, message: { type: "trace_node" } as any });
    }
    // Client last saw seq 50 — gap exists.
    const result = await getBufferedFrames(txHash, 50);
    expect(result).toBeNull();
  });

  it("returns null for an empty buffer", async () => {
    const result = await getBufferedFrames("tx-empty", 0);
    expect(result).toBeNull();
  });
});

describe("buffer size cap", () => {
  it(`caps buffer at REPLAY_BUFFER_SIZE (${REPLAY_BUFFER_SIZE}) frames`, async () => {
    const txHash = "tx-cap";
    const overfill = REPLAY_BUFFER_SIZE + 10;
    for (let i = 1; i <= overfill; i++) {
      await bufferFrame(txHash, { seq: i, message: { type: "trace_node" } as any });
    }
    const frames = await getBufferedFrames(txHash, 0);
    expect(frames).not.toBeNull();
    expect(frames!.length).toBeLessThanOrEqual(REPLAY_BUFFER_SIZE);
  });
});

describe("clearBuffer", () => {
  it("removes all buffered frames and the counter", async () => {
    const txHash = "tx-clear";
    for (let i = 1; i <= 3; i++) {
      await bufferFrame(txHash, { seq: i, message: { type: "trace_node" } as any });
    }
    await nextSeq(txHash); // bump counter
    await clearBuffer(txHash);

    const frames = await getBufferedFrames(txHash, 0);
    expect(frames).toBeNull(); // buffer is gone
  });
});

describe("reconnect scenario (integration-style)", () => {
  it("replays only the missed frames on reconnect", async () => {
    const txHash = "tx-reconnect";

    // Emit 10 frames.
    const emitted: BufferedFrame[] = [];
    for (let i = 1; i <= 10; i++) {
      const seq = await nextSeq(txHash);
      const frame: BufferedFrame = { seq, message: { type: "trace_node", idx: i } as any };
      await bufferFrame(txHash, frame);
      emitted.push(frame);
    }

    // Simulate client that received frames 1–5 then disconnected.
    const missed = await getBufferedFrames(txHash, 5);
    expect(missed).not.toBeNull();
    expect(missed!.map((f) => f.seq)).toEqual([6, 7, 8, 9, 10]);
  });

  it("signals a gap when the disconnect was too long for the buffer", async () => {
    const txHash = "tx-long-disconnect";

    // Fill buffer starting at a high seq to simulate old frames being evicted.
    for (let i = 500; i <= 510; i++) {
      await bufferFrame(txHash, { seq: i, message: { type: "trace_node" } as any });
    }

    // Client only got up to seq 100 — gap.
    const result = await getBufferedFrames(txHash, 100);
    expect(result).toBeNull();
  });
});
