import { expect, test } from "bun:test";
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
