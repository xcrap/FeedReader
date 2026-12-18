import { LayoutGrid, List, Rows3, PanelsTopLeft } from "lucide-react";
import { Modal, IconButton } from "./common";
import type { Preferences } from "./timeline";

const choices = [
  ["list", "List", List],
  ["grid", "Grid", LayoutGrid],
  ["masonry", "Masonry", PanelsTopLeft],
  ["compact", "Compact", Rows3],
] as const;
export function Layout({
  layout,
  change,
}: {
  layout: Preferences["layout"];
  change: (key: Preferences["layout"]) => void;
}) {
  return (
    <div className="layout">
      {choices.map(([key, title, Icon]) => (
        <IconButton
          key={key}
          label={title + " view"}
          aria-pressed={layout === key}
          onClick={() => change(key)}
        >
          <Icon />
        </IconButton>
      ))}
    </div>
  );
}

export function FolderPreferences({
  folder,
  prefs,
  change,
  close,
}: {
  folder: string;
  prefs: Preferences;
  change: (update: Partial<Preferences>) => void;
  close: () => void;
}) {
  return (
    <Modal title="Folder preferences" className="preferences" onClose={close}>
      <p>
        These settings apply to <strong>{folder}</strong> and its feeds across
        your devices.
      </p>
      <div className="preference">
        Layout
        <Layout layout={prefs.layout} change={(layout) => change({ layout })} />
      </div>
      {(
        [
          ["reverse", "Oldest first"],
          ["unread", "Unread only"],
          ["autoRead", "Mark as read on scroll"],
        ] as const
      ).map(([field, label]) => (
        <button
          key={field}
          className="unread preference"
          role="switch"
          aria-checked={prefs[field]}
          onClick={() => change({ [field]: !prefs[field] })}
        >
          {label}
          <span />
        </button>
      ))}
      <div className="form-actions">
        <button
          className="button"
          onClick={() =>
            change({
              layout: "list",
              reverse: false,
              unread: true,
              autoRead: true,
            })
          }
        >
          Reset
        </button>
        <button className="button primary" onClick={close}>
          Done
        </button>
      </div>
    </Modal>
  );
}
