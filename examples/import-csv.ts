// Creates items in a project from a CSV file, such as an export from
// another tracker or a spreadsheet. The first row names the columns;
// title is required, and description, status, priority and labels are
// used when present. Other columns are ignored.
//
// Without --apply it only prints what it would create and which values it
// couldn't map, so you can fix the file first.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_TOKEN=... node examples/import-csv.ts [--apply] <project-id> <file.csv>
//
// A status matches one of the project's statuses by name, ignoring case,
// or else a status category such as "In progress"; an empty status leaves
// the project's default. A priority is 0–4 or none, urgent, high, medium
// or low. Labels are separated by semicolons and must already exist in
// the project.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createClient, mutate, unwrap, uuidv7, type Client } from "@meadowboard/sdk";

const PRIORITIES: Record<string, number> = { none: 0, urgent: 1, high: 2, medium: 3, low: 4 };

// parseCSV reads RFC 4180 CSV: fields separated by commas, rows by line
// breaks, and quoted fields that may hold both and doubled quotes.
export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export async function run(
  mb: Client,
  projectId: string,
  csv: string,
  apply: boolean,
  write: (line: string) => void,
): Promise<void> {
  const detail = unwrap(await mb.GET("/projects/{projectId}", { params: { path: { projectId } } }));
  const [header, ...rows] = parseCSV(csv);
  const col = new Map((header ?? []).map((name, i) => [name.trim().toLowerCase(), i]));
  if (!col.has("title")) throw new Error("the file has no title column");
  const cell = (row: string[], name: string) => (row[col.get(name) ?? -1] ?? "").trim();

  // A status by its own name, or else the first status of the category
  // the value names, such as "In progress".
  const matchStatus = (value: string) =>
    detail.statuses.find((s) => s.name?.toLowerCase() === value.toLowerCase()) ??
    detail.statuses.find((s) => s.category === value.toLowerCase().replace(/[ -]/g, "_"));

  let created = 0;
  for (const [index, row] of rows.entries()) {
    const line = index + 2;
    const title = cell(row, "title");
    if (!title) {
      write(`row ${line}: skipped, no title`);
      continue;
    }
    const notes: string[] = [];
    const description = cell(row, "description");
    const statusValue = cell(row, "status");
    const status = statusValue ? matchStatus(statusValue) : undefined;
    if (statusValue && !status) notes.push(`no status "${statusValue}"`);
    const priorityValue = cell(row, "priority");
    let priority: number | undefined;
    if (priorityValue) {
      const n = PRIORITIES[priorityValue.toLowerCase()] ?? (/^[0-4]$/.test(priorityValue) ? Number(priorityValue) : undefined);
      if (n === undefined) notes.push(`no priority "${priorityValue}"`);
      priority = n;
    }
    const labelIds: string[] = [];
    for (const name of cell(row, "labels").split(";").map((n) => n.trim()).filter(Boolean)) {
      const label = detail.labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
      if (label) labelIds.push(label.id);
      else notes.push(`no label "${name}"`);
    }

    let what = "would create";
    if (apply) {
      const result = await mutate(mb, "createItem", {
        item_id: uuidv7(),
        project_id: projectId,
        title,
        ...(description ? { body_md: description } : {}),
        ...(status ? { status_id: status.id } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(labelIds.length ? { label_ids: labelIds } : {}),
      });
      what = result.status;
      created++;
    }
    write(`row ${line}: ${what} "${title}"${notes.length ? ` (${notes.join(", ")})` : ""}`);
  }
  if (apply) write(`${created} items submitted to ${detail.project.key}.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const apply = args[0] === "--apply";
  const [projectId, file] = apply ? args.slice(1) : args;
  if (!projectId || !file) throw new Error("usage: import-csv [--apply] <project-id> <file.csv>");
  const mb = createClient({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    token: process.env.MEADOWBOARD_TOKEN,
    userAgent: "import-csv-example meadowboard-sdk-js",
  });
  await run(mb, projectId, readFileSync(file, "utf8"), apply, console.log);
}
