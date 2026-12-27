import { Cluster } from "formafui/react";
import { memo, type ReactNode } from "react";
import type { Preferences } from "./timeline";

type StoryListProps = {
  layout: Preferences["layout"];
  children: ReactNode;
  behindReader?: boolean;
};

// Keep the inert list still while reading. Closing the reader always renders
// the latest rows and actions before the timeline measures its destination.
export const StoryList = memo(
  function StoryList({ layout, children }: StoryListProps) {
    const classes = layout === "grid5" ? "grid grid5" : layout;
    return (
      <Cluster tips className={"stories " + classes}>
        {children}
      </Cluster>
    );
  },
  (previous, next) =>
    !!previous.behindReader &&
    !!next.behindReader &&
    previous.layout === next.layout,
);
