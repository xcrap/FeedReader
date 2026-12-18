import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Library } from "./db";
import { auth, type GoogleFetch } from "./auth";
import { exportOpml, fetchFeed, outlines } from "./parse";
import { synchronizer } from "./sync";
import { mediaStore } from "./media";
import { webUrl } from "./network";

const text = (x: unknown, max = 80) =>
  typeof x === "string" ? x.trim().slice(0, max) : "";

export function reader(
  lib: Library,
  env: Record<string, string | undefined> = process.env,
  transport?: GoogleFetch,
) {
  const app = new Hono();
  const { db } = lib,
    sync = synchronizer(lib),
    media = mediaStore(lib);
  const run = (ids?: number[]) =>
    sync
      .start(ids)
      .then(media.prepare)
      .catch(() => console.warn("Refresh interrupted"));
  app.onError((err, c) =>
    c.json(
      {
        error:
          err instanceof SyntaxError
            ? "Invalid request"
            : "Unable to complete request",
      },
      err instanceof SyntaxError ? 400 : 500,
    ),
  );
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "same-origin");
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self' https://accounts.google.com",
    );
  });
  app.use("*", bodyLimit({ maxSize: 2_000_000 }));
  app.route("/", auth(lib, env, transport));
  app.get("/api/library", (c) =>
    c.json({
      feeds: lib.feeds(),
      articles: lib.articles().map((a) => ({ ...a, image: !!a.image })),
      busy: sync.busy(),
    }),
  );
  app.get("/api/articles/:id", (c) => {
    const article = db
      .query("SELECT body FROM articles WHERE id=?")
      .get(Number(c.req.param("id")));
    return article ? c.json(article) : c.notFound();
  });
  app.get("/api/images/:id", (c) => {
    const article = db
      .query<{ image: string }, [number]>(
        "SELECT image FROM articles WHERE id=?",
      )
      .get(Number(c.req.param("id")));
    return article?.image ? media.cached(article.image) : c.notFound();
  });
  app.get("/api/icons/:id", (c) => {
    const feed = lib.feed(Number(c.req.param("id")));
    return feed ? media.icon(feed) : c.notFound();
  });
  app.patch("/api/articles", async (c) => {
    const { ids, action } = await c.req.json();
    if (
      !Array.isArray(ids) ||
      ids.length > 50000 ||
      !ids.every(Number.isSafeInteger)
    )
      return c.json({ error: "Invalid articles" }, 400);
    const statement =
      action === "open"
        ? "seen=1,opened=?"
        : action === "save"
          ? "saved=?"
          : action === "unsave"
            ? "saved=0"
            : action === "read"
              ? "seen=1"
              : action === "unread"
                ? "seen=0"
                : null;
    if (!statement) return c.json({ error: "Unknown action" }, 400);
    const query = db.query("UPDATE articles SET " + statement + " WHERE id=?");
    const now = Date.now();
    db.transaction(() => {
      for (const id of ids)
        statement.includes("?") ? query.run(now, id) : query.run(id);
    })();
    return c.json({ ok: true });
  });
  app.post("/api/refresh", (c) => {
    if (!sync.busy()) void run();
    return c.json({ busy: true });
  });
  app.get("/api/export", (c) => {
    c.header("Content-Disposition", 'attachment; filename="folio.opml"');
    c.header("Content-Type", "application/xml; charset=utf-8");
    return c.body(exportOpml(lib.feeds()));
  });
  app.post("/api/import", async (c) => {
    const entries = outlines(await c.req.text());
    if (!entries.length || entries.length > 1000)
      return c.json(
        { error: "Choose an OPML file with 1 to 1000 feeds." },
        400,
      );
    const ids = lib.subscribe(entries);
    if (ids.length) void run(ids);
    return c.json({ count: ids.length });
  });
  app.post("/api/feeds", async (c) => {
    const input = await c.req.json();
    const url = webUrl(
      /^https?:\/\//i.test(input.url)
        ? input.url
        : "https://" + text(input.url, 2000),
    );
    if (!url) return c.json({ error: "Enter a web address." }, 400);
    try {
      const data = await fetchFeed(url);
      const [id] = lib.subscribe([
        {
          title: data.title.slice(0, 200),
          url: data.url,
          site: data.site,
          folder: text(input.folder) || "Unsorted",
        },
      ]);
      if (!id)
        return c.json({ error: "Already subscribed to this feed." }, 409);
      lib.saveFeed(id, data);
      return c.json({ id });
    } catch {
      return c.json(
        { error: "No accessible feed found. Try a direct RSS or Atom URL." },
        422,
      );
    }
  });
  app.patch("/api/feeds/:id", async (c) => {
    const id = Number(c.req.param("id")),
      old = lib.feed(id);
    if (!old) return c.notFound();
    const input = await c.req.json(),
      title = text(input.title, 200),
      folder = text(input.folder),
      url = webUrl(input.url);
    if (!title || !folder || !url)
      return c.json({ error: "Complete all fields." }, 400);
    if (url !== old.url || old.error) {
      try {
        const data = await fetchFeed(url);
        lib.saveFeed(id, data);
      } catch {
        return c.json(
          { error: "Unable to connect. Check the URL and try again." },
          422,
        );
      }
    }
    db.query("UPDATE feeds SET title=?,folder=? WHERE id=?").run(
      title,
      folder,
      id,
    );
    return c.json({ ok: true });
  });
  app.delete("/api/feeds/:id", (c) => {
    db.query("DELETE FROM feeds WHERE id=?").run(Number(c.req.param("id")));
    return c.json({ ok: true });
  });
  return { app, run, sync };
}
