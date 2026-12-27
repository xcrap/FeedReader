import { LayoutGrid, List, Rows3, Grid3x3 } from "lucide-react";
import {
  Button,
  ButtonGroup,
  Cluster,
  SettingsRow,
  Switch,
  Toggle,
} from "formafui/react";
import { initialDialogFocus, Modal } from "./common";
import {
  defaultAutoRead,
  hasAutoReadOverride,
  type Preferences,
} from "./timeline";

const choices = [
  ["list", "List", List],
  ["grid", "Grid", LayoutGrid],
  ["grid5", "5 column grid", Grid3x3],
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
    <ButtonGroup label="Article layout" className="layout" size="sm">
      {choices.map(([key, title, Icon]) => (
        <Toggle
          key={key}
          aria-label={title + " view"}
          tone="accent"
          size="sm"
          pressed={layout === key}
          onPressedChange={() => change(key)}
        >
          <Icon />
        </Toggle>
      ))}
    </ButtonGroup>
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
  change: (update: Partial<Preferences>, inheritAutoRead?: boolean) => void;
  close: () => void;
}) {
  return (
    <Modal title="Folder preferences" className="preferences" onClose={close}>
      <p tabIndex={-1} ref={initialDialogFocus}>
        These settings apply to <strong>{folder}</strong> and its feeds across
        your devices.
      </p>
      <Cluster className="preference" align="between" tips>
        Layout
        <Layout layout={prefs.layout} change={(layout) => change({ layout })} />
      </Cluster>
      {(
        [
          ["reverse", "Oldest first"],
          ["unread", "Unread only"],
          ["autoRead", "Mark as read on scroll"],
        ] as const
      ).map(([field, label]) => (
        <SettingsRow key={field} className="preference">
          <span>{label}</span>
          <Switch
            checked={prefs[field]}
            onChange={(event) =>
              change({ [field]: event.currentTarget.checked })
            }
          />
        </SettingsRow>
      ))}
      {hasAutoReadOverride(folder) && (
        <Button
          variant="ghost"
          size="sm"
          inset="start"
          onClick={() => change({ autoRead: defaultAutoRead() }, true)}
        >
          Use default ({defaultAutoRead() ? "on" : "off"})
        </Button>
      )}
      <div className="form-actions">
        <Button
          variant="secondary"
          onClick={() =>
            change(
              {
                layout: "list",
                reverse: false,
                unread: true,
                autoRead: defaultAutoRead(),
              },
              true,
            )
          }
        >
          Reset
        </Button>
        <Button onClick={close}>Done</Button>
      </div>
    </Modal>
  );
}
