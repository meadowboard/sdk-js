import { describe, expect, expectTypeOf, it } from "vitest";
import { eventTypes, isKnownEvent } from "../src/index.js";
import type { Event, KnownEventType, Schemas } from "../src/index.js";

const base = {
  seq: 1,
  id: "0193c9e2-0000-7000-8000-000000000001",
  schema_version: 1,
  workspace_id: "0193c9e2-0000-7000-8000-000000000009",
  occurred_at: "2026-12-02T17:50:00Z",
  actor: { id: "0193c9e2-0000-7000-8000-000000000002", kind: "agent" as const },
  subject: { kind: "item", id: "0193c9e2-0000-7000-8000-000000000003" },
};

describe("typed events", () => {
  it("narrows the payload by type", () => {
    const ev = {
      ...base,
      type: "item.updated",
      payload: { version: 2, changes: { title: { from: "Old", to: "New" } } },
    } as unknown as Event;

    expect(isKnownEvent(ev)).toBe(true);
    if (isKnownEvent(ev) && ev.type === "item.updated") {
      expectTypeOf(ev.payload).toEqualTypeOf<Schemas["ItemUpdatedPayload"]>();
      expect(ev.payload.changes.title?.to).toBe("New");
    }
  });

  it("rejects types the specs do not define", () => {
    expect(isKnownEvent({ ...base, type: "item.teleported", payload: {} } as unknown as Event)).toBe(false);
  });

  it("covers every EventType in the specs", () => {
    expectTypeOf<KnownEventType>().toEqualTypeOf<Schemas["EventType"]>();
    expect(new Set(eventTypes).size).toBe(eventTypes.length);
  });
});
