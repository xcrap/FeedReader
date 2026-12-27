import { load } from "cheerio";
import sanitize from "sanitize-html";
import { download, webUrl, type Validators } from "./network";

const plain = (value: string) => load(value).text().replace(/\s+/g, " ").trim();

// For sanitized markup only. Inline emphasis can split a word. Keep it
// together while excluding attributes and separating adjacent paragraphs.
export function articleText(markup: string, separator = " ") {
  const text = markup
    .replace(/<\/?(?:a|strong|em|b|i|code|span)\b[^<>]*>/gi, "")
    .replace(/<[^<>]+>/g, separator);
  return text.includes("&") ? load(text, null, false).text() : text;
}

export function articleSnippet(text: string) {
  const snippet = text
    .replace(/\s+/g, " ")
    .replace(/\[\s*Read More\s*\]|The post .*? appeared first on .+$/gi, "")
    .trim()
    .slice(0, 450);
  return snippet === "Comments" ? "" : snippet;
}

export type Subscription = {
  title: string;
  url: string;
  site: string;
  folder: string;
};

export function outlineReport(xml: string, known: Subscription[] = []) {
  const $ = load(xml, {
    xml: { lowerCaseAttributeNames: true, lowerCaseTags: true },
  });
  const entries: Subscription[] = [];
  const key = (url: string) => url.replace(/^http:/, "https:");
  const seen = new Set(known.map((f) => key(f.url)));
  let duplicates = 0,
    invalid = 0;
  $("outline").each((_, el) => {
    const node = $(el);
    const raw = node.attr("xmlurl");
    if (raw === undefined && !/^(?:rss|atom)$/i.test(node.attr("type") || ""))
      return;
    const url = webUrl(raw);
    if (!url) {
      invalid++;
      return;
    }
    if (seen.has(key(url))) {
      duplicates++;
      return;
    }
    seen.add(key(url));
    const folder = node
      .parents("outline")
      .toArray()
      .reverse()
      .map((parent) =>
        ($(parent).attr("title") || $(parent).attr("text") || "").trim(),
      )
      .filter(Boolean)
      .join(" / ");
    entries.push({
      url,
      site: webUrl(node.attr("htmlurl")),
      title: (
        node.attr("title")?.trim() ||
        node.attr("text")?.trim() ||
        new URL(url).hostname
      ).slice(0, 200),
      folder: (folder || "Unsorted").slice(0, 80),
    });
  });
  return { entries, duplicates, invalid };
}

export function outlines(xml: string) {
  return outlineReport(xml).entries;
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
  return `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>FeedReader subscriptions</title></head><body>${body.join("")}</body></opml>`;
}

export const photoLimit = 40;
export function photoUrl(base: string, ...sources: (string | undefined)[]) {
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

export function articleHtml(html: string, base: string) {
  let photoCount = 0;
  let firstImage = "";
  // The sanitizer strips layout containers. Preserve word boundaries even
  // when the publisher used adjacent divs instead of paragraphs.
  let boundary = false;
  const separate = (tag: string) => {
    if (/^(p|br|h[234]|blockquote|pre|li|ol|ul|figure|figcaption)$/.test(tag))
      boundary = false;
    else if (
      /^(div|section|article|header|footer|aside|main|h[156]|hr|td|th|tr|dt|dd|noscript)$/.test(
        tag,
      )
    )
      boundary = true;
  };
  const discard = () => ({ tagName: "span", attribs: {} });
  const pixels = (value = "") =>
    /^\d{1,5}(?:px)?$/i.test(value) ? Number.parseInt(value, 10) : NaN;
  const body = sanitize(html.slice(0, 180_000), {
    onOpenTag: separate,
    onCloseTag: separate,
    textFilter(text) {
      if (!boundary) return text;
      boundary = false;
      return " " + text;
    },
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
      "feedreader-image",
    ],
    allowedAttributes: {
      a: ["href", "target", "rel"],
      "feedreader-image": ["data-url", "alt", "width", "height"],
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
      "feedreader-image": discard,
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
        return { tagName: "feedreader-image", attribs };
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

function articleFields(
  link: string,
  title: string,
  html: string,
  cover?: string,
  thumbnail?: string,
) {
  const { body, firstImage } = articleHtml(html, link);
  const image = photoUrl(link, cover, firstImage, thumbnail);
  const snippet = articleSnippet(articleText(body));
  const name = plain(title) || snippet.slice(0, 100) || new URL(link).hostname;
  return {
    title: name.slice(0, 450),
    link,
    body,
    snippet,
    image,
  };
}

export function parseFeed(xml: string, base: string) {
  const $ = load(xml, { xml: true });
  // Atom can use either a default namespace or an explicit prefix.
  const root = $.root().children().first();
  const prefix = root[0]?.name.match(/^([^:]+):feed$/)?.[1];
  if (
    prefix &&
    root.attr("xmlns:" + prefix) === "http://www.w3.org/2005/Atom"
  ) {
    root
      .find("*")
      .addBack()
      .each((_, node) => {
        if ("name" in node && node.name.startsWith(prefix + ":"))
          node.name = node.name.slice(prefix.length + 1);
      });
  }
  const channel = $("rss > channel, feed, rdf\\:RDF > channel").first();
  if (!channel.length) throw new Error("No RSS or Atom feed found");
  // The XML reader has already decoded entities. Escape Atom plain text
  // once before it goes through the HTML sanitizer or title extractor.
  const atom = channel.is("feed");
  function markup(node: typeof channel, literal?: (text: string) => void) {
    const type = node.attr("type")?.split(";")[0]?.trim().toLowerCase();
    if (type === "xhtml") return node.html() ?? "";
    const text = node.text().trim();
    if (!atom) return text;
    // Atom defaults to text. Keep accepting untyped HTML from publishers
    // sending a formatted fragment or a standalone image as the article.
    const implicitText =
      !type && !/^<img\b[^<>]*\bsrc\s*=|<\/[a-z][\w-]*\s*>/i.test(text);
    if (implicitText || type === "text" || type === "text/plain") {
      if (text) literal?.(text);
      return Bun.escapeHTML(text);
    }
    return text;
  }
  const channelBase = webUrl(channel.attr("xml:base"), base);
  const alternate = 'link[rel="alternate"], link:not([rel])';
  const siteLink = channel.children(alternate).first();
  const site =
    webUrl(
      siteLink.attr("href") || channel.children("link").first().text(),
      webUrl(siteLink.attr("xml:base"), channelBase || base) ||
        channelBase ||
        base,
    ) ||
    channelBase ||
    new URL(base).origin;
  const title =
    plain(markup(channel.children("title").first())) || new URL(site).hostname;
  const now = Date.now();
  const candidates = $("item, entry")
    .toArray()
    .flatMap((el) => {
      const item = $(el);
      const itemBase = webUrl(item.attr("xml:base"), channelBase || base);
      const field = (key: string) => item.children(key).first().text().trim();
      const guid = field("guid") || field("id");
      const selected = item.children(alternate).first();
      const href = selected.attr("href") || field("link");
      const linkBase = webUrl(
        selected.attr("xml:base"),
        itemBase || channelBase || base,
      );
      // Opaque identifiers are not relative links.
      const rssId = item.children("guid").first();
      const permalink =
        rssId.attr("isPermaLink")?.toLowerCase() !== "false"
          ? webUrl(rssId.text(), undefined, true)
          : "";
      const link =
        webUrl(href, linkBase || itemBase || channelBase || site, true) ||
        permalink;
      if (
        !link &&
        (!guid ||
          !item.children("title,description,content,summary,content\\:encoded")
            .length)
      )
        return [];
      const date = Date.parse(
        field("pubDate") ||
          field("published") ||
          field("updated") ||
          field("dc\\:date"),
      );
      const published = Number.isFinite(date) ? Math.min(date, now) : 0;
      return [{ item, field, link, guid, published, itemBase }];
    });
  const items = newest(candidates).map(
    ({ item, field, link, guid, published, itemBase }) => {
      const content = item.children("content").first();
      const baseURL =
        webUrl(content.attr("xml:base"), itemBase || channelBase || base) ||
        itemBase ||
        channelBase ||
        link ||
        site;
      let literal = "";
      const rememberText = (text: string) => {
        literal = text;
      };
      const html =
        field("content\\:encoded") ||
        markup(content, rememberText) ||
        field("description") ||
        markup(item.children("summary").first(), rememberText);
      const fields = articleFields(
        baseURL,
        markup(item.children("title").first()),
        html,
        item
          .find(
            'media\\:content:not([medium="video"]):not([type^="video"]), enclosure[type^="image"]',
          )
          .first()
          .attr("url"),
        item.find("media\\:thumbnail").first().attr("url"),
      );
      // Older versions interpreted examples as markup. Recreate that exact
      // body and cover only for matching an existing, misparsed story.
      const legacy =
        !fields.image && /<img\b/i.test(literal)
          ? articleHtml(literal, baseURL)
          : undefined;
      return {
        ...fields,
        ...(legacy?.firstImage ? { legacy } : {}),
        // Resolve relative media against the publisher, but never offer its
        // homepage as a fabricated article permalink.
        link,
        guid,
        published,
      };
    },
  );
  return { title, site, items, url: base };
}

type Parsed = ReturnType<typeof parseFeed>;
const stringValue = (x: unknown) => (typeof x === "string" ? x : "");

// An explicit public posts endpoint can work when the site's XML generator
// fails. Keep the same sanitizer, link rules and image proxy as for RSS.
export function wordpressPosts(text: string, url: string): Parsed {
  const { origin, hostname, pathname } = new URL(url);
  const rows = JSON.parse(text);
  if (!pathname.endsWith("/wp-json/wp/v2/posts") || !Array.isArray(rows))
    throw new Error("No RSS or Atom feed found");
  const items: Parsed["items"] = [];
  for (const post of rows.slice(0, articleLimit)) {
    if (
      post?.status !== "publish" ||
      post.type !== "post" ||
      post.content?.protected
    )
      continue;
    const link = webUrl(stringValue(post.link));
    const published = Date.parse(stringValue(post.date_gmt) + "Z");
    if (!link || new URL(link).origin !== origin || !Number.isFinite(published))
      continue;
    const media = post._embedded?.["wp:featuredmedia"]?.[0];
    const html =
      stringValue(post.content?.rendered) ||
      stringValue(post.excerpt?.rendered);
    items.push({
      ...articleFields(
        link,
        stringValue(post.title?.rendered),
        html,
        stringValue(media?.source_url),
      ),
      published: Math.min(Date.now(), published),
      guid: link,
    });
  }
  if (!items.length) throw new Error("No RSS or Atom feed found");
  return { title: hostname, site: origin + "/", url, items };
}

// Some photo sections publish only dated, illustrated links. Use the public
// listing itself, without fetching article bodies or following unrelated links.
export function datedSection($: ReturnType<typeof load>, url: string): Parsed {
  const { origin, pathname } = new URL(url);
  const title =
    $("main h1").first().text().trim() || $("title").first().text().trim();
  const stories = new Map<string, Parsed["items"][number]>();
  if (
    !title ||
    pathname === "/" ||
    /\/(?:rss|atom|feed)(?:\/|\.|$)/i.test(pathname)
  )
    throw new Error("No RSS or Atom feed found");
  for (const element of $("main a[href][aria-label]:has(h2):has(img)")
    .slice(0, articleLimit)
    .toArray()) {
    const card = $(element);
    const link = webUrl(card.attr("href"), url);
    if (!link || new URL(link).origin !== origin || stories.has(link)) continue;
    const date = /^\/(20\d\d)\/(\d\d)\/(\d\d)\/.+/.exec(new URL(link).pathname);
    if (!date) continue;
    const day = date.slice(1).join("-");
    const published = Date.parse(day);
    if (
      !Number.isFinite(published) ||
      new Date(published).toISOString().slice(0, 10) !== day ||
      published > Date.now()
    )
      continue;
    const headline = card.find("h2").first().text().trim();
    if (!headline) continue;
    const image = card.find("img").first();
    const summary = card.find(".deck,p").first().text().trim().slice(0, 450);
    stories.set(link, {
      link,
      title: headline.slice(0, 450),
      snippet: summary,
      body: "",
      image: photoUrl(link, image.attr("data-src"), image.attr("src")),
      published,
      guid: link,
    });
  }
  if (stories.size < 3) throw new Error("No RSS or Atom feed found");
  return {
    title: title.slice(0, 200),
    site: url,
    url,
    items: [...stories.values()],
  };
}

export type FetchedFeed = Parsed & { validators?: Validators };
type Unchanged = { notModified: true; validators: Validators };

// Subscription previews and discovery always require a complete feed.
export function fetchFeed(
  url: string,
  discover: boolean,
  previous: Validators | undefined,
): Promise<FetchedFeed | Unchanged>;
export function fetchFeed(
  url: string,
  discover?: boolean,
): Promise<FetchedFeed>;
export async function fetchFeed(
  url: string,
  discover = true,
  previous?: Validators,
): Promise<FetchedFeed | Unchanged> {
  const result = await download(url, 10_000_000, 5, previous);
  const { validators } = result;
  if (result.notModified && validators)
    return { notModified: true, validators };
  const text = result.body.toString("utf8");
  if (
    result.url === url &&
    result.type === "application/json" &&
    new URL(url).pathname.endsWith("/wp-json/wp/v2/posts")
  )
    return { ...wordpressPosts(text, url), validators };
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
    if (!next && result.url === url)
      return { ...datedSection($, url), validators };
  }
  return { ...parseFeed(text, result.url), url, validators };
}
