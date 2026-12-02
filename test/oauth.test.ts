import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  authorizationUrl,
  clientCredentials,
  createPkce,
  exchangeCode,
  oauthEndpoints,
  OAuthError,
  refreshingToken,
} from "../src/index.js";

const BASE = "https://example.test/v1";

interface Seen {
  url: string;
  auth: string | null;
  form: URLSearchParams;
}

/** A fake token endpoint that returns the given responses in turn. */
function tokenServer(...responses: Array<{ status?: number; body: Record<string, unknown> }>) {
  const seen: Seen[] = [];
  const fetch = async (req: Request) => {
    seen.push({ url: req.url, auth: req.headers.get("Authorization"), form: new URLSearchParams(await req.text()) });
    const r = responses.shift() ?? { status: 500, body: {} };
    return new Response(JSON.stringify(r.body), {
      status: r.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetch, seen };
}

describe("oauthEndpoints", () => {
  it("resolves the endpoint paths against the base URL", () => {
    expect(oauthEndpoints(BASE)).toEqual({
      authorizeUrl: "https://example.test/oauth/authorize",
      tokenUrl: "https://example.test/oauth/token",
    });
  });
});

describe("clientCredentials", () => {
  it("requests a token with HTTP Basic client auth and caches it", async () => {
    const { fetch, seen } = tokenServer({ body: { access_token: "at-1", token_type: "Bearer", expires_in: 3600 } });
    const token = clientCredentials({
      baseUrl: BASE,
      clientId: "agent:1",
      clientSecret: "s3cret",
      scopes: ["items:read", "items:write"],
      fetch,
    });

    const results = await Promise.all([token(), token(), token()]);

    expect(results).toEqual(["at-1", "at-1", "at-1"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("https://example.test/oauth/token");
    expect(seen[0]!.form.get("grant_type")).toBe("client_credentials");
    expect(seen[0]!.form.get("scope")).toBe("items:read items:write");
    expect(seen[0]!.form.has("client_id")).toBe(false);
    // The client ID is form-encoded before base64 (agent:1 -> agent%3A1).
    expect(seen[0]!.auth).toBe(`Basic ${btoa("agent%3A1:s3cret")}`);
  });

  it("fetches a new token shortly before expiry", async () => {
    const { fetch, seen } = tokenServer(
      { body: { access_token: "at-1", expires_in: 60 } },
      { body: { access_token: "at-2", expires_in: 60 } },
    );
    let now = 0;
    const token = clientCredentials({ baseUrl: BASE, clientId: "a", clientSecret: "s", fetch, now: () => now });

    expect(await token()).toBe("at-1");
    now = 29_000;
    expect(await token()).toBe("at-1");
    now = 31_000; // within the 30 s leeway
    expect(await token()).toBe("at-2");
    expect(seen).toHaveLength(2);
  });

  it("throws OAuthError for an error response and retries on the next call", async () => {
    const { fetch } = tokenServer(
      { status: 401, body: { error: "invalid_client", error_description: "unknown client" } },
      { body: { access_token: "at-1" } },
    );
    const token = clientCredentials({ baseUrl: BASE, clientId: "a", clientSecret: "s", fetch });

    const err = await Promise.resolve(token()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuthError);
    expect((err as OAuthError).error).toBe("invalid_client");
    expect((err as OAuthError).status).toBe(401);
    expect(await token()).toBe("at-1");
  });
});

describe("authorization code with PKCE", () => {
  it("creates a valid S256 challenge", async () => {
    const pkce = await createPkce();
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pkce.challenge).toBe(createHash("sha256").update(pkce.verifier).digest("base64url"));
    expect(pkce.method).toBe("S256");
  });

  it("builds the authorization URL", () => {
    const url = new URL(
      authorizationUrl({
        baseUrl: BASE,
        clientId: "app-1",
        redirectUri: "https://app.example/callback",
        scopes: ["items:read"],
        state: "st",
        codeChallenge: "ch",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://example.test/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "app-1",
      redirect_uri: "https://app.example/callback",
      scope: "items:read",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
  });

  it("exchanges a code as a public client, then refreshes and rotates the refresh token", async () => {
    const { fetch, seen } = tokenServer(
      { body: { access_token: "at-1", refresh_token: "rt-1", expires_in: 60 } },
      { body: { access_token: "at-2", refresh_token: "rt-2", expires_in: 60 } },
    );
    let now = 0;
    const tokens = await exchangeCode({
      baseUrl: BASE,
      clientId: "app-1",
      code: "code-1",
      redirectUri: "https://app.example/callback",
      codeVerifier: "verifier",
      fetch,
    });
    expect(seen[0]!.auth).toBeNull();
    expect(Object.fromEntries(seen[0]!.form)).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: "https://app.example/callback",
      code_verifier: "verifier",
      client_id: "app-1",
    });
    expect(tokens.refreshToken).toBe("rt-1");

    const refreshed: string[] = [];
    const token = refreshingToken({
      baseUrl: BASE,
      clientId: "app-1",
      tokens: { ...tokens, expiresAt: 60_000 },
      onRefresh: (t) => {
        refreshed.push(t.refreshToken!);
      },
      fetch,
      now: () => now,
    });

    expect(await token()).toBe("at-1");
    now = 45_000;
    expect(await token()).toBe("at-2");
    expect(seen[1]!.form.get("grant_type")).toBe("refresh_token");
    expect(seen[1]!.form.get("refresh_token")).toBe("rt-1");
    expect(refreshed).toEqual(["rt-2"]);
  });

  it("fails without a refresh token once the access token expires", async () => {
    const token = refreshingToken({
      baseUrl: BASE,
      clientId: "app-1",
      tokens: { accessToken: "at-1", expiresAt: 0 },
      now: () => 1,
    });
    await expect(Promise.resolve(token())).rejects.toBeInstanceOf(OAuthError);
  });
});
