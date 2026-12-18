import { useState, useEffect, useEffectEvent, useRef } from "react";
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
  useDialogClosing,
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
import "./reader.css";
import { imageUrl } from "./images";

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
  priority,
}: StoryProps & { featured?: boolean; priority?: "high" | "auto" | "low" }) {
  return (
    <article
      data-article-id={a.id}
      data-unread-id={a.seen ? undefined : a.id}
      className={(featured ? "feature" : "story") + (a.seen ? " seen" : "")}
    >
      {priority && <Picture article={a} feed={feed} priority={priority} />}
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

type ArticleBody = { body: string; embeddedCover: boolean };
type ReaderContentProps = {
  article: Article;
  onLoaded: (id: number) => void;
};

function ReaderContent({ article: a, onLoaded }: ReaderContentProps) {
  const [result, setResult] = useState<ArticleBody | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const closing = useDialogClosing();
  const reportLoaded = useEffectEvent((id: number) => {
    if (!closing) onLoaded(id);
  });
  useEffect(() => {
    let active = true;
    api<ArticleBody>("articles/" + a.id).then(
      (response) => {
        if (!active) return;
        if (typeof response?.body !== "string") {
          setResult("error");
          return;
        }
        setResult(response);
        reportLoaded(a.id);
      },
      () => {
        if (active) setResult("error");
      },
    );
    return () => {
      active = false;
    };
  }, [a.id, attempt]);

  if (result === null) return <Spinner />;
  if (result === "error") {
    return (
      <div className="reader-error" role="alert">
        <p>Couldn’t load this article.</p>
        <button
          className="button"
          onClick={() => {
            setResult(null);
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  }
  const { body, embeddedCover } = result;
  return (
    <div
      onErrorCapture={(event) => {
        if (event.target instanceof HTMLImageElement)
          event.target.hidden = true;
      }}
    >
      {a.image && !embeddedCover && (
        <img
          className="reader-cover"
          src={imageUrl(a, "full")}
          fetchPriority="high"
          decoding="async"
          alt=""
        />
      )}
      {body && body.trim() !== "Comments" ? (
        <div className="prose" dangerouslySetInnerHTML={{ __html: body }} />
      ) : (
        <p className="prose">{a.snippet}</p>
      )}
    </div>
  );
}

export function Reader({
  article: a,
  feed,
  act,
  close,
  prev,
  next,
  onLoaded,
}: Omit<StoryProps, "open"> &
  ReaderContentProps & {
    close: () => void;
    prev?: () => void;
    next?: () => void;
  }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setCopied(false);
    setFailed(false);
    scroll.current?.scrollTo(0, 0);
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
        <ReaderContent key={a.id} article={a} onLoaded={onLoaded} />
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
