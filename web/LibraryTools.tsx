import { useState, useEffect } from "react";
import {
  Bookmark,
  BookOpen,
  Check,
  ChevronRight,
  LayoutPanelTop,
  Pencil,
  Trash2,
} from "lucide-react";
import {
  api,
  IconButton,
  Modal,
  Spinner,
  type Article,
  type Feed,
} from "./common";
import { imageUrl } from "./images";
import "./library.css";

type Board = { id: number; name: string };
type Clip = {
  id: number;
  board: number;
  article: number | null;
  title: string;
  link: string;
  source: string;
  note: string;
  quote: string;
  photo: number;
};
type Collection = { boards: Board[]; clips: Clip[] };
export type BoardDraft = { article: Article; src?: string; quote?: string };
export function Boards({
  draft,
  articles,
  open,
  close,
  notify,
}: {
  draft?: BoardDraft;
  articles: Article[];
  open: (id: number) => void;
  close: () => void;
  notify: (msg: string) => void;
}) {
  const [data, setData] = useState<Collection>();
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [rename, setRename] = useState(false);
  const [remove, setRemove] = useState<number>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(0);
  const board = data?.boards.find((b) => b.id === selected);
  const visible =
    data?.clips.filter((c) => !selected || c.board === selected) ?? [];
  const byId = new Map(articles.map((a) => [a.id, a]));
  async function submit(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    setData(await api<Collection>("boards"));
  }
  useEffect(() => {
    void submit(reload);
  }, []);
  return (
    <Modal
      title={draft ? "Save to moodboard" : "Moodboards"}
      className={draft ? "board-editor" : "board-library"}
      onClose={close}
    >
      {error && <p role="alert">{error}</p>}
      {!data ? (
        busy ? (
          <Spinner />
        ) : (
          <button className="button" onClick={() => void submit(reload)}>
            Retry
          </button>
        )
      ) : draft ? (
        <form
          className="board-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(async () => {
              await api("clips", "POST", {
                article: draft.article.id,
                board: name.trim(),
                src: draft.src,
                quote: draft.quote,
                note,
              });
              notify("Saved to " + name.trim());
              close();
            });
          }}
        >
          {draft.src && <img src={draft.src} alt="Selected photo" />}
          <strong>{draft.article.title}</strong>
          {draft.quote && <blockquote>{draft.quote}</blockquote>}
          <label>
            Board name
            <input
              required
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={70}
              placeholder="Choose a board or create one"
            />
          </label>
          {data.boards.length > 0 && (
            <div className="board-tabs">
              {data.boards.map((b) => (
                <button
                  type="button"
                  key={b.id}
                  aria-pressed={name === b.name}
                  onClick={() => setName(b.name)}
                >
                  {b.name}
                </button>
              ))}
            </div>
          )}
          <label>
            Note
            <textarea
              value={note}
              maxLength={800}
              rows={2}
              placeholder="What caught your eye?"
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <button className="button primary" disabled={!name.trim() || busy}>
            Save to board
          </button>
        </form>
      ) : (
        <>
          <div className="board-tabs">
            {[{ id: 0, name: "All clips" }, ...data.boards].map((b) => (
              <button
                key={b.id}
                aria-pressed={b.id === selected}
                onClick={() => {
                  setSelected(b.id);
                  setRename(false);
                  setRemove(undefined);
                }}
              >
                {b.name}
              </button>
            ))}
          </div>
          {board && (
            <div className="board-tools">
              {rename ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submit(async () => {
                      await api("boards/" + board.id, "PATCH", { name });
                      setRename(false);
                      await reload();
                    });
                  }}
                >
                  <input
                    aria-label="Board name"
                    maxLength={70}
                    required
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <IconButton label="Confirm rename" disabled={busy}>
                    <Check />
                  </IconButton>
                </form>
              ) : (
                <button
                  className="button"
                  onClick={() => {
                    setName(board.name);
                    setRename(true);
                  }}
                >
                  <Pencil /> Rename
                </button>
              )}
              {!visible.length && (
                <button
                  className="button"
                  disabled={busy}
                  onClick={() =>
                    void submit(async () => {
                      await api("boards/" + board.id, "DELETE");
                      setSelected(0);
                      await reload();
                    })
                  }
                >
                  Delete empty board
                </button>
              )}
            </div>
          )}
          {!visible.length && (
            <div className="empty">
              <LayoutPanelTop />
              <h3>Collect visual references</h3>
              <p>Save a story, a quote or a gallery photo to a board.</p>
            </div>
          )}
          <div className="clip-grid">
            {visible.map((clip) => {
              const item = clip.article ? byId.get(clip.article) : undefined;
              const photo = clip.photo
                ? "/api/clips/" + clip.id + "/photo"
                : item?.image
                  ? imageUrl(item, "card")
                  : "";
              return (
                <div key={clip.id} className="clip">
                  {photo && <img src={photo} alt="" loading="lazy" />}
                  <div className="clip-copy">
                    <small>{clip.source}</small>
                    {item ? (
                      <button
                        onClick={() => {
                          close();
                          open(item.id);
                        }}
                      >
                        {clip.title}
                      </button>
                    ) : clip.link ? (
                      <a href={clip.link} target="_blank" rel="noreferrer">
                        {clip.title}
                      </a>
                    ) : (
                      <strong>{clip.title}</strong>
                    )}
                    {clip.quote && <blockquote>{clip.quote}</blockquote>}
                    {clip.note && <p>{clip.note}</p>}
                    <div className="clip-foot">
                      <small>
                        {data.boards.find((b) => b.id === clip.board)?.name}
                      </small>
                      {remove === clip.id ? (
                        <>
                          <button
                            disabled={busy}
                            onClick={() =>
                              void submit(async () => {
                                await api("clips/" + clip.id, "DELETE");
                                await reload();
                                setRemove(undefined);
                              })
                            }
                          >
                            Remove
                          </button>
                          <button onClick={() => setRemove(undefined)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <IconButton
                          label="Remove clip"
                          onClick={() => setRemove(clip.id)}
                        >
                          <Trash2 />
                        </IconButton>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </Modal>
  );
}
export function activity(feeds: Feed[], articles: Article[]) {
  const stats = new Map(
    feeds.map((feed) => [
      feed.id,
      { feed, total: 0, opened: 0, saved: 0, seen: 0 },
    ]),
  );
  for (const a of articles) {
    const item = stats.get(a.feedId);
    if (!item) continue;
    item.total++;
    if (a.opened) item.opened++;
    if (a.saved) item.saved++;
    if (a.seen) item.seen++;
  }
  return [...stats.values()].sort(
    (a, b) => b.opened - a.opened || b.saved - a.saved || b.total - a.total,
  );
}
export function Statistics({
  articles,
  feeds,
  close,
  goto,
}: {
  articles: Article[];
  feeds: Feed[];
  close: () => void;
  goto: (target: string) => void;
}) {
  const rows = activity(feeds, articles);
  const [quiet, setQuiet] = useState(false);
  const visible = rows.filter((r) => !quiet || !r.opened);
  return (
    <Modal title="Reading statistics" className="statistics" onClose={close}>
      <div className="stat-totals">
        {(
          [
            ["opened", "Opened", BookOpen],
            ["saved", "Saved", Bookmark],
            ["seen", "Read", Check],
          ] as const
        ).map(([field, label, Icon]) => (
          <div key={field}>
            <Icon size={16} />
            <strong>
              {rows.reduce((n, r) => n + r[field], 0).toLocaleString()}
            </strong>
            {label}
          </div>
        ))}
      </div>
      <p>
        Across {articles.length.toLocaleString()} articles in your library. Read
        includes scrolling and bulk actions. Opened counts individual stories.
      </p>
      <div className="board-tabs">
        <button aria-pressed={!quiet} onClick={() => setQuiet(false)}>
          All feeds
        </button>
        <button aria-pressed={quiet} onClick={() => setQuiet(true)}>
          Never opened
        </button>
      </div>
      {!visible.length && (
        <p role="status">
          {rows.length
            ? "You’ve opened stories from every feed."
            : "No subscriptions yet."}
        </p>
      )}
      {visible.map((r) => (
        <button
          className="stat-row"
          key={r.feed.id}
          onClick={() => {
            close();
            goto("feed:" + r.feed.id);
          }}
        >
          <span>
            <strong className="truncate">{r.feed.title}</strong>
            <small>
              {r.opened} opened · {r.saved} saved · {r.seen} read · {r.total}{" "}
              total
            </small>
            <span className="stat-track">
              <i style={{ width: (100 * r.opened) / (r.total || 1) + "%" }} />
            </span>
          </span>
          <ChevronRight size={16} />
        </button>
      ))}
    </Modal>
  );
}
