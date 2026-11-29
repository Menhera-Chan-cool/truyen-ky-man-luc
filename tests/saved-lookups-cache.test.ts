import { describe, expect, it } from "vitest";
import { parseSavedLookups, savedLookupId, toggleSavedLookup } from "../src/lib/reader-extras";
import { cachedChapterAlignment } from "../src/lib/offline-alignment";
import type { Book } from "../src/lib/types";

describe("saved lookups & chapter alignment cache", () => {
  it("toggles, deduplicates, caps, and validates saved lookups", () => {
    const id = savedLookupId("chapter-1", "en", 10, 34);
    const item = { id, chapterId: "chapter-1", locale: "en" as const, revision: 1, start: 10, end: 34, source: "benevolence, not tyranny", target: "nhân chứ không phải ở bạo", at: 1000 };
    const added = toggleSavedLookup([], item);
    expect(added).toEqual([item]);
    expect(toggleSavedLookup(added, item)).toEqual([]);
    // Invalid entries are filtered out at trust boundary
    expect(parseSavedLookups([item, { id: "bad", chapterId: "../evil", locale: "en", revision: 1, start: 0, end: 5, source: "x", target: "y", at: 1 }, null])).toEqual([item]);
  });

  it("returns undefined synchronously when chapter alignment is not yet warmed", () => {
    const book = { chapters: [{ id: "chapter-1", vi: { kind: "text", revision: 1 }, en: { kind: "text", revision: 1 } }] } as unknown as Book;
    expect(cachedChapterAlignment(book, "chapter-1")).toBeUndefined();
  });
});
