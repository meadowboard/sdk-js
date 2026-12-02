import type { Event } from "./feed.js";
import { eventTypes } from "./payloads.gen.js";
import type { EventPayloads } from "./payloads.gen.js";

export type { EventPayloads } from "./payloads.gen.js";
export { eventTypes } from "./payloads.gen.js";

/** An event type that the pinned specs define. */
export type KnownEventType = keyof EventPayloads;

/**
 * An event whose payload is typed by its `type`. Narrow it with a check on
 * `type`, for example `if (ev.type === "item.updated") ev.payload.changes`.
 */
export type TypedEvent = {
  [T in KnownEventType]: Omit<Event, "type" | "payload"> & { type: T; payload: EventPayloads[T] };
}[KnownEventType];

const known: ReadonlySet<string> = new Set(eventTypes);

/**
 * Whether the pinned specs define this event's type. Newer servers may send
 * types this SDK does not know; skip those.
 *
 * ```ts
 * for await (const ev of feed) {
 *   if (!isKnownEvent(ev)) continue;
 *   if (ev.type === "item.updated" && ev.payload.changes.title) console.log(ev.payload.changes.title.to);
 * }
 * ```
 */
export function isKnownEvent(ev: Event): ev is TypedEvent {
  return known.has(ev.type);
}
