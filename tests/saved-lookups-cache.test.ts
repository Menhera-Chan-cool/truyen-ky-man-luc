import { describe, expect, it } from "vitest";
import { mergeSavedLookups, parseSavedLookups, savedLookupId, savedLookupsToCsv, toggleSavedLookup } from "../src/lib/reader-extras";
import { parseReaderBackup } from "../src/lib/reader-backup";
import { cachedChapterAlignment } from "../src/lib/offline-alignment";
import { buildBilingualSpeechQueue } from "../src/lib/bilingual-speech";
import type { AlignmentArtifact } from "../src/lib/novel-lookup";
import type { Book } from "../src/lib/types";

describe("saved lookups, backup, CSV export & bilingual TTS", () => {
  it("toggles, deduplicates, validates, merges, backs up, and exports saved lookups as CSV", () => {
    const id = savedLookupId("chapter-1", "en", 10, 34);
    const item = { id, chapterId: "chapter-1", locale: "en" as const, revision: 1, start: 10, end: 34, source: 'benevolence, "not" tyranny', target: "nhân chứ không phải ở bạo", at: 1000 };
    const added = toggleSavedLookup([], item);
    expect(added).toEqual([item]);
    expect(toggleSavedLookup(added, item)).toEqual([]);
    expect(parseSavedLookups([item, { id: "bad", chapterId: "../evil", locale: "en", revision: 1, start: 0, end: 5, source: "x", target: "y", at: 1 }, null])).toEqual([item]);
    expect(mergeSavedLookups([item], [item])).toHaveLength(1);
    const csv = savedLookupsToCsv([item]);
    expect(csv.startsWith("\uFEFFSource,Target,Chapter,Direction,SavedAt")).toBe(true);
    expect(csv).toContain('"benevolence, ""not"" tyranny","nhân chứ không phải ở bạo","chapter-1","EN->VI"');
    const parsed = parseReaderBackup(JSON.stringify({ format: "truyen-ky-man-luc-reader-backup", version: 1, bookId: "truyen-ky-man-luc", exportedAt: "2026-11-29T00:00:00.000Z", settings: null, progress: [], annotations: [], savedLookups: [item] }));
    expect(parsed.savedLookups).toEqual([item]);
  });

  it("returns undefined synchronously when chapter alignment is not yet warmed", () => {
    const book = { chapters: [{ id: "chapter-1", vi: { kind: "text", revision: 1 }, en: { kind: "text", revision: 1 } }] } as unknown as Book;
    expect(cachedChapterAlignment(book, "chapter-1")).toBeUndefined();
  });

  it("builds alternating source and counterpart segments for bilingual TTS", () => {
    const vi = "Anh tới. Cô đi.", en = "He arrived. She left.";
    const art: AlignmentArtifact = {
      schema: 1, codec: "reader-dom-1", algorithm: "labse-poetry-mbert-3", chapterId: "chapter-1", createdAt: "2026-11-29T00:00:00Z",
      editions: {
        vi: { revision: 1, versionId: "00000000-0000-4000-8000-000000000001", hash: "a".repeat(64), text: vi },
        en: { revision: 1, versionId: "00000000-0000-4000-8000-000000000002", hash: "b".repeat(64), text: en },
      },
      groups: [
        { id: "0", section: "story", vi: { start: 0, end: 8 }, en: { start: 0, end: 11 }, score: 0.9, margin: 0.2, links: [] },
        { id: "1", section: "story", vi: { start: 9, end: 15 }, en: { start: 12, end: 21 }, score: 0.9, margin: 0.2, links: [] },
      ],
    };
    const q = buildBilingualSpeechQueue(art, "vi");
    expect(q).toEqual([
      { text: "Anh tới.", offset: 0, lang: "vi" },
      { text: "He arrived.", lang: "en" },
      { text: "Cô đi.", offset: 9, lang: "vi" },
      { text: "She left.", lang: "en" },
    ]);
  });
});
