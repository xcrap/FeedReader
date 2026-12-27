import { previousNamespace } from "./legacy";
import { Hono } from "hono";
import type { Library } from "./db";
import { articleSnippet, articleText } from "./parse";
import { installRevisions, revisions } from "./revisions";

export type SearchFilter = {
  text: string;
  scope: "any" | "title" | "body";
  state: "all" | "unread" | "read" | "saved";
  feed: number;
  folder: string;
  since: number;
  until: number;
};
export type Rule = {
  id: number;
  name: string;
  kind: "smart" | "mute";
  enabled: boolean;
  filter: SearchFilter;
  ids: number[];
};
export type Collections = {
  rules: Rule[];
  duplicates: number[][];
  revision?: number;
};

function filterInput(value: unknown): SearchFilter | null {
  if (!value || typeof value !== "object") return null;
  const f = value as SearchFilter;
  if (
    typeof f.text !== "string" ||
    f.text.length > 200 ||
    typeof f.folder !== "string" ||
    f.folder.length > 80 ||
    !["any", "title", "body"].includes(f.scope) ||
    !["all", "unread", "read", "saved"].includes(f.state) ||
    ![f.since, f.until, f.feed].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    (f.until && f.until <= f.since)
  )
    return null;
  const text = f.text.trim();
  if (
    text &&
    (text.includes("\0") ||
      !/[\p{L}\p{N}]/u.test(text) ||
      text.split(",").length > 12)
  )
    return null;
  return {
    text,
    scope: f.scope,
    state: f.state,
    feed: f.feed,
    folder: f.folder.trim(),
    since: f.since,
    until: f.until,
  };
}

// Commas separate alternatives. Quote every phrase so punctuation never
// becomes a full text operator or an FTS column selector.
function expression(filter: SearchFilter) {
  const pattern = filter.text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => '"' + s.replaceAll('"', '""') + '"')
    .join(" OR ");
  if (filter.scope === "any") return pattern;
  const fields = filter.scope === "body" ? "{body full_body}" : "title";
  return fields + " : (" + pattern + ")";
}

type StoryKey = {
  id: number;
  published: number;
  title: string;
  canonical: string;
  feedId: number;
};
// Only compare different publications. The same URL or a distinctive,
// identical headline can identify syndication without discarding any copy.
export function duplicateGroups(stories: StoryKey[]) {
  const keys = new Map<string, StoryKey>();
  const parents = new Map<number, number>();
  const publishers = new Map<number, Set<number>>();
  function root(id: number) {
    let result = id;
    while (parents.has(result)) result = parents.get(result)!;
    if (result !== id) parents.set(id, result);
    return result;
  }
  for (const story of stories) {
    const title = story.title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
    const candidates = [];
    // A publisher homepage is often used for unrelated announcements.
    if (story.canonical && !/^https?:\/\/[^/?#]+\/?$/i.test(story.canonical))
      candidates.push("url:" + story.canonical);
    if (title.length >= 36 && title.split(" ").length >= 5)
      candidates.push("headline:" + title);
    for (const key of candidates) {
      const prior = keys.get(key);
      if (
        !prior ||
        (key.startsWith("headline:") &&
          Math.abs(story.published - prior.published) > 48 * 3600000)
      ) {
        keys.set(key, story);
        continue;
      }
      if (prior.feedId === story.feedId) continue;
      let a = root(prior.id),
        b = root(story.id);
      if (a === b) continue;
      // Even a transitive link through a second feed must not turn two
      // stories from one publication into two distinct source badges.
      let left = publishers.get(a) ?? new Set([prior.feedId]);
      let right = publishers.get(b) ?? new Set([story.feedId]);
      if (left.size < right.size) {
        [left, right] = [right, left];
        [a, b] = [b, a];
      }
      if ([...right].some((id) => left.has(id))) continue;
      for (const id of right) left.add(id);
      publishers.set(a, left);
      publishers.delete(b);
      parents.set(b, a);
    }
  }
  const groups = new Map<number, number[]>();
  for (const story of stories) {
    const id = root(story.id);
    if (!publishers.has(id)) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id)!.push(story.id);
  }
  return [...groups.values()];
}

export function collectionRoutes(lib: Library, library?: () => unknown) {
  const { db } = lib;
  const app = new Hono();
  const full = !!db
    .query("SELECT 1 FROM sqlite_master WHERE name='full_stories'")
    .get();
  // The importer may write through another connection. SQLite triggers only
  // enqueue changed content. Plain text indexing runs here on demand.
  db.transaction(() => {
    // Keep saved rules and replace only the derived index. Converting the
    // internal image element preserves inline photos in older articles.
    const old = previousNamespace;
    const table = db.query(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
    );
    const upgradeImages = !table.get("feedreader_rules");
    if (table.get(old + "_rules")) {
      db.exec(`
        ALTER TABLE ${old}_rules RENAME TO feedreader_rules;
        DROP TRIGGER IF EXISTS ${old}_search_insert;
        DROP TRIGGER IF EXISTS ${old}_search_update;
        DROP TRIGGER IF EXISTS ${old}_search_delete;
        DROP TRIGGER IF EXISTS ${old}_full_insert;
        DROP TRIGGER IF EXISTS ${old}_full_update;
        DROP TRIGGER IF EXISTS ${old}_full_delete;
        DROP TABLE IF EXISTS ${old}_search;
        DROP TABLE IF EXISTS ${old}_search_dirty;
      `);
    }
    if (upgradeImages) {
      for (const source of full ? ["articles", "full_stories"] : ["articles"])
        db.exec(`UPDATE ${source} SET body=replace(replace(body,
          '<${old}-image ', '<feedreader-image '), '</${old}-image>', '</feedreader-image>')
          WHERE instr(body,'<${old}-image ')>0`);
    }
    const indexed = db
      .query(
        "SELECT 1 FROM pragma_table_info('feedreader_search') WHERE name='full_body'",
      )
      .get();
    // The old derived index concatenated feed and extracted bodies. A
    // phrase could match across the two versions. Reindex on first search.
    if (!indexed) db.exec("DROP TABLE IF EXISTS feedreader_search");
    db.exec(`
      CREATE TABLE IF NOT EXISTS feedreader_rules(
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1, filter TEXT NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS feedreader_search USING fts5(
        title, snippet, body, full_body, tokenize='unicode61 remove_diacritics 2'
      );
      CREATE TABLE IF NOT EXISTS feedreader_search_dirty(id INTEGER PRIMARY KEY);
      CREATE TRIGGER IF NOT EXISTS feedreader_search_insert AFTER INSERT ON articles BEGIN
        INSERT INTO feedreader_search_dirty VALUES(new.id) ON CONFLICT(id) DO NOTHING;
      END;
      CREATE TRIGGER IF NOT EXISTS feedreader_search_update AFTER UPDATE OF title,snippet,body,link ON articles
      WHEN old.title IS NOT new.title OR old.snippet IS NOT new.snippet OR old.body IS NOT new.body OR old.link IS NOT new.link BEGIN
        INSERT INTO feedreader_search_dirty VALUES(new.id) ON CONFLICT(id) DO NOTHING;
      END;
      CREATE TRIGGER IF NOT EXISTS feedreader_search_delete AFTER DELETE ON articles BEGIN
        DELETE FROM feedreader_search WHERE rowid=old.id;
        DELETE FROM feedreader_search_dirty WHERE id=old.id;
      END;
    `);
    if (!indexed)
      db.exec(
        "INSERT OR IGNORE INTO feedreader_search_dirty SELECT id FROM articles",
      );
    // Older snippets could join words across paragraphs. The indexed body
    // already separates blocks. Queue only possible mismatches, once.
    if (
      db.query<{ user_version: number }, []>("PRAGMA user_version").get()
        ?.user_version === 0
    )
      db.exec(`
        INSERT OR IGNORE INTO feedreader_search_dirty
          SELECT rowid FROM feedreader_search WHERE snippet<>'' AND instr(body,snippet)=0;
        PRAGMA user_version=1;
      `);
    if (full) {
      if (
        !db
          .query(
            "SELECT 1 FROM sqlite_master WHERE name='feedreader_full_insert'",
          )
          .get()
      )
        db.exec(
          "INSERT OR IGNORE INTO feedreader_search_dirty SELECT id FROM full_stories",
        );
      db.exec(`
        CREATE TRIGGER IF NOT EXISTS feedreader_full_insert AFTER INSERT ON full_stories BEGIN
          INSERT INTO feedreader_search_dirty VALUES(new.id) ON CONFLICT(id) DO NOTHING;
        END;
        CREATE TRIGGER IF NOT EXISTS feedreader_full_update AFTER UPDATE ON full_stories BEGIN
          INSERT INTO feedreader_search_dirty VALUES(new.id) ON CONFLICT(id) DO NOTHING;
        END;
        CREATE TRIGGER IF NOT EXISTS feedreader_full_delete AFTER DELETE ON full_stories BEGIN
          INSERT INTO feedreader_search_dirty SELECT id FROM articles WHERE id=old.id ON CONFLICT(id) DO NOTHING;
        END;
      `);
    }
    installRevisions(lib);
  })();
  const batch = db.prepare<
    {
      id: number;
      title: string;
      snippet: string;
      body: string;
      full_body: string;
    },
    []
  >(
    full
      ? "SELECT a.id,a.title,a.snippet,a.body,COALESCE(f.body,'') AS full_body FROM feedreader_search_dirty d JOIN articles a ON a.id=d.id LEFT JOIN full_stories f ON f.id=a.id AND f.link=a.link LIMIT 100"
      : "SELECT a.id,a.title,a.snippet,a.body,'' AS full_body FROM feedreader_search_dirty d JOIN articles a ON a.id=d.id LIMIT 100",
  );
  const put = db.prepare(
    "INSERT OR REPLACE INTO feedreader_search(rowid,title,snippet,body,full_body) VALUES(?,?,?,?,?)",
  );
  const clear = db.prepare("DELETE FROM feedreader_search_dirty WHERE id=?");
  const repair = db.prepare("UPDATE articles SET snippet=? WHERE id=?");
  const indexBatch = db.transaction(() => {
    const rows = batch.all();
    for (const a of rows) {
      const body = articleText(a.body);
      // Only replace an exact old generated snippet. A publication may have
      // supplied a different description, or the feed may have no body.
      if (a.snippet && body && !body.includes(a.snippet)) {
        const snippet = articleSnippet(body);
        if (
          snippet !== a.snippet &&
          a.snippet === articleSnippet(articleText(a.body, ""))
        ) {
          repair.run(snippet, a.id);
          a.snippet = snippet;
        }
      }
      put.run(a.id, a.title, a.snippet, body, articleText(a.full_body));
      clear.run(a.id);
    }
    return rows.length;
  });
  let indexing: Promise<void> | undefined;
  async function index() {
    while (indexBatch.immediate()) await Bun.sleep(0);
  }
  // A publisher, importer or rule editor can change the data while a batch
  // yields. Read the rules, index, matches and revision in one snapshot.
  // Never hold a SQLite transaction open across an await.
  const dirty = db.prepare(
    "SELECT 1 FROM feedreader_search_dirty d WHERE EXISTS(SELECT 1 FROM articles WHERE id=d.id) LIMIT 1",
  );
  async function indexedSnapshot<T>(read: () => T | undefined) {
    for (;;) {
      const snapshot = read();
      if (snapshot !== undefined) return snapshot;
      await (indexing ??= index().finally(() => {
        indexing = undefined;
      }));
    }
  }
  function matches(f: SearchFilter, state = true) {
    const conditions: string[] = [
      "a.feedId IN (SELECT id FROM feeds WHERE paused=0)",
    ];
    const args: (string | number)[] = [];
    function add(clause: string, value: string | number) {
      conditions.push(clause);
      args.push(value);
    }
    if (f.text)
      add(
        "a.id IN (SELECT rowid FROM feedreader_search WHERE feedreader_search MATCH ?)",
        expression(f),
      );
    if (f.feed) add("a.feedId=?", f.feed);
    if (f.folder)
      add("a.feedId IN (SELECT id FROM feeds WHERE folder=?)", f.folder);
    if (f.since) add("a.published>=?", f.since);
    if (f.until) add("a.published<?", f.until);
    if (state && f.state !== "all")
      conditions.push(
        f.state === "read"
          ? "a.seen=1"
          : f.state === "unread"
            ? "a.seen=0"
            : "a.saved>0",
      );
    const where = conditions.length ? " WHERE " + conditions.join(" AND ") : "";
    return db
      .query<{ id: number }, (number | string)[]>(
        "SELECT a.id FROM articles a" +
          where +
          " ORDER BY a.published DESC,a.id DESC",
      )
      .all(...args)
      .map((r) => r.id);
  }
  const search = db.transaction((filter: SearchFilter) => {
    if (filter.text && dirty.get()) return;
    return { ids: matches(filter), revision: revisions(lib).collections };
  });
  app.post("/api/collections/search", async (c) => {
    const filter = filterInput(await c.req.json());
    if (!filter)
      return c.json({ error: "Check your keywords and date range." }, 400);
    return c.json(await indexedSnapshot(() => search(filter)));
  });
  let cached: Collections | undefined;
  const collectionSnapshot = db.transaction(() => {
    const revision = revisions(lib).collections;
    if (cached?.revision === revision) return cached;
    const rules = db
      .query<
        {
          id: number;
          name: string;
          kind: Rule["kind"];
          enabled: number;
          filter: string;
        },
        []
      >("SELECT * FROM feedreader_rules ORDER BY name COLLATE NOCASE")
      .all()
      .map<Rule>((row) => ({
        ...row,
        enabled: !!row.enabled,
        filter: JSON.parse(row.filter),
        ids: [],
      }));
    if (rules.some((rule) => rule.enabled && rule.filter.text) && dirty.get())
      return;
    const muted = new Set<number>();
    for (const rule of rules) {
      if (!rule.enabled) continue;
      // The client applies mutable read and bookmark states immediately.
      rule.ids = matches(rule.filter, false);
      if (rule.kind === "mute") for (const id of rule.ids) muted.add(id);
    }
    const duplicates = duplicateGroups(
      db
        .query<StoryKey, []>(
          "SELECT id,feedId,published,title,canonical FROM articles WHERE feedId IN (SELECT id FROM feeds WHERE paused=0) ORDER BY published DESC,id DESC",
        )
        .all()
        .filter((a) => !muted.has(a.id)),
    );
    cached = { revision, rules, duplicates };
    return cached;
  });
  app.get("/api/collections", async (c) =>
    c.json(await indexedSnapshot(collectionSnapshot)),
  );
  // During a refresh, separate reads can repeatedly straddle a feed commit.
  // Only the retry needs the library, filters and active query in one snapshot.
  if (library) {
    const snapshot = db.transaction((filter: SearchFilter | null) => {
      if (filter?.text && dirty.get()) return;
      const filters = collectionSnapshot();
      if (!filters) return;
      return {
        filters,
        ids: filter ? matches(filter) : undefined,
        library: library(),
      };
    });
    app.post("/api/collections/snapshot", async (c) => {
      const input = await c.req.json();
      const filter = filterInput(input?.search);
      if (input?.search !== undefined && !filter)
        return c.json({ error: "Check your keywords and date range." }, 400);
      return c.json(await indexedSnapshot(() => snapshot(filter)));
    });
  }
  app.post("/api/collections", async (c) => {
    const input = await c.req.json();
    const filter = filterInput(input?.filter);
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    if (
      !filter ||
      !name ||
      name.length > 80 ||
      !["smart", "mute"].includes(input?.kind)
    )
      return c.json({ error: "Enter a name and a valid filter." }, 400);
    if (input.kind === "mute" && (!filter.text || filter.state !== "all"))
      return c.json({ error: "Enter keywords to mute." }, 400);
    const values = [name, input.kind, JSON.stringify(filter)] as const;
    if (input.id !== undefined) {
      if (!Number.isSafeInteger(input.id)) return c.notFound();
      const result = db
        .query("UPDATE feedreader_rules SET name=?,kind=?,filter=? WHERE id=?")
        .run(...values, input.id);
      if (!result.changes) return c.notFound();
      return c.json({ id: input.id });
    }
    if (
      db
        .query<{ count: number }, []>(
          "SELECT COUNT(*) AS count FROM feedreader_rules",
        )
        .get()!.count >= 100
    )
      return c.json({ error: "Remove a filter before saving another." }, 400);
    const result = db
      .query("INSERT INTO feedreader_rules(name,kind,filter) VALUES(?,?,?)")
      .run(...values);
    return c.json({ id: Number(result.lastInsertRowid) });
  });
  app.patch("/api/collections/:id", async (c) => {
    const input = await c.req.json();
    if (typeof input?.enabled !== "boolean")
      return c.json({ error: "Choose a filter state." }, 400);
    const id = Number(c.req.param("id"));
    if (
      !Number.isSafeInteger(id) ||
      !db
        .query("UPDATE feedreader_rules SET enabled=? WHERE id=?")
        .run(Number(input.enabled), id).changes
    )
      return c.notFound();
    return c.json({ ok: true });
  });
  app.delete("/api/collections/:id", (c) => {
    const id = Number(c.req.param("id"));
    if (
      !Number.isSafeInteger(id) ||
      !db.query("DELETE FROM feedreader_rules WHERE id=?").run(id).changes
    )
      return c.notFound();
    return c.json({ ok: true });
  });
  return app;
}
