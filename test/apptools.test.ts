import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createToolHandler, ToolError, type Tool } from "../src/apptools/index.js";
import { checkMutation, createWebhookVerifier, MeadowboardProblem, MutationError, unwrap } from "../src/index.js";

const key = Buffer.from("a signing key made for this test");
const callId = "0193c9e2-0000-7000-8000-000000000001";
const failed = "The app couldn't finish this call. Try again later.";

const body = (tool: string, extra: object = {}) =>
  JSON.stringify({
    call_id: callId,
    tool,
    arguments: { name: "Ada" },
    actor_id: "0193c9e2-0000-7000-8000-0000000000a1",
    on_behalf_of_actor_id: "0193c9e2-0000-7000-8000-0000000000a2",
    ...extra,
  });

function signed(payload: string, id = callId): Request {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", key).update(`${id}.${ts}.${payload}`).digest("base64");
  return new Request("https://app.example/tools", {
    method: "POST",
    body: payload,
    headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` },
  });
}

function handler(greet: Tool, fetch?: (r: Request) => Promise<Response>) {
  return createToolHandler({
    verifier: createWebhookVerifier(key.toString("base64")),
    client: { baseUrl: "https://mb.test/v1", ...(fetch ? { fetch } : {}) },
    tools: { greet },
    logger: { error() {} },
  });
}

describe("createToolHandler", () => {
  it("answers a call with the caller's client", async () => {
    let auth: string | null = null;
    const h = handler(
      async (call) => {
        unwrap(await call.client().GET("/me"));
        expect(call.actorId).toMatch(/a1$/);
        expect(call.onBehalfOfId).toMatch(/a2$/);
        return {
          text: `Hello ${call.arguments.name}`,
          structured: { name: call.arguments.name },
          links: [{ uri: "https://example.com/ada", name: "Ada" }],
        };
      },
      async (r) => {
        auth = r.headers.get("Authorization");
        return Response.json({});
      },
    );
    const res = await h(signed(body("greet", { access_token: "mbc_x" })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      content: [
        { type: "text", text: "Hello Ada" },
        { type: "resource_link", uri: "https://example.com/ada", name: "Ada" },
      ],
      structuredContent: { name: "Ada" },
      isError: false,
    });
    expect(auth).toBe("Bearer mbc_x");
  });

  it("refuses what isn't a signed call", async () => {
    const h = handler(async () => {
      throw new Error("the tool ran");
    });
    const status = async (r: Request) => (await h(r)).status;
    expect(await status(signed(body("greet"), "0193c9e2-0000-7000-8000-000000000002"))).toBe(400);
    expect(await status(signed(JSON.stringify({ id: callId, type: "item.created" })))).toBe(400);
    expect(await status(signed("nope"))).toBe(400);
    expect(await status(signed(" ".repeat((1 << 20) + 1)))).toBe(400);
    expect(await status(new Request("https://app.example/tools", { method: "POST", body: body("greet") }))).toBe(401);
    expect(await status(new Request("https://app.example/tools"))).toBe(405);
  });

  it.each([
    ["its own error", "greet", new ToolError("No such file.", "files.not_found"), "No such file. (files.not_found)"],
    ["a problem", "greet", new MeadowboardProblem(404, { reason_key: "item.not_found" }), "Rejected: item.not_found."],
    ["a server error", "greet", new MeadowboardProblem(503, { reason_key: "server.unavailable" }), failed],
    ["a rejection", "greet", new MutationError("rejected", "agent.paused"), "Rejected: agent.paused."],
    ["a conflict", "greet", new MutationError("conflict"), "Rejected: the item changed in the meantime."],
    ["an internal error", "greet", new Error("postgres://user:secret@db"), failed],
    ["an unknown tool", "constructor", undefined, "The app has no such tool. (app_tool.not_found)"],
  ])("explains %s without internals", async (_, tool, error, want) => {
    const h = handler(async () => {
      throw error;
    });
    const res = await h(signed(body(tool)));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ content: [{ type: "text", text: want }], isError: true });
  });

  it("gives no client to a call without a token", async () => {
    const h = handler(async (call) => {
      expect(() => call.client()).toThrow(/act_for_caller/);
      return { text: "ok" };
    });
    expect((await (await h(signed(body("greet")))).json()).isError).toBe(false);
  });
});

describe("checkMutation", () => {
  it("passes applied and proposed results and throws for the others", () => {
    const applied = { status: "applied", seq: 1 } as never;
    expect(checkMutation(applied)).toBe(applied);
    expect(() => checkMutation({ status: "rejected", reason_key: "agent.paused" } as never)).toThrow(
      expect.objectContaining({ name: "MutationError", status: "rejected", reasonKey: "agent.paused" }),
    );
    expect(() => checkMutation({ status: "conflict" } as never)).toThrow(MutationError);
  });
});
