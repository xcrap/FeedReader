import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { openLibrary } from "../src/db";
import { mediaStore } from "../src/media";
import { parseFeed } from "../src/parse";

function library(count: number) {
  const lib = openLibrary(":memory:");
  for (const folder of ["Art", "Travel"]) {
    const site = "https://" + folder.toLowerCase() + ".example/";
    const url = site + "feed";
    const [feedId] = lib.subscribe([{ title: folder, site, url, folder }]);
    const items = Array.from(
      { length: count },
      (_, i) =>
        `<item><title>Article ${i}</title><link>${site}${i}</link>
       <enclosure type="image/jpeg" url="${site}${i}.jpg"/></item>`,
    ).join("");
    lib.saveFeed(
      feedId!,
      parseFeed(`<rss><channel>${items}</channel></rss>`, url),
    );
  }
  return lib;
}

async function photo(width = 160, height = 100) {
  return sharp({
    create: { width, height, channels: 3, background: "#332244" },
  })
    .webp()
    .toBuffer();
}

test("all folders get covers beyond the first batch and reuse them after restart", async () => {
  const lib = library(25);
  const bytes = await photo();
  const calls: string[] = [];
  let active = 0,
    peak = 0;
  const load = async (url: string) => {
    calls.push(url);
    peak = Math.max(peak, ++active);
    await Bun.sleep(1);
    active--;
    return { url, type: "image/webp", body: bytes };
  };
  const store = mediaStore(lib, load);
  const before = lib.articles();
  await Promise.all([store.warm(), store.warm()]);
  expect(peak).toBeLessThanOrEqual(3);
  expect(
    new Set(calls.slice(0, 2).map((url) => new URL(url).hostname)).size,
  ).toBe(2);
  expect(calls).toHaveLength(50);
  expect(
    lib.db
      .query("SELECT COUNT(*) AS n FROM media WHERE url LIKE 'card:%'")
      .get(),
  ).toEqual({ n: 50 });
  const restarted = mediaStore(lib, load);
  await restarted.warm();
  for (const { image } of before) {
    expect((await restarted.thumbnail(image)).ok).toBeTrue();
    expect((await restarted.cached(image)).ok).toBeTrue();
  }
  expect(calls).toHaveLength(50);
  expect(lib.articles()).toEqual(before);
  lib.db.close();
});

test("one binary WebP serves concurrent thumbnails and the uncropped reader", async () => {
  const lib = openLibrary(":memory:");
  const body = await photo(1050, 900);
  let count = 0;
  const media = mediaStore(lib, async (url) => {
    count++;
    return { url, body, type: "application/octet-stream" };
  });
  const url = "https://example.org/photo";
  const [a, b, full] = await Promise.all([
    media.thumbnail(url),
    media.thumbnail(url),
    media.cached(url),
  ]);
  const bytes = await a.bytes();
  expect(await b.bytes()).toEqual(bytes);
  expect(await sharp(bytes).metadata()).toMatchObject({
    width: 800,
    height: 520,
    format: "webp",
  });
  expect(await sharp(await full.bytes()).metadata()).toMatchObject({
    width: 1050,
    height: 900,
  });
  expect(count).toBe(1);
  lib.db.close();
});

test("simple vectors become WebP and rejected files do not trigger repeated downloads", async () => {
  const lib = openLibrary(":memory:");
  const calls: string[] = [];
  const media = mediaStore(lib, async (url) => {
    calls.push(url);
    const unsafe = url.endsWith("external")
      ? '<image href="https://other.example/photo"/>'
      : "";
    const body = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="100%" height="100%"/>${unsafe}</svg>`,
    );
    return {
      url,
      body,
      type: url.endsWith("binary")
        ? "application/octet-stream"
        : "image/svg+xml",
    };
  });
  const result = await media.thumbnail("https://example.org/vector");
  expect(result.headers.get("content-type")).toBe("image/webp");
  expect((await sharp(await result.bytes()).metadata()).format).toBe("webp");
  for (const part of ["external", "binary", "external", "binary"]) {
    expect((await media.thumbnail("https://example.org/" + part)).status).toBe(
      404,
    );
  }
  expect(calls).toHaveLength(3);
  lib.db.close();
});

test("failed covers use only matching public uploads or a smaller rendition of the same animation", async () => {
  const lib = library(2);
  const links = lib.articles().map((a) => a.link);
  const paths = [
    "https://cdn.art.example/wp-content/uploads/pic.png",
    "https://cdn.art.example/wp-content/uploads/other.png?token=example",
    "https://travel.example/full/large.gif",
    "https://travel.example/full/different.gif",
  ];
  const update = lib.db.prepare("UPDATE articles SET image=? WHERE link=?");
  const names = [
    "https://art.example/0",
    "https://art.example/1",
    "https://travel.example/0",
    "https://travel.example/1",
  ];
  names.forEach((name, i) => update.run(paths[i]!, name));
  const body = await photo();
  const calls: string[] = [];
  const media = mediaStore(lib, async (url) => {
    calls.push(url);
    if (url.startsWith("https://cdn."))
      throw Object.assign(new Error("domain not found"), { code: "ENOTFOUND" });
    if (url.includes("/full/")) throw new Error("File too large");
    if (links.includes(url))
      return {
        url,
        type: "text/html",
        body: Buffer.from(
          '<meta property="og:image" content="/small/large.gif">',
        ),
      };
    return { url, type: "image/webp", body };
  });
  const result = await Promise.all(
    paths.map(async (url) => (await media.thumbnail(url)).status),
  );
  expect(result).toEqual([200, 404, 200, 404]);
  expect(calls).toContain("https://art.example/wp-content/uploads/pic.png");
  expect(calls).not.toContain(
    "https://art.example/wp-content/uploads/other.png",
  );
  expect(calls.filter((u) => u.includes("/small/"))).toEqual([
    "https://travel.example/small/large.gif",
  ]);
  lib.db.close();
});

test("a late metadata response cannot overwrite a moved story or paused subscription", async () => {
  const lib = library(1);
  lib.db
    .query("UPDATE articles SET image='',snippet='',published=?")
    .run(Date.now());
  const [moved, paused] = lib.articles();
  const pending = Promise.withResolvers<void>();
  let calls = 0;
  const media = mediaStore(lib, async (url) => {
    calls++;
    await pending.promise;
    return {
      url,
      type: "text/html",
      body: Buffer.from(
        '<meta property="og:image" content="/old.jpg"><meta name="description" content="Wrong story">',
      ),
    };
  });
  const task = media.prepare();
  expect(calls).toBe(2);
  lib.db.query("UPDATE feeds SET paused=1 WHERE id=?").run(paused.feedId);
  lib.db
    .query("UPDATE articles SET link='https://example.org/new' WHERE id=?")
    .run(moved.id);
  pending.resolve();
  await task;
  for (const row of lib.articles())
    expect(row).toMatchObject({ image: "", snippet: "" });
  lib.db.close();
});

test("an icon and article photo with the same address have independent image sizes", async () => {
  const lib = library(1);
  const body = await photo(450, 300);
  const media = mediaStore(lib, async (url) => ({
    url,
    type: "image/webp",
    body,
  }));
  const feed = lib.feeds()[0];
  const icon = await media.icon(feed);
  expect((await sharp(await icon.bytes()).metadata()).width).toBe(48);
  const cover = await media.cached(new URL("/favicon.ico", feed.site).href);
  expect((await sharp(await cover.bytes()).metadata()).width).toBe(450);
  lib.db.close();
});

test("metadata scans share a bounded pool and only consider the latest 60 active entries", async () => {
  const lib = library(65);
  const [first, second] = lib.feeds();
  lib.db.query("UPDATE feeds SET paused=1 WHERE id=?").run(second!.id);
  lib.db.exec(
    "UPDATE articles SET image='',snippet='',published=" + Date.now(),
  );
  const latest = lib
    .articles()
    .filter((a) => a.feedId === first!.id)
    .slice(0, 60);
  // A covered story takes one of the slots. Two articles with the same
  // publisher URL share one request.
  lib.db
    .query("UPDATE articles SET image=? WHERE id=?")
    .run("https://example.org/photo", latest[0]!.id);
  lib.db
    .query("INSERT INTO media VALUES(?,?,?,?)")
    .run(
      "card:https://example.org/photo",
      Buffer.from("photo"),
      "image/webp",
      Date.now(),
    );
  lib.db
    .query("UPDATE articles SET link=? WHERE id=?")
    .run(latest[1]!.link, latest[2]!.id);
  const calls: string[] = [];
  let active = 0,
    peak = 0;
  const media = mediaStore(lib, async (url) => {
    calls.push(url);
    peak = Math.max(peak, ++active);
    await Bun.sleep(1);
    --active;
    if (url === latest[3]!.link) throw Error("Connection interrupted");
    return {
      url,
      type: "text/html",
      body: Buffer.from('<meta name="description" content="Summary">'),
    };
  });
  await Promise.all([media.prepare(), media.prepare(), media.prepare()]);
  await media.prepare();
  expect(peak).toBe(3);
  expect(calls.sort()).toEqual(
    latest
      .filter((_, i) => i !== 0 && i !== 2)
      .map((a) => a.link)
      .sort(),
  );
  expect(lib.articles().filter((a) => a.snippet === "Summary")).toHaveLength(
    58,
  );
  lib.db.close();
});

test("fragment links share one metadata request and retain their original anchors", async () => {
  const lib = library(30);
  lib.db.exec(
    "UPDATE articles SET link='https://example.org/post#'||id, image='',snippet=''",
  );
  const before = lib.articles();
  const calls: string[] = [];
  const media = mediaStore(lib, async (url) => {
    calls.push(url);
    return {
      url,
      type: "text/html",
      body: Buffer.from('<meta name="description" content="One page">'),
    };
  });
  await Promise.all([media.prepare(), media.prepare()]);
  expect(calls).toEqual(["https://example.org/post"]);
  expect(lib.articles()).toEqual(
    before.map((article) => ({ ...article, snippet: "One page" })),
  );
  lib.db.close();
});

test("metadata never retains oversized publisher image URLs", async () => {
  const lib = library(1);
  lib.db.exec("UPDATE articles SET image='',snippet=''");
  const calls: string[] = [];
  const media = mediaStore(lib, async (url) => {
    calls.push(url);
    return {
      url,
      type: "text/html",
      body: Buffer.from(
        '<meta property="og:image" content="/' +
          "x".repeat(4096) +
          '"><meta name="description" content="Story">',
      ),
    };
  });
  await media.prepare();
  await media.prepare();
  expect(calls).toHaveLength(2);
  for (const item of lib.articles())
    expect(item).toMatchObject({ image: "", snippet: "Story" });
  lib.db.close();
});

test("upgrading the publication index preserves tied entries and saved state", () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-index-"));
  const path = join(dir, "test.sqlite");
  let lib = openLibrary(path);
  try {
    const url = "https://example.org/feed";
    const [id] = lib.subscribe([
      { title: "Example", site: "", folder: "Reader", url },
    ]);
    lib.saveFeed(
      id!,
      parseFeed(
        "<rss><channel><item><link>/one</link></item><item><link>/two</link></item></channel></rss>",
        url,
      ),
    );
    lib.db.exec(
      "UPDATE articles SET seen=1,opened=2,saved=3; DROP INDEX IF EXISTS by_publication; CREATE INDEX IF NOT EXISTS latest ON articles(published DESC)",
    );
    const before = lib.articles();
    lib.db.close();
    lib = openLibrary(path);
    expect(lib.articles()).toEqual(before);
    expect(
      lib.db
        .query(
          "SELECT name FROM pragma_index_info('by_publication') ORDER BY seqno",
        )
        .all(),
    ).toEqual([{ name: "published" }, { name: "id" }]);
    expect(
      lib.db
        .query(
          "SELECT 1 FROM sqlite_master WHERE type='index' AND name='latest'",
        )
        .get(),
    ).toBeNull();
  } finally {
    lib.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
