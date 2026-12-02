import { describe, expect, it } from "vitest";
import { createClient, MeadowboardProblem, retryDelay, submitMutation, unwrap } from "../src/index.js";
import { parseRetryAfter } from "../src/errors.js";

const now = Date.parse("2026-12-02T12:00:00Z");
const day = 24 * 60 * 60 * 1000;

describe("parseRetryAfter", () => {
  it.each<[string | null, number | undefined]>([
    ["3", 3000],
    [" 7 ", 7000],
    ["Wed, 02 Dec 2026 12:00:10 GMT", 10_000],
    ["Wed, 02 Dec 2026 11:59:00 GMT", undefined],
    ["0", undefined],
    ["-5", undefined],
    ["1.5", undefined],
    ["soon", undefined],
    ["", undefined],
    [null, undefined],
    ["999999999", day],
  ])("%j -> %j", (value, want) => {
    expect(parseRetryAfter(value, now)).toBe(want);
  });
});

describe("unwrap", () => {
  const problem = (status: number, retryAfter?: string) =>
    new Response(JSON.stringify({ title: "x" }), {
      status,
      headers: { "Content-Type": "application/problem+json", ...(retryAfter ? { "Retry-After": retryAfter } : {}) },
    });
  const thrown = (response: Response) => {
    try {
      unwrap({ error: { title: "x" }, response });
    } catch (e) {
      return e as MeadowboardProblem;
    }
    throw new Error("unwrap did not throw");
  };

  it.each([429, 503])("reads Retry-After on %i", (status) => {
    expect(thrown(problem(status, "2")).retryAfterMs).toBe(2000);
  });

  it("ignores Retry-After on other statuses", () => {
    expect(thrown(problem(500, "2")).retryAfterMs).toBeUndefined();
  });

  it("leaves retryAfterMs undefined without the header", () => {
    expect(thrown(problem(429)).retryAfterMs).toBeUndefined();
  });
});

describe("retryDelay", () => {
  const limited = new MeadowboardProblem(429, {}, { retryAfterMs: 5000 });
  it.each<[string, unknown, number, number, number]>([
    ["backoff without a problem", new Error("network"), 100, 1000, 100],
    ["backoff for a problem without Retry-After", new MeadowboardProblem(503), 100, 1000, 100],
    ["Retry-After when longer", limited, 100, 60_000, 5000],
    ["backoff when longer", limited, 8000, 60_000, 8000],
    ["capped at the limit", limited, 100, 1000, 1000],
  ])("%s", (_, error, backoff, limit, want) => {
    expect(retryDelay(error, backoff, limit)).toBe(want);
  });
});

describe("submitMutation", () => {
  function rateLimited(retryAfter: string) {
    const times: number[] = [];
    const fetch = async () => {
      times.push(Date.now());
      if (times.length === 1) {
        return new Response(JSON.stringify({ title: "slow down" }), {
          status: 429,
          headers: { "Content-Type": "application/problem+json", "Retry-After": retryAfter },
        });
      }
      return new Response(JSON.stringify({ status: "applied" }), { headers: { "Content-Type": "application/json" } });
    };
    return { mb: createClient({ baseUrl: "https://example.test/v1", fetch }), times };
  }

  it("waits for Retry-After before retrying", async () => {
    const { mb, times } = rateLimited("1");
    await submitMutation(mb, { name: "assign", version: 1 }, { minBackoffMs: 1 });
    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(950);
  });

  it("caps Retry-After at maxBackoffMs", async () => {
    const { mb, times } = rateLimited("3600");
    await submitMutation(mb, { name: "assign", version: 1 }, { minBackoffMs: 1, maxBackoffMs: 50 });
    expect(times).toHaveLength(2);
    expect(times[1]! - times[0]!).toBeLessThan(1000);
  });
});
