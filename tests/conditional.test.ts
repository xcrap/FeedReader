import { expect, spyOn, test } from "bun:test";
import * as dns from "node:dns/promises";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { openLibrary } from "../src/db";
import { HttpFailure } from "../src/network";
import { articleText, fetchFeed, parseFeed } from "../src/parse";
import { dueFeedIds, synchronizer } from "../src/sync";

const source = {
  url: "https://example.invalid/feed",
  title: "Test",
  folder: "News",
  site: "",
};
const xml = `<rss><channel><title>News</title><item><title>One</title>
  <link>/one</link><pubDate>2024-01-02T00:00:00Z</pubDate></item></channel></rss>`;
const modified = "Tue, 02 Jan 2024 00:00:00 GMT";
const validators = { etag: 'W/"v1"', "last-modified": modified };
const conditions = {
  "If-None-Match": validators.etag,
  "If-Modified-Since": modified,
};

// Keep DNS and transport local while exercising the ordinary HTTP request,
// redirect, parser, scheduler and persistence paths.
async function publisher(
  replies: [number, Record<string, string>?, string?][],
  run: (requests: https.RequestOptions[]) => Promise<void>,
) {
  const requests: https.RequestOptions[] = [];
  const lookup = spyOn(dns, "lookup").mockResolvedValue({
    address: "1.1.1.1",
    family: 4,
  });
  const get = spyOn(https, "get").mockImplementation(((
    options: https.RequestOptions,
    respond: (res: IncomingMessage) => void,
  ) => {
    requests.push(options);
    const [statusCode, headers = {}, body = xml] = replies.shift()!;
    respond(
      Object.assign(Readable.from([Buffer.from(body)]), {
        headers,
        statusCode,
      }) as IncomingMessage,
    );
    return new EventEmitter();
  }) as typeof https.get);
  try {
    await run(requests);
    expect(replies).toHaveLength(0);
    expect(lookup).toHaveBeenCalledTimes(requests.length);
  } finally {
    get.mockRestore();
    lookup.mockRestore();
  }
}

test("304 checks health without rewriting the last batch or losing a saved article", async () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([source]);
  const sync = synchronizer(lib);
  await publisher(
    [[200, validators], [503], [304, { etag: '"v2"' }], [304], [200], [200]],
    async (requests) => {
      await sync.start();
      expect(requests[0]!.headers).not.toHaveProperty("If-None-Match");
      lib.db.exec(`
        UPDATE feeds SET checked=1,lastSuccess=1;
        UPDATE articles SET seen=1,opened=2,saved=3;
        CREATE TRIGGER no_rewrite BEFORE UPDATE ON articles
          BEGIN SELECT RAISE(ABORT,'unexpected update'); END;
      `);
      const stories = lib.articles();
      await sync.start();
      expect(lib.feed(id!)?.error).toContain("503");
      await sync.start();
      const current = lib.feed(id!)!;
      expect(current.checked).toBeGreaterThan(1);
      expect(current.lastSuccess).toBe(current.checked);
      expect(current.error).toBe("");
      expect(current.latestPublished).toBe(stories[0]!.published);
      expect(lib.articles()).toEqual(stories);
      expect(JSON.stringify(lib.feeds())).not.toContain("etag");
      expect(requests[1]!.headers).toMatchObject(conditions);
      expect(requests[2]!.headers).toMatchObject(conditions);
      await sync.start();
      expect(requests[3]!.headers).toMatchObject({
        ...conditions,
        "If-None-Match": '"v2"',
      });
      lib.db.exec("DROP TRIGGER no_rewrite");
      await sync.start();
      await sync.start();
      expect(requests[5]!.headers).not.toHaveProperty("If-None-Match");
      expect(requests[5]!.headers).not.toHaveProperty("If-Modified-Since");
    },
  );
  lib.db.close();
});

test("future Last-Modified timestamps cannot suppress newer articles", async () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([source]);
  const sync = synchronizer(lib);
  const future = new Date(Date.now() + 86400000).toUTCString();
  await publisher(
    [[200, { "last-modified": future }], [200]],
    async (requests) => {
      await sync.start();
      expect(lib.db.query("SELECT modified FROM feed_checks").get()).toBeNull();
      // A prior release could have already stored a date from a skewed host.
      lib.setCheck(lib.feed(id!)!, {
        url: source.url,
        etag: "",
        modified: future,
      });
      await sync.start();
      expect(requests[1]!.headers).not.toHaveProperty("If-Modified-Since");
    },
  );
  lib.db.close();
});

test("a publisher rejecting a conditional check gets one unconditional retry", async () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([source]);
  const sync = synchronizer(lib);
  await publisher(
    [[200, validators], [412], [200, {}, xml.replace("One", "Updated")], [412]],
    async (requests) => {
      await sync.start();
      await sync.start();
      expect(lib.feed(id!)?.error).toBe("");
      expect(requests[1]!.headers).toMatchObject(conditions);
      expect(requests[2]!.headers).not.toHaveProperty("If-None-Match");
      expect(requests[2]!.headers).not.toHaveProperty("If-Modified-Since");
      expect(lib.articles()[0]?.title).toBe("Updated");
      await sync.start();
      expect(lib.feed(id!)?.error).toContain("412");
      expect(requests).toHaveLength(4);
    },
  );
  lib.db.close();
});

test("a rejected conditional check obeys a publisher requested delay", async () => {
  const lib = openLibrary(":memory:");
  lib.subscribe([source]);
  await publisher(
    [
      [200, validators],
      [412, { "retry-after": "86400" }],
    ],
    async (requests) => {
      const sync = synchronizer(lib);
      await sync.start();
      await sync.start();
      expect(requests).toHaveLength(2);
      expect(dueFeedIds(lib, Date.now() + 13 * 3600000)).toEqual([]);
    },
  );
  lib.db.close();
});

test("redirects send validators only to the exact previous resource", async () => {
  const moved = { location: "https://other.invalid/new" };
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([source]);
  const sync = synchronizer(lib);
  await publisher(
    [
      [302, moved],
      [200, validators],
      [302, moved],
      [304],
      [302, { location: moved.location + "?new" }],
      [304],
      [304],
    ],
    async (requests) => {
      await sync.start();
      await sync.start();
      expect(lib.feed(id!)?.error).toBe("");
      expect(requests[2]!.headers).not.toHaveProperty("If-None-Match");
      expect(requests[3]!.headers).toMatchObject(conditions);
      await sync.start();
      expect(requests[5]!.headers).not.toHaveProperty("If-None-Match");
      expect(requests[5]!.headers).not.toHaveProperty("If-Modified-Since");
      expect(lib.feed(id!)?.error).toContain("304");
      await expect(fetchFeed(source.url)).rejects.toThrow("HTTP 304");
    },
  );
  lib.db.close();
});

test("reopening preserves backoff and validators while malformed replacements are ignored", async () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-checks-"));
  const path = join(dir, "test.sqlite");
  let lib = openLibrary(path);
  try {
    const [id] = lib.subscribe([source]);
    await publisher(
      [
        [200, validators],
        [503],
        [200, { etag: "*", "last-modified": "2050" }],
        [200],
      ],
      async (requests) => {
        const sync = synchronizer(lib);
        await sync.start();
        await sync.start();
        const due = lib.feed(id!)!.checked + 300_000;
        lib.db.close();
        lib = openLibrary(path);
        expect(dueFeedIds(lib, due - 1)).toEqual([]);
        expect(dueFeedIds(lib, due)).toEqual([id]);
        const resumed = synchronizer(lib);
        await resumed.start();
        expect(requests[2]!.headers).toMatchObject(conditions);
        await resumed.start();
        expect(requests[3]!.headers).not.toHaveProperty("If-None-Match");
        expect(requests[3]!.headers).not.toHaveProperty("If-Modified-Since");
      },
    );
  } finally {
    lib.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a late conditional response cannot cross a replacement and return to the same URL", async () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([source]);
  const sync = synchronizer(lib);
  await publisher([[200, validators], [304], [200]], async (requests) => {
    await sync.start();
    const checked = lib.feed(id!)!.checked;
    const delayed = sync.start();
    lib.saveFeed(id!, parseFeed(xml, source.url + "/other"));
    lib.saveFeed(id!, parseFeed(xml, source.url));
    lib.db.query("UPDATE feeds SET checked=?,lastSuccess=1").run(checked);
    await delayed;
    expect(lib.feed(id!)?.lastSuccess).toBe(1);
    await sync.start();
    expect(requests[2]!.headers).not.toHaveProperty("If-None-Match");
  });
  lib.db.close();
});

test("temporary failures back off, manual retry stays available and recovery resets the schedule", async () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([source]);
  let failure: Error | undefined = Object.assign(new Error(), {
    code: "ETIMEDOUT",
  });
  const sync = synchronizer(lib, async () => {
    if (failure) throw failure;
    return parseFeed(xml, source.url);
  });
  expect(dueFeedIds(lib)).toEqual([id]);
  const interval = async (minutes: number) => {
    await sync.start();
    const due = lib.feed(id!)!.checked + minutes * 60_000;
    expect(dueFeedIds(lib, due - 1)).toEqual([]);
    expect(dueFeedIds(lib, due)).toEqual([id]);
  };
  for (const n of [5, 10, 20, 40, 80, 160, 320, 640, 720, 720])
    await interval(n);
  failure = undefined;
  await interval(15);
  failure = new Error("HTTP 503");
  await interval(5);
  failure = new Error("HTTP 404");
  await interval(720);
  lib.db.exec("UPDATE feeds SET paused=1");
  expect(dueFeedIds(lib, Date.now() + 86400000)).toEqual([]);
  lib.db.close();
});

test("Retry-After from an HTTPS probe cannot block the subscribed HTTP feed", async () => {
  const lib = openLibrary(":memory:");
  const url = "http://example.invalid/feed";
  const [id] = lib.subscribe([{ ...source, url }]);
  const attempts: string[] = [];
  const sync = synchronizer(lib, async (address) => {
    attempts.push(address);
    if (address !== url) throw new HttpFailure(503, "14400");
    return parseFeed(xml, address);
  });
  await sync.start();
  expect(attempts).toEqual([source.url, url]);
  expect(lib.articles()).toHaveLength(1);
  const feed = lib.feed(id!)!;
  expect(feed.error).toBe("");
  expect(dueFeedIds(lib, feed.checked + 15 * 60_000)).toEqual([id!]);
  lib.db.close();
});

test("Retry-After accepts seconds and dates and cannot suspend the feed indefinitely", async () => {
  const lib = openLibrary(":memory:");
  lib.subscribe([source]);
  const now = Date.now();
  const date = new Date(now + 3_600_000).toUTCString();
  await publisher(
    [
      [429, { "retry-after": "1800" }],
      [503, { "retry-after": date }],
    ],
    async () => {
      const sync = synchronizer(lib);
      await sync.start();
      expect(dueFeedIds(lib, now + 1799_000)).toHaveLength(0);
      expect(dueFeedIds(lib, Date.now() + 1800_000)).toHaveLength(1);
      await sync.start();
      expect(dueFeedIds(lib, Date.parse(date) - 1)).toHaveLength(0);
      expect(dueFeedIds(lib, Date.parse(date))).toHaveLength(1);
    },
  );
  expect(new HttpFailure(503, "unknown").retryAt).toBe(0);
  expect(new HttpFailure(429, "99999999").retryAt).toBeLessThanOrEqual(
    Date.now() + 7 * 86400000,
  );
  lib.db.close();
});

test("explicit Atom text preserves examples without interpreting tags or discovering images", () => {
  const parsed = parseFeed(
    `
    <feed xmlns="http://www.w3.org/2005/Atom">
      <title type="text">An &lt;html&gt; guide</title>
      <entry><id>one</id><title type="text">A guide to &lt;section&gt; tags</title>
        <content type="text/plain; charset=utf-8"><![CDATA[Use <img src="/a.jpg"> & <em> safely.]]></content>
      </entry>
      <entry><id>two</id><summary type="text">&lt;img src="/b.jpg"&gt; &amp;lt;</summary></entry>
      <entry><id>three</id><title type="html">&lt;b&gt;Photo&lt;/b&gt;</title>
        <content type="html">&lt;img src="/c.jpg"&gt;&lt;script&gt;bad()&lt;/script&gt;</content>
      </entry>
    </feed>`,
    source.url,
  );
  expect(parsed.title).toBe("An <html> guide");
  const [one, two, three] = parsed.items;
  expect(one!.title).toBe("A guide to <section> tags");
  expect(articleText(one!.body)).toBe('Use <img src="/a.jpg"> & <em> safely.');
  expect(two!.snippet).toBe('<img src="/b.jpg"> &lt;');
  for (const item of [one!, two!]) {
    expect(item.image).toBe("");
    expect(item.body).not.toContain("<");
  }
  expect(three!.title).toBe("Photo");
  expect(three!.image).toBe("https://example.invalid/c.jpg");
  expect(three!.body).not.toContain("bad()");
});

test("implicit Atom text preserves examples while untyped HTML articles stay readable", () => {
  const parsed = parseFeed(
    `<feed xmlns="http://www.w3.org/2005/Atom">
      <title>Using &lt;div&gt; tags</title>
      <entry><id>one</id><title>Inside &lt;section&gt;</title>
        <summary>Use &lt;img src="/literal.jpg"&gt; only.</summary></entry>
      <entry><id>two</id><content><![CDATA[<p>Photo <img src="/cover.jpg"></p>]]></content></entry>
      <entry><id>three</id><content type="text"><![CDATA[<p>Code <img src="/code.jpg"></p>]]></content></entry>
    </feed>`,
    source.url,
  );
  expect(parsed.title).toBe("Using <div> tags");
  expect(parsed.items[0]).toMatchObject({
    title: "Inside <section>",
    snippet: 'Use <img src="/literal.jpg"> only.',
    image: "",
  });
  expect(parsed.items[1]).toMatchObject({
    snippet: "Photo",
    image: "https://example.invalid/cover.jpg",
  });
  expect(parsed.items[2]).toMatchObject({
    snippet: '<p>Code <img src="/code.jpg"></p>',
    image: "",
  });
});

test("refresh repairs only a legacy cover matching the exact literal Atom example", () => {
  const lib = openLibrary(":memory:");
  const [id] = lib.subscribe([source]);
  const feed = (type: string) =>
    parseFeed(
      `<feed xmlns="http://www.w3.org/2005/Atom">
       <entry><id>one</id><title>Guide</title>
         <content type="${type}">Use &lt;img src="/literal.jpg"&gt;.</content>
       </entry>
       <entry><id>two</id><title>Photo</title>
         <summary type="${type}">Example &lt;img src="/other.jpg"&gt;.</summary>
       </entry>
       <entry><id>three</id><title>Different body</title>
         <summary type="${type}">New &lt;img src="/real.jpg"&gt;.</summary>
       </entry>
     </feed>`,
      source.url,
    );
  // The old text parser treated the example as HTML.
  lib.saveFeed(id!, feed("html"));
  lib.db.exec(`
    UPDATE articles SET seen=1,opened=2,saved=3;
    UPDATE articles SET image='https://example.invalid/photo.jpg' WHERE guid='two';
    UPDATE articles SET body='Different story' WHERE guid='three';
  `);
  const before = lib.articles();
  expect(before[0]!.image).toBe("https://example.invalid/literal.jpg");
  lib.saveFeed(id!, feed("text"), { refresh: true });
  const after = lib.articles();
  expect(after[0]).toMatchObject({
    image: "",
    snippet: 'Use <img src="/literal.jpg">.',
    seen: 1,
    opened: 2,
    saved: 3,
    published: before[0]!.published,
  });
  expect(after[1]!.image).toBe("https://example.invalid/photo.jpg");
  expect(after[2]!.image).toBe("https://example.invalid/real.jpg");
  lib.db.close();
});
