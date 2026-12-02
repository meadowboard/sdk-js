import { describe, expect, it } from "vitest";
import { createClient, MeadowboardProblem, mutate, mutationCatalog, submitMutation, uuidv7 } from "../src/index.js";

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
      evidence: { links: [{ url: "https://example.test/pr/1" }] },
    });
    expect(result).toEqual({ status: "applied", seq: 42 });
    expect(bodies[0]).toMatchObject({
      name: "setStatus",
      version: 1,
      args: { item_id: "i1", status_id: "s1" },
      base: { item_version: 41 },
      evidence: { links: [{ url: "https://example.test/pr/1" }] },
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

describe("mutate", () => {
  const itemId = "0193c9e2-0000-7000-8000-000000000001";
  const cycleId = "0193c9e2-0000-7000-8000-000000000002";

  it("sends the latest version with typed args and options", async () => {
    const { mb, bodies } = server([], { status: "applied" });
    await mutate(mb, "setStatus", { item_id: itemId, status_id: cycleId }, {
      baseItemVersion: 3,
      clientMutationId: "0193c9e2-0000-7000-8000-0000000000aa",
    });
    expect(bodies[0]).toMatchObject({
      name: "setStatus",
      version: mutationCatalog.setStatus.version,
      args: { item_id: itemId, status_id: cycleId },
      base: { item_version: 3 },
      client_mutation_id: "0193c9e2-0000-7000-8000-0000000000aa",
    });
  });

  it("omits unset nullable fields and sends explicit nulls", async () => {
    const { mb, bodies } = server([], { status: "applied" });
    await mutate(mb, "updateItemFields", { item_id: itemId, fields: { title: "Renamed" } });
    await mutate(mb, "updateItemFields", { item_id: itemId, fields: { cycle_id: null } });
    expect(bodies[0]!.args).toEqual({ item_id: itemId, fields: { title: "Renamed" } });
    expect(bodies[1]!.args).toEqual({ item_id: itemId, fields: { cycle_id: null } });
  });

  it("type-checks args against the mutation", () => {
    // Compile-time only: `pnpm typecheck` fails if these stop being errors.
    const check = (mb: ReturnType<typeof server>["mb"]) => {
      // @ts-expect-error status_id is required
      void mutate(mb, "setStatus", { item_id: itemId });
      // @ts-expect-error unknown mutation name
      void mutate(mb, "notAMutation", {});
    };
    expect(typeof check).toBe("function");
  });
});

describe("mutationCatalog", () => {
  // Scopes may be empty: such mutations are for humans signed in with a
  // session only, never for tokens.
  it("lists events for every mutation", () => {
    expect(mutationCatalog.setConfidential.scopes).toContain("confidential:read");
    expect(mutationCatalog.addLabel.commutative).toBe(true);
    expect(mutationCatalog.addLabel.risk).toBe("low");
    expect(mutationCatalog.updateItemFields.reasons["item.not_found"]).toBe(404);
    expect(mutationCatalog.setConfidential.risk).toBe("high");
    for (const [name, info] of Object.entries(mutationCatalog)) {
      expect(info.version, name).toBeGreaterThan(0);
      expect(info.events.length, name).toBeGreaterThan(0);
    }
  });
});
