import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import {
  alignmentUnits,
  lookupArtifact,
  validateAlignmentArtifact,
  type AlignmentArtifact,
  type ClausePair,
  type PhrasePair,
  type TextSpan,
} from "../../src/lib/novel-lookup";
import { alignmentStructure } from "../../src/lib/novel-lookup-structure";
import type { Locale } from "../../src/lib/types";

export type ResidualTask = {
  id: string;
  chapterId: string;
  kind: "gap" | "clause" | "phrase" | "poem";
  groupId?: string;
  mergeGroupIds?: string[];
  poemIndex?: number;
  poemAppend?: boolean;
  poemPrepend?: boolean;
  poemViLines?: TextSpan[];
  poemEnLines?: TextSpan[];
  viScope: TextSpan;
  enScope: TextSpan;
  viText: string;
  enText: string;
  hint?: string;
};

export type ViLaoAlignmentItem = {
  viExact: string;
  enExact: string;
  kind: "group" | "clause" | "phrase";
};

export type ViLaoResolvedTask = {
  id: string;
  alignments: ViLaoAlignmentItem[];
};

const STOP: Record<Locale, Set<string>> = {
  en: new Set(
    "a an the of to for from by with in on at as and or but is was were be been being am are it its his her their our your my i we you he she they them him us me this that these those than then so not no do does did has have had will would can could may might shall should must there here who whom whose which what when where while if how why all also only just very too more most some such any each both other up down out over off upon about after before through between under until once again".split(
      " ",
    ),
  ),
  vi: new Set(
    "của và hoặc nhưng các những thì mà là ở với bởi vì cho từ tại đã đang sẽ có không được một này đó ấy cũng rất lại đều chỉ nên bèn thế vậy nào gì như hay rồi đến khi trong để rằng cả vẫn cứ hãy chớ đừng chưa chẳng thôi vừa liền ra vào lên xuống về qua sang theo cùng nhau bằng do nếu dù tuy dẫu hơn nhất mỗi".split(
      " ",
    ),
  ),
};

const trustedCp = (p: ClausePair) => (p.score >= 0.5 || (p.residual === true && p.score >= 0.4)) && p.margin >= 0.03;
const overlaps = (a: TextSpan, b: TextSpan) => a.start < b.end && b.start < a.end;
const contains = (outer: TextSpan, inner: TextSpan) => outer.start <= inner.start && outer.end >= inner.end;

function protectedSpans(artifact: AlignmentArtifact): Record<Locale, TextSpan[]> {
  const out: Record<Locale, TextSpan[]> = { vi: [], en: [] };
  for (const locale of ["vi", "en"] as const) {
    const st = alignmentStructure(artifact, locale);
    out[locale] = [
      ...st.headings.map((h) => h.span),
      ...st.originals,
      ...st.notes,
      ...(artifact.poetryScopes?.[locale] ?? []),
      ...(artifact.poems?.map((p) => p[locale]) ?? []),
      ...artifact.groups.filter((g) => g.tracks || (g.section !== "story" && g.section !== "critique")).map((g) => g[locale]),
    ];
  }
  return out;
}

function unlinkedSentences(artifact: AlignmentArtifact, g: AlignmentArtifact["groups"][number]): string[] {
  const missingHints: string[] = [];
  for (const locale of ["vi", "en"] as const) {
    const text = artifact.editions[locale].text;
    const units = alignmentUnits(artifact.editions[locale], g[locale], locale, false, false);
    const strongLinks = g.links.filter((l) => l.score >= 0.25);
    const strongPhrases = (g.phrasePairs ?? []).filter((p) => p.from === locale && p.score >= 0.65 && p.margin >= 0.15);
    for (const u of units) {
      const seg = text.slice(u.start, u.end);
      let unlinkedRun = 0;
      let hasRun = false;
      for (const m of seg.matchAll(/[\p{L}\p{M}]+/gu)) {
        const word = m[0].toLocaleLowerCase(locale);
        if (STOP[locale].has(word)) continue;
        const wSpan = { start: u.start + m.index!, end: u.start + m.index! + m[0].length };
        const covered =
          strongLinks.some((l) => l[locale][0] < wSpan.end && l[locale][1] > wSpan.start) ||
          strongPhrases.some((p) => p[locale].start <= wSpan.start && p[locale].end >= wSpan.end);
        if (!covered) {
          unlinkedRun++;
          if (unlinkedRun >= 2) hasRun = true;
        } else {
          unlinkedRun = 0;
        }
      }
      if (hasRun && !missingHints.includes(seg.trim())) missingHints.push(seg.trim());
    }
  }
  return missingHints;
}

export function extractResidualTasks(artifact: AlignmentArtifact): ResidualTask[] {
  const tasks: ResidualTask[] = [];
  const prot = protectedSpans(artifact);
  const prose = artifact.groups
    .filter((g) => (g.section === "story" || g.section === "critique") && !g.tracks && g.kind !== "lexical")
    .sort((a, b) => a.vi.start - b.vi.start);
  const viText = artifact.editions.vi.text;
  const enText = artifact.editions.en.text;
  // Diagnose real unhighlighted units against raw links/clauses/phrases (without labelled hints).
  const stripped: AlignmentArtifact = {
    ...artifact,
    groups: artifact.groups.map((g) => {
      const { labelled: _labelled, ...rest } = g as typeof g & { labelled?: unknown };
      return rest as typeof g;
    }),
  };

  // 1. Inter-group unaligned monotonic gaps (including opening/closing story bounds)
  const enOrder = [...prose].sort((a, b) => a.en.start - b.en.start);
  const enRank = new Map(enOrder.map((g, i) => [g.id, i]));
  const pushGap = (suffix: string, viLo: number, viHi: number, enLo: number, enHi: number) => {
    const viScope = { start: viLo, end: viHi };
    const enScope = { start: enLo, end: enHi };
    if (viScope.end <= viScope.start || enScope.end <= enScope.start) return;
    if (viScope.end - viScope.start > 2600 || enScope.end - enScope.start > 2600) return;
    if (prot.vi.some((s) => overlaps(s, viScope)) || prot.en.some((s) => overlaps(s, enScope))) return;
    const vs = viText.slice(viScope.start, viScope.end).trim();
    const es = enText.slice(enScope.start, enScope.end).trim();
    if (!/\p{L}/u.test(vs) || !/\p{L}/u.test(es)) return;
    tasks.push({ id: `${artifact.chapterId}:gap:${suffix}`, chapterId: artifact.chapterId, kind: "gap", viScope, enScope, viText: vs, enText: es });
  };
  if (prose.length && enOrder.length && prose[0].id === enOrder[0].id) {
    pushGap("head", 0, prose[0].vi.start, 0, prose[0].en.start);
  }
  const mergedInHang = new Set<string>();
  let idx = 0;
  while (idx < prose.length - 1) {
    let end = idx;
    while (end < prose.length - 1 && end - idx < 6) {
      const a = prose[end],
        b = prose[end + 1];
      if ((enRank.get(b.id) ?? -2) !== (enRank.get(a.id) ?? -1) + 1) break;
      if (a.vi.end > b.vi.start || a.en.end > b.en.start) break;
      const viHas = /\p{L}/u.test(viText.slice(a.vi.end, b.vi.start));
      const enHas = /\p{L}/u.test(enText.slice(a.en.end, b.en.start));
      const aViTrim = viText.slice(a.vi.start, a.vi.end).trim();
      const aEnTrim = enText.slice(a.en.start, a.en.end).trim();
      const midSentenceCut = !/[.!?…”"']$/u.test(aViTrim) || !/[.!?…”"']$/u.test(aEnTrim);
      const bothWeakSplit = (a.score < 0.58 || a.margin < 0.03) && (b.score < 0.58 || b.margin < 0.03);
      if (!(viHas !== enHas || (bothWeakSplit && midSentenceCut))) break;
      const viSpan = { start: prose[idx].vi.start, end: b.vi.end };
      const enSpan = { start: prose[idx].en.start, end: b.en.end };
      if (viSpan.end - viSpan.start > 1800 || enSpan.end - enSpan.start > 1800) break;
      if (prot.vi.some((s) => overlaps(s, viSpan)) || prot.en.some((s) => overlaps(s, enSpan))) break;
      end++;
    }
    if (end > idx) {
      const chain = prose.slice(idx, end + 1);
      for (const g of chain) mergedInHang.add(g.id);
      const viSpan = { start: chain[0].vi.start, end: chain.at(-1)!.vi.end };
      const enSpan = { start: chain[0].en.start, end: chain.at(-1)!.en.end };
      tasks.push({
        id: `${artifact.chapterId}:gap:${chain.map((g) => g.id).join("-")}:hang`,
        chapterId: artifact.chapterId,
        kind: "gap",
        mergeGroupIds: chain.map((g) => g.id),
        viScope: viSpan,
        enScope: enSpan,
        viText: viText.slice(viSpan.start, viSpan.end),
        enText: enText.slice(enSpan.start, enSpan.end),
        hint: "Adjacent split segments (hanging boundary or split sentence); return all exact matching clause and key phrase alignments spanning the whole merged chain.",
      });
      idx = end + 1;
      continue;
    }
    const a = prose[idx],
      b = prose[idx + 1];
    if ((enRank.get(b.id) ?? -2) === (enRank.get(a.id) ?? -1) + 1) {
      pushGap(`${a.id}-${b.id}`, a.vi.end, b.vi.start, a.en.end, b.en.start);
    }
    idx++;
  }
  const stVi = alignmentStructure(artifact, "vi"),
    stEn = alignmentStructure(artifact, "en");
  const endBound = (sideTextLen: number, notes: TextSpan[], headings: { span: TextSpan }[], poems: TextSpan[]) =>
    Math.min(sideTextLen, ...notes.map((x) => x.start), ...headings.map((x) => x.span.start), ...poems.map((x) => x.start));
  if (prose.length && enOrder.length && prose.at(-1)!.id === enOrder.at(-1)!.id) {
    const last = prose.at(-1)!;
    const viFloor = endBound(viText.length, stVi.notes, stVi.headings, artifact.poetryScopes?.vi ?? []);
    const enFloor = endBound(enText.length, stEn.notes, stEn.headings, artifact.poetryScopes?.en ?? []);
    pushGap("tail", last.vi.end, viFloor, last.en.end, enFloor);
  }

  // 2. Weak, uncovered, or unhighlighted-unit prose groups + unlinked phrase windows
  for (const g of prose) {
    if (mergedInHang.has(g.id)) continue;
    if (prot.vi.some((s) => overlaps(s, g.vi)) || prot.en.some((s) => overlaps(s, g.en))) continue;
    const vs = viText.slice(g.vi.start, g.vi.end);
    const es = enText.slice(g.en.start, g.en.end);
    const cps = (g.clausePairs ?? []).filter(trustedCp);
    const partsVi = g.parts?.vi ?? [g.vi];
    const partsEn = g.parts?.en ?? [g.en];
    const uncoveredVi = partsVi.filter((p) => !cps.some((c) => c.vi.some((s) => contains(s, p))));
    const uncoveredEn = partsEn.filter((p) => !cps.some((c) => c.en.some((s) => contains(s, p))));
    const noHlUnits: string[] = [];
    for (const locale of ["vi", "en"] as const) {
      for (const u of alignmentUnits(stripped.editions[locale], g[locale], locale, false, false)) {
        const seg = stripped.editions[locale].text.slice(u.start, u.end).trim();
        if (!/\p{L}/u.test(seg)) continue;
        const r = lookupArtifact(stripped, {
          chapterId: artifact.chapterId,
          locale,
          revision: stripped.editions[locale].revision,
          start: u.start,
          end: u.end,
          text: seg,
        });
        if (!r.passages.some((p) => p.highlights.length > 0) && !noHlUnits.includes(seg)) {
          noHlUnits.push(seg);
        }
      }
    }
    const weak = g.score < 0.55 || g.margin < 0.02;
    const multiUncovered = (partsVi.length > 1 || partsEn.length > 1) && (uncoveredVi.length > 0 || uncoveredEn.length > 0);
    if (weak || multiUncovered || noHlUnits.length > 0) {
      const hintParts = [
        ...noHlUnits,
        ...uncoveredVi.map((p) => viText.slice(p.start, p.end).trim()),
        ...uncoveredEn.map((p) => enText.slice(p.start, p.end).trim()),
      ].filter((s, i, arr) => s && arr.indexOf(s) === i).slice(0, 8);
      tasks.push({
        id: `${artifact.chapterId}:clause:${g.id}`,
        chapterId: artifact.chapterId,
        kind: "clause",
        groupId: g.id,
        viScope: g.vi,
        enScope: g.en,
        viText: vs,
        enText: es,
        hint: hintParts.length ? `Unhighlighted/uncovered clauses to align: ${hintParts.join(" | ")}` : undefined,
      });
      continue;
    }

    const phraseHints = unlinkedSentences(artifact, g);
    if (phraseHints.length) {
      tasks.push({
        id: `${artifact.chapterId}:phrase:${g.id}`,
        chapterId: artifact.chapterId,
        kind: "phrase",
        groupId: g.id,
        viScope: g.vi,
        enScope: g.en,
        viText: vs,
        enText: es,
        hint: `Unlinked phrases inside: ${phraseHints.slice(0, 4).join(" | ")}`,
      });
    }
  }

  return tasks;
}

function unlinkedContentTokensInSpan(
  text: string,
  span: TextSpan,
  locale: Locale,
  links: AlignmentArtifact["groups"][number]["links"],
  phrasePairs: PhrasePair[] | undefined,
): string[] {
  const strongLinks = links.filter((l) => l.score >= 0.25);
  const shortPhrases = (phrasePairs ?? []).filter(
    (p) =>
      p.from === locale &&
      p.score >= 0.65 &&
      p.margin >= 0.15 &&
      (text.slice(p[locale].start, p[locale].end).match(/[\p{L}\p{M}]+/gu)?.length ?? 0) <= 2,
  );
  const seg = text.slice(span.start, span.end);
  const out: string[] = [];
  for (const m of seg.matchAll(/[\p{L}\p{M}]+/gu)) {
    const w = m[0].toLocaleLowerCase(locale);
    if (STOP[locale].has(w)) continue;
    const ws = { start: span.start + m.index!, end: span.start + m.index! + m[0].length };
    const cov =
      strongLinks.some((l) => l[locale][0] < ws.end && l[locale][1] > ws.start) ||
      shortPhrases.some((p) => p[locale].start <= ws.start && p[locale].end >= ws.end);
    if (!cov && !out.includes(m[0])) out.push(m[0]);
  }
  return out;
}

function splitPoemLines(edition: AlignmentArtifact["editions"][Locale], span: TextSpan, locale: Locale): TextSpan[] {
  const raw = edition.text.slice(span.start, span.end);
  const out: TextSpan[] = [];
  let pos = 0;
  for (const seg of raw.split("\n")) {
    const segStart = span.start + pos;
    const segEnd = segStart + seg.length;
    pos += seg.length + 1;
    const trimmed = trimSpan(edition.text, segStart, segEnd);
    if (!trimmed) continue;
    const units = alignmentUnits(edition, trimmed, locale, false, false);
    if (units.length > 1) {
      for (const u of units) {
        const tu = trimSpan(edition.text, u.start, u.end);
        if (tu && (!out.length || tu.start >= out.at(-1)!.end)) out.push(tu);
      }
    } else if (!out.length || trimmed.start >= out.at(-1)!.end) {
      out.push(trimmed);
    }
  }
  return out;
}

export function extractPolishTasks(artifact: AlignmentArtifact, includePoems = false, allPoems = false): ResidualTask[] {
  const tasks: ResidualTask[] = [];
  const prot = protectedSpans(artifact);
  const prose = artifact.groups
    .filter((g) => (g.section === "story" || g.section === "critique") && !g.tracks && g.kind !== "lexical")
    .sort((a, b) => a.vi.start - b.vi.start);
  const enOrder = [...prose].sort((a, b) => a.en.start - b.en.start);
  const enRank = new Map(enOrder.map((g, i) => [g.id, i]));
  const viRank = new Map(prose.map((g, i) => [g.id, i]));
  const stripped: AlignmentArtifact = {
    ...artifact,
    groups: artifact.groups.map((g) => {
      const { labelled: _l, ...rest } = g as typeof g & { labelled?: unknown };
      return rest as typeof g;
    }),
  };
  const viText = artifact.editions.vi.text;
  const enText = artifact.editions.en.text;

  const singleNoHl = new Map<string, string[]>();
  const singleLeadExt = new Map<string, { locale: Locale; span: TextSpan; text: string }>();
  const multiMerges = new Map<string, { chain: typeof prose; hints: string[] }>();
  const noGroupUnits: { locale: Locale; span: TextSpan; text: string }[] = [];

  for (const locale of ["vi", "en"] as const) {
    const fullSpan = { start: 0, end: stripped.editions[locale].text.length };
    const baseUnits = alignmentUnits(stripped.editions[locale], fullSpan, locale, false, false);
    const scanUnits: TextSpan[] = [...baseUnits];
    // Also test dialogue-intro + opening-quote combined spans (up to 3 colon-chained units, e.g. `judgment:"We have heard:That..."`).
    for (let i = 0; i + 1 < baseUnits.length; i++) {
      let curEnd = baseUnits[i].end;
      for (let j = i + 1; j < Math.min(baseUnits.length, i + 3); j++) {
        const prevTxt = stripped.editions[locale].text.slice(baseUnits[j - 1].start, baseUnits[j - 1].end).trimEnd();
        const between = stripped.editions[locale].text.slice(curEnd, baseUnits[j].start);
        if (!/[:：]$/u.test(prevTxt) || /\n/.test(between) || baseUnits[j].end - baseUnits[i].start > 450) break;
        curEnd = baseUnits[j].end;
        scanUnits.push({ start: baseUnits[i].start, end: curEnd });
      }
    }
    for (const u of scanUnits) {
      if (prot[locale].some((s) => overlaps(s, u))) continue;
      const seg = stripped.editions[locale].text.slice(u.start, u.end).trim();
      if (!/\p{L}/u.test(seg)) continue;
      const r = lookupArtifact(stripped, {
        chapterId: artifact.chapterId,
        locale,
        revision: stripped.editions[locale].revision,
        start: u.start,
        end: u.end,
        text: seg,
      });
      if (r.passages.some((p) => p.highlights.length > 0)) continue;
      const ov = prose.filter((g) => g[locale].start < u.end && u.start < g[locale].end).sort((a, b) => a.vi.start - b.vi.start);
      if (ov.length === 0) {
        if (!noGroupUnits.some((x) => x.locale === locale && x.span.start === u.start && x.span.end === u.end)) {
          noGroupUnits.push({ locale, span: u, text: seg });
        }
      } else if (ov.length === 1) {
        const g0 = ov[0];
        if (u.start < g0[locale].start && /\p{L}/u.test(stripped.editions[locale].text.slice(u.start, g0[locale].start))) {
          if (!singleLeadExt.has(g0.id)) singleLeadExt.set(g0.id, { locale, span: u, text: seg });
        }
        const arr = singleNoHl.get(g0.id) ?? [];
        if (!arr.includes(seg)) arr.push(seg);
        singleNoHl.set(g0.id, arr);
      } else if (ov.length <= 4) {
        // Check monotonic non-overlapping order across ov (allowing a small gap or intervening non-prose track).
        let ok = true;
        for (let k = 0; k < ov.length - 1; k++) {
          if (ov[k].vi.end > ov[k + 1].vi.start || ov[k].en.end > ov[k + 1].en.start) ok = false;
        }
        const viSpan = { start: ov[0].vi.start, end: ov.at(-1)!.vi.end };
        const enSpan = { start: ov[0].en.start, end: ov.at(-1)!.en.end };
        const hasOtherInside = prose.some(
          (g) => !ov.includes(g) && (overlaps(g.vi, viSpan) || overlaps(g.en, enSpan)),
        );
        if (ok && !hasOtherInside && viSpan.end - viSpan.start <= 2400 && enSpan.end - enSpan.start <= 2400 && !prot.vi.some((s) => overlaps(s, viSpan)) && !prot.en.some((s) => overlaps(s, enSpan))) {
          const key = ov.map((g) => g.id).join("-");
          const entry = multiMerges.get(key) ?? { chain: ov, hints: [] };
          if (!entry.hints.includes(seg)) entry.hints.push(seg);
          multiMerges.set(key, entry);
        }
      } else if (r.unmatchedSource?.length) {
        // Long semicolon/compound sentence spanning >4 groups: pinpoint the exact group(s) holding unmatched tokens.
        for (const g of ov) {
          const hit = r.unmatchedSource.some((ms) => ms.start < g[locale].end && ms.end > g[locale].start);
          if (!hit) continue;
          const gSeg = stripped.editions[locale].text.slice(g[locale].start, g[locale].end).trim();
          const arr = singleNoHl.get(g.id) ?? [];
          if (gSeg && !arr.includes(gSeg)) arr.push(gSeg);
          singleNoHl.set(g.id, arr);
        }
      }
    }
  }

  // 0. Optional: contextOnly poems with adjacent uncovered boundary gaps (e.g. ch 5 poem[4]/[8], ch 17 poem[1])
  const poemClaimedUnits = new Set<number>();
  if (includePoems && artifact.poems?.length) {
    const poemOrder = artifact.poems
      .map((p, idx) => ({ p, idx }))
      .filter(({ p }) => p.contextOnly === true)
      .sort((a, b) => Number(b.p.primary.en) - Number(a.p.primary.en) || b.p.score - a.p.score);
    const claimedRanges: Record<Locale, TextSpan[]> = { vi: [], en: [] };

    for (const { p, idx } of poemOrder) {
      const nextSpan: Record<Locale, TextSpan> = {
        vi: { start: p.vi.start, end: p.vi.end },
        en: { start: p.en.start, end: p.en.end },
      };
      let expanded = false;
      for (const locale of ["vi", "en"] as const) {
        // Do not expand a contextOnly poem on a side already owned by an active (non-contextOnly) poem (e.g. ch 7 poem[2] vs poem[3]).
        if (artifact.poems.some((op, oi) => oi !== idx && !op.contextOnly && overlaps(op[locale], p[locale]))) continue;
        const ordered = locale === "vi" ? prose : enOrder;
        const st = alignmentStructure(artifact, locale);
        const barriers: TextSpan[] = [
          ...ordered.map((g) => g[locale]),
          ...st.headings.map((h) => h.span),
          ...st.notes,
          ...claimedRanges[locale],
        ];
        const prevBarrierEnd = Math.max(0, ...barriers.filter((b) => b.end <= p[locale].start).map((b) => b.end));
        const nextBarrierStart = Math.min(
          artifact.editions[locale].text.length,
          ...barriers.filter((b) => b.start >= p[locale].end).map((b) => b.start),
        );
        // Leading uncovered units between prevBarrierEnd and p[locale].start
        const leadIdxs = noGroupUnits
          .map((u, ui) => ({ u, ui }))
          .filter(({ u, ui }) => !poemClaimedUnits.has(ui) && u.locale === locale && u.span.start >= prevBarrierEnd && u.span.end <= p[locale].start + 2);
        if (leadIdxs.length) {
          const leadStart = Math.min(...leadIdxs.map(({ u }) => u.span.start));
          const leadSpan = trimSpan(artifact.editions[locale].text, leadStart, p[locale].start);
          if (leadSpan && !barriers.some((b) => overlaps(b, leadSpan))) {
            nextSpan[locale].start = leadSpan.start;
            for (const { ui } of leadIdxs) poemClaimedUnits.add(ui);
            expanded = true;
          }
        }
        // Trailing uncovered units between p[locale].end and nextBarrierStart
        const trailIdxs = noGroupUnits
          .map((u, ui) => ({ u, ui }))
          .filter(({ u, ui }) => !poemClaimedUnits.has(ui) && u.locale === locale && u.span.start >= p[locale].end - 2 && u.span.end <= nextBarrierStart);
        if (trailIdxs.length) {
          const trailEnd = Math.max(...trailIdxs.map(({ u }) => u.span.end));
          const trailSpan = trimSpan(artifact.editions[locale].text, p[locale].end, trailEnd);
          if (trailSpan && !barriers.some((b) => overlaps(b, trailSpan))) {
            nextSpan[locale].end = trailSpan.end;
            for (const { ui } of trailIdxs) poemClaimedUnits.add(ui);
            expanded = true;
          }
        }
      }
      if (!expanded && !allPoems) continue;
      if (!expanded && allPoems) {
        if (claimedRanges.vi.some((r) => overlaps(r, nextSpan.vi))) continue;
      }
      const viLines = expanded ? splitPoemLines(artifact.editions.vi, nextSpan.vi, "vi") : p.vi.lines;
      const enLines = expanded ? splitPoemLines(artifact.editions.en, nextSpan.en, "en") : p.en.lines;
      if (!viLines.length || !enLines.length || viLines.length > 120 || enLines.length > 120) continue;
      claimedRanges.vi.push(nextSpan.vi);
      claimedRanges.en.push(nextSpan.en);
      const viNumbered = viLines.map((s, i) => `[V${i}] ${viText.slice(s.start, s.end)}`).join("\n");
      const enNumbered = enLines.map((s, i) => `[E${i}] ${enText.slice(s.start, s.end)}`).join("\n");
      tasks.push({
        id: `${artifact.chapterId}:p2poem:${idx}`,
        chapterId: artifact.chapterId,
        kind: "poem",
        poemIndex: idx,
        poemViLines: viLines,
        poemEnLines: enLines,
        viScope: nextSpan.vi,
        enScope: nextSpan.en,
        viText: viNumbered,
        enText: enNumbered,
        hint: "POEM LINE ALIGNMENT: Match every Vietnamese line index [V0..Vn] to its corresponding English line index [E0..Em] in monotonic order. Return kind='clause' items where viExact is ONLY comma-separated VI index numbers (e.g. '0' or '0,1') and enExact is ONLY comma-separated EN index numbers (e.g. '0' or '0,1'). Cover every translated line.",
      });
    }

    // 0b. Active (non-contextOnly) poems whose trailing lines were cut off before the next prose group (e.g. ch 7 poem[3]).
    for (let idx = 0; idx < artifact.poems.length; idx++) {
      const p = artifact.poems[idx];
      if (p.contextOnly) continue;
      const trail: Partial<Record<Locale, TextSpan>> = {};
      const claimedUi: number[] = [];
      for (const locale of ["vi", "en"] as const) {
        const ordered = locale === "vi" ? prose : enOrder;
        const st = alignmentStructure(artifact, locale);
        const barriers: TextSpan[] = [
          ...ordered.map((g) => g[locale]),
          ...st.headings.map((h) => h.span),
          ...st.notes,
          ...artifact.poems.filter((_, oi) => oi !== idx).map((op) => op[locale]),
        ];
        const nextBarrierStart = Math.min(
          artifact.editions[locale].text.length,
          ...barriers.filter((b) => b.start >= p[locale].end).map((b) => b.start),
        );
        const span = trimSpan(artifact.editions[locale].text, p[locale].end, nextBarrierStart);
        if (!span || span.end - span.start > 600) continue;
        if (barriers.some((b) => overlaps(b, span))) continue;
        trail[locale] = span;
        for (let ui = 0; ui < noGroupUnits.length; ui++) {
          const u = noGroupUnits[ui];
          if (!poemClaimedUnits.has(ui) && u.locale === locale && u.span.start >= p[locale].end - 2 && u.span.end <= nextBarrierStart) {
            claimedUi.push(ui);
          }
        }
      }
      if (!trail.vi || !trail.en || !claimedUi.length) continue;
      const viLines = splitPoemLines(artifact.editions.vi, trail.vi, "vi");
      const enLines = splitPoemLines(artifact.editions.en, trail.en, "en");
      if (!viLines.length || !enLines.length) continue;
      for (const ui of claimedUi) poemClaimedUnits.add(ui);
      tasks.push({
        id: `${artifact.chapterId}:p2poemtail:${idx}`,
        chapterId: artifact.chapterId,
        kind: "poem",
        poemIndex: idx,
        poemAppend: true,
        poemViLines: viLines,
        poemEnLines: enLines,
        viScope: trail.vi,
        enScope: trail.en,
        viText: viLines.map((s, i) => `[V${i}] ${viText.slice(s.start, s.end)}`).join("\n"),
        enText: enLines.map((s, i) => `[E${i}] ${enText.slice(s.start, s.end)}`).join("\n"),
        hint: "POEM TAIL ALIGNMENT: Match every Vietnamese line index [V0..Vn] to its corresponding English line index [E0..Em] in monotonic order. Return kind='clause' items where viExact is ONLY comma-separated VI index numbers and enExact is ONLY comma-separated EN index numbers. Cover every line.",
      });
    }

    // 0c. Active (non-contextOnly) poems whose leading EN lines fell just before poem.en.start while poem.vi already has uncovered leading lines (e.g. ch 13 poem[0]).
    for (let idx = 0; idx < artifact.poems.length; idx++) {
      const p = artifact.poems[idx];
      if (p.contextOnly || !p.correspondences.length) continue;
      const firstCorrViStart = Math.min(...p.correspondences.flatMap((c) => c.vi.map((s) => s.start)));
      const uncoveredLeadVi = p.vi.lines.filter((l) => l.end <= firstCorrViStart);
      if (!uncoveredLeadVi.length) continue;
      // Include up to 3 immediately following VI lines in case a leading EN sentence translates across the boundary into the first mapped VI line.
      const leadViWindow = p.vi.lines.slice(0, Math.min(p.vi.lines.length, uncoveredLeadVi.length + 3));
      const stEn = alignmentStructure(artifact, "en");
      const barriersEn: TextSpan[] = [
        ...enOrder.map((g) => g.en),
        ...stEn.headings.map((h) => h.span),
        ...stEn.notes,
        ...artifact.poems.filter((_, oi) => oi !== idx).map((op) => op.en),
      ];
      const prevEnEnd = Math.max(0, ...barriersEn.filter((b) => b.end <= p.en.start).map((b) => b.end));
      const leadEn = trimSpan(enText, prevEnEnd, p.en.start);
      if (!leadEn || leadEn.end - leadEn.start > 800 || barriersEn.some((b) => overlaps(b, leadEn))) continue;
      const claimedUi: number[] = [];
      for (let ui = 0; ui < noGroupUnits.length; ui++) {
        const u = noGroupUnits[ui];
        if (!poemClaimedUnits.has(ui) && u.locale === "en" && u.span.start >= prevEnEnd && u.span.end <= p.en.start + 2) {
          claimedUi.push(ui);
        }
      }
      if (!claimedUi.length) continue;
      const enLines = splitPoemLines(artifact.editions.en, leadEn, "en");
      if (!enLines.length) continue;
      for (const ui of claimedUi) poemClaimedUnits.add(ui);
      tasks.push({
        id: `${artifact.chapterId}:p2poemlead:${idx}`,
        chapterId: artifact.chapterId,
        kind: "poem",
        poemIndex: idx,
        poemPrepend: true,
        poemViLines: leadViWindow,
        poemEnLines: enLines,
        viScope: { start: leadViWindow[0].start, end: leadViWindow.at(-1)!.end },
        enScope: leadEn,
        viText: leadViWindow.map((s, i) => `[V${i}] ${viText.slice(s.start, s.end)}`).join("\n"),
        enText: enLines.map((s, i) => `[E${i}] ${enText.slice(s.start, s.end)}`).join("\n"),
        hint: "POEM LEAD ALIGNMENT: Match EVERY English line [E0..Em] to its corresponding Vietnamese line(s) [V0..Vn] in monotonic order. Return kind='clause' items where viExact is ONLY comma-separated VI index numbers and enExact is ONLY comma-separated EN index numbers. Cover every EN line.",
      });
    }

    // 0d. Active poems with interior/leading EN lines missing correspondences (e.g. ch 13 poem[0] lines 2936-2937)
    for (let idx = 0; idx < artifact.poems.length; idx++) {
      const p = artifact.poems[idx];
      if (p.contextOnly || !p.correspondences.length || !p.en.lines.length || !p.vi.lines.length) continue;
      if (tasks.some((t) => t.kind === "poem" && t.poemIndex === idx)) continue;
      const mappedEn = new Set(p.correspondences.flatMap((c) => c.en.map((s) => `${s.start}:${s.end}`)));
      const missingEn = p.en.lines.filter((l) => !mappedEn.has(`${l.start}:${l.end}`));
      if (!missingEn.length || missingEn.length > 12) continue;
      const viWin = p.vi.lines.slice(0, Math.min(p.vi.lines.length, 16));
      tasks.push({
        id: `${artifact.chapterId}:p2poemgap:${idx}`,
        chapterId: artifact.chapterId,
        kind: "poem",
        poemIndex: idx,
        poemAppend: true,
        poemViLines: viWin,
        poemEnLines: missingEn,
        viScope: { start: viWin[0].start, end: viWin.at(-1)!.end },
        enScope: { start: missingEn[0].start, end: missingEn.at(-1)!.end },
        viText: viWin.map((s, i) => `[V${i}] ${viText.slice(s.start, s.end)}`).join("\n"),
        enText: missingEn.map((s, i) => `[E${i}] ${enText.slice(s.start, s.end)}`).join("\n"),
        hint: "POEM MISSING LINES: Match EVERY missing English line [E0..Em] to its corresponding Vietnamese line(s) [V0..Vn]. Return kind='clause' items with viExact as comma-separated VI indices and enExact as comma-separated EN indices.",
      });
    }
  }

  // 1. Multi-group straddling merges (non-overlapping chains)
  const mergedIds = new Set<string>();
  for (const [key, { chain, hints }] of multiMerges) {
    if (chain.some((g) => mergedIds.has(g.id))) continue;
    for (const g of chain) mergedIds.add(g.id);
    const viSpan = { start: chain[0].vi.start, end: chain.at(-1)!.vi.end };
    const enSpan = { start: chain[0].en.start, end: chain.at(-1)!.en.end };
    tasks.push({
      id: `${artifact.chapterId}:p2hang:${key}`,
      chapterId: artifact.chapterId,
      kind: "gap",
      mergeGroupIds: chain.map((g) => g.id),
      viScope: viSpan,
      enScope: enSpan,
      viText: viText.slice(viSpan.start, viSpan.end),
      enText: enText.slice(enSpan.start, enSpan.end),
      hint: `EXACT SENTENCE FIX: Merge these split segments and return kind='clause' alignments matching each full quoted sentence verbatim: ${hints.slice(0, 4).join(" | ")}`,
    });
  }

  // 2. Unaligned prose gaps (two-sided, one-sided hanging boundary, and tail gaps)
  const seenGapKeys = new Set<string>();
  const trimProtEdges = (side: Locale, lo: number, hi: number): TextSpan => {
    let s = lo,
      e = hi;
    for (const p of prot[side]) {
      if (!overlaps(p, { start: s, end: e })) continue;
      if (p.start <= s) s = Math.max(s, p.end);
      else if (p.end >= e) e = Math.min(e, p.start);
    }
    return { start: s, end: e };
  };
  const stVi = alignmentStructure(artifact, "vi"),
    stEn = alignmentStructure(artifact, "en");
  const endBoundAfter = (side: Locale, afterPos: number) => {
    const st = side === "vi" ? stVi : stEn;
    const len = side === "vi" ? viText.length : enText.length;
    const stops = [
      ...st.notes.map((x) => x.start),
      ...st.headings.map((x) => x.span.start),
      ...(artifact.poetryScopes?.[side] ?? []).map((x) => x.start),
      ...(artifact.poems?.map((p) => p[side].start) ?? []),
    ].filter((pos) => pos >= afterPos);
    return Math.min(len, ...stops);
  };

  const anchorsVi = [
    ...prose.map((g) => ({ id: g.id, vi: g.vi, en: g.en, prose: g })),
    ...(artifact.poems ?? [])
      .filter((p) => !p.contextOnly)
      .map((p, i) => ({ id: `poem${i}`, vi: { start: p.vi.start, end: p.vi.end }, en: { start: p.en.start, end: p.en.end }, prose: undefined })),
  ].sort((a, b) => a.vi.start - b.vi.start);
  const anchorsEn = [...anchorsVi].sort((a, b) => a.en.start - b.en.start);

  for (let ui = 0; ui < noGroupUnits.length; ui++) {
    if (poemClaimedUnits.has(ui)) continue;
    const u = noGroupUnits[ui];
    const ordered = u.locale === "vi" ? anchorsVi : anchorsEn;
    const prevA = ordered.filter((g) => g[u.locale].end <= u.span.start).at(-1);
    const nextA = ordered.find((g) => g[u.locale].start >= u.span.end);
    if (!prevA) continue;
    const prev = prevA.prose;
    const nextG = nextA?.prose;

    // 2a. Tail gap after the last prose group (e.g. ch 15 g76 "Only then could it be done.")
    if (!nextA) {
      if (!prev || mergedIds.has(prev.id)) continue;
      const key = `tail:${prev.id}`;
      if (seenGapKeys.has(key)) continue;
      seenGapKeys.add(key);
      const viFloor = endBoundAfter("vi", prev.vi.end);
      const enFloor = endBoundAfter("en", prev.en.end);
      const viTrim = trimSpan(viText, prev.vi.start, Math.max(prev.vi.end, viFloor));
      const enTrim = trimSpan(enText, prev.en.start, Math.max(prev.en.end, enFloor));
      if (!viTrim || !enTrim) continue;
      if (viTrim.end - viTrim.start > 2000 || enTrim.end - enTrim.start > 2000) continue;
      if (prot.vi.some((s) => overlaps(s, viTrim)) || prot.en.some((s) => overlaps(s, enTrim))) continue;
      mergedIds.add(prev.id);
      tasks.push({
        id: `${artifact.chapterId}:p2tail:${prev.id}`,
        chapterId: artifact.chapterId,
        kind: "gap",
        mergeGroupIds: [prev.id],
        viScope: viTrim,
        enScope: enTrim,
        viText: viText.slice(viTrim.start, viTrim.end),
        enText: enText.slice(enTrim.start, enTrim.end),
        hint: `TAIL EXTENSION: Extend this closing group to align the trailing sentence verbatim: ${u.text}`,
      });
      continue;
    }

    const key = `${prevA.id}-${nextA.id}`;
    if (seenGapKeys.has(key)) continue;
    seenGapKeys.add(key);
    const viGap = trimProtEdges("vi", prevA.vi.end, nextA.vi.start);
    const enGap = trimProtEdges("en", prevA.en.end, nextA.en.start);
    const viGapHas = viGap.end > viGap.start && /\p{L}/u.test(viText.slice(viGap.start, viGap.end));
    const enGapHas = enGap.end > enGap.start && /\p{L}/u.test(enText.slice(enGap.start, enGap.end));

    // 2b. One-sided hanging gap OR truncated prev group (prev also has singleNoHl): absorb gap into prev
    if (!viGapHas || !enGapHas || (prev && singleNoHl.has(prev.id))) {
      if (!prev || mergedIds.has(prev.id)) continue;
      const viExtEnd = viGapHas && !prot.vi.some((s) => overlaps(s, viGap)) ? viGap.end : prev.vi.end;
      const enExtEnd = enGapHas && !prot.en.some((s) => overlaps(s, enGap)) ? enGap.end : prev.en.end;
      const viTrim = trimSpan(viText, prev.vi.start, Math.max(prev.vi.end, viExtEnd));
      const enTrim = trimSpan(enText, prev.en.start, Math.max(prev.en.end, enExtEnd));
      if (!viTrim || !enTrim) continue;
      if (viTrim.end - viTrim.start > 2200 || enTrim.end - enTrim.start > 2200) continue;
      const viAdded = { start: prev.vi.end, end: viTrim.end };
      const enAdded = { start: prev.en.end, end: enTrim.end };
      if ((viAdded.end > viAdded.start && prot.vi.some((s) => overlaps(s, viAdded))) || (enAdded.end > enAdded.start && prot.en.some((s) => overlaps(s, enAdded)))) continue;
      if (prose.some((g) => g.id !== prev.id && (overlaps(g.vi, viTrim) || overlaps(g.en, enTrim)))) continue;
      mergedIds.add(prev.id);
      tasks.push({
        id: `${artifact.chapterId}:p2ext:${prev.id}`,
        chapterId: artifact.chapterId,
        kind: "gap",
        mergeGroupIds: [prev.id],
        viScope: viTrim,
        enScope: enTrim,
        viText: viText.slice(viTrim.start, viTrim.end),
        enText: enText.slice(enTrim.start, enTrim.end),
        hint: `BOUNDARY EXTENSION: Align every full sentence in this extended segment verbatim (including: ${u.text}).`,
      });
      continue;
    }

    // 2c. Clean two-sided inter-group (or poem-bounded) gap
    if (viGap.end - viGap.start > 2600 || enGap.end - enGap.start > 2600) continue;
    if (prot.vi.some((s) => overlaps(s, viGap)) || prot.en.some((s) => overlaps(s, enGap))) continue;
    const vs = viText.slice(viGap.start, viGap.end).trim();
    const es = enText.slice(enGap.start, enGap.end).trim();
    tasks.push({
      id: `${artifact.chapterId}:p2gap:${key}`,
      chapterId: artifact.chapterId,
      kind: "gap",
      viScope: viGap,
      enScope: enGap,
      viText: vs,
      enText: es,
      hint: "Unaligned prose gap; return one kind='clause' alignment per aligned sentence.",
    });
  }

  // 2d. Leading boundary extension for single-group sentences cut off at the start (e.g. ch 19 g57, ch 20 v3-2)
  for (const [gid, info] of singleLeadExt) {
    if (mergedIds.has(gid)) continue;
    const g = prose.find((x) => x.id === gid);
    if (!g) continue;
    const prevVi = anchorsVi.filter((a) => a.id !== gid && a.vi.end <= g.vi.start).at(-1);
    const prevEn = anchorsEn.filter((a) => a.id !== gid && a.en.end <= g.en.start).at(-1);
    const viLead = trimProtEdges("vi", prevVi?.vi.end ?? 0, g.vi.start);
    const enLead = trimProtEdges("en", prevEn?.en.end ?? 0, g.en.start);
    const viStart = viLead.end > viLead.start && /\p{L}/u.test(viText.slice(viLead.start, viLead.end)) ? Math.min(g.vi.start, viLead.start) : g.vi.start;
    const enStart = enLead.end > enLead.start && /\p{L}/u.test(enText.slice(enLead.start, enLead.end)) ? Math.min(g.en.start, enLead.start) : g.en.start;
    const viTrim = trimSpan(viText, viStart, g.vi.end);
    const enTrim = trimSpan(enText, enStart, g.en.end);
    if (!viTrim || !enTrim) continue;
    if (viTrim.start === g.vi.start && enTrim.start === g.en.start) continue;
    if (viTrim.end - viTrim.start > 2200 || enTrim.end - enTrim.start > 2200) continue;
    const viAdded = { start: viTrim.start, end: g.vi.start };
    const enAdded = { start: enTrim.start, end: g.en.start };
    if ((viAdded.end > viAdded.start && prot.vi.some((s) => overlaps(s, viAdded))) || (enAdded.end > enAdded.start && prot.en.some((s) => overlaps(s, enAdded)))) continue;
    if (prose.some((x) => x.id !== gid && (overlaps(x.vi, viTrim) || overlaps(x.en, enTrim)))) continue;
    mergedIds.add(gid);
    tasks.push({
      id: `${artifact.chapterId}:p2extlead:${gid}`,
      chapterId: artifact.chapterId,
      kind: "gap",
      mergeGroupIds: [gid],
      viScope: viTrim,
      enScope: enTrim,
      viText: viText.slice(viTrim.start, viTrim.end),
      enText: enText.slice(enTrim.start, enTrim.end),
      hint: `LEADING BOUNDARY EXTENSION: Align every full sentence in this extended segment verbatim (including: ${info.text}).`,
    });
  }

  // 3. Single-group unhighlighted sentence fixes
  for (const [gid, hints] of singleNoHl) {
    if (mergedIds.has(gid)) continue;
    const g = prose.find((x) => x.id === gid);
    if (!g) continue;
    tasks.push({
      id: `${artifact.chapterId}:p2clause:${g.id}`,
      chapterId: artifact.chapterId,
      kind: "clause",
      groupId: g.id,
      viScope: g.vi,
      enScope: g.en,
      viText: viText.slice(g.vi.start, g.vi.end),
      enText: enText.slice(g.en.start, g.en.end),
      hint: `STRICT 1-SENTENCE RULE: For EACH quoted sentence S below, emit ONE kind='clause' alignment where viExact or enExact is S ALONE (NEVER bundle an adjacent sentence with S!) paired with ONLY the exact sub-clause translating S (even if S is half of a comma-separated sentence): ${hints.slice(0, 6).join(" | ")}`,
    });
  }

  // 4. Short-phrase gap polish on finest trusted clauses with >=3 combined unlinked content words across both sides
  for (const g of prose) {
    if (mergedIds.has(g.id)) continue;
    if (prot.vi.some((s) => overlaps(s, g.vi)) || prot.en.some((s) => overlaps(s, g.en))) continue;
    const cps = (g.clausePairs ?? []).filter(trustedCp);
    const bounds = cps.length
      ? cps.map((c) => ({ vi: { start: c.vi[0].start, end: c.vi.at(-1)!.end }, en: { start: c.en[0].start, end: c.en.at(-1)!.end } }))
      : [{ vi: g.vi, en: g.en }];
    const finest = bounds.filter(
      (b) => !bounds.some((c) => c !== b && b.vi.start <= c.vi.start && c.vi.end <= b.vi.end && b.en.start <= c.en.start && c.en.end <= b.en.end),
    );
    let seq = 0;
    for (const sc of finest) {
      if (sc.vi.end - sc.vi.start > 110 || sc.en.end - sc.en.start > 140) continue;
      const vu = unlinkedContentTokensInSpan(viText, sc.vi, "vi", g.links, g.phrasePairs);
      const eu = unlinkedContentTokensInSpan(enText, sc.en, "en", g.links, g.phrasePairs);
      if (vu.length >= 1 && eu.length >= 1 && vu.length + eu.length >= 2) {
        tasks.push({
          id: `${artifact.chapterId}:p2phr:${g.id}:${seq++}`,
          chapterId: artifact.chapterId,
          kind: "phrase",
          groupId: g.id,
          viScope: sc.vi,
          enScope: sc.en,
          viText: viText.slice(sc.vi.start, sc.vi.end),
          enText: enText.slice(sc.en.start, sc.en.end),
          hint: `PHRASE-ONLY: Return concise 2-5 word kind='phrase' pairs covering unlinked expressions VI=[${vu.join(", ")}] EN=[${eu.join(", ")}] (include natural article forms like 'a/the ...' AND bare noun/verb idioms when appropriate).`,
        });
      }
    }
  }

  return tasks;
}

const VI_STRONG_NEG = /\b(?:không|chưa|chẳng|chả|đừng)\b/iu;
const EN_NEG = /\b(?:not|never|no|nor|neither|cannot|without|none|nothing|nobody|nowhere|hardly|scarcely|unable|vainly|fail|refuse|lack|n['’]t)\b/iu;
const EN_STRONG_NEG = /\b(?:not|never|no|nor|neither|cannot|without|none|nothing|nobody|nowhere|n['’]t)\b/iu;
const VI_ANY_NEG = /\b(?:không|chưa|chẳng|chả|đừng|thiếu|vô)\b/iu;

function polarityCompatible(viExact: string, enExact: string): boolean {
  const viWords = viExact.trim().split(/\s+/).length;
  const enWords = enExact.trim().split(/\s+/).length;
  if (VI_STRONG_NEG.test(viExact) && !EN_NEG.test(enExact) && (viWords <= 10 || enExact.length / Math.max(1, viExact.length) < 0.45)) {
    return false;
  }
  if (EN_STRONG_NEG.test(enExact) && !VI_ANY_NEG.test(viExact) && (enWords <= 10 || viExact.length / Math.max(1, enExact.length) < 0.45)) {
    return false;
  }
  return true;
}

function uniqueSpanInScope(fullText: string, scope: TextSpan, exact: string): TextSpan | null {
  const clean = exact.trim();
  if (!clean || !/\p{L}/u.test(clean)) return null;
  const hay = fullText.slice(scope.start, scope.end);
  const first = hay.indexOf(clean);
  if (first < 0) return null;
  if (hay.indexOf(clean, first + 1) >= 0) return null;
  return { start: scope.start + first, end: scope.start + first + clean.length };
}

function trimSpan(text: string, lo: number, hi: number): TextSpan | null {
  if (hi <= lo) return null;
  const s = text.slice(lo, hi);
  // Every Part must contain at least one letter; footnote markers/punctuation like "(19)," stay attached cleanly.
  if (!/\p{L}/u.test(s)) return null;
  return { start: lo + (s.length - s.trimStart().length), end: hi - (s.length - s.trimEnd().length) };
}

function snapParts(fullText: string, span: TextSpan, parts: TextSpan[]): TextSpan[] | null {
  const hits = parts.filter((p) => p.start < span.end && p.end > span.start);
  if (!hits.length) return null;
  const first = hits[0],
    last = hits[hits.length - 1];
  const leadOk =
    first.start >= span.start
      ? first.start - span.start <= 4 || !/\p{L}/u.test(fullText.slice(span.start, first.start))
      : !/\p{L}/u.test(fullText.slice(first.start, span.start));
  const tailOk =
    last.end <= span.end
      ? span.end - last.end <= 4 || !/\p{L}/u.test(fullText.slice(last.end, span.end))
      : !/\p{L}/u.test(fullText.slice(span.end, last.end));
  if (!leadOk || !tailOk) return null;
  return hits.map((p) => ({ start: p.start, end: p.end }));
}

function ensurePartsForSpan(
  fullText: string,
  parts: TextSpan[],
  cps: ClausePair[],
  side: Locale,
  span: TextSpan,
): TextSpan[] | null {
  const direct = snapParts(fullText, span, parts);
  if (direct) return direct;
  for (const cut of [span.start, span.end]) {
    const idx = parts.findIndex((p) => p.start < cut && cut < p.end);
    if (idx < 0) continue;
    const prevCh = fullText[cut - 1] ?? "";
    const nextCh = fullText[cut] ?? "";
    if (/[\p{L}\p{M}\p{N}]/u.test(prevCh) && /[\p{L}\p{M}\p{N}]/u.test(nextCh)) return null;
    const oldP = parts[idx];
    const left = trimSpan(fullText, oldP.start, cut);
    const right = trimSpan(fullText, cut, oldP.end);
    if (!left || !right) continue;
    const replacement = [left, right];
    parts.splice(idx, 1, ...replacement);
    for (const cp of cps) {
      const list = cp[side];
      const ci = list.findIndex((s) => s.start === oldP.start && s.end === oldP.end);
      if (ci >= 0) list.splice(ci, 1, ...replacement.map((s) => ({ ...s })));
    }
  }
  return snapParts(fullText, span, parts);
}

function nestsCleanly(existing: ClausePair[], cand: { vi: TextSpan[]; en: TextSpan[] }): boolean {
  const bounds = (spans: TextSpan[]) => ({ start: spans[0].start, end: spans[spans.length - 1].end });
  const nested = (x: TextSpan, y: TextSpan) => x.start <= y.start && x.end >= y.end && (x.start < y.start || x.end > y.end);
  const pv = bounds(cand.vi),
    pe = bounds(cand.en);
  for (const q of existing) {
    const qv = bounds(q.vi),
      qe = bounds(q.en);
    if ((pv.start < qv.end && qv.start < pv.end) || (pe.start < qe.end && qe.start < pe.end)) {
      if (!((nested(pv, qv) && nested(pe, qe)) || (nested(qv, pv) && nested(qe, pe)))) return false;
    }
  }
  return true;
}

function coalesceMidClauseParts(g: AlignmentArtifact["groups"][number], editions: AlignmentArtifact["editions"]): void {
  if (!g.parts || g.section === "notes") return;
  for (const side of ["vi", "en"] as const) {
    const parts = g.parts[side];
    if (parts.length <= 1) continue;
    const units = alignmentUnits(editions[side], g[side], side, false, true);
    let changed = true;
    while (changed) {
      changed = false;
      for (const u of units) {
        const hits = parts
          .map((p, i) => ({ p, i }))
          .filter(({ p }) => {
            const ovS = Math.max(p.start, u.start),
              ovE = Math.min(p.end, u.end);
            return ovE > ovS && /\p{L}/u.test(editions[side].text.slice(ovS, ovE));
          });
        if (hits.length <= 1) continue;
        // Only coalesce a mid-clause split when at least one clausePair already covers the whole merged span (never wipe valid sub-sentence pairs).
        const lo = hits[0].i,
          hi = hits.at(-1)!.i;
        const mergedSpan = { start: parts[lo].start, end: parts[hi].end };
        const removed = parts.slice(lo, hi + 1);
        const hasCoveringCp = (g.clausePairs ?? []).some((cp) =>
          removed.every((r) => cp[side].some((s) => s.start <= r.start && s.end >= r.end)),
        );
        if (!hasCoveringCp) continue;
        parts.splice(lo, hi - lo + 1, mergedSpan);
        if (g.clausePairs?.length) {
          const nextCps: ClausePair[] = [];
          for (const cp of g.clausePairs) {
            const list = cp[side];
            const firstHit = list.findIndex((s) => s.start >= mergedSpan.start && s.end <= mergedSpan.end);
            if (firstHit < 0) {
              nextCps.push(cp);
              continue;
            }
            const coversAll = removed.every((r) => list.some((s) => s.start <= r.start && s.end >= r.end));
            if (!coversAll) continue; // Drop sub-clause pair that only existed due to the broken mid-clause split.
            const replaced: TextSpan[] = [];
            let inserted = false;
            for (const s of list) {
              if (s.start >= mergedSpan.start && s.end <= mergedSpan.end) {
                if (!inserted) {
                  replaced.push({ ...mergedSpan });
                  inserted = true;
                }
              } else {
                replaced.push(s);
              }
            }
            const updated: ClausePair = { ...cp, [side]: replaced };
            if (nestsCleanly(nextCps, updated)) nextCps.push(updated);
          }
          g.clausePairs = nextCps;
        }
        changed = true;
        break;
      }
    }
  }
}

function insertAlignmentIntoGroup(
  g: AlignmentArtifact["groups"][number],
  editions: AlignmentArtifact["editions"],
  viSpan: TextSpan,
  enSpan: TextSpan,
  kind: ViLaoAlignmentItem["kind"],
  vilaoCps: Set<ClausePair>,
  promoteSentencePhrase = false,
): void {
  const tryClause =
    kind === "clause" ||
    (kind === "phrase" && promoteSentencePhrase && (viSpan.end - viSpan.start >= 30 || enSpan.end - enSpan.start >= 30));
  if (tryClause) {
    g.clausePairs ??= [];
    const hadParts = Boolean(g.parts);
    const gParts = g.parts ?? { vi: [{ ...g.vi }], en: [{ ...g.en }] };
    const viParts = ensurePartsForSpan(editions.vi.text, gParts.vi, g.clausePairs, "vi", viSpan);
    const enParts = ensurePartsForSpan(editions.en.text, gParts.en, g.clausePairs, "en", enSpan);
    if (viParts && enParts) {
      if (hadParts || gParts.vi.length > 1 || gParts.en.length > 1) g.parts = gParts;
      const vilaoExisting = g.clausePairs.filter((c) => vilaoCps.has(c));
      if (g.clausePairs.length < 64 && nestsCleanly(vilaoExisting, { vi: viParts, en: enParts })) {
        const strictlyInside = (outer: TextSpan[], inner: TextSpan[]) => {
          const os = outer[0].start, oe = outer[outer.length - 1].end;
          const is_ = inner[0].start, ie = inner[inner.length - 1].end;
          return os <= is_ && oe >= ie && (os < is_ || oe > ie);
        };
        // Prune crossing Stage-1/2 heuristics and low-score partial fragments strictly trapped inside this ViLao leaf clause.
        g.clausePairs = g.clausePairs.filter(
          (c) =>
            vilaoCps.has(c) ||
            (nestsCleanly([{ vi: viParts, en: enParts, score: 0.9, margin: 0.25 }], c) &&
              !(c.score < 0.85 && strictlyInside(viParts, c.vi) && strictlyInside(enParts, c.en))),
        );
        const cp: ClausePair = { vi: viParts, en: enParts, score: 0.9, margin: 0.25 };
        g.clausePairs.push(cp);
        vilaoCps.add(cp);
        g.score = Math.max(g.score, 0.72);
        g.margin = Math.max(g.margin, 0.15);
        if (kind === "clause") return;
      }
    }
  }

  g.phrasePairs ??= [];
  for (const from of ["vi", "en"] as const) {
    if (g.phrasePairs.length >= 512) break;
    const duplicate = g.phrasePairs.some(
      (p) => p.from === from && p.vi.start === viSpan.start && p.vi.end === viSpan.end && p.en.start === enSpan.start && p.en.end === enSpan.end,
    );
    if (!duplicate) {
      const pp: PhrasePair = { vi: viSpan, en: enSpan, score: 0.9, margin: 0.25, from };
      g.phrasePairs.push(pp);
    }
  }
}

export function applyResolvedItems(
  artifact: AlignmentArtifact,
  tasks: ResidualTask[],
  resolved: ViLaoResolvedTask[],
): AlignmentArtifact {
  const next: AlignmentArtifact = structuredClone(artifact);
  const byTaskId = new Map(resolved.map((r) => [r.id, r]));
  const usedIds = new Set(next.groups.map((x) => x.id));
  let newGroupSeq = 0;
  const nextGroupId = () => {
    while (usedIds.has(`v3-${newGroupSeq}`)) newGroupSeq++;
    const id = `v3-${newGroupSeq++}`;
    usedIds.add(id);
    return id;
  };

  for (const task of tasks) {
    const res = byTaskId.get(task.id);
    if (!res?.alignments?.length) continue;

    if (task.kind === "poem" && task.poemIndex !== undefined && task.poemViLines?.length && task.poemEnLines?.length) {
      const poem = next.poems?.[task.poemIndex];
      if (!poem) continue;
      const viLines = task.poemViLines;
      const enLines = task.poemEnLines;
      const parseIdx = (raw: string, maxLen: number) => {
        const nums = Array.from(new Set((raw.match(/\d+/g) ?? []).map(Number))).filter((n) => Number.isSafeInteger(n) && n >= 0 && n < maxLen);
        nums.sort((a, b) => a - b);
        return nums.length >= 1 && nums.length <= 32 ? nums : null;
      };
      const rawCorr: { viIdx: number[]; enIdx: number[] }[] = [];
      for (const a of res.alignments) {
        const viIdx = parseIdx(a.viExact, viLines.length);
        const enIdx = parseIdx(a.enExact, enLines.length);
        if (!viIdx || !enIdx) continue;
        // Split non-contiguous bilingual VI indices (e.g. "0,4" pairing Sino-Vietnamese line 0 + translation line 4) before monotonic filtering.
        const viNonContig = viIdx.length > 1 && viIdx.some((v, k) => k > 0 && v !== viIdx[k - 1] + 1);
        if (viNonContig) {
          for (const v of viIdx) rawCorr.push({ viIdx: [v], enIdx });
        } else {
          rawCorr.push({ viIdx, enIdx });
        }
      }
      rawCorr.sort((a, b) => a.viIdx[0] - b.viIdx[0] || a.enIdx[0] - b.enIdx[0]);
      const kept: typeof rawCorr = [];
      let lastVi = -1,
        lastEn = -1;
      for (const c of rawCorr) {
        if (c.viIdx[0] < lastVi) continue;
        // Allow EN index to reset once when a bilingual VI track transitions from Sino-Vietnamese to Vietnamese translation.
        if (c.enIdx[0] < lastEn && c.viIdx[0] <= lastVi) continue;
        kept.push(c);
        lastVi = Math.max(lastVi, c.viIdx.at(-1)!);
        lastEn = c.enIdx.at(-1)!;
      }
      const viCovered = new Set(kept.flatMap((c) => c.viIdx));
      const enCovered = new Set(kept.flatMap((c) => c.enIdx));
      const expandCorrs = (
        items: typeof kept,
        vLines: TextSpan[],
        eLines: TextSpan[],
        validV: TextSpan[],
        validE: TextSpan[],
      ) => {
        const out: { vi: TextSpan[]; en: TextSpan[]; score: number; evidence: "direct-window" }[] = [];
        const hasSpan = (arr: TextSpan[], s: TextSpan) => arr.some((l) => l.start === s.start && l.end === s.end);
        for (const c of items) {
          const vs = c.viIdx.map((i) => ({ ...vLines[i] })).filter((s) => hasSpan(validV, s));
          const es = c.enIdx.map((i) => ({ ...eLines[i] })).filter((s) => hasSpan(validE, s));
          if (!vs.length || !es.length) continue;
          // Emit single-line pairs for 1-to-N / N-to-1 mappings so selecting a single sentence in poetryLookup resolves as precise.
          if (vs.length === 1 && es.length > 1) {
            for (const e of es) out.push({ vi: [vs[0]], en: [e], score: 0.9, evidence: "direct-window" });
          } else if (es.length === 1 && vs.length > 1) {
            for (const v of vs) out.push({ vi: [v], en: [es[0]], score: 0.9, evidence: "direct-window" });
          } else {
            out.push({ vi: vs, en: es, score: 0.9, evidence: "direct-window" });
          }
        }
        return out;
      };
      if (task.poemPrepend) {
        if (kept.length >= 1) {
          const oldEn = { start: poem.en.start, end: poem.en.end };
          const firstExistingEn = poem.en.lines[0]?.start ?? poem.en.start;
          const addEn = enLines.filter((s) => s.end <= firstExistingEn).map((s) => ({ ...s }));
          if (addEn.length) {
            poem.en = {
              ...poem.en,
              start: Math.min(poem.en.start, addEn[0].start),
              lines: [...addEn, ...poem.en.lines],
            };
            const newCorrs = expandCorrs(kept, viLines, enLines, poem.vi.lines, poem.en.lines);
            poem.correspondences = [...newCorrs, ...poem.correspondences];
            if (next.poetryScopes) {
              const scopes = next.poetryScopes.en;
              const hit = scopes.find((s) => overlaps(s, oldEn) || overlaps(s, { start: poem.en.start, end: poem.en.end }));
              if (hit) hit.start = Math.min(hit.start, poem.en.start);
              else scopes.push({ start: poem.en.start, end: poem.en.end });
            }
          }
        }
        continue;
      }
      if (task.poemAppend) {
        if (kept.length >= 1) {
          const oldVi = { start: poem.vi.start, end: poem.vi.end };
          const oldEn = { start: poem.en.start, end: poem.en.end };
          poem.vi = {
            ...poem.vi,
            end: Math.max(poem.vi.end, viLines.at(-1)!.end),
            lines: [...poem.vi.lines, ...viLines.filter((s) => s.start >= (poem.vi.lines.at(-1)?.end ?? 0)).map((s) => ({ ...s }))],
          };
          poem.en = {
            ...poem.en,
            end: Math.max(poem.en.end, enLines.at(-1)!.end),
            lines: [...poem.en.lines, ...enLines.filter((s) => s.start >= (poem.en.lines.at(-1)?.end ?? 0)).map((s) => ({ ...s }))],
          };
          const newCorrs = expandCorrs(kept, viLines, enLines, poem.vi.lines, poem.en.lines);
          poem.correspondences = [...poem.correspondences, ...newCorrs];
          if (next.poetryScopes) {
            for (const [side, oldS, newS] of [
              ["vi", oldVi, { start: poem.vi.start, end: poem.vi.end }],
              ["en", oldEn, { start: poem.en.start, end: poem.en.end }],
            ] as const) {
              const scopes = next.poetryScopes[side];
              const hit = scopes.find((s) => overlaps(s, oldS) || overlaps(s, newS));
              if (hit) {
                hit.start = Math.min(hit.start, newS.start);
                hit.end = Math.max(hit.end, newS.end);
              } else {
                scopes.push({ ...newS });
              }
            }
          }
        }
        continue;
      }
      if (kept.length >= 2 && viCovered.size >= viLines.length * 0.5 && enCovered.size >= enLines.length * 0.5) {
        const oldVi = { start: poem.vi.start, end: poem.vi.end };
        const oldEn = { start: poem.en.start, end: poem.en.end };
        const activeEnOwner = (next.poems ?? []).some(
          (op, oi) => oi !== task.poemIndex && !op.contextOnly && op.primary.en && overlaps(op.en, { start: enLines[0].start, end: enLines.at(-1)!.end }),
        );
        poem.vi = { ...poem.vi, start: viLines[0].start, end: viLines.at(-1)!.end, lines: viLines.map((s) => ({ ...s })) };
        poem.en = { ...poem.en, start: enLines[0].start, end: enLines.at(-1)!.end, lines: enLines.map((s) => ({ ...s })) };
        poem.correspondences = expandCorrs(kept, viLines, enLines, poem.vi.lines, poem.en.lines);
        poem.contextOnly = false;
        poem.score = Math.max(poem.score, activeEnOwner ? 0.75 : 0.8);
        poem.margin = Math.max(poem.margin, 0.15);
        poem.primary = { vi: true, en: !activeEnOwner };
        // Keep poetryScopes covering the expanded poem bounds.
        if (next.poetryScopes) {
          for (const [side, oldS, newS] of [
            ["vi", oldVi, { start: poem.vi.start, end: poem.vi.end }],
            ["en", oldEn, { start: poem.en.start, end: poem.en.end }],
          ] as const) {
            const scopes = next.poetryScopes[side];
            const hit = scopes.find((s) => overlaps(s, oldS) || overlaps(s, newS));
            if (hit) {
              hit.start = Math.min(hit.start, newS.start);
              hit.end = Math.max(hit.end, newS.end);
            } else {
              scopes.push({ ...newS });
            }
          }
        }
        // If another contextOnly poem shared the old EN/VI track (e.g. Sino-Vietnamese original), demote its primary on the expanded side.
        for (let oi = 0; oi < (next.poems?.length ?? 0); oi++) {
          if (oi === task.poemIndex) continue;
          const otherP = next.poems![oi];
          if (otherP.contextOnly && overlaps(otherP.en, poem.en)) otherP.primary.en = false;
          if (otherP.contextOnly && overlaps(otherP.vi, poem.vi)) otherP.primary.vi = false;
        }
      }
      continue;
    }

    if (task.kind === "gap") {
      const validPairs = res.alignments
        .map((a) => ({
          item: a,
          vi: uniqueSpanInScope(next.editions.vi.text, task.viScope, a.viExact),
          en: uniqueSpanInScope(next.editions.en.text, task.enScope, a.enExact),
        }))
        .filter(
          (x): x is { item: ViLaoAlignmentItem; vi: TextSpan; en: TextSpan } =>
            Boolean(x.vi && x.en && (x.item.kind !== "phrase" || polarityCompatible(x.item.viExact, x.item.enExact))),
        );
      if (!validPairs.length) continue;

      if (task.mergeGroupIds?.length) {
        const chainIds = task.mergeGroupIds;
        const chain = chainIds.map((id) => next.groups.find((x) => x.id === id));
        if (chain.some((g) => !g)) continue;
        const nodes = chain as NonNullable<(typeof chain)[number]>[];
        const mergedVi = {
          start: Math.min(task.viScope.start, ...nodes.map((n) => n.vi.start)),
          end: Math.max(task.viScope.end, ...nodes.map((n) => n.vi.end)),
        };
        const mergedEn = {
          start: Math.min(task.enScope.start, ...nodes.map((n) => n.en.start)),
          end: Math.max(task.enScope.end, ...nodes.map((n) => n.en.end)),
        };
        const mergedPartsSide = (side: Locale, bounds: TextSpan) => {
          const text = next.editions[side].text;
          const out: TextSpan[] = [];
          const lead = trimSpan(text, bounds.start, nodes[0][side].start);
          if (lead) out.push(lead);
          for (let k = 0; k < nodes.length; k++) {
            const cur = nodes[k];
            out.push(...(cur.parts?.[side] ?? [cur[side]]));
            if (k + 1 < nodes.length) {
              const mid = trimSpan(text, cur[side].end, nodes[k + 1][side].start);
              if (mid) out.push(mid);
            }
          }
          const trail = trimSpan(text, nodes.at(-1)![side].end, bounds.end);
          if (trail) out.push(trail);
          return out;
        };
        const mergedParts = { vi: mergedPartsSide("vi", mergedVi), en: mergedPartsSide("en", mergedEn) };
        const mergedCps: ClausePair[] = [];
        for (const gNode of nodes) {
          for (const cp of gNode.clausePairs ?? []) {
            if (mergedCps.length < 64 && nestsCleanly(mergedCps, cp)) mergedCps.push(cp);
          }
        }
        const merged: AlignmentArtifact["groups"][number] = {
          id: nextGroupId(),
          section: nodes[0].section,
          vi: mergedVi,
          en: mergedEn,
          score: 0.85,
          margin: 0.2,
          primary: { vi: true, en: true },
          parts: mergedParts,
          // Reset pre-merge links so GPU --fill-links aligns words cleanly across the newly joined boundary.
          links: [],
          ...(mergedCps.length ? { clausePairs: mergedCps } : {}),
          phrasePairs: nodes.flatMap((n) => n.phrasePairs ?? []).slice(0, 512),
        };
        const vilaoCps = new Set<ClausePair>();
        for (const vp of validPairs) {
          const k = vp.item.kind === "group" ? "clause" : vp.item.kind;
          insertAlignmentIntoGroup(merged, next.editions, vp.vi, vp.en, k, vilaoCps);
        }
        if (!merged.phrasePairs?.length) delete merged.phrasePairs;
        coalesceMidClauseParts(merged, next.editions);
        const dropSet = new Set(chainIds);
        next.groups = next.groups.filter((x) => !dropSet.has(x.id));
        next.groups.push(merged);
        continue;
      }

      const prevProse = next.groups
        .filter((g) => (g.section === "story" || g.section === "critique") && g.vi.end <= task.viScope.start)
        .sort((a, b) => a.vi.start - b.vi.start)
        .at(-1);
      const gapSection = prevProse?.section ?? "story";
      const clauses = validPairs.filter((x) => x.item.kind === "clause");
      const groups = validPairs.filter((x) => x.item.kind === "group");
      const targetsToCreate = clauses.length
        ? [
            ...clauses,
            ...groups.filter((gItem) => !clauses.some((c) => overlaps(c.vi, gItem.vi) || overlaps(c.en, gItem.en))),
          ]
        : groups.length
          ? groups
          : [{ item: validPairs[0].item, vi: task.viScope, en: task.enScope }];

      for (const ga of targetsToCreate) {
        if (next.groups.some((g) => overlaps(g.vi, ga.vi) || overlaps(g.en, ga.en))) continue;
        const g: AlignmentArtifact["groups"][number] = {
          id: nextGroupId(),
          section: gapSection,
          vi: ga.vi,
          en: ga.en,
          score: 0.88,
          margin: 0.25,
          primary: { vi: true, en: true },
          links: [],
          phrasePairs: [],
        };
        for (const pp of validPairs.filter((x) => x.item.kind === "phrase" && contains(ga.vi, x.vi) && contains(ga.en, x.en))) {
          for (const from of ["vi", "en"] as const) {
            g.phrasePairs!.push({ vi: pp.vi, en: pp.en, score: 0.9, margin: 0.25, from });
          }
        }
        if (!g.phrasePairs!.length) delete g.phrasePairs;
        next.groups.push(g);
      }
      continue;
    }

    const g = next.groups.find((item) => item.id === task.groupId);
    if (!g) continue;
    const vilaoCps = new Set<ClausePair>();

    for (const a of res.alignments) {
      if (a.kind === "phrase" && !polarityCompatible(a.viExact, a.enExact)) continue;
      const viSpan = uniqueSpanInScope(next.editions.vi.text, task.viScope, a.viExact);
      const enSpan = uniqueSpanInScope(next.editions.en.text, task.enScope, a.enExact);
      if (!viSpan || !enSpan) continue;
      insertAlignmentIntoGroup(g, next.editions, viSpan, enSpan, a.kind, vilaoCps, task.kind === "clause");
      if (task.kind === "clause" && g.score < 0.55) {
        g.score = Math.max(g.score, 0.68);
        g.margin = Math.max(g.margin, 0.1);
      }
    }
    if (task.kind === "clause") coalesceMidClauseParts(g, next.editions);
  }

  for (const g of next.groups) {
    if ((g.section === "story" || g.section === "critique") && !g.tracks && g.parts && g.clausePairs?.length) {
      coalesceMidClauseParts(g, next.editions);
    }
  }
  return validateAlignmentArtifact(next);
}

const RESPONSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "alignments"],
        properties: {
          id: { type: "string" },
          alignments: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["viExact", "enExact", "kind"],
              properties: {
                viExact: { type: "string" },
                enExact: { type: "string" },
                kind: { type: "string", enum: ["group", "clause", "phrase"] },
              },
            },
          },
        },
      },
    },
  },
};

const SYSTEM_PROMPT = [
  "You align residual Vietnamese and English prose segments from Truyện kỳ mạn lục.",
  "CRITICAL: return one object inside `items` for EVERY input `id` in `tasks` — never omit any task id (use `alignments: []` only if truly untranslated).",
  "For each task item, quote EXACT verbatim substrings (`viExact` and `enExact`) directly from `viText` and `enText`, keeping every accent, punctuation mark, and footnote number like (1) identical.",
  "Do not invent or paraphrase words. Use kind='clause' for every individual sentence or balanced semicolon/clause pair (especially items named in `hint`), kind='group' only for a whole gap passage that cannot be split into smaller sentences, and kind='phrase' for multi-word idioms, titles, or unlinked compounds.",
  "For multi-sentence gaps, semicolon compound sentences, and task.kind='phrase', split at semicolons/clauses into balanced sub-clause pairs (kind='clause') AND emit concise 2-6 word idiom/phrase pairs (kind='phrase') covering unlinked content expressions without dropping key words.",
  "For task.kind='poem', viText lists numbered lines [V0..Vn] and enText lists [E0..Em]: return monotonic line-index correspondences with kind='clause', viExact as comma-separated VI index numbers (e.g. '0' or '0,1'), and enExact as comma-separated EN index numbers (e.g. '0' or '0,1').",
  "Preserve negations and numbers on both sides. If a segment is genuinely untranslated or ambiguous, return an empty alignments array for that item.",
].join("\n");

const accountFailure = /\b(?:401|402|403|429)\b|quota|rate[ _-]*limit|too many requests|insufficient (?:funds|credits|balance)|payment required|billing|unauthenticated|unauthorized|invalid (?:api[ _-]*)?key|forbidden/i;

async function callVilaoBatch(
  batch: ResidualTask[],
  opts: {
    key: string;
    baseUrl: string;
    models: string[];
    reasoningEffort: string;
    fetchImpl: typeof fetch;
  },
): Promise<ViLaoResolvedTask[]> {
  if (typeof opts.key !== "string" || !opts.key.trim() || /^(?:AIza|ya29\.)/.test(opts.key.trim())) {
    throw Error("A Vilao API key is required; Google credentials are not accepted");
  }
  const cleanBase = opts.baseUrl.replace(/\/+$/, "");
  const url = `${cleanBase.endsWith("/v1") ? cleanBase : `${cleanBase}/v1`}/chat/completions`;
  const messages = [
    { role: "system", content: `${SYSTEM_PROMPT}\nReturn only JSON matching schema:\n${JSON.stringify(RESPONSE_SCHEMA)}` },
    {
      role: "user",
      content: JSON.stringify({
        tasks: batch.map((t) => ({ id: t.id, kind: t.kind, viText: t.viText, enText: t.enText, ...(t.hint ? { hint: t.hint } : {}) })),
      }),
    },
  ];
  const diagnostics: string[] = [];
  for (const model of opts.models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 1500));
      let response: Response;
      let raw: string;
      try {
        response = await opts.fetchImpl(url, {
          method: "POST",
          redirect: "error",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.key.trim()}` },
          body: JSON.stringify({
            model,
            messages,
            response_format: { type: "json_schema", json_schema: { name: "novel_residual_alignment", strict: true, schema: RESPONSE_SCHEMA } },
            reasoning_effort: opts.reasoningEffort,
            max_tokens: 32768,
          }),
          signal: AbortSignal.timeout(150000),
        });
        raw = await response.text();
      } catch {
        diagnostics.push(`${model}: transport`);
        continue;
      }
      if ([401, 402, 403, 423, 429].includes(response.status)) {
        throw Error(`Vilao API stopped (HTTP ${response.status})`);
      }
      if (!response.ok) {
        if (accountFailure.test(raw)) throw Error("Vilao upstream auth/quota failure");
        diagnostics.push(`${model}: HTTP ${response.status}`);
        continue;
      }
      try {
        const parsed = JSON.parse(raw);
        const content = parsed?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim()) {
          diagnostics.push(`${model}: empty`);
          continue;
        }
        const trimmed = content.trim();
        const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/i.exec(trimmed);
        let jsonText = fenced?.[1] ?? trimmed;
        if (!jsonText.startsWith("{")) {
          const i = jsonText.indexOf("{");
          const j = jsonText.lastIndexOf("}");
          if (i >= 0 && j > i) jsonText = jsonText.slice(i, j + 1);
        }
        const body = JSON.parse(jsonText) as { items?: ViLaoResolvedTask[] };
        if (!Array.isArray(body?.items)) {
          diagnostics.push(`${model}: malformed-items`);
          continue;
        }
        return body.items;
      } catch {
        if (accountFailure.test(raw)) throw Error("Vilao upstream auth/quota failure");
        diagnostics.push(`${model}: invalid-json`);
      }
    }
  }
  if (batch.length > 1) {
    const mid = Math.ceil(batch.length / 2);
    const left = await callVilaoBatch(batch.slice(0, mid), opts);
    const right = await callVilaoBatch(batch.slice(mid), opts);
    return [...left, ...right];
  }
  throw Error(`Vilao batch failed across routes (${diagnostics.join("; ")})`);
}

function batchTasks(tasks: ResidualTask[], maxItems = 7, maxChars = 6500): ResidualTask[][] {
  const batches: ResidualTask[][] = [];
  let cur: ResidualTask[] = [];
  let curChars = 0;
  for (const t of tasks) {
    const size = t.viText.length + t.enText.length;
    const allShortPhrase =
      t.kind === "phrase" && size <= 360 && cur.every((x) => x.kind === "phrase" && x.viText.length + x.enText.length <= 360);
    const limit = allShortPhrase ? 18 : maxItems;
    if (cur.length >= limit || (cur.length > 0 && curChars + size > maxChars)) {
      batches.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(t);
    curChars += size;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

function makeLimiter(limit: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((res) => queue.push(res));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

export async function resolveChapterResidual(
  artifact: AlignmentArtifact,
  opts: {
    key?: string;
    baseUrl?: string;
    models?: string[];
    reasoningEffort?: string;
    cacheDir?: string;
    dryRun?: boolean;
    mode?: "residual" | "polish" | "polish-nohl" | "polish-all";
    allPoems?: boolean;
    maxRequests?: number;
    fetchImpl?: typeof fetch;
    limitCall?: <T>(fn: () => Promise<T>) => Promise<T>;
    reserveRequest?: () => boolean;
  } = {},
): Promise<{ artifact: AlignmentArtifact; tasksCount: number; batchesCount: number; cacheHits: number; apiCalls: number }> {
  const isPolish = opts.mode === "polish" || opts.mode === "polish-nohl" || opts.mode === "polish-all";
  const rawTasks = isPolish ? extractPolishTasks(artifact, opts.mode === "polish-all", Boolean(opts.allPoems)) : extractResidualTasks(artifact);
  const tasks = opts.mode === "polish-nohl" || opts.mode === "polish-all" ? rawTasks.filter((t) => t.kind !== "phrase") : rawTasks;
  const batches = batchTasks(tasks);
  if (opts.dryRun || !tasks.length) {
    return { artifact: validateAlignmentArtifact(structuredClone(artifact)), tasksCount: tasks.length, batchesCount: batches.length, cacheHits: 0, apiCalls: 0 };
  }
  const key = opts.key ?? process.env.VILAO_API_KEY ?? "";
  const baseUrl = opts.baseUrl ?? process.env.VILAO_BASE_URL ?? "https://api.vilao.ai/v1";
  const primaryModel = process.env.NOVEL_SEMANTIC_MODEL ?? "chib/gemini-3.8-flash";
  const fallbackModel = process.env.NOVEL_SEMANTIC_MODEL_FALLBACK ?? "acc/gemini-3.8-flash";
  const models = opts.models ?? Array.from(new Set([primaryModel, fallbackModel].filter(Boolean)));
  const reasoningEffort = opts.reasoningEffort ?? process.env.NOVEL_SEMANTIC_REASONING_EFFORT ?? "medium";
  const fetchImpl = opts.fetchImpl ?? fetch;
  const limitCall = opts.limitCall ?? ((fn) => fn());

  let cacheHits = 0;
  let apiCalls = 0;
  const resolved: ViLaoResolvedTask[] = [];
  if (opts.cacheDir) await fs.mkdir(opts.cacheDir, { recursive: true });

  const digestVersion = opts.allPoems ? 5 : opts.mode === "polish-all" ? 4 : isPolish ? 3 : 2;
  const resolvedPerBatch = await Promise.all(
    batches.map(async (batch) => {
      const digest = createHash("sha256")
        .update(JSON.stringify({ v: digestVersion, models, reasoningEffort, batch: batch.map((b) => ({ id: b.id, vi: b.viText, en: b.enText, hint: b.hint })) }))
        .digest("hex");
      const cacheFile = opts.cacheDir ? path.join(opts.cacheDir, `${artifact.chapterId}-${digest.slice(0, 16)}.json`) : null;
      let items: ViLaoResolvedTask[] | null = null;
      let fromCache = false;
      if (cacheFile) {
        try {
          items = JSON.parse(await fs.readFile(cacheFile, "utf8")) as ViLaoResolvedTask[];
          fromCache = true;
        } catch {
          // Cache miss -> call API
        }
      }
      if (!items) {
        const fetched = await limitCall(async () => {
          if (opts.reserveRequest) {
            if (!opts.reserveRequest()) return null;
          } else if (opts.maxRequests !== undefined && apiCalls >= opts.maxRequests) {
            return null;
          }
          apiCalls++;
          return callVilaoBatch(batch, { key, baseUrl, models, reasoningEffort, fetchImpl });
        });
        if (!fetched) return [];
        items = fetched;
      } else {
        cacheHits++;
      }

      // Recover any batch task IDs silently omitted by the LLM before persisting cache.
      const gotIds = new Set(items.map((x) => x.id));
      const missing = batch.filter((b) => !gotIds.has(b.id));
      let updated = !fromCache;
      if (missing.length > 0 && missing.length < batch.length) {
        const extra = await limitCall(async () => {
          if (opts.reserveRequest) {
            if (!opts.reserveRequest()) return [];
          } else if (opts.maxRequests !== undefined && apiCalls >= opts.maxRequests) {
            return [];
          }
          apiCalls++;
          return callVilaoBatch(missing, { key, baseUrl, models, reasoningEffort, fetchImpl });
        });
        if (extra.length) {
          items = [...items, ...extra];
          updated = true;
        }
      }

      if (cacheFile && updated) {
        const tmp = `${cacheFile}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(items), "utf8");
        await fs.rename(tmp, cacheFile);
      }
      return items;
    }),
  );
  for (const chunk of resolvedPerBatch) resolved.push(...chunk);

  return {
    artifact: applyResolvedItems(artifact, tasks, resolved),
    tasksCount: tasks.length,
    batchesCount: batches.length,
    cacheHits,
    apiCalls,
  };
}

async function main() {
  nextEnv.loadEnvConfig(process.cwd(), false, { info() {}, error() {} });
  const args = process.argv.slice(2);
  const arg = (flag: string) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const inputDir = arg("--input");
  const outputDir = arg("--output");
  if (!inputDir || !outputDir) {
    throw Error("Usage: vilao-residual.ts --input DIR --output DIR [--cache DIR] [--chapters chapter-1,...] [--dry-run] [--max-requests N]");
  }
  const inDir = inputDir;
  const outDir = outputDir;
  const cacheDir = arg("--cache");
  const chaptersArg = arg("--chapters")?.split(",").map((s) => s.trim()).filter(Boolean);
  const dryRun = args.includes("--dry-run");
  const allPoems = args.includes("--all-poems");
  const modeArg = arg("--mode") as "residual" | "polish" | "polish-nohl" | "polish-all" | undefined;
  const modelArg = arg("--model");
  const effortArg = arg("--reasoning-effort");
  const maxReqRaw = arg("--max-requests");
  const maxRequests = maxReqRaw ? Number(maxReqRaw) : undefined;
  const concurrency = Math.max(1, Math.min(16, Number(arg("--concurrency") ?? "6") || 6));

  if (!dryRun) await fs.mkdir(outDir, { recursive: true });
  const files = (await fs.readdir(inDir))
    .filter((f) => /^chapter-\d+\.json$/i.test(f))
    .sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]))
    .filter((f) => !chaptersArg?.length || chaptersArg.includes(f.replace(/\.json$/, "")));

  let totalTasks = 0;
  let totalBatches = 0;
  let totalApi = 0;
  let totalCache = 0;
  let reservedApi = 0;
  const limiter = makeLimiter(dryRun ? 1 : concurrency);
  const reserveRequest = maxRequests !== undefined ? () => (reservedApi < maxRequests ? (reservedApi++, true) : false) : undefined;

  await Promise.all(
    files.map(async (file) => {
      const chapterId = file.replace(/\.json$/, "");
      const artifact = validateAlignmentArtifact(JSON.parse(await fs.readFile(path.join(inDir, file), "utf8")));
      const res = await resolveChapterResidual(artifact, {
        ...(modelArg ? { models: [modelArg] } : {}),
        ...(effortArg ? { reasoningEffort: effortArg } : {}),
        ...(modeArg ? { mode: modeArg } : {}),
        ...(allPoems ? { allPoems: true } : {}),
        cacheDir,
        dryRun,
        limitCall: limiter,
        reserveRequest,
      });
      totalTasks += res.tasksCount;
      totalBatches += res.batchesCount;
      totalApi += res.apiCalls;
      totalCache += res.cacheHits;
      if (!dryRun) {
        const dest = path.join(outDir, file);
        const tmp = `${dest}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(res.artifact), "utf8");
        await fs.rename(tmp, dest);
      }
      console.log(JSON.stringify({ chapterId, tasks: res.tasksCount, batches: res.batchesCount, apiCalls: res.apiCalls, cacheHits: res.cacheHits }));
    }),
  );

  console.log(JSON.stringify({ dryRun, totalTasks, totalBatches, totalApi, totalCache }));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
