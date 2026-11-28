# Level 2 (RX 9060 XT) + Level 3 (ViLao API) Selective Alignment Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce `pool27f` `noHighlight` (`n=4,261`, label-stripped) from `263` (`final-fp16`) to **`< 50`**, raise `gold_r5` sentence retrieval from `96.7%` (`321/332`; `91.0%` when mixed with stale `blind.json` `ch1` offsets) to **`98.2–98.8%+`** (`>= 326/332` with `0.0%` wrong), and raise `evaluate.ts` from `37/40` word and `35/40` phrase to **`>= 38/40` word** and **`>= 39/40` phrase** (keeping `sentence = 40/40`), without runtime API cost per user.

**Architecture:** Keep the fast Stage-1 GPU encoder path (`LaBSE` + `mBERT` FP16 on `RX 9060 XT`, `~165s` for 20 chapters) unchanged for ~95% of text. Add two **selective residual tiers** that write directly into the existing validated `AlignmentArtifact` schema (`groups`, `parts`, `clausePairs`, `phrasePairs`, `links`):
1. **Level 2 (Local RX 9060 XT GPU, `rerank_alignment.py`):** Offline `BAAI/bge-reranker-v2-m3` FP16 cross-encoder (`~1,083 MB` VRAM, `~1,500 pairs/s` measured on `RX 9060 XT`) running *only* on inter-group orphan gaps / weak group splits (`L2-A`), uncovered clauses inside the `188` multi-unit prose groups (`L2-B`), and unlinked phrase windows (`L2-C`), **before** Stage-1 mBERT word alignment runs on newly repaired/created groups.
2. **Level 3 (Offline ViLao API Residual Pass, `vilao-residual.ts` + `--fill-links`):** Structured JSON-schema calls against `VILAO_BASE_URL` / `NOVEL_SEMANTIC_MODEL` *only* on the residual hard items Level 2 still leaves unresolved (inter-group literary gaps, remaining uncovered multi-unit clauses, unlinked idioms/classical paraphrases), cached by SHA-256 digest and resolved deterministically to Reader UTF-16 `TextSpan`s before mBERT backfills word links (`--fill-links`) on any new group. Reader runtime stays 100% deterministic and `$0` per user lookup.

**Tech Stack:** Python `3.14.6` + PyTorch ROCm (`torch==2.15.0+rocm10.2.0` on `RX 9060 XT gfx1200`), HF offline cache (`BAAI/bge-reranker-v2-m3`, `sentence-transformers/LaBSE`, `bert-base-multilingual-cased`), Node `24.18.0` / TypeScript (`tsx`, `vitest`, `@next/env`), ViLao OpenAI-compatible Chat Completions API.

---

## Baseline & Root-Cause Evidence (Measured on `final-fp16`)

| Metric | Baseline (`phr26` / `final-fp16`) | Exact Failure Breakdown | Level 2 + Level 3 Target |
| --- | --- | --- | --- |
| `pool27f` `noHighlight` (`n=4,261`, `replay-without-labels.ts`) | `266` / `263` (`262 context-only, 1 unavailable`) | Across **214** groups total: `42 outside(touch=0)`, `118 outside(touch=1)` (`83` multi-part inside 1 group lacking `clausePairs`, `35` group edge cut), `57 outside(touch=2..7)`, `46 inside(cover=1)` across `43` groups | **`< 50`** |
| `evaluate.ts` `word` (`n=40`) | `37/40` | `3` misses: `ch1 vi 'Thiên hạ'` (`cov=[]`), `ch1 en 'entire realm'` (`cov=[]`), `ch18 vi 'nhà Hồ'` (`pred=['the Ho']`, `exp='Ho dynasty'`; `bge-reranker` FP16 scores `Ho dynasty = 0.998` in `29.3ms`) | **`>= 38/40`** (stretch `40/40`) |
| `evaluate.ts` `phrase` (`n=40`) | `35/40` | `5` misses in `ch1`: `'trí chứ không phải ở sức'` (`bge-reranker` FP16 `0.9932`), `'nhân chứ không phải ở bạo'` EN->VI (`0.9380`), `'nhân...'` VI->EN (multi-clause `g=358`), `'một cái tước vị hão'` (`g=30` truncated / `en cov=[]`) | **`>= 39/40`** (stretch `40/40`) |
| `evaluate.ts` `sentence` (`n=40`) | `40/40` | `0` misses | **`40/40`** |
| `measure-sentences.ts` `gold_r5` (`n=332`, `166` pairs) | **`96.7%` (`321/332`, `ch1=44/44`)**, `0% wrong` | Only `11` misses: `ch9 vi`, `ch11 en`, `ch20 en`, `ch2 en` x2 (`g=103 Tu Dat` scored `0.8975` by `bge-reranker`; `g=104` partial recall `0.31`), `ch14` x4 (`'xắn áo mà lội'`/`g=60..63`, `g=76..78`, `g=81 Best of all` scored `0.9976` by `bge-reranker`), `ch12 en`, `ch16 en` | **`98.2–98.8%+`** (`>= 326/332`, `wrong = 0%`) |
| `measure-sentences.ts` `gold_r5 + blind` (`n=376`) | `91.0%` (`342/376`) | **Artifact in benchmark file:** all `23` `ch1` misses come from `blind.json` (`17/22` stale pre-rewrite `ch1` VI offsets), NOT `gold_r5.json` (`0/44 ch1 misses`). Non-ch1 is `277/288 (96.18%)`. | Audit & remap stale `blind.json` `ch1` offsets in separate clean copy; report both |

Book-wide residual surface across all 20 chapters (`final-fp16`, `2,098` prose groups):
- Multi-unit groups with uncovered `parts` in `clausePairs`: **`188` groups** (`vi_miss=301`, `en_miss=463`, `92,828` chars)
- Weak prose groups (`score < 0.52 or margin < 0.02`): **`320` groups** (`29,767` chars)
- Inter-group VI gaps containing letters: **`149` gaps**

---

## Global Constraints

1. **Preserve runtime contract (`src/lib/novel-lookup.ts`):** `schema: 1`, `codec: "reader-dom-1"`, `refinementVersion: 1`, Reader UTF-16 `[start, end)` offsets, artifact size `< 16 MiB`, lookup request `<= 2000` chars, response `<= 64 KiB`, `partialRule` negation/numeral/name safety guards, poetry/note scope exclusions.
2. **Do NOT route Level 2/Level 3 outputs through `g.labelled`:** `replay-without-labels.ts` strips `labelled`, and `novel-lookup.ts` handles `labelled` asymmetrically (`en` vs `vi`). Populate `groups`, `parts`, `clausePairs`, `phrasePairs`, and `links` so `vi->en`, `en->vi`, `replay-without-labels.ts`, and production all benefit identically.
3. **Secret isolation (`scripts/align-novel/worker.ts`):** Keep `VILAO_API_KEY` and `SUPABASE_SERVICE_ROLE_KEY` exclusively in Node/TS (`vilao-residual.ts`), never passed into Python `run.py` subprocesses. Never log API keys or raw `.env.local` values.
4. **Offline HF cache & ROCm env:** `HF_HOME=D:/codex/2026-10-22/p/work/novel-alignment-models`, `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL=1`, GPU venv `D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe`.
5. **Quota & benchmark discipline:** Run `vilao-residual.ts --dry-run` before any live ViLao call; verify SHA-256 disk cache hits on repeated runs; never overfit thresholds directly to `gold_r5` / `blind` strings (thresholds calibrated structurally by group score, margin, uncovered clauses, and inter-group gaps book-wide).
6. **Optional word model (`aneuraz/awesome-align-with-co`):** Do NOT swap out `bert-base-multilingual-cased` blindly (prior study showed `xlm-align` / `xlmr-large` regressed word F1 vs mBERT). Keep `mBERT` default; only benchmark `awesome-align-with-co` behind an isolated flag if needed.

## Review Focus

- **Invariants to verify in tests & gates:**
  1. `validateAlignmentArtifact()` passes cleanly on every generated chapter JSON across all 20 chapters (strict nesting in `clausePairs`, `<= 64 clausePairs/group`, `<= 512 phrasePairs/group`, spans within parent `group` and `parts`).
  2. Poetry scopes (`tracks`, `poems`, `poetryScopes`) and footnotes (`notePairs`) are never merged into or overwritten by Level 2 / Level 3 prose repairs.
  3. Monotonic ordering & length-ratio guards prevent stray cross-paragraph groups (`strayGroupIds()` returns empty set).
  4. Level 3 ViLao resolver rejects hallucinated/non-verbatim substrings, ambiguous multi-occurrence spans without local uniqueness, and negation/digit mismatches (`wrongOfAnswered == 0.0%`).
  5. Re-running `vilao-residual.ts` with unchanged artifacts makes **0 API requests** (digest cache hit).

## File Map

| File | Action | Responsibility |
| --- | --- | --- |
| `scripts/align-novel/models.json` | Modify | Pin cached `rerank` model (`BAAI/bge-reranker-v2-m3`, rev `953dc6f...`) |
| `scripts/align-novel/rerank_alignment.py` | Create | Level 2 GPU cross-encoder: batch FP16 scorer, inter-group orphan/boundary repair, uncovered clause reranker, unlinked phrase-window reranker |
| `scripts/align-novel/context_alignment.py` | Modify | Optional `rerank=None` hook in `align_contexts` calling L2-A gap/boundary repair + L2-B clause rerank + L2-C phrase rerank |
| `scripts/align-novel/run.py` | Modify | Add `--rerank {off,auto,on}` and `--fill-links` (re-align word `links` on repaired/added groups only) |
| `scripts/align-novel/vilao-residual.ts` | Create | Level 3 selective ViLao API resolver (extracts only post-L2 gaps, uncovered clauses, and unlinked phrase/idiom clauses; digest cache; strict JSON schema; substring-to-UTF-16 resolver) |
| `scripts/align-novel/test_rerank_alignment.py` | Create | Unit tests for L2-A, L2-B, L2-C logic and safety invariants |
| `tests/novel-vilao-residual.test.ts` | Create | Unit tests (mocked `fetch`) for ViLao prompt selection, caching, schema validation, UTF-16 offset resolution, negation/marker guards |
| `src/lib/novel-lookup.ts` | Conditionally Modify | Only if L2+L3 replay still shows consumer-side rejection (e.g., symmetric multi-clause `phrasePairs` precedence or clean adjacent-group sentence bridge) |

---

## Tasks

### Task 1: Pin `bge-reranker-v2-m3` & Build Cross-Encoder Batch Scorer (`models.json` + `rerank_alignment.py`)

**Files:**
- Modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/models.json`
- Create: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/rerank_alignment.py`
- Create: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/test_rerank_alignment.py`

- [ ] **Step 1: Write failing unit tests for batch scoring & cache resolution in `test_rerank_alignment.py`**

```python
import unittest
import numpy as np


class RerankScorerTests(unittest.TestCase):
    def test_score_pairs_empty_returns_empty_array(self):
        from rerank_alignment import make_rerank_fn

        called = []
        fn = make_rerank_fn(lambda qs, ds: called.append((qs, ds)) or np.array([]))
        self.assertEqual(len(fn([])), 0)
        self.assertEqual(called, [])

    def test_score_pairs_batches_and_preserves_order(self):
        from rerank_alignment import make_rerank_fn

        batches = []

        def fake_model(qs, ds):
            batches.append(len(qs))
            return np.array([float(len(q) + len(d)) for q, d in zip(qs, ds)], dtype=np.float32)

        fn = make_rerank_fn(fake_model, batch_size=2)
        pairs = [("a", "bb"), ("ccc", "d"), ("ee", "ffff"), ("g", "h"), ("ii", "jj")]
        out = fn(pairs)
        self.assertEqual(batches, [2, 2, 1])
        self.assertEqual(out.tolist(), [3.0, 4.0, 6.0, 2.0, 4.0])
```

- [ ] **Step 2: Run test to verify failure (`ImportError`)**

Run:
```powershell
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' -m unittest discover -s scripts/align-novel -p "test_rerank_alignment.py"
```
Expected: FAIL (`ModuleNotFoundError: No module named 'rerank_alignment'`).

- [ ] **Step 3: Update `scripts/align-novel/models.json` and create `scripts/align-novel/rerank_alignment.py` base scorer**

Add `"rerank"` key to `models.json`:
```json
{
  "sentence": {"id":"sentence-transformers/LaBSE","revision":"836121a0533e5664b21c7aacc5d22951f2b8b25b","license":"Apache-2.0","pooling":"cls-dense-tanh-normalize"},
  "word": {"id":"google-bert/bert-base-multilingual-cased","revision":"3f076fdb1ab68d5b2880cb87a0886f315b8146f8","license":"Apache-2.0"},
  "rerank": {"id":"BAAI/bge-reranker-v2-m3","revision":"953dc6f6f85a1b2dbfca4c34a2796e7dde08d41e","license":"MIT"}
}
```
Implement `make_rerank_fn(raw_batch_fn, batch_size=128)` and `load_reranker(spec, device, dtype, local_files_only=True)` in `rerank_alignment.py`:
- Uses `AutoTokenizer.from_pretrained(spec['id'], revision=spec['revision'], local_files_only=local_files_only)` and `AutoModelForSequenceClassification.from_pretrained(..., dtype=dtype, local_files_only=local_files_only).to(device).eval()` (with `torch.inference_mode()` + `torch.sigmoid(logits.view(-1))`).
- Warmup 1 dummy forward pass on CUDA before timing.
- Memoizes identical `(q, d)` pairs inside a single chapter call so duplicate candidates evaluate once.

- [ ] **Step 4: Run test to verify pass**

Run:
```powershell
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' -m unittest discover -s scripts/align-novel -p "test_rerank_alignment.py"
```
Expected: `OK (2 tests)`.

---

### Task 2: Level 2-A — Inter-Group Gap & Weak Fragment Repair (`rerank_alignment.py`)

Targets the **`42 outside(touch=0)`**, **`35 hangs_outside_group`**, and **`57 outside(touch=2..7)`** failure modes (`pool27f` + `evaluate.ts ch1 'Thiên hạ'` + `gold_r5 ch9/ch12/ch14`), executing **before** Stage-1 `align_words` so recovered groups automatically receive mBERT word links.

**Files:**
- Modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/rerank_alignment.py`
- Modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/test_rerank_alignment.py`

- [ ] **Step 1: Add failing tests for monotonic gap pairing & poetry/break protection**

In `test_rerank_alignment.py`, test `rerank_orphan_gaps(item, contexts, rerank_fn, units)`:
1. Given two confirmed ordered groups `(v0, e0)` and `(v2, e2)` with unaligned gap units `v1` and `e1` between them (same `story` section, no paragraph break separating an asymmetric split): when `rerank_fn` scores `(v1, e1) >= 0.72` and margin `>= 0.15` over swapping/joining neighbors, creates a new valid group covering `(v1, e1)`.
2. Given an orphan overlapping `item['structures']['en']['poems']`, leaves it untouched (`rerank_fn` never pairs poetry as prose).
3. Given an adjacent weak pair `(g1, g2)` with `score < 0.52` or `margin < 0.02` in the same paragraph where merging `(g1.vi + g2.vi, g1.en + g2.en)` scores `>= 0.72` and clears length ratio `[0.35, 3.0]`, repairs/merges them cleanly; otherwise keeps original groups unchanged.

- [ ] **Step 2: Run test to verify failure**

Run:
```powershell
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' -m unittest discover -s scripts/align-novel -p "test_rerank_alignment.py"
```
Expected: FAIL (`ImportError: cannot import name 'rerank_orphan_gaps'`).

- [ ] **Step 3: Implement `rerank_orphan_gaps` and `rerank_weak_clusters` in `rerank_alignment.py`**

Design rules (Ponytail minimal diff reusing `context_alignment.join_units`, `mask_references`, `overlap`, and `prose_alignment._gap_units`, `_group_units`):
- Iterate per `section` in `('story', 'critique')`: sort confirmed groups monotonically by `vi['start']` and `en['start']`.
- **Joint inter-group gaps (`outside(touch=0)`):** Inspect bounded gaps `(g_k, g_{k+1})` where both `vi` and `en` lie in order (`rank['en'][g_{k+1}] == rank['en'][g_k] + 1`) and contain `1..8` units (`_gap_units(..., allow_breaks=False)` or up to 1 paragraph break when lengths agree `[0.35, 3.0]`). Evaluate contiguous sub-window pairs `(vi[a:b], en[c:d])` (`<= 24` pairs per gap) via `rerank_fn`. Accept non-overlapping greedy-best pairs with `score >= 0.72` and competitor margin `>= 0.15`, appending valid prose groups (`margin = score - runner_up`).
- **One-sided edge gaps (`hangs_outside_group`):** When an unaligned gap (`1..3` units) sits strictly beside group `g` on side `left|right`, test whether moving those edge units into `g` raises `rerank_fn` score on `g` by `>= 0.08` (resulting score `>= 0.72`), AND test splitting against the neighbor group.
- **Weak adjacent clusters (`score < 0.52` or `margin < 0.02`):** Consider contiguous runs of `2..4` adjacent weak prose groups (`!tracks`); score merged `(vi, en)` and adjacent alternative cut points using `rerank_fn`, replacing only when merged/re-cut score `>= 0.72` and min part score gain `>= 0.12`.

- [ ] **Step 4: Run tests to verify pass**

Run:
```powershell
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' -m unittest discover -s scripts/align-novel -p "test_rerank_alignment.py"
```
Expected: PASS.

---

### Task 3: Level 2-B — Uncovered Clause-Pair Cross-Encoder Rerank (`rerank_clause_pairs`)

Directly targets the **`188` multi-unit prose groups book-wide** that currently leave `parts` without trusted `clausePairs` — solving **`83 crosses_or_outside_parts`** + **`34 inside(cp=True)`** + **`gold_r5 ch2 g=103 ('Tu Dat' 0.8975)`** + **`ch14 g=81 ('Best of all' 0.9976)`**.

**Files:**
- Modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/rerank_alignment.py`
- Modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/test_rerank_alignment.py`

- [ ] **Step 1: Add failing tests for nested residual clause recovery**

In `test_rerank_alignment.py`, test `add_reranked_clause_pairs(groups, rerank_fn, editions)`:
1. Inside a 6-part prose group where `LaBSE` paired `parts[0..1]` -> `en[0..1]` (`clausePairs` existing) and left an uncovered gap `vi[2..5]` (`4` clauses!) vs `en[2..4]` (`3` clauses), `rerank_fn` identifies `(vi[2..4], en[2..3])` (1:many beyond `LaBSE`'s `CLAUSE_WINDOW=3`) with `score >= 0.75, margin >= 0.12` and appends it without violating nesting invariants against existing `clausePairs`.
2. When `rerank_fn` produces a candidate whose margin over the best overlapping alternative is `< 0.12` (ambiguous split), abstains and emits nothing.
3. Groups with `len(clausePairs) >= 64` respect the `validateAlignmentArtifact` cap (`<= 64`).

- [ ] **Step 2: Run test to verify failure**

Run:
```powershell
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' -m unittest discover -s scripts/align-novel -p "test_rerank_alignment.py"
```
Expected: FAIL.

- [ ] **Step 3: Implement `add_reranked_clause_pairs` in `rerank_alignment.py`**

- Skip groups where all `parts['vi']` and `parts['en']` are already covered by trusted `clausePairs` (or `!g.get('parts')` with `1` unit each) -> runs ONLY on the ~`188` uncovered groups!
- Partition uncovered `parts` intervals strictly inside uncovered gaps `(vi_lo..vi_hi, en_lo..en_hi)` bounded by already-trusted `clausePairs` (preserving nesting invariant of `validateAlignmentArtifact`, `novel-lookup.ts` lines 99–103).
- Generate monotonic contiguous sub-spans `[a..b]` (`1 <= b-a <= 6`) on `vi` and `[c..d]` (`1 <= d-c <= 6`) on `en` inside each bounded gap (filtering absurd length ratios `< 0.3` or `> 3.5`).
- Score all candidate `(vi_span, en_span)` pairs in one chapter GPU batch via `rerank_fn`.
- Admit non-overlapping pairs greedily by highest score when:
  - `score >= 0.75`,
  - margin over best conflicting (overlapping either `vi` or `en` without strict nesting) candidate in that gap `>= 0.12`,
  - normalized score stays in `[0.50, 0.99]` so `trusted(ClausePair)` accepts cleanly.
  - Note: mark nothing conflicting; keep `len(g['clausePairs']) <= 64`.

- [ ] **Step 4: Run test to verify pass**

Run:
```powershell
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' -m unittest discover -s scripts/align-novel -p "test_rerank_alignment.py"
```
Expected: PASS.

---

### Task 4: Level 2-C — Targeted Unlinked Phrase-Window Rerank + `run.py` CLI (`--rerank`, `--fill-links`)

Directly targets unlinked multi-word phrases & compound spans (`evaluate.ts ch18 'nhà Hồ' -> 'Ho dynasty' = 0.998`, `ch1 'trí chứ không phải ở sức' = 0.9932`, `'nhân chứ không phải ở bạo' = 0.9380`) **without** brute-forcing every word of all 2,098 groups.

**Files:**
- Modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/rerank_alignment.py`
- Modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/context_alignment.py`
- Modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/run.py`
- Modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/test_rerank_alignment.py`

- [ ] **Step 1: Add failing tests for `add_reranked_phrase_pairs` & `run.py --fill-links` group selection**

In `test_rerank_alignment.py`:
1. Given a group with a fine trusted `clausePair` holding an unlinked multi-word content span (zero word `links` covering all content words of a 2..6 word window), `add_reranked_phrase_pairs` scores source phrase -> target `1..8`-word windows inside the same fine `clausePair` (bounded `<= 40` target words), accepts symmetric pairs (`score >= 0.90`, disjoint margin `>= 0.12`, respecting `(note)` marker / punctuation trimming matching `novel-lookup.ts`), and writes `phrasePairs` entries with `from: 'vi'` and `from: 'en'`.
2. Verify `--fill-links` helper skips groups that already have `links` or `tracks` (`poetry`) and only recomputes word links for prose groups where `links` is empty.

- [ ] **Step 2: Run test to verify failure**

Run:
```powershell
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' -m unittest discover -s scripts/align-novel -p "test_rerank_alignment.py"
```
Expected: FAIL.

- [ ] **Step 3: Implement `add_reranked_phrase_pairs`, wire `context_alignment.py` + `run.py` flags**

1. In `rerank_alignment.py`:
   - Identify candidate multi-word source spans (`2..6` words, `>= 2` content words or `>= 1` proper/dynasty noun with weak/partial word links `< 0.5`) inside finest trusted `clausePairs` (or single-unit prose groups `<= 45` target words) where existing `phrasePairs` (from LaBSE `>= 0.65`) did NOT already emit a match.
   - Generate candidate target windows `1..8` words within that enclosing finest `clausePair` (`_phrase_windows` boundaries: no sentence end / note marker / break crossing).
   - Batch-score on RX 9060 XT FP16 via `rerank_fn`, requiring `score >= 0.90` and best disjoint target window margin `>= 0.12` (map score to `[0.65, 0.99]` / keep exact calibrated sigmoid `>= 0.90` and disjoint `margin >= 0.12` so `novel-lookup.ts`'s `score >= .65 && margin >= .15` or calibrated threshold accepts cleanly — use explicit `margin >= 0.15` floor on `[0..1]` scaled margin so `phraseTarget` works with zero consumer fragility!). Cap `phrasePairs <= 512/group`.
2. In `context_alignment.py`:
   - Extend `align_contexts(item, encode, rerank=None)`: if `rerank is not None`, call `rerank_orphan_gaps` + `rerank_weak_clusters` before `align_words` runs; then after `add_clause_pairs`, call `add_reranked_clause_pairs`; after `add_phrase_pairs`, call `add_reranked_phrase_pairs`.
3. In `run.py`:
   - Add `--rerank` (`choices=['off', 'auto', 'on']`, default `'off'` for backwards compatibility; `'auto'` enables `bge-reranker-v2-m3` when cached model exists & device is `cuda`) and `--fill-links` (loads existing `chapter-N.json` artifacts in `--out` / `--fill-links` mode and runs `batch_token_vectors` + `add_phrase_pairs` ONLY on prose groups with `links == []`!).
   - Keep GPU peak VRAM under control by releasing `LaBSE` or loading `bge-reranker-v2-m3` cleanly sequentially (~`1.1 GB` VRAM, total < `2.5 GB` on `16 GB` RX 9060 XT).

- [ ] **Step 4: Run unit tests + smoke-benchmark Level 2 GPU on `chapter-1`, `chapter-2`, `chapter-14`, `chapter-18`**

Run:
```powershell
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' -m unittest discover -s scripts/align-novel -p "test_*.py"
```
Then run full 20-chapter Level 2 GPU pass (`--device cuda --dtype fp16 --rerank on`) into `D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-fp16` and measure baseline improvement BEFORE touching ViLao API:
```powershell
$env:HF_HOME='D:/codex/2026-10-22/p/work/novel-alignment-models'
$env:HF_HUB_OFFLINE='1'
$env:TRANSFORMERS_OFFLINE='1'
$env:TORCH_ROCM_AOTRITON_ENABLE_EXPERIMENTAL='1'
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' scripts/align-novel/run.py --cache D:/codex/2026-10-22/p/work/novel-alignment-models --input D:/codex/2026-10-22/p/work/novel-context-all-input --output D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-fp16 --device cuda --dtype fp16 --rerank on --threads 4
npx tsx scripts/align-novel/evaluate.ts D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-fp16 eval-l2.json
npx tsx scripts/align-novel/measure-sentences.ts D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-fp16 ms-l2-r5.json D:/codex/2026-10-22/p/work/pilot/gold3/gold_r5.json
npx tsx scripts/align-novel/replay-without-labels.ts D:/codex/2026-10-22/p/work/pilot/pool27f/cases.json D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-fp16 pool-l2.json
```
Expected: Total runtime ~3.5–5 min; clear reduction in `pool27f noHighlight`, `ch18 'nhà Hồ'`, `ch1 'trí...'`, `ch2 g=103`, `ch14 g=81`; exact residual queue shrinks dramatically for Level 3!

---

### Task 5: Level 3 — Selective ViLao API Residual Resolver (`scripts/align-novel/vilao-residual.ts`)

Solves the remaining semantic/literary alignment gaps that embeddings & cross-encoders cannot resolve (`ch14 'xắn áo mà lội'` <-> `'hitch up my robes and wade in'`, `ch1 'an empty, illusory title'` <-> `'một cái tước vị hão'`, `ch11` 17-part classical expansion, `ch20` Li He split, residual unlinked idioms in `pool27f`) for **~40–60 batched API calls across the entire book**.

**Files:**
- Create: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/scripts/align-novel/vilao-residual.ts`
- Create: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/tests/novel-vilao-residual.test.ts`

- [ ] **Step 1: Write failing Vitest suite `tests/novel-vilao-residual.test.ts` (mocked `fetch`, zero live API calls)**

Test cases to write first:
1. **Residual item extractor (`extractResidualTasks`):**
   - Ignores sound/covered prose groups (`score >= 0.55`, `margin >= 0.02`, all `parts` covered by trusted `clausePairs`, all clauses having content-word link/phrase coverage).
   - Selects ONLY:
     (a) `gap` tasks: unaligned inter-group prose stretches bounded by monotonic neighbors `before`/`after` (excluding `poems`, `poetryScopes`, `notes`),
     (b) `clause` tasks: multi-unit prose groups where `alignmentUnits(..., true)` / `parts` still lack trusted `clausePairs` coverage, or weak clusters (`score < 0.52 | margin < 0.02`),
     (c) `phrase` tasks: clauses with `>= 2` consecutive unlinked/low-score (`< 0.15`) content words not covered by any trusted `phrasePairs`.
2. **Digest cache hit:** Calling `resolveChapterResidual(artifact, opts)` twice with identical inputs executes `fetch` once (`cacheDir` hit returns cached pairs without hitting network).
3. **Deterministic UTF-16 resolver (`applyViLaoResult`):**
   - Resolves verbatim returned `viText` and `enText` substrings strictly within the task's `[scope.start, scope.end]` window to exact UTF-16 `TextSpan`s.
   - Rejects paraphrased/non-verbatim strings (`indexOf < 0`), rejects ambiguous substrings appearing `> 1` time in the scope, and rejects pairs dropping negations (`không/chưa/chẳng/not/never/no`) or numerals present on only one side.
   - Outputs valid `groups` / `clausePairs` (`score: 0.88, margin: 0.25`) / `phrasePairs` (`score: 0.90, margin: 0.25, from: 'vi' | 'en'`) passing `validateAlignmentArtifact()`.

- [ ] **Step 2: Run Vitest on new test to verify failure**

Run:
```powershell
npx vitest run tests/novel-vilao-residual.test.ts
```
Expected: FAIL (`Cannot find module '../scripts/align-novel/vilao-residual'`).

- [ ] **Step 3: Implement `scripts/align-novel/vilao-residual.ts`**

Reuse repo patterns (`@next/env`, `validateAlignmentArtifact`, `alignmentUnits`):
- Env config (never hardcoded key): reads `VILAO_API_KEY`, `VILAO_BASE_URL` (default `https://api.vilao.ai/v1`), `NOVEL_SEMANTIC_MODEL` (`chib/gemini-3.8-flash`), `NOVEL_SEMANTIC_MODEL_FALLBACK` (`acc/gemini-3.8-flash`), `NOVEL_SEMANTIC_REASONING_EFFORT` (`medium`).
- CLI flags: `--input DIR --output DIR [--cache DIR] [--chapters chapter-1,...] [--dry-run] [--concurrency 3] [--max-requests N]`.
  - `--dry-run` reports per-chapter counts of `(gaps, weakClusters, uncoveredClauses, unlinkedPhrases)` and total batched requests, then exits `0` without HTTP calls.
- Strict JSON Schema (`response_format: { type: 'json_schema', strict: true }`): each item returns `{ id, alignments: [{ viExact: string, enExact: string, kind: 'group' | 'clause' | 'phrase' }] }` with explicit instruction to quote **exact substrings** (preserving `(n)` note markers and punctuation/accents) from the scoped VI/EN passages.
- Batches ~10–12 residual tasks per chapter/call; retries transient 429/5xx with exponential backoff and model fallback; writes SHA-256 keyed cache JSON atomically.
- Applies validated spans into `groups` (assigning deterministic `id` like `'v3-0'`), `clausePairs` (preserving strict nesting invariant before appending!), and symmetric `phrasePairs` (`from: 'vi'` + `from: 'en'`), skipping anything failing `validateAlignmentArtifact()` per group with a clear warning rather than corrupting the chapter.

- [ ] **Step 4: Run Vitest unit tests + dry-run ViLao planner on `prod-l2-fp16`**

Run:
```powershell
npx vitest run tests/novel-vilao-residual.test.ts
npx tsx scripts/align-novel/vilao-residual.ts --input D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-fp16 --output D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 --dry-run
```
Expected: `tests/novel-vilao-residual.test.ts` PASS; `--dry-run` shows bounded residual queue (`~40–70` total batched API calls across 20 chapters).

- [ ] **Step 5: Execute live Level 3 ViLao pass (only after dry-run count check) + GPU `--fill-links`**

Run:
```powershell
npx tsx scripts/align-novel/vilao-residual.ts --input D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-fp16 --output D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-raw --cache D:/codex/2026-10-22/p/work/cache-vilao --concurrency 3
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' scripts/align-novel/run.py --cache D:/codex/2026-10-22/p/work/novel-alignment-models --input D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-raw --output D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 --device cuda --dtype fp16 --fill-links
```
Expected: New ViLao-rescued groups also receive mBERT word `links` + GPU phrase pairs in `< 5s`.

---

### Task 6: Conditional Minimal Consumer Check (`src/lib/novel-lookup.ts`)

Measure `prod-l2-l3-fp16` **before** editing runtime TypeScript (`Ponytail: the best code is the code never written`). Edit `src/lib/novel-lookup.ts` **only** if a structural lookup rule directly causes verified misses on valid aligned groups!

**Files:**
- Conditionally modify: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/src/lib/novel-lookup.ts`
- Conditionally update: `D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc/tests/novel-clause-lookup.test.ts`

- [ ] **Step 1: Measure `prod-l2-l3-fp16` on all benchmarks and inspect remaining misses**

Run:
```powershell
npx tsx scripts/align-novel/replay-without-labels.ts D:/codex/2026-10-22/p/work/pilot/pool27f/cases.json D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 pool-l2-l3.json
npx tsx scripts/align-novel/evaluate.ts D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 eval-l2-l3.json
npx tsx scripts/align-novel/measure-sentences.ts D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 ms-l2-l3-r5.json D:/codex/2026-10-22/p/work/pilot/gold3/gold_r5.json
npx tsx scripts/align-novel/chapter2-regressions.ts D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16
```
- If `pool27f noHighlight < 50`, `gold_r5 >= 98.2%`, `word >= 38/40`, `phrase >= 39/40`, `chapter2-regressions == 8/8`, and `wrong == 0.0%` ALREADY pass: **skip Steps 2–4 below** (zero runtime code churn!).
- Otherwise, inspect ONLY the exact failing cases to determine whether a residual failure is due to consumer logic (candidates already identified: `phraseTarget` edge/punctuation stripping inside a larger selection, `remainderTarget` requiring word link inside a semantic `clausePair`, or `absorbSentences` across two clean touching groups with `clausePairs` links).

- [ ] **Step 2 (Conditional): Write failing regression test in `tests/novel-clause-lookup.test.ts`**

Reproduce the exact remaining valid miss in a minimal synthetic fixture before editing `src/lib/novel-lookup.ts`.

- [ ] **Step 3 (Conditional): Apply smallest targeted guard fix in `src/lib/novel-lookup.ts`**

Ensure existing guards (`partialRule`, `wrong == 0%`, negation/numeral checks, poetry/notes scopes) remain strictly intact.

- [ ] **Step 4 (Conditional): Run `npm test` + `npm run typecheck` + `chapter2-regressions.ts`**

Run:
```powershell
npm run typecheck && npm test
```
Expected: All existing + new Vitest suites PASS with 0 errors.

---

### Task 7: Clean `blind.json` `ch1` Offset Audit + Label Sync + Full Verification Gate

**Files:**
- Optional work artifact (do not mutate repo tests): `D:/codex/2026-10-22/p/work/phrase-alignment-20261115/heldout/blind.ch1-fixed.json`

- [ ] **Step 1: Audit and generate verified `blind.ch1-fixed.json` without touching raw `blind.json`**

Explain clearly and verify mechanically why `blind.json` (`106` pairs, `22` in `ch1`) dropped `gold_r5 + blind` from `96.7%` to `91.0%`:
- Load original published pre-rewrite vs current `chapter-1.json` text, locate exact matching sentence boundaries for `ch1` pairs whose `[viStart, viEnd]` cut mid-word (`17/22`), emit `blind.ch1-fixed.json` in `work/phrase-alignment-20261115/heldout/` ONLY for verified exact sentence matches, leaving `gold_r5.json` untouched.
- If grafting/deploying with manual labels (`labels-ch*.txt`), run:
  ```powershell
  & 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' scripts/align-novel/relabel_after_graft.py D:/codex/2026-10-22/p/work/gpu-bench-out/final-fp16 D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 D:/codex/2026-10-22/p/work/gpu-bench-out/labels-fp16 D:/codex/2026-10-22/p/work/gpu-bench-out/labels-l2-l3 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20
  & 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' scripts/align-novel/map_labelled_pairs.py D:/codex/2026-10-22/p/work/gpu-bench-out/labels-l2-l3 D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 D:/codex/2026-10-22/p/work/gpu-bench-out/final-l2-l3-fp16 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20
  ```

- [ ] **Step 2: Run the complete final verification suite**

Run every check sequentially in clean environment after final code/artifact edit:
```powershell
npm run typecheck
npm test
& 'D:/codex/2026-10-22/p/work/novel-alignment-gpu/Scripts/python.exe' -m unittest discover -s scripts/align-novel -p "test_*.py"
npx tsx scripts/align-novel/chapter2-regressions.ts D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16
npx tsx scripts/align-novel/evaluate.ts D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 eval-final-check.json
npx tsx scripts/align-novel/replay-without-labels.ts D:/codex/2026-10-22/p/work/pilot/pool27f/cases.json D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 pool-final-check.json
npx tsx scripts/align-novel/measure-sentences.ts D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 ms-final-r5-check.json D:/codex/2026-10-22/p/work/pilot/gold3/gold_r5.json
npx tsx scripts/align-novel/measure-sentences.ts D:/codex/2026-10-22/p/work/gpu-bench-out/prod-l2-l3-fp16 ms-final-combined-check.json D:/codex/2026-10-22/p/work/pilot/gold3/gold_r5.json D:/codex/2026-10-22/p/work/phrase-alignment-20261115/heldout/blind.ch1-fixed.json
```

**Pass Criteria (ALL must hold before claiming completion):**
- [ ] `npm run typecheck`, `npm test`, and all Python `unittest` suites: `0` failures.
- [ ] `chapter2-regressions.ts`: `8/8`.
- [ ] `pool27f` `noHighlight`: **`< 50`** (`match + uncertain >= 4,212 / 4,261`).
- [ ] `evaluate.ts`: `word` **`>= 38/40`**, `phrase` **`>= 39/40`**, `sentence` **`== 40/40`**.
- [ ] `measure-sentences.ts` (`gold_r5.json`): `tolerantOfAll` **`>= 98.2%` (`>= 326/332`, target `98.2–98.8%+`)**, `wrongOfAnswered == 0.0%` (`0`).
- [ ] All 20 `chapter-*.json` files pass `validateAlignmentArtifact()` and stay under `16 MiB` total/per-artifact constraints (`strayGroupIds` empty).
