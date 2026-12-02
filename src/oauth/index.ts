import type { TokenSource } from "../client.js";

/**
 * Paths of the authorization and token endpoints, as declared in the OpenAPI
 * document. They resolve against the API base URL like any relative
 * reference, so `https://example.meadowboard.com/v1` yields
 * `https://example.meadowboard.com/oauth/token`.
 */
export const AUTHORIZE_PATH = "/oauth/authorize";
export const TOKEN_PATH = "/oauth/token";

export function oauthEndpoints(baseUrl: string): { authorizeUrl: string; tokenUrl: string } {
  return {
    authorizeUrl: new URL(AUTHORIZE_PATH, baseUrl).toString(),
    tokenUrl: new URL(TOKEN_PATH, baseUrl).toString(),
  };
}

/** An OAuth error response (RFC 6749, section 5.2). */
export class OAuthError extends Error {
  constructor(
    readonly status: number,
    readonly error: string,
    readonly errorDescription?: string,
  ) {
    super(`oauth: ${status} ${error}${errorDescription ? `: ${errorDescription}` : ""}`);
    this.name = "OAuthError";
  }
}

/** Tokens returned by the token endpoint. */
export interface TokenSet {
  accessToken: string;
  /** Present for the authorization code grant. Rotated on every refresh. */
  refreshToken?: string;
  /** Milliseconds since the epoch, when the server sent `expires_in`. */
  expiresAt?: number;
  scope?: string;
}

interface ClientAuth {
  /** API base URL including the version prefix. */
  baseUrl: string;
  clientId: string;
  /** Omit for public clients (for example browser or desktop apps). */
  clientSecret?: string;
  fetch?: (request: Request) => Promise<Response>;
}

export interface ClientCredentialsOptions extends ClientAuth {
  clientSecret: string;
  scopes?: string[];
  /** Refresh this many seconds before expiry. Defaults to 30. */
  leewaySeconds?: number;
  /** Clock, for tests. Defaults to `Date.now`. */
  now?: () => number;
}

/**
 * A token source for an agent that authenticates as itself with the client
 * credentials grant. Tokens are cached until shortly before they expire, and
 * concurrent callers share one token request.
 *
 * ```ts
 * const mb = createClient({ baseUrl, token: clientCredentials({ baseUrl, clientId, clientSecret, scopes: ["items:read"] }) });
 * ```
 */
export function clientCredentials(options: ClientCredentialsOptions): TokenSource {
  const body: Record<string, string> = { grant_type: "client_credentials" };
  if (options.scopes?.length) body.scope = options.scopes.join(" ");
  return cachedSource(options, () => requestToken(options, body));
}

export interface RefreshingTokenOptions extends ClientAuth {
  /** Tokens from {@link exchangeCode} or a previous refresh. */
  tokens: TokenSet;
  /** Called with new tokens after each refresh. Persist them: the old refresh token stops working. */
  onRefresh?: (tokens: TokenSet) => void | Promise<void>;
  leewaySeconds?: number;
  now?: () => number;
}

/**
 * A token source for an app acting for a person. It returns the current
 * access token and uses the refresh token when it expires.
 */
export function refreshingToken(options: RefreshingTokenOptions): TokenSource {
  let current = options.tokens;
  return cachedSource(
    options,
    async () => {
      if (!current.refreshToken) {
        throw new OAuthError(401, "invalid_grant", "access token expired and no refresh token is available");
      }
      const next = await requestToken(options, { grant_type: "refresh_token", refresh_token: current.refreshToken });
      current = { ...next, refreshToken: next.refreshToken ?? current.refreshToken };
      await options.onRefresh?.(current);
      return current;
    },
    current,
  );
}

/** A PKCE verifier and its S256 challenge (RFC 7636). */
export interface Pkce {
  verifier: string;
  challenge: string;
  method: "S256";
}

/** Creates a PKCE verifier and challenge. OAuth 2.1 requires PKCE for every authorization code flow. */
export async function createPkce(): Promise<Pkce> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)), method: "S256" };
}

export interface AuthorizationUrlOptions {
  baseUrl: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  /** An unguessable value you check on the callback. */
  state: string;
  /** From {@link createPkce}. */
  codeChallenge: string;
}

/** The URL to send a person to for the authorization code grant. */
export function authorizationUrl(o: AuthorizationUrlOptions): string {
  const url = new URL(oauthEndpoints(o.baseUrl).authorizeUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    scope: o.scopes.join(" "),
    state: o.state,
    code_challenge: o.codeChallenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

export interface ExchangeCodeOptions extends ClientAuth {
  code: string;
  redirectUri: string;
  /** The verifier from {@link createPkce}. */
  codeVerifier: string;
}

/** Exchanges an authorization code for tokens. */
export function exchangeCode(o: ExchangeCodeOptions): Promise<TokenSet> {
  return requestToken(o, {
    grant_type: "authorization_code",
    code: o.code,
    redirect_uri: o.redirectUri,
    code_verifier: o.codeVerifier,
  });
}

function cachedSource(
  options: { leewaySeconds?: number; now?: () => number },
  fetchToken: () => Promise<TokenSet>,
  initial?: TokenSet,
): TokenSource {
  const leewayMs = (options.leewaySeconds ?? 30) * 1000;
  const now = options.now ?? Date.now;
  let cached = initial;
  let inflight: Promise<TokenSet> | undefined;
  const fresh = (t: TokenSet | undefined): t is TokenSet =>
    t !== undefined && (t.expiresAt === undefined || t.expiresAt - leewayMs > now());

  return async () => {
    if (fresh(cached)) return cached.accessToken;
    inflight ??= fetchToken().finally(() => {
      inflight = undefined;
    });
    cached = await inflight;
    return cached.accessToken;
  };
}

async function requestToken(auth: ClientAuth & { now?: () => number }, params: Record<string, string>): Promise<TokenSet> {
  const headers = new Headers({
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  });
  const body = new URLSearchParams(params);
  if (auth.clientSecret !== undefined) {
    // client_secret_basic: both parts are form-encoded first (RFC 6749, section 2.3.1).
    const id = encodeURIComponent(auth.clientId);
    const secret = encodeURIComponent(auth.clientSecret);
    headers.set("Authorization", `Basic ${btoa(`${id}:${secret}`)}`);
  } else {
    body.set("client_id", auth.clientId);
  }
  const fetchFn = auth.fetch ?? ((r: Request) => globalThis.fetch(r));
  const response = await fetchFn(
    new Request(oauthEndpoints(auth.baseUrl).tokenUrl, { method: "POST", headers, body }),
  );
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || typeof json.access_token !== "string") {
    throw new OAuthError(
      response.status,
      typeof json.error === "string" ? json.error : "invalid_response",
      typeof json.error_description === "string" ? json.error_description : undefined,
    );
  }
  const now = (auth.now ?? Date.now)();
  return {
    accessToken: json.access_token,
    ...(typeof json.refresh_token === "string" ? { refreshToken: json.refresh_token } : {}),
    ...(typeof json.expires_in === "number" ? { expiresAt: now + json.expires_in * 1000 } : {}),
    ...(typeof json.scope === "string" ? { scope: json.scope } : {}),
  };
}

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
