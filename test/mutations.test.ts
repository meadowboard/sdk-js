import { describe, expect, it } from "vitest";
import { createClient, MeadowboardProblem, submitMutation, uuidv7 } from "../src/index.js";

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function server(statuses: number[], result: unknown) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = async (req: Request) => {
    bodies.push((await req.json()) as Record<string, unknown>);
    const status = statuses.shift();
    if (status !== undefined) {
      return new Response(JSON.stringify({ title: "x", reason_key: "test.status" }), {
        status,
        headers: { "Content-Type": "application/problem+json" },
      });
    }
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  };
  return { mb: createClient({ baseUrl: "https://example.test/v1", fetch }), bodies };
}

const fast = { minBackoffMs: 1 };

describe("uuidv7", () => {
  it("encodes the timestamp, version and variant", () => {
    const id = uuidv7(0x0193c9e2abcd);
    expect(id).toMatch(UUIDV7);
    expect(id.replace(/-/g, "").slice(0, 12)).toBe("0193c9e2abcd");
  });

  it("sorts by time", () => {
    expect(uuidv7(1000) < uuidv7(2000)).toBe(true);
  });
});

describe("submitMutation", () => {
  it("builds the envelope", async () => {
    const { mb, bodies } = server([], { status: "applied", seq: 42 });
    const result = await submitMutation(mb, {
      name: "setStatus",
      version: 1,
      args: { item_id: "i1", status_id: "s1" },
      baseItemVersion: 41,
      evidence: { pr: "https://example.test/pr/1" },
    });
    expect(result).toEqual({ status: "applied", seq: 42 });
    expect(bodies[0]).toMatchObject({
      name: "setStatus",
      version: 1,
      args: { item_id: "i1", status_id: "s1" },
      base: { item_version: 41 },
      evidence: { pr: "https://example.test/pr/1" },
    });
    expect(bodies[0]!.client_mutation_id).toMatch(UUIDV7);
  });

  it("retries 5xx and 429 with the same client_mutation_id", async () => {
    const { mb, bodies } = server([503, 429], { status: "proposed", proposal_id: "p1" });
    const result = await submitMutation(mb, { name: "assign", version: 1 }, fast);
    expect(result.status).toBe("proposed");
    expect(bodies).toHaveLength(3);
    expect(new Set(bodies.map((b) => b.client_mutation_id)).size).toBe(1);
    expect(bodies[0]!.args).toEqual({});
  });

  it("keeps a caller-supplied ID", async () => {
    const { mb, bodies } = server([], { status: "applied" });
    await submitMutation(mb, { name: "addLabel", version: 1, clientMutationId: "0193c9e2-0000-7000-8000-0000000000aa" });
    expect(bodies[0]!.client_mutation_id).toBe("0193c9e2-0000-7000-8000-0000000000aa");
  });

  it("does not retry client errors", async () => {
    const { mb, bodies } = server([403], { status: "applied" });
    const err = await submitMutation(mb, { name: "setStatus", version: 1 }, fast).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MeadowboardProblem);
    expect((err as MeadowboardProblem).reasonKey).toBe("test.status");
    expect(bodies).toHaveLength(1);
  });

  it("gives up after maxAttempts", async () => {
    const { mb, bodies } = server([500, 500, 500], { status: "applied" });
    await expect(submitMutation(mb, { name: "setStatus", version: 1 }, { ...fast, maxAttempts: 3 })).rejects.toThrow(
      "failed after 3 attempts",
    );
    expect(bodies).toHaveLength(3);
  });

  it("returns conflicts and rejections as results", async () => {
    const conflict = server([], { status: "conflict", current: { status_id: "s2" } });
    expect((await submitMutation(conflict.mb, { name: "setStatus", version: 1 })).current).toEqual({ status_id: "s2" });
    const rejected = server([], { status: "rejected", reason_key: "mutation.not_allowed" });
    expect((await submitMutation(rejected.mb, { name: "setStatus", version: 1 })).reason_key).toBe("mutation.not_allowed");
  });

  it("validates the request", async () => {
    const { mb } = server([], {});
    await expect(submitMutation(mb, { name: "", version: 1 })).rejects.toThrow(TypeError);
  });
});
