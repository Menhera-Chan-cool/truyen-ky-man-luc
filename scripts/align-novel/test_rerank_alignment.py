import unittest
import numpy as np


class RerankScorerTests(unittest.TestCase):
    def test_score_pairs_empty_returns_empty_array(self):
        from rerank_alignment import make_rerank_fn

        called = []
        fn = make_rerank_fn(lambda qs, ds: called.append((qs, ds)) or np.array([], dtype=np.float32))
        out = fn([])
        self.assertEqual(len(out), 0)
        self.assertEqual(called, [])

    def test_score_pairs_batches_dedupes_and_preserves_order(self):
        from rerank_alignment import make_rerank_fn

        batches = []

        def fake_model(qs, ds):
            batches.append(len(qs))
            return np.array([float(len(q) + len(d)) / 10.0 for q, d in zip(qs, ds)], dtype=np.float32)

        fn = make_rerank_fn(fake_model, batch_size=2)
        pairs = [("a", "bb"), ("ccc", "d"), ("a", "bb"), ("ee", "ffff"), ("g", "h"), ("ii", "jj")]
        out = fn(pairs)
        self.assertEqual(batches, [2, 2, 1])
        self.assertEqual([round(float(x), 4) for x in out], [0.3, 0.4, 0.3, 0.6, 0.2, 0.4])
        # Second call hits internal memo without invoking model again
        out2 = fn([("ccc", "d"), ("ee", "ffff")])
        self.assertEqual(batches, [2, 2, 1])
        self.assertEqual([round(float(x), 4) for x in out2], [0.4, 0.6])


def _unit(text, start, section="story"):
    size = len(text.encode("utf-16-le")) // 2
    return {
        "text": text,
        "start": start,
        "end": start + size,
        "starts": list(range(start, start + size)),
        "ends": list(range(start + 1, start + size + 1)),
        "section": section,
    }


class GapAndWeakClusterRerankTests(unittest.TestCase):
    def test_rerank_orphan_gaps_recovers_monotonic_gap_without_touching_poems(self):
        from context_alignment import join_units
        from rerank_alignment import rerank_orphan_gaps

        vi = "Đầu đoạn. Thiên hạ theo về. Bài thơ hay. Cuối đoạn."
        en = "Opening. The realm submitted. Fine poem. Ending."
        u_vi = [_unit("Đầu đoạn.", 0), _unit("Thiên hạ theo về.", 10), _unit("Bài thơ hay.", 28), _unit("Cuối đoạn.", 41)]
        u_en = [_unit("Opening.", 0), _unit("The realm submitted.", 9), _unit("Fine poem.", 30), _unit("Ending.", 41)]
        item = {
            "editions": {"vi": {"text": vi, "breaks": []}, "en": {"text": en, "breaks": []}},
            "structures": {"vi": {"poems": [{"start": 28, "end": 40}]}, "en": {"poems": [{"start": 30, "end": 40}]}},
            "units": {"vi": u_vi, "en": u_en},
        }
        contexts = [
            {"section": "story", "score": 0.9, "margin": 0.2, "primary": {"vi": True, "en": True}, "viInput": join_units([u_vi[0]]), "enInput": join_units([u_en[0]])},
            {"section": "story", "score": 0.9, "margin": 0.2, "primary": {"vi": True, "en": True}, "viInput": join_units([u_vi[3]]), "enInput": join_units([u_en[3]])},
        ]

        def fake_rerank(pairs):
            return np.array([
                0.92 if ("Thiên hạ theo về" in a and "The realm submitted" in b) else 0.10
                for a, b in pairs
            ], dtype=np.float32)

        out = rerank_orphan_gaps(item, contexts, fake_rerank, units={"vi": u_vi, "en": u_en})
        self.assertEqual(len(out), 3)
        recovered = [g for g in out if "Thiên hạ theo về." in g["viInput"]["text"]]
        self.assertEqual(len(recovered), 1)
        self.assertIn("The realm submitted.", recovered[0]["enInput"]["text"])
        self.assertFalse(any("Bài thơ hay" in g["viInput"]["text"] for g in out))

    def test_rerank_weak_clusters_merges_fragmented_low_score_groups(self):
        from context_alignment import join_units
        from rerank_alignment import rerank_weak_clusters

        vi = "Vế một yếu, vế hai tiếp."
        en = "First weak clause, second clause continues."
        uv = [_unit("Vế một yếu,", 0), _unit("vế hai tiếp.", 12)]
        ue = [_unit("First weak clause,", 0), _unit("second clause continues.", 19)]
        item = {"editions": {"vi": {"text": vi, "breaks": []}, "en": {"text": en, "breaks": []}}, "structures": {"vi": {}, "en": {}}}
        contexts = [
            {"section": "story", "score": 0.41, "margin": -0.05, "primary": {"vi": True, "en": True}, "viInput": join_units([uv[0]]), "enInput": join_units([ue[0]])},
            {"section": "story", "score": 0.44, "margin": 0.01, "primary": {"vi": True, "en": True}, "viInput": join_units([uv[1]]), "enInput": join_units([ue[1]])},
        ]

        def fake_rerank(pairs):
            return np.array([
                0.91 if ("Vế một yếu," in a and "vế hai tiếp." in a and "First weak" in b and "second clause" in b) else 0.35
                for a, b in pairs
            ], dtype=np.float32)

        out = rerank_weak_clusters(item, contexts, fake_rerank)
        self.assertEqual(len(out), 1)
        self.assertGreaterEqual(out[0]["score"], 0.72)
        self.assertEqual(len(out[0]["viInput"]["parts"]), 2)
        self.assertEqual(len(out[0]["enInput"]["parts"]), 2)


class ClauseRerankTests(unittest.TestCase):
    def _group(self, vi_parts_txt, en_parts_txt):
        from context_alignment import join_units

        uv, off = [], 0
        for s in vi_parts_txt:
            uv.append(_unit(s, off))
            off += len(s) + 1
        ue, off = [], 0
        for s in en_parts_txt:
            ue.append(_unit(s, off))
            off += len(s) + 1
        vi_text = " ".join(vi_parts_txt)
        en_text = " ".join(en_parts_txt)
        editions = {"vi": {"text": vi_text, "breaks": []}, "en": {"text": en_text, "breaks": []}}
        g = {
            "section": "story",
            "score": 0.75,
            "margin": 0.2,
            "primary": {"vi": True, "en": True},
            "viInput": join_units(uv),
            "enInput": join_units(ue),
        }
        return g, uv, ue, editions

    def test_recovers_asymmetric_one_to_four_clause_pair_without_breaking_nesting(self):
        from rerank_alignment import add_reranked_clause_pairs

        vi_parts = ["Mở đầu.", "Một,", "hai,", "ba,", "bốn.", "Kết."]
        en_parts = ["Intro.", "One two three four.", "End."]
        g, uv, ue, editions = self._group(vi_parts, en_parts)
        g["clausePairs"] = [
            {"vi": [uv[0]], "en": [ue[0]], "score": 0.9, "margin": 0.2},
            {"vi": [uv[5]], "en": [ue[2]], "score": 0.9, "margin": 0.2},
        ]

        def fake_rerank(pairs):
            out = []
            for a, b in pairs:
                if a == "Một, hai, ba, bốn." and b == "One two three four.":
                    out.append(0.93)
                elif a.startswith("Một,") and b == "One two three four.":
                    out.append(0.55)
                else:
                    out.append(0.15)
            return np.array(out, dtype=np.float32)

        add_reranked_clause_pairs([g], fake_rerank, editions)
        matches = [p for p in g["clausePairs"] if len(p["vi"]) == 4 and len(p["en"]) == 1]
        self.assertEqual(len(matches), 1)
        self.assertGreaterEqual(matches[0]["score"], 0.75)

    def test_abstains_when_clause_rerank_margin_too_small(self):
        from rerank_alignment import add_reranked_clause_pairs

        vi_parts = ["Câu A.", "Câu B.", "Câu C."]
        en_parts = ["Sent A.", "Sent B.", "Sent C."]
        g, uv, ue, editions = self._group(vi_parts, en_parts)
        g["clausePairs"] = [{"vi": [uv[0]], "en": [ue[0]], "score": 0.9, "margin": 0.2}]

        def ambiguous_rerank(pairs):
            return np.array([0.82 if ("Câu B." in a or "Câu C." in a) else 0.1 for a, _ in pairs], dtype=np.float32)

        add_reranked_clause_pairs([g], ambiguous_rerank, editions)
        self.assertEqual(len(g["clausePairs"]), 1)

    def test_respects_64_clause_pair_budget(self):
        from rerank_alignment import add_reranked_clause_pairs

        g, uv, ue, editions = self._group(["A.", "B."], ["A.", "B."])
        g["clausePairs"] = [{"vi": [uv[0]], "en": [ue[0]], "score": 0.9, "margin": 0.2}] * 64
        add_reranked_clause_pairs([g], lambda pairs: self.fail("Should not rerank full budget"), editions)


class PhraseRerankAndFillLinksTests(unittest.TestCase):
    def _word_spans(self, text):
        import re
        return [{"start": m.start(), "end": m.end()} for m in re.finditer(r"[^\s.,;:!?]+", text)]

    def test_add_reranked_phrase_pairs_recovers_unlinked_idiom_and_dynasty(self):
        from rerank_alignment import add_reranked_phrase_pairs

        vi = "Việc binh quý ở trí chứ không phải ở sức."
        en = "Matters of war depend on wisdom, not brute strength."
        editions = {
            "vi": {"text": vi, "words": self._word_spans(vi)},
            "en": {"text": en, "words": self._word_spans(en)},
        }
        v0 = vi.index("trí")
        v1 = vi.index("sức") + len("sức")
        e0 = en.index("wisdom")
        e1 = en.index("strength") + len("strength")
        g = {
            "section": "story",
            "score": 0.85,
            "margin": 0.2,
            "vi": {"start": 0, "end": len(vi)},
            "en": {"start": 0, "end": len(en)},
            "parts": {"vi": [{"start": 0, "end": len(vi)}], "en": [{"start": 0, "end": len(en)}]},
            # Simulate missing links on the idiom words
            "links": [{"vi": [vi.index("binh"), vi.index("binh") + 4], "en": [en.index("war"), en.index("war") + 3], "score": 0.9}],
        }

        def fake_rerank(pairs):
            scores = []
            for a, b in pairs:
                if a == "trí chứ không phải ở sức" and b == "wisdom, not brute strength":
                    scores.append(0.99)
                elif a == "wisdom, not brute strength" and b == "trí chứ không phải ở sức":
                    scores.append(0.98)
                else:
                    scores.append(0.10)
            return np.array(scores, dtype=np.float32)

        add_reranked_phrase_pairs([g], fake_rerank, editions)
        pairs = g.get("phrasePairs") or []
        vi_hits = [p for p in pairs if p["from"] == "vi" and p["vi"] == {"start": v0, "end": v1}]
        self.assertEqual(len(vi_hits), 1)
        self.assertEqual(vi_hits[0]["en"], {"start": e0, "end": e1})
        self.assertGreaterEqual(vi_hits[0]["margin"], 0.15)

    def test_add_reranked_phrase_pairs_handles_compound_single_word_token(self):
        from rerank_alignment import add_reranked_phrase_pairs

        vi = "Cuối đời nhà Hồ,"
        en = "In the last days of the Ho dynasty,"
        # Represent "nhà Hồ" as one compound Word span on VI side, matching artifact tokenization
        editions = {
            "vi": {"text": vi, "words": [
                {"start": 0, "end": 4},
                {"start": 5, "end": 8},
                {"start": vi.index("nhà Hồ"), "end": vi.index("nhà Hồ") + len("nhà Hồ")},
            ]},
            "en": {"text": en, "words": self._word_spans(en)},
        }
        g = {
            "section": "story",
            "score": 0.9,
            "margin": 0.2,
            "vi": {"start": 0, "end": len(vi)},
            "en": {"start": 0, "end": len(en)},
            "parts": {"vi": [{"start": 0, "end": len(vi)}], "en": [{"start": 0, "end": len(en)}]},
            "links": [
                {"vi": [0, 4], "en": [en.index("last"), en.index("last") + 4], "score": 0.8},
                {"vi": [5, 8], "en": [en.index("days"), en.index("days") + 4], "score": 0.8},
                {"vi": [vi.index("Hồ"), vi.index("Hồ") + 2], "en": [en.index("Ho"), en.index("Ho") + 2], "score": 0.7},
            ],
        }

        def fake_rerank(pairs):
            return np.array([
                0.99 if ("nhà Hồ" in a and "Ho dynasty" in b) or ("Ho dynasty" in a and "nhà Hồ" in b) else 0.10
                for a, b in pairs
            ], dtype=np.float32)

        add_reranked_phrase_pairs([g], fake_rerank, editions)
        pairs = g.get("phrasePairs") or []
        vi_hits = [p for p in pairs if p["from"] == "vi" and vi[p["vi"]["start"]:p["vi"]["end"]] == "nhà Hồ"]
        self.assertEqual(len(vi_hits), 1)
        self.assertEqual(en[vi_hits[0]["en"]["start"]:vi_hits[0]["en"]["end"]], "Ho dynasty")

    def test_add_reranked_phrase_pairs_keeps_two_content_word_partial_unlinked_phrase(self):
        from rerank_alignment import add_reranked_phrase_pairs

        vi = "thu tấm lòng thiên hạ, ở nhân chứ không phải ở bạo."
        en = "winning the hearts of the people depends upon benevolence, not tyranny."
        editions = {
            "vi": {"text": vi, "words": self._word_spans(vi)},
            "en": {"text": en, "words": self._word_spans(en)},
        }
        g = {
            "id": "355",
            "section": "story",
            "score": 0.9,
            "margin": 0.2,
            "vi": {"start": 0, "end": len(vi)},
            "en": {"start": 0, "end": len(en)},
            "parts": {"vi": [{"start": 0, "end": len(vi)}], "en": [{"start": 0, "end": len(en)}]},
            "links": [
                {"vi": [0, 3], "en": [0, 7], "score": 0.9},
                {"vi": [vi.index("bạo"), vi.index("bạo") + 3], "en": [en.index("tyranny"), en.index("tyranny") + 7], "score": 0.9},
            ],
        }

        def fake_rerank(pairs):
            return np.array([
                0.94 if (a == "benevolence, not tyranny" and b == "nhân chứ không phải ở bạo") else 0.10
                for a, b in pairs
            ], dtype=np.float32)

        add_reranked_phrase_pairs([g], fake_rerank, editions)
        pairs = g.get("phrasePairs") or []
        en_hits = [p for p in pairs if p["from"] == "en" and en[p["en"]["start"]:p["en"]["end"]] == "benevolence, not tyranny"]
        self.assertEqual(len(en_hits), 1)
        self.assertEqual(vi[en_hits[0]["vi"]["start"]:en_hits[0]["vi"]["end"]], "nhân chứ không phải ở bạo")

    def test_fill_links_targets_only_unlinked_prose_groups(self):
        from run import _groups_needing_links

        g_linked = {"id": "0", "section": "story", "links": [{"vi": [0, 1], "en": [0, 1], "score": 0.9}]}
        g_poem = {"id": "1", "section": "story", "tracks": {"vi": {}, "en": {}}, "links": []}
        g_unlinked = {"id": "2", "section": "story", "links": []}
        g_crit = {"id": "3", "section": "critique", "links": []}
        self.assertEqual([g["id"] for g in _groups_needing_links([g_linked, g_poem, g_unlinked, g_crit])], ["2", "3"])


if __name__ == "__main__":
    unittest.main()
