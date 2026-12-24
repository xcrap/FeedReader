import { useMemo, useState, type FormEvent } from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowUpFromLine,
  ChevronRight,
  Compass,
  LogOut,
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  api,
  Modal,
  SourceIcon,
  Spinner,
  time,
  type Article,
  type Feed,
} from "./common";
import "./health.css";
import { clearDownloads } from "./offline";
import {
  Discovery,
  Organize,
  ImportReview,
  type Suggestion,
  type ImportPlan,
  type FolderRename,
} from "./Subscriptions";

type Panel = "add" | "settings" | Feed;
type Preview = { title: string; titles: string[]; token: string };

function originalFeed({ title, folder, url, addressVersion }: Feed) {
  return { title, folder, url, addressVersion };
}

function lastSuccess(feed: Feed) {
  return feed.lastSuccess ? (
    <time
      title={new Date(feed.lastSuccess).toLocaleString()}
      dateTime={new Date(feed.lastSuccess).toISOString()}
    >
      Last success {time(feed.lastSuccess).replace(/^Just now$/, "just now")}
    </time>
  ) : feed.checked ? (
    "No successful check yet"
  ) : (
    "Waiting for first check"
  );
}

export default function Manage({
  feeds,
  articles,
  panel,
  close,
  changed,
  email,
  notify,
  folder,
  reload,
  syncing,
}: {
  feeds: Feed[];
  articles: Article[];
  panel: Panel;
  close: () => void;
  changed: (id?: number, renamed?: FolderRename) => void;
  email: string;
  notify: (msg: string) => void;
  folder: string;
  reload: () => Promise<void> | void;
  syncing: boolean;
}) {
  const [page, setPage] = useState<Panel>(panel);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false),
    [filter, setFilter] = useState(""),
    [health, setHealth] = useState<"all" | "failed" | "paused">("all"),
    [organize, setOrganize] = useState(false),
    [suggestions, setSuggestions] = useState<Suggestion[]>(),
    [plan, setPlan] = useState<ImportPlan>(),
    [address, setAddress] = useState(
      typeof panel === "object" ? panel.url : "",
    ),
    [preview, setPreview] = useState<Preview>();
  const edit = typeof page === "object" ? page : null;
  const status = edit && (feeds.find((f) => f.id === edit.id) || edit);
  const replacing = edit && address.trim() !== edit.url;
  function show(next: Panel) {
    setPage(next);
    setError("");
    setConfirm(false);
    setAddress(typeof next === "object" ? next.url : "");
    setPreview(undefined);
  }
  async function submit(action: () => Promise<void>) {
    if (busy) return;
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
    if (busy) return;
    const fields = Object.fromEntries(new FormData(e.currentTarget));
    void submit(async () => {
      if (edit) {
        const path = "feeds/" + edit.id;
        if (replacing && !preview) {
          setPreview(
            await api<Preview>(path + "/preview", "POST", { url: address }),
          );
          return;
        }
        try {
          await api(path, "PATCH", {
            original: originalFeed(edit),
            title: fields.title,
            folder: fields.folder,
            ...(replacing && { url: address, preview: preview?.token }),
          });
        } catch (error) {
          setPreview(undefined);
          throw error;
        }
        changed(edit.id);
        notify("Feed updated");
      } else {
        const { id } = await api("feeds", "POST", fields);
        changed(id);
        notify("Feed added");
      }
    });
  }
  function retry(id?: number) {
    void submit(async () => {
      await api("feeds/retry", "POST", { id });
      await reload();
    });
  }
  function upload(file?: File) {
    if (!file) return;
    void submit(async () => {
      if (file.size > 2_000_000)
        throw new Error("Choose an OPML file smaller than 2 MB.");
      const xml = await file.text();
      setPlan(await api<ImportPlan>("import/preview", "POST", xml));
    });
  }
  const controls = { feeds, busy, submit, changed, notify };
  function back() {
    setPlan(undefined);
    setSuggestions(undefined);
    setOrganize(false);
    setError("");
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
          onChange={(e) => {
            upload(e.target.files?.[0]);
            e.target.value = "";
          }}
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
  const latest = useMemo(() => {
    const dates = new Map<number, number>();
    for (const { feedId, published } of articles)
      dates.set(feedId, Math.max(dates.get(feedId) ?? 0, published));
    return dates;
  }, [articles]);
  function activity(feed: Feed) {
    if (!feed.lastSuccess || feed.error) return null;
    const date = feed.latestPublished ?? latest.get(feed.id);
    if (date && Date.now() - date < 90 * 86400000) return null;
    return (
      <span className="health-activity">
        {date
          ? "Latest article " +
            new Date(date).toLocaleDateString("en", {
              month: "short",
              day: "numeric",
              year: "numeric",
            })
          : "No articles yet"}
      </span>
    );
  }
  const broken = feeds.filter((f) => !f.paused && f.error).length;
  const paused = feeds.filter((f) => f.paused).length;
  const query = filter.trim().toLowerCase();
  const matches = feeds.filter(
    (f) =>
      (health === "all" ||
        (health === "paused" ? f.paused : !f.paused && f.error)) &&
      (f.title + " " + f.folder).toLowerCase().includes(query),
  );
  return (
    <Modal
      title={
        plan
          ? "Review import"
          : suggestions
            ? "Discover feeds"
            : organize
              ? "Organize feeds"
              : page === "settings"
                ? "Settings"
                : edit
                  ? "Edit feed"
                  : "Add feed"
      }
      onClose={close}
      className="manage"
    >
      {(organize || suggestions) && (
        <button className="health-back" disabled={busy} onClick={back}>
          <ArrowLeft />
          {organize ? "Subscriptions" : "Add feed"}
        </button>
      )}
      {!plan &&
        !suggestions &&
        panel === "settings" &&
        page !== "settings" &&
        !confirm && (
          <button
            className="health-back"
            disabled={busy}
            onClick={() => show("settings")}
          >
            <ArrowLeft /> Subscriptions
          </button>
        )}
      {error && <p role="alert">{error}</p>}
      {plan ? (
        <ImportReview {...controls} plan={plan} back={back} />
      ) : suggestions ? (
        <Discovery {...controls} items={suggestions} folder={folder} />
      ) : organize ? (
        <Organize {...controls} />
      ) : page === "settings" ? (
        <>
          <div className="account">
            <span className="truncate">{email}</span>
            <button
              className="button"
              disabled={busy}
              onClick={() =>
                submit(async () => {
                  await api("logout", "POST");
                  await clearDownloads();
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
            {!!feeds.length && (
              <button disabled={busy} onClick={() => setOrganize(true)}>
                Organize
              </button>
            )}
            <button disabled={busy} onClick={() => show("add")}>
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
          <div className="health-filters">
            <div role="group" aria-label="Feed health">
              <button
                aria-pressed={health === "all"}
                onClick={() => setHealth("all")}
              >
                All
              </button>
              <button
                aria-pressed={health === "failed"}
                onClick={() => setHealth("failed")}
              >
                Unavailable {broken}
              </button>
              <button
                aria-pressed={health === "paused"}
                onClick={() => setHealth("paused")}
              >
                Paused {paused}
              </button>
            </div>
            {(broken > 0 || syncing) && (
              <button disabled={busy || syncing} onClick={() => retry()}>
                <RefreshCw className={syncing ? "spinning" : ""} />
                {syncing ? "Checking" : "Retry failed"}
              </button>
            )}
          </div>
          <div className="subscriptions">
            {!matches.length && (
              <p role="status" className="health-empty">
                {health === "paused" && !paused
                  ? "No paused feeds"
                  : health === "failed" && !broken
                    ? "No unavailable feeds"
                    : query
                      ? "No matching feeds"
                      : "No subscriptions yet"}
              </p>
            )}
            {matches.map((f) => (
              <button key={f.id} disabled={busy} onClick={() => show(f)}>
                <SourceIcon feed={f} />
                <span className="health-summary">
                  <span className="truncate">{f.title}</span>
                  {f.paused ? (
                    <span className="health-activity">Paused</span>
                  ) : (
                    f.error && (
                      <span className="health-error">
                        <TriangleAlert aria-label="Unavailable" /> {f.error}
                      </span>
                    )
                  )}
                  {activity(f)}
                  <span>{lastSuccess(f)}</span>
                </span>
                <small title={f.folder}>{f.folder}</small>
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
                try {
                  await api("feeds/" + edit.id, "DELETE", {
                    original: originalFeed(edit),
                  });
                } catch (error) {
                  show("settings");
                  await reload();
                  throw error;
                }
                changed();
                notify("Feed removed");
              })
            }
          >
            Remove feed
          </button>
          <button
            className="button"
            disabled={busy}
            onClick={() => setConfirm(false)}
          >
            Cancel
          </button>
        </div>
      ) : (
        <form onSubmit={save} key={edit?.id || "add"}>
          {!edit && (
            <button
              type="button"
              className="discover-link"
              disabled={busy}
              onClick={() =>
                void submit(async () =>
                  setSuggestions(await api<Suggestion[]>("discover")),
                )
              }
            >
              <Compass />
              Discover feeds <ChevronRight />
            </button>
          )}
          {status && (
            <div className="health-detail" role="status">
              <div>
                {!!status.paused && (
                  <small>Paused. Articles and bookmarks are kept.</small>
                )}
                {!status.paused && status.error && (
                  <span className="health-error">
                    <TriangleAlert aria-label="Unavailable" /> {status.error}
                  </span>
                )}
                <small>
                  {status.lastSuccess
                    ? "Last success " +
                      new Date(status.lastSuccess).toLocaleString()
                    : lastSuccess(status)}
                </small>
                {activity(status)}
                {status.error && status.checked > 0 && (
                  <small>
                    Last attempt {new Date(status.checked).toLocaleString()}
                  </small>
                )}
              </div>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  void submit(async () => {
                    await api("subscriptions/bulk", "POST", {
                      ids: [status.id],
                      action: status.paused ? "resume" : "pause",
                    });
                    await reload();
                    notify(status.paused ? "Feed resumed" : "Feed paused");
                  })
                }
              >
                {status.paused ? "Resume" : "Pause"}
              </button>
              {!status.paused && status.error && (
                <button
                  type="button"
                  className="button"
                  disabled={busy || syncing}
                  onClick={() => retry(status.id)}
                >
                  <RefreshCw className={syncing ? "spinning" : ""} />
                  {syncing ? "Checking" : "Retry"}
                </button>
              )}
            </div>
          )}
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
              maxLength={4096}
              value={address}
              readOnly={busy}
              onChange={(e) => {
                setAddress(e.target.value);
                setPreview(undefined);
                setError("");
              }}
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
              required={!!edit}
              maxLength={80}
            />
          </label>
          <datalist id="folders">
            {[...new Set(feeds.map((f) => f.folder))].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </datalist>
          {preview && (
            <div className="health-preview" role="status">
              <small>Feed preview</small>
              <h3>{preview.title}</h3>
              {preview.titles.length ? (
                <ol>
                  {preview.titles.map((title, index) => (
                    <li key={index}>{title}</li>
                  ))}
                </ol>
              ) : (
                <p>No recent articles in this feed.</p>
              )}
              <small>
                Saved articles and reading history will stay in this feed.
              </small>
            </div>
          )}
          <div className="form-actions">
            {edit ? (
              <button
                className="danger button"
                type="button"
                disabled={busy}
                onClick={() => setConfirm(true)}
              >
                <Trash2 />
                Remove
              </button>
            ) : (
              transfer
            )}
            <button className="primary button" disabled={busy}>
              {busy ? (
                <Spinner />
              ) : replacing && !preview ? (
                "Preview feed"
              ) : edit ? (
                "Save changes"
              ) : (
                "Add feed"
              )}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
