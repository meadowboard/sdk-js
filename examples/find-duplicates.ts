// A triage agent that keeps a person in the loop. It follows the event
// feed. For every new item it asks the server for semantically similar
// items. When the closest one scores at least the threshold, it proposes a
// "duplicates" link for a person to review, instead of linking the items
// itself. Stop it with Ctrl+C.
//
//   MEADOWBOARD_URL=... MEADOWBOARD_TOKEN=... node examples/find-duplicates.ts [min-score]
//
// The token needs the items:read and items:propose scopes. Similarity
// search needs an embedding provider configured for the workspace.
import { fileURLToPath } from "node:url";
import { createClient, EventFeed, isKnownEvent, MeadowboardProblem, propose, unwrap, type Client } from "@meadowboard/sdk";

export async function run(
  mb: Client,
  minScore: number,
  write: (line: string) => void,
  options: { signal?: AbortSignal; pollIntervalMs?: number } = {},
): Promise<void> {
  for await (const ev of new EventFeed(mb, options)) {
    if (!isKnownEvent(ev)) continue; // a newer server can send types this SDK does not know
    if (ev.type !== "item.created") continue;
    const { item } = ev.payload;

    let best;
    try {
      const { results } = unwrap(
        await mb.POST("/search/similar", {
          body: { item_id: item.id, limit: 1, min_score: minScore },
          ...(options.signal ? { signal: options.signal } : {}),
        }),
      );
      // Results are closest first. Check the score too, in case the server
      // ignores min_score.
      best = results[0] && results[0].score >= minScore ? results[0] : undefined;
    } catch (e) {
      if (e instanceof MeadowboardProblem && e.reasonKey === "search.embeddings_unavailable") {
        // No embedding provider, or items are still being embedded for a
        // new model. Skip this item rather than stopping.
        write(`#${item.number}: similarity search unavailable, skipped`);
        continue;
      }
      throw e;
    }
    if (!best) continue;

    const score = best.score.toFixed(2);
    await propose(
      mb,
      "linkItems",
      { from_item_id: item.id, to_item_id: best.item.id, kind: "duplicates" },
      {
        rationale: `#${item.number} looks like a duplicate of #${best.item.number} "${best.item.title}" (similarity ${score}).`,
        ...(options.signal ? { signal: options.signal } : {}),
      },
    );
    write(`#${item.number}: proposed as a duplicate of #${best.item.number} (${score})`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const minScore = Number(process.argv[2] ?? "0.9");
  if (!(minScore >= 0 && minScore <= 1)) {
    console.error("usage: find-duplicates.ts [min-score between 0 and 1]");
    process.exit(2);
  }
  const mb = createClient({
    baseUrl: process.env.MEADOWBOARD_URL ?? "",
    token: process.env.MEADOWBOARD_TOKEN,
    userAgent: "find-duplicates-example meadowboard-sdk-js",
  });
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  try {
    await run(mb, minScore, console.log, { signal: controller.signal });
  } catch (e) {
    if (!controller.signal.aborted) throw e;
  }
}
