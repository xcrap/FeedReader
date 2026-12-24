import {
  useState,
  useRef,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
} from "react";
import {
  CloudDownload,
  CloudOff,
  FileText,
  LayoutPanelTop,
  Quote,
} from "lucide-react";
import { api, Spinner, useDialogClosing, type Article } from "./common";
import { Gallery, type BoardAction, type Slide } from "./Gallery";
import { imageUrl } from "./images";
import { downloadBody } from "./offline";
import { failPhoto, preparePhoto, showPhoto } from "./photos";

type ArticleBody = {
  body: string;
  embeddedCover: boolean;
  // Null when the cover is known to be unavailable.
  cover?: { width: number; height: number } | null;
  offlineFull?: boolean;
};
export type ReadingProgress = {
  initialParagraph?: number;
  initialFull?: boolean;
  onProgress?: (id: number, paragraph: number, full?: boolean) => void;
};

type Block = { getBoundingClientRect(): { top: number; bottom: number } };

// A long headline or portrait cover can fill more than a screen. Until
// the reader actually reaches the prose, reopening should show the cover.
export function paragraphAt(blocks: readonly Block[], edge: number) {
  for (let i = 0; i < blocks.length; i++) {
    const { top, bottom } = blocks[i].getBoundingClientRect();
    if (bottom > edge) return i === 0 && top > edge ? 0 : i + 1;
  }
  return 0;
}

// A plain text feed has no paragraph elements. The sanitizer accepts at most
// 180,000 characters, so even repeated <p> tags yield at most 60,000 blocks.
// Higher positions can encode a fraction of the prose without mistaking an
// old paragraph number for that fraction if a publisher changes format.
export function prosePositions(prose: Block & { children: ArrayLike<Block> }) {
  const blocks = Array.from(prose.children);
  const firstText = 60001;
  const steps = 100000 - firstText + 1;
  return {
    at(edge: number) {
      if (blocks.length) return paragraphAt(blocks, edge);
      const { top, bottom } = prose.getBoundingClientRect();
      if (edge < top || edge >= bottom) return 0;
      return firstText + Math.floor(((edge - top) / (bottom - top)) * steps);
    },
    top(position: number) {
      if (blocks.length)
        return blocks[position - 1]?.getBoundingClientRect().top;
      if (position < firstText || position > 100000) return;
      const { top, bottom } = prose.getBoundingClientRect();
      return top + ((position - firstText) / steps) * (bottom - top);
    },
  };
}

type ReaderProps = ReadingProgress & {
  article: Article;
  onLoaded: (id: number) => void;
  onBoard?: BoardAction;
  offline?: boolean;
  disconnected?: boolean;
  onOffline?: (article: Article, full?: boolean) => void;
};

export function ReaderBody({
  article: a,
  onLoaded,
  initialParagraph,
  initialFull,
  onProgress,
  onBoard,
  offline,
  disconnected,
  onOffline,
}: ReaderProps) {
  // Keep the text being read stable if a connection changes mid-story.
  const [local, setLocal] = useState(!!disconnected);
  const [summary, setSummary] = useState<ArticleBody | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [complete, setComplete] = useState<ArticleBody>();
  const [wantFull, setWantFull] = useState(!!initialFull && !!a.link);
  const full = local
    ? !!(summary && summary !== "error" && summary.offlineFull)
    : wantFull && !!complete;
  const loading = !local && wantFull && !complete;
  const [failed, setFailed] = useState(false);
  const [quote, setQuote] = useState("");
  const [gallery, setGallery] = useState<{ items: Slide[]; start: number }>();
  const closing = useDialogClosing();
  const reportLoaded = useEffectEvent((id: number) => {
    if (!closing) onLoaded(id);
  });
  const result = full && !local ? complete : summary;
  const html = result && result !== "error" ? result.body : "";
  const markup = useMemo(() => ({ __html: html }), [html]);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    const request = local
      ? downloadBody(a.id)
      : api<ArticleBody>("articles/" + a.id);
    request.then(
      (response) => {
        if (!active) return;
        if (typeof response?.body !== "string") {
          setSummary("error");
          return;
        }
        setSummary(response);
        reportLoaded(a.id);
      },
      () => {
        if (active) setSummary("error");
      },
    );
    return () => {
      active = false;
    };
  }, [a.id, attempt, local]);

  useEffect(() => {
    if (!loading || !summary || summary === "error" || closing) return;
    let active = true;
    setFailed(false);
    api<ArticleBody>("articles/" + a.id + "/full")
      .then((response) => {
        if (typeof response?.body !== "string" || !response.body.trim())
          throw new Error();
        if (active) setComplete(response);
      })
      .catch(() => {
        if (active) {
          setFailed(true);
          setWantFull(false);
        }
      });
    return () => {
      active = false;
    };
  }, [a.id, loading, summary, closing]);

  const progress = useEffectEvent((paragraph: number, isFull: boolean) =>
    onProgress?.(a.id, paragraph, isFull),
  );
  const positions = useRef({
    feed: initialFull ? 0 : (initialParagraph ?? 0),
    full: initialFull ? (initialParagraph ?? 0) : 0,
  });
  const previous = useRef(!!initialFull);
  useLayoutEffect(() => {
    const node = content.current;
    const scroller = node?.closest<HTMLElement>(".reading");
    if (!node || !scroller) return;
    const photos = Array.from(node.querySelectorAll<HTMLImageElement>("img"));
    photos.forEach((photo, i) => {
      preparePhoto(photo);
      if (photo.dataset.photo === "failed") return;
      photo.tabIndex = 0;
      photo.setAttribute("role", "button");
      photo.setAttribute(
        "aria-label",
        "View photo " + (i + 1) + (photo.alt ? ", " + photo.alt : ""),
      );
    });
    const anchors = prosePositions(node.querySelector(".prose")!);
    const mode = full ? "full" : "feed";
    let last = positions.current[mode];
    if (previous.current !== full && !loading && !failed && !local) {
      previous.current = full;
      progress(last, full);
    }
    let restoring = !!last && anchors.top(last) !== undefined;
    if (!restoring) scroller.scrollTop = 0;
    const restore = () => {
      if (!restoring) return;
      const top = anchors.top(last);
      if (top !== undefined)
        scroller.scrollTop += top - scroller.getBoundingClientRect().top - 14;
    };
    restore();
    const observer = new ResizeObserver(restore);
    if (restoring) observer.observe(node);
    const begin = () => {
      restoring = false;
      observer.disconnect();
    };
    const inputs = ["wheel", "pointerdown", "touchstart", "keydown"];
    for (const input of inputs)
      scroller.addEventListener(input, begin, { passive: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    function save() {
      if (!scroller || restoring) return;
      const edge = scroller.getBoundingClientRect().top;
      const end =
        scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2;
      const value = end || scroller.scrollTop < 20 ? 0 : anchors.at(edge + 14);
      if (last !== value) {
        positions.current[mode] = last = value;
        progress(value, full);
      }
    }
    const flush = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      save();
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(flush, 450);
    };
    scroller.addEventListener("scroll", schedule);
    window.addEventListener("pagehide", flush);
    return () => {
      observer.disconnect();
      flush();
      window.removeEventListener("pagehide", flush);
      scroller.removeEventListener("scroll", schedule);
      for (const input of inputs) scroller.removeEventListener(input, begin);
    };
  }, [result, full]);

  useEffect(() => {
    if (!onBoard) return;
    const selection = () => {
      const value = document.getSelection();
      if (
        value &&
        content.current?.contains(value.anchorNode) &&
        content.current.contains(value.focusNode)
      )
        setQuote(value.toString().trim().slice(0, 1800));
      else setQuote("");
    };
    document.addEventListener("selectionchange", selection);
    return () => document.removeEventListener("selectionchange", selection);
  }, [!!onBoard]);

  function viewPhoto(image: HTMLImageElement) {
    const photos = Array.from(
      content.current!.querySelectorAll<HTMLImageElement>(
        "img:not([hidden],[data-photo=failed])",
      ),
    );
    const start = photos.indexOf(image);
    if (start < 0) return;
    setGallery({
      start,
      items: photos.map((photo) => ({
        article: a,
        src: photo.getAttribute("src")!,
        caption:
          photo
            .closest("figure")
            ?.querySelector("figcaption")
            ?.textContent?.trim() ||
          photo.alt ||
          a.title,
      })),
    });
  }
  if (result === "error")
    return (
      <div className="reader-error" role="alert">
        <p>Couldn’t load this article.</p>
        <button
          className="button"
          onClick={() => {
            setSummary(null);
            setLocal(!!disconnected);
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  if (!result)
    return (
      <div className="reader-loading">
        <Spinner />
      </div>
    );
  const { cover } = result;
  return (
    <>
      <div className="reader-actions">
        {a.link && !local && !disconnected && (
          <button
            className="button"
            aria-pressed={full}
            disabled={loading}
            onClick={() => setWantFull(!full)}
          >
            {loading ? <Spinner /> : <FileText />}
            {full
              ? "Show feed version"
              : failed
                ? "Retry full article"
                : "Full article"}
          </button>
        )}
        {onBoard && (
          <button className="button" onClick={() => onBoard(a)}>
            <LayoutPanelTop /> Save to board
          </button>
        )}
        {onOffline && (
          <button
            className="button"
            aria-pressed={offline}
            disabled={loading && !offline}
            onClick={() => onOffline(a, full)}
          >
            {offline ? <CloudOff /> : <CloudDownload />}
            {offline ? "Remove offline copy" : "Save offline"}
          </button>
        )}
      </div>
      {failed && (
        <p className="reader-error" role="status">
          Full text unavailable. Showing the feed version.
        </p>
      )}
      <div
        ref={content}
        onLoadCapture={({ target }) => {
          if (target instanceof HTMLImageElement)
            void showPhoto(target, target.closest(".reading")!);
        }}
        onErrorCapture={({ target }) => {
          if (target instanceof HTMLImageElement)
            failPhoto(target, target.closest(".reading")!);
        }}
        onClick={(event) => {
          if (
            event.target instanceof HTMLImageElement &&
            !event.ctrlKey &&
            !event.metaKey
          ) {
            event.preventDefault();
            viewPhoto(event.target);
          }
        }}
        onKeyDown={(event) => {
          if (
            event.target instanceof HTMLImageElement &&
            (event.key === "Enter" || event.key === " ")
          ) {
            event.preventDefault();
            viewPhoto(event.target);
          }
        }}
      >
        {a.image && !result.embeddedCover && cover !== null && (
          <div
            className="reader-cover"
            style={
              cover && {
                width: cover.width,
                aspectRatio: `${cover.width}/${cover.height}`,
                // The card is a centered crop, so it lines up with the photo.
                backgroundImage: `url("${imageUrl(a, "card")}")`,
              }
            }
          >
            <img
              src={imageUrl(a, "full")}
              fetchPriority="high"
              decoding="async"
              alt=""
            />
          </div>
        )}
        {html && html.trim() !== "Comments" ? (
          <div className="prose" dangerouslySetInnerHTML={markup} />
        ) : (
          <p className="prose">{a.snippet}</p>
        )}
      </div>
      {onBoard && quote && (
        <button
          className="button save-quote"
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onBoard(a, undefined, quote)}
        >
          <Quote /> Save quote to board
        </button>
      )}
      {gallery && (
        <Gallery
          {...gallery}
          close={() => setGallery(undefined)}
          onBoard={onBoard}
        />
      )}
    </>
  );
}
