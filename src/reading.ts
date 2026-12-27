import { Hono } from "hono";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import type { Library } from "./db";
import type { mediaStore } from "./media";
import { download } from "./network";
import { articleHtml } from "./parse";

const text = (value: unknown, max: number) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const legalKey = (key: string) =>
  /^(view|autoRead|folder:.{1,80}|position:\[.{1,450}\])$/.test(key);

function setting(data: { key?: unknown; value?: unknown } | null) {
  const key = text(data?.key, 512);
  const value = JSON.stringify(data?.value);
  if (!legalKey(key) || !value || value.length > 2400) return;
  if (key === "autoRead") {
    if (typeof data?.value !== "boolean") return;
  } else if (key === "view") {
    if (typeof data?.value !== "string") return;
  } else if (
    !data?.value ||
    Array.isArray(data.value) ||
    typeof data.value !== "object"
  )
    return;
  return { key, value };
}

export function extractArticle(html: string, base: string) {
  const { document } = parseHTML(html);
  document
    .querySelectorAll("script,iframe,form,noscript,style,svg,video,audio,base")
    .forEach((el) => el.remove());
  const article = new Readability(document as unknown as Document, {
    maxElemsToParse: 24000,
    charThreshold: 180,
    disableJSONLD: true,
  }).parse();
  if (!article?.content || (article.textContent?.trim().length ?? 0) < 120)
    return "";
  return articleHtml(article.content, base).body;
}
export function readingRoutes(
  lib: Library,
  media: ReturnType<typeof mediaStore>,
  fetchPage = download,
) {
  const app = new Hono();
  const { db } = lib;
  db.exec(`
    CREATE TABLE IF NOT EXISTS full_stories (
      id INTEGER PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
      link TEXT NOT NULL, body TEXT NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reader_state (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS progress (
      id INTEGER PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
      paragraph INTEGER NOT NULL, full INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE NOT NULL COLLATE NOCASE
    );
    CREATE TABLE IF NOT EXISTS clips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      article INTEGER REFERENCES articles(id) ON DELETE SET NULL,
      title TEXT NOT NULL, source TEXT NOT NULL, link TEXT NOT NULL,
      quote TEXT NOT NULL, note TEXT NOT NULL, photo BLOB, created INTEGER NOT NULL
    );
  `);
  const article = db.query<
    { id: number; title: string; link: string; image: string; source: string },
    [number]
  >(
    "SELECT a.id,a.title,a.link,a.image,f.title AS source FROM articles a JOIN feeds f ON a.feedId=f.id WHERE a.id=?",
  );
  // A download can request the same page while the reader is opening it.
  // Share that work, but never reuse a request for a changed permalink.
  const pending = new Map<number, { link: string; work: Promise<void> }>();
  async function extract(id: number, link: string) {
    const active = pending.get(id);
    if (active?.link === link) return active.work;
    const work = (async () => {
      const page = await fetchPage(link, 2_500_000);
      if (page.type !== "text/html") throw new Error();
      const body = extractArticle(page.body.toString(), page.url);
      if (!body || article.get(id)?.link !== link) throw new Error();
      db.query("INSERT OR REPLACE INTO full_stories VALUES(?,?,?,?)").run(
        id,
        link,
        body,
        Date.now(),
      );
    })();
    pending.set(id, { link, work });
    try {
      await work;
    } finally {
      if (pending.get(id)?.work === work) pending.delete(id);
    }
  }
  app.get("/api/articles/:id/full", async (c) => {
    const id = Number(c.req.param("id"));
    const row = article.get(id);
    if (!row?.link)
      return c.json({ error: "No publisher page is available." }, 404);
    try {
      if (
        !db
          .query(
            "SELECT 1 FROM full_stories WHERE id=? AND link=? AND updated>?",
          )
          .get(id, row.link, Date.now() - 86400000)
      ) {
        await extract(id, row.link);
      }
    } catch {
      if (!media.article(id, true))
        return c.json(
          {
            error:
              "Full text is unavailable. You can still read the feed or open the original.",
          },
          422,
        );
    }
    const result = await media.story(id, true);
    if (!result) return c.json({ error: "Story unavailable." }, 404);
    return c.json(result);
  });
  app.get("/api/reading", (c) =>
    c.json({
      // Frequent timeline positions must not evict the reading default or a
      // folder override when another device asks for settings.
      state: db
        .query(
          `SELECT * FROM reader_state
           ORDER BY key='autoRead' DESC, key='view' DESC, key LIKE 'folder:%' DESC, updated DESC
           LIMIT 1000`,
        )
        .all(),
      // Completed articles remember their version, but should never displace
      // the unfinished stories that power Continue reading.
      progress: db
        .query(
          `
          SELECT * FROM (SELECT * FROM progress WHERE paragraph>0 ORDER BY updated DESC,id DESC LIMIT 200)
          UNION ALL
          SELECT * FROM (SELECT * FROM progress WHERE paragraph=0 ORDER BY updated DESC,id DESC LIMIT 100)
          ORDER BY updated DESC,id DESC
        `,
        )
        .all(),
    }),
  );
  app.post("/api/reading/seed", async (c) => {
    const data = await c.req.json();
    if (!Array.isArray(data) || data.length > 250)
      return c.json({ error: "Invalid reader settings." }, 400);
    const insert = db.query("INSERT OR IGNORE INTO reader_state VALUES(?,?,?)");
    db.transaction(() => {
      for (const row of data) {
        const entry = setting(row);
        if (entry && entry.key !== "view")
          insert.run(entry.key, entry.value, Date.now());
      }
    })();
    return c.json({ ok: true });
  });
  app.put("/api/reading", async (c) => {
    const data = await c.req.json();
    const now = Date.now();
    if (
      data?.updated !== undefined &&
      (!Number.isSafeInteger(data.updated) || data.updated < 0)
    )
      return c.json({ error: "Invalid update time." }, 400);
    const updated = Math.min(now, data?.updated ?? now);
    let changes: number;
    if (data?.id !== undefined) {
      if (
        !Number.isSafeInteger(data.id) ||
        !Number.isSafeInteger(data.paragraph) ||
        data.paragraph < 0 ||
        data.paragraph > 100000
      )
        return c.json({ error: "Invalid reading position." }, 400);
      if (!article.get(data.id))
        return c.json({ error: "Story unavailable." }, 404);
      changes = db
        .query(
          `
        INSERT INTO progress(id,paragraph,full,updated) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET paragraph=excluded.paragraph,full=excluded.full,updated=excluded.updated
        WHERE progress.updated<=excluded.updated
      `,
        )
        .run(
          data.id,
          data.paragraph,
          Number(data.full === true),
          updated,
        ).changes;
    } else {
      const entry = setting(data);
      if (!entry) return c.json({ error: "Invalid reader setting." }, 400);
      changes = db
        .query(
          `
        INSERT INTO reader_state(key,value,updated) VALUES(?,?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated=excluded.updated
        WHERE reader_state.updated<=excluded.updated
      `,
        )
        .run(entry.key, entry.value, updated).changes;
    }
    return c.json(changes ? { ok: true, updated } : { ok: true, stale: true });
  });
  app.get("/api/boards", (c) =>
    c.json({
      boards: db
        .query("SELECT * FROM boards ORDER BY name COLLATE NOCASE")
        .all(),
      clips: db
        .query(
          "SELECT id,board,article,title,source,link,quote,note,photo IS NOT NULL AS photo,created FROM clips ORDER BY created DESC,id DESC",
        )
        .all(),
    }),
  );
  app.get("/api/clips/:id/photo", (c) => {
    const file = db
      .query<{ photo: Uint8Array }, [number]>(
        "SELECT photo FROM clips WHERE id=?",
      )
      .get(Number(c.req.param("id")));
    if (!file?.photo) return c.notFound();
    return new Response(new Uint8Array(file.photo), {
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": "private, max-age=86400",
      },
    });
  });
  app.post("/api/clips", async (c) => {
    const input = await c.req.json();
    const board = text(input?.board, 70);
    const row = Number.isSafeInteger(input?.article)
      ? article.get(input.article)
      : null;
    if (!row || !board)
      return c.json({ error: "Choose a board and an article." }, 400);
    let bytes: Uint8Array | null = null;
    if (input.src) {
      const path = text(input.src, 200);
      const match =
        /^\/api\/images\/(\d+)(?:\/([0-9a-z]{1,13}))?(?:\?[^#]*)?$/.exec(path);
      if (!match || Number(match[1]) !== row.id)
        return c.json({ error: "Choose an article photo." }, 400);
      // A feed refresh may have replaced the cover since the gallery opened.
      const version = new URLSearchParams(path.split("?")[1]).get("v");
      if (!match[2] && version && version !== Bun.hash(row.image).toString(36))
        return c.json(
          { error: "The cover changed. Reopen this photo and try again." },
          409,
        );
      const url = match[2]
        ? (media.article(row.id)?.sources.get(match[2]) ??
          media.article(row.id, true)?.sources.get(match[2]))
        : row.image;
      if (!url) return c.json({ error: "Photo unavailable." }, 404);
      const response = await media.cached(url);
      if (!response.ok || response.headers.get("content-type") !== "image/webp")
        return c.json({ error: "Photo unavailable." }, 422);
      bytes = await response.bytes();
    }
    const id = db.transaction(() => {
      db.query("INSERT OR IGNORE INTO boards(name) VALUES(?)").run(board);
      return db
        .query(
          "INSERT INTO clips(board,article,title,source,link,quote,note,photo,created) VALUES((SELECT id FROM boards WHERE name=?),?,?,?,?,?,?,?,?)",
        )
        .run(
          board,
          article.get(row.id) ? row.id : null,
          row.title,
          row.source,
          row.link,
          text(input.quote, 1800),
          text(input.note, 800),
          bytes,
          Date.now(),
        ).lastInsertRowid;
    })();
    return c.json({ id: Number(id) });
  });
  app.patch("/api/boards/:id", async (c) => {
    const name = text((await c.req.json())?.name, 70);
    if (
      !name ||
      !db
        .query("UPDATE OR IGNORE boards SET name=? WHERE id=?")
        .run(name, Number(c.req.param("id"))).changes
    )
      return c.json({ error: "Choose a unique board name." }, 409);
    return c.json({ ok: true });
  });
  app.delete("/api/clips/:id", (c) => {
    db.query("DELETE FROM clips WHERE id=?").run(Number(c.req.param("id")));
    return c.json({ ok: true });
  });
  app.delete("/api/boards/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (db.query("SELECT 1 FROM clips WHERE board=?").get(id))
      return c.json({ error: "Empty this board before deleting it." }, 409);
    db.query("DELETE FROM boards WHERE id=?").run(id);
    return c.json({ ok: true });
  });
  return app;
}
