import { useState } from "react";
import { Check, ChevronRight, Pause, Play } from "lucide-react";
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

function Folders({ feeds }: { feeds: Feed[] }) {
  return [...new Set(feeds.map((f) => f.folder))].sort().map((folder) => (
    <option key={folder} value={folder}>
      {folder}
    </option>
  ));
}

export function Organize({ feeds, busy, submit, changed, notify }: Controls) {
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
        <label>
          Rename {folder}
          <input
            autoFocus
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            required
            maxLength={80}
          />
        </label>
        <small>All feeds in this folder will move to the new name.</small>
        <div className="form-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => {
              setRename(false);
              setTarget("");
            }}
          >
            Cancel
          </button>
          <button
            className="button primary"
            disabled={busy || !target.trim() || target.trim() === folder}
          >
            Rename folder
          </button>
        </div>
      </form>
    );
  return (
    <div className="organize">
      <div className="organize-row">
        <select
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
          <Folders feeds={feeds} />
        </select>
        {folder && (
          <button
            className="button"
            disabled={busy}
            onClick={() => {
              setRename(true);
              setTarget(folder);
            }}
          >
            Rename folder
          </button>
        )}
      </div>
      <input
        type="search"
        disabled={busy}
        aria-label="Find feeds"
        placeholder="Find feeds"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      <div className="organize-row">
        <button
          disabled={busy || !visible.length}
          onClick={() =>
            select(
              visible.map((f) => f.id),
              !all,
            )
          }
        >
          {all ? "Deselect visible" : "Select visible"}
        </button>
        <small aria-live="polite">
          {selected.size} selected
          {hidden ? ` (${hidden} hidden)` : ""}
        </small>
        {!!selected.size && (
          <button disabled={busy} onClick={() => setSelected(new Set())}>
            Clear
          </button>
        )}
      </div>
      <div className="subscriptions">
        {!visible.length && <p className="health-empty">No matching feeds</p>}
        {visible.map((f) => (
          <button
            key={f.id}
            disabled={busy}
            aria-pressed={selected.has(f.id)}
            onClick={() => select([f.id], !selected.has(f.id))}
          >
            <span className="selection-mark">
              {selected.has(f.id) && <Check />}
            </span>
            <span className="truncate">{f.title}</span>
            <small>
              {f.paused ? "Paused · " : ""}
              {f.folder}
            </small>
          </button>
        ))}
      </div>
      <div className="organize-row">
        <input
          placeholder="Choose or create a folder"
          aria-label="Destination folder"
          disabled={busy}
          maxLength={80}
          list="destinations"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />
        <datalist id="destinations">
          <Folders feeds={feeds} />
        </datalist>
        <button
          className="button primary"
          disabled={busy || !target.trim() || !chosen.length}
          onClick={() => apply("move")}
        >
          Move
        </button>
      </div>
      <div className="organize-row">
        <button
          className="button"
          disabled={busy || !chosen.some((f) => !f.paused)}
          onClick={() => apply("pause")}
        >
          <Pause />
          Pause
        </button>
        <button
          className="button"
          disabled={busy || !chosen.some((f) => f.paused)}
          onClick={() => apply("resume")}
        >
          <Play />
          Resume
        </button>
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
        <div className="health-preview discovery-sample">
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
        </div>
        <label>
          Folder
          <input
            required
            name="folder"
            list="suggested-folders"
            maxLength={80}
            defaultValue={
              folder && folder !== "Unsorted" ? folder : preview.item.topic
            }
          />
        </label>
        <datalist id="suggested-folders">
          <Folders feeds={feeds} />
        </datalist>
        <div className="form-actions">
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => setPreview(undefined)}
          >
            Suggestions
          </button>
          <button className="button primary" disabled={busy}>
            Add feed
          </button>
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
      <div className="subscriptions suggestions">
        {!items.length && (
          <p className="health-empty">You already follow these publishers.</p>
        )}
        {items.map((item) => (
          <button
            key={item.id}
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
            <span className="health-summary">
              <span className="truncate">{item.title}</span>
              <span>{item.host}</span>
            </span>
            <small>{item.topic}</small>
            <ChevronRight />
          </button>
        ))}
      </div>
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
      <div className="health-preview">
        <h3>
          {total} new {total === 1 ? "feed" : "feeds"}
        </h3>
        <small>
          {plan.duplicates} duplicates and {plan.invalid} invalid addresses
          skipped. Existing feeds will stay in their folders.
        </small>
      </div>
      <div className="subscriptions">
        {plan.entries.map(({ title, folder }, i) => (
          <div key={i} className="import-entry">
            <span className="truncate">{title}</span>
            <small className="truncate">{folder}</small>
          </div>
        ))}
      </div>
      <div className="form-actions">
        <button className="button" disabled={busy} onClick={back}>
          Cancel
        </button>
        <button
          className="button primary"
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
        </button>
      </div>
    </>
  );
}
