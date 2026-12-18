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

function articleHtml(html: string, base: string) {
  return sanitize(html.slice(0, 180_000), {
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
      "figcaption",
    ],
    allowedAttributes: { a: ["href", "target", "rel"] },
    allowedSchemes: ["http", "https"],
    transformTags: {
      a: (_, a) => ({
        tagName: "a",
        attribs: {
          href: webUrl(a.href, base),
          target: "_blank",
          rel: "noreferrer noopener",
        },
      }),
    },
    exclusiveFilter: (frame) =>
      frame.tag === "a" && !frame.attribs.href ? "excludeTag" : false,
  }).trim();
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
  const items = $("item, entry")
    .slice(0, 80)
    .toArray()
    .flatMap((el) => {
      const item = $(el);
      const field = (key: string) => item.children(key).first().text().trim();
      const link = webUrl(
        item
          .children('link[rel="alternate"],link:not([rel])')
          .first()
          .attr("href") ||
          field("link") ||
          field("guid"),
        site,
      );
      if (!link) return [];
      const content = item.children("content");
      const html =
        field("content\\:encoded") ||
        (content.attr("type") === "xhtml"
          ? content.html()
          : field("content")) ||
        field("description") ||
        field("summary");
      const dom = load(html.slice(0, 180_000));
      const img = dom("img")
        .filter(
          (_, e) =>
            !/(pixel|tracker|gravatar|feedburner|1x1)/i.test(
              dom(e).attr("src") || "",
            ) && Number(dom(e).attr("width") ?? 100) > 40,
        )
        .first();
      const image = webUrl(
        item
          .find(
            'media\\:content:not([medium="video"]):not([type^="video"]), enclosure[type^="image"]',
          )
          .first()
          .attr("url") ||
          img.attr("data-src") ||
          img.attr("src") ||
          item.find("media\\:thumbnail").first().attr("url"),
        link,
      );
      const body = articleHtml(html, link);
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
      const published = Date.parse(
        field("pubDate") ||
          field("published") ||
          field("updated") ||
          field("dc\\:date"),
      );
      return [
        {
          title: name.slice(0, 450),
          link,
          body,
          snippet: snippet === "Comments" ? "" : snippet,
          image,
          published: Number.isFinite(published)
            ? Math.min(published, Date.now())
            : 0,
        },
      ];
    });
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
