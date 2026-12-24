import type { Library } from "./db";

const actions = [
  "open",
  "history",
  "read",
  "unread",
  "save",
  "unsave",
] as const;
export type Action = (typeof actions)[number];
export type Change = {
  ids: number[];
  action: Action;
  // Older tabs and downloads did not record the time or operation ID.
  updated?: number;
  operation?: string;
};
export type ArticleState = {
  id: number;
  seen: number;
  saved: number;
  opened: number;
};

export function validChange(
  change: Change | null | undefined,
): change is Change {
  return (
    !!change &&
    Array.isArray(change.ids) &&
    change.ids.length <= 50000 &&
    change.ids.every(Number.isSafeInteger) &&
    actions.includes(change.action) &&
    ((change.updated === undefined && change.operation === undefined) ||
      (Number.isSafeInteger(change.updated) &&
        change.updated! > 0 &&
        typeof change.operation === "string" &&
        /^[a-zA-Z0-9-]{1,64}$/.test(change.operation)))
  );
}

// A version sorts by the time of the user's action, then by a stable ID to
// break a tie across devices. A retry of the same version is always a no-op.
const version = (time: number, operation = "") =>
  String(time).padStart(16, "0") + operation;

export function articleChanges({ db }: Library) {
  // Retain a version even for "unsave" and "unread", where the article
  // column itself has to become zero. Removing an article drops its clocks.
  db.exec(`CREATE TABLE IF NOT EXISTS article_versions (
    id INTEGER PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
    seenVersion TEXT NOT NULL, savedVersion TEXT NOT NULL, openedVersion TEXT NOT NULL
  )`);
  type Row = ArticleState & {
    seenVersion: string | null;
    savedVersion: string | null;
    openedVersion: string | null;
  };
  const lookup = db.prepare<Row, [number]>(`
    SELECT id, seen, saved, opened, seenVersion, savedVersion, openedVersion
    FROM articles LEFT JOIN article_versions USING(id) WHERE id=?
  `);
  const write = db.prepare(
    "UPDATE articles SET seen=?,saved=?,opened=? WHERE id=?",
  );
  const saveVersions = db.prepare(`
    INSERT INTO article_versions VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET seenVersion=excluded.seenVersion,
      savedVersion=excluded.savedVersion, openedVersion=excluded.openedVersion
  `);
  return db.transaction(({ action, ids, updated, operation }: Change) => {
    const now = Date.now();
    const time = Math.min(now, updated ?? now);
    const stamp = version(updated ?? now, operation);
    const newer = (previous: string) => !operation || stamp > previous;
    const states: ArticleState[] = [];
    for (const id of ids) {
      const row = lookup.get(id);
      if (!row) continue;
      let { seen, saved, opened } = row;
      let seenVersion = row.seenVersion ?? version(opened),
        savedVersion = row.savedVersion ?? version(saved),
        openedVersion = row.openedVersion ?? version(opened);
      let changed = false;
      if (
        (action === "open" || action === "read" || action === "unread") &&
        newer(seenVersion)
      ) {
        seenVersion = stamp;
        seen = Number(action !== "unread");
        changed = true;
      }
      if ((action === "save" || action === "unsave") && newer(savedVersion)) {
        savedVersion = stamp;
        saved = action === "save" ? time : 0;
        changed = true;
      }
      if ((action === "open" || action === "history") && newer(openedVersion)) {
        openedVersion = stamp;
        opened = time;
        changed = true;
      }
      if (changed) {
        write.run(seen, saved, opened, id);
        saveVersions.run(id, seenVersion, savedVersion, openedVersion);
      }
      states.push({ id, seen, saved, opened });
    }
    return states;
  });
}
