import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import type { Subscription, parseFeed } from "./parse";

export type Feed = Subscription & {
  id: number;
  checked: number;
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
export function openLibrary(filename = "data/library.sqlite") {
  mkdirSync("data", { recursive: true, mode: 0o700 });
  const db = new Database(filename, { create: true, strict: true });
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS feeds(
      id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
      site TEXT NOT NULL, folder TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS articles(
      id INTEGER PRIMARY KEY AUTOINCREMENT, feedId INTEGER NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
      title TEXT NOT NULL, link TEXT NOT NULL, published INTEGER NOT NULL, image TEXT NOT NULL, snippet TEXT NOT NULL, body TEXT NOT NULL,
      seen INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL DEFAULT 0, UNIQUE(feedId,link)
    );
    CREATE INDEX IF NOT EXISTS latest ON articles(published DESC);
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, identity TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS media(url TEXT PRIMARY KEY, bytes BLOB NOT NULL, type TEXT NOT NULL, created INTEGER NOT NULL);
  `);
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
  const put =
    db.prepare(`INSERT INTO articles(feedId,title,link,published,image,snippet,body) VALUES(?,?,?,?,?,?,?)
    ON CONFLICT(feedId,link) DO UPDATE SET title=excluded.title, snippet=COALESCE(NULLIF(excluded.snippet,''),articles.snippet), body=excluded.body,
    image=COALESCE(NULLIF(excluded.image,''),articles.image)`);
  const saveFeed = db.transaction(
    (id: number, f: ReturnType<typeof parseFeed>) => {
      if (!feed(id)) return;
      db.query(
        "UPDATE feeds SET site=?,checked=?,error='',url=? WHERE id=?",
      ).run(f.site, Date.now(), f.url, id);
      for (const a of f.items.toReversed()) {
        put.run(
          id,
          a.title,
          a.link,
          a.published || Date.now(),
          a.image,
          a.snippet,
          a.body,
        );
      }
      db.query(
        `DELETE FROM articles WHERE feedId=? AND saved=0 AND opened=0 AND id NOT IN
      (SELECT id FROM articles WHERE feedId=? ORDER BY published DESC LIMIT 300)`,
      ).run(id, id);
    },
  );
  const articles = () =>
    db
      .query<Article, []>(
        "SELECT id,feedId,title,link,published,image,snippet,seen,saved,opened FROM articles ORDER BY published DESC,id DESC",
      )
      .all();
  return { db, feeds, feed, subscribe, saveFeed, articles };
}
export type Library = ReturnType<typeof openLibrary>;
