import { expect, test } from "bun:test";
import { load } from "cheerio";
import sharp from "sharp";
import { openLibrary } from "../src/db";
import { mediaStore } from "../src/media";
import { articleHtml } from "../src/parse";
import { failPhoto, preparePhoto, showPhoto } from "../web/photos";

const site = "https://photos.example/";
async function library(html: string, cover = "") {
  const lib = openLibrary(":memory:");
  const [feedId] = lib.subscribe([
    { title: "Coast", url: site + "rss", site, folder: "Art" },
  ]);
  lib.db
    .query(
      "INSERT INTO articles(feedId,title,link,published,image,snippet,body,canonical) VALUES(?,?,?,?,?,?,?,?)",
    )
    .run(feedId!, "Tide", site, 1, cover, "", articleHtml(html, site).body, "");
  const cache = async (name: string, width: number, height: number) =>
    lib.db.query("INSERT INTO media VALUES (?,?,?,?)").run(
      site + name,
      await sharp({
        create: { width, height, channels: 3, background: "#456" },
      })
        .webp()
        .toBuffer(),
      "image/webp",
      Date.now(),
    );
  return { lib, id: lib.articles()[0]!.id, cache };
}

test("articles arrive with the real dimensions of cached photos and never wait for others", async () => {
  const { lib, id, cache } = await library(
    `<p>Text</p><img src="plain.jpg"><img src="wrong.jpg" width="600" height="600">
     <img src="later.jpg"><img src="stated.jpg" width="640" height="480">`,
    site + "cover.jpg",
  );
  await cache("plain.jpg", 900, 1200);
  await cache("wrong.jpg", 1200, 600);
  await cache("cover.jpg", 1200, 675);
  const media = mediaStore(lib, () => {
    throw new Error("Opening an article must not start a download");
  });
  const story = (await media.story(id))!;
  expect(story).toMatchObject({
    embeddedCover: false,
    cover: { width: 1200, height: 675 },
  });
  const photos = load(story.body)("img").toArray();
  expect(photos.map((p) => [p.attribs.width, p.attribs.height])).toEqual([
    ["900", "1200"],
    ["600", "300"],
    [undefined, undefined],
    ["640", "480"],
  ] as string[][]);
  expect(photos[1]!.attribs.style).toBe("aspect-ratio:600/300");
  expect(photos[2]!.attribs.style).toBeUndefined();
  lib.db.close();
});

test("photos known to be unavailable take no space but keep their place in the story", async () => {
  const { lib, id } = await library(
    '<p>One</p><img src="gone.jpg"><p>Two</p>',
    site + "missing.jpg",
  );
  const media = mediaStore(lib, async () => {
    throw new Error("HTTP 404");
  });
  expect((await media.story(id))!.cover).toBeUndefined();
  expect((await media.story(id))!.body).not.toContain("hidden");
  await media.cached(site + "gone.jpg");
  await media.cached(site + "missing.jpg");
  const story = (await media.story(id))!;
  expect(story.cover).toBeNull();
  const $ = load(story.body, {}, false);
  expect($("img[hidden]")).toHaveLength(1);
  expect($.root().children()).toHaveLength(3);
  lib.db.close();
});

function photo(top: number, width?: number) {
  const attributes = new Set(width ? ["width", "role"] : ["role"]);
  return {
    dataset: {} as Record<string, string>,
    complete: false,
    naturalWidth: 900,
    naturalHeight: 1200,
    width: width ?? 0,
    height: 0,
    hidden: false,
    src: "/api/images/1/a",
    hasAttribute: (name: string) => attributes.has(name),
    removeAttribute: (name: string) => attributes.delete(name),
    closest: () => null,
    getBoundingClientRect: () => ({ top }),
    decode: async () => {},
  } as unknown as HTMLImageElement;
}
const scroller = {
  getBoundingClientRect: () => ({ bottom: 800 }),
} as unknown as Element;

test("a photo only takes its own shape while it is below the screen", async () => {
  const visible = photo(300);
  const below = photo(900);
  const sized = photo(900, 640);
  for (const item of [visible, below, sized]) {
    preparePhoto(item);
    expect(item.dataset.photo).toBe("pending");
    await showPhoto(item, scroller);
    expect(item.dataset.photo).toBe("shown");
  }
  expect([visible.width, visible.height]).toEqual([0, 0]);
  expect([below.width, below.height]).toEqual([900, 1200]);
  expect(sized.width).toBe(640);
});

test("a broken photo keeps its frame on screen and disappears below it", async () => {
  const visible = photo(300);
  const below = photo(900);
  for (const item of [visible, below]) {
    preparePhoto(item);
    failPhoto(item, scroller);
    // The replacement icon also fires a load event.
    await showPhoto(item, scroller);
    expect(item.dataset.photo).toBe("failed");
  }
  expect(visible.hidden).toBeFalse();
  expect(visible.src).toStartWith("data:image/svg+xml,");
  expect(visible.hasAttribute("role")).toBeFalse();
  expect(below.hidden).toBeTrue();
});
