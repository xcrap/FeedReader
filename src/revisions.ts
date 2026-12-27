import type { Library } from "./db";

export type Revisions = {
  library: number;
  feeds: number;
  collections: number;
  reading: number;
};

// Keep changes in the same transaction as the data, including writes by the
// command line importer. Rollbacks and changes to unrelated tables are free.
export function installRevisions({ db }: Library) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS feedreader_revisions(
      id INTEGER PRIMARY KEY CHECK(id=1), library INTEGER NOT NULL,
      feeds INTEGER NOT NULL, collections INTEGER NOT NULL, reading INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO feedreader_revisions VALUES(1,0,0,0,0);
  `);
  // Only schema constants below supply SQL identifiers. A feed refresh may
  // rewrite a whole batch of entries without changing a single visible field.
  function watch(
    table: string,
    fields: Partial<Record<keyof Revisions, string>>,
  ) {
    const bump = (key: string) => `${key}=${key}+1`;
    for (const event of ["INSERT", "DELETE"])
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS revision_${table}_${event} AFTER ${event} ON ${table} BEGIN
          UPDATE feedreader_revisions SET ${Object.keys(fields).map(bump).join(",")};
        END;
      `);
    for (const [key, columns] of Object.entries(fields)) {
      const changed = columns
        .split(",")
        .map((name) => `old.${name} IS NOT new.${name}`);
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS revision_${table}_${key} AFTER UPDATE OF ${columns} ON ${table}
        WHEN ${changed.join(" OR ")} BEGIN
          UPDATE feedreader_revisions SET ${bump(key)};
        END;
      `);
    }
  }
  watch("articles", {
    library: "id,feedId,title,link,published,snippet,image,seen,saved,opened",
    collections: "id,feedId,title,link,published,snippet,body,canonical",
  });
  watch("feeds", {
    feeds:
      "id,title,url,site,folder,paused,checked,lastSuccess,error,addressVersion,latestPublished",
    collections: "id,folder,paused",
  });
  watch("feedreader_rules", { collections: "id,name,kind,enabled,filter" });
  // Some import and search fixtures operate without the reading tables.
  const table = db.query(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
  );
  if (table.get("full_stories"))
    watch("full_stories", { collections: "id,link,body" });
  if (table.get("reader_state"))
    watch("reader_state", { reading: "key,value,updated" });
  if (table.get("progress"))
    watch("progress", { reading: "id,paragraph,full,updated" });
}

export function revisions({ db }: Library): Revisions {
  return db
    .query<Revisions, []>(
      "SELECT library,feeds,collections,reading FROM feedreader_revisions WHERE id=1",
    )
    .get()!;
}
