import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createWebhookVerifier,
  SECRET_PREFIX,
  WebhookVerificationError,
} from "../src/webhooks/index.js";

// Copied from the pinned specs by `pnpm generate`.
interface Vectors {
  secrets: Record<string, string>;
  body: string;
  cases: {
    name: string;
    secret: string;
    headers: Record<string, string>;
    body?: string;
    now: number;
    valid: boolean;
    error?: string;
  }[];
}

const vectors: Vectors = JSON.parse(
  readFileSync(new URL("./fixtures/webhook-test-vectors.json", import.meta.url), "utf8"),
);

describe("webhook spec test vectors", () => {
  it("has cases", () => expect(vectors.cases.length).toBeGreaterThan(0));

  for (const c of vectors.cases) {
    it(c.name, async () => {
      const verifier = createWebhookVerifier(SECRET_PREFIX + vectors.secrets[c.secret], {
        now: () => c.now * 1000,
      });
      const body = c.body ?? vectors.body;
      // Exercise both header shapes.
      for (const headers of [new Headers(c.headers), { ...c.headers }]) {
        const result = verifier.verify(headers, body);
        if (c.valid) {
          await expect(result).resolves.toBe(c.headers["webhook-id"]);
        } else {
          await expect(result).rejects.toBeInstanceOf(WebhookVerificationError);
          await expect(result).rejects.toMatchObject({ code: c.error });
        }
      }
    });
  }

  it("accepts a raw byte body", async () => {
    const c = vectors.cases.find((v) => v.valid)!;
    const verifier = createWebhookVerifier(vectors.secrets[c.secret]!, { now: () => c.now * 1000 });
    const bytes = new TextEncoder().encode(c.body ?? vectors.body);
    await expect(verifier.verify(c.headers, bytes)).resolves.toBe(c.headers["webhook-id"]);
  });
});

describe("createWebhookVerifier", () => {
  it("rejects missing or invalid secrets", () => {
    expect(() => createWebhookVerifier([])).toThrow(TypeError);
    expect(() => createWebhookVerifier("whsec_not base64!")).toThrow(TypeError);
  });
});
