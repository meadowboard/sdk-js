// Lists every item in a project, following next_cursor until the last page.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_TOKEN=... node examples/list-items.ts <project-id>
import { fileURLToPath } from "node:url";
import { createClient, paginate, unwrap, type Client } from "@meadowboard/sdk";

export async function run(mb: Client, projectId: string, write: (line: string) => void): Promise<void> {
  const items = paginate(async (cursor) => {
    const page = unwrap(
      await mb.GET("/projects/{projectId}/items", {
        params: { path: { projectId }, query: cursor ? { cursor } : {} },
      }),
    );
    return { items: page.items, nextCursor: page.next_cursor };
  });
  for await (const item of items) write(`#${item.number}\t${item.title}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const projectId = process.argv[2];
  if (!projectId) throw new Error("usage: list-items <project-id>");
  const mb = createClient({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    token: process.env.MEADOWBOARD_TOKEN,
    userAgent: "list-items-example meadowboard-sdk-js",
  });
  await run(mb, projectId, console.log);
}
