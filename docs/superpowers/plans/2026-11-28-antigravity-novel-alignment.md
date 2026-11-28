# Bàn giao Antigravity — cải thiện tra đối ứng VI↔EN trong Truyền kỳ mạn lục

> Dành cho agent thực hiện: dùng **Superpowers Executing Plans**, **Systematic Debugging**, **Test-Driven Development** và **Verification Before Completion**. Dùng **Ponytail Full** để giữ patch nhỏ và **Context7** để tra API/CLI theo phiên bản đã cài. Một agent làm tuần tự theo các ô kiểm bên dưới. Nếu host chưa có một skill, áp dụng quy trình tương ứng được mô tả trong file.

**Ngày bàn giao:** 2026-11-28, Asia/Saigon.  
**Mục tiêu:** Khi người đọc chọn từ, cụm hoặc câu, tìm đúng phần tương ứng trong hai bản sách đã xuất bản.  
**Kiến trúc:** Worker dựng nhóm câu/vế bằng LaBSE và liên kết từ bằng mBERT. Consumer kết hợp phạm vi, cặp câu/cụm, liên kết từ, chú thích và bằng chứng tên riêng để chọn span.  
**Thứ tự:** (1) Ranh giới và câu thiếu → (2) Đối ứng từ/cụm → (3) Tên riêng, chức danh, điển cố.  
**Phạm vi bàn giao:** Kế hoạch triển khai và baseline. Các thay đổi cho ba mục bên dưới vẫn chờ Antigravity thực hiện.

## 1. Github, checkout và nguồn bằng chứng

- Repository: [Menhera-Chan-cool/truyen-ky-man-luc](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc), nhánh `main`.
- Checkout Windows: `D:\codex\2026-10-22\p\outputs\truyen-ky-man-luc`. Thư mục `C:\Users\Admin\Documents\ChatGPT\truyenkimanluc` từng là cwd của chat.
- `HEAD` và `origin/main` trùng **`3b0805fe873344653838cc9be4f621aa29efda9f`** lúc bàn giao, đối chiếu bằng `git ls-remote`. Commit có ngày 18/11/2026, giờ Việt Nam.
- `3b0805f` cập nhật tài liệu release. Runtime ghi trong manifest là **`dd07486e1d37b99ce65191607708f28396835165`**. Manifest cũng ghi worker `322d9a4`. Hai mốc này có vòng đời riêng.
- Release ghi nhận trong Git: deployment `dpl_FnG6uYsRrvqBKSRVEwtrsVQJ7q7x`, domain [production](https://truyen-ky-man-luc.vercel.app) và [URL cố định của release](https://truyen-ky-man-93rv1y85c-anh-tun.vercel.app). Bằng chứng ở `DEPLOYMENT.json` và `docs/EVALUATION_PROTOCOL.md`. Lượt bàn giao xác minh Git và local. Trạng thái production trong file lấy từ manifest, chưa được kiểm tra lại trực tiếp.
- Checkout có file bàn giao cũ `docs/HANDOFF_EN_VI_PHRASE_ALIGNMENT.md` chưa được Git theo dõi. Giữ nguyên file đó. File này dùng baseline mới hơn, nên đọc file này trước.

Khi nhận việc, kiểm tra nhánh và sửa đổi sẵn có:

```powershell
Set-Location 'D:/codex/2026-10-22/p/outputs/truyen-ky-man-luc'
git status --short --branch
git log -10 --oneline --decorate
git ls-remote --heads origin main
Get-Content AGENTS.md
```

Nếu `main` tiến thêm, đọc diff sau SHA bàn giao và tái hiện lại các triệu chứng trên code/data mới. Giữ các thay đổi của người dùng. Có thể dùng branch hoặc worktree riêng nếu checkout đang có công việc khác.

### Những mốc Claude Code cần kế thừa

Các commit dưới đây có trailer `Co-authored-by: Claude Sonnet 5.5`. Liên kết mở đúng commit trên GitHub.

| Commit | Thay đổi cần giữ |
| --- | --- |
| [d4d3338](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/d4d3338) | Ghép câu trước vế, giữ đoạn ngữ cảnh hẹp có căn cứ. |
| [c548718](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/c548718) | Cứu cặp bị kẹp giữa các cặp chắc, tên cấp sách có ràng buộc phiên bản. |
| [2b75f11](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/2b75f11) | Cặp cụm và ngữ cảnh chú thích cho điển cố. |
| [af006e0](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/af006e0), [1341e0d](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/1341e0d) | Sửa biên nhóm, tìm vị trí cho vế bị bỏ, kể cả ở lời bình. |
| [506c49f](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/506c49f), [44b44c5](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/44b44c5) | Lọc cặp cụm và lưu các thử nghiệm retrieval, reranker, lexicon. |
| [d88dd94](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/d88dd94), [866478a](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/866478a) | Cặp thơ được đọc đối chiếu và gắn theo dòng, giữ từng bản thể hiện. |
| [1ae8d76](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/1ae8d76), [84d2ca0](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/84d2ca0) | Ràng buộc thứ tự để chặn nhóm văn xuôi trôi sang đoạn khác. |
| [c489d4c](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/c489d4c), [ac7a08e](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/ac7a08e) | Công cụ dựng lại, chuyển nhãn và ghép thêm tối đa năm vế bị bỏ. |
| [fc22fb4](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/fc22fb4), [1da213f](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/1da213f) | Tên gốc Hán–Việt/Pinyin và chú thích gộp, ưu tiên nhận diện tên. |
| [0ccf067](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/0ccf067), [dd07486](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/dd07486) | Giữ phần có căn cứ, dùng cặp lồng nhau, cứu nguyên câu có hỗ trợ và chặn đoạn cắt thiếu. |
| [3b0805f](https://github.com/Menhera-Chan-cool/truyen-ky-man-luc/commit/3b0805f) | Ghi release của `dd07486`, giữ dữ liệu release trước. |

Đọc `docs/EVALUATION_PROTOCOL.md` mục **The root cause of the stray groups**, **The notes at the end of the chapter** và **The gold audited, the whole-sentence rescue made stricter**. Đọc `docs/MEASUREMENT_SPEC.md` để hiểu mẫu, tiêu chí và khoảng tin cậy. Xem thêm `scripts/align-novel/README.md` cho hợp đồng worker và `DEPLOYMENT.json` cho phiên bản phát hành.

## 2. Skill và giới hạn áp dụng

| Công cụ | Cách dùng |
| --- | --- |
| Context7 | Tra đúng thư viện và phiên bản cài trong lockfile khi cần API/CLI. Lượt bàn giao đã dùng `/vitest-dev/vitest` và `/microsoft/playwright` để đối chiếu lọc test, `--maxWorkers`, `--config`, `--grep-invert`, `--workers`. Các tùy chọn sử dụng trong repo cũng xem được qua `--help` tại máy. [Vitest CLI](https://vitest.dev/guide/cli) · [Playwright CLI](https://playwright.dev/docs/test-cli) |
| Superpowers | Tái hiện → chỉ ra tầng gây lỗi → viết regression → thấy fail đúng lý do → sửa nhỏ → replay → kiểm tra trước khi báo hoàn thành. Chạy theo từng mục và giữ checkpoint để so sánh. |
| Ponytail Full | Tái sử dụng hàm đang chạy và artifact schema. Chỉ thêm một guard/hàm/dữ liệu khi ca tái hiện cho thấy nó cần thiết. Tránh ngưỡng toàn cục, refactor lớn và di chuyển UI kèm bản sửa. |

Stack trong repo ở mốc này: Next.js **16.4.6**, Vitest **5.0.5**, Playwright **1.64.1**. Máy Windows đọc được Node **24.18.0** và Python local **3.14.6**. Workflow worker pin Python **3.12** và Node **24**. Đọc `AGENTS.md` và tài liệu Next trong `node_modules/next/dist/docs/` trước khi thay API/component. Context7 cung cấp tài liệu hiện hành. Lockfile và CLI cài tại máy quyết định hành vi chính xác khi tài liệu mới hơn.

Giữ source HTML/text, `versionId`, revision, hash, model pin và guard thơ. Model đang dùng gồm LaBSE `836121a0533e5664b21c7aacc5d22951f2b8b25b` và mBERT `3f076fdb1ab68d5b2880cb87a0886f315b8146f8`, xem `scripts/align-novel/models.json`. Thuật toán `labse-poetry-mbert-3`, codec `reader-dom-1`, schema artifact 1. Inference nằm ở worker. Giữ phạm vi online, một agent và không dùng dịch sinh văn bản, thử model khác hoặc tái thiết kế hệ thống.

Mọi kết quả phải giữ Reader UTF16 `[start,end)` và đúng occurrence, cả khi có emoji, dấu kết hợp, đầu đề hoặc marker chú thích. Highlight nằm trong passage, phần source/target cho phép, đúng note/bài/khổ/dòng. Các cấu trúc như `poetryScopes`, `notePairs`, `parts`, `unmatchedSource` và `partial` có ý nghĩa riêng. Giữ validation, request 2.000 UTF16, response 64 KiB và artifact 16 MiB. Tôn trọng marker không dịch được, phần lược dịch, phủ định, con số và tên riêng.

## 3. Baseline và cách tái hiện

**Dữ liệu local đã dùng:** `D:\codex\2026-10-22\p\work\pilot\phr24` với 20 file `chapter-N.json`. Manifest cũ ghi khoảng 20 MB cho toàn bộ artifact phát hành. `phr24` có các lớp cặp từ/cụm, cặp thơ và label đã tích lũy từ trước. Dùng nó làm baseline đối chiếu. Trước khi publish, kiểm binding với source pair hiện hành của từng chương.

**Lượt bàn giao đã chạy:**

- `chapter2-regressions.ts`: **8/8** pass, 4 lựa chọn ở cả hai chiều, gồm ba ca rơi về paragraph trước đây và câu Nhị Khanh bị cắt.
- `novel-clause-lookup`, `novel-word-confidence`, `novel-mixed-lookup`: **88/88** Vitest pass.
- `measure-sentences.ts` với 166 cặp tham chiếu, 332 lượt hai chiều. **287/332** đạt tiêu chí span F1 ≥ .5, **309/332** đạt tiêu chí có dung sai cho câu 1↔n, **312/332** có tô, **319/332** có context bao gold. Riêng EN→VI, **151/166** đạt dung sai, **153/166** có context bao gold. Thước đo `wrong` chỉ đếm highlight hoàn toàn không giao gold, kết quả **0/312**. Ba ca có tô còn lại có thể tô thiếu hoặc thừa.
- Báo cáo Claude trên pool 4.261 câu ghi **347 không tô** gồm 340 context-only và 7 unavailable. Trong số này 163 passage quá rộng và 32 quá hẹp theo tỷ lệ độ dài của evaluator. Đây là tín hiệu cần soi ngữ nghĩa, đặc biệt ở câu được bản Việt gộp. Các chương có nhiều ca nhất là **10, 6, 13, 4, 20**.
- Báo cáo commit ghi 420 Vitest, 130 Python trong manifest và 60/60 Playwright production của lượt phát hành. Lượt bàn giao chỉ chạy các kiểm tra local ghi ở trên.

Lệnh baseline tái sử dụng từ repo root:

```powershell
$pilot = 'D:/codex/2026-10-22/p/work/pilot'
$data = Join-Path $pilot 'phr24'
$gold = Join-Path $pilot 'gold3/gold_r5.json'
$out = 'D:/codex/2026-10-22/p/work/antigravity-baseline-20261128.json'
npx tsx scripts/align-novel/chapter2-regressions.ts $data
npx tsx scripts/align-novel/measure-sentences.ts $data $out $gold
npx vitest run tests/novel-clause-lookup.test.ts tests/novel-word-confidence.test.ts tests/novel-mixed-lookup.test.ts --maxWorkers=2
```

`pilot/pool27g/cases.json` có 4.261 lựa chọn câu. `replay-without-labels.ts CASES DATA OUT [LOOKUP_MODULE]` bóc danh sách `labelled` trên bản đọc để đo tác động của cơ chế tự động. Khi cần đo trải nghiệm người dùng, giữ nguyên label của artifact trong lượt replay thông thường và nói rõ chế độ nào tạo ra số liệu. Chỉ so sánh trực tiếp khi hợp đồng text/offset và tập lựa chọn khớp nhau.

Các file dưới `work` nằm ngoài Git. Nếu Antigravity ở máy khác, người dùng có thể mang theo `phr24`, `gold3/gold_r5.json` và pool nói trên nếu cần. Thiếu artifact, làm từ checkout và dựng baseline bằng quy trình chuẩn ở README hoặc có quyền tải artifact phiên bản phù hợp. Nếu dữ liệu mới khác nguồn, tái tạo offset theo exact quote và ghi số mẫu bị loại. Không đưa credentials, signed URL còn hạn hoặc thư mục model vào file bàn giao.

## 4. Mục 1 — khoanh câu/vế thiếu và ngữ cảnh quá rộng

**Ca khởi đầu đã tái hiện local:** chương 20, EN → VI, câu `Li He was scarcely twenty-seven when he was called to write a record for a tower in heaven (4).` hiện `context-only`. Đoạn trả về chứa “Viết ký lầu trời, Trương Cát trạc chừng hai mươi bảy (4)” nhưng còn nhiều ý trước và sau. Đích cần khoanh là vế chứa việc viết ký và tuổi, tránh lấy đoạn Nhan Hồi hoặc phần luận sau. Giữ marker ở đúng vị trí nguồn. Khi chưa đủ căn cứ tô vế, passage hẹp bao vế đó đã là một cải thiện.

**File chính:** `scripts/align-novel/context_alignment.py`, `scripts/align-novel/prose_alignment.py`, `src/lib/novel-lookup.ts`. Test gần nhất: `scripts/align-novel/test_boundary_alignment.py`, `test_clause_alignment.py`, `test_prose_alignment.py`; `tests/novel-clause-lookup.test.ts`, `tests/novel-mixed-lookup.test.ts`.

### Chẩn đoán và thực hiện

- [ ] Lấy request từ exact quote/occurrence trên artifact và ghi chapter, chiều, version, span nguồn. Chạy trước patch lấy passage/text/highlights/status.
- [ ] Xem group kề theo cả hai phía, `parts`, `clausePairs`, `phrasePairs` và các word links đi từ vùng chọn. Đánh dấu vế đích đúng thuộc nhóm hiện hành, nằm ngoài biên nhóm, hay lược khỏi bản đích. Một đoạn bao gold rộng chưa chứng minh map cụ thể giữa hai vế.
- [ ] Nếu vế đích đúng ở trong group, kiểm `groundedContext`, `wholeSentenceTargets`, `remainderTarget`, `absorbSentences` trước. Kiểm candidate nhỏ giáp các anchor chắc, cả phần nằm giữa và phần không được hai anchor kẹp. Khi coherent evidence đủ khoanh một vế, trả span đã khoanh. Khi bằng chứng yếu hoặc các vế cạnh tranh ngang nhau, giữ passage bao ngữ cảnh đáng tin và trạng thái phù hợp. Giữ kiểm tra source words thật sự hỗ trợ passage và phần cuối câu có căn cứ.
- [ ] Nếu vế đúng nằm ngoài group hoặc không có group, sửa tại bước `repair_boundaries`, `adopt_orphans` hoặc `place_orphans`. `adopt_orphans` hiện xét tối đa 5 vế cùng paragraph và cần score tăng đủ. Giới hạn độ rộng theo run cục bộ, giữ thứ tự hai phía, so cả hàng xóm trái/phải và dùng bằng chứng độc lập theo vị trí. Thử chapter 20 trước, sau đó các chương 10, 6, 13, 4 có nhiều ca.
- [ ] Giữ đối ứng câu ↔ nhiều vế, kể cả câu Anh chỉ là một vế của câu Việt dài. So candidate cùng phạm vi và kiểm nguồn ngoài vùng chọn. So kèm phương án có vế cuối để phát hiện passage bị cắt. Guard số chú thích và dấu câu không được biến thành bằng chứng nội dung.
- [ ] Viết fixture cho ca thực tế đã tái hiện và một ca đối chứng như vế ngay sau thuộc nhóm khác, gap qua thơ, hai vế đảo thứ tự hoặc trùng tên. Assert text/span đích, không chỉ assert status. Chạy cả hai chiều khi hai span thực sự là đối ứng. Với split 1↔n, một chiều có thể cần passage rộng hơn, ghi rõ lý do và đo phần thừa.
- [ ] Nếu đổi group, dựng pipeline cũ/mới trên **cùng input**. Dùng quy trình graft của Claude ở mục 8 để giữ các lớp label/cặp thơ/cụm sẵn có. Chạy lại word links/cặp câu/cụm cho phạm vi đổi và map lại evidence có thể bind được.
- [ ] Chạy 8 regression chương 2 và replay các câu thay đổi. Đọc từng thay đổi đáng kể của chương thử. Kiểm ca thiếu nửa câu của `dd07486` và nguồn chọn cắt giữa từ, nguồn hỗn hợp có thơ.

**Kết quả cần giao:** passage nhỏ hơn hoặc tô đúng vế chương 20, bảng trước/sau cho chương thử, số ca lấy thêm đoạn lân cận, và danh sách chương artifact đổi. Nếu phát hiện nguồn đã đổi phiên bản, chạy test và bàn giao số đo trên nguồn mới.

## 5. Mục 2 — từ đứng riêng, cụm có đối ứng và liên kết yếu

**Ca local tái hiện trên cùng `phr24`:**

| Chương | Vùng chọn | Hiện tại | Hành vi cần đạt |
| --- | --- | --- | --- |
| 8 VI→EN | `rộng rãi` trong “Xin đại vương khoan tha cho hắn để tỏ cái đức rộng rãi.” | `uncertain`, tô `pardon` trong “I beg the Great King to show mercy and pardon him,” | Gỡ tô `pardon` ở lựa chọn này. Chỉ tô span khác nếu phần văn bản đích hiện hữu và bằng chứng cho phép. Nếu ý được gộp/lược, trả ngữ cảnh. |
| 15 EN→VI | `reason` ở “For this reason the people…” | `uncertain`, tô `Bởi vậy` | Chỉ ra rằng đối ứng thuộc **cả cụm nguồn** nếu có bằng chứng. Vùng chọn riêng `reason` nhận ngữ cảnh hoặc chỉ dẫn chọn cụm, theo cách trình bày hiện có. |
| 15 EN→VI | `For this reason` cùng occurrence | `uncertain`, tô `Bởi vậy` | Giữ đối ứng trực tiếp đúng cụm. |

**File chính:** `src/lib/novel-lookup.ts` đoạn chọn word/phrase, `targetWords()`, `novel-lookup-selection.ts`, `src/components/NovelLookup.tsx` nếu cần dùng copy sẵn có để giải thích một phần lựa chọn. Worker sinh `phrasePairs` trong `prose_alignment.py`. Test: `tests/novel-word-confidence.test.ts`, `tests/novel-lookup.test.ts`, ca chương 5 trong `e2e/novel-contextual.spec.ts`.

### Chẩn đoán và thực hiện

- [ ] In local word votes đã gộp theo word span, cả phía nguồn và target. Ghi candidate nào giữ `pardon` hoặc `Bởi vậy`, link của từ/cụm cạnh tranh quanh nó, và các `phrasePairs` chứa vùng chọn. Chỉ số link là tín hiệu xếp hạng. Đọc câu đích để kiểm phần ý có thật.
- [ ] Tái dùng điều kiện phrase và cạnh tranh đang có. Consumer đã có xử lý `holder` cho một từ nằm trong cặp cụm tin cậy và các cặp của nguồn khác đòi cùng target. Sửa nhánh bị lọt. Khi ứng viên đích chủ yếu do từ trái/phải hoặc cả cụm giải thích, yêu cầu bằng chứng riêng cho từ bị chọn hoặc hạ về context. Khi đối ứng đúng cho cả cụm, giữ tra cụm trực tiếp.
- [ ] Cân nhắc dùng lại markdown/label ngữ cảnh hiện có. Gợi ý “chọn cả cụm” chỉ xuất hiện khi biết exact span cụm nguồn và có cặp đủ mạnh. Tránh đổi toàn bộ UI hoặc thêm trạng thái API nếu hợp đồng hiện có diễn đạt được. Nếu cần thêm trường tùy chọn phải kiểm các caller cũ.
- [ ] Đo riêng số ca tô thiếu/thừa, sai một từ, nhầm occurrence và context đúng. Không loại toàn bộ một nhóm vì một token xấu. Không nâng toàn cục sàn score hoặc blacklist các từ trong ba ví dụ.
- [ ] Thêm đối chứng: một từ dùng nghĩa literal ở chỗ khác, compound thật, hư từ có đối ứng chính đáng, câu lược chủ ngữ, phủ định bị đổi nghĩa, đích bị đảo trật tự, một cụm có hit nhưng từ con không có. Giữ `flowers → hoa`, `words like flowers → lời hoa`, `brocade → gấm`, `wonderfully → diệu tuyệt` và `hoa → flowers` theo đúng occurrence.
- [ ] Replay word/phrase pool hoặc lấy mẫu ổn định có cả positive/negative. Đọc các ca đổi trước khi báo precision cao hơn. Tách model lỗi ra khỏi scope lỗi bằng cách chỉ so word matcher trên các cặp câu/vế đã đúng.

**Kết quả cần giao:** các ca sai từ không còn tô đáp án của cụm lân cận, cùng một cụm đúng vẫn tra trực tiếp, số sửa được và số chuyển sang context. Ưu tiên xử lý chung bằng bằng chứng trong sách.

## 6. Mục 3 — tên riêng, chức danh và điển cố có bằng chứng

**Nền đã có:** `build_glossary()`, `merge_book_names()`, `apply_glossary()` trong `scripts/align-novel/book_glossary.py`. Sidecar có `accepted`, `candidates`, evidence, reasons và version binding. Tên cùng dạng sau chuẩn hoá có thể được nâng cấp khi đủ ngữ cảnh độc lập và không xung đột. Cặp học xuyên chương dùng binding của các chương làm bằng chứng. Chức danh cạnh tên còn ở dạng candidate. Consumer có `noteTermsOf()`, Unihan/Pinyin ở `src/lib/sino-names.ts` và semantic note pairing ở `src/lib/novel-lookup-structure.ts`.

**Ca kiểm quan trọng:** báo cáo stress test ghi `Jiang` trong “a Jiang of Qi” bị ghép nhầm vào `Giang` của địa danh `Giang Nam`. **Khương** là họ cần kiểm với hai bản. Đây là lỗi lịch sử ghi ở protocol, cần tái hiện trên HEAD trước khi sửa. Đối chứng giữ các tên đã xác nhận như **Xiaoman ↔ Tiểu Man**, **Xi Shi ↔ Tây Thi**, **Chương Hàm ↔ Zhang Han** trong đúng scope. Với chức danh và điển cố, chọn cả cụm hoặc đúng tên riêng phải tạo kết quả đúng mức.

### Khai thác và áp dụng

- [ ] Chạy `name-rule-eval.ts list`, `note-term-eval.ts list` hoặc dùng sidecar hiện có để tìm các candidate cụ thể. Ưu tiên cặp có từ đầu mục chú thích, title/caption tương ứng và lần xuất hiện thân truyện đã ghép. Bắt đầu vài ca khó để kiểm vòng đời, rồi mở rộng tự động theo bằng chứng.
- [ ] Với mỗi cặp, lưu loại, exact forms hai bản, source version/hash, chapter, scope/group hoặc note, UTF16 span, occurrence/context và cách xác nhận. Từ viết tắt, biệt hiệu và Pinyin là tín hiệu cùng entity khi ngữ cảnh khớp. Giữ evidence thân truyện và chú thích theo provenance mà schema sẵn có hỗ trợ.
- [ ] Giữ cặp đã duyệt ở `accepted`, cặp nhiều đối tác hoặc thiếu căn cứ ở `candidates` với reason. Khử lặp các quote và alias do hệ thống sinh. Nhiều edges từ cùng model hay cùng đoạn lặp không tăng số bằng chứng độc lập.
- [ ] Kiểm tra biên entity, person/place, chữ hoa, chức danh nằm trong vùng chọn, và phiên âm đồng âm. Một syllable phù hợp Unihan chỉ cung cấp candidate. Áp trong đúng đoạn và đúng lần xuất hiện. Ưu tiên chú thích đối chiếu được hoặc bằng chứng cùng entity, giữ standalone name và name+tước vị ở hai độ dài span khác nhau.
- [ ] Điển cố diễn giải ở bản kia: đưa chú thích/đoạn diễn giải đã ghép làm context. Chỉ tạo highlight trực tiếp khi hai bản có cụm đối ứng tồn tại. Số note như nhau có thể hỗ trợ kiểm tra occurrence, còn trường hợp lệch số cần đối chiếu nội dung hoặc tên.
- [ ] Test cặp tên đúng, nơi khác có từ cùng âm, note gộp/đảo thứ tự, caption loại “See/Xem”, danh sách nhiều tên đảo vị trí, evidence stale ở chương nguồn và cặp có nhiều đối tác. Test danh hiệu đứng trước/sau tên và truy vấn chỉ tên để tránh thêm/bỏ tước vị.
- [ ] Báo số accepted, ambiguous, số áp dụng đúng và số từ chối theo loại. Kiểm việc tăng từ điển giúp đúng occurrence trên mẫu mới, thay vì đếm candidate như hit.

**File/test:** `scripts/align-novel/book_glossary.py`, `scripts/align-novel/test_book_glossary.py`, `src/lib/sino-names.ts`, `src/lib/novel-lookup.ts`, `src/lib/novel-lookup-structure.ts`, `tests/novel-lookup-structure.test.ts`. Tra thêm `docs/UNIHAN-NOTICE.md` khi đụng bảng phiên âm. Giữ ràng buộc source binding trước khi tái dùng evidence.

## 7. Quy trình kiểm thử và điều kiện hoàn thành

1. **Baseline:** ghim commit và input artifacts. Dùng cùng selections trước/sau. Ghi riêng từng chiều và loại. Tách ca ảnh đã dùng điều chỉnh ra khỏi mẫu mới.
2. **Trong từng mục:** chạy test fail → sửa nhỏ → test pass. So diff ở layer tác động thật. Với fixture tổng hợp, thêm một replay dùng đầu vào có thật mà người đọc đã gặp.
3. **Kiểm soát khi khôi phục recall:** báo số lượt tô đúng đủ, tô đúng một phần, đúng ngữ cảnh không tô, sai hoặc không có kết quả. Đo phần lấy thừa/thiếu và sai occurrence. Giữ các số F1 và hit dung sai để so với Claude. Cần kiểm riêng mục tiêu chất lượng trên mẫu mới, không dùng `309/312` trong số đã tô để suy ra toàn bộ sách.
4. **Mẫu cố định:** 8 regression chương 2, `flowers/hoa`, chọn riêng thơ và mixed selection có thơ, lời bình, tên gốc, note nhiều đoạn, note lệch số, văn bản source đã đổi. Khi patch scope, kiểm tra em dash, br và Unicode, cùng nguồn chọn vắt ranh giới. Mỗi highlight phải nằm trong passage trả về.
5. **Chốt phạm vi:** commit riêng theo từng mục hoặc từng thay đổi dữ liệu gắn với code sinh nó. Giữ báo cáo ngắn đi kèm SHA/runtime, artifact và bằng chứng. Nếu một mục còn thiếu evidence, ghi ca cụ thể và điều kiện để tiếp tục.

```powershell
$alignPython = 'D:/codex/2026-10-22/p/work/novel-alignment-runtime/Scripts/python.exe'
npm run typecheck
npx vitest run --maxWorkers=2
& $alignPython -m unittest discover -s scripts/align-novel -p 'test_*.py'
npm run build
```

Trình đọc local cần trỏ vào **artifact đang thử**. Từ repo root chạy hai terminal:

```powershell
# Terminal 1. Đổi đường dẫn thành artifact đang thử.
$env:NOVEL_ALIGNMENT_DIR = 'D:/codex/2026-10-22/p/work/pilot/phr24'
npm run dev -- --port 3011
```

```powershell
# Terminal 2
$env:BASE_URL = 'http://127.0.0.1:3011'
$env:CONTEXTUAL_PREVIEW = '1'
npx playwright test --config playwright.alignment.config.ts --grep-invert 'downloaded lookup' --workers=2
```

Config dùng desktop Chromium, Pixel 7 Chromium và iPhone 13 WebKit. Chạy suite online local và báo số test thực chạy. Header/revision `409 stale` trong lượt thử là dấu hiệu kiểm tra source bindings trước. Đừng coi số skip do thiếu `CONTEXTUAL_PREVIEW` là đã pass. Nếu test timeout ở lần tải đầu, đọc lỗi, làm ấm server hoặc chạy lại ca bị timeout và ghi rõ.

## 8. Dựng artifact và phát hành khi đến bước đó

- **Patch consumer thuần:** dùng cùng artifact để so trước/sau. Nếu người dùng cho phát hành trong lượt thực hiện, build web đã kiểm thử và ghi runtime SHA.
- **Patch worker hoặc scope:** tạo output riêng cho chương đổi. Dùng `scripts/align-novel/run.py` trên source đúng version. Để bảo toàn dữ liệu Claude đã gắn, đọc `graft_pipeline_change.py`, `relabel_after_graft.py` và `map_labelled_pairs.py`. Hướng đã dùng là chạy baseline và candidate trên cùng input, chuyển các group thay đổi sang bản đầy đủ, xác minh chỗ nhận label theo đúng cả hai span, rồi map lại. Chạy một aligner mỗi lần để hạn chế RAM. Trường hợp label rơi, trùng hoặc text đổi, ghi rõ và xét lại thay vì chép qua theo ID.
- Đối chiếu artifact trước/sau theo chapter, revision, versionId, canonical text/hash, source/target spans, thơ/rendering/note/labels, kích thước và checksum. Rebuild cho scope thay đổi phải xét lại word links, phrase pairs và clause pairs. Kiểm tra không kéo nội dung vượt section hoặc làm mất lớp đã gắn riêng.
- Công cụ chuẩn bị input và output xem `scripts/align-novel/README.md`. Tool graft dùng thứ tự `PUBLISHED_DIR OLD_BASE_DIR NEW_BASE_DIR OUT_DIR CHAPTER...`. Tool relabel dùng `PUBLISHED_DIR GRAFT_DIR LABELS_DIR OUT_LABELS_DIR CHAPTER...`. Đọc cách dùng của `map_labelled_pairs.py` trước khi áp dụng. Tách output xây dựng với baseline.
- Publish dữ liệu qua queue/lease/worker hiện có. `worker.ts --prepared PREPARED_DIR --python PYTHON_EXE --cache MODEL_CACHE --max N` kiểm prepared artifact với source pair đang xuất bản và có thể rebuild nếu mismatch. Xác định mismatch trước khi chạy để làm rõ chương nào sẽ được dựng lại. Upload `chapter-N.json` cho các chương đổi. Sidecar `.glossary.json` lưu riêng.
- **Production theo chỉ dẫn người dùng tại lượt thực hiện.** Người dùng từng cho phép deploy sau local checks và từng yêu cầu một lượt phát hành bỏ xác minh production. Khi chỉ dẫn hiện hành giới hạn post-deploy checks, tuân thủ giới hạn đó và báo chính xác phần đã làm. Phân biệt push, build, deploy READY, publish artifact và truy vấn thực tế. Các kiểm tra local trong file này phục vụ thử nghiệm và code review.
- Project Vercel ghi trong manifest `prj_27Chl3Ar8lsZ45JZg2P2gBqpGT3X`, Supabase `zoglmjnkmiwnbvmjfpts`. Dùng project đã liên kết và kiểm target trước khi thao tác. Keys chỉ đi qua cấu hình env đã có. Giữ job GitHub hourly và các bản dữ liệu dùng để rollback theo quy trình của repo.
- Báo cáo phát hành ghi commit web, worker, SHA/size artifact đã đổi và test thực chạy. Commit chỉ cập nhật báo cáo không cần phát hành lại web.

## Prompt có thể gửi cùng file

> Dùng file này để tiếp tục repo Truyền kỳ mạn lục từ mốc Git đã ghi. Áp dụng Superpowers Executing Plans, Systematic Debugging, TDD và Verification Before Completion, dùng Context7 cho tài liệu phiên bản và Ponytail Full cho patch nhỏ. Làm tuần tự ba mục và lưu kết quả local trước/sau. Giữ các thay đổi Claude Code đã làm, nguồn sách, model pin và guard thơ. Đầu tiên hãy tái hiện chương 20 và khoanh lại đúng vế, sau đó xử lý đối ứng cả cụm so với từng từ, cuối cùng mở rộng tên/chức danh/điển cố có evidence và giữ cặp mơ hồ riêng. Báo số đo riêng cho tô đúng đủ, tô thiếu, context đúng và tô sai. Làm phần phát hành theo chỉ dẫn hiện hành của tôi.
