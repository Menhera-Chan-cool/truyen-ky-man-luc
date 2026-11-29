import {
  alignmentUnits,
  lookupArtifact,
  type AlignmentArtifact,
} from "./novel-lookup";
import type { Locale } from "./types";

export type BilingualSegment = {
  text: string;
  offset?: number;
  lang: Locale;
};

const cleanSpeech = (s: string) =>
  s.replace(/\(\d{1,3}\)/g, "").replace(/\s+/g, " ").trim();

/**
 * Builds an alternating sentence queue (source sentence -> aligned counterpart)
 * starting at `fromOffset` in `locale`, using the chapter's verified alignment artifact.
 */
export function buildBilingualSpeechQueue(
  artifact: AlignmentArtifact,
  locale: Locale,
  fromOffset = 0,
): BilingualSegment[] {
  const other: Locale = locale === "vi" ? "en" : "vi";
  const edition = artifact.editions[locale];
  const units = alignmentUnits(
    edition,
    { start: 0, end: edition.text.length },
    locale,
    false,
  );
  const queue: BilingualSegment[] = [];
  for (const u of units) {
    if (u.end <= fromOffset) continue;
    const raw = edition.text.slice(u.start, u.end);
    const spoken = cleanSpeech(raw);
    if (!spoken) continue;
    queue.push({ text: spoken, offset: u.start, lang: locale });
    const res = lookupArtifact(artifact, {
      chapterId: artifact.chapterId,
      locale,
      revision: edition.revision,
      start: u.start,
      end: u.end,
      text: raw,
    });
    const counter = cleanSpeech(
      res.passages
        .flatMap((p) =>
          p.highlights.map((h) =>
            p.target.text.slice(h.start - p.target.start, h.end - p.target.start),
          ),
        )
        .join(" "),
    );
    if (counter) queue.push({ text: counter, lang: other });
  }
  return queue;
}
