import { useState, type FormEvent } from "react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  LogOut,
  Plus,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { api, Modal, SourceIcon, Spinner, type Feed } from "./common";

type Panel = "add" | "settings" | Feed;
export default function Manage({
  feeds,
  panel,
  close,
  changed,
  email,
  notify,
  folder,
}: {
  feeds: Feed[];
  panel: Panel;
  close: () => void;
  changed: (id?: number) => void;
  email: string;
  notify: (msg: string) => void;
  folder: string;
}) {
  const [page, setPage] = useState<Panel>(panel);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false),
    [filter, setFilter] = useState("");
  const edit = typeof page === "object" ? page : null;
  function show(next: Panel) {
    setPage(next);
    setError("");
    setConfirm(false);
  }
  async function submit(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    void submit(async () => {
      if (edit) {
        await api("feeds/" + edit.id, "PATCH", fields);
        changed(edit.id);
        notify("Feed updated");
      } else {
        const { id } = await api("feeds", "POST", fields);
        changed(id);
        notify("Feed added");
      }
    });
  }
  function upload(file?: File) {
    if (!file) return;
    void submit(async () => {
      const { count } = await api("import", "POST", await file.text());
      changed();
      notify(count ? count + " feeds added" : "No new subscriptions");
    });
  }
  const transfer = (
    <div className="transfer">
      <label className="button">
        <ArrowUpFromLine />
        Import OPML
        <input
          type="file"
          accept=".opml,.xml"
          disabled={busy}
          onChange={(e) => upload(e.target.files?.[0])}
        />
      </label>
      {page === "settings" && (
        <a className="button" href="/api/export" download>
          <ArrowDownToLine />
          Export OPML
        </a>
      )}
    </div>
  );
  const broken = feeds.filter((f) => f.error).length;
  return (
    <Modal
      title={page === "settings" ? "Settings" : edit ? "Edit feed" : "Add feed"}
      onClose={close}
      className="manage"
    >
      {error && <p role="alert">{error}</p>}
      {page === "settings" ? (
        <>
          <div className="account">
            <span className="truncate">{email}</span>
            <button
              className="button"
              onClick={() =>
                submit(async () => {
                  await api("logout", "POST");
                  location.assign("/");
                })
              }
            >
              <LogOut />
              Sign out
            </button>
          </div>
          <div className="subhead">
            <h3>
              Subscriptions <small>{feeds.length}</small>
            </h3>
            <button onClick={() => show("add")}>
              <Plus />
              Add feed
            </button>
          </div>
          <input
            aria-label="Filter feeds"
            placeholder="Filter feeds"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {broken > 0 && (
            <small>
              {broken} unavailable. Open a feed to update its address.
            </small>
          )}
          <div className="subscriptions">
            {feeds
              .filter((f) =>
                (f.title + " " + f.folder)
                  .toLowerCase()
                  .includes(filter.toLowerCase()),
              )
              .map((f) => (
                <button key={f.id} onClick={() => show(f)}>
                  <SourceIcon feed={f} />
                  <span className="truncate">{f.title}</span>
                  {f.error && <TriangleAlert aria-label="Unavailable" />}
                  <small>{f.folder}</small>
                  <ChevronRight />
                </button>
              ))}
          </div>
          {transfer}
        </>
      ) : confirm && edit ? (
        <div className="remove">
          <p>Remove {edit.title} and its articles, including saved stories?</p>
          <button
            className="danger button"
            disabled={busy}
            onClick={() =>
              submit(async () => {
                await api("feeds/" + edit.id, "DELETE");
                changed();
                notify("Feed removed");
              })
            }
          >
            Remove feed
          </button>
          <button className="button" onClick={() => setConfirm(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <form onSubmit={save} key={edit?.id || "add"}>
          {edit && (
            <label>
              Feed name
              <input
                name="title"
                defaultValue={edit.title}
                required
                maxLength={200}
              />
            </label>
          )}
          <label>
            {edit ? "Feed address" : "Website or feed address"}
            <input
              name="url"
              defaultValue={edit?.url}
              autoFocus
              required
              placeholder="https://example.com/feed.xml"
              type="text"
              inputMode="url"
            />
          </label>
          <label>
            Folder
            <input
              name="folder"
              list="folders"
              placeholder="Choose or create a folder"
              defaultValue={edit?.folder || folder}
              maxLength={80}
            />
          </label>
          <datalist id="folders">
            {[...new Set(feeds.map((f) => f.folder))].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </datalist>
          <div className="form-actions">
            {edit ? (
              <button
                className="danger button"
                type="button"
                onClick={() => setConfirm(true)}
              >
                <Trash2 />
                Remove
              </button>
            ) : (
              transfer
            )}
            <button className="primary button" disabled={busy}>
              {busy ? <Spinner /> : edit ? "Save changes" : "Add feed"}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
