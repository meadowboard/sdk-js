// Writes the time logged between two days as CSV, one row per worklog,
// latest day first: the day, whose time it is, the item's reference and
// title, the minutes and the note. It covers the items the token's actor
// can see, like the timesheet in the web client, and can be narrowed to
// one project.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_TOKEN=... node examples/timesheet.ts [--project <project-id>] <from> <to>
//
// Days are written as 2026-12-01.
import { fileURLToPath } from "node:url";
import { createClient, paginate, unwrap, type Client } from "@meadowboard/sdk";

// csvField quotes a field when it holds a comma, a quote or a line break
// (RFC 4180).
const csvField = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

export async function run(
  mb: Client,
  from: string,
  to: string,
  projectId: string | undefined,
  write: (line: string) => void,
): Promise<void> {
  const entries = paginate(async (cursor) => {
    const page = unwrap(
      await mb.GET("/timesheet/entries", {
        params: { query: { from, to, ...(projectId ? { project_id: [projectId] } : {}), ...(cursor ? { cursor } : {}) } },
      }),
    );
    return { items: page.entries, nextCursor: page.next_cursor };
  });
  write("day,spent_by,item,title,minutes,note");
  for await (const e of entries) {
    // Whose time it is; worklogs from before spent_by existed are the
    // time of whoever logged them.
    const spentBy = e.worklog.spent_by_actor_id ?? e.worklog.actor_id;
    write(
      [e.worklog.spent_on, spentBy, e.item_ref, e.item_title, String(e.worklog.minutes), e.worklog.note]
        .map(csvField)
        .join(","),
    );
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const projectId = args[0] === "--project" ? args[1] : undefined;
  const [from, to] = projectId ? args.slice(2) : args;
  if (!from || !to) throw new Error("usage: timesheet [--project <project-id>] <from> <to>");
  const mb = createClient({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    token: process.env.MEADOWBOARD_TOKEN,
    userAgent: "timesheet-example meadowboard-sdk-js",
  });
  await run(mb, from, to, projectId, console.log);
}
