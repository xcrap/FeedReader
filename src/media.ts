import sharp from "sharp";
import { load } from "cheerio";
import { download, webUrl } from "./network";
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

export function mediaStore(lib: Library) {
  const active = new Map<string, Promise<Response>>();
  async function resolve(url: string, icon: boolean) {
    const result = await download(url, 9_000_000);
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
      .query<{ bytes: Buffer; type: string }, [string]>(
        "SELECT bytes,type FROM media WHERE url=?",
      )
      .get(url);
    const response = (data: { bytes: Buffer; type: string }) =>
      new Response(new Uint8Array(data.bytes), {
        headers: {
          "Content-Type": data.type,
          "Cache-Control": "private, max-age=86400",
          "X-Content-Type-Options": "nosniff",
        },
      });
    if (hit) return response(hit);
    if (active.has(url)) return (await active.get(url)!).clone();
    const task = resolve(url, icon)
      .then((file) => {
        lib.db
          .query("INSERT OR REPLACE INTO media VALUES (?,?,?,?)")
          .run(url, file.bytes, file.type, Date.now());
        return response(file);
      })
      .catch(() => new Response(null, { status: 404 }))
      .finally(() => active.delete(url));
    active.set(url, task);
    return task;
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
  return { cached, icon, prepare };
}
