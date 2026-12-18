import { useState, useEffect, useRef } from "react";
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleCheck,
  Copy,
  ExternalLink,
} from "lucide-react";
import {
  Modal,
  api,
  time,
  Picture,
  SourceIcon,
  IconButton,
  sourceName,
  Spinner,
  type Article,
  type Feed,
  type Action,
} from "./common";

export type StoryProps = {
  article: Article;
  feed: Feed;
  open: () => void;
  act: (action: Action) => void;
};
export function Story({
  article: a,
  feed,
  open,
  act,
  featured = false,
}: StoryProps & { featured?: boolean }) {
  return (
    <article
      data-unread-id={a.seen ? undefined : a.id}
      className={(featured ? "feature" : "story") + (a.seen ? " seen" : "")}
    >
      <Picture article={a} feed={feed} eager={featured} />
      <div className="story-text">
        <div className="byline">
          <SourceIcon feed={feed} />
          <span className="truncate">{sourceName(feed.title)}</span>
          <i />
          <time dateTime={new Date(a.published).toISOString()}>
            {time(a.published)}
          </time>
        </div>
        <h3>
          <button onClick={open}>{a.title}</button>
        </h3>
        {!featured && a.snippet && a.snippet !== a.title && <p>{a.snippet}</p>}
      </div>
      <div className="story-controls">
        <Save article={a} act={act} />
        {!featured && (
          <IconButton
            label={a.seen ? "Mark unread" : "Mark read"}
            className="read-dot"
            onClick={() => act(a.seen ? "unread" : "read")}
          >
            {a.seen ? <CircleCheck /> : <Circle />}
          </IconButton>
        )}
      </div>
    </article>
  );
}
function Save({ article, act }: { article: Article; act: StoryProps["act"] }) {
  return (
    <IconButton
      label={article.saved ? "Remove bookmark" : "Read later"}
      aria-pressed={!!article.saved}
      className="save"
      onClick={() => act(article.saved ? "unsave" : "save")}
    >
      <Bookmark />
    </IconButton>
  );
}

export function Reader({
  article: a,
  feed,
  act,
  close,
  prev,
  next,
}: Omit<StoryProps, "open"> & {
  close: () => void;
  prev?: () => void;
  next?: () => void;
}) {
  const [body, setBody] = useState<string | null>(null),
    [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setBody(null);
    setCopied(false);
    setFailed(false);
    scroll.current?.scrollTo(0, 0);
    api("articles/" + a.id)
      .then((result) => {
        if (live) setBody(result.body);
      })
      .catch(() => {
        if (live) setBody("");
      });
    return () => {
      live = false;
    };
  }, [a.id]);
  return (
    <Modal title="Reader" className="reader" onClose={close}>
      <div className="reader-tools">
        <IconButton label="Previous article" disabled={!prev} onClick={prev}>
          <ChevronLeft />
        </IconButton>
        <IconButton label="Next article" disabled={!next} onClick={next}>
          <ChevronRight />
        </IconButton>
        <span />
        <Save article={a} act={act} />
        <IconButton
          label={a.seen ? "Mark unread" : "Mark read"}
          onClick={() => act(a.seen ? "unread" : "read")}
        >
          {a.seen ? <CircleCheck /> : <Circle />}
        </IconButton>
        <IconButton
          label={copied ? "Copied" : "Copy link"}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(a.link);
              setCopied(true);
            } catch {
              setFailed(true);
            }
          }}
        >
          {copied ? <Check /> : <Copy />}
        </IconButton>
        <a
          className="icon"
          title="Open original"
          aria-label="Open original"
          href={a.link}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink />
        </a>
      </div>
      <div className="reading" ref={scroll}>
        <div className="byline">
          <SourceIcon key={feed.id} feed={feed} />
          <span className="truncate">{sourceName(feed.title)}</span>
          <i />
          {new Date(a.published).toLocaleDateString("en", {
            dateStyle: "medium",
          })}
        </div>
        <h2>{a.title}</h2>
        {failed && (
          <input readOnly value={a.link} onFocus={(e) => e.target.select()} />
        )}
        {a.image && <Picture key={a.id} article={a} feed={feed} eager />}
        {body === null ? (
          <Spinner />
        ) : body && body.trim() !== "Comments" ? (
          <div className="prose" dangerouslySetInnerHTML={{ __html: body }} />
        ) : (
          <p className="prose">{a.snippet}</p>
        )}
        <a
          className="button primary"
          href={a.link}
          target="_blank"
          rel="noreferrer"
        >
          Read original <ExternalLink />
        </a>
      </div>
    </Modal>
  );
}
