import { expect, test } from "bun:test";
import { load } from "cheerio";
import sharp from "sharp";
import { reader } from "../src/app";
import { digest } from "../src/auth";
import { openLibrary } from "../src/db";
import { mediaStore } from "../src/media";
import { parseFeed } from "../src/parse";

const feed = {
  title: "Photography",
  site: "https://photopixels.example/",
  url: "https://photopixels.example/rss",
  folder: "Art",
};
function entry(html: string, media = "") {
  return parseFeed(
    `<rss><channel><item><title>Winter</title><link>${feed.site}winter/</link>
    ${media}<description><![CDATA[${html}]]></description></item></channel></rss>`,
    feed.url,
  );
}

test("reader serves only the photos belonging to the authenticated article", async () => {
  const lib = openLibrary(":memory:");
  const [feedId] = lib.subscribe([feed]);
  const parsed = entry(`
    <p>Before</p>
    <figure>
      <img src="/pixel.gif" data-src="snow.jpg?w=600&amp;h=300" width="600" height="300"
           onerror="bad()" alt="Snow &amp; ice &quot;&gt;&lt;script&gt;">
      <figcaption>North coast</figcaption>
    </figure>
    <p>After</p>
    <img data-lazy-src="//cdn.example/mountain.png" alt="Summit">
  `);
  const url = feed.site + "winter/snow.jpg?w=600&h=300";
  expect(parsed.items[0]?.image).toBe(url);
  lib.saveFeed(feedId!, parsed);
  const [article] = lib.articles();
  const id = article!.id;
  const origin = "https://reader.example.org";
  const email = "reader@example.org";
  const { app } = reader(lib, {
    ALLOWED_EMAIL: email,
    AUTH_PUBLIC_URL: origin,
  });
  lib.db
    .query("INSERT INTO sessions VALUES (?,?,?)")
    .run(digest("example"), Date.now() + 5000, email);
  const headers = { cookie: "__Host-feedreader-session=example", origin };
  const request = (path: string) => app.request(path, { headers });
  const result = await request("/api/articles/" + id);
  expect(result.status).toBe(200);
  const data = (await result.json()) as {
    body: string;
    embeddedCover: boolean;
  };
  expect(Object.keys(data).sort()).toEqual(["body", "embeddedCover"]);
  expect(data.embeddedCover).toBeTrue();
  const $ = load(data.body, {}, false);
  expect($("img")).toHaveLength(2);
  expect($("figure").prev().text()).toBe("Before");
  expect($("figure").next().text()).toBe("After");
  expect($("figcaption").text()).toBe("North coast");
  expect($("script, [onerror], [data-url], feedreader-image")).toHaveLength(0);
  expect(data.body).not.toContain(".example");
  expect($("figure img").attr("alt")).toBe('Snow & ice "><script>');
  expect($("figure img").attr("width")).toBe("600");
  expect($("img[loading=eager][decoding=async]")).toHaveLength(2);
  expect($("img").first().attr("fetchpriority")).toBe("high");
  const library = async () =>
    (await (await request("/api/library")).json()) as {
      articles: { image: boolean; imageVersion: string }[];
    };
  const version = (await library()).articles[0]!.imageVersion;
  expect(version).toBe(Bun.hash(url).toString(36));
  lib.db
    .query("INSERT INTO media VALUES (?,?,?,?)")
    .run("card:" + url, Buffer.from("thumbnail"), "image/webp", Date.now());
  const cardPath = `/api/images/${id}?size=card&v=${version}`;
  const card = await request(cardPath);
  expect(card.headers.get("Cache-Control")).toBe(
    "private, no-cache, must-revalidate",
  );
  expect(await card.text()).toBe("thumbnail");
  const tag = card.headers.get("ETag")!;
  expect(tag).toMatch(/^"[0-9a-z]+"$/);
  const conditional = () =>
    app.request(cardPath, {
      headers: { ...headers, "If-None-Match": '"old", W/' + tag },
    });
  const unchanged = await conditional();
  expect(unchanged.status).toBe(304);
  expect(unchanged.headers.get("ETag")).toBe(tag);
  expect(await unchanged.text()).toBe("");
  expect(
    (await app.request(cardPath, { headers: { "If-None-Match": tag } })).status,
  ).toBe(401);
  lib.db
    .query("UPDATE media SET bytes=? WHERE url=?")
    .run(Buffer.from("updated"), "card:" + url);
  const updated = await conditional();
  expect(updated.status).toBe(200);
  expect(updated.headers.get("ETag")).not.toBe(tag);
  expect(await updated.text()).toBe("updated");
  const path = $("figure img").attr("src")!;
  expect(path).toMatch(/^\/api\/images\/\d+\/[a-z0-9]+$/);
  expect((await app.request(path)).status).toBe(401);
  expect((await request("/api/images/" + id + "/unknown")).status).toBe(404);
  expect(
    (await request("/api/images/" + id + "/https%3A%2F%2Fexample.org")).status,
  ).toBe(404);
  expect((await request("/api/articles/999")).status).toBe(404);
  lib.db
    .query("INSERT INTO media VALUES (?,?,?,?)")
    .run(url, Buffer.from("cached"), "image/webp", Date.now());
  const response = await request(path);
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe("image/webp");
  expect(await response.text()).toBe("cached");
  expect(lib.articles()[0]).toMatchObject({ seen: 0, opened: 0 });

  lib.saveFeed(feedId!, entry('<img src="replacement.jpg">'));
  expect((await conditional()).status).toBe(404);
  expect((await library()).articles[0]!.imageVersion).not.toBe(version);
  for (const size of ["card", "full"]) {
    const stale = await request(`/api/images/${id}?size=${size}&v=${version}`);
    expect(stale.status).toBe(404);
  }
  expect((await request(path)).status).toBe(404);
  lib.db.close();
});

test("image markup is bounded and ignores tiny or unsafe sources and fake placeholders", () => {
  const malformed = entry(`
    <feedreader-image data-url="https://invalid.example/fake"></feedreader-image>
    <img src="javascript:bad()"><img src="data:image/svg+xml,bad">
    <img src="https://user:pass@example.org/img"><img src="file:///tmp/image">
    <img src="/tracker.gif"><img src="visitor.png" height="1">
    <img src="tiny.jpg" width="5px"><img src="pixel.gif">
    <a href="#details">Details</a>
    <img srcset="first.jpg 1x, large.jpg 2x">
    ${'<img src="other.jpg">'.repeat(80)}
  `).items[0]!;
  expect(malformed.image).toBe(feed.site + "winter/first.jpg");
  expect(malformed.body).not.toMatch(
    /invalid|bad|tmp|pass|tracker|visitor|tiny|pixel\.gif/,
  );
  expect(malformed.body).toContain(feed.site + "winter/#details");
  expect(malformed.body.match(/<feedreader-image /g)).toHaveLength(40);
});

test("distinct cover photos and older text only entries remain available", () => {
  const lib = openLibrary(":memory:");
  const [feedId] = lib.subscribe([feed]);
  const cover = '<enclosure type="image/jpeg" url="/cover.jpg"/>';
  lib.saveFeed(feedId!, entry('<img src="inset.jpg">', cover));
  const { id } = lib.articles()[0]!;
  const media = mediaStore(lib);
  expect(media.article(id)?.embeddedCover).toBeFalse();
  lib.saveFeed(feedId!, entry("<p>Text only</p>", cover));
  expect(media.article(id)).toMatchObject({
    body: "<p>Text only</p>",
    embeddedCover: false,
  });
  lib.db.close();
});

test("photo requests share downloads, limit concurrency and return separate usable responses", async () => {
  const lib = openLibrary(":memory:");
  const body = await sharp({
    create: { width: 120, height: 90, channels: 3, background: "#333" },
  })
    .png()
    .toBuffer();
  let running = 0,
    peak = 0,
    calls = 0;
  const media = mediaStore(lib, async (url) => {
    calls++;
    peak = Math.max(peak, ++running);
    await Bun.sleep(1);
    running--;
    return { url, body, type: "image/png" };
  });
  const fetchPhoto = async (id: number) => {
    const response = await media.cached(feed.site + id + ".png");
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect((await response.bytes()).length).toBeGreaterThan(0);
  };
  await Promise.all([0, 0, 1, 2, 3, 4, 5, 6, 7].map(fetchPhoto));
  await fetchPhoto(0);
  expect(calls).toBe(8);
  expect(peak).toBeLessThanOrEqual(6);
  lib.db.close();
});
