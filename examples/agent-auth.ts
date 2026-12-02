// Authenticates an agent with the OAuth client credentials grant and prints
// the actor the server sees.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_CLIENT_ID=... MEADOWBOARD_CLIENT_SECRET=... node examples/agent-auth.ts
import { fileURLToPath } from "node:url";
import { clientCredentials, createClient, unwrap } from "@meadowboard/sdk";

export async function run(options: {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetch?: (request: Request) => Promise<Response>;
}): Promise<unknown> {
  const { baseUrl, fetch } = options;
  const mb = createClient({
    baseUrl,
    token: clientCredentials({ ...options, scopes: ["items:read"] }),
    userAgent: "agent-auth-example meadowboard-sdk-js",
    ...(fetch ? { fetch } : {}),
  });
  return unwrap(await mb.GET("/me"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const me = await run({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    clientId: process.env.MEADOWBOARD_CLIENT_ID ?? "",
    clientSecret: process.env.MEADOWBOARD_CLIENT_SECRET ?? "",
  });
  console.log(me);
}
