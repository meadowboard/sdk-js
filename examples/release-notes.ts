// Prints release notes for a project's release as Markdown, one line for
// each item of the release in a done status, in the order they were
// finished, and with --apply saves them as the release's description. A
// person usually edits the notes afterwards; this is a starting point.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_TOKEN=... node examples/release-notes.ts [--apply] <project-id> <release-name>
import { fileURLToPath } from "node:url";
import { createClient, mutate, paginate, unwrap, type Client } from "@meadowboard/sdk";

export async function run(
  mb: Client,
  projectId: string,
  name: string,
  apply: boolean,
  write: (line: string) => void,
): Promise<void> {
  const detail = unwrap(await mb.GET("/projects/{projectId}", { params: { path: { projectId } } }));
  // Release names are unique in a project, ignoring case.
  const release = detail.releases.find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (!release) {
    write(`The project has no release named ${name}.`);
    return;
  }

  const pages = paginate(async (cursor) => {
    const page = unwrap(
      await mb.POST("/items/query", {
        params: { query: cursor ? { cursor } : {} },
        body: {
          filter: {
            all: [
              { field: "release", op: "in", value: [release.id] },
              { field: "status_category", op: "in", value: ["done"] },
            ],
          },
          order_by: { field: "status_changed_at", direction: "asc" },
          include_archived: false,
        },
      }),
    );
    return { items: page.items, nextCursor: page.next_cursor };
  });
  const lines: string[] = [];
  for await (const item of pages) lines.push(`- ${item.title} (${detail.project.key}-${item.number})`);
  if (lines.length === 0) {
    write(`Nothing in ${release.name} is finished yet.`);
    return;
  }
  for (const line of lines) write(line);
  if (!apply) return;

  const result = await mutate(mb, "updateRelease", {
    release_id: release.id,
    fields: { description_md: lines.join("\n") },
  });
  write(`Saved as the description of ${release.name}: ${result.status}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const apply = args[0] === "--apply";
  const [projectId, name] = apply ? args.slice(1) : args;
  if (!projectId || !name) throw new Error("usage: release-notes [--apply] <project-id> <release-name>");
  const mb = createClient({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    token: process.env.MEADOWBOARD_TOKEN,
    userAgent: "release-notes-example meadowboard-sdk-js",
  });
  await run(mb, projectId, name, apply, console.log);
}
