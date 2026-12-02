import { describe, expect, it } from "vitest";
import { createClient, propose } from "../src/index.js";

const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function server(statuses: number[] = []) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = async (req: Request) => {
    bodies.push((await req.json()) as Record<string, unknown>);
    const status = statuses.shift();
    if (status !== undefined) {
      return new Response(JSON.stringify({ title: "x" }), {
        status,
        headers: { "Content-Type": "application/problem+json" },
      });
    }
    return new Response(JSON.stringify({ status: "applied", seq: 5 }), { headers: { "Content-Type": "application/json" } });
  };
  return { mb: createClient({ baseUrl: "https://example.test/v1", fetch }), bodies };
}

const args = {
  from_item_id: "0193c9e2-0000-7000-8000-000000000011",
  to_item_id: "0193c9e2-0000-7000-8000-000000000012",
  kind: "duplicates",
} as const;

describe("propose", () => {
  it("wraps the mutation in createProposal", async () => {
    const { mb, bodies } = server();
    await propose(mb, "linkItems", args, { rationale: "Same crash.", baseItemVersion: 3 });
    expect(bodies).toHaveLength(1);
    const body = bodies[0]!;
    expect(body).toMatchObject({
      name: "createProposal",
      version: 1,
      args: {
        mutation: { name: "linkItems", version: 1, args, base: { item_version: 3 } },
        rationale_md: "Same crash.",
      },
    });
    expect((body.args as { proposal_id: string }).proposal_id).toMatch(UUIDV7);
    expect(body).not.toHaveProperty("base");
  });

  it("omits optional fields", async () => {
    const { mb, bodies } = server();
    await propose(mb, "linkItems", args);
    const a = bodies[0]!.args as Record<string, unknown>;
    expect(a).not.toHaveProperty("rationale_md");
    expect(a.mutation).not.toHaveProperty("base");
  });

  it("keeps the proposal id and client_mutation_id across retries", async () => {
    const { mb, bodies } = server([503]);
    await propose(mb, "linkItems", args, { minBackoffMs: 1 });
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
  });

  it("uses a caller-supplied proposal id", async () => {
    const { mb, bodies } = server();
    await propose(mb, "linkItems", args, { proposalId: "0193c9e2-0000-7000-8000-0000000000aa" });
    expect((bodies[0]!.args as { proposal_id: string }).proposal_id).toBe("0193c9e2-0000-7000-8000-0000000000aa");
  });

  it("only accepts proposable mutations and their args", () => {
    const { mb } = server();
    // @ts-expect-error createAgent cannot be proposed
    void propose(mb, "createAgent", {}).catch(() => {});
    // @ts-expect-error linkItems has no item_id
    void propose(mb, "linkItems", { item_id: "x" }).catch(() => {});
  });
});
