import { describe, expect, it } from "vitest";
import { createClient, CursorTooOldError, EventFeed, MeadowboardProblem } from "../src/index.js";

function event(seq: number) {
  return {
    seq,
    id: "0193c9e2-0000-7000-8000-000000000001",
    type: "item.updated",
    schema_version: 1,
    occurred_at: "2026-12-02T17:50:00Z",
    actor: { id: "0193c9e2-0000-7000-8000-000000000002", kind: "agent", display_name: "bot" },
    subject: { kind: "item" },
    payload: {},
  };
}

/** A fake /sync/events endpoint over a fixed log, with scripted failures first. */
function fakeServer(log: number[], statuses: number[] = []) {
  const afters: number[] = [];
  const fetch = async (req: Request) => {
    const url = new URL(req.url);
    const after = Number(url.searchParams.get("after"));
    const limit = Number(url.searchParams.get("limit"));
    afters.push(after);
    const status = statuses.shift();
    if (status !== undefined) {
      return new Response(JSON.stringify({ title: "x", reason_key: "test.status" }), {
        status,
        headers: { "Content-Type": "application/problem+json" },
      });
    }
    const events = log.filter((s) => s > after).slice(0, limit).map(event);
    return new Response(JSON.stringify({ events }), { headers: { "Content-Type": "application/json" } });
  };
  return { client: createClient({ baseUrl: "https://example.test/v1", fetch }), fetch, afters };
}

const fast = { limit: 2, pollIntervalMs: 1, minBackoffMs: 1 };

async function take(feed: EventFeed, n: number) {
  const seqs: number[] = [];
  for await (const ev of feed) {
    seqs.push(ev.seq);
    if (seqs.length === n) break;
  }
  return seqs;
}

describe("EventFeed", () => {
  it("delivers events in order across pages and tracks the cursor", async () => {
    const { client, afters } = fakeServer([3, 4, 7, 9, 12]);
    const feed = new EventFeed(client, { ...fast, after: 3 });
    const cursors: number[] = [];

    for await (const ev of feed) {
      cursors.push(feed.cursor);
      if (ev.seq === 12) break;
    }

    expect(cursors).toEqual([4, 7, 9, 12]);
    expect(afters.slice(0, 2)).toEqual([3, 7]);
  });

  it("throws CursorTooOldError on 410", async () => {
    const { client } = fakeServer([1], [410]);
    await expect(take(new EventFeed(client, { ...fast, after: 5 }), 1)).rejects.toBeInstanceOf(CursorTooOldError);
  });

  it("throws other client errors as problems", async () => {
    const { client } = fakeServer([1], [403]);
    const err = await take(new EventFeed(client, fast), 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MeadowboardProblem);
    expect((err as MeadowboardProblem).status).toBe(403);
  });

  it("retries 429, 5xx and network errors", async () => {
    const { client } = fakeServer([5], [503, 429, 502]);
    expect(await take(new EventFeed(client, fast), 1)).toEqual([5]);

    let calls = 0;
    const { fetch } = fakeServer([8]);
    const flaky = createClient({
      baseUrl: "https://example.test/v1",
      fetch: async (req) => {
        if (++calls === 1) throw new TypeError("fetch failed");
        return fetch(req);
      },
    });
    expect(await take(new EventFeed(flaky, fast), 1)).toEqual([8]);
    expect(calls).toBe(2);
  });

  it("stops when the signal aborts", async () => {
    const { client } = fakeServer([]);
    const signal = AbortSignal.timeout(20);
    await expect(take(new EventFeed(client, { ...fast, signal }), 1)).rejects.toThrow();
    expect(signal.aborted).toBe(true);
  });
});
