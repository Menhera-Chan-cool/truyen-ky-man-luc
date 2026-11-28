import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, describe, vi } from "vitest";
import { validateAlignmentArtifact, type AlignmentArtifact } from "../src/lib/novel-lookup";

function makeBaseArtifact(): AlignmentArtifact {
  const vi =
    "Mở đầu xong rồi. Thiên hạ theo về nước Sở. Nàng bèn xắn áo mà lội xuống suối. Bài thơ thu.";
  const en =
    "Opening done. The entire realm submitted to Chu. She then hitched up her robes and waded into the stream. Autumn poem.";
  const gapViStart = vi.indexOf("Thiên hạ");
  const gapViEnd = gapViStart + "Thiên hạ theo về nước Sở.".length;
  const gapEnStart = en.indexOf("The entire realm");
  const gapEnEnd = gapEnStart + "The entire realm submitted to Chu.".length;

  const weakViStart = vi.indexOf("Nàng bèn");
  const weakViEnd = weakViStart + "Nàng bèn xắn áo mà lội xuống suối.".length;
  const weakEnStart = en.indexOf("She then");
  const weakEnEnd = weakEnStart + "She then hitched up her robes and waded into the stream.".length;

  const poemViStart = vi.indexOf("Bài thơ");
  const poemEnStart = en.indexOf("Autumn poem");

  return {
    schema: 1,
    codec: "reader-dom-1",
    algorithm: "test-l2",
    chapterId: "chapter-1",
    createdAt: "2026-11-28T00:00:00Z",
    refinementVersion: 1,
    editions: {
      vi: {
        revision: 1,
        versionId: "00000000-0000-4000-8000-000000000001",
        hash: "a".repeat(64),
        text: vi,
        breaks: [gapViStart, weakViStart, poemViStart],
      },
      en: {
        revision: 1,
        versionId: "00000000-0000-4000-8000-000000000002",
        hash: "b".repeat(64),
        text: en,
        breaks: [gapEnStart, weakEnStart, poemEnStart],
      },
    },
    groups: [
      {
        id: "0",
        section: "story",
        score: 0.92,
        margin: 0.3,
        vi: { start: 0, end: "Mở đầu xong rồi.".length },
        en: { start: 0, end: "Opening done.".length },
        parts: {
          vi: [{ start: 0, end: "Mở đầu xong rồi.".length }],
          en: [{ start: 0, end: "Opening done.".length }],
        },
        links: [
          { vi: [0, 6], en: [0, 7], score: 0.9 },
          { vi: [7, 15], en: [8, 12], score: 0.9 },
        ],
      },
      {
        id: "1",
        section: "story",
        score: 0.42,
        margin: -0.01,
        vi: { start: weakViStart, end: weakViEnd },
        en: { start: weakEnStart, end: weakEnEnd },
        parts: {
          vi: [
            { start: weakViStart, end: weakViStart + "Nàng bèn xắn áo".length },
            { start: weakViStart + "Nàng bèn xắn áo ".length, end: weakViEnd },
          ],
          en: [
            { start: weakEnStart, end: weakEnStart + "She then hitched up her robes".length },
            { start: weakEnStart + "She then hitched up her robes ".length, end: weakEnEnd },
          ],
        },
        links: [],
      },
      {
        id: "poem-1",
        section: "story",
        score: 0.85,
        margin: 0.2,
        tracks: {
          vi: { id: "p1", start: poemViStart, end: vi.length },
          en: { id: "p1", start: poemEnStart, end: en.length },
        },
        vi: { start: poemViStart, end: vi.length },
        en: { start: poemEnStart, end: en.length },
        links: [],
      },
    ],
    poetryScopes: {
      vi: [{ start: poemViStart, end: vi.length }],
      en: [{ start: poemEnStart, end: en.length }],
    },
    notePairs: [],
  };
}

describe("vilao residual resolver", () => {
  it("extracts only unaligned gaps, weak/uncovered groups, and unlinked phrase windows while skipping healthy and poetry groups", async () => {
    const { extractResidualTasks } = await import("../scripts/align-novel/vilao-residual");
    const artifact = makeBaseArtifact();
    const tasks = extractResidualTasks(artifact);

    const kinds = new Set(tasks.map((t) => t.kind));
    expect(kinds.has("gap")).toBe(true);
    expect(kinds.has("clause")).toBe(true);
    // Sound opening group "0" and poetry group "poem-1" must never be sent to ViLao
    expect(tasks.some((t) => t.groupId === "0")).toBe(false);
    expect(tasks.some((t) => t.groupId === "poem-1")).toBe(false);
    expect(tasks.some((t) => t.viText.includes("Bài thơ"))).toBe(false);
    const gapTask = tasks.find((t) => t.kind === "gap")!;
    expect(gapTask.viText).toContain("Thiên hạ theo về nước Sở.");
    expect(gapTask.enText).toContain("The entire realm submitted to Chu.");
  });

  it("caches ViLao responses by SHA-256 digest and skips fetch on dry-run or cache hit", async () => {
    const { resolveChapterResidual } = await import("../scripts/align-novel/vilao-residual");
    const artifact = makeBaseArtifact();
    const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), "vilao-cache-"));
    const fetchMock = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const inputMsg = JSON.parse(body.messages[1].content) as { tasks: { id: string; kind: string }[] };
      const items = inputMsg.tasks.map((t) =>
        t.kind === "gap"
          ? {
              id: t.id,
              alignments: [
                { viExact: "Thiên hạ theo về nước Sở.", enExact: "The entire realm submitted to Chu.", kind: "group" },
                { viExact: "Thiên hạ", enExact: "entire realm", kind: "phrase" },
              ],
            }
          : {
              id: t.id,
              alignments: [
                { viExact: "xắn áo mà lội xuống suối", enExact: "hitched up her robes and waded into the stream", kind: "phrase" },
              ],
            },
      );
      return new Response(
        JSON.stringify({
          model: "chib/gemini-3.8-flash",
          usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
          choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ items }) } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      // Dry-run never invokes fetch
      const dry = await resolveChapterResidual(artifact, { key: "vilao-test-key", cacheDir, dryRun: true, fetchImpl: fetchMock });
      expect(fetchMock).toHaveBeenCalledTimes(0);
      expect(dry.tasksCount).toBeGreaterThan(0);

      // Live run populates artifact and cache and normalizes baseUrl missing /v1
      const live = await resolveChapterResidual(artifact, { key: "vilao-test-key", baseUrl: "https://api.vilao.ai", cacheDir, fetchImpl: fetchMock });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.vilao.ai/v1/chat/completions");
      expect(() => validateAlignmentArtifact(live.artifact)).not.toThrow();
      expect(live.artifact.groups.some((g) => g.id.startsWith("v3-"))).toBe(true);

      // Second run hits digest cache with 0 network requests
      const cached = await resolveChapterResidual(artifact, { key: "vilao-test-key", cacheDir, fetchImpl: fetchMock });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(cached.cacheHits).toBeGreaterThan(0);
    } finally {
      await fs.rm(cacheDir, { recursive: true, force: true });
    }
  });

  it("rejects non-verbatim, duplicate-ambiguous, and negation-dropping ViLao outputs", async () => {
    const { applyResolvedItems, extractResidualTasks } = await import("../scripts/align-novel/vilao-residual");
    const base = makeBaseArtifact();
    base.editions.vi.text = "Không đi đâu cả. Không đi đâu cả. 😀 Thử nghiệm.";
    base.editions.vi.breaks = [];
    base.editions.en.text = "Go nowhere at all. Go nowhere at all. 😀 Test.";
    base.editions.en.breaks = [];
    delete base.poetryScopes;
    base.groups = [
      {
        id: "weak",
        section: "story",
        score: 0.4,
        margin: 0,
        vi: { start: 0, end: base.editions.vi.text.length },
        en: { start: 0, end: base.editions.en.text.length },
        links: [],
      },
    ];
    const tasks = extractResidualTasks(base);
    const t = tasks.find((x) => x.groupId === "weak")!;
    const out = applyResolvedItems(base, tasks, [
      {
        id: t.id,
        alignments: [
          // Duplicate occurrence inside scope -> ambiguous, must reject
          { viExact: "Không đi đâu cả.", enExact: "Go nowhere at all.", kind: "phrase" },
          // Non-verbatim paraphrase -> must reject
          { viExact: "Thử nghiệm hay", enExact: "Test", kind: "phrase" },
          // Negation mismatch ("Không..." vs positive "Test.") -> must reject
          { viExact: "Không đi đâu cả. 😀 Thử nghiệm.", enExact: "Test.", kind: "phrase" },
          // Unique exact match preserving emoji UTF-16 offset -> must accept
          { viExact: "😀 Thử nghiệm.", enExact: "😀 Test.", kind: "phrase" },
        ],
      },
    ]);
    expect(() => validateAlignmentArtifact(out)).not.toThrow();
    const pairs = out.groups[0].phrasePairs ?? [];
    expect(pairs.some((p) => base.editions.vi.text.slice(p.vi.start, p.vi.end) === "😀 Thử nghiệm.")).toBe(true);
    expect(pairs.some((p) => base.editions.vi.text.slice(p.vi.start, p.vi.end) === "Không đi đâu cả.")).toBe(false);
  });

  it("merges adjacent groups cleanly over a one-sided hanging boundary gap", async () => {
    const { applyResolvedItems, extractResidualTasks } = await import("../scripts/align-novel/vilao-residual");
    const base = makeBaseArtifact();
    const vi = "Câu một. Câu rìa treo. Câu hai.";
    const en = "Sentence one. Sentence two including hanging bit.";
    base.editions.vi = { ...base.editions.vi, text: vi, breaks: [] };
    base.editions.en = { ...base.editions.en, text: en, breaks: [] };
    delete base.poetryScopes;
    base.groups = [
      {
        id: "g0",
        section: "story",
        score: 0.8,
        margin: 0.2,
        vi: { start: 0, end: "Câu một.".length },
        en: { start: 0, end: "Sentence one.".length },
        parts: {
          vi: [{ start: 0, end: "Câu một.".length }],
          en: [{ start: 0, end: "Sentence one.".length }],
        },
        links: [],
      },
      {
        id: "g1",
        section: "story",
        score: 0.8,
        margin: 0.2,
        vi: { start: vi.indexOf("Câu hai."), end: vi.length },
        en: { start: en.indexOf("Sentence two"), end: en.length },
        parts: {
          vi: [{ start: vi.indexOf("Câu hai."), end: vi.length }],
          en: [{ start: en.indexOf("Sentence two"), end: en.length }],
        },
        links: [],
      },
    ];
    const tasks = extractResidualTasks(base);
    const hangTask = tasks.find((x) => x.mergeGroupIds);
    expect(hangTask).toBeDefined();
    const out = applyResolvedItems(base, tasks, [
      {
        id: hangTask!.id,
        alignments: [
          { viExact: "Câu rìa treo. Câu hai.", enExact: "Sentence two including hanging bit.", kind: "clause" },
        ],
      },
    ]);
    expect(() => validateAlignmentArtifact(out)).not.toThrow();
    const merged = out.groups.find((x) => x.id.startsWith("v3-"));
    expect(merged).toBeDefined();
    expect(merged!.clausePairs?.some((c) => c.vi.length === 2)).toBe(true);
  });

  it("self-diagnoses unhighlighted sentence inside covered parent clause, splits parts, and resolves crossing heuristics", async () => {
    const { applyResolvedItems, extractResidualTasks } = await import("../scripts/align-novel/vilao-residual");
    const { lookupArtifact } = await import("../src/lib/novel-lookup");
    const base = makeBaseArtifact();
    const vi = "Sớm hôm ấy người ấy ra đi rồi trưa đến bến sông rộng lớn rồi chiều tối mới tới nơi.";
    const en = "Early that morning he set out on the road. At noon he reached the wide riverbank. Only by evening did he finally reach home.";
    base.editions.vi = { ...base.editions.vi, text: vi, breaks: [] };
    base.editions.en = { ...base.editions.en, text: en, breaks: [] };
    delete base.poetryScopes;
    const viA = { start: 0, end: "Sớm hôm ấy người ấy ra đi".length };
    const viB = { start: vi.indexOf("rồi trưa"), end: vi.length };
    const viBTarget = { start: vi.indexOf("rồi chiều tối"), end: vi.length };
    const enP0 = { start: 0, end: "Early that morning he set out on the road.".length };
    const enP1 = { start: en.indexOf("At noon"), end: en.indexOf("Only by evening") - 1 };
    const enP2 = { start: en.indexOf("Only by evening"), end: en.length };
    base.groups = [
      {
        id: "gparent",
        section: "story",
        score: 0.62,
        margin: 0.14,
        vi: { start: 0, end: vi.length },
        en: { start: 0, end: en.length },
        parts: { vi: [viA, viB], en: [enP0, enP1, enP2] },
        clausePairs: [
          { vi: [viA, viB], en: [enP0, enP1, enP2], score: 0.72, margin: 0.25 },
          // Crossing heuristic pair spanning viB against enP1 (without enP2)
          { vi: [viB], en: [enP1], score: 0.65, margin: 0.1 },
        ],
        links: [],
      },
    ];
    const before = lookupArtifact(base, {
      chapterId: base.chapterId,
      locale: "en",
      revision: base.editions.en.revision,
      start: enP2.start,
      end: enP2.end,
      text: en.slice(enP2.start, enP2.end),
    });
    expect(before.passages.flatMap((p) => p.highlights)).toHaveLength(0);

    const tasks = extractResidualTasks(base);
    const clauseTask = tasks.find((t) => t.kind === "clause" && t.groupId === "gparent");
    expect(clauseTask).toBeDefined();
    expect(clauseTask!.hint).toContain("Only by evening did he finally reach home.");
    const out = applyResolvedItems(base, tasks, [
      {
        id: clauseTask!.id,
        alignments: [
          { viExact: vi.slice(viBTarget.start, viBTarget.end), enExact: en.slice(enP2.start, enP2.end), kind: "clause" },
        ],
      },
    ]);
    expect(() => validateAlignmentArtifact(out)).not.toThrow();
    const res = lookupArtifact(out, {
      chapterId: out.chapterId,
      locale: "en",
      revision: out.editions.en.revision,
      start: enP2.start,
      end: enP2.end,
      text: en.slice(enP2.start, enP2.end),
    });
    expect(res.passages.flatMap((p) => p.highlights).length).toBeGreaterThan(0);
  });

  it("chains three weak or hanging split groups into one contiguous merge", async () => {
    const { applyResolvedItems, extractResidualTasks } = await import("../scripts/align-novel/vilao-residual");
    const base = makeBaseArtifact();
    const vi = "Câu A, phần giữa, và phần cuối.";
    const en = "Sentence A, middle bit, and final piece.";
    base.editions.vi = { ...base.editions.vi, text: vi, breaks: [] };
    base.editions.en = { ...base.editions.en, text: en, breaks: [] };
    delete base.poetryScopes;
    base.groups = [
      { id: "c0", section: "story", score: 0.4, margin: 0, vi: { start: 0, end: "Câu A,".length }, en: { start: 0, end: "Sentence A,".length }, links: [] },
      { id: "c1", section: "story", score: 0.45, margin: 0.01, vi: { start: vi.indexOf("phần giữa"), end: vi.indexOf("phần giữa") + "phần giữa,".length }, en: { start: en.indexOf("middle bit"), end: en.indexOf("middle bit") + "middle bit,".length }, links: [] },
      { id: "c2", section: "story", score: 0.42, margin: 0, vi: { start: vi.indexOf("và phần cuối"), end: vi.length }, en: { start: en.indexOf("and final"), end: en.length }, links: [] },
    ];
    const tasks = extractResidualTasks(base);
    const hang = tasks.find((t) => t.mergeGroupIds?.length === 3);
    expect(hang).toBeDefined();
    const out = applyResolvedItems(base, tasks, [
      { id: hang!.id, alignments: [{ viExact: "phần giữa, và phần cuối.", enExact: "middle bit, and final piece.", kind: "phrase" }] },
    ]);
    expect(() => validateAlignmentArtifact(out)).not.toThrow();
    expect(out.groups).toHaveLength(1);
    expect(out.groups[0].phrasePairs?.length).toBe(2);
  });

  it("keeps trailing footnote markers attached without creating non-letter parts that break lookup", async () => {
    const { applyResolvedItems, extractResidualTasks } = await import("../scripts/align-novel/vilao-residual");
    const { lookupArtifact } = await import("../src/lib/novel-lookup");
    const base = makeBaseArtifact();
    const vi = "Phá cung Phái (19), làm việc ấy.";
    const en = "Overturn the palace of Fengpei (19), doing that deed.";
    base.editions.vi = { ...base.editions.vi, text: vi, breaks: [] };
    base.editions.en = { ...base.editions.en, text: en, breaks: [] };
    delete base.poetryScopes;
    base.groups = [
      {
        id: "gfn",
        section: "story",
        score: 0.45,
        margin: 0.0,
        vi: { start: 0, end: vi.length },
        en: { start: 0, end: en.length },
        parts: { vi: [{ start: 0, end: vi.length }], en: [{ start: 0, end: en.length }] },
        links: [],
      },
    ];
    const tasks = extractResidualTasks(base);
    const clause = tasks.find((t) => t.groupId === "gfn")!;
    const out = applyResolvedItems(base, tasks, [
      { id: clause.id, alignments: [{ viExact: "Phá cung Phái (19),", enExact: "Overturn the palace of Fengpei", kind: "clause" }] },
    ]);
    expect(() => validateAlignmentArtifact(out)).not.toThrow();
    for (const side of ["vi", "en"] as const) {
      for (const p of out.groups[0].parts?.[side] ?? []) {
        expect(/\p{L}/u.test(out.editions[side].text.slice(p.start, p.end))).toBe(true);
      }
    }
    const res = lookupArtifact(out, {
      chapterId: out.chapterId,
      locale: "en",
      revision: out.editions.en.revision,
      start: 0,
      end: en.length,
      text: en,
    });
    expect(res.passages.length).toBeGreaterThan(0);
  });

  it("recovers task IDs silently omitted by the model in a batch", async () => {
    const { resolveChapterResidual } = await import("../scripts/align-novel/vilao-residual");
    const base = makeBaseArtifact();
    let calls = 0;
    const fetchMock = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      calls++;
      const body = JSON.parse(String(init?.body ?? "{}"));
      const inputTasks = JSON.parse(body.messages[1].content).tasks as { id: string; kind: string }[];
      // First call drops the second item; follow-up request recovers the omitted id
      const subset = calls === 1 && inputTasks.length >= 2 ? [inputTasks[0]] : inputTasks;
      const items = subset.map((t) =>
        t.kind === "gap"
          ? { id: t.id, alignments: [{ viExact: "Thiên hạ theo về nước Sở.", enExact: "The entire realm submitted to Chu.", kind: "group" }] }
          : { id: t.id, alignments: [{ viExact: "xắn áo mà lội xuống suối", enExact: "hitched up her robes and waded into the stream", kind: "phrase" }] },
      );
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ items }) } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const out = await resolveChapterResidual(base, { key: "vilao-test-key", fetchImpl: fetchMock });
    expect(out.apiCalls).toBe(2);
    expect(out.artifact.groups.some((g) => g.id.startsWith("v3-"))).toBe(true);
    expect(out.artifact.groups.find((g) => g.id === "1")?.phrasePairs?.length ?? 0).toBeGreaterThan(0);
  });

  it("halves a failing batch when the model returns malformed output for a combined batch", async () => {
    const { resolveChapterResidual } = await import("../scripts/align-novel/vilao-residual");
    const base = makeBaseArtifact();
    const fetchMock = vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      const inputTasks = JSON.parse(body.messages[1].content).tasks as { id: string; kind: string }[];
      if (inputTasks.length > 1) {
        return new Response(
          JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "{\"items\":[{\"id\":\"broken" } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      const items = inputTasks.map((t) =>
        t.kind === "gap"
          ? { id: t.id, alignments: [{ viExact: "Thiên hạ theo về nước Sở.", enExact: "The entire realm submitted to Chu.", kind: "group" }] }
          : { id: t.id, alignments: [{ viExact: "xắn áo mà lội xuống suối", enExact: "hitched up her robes and waded into the stream", kind: "phrase" }] },
      );
      return new Response(
        JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ items }) } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const out = await resolveChapterResidual(base, { key: "vilao-test-key", fetchImpl: fetchMock });
    expect(out.artifact.groups.some((g) => g.id.startsWith("v3-"))).toBe(true);
    expect(out.artifact.groups.find((g) => g.id === "1")?.phrasePairs?.length ?? 0).toBeGreaterThan(0);
  });

  it("extractPolishTasks targets short unlinked phrase clauses and avoids v3 ID collisions across passes", async () => {
    const { applyResolvedItems, extractPolishTasks } = await import("../scripts/align-novel/vilao-residual");
    const base = makeBaseArtifact();
    const vi = "Họ đánh úp cướp thành.";
    const en = "They launched a surprise attack on the fort.";
    base.editions.vi = { ...base.editions.vi, text: vi, breaks: [] };
    base.editions.en = { ...base.editions.en, text: en, breaks: [] };
    delete base.poetryScopes;
    base.groups = [
      {
        id: "v3-0",
        section: "story",
        score: 0.9,
        margin: 0.25,
        vi: { start: 0, end: vi.length },
        en: { start: 0, end: en.length },
        links: [
          { vi: [vi.indexOf("thành"), vi.indexOf("thành") + 5], en: [en.indexOf("fort"), en.indexOf("fort") + 4], score: 0.9 },
        ],
      },
    ];
    const tasks = extractPolishTasks(base);
    const phr = tasks.find((t) => t.kind === "phrase");
    expect(phr).toBeDefined();
    expect(phr!.hint).toContain("đánh");
    expect(phr!.hint).toContain("surprise");
    const out = applyResolvedItems(base, tasks, [
      { id: phr!.id, alignments: [{ viExact: "đánh úp", enExact: "a surprise attack", kind: "phrase" }] },
    ]);
    expect(() => validateAlignmentArtifact(out)).not.toThrow();
    expect(out.groups[0].phrasePairs?.some((p) => vi.slice(p.vi.start, p.vi.end) === "đánh úp")).toBe(true);
  });

  it("matches phrasePairs when selection omits only leading or trailing function words", async () => {
    const { lookupArtifact } = await import("../src/lib/novel-lookup");
    const base = makeBaseArtifact();
    const vi = "Việc binh ở trí chứ không phải ở sức.";
    const en = "War depends upon wisdom, not brute strength.";
    base.editions.vi = { ...base.editions.vi, text: vi, breaks: [] };
    base.editions.en = { ...base.editions.en, text: en, breaks: [] };
    delete base.poetryScopes;
    const viFull = vi.indexOf("ở trí");
    const viFullEnd = vi.indexOf("sức") + 3;
    const enFull = en.indexOf("wisdom");
    const enFullEnd = en.indexOf("strength") + "strength".length;
    base.groups = [
      {
        id: "g0",
        section: "story",
        score: 0.9,
        margin: 0.25,
        vi: { start: 0, end: vi.length },
        en: { start: 0, end: en.length },
        phrasePairs: [
          { vi: { start: viFull, end: viFullEnd }, en: { start: enFull, end: enFullEnd }, score: 0.9, margin: 0.25, from: "vi" },
        ],
        links: [],
      },
    ];
    const q = "trí chứ không phải ở sức";
    const qs = vi.indexOf(q);
    const res = lookupArtifact(base, { chapterId: base.chapterId, locale: "vi", revision: base.editions.vi.revision, start: qs, end: qs + q.length, text: q });
    const hl = res.passages.flatMap((p) => p.highlights.map((h) => en.slice(h.start, h.end)));
    expect(hl).toEqual(["wisdom, not brute strength"]);

    // Also match when selection adds only a leading article outside the stored phrasePair
    base.editions.en.text = "He presented a memorial of strategy.";
    base.editions.vi.text = "Ông dâng một bài sách.";
    const enM = base.editions.en.text.indexOf("memorial of strategy");
    const viM = base.editions.vi.text.indexOf("bài sách");
    base.groups[0] = {
      id: "g0",
      section: "story",
      score: 0.9,
      margin: 0.25,
      vi: { start: 0, end: base.editions.vi.text.length },
      en: { start: 0, end: base.editions.en.text.length },
      phrasePairs: [
        { vi: { start: viM, end: viM + "bài sách".length }, en: { start: enM, end: enM + "memorial of strategy".length }, score: 0.9, margin: 0.25, from: "en" },
      ],
      links: [],
    };
    const qa = "a memorial of strategy";
    const qas = base.editions.en.text.indexOf(qa);
    const resA = lookupArtifact(base, { chapterId: base.chapterId, locale: "en", revision: base.editions.en.revision, start: qas, end: qas + qa.length, text: qa });
    expect(resA.passages.flatMap((p) => p.highlights.map((h) => base.editions.vi.text.slice(h.start, h.end)))).toEqual(["bài sách"]);
  });

  it("extends closing tail prose group over trailing unaligned sentence before notes", async () => {
    const { applyResolvedItems, extractPolishTasks } = await import("../scripts/align-novel/vilao-residual");
    const base = makeBaseArtifact();
    const vi = "Đốt hết sách và chiếm hết nhà mới có thể được.Chú thích(1) Đông Triều.";
    const en = "Burn all its books and seize all its temples. Only then could it be done.Notes(1) Dong Trieu.";
    base.editions.vi = { ...base.editions.vi, text: vi, breaks: [vi.indexOf("Chú thích")] };
    base.editions.en = { ...base.editions.en, text: en, breaks: [en.indexOf("Notes")] };
    delete base.poetryScopes;
    base.groups = [
      {
        id: "76",
        section: "story",
        score: 0.85,
        margin: 0.2,
        vi: { start: 0, end: vi.indexOf("Chú thích") },
        en: { start: 0, end: en.indexOf(" Only then") },
        links: [],
      },
    ];
    const tasks = extractPolishTasks(base, true);
    const tail = tasks.find((t) => t.id.includes(":p2tail:76"));
    expect(tail).toBeDefined();
    expect(tail!.enText).toContain("Only then could it be done.");
    const out = applyResolvedItems(base, tasks, [
      {
        id: tail!.id,
        alignments: [
          { viExact: "Đốt hết sách và chiếm hết nhà", enExact: "Burn all its books and seize all its temples.", kind: "clause" },
          { viExact: "mới có thể được.", enExact: "Only then could it be done.", kind: "clause" },
        ],
      },
    ]);
    expect(() => validateAlignmentArtifact(out)).not.toThrow();
    const merged = out.groups.find((g) => g.id.startsWith("v3-"));
    expect(merged).toBeDefined();
    expect(en.slice(merged!.en.start, merged!.en.end)).toContain("Only then could it be done.");
  });

  it("expands contextOnly poem boundary over adjacent uncovered lines and writes valid correspondences", async () => {
    const { applyResolvedItems, extractPolishTasks } = await import("../scripts/align-novel/vilao-residual");
    const { lookupArtifact } = await import("../src/lib/novel-lookup");
    const base = makeBaseArtifact();
    const vi = "Mở đầu.\nDòng thơ một.\nDòng thơ hai.\nKết thúc.";
    const en = "Opening.\nLine one of verse.\nLine two of verse.\nEnding.";
    base.editions.vi = { ...base.editions.vi, text: vi, breaks: [] };
    base.editions.en = { ...base.editions.en, text: en, breaks: [] };
    const pViS = vi.indexOf("Dòng thơ một.");
    const pViE = vi.indexOf("Dòng thơ hai.") + "Dòng thơ hai.".length;
    const pEnS = en.indexOf("Line two of verse.");
    const pEnE = pEnS + "Line two of verse.".length;
    base.groups = [
      { id: "g0", section: "story", score: 0.9, margin: 0.3, vi: { start: 0, end: "Mở đầu.".length }, en: { start: 0, end: "Opening.".length }, links: [] },
      { id: "g1", section: "story", score: 0.9, margin: 0.3, vi: { start: vi.indexOf("Kết thúc."), end: vi.length }, en: { start: en.indexOf("Ending."), end: en.length }, links: [] },
    ];
    base.poems = [
      {
        vi: { id: "pv", start: pViS, end: pViE, lines: [{ start: pViS, end: vi.indexOf("Dòng thơ một.") + "Dòng thơ một.".length }, { start: vi.indexOf("Dòng thơ hai."), end: pViE }] },
        en: { id: "pe", start: pEnS, end: pEnE, lines: [{ start: pEnS, end: pEnE }] },
        score: 0.7,
        margin: 0.1,
        primary: { vi: true, en: true },
        correspondences: [],
        contextOnly: true,
      },
    ];
    base.poetryScopes = { vi: [{ start: pViS, end: pViE }], en: [{ start: pEnS, end: pEnE }] };

    const tasks = extractPolishTasks(base, true);
    const poemTask = tasks.find((t) => t.kind === "poem");
    expect(poemTask).toBeDefined();
    expect(poemTask!.enText).toContain("[E0] Line one of verse.");
    expect(poemTask!.enText).toContain("[E1] Line two of verse.");

    const out = applyResolvedItems(base, tasks, [
      {
        id: poemTask!.id,
        alignments: [
          { viExact: "0", enExact: "0", kind: "clause" },
          { viExact: "1", enExact: "1", kind: "clause" },
        ],
      },
    ]);
    expect(() => validateAlignmentArtifact(out)).not.toThrow();
    expect(out.poems![0].contextOnly).toBe(false);
    expect(out.poems![0].correspondences).toHaveLength(2);

    const q = "Line one of verse.";
    const qs = en.indexOf(q);
    const res = lookupArtifact(out, { chapterId: out.chapterId, locale: "en", revision: out.editions.en.revision, start: qs, end: qs + q.length, text: q });
    expect(res.status).toBe("uncertain");
    expect(res.passages.flatMap((p) => p.highlights.map((h) => vi.slice(h.start, h.end)))).toEqual(["Dòng thơ một."]);
  });

  it("extends group backward over leading gap when sentence starts before group.start", async () => {
    const { applyResolvedItems, extractPolishTasks } = await import("../scripts/align-novel/vilao-residual");
    const base = makeBaseArtifact();
    const vi = "Mở đầu. Khi người đàn bà bước vào cửa nhà quyền quý. Người đời ví với Lục Châu.";
    const en = "Opening. Whenever a young woman entered a noble and wealthy household, people likened her to Luzhu.";
    base.editions.vi = { ...base.editions.vi, text: vi, breaks: [] };
    base.editions.en = { ...base.editions.en, text: en, breaks: [] };
    delete base.poetryScopes;
    const viS = vi.indexOf("Người đời");
    base.groups = [
      { id: "56", section: "story", score: 0.9, margin: 0.3, vi: { start: 0, end: "Mở đầu.".length }, en: { start: 0, end: "Opening.".length }, links: [] },
      {
        id: "57",
        section: "story",
        score: 0.72,
        margin: 0.17,
        vi: { start: viS, end: vi.length },
        en: { start: en.indexOf("likened her"), end: en.length },
        clausePairs: [
          { vi: [{ start: viS, end: vi.length }], en: [{ start: en.indexOf("likened her"), end: en.length }], score: 0.72, margin: 0.17 },
        ],
        links: [],
      },
    ];
    const tasks = extractPolishTasks(base, true);
    const lead = tasks.find((t) => t.id.includes(":p2extlead:57"));
    expect(lead).toBeDefined();
    expect(lead!.enText).toBe("Whenever a young woman entered a noble and wealthy household, people likened her to Luzhu.");
    const out = applyResolvedItems(base, tasks, [
      { id: lead!.id, alignments: [{ viExact: "Khi người đàn bà bước vào cửa nhà quyền quý. Người đời ví với Lục Châu.", enExact: "Whenever a young woman entered a noble and wealthy household, people likened her to Luzhu.", kind: "clause" }] },
    ]);
    expect(() => validateAlignmentArtifact(out)).not.toThrow();
    const merged = out.groups.find((g) => g.id.startsWith("v3-"));
    expect(merged).toBeDefined();
    expect(merged!.en.start).toBe(en.indexOf("Whenever"));
  });
});
