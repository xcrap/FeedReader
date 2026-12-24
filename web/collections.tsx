import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  BookOpen,
  Copy,
  Filter,
  FolderSearch,
  ListFilter,
  Pencil,
  Search,
  Trash2,
  VolumeX,
} from "lucide-react";
import {
  api,
  DialogPresence,
  IconButton,
  Modal,
  Spinner,
  type Article,
  type Feed,
} from "./common";
import type { Collections, Rule, SearchFilter } from "../src/collections";
import {
  activeStories,
  blankFilter,
  digestTimeline,
  dateBound,
  duplicateMap,
  groupStories,
  localDay,
  matchingStories,
  matchesState,
  mutedIds,
  searchCandidates,
} from "./collectionLogic";
import "./collections.css";

type Page = "search" | "smart" | "mute" | "manage";
type Editor = { page: Page; rule?: Rule; filter?: SearchFilter };
type Search = { filter: SearchFilter; ids: Set<number>; includeMuted: boolean };
type Controller = ReturnType<typeof useCollections>;
const empty: Collections = { rules: [], duplicates: [] };
const labels = {
  search: "Search",
  smart: "Smart folder",
  mute: "Mute",
  manage: "Manage",
};

async function findCandidates(filter: SearchFilter) {
  const { ids } = await api<{ ids: number[] }>(
    "collections/search",
    "POST",
    searchCandidates(filter),
  );
  return new Set(ids);
}

export function useCollections(
  feeds: Feed[],
  articles: Article[],
  view: string,
  goto: (target: string) => void,
) {
  const [library, setLibrary] = useState<Collections>(empty);
  const [problem, setProblem] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [search, setSearch] = useState<Search>();
  const [duplicate, setDuplicate] = useState<number>();
  const version = useRef(0);
  // The workspace refresh timer retains its initial callback. Read the
  // current query when refreshing and discard a superseded response.
  const activeSearch = useRef<Search | undefined>(undefined);
  useLayoutEffect(() => {
    activeSearch.current = view === "advanced" ? search : undefined;
  }, [view, search]);
  async function reload() {
    const current = ++version.current;
    try {
      const active = activeSearch.current;
      const [result, ids] = await Promise.all([
        api<Collections>("collections"),
        active
          ? findCandidates(active.filter).catch(() => undefined)
          : undefined,
      ]);
      if (current === version.current) {
        setLibrary(result);
        if (active && ids)
          setSearch((prev) => (prev === active ? { ...active, ids } : prev));
        setProblem(!!active && !ids);
        return result;
      }
    } catch {
      if (current === version.current) setProblem(true);
    }
  }
  const sources = useMemo(() => new Map(feeds.map((f) => [f.id, f])), [feeds]);
  const muted = useMemo(() => mutedIds(library.rules), [library.rules]);
  const duplicates = useMemo(
    () =>
      library.duplicates
        .map((ids) => ids.filter((id) => !muted.has(id)))
        .filter((ids) => ids.length > 1),
    [muted, library.duplicates],
  );
  const groups = useMemo(() => duplicateMap(duplicates), [duplicates]);
  useLayoutEffect(() => {
    if (duplicate && !groups.has(duplicate)) setDuplicate(undefined);
  }, [duplicate, groups]);
  const current = library.rules.find(
    (r) => "smart:" + r.id === view && r.kind === "smart" && r.enabled,
  );
  const smart = useMemo(() => new Set(current?.ids), [current]);
  const status =
    view === "advanced" ? search?.filter.state : current?.filter.state;
  const title =
    view === "digest"
      ? "Daily digest"
      : view === "muted"
        ? "Muted articles"
        : view === "duplicates"
          ? "Duplicate stories"
          : view === "advanced"
            ? "Advanced search"
            : current?.name;
  function show(target: string) {
    setEditor(undefined);
    goto(target);
  }
  function inspectDuplicates(id?: number) {
    setDuplicate(id);
    show("duplicates");
  }
  function select(
    visible: Article[],
    term: string,
    passed?: ReadonlySet<number>,
    pending?: ReadonlySet<number>,
  ) {
    let rows: Article[];
    if (view === "muted")
      rows = articles.filter(
        (a) => !sources.get(a.feedId)?.paused && muted.has(a.id),
      );
    else if (view === "duplicates") {
      rows = groupStories(visible, duplicates, duplicate);
    } else if (view === "digest") {
      rows = digestTimeline(visible, sources, duplicates, Date.now(), pending);
    } else if (view === "advanced") {
      rows = search
        ? matchingStories(
            search.includeMuted ? activeStories(articles, sources) : visible,
            search.ids,
            search.filter.state,
            passed,
          )
        : [];
    } else if (view.startsWith("smart:")) {
      rows = current
        ? matchingStories(visible, smart, current.filter.state, passed)
        : [];
    } else return;
    return term
      ? rows.filter((a) =>
          [a.title, a.snippet, sources.get(a.feedId)?.title]
            .join(" ")
            .toLowerCase()
            .includes(term),
        )
      : rows;
  }
  return {
    feeds,
    articles,
    sources,
    view,
    editor,
    setEditor,
    reload,
    problem,
    library,
    search,
    setSearch,
    muted,
    unreadOnly: status === "unread",
    fixedStatus: status === "read" || status === "unread",
    title,
    select,
    show,
    inspectDuplicates,
    duplicates,
    duplicatesFor: (id: number) => groups.get(id) ?? [],
    editing: !!editor,
  };
}

export function CollectionNav({
  collections: c,
  counter,
  retry,
}: {
  collections: Controller;
  counter?: (name: string, ids: number[]) => ReactNode;
  retry?: () => void;
}) {
  const smart = c.library.rules.filter(
    (rule) => rule.enabled && rule.kind === "smart",
  );
  const unread = useMemo(() => {
    const byId = new Map<number, Article>();
    if (counter && smart.length) {
      for (const article of c.articles) {
        if (
          !article.seen &&
          !c.muted.has(article.id) &&
          !c.sources.get(article.feedId)?.paused
        )
          byId.set(article.id, article);
      }
    }
    return byId;
  }, [c.articles, c.muted, c.sources, smart.length, !!counter]);
  return (
    <>
      <button
        className="nav-row"
        aria-current={c.view === "digest" ? "page" : undefined}
        title="Up to 12 stories from the past 24 hours, balanced across folders and sources"
        onClick={() => c.show("digest")}
      >
        <BookOpen /> Daily digest
      </button>
      <div className="collection-nav">
        <button
          className="nav-row"
          aria-current={c.view === "advanced" ? "page" : undefined}
          onClick={() => c.setEditor({ page: "search" })}
        >
          <FolderSearch /> Advanced search
        </button>
        <IconButton
          label="Manage smart folders and filters"
          onClick={() => c.setEditor({ page: "manage" })}
        >
          <ListFilter />
        </IconButton>
      </div>
      {smart.map((rule) => (
        <div key={rule.id} className="collection-nav">
          <button
            className="nav-row"
            aria-current={c.view === "smart:" + rule.id ? "page" : undefined}
            title={rule.name}
            onClick={() => c.show("smart:" + rule.id)}
          >
            <Filter />
            <span className="truncate">{rule.name}</span>
          </button>
          {counter?.(
            rule.name,
            rule.ids.filter((id) => {
              const item = unread.get(id);
              return item && matchesState(item, rule.filter.state);
            }),
          )}
        </div>
      ))}
      {c.problem && (
        <button
          className="collection-retry"
          onClick={retry ?? (() => void c.reload())}
        >
          Retry filters
        </button>
      )}
    </>
  );
}

export function CollectionDialogs({
  collections: c,
}: {
  collections: Controller;
}) {
  return (
    <DialogPresence>
      {c.editor && (
        <CollectionEditor
          key={c.editor.page + (c.editor.rule?.id ?? "")}
          c={c}
          editor={c.editor}
        />
      )}
    </DialogPresence>
  );
}

function CollectionEditor({ c, editor }: { c: Controller; editor: Editor }) {
  const { page, rule } = editor;
  const [filter, setFilter] = useState<SearchFilter>(
    () =>
      rule?.filter ??
      editor.filter ??
      (page === "search" || page === "smart"
        ? c.search?.filter
        : undefined) ?? {
        ...blankFilter,
        scope: page === "mute" ? "title" : "any",
      },
  );
  const [name, setName] = useState(rule?.name ?? "");
  const [includeMuted, setIncludeMuted] = useState(
    c.search?.includeMuted ?? false,
  );
  const [previewIds, setPreview] = useState<Set<number>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<number>();
  const dismissed = useRef(false);
  const preview = previewIds
    ? matchingStories(
        activeStories(
          c.articles,
          c.sources,
          page === "smart" ? c.muted : undefined,
        ),
        previewIds,
        filter.state,
      )
    : undefined;
  const folders = [
    ...new Set(c.feeds.filter((f) => !f.paused).map((f) => f.folder)),
  ].sort((a, b) => a.localeCompare(b));
  const sources = c.feeds.filter(
    (f) => !f.paused && (!filter.folder || f.folder === filter.folder),
  );
  const update = (patch: Partial<SearchFilter>) => {
    setFilter((old) => ({ ...old, ...patch }));
    setPreview(undefined);
    setError("");
  };
  async function submit(work: () => Promise<void>) {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }
  function apply(e: FormEvent) {
    e.preventDefault();
    void submit(async () => {
      if (page === "smart" && !name.trim())
        throw new Error("Enter a folder name.");
      if (page === "mute" && !filter.text.trim())
        throw new Error("Enter keywords to mute.");
      if (!preview) {
        const ids = await findCandidates(filter);
        if (dismissed.current) return;
        if (page === "search") {
          c.setSearch({ filter, ids, includeMuted });
          c.show("advanced");
        } else setPreview(ids);
        return;
      }
      const { id } = await api<{ id: number }>("collections", "POST", {
        filter,
        name: name.trim() || filter.text.slice(0, 80),
        kind: page,
        id: rule?.id,
      });
      const updated = await c.reload();
      if (dismissed.current) return;
      if (updated && page === "smart" && rule?.enabled !== false)
        c.show("smart:" + id);
      else c.setEditor({ page: "manage" });
    });
  }
  function switchPage(target: Page) {
    if (target === page) return;
    const carry =
      page !== "manage" &&
      !rule &&
      (filter.text ||
        filter.feed ||
        filter.folder ||
        filter.since ||
        filter.until ||
        filter.state !== "all");
    c.setEditor({
      page: target,
      filter: carry
        ? { ...filter, state: target === "mute" ? "all" : filter.state }
        : undefined,
    });
  }
  function modify(item: Rule, remove: boolean) {
    void submit(async () => {
      await api(
        "collections/" + item.id,
        remove ? "DELETE" : "PATCH",
        remove ? undefined : { enabled: !item.enabled },
      );
      setRemoving(undefined);
      await c.reload();
      if (dismissed.current) return;
      if (c.view === "smart:" + item.id && (remove || item.enabled))
        c.show("all");
    });
  }
  const action =
    page === "search"
      ? "Search library"
      : !preview
        ? "Preview matches"
        : page === "mute"
          ? "Save mute"
          : "Save smart folder";
  return (
    <Modal
      title="Search & filters"
      className="collection-dialog"
      onClose={() => {
        dismissed.current = true;
        c.setEditor(undefined);
      }}
    >
      <div
        className="collection-tabs"
        role="group"
        aria-label="Search and filters"
      >
        {(Object.keys(labels) as Page[]).map((target) => (
          <button
            key={target}
            aria-pressed={page === target}
            disabled={busy}
            onClick={() => switchPage(target)}
          >
            {labels[target]}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {page === "manage" ? (
        <div className="collection-manager">
          {c.problem && (
            <button
              type="button"
              className="collection-retry"
              onClick={() => void c.reload()}
            >
              Filters may be out of date. Retry
            </button>
          )}
          <button
            disabled={busy}
            className="nav-row"
            onClick={() => c.show("muted")}
          >
            <VolumeX />
            Muted articles<small>{c.muted.size}</small>
          </button>
          <button
            disabled={busy}
            className="nav-row"
            onClick={() => c.inspectDuplicates()}
          >
            <Copy />
            Duplicate groups<small>{c.duplicates.length}</small>
          </button>
          <p>
            Muted articles keep their read status. Turn off a rule to show them
            again.
          </p>
          {!c.problem && !c.library.rules.length && (
            <p>No filters yet. Create a smart folder or mute keywords above.</p>
          )}
          {c.library.rules.map((item) => (
            <div className="collection-rule" key={item.id}>
              <div>
                <strong className="truncate">{item.name}</strong>
                <small>
                  {item.kind === "smart" ? "Smart folder" : "Keyword mute"}
                </small>
              </div>
              {removing === item.id ? (
                <>
                  <button
                    className="button danger"
                    disabled={busy}
                    onClick={() => modify(item, true)}
                  >
                    Remove rule
                  </button>
                  <button
                    className="button"
                    onClick={() => setRemoving(undefined)}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="button"
                    disabled={busy}
                    onClick={() => modify(item, false)}
                  >
                    {item.enabled ? "Turn off" : "Turn on"}
                  </button>
                  <IconButton
                    disabled={busy}
                    label={"Edit " + item.name}
                    onClick={() => c.setEditor({ page: item.kind, rule: item })}
                  >
                    <Pencil />
                  </IconButton>
                  <IconButton
                    disabled={busy}
                    label={"Remove " + item.name}
                    onClick={() => setRemoving(item.id)}
                  >
                    <Trash2 />
                  </IconButton>
                </>
              )}
            </div>
          ))}
        </div>
      ) : (
        <form onSubmit={apply}>
          <fieldset disabled={busy}>
            <p>
              {page === "smart"
                ? "Collect matching stories automatically. Paused sources and muted stories stay hidden."
                : page === "mute"
                  ? "Hide matching stories without marking them read. Preview before saving."
                  : "Search active sources across folders, including articles you’ve already read."}
            </p>
            {page !== "search" && (
              <label>
                {page === "smart" ? "Folder name" : "Filter name"}
                <input
                  maxLength={80}
                  required={page === "smart"}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    page === "smart"
                      ? "My smart folder"
                      : "Defaults to keywords"
                  }
                />
              </label>
            )}
            <label>
              Keywords
              <input
                value={filter.text}
                required={page === "mute"}
                maxLength={200}
                placeholder="Separate alternative phrases with commas"
                onChange={(e) => update({ text: e.target.value })}
              />
            </label>
            <div className="collection-pair">
              <label>
                Search in
                <select
                  value={filter.scope}
                  onChange={(e) =>
                    update({ scope: e.target.value as SearchFilter["scope"] })
                  }
                >
                  <option value="any">Entire article</option>
                  <option value="title">Title</option>
                  <option value="body">Article body</option>
                </select>
              </label>
              {page !== "mute" && (
                <label>
                  Status
                  <select
                    value={filter.state}
                    onChange={(e) =>
                      update({ state: e.target.value as SearchFilter["state"] })
                    }
                  >
                    <option value="all">All articles</option>
                    <option value="unread">Unread</option>
                    <option value="read">Archives</option>
                    <option value="saved">Read later</option>
                  </select>
                </label>
              )}
            </div>
            <div className="collection-pair">
              <label>
                Folder
                <select
                  value={filter.folder}
                  onChange={(e) => update({ folder: e.target.value, feed: 0 })}
                >
                  <option value="">All folders</option>
                  {filter.folder && !folders.includes(filter.folder) && (
                    <option disabled value={filter.folder}>
                      {filter.folder} (unavailable)
                    </option>
                  )}
                  {folders.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Source
                <select
                  value={filter.feed}
                  onChange={(e) => update({ feed: Number(e.target.value) })}
                >
                  <option value={0}>All sources</option>
                  {!!filter.feed &&
                    !sources.some((f) => f.id === filter.feed) && (
                      <option disabled value={filter.feed}>
                        Unavailable source
                      </option>
                    )}
                  {sources.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="collection-pair">
              <label>
                From
                <input
                  type="date"
                  min="1970-01-02"
                  value={localDay(filter.since)}
                  onChange={(e) => update({ since: dateBound(e.target.value) })}
                />
              </label>
              <label>
                Through
                <input
                  type="date"
                  min={localDay(filter.since) || "1970-01-02"}
                  value={localDay(filter.until, true)}
                  onChange={(e) =>
                    update({ until: dateBound(e.target.value, true) })
                  }
                />
              </label>
            </div>
            {page === "search" && (c.muted.size > 0 || includeMuted) && (
              <button
                type="button"
                className="unread collection-include"
                role="switch"
                aria-checked={includeMuted}
                onClick={() => setIncludeMuted(!includeMuted)}
              >
                <span /> Include muted articles
              </button>
            )}
            {preview && (
              <div role="status" className="collection-preview">
                <strong>
                  {preview.length} {preview.length === 1 ? "match" : "matches"}
                </strong>
                {preview.slice(0, 4).map((a) => (
                  <div key={a.id} className="truncate" title={a.title}>
                    <small>{c.sources.get(a.feedId)?.title}</small> {a.title}
                  </div>
                ))}
                {preview.length > 4 && (
                  <small>Showing the four newest matches.</small>
                )}
              </div>
            )}
            <button type="submit" className="button primary">
              {busy ? <Spinner /> : page === "search" ? <Search /> : <Filter />}
              {action}
            </button>
          </fieldset>
        </form>
      )}
    </Modal>
  );
}
