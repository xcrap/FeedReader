import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { articleLimit, type Subscription, type FetchedFeed } from "./parse";
import type { Validators } from "./network";

export type Feed = Subscription & {
  id: number;
  checked: number;
  lastSuccess: number;
  addressVersion?: number;
  latestPublished?: number | null;
  paused?: number;
  error: string;
};
export type Article = {
  id: number;
  feedId: number;
  title: string;
  link: string;
  image: string;
  published: number;
  snippet: string;
  seen: number;
  saved: number;
  opened: number;
};
// Compare URLs without attribution parameters. Leave the publisher's link,
// query values and fragment intact for navigation.
function canonicalLink(value: string) {
  if (!/^https?:\/\//i.test(value)) return value;
  const url = URL.parse(value);
  if (!url) return value;
  const query = new URLSearchParams();
  for (const [key, val] of url.searchParams) {
    if (!/^(?:utm_.*|fbclid|gclid|msclkid|mc_cid|mc_eid)$/i.test(key))
      query.append(key, val);
  }
  url.search = query.toString();
  return url.href;
}

function migrate(db: Database) {
  db.transaction(() => {
    const column = db.query("SELECT 1 FROM pragma_table_info(?) WHERE name=?");
    db.exec(`
      -- Retire the date-only index before opening any schema cursors.
      DROP INDEX IF EXISTS latest;
      CREATE TABLE IF NOT EXISTS feeds(
        id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        site TEXT NOT NULL, folder TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
        lastSuccess INTEGER NOT NULL DEFAULT 0, paused INTEGER NOT NULL DEFAULT 0
      );
    `);
    if (!column.get("feeds", "lastSuccess")) {
      db.exec(`
        ALTER TABLE feeds ADD COLUMN lastSuccess INTEGER NOT NULL DEFAULT 0;
        UPDATE feeds SET lastSuccess=checked WHERE error='';
      `);
    }
    if (!column.get("feeds", "paused"))
      db.exec("ALTER TABLE feeds ADD COLUMN paused INTEGER NOT NULL DEFAULT 0");
    if (!column.get("feeds", "addressVersion"))
      db.exec(
        "ALTER TABLE feeds ADD COLUMN addressVersion INTEGER NOT NULL DEFAULT 0",
      );
    // NULL means this subscription has not been checked since migration.
    // A successful check with no entries is recorded as zero.
    if (!column.get("feeds", "latestPublished"))
      db.exec("ALTER TABLE feeds ADD COLUMN latestPublished INTEGER");

    // Keep publisher headers and redirect destinations out of the library API.
    db.exec(`
      CREATE TABLE IF NOT EXISTS feed_checks(
        feedId INTEGER PRIMARY KEY REFERENCES feeds(id) ON DELETE CASCADE,
        url TEXT NOT NULL, addressVersion INTEGER NOT NULL, endpoint TEXT NOT NULL,
        etag TEXT NOT NULL, modified TEXT NOT NULL,
        failures INTEGER NOT NULL, retryAt INTEGER NOT NULL
      );
    `);

    // SQLite cannot remove the old UNIQUE(feedId,link) constraint in place.
    // Keep every original row, including any preexisting tracking duplicates.
    const legacy =
      column.get("articles", "id") && !column.get("articles", "canonical");
    if (legacy) db.exec("ALTER TABLE articles RENAME TO previous_articles");
    db.exec(`
      CREATE TABLE IF NOT EXISTS articles(
        id INTEGER PRIMARY KEY AUTOINCREMENT, feedId INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
        title TEXT NOT NULL, link TEXT NOT NULL, published INTEGER NOT NULL, image TEXT NOT NULL, snippet TEXT NOT NULL, body TEXT NOT NULL,
        seen INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL DEFAULT 0,
        guid TEXT, guidHost TEXT NOT NULL DEFAULT '', canonical TEXT NOT NULL
      );
    `);
    if (legacy) {
      db.function("canonical_link", canonicalLink);
      db.exec(`
        INSERT INTO articles(id,feedId,title,link,published,image,snippet,body,seen,saved,opened,canonical)
        SELECT id,feedId,title,link,published,image,snippet,body,seen,saved,opened,canonical_link(link)
        FROM previous_articles;
        UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE(
          (SELECT seq FROM sqlite_sequence WHERE name='previous_articles'),0
        )) WHERE name='articles';
        DROP TABLE previous_articles;
      `);
    }
    db.exec(`
      CREATE INDEX IF NOT EXISTS by_publication ON articles(published DESC,id DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS by_guid ON articles(feedId,guidHost,guid) WHERE guid<>'';
      CREATE INDEX IF NOT EXISTS by_link ON articles(feedId,canonical);
    `);
    if (!column.get("articles", "sharedLink")) {
      db.exec(`
        ALTER TABLE articles ADD COLUMN sharedLink INTEGER NOT NULL DEFAULT 0;
        UPDATE articles SET sharedLink=1 WHERE (feedId,canonical) IN (
          SELECT feedId,canonical FROM articles WHERE canonical<>''
          GROUP BY feedId,canonical HAVING count(*)>1
        );
      `);
    }
  }).immediate();
}

export function openLibrary(filename = "data/library.sqlite") {
  mkdirSync("data", { recursive: true, mode: 0o700 });
  const db = new Database(filename, { create: true, strict: true });
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, identity TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS media(url TEXT PRIMARY KEY, bytes BLOB NOT NULL, type TEXT NOT NULL, created INTEGER NOT NULL);
  `);
  migrate(db);
  const feeds = () =>
    db
      .query<Feed, []>("SELECT * FROM feeds ORDER BY title COLLATE NOCASE")
      .all();
  const feed = (id: number) =>
    db.query<Feed, [number]>("SELECT * FROM feeds WHERE id=?").get(id);
  const existing = db.prepare("SELECT id FROM feeds WHERE url=? OR url=?");
  const insert = db.prepare(
    "INSERT OR IGNORE INTO feeds (title,url,site,folder) VALUES (?,?,?,?)",
  );
  const subscribe = db.transaction((entries: Subscription[]) => {
    const ids: number[] = [];
    for (const f of entries) {
      if (
        existing.get(
          f.url.replace(/^http:/, "https:"),
          f.url.replace(/^https:/, "http:"),
        )
      )
        continue;
      const row = insert.run(f.title, f.url, f.site, f.folder);
      if (row.changes) ids.push(Number(row.lastInsertRowid));
    }
    return ids;
  });
  type StoredStory = Pick<Article, "id" | "published">;
  const byGuid = db.query<StoredStory, [number, string, string]>(
    "SELECT id,published FROM articles WHERE feedId=? AND guidHost=? AND guid=? AND guid<>''",
  );
  // A known identifier wins, even when the permalink changes. A link can
  // match if either record lacks an ID, never if two known IDs disagree.
  // Require the title as well if a link is shared now, was shared in the
  // library, or the same local ID belongs to an earlier subscription.
  const byLink = db.query<
    StoredStory,
    [number, string, string, string, string, number, string]
  >(`
    SELECT id,published FROM articles WHERE feedId=?1 AND canonical=?2
      AND (?3='' OR COALESCE(guid,'')='' OR guid=?3)
      AND (title=?4 OR (?6=0 AND sharedLink=0 AND (guidHost='' OR guidHost=?7)))
    ORDER BY title=?4 DESC,link=?5 DESC,saved DESC,opened DESC,seen DESC,id LIMIT 1
  `);
  // Only legacy rows have NULL guid. Their fragments were discarded, so
  // require a matching title before restoring an anchor on the first sync.
  const byLegacyAnchor = db.query<StoredStory, [number, string, string]>(
    "SELECT id,published FROM articles WHERE feedId=? AND canonical=? AND guid IS NULL AND title=? LIMIT 1",
  );
  const put = db.prepare(`
    INSERT INTO articles(id,feedId,guid,guidHost,canonical,title,link,published,image,snippet,body)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      guid=COALESCE(NULLIF(excluded.guid,''),articles.guid,''),
      guidHost=CASE WHEN excluded.guid='' THEN articles.guidHost ELSE excluded.guidHost END,
      sharedLink=CASE WHEN excluded.canonical<>'' AND excluded.canonical<>articles.canonical
        THEN 0 ELSE articles.sharedLink END,
      canonical=COALESCE(NULLIF(excluded.canonical,''),articles.canonical),
      link=COALESCE(NULLIF(excluded.link,''),articles.link),title=excluded.title,
      snippet=COALESCE(NULLIF(excluded.snippet,''),articles.snippet),
      body=COALESCE(NULLIF(excluded.body,''),articles.body),
      image=CASE WHEN articles.image=? AND articles.body=? THEN ''
        ELSE COALESCE(NULLIF(excluded.image,''),articles.image) END
  `);
  function setCheck(
    source: Pick<Feed, "id" | "url" | "addressVersion">,
    validators?: Validators,
    failures = 0,
    retryAt = 0,
  ) {
    if (!validators && !retryAt) {
      db.query("DELETE FROM feed_checks WHERE feedId=?").run(source.id);
      return;
    }
    db.query(
      `INSERT OR REPLACE INTO feed_checks
       (feedId,url,addressVersion,endpoint,etag,modified,failures,retryAt)
       VALUES(?,?,?,?,?,?,?,?)`,
    ).run(
      source.id,
      source.url,
      source.addressVersion ?? 0,
      validators?.url ?? "",
      validators?.etag ?? "",
      validators?.modified ?? "",
      failures,
      retryAt,
    );
  }
  const saveFeed = db.transaction(
    (id: number, f: FetchedFeed, { refresh = false } = {}) => {
      const current = feed(id);
      if (!current) return;
      const now = Date.now();
      // Only a replacement starts a new namespace. Keep local IDs stable
      // through automatic redirects, and keep the original keys on upgrade.
      const version =
        (current.addressVersion ?? 0) +
        Number(!refresh && f.url !== current.url);
      const host = new URL(f.url).hostname;
      const scope = version ? host + "#" + version : host;
      let latestPublished = 0;
      // When several stories share a URL, only the matching title may
      // inherit a record without a GUID, regardless of the feed's order.
      const identities = new Map<string, Set<string>>();
      const items = f.items.map((a) => {
        const guid = canonicalLink(a.guid || "");
        const canonical = canonicalLink(a.link);
        if (canonical) {
          const keys = identities.get(canonical) ?? new Set<string>();
          keys.add(guid ? "guid:" + guid : "title:" + a.title);
          identities.set(canonical, keys);
        }
        return { a, guid, canonical };
      });
      for (const { a, guid, canonical } of items.reverse()) {
        // A replacement publisher may reuse a previous feed's local IDs.
        const guidHost =
          guid && !/^[a-z][a-z0-9+.-]*:/i.test(guid) ? scope : "";
        const shared = (identities.get(canonical)?.size ?? 0) > 1;
        const fragment = canonical.indexOf("#");
        const prior =
          (guid ? byGuid.get(id, guidHost, guid) : null) ??
          (canonical
            ? byLink.get(
                id,
                canonical,
                guid,
                a.title,
                a.link,
                Number(shared),
                scope,
              )
            : null) ??
          (fragment >= 0
            ? byLegacyAnchor.get(id, canonical.slice(0, fragment), a.title)
            : null);
        // Undated articles retain their original first-seen date on refresh.
        const published = a.published || prior?.published || now;
        latestPublished = Math.max(latestPublished, published);
        put.run(
          prior?.id ?? null,
          id,
          guid,
          guidHost,
          canonical,
          a.title,
          a.link,
          published,
          a.image,
          a.snippet,
          a.body,
          a.legacy?.firstImage ?? null,
          a.legacy?.body ?? null,
        );
      }
      db.query(
        "UPDATE feeds SET site=?,checked=?,lastSuccess=?,error='',url=?,addressVersion=?,latestPublished=? WHERE id=?",
      ).run(f.site, now, now, f.url, version, latestPublished, id);
      setCheck({ id, url: f.url, addressVersion: version }, f.validators);
      // Remember ambiguity on the surviving rows before the retention limit
      // removes a sibling. This also catches distinct IDs from separate checks.
      db.query(
        `UPDATE articles SET sharedLink=1 WHERE feedId=?1 AND sharedLink=0 AND canonical IN (
          SELECT canonical FROM articles WHERE feedId=?1 AND canonical<>''
          GROUP BY canonical HAVING count(*)>1
        )`,
      ).run(id);
      db.query(
        `DELETE FROM articles WHERE feedId=? AND saved=0 AND opened=0 AND id NOT IN
      (SELECT id FROM articles WHERE feedId=? ORDER BY published DESC,id DESC LIMIT ?)`,
      ).run(id, id, articleLimit);
    },
  );
  const articles = () =>
    db
      .query<Article, []>(
        "SELECT id,feedId,title,link,published,image,snippet,seen,saved,opened FROM articles ORDER BY published DESC,id DESC",
      )
      .all();
  return { db, feeds, feed, subscribe, saveFeed, setCheck, articles };
}
export type Library = ReturnType<typeof openLibrary>;
