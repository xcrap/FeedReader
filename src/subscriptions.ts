import { Hono } from "hono";
import type { Library } from "./db";
import { feedPreviews } from "./health";
import { fetchFeed, outlineReport, type Subscription } from "./parse";
import { feedFailure, invalidateRefresh } from "./sync";

// Match interests on this server. Only a deliberate preview requests a
// publisher's public feed, with no search terms or reading history attached.
const topics = {
  Technology:
    /\b(tech|technology|tecnologia|apple|iphone|android|ai|ia|software|computing|gadgets?|programming)\b/i,
  Design:
    /\b(design|art|arte|ui|ux|architecture|arquitetura|typography|css|web|creative|illustration)\b/i,
  Photography:
    /\b(photo\w*|fotograf\w*|camera|lens|lenses|canon|nikon|fuji\w*|sony|leica)\b/i,
  Science:
    /\b(science|space|ciencia|espaco|nasa|research|univers\w*|planets?|astronom\w*)\b/i,
  News: /\b(news|noticias|world|mundo|europe|europa|politics|politica|economia|economy|portugal)\b/i,
};
type Topic = keyof typeof topics;
const catalogue: { id: string; title: string; topic: Topic; url: string }[] = [
  {
    id: "ars",
    title: "Ars Technica",
    topic: "Technology",
    url: "https://feeds.arstechnica.com/arstechnica/index",
  },
  {
    id: "colossal",
    title: "Colossal",
    topic: "Design",
    url: "https://www.thisiscolossal.com/feed/",
  },
  {
    id: "dpreview",
    title: "DPReview",
    topic: "Photography",
    url: "https://www.dpreview.com/feeds/news.xml",
  },
  {
    id: "nasa",
    title: "NASA",
    topic: "Science",
    url: "https://www.nasa.gov/feed/",
  },
  {
    id: "bbc",
    title: "BBC World",
    topic: "News",
    url: "https://feeds.bbci.co.uk/news/world/rss.xml",
  },
  {
    id: "pplware",
    title: "Pplware",
    topic: "Technology",
    url: "https://pplware.sapo.pt/feed/",
  },
  {
    id: "smashing",
    title: "Smashing Magazine",
    topic: "Design",
    url: "https://www.smashingmagazine.com/feed/",
  },
  {
    id: "photography",
    title: "Photography Life",
    topic: "Photography",
    url: "https://www.photographylife.com/feed",
  },
  {
    id: "guardian",
    title: "The Guardian World",
    topic: "News",
    url: "https://www.theguardian.com/world/rss",
  },
  {
    id: "verge",
    title: "The Verge",
    topic: "Technology",
    url: "https://www.theverge.com/rss/index.xml",
  },
  {
    id: "dezeen",
    title: "Dezeen",
    topic: "Design",
    url: "https://www.dezeen.com/feed/",
  },
  {
    id: "euronews",
    title: "Euronews",
    topic: "News",
    url: "https://www.euronews.com/rss",
  },
];
function suggestions(lib: Library) {
  const recent = lib.db
    .query<{ words: string; saved: number }, []>(
      `
    SELECT f.folder || ' ' || f.title || ' ' || a.title AS words, a.saved
    FROM articles a JOIN feeds f ON f.id=a.feedId
    WHERE a.saved>0 OR a.opened>0
    ORDER BY MAX(a.opened,a.saved) DESC LIMIT 250
  `,
    )
    .all();
  const scores = new Map<string, number>();
  for (const story of recent) {
    const words = story.words.normalize("NFD").replace(/\p{M}/gu, "");
    for (const [topic, pattern] of Object.entries(topics))
      if (pattern.test(words))
        scores.set(topic, (scores.get(topic) ?? 0) + (story.saved ? 2 : 1));
  }
  const host = (url: string) => URL.parse(url)?.hostname.replace(/^www\./, "");
  const followed = new Set(
    lib.feeds().flatMap((f) => [host(f.url), host(f.site)]),
  );
  return catalogue
    .filter((entry) => !followed.has(host(entry.url)))
    .sort((a, b) => (scores.get(b.topic) ?? 0) - (scores.get(a.topic) ?? 0))
    .map(({ id, topic, title, url }) => ({
      id,
      topic,
      title,
      host: host(url),
      personal: scores.has(topic),
    }));
}

function folderName(value: unknown) {
  return typeof value === "string" && value.trim().length <= 80
    ? value.trim()
    : "";
}

// These tables belong to optional routes and need not exist in older libraries.
function renameFolderState({ db }: Library, original: string, folder: string) {
  const table = db.query(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
  );
  if (table.get("feedreader_rules")) {
    db.query(
      `
      UPDATE feedreader_rules SET filter=json_set(filter,'$.folder',?)
      WHERE CASE WHEN json_valid(filter) THEN json_extract(filter,'$.folder') END = ?
    `,
    ).run(folder, original);
  }
  if (!table.get("reader_state")) return;
  const from = "folder:" + original;
  const to = "folder:" + folder;
  db.query("UPDATE reader_state SET value=? WHERE key='view' AND value=?").run(
    JSON.stringify(to),
    JSON.stringify(from),
  );
  // An active destination folder is rejected before the rename. If an old
  // preference or position lingers under its name, keep the active source's.
  db.query("UPDATE OR REPLACE reader_state SET key=? WHERE key=?").run(
    to,
    from,
  );
  // A position is keyed by a JSON array. Only its first element names the view.
  db.query(
    `
    UPDATE OR REPLACE reader_state
    SET key='position:' || json_set(substr(key,10),'$[0]',?)
    WHERE key GLOB 'position:*' AND CASE WHEN json_valid(substr(key,10))
      THEN json_extract(substr(key,10),'$[0]') END = ?
  `,
  ).run(to, from);
}

export function subscriptionRoutes(
  lib: Library,
  run: (ids: number[]) => Promise<unknown>,
  loadFeed = fetchFeed,
) {
  const app = new Hono();
  const previews = feedPreviews(lib);
  app.post("/api/subscriptions/bulk", async (c) => {
    const input = await c.req.json();
    const ids: unknown = input?.ids;
    const action = input?.action;
    const folder = folderName(input?.folder);
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 50000 ||
      !ids.every(Number.isSafeInteger) ||
      !["pause", "resume", "move", "rename"].includes(action) ||
      ((action === "move" || action === "rename") && !folder)
    )
      return c.json({ error: "Choose feeds and a valid action." }, 400);
    const selected = new Set<number>(ids);
    const result = lib.db
      .transaction(() => {
        const current = lib.feeds();
        const feeds = current.filter((f) => selected.has(f.id));
        if (feeds.length !== selected.size)
          return { error: "Subscriptions changed. Refresh and try again." };
        const original = folderName(input?.original);
        if (action === "rename") {
          if (
            !original ||
            current.some((f) => (f.folder === original) !== selected.has(f.id))
          )
            return { error: "The folder changed. Select it again." };
          if (current.some((f) => f.folder === folder && f.folder !== original))
            return {
              error: "That folder exists. Use Move to combine folders.",
            };
        }
        const moving = action === "move" || action === "rename";
        const update = lib.db.query(
          moving
            ? "UPDATE feeds SET folder=? WHERE id=? AND folder<>?"
            : "UPDATE feeds SET paused=? WHERE id=? AND paused<>?",
        );
        const next = moving ? folder : Number(action === "pause");
        const updated = feeds.filter(
          (f) => update.run(next, f.id, next).changes,
        );
        if (action === "rename" && updated.length)
          renameFolderState(lib, original, folder);
        return { updated };
      })
      .immediate();
    if ("error" in result) return c.json({ error: result.error }, 409);
    if (action === "pause")
      for (const feed of result.updated) invalidateRefresh(lib, feed.id);
    if (action === "resume" && result.updated.length)
      void run(result.updated.map((f) => f.id));
    return c.json({ count: result.updated.length });
  });
  // Confirm only the addresses listed in the preview. If another device
  // removes a duplicate while reviewing, it must not silently return.
  const plans = new Map<string, Subscription[]>();
  const invalidOpml = { error: "Choose an OPML file with 1 to 1000 feeds." };
  function plan(xml: string) {
    const report = outlineReport(xml, lib.feeds());
    const total = report.entries.length + report.duplicates + report.invalid;
    return total > 0 && total <= 1000 ? report : undefined;
  }
  app.post("/api/import/preview", async (c) => {
    const report = plan(await c.req.text());
    if (!report) return c.json(invalidOpml, 400);
    const token = crypto.randomUUID();
    if (plans.size >= 3) plans.delete(plans.keys().next().value!);
    plans.set(token, report.entries);
    setTimeout(() => plans.delete(token), 300_000).unref();
    return c.json({
      token,
      ...report,
      entries: report.entries.map(({ title, folder }) => ({ title, folder })),
    });
  });
  app.post("/api/import", async (c) => {
    const body = await c.req.text();
    let entries;
    if (body.trimStart().startsWith("<")) {
      // Older clients submit OPML directly. Apply the same validation.
      entries = plan(body)?.entries;
      if (!entries) return c.json(invalidOpml, 400);
    } else {
      if (!body.trimStart().startsWith("{")) return c.json(invalidOpml, 400);
      const token = JSON.parse(body)?.token;
      entries = plans.get(token);
      if (!entries)
        return c.json(
          { error: "This preview expired. Choose the OPML file again." },
          409,
        );
      plans.delete(token);
    }
    const ids = lib.subscribe(entries);
    if (ids.length) void run(ids);
    return c.json({ count: ids.length });
  });
  app.get("/api/discover", (c) => c.json(suggestions(lib)));
  app.post("/api/discover/:id/preview", async (c) => {
    const source = catalogue.find((x) => x.id === c.req.param("id"));
    if (!source) return c.notFound();
    let data;
    try {
      data = await loadFeed(source.url);
    } catch (error) {
      return c.json({ error: feedFailure(error) }, 422);
    }
    if (previews.taken(0, data.url))
      return c.json({ error: "Already subscribed to this feed." }, 409);
    return c.json(
      previews.remember({ id: 0, original: "", requested: source.url, data }),
    );
  });
  app.post("/api/discover/:id", async (c) => {
    const source = catalogue.find((x) => x.id === c.req.param("id"));
    if (!source) return c.notFound();
    const input = await c.req.json();
    const folder = folderName(input?.folder);
    if (!folder) return c.json({ error: "Choose a folder." }, 400);
    const data = previews.consume(input?.token, 0, "", source.url);
    if (!data)
      return c.json(
        { error: "Preview this feed again before adding it." },
        409,
      );
    const id = lib.db.transaction(() => {
      const [id] = lib.subscribe([
        { title: source.title, url: data.url, site: data.site, folder },
      ]);
      if (id) lib.saveFeed(id, data);
      return id;
    })();
    if (!id) return c.json({ error: "Already subscribed to this feed." }, 409);
    return c.json({ id });
  });
  return app;
}
