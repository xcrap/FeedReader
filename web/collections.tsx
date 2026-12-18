import {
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
  blankFilter,
  dailyDigest,
  dateBound,
  duplicateMap,
  localDay,
  matchesState,
} from "./collectionLogic";
import "./collections.css";

type Page = "search" | "smart" | "mute" | "manage";
type Editor = { page: Page; rule?: Rule; filter?: SearchFilter };
type Search = { filter: SearchFilter; ids: Set<number> };
type Controller = ReturnType<typeof useCollections>;
const empty: Collections = { rules: [], duplicates: [] };
const labels = {
  search: "Search",
  smart: "Smart folder",
  mute: "Mute",
  manage: "Manage",
};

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
  async function reload() {
    const current = ++version.current;
    try {
      const result = await api<Collections>("collections");
      if (current === version.current) {
        setLibrary(result);
        setProblem(false);
        return result;
      }
    } catch {
      if (current === version.current) setProblem(true);
    }
  }
  const sources = useMemo(() => new Map(feeds.map((f) => [f.id, f])), [feeds]);
  const muted = useMemo(() => {
    const ids = new Set<number>();
    for (const rule of library.rules) {
      if (rule.enabled && rule.kind === "mute")
        for (const id of rule.ids) ids.add(id);
    }
    return ids;
  }, [library.rules]);
  const duplicates = useMemo(
    () =>
      library.duplicates
        .map((ids) => ids.filter((id) => !muted.has(id)))
        .filter((ids) => ids.length > 1),
    [muted, library.duplicates],
  );
  const groups = useMemo(() => duplicateMap(duplicates), [duplicates]);
  const current = library.rules.find(
    (r) => "smart:" + r.id === view && r.kind === "smart" && r.enabled,
  );
  const smart = useMemo(() => new Set(current?.ids), [current]);
  const unreadOnly =
    (view === "advanced" ? search?.filter.state : current?.filter.state) ===
    "unread";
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
  ) {
    const matches = (item: Article, state: SearchFilter["state"]) =>
      matchesState(item, state) || (state === "unread" && passed?.has(item.id));
    let rows: Article[];
    if (view === "muted")
      rows = articles.filter(
        (a) => !sources.get(a.feedId)?.paused && muted.has(a.id),
      );
    else if (view === "duplicates") {
      const byId = new Map(
        visible
          .filter((a) => !sources.get(a.feedId)?.paused)
          .map((a) => [a.id, a]),
      );
      const clusters = duplicate ? [groups.get(duplicate) ?? []] : duplicates;
      rows = clusters.flatMap((ids) => ids.flatMap((id) => byId.get(id) ?? []));
    } else if (view === "digest") {
      rows = dailyDigest(visible, sources, groups, Date.now());
    } else if (view === "advanced") {
      rows = visible.filter(
        (a) => search?.ids.has(a.id) && matches(a, search.filter.state),
      );
    } else if (view.startsWith("smart:")) {
      rows = visible.filter(
        (a) => current && smart.has(a.id) && matches(a, current.filter.state),
      );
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
    unreadOnly,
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
}: {
  collections: Controller;
  counter?: (name: string, ids: number[]) => ReactNode;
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
        <button className="collection-retry" onClick={() => void c.reload()}>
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
  const [preview, setPreview] = useState<number[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<number>();
  const byID = useMemo(
    () => new Map(c.articles.map((a) => [a.id, a])),
    [c.articles],
  );
  const folders = [...new Set(c.feeds.map((f) => f.folder))].sort((a, b) =>
    a.localeCompare(b),
  );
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
      if (!preview) {
        const { ids } = await api<{ ids: number[] }>(
          "collections/search",
          "POST",
          filter,
        );
        if (page === "search") {
          c.setSearch({ filter, ids: new Set(ids) });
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
      await c.reload();
      if (page === "smart" && rule?.enabled !== false) c.show("smart:" + id);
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
      onClose={() => c.setEditor(undefined)}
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
          <button className="nav-row" onClick={() => c.show("muted")}>
            <VolumeX />
            Muted articles<small>{c.muted.size}</small>
          </button>
          <button className="nav-row" onClick={() => c.inspectDuplicates()}>
            <Copy />
            Duplicate groups<small>{c.duplicates.length}</small>
          </button>
          <p>
            Muted articles keep their read status. Turn off a rule to show them
            again.
          </p>
          {!c.library.rules.length && (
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
                ? "Collect matching stories automatically. Original feeds stay intact."
                : page === "mute"
                  ? "Hide matching stories without marking them read. Preview before saving."
                  : "Search across folders, including articles you’ve already read."}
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
            {preview && (
              <div role="status" className="collection-preview">
                <strong>
                  {preview.length} {preview.length === 1 ? "match" : "matches"}
                </strong>
                {preview.slice(0, 4).map((id) => {
                  const a = byID.get(id);
                  return (
                    a && (
                      <div key={id} className="truncate" title={a.title}>
                        <small>{c.sources.get(a.feedId)?.title}</small>{" "}
                        {a.title}
                      </div>
                    )
                  );
                })}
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
