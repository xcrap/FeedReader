import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  Bookmark,
  Building2,
  Camera,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Code2,
  Folder,
  Globe2,
  Images,
  Inbox,
  LayoutGrid,
  Lightbulb,
  List,
  Menu,
  PanelLeft,
  PenTool,
  Plus,
  RefreshCw,
  Rows3,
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
  type Action,
  type Article,
  type Feed,
  type Library,
} from "./common";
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
  const [data, setData] = useState<Library>({
    articles: [],
    feeds: [],
    busy: false,
  });
  const [first, setFirst] = useState(true),
    [error, setError] = useState(false);
  const [view, setView] = useState("today"),
    [query, setQuery] = useState(""),
    [expanded, setExpanded] = useState<string[]>([]);
  const [layout, setLayout] = useState(
      localStorage.getItem("layout") || "list",
    ),
    [reverse, setReverse] = useState(false),
    [unread, setUnread] = useState(false);
  const [panel, setPanel] = useState<"settings" | "add" | Feed | null>(null);
  const [notice, setNotice] = useState<{
    message: string;
    undo?: () => void;
  }>();
  const [collapsed, setCollapsed] = useState(false),
    [drawer, setDrawer] = useState(false);
  const [limit, setLimit] = useState(40),
    [slide, setSlide] = useState(0);
  const [reading, setReading] = useState<{ id: number; order: number[] }>();
  const [now, setNow] = useState(Date.now);
  const width = useWide(),
    isMobile = width < 880;
  const page = useRef<HTMLDivElement>(null),
    search = useRef<HTMLInputElement>(null);
  const version = useRef(0);
  async function load() {
    const current = ++version.current;
    try {
      const response = await api<Library>("library");
      if (current === version.current) {
        setData(response);
        setError(false);
        setFirst(false);
        setNow(Date.now());
      }
    } catch {
      setError(true);
    }
  }
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 60000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!data.busy) return;
    const timer = setInterval(load, 2200);
    return () => clearInterval(timer);
  }, [data.busy]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    setLimit(40);
    setSlide(0);
    page.current?.scrollTo(0, 0);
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
  const title = searchTerm
    ? "Search results"
    : folder ||
      currentFeed?.title ||
      nav.find(([id]) => id === view)?.[1] ||
      "All articles";
  const date = new Date(now),
    midnight = new Date(now).setHours(0, 0, 0, 0);
  const counts = new Map<number, number>();
  for (const a of articles)
    if (!a.seen) counts.set(a.feedId, (counts.get(a.feedId) || 0) + 1);
  const today = articles.filter((a) => a.published >= midnight);
  const totals: Record<string, number> = {
    today: today.filter((a) => !a.seen).length,
    all: articles.filter((a) => !a.seen).length,
    saved: articles.filter((a) => a.saved).length,
  };
  const subset = searchTerm
    ? articles.filter((a) =>
        (a.title + " " + a.snippet + " " + feedsByID.get(a.feedId)?.title)
          .toLowerCase()
          .includes(searchTerm),
      )
    : view === "today"
      ? today
      : view === "saved"
        ? articles.filter((a) => a.saved).sort((a, b) => b.saved - a.saved)
        : view === "history"
          ? articles.filter((a) => a.opened).sort((a, b) => b.opened - a.opened)
          : folder
            ? articles.filter((a) => feedsByID.get(a.feedId)?.folder === folder)
            : currentFeed
              ? articles.filter((a) => a.feedId === currentFeed.id)
              : articles;
  const sorted = subset.filter((a) => !unread || !a.seen);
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
  const current = articles.find((a) => a.id === reading?.id);
  const readerIndex = reading ? reading.order.indexOf(reading.id) : -1;
  const hasUnread = subset.some((a) => !a.seen);
  const notify = (message: string, undo?: () => void) =>
    setNotice({ message, undo });
  const goto = (target: string) => {
    setView(target);
    setQuery("");
    setDrawer(false);
    setUnread(false);
    setReverse(false);
    page.current?.scrollTo(0, 0);
  };
  const focusSearch = () => {
    if (isMobile) setDrawer(true);
    else setCollapsed(false);
    requestAnimationFrame(() => {
      search.current?.focus();
      search.current?.select();
    });
  };
  async function act(ids: number[], action: Action) {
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
    try {
      await api("articles", "PATCH", { ids, action });
    } catch {
      notify("Could not save. Please try again.");
      void load();
    }
  }
  const open = (id: number, ids = order) => {
    setReading({ id, order: ids });
    void act([id], "open");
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
  function markAll() {
    const ids = subset.filter((a) => !a.seen).map((a) => a.id);
    void act(ids, "read");
    notify(ids.length + " marked as read", () => {
      void act(ids, "unread");
      setNotice(undefined);
    });
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (panel) return;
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
      if (e.key === "Escape" && !current) {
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
      } else if (e.key === "j" && order[0]) open(order[0]);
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
          placeholder="Search"
          aria-label="Search articles"
          type="search"
          ref={search}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setUnread(false);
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
          const count = children.reduce(
            (sum, f) => sum + (counts.get(f.id) || 0),
            0,
          );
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
                  {!!count && <small>{count}</small>}
                </button>
              </div>
              {expandedNow &&
                children.map((f) => (
                  <button
                    key={f.id}
                    className="nav-row child"
                    title={f.title}
                    aria-current={currentFeed?.id === f.id ? "page" : undefined}
                    onClick={() => goto("feed:" + f.id)}
                  >
                    <SourceIcon feed={f} />
                    <span className="truncate">{f.title}</span>
                    <small>{counts.get(f.id)}</small>
                  </button>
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
  function story(a: Article, featured = false): ReactNode {
    return (
      <Story
        key={a.id}
        article={a}
        feed={feedsByID.get(a.feedId)!}
        featured={featured}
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
      {!isMobile
        ? !collapsed && sidebar
        : drawer && (
            <Modal
              title="Navigation"
              className="drawer"
              onClose={() => setDrawer(false)}
            >
              {sidebar}
            </Modal>
          )}
      <main ref={page} className="page">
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
              <span>
                {searchTerm
                  ? subset.length +
                    (subset.length === 1 ? " article" : " articles")
                  : view === "today"
                    ? dateText
                    : currentFeed?.error ||
                      subset.length +
                        (subset.length === 1 ? " article" : " articles")}
              </span>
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
              <button
                className="button mark"
                disabled={!hasUnread}
                onClick={markAll}
                title="Mark all as read"
                aria-label="Mark all as read"
              >
                <CheckCheck />
                <span>Mark all as read</span>
              </button>
            </div>
          </header>
          {error && (
            <button className="button" onClick={load}>
              Connection lost. Retry
            </button>
          )}
          {first && !error ? (
            <div className="loading">
              <Spinner />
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
                    {highlights.map((a) => story(a, true))}
                  </div>
                </section>
              )}
              <section>
                <div className="section-title latest">
                  <h2>
                    {reverse
                      ? "Oldest"
                      : view === "saved"
                        ? "Saved"
                        : view === "history"
                          ? "History"
                          : "Latest"}
                  </h2>
                  <div className="filters">
                    <button
                      className="unread"
                      role="switch"
                      aria-checked={unread}
                      onClick={() => setUnread(!unread)}
                    >
                      <span />
                      Unread only
                    </button>
                    <IconButton
                      label={reverse ? "Newest first" : "Oldest first"}
                      onClick={() => setReverse(!reverse)}
                    >
                      {reverse ? (
                        <ArrowUpWideNarrow />
                      ) : (
                        <ArrowDownWideNarrow />
                      )}
                    </IconButton>
                    <div className="layout">
                      {(
                        [
                          ["list", "List", List],
                          ["grid", "Grid", LayoutGrid],
                          ["compact", "Compact", Rows3],
                        ] as const
                      ).map(([key, title, Icon]) => (
                        <IconButton
                          key={key}
                          label={title + " view"}
                          aria-pressed={layout === key}
                          onClick={() => {
                            localStorage.setItem("layout", key);
                            setLayout(key);
                          }}
                        >
                          <Icon />
                        </IconButton>
                      ))}
                    </div>
                  </div>
                </div>
                <div className={"stories " + layout}>
                  {stories.slice(0, limit).map((a) => story(a))}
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
                    ) : unread ? (
                      <button onClick={() => setUnread(false)}>Show all</button>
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
                {limit < stories.length && (
                  <button
                    className="button more"
                    onClick={() => setLimit(limit + 40)}
                  >
                    Load more
                    <ChevronDown />
                  </button>
                )}
              </section>
            </>
          )}
        </div>
      </main>
      {panel && (
        <Manage
          panel={panel}
          folder={folder}
          feeds={feeds}
          email={user.email}
          notify={notify}
          close={() => setPanel(null)}
          changed={(id) => {
            setPanel(null);
            goto(id ? "feed:" + id : "all");
            void load();
          }}
        />
      )}
      {current && reading && (
        <Reader
          article={current}
          feed={feedsByID.get(current.feedId)!}
          act={(action) => void act([current.id], action)}
          close={() => setReading(undefined)}
          prev={readerIndex > 0 ? () => skip(-1) : undefined}
          next={
            readerIndex < reading.order.length - 1 ? () => skip(1) : undefined
          }
        />
      )}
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
