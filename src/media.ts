import sharp from "sharp";
import { load } from "cheerio";
import { download, webUrl } from "./network";
import { photoLimit } from "./parse";
import type { Library, Article, Feed } from "./db";
import { pool } from "./sync";

async function preview(lib: Library, a: Article) {
  try {
    const { body, url, type } = await download(a.link, 2_500_000);
    if (type !== "text/html") return;
    const $ = load(body.toString());
    const image = webUrl(
      $('meta[property="og:image"],meta[name="twitter:image"]')
        .first()
        .attr("content"),
      url,
    );
    const snippet = (
      $('meta[property="og:description"],meta[name="description"]')
        .first()
        .attr("content") || ""
    ).slice(0, 450);
    lib.db
      .query(
        "UPDATE articles SET image=?,snippet=COALESCE(NULLIF(snippet,''),?) WHERE id=? AND image=''",
      )
      .run(image, snippet, a.id);
  } catch {
    /* Metadata is optional. */
  }
}

// Only publish local paths. The key identifies a specific image within this
// article, so a feed refresh cannot silently swap photos under a cached URL.
function inlinePhotos(id: number, body: string, cover: string) {
  const sources = new Map<string, string>();
  let embeddedCover = false;
  if (!body.includes("<folio-image")) return { body, embeddedCover, sources };
  const $ = load(body, {}, false);
  $("folio-image").each((_, node) => {
    const placeholder = $(node);
    const url = webUrl(placeholder.attr("data-url"));
    if (!url || sources.size >= photoLimit) {
      placeholder.remove();
      return;
    }
    const key = Bun.hash(url).toString(36);
    sources.set(key, url);
    if (url === cover) embeddedCover = true;
    const image = $("<img>").attr({
      src: `/api/images/${id}/${key}`,
      alt: placeholder.attr("alt") || "",
      loading: "lazy",
      decoding: "async",
    });
    for (const dimension of ["width", "height"]) {
      const value = placeholder.attr(dimension);
      if (value && /^\d{1,5}$/.test(value)) image.attr(dimension, value);
    }
    placeholder.replaceWith(image);
  });
  return { body: $.html(), embeddedCover, sources };
}

export function mediaStore(lib: Library, loadImage = download) {
  // A single open article can request many photos. Parse its markup once.
  let last:
    | {
        id: number;
        body: string;
        image: string;
        result: ReturnType<typeof inlinePhotos>;
      }
    | undefined;
  function article(id: number) {
    if (!Number.isSafeInteger(id) || id < 1) return;
    const row = lib.db
      .query<{ body: string; image: string }, [number]>(
        "SELECT body,image FROM articles WHERE id=?",
      )
      .get(id);
    if (!row) return;
    if (last?.id === id && last.body === row.body && last.image === row.image)
      return last.result;
    const result = inlinePhotos(id, row.body, row.image);
    last = { id, ...row, result };
    return result;
  }

  type Media = { bytes: Buffer; type: string };
  const active = new Map<string, Promise<Media | null>>();
  // Browsers can start every lazy image at once when sizes are unspecified.
  // Limit concurrent full image downloads and decodes across reader requests.
  let photoSlots = 6;
  const waiting: (() => void)[] = [];
  async function photo(url: string) {
    if (photoSlots) photoSlots--;
    else await new Promise<void>((ready) => waiting.push(ready));
    try {
      return await resolve(url, false);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else photoSlots++;
    }
  }
  async function resolve(url: string, icon: boolean) {
    const result = await loadImage(url, 9_000_000);
    if (icon && result.type.includes("icon"))
      return { bytes: result.body, type: "image/x-icon" };
    if (!/^image\/(jpeg|png|avif|gif|webp|jpg)$/.test(result.type))
      throw new Error("Not an image");
    const file = sharp(result.body, { limitInputPixels: 36_000_000 });
    const { width, height } = await file.metadata();
    if (!icon && (width < 100 || height < 70)) throw new Error("Small image");
    const bytes = await file
      .rotate()
      .resize({ width: icon ? 48 : 1200, withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    return { bytes, type: "image/webp" };
  }
  async function cached(url: string, icon = false) {
    const hit = lib.db
      .query<Media, [string]>("SELECT bytes,type FROM media WHERE url=?")
      .get(url);
    const response = (data: Media) =>
      new Response(new Uint8Array(data.bytes), {
        headers: {
          "Content-Type": data.type,
          "Cache-Control": "private, max-age=86400",
          "X-Content-Type-Options": "nosniff",
        },
      });
    if (hit) return response(hit);
    let task = active.get(url);
    if (!task) {
      task = (icon ? resolve(url, true) : photo(url))
        .then((file) => {
          lib.db
            .query("INSERT OR REPLACE INTO media VALUES (?,?,?,?)")
            .run(url, file.bytes, file.type, Date.now());
          return file;
        })
        .catch(() => null)
        .finally(() => active.delete(url));
      active.set(url, task);
    }
    const data = await task;
    return data ? response(data) : new Response(null, { status: 404 });
  }
  function icon(f: Feed) {
    return cached(new URL("/favicon.ico", f.site || f.url).href, true);
  }
  async function prepare() {
    lib.db
      .query("DELETE FROM media WHERE created<?")
      .run(Date.now() - 7 * 86400000);
    lib.db.exec(
      "DELETE FROM media WHERE rowid IN (SELECT rowid FROM media ORDER BY created DESC LIMIT -1 OFFSET 800)",
    );
    const recent = lib.articles().slice(0, 60);
    await pool(
      recent.filter((a) => !a.image && a.published > Date.now() - 2 * 86400000),
      4,
      (a) => preview(lib, a),
    );
    await pool(
      lib
        .articles()
        .filter((a) => a.image)
        .slice(0, 30),
      4,
      async (a) => {
        await cached(a.image);
      },
    );
  }
  return { article, cached, icon, prepare };
}
