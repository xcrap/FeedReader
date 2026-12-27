import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Card } from "formafui/react";

export type MenuAnchor = {
  x: number;
  y: number;
  trigger?: HTMLElement;
};

export function menuPosition(
  { x, y }: MenuAnchor,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
  button?: Pick<DOMRect, "top" | "bottom" | "right">,
) {
  const edge = 8,
    gap = 4;
  const maxX = viewportWidth - width - edge;
  const maxY = viewportHeight - height - edge;
  const left = button
    ? button.right - width
    : x + gap <= maxX
      ? x + gap
      : x - width - gap;
  const below = (button?.bottom ?? y) + gap;
  const top = below <= maxY ? below : (button?.top ?? y) - height - gap;
  return {
    left: Math.max(edge, Math.min(left, maxX)),
    top: Math.max(edge, Math.min(top, maxY)),
  };
}

export function ArticleMenu({
  anchor,
  dismiss,
  children,
}: {
  anchor: MenuAnchor;
  dismiss: (value: undefined) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = ref.current!;
    const place = () => {
      const { left, top } = menuPosition(
        anchor,
        menu.offsetWidth,
        menu.offsetHeight,
        document.documentElement.clientWidth,
        window.innerHeight,
        anchor.trigger?.getBoundingClientRect(),
      );
      menu.style.left = left + "px";
      menu.style.top = top + "px";
      menu.style.transformOrigin =
        anchor.x - left + "px " + (anchor.y - top) + "px";
    };
    place();
    menu.querySelector("button")?.focus({ preventScroll: true });
    const resize = new ResizeObserver(place);
    resize.observe(menu);
    const close = () => dismiss(undefined);
    const openedAt = anchor.trigger?.getBoundingClientRect();
    const outside = (e: Event) => {
      // Focusing a distant row can queue a scroll event before Enter opens
      // its menu. Only dismiss if the trigger actually moved afterward.
      if (e.type === "scroll" && openedAt) {
        const bounds = anchor.trigger?.getBoundingClientRect();
        if (bounds?.top === openedAt.top && bounds.right === openedAt.right)
          return;
      }
      const node = e.target as Node;
      if (
        !menu.contains(node) &&
        !(e.type === "pointerdown" && anchor.trigger?.contains(node))
      )
        close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", place);
    window.addEventListener("blur", close);
    return () => {
      resize.disconnect();
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("blur", close);
    };
  }, [anchor, dismiss]);
  return createPortal(
    <Card
      ref={ref}
      className="story-actions"
      role="menu"
      aria-label="Article actions"
      onContextMenu={(e) => e.preventDefault()}
      onClickCapture={(event) => {
        if (
          !(event.target instanceof Element) ||
          !event.target.closest("button")
        )
          return;
        // Put focus back before a command removes the menu or opens a modal.
        // Mark read can also remove the entire row from an unread list.
        const trigger = anchor.trigger;
        if (!trigger) return;
        const row = trigger.closest("article");
        const next = row?.nextElementSibling ?? row?.previousElementSibling;
        const page = trigger.closest("main");
        trigger.focus({ preventScroll: true });
        requestAnimationFrame(() => {
          if (trigger.isConnected || document.activeElement !== document.body)
            return;
          const headline = next?.isConnected
            ? next.querySelector<HTMLButtonElement>("h3 button")
            : null;
          (headline ?? page)?.focus({ preventScroll: true });
        });
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "Tab") {
          if (e.key === "Escape") e.preventDefault();
          anchor.trigger?.focus({ preventScroll: true });
          dismiss(undefined);
          return;
        }
        const items = Array.from(e.currentTarget.querySelectorAll("button"));
        const index = items.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const next =
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : e.key === "ArrowDown"
                ? (index + 1) % items.length
                : e.key === "ArrowUp"
                  ? (index + items.length - 1) % items.length
                  : -1;
        if (next >= 0) {
          e.preventDefault();
          items[next]?.focus({ preventScroll: true });
        }
      }}
    >
      {children}
    </Card>,
    document.body,
  );
}
