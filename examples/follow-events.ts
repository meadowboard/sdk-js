// Prints events as they happen and saves the cursor to a file, so a restart
// continues where it stopped. Stop it with Ctrl+C.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_TOKEN=... node examples/follow-events.ts [cursor-file]
import { readFile, rename, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createClient, CursorTooOldError, EventFeed, type Client } from "@meadowboard/sdk";

export async function run(
  mb: Client,
  cursorFile: string,
  write: (line: string) => void,
  options: { signal?: AbortSignal; pollIntervalMs?: number } = {},
): Promise<void> {
  const feed = new EventFeed(mb, { after: await loadCursor(cursorFile), ...options });
  for await (const ev of feed) {
    write(`${ev.seq}\t${ev.type}\t${ev.actor.display_name}`);
    await saveCursor(cursorFile, feed.cursor);
  }
}

async function loadCursor(path: string): Promise<number> {
  try {
    return Number.parseInt(await readFile(path, "utf8"), 10);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
}

// Written atomically, so a crash never leaves a truncated file behind.
async function saveCursor(path: string, seq: number): Promise<void> {
  await writeFile(`${path}.tmp`, `${seq}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cursorFile = process.argv[2] ?? "meadowboard.cursor";
  const mb = createClient({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    token: process.env.MEADOWBOARD_TOKEN,
    userAgent: "follow-events-example meadowboard-sdk-js",
  });
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  try {
    await run(mb, cursorFile, console.log, { signal: controller.signal });
  } catch (e) {
    if (e instanceof CursorTooOldError) {
      console.error(`${e.message}: delete ${cursorFile} to start from the oldest retained event`);
      process.exitCode = 1;
    } else if (!controller.signal.aborted) {
      throw e;
    }
  }
}
