import { useState, useEffect } from "react";
import {
  Button,
  Card,
  EmptyState,
  FormField,
  Input,
  Item,
  ItemList,
  Link,
  Progress,
  Segmented,
  Stat,
  StatGroup,
  Textarea,
  Toggle,
} from "formafui/react";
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
          <Button variant="secondary" onClick={() => void submit(reload)}>
            Retry
          </Button>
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
          <FormField label="Board name" required>
            <Input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={70}
              placeholder="Choose a board or create one"
            />
          </FormField>
          {data.boards.length > 0 && (
            <div
              className="board-tabs"
              role="group"
              aria-label="Existing boards"
            >
              {data.boards.map((b) => (
                <Toggle
                  size="sm"
                  key={b.id}
                  pressed={name === b.name}
                  onPressedChange={() => setName(b.name)}
                >
                  {b.name}
                </Toggle>
              ))}
            </div>
          )}
          <FormField label="Note">
            <Textarea
              value={note}
              maxLength={800}
              rows={2}
              placeholder="What caught your eye?"
              onChange={(e) => setNote(e.target.value)}
            />
          </FormField>
          <Button type="submit" disabled={!name.trim() || busy} loading={busy}>
            Save to board
          </Button>
        </form>
      ) : (
        <>
          <div className="board-tabs" role="group" aria-label="Filter by board">
            {[{ id: 0, name: "All clips" }, ...data.boards].map((b) => (
              <Toggle
                size="sm"
                key={b.id}
                pressed={b.id === selected}
                onPressedChange={() => {
                  setSelected(b.id);
                  setRename(false);
                  setRemove(undefined);
                }}
              >
                {b.name}
              </Toggle>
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
                  <Input
                    aria-label="Board name"
                    maxLength={70}
                    required
                    autoFocus
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                  <IconButton
                    type="submit"
                    label="Confirm rename"
                    disabled={busy}
                  >
                    <Check />
                  </IconButton>
                </form>
              ) : (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setName(board.name);
                    setRename(true);
                  }}
                >
                  <Pencil /> Rename
                </Button>
              )}
              {!visible.length && (
                <Button
                  variant="danger"
                  appearance="ghost"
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
                </Button>
              )}
            </div>
          )}
          {!visible.length && (
            <EmptyState
              level={3}
              title="Collect visual references"
              description="Save a story, a quote or a gallery photo to a board."
              icon={<LayoutPanelTop />}
            />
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
                <Card key={clip.id} appearance="soft" className="clip">
                  {photo && <img src={photo} alt="" loading="lazy" />}
                  <div className="clip-copy">
                    <small>{clip.source}</small>
                    {item ? (
                      <Button
                        appearance="frameless"
                        onClick={() => {
                          close();
                          open(item.id);
                        }}
                      >
                        {clip.title}
                      </Button>
                    ) : clip.link ? (
                      <Link
                        tone="neutral"
                        underline="hover"
                        href={clip.link}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {clip.title}
                      </Link>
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
                          <Button
                            variant="danger"
                            appearance="ghost"
                            size="sm"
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
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setRemove(undefined)}
                          >
                            Cancel
                          </Button>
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
                </Card>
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
      <StatGroup
        className="stat-totals"
        label="Library totals"
        columns={3}
        appearance="framed"
      >
        {(
          [
            ["opened", "Opened", BookOpen],
            ["saved", "Saved", Bookmark],
            ["seen", "Read", Check],
          ] as const
        ).map(([field, label, Icon]) => (
          <Stat
            key={field}
            label={label}
            icon={<Icon size={16} />}
            iconTone="accent"
            size="sm"
            value={rows.reduce((n, r) => n + r[field], 0).toLocaleString()}
          />
        ))}
      </StatGroup>
      <p>
        Across {articles.length.toLocaleString()} articles in your library. Read
        includes scrolling and bulk actions. Opened counts individual stories.
      </p>
      <Segmented
        legend="Filter by reading activity"
        hideLegend
        value={quiet ? "quiet" : "all"}
        onValueChange={(value) => setQuiet(value === "quiet")}
        options={[
          { value: "all", label: "All feeds" },
          { value: "quiet", label: "Never opened" },
        ]}
      />
      {!visible.length && (
        <p role="status">
          {rows.length
            ? "You’ve opened stories from every feed."
            : "No subscriptions yet."}
        </p>
      )}
      {!!visible.length && (
        <ItemList className="stat-feeds">
          {visible.map((r) => (
            <li key={r.feed.id}>
              <Item
                onClick={() => {
                  close();
                  goto("feed:" + r.feed.id);
                }}
                trailing={<ChevronRight size={16} />}
                description={
                  <>
                    {r.opened} opened · {r.saved} saved · {r.seen} read ·{" "}
                    {r.total} total
                    <Progress
                      size="sm"
                      aria-hidden="true"
                      value={r.opened}
                      max={r.total || 1}
                    />
                  </>
                }
              >
                {r.feed.title}
              </Item>
            </li>
          ))}
        </ItemList>
      )}
    </Modal>
  );
}
