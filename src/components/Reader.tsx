"use client";
import "@fontsource-variable/lora";
import "@fontsource-variable/merriweather";
import "@fontsource-variable/inter";
import "@fontsource-variable/roboto";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource/opendyslexic/400.css";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import {
  Menu,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  BookOpen,
  Bookmark,
  BookmarkPlus,
  Search,
  Settings,
  Maximize,
  Minimize,
  Play,
  Pause,
  Square,
  Volume2,
  ArrowDown,
  Headphones,
  X,
  Copy,
  Languages,
  Quote,
  Highlighter,
  Trash2,
  ImageIcon,
  Download,
  FileText,
  ExternalLink,
  MoreHorizontal,
} from "lucide-react";
import type {
  Annotation,
  Book,
  Locale,
  Progress,
  ReaderSettings,
  PdfPosition,
  ListeningProgress,
} from "../lib/types";
import { defaultSettings } from "../lib/types";
import HeadingFontFaces,{headingFontStyle} from "./HeadingFontFaces";
import {headingFontId} from "../lib/heading-fonts";
import {
  tx,
  resolveAnchor,
  missingChapterTitle,
} from "../lib/content";
import {
  readSettings,
  writeSettings,
  readProgress,
  writeProgress,
  readAnnotations,
  saveAnnotation,
  deleteAnnotation,
  restoreDeviceBackup,
  readListening,
  writeListening,
  readPreference,
  writePreference,
  readRecent,
  recordRecent,
} from "../lib/db";
import {
  annotationColors,
  contrastText,
  countPages,
  normalizeSettings,
  rangeFromOffsets,
  selectionAnchor,
  snapSelectionToWords,
  readerPalette,
  readerFonts,
  visibleTextOffset,
} from "../lib/reader";
import { IconButton, LanguageLinks, Panel } from "./Ui";
import ReaderSettingsPanel from "./ReaderSettings";
import { createProgressSaver } from "../lib/progress-saver";
import {
  findBookText,
  prepareBookTextAsync,
  type SearchChapter,
  type SearchMatch,
} from "../lib/book-search";
import Soundscape from "./Soundscape";
import dynamic from "next/dynamic";
const PdfViewer=dynamic(()=>import("./PdfViewer"));
import {loadNovelLookup} from '../lib/reader-modules';
const NovelLookup=dynamic(loadNovelLookup);
const SavedLookupsPanel=dynamic(()=>import("./SavedLookupsPanel"));
import type {LookupRequest,ComparisonFocus} from "../lib/novel-lookup";
import { useSpeech } from "./useSpeech";
import {voiceMatchesLocale} from "../lib/speech-voices";
import type { ReaderBackup } from "../lib/reader-backup";
import { decorateFootnotes } from "../lib/footnotes";
import { BookFlip } from "../lib/book-flip";
import { usePersonalFont } from "../lib/personal-fonts";
import {
  parsePronunciations,
  type PronunciationRule,
  type RecentPlace,
  parsePageInput,
} from "../lib/reader-extras";
import PronunciationEditor from "./PronunciationEditor";
import ReaderGuide from "./ReaderGuide";
import ParallelReader from "./ParallelReader";
import OfflineDownloads from "./OfflineDownloads";

type Selection = {
  start: number;
  end: number;
  text: string;
  left: number;
  top: number;
};
type HighlightWindow = Window & {
  Highlight?: new (...ranges: Range[]) => unknown;
};
type FragmentPosition = {
  context: string;
  offset: number;
  top: number;
  left: number;
  page: number;
  layout: string;
  lineTop?: number;
  reference: number;
};
function paperEdge(rect: DOMRect | undefined, x: number, y: number) {
  if (
    !rect ||
    x < rect.left ||
    x > rect.right ||
    y < rect.top ||
    y > rect.bottom
  )
    return 0;
  return x <= rect.left + 48 ? -1 : x >= rect.right - 48 ? 1 : 0;
}
type HighlightCSS = typeof CSS & { highlights?: Map<string, unknown> };
export default function Reader({
  book,
  locale,
  chapterId: initialChapterId,
  initialSettings = defaultSettings,
  offline = false,
}: {
  book: Book;
  locale: Locale;
  chapterId: string;
  initialSettings?: ReaderSettings;
  offline?: boolean;
}) {
  const autoSpeedId = useId();
  const pathname = usePathname(),
    routeParams = useSearchParams();
  const routeChapterId = offline
    ? (routeParams.get("chapter") ?? initialChapterId)
    : pathname?.split("/").at(-1);
  const chapter =
    book.chapters.find((c) => c.id === routeChapterId) ??
    book.chapters.find((c) => c.id === initialChapterId)!;
  const chapterId = chapter.id;
  const edition = chapter[locale];
  const revision = edition?.revision ?? 0;
  const [settings, setSettings] = useState<ReaderSettings>({
      ...initialSettings,
    }),
    [ready, setReady] = useState(false),
    [sidebar, setSidebar] = useState<boolean | null>(null),
    [tab, setTab] = useState<"contents" | "notes" | "search">("contents");
  const [query, setQuery] = useState(""),
    [annotations, setAnnotations] = useState<Annotation[]>([]),
    [kind, setKind] = useState("all"),
    [color, setColor] = useState(""),
    [currentOnly, setCurrentOnly] = useState(true);
  const [searchRequested, setSearchRequested] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [preparedSearch, setPreparedSearch] = useState<{
    book: Book;
    locale: Locale;
    index: Awaited<ReturnType<typeof prepareBookTextAsync>>;
    failed: boolean;
  } | null>(null);
  const [panel, setPanel] = useState<
      | "settings"
      | "voice"
      | "sound"
      | "scroll"
      | "tools"
      | "guide"
      | "recent"
      | "parallel"
      | "lookup"
      | "saved"
      | null
    >(null),
    [bilingualLoading, setBilingualLoading] = useState(false),
    [voiceQuery, setVoiceQuery] = useState(""),
    [auto, setAuto] = useState(false),
    [fullscreen, setFullscreen] = useState(false);
  const [selection, setSelection] = useState<Selection | null>(null),
    [note, setNote] = useState(""),
    [quote, setQuote] = useState(""),
    [activeImage, setActiveImage] = useState<{
      src: string;
      alt: string;
    } | null>(null),
    [imageOpen, setImageOpen] = useState(false);
  const [lookupRequest,setLookupRequest]=useState<LookupRequest|null>(null);
  const [comparisonFocus,setComparisonFocus]=useState<ComparisonFocus>();
  const [page, setPage] = useState(0),
    [pages, setPages] = useState(1),
    [viewportWidth, setViewportWidth] = useState(780),
    [mobile, setMobile] = useState(false),
    [ratio, setRatio] = useState(0),
    [message, setMessage] = useState(""),
    [pdfText, setPdfText] = useState("");
  const [pdfPosition, setPdfPosition] = useState<PdfPosition>({
    page: 1,
    zoom: 1,
  });
  const [pdfRenderedPage, setPdfRenderedPage] = useState(0);
  const [layoutVersion, setLayoutVersion] = useState(0);
  const [deviceVersion, setDeviceVersion] = useState(0);
  const [bookWide, setBookWide] = useState(false),
    [leaves, setLeaves] = useState(1);
  const bookPaper = useRef<HTMLDivElement>(null),
    physicalFlip = useRef<BookFlip | null>(null),
    ebookSidebar = useRef<boolean | null>(null);
  const turnRef = useRef<(direction: number, animate?: boolean) => void>(
    () => {},
  );
  const touchTurns = useRef<number[]>([]);
  const queuedChapter=useRef<{id:string;edge:"start"|"end"}|null>(null),drainTouchTurns=useRef<()=>void>(()=>{});
  const nextSpeech = useRef<{
    id: string;
    locale: Locale;
    revision: number;
  } | null>(null);
  const pendingVisit = useRef<RecentPlace | null>(null);
  const [recentPlaces, setRecentPlaces] = useState<RecentPlace[]>([]),
    [pageInput, setPageInput] = useState("1"),
    [pageError, setPageError] = useState(""),
    [guideHint, setGuideHint] = useState(false);
  useEffect(() => {
    let active = true;
    void readPreference("reader-help-seen")
      .then((seen) => {
        if (active) setGuideHint(!seen);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (panel === "recent")
      void readRecent()
        .then(setRecentPlaces)
        .catch(() =>
          notify(
            L(
              "Không đọc được lịch sử vị trí.",
              "Unable to read recent positions.",
            ),
          ),
        );
  }, [panel]);
  const [pronunciations, setPronunciations] = useState<PronunciationRule[]>([]);
  useEffect(() => {
    let cancelled = false;
    nextSpeech.current = null;
    void readPreference("pronunciation:" + locale)
      .then((value) => {
        if (!cancelled) setPronunciations(parsePronunciations(value ?? []));
      })
      .catch(() => {
        if (!cancelled) setPronunciations([]);
      });
    return () => {
      cancelled = true;
    };
  }, [locale, deviceVersion]);
  const pendingBookEdge = useRef<{
    id: string;
    locale: Locale;
    edge: "start" | "end";
  } | null>(null);
  const gesture = useRef<{
      x: number;
      y: number;
      time: number;
      id: number;
      edge: number;
      tapEdge: number;
      direction: number;
      preview: boolean;
      lastX: number;
      lastTime: number;
      velocity: number;
    } | null>(null),
    suppressBookClick = useRef(0),
    lastBookPointer = useRef<{
      x: number;
      y: number;
      startX: number;
      startY: number;
    } | null>(null);
  const [bookControlsVisible, setBookControlsVisible] = useState(true),
    [bookControlActivity, setBookControlActivity] = useState(0);
  const bookFooter = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null),
    windowRef = useRef<HTMLDivElement>(null),
    contentRef = useRef<HTMLElement>(null),
    quoteDialog = useRef<HTMLDialogElement>(null),
    imageDialog = useRef<HTMLDialogElement>(null);
  const restored = useRef(false),
    initialProgress = useRef<Progress | undefined>(undefined),
    ratioRef = useRef(0),
    pageRef = useRef(0);
  const reflowPage = useRef<{ page: number; pages: number } | null>(null);
  const fontSettling = useRef(false);
  const anchorRef = useRef<number | undefined>(undefined),
    layoutAnchor = useRef<number | undefined>(undefined),
    pendingAnchor = useRef<number | undefined>(undefined),
    lastLayout = useRef(""),
    lastAnchorTime = useRef(0);
  const pendingNote = useRef<Annotation | null>(null),
    restoringBackup = useRef(false);
  const lastFragment = useRef("");
  const [footnoteReturn, setFootnoteReturn] = useState<FragmentPosition | null>(null);
  const sidebarList = useRef<HTMLDivElement>(null);
  const pendingSearch = useRef<SearchMatch | null>(null);
  const [pendingListening, setPendingListening] =
    useState<ListeningProgress | null>(null);
  const [listening, setListening] = useState<ListeningProgress>();
  const pdfPositionRef = useRef<PdfPosition>({ page: 1, zoom: 1 });
  const contextKey = `${locale}:${chapterId}:${revision}`,
    activeContext = useRef(contextKey);
  activeContext.current = contextKey;
  useEffect(()=>{setLookupRequest(null);setComparisonFocus(undefined);setPanel(p=>p==='lookup'?null:p);},[chapterId,locale,revision]);
  const captureRef = useRef<() => number | undefined>(() => undefined);
  const revealRef = useRef<(offset: number, center?: boolean) => void>(
    () => {},
  );
  const L = (vi: string, en: string) => tx(locale, vi, en);
  const notify = useCallback((text: string) => setMessage(text), []);
  const closePanel = useCallback(() => setPanel(null), []);
  const progressSaver = useMemo(
    () =>
      createProgressSaver((progress) => {
        const anchor =
          activeContext.current === contextKey
            ? captureRef.current()
            : progress.anchor;
        return writeProgress(locale, {
          ...progress,
          ...(anchor === undefined ? {} : { anchor }),
        });
      }),
    [locale, chapterId, revision],
  );
  const listeningSaver = useMemo(
    () =>
      createProgressSaver<ListeningProgress>(async (value) => {
        try {
          await writeListening(value);
          setListening(value);
        } catch (error) {
          notify(
            L(
              "Không lưu được chỗ nghe trên thiết bị.",
              "Unable to save the listening position on this device.",
            ),
          );
          throw error;
        }
      }),
    [locale, chapterId, revision],
  );
  const checkpoint = useCallback(
    (offset: number, completed: boolean, plain: boolean) => {
      if (activeContext.current !== contextKey || restoringBackup.current)
        return;
      if (edition?.kind === "pdf" && !plain) return;
      listeningSaver.schedule({
        locale,
        chapterId,
        revision,
        offset,
        completed,
        ...(edition?.kind === "pdf"
          ? { pdfPage: pdfPositionRef.current.page }
          : {}),
      });
      if (completed) void listeningSaver.flush().catch(() => {});
    },
    [contextKey, locale, chapterId, revision, listeningSaver, edition?.kind],
  );
  useEffect(() => {
    const flush = () => {
      void progressSaver.flush().catch(() => {});
      void listeningSaver.flush().catch(() => {});
    };
    const visibility = () => {
      if (document.hidden) flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("freeze", flush);
    return () => {
      flush();
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("freeze", flush);
    };
  }, [progressSaver, listeningSaver]);
  const onPdfText = useCallback((text: string, page?: number) => {
    setPdfText(text);
    setPdfRenderedPage(page ?? 0);
  }, []);
  const followSpeech = useCallback(
    (offset: number) => revealRef.current(offset, true),
    [],
  );
  const speech = useSpeech(
    contentRef,
    locale,
    settings.rate,
    settings.voice,
    notify,
    followSpeech,
    settings.shortPauses,
    checkpoint,
    {
      pronunciations,
      onComplete: () => {
        if (!settings.autoNext || chapter[locale]?.kind === "pdf") return;
        const target = book.chapters
          .slice(book.chapters.findIndex((c) => c.id === chapterId) + 1)
          .find((c) => c[locale]?.kind !== "illustration");
        if (!target) return;
        const content = target[locale];
        if (!content || content.kind === "pdf") {
          notify(
            L(
              "Chương kế chưa có bản văn bản để nghe ở ngôn ngữ này.",
              "The next chapter has no text edition to continue in this language.",
            ),
          );
          return;
        }
        go(target.id, "start", false);
        nextSpeech.current = {
          id: target.id,
          locale,
          revision: content.revision,
        };
      },
    },
  );
  const onPdfPosition = useCallback(
    (value: PdfPosition) => {
      const old = pdfPositionRef.current;
      if (old.page !== value.page || old.zoom !== value.zoom) {
        speech.stop();
        void listeningSaver.flush().catch(() => {});
        setPdfText("");
        setPdfRenderedPage(0);
      }
      pdfPositionRef.current = value;
      setPdfPosition((prev) =>
        prev.page === value.page && prev.zoom === value.zoom ? prev : value,
      );
      if (restored.current && !restoringBackup.current) {
        progressSaver.schedule({
          chapterId,
          revision,
          ratio: ratioRef.current,
          page: 0,
          pdfPage: value.page,
          pdfZoom: value.zoom,
        });
        void progressSaver.flush().catch(() => {});
      }
    },
    [chapterId, revision, progressSaver, speech.stop],
  );
  const availableVoices = speech.voices.filter((v) =>
    voiceMatchesLocale(v,locale),
  );
  const theme = readerPalette(settings);
  const personalFamily = usePersonalFont(settings.font, notify);
  const isPdf = edition?.kind === "pdf";
  const bookLayout = settings.layout === "book" && !!edition && !isPdf;
  useLayoutEffect(() => {
    if (!isPdf && contentRef.current)
      decorateFootnotes(contentRef.current, locale, chapterId);
  }, [edition, isPdf, locale, chapterId, bookLayout]);
  const paged = (bookLayout || settings.mode !== "scroll") && !isPdf;
  const double = bookLayout ? bookWide : settings.mode === "double" && !mobile;
  const jumpCount = bookLayout ? leaves : pages,
    jumpStride = bookLayout && double ? 2 : 1;
  const bookControlsHidden = bookLayout && mobile && !bookControlsVisible;
  function wakeBookControls() {
    setBookControlsVisible(true);
    setBookControlActivity((value) => value + 1);
  }
  useEffect(() => {
    if (!bookLayout || !mobile || panel || sidebar || selection || imageOpen) {
      setBookControlsVisible(true);
      return;
    }
    const timer = window.setTimeout(() => {
      if (
        !bookFooter.current?.querySelector(":focus-visible") &&
        !gesture.current
      )
        setBookControlsVisible(false);
    }, 3000);
    return () => clearTimeout(timer);
  }, [
    bookLayout,
    mobile,
    panel,
    sidebar,
    selection,
    imageOpen,
    bookControlActivity,
  ]);
  useEffect(() => {
    const cancel = () => {
      touchTurns.current = [];
      queuedChapter.current=null;
      gesture.current = null;
      bookPaper.current?.removeAttribute("data-dragging");
      physicalFlip.current?.cancel();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    document.addEventListener("visibilitychange", cancel);
    document.addEventListener("freeze", cancel);
    window.addEventListener("pagehide", cancel);
    window.addEventListener("popstate", cancel);
    document.addEventListener("keydown", key);
    return () => {
      touchTurns.current = [];
      queuedChapter.current=null;
      gesture.current = null;
      bookPaper.current?.removeAttribute("data-dragging");
      physicalFlip.current?.cancel();
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
      document.removeEventListener("visibilitychange", cancel);
      document.removeEventListener("freeze", cancel);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("popstate", cancel);
      document.removeEventListener("keydown", key);
    };
  }, [bookLayout, locale]);
  drainTouchTurns.current=()=>{
    if(!bookLayout||!ready||!restored.current||document.hidden||!bookPaper.current||bookPaper.current.hasAttribute("data-flipping"))return;
    const visit=queuedChapter.current;
    if(visit){
      queuedChapter.current=null;
      // Taps received after a chapter request belong to its destination.
      const following=touchTurns.current.splice(0);go(visit.id,visit.edge);touchTurns.current.push(...following);return;
    }
    while(restored.current&&touchTurns.current.length)
      turnRef.current(touchTurns.current.shift()!,touchTurns.current.length===0);
  };
  useEffect(() => {
    if (!bookLayout) {
      touchTurns.current = [];
      queuedChapter.current=null;
      return;
    }
    if (!ready || !restored.current || (!touchTurns.current.length&&!queuedChapter.current)) return;
    const frame = requestAnimationFrame(() => drainTouchTurns.current());
    return () => cancelAnimationFrame(frame);
  }, [bookLayout, ready, chapterId, page, layoutVersion]);
  useLayoutEffect(() => {
    if (bookLayout) setSidebar(false);
  }, [bookLayout]);
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!bookLayout || !node) return;
    const measure = () => setBookWide(node.clientWidth >= 900);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [bookLayout]);
  useLayoutEffect(() => {
    if (!bookLayout || settings.theme === "eink" || !bookPaper.current) return;
    const flip = new BookFlip(bookPaper.current, double,()=>drainTouchTurns.current());
    physicalFlip.current = flip;
    return () => {
      flip.dispose();
      physicalFlip.current = null;
    };
  }, [
    bookLayout,
    double,
    locale,
    settings.font,
    settings.fontSize,
    settings.lineHeight,
    settings.width,
    settings.align,
    settings.theme,
    settings.background,
    settings.foreground,
    settings.accent,
    personalFamily,
    book.meta[locale].headingFont,
  ]);
  useLayoutEffect(() => {
    if (bookLayout && ready && restored.current)
      physicalFlip.current?.commit(`${chapterId}:${page}`);
  }, [bookLayout, chapterId, page, ready, layoutVersion]);
  function captureAnchor() {
    if (isPdf || !restored.current) return anchorRef.current;
    const root = contentRef.current,
      viewport = paged ? windowRef.current : scrollRef.current;
    if (root && viewport)
      anchorRef.current =
        visibleTextOffset(root, viewport.getBoundingClientRect(), paged) ??
        anchorRef.current;
    return anchorRef.current;
  }
  captureRef.current = captureAnchor;
  function revealRect(rect: DOMRect, center = false) {
    if (paged && windowRef.current && contentRef.current) {
      const viewport = windowRef.current,
        width = viewport.getBoundingClientRect().width;
      const transform = getComputedStyle(contentRef.current).transform;
      const translate =
        transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m41;
      const total = countPages(contentRef.current.scrollWidth, width, 48);
      setLeaves(
        double
          ? countPages(contentRef.current.scrollWidth, (width - 48) / 2, 48)
          : total,
      );
      const target = Math.max(
        0,
        Math.min(
          total - 1,
          Math.floor(
            (rect.left -
              viewport.getBoundingClientRect().left -
              translate +
              1) /
              (width + 48),
          ),
        ),
      );
      viewport.scrollLeft = 0;
      pageRef.current = target;
      setViewportWidth(width);
      setPages(total);
      setPage(target);
      return total;
    } else if (scrollRef.current) {
      const scroll = scrollRef.current;
      scroll.scrollTop +=
        rect.top -
        scroll.getBoundingClientRect().top -
        (center ? scroll.clientHeight * 0.4 : 8);
    }
  }
  function revealOffset(offset: number, center = false) {
    const root = contentRef.current;
    if (!root) return;
    const at = Math.max(
      0,
      Math.min(offset, (root.textContent?.length ?? 1) - 1),
    );
    const range = rangeFromOffsets(root, at, at + 1);
    if (!range) return;
    if (windowRef.current) windowRef.current.scrollLeft = 0;
    const total = revealRect(range.getBoundingClientRect(), center);
    anchorRef.current = at;
    if (bookLayout || layoutAnchor.current !== undefined)
      layoutAnchor.current = at;
    if (total !== undefined)
      reflowPage.current = { page: pageRef.current, pages: total };
  }
  revealRef.current = revealOffset;
  function fragmentTarget(hash: string) {
    try {
      const target =
        hash && document.getElementById(decodeURIComponent(hash.slice(1)));
      return target && contentRef.current?.contains(target) ? target : null;
    } catch {
      return null;
    }
  }
  function focusReadingTarget(target: HTMLElement) {
    if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
  function revealFragment(hash: string) {
    const target = fragmentTarget(hash);
    if (!target) return false;
    if (restored.current) {
      if (windowRef.current) windowRef.current.scrollLeft = 0;
      revealRect(target.getBoundingClientRect());
      focusReadingTarget(target);
    }
    return true;
  }
  function fragmentLayout() {
    return [lastLayout.current, paged, bookLayout, fontFamily, settings.fontSize,
      settings.lineHeight, settings.width, settings.align].join("|");
  }
  function restoreFragmentPosition(saved: FragmentPosition) {
    setAuto(false);
    touchTurns.current = [];
    queuedChapter.current = null;
    physicalFlip.current?.cancel();
    revealOffset(saved.offset);
    const scroll = scrollRef.current, root = contentRef.current;
    // Keep exact pixels until layout changes; then restore the original text line.
    if (scroll && saved.layout === fragmentLayout() && Number.isFinite(saved.top) && Number.isFinite(saved.left)) {
      if (paged && Number.isSafeInteger(saved.page)) {
        pageRef.current = Math.max(0, Math.min(pages - 1, saved.page));
        setPage(pageRef.current);
        reflowPage.current = { page: pageRef.current, pages };
      }
      scroll.scrollTo({ top: saved.top, left: saved.left, behavior: "instant" });
    } else if (scroll && root && !paged && Number.isFinite(saved.lineTop)) {
      const rect = rangeFromOffsets(root, saved.offset, saved.offset + 1)?.getBoundingClientRect();
      if (rect) scroll.scrollTop += rect.top - scroll.getBoundingClientRect().top - saved.lineTop!;
    }
    const target = root?.querySelectorAll<HTMLElement>(".footnote-ref")[saved.reference] ??
      (root && rangeFromOffsets(root, saved.offset, saved.offset + 1)?.startContainer.parentElement);
    if (target) focusReadingTarget(target);
  }
  const position = book.chapters.findIndex((c) => c.id === chapterId);
  const previous = book.chapters[position - 1],
    next = book.chapters[position + 1];
  const style = {
    "--reader-bg": theme.background,
    "--reader-fg": theme.foreground,
    "--reader-accent": theme.accent,
    "--footnote-link":
      contrastText(theme.background) === "#ffffff" ? "#8ab4f8" : "#3366cc",
    "--button-ink": contrastText(theme.accent),
    colorScheme:
      contrastText(theme.background) === "#ffffff" ? "dark" : "light",
  } as CSSProperties;

  useEffect(() => {
    document.documentElement.lang = locale;
    setSidebar(settings.layout !== "book" && window.innerWidth >= 1000);
    const resize = () => setMobile(window.innerWidth < 760);
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [locale]);
  useEffect(() => {
    let cancelled = false;
    const boundary = pendingBookEdge.current;
    pendingBookEdge.current = null;
    const edgeProgress: Progress | undefined =
      boundary?.id === chapterId && boundary.locale === locale
        ? {
            chapterId,
            revision,
            ratio: boundary.edge === "end" ? 1 : 0,
            page: 0,
          }
        : undefined;
    restored.current = false;
    initialProgress.current = edgeProgress;
    anchorRef.current = undefined;
    layoutAnchor.current = undefined;
    pendingAnchor.current = undefined;
    lastLayout.current = "";
    reflowPage.current = null;
    setReady(false);
    setSelection(null);
    setActiveImage(null);
    setPdfText("");
    setAuto(false);
    setPage(0);
    speech.stop();
    Promise.all([
      readSettings(),
      readProgress(locale, chapterId),
      readAnnotations(),
      readListening(locale),
    ])
      .then(([saved, progress, notes, heard]) => {
        if (cancelled) return;
        setSettings(normalizeSettings(saved ?? initialSettings));
        const valid =
          edgeProgress ??
          (progress?.revision === revision ? progress : undefined);
        initialProgress.current = valid;
        anchorRef.current = valid?.anchor;
        const pdf = { page: valid?.pdfPage ?? 1, zoom: valid?.pdfZoom ?? 1 };
        pdfPositionRef.current = pdf;
        setPdfPosition(pdf);
        setAnnotations(notes);
        setListening(heard);
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setReady(true);
          notify(
            L(
              "Không lưu được trên thiết bị. Hãy kiểm tra chế độ riêng tư của trình duyệt.",
              "Device storage is unavailable. Check your browser privacy settings.",
            ),
          );
        }
      });
    return () => {
      cancelled = true;
      speech.stop();
    };
    // Speech must stop on edition changes, not on every toolbar render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId, locale, revision, deviceVersion]);
  useEffect(() => {
    if (!sidebar || tab !== "contents" || query) return;
    const list = sidebarList.current,
      active = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !active) return;
    const a = active.getBoundingClientRect(),
      r = list.getBoundingClientRect();
    if (a.top < r.top) list.scrollTop += a.top - r.top;
    else if (a.bottom > r.bottom) list.scrollTop += a.bottom - r.bottom;
  }, [sidebar, tab, chapterId, query, locale]);
  useEffect(() => {
    if (ready)
      writeSettings(settings).catch(() =>
        notify(L("Không lưu được cài đặt.", "Unable to save settings.")),
      );
  }, [settings, ready]);
  useEffect(() => {
    if (!ready) return;
    let raf = 0;
    let cancelled = false;
    fontSettling.current = true;
    const restore = (fontChanged = false) => {
      if (cancelled) return;
      const viewport = windowRef.current;
      const content = contentRef.current;
      const width = viewport?.getBoundingClientRect().width ?? 0;
      const total =
        paged && viewport && content
          ? countPages(content.scrollWidth, width, 48)
          : 1;
      if (viewport && content) {
        const layout = `${width}:${viewport.clientHeight}:${content.scrollWidth}:${content.scrollHeight}`;
        if (
          restored.current &&
          lastLayout.current &&
          (fontChanged || lastLayout.current !== layout) &&
          !isPdf
        ) {
          initialProgress.current = {
            chapterId,
            revision,
            ratio: ratioRef.current,
            page: pageRef.current,
          };
          pendingAnchor.current = layoutAnchor.current ?? anchorRef.current;
          restored.current = false;
        }
        lastLayout.current = layout;
        setViewportWidth(width);
        setPages(total);
        setLeaves(
          double
            ? countPages(content.scrollWidth, (width - 48) / 2, 48)
            : total,
        );
      }
      if (!restored.current) {
        const progress = initialProgress.current;
        const r = progress?.ratio ?? 0;
        ratioRef.current = r;
        setRatio(r);
        const anchor = pendingAnchor.current ?? progress?.anchor;
        if (anchor !== undefined && !isPdf) revealOffset(anchor);
        else if (paged && viewport && content) {
          const target = Math.round(
            r * Math.max(0, countPages(content.scrollWidth, width, 48) - 1),
          );
          pageRef.current = target;
          setPage(target);
        } else if (scrollRef.current)
          scrollRef.current.scrollTop =
            r *
            (scrollRef.current.scrollHeight - scrollRef.current.clientHeight);
        restored.current = true;
        reflowPage.current = paged
          ? { page: pageRef.current, pages: total }
          : null;
        pendingAnchor.current = undefined;
        if (anchor !== undefined) anchorRef.current = anchor;
        setLayoutVersion((v) => v + 1);
        if (edition)
          writeProgress(locale, {
            chapterId,
            ratio: r,
            page: progress?.page ?? 0,
            revision,
            ...(anchorRef.current === undefined
              ? {}
              : { anchor: anchorRef.current }),
            ...(isPdf
              ? {
                  pdfPage: pdfPositionRef.current.page,
                  pdfZoom: pdfPositionRef.current.zoom,
                }
              : {}),
          }).catch(() => {});
      }
    };
    const queueRestore = (fontChanged = false) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        raf = requestAnimationFrame(() => {
          if (cancelled) return;
          restore(fontChanged);
          if (fontChanged) fontSettling.current = false;
        });
      });
    };
    // Font downloads must not block fallback layout or later reading progress.
    queueRestore();
    const font =
      contentRef.current && getComputedStyle(contentRef.current).fontFamily;
    Promise.resolve(
      font ? document.fonts.load(`${settings.fontSize}px ${font}`) : undefined,
    )
      .catch(() => {})
      .then(() => document.fonts.ready)
      .then(() => {
        if (!cancelled) {
          queueRestore(true);
        }
      });
    const observer = new ResizeObserver(() => restore());
    if (windowRef.current) observer.observe(windowRef.current);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => {
      cancelled = true;
      fontSettling.current = false;
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [
    ready,
    paged,
    double,
    settings.fontSize,
    settings.lineHeight,
    settings.width,
    settings.font,
    personalFamily,
    edition,
    chapterId,
    locale,
    revision,
    settings.align,
    bookLayout,
    book.meta[locale].headingFont,
  ]);
  useLayoutEffect(() => {
    pageRef.current = page;
    if (!ready || !restored.current || !paged || !edition) return;
    const r = pages > 1 ? page / (pages - 1) : 0;
    ratioRef.current = r;
    setRatio(r);
    // Keep a revealed word through reflow, but capture manual page turns before the next paint.
    const fromReflow =
      reflowPage.current?.page === page && reflowPage.current.pages === pages;
    reflowPage.current = null;
    const anchor =
      fromReflow && anchorRef.current !== undefined
        ? anchorRef.current
        : captureAnchor();
    writeProgress(locale, {
      chapterId,
      ratio: r,
      page,
      revision,
      ...(anchor === undefined ? {} : { anchor }),
    }).catch(() => {});
  }, [page, pages, paged, ready, locale, chapterId, revision]);
  useEffect(() => {
    setPage((p) => Math.min(p, Math.max(0, pages - 1)));
  }, [pages]);
  useEffect(() => {
    const apply = (event?: Event) => {
      if (!ready || !restored.current) return;
      const url = new URL(location.href);
      const atChapter = offline
        ? url.pathname === "/offline" && url.searchParams.get("chapter") === chapterId && (url.searchParams.get("locale") ?? "vi") === locale
        : url.pathname === `/${locale}/read/${chapterId}`;
      if (!atChapter) return;
      const key = contextKey + location.hash;
      if (lastFragment.current === key && event?.type !== "popstate") return;
      lastFragment.current = key;
      const state = window.history.state, saved = state?.bookReaderAnchor;
      setFootnoteReturn(state?.bookFootnoteReturn?.context === contextKey ? state.bookFootnoteReturn : null);
      if (saved?.context === contextKey && Number.isSafeInteger(saved.offset))
        restoreFragmentPosition(saved);
      else if (location.hash) revealFragment(location.hash);
    };
    apply();
    window.addEventListener("popstate", apply);
    window.addEventListener("hashchange", apply);
    return () => {
      window.removeEventListener("popstate", apply);
      window.removeEventListener("hashchange", apply);
    };
  }, [chapterId, locale, revision, ready, layoutVersion, paged, bookLayout, settings, personalFamily, offline]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 5500);
    return () => clearTimeout(timer);
  }, [message]);
  useEffect(() => {
    const handler = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", handler);
    return () => document.removeEventListener("fullscreenchange", handler);
  }, []);
  useEffect(() => {
    if (!quote) return;
    quoteDialog.current?.showModal();
    return () => quoteDialog.current?.close();
  }, [quote]);
  useEffect(() => {
    if (imageOpen) imageDialog.current?.showModal();
    return () => imageDialog.current?.close();
  }, [imageOpen]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    // While a mouse or pen button is held the browser is still extending the selection: it is widened to whole words when the button is released.
    // Touch and keyboard selections have no such moment, so they are widened once the selection has stayed the same for 180 ms.
    let held = false;
    const finish = () => {
      if (!contentRef.current) return;
      // A selection that starts or ends in the middle of a word takes the whole word; the change fires selectionchange again and is captured then.
      if (snapSelectionToWords(contentRef.current)) return;
      const selected = selectionAnchor(contentRef.current);
      if (!selected || !selected.text.trim()) return;
      setNote("");
      setSelection({
        ...selected,
        left: Math.max(
          12,
          Math.min(window.innerWidth - 350, selected.rect.left),
        ),
        top: Math.max(
          75,
          Math.min(window.innerHeight - 220, selected.rect.bottom + 10),
        ),
      });
    };
    const capture = () => {
      clearTimeout(timer);
      if (held) return;
      timer = setTimeout(finish, 180);
    };
    const down = (event: PointerEvent) => {
      held = event.pointerType === "mouse" || event.pointerType === "pen";
    };
    const release = () => {
      if (!held) return;
      held = false;
      clearTimeout(timer);
      timer = setTimeout(finish, 30);
    };
    const outside = (event: PointerEvent) => {
      if (
        !(event.target instanceof Element) ||
        event.target.closest(".selection-toolbar")
      )
        return;
      clearTimeout(timer);
      setSelection(null);
      if (!contentRef.current?.contains(event.target))
        window.getSelection()?.removeAllRanges();
    };
    document.addEventListener("selectionchange", capture);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("pointerup", release, true);
    document.addEventListener("pointercancel", release, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", capture);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("pointercancel", release, true);
    };
  }, []);
  useEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    const highlights = (CSS as HighlightCSS).highlights;
    const Highlight = (window as HighlightWindow).Highlight;
    if (!highlights || !Highlight) return;
    annotationColors.forEach((color, i) => {
      const ranges = annotations
        .filter(
          (a) =>
            a.locale === locale &&
            a.chapterId === chapterId &&
            !a.image &&
            (!isPdf || a.pdfPage === pdfRenderedPage) &&
            a.color === color,
        )
        .map((a) => resolveAnchor(a, revision, root.textContent ?? ""))
        .filter((x): x is [number, number] => !!x)
        .map(([s, e]) => rangeFromOffsets(root, s, e))
        .filter((x): x is Range => !!x);
      highlights.set(`note-${i}`, new Highlight(...ranges));
    });
    return () =>
      annotationColors.forEach((_, i) => highlights.delete(`note-${i}`));
  }, [annotations, chapterId, locale, revision, edition, pdfRenderedPage]);
  useEffect(() => {
    if (!auto || speech.playing || speech.paused) return;
    let frame = 0,
      last = 0,
      travel = 0;
    const pause = () => {
      cancelAnimationFrame(frame);
      last = 0;
      travel = 0;
      setAuto(false);
    };
    const visibility = () => {
      if (document.hidden) pause();
    };
    const run = (now: number) => {
      // Never advance unread text to catch up with a suspended or stalled frame.
      if (document.hidden || (last && now - last > 250)) {
        pause();
        return;
      }
      if (last) {
        const delta = ((now - last) / 1000) * settings.scrollSpeed;
        travel += delta;
        if (paged) {
          if (travel >= 180) {
            travel = 0;
            setPage((p) => Math.min(p + 1, pages - 1));
            if (pageRef.current >= pages - 1) setAuto(false);
          }
        } else if (scrollRef.current) {
          if (travel >= 1) {
            const pixels = Math.floor(travel);
            scrollRef.current.scrollTop += pixels;
            travel -= pixels;
          }
          if (
            scrollRef.current.scrollTop + scrollRef.current.clientHeight >=
            scrollRef.current.scrollHeight - 1
          )
            setAuto(false);
        }
      }
      last = now;
      frame = requestAnimationFrame(run);
    };
    if (document.hidden) {
      pause();
      return;
    }
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("freeze", pause);
    window.addEventListener("pagehide", pause);
    frame = requestAnimationFrame(run);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("freeze", pause);
      window.removeEventListener("pagehide", pause);
    };
  }, [auto, paged, pages, settings.scrollSpeed, speech.playing, speech.paused]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (restoringBackup.current) return;
      if ((e.target as HTMLElement).closest('dialog,[role="dialog"]')) return;
      if (e.key === "Escape" && !e.isComposing) {
        if ((e.target as HTMLElement).closest(".reader-sidebar"))
          document
            .querySelector<HTMLButtonElement>(".reader-location button")
            ?.focus();
        else if (
          (e.target as HTMLElement).closest(".selection-toolbar") &&
          contentRef.current
        )
          focusReadingTarget(contentRef.current);
        closePanel();
        setSelection(null);
        setActiveImage(null);
        setSidebar(false);
        return;
      }
      if (
        (e.target as HTMLElement).closest(
          'input,textarea,select,[contenteditable=true],dialog,[role="dialog"],.reader-panel',
        )
      )
        return;
      if (
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.isComposing ||
        !restored.current
      )
        return;
      if (e.key === "ArrowRight" && paged) {
        e.preventDefault();
        turnRef.current(1);
      }
      if (e.key === "ArrowLeft" && paged) {
        e.preventDefault();
        turnRef.current(-1);
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [paged, pages, closePanel]);
  function onScroll() {
    const node = scrollRef.current;
    if (
      !node ||
      paged ||
      !restored.current ||
      !edition ||
      restoringBackup.current
    )
      return;
    const r =
      node.scrollTop / Math.max(1, node.scrollHeight - node.clientHeight);
    ratioRef.current = r;
    if (Math.round(ratio * 100) !== Math.round(r * 100)) setRatio(r);
    if (layoutAnchor.current !== undefined && contentRef.current) {
      const at = layoutAnchor.current,
        rect = rangeFromOffsets(
          contentRef.current,
          at,
          at + 1,
        )?.getBoundingClientRect(),
        viewport = node.getBoundingClientRect();
      if (
        !rect ||
        rect.width <= 0 ||
        rect.bottom <= viewport.top ||
        rect.top >= viewport.bottom
      )
        layoutAnchor.current = undefined;
    }
    if (
      fontSettling.current ||
      performance.now() - lastAnchorTime.current > 150
    ) {
      captureAnchor();
      lastAnchorTime.current = performance.now();
    }
    progressSaver.schedule({
      chapterId,
      ratio: r,
      page: 0,
      revision,
      ...(anchorRef.current === undefined ? {} : { anchor: anchorRef.current }),
      ...(isPdf
        ? {
            pdfPage: pdfPositionRef.current.page,
            pdfZoom: pdfPositionRef.current.zoom,
          }
        : {}),
    });
  }
  function updateSettings(value: ReaderSettings) {
    if (!value.autoNext) nextSpeech.current = null;
    touchTurns.current = [];
    queuedChapter.current=null;
    gesture.current = null;
    physicalFlip.current?.cancel();
    if (value.layout !== settings.layout) {
      if (value.layout === "book") {
        ebookSidebar.current = sidebar;
        setSidebar(false);
      } else if (ebookSidebar.current !== null)
        setSidebar(ebookSidebar.current);
    }
    if (
      [
        "layout",
        "mode",
        "font",
        "fontSize",
        "lineHeight",
        "width",
        "align",
      ].some(
        (k) =>
          value[k as keyof ReaderSettings] !==
          settings[k as keyof ReaderSettings],
      )
    ) {
      initialProgress.current = {
        chapterId,
        revision,
        ratio: ratioRef.current,
        page: pageRef.current,
      };
      if (value.layout === settings.layout) layoutAnchor.current = undefined;
      const semantic = layoutAnchor.current;
      const range =
        semantic !== undefined && contentRef.current
          ? rangeFromOffsets(contentRef.current, semantic, semantic + 1)
          : null;
      const rect = range?.getBoundingClientRect(),
        viewport = (
          paged ? windowRef.current : scrollRef.current
        )?.getBoundingClientRect();
      const stillVisible =
        rect &&
        viewport &&
        rect.width > 0 &&
        rect.right > viewport.left &&
        rect.left < viewport.right &&
        rect.bottom > viewport.top &&
        rect.top < viewport.bottom;
      pendingAnchor.current = stillVisible ? semantic : captureAnchor();
      if (value.layout !== settings.layout)
        layoutAnchor.current = pendingAnchor.current;
      restored.current = false;
    }
    setSettings(normalizeSettings(value));
  }
  function toggleSpeech() {
    nextSpeech.current = null;
    setAuto(false);
    setMessage("");
    if (speech.playing) {
      speech.pause();
      void listeningSaver.flush().catch(() => {});
    } else if (speech.paused) speech.resume();
    else speech.speak(isPdf ? pdfText : undefined, undefined, isPdf);
  }
  function togglePanel(value: typeof panel) {
    if(value==='parallel')setComparisonFocus(undefined);
    if (value === "tools") {
      setPageInput(String(pageRef.current * jumpStride + 1));
      setPageError("");
    }
    if (value === "guide") {
      setGuideHint(false);
      void writePreference("reader-help-seen", true).catch(() => {});
    }
    if (value === "voice") speech.refreshVoices();
    if (
      (bookLayout || window.matchMedia("(max-width: 900px)").matches) &&
      panel !== value
    )
      setSidebar(false);
    setPanel(panel === value ? null : value);
    setSelection(null);
  }
  function toggleSidebar() {
    if (
      !sidebar &&
      (bookLayout || window.matchMedia("(max-width: 900px)").matches)
    )
      closePanel();
    setSidebar(!sidebar);
  }
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 900px)");
    const resize = () => {
      if (narrow.matches && panel) setSidebar(false);
    };
    narrow.addEventListener("change", resize);
    return () => narrow.removeEventListener("change", resize);
  }, [panel]);
  function go(id: string, edge?: "start" | "end", animate = true) {
    nextSpeech.current = null;
    pendingVisit.current = null;
    if (animate) {
      touchTurns.current = [];
      queuedChapter.current=null;
      gesture.current = null;
      if(bookPaper.current?.hasAttribute("data-dragging")){bookPaper.current.removeAttribute("data-dragging");physicalFlip.current?.cancel();}
    }
    if (
      restoringBackup.current ||
      id === chapterId ||
      !book.chapters.some((c) => c.id === id)
    )
      return;
    if(bookLayout&&edge&&animate&&matchMedia("(pointer:coarse)").matches&&bookPaper.current?.hasAttribute("data-flipping")){
      queuedChapter.current={id,edge};return;
    }
    if (bookLayout && edge && animate)
      physicalFlip.current?.begin(
        book.chapters.findIndex((c) => c.id === id) > position ? 1 : -1,
      );
    pendingBookEdge.current = edge ? { id, locale, edge } : null;
    pendingNote.current = null;
    setPendingListening(null);
    pendingSearch.current = null;
    const anchor = captureAnchor();
    rememberPlace(anchor);
    progressSaver.schedule({
      chapterId,
      revision,
      ratio: ratioRef.current,
      page: pageRef.current,
      ...(anchor === undefined ? {} : { anchor }),
      ...(isPdf
        ? {
            pdfPage: pdfPositionRef.current.page,
            pdfZoom: pdfPositionRef.current.zoom,
          }
        : {}),
    });
    void progressSaver.flush().catch(() => {});
    void listeningSaver.flush().catch(() => {});
    speech.stop();
    if (mobile || bookLayout) setSidebar(false);
    restored.current = false;
    setReady(false);
    // The published locale is already loaded; changing chapters needs no server round trip.
    window.history.pushState(
      null,
      "",
      offline
        ? `/offline?locale=${locale}&chapter=${id}`
        : `/${locale}/read/${id}`,
    );
  }
  function turnPage(direction: number, animate = true) {
    if (!ready || !restored.current || restoringBackup.current) return;
    setAuto(false);
    layoutAnchor.current = undefined;
    if(bookLayout&&animate&&matchMedia("(pointer:coarse)").matches&&bookPaper.current?.hasAttribute("data-flipping")){touchTurns.current.push(direction);return;}
    const target = pageRef.current + direction;
    if (target >= 0 && target < pages) {
      if (bookLayout && animate) {
        if(target===page)physicalFlip.current?.cancel();
        else physicalFlip.current?.begin(target>page?1:-1);
      }
      pageRef.current = target;
      setPage(target);
    } else if (bookLayout) {
      const neighbor = direction > 0 ? next : previous;
      if (!neighbor) return;
      go(neighbor.id, direction > 0 ? "start" : "end", animate);
    } else return;
  }
  turnRef.current = turnPage;
  function requestTouchTurn(direction: number, animate = true) {
    if (restoringBackup.current) return;
    if (!ready || !restored.current || (animate&&bookPaper.current?.hasAttribute("data-flipping"))) touchTurns.current.push(direction);
    else turnRef.current(direction, animate);
  }
  function startBookGesture(e: ReactPointerEvent<HTMLDivElement>) {
    setAuto(false);
    layoutAnchor.current = undefined;
    if (!(e.target as HTMLElement).closest("a,img")) setActiveImage(null);
    if (!e.isPrimary) {
      touchTurns.current=[];queuedChapter.current=null;
      gesture.current = null;
      bookPaper.current?.removeAttribute("data-dragging");
      physicalFlip.current?.cancel();
      return;
    }
    if(e.pointerType!=="touch"){touchTurns.current=[];queuedChapter.current=null;physicalFlip.current?.cancel();}
    gesture.current = null;
    if (e.pointerType === "touch") {
      suppressBookClick.current = performance.now() + 500;
      lastBookPointer.current = {
        x: e.clientX,
        y: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
      };
    }
    const rect = bookPaper.current?.getBoundingClientRect();
    if (
      !bookLayout ||
      (e.pointerType !== "touch" && (!ready || !restored.current)) ||
      !rect ||
      window.getSelection()?.isCollapsed === false ||
      (e.target as Element).closest(
        "a,button,input,select,textarea,img,[contenteditable]",
      ) ||
      (e.pointerType !== "touch" &&
        (e.pointerType !== "mouse" || e.button !== 0))
    )
      return;
    const inside =
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom &&
      e.clientX >= rect.left &&
      e.clientX <= rect.right;
    const edge =
      e.pointerType === "mouse"
        ? e.clientX <= rect.left + 28
          ? -1
          : e.clientX >= rect.right - 28
            ? 1
            : 0
        : 0;
    if (e.pointerType === "mouse" && (!inside || !edge)) return;
    if (e.pointerType === "mouse") e.preventDefault();
    gesture.current = {
      x: e.clientX,
      y: e.clientY,
      time: e.timeStamp,
      id: e.pointerId,
      edge,
      tapEdge:
        e.pointerType === "touch" ? paperEdge(rect, e.clientX, e.clientY) : 0,
      direction: 0,
      preview: false,
      lastX: e.clientX,
      lastTime: e.timeStamp,
      velocity: 0,
    };
  }
  function moveBookGesture(e: ReactPointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (!start || start.id !== e.pointerId) return;
    const dx = e.clientX - start.x,
      dy = e.clientY - start.y;
    if (e.clientX !== start.lastX) {
      start.velocity =
        (e.clientX - start.lastX) / Math.max(1, e.timeStamp - start.lastTime);
      start.lastX = e.clientX;
      start.lastTime = e.timeStamp;
    }
    if (
      window.getSelection()?.isCollapsed === false ||
      (!start.direction && Math.abs(dy) > (start.tapEdge?14:12) && Math.abs(dy) > Math.abs(dx))
    ) {
      gesture.current = null;
      bookPaper.current?.removeAttribute("data-dragging");
      physicalFlip.current?.releaseDrag(false);
      return;
    }
    if (
      !start.direction &&
      Math.abs(dx) > (e.pointerType === "touch" ? (start.tapEdge?14:8) : 10) &&
      Math.abs(dx) > Math.abs(dy) * (e.pointerType === "touch" ? 1.35 : 2)
    ) {
      const direction = dx < 0 ? 1 : -1,
        target = pageRef.current + direction,
        neighbor = direction > 0 ? next : previous;
      if (
        (start.edge && direction !== start.edge) ||
        ((target < 0 || target >= pages) && !neighbor)
      )
        return;
      start.direction = direction;
      const sourceChapter = chapterId;
      start.preview =
        ready &&
        restored.current &&
        !bookPaper.current?.hasAttribute("data-flipping") &&
        (physicalFlip.current?.startDrag(
          direction,
          `${chapterId}:${pageRef.current}`,
          (paper) => {
            const prose = paper.querySelector<HTMLElement>(".prose")!,
              viewport = paper.querySelector<HTMLElement>(".reading-window")!,
              width = viewport.getBoundingClientRect().width;
            let targetPage = target,
              targetLeaves = leaves;
            if (target < 0 || target >= pages) {
              const edition = neighbor?.[locale];
              if (!edition || edition.kind === "pdf") return;
              paper.querySelector(".chapter-content")!.innerHTML = edition.html;
              paper.querySelector(".chapter-title")!.textContent =
                edition.title;
              (
                paper.querySelector(".book-chapter-heading") as HTMLElement
              ).dataset.title = edition.title;
              decorateFootnotes(prose, locale, neighbor!.id);
              targetLeaves = countPages(
                prose.scrollWidth,
                double ? (width - 48) / 2 : width,
                48,
              );
              targetPage =
                direction > 0
                  ? 0
                  : countPages(prose.scrollWidth, width, 48) - 1;
            }
            prose.style.transform = `translateX(-${Math.max(0, targetPage) * (width + 48)}px)`;
            const firstLeaf = Math.max(0, targetPage) * (double ? 2 : 1) + 1;
            paper.querySelector(".book-folio")!.replaceChildren(
              ...Array.from(
                { length: double && firstLeaf < targetLeaves ? 2 : 1 },
                (_, i) => {
                  const span = paper.ownerDocument.createElement("span");
                  span.textContent = String(firstLeaf + i);
                  return span;
                },
              ),
            );
          },
          start.y - bookPaper.current!.getBoundingClientRect().top,
          () => {
            if (
              e.pointerType !== "touch" &&
              activeContext.current === `${locale}:${sourceChapter}:${revision}`
            )
              turnRef.current(direction, false);
          },
        ) ??
          false);
      if (
        e.currentTarget.hasPointerCapture(e.pointerId) ||
        e.nativeEvent.isTrusted
      )
        e.currentTarget.setPointerCapture(e.pointerId);
      bookPaper.current?.setAttribute("data-dragging", "true");
    }
    if (start.direction) {
      e.preventDefault();
      physicalFlip.current?.moveDrag(
        e.pointerType === "touch" ? dx * 2 : dx,
        dy,
      );
    }
  }
  function endBookGesture(
    e: ReactPointerEvent<HTMLDivElement>,
    cancel = false,
  ) {
    const start = gesture.current;
    if (!start || start.id !== e.pointerId) return;
    gesture.current = null;
    if (e.pointerType === "touch" && lastBookPointer.current) {
      lastBookPointer.current.x = e.clientX;
      lastBookPointer.current.y = e.clientY;
    }
    bookPaper.current?.removeAttribute("data-dragging");
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    const dx = e.clientX - start.x,
      dy = e.clientY - start.y,
      direction = start.direction || (dx < 0 ? 1 : -1),
      commit =
        !cancel &&
        window.getSelection()?.isCollapsed !== false &&
        (!start.edge || start.edge === direction) &&
        (e.pointerType === "touch"
          ? -dx * direction >= 24 ||
            (-dx * direction >= 14 &&
              -start.velocity * direction > 0.25 &&
              e.timeStamp - start.lastTime < 180)
          : -dx * direction > 64) &&
        Math.abs(dx) > Math.abs(dy) * (e.pointerType === "touch" ? 1.35 : 2) &&
        (start.direction !== 0 || e.timeStamp - start.time < 700);
    if (start.direction || commit) {
      suppressBookClick.current = performance.now() + 500;
      e.preventDefault();
    }
    if (start.preview) {
      if (!cancel)
        physicalFlip.current?.moveDrag(
          e.pointerType === "touch" ? dx * 2 : dx,
          dy,
        );
      physicalFlip.current?.releaseDrag(commit, e.pointerType === "touch");
    }
    if (commit && e.pointerType === "touch") requestTouchTurn(direction,!start.preview);
    else if (commit && !start.preview) turnRef.current(direction);
    const tapDistance=Math.max(Math.abs(dx),Math.abs(dy)),tapped=start.tapEdge?tapDistance<=14:tapDistance<8;
    if (
      !cancel && !commit &&
      e.pointerType === "touch" &&
      tapped &&
      e.timeStamp - start.time < 500
    ) {
      if (start.tapEdge && window.getSelection()?.isCollapsed !== false) {
        suppressBookClick.current = performance.now() + 500;
        e.preventDefault();
        requestTouchTurn(start.tapEdge, true);
      } else onBookBlankClick(e, true);
    }
    if (mobile) setBookControlActivity((value) => value + 1);
  }
  function onBookBlankClick(e: MouseEvent<HTMLDivElement>, touchTap = false) {
    if (
      !bookLayout ||
      !mobile ||
      window.getSelection()?.isCollapsed === false ||
      (e.target as Element).closest(
        "a,button,input,select,textarea,img,[contenteditable]",
      )
    )
      return;
    const suppressed =
      !touchTap && performance.now() < suppressBookClick.current;
    if (!touchTap && window.matchMedia("(pointer: coarse)").matches) {
      const edge = paperEdge(
        bookPaper.current?.getBoundingClientRect(),
        e.clientX,
        e.clientY,
      );
      const last = lastBookPointer.current;
      // Some older WebKit hosts send a click without pointer events for a tap.
      const duplicate =
        suppressed &&
        last &&
        (Math.hypot(e.clientX - last.x, e.clientY - last.y) < 8 ||
          Math.hypot(e.clientX - last.startX, e.clientY - last.startY) < 8);
      if (edge && !duplicate) {
        e.preventDefault();
        requestTouchTurn(edge, true);
        return;
      }
    }
    if (!bookControlsHidden || suppressed) return;
    const root = contentRef.current;
    if (root) {
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT),
        range = document.createRange();
      let node: Node | null;
      while ((node = walk.nextNode())) {
        if (!node.textContent?.trim()) continue;
        range.selectNodeContents(node);
        if (
          [...range.getClientRects()].some(
            (rect) =>
              e.clientX >= rect.left &&
              e.clientX <= rect.right &&
              e.clientY >= rect.top &&
              e.clientY <= rect.bottom,
          )
        )
          return;
      }
    }
    wakeBookControls();
  }
  function rememberPlace(anchor?: number) {
    if (!ready || !restored.current || !edition || restoringBackup.current)
      return;
    const point = anchor ?? (isPdf ? undefined : captureAnchor());
    void recordRecent({
      chapterId,
      locale,
      revision,
      page: pageRef.current,
      ratio: ratioRef.current,
      at: Date.now(),
      ...(point === undefined ? {} : { anchor: point }),
      ...(isPdf
        ? {
            pdfPage: pdfPositionRef.current.page,
            pdfZoom: pdfPositionRef.current.zoom,
          }
        : {}),
    }).catch(() => {});
  }
  function restoreVisit(place: RecentPlace) {
    const content = book.chapters.find((c) => c.id === place.chapterId)?.[
      locale
    ];
    if (
      place.locale !== locale ||
      !content ||
      content.revision !== place.revision
    ) {
      notify(
        L(
          "Vị trí thuộc bản cũ hoặc đã thu hồi.",
          "This position belongs to an older or withdrawn edition.",
        ),
      );
      return;
    }
    rememberPlace();
    nextSpeech.current = null;
    speech.stop();
    setAuto(false);
    closePanel();
    if (place.chapterId !== chapterId) {
      go(place.chapterId);
      pendingVisit.current = place;
    } else applyVisit(place);
  }
  function applyVisit(place: RecentPlace) {
    if (isPdf)
      setPdfPosition({ page: place.pdfPage ?? 1, zoom: place.pdfZoom ?? 1 });
    else if (place.anchor !== undefined) revealOffset(place.anchor);
    else if (paged) {
      pageRef.current = Math.round(place.ratio * Math.max(0, pages - 1));
      setPage(pageRef.current);
    } else if (scrollRef.current)
      scrollRef.current.scrollTop =
        place.ratio *
        (scrollRef.current.scrollHeight - scrollRef.current.clientHeight);
  }
  useEffect(() => {
    const place = pendingVisit.current;
    if (!place || place.chapterId !== chapterId || !ready || !restored.current)
      return;
    pendingVisit.current = null;
    if (place.revision === revision) applyVisit(place);
  }, [chapterId, revision, ready, layoutVersion]);
  function jumpPage(target: number) {
    if (!ready || !restored.current) return;
    touchTurns.current=[];queuedChapter.current=null;
    if(target===pageRef.current)return;
    rememberPlace();
    setAuto(false);
    layoutAnchor.current = undefined;
    physicalFlip.current?.begin(target >= page ? 1 : -1);
    pageRef.current = target;
    setPage(target);
  }
  function onChapterClick(event: MouseEvent<HTMLAnchorElement>, id: string) {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    go(id);
  }
  function onContentClick(event: MouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    const link = target.closest("a[href]");
    if (
      link &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      !link.hasAttribute("download") &&
      (!link.getAttribute("target") || link.getAttribute("target") === "_self")
    ) {
      try {
        const url = new URL(link.getAttribute("href")!, location.href);
        if (
          url.origin === location.origin &&
          url.pathname === location.pathname &&
          url.search === location.search &&
          url.hash &&
          fragmentTarget(url.hash)
        ) {
          event.preventDefault();
          rememberPlace();
          setAuto(false);
          touchTurns.current = [];
          queuedChapter.current = null;
          physicalFlip.current?.cancel();
          const offset = captureAnchor() ?? 0, scroll = scrollRef.current!, root = contentRef.current!;
          const rect = rangeFromOffsets(root, offset, offset + 1)?.getBoundingClientRect();
          const saved: FragmentPosition = {
            context: contextKey, offset, top: scroll.scrollTop, left: scroll.scrollLeft,
            page: pageRef.current, layout: fragmentLayout(),
            lineTop: rect ? rect.top - scroll.getBoundingClientRect().top : undefined,
            reference: [...root.querySelectorAll(".footnote-ref")].indexOf(link),
          };
          const returnTo = link.matches('.footnote-ref') ? saved : null;
          window.history.replaceState(
            {
              ...window.history.state,
              bookReaderAnchor: saved,
            },
            "",
          );
          if (url.hash !== location.hash || returnTo)
            window.history.pushState({ ...window.history.state, bookReaderAnchor: null, bookFootnoteReturn: returnTo }, "", url.href);
          setFootnoteReturn(returnTo);
          lastFragment.current = restored.current ? contextKey + url.hash : "";
          setSelection(null);
          window.getSelection()?.removeAllRanges();
          revealFragment(url.hash);
          return;
        }
      } catch {
        /* Invalid fragments retain the browser's normal link behavior. */
      }
    }
    if (target.tagName === "IMG") {
      setActiveImage({
        src: target.getAttribute("src")!,
        alt: target.getAttribute("alt") ?? "",
      });
      setSelection(null);
      setNote("");
    }
  }
  async function addNote(
    colorValue: string,
    image?: { src: string; alt: string },
  ) {
    if (restoringBackup.current) return;
    const anchor =
      selection ??
      (() => {
        const text = contentRef.current?.textContent ?? "";
        return {
          start: 0,
          end: Math.min(180, text.length),
          text: text.slice(0, 180),
        };
      })();
    const annotation: Annotation = {
      id: crypto.randomUUID(),
      chapterId,
      locale,
      revision,
      start: image ? 0 : anchor.start,
      end: image ? 0 : anchor.end,
      text: image ? image.alt : anchor.text,
      image: image?.src,
      color: colorValue,
      note,
      createdAt: Date.now(),
      ...(isPdf
        ? {
            pdfPage: pdfPositionRef.current.page,
            pdfZoom: pdfPositionRef.current.zoom,
          }
        : {}),
    };
    try {
      await saveAnnotation(annotation);
      setAnnotations(await readAnnotations());
      setSelection(null);
      setActiveImage(null);
      setNote("");
      window.getSelection()?.removeAllRanges();
      notify(
        L("Đã lưu đánh dấu trên thiết bị.", "Bookmark saved on this device."),
      );
    } catch {
      notify(L("Không lưu được đánh dấu.", "Unable to save this bookmark."));
    }
  }
  async function removeNote(id: string) {
    try {
      await deleteAnnotation(id);
      setAnnotations(await readAnnotations());
    } catch {
      notify(L("Không xóa được ghi chú.", "Unable to delete this note."));
    }
  }
  function openNote(annotation: Annotation) {
    if (restoringBackup.current) return;
    rememberPlace();
    const target = book.chapters.find((c) => c.id === annotation.chapterId);
    if (!target) {
      notify(
        L(
          "Chương này không còn được công khai. Ghi chú vẫn được giữ.",
          "This chapter is no longer public. Your note is preserved.",
        ),
      );
      return;
    }
    if (
      annotation.locale !== locale ||
      annotation.revision !== target[locale]?.revision
    ) {
      notify(
        L(
          "Ghi chú thuộc phiên bản cũ; vị trí không được tự gắn lại.",
          "This note belongs to an older edition and has not been reattached.",
        ),
      );
      return;
    }
    if (annotation.chapterId !== chapterId) {
      go(annotation.chapterId);
      pendingNote.current = annotation;
      return;
    }
    if (annotation.revision !== revision) {
      notify(
        L(
          "Ghi chú thuộc phiên bản cũ; vị trí không được tự gắn lại.",
          "This note belongs to an older edition and has not been reattached.",
        ),
      );
      return;
    }
    const root = contentRef.current;
    if (!root) return;
    if (!restored.current) {
      pendingNote.current = annotation;
      return;
    }
    if (isPdf && !annotation.pdfPage) {
      notify(
        L(
          "Ghi chú PDF cũ chưa có vị trí trang; ghi chú vẫn được giữ.",
          "This older PDF note has no page position; the note is preserved.",
        ),
      );
      return;
    }
    if (
      isPdf &&
      annotation.pdfPage &&
      (pdfRenderedPage !== annotation.pdfPage ||
        (annotation.pdfZoom !== undefined &&
          annotation.pdfZoom !== pdfPosition.zoom))
    ) {
      pendingNote.current = annotation;
      setPdfPosition({
        page: annotation.pdfPage,
        zoom: annotation.pdfZoom ?? pdfPosition.zoom,
      });
      return;
    }
    if (annotation.image) {
      root.querySelectorAll("img").forEach((img) => {
        if (img.getAttribute("src") === annotation.image)
          revealRect(img.getBoundingClientRect(), true);
      });
      return;
    }
    const offsets = resolveAnchor(annotation, revision, root.textContent ?? "");
    if (!offsets) return;
    revealOffset(offsets[0], true);
  }
  useEffect(() => {
    const note = pendingNote.current;
    if (!note || note.chapterId !== chapterId || !ready || !restored.current)
      return;
    pendingNote.current = null;
    openNote(note);
  }, [chapterId, ready, layoutVersion, pdfRenderedPage]);
  function revealSearch(result: SearchMatch) {
    if (
      result.revision !== revision ||
      result.chapterId !== chapterId ||
      !contentRef.current
    )
      return;
    rememberPlace();
    revealOffset(result.start, true);
    const range = rangeFromOffsets(
        contentRef.current,
        result.start,
        result.end,
      ),
      Highlight = (window as HighlightWindow).Highlight;
    if (range && Highlight)
      (CSS as HighlightCSS).highlights?.set(
        "search-result",
        new Highlight(range),
      );
  }
  useEffect(() => {
    const result = pendingSearch.current;
    if (
      !result ||
      result.chapterId !== chapterId ||
      !ready ||
      !restored.current
    )
      return;
    pendingSearch.current = null;
    revealSearch(result);
  }, [chapterId, ready, layoutVersion]);
  useEffect(
    () => () => {
      (CSS as HighlightCSS).highlights?.delete("search-result");
    },
    [chapterId, locale, revision],
  );
  useEffect(() => {
    (CSS as HighlightCSS).highlights?.delete("search-result");
  }, [query]);
  const heardEdition =
    listening &&
    book.chapters.find((c) => c.id === listening.chapterId)?.[locale];
  const canListen =
    listening &&
    !listening.completed &&
    listening.locale === locale &&
    heardEdition?.revision === listening.revision;
  function continueListening() {
    nextSpeech.current = null;
    rememberPlace();
    if (!canListen || !listening) return;
    setAuto(false);
    if (listening.chapterId !== chapterId) go(listening.chapterId);
    else speech.stop();
    setPendingListening(listening);
  }
  useEffect(() => {
    const saved = pendingListening;
    if (
      !saved ||
      saved.chapterId !== chapterId ||
      saved.revision !== revision ||
      !ready ||
      !restored.current
    )
      return;
    if (isPdf && pdfRenderedPage !== saved.pdfPage) {
      setPdfPosition((p) => ({ ...p, page: saved.pdfPage ?? 1 }));
      return;
    }
    const text = isPdf ? pdfText : contentRef.current?.textContent;
    if (!text || (isPdf && pdfRenderedPage !== saved.pdfPage)) return;
    setPendingListening(null);
    if (saved.offset >= text.length) {
      notify(
        L(
          "Chỗ nghe đã lưu không còn phù hợp.",
          "The saved listening position is no longer available.",
        ),
      );
      return;
    }
    speech.speak(isPdf ? text : undefined, saved.offset, isPdf);
  }, [
    pendingListening,
    chapterId,
    revision,
    ready,
    layoutVersion,
    pdfText,
    pdfRenderedPage,
    isPdf,
  ]);
  useEffect(() => {
    const pending = nextSpeech.current;
    if (!pending || pending.id !== chapterId || !ready || !restored.current)
      return;
    nextSpeech.current = null;
    if (
      settings.autoNext &&
      pending.locale === locale &&
      pending.revision === revision &&
      !isPdf
    )
      speech.speak();
  }, [
    chapterId,
    locale,
    revision,
    ready,
    layoutVersion,
    settings.autoNext,
    isPdf,
  ]);
  async function restoreDeviceData(
    backup: ReaderBackup,
    restoreReading: boolean,
  ) {
    restoringBackup.current = true;
    nextSpeech.current = null;
    setAuto(false);
    speech.stop();
    try {
      await progressSaver.flush();
      await listeningSaver.flush();
      const result = await restoreDeviceBackup(backup, restoreReading);
      restored.current = false;
      setReady(false);
      setDeviceVersion((v) => v + 1);
      return result;
    } finally {
      restoringBackup.current = false;
    }
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify(L("Đã sao chép.", "Copied."));
    } catch {
      notify(
        L(
          "Không sao chép được. Hãy dùng Ctrl+C.",
          "Copy failed. Please use Ctrl+C.",
        ),
      );
    }
  }
  async function downloadQuote() {
    const canvas = document.createElement("canvas"),
      ctx = canvas.getContext("2d");
    if (!ctx) return;
    await document.fonts.ready;
    canvas.width = 1080;
    canvas.height = 1350;
    ctx.fillStyle = "#f5f0e5";
    ctx.fillRect(0, 0, 1080, 1350);
    ctx.fillStyle = "#8d342b";
    ctx.fillRect(80, 90, 920, 2);
    ctx.fillStyle = "#302b23";
    ctx.font = '34px "Literata Variable",Georgia,serif';
    const words = quote.slice(0, 1600).split(/\s+/);
    let line = "",
      y = 190;
    for (const word of words) {
      if (ctx.measureText(line + word).width > 900) {
        ctx.fillText(line, 90, y);
        line = "";
        y += 56;
        if (y > 1110) {
          ctx.fillText("…", 90, y);
          break;
        }
      }
      line += word + " ";
    }
    if (y <= 1110) ctx.fillText(line, 90, y);
    ctx.fillStyle = "#8d342b";
    ctx.font = '25px "Be Vietnam Pro",sans-serif';
    ctx.fillText(book.author, 90, 1220);
    ctx.font = '23px "Literata Variable",serif';
    ctx.fillText(book.meta[locale].title, 90, 1270);
    const a = document.createElement("a");
    a.download = `truyen-ky-man-luc-${chapterId}-quote.png`;
    a.href = canvas.toDataURL("image/png");
    a.click();
  }
  useEffect(() => {
    if (!searchRequested) return;
    const controller = new AbortController();
    setPreparedSearch(null);
    function* chapters(): Generator<SearchChapter> {
      for (const c of book.chapters) {
        const edition = c[locale];
        if (!edition || edition.kind === "pdf") continue;
        yield {
          chapterId: c.id,
          title: edition.title,
          revision: edition.revision,
          text:
            new DOMParser().parseFromString(edition.html, "text/html").body
              .textContent ?? "",
        };
      }
    }
    prepareBookTextAsync(chapters(), controller.signal)
      .then((index) => {
        if (!controller.signal.aborted)
          setPreparedSearch({ book, locale, index, failed: false });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setPreparedSearch({ book, locale, index: [], failed: true });
      });
    return () => controller.abort();
  }, [book, locale, searchRequested, searchAttempt]);
  const currentSearch =
    preparedSearch?.book === book && preparedSearch.locale === locale
      ? preparedSearch
      : null;
  const searchResults = useMemo(
    () => findBookText(currentSearch?.index ?? [], query),
    [currentSearch, query],
  );
  const filteredNotes = useMemo(
    () =>
      annotations.filter(
        (a) =>
          a.locale === locale &&
          (!currentOnly || a.chapterId === chapterId) &&
          (kind === "all" || (kind === "image" ? !!a.image : !a.image)) &&
          (!color || a.color === color) &&
          `${a.text} ${a.note}`
            .toLocaleLowerCase()
            .includes(query.toLocaleLowerCase()),
      ),
    [annotations, locale, chapterId, currentOnly, kind, color, query],
  );
  const fontFamily =
    personalFamily ??
    readerFonts.find((font) => font.value === settings.font)?.family ??
    readerFonts[0].family;
  return (
    <div
      className={`reader-shell ${sidebar === null ? "sidebar-auto" : sidebar ? "sidebar-open" : ""} ${settings.theme === "eink" ? "eink" : ""} ${bookLayout ? "reader-book" : ""}`}
      style={style}
      data-layout={bookLayout ? "book" : "ebook"}
      data-book-double={bookLayout && double}
      data-ready={ready && restored.current}
      data-controls-hidden={bookControlsHidden}
      aria-busy={!ready || !restored.current}
      data-offline={offline || undefined}
      onClickCapture={(event) => {
        if (
          !offline ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        const link = (event.target as Element).closest<HTMLAnchorElement>(
          "a[href]",
        );
        if (!link || link.target === "_blank") return;
        const url = new URL(link.href, location.href),
          match =
            url.origin === location.origin &&
            url.pathname.match(/^\/(vi|en)(?:\/read\/([a-z0-9-]+))?\/?$/);
        if (match && (!match[2] || match[1] !== locale)) {
          event.preventDefault();
          event.stopPropagation();
          window.speechSynthesis?.cancel();
          window.location.assign(
            `/offline?locale=${match[1]}${match[2] ? "&chapter=" + match[2] : ""}`,
          );
        }
      }}
    >
      <style>
        {annotationColors
          .map(
            (c, i) =>
              `::highlight(note-${i}){background-color:${c};color:#27231d;}`,
          )
          .join("")}
      </style>
      <header className="reader-topbar">
        <div className="reader-location">
          <IconButton
            icon={Menu}
            label={L("Mở mục lục", "Open contents")}
            active={!!sidebar}
            disabled={!ready}
            onClick={toggleSidebar}
          />
          <span>
            {edition?.title ??
              L("Phần chưa có bản dịch", "Translation unavailable")}
          </span>
        </div>
        <div className="reader-toolbar toolbar">
          <IconButton
            icon={MoreHorizontal}
            label={L("Tiện ích đọc", "Reading tools")}
            active={["tools", "guide", "recent", "parallel"].includes(
              panel ?? "",
            )}
            onClick={() => togglePanel("tools")}
            style={{ position: "relative" }}
            aria-description={
              guideHint
                ? L(
                    "Có hướng dẫn thao tác cho người mới.",
                    "A quick reading guide is available.",
                  )
                : undefined
            }
          >
            {guideHint && (
              <span className="tools-guide-dot" aria-hidden="true" />
            )}
          </IconButton>
          <IconButton
            icon={ChevronLeft}
            label={L("Chương trước", "Previous chapter")}
            disabled={!previous}
            onClick={() =>
              previous && go(previous.id, bookLayout ? "start" : undefined)
            }
          />
          <IconButton
            icon={ChevronRight}
            label={L("Chương sau", "Next chapter")}
            disabled={!next}
            onClick={() =>
              next && go(next.id, bookLayout ? "start" : undefined)
            }
          />
          <span className="toolbar-divider" />
          <IconButton
            icon={BookmarkPlus}
            label={L("Đánh dấu chương", "Bookmark chapter")}
            disabled={!edition}
            onClick={() => {
              setNote("");
              addNote(annotationColors[0]);
            }}
          />
          <IconButton
            icon={speech.playing ? Pause : Play}
            label={
              speech.playing
                ? L("Tạm dừng đọc", "Pause reading")
                : speech.paused
                  ? L("Tiếp tục đọc", "Resume reading")
                  : L("Đọc giọng nói", "Read aloud")
            }
            disabled={!edition}
            active={speech.playing}
            onClick={toggleSpeech}
          />
          <IconButton
            icon={Volume2}
            label={L("Giọng đọc & tốc độ", "Voice & speed")}
            active={panel === "voice"}
            onClick={() => togglePanel("voice")}
          />
          <IconButton
            icon={ArrowDown}
            label={L("Tự cuộn", "Auto-scroll")}
            active={auto || panel === "scroll"}
            onClick={() => togglePanel("scroll")}
          />
          <IconButton
            icon={Headphones}
            label={L("Âm thanh môi trường", "Ambient sounds")}
            active={panel === "sound"}
            onClick={() => togglePanel("sound")}
          />
          <LanguageLinks locale={locale} chapterId={chapterId} />
          <IconButton
            icon={fullscreen ? Minimize : Maximize}
            label={L("Toàn màn hình", "Fullscreen")}
            onClick={async () => {
              try {
                document.fullscreenElement
                  ? await document.exitFullscreen()
                  : await document.documentElement.requestFullscreen();
              } catch {
                notify(
                  L(
                    "Trình duyệt này không hỗ trợ toàn màn hình.",
                    "Fullscreen is unavailable in this browser.",
                  ),
                );
              }
            }}
          />
          <IconButton
            icon={Settings}
            label={L("Cài đặt trình đọc", "Reader settings")}
            active={panel === "settings"}
            onClick={() => togglePanel("settings")}
          />
        </div>
      </header>
      {sidebar && (
        <button
          className="sidebar-backdrop"
          aria-label={L("Đóng mục lục", "Close contents")}
          onClick={() => setSidebar(false)}
        />
      )}
      <aside
        className="reader-sidebar"
        aria-label={L("Mục lục và ghi chú", "Contents and notes")}
      >
        <div className="sidebar-book">
          <img src={book.meta[locale].frontCover} alt="" />
          <div>
            <Link href={`/${locale}`}>{book.meta[locale].title}</Link>
            <p>{book.author}</p>
            <span>
              {book.chapters.filter((c) => c.id.startsWith("chapter-")).length}{" "}
              {L("câu chuyện", "tales")}
            </span>
          </div>
          <IconButton
            icon={X}
            label={L("Đóng mục lục", "Close contents")}
            onClick={() => setSidebar(false)}
          />
        </div>
        <div className="sidebar-tools">
          <div className="segmented">
            <button
              className={tab === "contents" ? "selected" : ""}
              onClick={() => {
                setTab("contents");
                setQuery("");
              }}
            >
              <BookOpen size={15} />
              {L("Mục lục", "Contents")}
            </button>
            <button
              className={tab === "notes" ? "selected" : ""}
              onClick={() => {
                setTab("notes");
                setQuery("");
              }}
            >
              <Bookmark size={15} />
              {L("Đánh dấu", "Bookmarks")}
            </button>
            <button
              className={tab === "search" ? "selected" : ""}
              onClick={() => {
                setSearchRequested(true);
                setTab("search");
                setQuery("");
              }}
            >
              <Search size={15} />
              {L("Tìm trong sách", "Search in book")}
            </button>
          </div>
          <label className="search-field">
            <Search size={15} />
            <input
              aria-label={
                tab === "contents"
                  ? L("Tìm chương", "Find a chapter")
                  : tab === "search"
                    ? L("Tìm trong sách", "Search in book")
                    : L("Tìm đánh dấu, ghi chú", "Search bookmarks and notes")
              }
              placeholder={
                tab === "contents"
                  ? L("Tìm chương…", "Find a chapter…")
                  : tab === "search"
                    ? L("Nhập câu hoặc từ cần tìm…", "Find a phrase or word…")
                    : L("Tìm đánh dấu, ghi chú…", "Search bookmarks and notes…")
              }
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
        <div className="sidebar-list" ref={sidebarList}>
          {tab === "contents" ? (
            <ol>
              {book.chapters
                .filter((c) =>
                  (c[locale]?.title ?? missingChapterTitle(c.id, locale))
                    .toLocaleLowerCase()
                    .includes(query.toLocaleLowerCase()),
                )
                .map((c) => (
                  <li key={c.id}>
                    <a
                      href={`/${locale}/read/${c.id}`}
                      aria-current={c.id === chapterId ? "page" : undefined}
                      onClick={(event) => onChapterClick(event, c.id)}
                    >
                      <span className="chapter-number">
                        {c.id === "preface"
                          ? "—"
                          : String(
                              book.chapters
                                .filter((b) => b.id !== "preface")
                                .findIndex((b) => b.id === c.id) + 1,
                            ).padStart(2, "0")}
                      </span>
                      <span>
                        {c[locale]?.title ?? missingChapterTitle(c.id, locale)}
                      </span>
                      {c.id === chapterId && <BookOpen size={14} />}
                    </a>
                  </li>
                ))}
            </ol>
          ) : tab === "search" ? (
            <div className="book-search-results">
              <p className="tiny muted" role="status">
                {!currentSearch
                  ? L("Đang chuẩn bị tìm kiếm…", "Preparing search…")
                  : currentSearch.failed
                    ? L(
                        "Không chuẩn bị được tìm kiếm.",
                        "Unable to prepare search.",
                      )
                    : query.trim()
                      ? `${searchResults.matches.length}${searchResults.truncated ? "+" : ""} ${L("kết quả", "matches")}`
                      : L(
                          "Tìm trong nội dung đã xuất bản của bản tiếng Việt.",
                          "Search the published English edition.",
                        )}
              </p>
              {currentSearch?.failed && (
                <button
                  className="secondary-button"
                  onClick={() => setSearchAttempt((v) => v + 1)}
                >
                  {L("Thử lại tìm kiếm", "Retry search")}
                </button>
              )}
              <p className="tiny muted">
                {L(
                  "PDF nguyên trang không nằm trong tìm kiếm này.",
                  "Original-page PDFs are not included in this search.",
                )}
              </p>
              {searchResults.matches.map((result) => (
                <button
                  key={`${result.chapterId}:${result.start}`}
                  className="book-search-result"
                  data-chapter={result.chapterId}
                  onClick={() => {
                    if (result.chapterId !== chapterId) {
                      go(result.chapterId);
                      pendingSearch.current = result;
                    } else revealSearch(result);
                    if (mobile) setSidebar(false);
                  }}
                >
                  <strong>{result.title}</strong>
                  <span>{result.snippet}</span>
                </button>
              ))}
            </div>
          ) : (
            <>
              <div className="notes-filters">
                <div className="segmented">
                  {[
                    ["all", L("Tất cả", "All")],
                    ["text", L("Văn bản", "Text")],
                    ["image", L("Hình ảnh", "Images")],
                  ].map(([id, label]) => (
                    <button
                      key={id}
                      className={kind === id ? "selected" : ""}
                      onClick={() => setKind(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="color-options">
                  <button
                    aria-label={L("Mọi màu", "All colors")}
                    className={!color ? "chosen" : ""}
                    onClick={() => setColor("")}
                  >
                    ×
                  </button>
                  {annotationColors.map((c) => (
                    <button
                      key={c}
                      aria-label={c}
                      style={{ background: c }}
                      className={color === c ? "chosen" : ""}
                      onClick={() => setColor(color === c ? "" : c)}
                    />
                  ))}
                </div>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={currentOnly}
                    onChange={(e) => setCurrentOnly(e.target.checked)}
                  />
                  {L("Chỉ chương đang đọc", "Current chapter only")}
                </label>
              </div>
              {!filteredNotes.length ? (
                <div className="empty-notes">
                  <Bookmark size={30} />
                  <p>
                    {L(
                      "Chưa có đánh dấu phù hợp.",
                      "No matching bookmarks yet.",
                    )}
                  </p>
                  <span>
                    {L(
                      "Bôi đen một đoạn hoặc chọn ảnh để ghi chú.",
                      "Select a passage or an image to add a note.",
                    )}
                  </span>
                </div>
              ) : (
                filteredNotes.map((a) => (
                  <div key={a.id} className="annotation">
                    <button
                      className="annotation-content"
                      onClick={() => openNote(a)}
                      style={{ backgroundColor: a.color, color: "#27231d" }}
                    >
                      {a.image ? (
                        <img src={a.image} alt={a.text} />
                      ) : (
                        <q>{a.text.slice(0, 200)}</q>
                      )}
                      {a.note && <p>{a.note}</p>}
                      <small>
                        {
                          book.chapters.find((c) => c.id === a.chapterId)?.[
                            locale
                          ]?.title
                        }
                      </small>
                      {a.revision !==
                        book.chapters.find((c) => c.id === a.chapterId)?.[
                          locale
                        ]?.revision && (
                        <small>
                          {L(
                            "Phiên bản cũ · giữ nguyên ghi chú",
                            "Older edition · note preserved",
                          )}
                        </small>
                      )}
                    </button>
                    <IconButton
                      icon={Trash2}
                      label={L("Xóa đánh dấu", "Delete bookmark")}
                      onClick={() => removeNote(a.id)}
                    />
                  </div>
                ))
              )}
            </>
          )}
        </div>
        <Link className="sidebar-footer" href={`/${locale}`}>
          <ChevronLeft size={16} />
          {L("Chi tiết sách", "Book details")}
          <BookOpen size={16} />
        </Link>
      </aside>
      <main className="reader-main">
        <div
          className={`reading-scroll ${paged ? "is-paged" : ""}`}
          ref={scrollRef}
          onScroll={onScroll}
          onWheel={(e) => {
            if (e.deltaY) {
              setAuto(false);
              layoutAnchor.current = undefined;
            }
          }}
          onTouchMove={() => {
            setAuto(false);
            layoutAnchor.current = undefined;
          }}
          onPointerDown={startBookGesture}
          onPointerMove={moveBookGesture}
          onPointerCancel={(e) => endBookGesture(e, true)}
          onLostPointerCapture={(e) => {
            // Touch implicitly captures the text node first; moving capture to the desk is not cancellation.
            if (e.target === e.currentTarget) endBookGesture(e, true);
          }}
          onPointerUp={endBookGesture}
          onClick={onBookBlankClick}
        >
          <div
            ref={bookPaper}
            className="reader-document"
            data-heading-font={headingFontId(book.meta[locale].headingFont)}
            style={
              {
                ...headingFontStyle(book.meta[locale].headingFont),
                "--book-max-width": `${double ? Math.min(settings.width * 1.6, 1280) : settings.width}px`,
                maxWidth: double
                  ? Math.min(settings.width * 1.6, 1280)
                  : settings.width,
              } as CSSProperties
            }
          >
            {edition ? (
              <>
                <HeadingFontFaces ids={[book.meta[locale].headingFont]}/>
                <h1 className="chapter-title">{edition.title}</h1>
                <div
                  ref={windowRef}
                  className={`reading-window ${paged ? "paged" : ""}`}
                >
                  <article
                    ref={contentRef}
                    className={`prose ${paged ? "paginated" : ""}`}
                    style={{
                      fontFamily,
                      fontSize: settings.fontSize,
                      lineHeight: settings.lineHeight,
                      textAlign:
                        settings.align === "original"
                          ? undefined
                          : (settings.align as CSSProperties["textAlign"]),
                      columnCount: paged ? (double ? 2 : 1) : undefined,
                      transform: paged
                        ? `translateX(-${page * (viewportWidth + 48)}px)`
                        : undefined,
                    }}
                    onClick={onContentClick}
                    onFocus={(event) => {
                      if (
                        !paged ||
                        !restored.current ||
                        event.target.tagName !== "A"
                      )
                        return;
                      if (windowRef.current) windowRef.current.scrollLeft = 0;
                      revealRect(event.target.getBoundingClientRect());
                    }}
                  >
                    {isPdf ? (
                      ready ? (
                        <PdfViewer
                          key={`${chapterId}:${revision}`}
                          src={`/api/assets/${edition.pdfPath}`}
                          locale={locale}
                          onText={onPdfText}
                          initialPage={pdfPosition.page}
                          initialZoom={pdfPosition.zoom}
                          onPosition={onPdfPosition}
                        />
                      ) : (
                        <p role="status">
                          {L("Đang khôi phục vị trí…", "Restoring position…")}
                        </p>
                      )
                    ) : (
                      <>
                        {bookLayout && (
                          <div
                            key="book-heading"
                            className="book-chapter-heading"
                            data-title={edition.title}
                            aria-hidden="true"
                          />
                        )}
                        <div
                          key="chapter-content"
                          className="chapter-content"
                          dangerouslySetInnerHTML={{ __html: edition.html }}
                        />
                      </>
                    )}
                  </article>
                </div>
                {bookLayout && (
                  <>
                    {double && (
                      <div className="book-spine" aria-hidden="true" />
                    )}
                    <div
                      className="book-folio"
                      aria-hidden="true"
                      style={{
                        gridTemplateColumns: double ? "1fr 1fr" : "1fr",
                      }}
                    >
                      <span>{page * (double ? 2 : 1) + 1}</span>
                      {double && page * 2 + 2 <= leaves && (
                        <span>{page * 2 + 2}</span>
                      )}
                    </div>
                    <IconButton
                      className="icon-button book-edge book-edge-prev"
                      icon={ChevronLeft}
                      label={L("Trang sách trước", "Previous book page")}
                      disabled={
                        !ready || !restored.current || (page === 0 && !previous)
                      }
                      onClick={() => turnPage(-1)}
                    />
                    <IconButton
                      className="icon-button book-edge book-edge-next"
                      icon={ChevronRight}
                      label={L("Trang sách sau", "Next book page")}
                      disabled={
                        !ready ||
                        !restored.current ||
                        (page >= pages - 1 && !next)
                      }
                      onClick={() => turnPage(1)}
                    />
                  </>
                )}
                {!paged && (
                  <div className="chapter-end">
                    <span aria-hidden="true">· · ·</span>
                    <div>
                      {previous && (
                        <a
                          href={`/${locale}/read/${previous.id}`}
                          onClick={(event) =>
                            onChapterClick(event, previous.id)
                          }
                        >
                          <ChevronLeft size={16} />
                          {L("Chương trước", "Previous chapter")}
                        </a>
                      )}
                      {next && (
                        <a
                          href={`/${locale}/read/${next.id}`}
                          onClick={(event) => onChapterClick(event, next.id)}
                        >
                          {L("Chương tiếp", "Next chapter")}
                          <ChevronRight size={16} />
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="missing-translation">
                <BookOpen size={40} />
                <h1>
                  {L("Chưa có bản tiếng Việt", "Translation forthcoming")}
                </h1>
                <p>
                  {L(
                    "Phần này chưa có bản tiếng Việt.",
                    "This section is not available in English yet.",
                  )}
                </p>
                <Link
                  className="primary-button"
                  href={`/${locale === "vi" ? "en" : "vi"}/read/${chapterId}`}
                >
                  {L("Đọc bằng tiếng Anh", "Read in Vietnamese")}
                  <ArrowRightIcon />
                </Link>
              </div>
            )}
          </div>
        </div>
        {ready && footnoteReturn?.context === contextKey && (
          <button className="footnote-return" onClick={() => { setFootnoteReturn(null); window.history.back(); }}>
            <ChevronLeft size={18} aria-hidden="true" />
            {L("Quay lại chỗ đang đọc", "Back to reading")}
          </button>
        )}
        {bookControlsHidden && (
          <button
            className="book-controls-wake"
            aria-label={L("Hiện điều khiển đọc", "Show reading controls")}
            onClick={wakeBookControls}
            onPointerUp={(event) => {
              if (event.isPrimary && event.pointerType === "touch") {
                event.preventDefault();
                wakeBookControls();
              }
            }}
            onFocus={() => {
              wakeBookControls();
              requestAnimationFrame(() =>
                bookFooter.current
                  ?.querySelector<HTMLButtonElement>(
                    ".page-controls button:not(:disabled)",
                  )
                  ?.focus({ preventScroll: true }),
              );
            }}
          >
            <span aria-hidden="true" />
          </button>
        )}
        <footer
          className="reading-progress"
          ref={bookFooter}
          inert={bookControlsHidden}
          aria-hidden={bookControlsHidden || undefined}
          onPointerDown={wakeBookControls}
          onFocus={wakeBookControls}
          onBlur={wakeBookControls}
        >
          {bookLayout ? (
            <button
              className="book-footer-action"
              aria-label={L("Mục lục sách", "Book contents")}
              aria-expanded={!!sidebar}
              onClick={toggleSidebar}
            >
              <Menu size={18} />
              <span>{L("Mục lục", "Contents")}</span>
            </button>
          ) : (
            <span>{book.meta[locale].title}</span>
          )}
          {paged ? (
            <div className="page-controls">
              {bookLayout && (
                <IconButton
                  icon={ChevronsLeft}
                  label={L("Đầu chương", "First page of chapter")}
                  disabled={!ready || !restored.current || page === 0}
                  onClick={() => jumpPage(0)}
                />
              )}
              <IconButton
                icon={ChevronLeft}
                label={L("Trang trước", "Previous page")}
                disabled={
                  !ready ||
                  !restored.current ||
                  (page === 0 && !(bookLayout && previous))
                }
                onClick={() => turnPage(-1)}
              />
              <span aria-live={bookLayout ? "polite" : undefined}>
                {bookLayout
                  ? `${page * (double ? 2 : 1) + 1}${double && page * 2 + 2 <= leaves ? `–${page * 2 + 2}` : ""} / ${leaves}`
                  : `${page + 1} / ${pages}`}
              </span>
              <IconButton
                icon={ChevronRight}
                label={L("Trang sau", "Next page")}
                disabled={
                  !ready ||
                  !restored.current ||
                  (page >= pages - 1 && !(bookLayout && next))
                }
                onClick={() => turnPage(1)}
              />
              {bookLayout && (
                <IconButton
                  icon={ChevronsRight}
                  label={L("Cuối chương", "Last page of chapter")}
                  disabled={!ready || !restored.current || page >= pages - 1}
                  onClick={() => jumpPage(pages - 1)}
                />
              )}
            </div>
          ) : (
            <span>{Math.round(ratio * 100)}%</span>
          )}
          {bookLayout && (
            <button
              className="book-footer-action"
              aria-label={L("Chuyển sang Ebook", "Switch to Ebook")}
              onClick={() => updateSettings({ ...settings, layout: "ebook" })}
            >
              <FileText size={18} />
              <span>Ebook</span>
            </button>
          )}
          <div className="progress-track">
            <i style={{ width: `${ratio * 100}%` }} />
          </div>
        </footer>
      </main>
      {panel === "tools" && (
        <Panel
          title={L("Tiện ích đọc", "Reading tools")}
          onClose={closePanel}
          closeLabel={L("Đóng", "Close")}
        >
          <div className="reading-tool-links">
            <button
              className="secondary-button"
              onClick={() => togglePanel("parallel")}
            >
              {L("Đọc đối chiếu VI–EN", "Compare VI–EN")}
            </button>
            <button
              className="secondary-button"
              onClick={() => togglePanel("recent")}
            >
              {L("Vị trí gần đây", "Recent positions")}
            </button>
            <button
              className="secondary-button"
              onClick={() => togglePanel("saved")}
            >
              {L("Sổ tay đã lưu", "Saved lookups")}
            </button>
            <button
              className="secondary-button"
              onClick={() => togglePanel("guide")}
            >
              {L("Hướng dẫn thao tác", "Reading guide")}
            </button>
          </div>
          {paged && !isPdf ? (
            <form
              className="page-jump"
              onSubmit={(event) => {
                event.preventDefault();
                try {
                  const target = parsePageInput(pageInput, jumpCount);
                  closePanel();
                  jumpPage(Math.floor(target / jumpStride));
                } catch {
                  setPageError(
                    L(
                      `Nhập số trang từ 1 đến ${jumpCount}.`,
                      `Enter a page from 1 to ${jumpCount}.`,
                    ),
                  );
                }
              }}
            >
              <label>
                {L("Đến trang", "Go to page")}
                <input
                  inputMode="numeric"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                />
              </label>
              <p className="tiny muted">
                {L(
                  "Số trang trong chương hiện tại.",
                  "Page number within this chapter.",
                )}{" "}
                1–{jumpCount}
              </p>
              {pageError && <p role="alert">{pageError}</p>}
              <button className="primary-button" type="submit">
                {L("Đi đến trang", "Go to page")}
              </button>
            </form>
          ) : (
            <p>
              {isPdf
                ? L(
                    "Dùng ô số trang trên thanh PDF.",
                    "Use the PDF page controls.",
                  )
                : L(
                    "Chọn giao diện Sách hoặc Trang đơn/đôi để nhập số trang.",
                    "Choose Book or single/double-page mode to jump by page number.",
                  )}
            </p>
          )}
          <OfflineDownloads locale={locale} />
        </Panel>
      )}
      {panel === "guide" && (
        <ReaderGuide locale={locale} onClose={closePanel} />
      )}
      {panel === "lookup" && lookupRequest?.chapterId===chapterId && lookupRequest.locale===locale && lookupRequest.revision===revision && (
        <NovelLookup request={lookupRequest} book={book} offline={offline} onClose={closePanel} onSelectRequest={setLookupRequest} onCompare={(focus)=>{setComparisonFocus(focus);setPanel('parallel');}}/>
      )}
      {panel === "saved" && (
        <SavedLookupsPanel
          locale={locale}
          chapterId={chapterId}
          revision={revision}
          book={book}
          onClose={closePanel}
          onOpenLookup={(req) => {
            setLookupRequest(req);
            setPanel("lookup");
          }}
          onNavigate={(href) => {
            window.location.assign(href);
          }}
        />
      )}
      {panel === "parallel" && (
        <ParallelReader
          locale={locale}
          chapterId={chapterId}
          settings={settings}
          offlineBook={offline ? book : undefined}
          fontFamily={fontFamily}
          focus={comparisonFocus}
          onClose={closePanel}
          onRead={(language, id) => {
            closePanel();
            if (language === locale) go(id);
            else
              window.location.assign(
                offline
                  ? `/offline?locale=${language}&chapter=${id}`
                  : `/${language}/read/${id}`,
              );
          }}
        />
      )}
      {panel === "recent" && (
        <Panel
          title={L("Vị trí gần đây", "Recent positions")}
          onClose={closePanel}
          closeLabel={L("Đóng", "Close")}
        >
          <p className="tiny muted">
            {L(
              "Vị trí trước khi đổi chương, nhảy trang, tìm kiếm hoặc mở ghi chú. Giữ riêng theo ngôn ngữ.",
              "Positions before chapter changes, page jumps, search or annotations. Stored separately for each language.",
            )}
          </p>
          <ol className="recent-places">
            {recentPlaces
              .filter((p) => p.locale === locale)
              .map((p, index) => {
                const content = book.chapters.find(
                    (c) => c.id === p.chapterId,
                  )?.[locale],
                  valid = content?.revision === p.revision;
                return (
                  <li key={p.at + ":" + index}>
                    <button
                      className="secondary-button"
                      disabled={!valid}
                      onClick={() => restoreVisit(p)}
                    >
                      {content?.title ?? p.chapterId} ·{" "}
                      {Math.round(p.ratio * 100)}%
                    </button>
                    <small>
                      {new Date(p.at).toLocaleString(
                        locale === "vi" ? "vi-VN" : "en-US",
                      )}
                      {!valid
                        ? " · " +
                          L("Bản cũ/đã thu hồi", "Older/withdrawn edition")
                        : ""}
                    </small>
                  </li>
                );
              })}
          </ol>
          {!recentPlaces.some((p) => p.locale === locale) && (
            <p>{L("Chưa có vị trí gần đây.", "No recent positions yet.")}</p>
          )}
        </Panel>
      )}
      {panel === "settings" && (
        <ReaderSettingsPanel
          locale={locale}
          settings={settings}
          setSettings={updateSettings}
          onClose={closePanel}
          onRestore={restoreDeviceData}
          onBeforeExport={async () => {
            await progressSaver.flush();
            await listeningSaver.flush();
          }}
          isPdf={!!isPdf}
        />
      )}
      {panel === "voice" && (
        <Panel
          title={L("Giọng đọc & tốc độ", "Voice & speed")}
          onClose={closePanel}
          closeLabel={L("Đóng", "Close")}
        >
          <p className="muted">
            {L(
              "Giọng đọc do trình duyệt và thiết bị cung cấp.",
              "Voices are supplied by your browser and device.",
            )}
          </p>
          {!speech.supported && (
            <p role="status">
              {L(
                "Trình duyệt này chưa hỗ trợ đọc giọng nói.",
                "Speech synthesis is unavailable in this browser.",
              )}
            </p>
          )}
          {speech.supported && (
            <>
              <p className="tiny muted" role="status">
                {availableVoices.length === 0
                  ? L(
                      "Trình duyệt chưa cung cấp giọng tiếng Việt. Đã tắt đọc để tránh dùng nhầm giọng ngôn ngữ khác.",
                      "No English voice is available. Reading is disabled to avoid using another language.",
                    )
                  : L(
                      `${availableVoices.length} giọng đọc tiếng Việt trên thiết bị.`,
                      `${availableVoices.length} ${availableVoices.length === 1 ? "voice" : "voices"} available for English.`,
                    )}
              </p>
              <button
                className="secondary-button"
                onClick={() => {
                  setVoiceQuery("");
                  speech.refreshVoices();
                }}
              >
                {L("Làm mới giọng đọc", "Refresh voices")}
              </button>
              {availableVoices.length <= 1 && (
                <details className="voice-help" open={availableVoices.length===0}>
                  <summary>
                    {L("Cài giọng trên Android", "More voices on Android")}
                  </summary>
                  <p>
                    {L(
                      "Trong Cài đặt Android, tìm “Chuyển văn bản thành giọng nói” (Text-to-speech). Chọn công cụ của Google nếu có, mở bánh răng → Cài đặt dữ liệu giọng nói → Tiếng Việt (hoặc English khi đọc EN). Chọn ngôn ngữ tương ứng và bấm Phát trong cài đặt để kiểm tra. Sau đó mở lại Chrome, quay về web và bấm Làm mới giọng đọc. Tên mục có thể khác tùy máy.",
                      "In Android settings, search for “Text-to-speech”. Choose the Google engine if available, open its settings and install Vietnamese or English voice data. Select the matching language and play the system sample. Reopen Chrome, then refresh voices here. Setting names vary by device.",
                    )}
                  </p>
                  <p>
                    {L(
                      "Web chỉ dùng được những giọng trình duyệt cung cấp; cài thêm dữ liệu không bảo đảm trình duyệt sẽ liệt kê thêm lựa chọn.",
                      "This website can only use voices exposed by the browser; installing voice data may not add selectable browser voices.",
                    )}
                  </p>
                  <a
                    href={`https://support.google.com/accessibility/android/answer/6006983?hl=${locale}`}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {L(
                      "Hướng dẫn cài giọng trên Android",
                      "Android voice setup guide",
                    )}
                  </a>
                </details>
              )}
            </>
          )}
          {availableVoices.length > 1 && (
            <label className="search-field">
              <Search size={15} />
              <input
                aria-label={L("Tìm giọng đọc", "Search voices")}
                placeholder={L(
                  "Tìm giọng hoặc ngôn ngữ…",
                  "Find a voice or language…",
                )}
                value={voiceQuery}
                onChange={(e) => setVoiceQuery(e.target.value)}
              />
            </label>
          )}
          <label className="field-group">
            {L("Chọn giọng đọc", "Choose voice")}
            <select
              aria-label={L("Chọn giọng đọc", "Choose voice")}
              disabled={!availableVoices.length}
              value={
                availableVoices.some((v) => v.name === settings.voice)
                  ? settings.voice
                  : ""
              }
              onChange={(e) => {
                updateSettings({ ...settings, voice: e.target.value });
              }}
            >
              <option value="">
                {availableVoices.length?L("Tự chọn giọng tiếng Việt", "Automatic English voice"):L("Chưa có giọng tiếng Việt", "No English voice available")}
              </option>
              {availableVoices
                .filter(
                  (v) =>
                    availableVoices.length <= 1 ||
                    `${v.name} ${v.lang}`
                      .toLowerCase()
                      .includes(voiceQuery.toLowerCase()),
                )
                .map((v) => (
                  <option
                    key={`${v.voiceURI}:${v.lang}:${v.name}`}
                    value={v.name}
                  >
                    {v.name} · {v.lang}
                  </option>
                ))}
            </select>
          </label>
          <label className="field-group range-label">
            {L("Tốc độ đọc", "Reading speed")}
            <output>{settings.rate.toFixed(1)}×</output>
            <input
              aria-label={L("Tốc độ đọc", "Reading speed")}
              type="range"
              min=".5"
              max="2"
              step=".1"
              value={settings.rate}
              onChange={(e) => {
                updateSettings({ ...settings, rate: +e.target.value });
              }}
            />
          </label>
          <label className="check-label">
            <input
              type="checkbox"
              checked={settings.shortPauses}
              aria-describedby="speech-pause-help"
              onChange={(e) =>
                updateSettings({ ...settings, shortPauses: e.target.checked })
              }
            />
            {L("Ngắt nghỉ ngắn", "Shorter punctuation pauses")}
          </label>
          <p id="speech-pause-help" className="tiny muted">
            {L(
              "Đọc liền mạch hơn ở dấu . : ; … và gạch ngang. Tắt để dùng nhịp gốc của giọng đọc. Mức nghỉ tùy thiết bị.",
              "Lighter pauses at . : ; … and dashes. Turn off for the voice’s original phrasing. Timing varies by device.",
            )}
          </p>
          <label className="check-label">
            <input
              type="checkbox"
              checked={settings.autoNext}
              onChange={(e) =>
                updateSettings({ ...settings, autoNext: e.target.checked })
              }
            />
            {L("Tự nghe tiếp chương kế", "Continue to the next chapter")}
          </label>
          <p className="tiny muted">
            {L(
              "Áp dụng khi nghe hết chương văn bản; dừng ở phần thiếu bản dịch hoặc PDF. Không tự phát khi mở web.",
              "Continues after a text chapter finishes; stops at missing translations or PDFs. Opening the website does not start playback.",
            )}
          </p>
          <PronunciationEditor
            locale={locale}
            rules={pronunciations}
            onSave={async (rules) => {
              await writePreference("pronunciation:" + locale, rules);
              setPronunciations(rules);
              notify(
                L(
                  "Đã lưu từ điển phát âm trên thiết bị.",
                  "Pronunciations saved on this device.",
                ),
              );
            }}
          />
          <div className="button-row">
            <button
              className="primary-button"
              style={{ flex: 1 }}
              disabled={!speech.supported || !edition || (!speech.playing&&!speech.paused&&!availableVoices.length)}
              onClick={toggleSpeech}
            >
              {speech.playing ? <Pause size={16} /> : <Play size={16} />}{" "}
              {speech.playing
                ? L("Tạm dừng đọc", "Pause reading")
                : speech.paused
                  ? L("Tiếp tục đọc", "Resume reading")
                  : L("Đọc chương này", "Read this chapter")}
            </button>
            {(speech.playing || speech.paused) && (
              <button
                className="secondary-button"
                onClick={() => {
                  nextSpeech.current = null;
                  speech.stop();
                  void listeningSaver.flush().catch(() => {});
                }}
              >
                <Square size={16} />
                {L("Dừng đọc", "Stop reading")}
              </button>
            )}
          </div>
          {!isPdf && chapter?.vi?.kind === "text" && chapter?.en?.kind === "text" && (
            <button
              type="button"
              className="secondary-button"
              style={{ width: "100%", marginTop: 8 }}
              disabled={!speech.supported || bilingualLoading || !availableVoices.length}
              onClick={async () => {
                setBilingualLoading(true);
                setMessage("");
                try {
                  const [{ warmChapterAlignment }, { buildBilingualSpeechQueue }] =
                    await Promise.all([
                      import("../lib/offline-alignment"),
                      import("../lib/bilingual-speech"),
                    ]);
                  const art = await warmChapterAlignment(book, chapterId);
                  if (!art) {
                    setMessage(
                      L(
                        "Chưa tải được dữ liệu đối ứng cho chế độ đọc song ngữ.",
                        "Alignment data is unavailable for bilingual reading.",
                      ),
                    );
                    return;
                  }
                  const queue = buildBilingualSpeechQueue(art, locale);
                  if (!queue.length) return;
                  nextSpeech.current = null;
                  setAuto(false);
                  speech.speakSegments(queue);
                } finally {
                  setBilingualLoading(false);
                }
              }}
            >
              <Play size={16} />{" "}
              {bilingualLoading
                ? L("Đang chuẩn bị đọc song ngữ…", "Preparing bilingual reading…")
                : L("Đọc song ngữ (VI → EN)", "Bilingual reading (EN → VI)")}
            </button>
          )}
          {!speech.playing &&
            !speech.paused &&
            listening &&
            !listening.completed && (
              <div className="saved-listening">
                <p className="tiny muted">
                  {heardEdition?.title ??
                    L("Phần nghe đã lưu", "Saved listening position")}
                </p>
                {canListen ? (
                  <button
                    className="secondary-button"
                    onClick={continueListening}
                  >
                    <Headphones size={16} />
                    {L("Nghe tiếp", "Continue listening")}
                  </button>
                ) : (
                  <p role="status" className="tiny">
                    {L(
                      "Nội dung đã đổi hoặc không còn xuất bản. Hãy chọn chỗ nghe mới.",
                      "This edition changed or is no longer published. Choose a new listening position.",
                    )}
                  </p>
                )}
              </div>
            )}
        </Panel>
      )}
      {panel === "scroll" && (
        <Panel
          title={L("Tự cuộn", "Auto-scroll")}
          onClose={closePanel}
          closeLabel={L("Đóng", "Close")}
        >
          <div className="field-group range-label">
            <label htmlFor={autoSpeedId}>
              {L("Tốc độ cuộn", "Scroll speed")}
            </label>
            <output>{settings.scrollSpeed}</output>
            <input
              type="range"
              min="8"
              max="100"
              id={autoSpeedId}
              value={settings.scrollSpeed}
              onChange={(e) =>
                updateSettings({ ...settings, scrollSpeed: +e.target.value })
              }
            />
          </div>
          <button
            className="primary-button full-width"
            onClick={() => {
              speech.stop();
              setAuto(!auto);
            }}
          >
            {auto ? <Square size={16} /> : <Play size={16} />}{" "}
            {auto
              ? L("Dừng tự cuộn", "Stop auto-scroll")
              : L("Bắt đầu tự cuộn", "Start auto-scroll")}
          </button>
        </Panel>
      )}
      <Soundscape
        open={panel === "sound"}
        onClose={closePanel}
        locale={locale}
      />
      {selection && (
        <div
          className="selection-toolbar"
          style={{ left: selection.left, top: selection.top }}
          role="region"
          aria-label={L("Thao tác với đoạn chọn", "Selection actions")}
        >
          <div className="selection-summary">
            <q>{selection.text.slice(0, 90)}</q>
            <IconButton
              icon={X}
              label={L("Đóng", "Close")}
              onClick={() => {
                setSelection(null);
                window.getSelection()?.removeAllRanges();
              }}
            />
          </div>
          <div className="selection-actions">
            <button
              onClick={() => speech.speak(selection.text, selection.start)}
            >
              <Volume2 size={15} />
              {L("Đọc đoạn chọn", "Read selection")}
            </button>
            <button
              onClick={() =>
                speech.speak(
                  (contentRef.current?.textContent ?? "").slice(
                    selection.start,
                  ),
                  selection.start,
                )
              }
            >
              <Play size={15} />
              {L("Đọc từ đây", "Read from here")}
            </button>
            <button onClick={() => copy(selection.text)}>
              <Copy size={15} />
              {L("Sao chép", "Copy")}
            </button>
            <button disabled={isPdf} onClick={()=>{
              if(selection.text.length>2000){notify(L('Hãy chọn tối đa 2.000 ký tự để tra.','Select up to 2,000 characters to look up.'));return;}
              setLookupRequest({chapterId,locale,revision,start:selection.start,end:selection.end,text:selection.text});
              if(speech.playing&&!speech.paused)speech.pause();
              setAuto(false);touchTurns.current=[];queuedChapter.current=null;physicalFlip.current?.cancel();
              if(mobile||bookLayout)setSidebar(false);
              setPanel('lookup');setSelection(null);window.getSelection()?.removeAllRanges();
            }}>
              <Languages size={15} />
              {L('Tra VI↔EN','Look up VI↔EN')}
            </button>
            <button onClick={() => setQuote(selection.text)}>
              <Quote size={15} />
              {L("Trích dẫn", "Quote")}
            </button>
          </div>
          <label className="note-field">
            <Highlighter size={15} />
            <input
              aria-label={L("Ghi chú cho đoạn chọn", "Note for this passage")}
              placeholder={L("Thêm ghi chú…", "Add a note…")}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <div className="color-options">
            {annotationColors.map((c) => (
              <button
                key={c}
                aria-label={`${L("Đánh dấu", "Highlight")} ${c}`}
                style={{ background: c }}
                onClick={() => addNote(c)}
              />
            ))}
          </div>
        </div>
      )}
      {activeImage && (
        <div className="image-toolbar">
          <ImageIcon size={18} />
          <button onClick={() => setImageOpen(true)}>
            <Maximize size={16} />
            {L("Xem ảnh", "View image")}
          </button>
          <button onClick={() => addNote(annotationColors[0], activeImage)}>
            <BookmarkPlus size={16} />
            {L("Đánh dấu ảnh", "Bookmark image")}
          </button>
          <input
            aria-label={L("Ghi chú ảnh", "Image note")}
            placeholder={L("Ghi chú…", "Note…")}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <IconButton
            icon={X}
            label={L("Đóng", "Close")}
            onClick={() => setActiveImage(null)}
          />
        </div>
      )}
      <dialog
        className="quote-dialog"
        ref={quoteDialog}
        onClose={() => setQuote("")}
      >
        <div className="dialog-heading">
          <h2>{L("Trích dẫn", "Quote")}</h2>
          <IconButton
            icon={X}
            label={L("Đóng", "Close")}
            onClick={() => quoteDialog.current?.close()}
          />
        </div>
        <blockquote>{quote}</blockquote>
        <p>
          {book.author} · {book.meta[locale].title}
        </p>
        <div className="button-row">
          <button
            className="secondary-button"
            onClick={() =>
              copy(`“${quote}”\n— ${book.author}, ${edition?.title}`)
            }
          >
            <Copy size={16} />
            {L("Sao chép trích dẫn", "Copy quote")}
          </button>
          <button className="primary-button" onClick={downloadQuote}>
            <Download size={16} />
            {L("Tải ảnh trích dẫn", "Download quote image")}
          </button>
        </div>
        {quote.length > 1600 && (
          <p className="tiny muted">
            {L(
              "Ảnh dùng tối đa 1.600 ký tự đầu; sao chép giữ toàn bộ đoạn chọn.",
              "Images use up to the first 1,600 characters; copying keeps the entire selection.",
            )}
          </p>
        )}
      </dialog>
      <dialog
        className="image-dialog"
        ref={imageDialog}
        onClose={() => setImageOpen(false)}
      >
        <IconButton
          icon={X}
          label={L("Đóng", "Close")}
          onClick={() => imageDialog.current?.close()}
        />
        {activeImage && <img src={activeImage.src} alt={activeImage.alt} />}
      </dialog>
      {message && (
        <div className="toast" role="status">
          {message}
          <button
            aria-label={L("Đóng thông báo", "Dismiss notification")}
            onClick={() => setMessage("")}
          >
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}
function ArrowRightIcon() {
  return <ExternalLink size={16} />;
}
