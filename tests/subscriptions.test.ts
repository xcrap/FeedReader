import { expect, test } from "bun:test";
import { openLibrary } from "../src/db";
import { exportOpml, outlineReport, outlines, parseFeed } from "../src/parse";
import { renameLocalFolder } from "../web/Subscriptions";
import { subscriptionRoutes } from "../src/subscriptions";
import { synchronizer } from "../src/sync";
const source = {
  title: "Journal",
  url: "https://example.org/rss",
  site: "https://example.org/",
  folder: "Daily",
};
const story = (items: string, url = source.url) =>
  parseFeed(
    `<rss><channel><title>Journal</title>${items}</channel></rss>`,
    url,
  );
const item =
  "<item><title>Portraits</title><link>/story</link><description>Text</description></item>";
function setup() {
  const lib = openLibrary(":memory:");
  const [id, other, extra] = lib.subscribe([
    source,
    { ...source, url: source.url + "/b" },
    { ...source, url: source.url + "/c", folder: "Weekly" },
  ]);
  const runs: number[][] = [];
  let requests = 0;
  const app = subscriptionRoutes(
    lib,
    async (ids) => {
      runs.push(ids);
    },
    async (url) => {
      requests++;
      return story(item, url);
    },
  );
  const post = (path: string, input: unknown) =>
    app.request("/api/" + path, {
      method: "POST",
      body: typeof input === "string" ? input : JSON.stringify(input),
    });
  const bulk = (
    action: string,
    ids: number[],
    folder?: string,
    original?: string,
  ) => post("subscriptions/bulk", { ids, action, folder, original });
  return {
    lib,
    id,
    other,
    extra,
    bulk,
    runs,
    app,
    post,
    requests: () => requests,
  };
}
test("opaque RSS and Atom IDs keep their text without a fabricated link", () => {
  const { lib, id } = setup();
  const rss = story(`
   <item><guid isPermaLink="false">123</guid><title>First</title><description><![CDATA[<p>Hello <a href="/reference">world</a><script>bad()</script></p>]]></description></item>
   <item><guid>urn:another</guid><title>Second</title><description>Other</description></item>
   <item><guid isPermaLink="false">https://example.org/not-an-article</guid><title>Opaque</title></item>
   <item><title>Anonymous</title></item>`);
  expect(rss.items).toHaveLength(3);
  expect(rss.items[0].body).toContain('href="https://example.org/reference"');
  expect(rss.items[0].body).not.toContain("bad()");
  const atom = parseFeed(
    "<feed><entry><id>urn:atom</id><title>Third</title><content>Text</content></entry></feed>",
    source.url,
  );
  lib.saveFeed(id, rss);
  lib.saveFeed(id, atom);
  lib.saveFeed(id, rss);
  expect(lib.articles()).toHaveLength(4);
  expect(lib.articles().every((a) => a.link === "")).toBeTrue();
  lib.db.close();
});

test("adding a permalink and later removing its content preserves saved text, metadata and identity", () => {
  const { lib, id } = setup();
  const entry = (fields: string) =>
    story(`<item><title>Saved</title><guid>urn:a</guid>${fields}</item>`);
  lib.saveFeed(id, entry("<description>Original body</description>"));
  lib.db.exec("UPDATE articles SET seen=1, saved=11, opened=12");
  const original = lib.articles()[0];
  lib.saveFeed(id, entry("<link>/new</link>"));
  lib.saveFeed(id, entry(""));
  expect(lib.articles()).toEqual([
    { ...original, link: "https://example.org/new" },
  ]);
  expect(lib.db.query("SELECT body FROM articles").get()).toEqual({
    body: "Original body",
  });
  lib.db.close();
});

test("pause stops queued and in-flight refreshes and resume checks only newly active sources", async () => {
  const { lib, id, other, extra, bulk, runs } = setup();
  lib.saveFeed(id, story(item));
  lib.db.exec("UPDATE articles SET seen=1, saved=13, opened=14");
  const prior = lib.articles();
  let calls = 0;
  const { promise, resolve } =
    Promise.withResolvers<ReturnType<typeof parseFeed>>();
  const sync = synchronizer(lib, async () => {
    calls++;
    return promise;
  });
  const running = sync.start([id]);
  expect((await bulk("pause", [id, other])).status).toBe(200);
  resolve(story(item.replace("/story", "/new")));
  await running;
  await sync.start([id, other]);
  expect(calls).toBe(1);
  expect(lib.articles()).toEqual(prior);
  expect((await bulk("resume", [id, extra])).status).toBe(200);
  expect(runs).toEqual([[id]]);
  expect(lib.feed(id)?.paused).toBe(0);
  expect(lib.feed(other)?.paused).toBe(1);
  lib.db.close();
});

test("bulk moves are atomic and folder rename rejects omissions and accidental merges", async () => {
  const { lib, id, other, extra, bulk, runs } = setup();
  expect((await bulk("move", [id, 999], "Elsewhere")).status).toBe(409);
  expect((await bulk("rename", [id], "Both", "Daily")).status).toBe(409);
  expect((await bulk("rename", [id, other], "Weekly", "Daily")).status).toBe(
    409,
  );
  expect(lib.feed(id)?.folder).toBe("Daily");
  expect((await bulk("rename", [id, other], "Morning", "Daily")).status).toBe(
    200,
  );
  expect((await bulk("move", [other, extra], "Evening")).status).toBe(200);
  expect(lib.feed(id)?.folder).toBe("Morning");
  expect(lib.feed(other)?.folder).toBe("Evening");
  expect(lib.feed(extra)?.folder).toBe("Evening");
  expect(runs).toHaveLength(0);
  lib.db.close();
});

test("OPML preview counts duplicates and invalid addresses and keeps nested groups distinct", async () => {
  const { lib, post, runs } = setup();
  const xml = `<opml><body>
   <outline text="One"><outline text="Journal"><outline text="First" xmlUrl="https://example.org/1"/></outline></outline>
   <outline text="Two"><outline text="Journal"><outline text="Second" xmlUrl="https://example.org/2"/></outline></outline>
   <outline xmlUrl="http://example.org/1"/><outline xmlUrl="http://example.org/rss"/><outline xmlUrl="file:///bad"/>
 </body></opml>`;
  expect(await (await post("import/preview", xml)).json()).toEqual({
    token: expect.any(String),
    entries: [
      { title: "First", folder: "One / Journal" },
      { title: "Second", folder: "Two / Journal" },
    ],
    duplicates: 2,
    invalid: 1,
  });
  expect(lib.feeds()).toHaveLength(3);
  expect(runs).toHaveLength(0);
  expect(lib.subscribe(outlines(xml))).toHaveLength(2);
  lib.db.close();
});

test("suggestions rank locally, only load on preview and require a matching one-use confirmation", async () => {
  const { lib, app, id, requests, post } = setup();
  lib.saveFeed(id, story(item.replace("Portraits", "Camera photography")));
  lib.db.exec("UPDATE articles SET saved=1");
  const list = async () => (await app.request("/api/discover")).json();
  const [first, other] = await list();
  expect(first).toMatchObject({ topic: "Photography", personal: true });
  expect(requests()).toBe(0);
  const route = "discover/" + first.id;
  expect((await post(route, { folder: "Art" })).status).toBe(409);
  const { token, titles } = await (await post(route + "/preview", {})).json();
  expect(titles).toEqual(["Portraits"]);
  expect(lib.feeds()).toHaveLength(3);
  const input = { token, folder: "Art" };
  expect((await post("discover/" + other.id, input)).status).toBe(409);
  expect((await post(route, input)).status).toBe(200);
  expect((await post(route, input)).status).toBe(409);
  expect(requests()).toBe(1);
  expect(lib.feeds()).toHaveLength(4);
  expect(
    (await list()).some((row: { id: string }) => row.id === first.id),
  ).toBeFalse();
  lib.db.close();
});

test("renaming moves exact folder state and filters without changing other views or ordinary moves", async () => {
  const { lib, id, other, bulk } = setup();
  const { db } = lib;
  db.exec(`
    CREATE TABLE reader_state(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE feedreader_rules(id INTEGER PRIMARY KEY, filter TEXT NOT NULL);
  `);
  const folder = 'Arts "à" / How [to]';
  const position = (name: string, reverse = false) =>
    "position:" + JSON.stringify(["folder:" + name, true, reverse, 0]);
  const state = db.query("INSERT INTO reader_state VALUES(?,?,?)");
  const read = (key: string) =>
    db.query("SELECT value,updated FROM reader_state WHERE key=?").get(key);
  state.run("view", JSON.stringify("folder:Daily"), 1);
  state.run("folder:Daily", '{"layout":"grid"}', 2);
  state.run("folder:" + folder, '{"layout":"list"}', 3);
  state.run(position("Daily"), '{"id":21}', 4);
  state.run(position("Daily", true), '{"id":23}', 5);
  state.run(position(folder), '{"id":999}', 6);
  state.run(position("Daily Brief"), '{"id":33}', 7);
  state.run("position:[invalid]", "{}", 8);
  const filter = { folder: "Daily", text: "Daily", state: "all", feed: id };
  const add = db.query("INSERT INTO feedreader_rules(filter) VALUES(?)");
  add.run(JSON.stringify(filter));
  add.run(JSON.stringify({ ...filter, folder: "Daily Brief" }));
  add.run("invalid");
  const rules = () =>
    db
      .query<{ filter: string }, []>(
        "SELECT filter FROM feedreader_rules ORDER BY id",
      )
      .all()
      .map((row) => row.filter);
  expect((await bulk("rename", [id, other], folder, "Daily")).status).toBe(200);
  expect(read("view")).toEqual({
    value: JSON.stringify("folder:" + folder),
    updated: 1,
  });
  expect(read("folder:Daily")).toBeNull();
  expect(read("folder:" + folder)).toEqual({
    value: '{"layout":"grid"}',
    updated: 2,
  });
  expect(read(position("Daily"))).toBeNull();
  expect(read(position(folder))).toEqual({ value: '{"id":21}', updated: 4 });
  expect(read(position(folder, true))).toEqual({
    value: '{"id":23}',
    updated: 5,
  });
  expect(read(position("Daily Brief"))).toEqual({
    value: '{"id":33}',
    updated: 7,
  });
  expect(read("position:[invalid]")).toEqual({ value: "{}", updated: 8 });
  expect(rules()).toEqual([
    JSON.stringify({ ...filter, folder }),
    JSON.stringify({ ...filter, folder: "Daily Brief" }),
    "invalid",
  ]);
  expect((await bulk("move", [id, other], "Weekly")).status).toBe(200);
  expect(read("folder:" + folder)).toEqual({
    value: '{"layout":"grid"}',
    updated: 2,
  });
  expect(JSON.parse(rules()[0]).folder).toBe(folder);
  db.close();
});

test("folder rename rolls back the feed and filter changes if saving a position fails", async () => {
  const { app, lib, id, other, bulk } = setup();
  app.onError((_, c) => c.json({ error: "Unable to save." }, 500));
  const { db } = lib;
  db.exec(`
    CREATE TABLE reader_state(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE feedreader_rules(id INTEGER PRIMARY KEY, filter TEXT NOT NULL);
    INSERT INTO reader_state VALUES('position:["folder:Daily",true,false,0]','{}',1);
    INSERT INTO feedreader_rules VALUES(1,'{"folder":"Daily"}');
    CREATE TRIGGER reject_state BEFORE UPDATE ON reader_state BEGIN SELECT RAISE(ABORT,'test'); END;
  `);
  expect((await bulk("rename", [id, other], "Morning", "Daily")).status).toBe(
    500,
  );
  expect(lib.feed(id)?.folder).toBe("Daily");
  expect(lib.feed(other)?.folder).toBe("Daily");
  expect(db.query("SELECT filter FROM feedreader_rules").get()).toEqual({
    filter: '{"folder":"Daily"}',
  });
  db.close();
});

test("import confirmation never re-adds duplicates removed after preview", async () => {
  const { lib, id, runs, post } = setup();
  const xml = exportOpml([source, { ...source, url: source.url + "/another" }]);
  const { token, entries } = await (await post("import/preview", xml)).json();
  expect(entries).toHaveLength(1);
  lib.db.query("DELETE FROM feeds WHERE id=?").run(id);
  expect(await (await post("import", { token })).json()).toEqual({ count: 1 });
  expect(lib.feeds().some((f) => f.url === source.url)).toBeFalse();
  expect(runs).toHaveLength(1);
  expect((await post("import", { token })).status).toBe(409);
  expect(runs).toHaveLength(1);
  lib.db.close();
});

test("OPML export and inconsistent casing in other readers preserve subscription names and URLs", () => {
  const report = outlineReport(`<OPML><BODY><OUTLINE text='Art &amp; Photo'>
    <Outline xmlURL="https://example.org/a?view=1&amp;size=3" htmlurl="https://example.org" title="   " text='Light &amp; Shadow'/>
    <outline type="rss" title="Broken" />
    <outline xmlUrl="http://example.org/a?view=1&amp;size=3" />
    </OUTLINE></BODY></OPML>`);
  expect(report).toEqual({
    entries: [
      {
        title: "Light & Shadow",
        site: "https://example.org/",
        folder: "Art & Photo",
        url: "https://example.org/a?view=1&size=3",
      },
    ],
    duplicates: 1,
    invalid: 1,
  });
  expect(outlines(exportOpml(report.entries))).toEqual(report.entries);
});

test("import validates the same subscription limit before and after preview", async () => {
  const { lib, runs, post } = setup();
  const xml =
    "<body>" +
    '<outline xmlUrl="https://example.org/1"/>'.repeat(1001) +
    "</body>";
  for (const route of ["import/preview", "import"])
    expect((await post(route, xml)).status).toBe(400);
  expect(runs).toHaveLength(0);
  lib.db.close();
});

for (const fails of [false, true]) {
  test(
    "pause and immediate resume invalidate an older " +
      (fails ? "failure" : "response"),
    async () => {
      const { lib, id, bulk } = setup();
      const before = lib.feed(id);
      const check = Promise.withResolvers<ReturnType<typeof parseFeed>>();
      const sync = synchronizer(lib, async () => check.promise);
      const running = sync.start([id]);
      await bulk("pause", [id]);
      await bulk("resume", [id]);
      if (fails) check.reject(new Error("HTTP 410"));
      else check.resolve(story(item));
      await running;
      expect(lib.feed(id)).toEqual(before);
      expect(lib.articles()).toHaveLength(0);
      lib.db.close();
    },
  );
}

test("renaming a folder moves device preferences and reading positions and forgets obsolete keys", () => {
  const from = 'Art "first"';
  const to = "Art / Second";
  const position = (name: string, reverse: boolean) =>
    "feedreader:position:" +
    JSON.stringify(["folder:" + name, true, reverse, 0]);
  const data = new Map([
    ["feedreader:folder:" + from, '{"layout":"grid"}'],
    ["feedreader:view", JSON.stringify("folder:" + from)],
    [position(from, false), '{"id":7}'],
    [position(from, true), '{"id":9}'],
    [position(to, true), '{"id":1}'],
    [position(from + " other", false), '{"id":8}'],
    ["feedreader:position:[invalid]", "{}"],
  ]);
  const storage = {
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => data.clear(),
  };
  renameLocalFolder(storage, { from, to });
  expect(data.get("feedreader:folder:" + to)).toBe('{"layout":"grid"}');
  expect(data.get("feedreader:view")).toBe(JSON.stringify("folder:" + to));
  expect(data.get(position(to, false))).toBe('{"id":7}');
  expect(data.get(position(to, true))).toBe('{"id":9}');
  expect(data.get(position(from + " other", false))).toBe('{"id":8}');
  expect(data.has(position(from, true))).toBeFalse();
  expect(data.has("feedreader:folder:" + from)).toBeFalse();
});
