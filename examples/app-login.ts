// Signs a person in from a command-line app with the OAuth authorization
// code grant and PKCE, then prints the actor the server sees. It follows
// RFC 8252 for native apps: the redirect goes to a one-off listener on the
// loopback interface, and the client is public (no secret).
//
//   MEADOWBOARD_URL=... MEADOWBOARD_CLIENT_ID=... node examples/app-login.ts
//
// Register the app as a public client with the redirect URI
// http://127.0.0.1/callback. The listener picks a free port; RFC 8252
// (section 7.3) asks authorization servers to accept any port for loopback
// redirect URIs.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
  authorizationUrl,
  createClient,
  createPkce,
  exchangeCode,
  refreshingToken,
  unwrap,
} from "@meadowboard/sdk";

export async function run(options: {
  baseUrl: string;
  clientId: string;
  /** Shows the authorization URL to the person, for example by opening a browser. */
  open: (url: string) => void | Promise<void>;
  signal?: AbortSignal;
  fetch?: (request: Request) => Promise<Response>;
}): Promise<unknown> {
  const { baseUrl, clientId, fetch } = options;
  const pkce = await createPkce();
  const state = randomBytes(16).toString("base64url");

  // Wait for the single redirect back from the authorization server.
  let settle!: { resolve: (code: string) => void; reject: (e: Error) => void };
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    if (url.searchParams.get("state") !== state) {
      settle.reject(new Error("state mismatch: the redirect did not come from this sign-in"));
    } else if (url.searchParams.get("error")) {
      settle.reject(new Error(`authorization failed: ${url.searchParams.get("error")}`));
    } else {
      settle.resolve(url.searchParams.get("code") ?? "");
    }
    res.end("You can close this window.\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
  const onAbort = () => settle.reject(options.signal!.reason as Error);
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    await options.open(
      authorizationUrl({ baseUrl, clientId, redirectUri, scopes: ["items:read"], state, codeChallenge: pkce.challenge }),
    );
    const tokens = await exchangeCode({
      baseUrl,
      clientId,
      code: await code,
      redirectUri,
      codeVerifier: pkce.verifier,
      ...(fetch ? { fetch } : {}),
    });
    const mb = createClient({
      baseUrl,
      // Refreshes the access token when it expires. Persist the new tokens
      // in onRefresh to stay signed in across runs.
      token: refreshingToken({ baseUrl, clientId, tokens, ...(fetch ? { fetch } : {}) }),
      userAgent: "app-login-example meadowboard-sdk-js",
      ...(fetch ? { fetch } : {}),
    });
    return unwrap(await mb.GET("/me"));
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    server.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const me = await run({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    clientId: process.env.MEADOWBOARD_CLIENT_ID ?? "",
    open: (url) => console.error(`Open this page to sign in:\n\n  ${url}\n`),
    signal: AbortSignal.timeout(5 * 60_000),
  });
  console.log(me);
}
