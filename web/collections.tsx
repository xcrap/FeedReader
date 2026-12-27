import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import {
  Badge,
  Button,
  Card,
  DatePicker,
  FormField,
  Input,
  Item,
  ItemList,
  SelectMenu,
  SettingsRow,
  Switch,
  Toggle,
} from "formafui/react";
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
  type Article,
  type Feed,
} from "./common";
import type { Collections, Rule, SearchFilter } from "../src/collections";
import { libraryUpdate, type LibraryResponse } from "./poll";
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
  const { ids, revision } = await api<{ ids: number[]; revision: number }>(
    "collections/search",
    "POST",
    searchCandidates(filter),
  );
  return { ids: new Set(ids), revision };
}

async function loadFilters(active: Search | undefined, together: boolean) {
  if (together) {
    const { filters, ids, library } = await api<{
      filters: Collections;
      ids?: number[];
      library: LibraryResponse;
    }>("collections/snapshot", "POST", {
      search: active && searchCandidates(active.filter),
    });
    return {
      result: filters,
      matches: ids && { ids: new Set(ids), revision: filters.revision },
      snapshot: libraryUpdate(library),
    };
  }
  const [result, matches] = await Promise.all([
    api<Collections>("collections"),
    active ? findCandidates(active.filter) : undefined,
  ]);
  return { result, matches, snapshot: undefined };
}

export function useCollections(
  feeds: Feed[],
  articles: Article[],
  view: string,
  goto: (target: string) => void,
  refresh?: () => Promise<Collections | undefined>,
) {
  const [library, setLibrary] = useState<Collections>(empty);
  const installed = useRef<number | undefined>(undefined);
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
  // Stage filters without exposing them against a different library snapshot.
  async function prepare(together = false) {
    const current = ++version.current;
    try {
      const active = activeSearch.current;
      const { result, matches, snapshot } = await loadFilters(active, together);
      if (current !== version.current) return;
      return {
        snapshot,
        revision: result.revision,
        consistent:
          !active || (!!matches && matches.revision === result.revision),
        apply() {
          if (current !== version.current) return;
          installed.current = result.revision;
          setLibrary(result);
          if (active && matches && matches.revision === result.revision)
            setSearch((prev) =>
              prev === active ? { ...active, ids: matches.ids } : prev,
            );
          setProblem(false);
          return result;
        },
      };
    } catch {
      if (current === version.current) setProblem(true);
    }
  }
  async function reload() {
    if (refresh) return refresh();
    return (await prepare())?.apply();
  }
  async function candidates(filter: SearchFilter) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { ids, revision } = await findCandidates(filter);
      if (revision === installed.current) return ids;
      if (!attempt) await reload();
    }
    throw Error("The library changed. Please try again.");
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
    candidates,
    prepare,
    unavailable: () => setProblem(true),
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
      <Button
        variant="ghost"
        className="nav-row"
        aria-current={c.view === "digest" ? "page" : undefined}
        title="Up to 12 stories from the past 24 hours, balanced across folders and sources"
        onClick={() => c.show("digest")}
      >
        <BookOpen /> Daily digest
      </Button>
      <div className="collection-nav">
        <Button
          variant="ghost"
          className="nav-row"
          aria-current={c.view === "advanced" ? "page" : undefined}
          onClick={() => c.setEditor({ page: "search" })}
        >
          <FolderSearch /> Advanced search
        </Button>
        <IconButton
          label="Manage smart folders and filters"
          onClick={() => c.setEditor({ page: "manage" })}
        >
          <ListFilter />
        </IconButton>
      </div>
      {smart.map((rule) => (
        <div key={rule.id} className="collection-nav">
          <Button
            variant="ghost"
            className="nav-row"
            aria-current={c.view === "smart:" + rule.id ? "page" : undefined}
            title={rule.name}
            onClick={() => c.show("smart:" + rule.id)}
          >
            <Filter />
            <span className="truncate">{rule.name}</span>
          </Button>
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
        <Button
          variant="ghost"
          size="sm"
          tone="warning"
          className="collection-retry"
          onClick={retry ?? (() => void c.reload())}
        >
          Retry filters
        </Button>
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
        const ids = await c.candidates(filter);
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
          <Toggle
            key={target}
            pressed={page === target}
            appearance="ghost"
            tone="accent"
            size="sm"
            disabled={busy}
            onPressedChange={() => switchPage(target)}
          >
            {labels[target]}
          </Toggle>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      {page === "manage" ? (
        <div className="collection-manager">
          {c.problem && (
            <Button
              variant="ghost"
              size="sm"
              tone="warning"
              className="collection-retry"
              onClick={() => void c.reload()}
            >
              Filters may be out of date. Retry
            </Button>
          )}
          <Item
            disabled={busy}
            appearance="ghost"
            leading={<VolumeX />}
            trailing={<Badge count={c.muted.size} />}
            onClick={() => c.show("muted")}
          >
            Muted articles
          </Item>
          <Item
            disabled={busy}
            appearance="ghost"
            leading={<Copy />}
            trailing={<Badge count={c.duplicates.length} />}
            onClick={() => c.inspectDuplicates()}
          >
            Duplicate groups
          </Item>
          <p>
            Muted articles keep their read status. Turn off a rule to show them
            again.
          </p>
          {!c.problem && !c.library.rules.length && (
            <p>No filters yet. Create a smart folder or mute keywords above.</p>
          )}
          {!!c.library.rules.length && (
            <ItemList className="collection-rules">
              {c.library.rules.map((item) => (
                <li key={item.id}>
                  <Item
                    description={
                      item.kind === "smart" ? "Smart folder" : "Keyword mute"
                    }
                    actions={
                      removing === item.id ? (
                        <>
                          <Button
                            variant="danger"
                            size="sm"
                            disabled={busy}
                            onClick={() => modify(item, true)}
                          >
                            Remove rule
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setRemoving(undefined)}
                          >
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() => modify(item, false)}
                          >
                            {item.enabled ? "Turn off" : "Turn on"}
                          </Button>
                          <IconButton
                            disabled={busy}
                            label={"Edit " + item.name}
                            onClick={() =>
                              c.setEditor({ page: item.kind, rule: item })
                            }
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
                      )
                    }
                  >
                    {item.name}
                  </Item>
                </li>
              ))}
            </ItemList>
          )}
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
              <FormField
                label={page === "smart" ? "Folder name" : "Filter name"}
                required={page === "smart"}
              >
                <Input
                  maxLength={80}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    page === "smart"
                      ? "My smart folder"
                      : "Defaults to keywords"
                  }
                />
              </FormField>
            )}
            <FormField label="Keywords" required={page === "mute"}>
              <Input
                value={filter.text}
                maxLength={200}
                placeholder="Separate alternative phrases with commas"
                onChange={(e) => update({ text: e.target.value })}
              />
            </FormField>
            <div className="collection-pair">
              <SelectMenu<SearchFilter["scope"]>
                label="Search in"
                search="never"
                value={filter.scope}
                onValueChange={(scope) => update({ scope })}
                options={[
                  { value: "any", label: "Entire article" },
                  { value: "title", label: "Title" },
                  { value: "body", label: "Article body" },
                ]}
              />
              {page !== "mute" && (
                <SelectMenu<SearchFilter["state"]>
                  label="Status"
                  search="never"
                  value={filter.state}
                  onValueChange={(state) => update({ state })}
                  options={[
                    { value: "all", label: "All articles" },
                    { value: "unread", label: "Unread" },
                    { value: "read", label: "Archives" },
                    { value: "saved", label: "Read later" },
                  ]}
                />
              )}
            </div>
            <div className="collection-pair">
              <SelectMenu
                label="Folder"
                search="auto"
                value={filter.folder}
                onValueChange={(folder) => update({ folder, feed: 0 })}
                options={[
                  { value: "", label: "All folders" },
                  ...(filter.folder && !folders.includes(filter.folder)
                    ? [
                        {
                          value: filter.folder,
                          label: filter.folder + " (unavailable)",
                          disabled: true,
                        },
                      ]
                    : []),
                  ...folders.map((folder) => ({
                    value: folder,
                    label: folder,
                  })),
                ]}
              />
              <SelectMenu
                label="Source"
                search="auto"
                value={String(filter.feed)}
                onValueChange={(feed) => update({ feed: Number(feed) })}
                options={[
                  { value: "0", label: "All sources" },
                  ...(filter.feed && !sources.some((f) => f.id === filter.feed)
                    ? [
                        {
                          value: String(filter.feed),
                          label: "Unavailable source",
                          disabled: true,
                        },
                      ]
                    : []),
                  ...sources.map((f) => ({
                    value: String(f.id),
                    label: f.title,
                  })),
                ]}
              />
            </div>
            <div className="collection-pair">
              <DatePicker
                label="From"
                min="1970-01-02"
                fullWidth
                value={localDay(filter.since)}
                onValueChange={(day) => update({ since: dateBound(day) })}
              />
              <DatePicker
                label="Through"
                min={localDay(filter.since) || "1970-01-02"}
                fullWidth
                value={localDay(filter.until, true)}
                onValueChange={(day) => update({ until: dateBound(day, true) })}
              />
            </div>
            {page === "search" && (c.muted.size > 0 || includeMuted) && (
              <SettingsRow>
                <span>Include muted articles</span>
                <Switch
                  checked={includeMuted}
                  onChange={(e) => setIncludeMuted(e.target.checked)}
                />
              </SettingsRow>
            )}
            {preview && (
              <Card
                role="status"
                className="collection-preview"
                appearance="soft"
                size="sm"
              >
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
              </Card>
            )}
            <Button type="submit" size="lg" loading={busy} fullWidth>
              {page === "search" ? <Search /> : <Filter />}
              {action}
            </Button>
          </fieldset>
        </form>
      )}
    </Modal>
  );
}
