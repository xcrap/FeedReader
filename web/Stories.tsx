import { useState, useEffect, useLayoutEffect, useRef } from "react";
import {
  Badge,
  Button,
  ButtonLink,
  Cluster,
  Heading,
  Input,
} from "formafui/react";
import { ArticleMenu, type MenuAnchor } from "./ArticleMenu";
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleCheck,
  Copy,
  Ellipsis,
  ExternalLink,
  Expand,
  Focus,
  LayoutPanelTop,
  CloudDownload,
  CloudOff,
} from "lucide-react";
import {
  Modal,
  time,
  Picture,
  SourceIcon,
  IconButton,
  initialDialogFocus,
  sourceName,
  type Article,
  type Feed,
  type Action,
} from "./common";
import "./reader.css";
import { Gallery, coverSlides, type BoardAction } from "./Gallery";
import { ReaderBody, prosePositions, type ReadingProgress } from "./ReaderBody";
import type { DownloadAction } from "./offline";
export { StoryList } from "./StoryList";

export type StoryProps = {
  article: Article;
  feed: Feed;
  open: () => void;
  act: (action: Action) => void;
  onBoard?: BoardAction;
  onOffline?: (article: Article, action: DownloadAction) => void;
  offline?: boolean;
  offlineFull?: boolean;
  disconnected?: boolean;
};

export function Story({
  article: a,
  feed,
  open,
  act,
  featured = false,
  priority,
  covers,
  offline,
  onOffline,
  onBoard,
  duplicates,
  onDuplicates,
}: StoryProps & {
  featured?: boolean;
  priority?: "high" | "auto" | "low";
  covers?: Article[];
  duplicates?: number;
  onDuplicates?: () => void;
}) {
  const [gallery, setGallery] = useState<ReturnType<typeof coverSlides>>();
  const [actions, setActions] = useState<MenuAnchor>();
  const hasActions = !!(onOffline || onBoard);
  const preview = () => setGallery(coverSlides(covers ?? [a], a));
  return (
    <article
      data-article-id={a.id}
      data-unread-id={a.seen ? undefined : a.id}
      className={(featured ? "feature" : "story") + (a.seen ? " seen" : "")}
      onContextMenu={(event) => {
        // The gallery and action dialog are portals outside the article.
        if (!hasActions || !event.currentTarget.contains(event.target as Node))
          return;
        event.preventDefault();
        const { clientX: x, clientY: y } = event;
        const trigger =
          event.target instanceof HTMLElement
            ? event.target.closest("button")
            : null;
        setActions(!x && !y && trigger ? { x, y, trigger } : { x, y });
      }}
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
          {!!duplicates && duplicates > 1 && onDuplicates && (
            <Badge
              tone="accent"
              className="source-count"
              onClick={onDuplicates}
              aria-label={`View ${duplicates} sources`}
            >
              {duplicates} sources
            </Badge>
          )}
        </div>
        <h3>
          <button onClick={open}>{a.title}</button>
        </h3>
        {!featured && a.snippet && a.snippet !== a.title && <p>{a.snippet}</p>}
      </div>
      <div className="story-controls">
        {featured && a.image && (
          <IconButton label="View photo" onClick={preview}>
            <Expand />
          </IconButton>
        )}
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
        {hasActions && (
          <IconButton
            label="Article actions"
            onClick={(event) => {
              const trigger = event.currentTarget;
              const { right: x, bottom: y } = trigger.getBoundingClientRect();
              setActions(actions ? undefined : { x, y, trigger });
            }}
            aria-haspopup="menu"
            aria-expanded={!!actions}
          >
            {offline ? <CloudDownload /> : <Ellipsis />}
          </IconButton>
        )}
      </div>
      {gallery && (
        <Gallery
          {...gallery}
          close={() => setGallery(undefined)}
          onBoard={onBoard}
        />
      )}
      {actions && (
        <ArticleMenu anchor={actions} dismiss={setActions}>
          <Button
            variant="ghost"
            size="sm"
            role="menuitem"
            tabIndex={-1}
            onClick={() => {
              setActions(undefined);
              act(a.seen ? "unread" : "read");
            }}
          >
            {a.seen ? <CircleCheck /> : <Circle />}
            {a.seen ? "Mark unread" : "Mark read"}
          </Button>
          {onBoard && (
            <Button
              variant="ghost"
              size="sm"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setActions(undefined);
                onBoard(a);
              }}
            >
              <LayoutPanelTop /> Save article to board
            </Button>
          )}
          {onOffline && (
            <Button
              variant="ghost"
              size="sm"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setActions(undefined);
                onOffline(a, offline ? "remove" : "save");
              }}
            >
              {offline ? <CloudOff /> : <CloudDownload />}
              {offline ? "Remove offline copy" : "Save offline"}
            </Button>
          )}
          {a.image && (
            <Button
              variant="ghost"
              size="sm"
              role="menuitem"
              tabIndex={-1}
              onClick={() => {
                setActions(undefined);
                preview();
              }}
            >
              <Expand /> View photo
            </Button>
          )}
        </ArticleMenu>
      )}
    </article>
  );
}

function Save({
  article,
  act,
  inReader,
}: {
  article: Article;
  act: StoryProps["act"];
  inReader?: boolean;
}) {
  return (
    <IconButton
      label={article.saved ? "Remove bookmark" : "Read later"}
      aria-keyshortcuts={inReader ? "s" : undefined}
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
  ...content
}: Omit<StoryProps, "open"> &
  ReadingProgress & {
    onLoaded: (id: number) => void;
    close: () => void;
    prev?: () => void;
    next?: () => void;
  }) {
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  const [focus, setFocus] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const restore = useRef<(() => void) | undefined>(undefined);
  function toggleFocus() {
    const root = scroll.current;
    const prose = root?.querySelector<HTMLElement>(".prose");
    if (root && prose && root.scrollTop > 0) {
      // Focus mode changes the line length and hides the reader actions.
      // Keep the same paragraph or fraction of continuous text at the top.
      const positions = prosePositions(prose);
      const top = () => root.getBoundingClientRect().top;
      const position = positions.at(top() + 14);
      const before = positions.top(position);
      if (root.scrollHeight - root.clientHeight - root.scrollTop <= 2)
        restore.current = () => {
          root.scrollTop = root.scrollHeight;
        };
      else if (before !== undefined) {
        const offset = before - top();
        restore.current = () => {
          const after = positions.top(position);
          if (after !== undefined) root.scrollTop += after - top() - offset;
        };
      }
    }
    setFocus((on) => !on);
  }
  useLayoutEffect(() => {
    const root = scroll.current;
    if (!root) return;
    initialDialogFocus(root);
    restore.current?.();
    restore.current = undefined;
    // Switching stories replaces the focused text region. Leaving focus on
    // the body sends PageDown to the timeline underneath the modal.
    if (
      focus ||
      document.activeElement === document.body ||
      document.activeElement?.matches(".focus-reader")
    )
      root.focus({ preventScroll: true });
  }, [focus, a.id]);
  useEffect(() => {
    setCopied(false);
    setFailed(false);
  }, [a.id]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "f" ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (
        !(event.target instanceof HTMLElement) ||
        !event.target
          .closest("dialog")
          ?.matches(".reader:not([data-closing])") ||
        event.target.matches("input,textarea,[contenteditable]")
      )
        return;
      event.preventDefault();
      scroll.current
        ?.closest("dialog")
        ?.querySelector<HTMLButtonElement>(".focus-reader")
        ?.focus({ preventScroll: true });
      toggleFocus();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <Modal
      title="Reader"
      className={"reader" + (focus ? " reader-focus" : "")}
      onClose={close}
    >
      <Cluster className="reader-tools" tips>
        <IconButton
          label="Previous article"
          aria-keyshortcuts="k ArrowLeft"
          disabled={!prev}
          onClick={prev}
        >
          <ChevronLeft />
        </IconButton>
        <IconButton
          label="Next article"
          aria-keyshortcuts="j ArrowRight"
          disabled={!next}
          onClick={next}
        >
          <ChevronRight />
        </IconButton>
        <span />
        <IconButton
          label={focus ? "Exit focus mode (F)" : "Focus mode (F)"}
          className="focus-reader"
          aria-pressed={focus}
          onClick={toggleFocus}
        >
          <Focus />
        </IconButton>
        <Save article={a} act={act} inReader />
        <IconButton
          label={a.seen ? "Mark unread" : "Mark read"}
          aria-keyshortcuts="m"
          onClick={() => act(a.seen ? "unread" : "read")}
        >
          {a.seen ? <CircleCheck /> : <Circle />}
        </IconButton>
        {a.link && (
          <>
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
            <ButtonLink
              iconOnly
              variant="ghost"
              className="icon"
              aria-label="Open original"
              href={a.link}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLink />
            </ButtonLink>
          </>
        )}
      </Cluster>
      <div
        key={a.id}
        className="reading"
        ref={scroll}
        role="region"
        aria-label="Article text"
        tabIndex={0}
      >
        <div className="byline">
          <SourceIcon key={feed.id} feed={feed} />
          <span className="truncate">{sourceName(feed.title)}</span>
          <i />
          {new Date(a.published).toLocaleDateString("en", {
            dateStyle: "medium",
          })}
        </div>
        <Heading level={2} size="xl">
          {a.title}
        </Heading>
        {failed && a.link && (
          <Input
            fullWidth
            aria-label="Original link"
            readOnly
            value={a.link}
            onFocus={(e) => e.target.select()}
          />
        )}
        <ReaderBody article={a} {...content} />
        {a.link && (
          <ButtonLink
            className="button primary"
            href={a.link}
            target="_blank"
            rel="noreferrer"
          >
            Read original <ExternalLink />
          </ButtonLink>
        )}
      </div>
    </Modal>
  );
}
