import { createRoot } from "react-dom/client";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Archive,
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
  type Library,
} from "./common";
import { articleQueue } from "./writes";
import { imageQueue } from "./images";
import { atFeedEnd, crossedUnread, groupUnread } from "./read";
import { FolderPreferences, Layout } from "./Preferences";
import {
  batchSize,
  folderOf,
  folderStory,
  folderVisit,
  lastView,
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
import { Reader, Story } from "./Stories";
import Login from "./Login";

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
type User = { email: string; name?: string };
function App() {
  const [user, setUser] = useState<User>(),
    [error, setError] = useState(false);
  useEffect(() => {
    api("me")
      .then(setUser)
      .catch(() => setError(true));
  }, []);
  if (error)
    return (
      <main className="loading">
        <button className="button" onClick={() => location.reload()}>
          Reconnect
        </button>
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
  const [prefs, setPrefs] = useState(() => preferences(""));
  const [visit, setVisit] = useState<FolderVisit>("timeline");
  const { layout, reverse, autoRead } = prefs;
  const folderSearch = view.startsWith("folder:") && !!query.trim();
  const unread = visit === "timeline" && prefs.unread && !folderSearch;
  const [editingPrefs, setEditingPrefs] = useState(false);
  const [panel, setPanel] = useState<"settings" | "add" | Feed | null>(null);
  const [notice, setNotice] = useState<{
    message: string;
    undo?: () => void;
  }>();
  const [collapsed, setCollapsed] = useState(false),
    [drawer, setDrawer] = useState(false);
  const [slide, setSlide] = useState(0);
  const [reading, setReading] = useState<{ id: number; order: number[] }>();
  const [now, setNow] = useState(Date.now);
  const width = useWide(),
    isMobile = width < 880;
  const search = useRef<HTMLInputElement>(null);
  const version = useRef(0);
  const initialized = useRef(false);
  const manualUnread = useRef(new Set<number>());
  const touchStart = useRef<number | null>(null);
  const [passed, setPassed] = useState<Set<number>>(() => new Set());
  const [writes] = useState(() =>
    articleQueue(
      (change) => api("articles", "PATCH", change),
      () => {
        setNotice({ message: "Could not save. Please try again." });
        void load();
      },
    ),
  );
  const loading = useRef(false);
  const [preload] = useState(imageQueue);
  useEffect(() => {
    if (data.feeds.length) preload(data);
  }, [data.feeds, preload]);
  async function load(target?: string, polling = false) {
    if (polling && loading.current) return;
    const current = ++version.current;
    await writes.done();
    if (current !== version.current) return;
    try {
      loading.current = true;
      const response = await api<Library>("library");
      if (current === version.current) {
        const reveal = !initialized.current || !!target;
        if (reveal) {
          const linked = target
            ? undefined
            : folderStory(location.hash, response);
          const start = target || linked?.view || lastView(response.feeds);
          setVisit(folderVisit(start, response, linked?.id));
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
          const remaining = new Set(response.articles.map((a) => a.id));
          return remaining.has(reader.id)
            ? {
                ...reader,
                order: reader.order.filter((id) => remaining.has(id)),
              }
            : undefined;
        });
        setError(false);
        setFirst(false);
        setNow(Date.now());
      }
    } catch {
      if (current === version.current) setError(true);
    } finally {
      loading.current = false;
    }
  }
  useEffect(() => {
    writes.resume();
    void load();
    window.addEventListener("pagehide", writes.leaving);
    function resume() {
      if (!document.hidden) void load(undefined, true);
    }
    const timer = setInterval(resume, 60000);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", writes.leaving);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);
  useEffect(() => {
    if (!data.busy) return;
    const timer = setInterval(() => void load(undefined, true), 2200);
    return () => clearInterval(timer);
  }, [data.busy]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useLayoutEffect(() => {
    manualUnread.current.clear();
    setPassed(new Set());
  }, [view, query, unread, reverse]);
  const { feeds, articles } = data;
  const feedsByID = new Map(feeds.map((f) => [f.id, f]));
  const folders = [...new Set(feeds.map((f) => f.folder))].sort((a, b) =>
    a.localeCompare(b),
  );
  const folder = view.startsWith("folder:") ? view.slice(7) : "";
  const currentFeed = view.startsWith("feed:")
    ? feedsByID.get(Number(view.slice(5)))
    : undefined;
  const searchTerm = query.trim().toLowerCase();
  const scope =
    folder ||
    currentFeed?.title ||
    nav.find(([id]) => id === view)?.[1] ||
    "All articles";
  const title = searchTerm ? "Search results" : scope;
  const prefFolder = folder || currentFeed?.folder || "";
  const date = new Date(now),
    midnight = new Date(now).setHours(0, 0, 0, 0);
  const byFeed = groupUnread(articles);
  const today = articles.filter((a) => a.published >= midnight);
  const totals: Record<string, number> = {
    today: today.filter((a) => !a.seen).length,
    all: articles.filter((a) => !a.seen).length,
    saved: articles.filter((a) => a.saved).length,
  };
  const matching = selection(articles, feedsByID, view, midnight, searchTerm);
  const subset = matching.filter((a) => !data.pending.has(a.id));
  const hasUnread = subset.some((a) => !a.seen);
  const hasRead = subset.some((a) => a.seen);
  const inArchives = visit === "archives" && !searchTerm;
  useLayoutEffect(() => {
    if (hasUnread && (visit === "caughtUp" || (inArchives && !hasRead)))
      setVisit("timeline");
  }, [visit, hasUnread, inArchives, hasRead]);
  const arrivals = matching.filter(
    (a) => data.pending.has(a.id) && (!unread || !a.seen),
  );
  // Keep scrolled rows in place until the next visit so Unread only doesn't
  // shift the next article or replace a highlight while scrolling.
  const sorted = visibleArticles(
    subset,
    folderSearch ? "timeline" : visit,
    unread,
    passed,
  );
  const caughtUp =
    !!folder &&
    !searchTerm &&
    !hasUnread &&
    subset.length > 0 &&
    !sorted.length;
  const canArchive = !!folder && unread && hasRead;
  if (reverse) sorted.reverse();
  const numCards = width >= 1840 ? 4 : width >= 1130 ? 3 : width >= 640 ? 2 : 1;
  const picks: Article[] = [],
    unique = new Set<number>();
  if (
    view === "today" &&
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
  const { page, end, lastTop, limit, hasMore, jump, remember } = useTimeline(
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
  }, [
    view,
    query,
    unread,
    reverse,
    layout,
    width,
    collapsed,
    data.feeds,
    slide,
    reading,
    drawer,
    panel,
    editingPrefs,
  ]);
  const current = articles.find((a) => a.id === reading?.id);
  const readerIndex = reading ? reading.order.indexOf(reading.id) : -1;
  const notify = (message: string, undo?: () => void) =>
    setNotice({ message, undo });
  function reveal() {
    if (folder) setPassed(new Set());
    setVisit("timeline");
    const firstNew = reverse ? arrivals.at(-1) : arrivals[0];
    jump(!reverse && firstNew === matching[0] ? undefined : firstNew?.id);
    setData((prev) => ({ ...prev, pending: new Set() }));
    setSlide(0);
  }
  function changePrefs(update: Partial<Preferences>) {
    remember();
    const next = { ...prefs, ...update };
    savePreferences(prefFolder, next, update.unread !== undefined);
    setPrefs(next);
  }
  function goto(target: string) {
    remember();
    if (view === target && !query) jump();
    setPassed(new Set());
    setVisit(folderVisit(target, data));
    setView(target);
    setQuery("");
    setDrawer(false);
    setPrefs(preferences(folderOf(target, feeds), target.startsWith("feed:")));
    setData((prev) => ({ ...prev, pending: new Set() }));
  }
  function showArchives() {
    remember();
    setVisit("archives");
  }
  const focusSearch = () => {
    if (isMobile) setDrawer(true);
    else setCollapsed(false);
    requestAnimationFrame(() => {
      search.current?.focus();
      search.current?.select();
    });
  };
  function act(ids: number[], action: Action, undo = false) {
    if (!ids.length) return;
    for (const id of ids) {
      if (action === "unread" && !undo) manualUnread.current.add(id);
      if (action === "open" || action === "read")
        manualUnread.current.delete(id);
    }
    const affected = new Set(ids);
    ++version.current;
    setData((prev) => ({
      ...prev,
      articles: prev.articles.map((a) =>
        !affected.has(a.id)
          ? a
          : {
              ...a,
              ...(action === "open"
                ? { seen: 1, opened: Date.now() }
                : action === "read"
                  ? { seen: 1 }
                  : action === "unread"
                    ? { seen: 0 }
                    : { saved: action === "save" ? Date.now() : 0 }),
            },
      ),
    }));
    writes.add(ids, action);
  }
  const open = (id: number, ids = order) => {
    setReading({ id, order: ids });
  };
  function skip(dir: number) {
    const id = reading?.order[readerIndex + dir];
    if (id) open(id, reading?.order);
  }
  async function refresh() {
    setData((prev) => ({ ...prev, busy: true }));
    try {
      await api("refresh", "POST");
      await load();
    } catch {
      setData((prev) => ({ ...prev, busy: false }));
      notify("Could not refresh feeds");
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
    const finish = atFeedEnd(root, hasMore);
    if (downwardGesture && !finish) return;
    const ids = crossedUnread(
      root.getElementsByTagName("article"),
      root.getBoundingClientRect().top,
      distance,
      finish,
    ).filter((id) => !manualUnread.current.has(id));
    if (!ids.length) return;
    if (unread) setPassed((prev) => new Set([...prev, ...ids]));
    void act(ids, "read");
  }
  function markAll(ids: number[]) {
    if (!ids.length) return;
    setDrawer(false);
    const selected = new Set(ids);
    if (subset.every((a) => a.seen || selected.has(a.id))) {
      if (unread) setPassed(new Set());
      if (folder && !searchTerm && hasUnread) setVisit("caughtUp");
    }
    void act(ids, "read");
    notify(ids.length + " marked as read", () => {
      void act(ids, "unread", true);
      setNotice(undefined);
    });
  }
  function counter(name: string, ids: number[]) {
    if (!ids.length) return null;
    const label = "Mark " + ids.length + " as read in " + name;
    return (
      <button
        className="unread-count"
        title={label}
        aria-label={label}
        onClick={() => markAll(ids)}
      >
        {ids.length}
      </button>
    );
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (
        panel ||
        editingPrefs ||
        document.querySelector("dialog[data-closing]")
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
      if (e.key === "Escape" && !current && !drawer) {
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
    <aside>
      <div className="brand-row">
        <Brand />
        <IconButton
          label="Hide sidebar"
          onClick={() => (isMobile ? setDrawer(false) : setCollapsed(true))}
        >
          {isMobile ? <X /> : <PanelLeft />}
        </IconButton>
      </div>
      <div className="search">
        <Search />
        <input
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
          <kbd>⌘ K</kbd>
        )}
      </div>
      <nav>
        {nav.map(([key, label, Icon]) => (
          <button
            key={key}
            className="nav-row"
            aria-current={!searchTerm && view === key ? "page" : undefined}
            onClick={() => goto(key)}
          >
            <Icon />
            {label}
            {!!totals[key] && <small>{totals[key]}</small>}
          </button>
        ))}
        <div className="folder-head">
          <h2>Folders</h2>
          <IconButton
            label="Add a subscription"
            onClick={() => setPanel("add")}
          >
            <Plus />
          </IconButton>
        </div>
        {folders.map((name) => {
          const children = feeds.filter((f) => f.folder === name),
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
                <button
                  className="nav-row"
                  onClick={() => goto("folder:" + name)}
                >
                  {category(name)}
                  <span className="truncate">{name}</span>
                </button>
                {counter(name, folderIds)}
              </div>
              {expandedNow &&
                children.map((f) => (
                  <div
                    key={f.id}
                    className="folder-row child"
                    data-current={!searchTerm && currentFeed?.id === f.id}
                  >
                    <button
                      className="nav-row"
                      title={f.title}
                      aria-current={
                        currentFeed?.id === f.id ? "page" : undefined
                      }
                      onClick={() => goto("feed:" + f.id)}
                    >
                      <SourceIcon feed={f} />
                      <span className="truncate">{f.title}</span>
                    </button>
                    {counter(f.title, byFeed.get(f.id) ?? [])}
                  </div>
                ))}
            </div>
          );
        })}
      </nav>
      <button className="add button" onClick={() => setPanel("add")}>
        <Plus />
        Add feed
      </button>
      <button
        className="profile"
        aria-label="Settings"
        onClick={() => setPanel("settings")}
      >
        <span className="avatar">
          {displayName
            .split(" ")
            .slice(0, 2)
            .map((s) => s[0])
            .join("")
            .toUpperCase()}
        </span>
        <span className="truncate">{displayName}</span>
        <Settings2 />
      </button>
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
        feed={feedsByID.get(a.feedId)!}
        featured={featured}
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
    <div className={"workspace" + (collapsed ? " collapsed" : "")}>
      {!isMobile && !collapsed && sidebar}
      <DialogPresence>
        {isMobile && drawer && (
          <Modal
            title="Navigation"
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
        onWheel={(e) => {
          if (e.deltaY > 0 && !e.ctrlKey && !e.shiftKey) trackScroll(true);
        }}
        onTouchStart={(e) => {
          touchStart.current =
            e.touches.length === 1 ? e.touches[0]!.clientY : null;
        }}
        onTouchEnd={(e) => {
          const start = touchStart.current;
          touchStart.current = null;
          if (start !== null && start - e.changedTouches[0]!.clientY > 24)
            trackScroll(true);
        }}
        onKeyDown={(e) => {
          if (
            e.target === e.currentTarget &&
            !e.shiftKey &&
            ["End", "PageDown", "ArrowDown", " "].includes(e.key)
          )
            trackScroll(true);
        }}
      >
        {!!arrivals.length && (
          <div className="arrivals" role="status">
            <button className="button primary" onClick={reveal}>
              {reverse ? <ArrowDown /> : <ArrowUp />}
              {arrivals.length} new{" "}
              {arrivals.length === 1 ? "article" : "articles"}
            </button>
          </div>
        )}
        <div className="content">
          <header>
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
            <div className="heading">
              <h1 className="truncate">{title}</h1>
              {!caughtUp && (
                <span className="truncate">
                  {searchTerm
                    ? sorted.length +
                      (sorted.length === 1 ? " result in " : " results in ") +
                      scope
                    : view === "today"
                      ? dateText
                      : currentFeed?.error ||
                        sorted.length +
                          (sorted.length === 1 ? " article" : " articles")}
                </span>
              )}
            </div>
            <div className="tools">
              {searchTerm ? (
                <IconButton label="End search" onClick={() => setQuery("")}>
                  <X />
                </IconButton>
              ) : (
                currentFeed && (
                  <IconButton
                    label="Edit feed"
                    onClick={() => setPanel(currentFeed)}
                  >
                    <Settings2 />
                  </IconButton>
                )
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
                disabled={data.busy}
                onClick={refresh}
              >
                <RefreshCw className={data.busy ? "spinning" : ""} />
              </IconButton>
              {!caughtUp && !inArchives && (
                <button
                  className="button mark"
                  disabled={!hasUnread}
                  onClick={() =>
                    markAll(subset.filter((a) => !a.seen).map((a) => a.id))
                  }
                  title="Mark all as read"
                  aria-label="Mark all as read"
                >
                  <CheckCheck />
                  <span>Mark all as read</span>
                </button>
              )}
            </div>
          </header>
          {error && (
            <button className="button" onClick={() => void load()}>
              Connection lost. Retry
            </button>
          )}
          {first && !error ? (
            <div className="loading">
              <Spinner />
            </div>
          ) : caughtUp ? (
            <div className="caught-up">
              <button className="button" onClick={showArchives}>
                <Archive aria-hidden="true" />
                Archives
              </button>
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
                      <div className="arrows">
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
                      </div>
                    )}
                  </div>
                  <div className="features">
                    {highlights.map((a, index) => story(a, index, true))}
                  </div>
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
                  <div className="filters">
                    {canArchive ? (
                      <button className="unread" onClick={showArchives}>
                        <Archive size={16} aria-hidden="true" />
                        Archives
                      </button>
                    ) : inArchives && hasUnread ? (
                      <button className="unread" onClick={() => goto(view)}>
                        <Inbox size={16} aria-hidden="true" />
                        Unread
                      </button>
                    ) : (
                      visit === "timeline" &&
                      !folderSearch &&
                      !(folder && unread) && (
                        <button
                          className="unread"
                          role="switch"
                          aria-checked={unread}
                          onClick={() => changePrefs({ unread: !unread })}
                        >
                          <span />
                          Unread only
                        </button>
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
                  </div>
                </div>
                <div className={"stories " + layout}>
                  {stories.slice(0, limit).map((a, index) => story(a, index))}
                </div>
                {!stories.length && (
                  <div className="empty">
                    <Rss />
                    <h3>
                      {!feeds.length
                        ? "Start your library"
                        : searchTerm
                          ? "No results"
                          : unread
                            ? "All caught up"
                            : view === "saved"
                              ? "No bookmarks yet"
                              : view === "history"
                                ? "No reading history"
                                : currentFeed?.error
                                  ? "Feed unavailable"
                                  : "No stories here yet"}
                    </h3>
                    {!feeds.length ? (
                      <button
                        className="button primary"
                        onClick={() => setPanel("add")}
                      >
                        Add feed
                      </button>
                    ) : unread && !folder ? (
                      <button onClick={() => changePrefs({ unread: false })}>
                        Show all
                      </button>
                    ) : currentFeed?.error ? (
                      <button onClick={() => setPanel(currentFeed)}>
                        Edit feed
                      </button>
                    ) : (
                      <button onClick={() => goto("all")}>
                        Browse all articles
                      </button>
                    )}
                  </div>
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
            syncing={data.busy}
            reload={() => void load()}
            folder={folder}
            feeds={feeds}
            articles={articles}
            email={user.email}
            notify={notify}
            close={() => setPanel(null)}
            changed={(id) => {
              setPanel(null);
              setDrawer(false);
              remember();
              void load(id ? "feed:" + id : "all");
            }}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {current && reading && (
          <Reader
            article={current}
            feed={feedsByID.get(current.feedId)!}
            act={(action) => void act([current.id], action)}
            onLoaded={(id) => {
              if (unread) setPassed((prev) => new Set([...prev, id]));
              act([id], "open");
            }}
            close={() => {
              jump(current.id, true);
              setReading(undefined);
            }}
            prev={readerIndex > 0 ? () => skip(-1) : undefined}
            next={
              readerIndex < reading.order.length - 1 ? () => skip(1) : undefined
            }
          />
        )}
      </DialogPresence>
      {notice && (
        <div role="status" className="toast">
          {notice.message}
          {notice.undo && <button onClick={notice.undo}>Undo</button>}
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
