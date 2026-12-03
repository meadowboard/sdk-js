import { describe, expect, it } from "vitest";
import { createClient, MeadowboardProblem, unwrap } from "../src/index.js";

const BASE = "https://example.test/v1";

/** Sends one request through the real client and returns what unwrap throws. */
async function problemFor(
  status: number,
  body: string | null,
  contentType?: string,
  extraHeaders: Record<string, string> = {},
): Promise<MeadowboardProblem> {
  const mb = createClient({
    baseUrl: BASE,
    fetch: async () =>
      new Response(body, { status, headers: { ...(contentType ? { "Content-Type": contentType } : {}), ...extraHeaders } }),
  });
  const result = await mb.GET("/me");
  try {
    unwrap(result);
  } catch (e) {
    expect(e).toBeInstanceOf(MeadowboardProblem);
    return e as MeadowboardProblem;
  }
  throw new Error("unwrap did not throw");
}

describe("error mapping", () => {
  it.each<[string, number, string | null, string | undefined, Partial<MeadowboardProblem>]>([
    [
      "problem document",
      404,
      `{"type":"about:blank","title":"Not Found","detail":"no such item","reason_key":"item.not_found"}`,
      "application/problem+json",
      { status: 404, type: "about:blank", title: "Not Found", detail: "no such item", reasonKey: "item.not_found" },
    ],
    [
      "status in the body does not override the HTTP status",
      403,
      `{"title":"Forbidden","status":200,"reason_key":"scope.missing"}`,
      "application/problem+json; charset=utf-8",
      { status: 403, title: "Forbidden", reasonKey: "scope.missing" },
    ],
    [
      "plain JSON content type",
      409,
      `{"title":"Conflict","reason_key":"item.version_mismatch"}`,
      "application/json",
      { status: 409, title: "Conflict", reasonKey: "item.version_mismatch" },
    ],
    [
      "extension members are ignored",
      422,
      `{"title":"Invalid","reason_key":"mutation.args_invalid","errors":[{"pointer":"/args/title"}],"instance":"/v1/mutations"}`,
      "application/problem+json",
      { status: 422, title: "Invalid", reasonKey: "mutation.args_invalid", instance: "/v1/mutations", requestId: undefined },
    ],
    [
      "wrongly typed members keep the rest",
      400,
      `{"title":7,"reason_key":"mutation.unknown"}`,
      "application/problem+json",
      { status: 400, title: undefined, reasonKey: "mutation.unknown" },
    ],
    ["JSON array body", 400, `["nope"]`, "application/problem+json", { status: 400, title: undefined, reasonKey: undefined }],
    ["JSON null body", 400, `null`, "application/problem+json", { status: 400, title: undefined }],
    ["empty problem body", 401, null, "application/problem+json", { status: 401, title: undefined }],
    ["malformed JSON", 500, `{not json`, "application/problem+json", { status: 500, title: undefined }],
    ["plain text body", 502, "bad gateway", "text/plain", { status: 502, title: undefined }],
    [
      "problem JSON under an HTML content type is not parsed",
      503,
      `{"title":"spoofed","reason_key":"x"}`,
      "text/html",
      { status: 503, title: undefined, reasonKey: undefined },
    ],
    ["no content type", 500, `{"title":"x"}`, undefined, { status: 500, title: undefined }],
    ["unknown status", 599, null, undefined, { status: 599 }],
  ])("%s", async (_, status, body, contentType, want) => {
    const p = await problemFor(status, body, contentType);
    expect(p).toMatchObject(want);
    for (const [k, v] of Object.entries(want)) {
      if (v === undefined) expect(p[k as keyof MeadowboardProblem]).toBeUndefined();
    }
  });

  describe("request id", () => {
    const RID = "0193c9e2-0000-7000-8000-0000000000d1";
    const RID2 = "0193c9e2-0000-7000-8000-0000000000d2";

    it("comes from the instance of a problem document", async () => {
      const p = await problemFor(404, JSON.stringify({ title: "Not Found", instance: `urn:uuid:${RID}` }), "application/problem+json");
      expect(p.instance).toBe(`urn:uuid:${RID}`);
      expect(p.requestId).toBe(RID);
      expect(p.message).toBe(`meadowboard: 404 Not Found [request ${RID}]`);
    });

    it("prefers the response header", async () => {
      const p = await problemFor(500, JSON.stringify({ title: "Oops", instance: `urn:uuid:${RID}` }), "application/problem+json", {
        "Meadowboard-Request-Id": RID2,
      });
      expect(p.requestId).toBe(RID2);
    });

    it("comes from the header on a non-JSON error", async () => {
      const p = await problemFor(502, "bad gateway", "text/plain", { "Meadowboard-Request-Id": RID2 });
      expect(p.requestId).toBe(RID2);
      expect(p.message).toBe(`meadowboard: 502 HTTP 502 [request ${RID2}]`);
    });

    it("ignores an instance that is not a urn:uuid", async () => {
      const p = await problemFor(404, JSON.stringify({ title: "Not Found", instance: "/v1/items/x" }), "application/problem+json");
      expect(p.instance).toBe("/v1/items/x");
      expect(p.requestId).toBeUndefined();
    });
  });

  it("builds a readable message", async () => {
    const p = await problemFor(404, `{"title":"Not Found","reason_key":"item.not_found","detail":"no such item"}`, "application/problem+json");
    expect(p.message).toBe("meadowboard: 404 Not Found (item.not_found): no such item");
    expect(p.name).toBe("MeadowboardProblem");
    expect((await problemFor(502, "x", "text/plain")).message).toBe("meadowboard: 502 HTTP 502");
  });
});
