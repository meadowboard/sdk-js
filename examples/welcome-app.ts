// A complete, installable Meadowboard app in one file. It thanks people for
// each new item with a comment, and shows every part an app needs:
//
// - a manifest at /manifest.json, which an admin installs from,
// - a message catalogue at /locales/en.json for its user-visible text,
// - a webhook at /hooks/meadowboard that verifies each delivery's signature
//   before reading it,
// - an OAuth client (client credentials) to call the API as the app,
// - reading the current state through the API instead of trusting the
//   webhook payload, then acting with a mutation.
//
// Run it behind https, install it from <base URL>/manifest.json, then restart
// it with the credentials the installation returned:
//
//   WELCOME_BASE_URL=https://welcome.example.com node examples/welcome-app.ts
//   WELCOME_BASE_URL=... MEADOWBOARD_URL=https://example.meadowboard.com/v1 \
//     MEADOWBOARD_CLIENT_ID=... MEADOWBOARD_CLIENT_SECRET=... \
//     MEADOWBOARD_SIGNING_SECRET=whsec_... node examples/welcome-app.ts
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import {
  clientCredentials,
  createClient,
  createWebhookVerifier,
  isKnownEvent,
  MeadowboardProblem,
  mutate,
  unwrap,
  uuidv7,
  type Client,
  type Event,
  type WebhookVerifier,
} from "@meadowboard/sdk";

/** The app's message catalogue, served for the server and used for its own text. */
export const catalogue = {
  "app.name": "Welcome",
  "app.description": "Thanks people for each new item with a comment.",
  "comment.welcome": "Thanks for filing this! Someone from the team will look at it soon.",
};

/** What the app needs once it is installed. */
export interface Installation {
  mb: Client;
  verifier: WebhookVerifier;
}

/**
 * The app as a fetch-style handler. Without an installation it serves only
 * its manifest and catalogue, so it can be installed first.
 */
export function welcomeApp(
  baseUrl: string,
  installation: Installation | undefined,
  write: (line: string) => void,
): (req: Request) => Promise<Response> {
  // Delivery ids already handled. A real app keeps them for 48 hours.
  const seen = new Set<string>();

  // The manifest (specs/app-manifest.md in meadowboard/server). It asks only
  // for the scopes it uses: reading items, and writing comments.
  const manifest = {
    manifest_version: 1,
    id: "com.example.welcome",
    name_key: "app.name",
    description_key: "app.description",
    publisher: { name: "Example", url: "https://example.com", contact: "apps@example.com" },
    version: "1.0.0",
    license: "Apache-2.0",
    base_url: baseUrl,
    locales: ["en"],
    scopes: ["items:read", "comments:write"],
    events: ["item.created"],
    webhook: { url: "/hooks/meadowboard" },
  };

  async function welcome(mb: Client, itemId: string): Promise<void> {
    // The webhook only says something happened; the item may be gone or
    // hidden by now, so read it first.
    let item;
    try {
      ({ item } = unwrap(await mb.GET("/items/{itemId}", { params: { path: { itemId } } })));
    } catch (e) {
      if (e instanceof MeadowboardProblem && e.status === 404) return;
      throw e;
    }
    const result = await mutate(mb, "addComment", {
      item_id: item.id,
      comment_id: uuidv7(),
      body_md: catalogue["comment.welcome"],
    });
    write(`#${item.number} ${item.title}: ${result.status}`);
  }

  return async (req) => {
    const { pathname } = new URL(req.url);
    if (req.method === "GET" && pathname === "/manifest.json") return Response.json(manifest);
    if (req.method === "GET" && pathname === "/locales/en.json") return Response.json(catalogue);
    if (req.method !== "POST" || pathname !== "/hooks/meadowboard") return new Response(null, { status: 404 });
    if (!installation) return new Response(null, { status: 503 });

    // Verify the raw body before parsing anything in it.
    const body = await req.text();
    let id: string;
    try {
      id = await installation.verifier.verify(req.headers, body);
    } catch {
      return new Response(null, { status: 401 });
    }
    if (seen.has(id)) return new Response(null, { status: 204 }); // a retry already handled
    const ev = JSON.parse(body) as Event;
    if (isKnownEvent(ev) && ev.type === "item.created") {
      try {
        await welcome(installation.mb, ev.payload.item.id);
      } catch (e) {
        write(`welcome ${ev.payload.item.id}: ${String(e)}`);
        return new Response(null, { status: 503 }); // the server retries
      }
    }
    seen.add(id);
    return new Response(null, { status: 204 });
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const baseUrl = env.WELCOME_BASE_URL;
  if (!baseUrl) {
    console.error("set WELCOME_BASE_URL to the https address the app is reached at");
    process.exit(2);
  }
  let installation: Installation | undefined;
  if (env.MEADOWBOARD_URL) {
    const auth = { baseUrl: env.MEADOWBOARD_URL, clientId: env.MEADOWBOARD_CLIENT_ID ?? "", clientSecret: env.MEADOWBOARD_CLIENT_SECRET ?? "" };
    installation = {
      mb: createClient({ baseUrl: env.MEADOWBOARD_URL, token: clientCredentials(auth), userAgent: "welcome-app-example meadowboard-sdk-js" }),
      verifier: createWebhookVerifier(env.MEADOWBOARD_SIGNING_SECRET ?? ""),
    };
  } else {
    console.log(`not installed yet: install the app from ${baseUrl}/manifest.json`);
  }
  const handle = welcomeApp(baseUrl, installation, (line) => console.log(line));
  createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(name, value);
    }
    const response = await handle(
      new Request(new URL(req.url ?? "/", "http://localhost"), {
        method: req.method,
        headers,
        ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  }).listen(8080);
}
