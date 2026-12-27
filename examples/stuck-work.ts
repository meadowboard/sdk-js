// Lists the items of a project that have been in progress or in review for
// longer than 85% of the project's recently finished work took: the work
// most likely to be stuck. It reads the 85th percentile from the cycle time
// insight's summary, then queries the items that entered their status
// before that long ago, oldest first.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_TOKEN=... node examples/stuck-work.ts <project-id>
import { fileURLToPath } from "node:url";
import { createClient, paginate, unwrap, type Client } from "@meadowboard/sdk";

/** How much finished work the threshold is based on. */
const WEEKS = 12;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A length of time as whole days, or hours under a day. */
const days = (ms: number) => (ms < DAY ? `${Math.round(ms / HOUR)}h` : `${Math.round(ms / DAY)}d`);
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export async function run(
  mb: Client,
  projectId: string,
  write: (line: string) => void,
  now = Date.now(),
): Promise<void> {
  const project = { field: "project", op: "in" as const, value: [projectId] };
  const series = unwrap(
    await mb.POST("/insights/series", {
      body: {
        chart: "cycle_time",
        filter: project,
        from: isoDay(now - (7 * WEEKS - 1) * DAY),
        to: isoDay(now),
        interval: "week",
        // Fields with a default in the spec are required by the generated types.
        measure: "count",
        time_zone: "UTC",
        include_archived: false,
      },
    }),
  );
  if (!series.summary) throw new Error("the server is too old to summarise insights (needs specs-v0.7.0)");
  const p85 = series.summary.p85_hours;
  if (p85 === null || p85 === undefined) {
    write(`No work finished in the last ${WEEKS} weeks to compare with.`);
    return;
  }
  const threshold = p85 * HOUR;
  write(`85% of the work finished in the last ${WEEKS} weeks took ${days(threshold)} or less. Taking longer:`);

  const items = paginate(async (cursor) => {
    const page = unwrap(
      await mb.POST("/items/query", {
        params: { query: cursor ? { cursor } : {} },
        body: {
          filter: {
            all: [
              project,
              { field: "status_category", op: "in", value: ["in_progress", "review"] },
              { field: "status_changed_at", op: "before", value: new Date(now - threshold).toISOString() },
            ],
          },
          order_by: { field: "status_changed_at", direction: "asc" },
          include_archived: false,
        },
      }),
    );
    return { items: page.items, nextCursor: page.next_cursor };
  });
  let found = false;
  for await (const item of items) {
    found = true;
    const age = item.status_changed_at ? days(now - Date.parse(item.status_changed_at)) : "?";
    write(`#${item.number}\t${age}\t${item.title}`);
  }
  if (!found) write("Nothing.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const projectId = process.argv[2];
  if (!projectId) throw new Error("usage: stuck-work <project-id>");
  const mb = createClient({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    token: process.env.MEADOWBOARD_TOKEN,
    userAgent: "stuck-work-example meadowboard-sdk-js",
  });
  await run(mb, projectId, console.log);
}
