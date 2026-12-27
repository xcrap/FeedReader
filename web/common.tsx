import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
} from "react";
import { Button, Dialog, Progress } from "formafui/react";
import { X } from "lucide-react";
import type { Article as Stored, Feed } from "../src/db";
import { imageUrl } from "./images";
import { syncClock } from "./writes";
export type { Feed };
export type Article = Omit<Stored, "image"> & {
  image: boolean;
  imageVersion?: string;
};
export type Library = { articles: Article[]; feeds: Feed[]; busy: boolean };
export type { Action } from "../src/articleChanges";
export async function api<T = any>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  const start = Date.now();
  const r = await fetch("/api/" + path, {
    method,
    keepalive:
      path === "articles" && method === "PATCH" && payload?.length < 32000,
    headers: {
      "Content-Type":
        typeof body === "string" ? "text/xml" : "application/json",
    },
    body: payload,
  });
  const received = Date.now();
  if (r.status === 401) location.reload();
  const data = await r.json().catch(() => ({ error: "Please try again." }));
  if (!r.ok) {
    const error = new Error(data.error || "Unable to complete request");
    if (
      path === "articles" &&
      r.status === 400 &&
      Number.isSafeInteger(data.serverTime)
    )
      Object.assign(error, { serverTime: data.serverTime });
    throw error;
  }
  if (
    (path === "library" || path.startsWith("status?")) &&
    !data?.offline &&
    received - start < 10000
  )
    syncClock(data?.serverTime, (start + received) / 2);
  return data;
}
export function Brand() {
  return (
    <span className="brand">
      <svg viewBox="0 0 36 36" aria-hidden="true">
        <g transform="skewX(-11)" fill="currentColor">
          <path d="M8 5a2 2 0 0 1 2-2h24v3a5 5 0 0 1-5 5H8Z" />
          <path d="M8 14h21v3a5 5 0 0 1-5 5H8Z" opacity=".85" />
          <path d="M8 25h10v2a6 6 0 0 1-6 6H8Z" opacity=".65" />
        </g>
      </svg>
      FeedReader
    </span>
  );
}
export function IconButton({
  label,
  children,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <Button
      variant="ghost"
      iconOnly
      aria-label={label}
      className={"icon " + className}
      {...props}
    >
      {children}
    </Button>
  );
}
// Keep the native dialog in the top layer until both it and its backdrop
// have finished fading, including when a form or navigation action closes it.
const FinishExit = createContext<(() => void) | null>(null);
export function DialogPresence({
  children,
  afterExit,
}: {
  children: ReactNode;
  afterExit?: () => void;
}) {
  const [last, setLast] = useState(children);
  if (children && children !== last) setLast(children);
  const release = useCallback(() => setLast(null), []);
  const present = !!(children || last);
  const wasPresent = useRef(present);
  useLayoutEffect(() => {
    // Outside elements are inert until the native dialog leaves the DOM.
    if (wasPresent.current && !present) afterExit?.();
    wasPresent.current = present;
  }, [present, afterExit]);
  return (
    <FinishExit.Provider value={children ? null : release}>
      {children || last}
    </FinishExit.Provider>
  );
}
export function useDialogClosing() {
  return !!useContext(FinishExit);
}

// Set the native autofocus attribute before showModal runs. Focusing a
// toolbar button on entry would make Escape dismiss its hint first.
export function initialDialogFocus(node: HTMLElement | null) {
  if (node) node.autofocus = true;
}

export function Modal({
  title,
  children,
  onClose,
  sheet = false,
  className = "",
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  sheet?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const finish = useContext(FinishExit);
  useLayoutEffect(() => {
    if (!finish) return;
    const dialog = ref.current!;
    let active = true;
    const transitions = dialog
      .getAnimations()
      .map((animation) => animation.finished);
    // A rapid reversal can cancel an entry transition. Wait only for our
    // own surface, never for a spinner or for content loading inside it.
    void Promise.allSettled(transitions).then(() => {
      if (active) finish();
    });
    return () => {
      active = false;
    };
  }, [finish]);
  return (
    <Dialog
      ref={ref}
      title={title}
      open
      onOpenChange={(open) => {
        if (!open && !finish) onClose();
      }}
      layout={sheet ? "sheet" : "center"}
      side="start"
      dismissButton={!sheet}
      closeLabel="Close"
      parts={{
        title: { className: "modal-bar" },
        dismiss: { children: <X /> },
      }}
      data-closing={finish ? "" : undefined}
      className={className}
    >
      <div className="dialog-content" inert={!!finish}>
        {children}
      </div>
    </Dialog>
  );
}
export function Spinner() {
  return <Progress layout="ring" size="sm" aria-label="Loading" />;
}
export function time(ms: number) {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return minutes + "m ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  if (minutes < 10080) return Math.floor(minutes / 1440) + "d ago";
  return new Date(ms).toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    year:
      new Date(ms).getFullYear() !== new Date().getFullYear()
        ? "numeric"
        : undefined,
  });
}
export function SourceIcon({ feed }: { feed: Feed }) {
  const [failed, setFailed] = useState<number>();
  return (
    <span
      className="source-icon"
      style={{ "--hue": (feed.id * 67) % 360 } as React.CSSProperties}
    >
      {failed === feed.id ? (
        feed.title[0]
      ) : (
        <img
          src={"/api/icons/" + feed.id}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(feed.id)}
        />
      )}
    </span>
  );
}
export function Picture({
  article,
  feed,
  priority,
}: {
  article: Article;
  feed: Feed;
  priority: "high" | "auto" | "low";
}) {
  const src = imageUrl(article, "card");
  const [failed, setFailed] = useState<string>();
  return (
    <div
      className="picture"
      style={{ "--hue": (feed.id * 61) % 360 } as React.CSSProperties}
    >
      {article.image && failed !== src ? (
        <img
          src={src}
          alt=""
          loading={priority === "low" ? "lazy" : "eager"}
          decoding="async"
          fetchPriority={priority}
          onError={() => setFailed(src)}
        />
      ) : (
        <span>{feed.title.slice(0, 1)}</span>
      )}
    </div>
  );
}
export function sourceName(name: string) {
  return name.split(/\s(?:\||::|—)\s/)[0];
}
