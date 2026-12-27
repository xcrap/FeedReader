import { useMemo, useState } from "react";
import {
  Autocomplete,
  Button,
  Card,
  FormField,
  Input,
  Item,
  ItemList,
  Select,
} from "formafui/react";
import { ChevronRight, Pause, Play, Square, SquareCheck } from "lucide-react";
import { api, type Feed } from "./common";
import { finishFolderWrites, renameFolderWrites } from "./sync";

export type FolderRename = { from: string; to: string };

type Controls = {
  feeds: Feed[];
  busy: boolean;
  submit: (fn: () => Promise<void>) => Promise<void>;
  changed: (id?: number, renamed?: FolderRename) => void;
  notify: (message: string) => void;
};

// Match only the first entry in a position key. Folder names can include
// quotes, slashes or other text that would break a simple prefix rewrite.
export function renameLocalFolder(
  storage: Storage,
  { from, to }: FolderRename,
) {
  const oldView = "folder:" + from;
  const newView = "folder:" + to;
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  for (const key of keys) {
    if (!key?.startsWith("feedreader:")) continue;
    const value = storage.getItem(key);
    if (value === null) continue;
    let destination: string;
    if (key === "feedreader:" + oldView) destination = "feedreader:" + newView;
    else if (key.startsWith("feedreader:position:[")) {
      let parts;
      try {
        parts = JSON.parse(key.slice("feedreader:position:".length));
      } catch {
        continue;
      }
      if (!Array.isArray(parts) || parts[0] !== oldView) continue;
      parts[0] = newView;
      destination = "feedreader:position:" + JSON.stringify(parts);
    } else if (key === "feedreader:view" && value === JSON.stringify(oldView)) {
      storage.setItem(key, JSON.stringify(newView));
      continue;
    } else continue;
    storage.setItem(destination, value);
    storage.removeItem(key);
  }
}

export function useFolderNames(feeds: Feed[]) {
  return useMemo(
    () => [...new Set(feeds.map((f) => f.folder))].sort(),
    [feeds],
  );
}

export function Organize({ feeds, busy, submit, changed, notify }: Controls) {
  const folders = useFolderNames(feeds);
  const [folder, setFolder] = useState("");
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState("");
  const [selected, setSelected] = useState(new Set<number>());
  const [rename, setRename] = useState(false);
  const visible = feeds.filter(
    (f) =>
      (!folder || f.folder === folder) &&
      (f.title + " " + f.folder)
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
  );
  const all = visible.length > 0 && visible.every((f) => selected.has(f.id));
  const chosen = feeds.filter((f) => selected.has(f.id));
  const hidden =
    chosen.length - visible.filter((f) => selected.has(f.id)).length;
  function select(ids: number[], include: boolean) {
    const next = new Set(selected);
    for (const id of ids) include ? next.add(id) : next.delete(id);
    setSelected(next);
  }
  function apply(action: "move" | "rename" | "pause" | "resume") {
    void submit(async () => {
      if (action === "rename") await finishFolderWrites(folder);
      const { count } = await api("subscriptions/bulk", "POST", {
        action,
        ids:
          action === "rename"
            ? feeds.filter((f) => f.folder === folder).map((f) => f.id)
            : [...selected],
        folder: target,
        original: folder,
      });
      if (action === "rename" && count) {
        const renamed = { from: folder, to: target.trim() };
        renameFolderWrites(renamed.from, renamed.to);
        try {
          renameLocalFolder(localStorage, renamed);
        } catch {}
        changed(undefined, renamed);
      } else changed();
      notify(
        action === "rename"
          ? "Folder renamed"
          : count +
              " " +
              (count === 1 ? "feed" : "feeds") +
              " " +
              { move: "moved", pause: "paused", resume: "resumed" }[action],
      );
    });
  }
  if (rename)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply("rename");
        }}
      >
        <FormField
          label={`Rename ${folder}`}
          required
          hint="All feeds in this folder will move to the new name."
        >
          <Input
            autoFocus
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            maxLength={80}
          />
        </FormField>
        <div className="form-actions">
          <Button
            variant="secondary"
            type="button"
            className="button"
            disabled={busy}
            onClick={() => {
              setRename(false);
              setTarget("");
            }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            className="button"
            disabled={busy || !target.trim() || target.trim() === folder}
          >
            Rename folder
          </Button>
        </div>
      </form>
    );
  return (
    <div className="organize">
      <div className="organize-row">
        <Select
          disabled={busy}
          aria-label="Filter by folder"
          value={folder}
          onChange={(e) => {
            setFolder(e.target.value);
            setSelected(new Set());
            setFilter("");
          }}
        >
          <option value="">All folders</option>
          {folders.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </Select>
        {folder && (
          <Button
            variant="secondary"
            className="button"
            disabled={busy}
            onClick={() => {
              setRename(true);
              setTarget(folder);
            }}
          >
            Rename folder
          </Button>
        )}
      </div>
      <Input
        clearable
        type="search"
        disabled={busy}
        aria-label="Find feeds"
        placeholder="Find feeds"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <div className="organize-row">
        <Button
          variant="ghost"
          size="sm"
          tone="accent"
          inset="start"
          disabled={busy || !visible.length}
          onClick={() =>
            select(
              visible.map((f) => f.id),
              !all,
            )
          }
        >
          {all ? "Deselect visible" : "Select visible"}
        </Button>
        <small aria-live="polite">
          {selected.size} selected
          {hidden ? ` (${hidden} hidden)` : ""}
        </small>
        {!!selected.size && (
          <Button
            variant="ghost"
            size="sm"
            tone="accent"
            disabled={busy}
            onClick={() => setSelected(new Set())}
          >
            Clear
          </Button>
        )}
      </div>
      <ItemList className="subscriptions">
        {!visible.length && <li className="health-empty">No matching feeds</li>}
        {visible.map((f) => (
          <li key={f.id}>
            <Item
              size="sm"
              disabled={busy}
              selected={selected.has(f.id)}
              onClick={() => select([f.id], !selected.has(f.id))}
              leading={selected.has(f.id) ? <SquareCheck /> : <Square />}
              trailing={<small className="truncate">{f.folder}</small>}
              description={f.paused ? "Paused" : undefined}
            >
              {f.title}
            </Item>
          </li>
        ))}
      </ItemList>
      <div className="organize-row">
        <Autocomplete
          placeholder="Choose or create a folder"
          aria-label="Destination folder"
          disabled={busy}
          maxLength={80}
          suggestions={folders}
          minQueryLength={0}
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />
        <Button
          className="button"
          disabled={busy || !target.trim() || !chosen.length}
          onClick={() => apply("move")}
        >
          Move
        </Button>
      </div>
      <div className="organize-row">
        <Button
          variant="secondary"
          className="button"
          disabled={busy || !chosen.some((f) => !f.paused)}
          onClick={() => apply("pause")}
        >
          <Pause />
          Pause
        </Button>
        <Button
          variant="secondary"
          className="button"
          disabled={busy || !chosen.some((f) => f.paused)}
          onClick={() => apply("resume")}
        >
          <Play />
          Resume
        </Button>
      </div>
      <small>Pausing stops updates and keeps all articles and bookmarks.</small>
    </div>
  );
}

export type Suggestion = {
  id: string;
  topic: string;
  title: string;
  host: string;
  personal: boolean;
};
type Sample = { token: string; title: string; titles: string[] };
export function Discovery({
  feeds,
  submit,
  busy,
  items,
  changed,
  notify,
  folder,
}: Controls & { items: Suggestion[]; folder: string }) {
  const folders = useFolderNames(feeds);
  const [preview, setPreview] = useState<{
    item: Suggestion;
    sample: Sample;
  }>();
  if (preview)
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const destination = new FormData(e.currentTarget).get("folder");
          void submit(async () => {
            const { id } = await api("discover/" + preview.item.id, "POST", {
              folder: destination,
              token: preview.sample.token,
            });
            changed(id);
            notify("Feed added");
          });
        }}
      >
        <Card
          className="health-preview discovery-sample"
          size="sm"
          appearance="soft"
        >
          <small>{preview.item.host}</small>
          <h3>{preview.sample.title}</h3>
          {preview.sample.titles.length ? (
            <ol>
              {preview.sample.titles.map((title, i) => (
                <li key={i}>{title}</li>
              ))}
            </ol>
          ) : (
            <p>No recent articles in this feed.</p>
          )}
        </Card>
        <FormField label="Folder" required>
          <Autocomplete
            name="folder"
            suggestions={folders}
            minQueryLength={0}
            maxLength={80}
            defaultValue={
              folder && folder !== "Unsorted" ? folder : preview.item.topic
            }
          />
        </FormField>
        <div className="form-actions">
          <Button
            variant="secondary"
            type="button"
            className="button"
            disabled={busy}
            onClick={() => setPreview(undefined)}
          >
            Suggestions
          </Button>
          <Button type="submit" className="button" disabled={busy}>
            Add feed
          </Button>
        </div>
      </form>
    );
  return (
    <>
      <small>
        {items.some((x) => x.personal)
          ? "Ranked using your opened and saved stories. Your activity stays private."
          : "Explore a selection of public feeds."}{" "}
        Choose one to preview it.
      </small>
      <ItemList className="subscriptions suggestions">
        {!items.length && (
          <li className="health-empty">You already follow these publishers.</li>
        )}
        {items.map((item) => (
          <li key={item.id}>
            <Item
              size="sm"
              description={item.host}
              trailing={
                <>
                  <small className="truncate">{item.topic}</small>
                  <ChevronRight />
                </>
              }
              disabled={busy}
              onClick={() =>
                void submit(async () => {
                  const sample = await api<Sample>(
                    "discover/" + item.id + "/preview",
                    "POST",
                    {},
                  );
                  setPreview({ item, sample });
                })
              }
            >
              {item.title}
            </Item>
          </li>
        ))}
      </ItemList>
    </>
  );
}

export type ImportPlan = {
  token: string;
  entries: { title: string; folder: string }[];
  duplicates: number;
  invalid: number;
};
export function ImportReview({
  plan,
  busy,
  submit,
  changed,
  notify,
  back,
}: Omit<Controls, "feeds"> & { plan: ImportPlan; back: () => void }) {
  const total = plan.entries.length;
  return (
    <>
      <Card className="health-preview" size="sm" appearance="soft">
        <h3>
          {total} new {total === 1 ? "feed" : "feeds"}
        </h3>
        <small>
          {plan.duplicates} duplicates and {plan.invalid} invalid addresses
          skipped. Existing feeds will stay in their folders.
        </small>
      </Card>
      <ItemList className="subscriptions">
        {plan.entries.map(({ title, folder }, i) => (
          <li key={i}>
            <Item
              size="sm"
              trailing={<small className="truncate">{folder}</small>}
            >
              {title}
            </Item>
          </li>
        ))}
      </ItemList>
      <div className="form-actions">
        <Button
          variant="secondary"
          className="button"
          disabled={busy}
          onClick={back}
        >
          Cancel
        </Button>
        <Button
          className="button"
          disabled={busy || !total}
          onClick={() =>
            void submit(async () => {
              const { count } = await api("import", "POST", {
                token: plan.token,
              });
              changed();
              notify(
                count
                  ? count + " " + (count === 1 ? "feed added" : "feeds added")
                  : "No new subscriptions",
              );
            })
          }
        >
          Import {total} {total === 1 ? "feed" : "feeds"}
        </Button>
      </div>
    </>
  );
}
