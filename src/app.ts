import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { Library } from "./db";
import { auth, type GoogleFetch } from "./auth";
import { exportOpml, fetchFeed } from "./parse";
import { feedFailure, invalidateRefresh, synchronizer } from "./sync";
import { feedAddress, feedPreviews } from "./health";
import { mediaStore } from "./media";
import { readingRoutes } from "./reading";
import { subscriptionRoutes } from "./subscriptions";
import { collectionRoutes } from "./collections";

const text = (x: unknown, max = 80) =>
  typeof x === "string" ? x.trim().slice(0, max) : "";

export function reader(
  lib: Library,
  env: Record<string, string | undefined> = process.env,
  transport?: GoogleFetch,
  loadFeed = fetchFeed,
) {
  const app = new Hono();
  const { db } = lib,
    sync = synchronizer(lib, loadFeed),
    previews = feedPreviews(lib),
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
  app.route("/", readingRoutes(lib, media));
  app.route("/", subscriptionRoutes(lib, run, loadFeed));
  app.route("/", collectionRoutes(lib));
  app.get("/api/library", (c) =>
    c.json({
      feeds: lib.feeds(),
      articles: lib.articles().map((a) => ({
        ...a,
        image: !!a.image,
        imageVersion: a.image ? Bun.hash(a.image).toString(36) : undefined,
      })),
      busy: sync.busy(),
    }),
  );
  app.get("/api/articles/:id", (c) => {
    const article = media.article(Number(c.req.param("id")));
    if (!article) return c.notFound();
    const { body, embeddedCover } = article;
    return c.json({ body, embeddedCover });
  });
  app.get("/api/images/:id", (c) => {
    const article = db
      .query<{ image: string }, [number]>(
        "SELECT image FROM articles WHERE id=?",
      )
      .get(Number(c.req.param("id")));
    if (!article?.image) return c.notFound();
    return c.req.query("size") === "card"
      ? media.thumbnail(article.image)
      : media.cached(article.image);
  });
  app.get("/api/images/:id/:key", (c) => {
    const { id, key } = c.req.param();
    if (!/^[0-9a-z]{1,13}$/.test(key)) return c.notFound();
    const url =
      media.article(Number(id))?.sources.get(key) ??
      media.article(Number(id), true)?.sources.get(key);
    return url ? media.cached(url) : c.notFound();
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
    c.header("Cache-Control", "private, no-store");
    c.header("Content-Disposition", 'attachment; filename="FeedReader.opml"');
    c.header("Content-Type", "application/xml; charset=utf-8");
    return c.body(exportOpml(lib.feeds()));
  });
  app.post("/api/feeds", async (c) => {
    const input = await c.req.json();
    const url = feedAddress(input?.url);
    if (!url) return c.json({ error: "Enter a web address." }, 400);
    let data;
    try {
      data = await loadFeed(url);
    } catch (error) {
      return c.json({ error: feedFailure(error) }, 422);
    }
    const id = db.transaction(() => {
      const [created] = lib.subscribe([
        {
          title: data.title.slice(0, 200),
          url: data.url,
          site: data.site,
          folder: text(input.folder) || "Unsorted",
        },
      ]);
      if (created) lib.saveFeed(created, data);
      return created;
    })();
    if (!id) return c.json({ error: "Already subscribed to this feed." }, 409);
    return c.json({ id });
  });
  app.post("/api/feeds/retry", async (c) => {
    const input = await c.req.json();
    if (!input || typeof input !== "object" || Array.isArray(input))
      return c.json({ error: "Invalid retry request." }, 400);
    const { id } = input;
    if (id !== undefined && (!Number.isSafeInteger(id) || !lib.feed(id)))
      return c.json({ error: "Feed not found." }, 404);
    if (id !== undefined && lib.feed(id)?.paused)
      return c.json({ error: "Resume this feed first." }, 409);
    const ids =
      id !== undefined
        ? [id]
        : lib
            .feeds()
            .filter((f) => !f.paused && f.error)
            .map((f) => f.id);
    if (ids.length) void run(ids);
    return c.json({ count: ids.length });
  });
  app.post("/api/feeds/:id/preview", async (c) => {
    const id = Number(c.req.param("id"));
    const original = lib.feed(id)?.url;
    if (!original) return c.notFound();
    const input = await c.req.json();
    const requested = feedAddress(input?.url);
    if (!requested) return c.json({ error: "Enter a web address." }, 400);
    let data;
    try {
      data = await loadFeed(requested);
    } catch (error) {
      return c.json({ error: feedFailure(error) }, 422);
    }
    if (lib.feed(id)?.url !== original)
      return c.json(
        { error: "This feed changed. Reopen it and try again." },
        409,
      );
    if (previews.taken(id, data.url))
      return c.json({ error: "Already subscribed to this feed." }, 409);
    return c.json(previews.remember({ id, original, requested, data }));
  });
  app.patch("/api/feeds/:id", async (c) => {
    const input = await c.req.json();
    const id = Number(c.req.param("id")),
      old = lib.feed(id);
    if (!old) return c.notFound();
    const original = input?.original;
    if (
      original &&
      (original.title !== old.title ||
        original.folder !== old.folder ||
        original.url !== old.url)
    )
      return c.json(
        { error: "This feed changed. Reopen it and try again." },
        409,
      );
    const title = text(input?.title, 200),
      folder = text(input?.folder),
      url = input?.url === undefined ? old.url : feedAddress(input.url);
    if (!title || !folder || !url)
      return c.json({ error: "Complete all fields." }, 400);
    const replacing = url !== old.url || input.preview !== undefined;
    const data = replacing
      ? previews.consume(input.preview, id, old.url, url)
      : undefined;
    if (replacing && !data)
      return c.json(
        { error: "Preview the new address again before saving." },
        409,
      );
    if (data && previews.taken(id, data.url))
      return c.json({ error: "Already subscribed to this feed." }, 409);
    db.transaction(() => {
      if (data) lib.saveFeed(id, data);
      db.query("UPDATE feeds SET title=?,folder=? WHERE id=?").run(
        title,
        folder,
        id,
      );
    })();
    if (data) invalidateRefresh(lib, id);
    return c.json({ ok: true });
  });
  app.delete("/api/feeds/:id", (c) => {
    db.query("DELETE FROM feeds WHERE id=?").run(Number(c.req.param("id")));
    return c.json({ ok: true });
  });
  return { app, run, sync, warm: media.warm };
}
