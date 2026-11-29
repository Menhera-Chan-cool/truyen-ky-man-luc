"use client";
import { useEffect, useState } from "react";
import { Download, Search, X } from "lucide-react";
import { Panel } from "./Ui";
import { readPreference, writePreference } from "../lib/db";
import {
  parseSavedLookups,
  SAVED_LOOKUPS_KEY,
  savedLookupsToCsv,
  type SavedLookup,
} from "../lib/reader-extras";
import type { LookupRequest } from "../lib/novel-lookup";
import type { Book, Locale } from "../lib/types";

export default function SavedLookupsPanel({
  locale,
  chapterId,
  revision,
  book,
  onClose,
  onOpenLookup,
  onNavigate,
}: {
  locale: Locale;
  chapterId: string;
  revision: number;
  book: Book;
  onClose: () => void;
  onOpenLookup: (req: LookupRequest) => void;
  onNavigate: (href: string) => void;
}) {
  const [items, setItems] = useState<SavedLookup[]>([]);
  const [query, setQuery] = useState("");
  const L = (vi: string, en: string) => (locale === "vi" ? vi : en);
  useEffect(() => {
    let disposed = false;
    void readPreference(SAVED_LOOKUPS_KEY)
      .then((v) => {
        if (!disposed) setItems(parseSavedLookups(v));
      })
      .catch(() => {});
    return () => {
      disposed = true;
    };
  }, []);
  function remove(id: string) {
    const next = items.filter((x) => x.id !== id);
    setItems(next);
    void writePreference(SAVED_LOOKUPS_KEY, next).catch(() => {});
  }
  function exportCsv() {
    const blob = new Blob([savedLookupsToCsv(items)], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "truyen-ky-man-luc-saved-lookups.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const q = query.trim().toLowerCase();
  const visible = q
    ? items.filter(
        (x) =>
          x.source.toLowerCase().includes(q) ||
          x.target.toLowerCase().includes(q),
      )
    : items;
  const chapterTitle = (id: string, loc: Locale) => {
    const c = book.chapters.find((x) => x.id === id);
    return (c?.[loc]?.title || c?.vi?.title || c?.en?.title || id).trim();
  };
  return (
    <Panel
      title={L("Sổ tay đã lưu", "Saved lookups")}
      onClose={onClose}
      closeLabel={L("Đóng", "Close")}
    >
      {items.length > 0 && (
        <div className="button-row" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className="secondary-button"
            onClick={exportCsv}
          >
            <Download size={15} />
            {L("Xuất CSV / Anki", "Export CSV / Anki")} ({items.length})
          </button>
        </div>
      )}
      {items.length > 5 && (
        <label className="search-field" style={{ marginBottom: 12 }}>
          <Search size={15} />
          <input
            aria-label={L("Tìm câu đã lưu", "Search saved lookups")}
            placeholder={L("Tìm trong sổ tay…", "Filter saved lookups…")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      )}
      {!items.length && (
        <p className="muted">
          {L(
            "Chưa có mục nào được lưu. Khi tra một câu hoặc cụm từ, bấm nút Lưu để ghi vào sổ tay.",
            "No saved lookups yet. Select any sentence or phrase and tap Save to keep it here.",
          )}
        </p>
      )}
      {visible.length > 0 && (
        <div className="lookup-saved">
          {visible.map((item) => (
            <div className="lookup-saved-item" key={item.id}>
              <button
                type="button"
                className="lookup-saved-open"
                onClick={() => {
                  if (
                    item.chapterId === chapterId &&
                    item.locale === locale &&
                    item.revision === revision
                  ) {
                    onOpenLookup({
                      chapterId: item.chapterId,
                      locale: item.locale,
                      revision: item.revision,
                      start: item.start,
                      end: item.end,
                      text: item.source,
                    });
                  } else {
                    onClose();
                    onNavigate(`/${item.locale}/read/${item.chapterId}`);
                  }
                }}
              >
                <span>
                  {item.source.length > 100
                    ? item.source.slice(0, 100) + "…"
                    : item.source}
                </span>
                <small>
                  {item.target.length > 120
                    ? item.target.slice(0, 120) + "…"
                    : item.target}
                </small>
                <small>
                  {item.locale.toUpperCase()} →{" "}
                  {item.locale === "vi" ? "EN" : "VI"} ·{" "}
                  {chapterTitle(item.chapterId, item.locale)}
                </small>
              </button>
              <button
                type="button"
                className="lookup-saved-remove"
                aria-label={L("Xóa", "Remove")}
                onClick={() => remove(item.id)}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
