import { describe, expect, it } from "vitest";
import { CursorRepeatedError, paginate } from "../src/index.js";
import type { Page } from "../src/index.js";

function fetcher(pages: Record<string, Page<number>>) {
  const calls: (string | undefined)[] = [];
  const fetchPage = async (cursor: string | undefined) => {
    calls.push(cursor);
    const page = pages[cursor ?? ""];
    if (!page) throw new Error(`unknown cursor ${cursor}`);
    return page;
  };
  return { calls, fetchPage };
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}

describe("paginate", () => {
  it.each<{ name: string; pages: Record<string, Page<number>>; want: number[]; calls: (string | undefined)[] }>([
    {
      name: "follows cursors until null",
      pages: {
        "": { items: [1, 2], nextCursor: "p2" },
        p2: { items: [3], nextCursor: "p3" },
        p3: { items: [4], nextCursor: null },
      },
      want: [1, 2, 3, 4],
      calls: [undefined, "p2", "p3"],
    },
    { name: "an empty cursor ends the list", pages: { "": { items: [1], nextCursor: "" } }, want: [1], calls: [undefined] },
    {
      name: "an empty page in the middle continues",
      pages: { "": { items: [], nextCursor: "p2" }, p2: { items: [7], nextCursor: null } },
      want: [7],
      calls: [undefined, "p2"],
    },
  ])("$name", async ({ pages, want, calls: wantCalls }) => {
    const { calls, fetchPage } = fetcher(pages);
    expect(await collect(paginate(fetchPage))).toEqual(want);
    expect(calls).toEqual(wantCalls);
  });

  it("throws instead of looping on a repeated cursor", async () => {
    const { calls, fetchPage } = fetcher({
      "": { items: [1], nextCursor: "p2" },
      p2: { items: [2], nextCursor: "p2" },
    });
    const got: number[] = [];
    await expect(
      (async () => {
        for await (const v of paginate(fetchPage)) got.push(v);
      })(),
    ).rejects.toBeInstanceOf(CursorRepeatedError);
    expect(got).toEqual([1, 2]);
    expect(calls).toEqual([undefined, "p2"]);
  });

  it("fetches no more pages after the loop breaks", async () => {
    const { calls, fetchPage } = fetcher({
      "": { items: [1, 2], nextCursor: "p2" },
      p2: { items: [3], nextCursor: null },
    });
    for await (const v of paginate(fetchPage)) if (v === 1) break;
    expect(calls).toEqual([undefined]);
  });

  it("passes on fetch errors and stops when aborted", async () => {
    await expect(collect(paginate(async () => Promise.reject(new Error("boom"))))).rejects.toThrow("boom");
    const { calls, fetchPage } = fetcher({ "": { items: [1], nextCursor: null } });
    const controller = new AbortController();
    controller.abort();
    await expect(collect(paginate(fetchPage, { signal: controller.signal }))).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
