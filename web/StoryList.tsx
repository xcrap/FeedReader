import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { Preferences } from "./timeline";

// Grid places every card in the shortest column while retaining document
// and keyboard order. A card's content determines how many rows it spans.
export function StoryList({
  layout,
  children,
}: {
  layout: Preferences["layout"];
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const collect = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    if (layout !== "masonry") return;
    const root = ref.current!;
    const size = (element: HTMLElement, height: number) => {
      const span = "span " + Math.ceil((height + 24) / 4);
      if (element.style.gridRowEnd !== span) element.style.gridRowEnd = span;
    };
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries)
        size(
          entry.target as HTMLElement,
          entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height,
        );
    });
    const observed = new Set<HTMLElement>();
    collect.current = () => {
      for (const card of observed) {
        if (card.parentNode === root) continue;
        observed.delete(card);
        observer.unobserve(card);
      }
      const cards = Array.from(root.children).filter(
        (card): card is HTMLElement =>
          card instanceof HTMLElement && !observed.has(card),
      );
      // Size new cards before timeline restoration measures their positions.
      // Keep existing spans intact during read and bookmark updates.
      const heights = cards.map((card) => card.getBoundingClientRect().height);
      cards.forEach((card, index) => {
        size(card, heights[index]!);
        observer.observe(card);
        observed.add(card);
      });
    };
    return () => {
      collect.current = undefined;
      observer.disconnect();
      observed.forEach((card) => card.style.removeProperty("grid-row-end"));
    };
  }, [layout]);
  useLayoutEffect(() => {
    collect.current?.();
  }, [layout, children]);
  return (
    <div ref={ref} className={"stories " + layout}>
      {children}
    </div>
  );
}
