import { expect, test } from "bun:test";
import { openLibrary } from "../src/db";
import { reader } from "../src/app";
import { parseFeed } from "../src/parse";
import { mediaStore } from "../src/media";
import { readingRoutes } from "../src/reading";
import { digest } from "../src/auth";
import { previousSettings } from "../web/sync";
import { prosePositions } from "../web/ReaderBody";

test("plain text resumes at the same place after reopening or reflowing", () => {
  let bounds = { top: 320, bottom: 8000 };
  const prose = {
    children: [],
    getBoundingClientRect: () => bounds,
  };
  const reader = prosePositions(prose);
  expect(reader.at(14)).toBe(0);
  expect(reader.at(8000)).toBe(0);
  const saved = reader.at(1570);
  expect(saved).toBeGreaterThan(0);
  expect(saved).toBeLessThanOrEqual(100000);
  expect(prosePositions(prose).top(saved)).toBeCloseTo(1570, 0);
  bounds = { top: 110, bottom: 3950 };
  expect(reader.top(saved)).toBeCloseTo(735, 0);
  expect(reader.top(0)).toBeUndefined();
  expect(reader.top(100001)).toBeUndefined();
  const formatted = prosePositions({
    ...prose,
    children: [
      prose,
      { getBoundingClientRect: () => ({ top: 4000, bottom: 4400 }) },
    ],
  });
  expect(formatted.at(4010)).toBe(2);
  expect(formatted.top(2)).toBe(4000);
  expect(formatted.top(3)).toBeUndefined();
  // A refresh can change plain text into paragraphs, or the reverse.
  expect(formatted.top(saved)).toBeUndefined();
  expect(reader.top(2)).toBeUndefined();
});

test("inline fragments leave the whole story available for progress after reflow", () => {
  for (const tagName of ["STRONG", "A", "BR", "EM", "IMG"]) {
    let height = 8000;
    const prose = {
      getBoundingClientRect: () => ({ top: 100, bottom: 100 + height }),
      children: [
        { tagName, getBoundingClientRect: () => ({ top: 100, bottom: 130 }) },
      ],
      childNodes: [
        { nodeType: 3, textContent: "Additional text. ".repeat(1000) },
      ],
    };
    const reader = prosePositions(prose);
    const halfway = reader.at(4100);
    expect(halfway).toBeGreaterThan(60000);
    expect(reader.at(8100)).toBe(0);
    expect(reader.top(1)).toBe(100);
    height = 4000;
    expect(prosePositions(prose).top(halfway)).toBeCloseTo(2100, 0);
  }
  const prose = {
    getBoundingClientRect: () => ({ top: 0, bottom: 8000 }),
    childNodes: [{ nodeType: 3, textContent: "\n " }],
  };
  const block = { getBoundingClientRect: prose.getBoundingClientRect };
  expect(
    prosePositions({ ...prose, children: [{ ...block, tagName: "P" }] }).at(
      1000,
    ),
  ).toBe(1);
  expect(
    prosePositions({ ...prose, children: [{ ...block, tagName: "B" }] }).at(
      1000,
    ),
  ).toBeGreaterThan(60000);
});

const email = "reader@example.org",
  origin = "https://reader.example.org";
const news = {
  site: "https://example.org/",
  url: "https://example.org/feed",
  title: "Studio",
  folder: "Design",
};
function library() {
  const lib = openLibrary(":memory:");
  const [feed] = lib.subscribe([news]);
  const entry = parseFeed(
    '<rss><channel><item><title>Winter light</title><link>https://example.org/1</link><description><![CDATA[<img src="https://example.org/1.jpg"><p>Short description.</p>]]></description></item></channel></rss>',
    news.url,
  );
  lib.saveFeed(feed, entry);
  const [article] = lib.articles();
  const { app } = reader(lib, {
    AUTH_PUBLIC_URL: origin,
    ALLOWED_EMAIL: email,
  });
  const expires = Date.now() + 60000;
  lib.db
    .query("INSERT INTO sessions VALUES (?,?,?)")
    .run(digest("example"), expires, email);
  const headers = { cookie: "__Host-feedreader-session=example", origin };
  const request = (path: string, method = "GET", input?: unknown) =>
    app.request("/api/" + path, {
      method,
      headers,
      body: JSON.stringify(input),
    });
  return { lib, app, request, article, feed, expires };
}

test("all private reading routes require a live session and mutations require the correct origin", async () => {
  const { app, request, lib, expires } = library();
  for (const path of [
    "reading",
    "boards",
    "articles/1/full",
    "clips/1/photo",
    "collections",
    "discover",
  ]) {
    expect((await app.request("/api/" + path)).status).toBe(401);
  }
  expect(await (await request("me")).json()).toMatchObject({ email, expires });
  expect(
    (
      await app.request("/api/reading", {
        method: "PUT",
        headers: {
          cookie: "__Host-feedreader-session=example",
          origin: "https://other.example.org",
        },
      })
    ).status,
  ).toBe(403);
  lib.db.exec("UPDATE sessions SET expires=0");
  expect((await request("boards")).status).toBe(401);
  lib.db.close();
});

test("reader settings and paragraph sync preserve server changes during browser migration", async () => {
  const { lib, request, article } = library();
  const key = "folder:Design";
  const view = 'position:["folder:Design",true,false,0]';
  const old = new Map([
    ["feedreader:" + key, '{"layout":"list"}'],
    ["feedreader:" + view, '{"id":7,"top":67}'],
    ["feedreader:unfinished", "{}"],
    ["feedreader:folder:Broken", "{"],
  ]);
  const initial = previousSettings({
    length: old.size,
    key: (i: number) => [...old.keys()][i],
    getItem: (k: string) => old.get(k),
  } as Storage);
  expect(initial).toHaveLength(2);
  expect(
    (await request("reading", "PUT", { key, value: { layout: "masonry" } }))
      .status,
  ).toBe(200);
  expect((await request("reading/seed", "POST", initial)).status).toBe(200);
  for (const invalid of [
    { key: "unfinished", value: {} },
    { key: "view", value: {} },
    { id: article.id, paragraph: -3 },
    { key, value: [] },
  ])
    expect((await request("reading", "PUT", invalid)).status).toBe(400);
  expect(
    (
      await request("reading", "PUT", {
        id: article.id,
        paragraph: 7,
        full: true,
      })
    ).status,
  ).toBe(200);
  const result = (await (await request("reading")).json()) as {
    state: { key: string; value: string }[];
    progress: unknown[];
  };
  expect(
    Object.fromEntries(result.state.map((s) => [s.key, JSON.parse(s.value)])),
  ).toEqual({ [key]: { layout: "masonry" }, [view]: { id: 7, top: 67 } });
  expect(result.progress[0]).toMatchObject({
    id: article.id,
    paragraph: 7,
    full: 1,
  });
  lib.db.exec("DELETE FROM feeds");
  expect(lib.db.query("SELECT * FROM progress").all()).toHaveLength(0);
  lib.db.close();
});

test("a photo clip and note survive feed removal and a nonempty board cannot be deleted", async () => {
  const { lib, article, request } = library();
  const bytes = Buffer.from("photo");
  lib.db
    .query("INSERT INTO media VALUES (?,?,?,?)")
    .run(article.image, bytes, "image/webp", Date.now());
  const clip = {
    article: article.id,
    board: "Landscapes",
    quote: "Winter",
    note: "Start here",
    src: "/api/images/" + article.id + "?size=full",
  };
  for (const src of ["/api/images/88", "https://example.org/other.jpg"]) {
    expect((await request("clips", "POST", { ...clip, src })).status).toBe(400);
  }
  expect((await request("clips", "POST", clip)).status).toBe(200);
  expect((await request("boards/1", "DELETE")).status).toBe(409);
  expect((await request("boards/1", "PATCH", { name: "Nature" })).status).toBe(
    200,
  );
  lib.db.exec("DELETE FROM feeds");
  const data = (await (await request("boards")).json()) as {
    boards: unknown[];
    clips: unknown[];
  };
  expect(data.boards).toEqual([{ id: 1, name: "Nature" }]);
  expect(data.clips[0]).toMatchObject({
    article: null,
    photo: 1,
    note: clip.note,
    quote: clip.quote,
    title: article.title,
    source: news.title,
  });
  const image = await request("clips/1/photo");
  expect(image.headers.get("Cache-Control")).toBe(
    "private, no-cache, must-revalidate",
  );
  expect(image.headers.get("ETag")).toBeTruthy();
  expect(image.headers.get("content-type")).toBe("image/webp");
  expect(await image.text()).toBe("photo");
  expect((await request("clips/1", "DELETE")).status).toBe(200);
  expect((await request("boards/1", "DELETE")).status).toBe(200);
  expect((await request("clips/1/photo")).status).toBe(404);
  lib.db.close();
});

test("full story extraction sanitizes publisher content, proxies photos and invalidates on URL change", async () => {
  const { lib, article, request } = library();
  let n = 0;
  const api = readingRoutes(lib, mediaStore(lib), async (url) => {
    if (n++) throw Error("Offline");
    const html =
      "<html><body><article><h1>Studio story</h1><p>" +
      "Watercolours in winter light, painted early in the morning. ".repeat(9) +
      '</p><img src="/extra.jpg" alt="Photo" width="650" height="320" onerror="bad()"><script>bad()</script></article></body></html>';
    return { type: "text/html", url, body: Buffer.from(html) };
  });
  const path = "/api/articles/" + article.id + "/full";
  const page = await api.request(path);
  expect(page.status).toBe(200);
  const { body } = (await page.json()) as { body: string };
  expect(body).toContain("Watercolours");
  expect(body).toContain("/api/images/" + article.id + "/");
  expect(body).not.toMatch(/script|onerror|bad\(\)|extra.jpg/);
  expect((await api.request(path)).status).toBe(200);
  expect(n).toBe(1);
  const filter = {
    text: "watercolours",
    state: "all",
    scope: "body",
    feed: 0,
    folder: "",
    since: 0,
    until: 0,
  };
  expect(
    await (await request("collections/search", "POST", filter)).json(),
  ).toEqual({ ids: [article.id], revision: expect.any(Number) });
  lib.db.exec("UPDATE articles SET link='https://example.org/new'");
  expect((await api.request(path)).status).toBe(422);
  expect(
    await (await request("collections/search", "POST", filter)).json(),
  ).toEqual({ ids: [], revision: expect.any(Number) });
  expect(await (await request("articles/" + article.id)).text()).toContain(
    "Short description.",
  );
  lib.db.close();
});

test("late offline updates cannot rewind a newer paragraph or folder preference", async () => {
  const { lib, request, article } = library();
  const write = async (input: unknown) =>
    (await request("reading", "PUT", input)).json();
  const key = "folder:Daily";
  const updated = Date.now() - 4000;
  const position = { id: article.id, paragraph: 7, full: true, updated };
  const prefs = { key, value: { layout: "masonry" }, updated };
  for (const entry of [position, prefs])
    expect(await write(entry)).toEqual({ ok: true, updated });
  for (const earlier of [
    { ...position, paragraph: 1, full: false, updated: updated - 1000 },
    { ...prefs, value: { layout: "list" }, updated: updated - 1 },
  ])
    expect(await write(earlier)).toEqual({ ok: true, stale: true });
  const data = await (await request("reading")).json();
  expect(data.progress[0]).toMatchObject({ ...position, full: 1 });
  expect(data.state[0]).toMatchObject({
    ...prefs,
    value: JSON.stringify(prefs.value),
  });
  const before = Date.now();
  const capped = await write({ ...position, updated: before + 60_000 });
  expect(capped.updated).toBeGreaterThanOrEqual(before);
  expect(capped.updated).toBeLessThanOrEqual(Date.now());
  for (const bad of ["today", -1, 1.5, null])
    expect(
      (await request("reading", "PUT", { ...position, updated: bad })).status,
    ).toBe(400);
  lib.db.close();
});

test("the auto read default is validated and survives many newer positions", async () => {
  const { lib, request } = library();
  try {
    const write = (value: unknown, updated = 1) =>
      request("reading", "PUT", { key: "autoRead", value, updated });
    for (const invalid of ["false", 1, {}, null])
      expect((await write(invalid)).status).toBe(400);
    expect((await write(false, 2)).status).toBe(200);
    expect(await (await write(true)).json()).toMatchObject({ stale: true });
    const folder = { key: "folder:Art", value: { autoRead: true }, updated: 3 };
    expect((await request("reading", "PUT", folder)).status).toBe(200);
    lib.db.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<1001)
      INSERT INTO reader_state SELECT 'position:['||i||']', '{}', 100+i FROM n
    `);
    const { state } = await (await request("reading")).json();
    expect(state).toContainEqual({
      key: "autoRead",
      value: "false",
      updated: 2,
    });
    expect(state).toContainEqual({
      ...folder,
      value: JSON.stringify(folder.value),
    });
  } finally {
    lib.db.close();
  }
});

test("older unfinished stories still resume after hundreds of other stories have been completed", async () => {
  const { lib, feed, article, request } = library();
  lib.saveFeed(
    feed,
    parseFeed(
      "<rss><channel>" +
        Array.from(
          { length: 225 },
          (_, i) =>
            `<item><title>Story ${i}</title><link>/more/${i}</link></item>`,
        ).join("") +
        "</channel></rss>",
      news.url,
    ),
  );
  lib.db.query("INSERT INTO progress VALUES(?,?,?,?)").run(article.id, 6, 1, 1);
  lib.db
    .query(
      "INSERT INTO progress SELECT id,0,0,id+100 FROM articles WHERE id<>?",
    )
    .run(article.id);
  const { progress } = await (await request("reading")).json();
  expect(progress).toHaveLength(101);
  expect(progress.at(-1)).toMatchObject({
    id: article.id,
    paragraph: 6,
    full: 1,
  });
  lib.db.close();
});

test("concurrent extraction shares the publisher request and does not apply a late response to a changed link", async () => {
  const { lib, article } = library();
  const waiting = Promise.withResolvers<void>();
  let count = 0;
  const api = readingRoutes(lib, mediaStore(lib), async (url) => {
    count++;
    await waiting.promise;
    return {
      url,
      type: "text/html",
      body: Buffer.from(
        "<html><body><article><p>" +
          "Winter skies over the northern sea change from blue to grey each morning. ".repeat(
            10,
          ) +
          "</p></article></body></html>",
      ),
    };
  });
  const path = "/api/articles/" + article.id + "/full";
  const requests = [api.request(path), api.request(path)];
  expect(count).toBe(1);
  lib.db.exec("UPDATE articles SET link='https://example.org/new'");
  waiting.resolve();
  const responses = await Promise.all(requests);
  expect(responses.map((r) => r.status)).toEqual([422, 422]);
  expect(lib.db.query("SELECT * FROM full_stories").all()).toHaveLength(0);
  expect((await api.request(path)).status).toBe(200);
  expect(count).toBe(2);
  lib.db.close();
});

test("a cover changed during preview never pins the wrong photo to a moodboard", async () => {
  const { lib, article, request } = library();
  const src =
    "/api/images/" +
    article.id +
    "?size=full&v=" +
    Bun.hash(article.image).toString(36);
  lib.db.exec("UPDATE articles SET image='https://example.org/new.jpg'");
  const result = await request("clips", "POST", {
    board: "Art",
    article: article.id,
    src,
  });
  expect(result.status).toBe(409);
  expect(await (await request("boards")).json()).toEqual({
    boards: [],
    clips: [],
  });
  lib.db.close();
});
