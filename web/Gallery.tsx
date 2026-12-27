import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, Callout, Cluster, Dialog } from "formafui/react";
import { ChevronLeft, ChevronRight, LayoutPanelTop, X } from "lucide-react";
import { IconButton, initialDialogFocus, type Article } from "./common";
import { imageUrl } from "./images";

export type BoardAction = (
  article: Article,
  src?: string,
  quote?: string,
) => void;
export type Slide = { article: Article; src: string; caption: string };
export function coverSlides(covers: Article[], current: Article) {
  const photos = covers.filter((item) => item.image);
  if (!photos.some((item) => item.id === current.id)) photos.unshift(current);
  return {
    items: photos.map((article) => ({
      article,
      src: imageUrl(article, "full"),
      caption: article.title,
    })),
    start: photos.findIndex((item) => item.id === current.id),
  };
}
export function swipeDirection(dx: number, dy: number) {
  return Math.abs(dx) >= 48 && Math.abs(dx) > 1.5 * Math.abs(dy)
    ? dx < 0
      ? 1
      : -1
    : 0;
}
export function Gallery({
  items,
  start,
  close,
  onBoard,
}: {
  items: Slide[];
  start: number;
  close: () => void;
  onBoard?: BoardAction;
}) {
  const touch = useRef<React.Touch | null>(null);
  const [index, setIndex] = useState(start);
  const [failed, setFailed] = useState("");
  const slide = items[index]!;
  function move(delta: number) {
    setIndex((n) => Math.min(items.length - 1, Math.max(0, n + delta)));
  }
  return createPortal(
    <Dialog
      open
      title="Photo gallery"
      parts={{ title: { hidden: true } }}
      layout="full"
      dismissButton={false}
      className="photo-gallery"
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onCancel={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.altKey || event.metaKey || event.ctrlKey) return;
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
          event.preventDefault();
          move(event.key === "ArrowRight" ? 1 : -1);
        }
      }}
    >
      <Cluster className="gallery-top" tips>
        <span aria-live="polite">
          {index + 1} of {items.length}
        </span>
        {onBoard && failed !== slide.src && (
          <IconButton
            label="Save photo to board"
            onClick={() => {
              close();
              onBoard(slide.article, slide.src);
            }}
          >
            <LayoutPanelTop />
          </IconButton>
        )}
        <IconButton
          label="Close gallery"
          aria-keyshortcuts="Escape"
          onClick={close}
        >
          <X />
        </IconButton>
      </Cluster>
      <div
        className="gallery-photo"
        tabIndex={-1}
        ref={initialDialogFocus}
        onTouchStart={(event) => {
          touch.current = event.touches.length === 1 ? event.touches[0]! : null;
        }}
        onTouchCancel={() => {
          touch.current = null;
        }}
        onTouchEnd={(event) => {
          const begin = touch.current,
            end = event.changedTouches[0];
          touch.current = null;
          if (!begin || !end || event.touches.length) return;
          const direction = swipeDirection(
            end.clientX - begin.clientX,
            end.clientY - begin.clientY,
          );
          if (direction) move(direction);
        }}
      >
        {failed === slide.src ? (
          <Callout
            role="status"
            actions={
              <Button variant="secondary" onClick={() => setFailed("")}>
                Retry
              </Button>
            }
          >
            Photo unavailable
          </Callout>
        ) : (
          <img
            key={slide.src}
            src={slide.src}
            alt={slide.caption}
            draggable={false}
            onError={() => setFailed(slide.src)}
          />
        )}
      </div>
      <Cluster className="gallery-footer" align="between" tips>
        <IconButton
          label="Previous photo"
          aria-keyshortcuts="ArrowLeft"
          disabled={index === 0}
          onClick={() => move(-1)}
        >
          <ChevronLeft />
        </IconButton>
        <p aria-live="polite">{slide.caption}</p>
        <IconButton
          label="Next photo"
          aria-keyshortcuts="ArrowRight"
          disabled={index === items.length - 1}
          onClick={() => move(1)}
        >
          <ChevronRight />
        </IconButton>
      </Cluster>
    </Dialog>,
    document.body,
  );
}
