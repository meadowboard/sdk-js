import createFetchClient, { type Client as FetchClient, type Middleware } from "openapi-fetch";
import type { paths } from "./gen/schema.js";

/** Sent with every request unless `userAgent` overrides it. */
export const DEFAULT_USER_AGENT = "meadowboard-sdk-js";

/**
 * Supplies a bearer token for each request. Implementations should cache and
 * refresh tokens themselves.
 */
export type TokenSource = () => string | Promise<string>;

export interface ClientOptions {
  /** API base URL including the version prefix, e.g. `https://example.meadowboard.com/v1`. */
  baseUrl: string;
  /** A fixed bearer token, or a function that returns one for each request. */
  token?: string | TokenSource;
  /**
   * User-Agent header. Agents and apps should identify themselves, e.g.
   * `triage-bot/1.0 meadowboard-sdk-js`. Browsers may ignore it.
   */
  userAgent?: string;
  /** Custom fetch implementation. Defaults to `globalThis.fetch`. */
  fetch?: (request: Request) => Promise<Response>;
}

/** A typed client for every operation in the pinned OpenAPI document. */
export type Client = FetchClient<paths>;

/**
 * Creates a Meadowboard API client.
 *
 * ```ts
 * const mb = createClient({ baseUrl: "https://example.meadowboard.com/v1", token });
 * const item = unwrap(await mb.GET("/items/{itemId}", { params: { path: { itemId } } }));
 * ```
 */
export function createClient(options: ClientOptions): Client {
  if (!options.baseUrl) {
    throw new TypeError("meadowboard: baseUrl is required");
  }
  const client = createFetchClient<paths>({
    baseUrl: options.baseUrl,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  client.use(headersMiddleware(options));
  return client;
}

function headersMiddleware(options: ClientOptions): Middleware {
  const { token } = options;
  const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
  return {
    async onRequest({ request }) {
      request.headers.set("User-Agent", userAgent);
      if (token !== undefined) {
        const value = typeof token === "function" ? await token() : token;
        request.headers.set("Authorization", `Bearer ${value}`);
      }
      return request;
    },
  };
}
