import type { ReactNode } from "react";
import type { Preferences } from "./timeline";

export function StoryList({
  layout,
  children,
}: {
  layout: Preferences["layout"];
  children: ReactNode;
}) {
  const classes = layout === "grid5" ? "grid grid5" : layout;
  return <div className={"stories " + classes}>{children}</div>;
}
