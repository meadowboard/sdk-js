// Lists the unfinished items of a project's last ended cycle and, with
// --apply, moves them on to the next cycle, as a team does when a sprint
// ends. Done and cancelled items stay where they were finished, so velocity
// keeps counting them there. Each move passes the item's version as its
// base, so an item someone changed in the meantime comes back as a conflict
// instead of being overwritten.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_TOKEN=... node examples/carry-over.ts [--apply] <project-id>
import { fileURLToPath } from "node:url";
import { createClient, mutate, paginate, unwrap, type Client } from "@meadowboard/sdk";

interface Cycle {
  id: string;
  name: string;
  starts_on: string;
  ends_on: string;
}

/** The cycle that ended last before `today` and the first cycle that starts after it. */
export function endedAndNext(cycles: Cycle[], today: string): { ended?: Cycle; next?: Cycle } {
  const sorted = [...cycles].sort((a, b) => a.starts_on.localeCompare(b.starts_on));
  const ended = sorted.filter((c) => c.ends_on < today).pop();
  return { ended, next: ended && sorted.find((c) => c.starts_on > ended.starts_on) };
}

export async function run(
  mb: Client,
  projectId: string,
  apply: boolean,
  write: (line: string) => void,
  now = Date.now(),
): Promise<void> {
  const project = unwrap(await mb.GET("/projects/{projectId}", { params: { path: { projectId } } }));
  const { ended, next } = endedAndNext(project.cycles, new Date(now).toISOString().slice(0, 10));
  if (!ended) {
    write("No cycle has ended yet.");
    return;
  }
  if (!next) {
    write(`No cycle comes after ${ended.name}.`);
    return;
  }

  const pages = paginate(async (cursor) => {
    const page = unwrap(
      await mb.POST("/items/query", {
        params: { query: cursor ? { cursor } : {} },
        body: {
          filter: {
            all: [
              { field: "cycle", op: "in", value: [ended.id] },
              { field: "status_category", op: "not_in", value: ["done", "cancelled"] },
            ],
          },
          order_by: { field: "priority", direction: "asc" },
          include_archived: false,
        },
      }),
    );
    return { items: page.items, nextCursor: page.next_cursor };
  });
  const open = [];
  for await (const item of pages) open.push(item);
  if (open.length === 0) {
    write(`${ended.name} finished everything planned in it.`);
    return;
  }
  if (!apply) {
    write(`${ended.name} left ${open.length} open; run with --apply to move them to ${next.name}:`);
    for (const item of open) write(`#${item.number}\t${item.title}`);
    return;
  }

  write(`Moving ${open.length} open items from ${ended.name} to ${next.name}:`);
  for (const item of open) {
    const result = await mutate(
      mb,
      "updateItemFields",
      { item_id: item.id, fields: { cycle_id: next.id } },
      { baseItemVersion: item.version },
    );
    write(`#${item.number}\t${result.status}\t${item.title}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const apply = args[0] === "--apply";
  const projectId = apply ? args[1] : args[0];
  if (!projectId) throw new Error("usage: carry-over [--apply] <project-id>");
  const mb = createClient({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    token: process.env.MEADOWBOARD_TOKEN,
    userAgent: "carry-over-example meadowboard-sdk-js",
  });
  await run(mb, projectId, apply, console.log);
}
