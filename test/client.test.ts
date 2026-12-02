import { describe, expect, it } from "vitest";
import { createClient, DEFAULT_USER_AGENT, MeadowboardProblem, unwrap } from "../src/index.js";

const BASE = "https://example.test/v1";
const ITEM_ID = "0193c9e2-0000-7000-8000-000000000001";

const item = {
  id: ITEM_ID,
  project_id: "0193c9e2-0000-7000-8000-000000000002",
  number: 7,
  title: "Fix login",
  status_id: "0193c9e2-0000-7000-8000-000000000003",
  version: 41,
  embargo_until: null,
};

function recorder(response: () => Response) {
  const requests: Request[] = [];
  const fetch = async (request: Request) => {
    requests.push(request);
    return response();
  };
  return { requests, fetch };
}

const json = (body: unknown, status = 200, type = "application/json") =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": type } });

describe("createClient", () => {
  it("sends the token and user agent and decodes the response", async () => {
    const { requests, fetch } = recorder(() => json({ item, links: [], attachments: [] }));
    const mb = createClient({ baseUrl: BASE, token: "secret-token", userAgent: "test-agent/1.0", fetch });

    const got = unwrap(await mb.GET("/items/{itemId}", { params: { path: { itemId: ITEM_ID } } }));

    expect(got.item.title).toBe("Fix login");
    expect(got.item.version).toBe(41);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(`${BASE}/items/${ITEM_ID}`);
    expect(requests[0]!.headers.get("Authorization")).toBe("Bearer secret-token");
    expect(requests[0]!.headers.get("User-Agent")).toBe("test-agent/1.0");
  });

  it("calls the token source for every request", async () => {
    const { requests, fetch } = recorder(() => json({}));
    let n = 0;
    const mb = createClient({ baseUrl: BASE, token: async () => `t${++n}`, fetch });

    await mb.GET("/me");
    await mb.GET("/me");

    expect(requests.map((r) => r.headers.get("Authorization"))).toEqual(["Bearer t1", "Bearer t2"]);
  });

  it("sends no Authorization header without a token", async () => {
    const { requests, fetch } = recorder(() => new Response(null, { status: 204 }));
    const mb = createClient({ baseUrl: BASE, fetch });

    await mb.DELETE("/apps/{appId}", { params: { path: { appId: "app" } } });

    expect(requests[0]!.headers.has("Authorization")).toBe(false);
    expect(requests[0]!.headers.get("User-Agent")).toBe(DEFAULT_USER_AGENT);
  });

  it("does not send the request when the token source fails", async () => {
    const { requests, fetch } = recorder(() => json({}));
    const mb = createClient({
      baseUrl: BASE,
      token: () => Promise.reject(new Error("boom")),
      fetch,
    });

    await expect(mb.GET("/me")).rejects.toThrow("boom");
    expect(requests).toHaveLength(0);
  });

  it("requires a base URL", () => {
    expect(() => createClient({ baseUrl: "" })).toThrow(TypeError);
  });
});

describe("unwrap", () => {
  it("throws a MeadowboardProblem for a problem document", async () => {
    const { fetch } = recorder(() =>
      json(
        { type: "about:blank", title: "Not Found", status: 200, detail: "no such item", reason_key: "item.not_found" },
        404,
        "application/problem+json",
      ),
    );
    const mb = createClient({ baseUrl: BASE, fetch });

    const result = await mb.GET("/items/{itemId}", { params: { path: { itemId: ITEM_ID } } });
    let caught: unknown;
    try {
      unwrap(result);
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeInstanceOf(MeadowboardProblem);
    const p = caught as MeadowboardProblem;
    expect(p.status).toBe(404);
    expect(p.reasonKey).toBe("item.not_found");
    expect(p.detail).toBe("no such item");
    expect(p.message).toBe("meadowboard: 404 Not Found (item.not_found): no such item");
  });

  it("falls back to the status code for a non-JSON body", async () => {
    const { fetch } = recorder(() => new Response("bad gateway", { status: 502, headers: { "Content-Type": "text/plain" } }));
    const mb = createClient({ baseUrl: BASE, fetch });

    const result = await mb.GET("/me");

    expect(() => unwrap(result)).toThrow(new MeadowboardProblem(502).message);
    expect(() => unwrap(result)).toThrow("meadowboard: 502 HTTP 502");
  });
});
