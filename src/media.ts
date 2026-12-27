import sharp from "sharp";
import { load } from "cheerio";
import { download, webUrl } from "./network";
import { photoLimit, photoUrl } from "./parse";
import type { Library, Feed } from "./db";
import { pool } from "./sync";

// A 304 saves the transfer without letting the HTTP cache skip the session
// and article checks. Offline access is managed separately by the worker.
export function privateImage(
  file: { bytes: Uint8Array; type: string } | null,
  ifNoneMatch?: string,
) {
  if (!file) return new Response(null, { status: 404 });
  const etag = '"' + Bun.hash(file.bytes).toString(36) + '"';
  const headers = {
    "Content-Type": file.type,
    "Cache-Control": "private, no-cache, must-revalidate",
    "X-Content-Type-Options": "nosniff",
    ETag: etag,
  };
  if (
    ifNoneMatch?.split(",").some((tag) => {
      const value = tag.trim();
      return value === "*" || value === etag || value === "W/" + etag;
    })
  )
    return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(file.bytes), { headers });
}

async function preview(link: string, fetchPage: typeof download) {
  const { body, url, type } = await fetchPage(link, 2_500_000);
  if (type !== "text/html") return;
  const $ = load(body.toString());
  const image = photoUrl(
    url,
    $('meta[property="og:image"],meta[name="twitter:image"]')
      .first()
      .attr("content"),
  );
  const snippet = (
    $('meta[property="og:description"],meta[name="description"]')
      .first()
      .attr("content") || ""
  ).slice(0, 450);
  return { image, snippet };
}

// Only publish local paths. The key identifies a specific image within this
// article, so a feed refresh cannot silently swap photos under a cached URL.
function inlinePhotos(id: number, body: string, cover: string) {
  const sources = new Map<string, string>();
  let embeddedCover = false;
  if (!body.includes("<feedreader-image"))
    return { body, embeddedCover, image: cover, sources };
  const $ = load(body, {}, false);
  $("feedreader-image").each((_, node) => {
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
      loading: "eager",
      fetchpriority: sources.size <= 2 ? "high" : "low",
      decoding: "async",
    });
    for (const dimension of ["width", "height"]) {
      const value = placeholder.attr(dimension);
      if (value && /^\d{1,5}$/.test(value)) image.attr(dimension, value);
    }
    placeholder.replaceWith(image);
  });
  return { body: $.html(), embeddedCover, image: cover, sources };
}

export function mediaStore(lib: Library, loadImage = download) {
  // A single open article can request many photos. Parse its markup once.
  // Full article image requests look up the feed first, then the extracted
  // story. Keep one of each so alternating lookups do not reparse both.
  const recent = new Map<
    boolean,
    {
      id: number;
      body: string;
      image: string;
      result: ReturnType<typeof inlinePhotos>;
    }
  >();
  function article(id: number, full = false) {
    if (!Number.isSafeInteger(id) || id < 1) return;
    const row = lib.db
      .query<{ body: string; image: string }, [number]>(
        full
          ? "SELECT s.body,a.image FROM articles a JOIN full_stories s ON s.id=a.id AND a.link=s.link WHERE a.id=?"
          : "SELECT body,image FROM articles WHERE id=?",
      )
      .get(id);
    if (!row) return;
    const last = recent.get(full);
    if (last?.id === id && last.body === row.body && last.image === row.image)
      return last.result;
    const result = inlinePhotos(id, row.body, row.image);
    recent.set(full, { id, ...row, result });
    return result;
  }

  type Media = { bytes: Buffer; type: string };
  const active = new Map<string, Promise<Media | null>>();
  // Limit concurrent image downloads and decodes across reader requests.
  let photoSlots = 6;
  const waiting: (() => void)[] = [];
  async function withSlot(job: () => Promise<Media>) {
    if (photoSlots) photoSlots--;
    else await new Promise<void>((ready) => waiting.push(ready));
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else photoSlots++;
    }
  }
  async function loadPhoto(url: string, icon: boolean) {
    try {
      return await loadImage(url, 9_000_000);
    } catch (error) {
      if (icon) throw error;
      const source = new URL(url);
      const code = (error as NodeJS.ErrnoException)?.code;
      const oversized =
        error instanceof Error && error.message === "File too large";
      if (code !== "ENOTFOUND" && !oversized) throw error;
      const article = lib.db
        .query<{ link: string }, [string]>(
          "SELECT link FROM articles WHERE image=? AND link<>'' LIMIT 1",
        )
        .get(url);
      if (!article) throw error;
      const site = new URL(article.link);
      // Some WordPress feeds still link to a retired CDN for public uploads.
      if (
        code === "ENOTFOUND" &&
        source.hostname === "cdn." + site.hostname &&
        !source.search &&
        source.pathname.startsWith("/wp-content/uploads/")
      )
        return loadImage(new URL(source.pathname, site.origin).href, 9_000_000);
      // Large animations can have a smaller version in the page metadata.
      // Only accept a rendition of the same file on the same host.
      if (oversized && source.pathname.endsWith(".gif")) {
        const page = await loadImage(article.link, 2_500_000);
        if (page.type !== "text/html") throw error;
        const $ = load(page.body.toString());
        const alt = webUrl(
          $('meta[property="og:image"]').first().attr("content"),
          page.url,
        );
        if (alt && alt !== url) {
          const next = new URL(alt);
          if (
            next.origin === source.origin &&
            next.pathname.split("/").pop() === source.pathname.split("/").pop()
          )
            return loadImage(alt, 9_000_000);
        }
      }
      throw error;
    }
  }
  async function resolve(url: string, icon: boolean) {
    const result = await loadPhoto(url, icon);
    if (icon && result.type.includes("icon"))
      return { bytes: result.body, type: "image/x-icon" };
    // Some publishers send WebP files as generic binary data. Verify the
    // container before decoding. Never serve a publisher's SVG directly.
    const binaryWebp =
      result.type === "application/octet-stream" &&
      result.body.toString("ascii", 0, 4) === "RIFF" &&
      result.body.toString("ascii", 8, 12) === "WEBP";
    const vector =
      result.type === "image/svg+xml" &&
      result.body.length <= 256_000 &&
      !/<!|<script|<foreignObject|<image|<use|href\s*=|@import|url\(\s*[^#]/i.test(
        result.body.toString(),
      );
    if (
      !binaryWebp &&
      !vector &&
      !/^image\/(jpeg|png|avif|gif|webp|jpg)$/.test(result.type)
    )
      throw new Error("Not an image");
    const file = sharp(result.body, {
      limitInputPixels: vector ? 4_000_000 : 36_000_000,
    });
    const { width, height, format } = await file.metadata();
    if ((format === "svg" && !vector) || (binaryWebp && format !== "webp"))
      throw new Error("Invalid image");
    if (!icon && (width < 100 || height < 70)) throw new Error("Small image");
    const bytes = await file
      .rotate()
      .resize({
        width: icon ? 48 : 1200,
        height: icon ? 48 : 3200,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer();
    return { bytes, type: "image/webp" };
  }
  const lookup = lib.db.query<Media, [string]>(
    "SELECT bytes,type FROM media WHERE url=?",
  );
  const save = lib.db.query("INSERT OR REPLACE INTO media VALUES (?,?,?,?)");
  const retryAfter = new Map<string, number>();
  function stored(
    key: string,
    create: () => Promise<Media | null>,
  ): Promise<Media | null> {
    const hit = lookup.get(key);
    if (hit) return Promise.resolve(hit);
    const running = active.get(key);
    if (running) return running;
    if ((retryAfter.get(key) ?? 0) > Date.now()) return Promise.resolve(null);
    const task = create()
      .then((file) => {
        if (file) save.run(key, file.bytes, file.type, Date.now());
        return file;
      })
      .catch(() => {
        if (retryAfter.size >= 3000)
          retryAfter.delete(retryAfter.keys().next().value!);
        retryAfter.set(key, Date.now() + 10 * 60_000);
        return null;
      })
      .finally(() => active.delete(key));
    active.set(key, task);
    return task;
  }
  function original(url: string, icon = false) {
    // Favicons are tiny and accept different file formats. They must not
    // replace a full article photo served at the same address.
    return stored(icon ? "icon:" + url : url, () =>
      withSlot(() => resolve(url, icon)),
    );
  }
  // Card images have a separate cache key. Reuse the full reader image, even
  // if it is still downloading, and do the smaller crop only once per URL.
  function card(url: string) {
    return stored("card:" + url, async () => {
      const full = await original(url);
      if (!full) return null;
      return withSlot(async () => {
        const bytes = await sharp(full.bytes)
          .resize({
            width: 800,
            height: 520,
            fit: "cover",
            withoutEnlargement: true,
          })
          .webp({ quality: 76, effort: 3 })
          .toBuffer();
        return { bytes, type: "image/webp" };
      });
    });
  }
  // Publishers often omit photo dimensions. The cached file knows them, so the
  // reader can hold the exact space open. Never wait for a download here.
  async function measure(url: string) {
    const file = lookup.get(url);
    if (!file) {
      const failed = (retryAfter.get(url) ?? 0) > Date.now();
      return { failed, size: undefined };
    }
    const size = await sharp(file.bytes)
      .metadata()
      .then(({ width, height }) => ({ width, height }))
      .catch(() => undefined);
    return { failed: false, size };
  }
  async function photoFrames({
    body,
    sources,
  }: ReturnType<typeof inlinePhotos>) {
    if (!sources.size) return body;
    const $ = load(body, {}, false);
    await Promise.all(
      $("img")
        .toArray()
        .map(async (node) => {
          const photo = $(node);
          const key = photo.attr("src")!.split("/").pop()!;
          const { failed, size } = await measure(sources.get(key)!);
          // Keep the element. Saved reading positions count the blocks.
          if (failed) photo.attr("hidden", "");
          let width = Number(photo.attr("width"));
          let height = Number(photo.attr("height"));
          if (size) {
            width ||= size.width;
            height = Math.max(
              1,
              Math.round((width * size.height) / size.width),
            );
          }
          // An explicit ratio also holds when the publisher's numbers are off.
          if (width && height)
            photo.attr({
              width: String(width),
              height: String(height),
              style: `aspect-ratio:${width}/${height}`,
            });
        }),
    );
    return $.html();
  }
  async function story(id: number, full = false) {
    const row = article(id, full);
    if (!row) return;
    const { embeddedCover, image } = row;
    const body = await photoFrames(row);
    if (!image || embeddedCover) return { body, embeddedCover };
    const { failed, size } = await measure(image);
    return { body, embeddedCover, cover: failed ? null : size };
  }
  async function cached(url: string, ifNoneMatch?: string) {
    return privateImage(await original(url), ifNoneMatch);
  }
  async function thumbnail(url: string, ifNoneMatch?: string) {
    return privateImage(await card(url), ifNoneMatch);
  }
  async function icon(f: Feed, ifNoneMatch?: string) {
    const url = new URL("/favicon.ico", f.site || f.url).href;
    return privateImage(await original(url, true), ifNoneMatch);
  }

  // This queue belongs to the server, independent of the selected folder or
  // browser lifetime. Interleave feeds so each gets a first screen early.
  const missing = lib.db.query<{ image: string }, []>(
    `WITH ranked AS (
      SELECT image, published, row_number() OVER (
        PARTITION BY feedId ORDER BY seen, published DESC, id DESC
      ) AS position
      FROM articles WHERE image<>'' AND feedId IN (SELECT id FROM feeds WHERE paused=0)
    ), priority AS (
      SELECT image FROM ranked GROUP BY image
      ORDER BY min(position), max(published) DESC LIMIT 2400
    )
    SELECT image FROM priority
    WHERE NOT EXISTS (SELECT 1 FROM media WHERE url='card:'||priority.image)`,
  );
  function trim() {
    // Limit stored originals, cards and icons together by bytes. A count
    // limit could evict the same covers again on every refresh.
    lib.db.exec(`DELETE FROM media WHERE rowid IN (
        SELECT id FROM (
          SELECT rowid AS id, sum(length(bytes)) OVER (
            ORDER BY (url LIKE 'card:%') DESC, created DESC, rowid DESC
          ) AS bytesUsed
          FROM media
        ) WHERE bytesUsed > 384*1024*1024
      )`);
  }
  let warming: Promise<void> | undefined;
  let again = false;
  function warm() {
    if (warming) {
      again = true;
      return warming;
    }
    warming = (async () => {
      do {
        again = false;
        const jobs = missing
          .all()
          .filter(({ image }) => (retryAfter.get(image) ?? 0) <= Date.now());
        // Reserve half the slots for interactive requests.
        let completed = 0;
        await pool(jobs, 3, async ({ image }) => {
          await card(image);
          if (++completed % 100 === 0) trim();
        });
        if (jobs.length) trim();
      } while (again);
    })().finally(() => {
      warming = undefined;
    });
    return warming;
  }
  // Walk the publication index, stopping at 60 active entries before
  // excluding covers. The age cutoff also bounds scans of paused feeds.
  type Candidate = { id: number; link: string };
  const candidates = lib.db.query<Candidate, [number]>(`
    SELECT id, link FROM (
      SELECT a.id, a.link, a.image FROM articles a
      JOIN feeds f ON f.id=a.feedId
      WHERE f.paused=0 AND a.published>?
      ORDER BY a.published DESC, a.id DESC LIMIT 60
    ) WHERE link<>'' AND image=''`);
  const applyPreview = lib.db.query(`
    UPDATE articles SET image=?1,snippet=COALESCE(NULLIF(snippet,''),?2)
    WHERE id=?3 AND link=?4 AND image='' AND (?1<>'' OR (snippet='' AND ?2<>''))
    AND feedId IN (SELECT id FROM feeds WHERE paused=0)`);
  const previews = new Map<
    string,
    {
      expires: number;
      result?: Awaited<ReturnType<typeof preview>>;
    }
  >();
  async function preparePreviews() {
    let newCovers = false;
    const links = new Map<string, Candidate[]>();
    for (const row of candidates.all(Date.now() - 2 * 86400000)) {
      // Fragments identify distinct articles, but use the same HTTP resource.
      const resource = webUrl(row.link);
      if (!resource || resource.length > 4096) continue;
      const group = links.get(resource) ?? [];
      group.push(row);
      links.set(resource, group);
    }
    await pool([...links], 3, async ([link, group]) => {
      let entry = previews.get(link);
      if (!entry || entry.expires <= Date.now()) {
        try {
          const result = await preview(link, loadImage);
          entry = { result, expires: Date.now() + 6 * 3600000 };
        } catch {
          entry = { expires: Date.now() + 10 * 60000 };
        }
        previews.delete(link);
        if (previews.size >= 1200)
          previews.delete(previews.keys().next().value!);
        previews.set(link, entry);
      }
      if (entry.result)
        for (const row of group)
          if (
            applyPreview.run(
              entry.result.image,
              entry.result.snippet,
              row.id,
              row.link,
            ).changes &&
            entry.result.image
          )
            newCovers = true;
    });
    return newCovers;
  }
  // Refreshes can overlap their metadata phase. Share one pool and rescan
  // after a concurrent refresh so new arrivals are not skipped.
  let preparing: Promise<void> | undefined;
  let rescan = false;
  function prepare() {
    if (preparing) {
      rescan = true;
      return preparing;
    }
    lib.db
      .query("DELETE FROM media WHERE created<?")
      .run(Date.now() - 14 * 86400000);
    trim();
    preparing = (async () => {
      do {
        rescan = false;
        const [, newCovers] = await Promise.all([warm(), preparePreviews()]);
        if (newCovers) await warm();
      } while (rescan);
    })().finally(() => {
      preparing = undefined;
    });
    return preparing;
  }
  return { article, story, cached, thumbnail, icon, prepare, warm };
}
