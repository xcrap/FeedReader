import { upgradeBrowserStorage } from "./upgrade";
import { createRoot } from "react-dom/client";
import { notify as showToast } from "formafui/toast";
import {
  Avatar,
  Badge,
  Button,
  Cluster,
  EmptyState,
  Input,
  InputGroup,
  Kbd,
  PageHeader,
  Switch,
  ToastRegion,
} from "formafui/react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Archive,
  ArrowRight,
  BarChart3,
  CloudDownload,
  Focus,
  LayoutPanelTop,
  BookOpen,
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  Bookmark,
  Building2,
  Camera,
  CheckCheck,
  ArrowUp,
  ArrowDown,
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Code2,
  Folder,
  Globe2,
  Images,
  Inbox,
  Lightbulb,
  Menu,
  PanelLeft,
  PenTool,
  Plus,
  RefreshCw,
  Rss,
  Search,
  Settings2,
  Sparkles,
  Sun,
  Type,
  X,
} from "lucide-react";
import {
  api,
  Brand,
  IconButton,
  SourceIcon,
  Spinner,
  Modal,
  DialogPresence,
  type Action,
  type Article,
  type Feed,
} from "./common";
import { mutedIds } from "./collectionLogic";
import { articleQueue } from "./writes";
import { imageQueue } from "./images";
import { atFeedEnd, crossedUnread, groupUnread } from "./read";
import { FolderPreferences, Layout } from "./Preferences";
import {
  batchSize,
  folderOf,
  folderStory,
  folderVisit,
  hasArchives,
  isInbox,
  lastView,
  removedView,
  nextUnreadFolder,
  incomingArticles,
  showArrivals,
  mergeLibrary,
  preferences,
  savePreferences,
  selection,
  useTimeline,
  visibleArticles,
  visibleStory,
  type FolderVisit,
  type Preferences,
  type Snapshot,
} from "./timeline";
import Manage from "./Manage";
import { Reader, Story, StoryList } from "./Stories";
import {
  useCollections,
  CollectionNav,
  CollectionDialogs,
} from "./collections";
import { Boards, Statistics, type BoardDraft } from "./LibraryTools";
import {
  clearDownloads,
  localLibrary,
  logoutKey,
  type Download,
  downloaded,
  syncDownloadedState,
  changeDownload,
  copiesChanged,
  type DownloadAction,
  sendChange,
  applyChange,
  localChanges,
  syncChanges,
  type Account,
} from "./offline";
import {
  cachedProgress,
  fetchReading,
  hasPendingReading,
  saveProgress,
  type Progress,
} from "./sync";
import { pollLibrary } from "./poll";
import type { Revisions } from "../src/revisions";
import type { Collections } from "../src/collections";
import Login from "./Login";
import { DigestDownloads } from "./DigestDownloads";

const nav = [
  ["today", "Today", Sun],
  ["all", "All articles", Inbox],
  ["saved", "Read later", Bookmark],
  ["history", "Recently read", Clock3],
] as const;
function category(title: string) {
  const key = title.toLowerCase();
  const match = [
    [/archit|house/, Building2, "#e8a576"],
    [/cod|dev|program/, Code2, "#af9bf9"],
    [/design|art/, PenTool, "#f493b8"],
    [/inspir|idea/, Lightbulb, "#eace72"],
    [/internet|tech|web/, Globe2, "#84b9ff"],
    [/photo/, Camera, "#6bd4bd"],
    [/tumblr|type/, Type, "#93a9d9"],
    [/vis|image/, Images, "#ed9386"],
  ] as const;
  const [, Icon, color] = match.find(([r]) => r.test(key)) || [
    null,
    Folder,
    "#b2bac5",
  ];
  return <Icon color={color} />;
}
function useWide() {
  const [width, setWidth] = useState(innerWidth);
  useEffect(() => {
    const update = () => setWidth(innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return width;
}
type User = Account;
function App() {
  const [user, setUser] = useState<User>(),
    [error, setError] = useState(false);
  useEffect(() => {
    api<User>("me")
      .then((account) => {
        if (!account.email) void clearDownloads(false);
        setUser(account);
      })
      .catch(() => setError(true));
  }, []);
  useEffect(() => {
    if (!user?.email) return;
    const expire = () => {
      setUser(undefined);
      void clearDownloads(false).finally(() => location.reload());
    };
    const check = () => {
      if (user.expires <= Date.now()) expire();
    };
    const storage = (event: StorageEvent) => {
      if (event.key === logoutKey) expire();
    };
    const timer = setTimeout(expire, Math.max(0, user.expires - Date.now()));
    window.addEventListener("storage", storage);
    window.addEventListener("pageshow", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("storage", storage);
      window.removeEventListener("pageshow", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [user]);
  if (error)
    return (
      <main className="loading">
        <Button variant="secondary" onClick={() => location.reload()}>
          Reconnect
        </Button>
      </main>
    );
  if (!user)
    return (
      <main className="loading">
        <Brand />
      </main>
    );
  return user.email ? <Workspace user={user} /> : <Login />;
}
function Workspace({ user }: { user: User }) {
  const [data, setData] = useState<Snapshot>({
    pending: new Set(),
    articles: [],
    feeds: [],
    busy: false,
  });
  const [first, setFirst] = useState(true),
    [error, setError] = useState(false);
  const [view, setView] = useState("today"),
    [query, setQuery] = useState(""),
    [expanded, setExpanded] = useState<string[]>([]);
  const collections = useCollections(
    data.feeds,
    data.articles,
    view,
    goto,
    () => load(undefined, "filters"),
  );
  const [tools, setTools] = useState<"stats" | "boards" | BoardDraft>();
  const [focus, setFocus] = useState(false);
  const [offline, setOffline] = useState(!!user.offline);
  const [downloads, setDownloads] = useState(new Map<number, Download>());
  const [progress, setProgress] = useState<Progress[]>([]);
  const saving = useRef(new Set<number>());
  const [prefs, setPrefs] = useState(() => preferences(""));
  const [visit, setVisit] = useState<FolderVisit>("timeline");
  const { layout, reverse, autoRead } = prefs;
  const archivedView = hasArchives(view);
  const archiveSearch = archivedView && !!query.trim();
  const unread =
    visit === "timeline" &&
    !collections.fixedStatus &&
    (isInbox(view) || prefs.unread) &&
    !archiveSearch;
  const [editingPrefs, setEditingPrefs] = useState(false);
  const [panel, setPanel] = useState<"settings" | "add" | Feed | null>(null);
  const notices = useRef<HTMLDivElement>(null);
  function notify(message: string, undo?: () => void) {
    if (!notices.current) return;
    showToast(notices.current, message, {
      id: "library",
      duration: 5000,
      action: undo ? { label: "Undo", onClick: undo } : undefined,
    });
  }
  const [collapsed, setCollapsed] = useState(false),
    [drawer, setDrawer] = useState(false);
  const [slide, setSlide] = useState(0);
  const [reading, setReading] = useState<{
    id: number;
    order: number[];
    local: boolean;
  }>();
  const [now, setNow] = useState(Date.now);
  const width = useWide(),
    isMobile = width < 880;
  useLayoutEffect(() => {
    if (!isMobile) setDrawer(false);
  }, [isMobile]);
  const search = useRef<HTMLInputElement>(null);
  const version = useRef(0);
  const initialized = useRef(false);
  const disconnected = useRef(false);
  const onlineReader = useRef(false);
  useLayoutEffect(() => {
    onlineReader.current = !!reading && !reading.local;
  }, [reading]);
  const manualUnread = useRef(new Set<number>());
  // An explicit choice while the body is loading wins over automatic reading.
  const keepUnread = useRef(false);
  const touchStart = useRef<number | null>(null);
  const scrollUntil = useRef(0);
  const [passed, setPassed] = useState<Set<number>>(() => new Set());
  const [writes] = useState(() =>
    articleQueue(sendChange, () => {
      notify("Could not save. Please try again.");
      void load();
    }),
  );
  const loading = useRef(0);
  const startingRefresh = useRef(false);
  const [manualRefresh, setManualRefresh] = useState(false);
  const [preload] = useState(imageQueue);
  const downloadRevision = useRef(0);
  useEffect(() => {
    if (data.feeds.length && !offline)
      preload({
        ...data,
        articles: data.articles.filter((a) => !collections.muted.has(a.id)),
        feeds: data.feeds.filter((f) => !f.paused),
      });
  }, [data.feeds, preload]);
  const last = useRef<Revisions | undefined>(undefined);
  const replayPending = useRef(false);
  const [settingsRevision, setSettingsRevision] = useState(0);
  async function load(
    target?: string,
    mode: "full" | "poll" | "filters" = "full",
  ): Promise<Collections | undefined> {
    if (
      mode === "poll" &&
      (document.hidden || loading.current || startingRefresh.current)
    )
      return;
    const current = ++version.current;
    loading.current = current;
    try {
      await writes.done();
      if (current !== version.current) return;
      const replayed = await syncChanges().then(
        () => true,
        () => false,
      );
      if (current !== version.current) return;
      // Replaying an older action may leave the server revision unchanged.
      // Drop the optimistic overlay even when another device won the write.
      if (replayed && replayPending.current && last.current)
        last.current.library = -1;
      const previous = mode === "full" ? undefined : last.current;
      const beforeDownload = downloadRevision.current;
      let update = await pollLibrary(previous);
      if (current !== version.current) return;
      const readingVersion = update.revisions?.reading ?? -1;
      const readSettings =
        !previous ||
        !update.revisions ||
        previous.reading !== update.revisions.reading ||
        hasPendingReading();
      let readingFailed = false;
      const [positions, stored] = await Promise.all([
        readSettings
          ? fetchReading().catch(() => {
              readingFailed = true;
              return cachedProgress();
            })
          : undefined,
        !previous || update.offline
          ? downloaded(user).catch(() => new Map<number, Download>())
          : downloads,
      ]);
      if (current !== version.current) return;
      let filters = collections.library;
      if (
        !update.offline &&
        (collections.problem ||
          !update.revisions ||
          filters.revision !== update.revisions.collections ||
          !previous)
      ) {
        let pending = await collections.prepare();
        if (current !== version.current) return;
        if (
          pending &&
          (!pending.consistent ||
            pending.revision !== update.revisions?.collections)
        ) {
          pending = await collections.prepare(true);
          if (current !== version.current) return;
          if (pending?.snapshot) update = pending.snapshot;
        }
        if (
          !pending?.consistent ||
          pending.revision !== update.revisions?.collections
        ) {
          collections.unavailable();
          setError(true);
          return;
        }
        const installed = pending.apply();
        if (!installed) return;
        filters = installed;
      }
      const response = update.library;
      last.current = update.revisions && {
        ...update.revisions,
        // A failed read or concurrent retry must not hide a later setting.
        reading: readingFailed || positions === null ? -1 : readingVersion,
      };
      if (beforeDownload === downloadRevision.current && stored !== downloads) {
        setDownloads(stored);
      }
      if (positions) {
        setProgress(positions);
        setSettingsRevision((n) => n + 1);
      }
      setError(false);
      const time = Date.now();
      setNow((prior) =>
        Math.floor(prior / 60000) === Math.floor(time / 60000) ? prior : time,
      );
      if (!response) {
        setData((prev) =>
          !update.feeds && prev.busy === update.busy
            ? prev
            : { ...prev, busy: update.busy, feeds: update.feeds ?? prev.feeds },
        );
        return filters;
      }
      replayPending.current = !replayed;
      if (
        !update.offline &&
        stored.size &&
        beforeDownload === downloadRevision.current
      ) {
        // Keep filter and article renders together. Cache writes may take
        // longer and must never replace a newer download or local action.
        void syncDownloadedState(stored, response.articles).then((next) => {
          if (
            next !== stored &&
            current === version.current &&
            beforeDownload === downloadRevision.current
          )
            setDownloads(next);
        });
      }
      localChanges(response.articles);
      setOffline(!!update.offline);
      // A background poll can lose connectivity while a story is open.
      // Keep its loaded text in place until the reader closes.
      if (update.offline && onlineReader.current) return;
      const reveal =
        !initialized.current ||
        !!target ||
        disconnected.current !== !!update.offline;
      disconnected.current = !!update.offline;
      if (reveal) {
        const linked = target
          ? undefined
          : folderStory(location.hash, response);
        const smartIds = filters.rules
          .filter((r) => r.enabled && r.kind === "smart")
          .map((r) => r.id);
        const start = update.offline
          ? "offline"
          : target || linked?.view || lastView(response.feeds, smartIds);
        const hidden = mutedIds(filters.rules);
        setVisit(
          folderVisit(
            start,
            {
              ...response,
              articles: response.articles.filter((a) => !hidden.has(a.id)),
            },
            linked?.id,
          ),
        );
        setView(start);
        setQuery("");
        const parent = folderOf(start, response.feeds);
        setPrefs(preferences(parent, start.startsWith("feed:")));
        if (start.startsWith("feed:") && parent)
          setExpanded((prev) => Array.from(new Set([...prev, parent])));
        initialized.current = true;
      }
      setData((prev) => mergeLibrary(prev, response, reveal));
      setReading((reader) => {
        if (!reader) return reader;
        if (reader.local && beforeDownload !== downloadRevision.current)
          return reader;
        const remaining = reader.local
          ? new Set(stored.keys())
          : new Set(response.articles.map((a) => a.id));
        return remaining.has(reader.id)
          ? {
              ...reader,
              order: reader.order.filter((id) => remaining.has(id)),
            }
          : undefined;
      });
      setFirst(false);
      return filters;
    } catch {
      if (current === version.current) setError(true);
    } finally {
      if (loading.current === current) loading.current = 0;
    }
  }
  const poll = useEffectEvent(() => void load(undefined, "poll"));
  useEffect(() => {
    if (!reading && offline && !disconnected.current && initialized.current)
      void load();
  }, [reading, offline]);
  useEffect(() => {
    writes.resume();
    void load();
    function reconnect() {
      void load();
    }
    window.addEventListener("online", reconnect);
    window.addEventListener("pagehide", writes.leaving);
    function resume() {
      poll();
    }
    const timer = setInterval(resume, 60000);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", reconnect);
      window.removeEventListener("pagehide", writes.leaving);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);
  useEffect(() => {
    if (!data.busy) return;
    const timer = setInterval(() => poll(), 2200);
    return () => clearInterval(timer);
  }, [data.busy]);
  useLayoutEffect(() => {
    manualUnread.current.clear();
    setPassed(new Set());
  }, [view, query, unread, reverse]);
  const { feeds, articles } = data;
  const latestArticles = useRef(articles);
  useLayoutEffect(() => {
    latestArticles.current = articles;
  }, [articles]);
  // A refresh from another device can remove the current subscription or folder.
  useLayoutEffect(() => {
    if (
      !first &&
      (removedView(view, feeds) ||
        (view.startsWith("smart:") &&
          !collections.title &&
          !collections.problem))
    ) {
      setView("all");
      setVisit("timeline");
      setQuery("");
      setPrefs(preferences(""));
      setEditingPrefs(false);
    }
  }, [first, view, feeds, collections.title, collections.problem]);
  const activeFeeds = feeds.filter((f) => !f.paused);
  const feedsByID = new Map(feeds.map((f) => [f.id, f]));
  const folders = [...new Set(activeFeeds.map((f) => f.folder))].sort((a, b) =>
    a.localeCompare(b),
  );
  const folder = view.startsWith("folder:") ? view.slice(7) : "";
  const currentFeed = view.startsWith("feed:")
    ? feedsByID.get(Number(view.slice(5)))
    : undefined;
  const searchTerm = query.trim().toLowerCase();
  const scope =
    collections.title ||
    (view === "offline" ? "Offline" : "") ||
    folder ||
    currentFeed?.title ||
    nav.find(([id]) => id === view)?.[1] ||
    "All articles";
  const title = searchTerm ? "Search results" : scope;
  const prefFolder = folder || currentFeed?.folder || "";
  useLayoutEffect(() => {
    if (first) return;
    if (!prefFolder) {
      const { autoRead } = preferences("");
      setPrefs((old) =>
        old.autoRead === autoRead ? old : { ...old, autoRead },
      );
      return;
    }
    const next = preferences(prefFolder, !!currentFeed);
    setPrefs((old) =>
      old.layout === next.layout &&
      old.reverse === next.reverse &&
      old.unread === next.unread &&
      old.autoRead === next.autoRead
        ? old
        : next,
    );
  }, [feeds, first, prefFolder, currentFeed?.id, settingsRevision]);
  const date = new Date(now),
    midnight = new Date(now).setHours(0, 0, 0, 0);
  const activeArticles = articles.filter(
    (a) => !feedsByID.get(a.feedId)?.paused && !collections.muted.has(a.id),
  );
  const byFeed = groupUnread(activeArticles);
  const nextFolder = nextUnreadFolder(prefFolder, folders, activeFeeds, byFeed);
  const resume = progress.find(
    (p) => p.paragraph && articles.some((a) => a.id === p.id),
  );
  const today = activeArticles.filter((a) => a.published >= midnight);
  const totals: Record<string, number> = {
    today: today.filter((a) => !a.seen).length,
    all: activeArticles.filter((a) => !a.seen).length,
    saved: articles.filter((a) => a.saved).length,
  };
  const inputArticles =
    view === "saved" || view === "history" || currentFeed?.paused
      ? articles
      : activeArticles;
  const copies =
    view === "offline" || reading?.local
      ? localLibrary(downloads, articles)
      : [];
  const offlineFeeds = new Map(
    Array.from(downloads.values(), (d) => [d.feed.id, d.feed]),
  );
  const matching =
    view === "offline"
      ? selection(copies, offlineFeeds, "all", midnight, searchTerm)
      : (collections.select(inputArticles, searchTerm, passed, data.pending) ??
        selection(inputArticles, feedsByID, view, midnight, searchTerm));
  const subset =
    view === "offline"
      ? matching
      : matching.filter((a) => !data.pending.has(a.id) || !!a.seen);
  const hasUnread = subset.some((a) => !a.seen);
  const filtersUnavailable = !offline && collections.problem;
  // The pending digest may replace every pick in the current edition.
  const markable = view === "digest" ? subset : matching;
  const hasRead = subset.some((a) => a.seen);
  const inArchives = visit === "archives" && !searchTerm;
  useLayoutEffect(() => {
    if (hasUnread && (visit === "caughtUp" || (inArchives && !hasRead)))
      setVisit("timeline");
  }, [visit, hasUnread, inArchives, hasRead]);
  const arrivals =
    view === "offline" ? [] : incomingArticles(matching, data.pending);
  // Keep scrolled rows in place until the next visit so Unread only doesn't
  // shift the next article or replace a highlight while scrolling.
  const sorted = visibleArticles(
    subset,
    archiveSearch ? "timeline" : visit,
    unread,
    passed,
  );
  const caughtUp =
    archivedView &&
    !searchTerm &&
    !hasUnread &&
    subset.length > 0 &&
    !sorted.length;
  const canArchive = archivedView && unread && hasRead;
  if (reverse) sorted.reverse();
  const numCards = width >= 1840 ? 4 : width >= 1130 ? 3 : width >= 640 ? 2 : 1;
  const picks: Article[] = [],
    unique = new Set<number>();
  if (
    view === "today" &&
    !inArchives &&
    !searchTerm &&
    sorted.length > numCards + 2 &&
    !reverse
  ) {
    for (const a of sorted) {
      if (
        a.image &&
        !unique.has(a.feedId) &&
        a.title.length < 115 &&
        a.title.length > 12
      ) {
        picks.push(a);
        unique.add(a.feedId);
      }
    }
  }
  const highlights =
    picks.length >= numCards
      ? Array.from(
          { length: numCards },
          (_, i) => picks[(slide + i) % picks.length]!,
        )
      : [];
  const stories = sorted.filter((a) => !highlights.includes(a));
  const order = [...highlights, ...stories].map((a) => a.id);
  const {
    page,
    end,
    lastTop,
    limit,
    hasMore,
    jump,
    remember,
    focusAfterReader,
  } = useTimeline(
    first ? "" : view,
    query,
    unread,
    reverse,
    order,
    stories.length,
    slide,
    setSlide,
    midnight,
    visit,
  );
  // A reflow or navigation can move the page without an intentional scroll.
  useLayoutEffect(() => {
    lastTop.current = page.current?.scrollTop ?? 0;
    scrollUntil.current = 0;
  }, [
    view,
    query,
    unread,
    reverse,
    layout,
    width,
    collapsed,
    focus,
    data.feeds,
    slide,
    reading,
    drawer,
    panel,
    editingPrefs,
  ]);
  const current = (reading?.local ? copies : articles).find(
    (a) => a.id === reading?.id,
  );
  const readerOrder =
    reading && (!offline || reading.local) ? reading.order : [];
  const readerIndex = reading ? readerOrder.indexOf(reading.id) : -1;
  function showBoard(article: Article, src?: string, quote?: string) {
    setTools({ article, src, quote });
  }
  async function refreshDownloads() {
    const updated = ++downloadRevision.current;
    const latest = await downloaded(user);
    if (updated !== downloadRevision.current) return;
    setDownloads(latest);
    setReading((prev) =>
      prev?.local && !latest.has(prev.id) ? undefined : prev,
    );
  }
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === copiesChanged) void refreshDownloads().catch(() => {});
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [user]);
  async function saveOffline(
    article: Article,
    action: DownloadAction,
    quiet = false,
  ) {
    if (saving.current.has(article.id)) return false;
    saving.current.add(article.id);
    if (!quiet)
      notify(
        action === "remove" ? "Removing offline copy…" : "Downloading article…",
      );
    try {
      const message = await changeDownload(
        { ...user, offline },
        article,
        feedsByID.get(article.feedId) ?? offlineFeeds.get(article.feedId)!,
        action,
        () => latestArticles.current.find((a) => a.id === article.id),
      );
      if (!quiet) {
        await refreshDownloads();
        notify(message);
      }
      return true;
    } catch (e) {
      if (!quiet) notify(e instanceof Error ? e.message : "Download failed.");
      return false;
    } finally {
      saving.current.delete(article.id);
    }
  }
  function reportProgress(id: number, paragraph: number, full = false) {
    const row = saveProgress(id, paragraph, full);
    setProgress((prev) => [row, ...prev.filter((p) => p.id !== id)]);
  }
  function reveal() {
    if (archivedView) setPassed(new Set());
    setVisit("timeline");
    const firstNew = reverse ? arrivals.at(-1) : arrivals[0];
    jump(!reverse && firstNew === matching[0] ? undefined : firstNew?.id);
    setData((prev) => ({ ...prev, pending: new Set() }));
    setSlide(0);
  }
  // The refresh request starts a job. New rows may arrive in any poll,
  // including the last one, after the server has already cleared busy.
  useLayoutEffect(() => {
    if (manualRefresh && !data.busy) setManualRefresh(false);
    if (
      arrivals.length &&
      showArrivals({
        manual: manualRefresh,
        inArchives,
        visible: sorted.length,
        reading: !!reading,
      })
    )
      reveal();
  }, [
    arrivals.length,
    manualRefresh,
    data.busy,
    inArchives,
    sorted.length,
    reading,
  ]);
  function changePrefs(update: Partial<Preferences>, inheritAutoRead = false) {
    remember();
    const next = { ...prefs, ...update };
    savePreferences(
      prefFolder,
      next,
      update.unread !== undefined,
      inheritAutoRead
        ? "reset"
        : update.autoRead !== undefined
          ? "set"
          : "keep",
    );
    setPrefs(next);
  }
  function goto(target: string) {
    setManualRefresh(false);
    remember();
    if (view === target && !query) jump();
    manualUnread.current.clear();
    setPassed(new Set());
    setVisit(
      folderVisit(
        target,
        { ...data, articles: activeArticles },
        undefined,
        midnight,
      ),
    );
    setView(target);
    setQuery("");
    setDrawer(false);
    setFocus(false);
    setPrefs(preferences(folderOf(target, feeds), target.startsWith("feed:")));
    setData((prev) => ({ ...prev, pending: new Set() }));
  }
  function showArchives() {
    remember();
    setVisit("archives");
  }
  const focusSearch = () => {
    setFocus(false);
    if (isMobile) setDrawer(true);
    else setCollapsed(false);
    requestAnimationFrame(() => {
      search.current?.focus();
      search.current?.select();
    });
  };
  function act(ids: number[], action: Action, undo = false) {
    if (!ids.length) return;
    if (
      reading &&
      ids.includes(reading.id) &&
      (action === "unread" || action === "read")
    )
      keepUnread.current = action === "unread";
    const updated = writes.add(ids, action);
    // A superseded write can leave the revision unchanged. Reconcile
    // optimistic fields once the ordered queue has drained.
    if (last.current) last.current.library = -1;
    for (const id of ids) {
      if (action === "unread" && !undo) manualUnread.current.add(id);
      if (action === "open" || action === "read")
        manualUnread.current.delete(id);
    }
    const affected = new Set(ids);
    if (ids.some((id) => downloads.has(id)))
      setDownloads((previous) => {
        const next = new Map(previous);
        for (const id of affected) {
          const copy = next.get(id);
          if (!copy) continue;
          const article = { ...copy.article };
          applyChange(article, action, updated);
          next.set(id, { ...copy, article });
        }
        return next;
      });
    ++version.current;
    setData((prev) => ({
      ...prev,
      articles: prev.articles.map((a) => {
        if (!affected.has(a.id)) return a;
        const row = { ...a };
        applyChange(row, action, updated);
        return row;
      }),
    }));
  }
  const open = (
    id: number,
    ids = order,
    local = offline || view === "offline",
  ) => {
    keepUnread.current = false;
    setReading({ id, order: ids, local });
  };
  function skip(dir: number) {
    const id = readerOrder[readerIndex + dir];
    if (id) open(id, reading?.order, reading?.local);
  }
  async function refresh() {
    ++version.current;
    startingRefresh.current = true;
    setManualRefresh(true);
    setData((prev) => ({ ...prev, busy: true }));
    try {
      await api("refresh", "POST");
      await load();
    } catch {
      setData((prev) => ({ ...prev, busy: false }));
      notify("Could not refresh feeds");
    } finally {
      startingRefresh.current = false;
    }
  }
  // A short list or a restored last screen cannot scroll any farther.
  // Only an explicit downward gesture may finish it without movement.
  function trackScroll(downwardGesture = false) {
    const root = page.current;
    if (!root) return;
    const top = Math.max(0, root.scrollTop);
    const distance = top - lastTop.current;
    if (downwardGesture && distance !== 0) return;
    lastTop.current = top;
    if (
      !autoRead ||
      filtersUnavailable ||
      document.querySelector("dialog[open],.story-actions") ||
      (!downwardGesture && performance.now() > scrollUntil.current) ||
      tools ||
      collections.editing ||
      inArchives ||
      distance < 0 ||
      (distance === 0 && !downwardGesture) ||
      reading ||
      (isMobile && drawer) ||
      panel ||
      editingPrefs ||
      document.hidden ||
      !hasUnread
    )
      return;
    scrollUntil.current = performance.now() + 350;
    const finish = atFeedEnd(root, hasMore);
    if (downwardGesture && !finish) return;
    const ids = crossedUnread(
      root.getElementsByTagName("article"),
      root.getBoundingClientRect().top,
      distance,
      finish,
    ).filter((id) => !manualUnread.current.has(id));
    if (!ids.length) return;
    if (unread || collections.unreadOnly)
      setPassed((prev) => new Set([...prev, ...ids]));
    void act(ids, "read");
  }
  function markAll(ids: number[]) {
    if (filtersUnavailable || !ids.length) return;
    setDrawer(false);
    const selected = new Set(ids);
    if (subset.every((a) => a.seen || selected.has(a.id))) {
      if (unread || collections.unreadOnly) setPassed(new Set());
      if (archivedView && !searchTerm && hasUnread) setVisit("caughtUp");
    }
    void act(ids, "read");
    notify(ids.length + " marked as read", () => {
      void act(ids, "unread", true);
    });
  }
  function counter(name: string, ids: number[]) {
    if (!ids.length) return null;
    const label = "Mark " + ids.length + " as read in " + name;
    return (
      <Button
        variant="ghost"
        className="unread-count"
        disabled={filtersUnavailable}
        title={label}
        aria-label={label}
        onClick={() => markAll(ids)}
      >
        {ids.length}
      </Button>
    );
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        panel ||
        tools ||
        collections.editing ||
        editingPrefs ||
        document.querySelector(
          "dialog[data-closing],.story-actions,dialog.photo-gallery[open]",
        )
      )
        return;
      if ((e.metaKey || e.ctrlKey) && e.key === "k" && !current) {
        e.preventDefault();
        focusSearch();
        return;
      }
      if (e.target instanceof HTMLInputElement) {
        if (e.key === "Escape") {
          setQuery("");
          e.target.blur();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!current && !drawer) {
        if (e.key === "f" && !e.repeat) setFocus((f) => !f);
        if (e.key === "n" && !e.repeat && nextFolder)
          goto("folder:" + nextFolder.name);
      }
      if (e.key === "Escape" && !current && !drawer) {
        setFocus(false);
        setDrawer(false);
        setQuery("");
      }
      if (e.key === "/" && !current) {
        e.preventDefault();
        focusSearch();
      }
      if (current) {
        if (e.key === "j" || e.key === "ArrowRight") skip(1);
        if (e.key === "k" || e.key === "ArrowLeft") skip(-1);
        if (e.key === "s")
          void act([current.id], current.saved ? "unsave" : "save");
        if (e.key === "m")
          void act([current.id], current.seen ? "unread" : "read");
      } else if (e.key === "j" && order[0] && page.current && !drawer) {
        const firstVisible = visibleStory(page.current);
        open(Number(firstVisible?.dataset.articleId) || order[0]);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const displayName = user.name || user.email.split("@")[0]!;
  const sidebar = (
    <aside className="sidebar">
      <Cluster className="brand-row" tips={!isMobile}>
        <Brand />
        <IconButton
          label="Hide sidebar"
          onClick={() => (isMobile ? setDrawer(false) : setCollapsed(true))}
        >
          {isMobile ? <X /> : <PanelLeft />}
        </IconButton>
      </Cluster>
      <InputGroup className="search" fullWidth>
        <Search />
        <Input
          placeholder={"Search " + scope}
          aria-label="Search articles"
          type="search"
          ref={search}
          value={query}
          onChange={(e) => {
            remember();
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.currentTarget.blur();
              setDrawer(false);
            }
          }}
        />
        {query ? (
          <IconButton label="Clear search" onClick={() => setQuery("")}>
            <X />
          </IconButton>
        ) : (
          <Kbd size="sm">⌘ K</Kbd>
        )}
      </InputGroup>
      <nav aria-label="Library">
        {nav.map(([key, label, Icon]) => (
          <Button
            variant="ghost"
            key={key}
            className="nav-row"
            aria-current={!searchTerm && view === key ? "page" : undefined}
            onClick={() => goto(key)}
          >
            <Icon />
            {label}
            {!!totals[key] && <Badge size="sm" count={totals[key]} />}
          </Button>
        ))}
        {!offline && (
          <CollectionNav
            collections={collections}
            counter={counter}
            retry={() => void load()}
          />
        )}
        {!offline && (
          <Button
            variant="ghost"
            className="nav-row"
            onClick={() => setTools("boards")}
          >
            <LayoutPanelTop />
            Moodboards
          </Button>
        )}
        <Button
          variant="ghost"
          className="nav-row"
          aria-current={view === "offline" ? "page" : undefined}
          onClick={() => goto("offline")}
        >
          <CloudDownload />
          Offline{" "}
          {!!downloads.size && <Badge size="sm" count={downloads.size} />}
        </Button>
        {resume && (
          <Button
            variant="ghost"
            className="nav-row"
            title={articles.find((a) => a.id === resume.id)?.title}
            onClick={() => {
              setDrawer(false);
              open(resume.id, [resume.id], offline);
            }}
          >
            <BookOpen />
            Continue reading
          </Button>
        )}
        <Cluster className="folder-head" tips>
          <h2>Folders</h2>
          <IconButton
            label="Add a subscription"
            disabled={offline}
            onClick={() => setPanel("add")}
          >
            <Plus />
          </IconButton>
        </Cluster>
        {folders.map((name) => {
          const children = activeFeeds.filter((f) => f.folder === name),
            expandedNow = expanded.includes(name);
          const folderIds = children.flatMap((f) => byFeed.get(f.id) ?? []);
          return (
            <div key={name}>
              <div
                className="folder-row"
                data-current={!searchTerm && name === folder}
              >
                <IconButton
                  label={(expandedNow ? "Collapse " : "Expand ") + name}
                  aria-expanded={expandedNow}
                  onClick={() =>
                    setExpanded(
                      expandedNow
                        ? expanded.filter((n) => n !== name)
                        : [...expanded, name],
                    )
                  }
                >
                  <ChevronRight />
                </IconButton>
                <Button
                  variant="ghost"
                  className="nav-row"
                  aria-current={
                    !searchTerm && name === folder ? "page" : undefined
                  }
                  onClick={() => goto("folder:" + name)}
                >
                  {category(name)}
                  <span className="truncate">{name}</span>
                </Button>
                {counter(name, folderIds)}
              </div>
              {expandedNow &&
                children.map((f) => (
                  <div
                    key={f.id}
                    className="folder-row child"
                    data-current={!searchTerm && currentFeed?.id === f.id}
                  >
                    <Button
                      variant="ghost"
                      className="nav-row"
                      title={f.title}
                      aria-current={
                        currentFeed?.id === f.id ? "page" : undefined
                      }
                      onClick={() => goto("feed:" + f.id)}
                    >
                      <SourceIcon feed={f} />
                      <span className="truncate">{f.title}</span>
                    </Button>
                    {counter(f.title, byFeed.get(f.id) ?? [])}
                  </div>
                ))}
            </div>
          );
        })}
      </nav>
      <Cluster className="rail-actions" tips>
        <Button
          variant="secondary"
          className="add"
          disabled={offline}
          onClick={() => setPanel("add")}
        >
          <Plus />
          Add feed
        </Button>
        <IconButton
          label="Reading statistics"
          disabled={offline}
          onClick={() => setTools("stats")}
        >
          <BarChart3 />
        </IconButton>
        <IconButton
          label="Focus mode (F)"
          onClick={() => {
            setDrawer(false);
            setFocus(true);
          }}
        >
          <Focus />
        </IconButton>
      </Cluster>
      <Button
        variant="ghost"
        className="profile"
        aria-label="Settings"
        disabled={offline}
        onClick={() => {
          remember();
          setPanel("settings");
        }}
      >
        <Avatar name={displayName} tone="accent" size="sm" />
        <span className="truncate">{displayName}</span>
        <Settings2 />
      </Button>
    </aside>
  );
  function story(a: Article, index: number, featured = false): ReactNode {
    // Load the current and upcoming batches eagerly. On a deep restore,
    // avoid requesting hundreds of old rows above the saved position.
    const priority =
      featured || index < 6
        ? "high"
        : index >= limit - 2 * batchSize
          ? "auto"
          : "low";
    return (
      <Story
        key={a.id}
        article={a}
        feed={(view === "offline" ? offlineFeeds : feedsByID).get(a.feedId)!}
        featured={featured}
        covers={sorted}
        onBoard={
          offline ||
          (view === "offline" && !articles.some((item) => item.id === a.id))
            ? undefined
            : showBoard
        }
        onOffline={saveOffline}
        offline={downloads.has(a.id)}
        duplicates={
          view === "duplicates" || offline
            ? 0
            : collections.duplicatesFor(a.id).length
        }
        onDuplicates={() => collections.inspectDuplicates(a.id)}
        priority={featured || layout !== "compact" ? priority : undefined}
        open={() => open(a.id)}
        act={(action) => void act([a.id], action)}
      />
    );
  }
  const dateText = date.toLocaleDateString("en", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return (
    <div
      className={
        "workspace" +
        (collapsed ? " collapsed" : "") +
        (focus ? " focus-mode" : "")
      }
    >
      {!isMobile && !collapsed && !focus && sidebar}
      {focus && (
        <IconButton
          className="exit-focus"
          label="Exit focus mode (F)"
          onClick={() => setFocus(false)}
        >
          <Focus />
        </IconButton>
      )}
      <DialogPresence>
        {isMobile && drawer && (
          <Modal
            title="Navigation"
            sheet
            className="drawer"
            onClose={() => setDrawer(false)}
          >
            {sidebar}
          </Modal>
        )}
      </DialogPresence>
      <main
        ref={page}
        className="page"
        tabIndex={0}
        aria-label={title}
        onScroll={() => trackScroll()}
        onPointerDown={(e) => {
          if (
            e.target === e.currentTarget &&
            e.clientX >= e.currentTarget.getBoundingClientRect().right - 20
          )
            scrollUntil.current = performance.now() + 1200;
        }}
        onWheel={(e) => {
          if (
            e.deltaY > 0 &&
            !e.ctrlKey &&
            !e.shiftKey &&
            e.currentTarget.contains(e.target as Node)
          ) {
            scrollUntil.current = performance.now() + 350;
            trackScroll(true);
          }
        }}
        onTouchStart={(e) => {
          touchStart.current =
            e.touches.length === 1 ? e.touches[0]!.clientY : null;
        }}
        onTouchMove={(e) => {
          if (
            touchStart.current !== null &&
            e.touches.length === 1 &&
            touchStart.current > e.touches[0]!.clientY
          )
            scrollUntil.current = performance.now() + 500;
        }}
        onTouchEnd={(e) => {
          const start = touchStart.current;
          touchStart.current = null;
          if (start !== null && start - e.changedTouches[0]!.clientY > 24)
            trackScroll(true);
        }}
        onKeyDown={(e) => {
          if (
            !e.shiftKey &&
            ["End", "PageDown", "ArrowDown", " "].includes(e.key) &&
            (e.key !== " " || e.target === e.currentTarget)
          ) {
            scrollUntil.current = performance.now() + 500;
            trackScroll(true);
          }
        }}
      >
        {!!arrivals.length && (
          <div className="arrivals" role="status">
            <Button onClick={reveal}>
              {reverse ? <ArrowDown /> : <ArrowUp />}
              {arrivals.length} new{" "}
              {arrivals.length === 1 ? "article" : "articles"}
            </Button>
          </div>
        )}
        <div className="content">
          {offline && (
            <p className="offline-hint">
              Reading offline · Bookmarks and read status sync when you
              reconnect
            </p>
          )}
          <div className="page-top">
            {(isMobile || collapsed) && (
              <IconButton
                label="Show sidebar"
                onClick={() =>
                  isMobile ? setDrawer(true) : setCollapsed(false)
                }
              >
                {isMobile ? <Menu /> : <PanelLeft />}
              </IconButton>
            )}
            <PageHeader
              title={title}
              parts={{
                heading: { className: "heading" },
                title: { className: "truncate" },
                description: { className: "truncate" },
              }}
              description={
                !caughtUp
                  ? searchTerm
                    ? sorted.length +
                      (sorted.length === 1 ? " result in " : " results in ") +
                      scope
                    : view === "today"
                      ? dateText
                      : currentFeed?.paused
                        ? "Paused. Showing stored articles."
                        : currentFeed?.error ||
                          sorted.length +
                            (sorted.length === 1 ? " article" : " articles")
                  : undefined
              }
              actions={
                <Cluster className="tools" tips>
                  {searchTerm ? (
                    <IconButton label="End search" onClick={() => setQuery("")}>
                      <X />
                    </IconButton>
                  ) : (
                    currentFeed && (
                      <IconButton
                        label="Edit feed"
                        disabled={offline}
                        onClick={() => setPanel(currentFeed)}
                      >
                        <Settings2 />
                      </IconButton>
                    )
                  )}
                  {nextFolder && folder && !searchTerm && (
                    <IconButton
                      label={
                        "Next unread folder: " +
                        nextFolder.name +
                        " (" +
                        nextFolder.unread +
                        ")"
                      }
                      onClick={() => goto("folder:" + nextFolder.name)}
                    >
                      <ArrowRight />
                    </IconButton>
                  )}
                  {folder && !searchTerm && (
                    <IconButton
                      label="Folder preferences"
                      onClick={() => setEditingPrefs(true)}
                    >
                      <SlidersHorizontal />
                    </IconButton>
                  )}
                  {isMobile && !query && (
                    <IconButton label="Search articles" onClick={focusSearch}>
                      <Search />
                    </IconButton>
                  )}
                  <IconButton
                    label={data.busy ? "Refreshing feeds" : "Refresh feeds"}
                    disabled={data.busy || offline}
                    onClick={refresh}
                  >
                    <RefreshCw className={data.busy ? "spinning" : ""} />
                  </IconButton>
                  {!caughtUp && !inArchives && (
                    <Button
                      variant="secondary"
                      className="mark"
                      disabled={
                        filtersUnavailable ||
                        (!hasUnread && (view === "digest" || !arrivals.length))
                      }
                      onClick={() =>
                        markAll(
                          markable.filter((a) => !a.seen).map((a) => a.id),
                        )
                      }
                      aria-label="Mark all as read"
                    >
                      <CheckCheck />
                      <span>Mark all as read</span>
                    </Button>
                  )}
                </Cluster>
              }
            />
          </div>
          {!offline && view === "digest" && !filtersUnavailable && (
            <DigestDownloads
              articles={sorted}
              downloads={downloads}
              save={(article) => saveOffline(article, "save", true)}
              refresh={refreshDownloads}
            />
          )}
          {error && (
            <Button variant="secondary" onClick={() => void load()}>
              {filtersUnavailable
                ? "Could not load filters. Retry"
                : "Connection lost. Retry"}
            </Button>
          )}
          {first ? (
            !error && (
              <div className="loading">
                <Spinner />
              </div>
            )
          ) : caughtUp ? (
            <div className="caught-up">
              <Button variant="secondary" onClick={showArchives}>
                <Archive aria-hidden="true" />
                Archives
              </Button>
            </div>
          ) : (
            <>
              {!!highlights.length && (
                <section className="highlights">
                  <div className="section-title">
                    <h2>
                      <Sparkles className="spark" />
                      Highlights
                    </h2>
                    {picks.length > numCards && (
                      <Cluster className="arrows" tips>
                        <IconButton
                          label="Previous highlights"
                          onClick={() =>
                            setSlide(
                              (slide + picks.length - numCards) % picks.length,
                            )
                          }
                        >
                          <ChevronLeft />
                        </IconButton>
                        <IconButton
                          label="Next highlights"
                          onClick={() =>
                            setSlide((slide + numCards) % picks.length)
                          }
                        >
                          <ChevronRight />
                        </IconButton>
                      </Cluster>
                    )}
                  </div>
                  <Cluster tips className="features">
                    {highlights.map((a, index) => story(a, index, true))}
                  </Cluster>
                </section>
              )}
              <section>
                <div className="section-title latest">
                  <h2>
                    {inArchives
                      ? "Archives"
                      : reverse
                        ? "Oldest"
                        : view === "saved"
                          ? "Saved"
                          : view === "history"
                            ? "History"
                            : "Latest"}
                  </h2>
                  <Cluster className="filters" tips>
                    {canArchive ? (
                      <Button
                        variant="ghost"
                        className="unread"
                        onClick={showArchives}
                      >
                        <Archive size={16} aria-hidden="true" />
                        Archives
                      </Button>
                    ) : inArchives && hasUnread ? (
                      <Button
                        variant="ghost"
                        className="unread"
                        onClick={() => setVisit("timeline")}
                      >
                        <Inbox size={16} aria-hidden="true" />
                        Unread
                      </Button>
                    ) : (
                      visit === "timeline" &&
                      !archiveSearch &&
                      !collections.fixedStatus &&
                      !(archivedView && unread) && (
                        <label className="unread">
                          <Switch
                            size="sm"
                            checked={unread}
                            onChange={(event) =>
                              changePrefs({
                                unread: event.currentTarget.checked,
                              })
                            }
                          />
                          Unread only
                        </label>
                      )
                    )}
                    <IconButton
                      label={reverse ? "Newest first" : "Oldest first"}
                      onClick={() => changePrefs({ reverse: !reverse })}
                    >
                      {reverse ? (
                        <ArrowUpWideNarrow />
                      ) : (
                        <ArrowDownWideNarrow />
                      )}
                    </IconButton>
                    <Layout
                      layout={layout}
                      change={(layout) => changePrefs({ layout })}
                    />
                  </Cluster>
                </div>
                <StoryList layout={layout} behindReader={!!current}>
                  {stories.slice(0, limit).map((a, index) => story(a, index))}
                </StoryList>
                {nextFolder &&
                  folder &&
                  !searchTerm &&
                  !hasMore &&
                  !!stories.length &&
                  !inArchives && (
                    <div className="next-folder">
                      <Button
                        variant="secondary"

                        onClick={() => goto("folder:" + nextFolder.name)}
                      >
                        Next · {nextFolder.name} ({nextFolder.unread}){" "}
                        <ArrowRight />
                      </Button>
                    </div>
                  )}
                {!stories.length && (
                  <EmptyState
                    className="empty"
                    icon={<Rss />}
                    level={3}
                    title={
                      searchTerm
                        ? "No results"
                        : view === "offline" && !downloads.size
                          ? "No downloads yet"
                          : !feeds.length
                            ? "Start your library"
                            : unread
                              ? "All caught up"
                              : view === "saved"
                                ? "No bookmarks yet"
                                : view === "history"
                                  ? "No reading history"
                                  : currentFeed?.error
                                    ? "Feed unavailable"
                                    : "No stories here yet"
                    }
                    description={
                      view === "offline" && !downloads.size && !searchTerm
                        ? "Open a story and choose Save offline."
                        : offline && !feeds.length && !searchTerm
                          ? "Reconnect to download more stories."
                          : undefined
                    }
                    actions={
                      searchTerm ? (
                        <Button variant="ghost" onClick={() => setQuery("")}>
                          Clear search
                        </Button>
                      ) : (view === "offline" && !downloads.size) ||
                        (offline && !feeds.length) ? null : !feeds.length ? (
                        <Button onClick={() => setPanel("add")}>
                          Add feed
                        </Button>
                      ) : unread && !archivedView ? (
                        <Button
                          variant="ghost"
                          onClick={() => changePrefs({ unread: false })}
                        >
                          Show all
                        </Button>
                      ) : currentFeed?.error ? (
                        <Button
                          variant="ghost"
                          onClick={() => setPanel(currentFeed)}
                        >
                          Edit feed
                        </Button>
                      ) : view === "all" && !searchTerm ? null : (
                        <Button variant="ghost" onClick={() => goto("all")}>
                          Browse all articles
                        </Button>
                      )
                    }
                  />
                )}
                {hasMore && (
                  <div ref={end} className="timeline-end" aria-hidden="true" />
                )}
              </section>
            </>
          )}
        </div>
      </main>
      <DialogPresence>
        {editingPrefs && (
          <FolderPreferences
            prefs={prefs}
            folder={folder}
            change={changePrefs}
            close={() => setEditingPrefs(false)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {panel && (
          <Manage
            panel={panel}
            onDefaultChange={() =>
              setPrefs((old) => ({
                ...old,
                autoRead: preferences(prefFolder, !!currentFeed).autoRead,
              }))
            }
            syncing={data.busy}
            reload={async () => {
              await load();
            }}
            folder={folder}
            feeds={feeds}
            articles={articles}
            email={user.email}
            notify={notify}
            close={() => setPanel(null)}
            changed={(id, renamed) => {
              setPanel(null);
              setDrawer(false);
              if (renamed) {
                void load(
                  view === "folder:" + renamed.from
                    ? "folder:" + renamed.to
                    : undefined,
                );
              } else {
                remember();
                void load(id ? "feed:" + id : "all");
              }
            }}
          />
        )}
      </DialogPresence>
      <DialogPresence afterExit={focusAfterReader}>
        {current && reading && (
          <Reader
            article={current}
            initialParagraph={
              progress.find((p) => p.id === current.id)?.paragraph
            }
            initialFull={!!progress.find((p) => p.id === current.id)?.full}
            onProgress={reportProgress}
            offline={downloads.has(current.id)}
            offlineFull={!!downloads.get(current.id)?.full}
            disconnected={reading.local || offline}
            onOffline={saveOffline}
            onBoard={
              offline ||
              (reading.local && !articles.some((a) => a.id === current.id))
                ? undefined
                : showBoard
            }
            feed={(reading.local ? offlineFeeds : feedsByID).get(
              current.feedId,
            )!}
            act={(action) => void act([current.id], action)}
            onLoaded={(id) => {
              if (unread || collections.unreadOnly)
                setPassed((prev) => new Set([...prev, id]));
              act([id], keepUnread.current ? "history" : "open");
            }}
            close={() => {
              jump(
                current.id,
                true,
                readerOrder[readerIndex + 1] ?? readerOrder[readerIndex - 1],
              );
              setReading(undefined);
            }}
            prev={readerIndex > 0 ? () => skip(-1) : undefined}
            next={
              readerIndex < readerOrder.length - 1 ? () => skip(1) : undefined
            }
          />
        )}
      </DialogPresence>
      <CollectionDialogs collections={collections} />
      <DialogPresence>
        {tools === "stats" ? (
          <Statistics
            articles={articles}
            feeds={feeds}
            close={() => setTools(undefined)}
            goto={goto}
          />
        ) : tools ? (
          <Boards
            articles={articles}
            draft={tools === "boards" ? undefined : tools}
            close={() => setTools(undefined)}
            notify={notify}
            open={(id) => {
              setDrawer(false);
              open(id, [id], false);
            }}
          />
        ) : null}
      </DialogPresence>
      <ToastRegion ref={notices} position="bottom" limit={1} />
    </div>
  );
}
void upgradeBrowserStorage().finally(() => {
  createRoot(document.getElementById("root")!).render(<App />);
});
