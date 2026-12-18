import { load } from "cheerio";
import sanitize from "sanitize-html";
import { download, webUrl } from "./network";

const plain = (value: string) => load(value).text().replace(/\s+/g, " ").trim();
export type Subscription = {
  title: string;
  url: string;
  site: string;
  folder: string;
};

export function outlines(xml: string) {
  const $ = load(xml, { xml: true });
  const entries = new Map<string, Subscription>();
  $("outline[xmlUrl]").each((_, el) => {
    const node = $(el),
      folder = node.parents("outline").first();
    const url = webUrl(node.attr("xmlUrl"));
    if (!url || entries.has(url)) return;
    entries.set(url, {
      url,
      site: webUrl(node.attr("htmlUrl")),
      title: (
        node.attr("title") ||
        node.attr("text") ||
        new URL(url).hostname
      ).slice(0, 200),
      folder: (folder.attr("title") || folder.attr("text") || "Unsorted")
        .trim()
        .slice(0, 80),
    });
  });
  return [...entries.values()];
}

export function exportOpml(feeds: Subscription[]) {
  const escape = (x: string) =>
    x
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  const body = [...new Set(feeds.map((f) => f.folder))].map((name) => {
    const nodes = feeds
      .filter((f) => f.folder === name)
      .map(
        (f) =>
          `<outline type="rss" text="${escape(f.title)}" xmlUrl="${escape(f.url)}" htmlUrl="${escape(f.site)}"/>`,
      );
    return `<outline text="${escape(name)}">${nodes.join("")}</outline>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>Folio subscriptions</title></head><body>${body.join("")}</body></opml>`;
}

export const photoLimit = 40;
function photoUrl(base: string, ...sources: (string | undefined)[]) {
  for (const source of sources) {
    const url = webUrl(source, base);
    if (
      url &&
      url.length <= 4096 &&
      !/(?:^|[./])(?:pixel|tracker|gravatar|feedburner|1x1)(?:$|[./?])/i.test(
        url,
      )
    )
      return url;
  }
  return "";
}

function articleHtml(html: string, base: string) {
  let photoCount = 0;
  let firstImage = "";
  const discard = () => ({ tagName: "span", attribs: {} });
  const pixels = (value = "") =>
    /^\d{1,5}(?:px)?$/i.test(value) ? Number.parseInt(value, 10) : NaN;
  const body = sanitize(html.slice(0, 180_000), {
    allowedTags: [
      "p",
      "br",
      "blockquote",
      "strong",
      "em",
      "b",
      "i",
      "pre",
      "code",
      "li",
      "ol",
      "ul",
      "h2",
      "h3",
      "h4",
      "a",
      "figure",
      "figcaption",
      "folio-image",
    ],
    allowedAttributes: {
      a: ["href", "target", "rel"],
      "folio-image": ["data-url", "alt", "width", "height"],
    },
    allowedSchemes: ["http", "https"],
    transformTags: {
      a: (_, a) => ({
        tagName: "a",
        attribs: {
          href: webUrl(a.href, base, true),
          target: "_blank",
          rel: "noreferrer noopener",
        },
      }),
      // Only our image transform may create these inert placeholders. URLs
      // become authenticated local paths when a reader opens the article.
      "folio-image": discard,
      img: (_, a) => {
        const width = pixels(a.width);
        const height = pixels(a.height);
        if (photoCount >= photoLimit || width <= 40 || height <= 40)
          return discard();
        const src = photoUrl(
          base,
          a["data-src"],
          a["data-lazy-src"],
          a.src,
          (a["data-srcset"] || a.srcset)?.trim().split(/[\s,]/)[0],
        );
        if (!src) return discard();
        firstImage ||= src;
        photoCount++;
        const attribs: Record<string, string> = {
          "data-url": src,
          alt: (a.alt || "").slice(0, 500),
        };
        if (width <= 12000 && height <= 12000) {
          attribs.width = String(width);
          attribs.height = String(height);
        }
        return { tagName: "folio-image", attribs };
      },
    },
    exclusiveFilter: (frame) =>
      frame.tag === "a" && !frame.attribs.href ? "excludeTag" : false,
  }).trim();
  return { body, firstImage };
}

// Only render and sanitize the entries that fit the per-feed retention window.
// Look at dates before trimming. Some publishers send their oldest posts first.
export const articleLimit = 300;

function newest<T extends { published: number }>(entries: T[]) {
  if (entries.length <= articleLimit) return entries;
  entries.sort((a, b) => b.published - a.published);
  if (entries[articleLimit - 1]!.published)
    return entries.slice(0, articleLimit);
  // With no dates we cannot infer direction. Sample both ends of the feed.
  const dated = entries.findIndex((entry) => !entry.published);
  const tail = Math.ceil((articleLimit - dated) / 2);
  return [...entries.slice(0, articleLimit - tail), ...entries.slice(-tail)];
}

export function parseFeed(xml: string, base: string) {
  const $ = load(xml, { xml: true });
  const channel = $("rss > channel, feed, rdf\\:RDF > channel").first();
  if (!channel.length) throw new Error("No RSS or Atom feed found");
  const site =
    webUrl(
      channel
        .children('link[rel="alternate"], link:not([rel])')
        .first()
        .attr("href") || channel.children("link").first().text(),
      base,
    ) || new URL(base).origin;
  const title =
    plain(channel.children("title").text()) || new URL(site).hostname;
  const now = Date.now();
  const candidates = $("item, entry")
    .toArray()
    .flatMap((el) => {
      const item = $(el);
      const field = (key: string) => item.children(key).first().text().trim();
      const guid = field("guid") || field("id");
      const href =
        item
          .children('link[rel="alternate"],link:not([rel])')
          .first()
          .attr("href") || field("link");
      // Opaque identifiers are not relative links.
      const link = webUrl(href, site, true) || webUrl(guid, undefined, true);
      if (!link) return [];
      const date = Date.parse(
        field("pubDate") ||
          field("published") ||
          field("updated") ||
          field("dc\\:date"),
      );
      const published = Number.isFinite(date) ? Math.min(date, now) : 0;
      return [{ item, field, link, guid, published }];
    });
  const items = newest(candidates).map(
    ({ item, field, link, guid, published }) => {
      const content = item.children("content");
      const html =
        field("content\\:encoded") ||
        (content.attr("type") === "xhtml"
          ? content.html()
          : field("content")) ||
        field("description") ||
        field("summary");
      const dom = load(html.slice(0, 180_000));
      const { body, firstImage } = articleHtml(html, link);
      const image = photoUrl(
        link,
        item
          .find(
            'media\\:content:not([medium="video"]):not([type^="video"]), enclosure[type^="image"]',
          )
          .first()
          .attr("url"),
        firstImage,
        item.find("media\\:thumbnail").first().attr("url"),
      );
      dom("script,style,noscript").remove();
      const snippet = dom
        .text()
        .replace(/\s+/g, " ")
        .replace(/\[\s*Read More\s*\]|The post .*? appeared first on .+$/gi, "")
        .trim()
        .slice(0, 450);
      const name =
        plain(field("title")) ||
        snippet.slice(0, 100) ||
        new URL(link).hostname;
      return {
        title: name.slice(0, 450),
        link,
        guid,
        body,
        snippet: snippet === "Comments" ? "" : snippet,
        image,
        published,
      };
    },
  );
  return { title, site, items, url: base };
}

export async function fetchFeed(
  url: string,
  discover = true,
): Promise<ReturnType<typeof parseFeed>> {
  const result = await download(url, 10_000_000);
  const text = result.body.toString("utf8");
  if (
    discover &&
    /<html[\s>]/i.test(text.slice(0, 1200)) &&
    !/<(rss|feed)[\s>]/i.test(text.slice(0, 1200))
  ) {
    const $ = load(text);
    const next = webUrl(
      $(
        'link[rel~="alternate"][type*="rss"],link[rel~="alternate"][type*="atom"]',
      )
        .first()
        .attr("href"),
      result.url,
    );
    if (next && next !== url) return fetchFeed(next, false);
  }
  return { ...parseFeed(text, result.url), url };
}
