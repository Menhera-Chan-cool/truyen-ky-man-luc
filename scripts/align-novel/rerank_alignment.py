"""Level 2 cross-encoder reranking passes on GPU/CPU for residual alignment gaps, clauses, and phrases."""
import numpy as np


def make_rerank_fn(raw_batch_fn, batch_size=128):
    """Wrap a raw batched scorer into a memoized, order-preserving pair scorer."""
    memo = {}

    def score_pairs(pairs):
        if not pairs:
            return np.empty(0, dtype=np.float32)
        missing = list(dict.fromkeys(pair for pair in pairs if pair not in memo))
        if missing:
            # Length-sort batches so attention padding inside a chapter pass stays minimal.
            order = sorted(range(len(missing)), key=lambda i: len(missing[i][0]) + len(missing[i][1]))
            for at in range(0, len(order), batch_size):
                chunk = [missing[i] for i in order[at:at + batch_size]]
                scores = raw_batch_fn([q for q, _ in chunk], [d for _, d in chunk])
                if len(scores) != len(chunk):
                    raise ValueError(f"Rerank batch count mismatch: {len(scores)} != {len(chunk)}")
                for pair, value in zip(chunk, scores):
                    memo[pair] = float(value)
        return np.array([memo[pair] for pair in pairs], dtype=np.float32)

    return score_pairs


def load_reranker(spec, device="cpu", model_dtype=None, local_files_only=True, batch_size=128):
    """Load the pinned cross-encoder model once and return `(score_pairs, cleanup)`."""
    import gc
    import torch
    from transformers import AutoModelForSequenceClassification, AutoTokenizer

    dtype = model_dtype or (torch.float16 if device != "cpu" else torch.float32)
    tokenizer = AutoTokenizer.from_pretrained(
        spec["id"], revision=spec["revision"], local_files_only=local_files_only, trust_remote_code=False
    )
    model = AutoModelForSequenceClassification.from_pretrained(
        spec["id"], revision=spec["revision"], local_files_only=local_files_only,
        trust_remote_code=False, dtype=dtype, low_cpu_mem_usage=True
    ).eval().to(device)
    if device != "cpu":
        with torch.inference_mode():
            warm = tokenizer(["warmup"], ["warmup"], padding=True, truncation=True, max_length=64, return_tensors="pt").to(device)
            _ = model(**warm)
        torch.cuda.synchronize()

    def raw_batch(queries, docs):
        with torch.inference_mode():
            batch = tokenizer(
                queries, docs, padding=True, truncation=True, max_length=256, return_tensors="pt"
            )
            if device != "cpu":
                batch = {k: v.to(device, non_blocking=True) for k, v in batch.items()}
            logits = model(**batch).logits.view(-1)
            return torch.sigmoid(logits).float().cpu().numpy()

    def set_device(target_device):
        nonlocal device
        if target_device != device:
            model.to(target_device)
            device = target_device
            if target_device == "cpu":
                torch.cuda.empty_cache()

    def cleanup():
        nonlocal model, tokenizer
        del model, tokenizer
        gc.collect()
        if device != "cpu":
            torch.cuda.empty_cache()

    score_pairs = make_rerank_fn(raw_batch, batch_size=batch_size)
    score_pairs.set_device = set_device
    return score_pairs, cleanup


_MIN_RATIO, _MAX_RATIO = 0.35, 3.0
_GAP_FLOOR, _GAP_MARGIN = 0.72, 0.15
_EDGE_FLOOR, _EDGE_GAIN = 0.72, 0.08
_WEAK_SCORE, _WEAK_MARGIN = 0.50, 0.015
_CLUSTER_FLOOR, _CLUSTER_GAIN = 0.80, 0.08
_CLAUSE_FLOOR, _CLAUSE_MARGIN, _CLAUSE_RESIDUAL = 0.75, 0.12, 0.55
_PHRASE_FLOOR, _PHRASE_MARGIN = 0.88, 0.15
_PHRASE_STOP = {
    "en": set("a an the of to for from by with in on at as and or but is was were be been being am are it its his her their our your my i we you he she they them him us me this that these those than then so not no do does did has have had will would can could may might shall should must there here who whom whose which what when where while if how why all also only just very too more most some such any each both other up down out over off upon about after before through between under until once again".split()),
    "vi": set("của và hoặc nhưng các những thì mà là ở với bởi vì cho từ tại đã đang sẽ có không được một này đó ấy cũng rất lại đều chỉ nên bèn thế vậy nào gì như hay rồi đến khi trong để rằng cả vẫn cứ hãy chớ đừng chưa chẳng thôi vừa liền ra vào lên xuống về qua sang theo cùng nhau bằng do nếu dù tuy dẫu hơn nhất mỗi chứ phải".split()),
}


def _clean_text(text):
    from context_alignment import mask_references

    return " ".join(mask_references(text).split())


def _ok_ratio(a, b):
    return _MIN_RATIO <= len(a) / max(1, len(b)) <= _MAX_RATIO


def _group_bounds(group, side):
    parts = group[side + "Input"]["parts"]
    return {"start": parts[0]["start"], "end": parts[-1]["end"]}


def _protected_spans(item, contexts, section):
    from context_alignment import overlap

    structures = item.get("structures", {})
    out = {}
    for side in ("vi", "en"):
        st = structures.get(side, {})
        spans = [h["span"] for h in st.get("headings", [])]
        spans += list(st.get("originals", [])) + list(st.get("poems", [])) + list(st.get("notes", []))
        spans += [p[side] for p in item.get("poemPairs", [])]
        spans += [_group_bounds(g, side) for g in contexts if g.get("tracks") or g.get("section") != section]
        out[side] = spans
    return out, overlap


def _bridges_blocked(lo, hi, blocked_spans):
    return any(lo < s["end"] and s["start"] < hi for s in blocked_spans)


def _gap_units_clean(editions, units, side, a, b, claimed, protected, section, limit=10):
    from context_alignment import overlap
    from prose_alignment import _gap_units

    if b <= a:
        return []
    found = _gap_units(editions, units, side, a, b, limit, section=section, allow_breaks=True) or []
    return [u for u in found if not any(overlap(u, s) for s in claimed[side] + protected[side])]


def rerank_orphan_gaps(item, contexts, rerank_fn, units=None):
    """Use cross-encoder reranking to pair monotonic inter-group orphan gaps and adjacent edge orphans."""
    from context_alignment import _context_units, join_units
    from prose_alignment import _group_units

    editions = item["editions"]
    if units is None and "units" in item and "structures" in item:
        units = {l: _context_units(item, l) for l in ("vi", "en")}
    result = list(contexts)

    for section in ("story", "critique"):
        scoped = [g for g in result if g.get("section") == section and not g.get("tracks")]
        if len(scoped) < 2:
            continue
        protected, overlap = _protected_spans(item, result, section)
        order = {l: sorted(scoped, key=lambda g: g[l + "Input"]["parts"][0]["start"]) for l in ("vi", "en")}
        rank = {l: {id(g): i for i, g in enumerate(order[l])} for l in ("vi", "en")}
        claimed = {l: [_group_bounds(g, l) for g in scoped] for l in ("vi", "en")}

        # 1. Joint unaligned gaps lying strictly between consecutive monotonic groups
        joint_candidates = []
        pairs_to_score = []
        for g1, g2 in zip(order["vi"], order["vi"][1:]):
            if rank["en"][id(g2)] != rank["en"][id(g1)] + 1:
                continue
            vf = _gap_units_clean(editions, units, "vi", _group_bounds(g1, "vi")["end"], _group_bounds(g2, "vi")["start"], claimed, protected, section)
            ef = _gap_units_clean(editions, units, "en", _group_bounds(g1, "en")["end"], _group_bounds(g2, "en")["start"], claimed, protected, section)
            if not vf or not ef:
                continue
            v_wins = [
                (a, b, _clean_text(" ".join(u["text"] for u in vf[a:b])))
                for a in range(len(vf))
                for b in range(a + 1, min(len(vf) + 1, a + 6))
                if not _bridges_blocked(vf[a]["start"], vf[b - 1]["end"], protected["vi"] + claimed["vi"])
            ]
            e_wins = [
                (c, d, _clean_text(" ".join(u["text"] for u in ef[c:d])))
                for c in range(len(ef))
                for d in range(c + 1, min(len(ef) + 1, c + 6))
                if not _bridges_blocked(ef[c]["start"], ef[d - 1]["end"], protected["en"] + claimed["en"])
            ]
            win_pairs = []
            for a, b, vt in v_wins:
                for c, d, et in e_wins:
                    if vt and et and _ok_ratio(vt, et):
                        win_pairs.append((a, b, c, d, vt, et))
                        pairs_to_score.append((vt, et))
            if win_pairs:
                joint_candidates.append((g1, g2, vf, ef, win_pairs))

        # 2. Single-side edge orphans directly beside one group (same paragraph)
        edge_candidates = []
        for side in ("vi", "en"):
            other = "en" if side == "vi" else "vi"
            breaks = editions[side].get("breaks", [])
            for k, g in enumerate(order[side]):
                first, last = _group_bounds(g, side)["start"], _group_bounds(g, side)["end"]
                before = _group_bounds(order[side][k - 1], side)["end"] if k else 0
                after = _group_bounds(order[side][k + 1], side)["start"] if k + 1 < len(order[side]) else len(editions[side]["text"].encode("utf-16-le")) // 2
                left_lo = max((br for br in breaks if before < br < first), default=before)
                right_hi = min((br for br in breaks if last < br < after), default=after)
                cur_mine = _group_units(g[side + "Input"])
                cur_other = _group_units(g[other + "Input"])
                if not cur_mine or not cur_other:
                    continue
                base_other = _clean_text(" ".join(u["text"] for u in cur_other))
                base_mine = _clean_text(" ".join(u["text"] for u in cur_mine))
                for edge_side, (a, b) in (("left", (left_lo, first)), ("right", (last, right_hi))):
                    gap = _gap_units_clean(editions, units, side, a, b, claimed, protected, section, limit=3)
                    if not gap:
                        continue
                    bridge_lo, bridge_hi = (gap[0]["start"], first) if edge_side == "left" else (last, gap[-1]["end"])
                    if _bridges_blocked(bridge_lo, bridge_hi, protected[side] + claimed[side]):
                        continue
                    ext_mine = _clean_text(" ".join(u["text"] for u in (gap + cur_mine if edge_side == "left" else cur_mine + gap)))
                    if not _ok_ratio(ext_mine, base_other):
                        continue
                    p_base = (base_mine, base_other) if side == "vi" else (base_other, base_mine)
                    p_ext = (ext_mine, base_other) if side == "vi" else (base_other, ext_mine)
                    pairs_to_score.extend([p_base, p_ext])
                    edge_candidates.append((g, side, edge_side, gap, cur_mine, p_base, p_ext))

        if not pairs_to_score:
            continue
        scored_values = rerank_fn(pairs_to_score)
        score_map = dict(zip(pairs_to_score, (float(x) for x in scored_values)))

        # Admit non-overlapping joint orphan groups
        added = []
        used_spans = {"vi": [], "en": []}
        for g1, g2, vf, ef, win_pairs in joint_candidates:
            ranked = sorted(
                ((score_map[(vt, et)], a, b, c, d, vt, et) for a, b, c, d, vt, et in win_pairs),
                key=lambda x: -x[0],
            )
            chosen = []
            for sc, a, b, c, d, vt, et in ranked:
                if sc < _GAP_FLOOR:
                    break
                rival = max(
                    (
                        score_map[(ovt, oet)]
                        for _, oa, ob, oc, od, ovt, oet in ranked
                        if not (a <= oa and ob <= b and c <= oc and od <= d)
                        and ((oa < b and a < ob and not (oc < d and c < od)) or (oc < d and c < od and not (oa < b and a < ob)))
                    ),
                    default=0.0,
                )
                margin = sc - rival
                if margin < _GAP_MARGIN:
                    continue
                vspan = {"start": vf[a]["start"], "end": vf[b - 1]["end"]}
                espan = {"start": ef[c]["start"], "end": ef[d - 1]["end"]}
                if any(overlap(vspan, s) for s in used_spans["vi"] + claimed["vi"] + chosen_vi(chosen)) or any(
                    overlap(espan, s) for s in used_spans["en"] + claimed["en"] + chosen_en(chosen)
                ):
                    continue
                chosen.append((vf[a:b], ef[c:d], sc, margin, vspan, espan))
            for vs, es, sc, margin, vspan, espan in chosen:
                used_spans["vi"].append(vspan)
                used_spans["en"].append(espan)
                claimed["vi"].append(vspan)
                claimed["en"].append(espan)
                added.append({
                    "section": section,
                    "score": round(max(0.50, min(0.99, sc)), 5),
                    "margin": round(margin, 5),
                    "primary": {"vi": True, "en": True},
                    "viInput": join_units(vs),
                    "enInput": join_units(es),
                })

        # Admit single-side edge extensions where unclaimed by joint recovery
        replaced = {}
        edge_wins = []
        for g, side, edge_side, gap, cur_mine, p_base, p_ext in edge_candidates:
            s_base, s_ext = score_map[p_base], score_map[p_ext]
            gain = s_ext - s_base
            if s_ext >= _EDGE_FLOOR and gain >= _EDGE_GAIN:
                edge_wins.append((gain, id(g), side, edge_side, gap, s_ext))
        for _, gid, side, edge_side, gap, s_ext in sorted(edge_wins, key=lambda x: -x[0]):
            gspan = {"start": gap[0]["start"], "end": gap[-1]["end"]}
            if any(overlap(gspan, s) for s in used_spans[side]):
                continue
            cur = replaced.get(gid, next(x for x in result if id(x) == gid))
            cur_units = _group_units(cur[side + "Input"])
            if not cur_units:
                continue
            merged_units = (gap + cur_units) if edge_side == "left" else (cur_units + gap)
            used_spans[side].append(gspan)
            replaced[gid] = {
                **cur,
                side + "Input": join_units(merged_units),
                "score": round(max(float(cur["score"]), min(0.99, s_ext)), 5),
            }

        result = [replaced.get(id(g), g) for g in result] + added

    return result


def chosen_vi(chosen):
    return [x[4] for x in chosen]


def chosen_en(chosen):
    return [x[5] for x in chosen]


def rerank_weak_clusters(item, contexts, rerank_fn):
    """Merge contiguous runs of 2-4 monotonic weak/low-margin prose groups when the merged pair scores much higher."""
    from context_alignment import join_units
    from prose_alignment import _group_units

    editions = item["editions"]
    result = list(contexts)
    for section in ("story", "critique"):
        scoped = [g for g in result if g.get("section") == section and not g.get("tracks")]
        if len(scoped) < 2:
            continue
        protected, _ = _protected_spans(item, result, section)
        vi_ord = sorted(scoped, key=lambda g: g["viInput"]["parts"][0]["start"])
        en_ord = sorted(scoped, key=lambda g: g["enInput"]["parts"][0]["start"])
        en_rank = {id(g): i for i, g in enumerate(en_ord)}

        jobs = []
        pairs = []
        for i in range(len(vi_ord)):
            if not (vi_ord[i].get("score", 1.0) < _WEAK_SCORE or vi_ord[i].get("margin", 1.0) < _WEAK_MARGIN):
                continue
            for span_len in range(2, min(5, len(vi_ord) - i + 1)):
                run = vi_ord[i:i + span_len]
                # Never swallow healthy standalone groups or groups with existing clausePairs
                if any((g.get("score", 1.0) >= _WEAK_SCORE and g.get("margin", 1.0) >= _WEAK_MARGIN) or g.get("clausePairs") for g in run):
                    continue
                # Require consecutive monotonic EN positions
                ranks = [en_rank[id(g)] for g in run]
                if ranks != list(range(ranks[0], ranks[0] + span_len)):
                    continue
                # Avoid holes or overlaps between parts of merged groups
                if any(
                    _group_bounds(ga, s)["end"] > _group_bounds(gb, s)["start"]
                    or (_group_bounds(gb, s)["start"] - _group_bounds(ga, s)["end"] > 3 and any(c.isalnum() for c in _clean_text(editions[s]["text"][_group_bounds(ga, s)["end"]:_group_bounds(gb, s)["start"]])))
                    for ga, gb in zip(run, run[1:])
                    for s in ("vi", "en")
                ):
                    continue
                # Avoid crossing paragraph breaks on only one side
                vi_lo, vi_hi = _group_bounds(run[0], "vi")["start"], _group_bounds(run[-1], "vi")["end"]
                en_lo, en_hi = _group_bounds(run[0], "en")["start"], _group_bounds(run[-1], "en")["end"]
                vb = any(vi_lo < br < vi_hi for br in editions["vi"].get("breaks", []))
                eb = any(en_lo < br < en_hi for br in editions["en"].get("breaks", []))
                if vb != eb or _bridges_blocked(vi_lo, vi_hi, protected["vi"]) or _bridges_blocked(en_lo, en_hi, protected["en"]):
                    continue
                v_units = []
                e_units = []
                bad = False
                ind_pairs = []
                for g in run:
                    vu, eu = _group_units(g["viInput"]), _group_units(g["enInput"])
                    if not vu or not eu:
                        bad = True
                        break
                    v_units.extend(vu)
                    e_units.extend(eu)
                    ind_pairs.append((_clean_text(" ".join(u["text"] for u in vu)), _clean_text(" ".join(u["text"] for u in eu))))
                if bad:
                    continue
                mv = _clean_text(" ".join(u["text"] for u in v_units))
                me = _clean_text(" ".join(u["text"] for u in e_units))
                if not _ok_ratio(mv, me):
                    continue
                merged_pair = (mv, me)
                pairs.append(merged_pair)
                pairs.extend(ind_pairs)
                jobs.append((run, v_units, e_units, merged_pair, ind_pairs))

        if not jobs:
            continue
        score_map = dict(zip(pairs, (float(x) for x in rerank_fn(pairs))))
        picks = []
        for run, v_units, e_units, merged_pair, ind_pairs in jobs:
            ms = score_map[merged_pair]
            inds = [score_map[p] for p in ind_pairs]
            gain = ms - max(inds)
            if ms >= _CLUSTER_FLOOR and gain >= _CLUSTER_GAIN and max(inds) < 0.72:
                picks.append((gain + ms, len(run), run, v_units, e_units, ms))

        removed = set()
        merged_groups = []
        for _, _, run, v_units, e_units, ms in sorted(picks, key=lambda x: (-x[0], -x[1])):
            ids = {id(g) for g in run}
            if ids & removed:
                continue
            removed |= ids
            merged_groups.append({
                "section": section,
                "score": round(min(0.99, ms), 5),
                "margin": round(max(0.05, min(g.get("margin", 0.05) for g in run) + 0.10), 5),
                "primary": {"vi": True, "en": True},
                "viInput": join_units(v_units),
                "enInput": join_units(e_units),
            })

        if merged_groups:
            result = [g for g in result if id(g) not in removed] + merged_groups

    return result


def _is_trusted_cp(p):
    return (p["score"] >= 0.5 or (p.get("residual") is True and p["score"] >= 0.4)) and p["margin"] >= 0.03


def _cp_index_range(cp, units):
    out = {}
    for side in ("vi", "en"):
        s0, e0 = cp[side][0]["start"], cp[side][-1]["end"]
        idxs = [i for i, u in enumerate(units[side]) if u["part"]["start"] >= s0 and u["part"]["end"] <= e0]
        if not idxs:
            return None
        out[side] = (idxs[0], idxs[-1] + 1)
    return out


def _uncovered_gaps_in_box(box, child_ranges, allow_whole):
    v0, v1, e0, e1 = box
    if not child_ranges:
        return [(v0, v1, e0, e1, allow_whole)]
    # Keep outermost disjoint child pairs inside box in monotonic VI order
    sorted_children = sorted(child_ranges, key=lambda r: (r["vi"][0], -r["vi"][1]))
    outer = []
    for r in sorted_children:
        if outer and outer[-1]["vi"][0] <= r["vi"][0] and r["vi"][1] <= outer[-1]["vi"][1]:
            continue
        if outer and (r["vi"][0] < outer[-1]["vi"][1] or r["en"][0] < outer[-1]["en"][1]):
            continue
        outer.append(r)
    gaps = []
    cur_v, cur_e = v0, e0
    for r in outer:
        rv0, rv1 = r["vi"]
        re0, re1 = r["en"]
        if rv0 > cur_v and re0 > cur_e:
            gaps.append((cur_v, rv0, cur_e, re0, True))
        cur_v, cur_e = max(cur_v, rv1), max(cur_e, re1)
        if rv1 - rv0 > 1 or re1 - re0 > 1:
            nested = [c for c in sorted_children if c is not r and rv0 <= c["vi"][0] and c["vi"][1] <= rv1 and re0 <= c["en"][0] and c["en"][1] <= re1]
            if nested:
                gaps.extend(_uncovered_gaps_in_box((rv0, rv1, re0, re1), nested, False))
    if v1 > cur_v and e1 > cur_e:
        gaps.append((cur_v, v1, cur_e, e1, True))
    return gaps


def add_reranked_clause_pairs(groups, rerank_fn, editions=None):
    """Fill missing symmetric/asymmetric clausePairs inside multi-unit prose groups using the cross-encoder."""
    from prose_alignment import CLAUSE_PAIRS, _admit, _clause_units

    jobs = []
    all_pairs = []
    for g in groups:
        if g.get("section") not in ("story", "critique") or g.get("tracks") or g.get("kind") == "lexical":
            continue
        existing = g.get("clausePairs") or []
        if len(existing) >= CLAUSE_PAIRS:
            continue
        units = {l: _clause_units(g[l + "Input"], l, editions) for l in ("vi", "en")}
        if not units["vi"] or not units["en"] or (len(units["vi"]) == 1 and len(units["en"]) == 1):
            continue
        trusted = [_cp_index_range(p, units) for p in existing if _is_trusted_cp(p)]
        trusted = [r for r in trusted if r is not None]
        nv, ne = len(units["vi"]), len(units["en"])
        gaps = _uncovered_gaps_in_box((0, nv, 0, ne), trusted, allow_whole=bool(trusted))
        for v0, v1, e0, e1, allow_whole in gaps:
            cands = []
            for a in range(v0, v1):
                for b in range(a + 1, min(v1 + 1, a + 7)):
                    vt = _clean_text(" ".join(u["text"] for u in units["vi"][a:b]))
                    if not vt:
                        continue
                    for c in range(e0, e1):
                        for d in range(c + 1, min(e1 + 1, c + 7)):
                            if not allow_whole and (b - a == v1 - v0 and d - c == e1 - e0):
                                continue
                            et = _clean_text(" ".join(u["text"] for u in units["en"][c:d]))
                            if et and _ok_ratio(vt, et):
                                pair = (vt, et)
                                cands.append((a, b, c, d, pair))
                                all_pairs.append(pair)
            if cands:
                jobs.append((g, units, (v0, v1, e0, e1), cands))

    if not jobs:
        return
    score_map = dict(zip(all_pairs, (float(x) for x in rerank_fn(all_pairs))))

    for g, units, (v0, v1, e0, e1), cands in jobs:
        g.setdefault("clausePairs", [])
        if len(g["clausePairs"]) >= CLAUSE_PAIRS:
            continue
        ranked = sorted(((score_map[pair], a, b, c, d) for a, b, c, d, pair in cands), key=lambda x: (-x[0], -(x[2] - x[1] + x[4] - x[3])))
        admitted = []

        def conflicts(a, b, c, d, oa, ob, oc, od):
            v_ov = a < ob and oa < b
            e_ov = c < od and oc < d
            if v_ov and e_ov:
                inside = oa <= a and b <= ob and oc <= c and d <= od and (a, b, c, d) != (oa, ob, oc, od)
                outside = a <= oa and ob <= b and c <= oc and od <= d and (a, b, c, d) != (oa, ob, oc, od)
                return not (inside or outside)
            if v_ov or e_ov:
                return True
            # Require monotonic order between disjoint siblings inside the same gap
            return (a < oa and d > oc) or (oa < a and od > c)

        for sc, a, b, c, d in ranked:
            if sc < _CLAUSE_FLOOR:
                break
            if any(conflicts(a, b, c, d, oa, ob, oc, od) for oa, ob, oc, od in admitted):
                continue
            # Best alternative overlapping either side of (a..b, c..d) without containment
            rival = max(
                (
                    osc
                    for osc, oa, ob, oc, od in ranked
                    if (oa, ob, oc, od) != (a, b, c, d)
                    and ((a < ob and oa < b) or (c < od and oc < d))
                    and not (oa <= a and b <= ob and oc <= c and d <= od)
                    and not any(conflicts(oa, ob, oc, od, xa, xb, xc, xd) for xa, xb, xc, xd in admitted)
                ),
                default=0.0,
            )
            margin = sc - rival
            if margin < _CLAUSE_MARGIN:
                continue
            if _admit(g, units, {"vi": (a, b), "en": (c, d)}, round(min(0.99, sc), 5), round(margin, 5)):
                admitted.append((a, b, c, d))

        # Residual elimination fill when anchors leave a bounded 1..6 unit gap with clean margin
        if admitted:
            anchors = sorted(admitted, key=lambda x: x[0])
            cuts = [(v0, e0)] + [(b, d) for _, b, _, d in anchors]
            ends = [(a, c) for a, _, c, _ in anchors] + [(v1, e1)]
            cand_by_box = {(a, b, c, d): sc for sc, a, b, c, d in ranked}
            for (va, ea), (vb, eb) in zip(cuts, ends):
                if vb <= va or eb <= ea or vb - va > 6 or eb - ea > 6 or (vb - va == v1 - v0 and eb - ea == e1 - e0):
                    continue
                sc = cand_by_box.get((va, vb, ea, eb), 0.0)
                if sc < _CLAUSE_RESIDUAL:
                    continue
                rival = max(
                    (osc for osc, oa, ob, oc, od in ranked if (oa, ob, oc, od) != (va, vb, ea, eb) and va <= oa and ob <= vb and ea <= oc and od <= eb),
                    default=0.0,
                )
                margin = sc - rival
                if margin >= 0.08:
                    _admit(g, units, {"vi": (va, vb), "en": (ea, eb)}, round(min(0.99, sc), 5), round(margin, 5), residual=True)


def _finest_phrase_scopes(g):
    from prose_alignment import _finest_pairs

    if "vi" in g and "en" in g and "viInput" not in g:
        # Built artifact group schema
        pairs = g.get("clausePairs")
        if not pairs:
            return [{"vi": g["vi"], "en": g["en"]}] if g.get("section") in ("story", "critique") and "tracks" not in g and g.get("score", 0) >= 0.5 else []
        bounds = [{l: {"start": p[l][0]["start"], "end": p[l][-1]["end"]} for l in ("vi", "en")} for p in pairs if _is_trusted_cp(p)]
        def inside(a, b):
            return all(b[l]["start"] <= a[l]["start"] and a[l]["end"] <= b[l]["end"] for l in ("vi", "en")) and a != b
        return [b for b in bounds if not any(inside(c, b) for c in bounds)]
    return _finest_pairs(g)


def _win_tokens(ed_bytes, s0, e0, side):
    import re
    from context_alignment import u16

    raw = ed_bytes[s0 * 2:e0 * 2].decode("utf-16-le")
    out = []
    for m in re.finditer(r"[^\s.,;:!?\"'“”‘’()\[\]…]+", raw):
        cw = m.group().casefold()
        is_c = bool(cw and cw not in _PHRASE_STOP[side] and not cw.isdigit())
        out.append((s0 + u16(raw[:m.start()]), s0 + u16(raw[:m.end()]), is_c, m.group()))
    return out


def _unlinked_tokens(ed_bytes, scope_span, links, side, other_bytes, other_side):
    good_links = []
    for lk in links:
        if lk.get("score", 0) < 0.15:
            continue
        oa, ob = lk[other_side]
        if oa < 0 or ob <= oa:
            continue
        otok = other_bytes[oa * 2:ob * 2].decode("utf-16-le", errors="ignore").strip(".,;:!?\"'“”‘’() ").casefold()
        if otok and otok not in _PHRASE_STOP[other_side] and not otok.isdigit():
            good_links.append(lk[side])
    toks = _win_tokens(ed_bytes, scope_span["start"], scope_span["end"], side)
    flags = []
    for a, b, is_c, txt in toks:
        if not is_c:
            flags.append((a, b, False, False, txt))
            continue
        cov = sum(max(0, min(b, lb) - max(a, la)) for la, lb in good_links)
        flags.append((a, b, True, cov < 1, txt))
    return flags


def _has_pair_seed(flags):
    ct = [x for x in flags if x[2]]
    if sum(1 for x in ct if x[3]) >= 2:
        return True
    return any(
        flags[i][3]
        and ((i > 0 and flags[i - 1][4][:1].isupper()) or (i + 1 < len(flags) and flags[i + 1][4][:1].isupper()))
        for i in range(len(flags))
    )


def add_reranked_phrase_pairs(groups, rerank_fn, editions, max_source_windows=8):
    """Score unresolved multi-word windows inside finest trusted clauses with the cross-encoder and emit symmetric phrasePairs."""
    from context_alignment import mask_references
    from prose_alignment import PHRASE_PER_GROUP, _phrase_windows

    prepared = {}
    for l in ("vi", "en"):
        e = editions[l]
        prepared[l] = {"words": sorted(e["words"], key=lambda w: w["start"]), "_bytes": e["text"].encode("utf-16-le")}
        prepared[l]["_starts"] = [w["start"] for w in prepared[l]["words"]]

    jobs = []
    all_pairs = []
    for g in groups:
        if g.get("kind") == "lexical" or "tracks" in g or g.get("section") not in ("story", "critique"):
            continue
        links = g.get("links") or []
        existing = {
            (p["from"], p[p["from"]]["start"], p[p["from"]]["end"])
            for p in (g.get("phrasePairs") or [])
            if p.get("score", 0) >= 0.65 and p.get("margin", 0) >= 0.15
        }
        for scope in _finest_phrase_scopes(g):
            vf = _unlinked_tokens(prepared["vi"]["_bytes"], scope["vi"], links, "vi", prepared["en"]["_bytes"], "en")
            ef = _unlinked_tokens(prepared["en"]["_bytes"], scope["en"], links, "en", prepared["vi"]["_bytes"], "vi")
            vu = [(x[0], x[1]) for x in vf if x[3]]
            eu = [(x[0], x[1]) for x in ef if x[3]]
            if not vu or not eu or not (_has_pair_seed(vf) and _has_pair_seed(ef)):
                continue
            win = {l: _phrase_windows(prepared[l], scope[l], l) for l in ("vi", "en")}
            if not win["vi"] or not win["en"]:
                continue
            for l in ("vi", "en"):
                for w in win[l]:
                    w["text"] = " ".join(mask_references(w["text"]).split())
            covered_side = {l: {(s, e) for frm, s, e in existing if frm == l} for l in ("vi", "en")}
            unlinked_ranges = {"vi": vu, "en": eu}
            side_wins = {}
            for l, flags in (("vi", vf), ("en", ef)):
                by_s = {x[0]: x for x in flags}
                by_e = {x[1]: x for x in flags}
                scored_w = []
                for w in win[l]:
                    if (w["start"], w["end"]) in covered_side[l]:
                        continue
                    w_flags = [x for x in flags if w["start"] <= x[0] and x[1] <= w["end"]]
                    ntok = len(w_flags)
                    if ntok > 8 or ntok < 2:
                        continue
                    tu = sum(1 for ua, ub in unlinked_ranges[l] if ua < w["end"] and ub > w["start"])
                    if tu == 0:
                        continue
                    st_t, en_t = by_s.get(w["start"]), by_e.get(w["end"])
                    if not (st_t and en_t and st_t[2] and en_t[2]):
                        continue
                    ctok = sum(1 for x in w_flags if x[2])
                    if (
                        tu >= 2
                        or (ctok == 2 and (st_t[3] or en_t[3]))
                        or (ntok <= 3 and (st_t[3] or en_t[3]) and (st_t[4][:1].isupper() or en_t[4][:1].isupper()))
                    ):
                        scored_w.append(((tu, 1 if (st_t[3] and en_t[3]) else 0, -ntok), w))
                scored_w.sort(key=lambda item: item[0], reverse=True)
                chosen = []
                for _, w in scored_w:
                    if len(chosen) >= max_source_windows:
                        break
                    if any(abs(w["first"] - c["first"]) <= 1 and abs(w["last"] - c["last"]) <= 1 for c in chosen):
                        continue
                    chosen.append(w)
                side_wins[l] = chosen
            if not side_wins["vi"] or not side_wins["en"]:
                continue
            pair_list = []
            for side in ("vi", "en"):
                other = "en" if side == "vi" else "vi"
                for sw in side_wins[side]:
                    s_words = len(sw["text"].split())
                    for tw in side_wins[other]:
                        t_words = len(tw["text"].split())
                        if t_words > max(4, s_words * 2 + 2) or not _ok_ratio(sw["text"], tw["text"]):
                            continue
                        pair_list.append((side, sw, tw, (sw["text"], tw["text"])))
                        all_pairs.append((sw["text"], tw["text"]))
            if pair_list:
                jobs.append((g, win, side_wins, pair_list))

    if not jobs:
        return
    score_map = dict(zip(all_pairs, (float(x) for x in rerank_fn(all_pairs))))

    def overlaps_idx(a, b):
        return a["first"] <= b["last"] and b["first"] <= a["last"]

    def edge_stop_penalty(src_txt, tgt_txt, tgt_side):
        sws = src_txt.split()
        tws = tgt_txt.split()
        if not sws or not tws:
            return 0.0
        extra = 0
        if tws[0].casefold() in _PHRASE_STOP[tgt_side] and sws[0].casefold() not in _PHRASE_STOP["en" if tgt_side == "vi" else "vi"]:
            extra += 1
        if len(tws) > 1 and tws[-1].casefold() in _PHRASE_STOP[tgt_side] and sws[-1].casefold() not in _PHRASE_STOP["en" if tgt_side == "vi" else "vi"]:
            extra += 1
        return 0.005 * extra

    for g, win, src_cands, pair_list in jobs:
        found = []
        by_src = {}
        for side, sw, tw, pair in pair_list:
            other = "en" if side == "vi" else "vi"
            sc = score_map[pair]
            adj = sc - edge_stop_penalty(sw["text"], tw["text"], other)
            by_src.setdefault((side, sw["first"], sw["last"]), []).append((adj, sc, sw, tw))
        for (side, _, _), options in by_src.items():
            other = "en" if side == "vi" else "vi"
            options.sort(key=lambda x: -x[0])
            best_adj, best_sc, sw, tw = options[0]
            if best_sc < _PHRASE_FLOOR:
                continue
            disjoint = max((sc for _, sc, _, otw in options[1:] if not overlaps_idx(tw, otw)), default=0.0)
            margin = best_sc - disjoint
            if margin < _PHRASE_MARGIN:
                continue
            entry = {
                side: {"start": sw["start"], "end": sw["end"]},
                other: {"start": tw["start"], "end": tw["end"]},
                "score": round(min(0.99, best_sc), 5),
                "margin": round(margin, 5),
                "from": side,
            }
            found.append(entry)
        if found:
            merged = sorted((g.get("phrasePairs") or []) + found, key=lambda f: -f["score"])
            g["phrasePairs"] = merged[:PHRASE_PER_GROUP]



