// A small agent: follows the event feed and adds a label to every new item
// whose title contains a keyword. It shows the event feed, typed event
// payloads and typed mutations working together. Stop it with Ctrl+C.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_TOKEN=... node examples/auto-label.ts <label-id> <keyword>
//
// The token needs the items:write scope. Changes the agent may not make
// directly come back as proposals for a person to review.
import { fileURLToPath } from "node:url";
import { createClient, EventFeed, isKnownEvent, mutate, type Client } from "@meadowboard/sdk";

export async function run(
  mb: Client,
  labelId: string,
  keyword: string,
  write: (line: string) => void,
  options: { signal?: AbortSignal; pollIntervalMs?: number } = {},
): Promise<void> {
  const needle = keyword.toLowerCase();
  for await (const ev of new EventFeed(mb, options)) {
    if (!isKnownEvent(ev)) continue; // a newer server can send types this SDK does not know
    if (ev.type !== "item.created") continue;
    const { item } = ev.payload;
    if (!item.title.toLowerCase().includes(needle)) continue;
    // addLabel is idempotent, so handling the same event again is harmless.
    const result = await mutate(mb, "addLabel", { item_id: item.id, label_id: labelId }, { signal: options.signal });
    write(`#${item.number} ${item.title}: ${result.status}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [labelId, keyword] = process.argv.slice(2);
  if (!labelId || !keyword) {
    console.error("usage: auto-label.ts <label-id> <keyword>");
    process.exit(2);
  }
  const mb = createClient({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    token: process.env.MEADOWBOARD_TOKEN,
    userAgent: "auto-label-example meadowboard-sdk-js",
  });
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  try {
    await run(mb, labelId, keyword, console.log, { signal: controller.signal });
  } catch (e) {
    if (!controller.signal.aborted) throw e;
  }
}
