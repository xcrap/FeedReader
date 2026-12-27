import { expect, test } from "bun:test";
import { reader } from "../src/app";
import { digest } from "../src/auth";
import { openLibrary, type Feed, type Library } from "../src/db";
import { parseFeed, type fetchFeed } from "../src/parse";
import { feedFailure } from "../src/sync";

const source = {
  title: "Journal",
  folder: "Reference",
  site: "",
  url: "https://example.org/journal.xml",
};
const next = "https://example.org/replacement.xml";

function fixture(url: string, names: string[] = []) {
  const items = names
    .map(
      (name, day) =>
        `<item><title>${name}</title><link>https://example.org/${name}</link><pubDate>2001-01-0${day + 1}T00:00:00Z</pubDate></item>`,
    )
    .join("");
  return parseFeed(
    `<rss><channel><title>Publication</title>${items}</channel></rss>`,
    url,
  );
}

function setup(load: typeof fetchFeed) {
  const lib = openLibrary(":memory:");
  const id = lib.subscribe([source])[0]!;
  const origin = "https://reader.example.org",
    email = "reader@example.org";
  const { app, sync } = reader(
    lib,
    {
      AUTH_PUBLIC_URL: origin,
      ALLOWED_EMAIL: email,
    },
    undefined,
    load,
  );
  lib.db
    .query("INSERT INTO sessions VALUES (?,?,?)")
    .run(digest("example"), Date.now() + 60_000, email);
  function request(path: string, body: object, method = "POST") {
    return app.request("/api/feeds" + path, {
      method,
      headers: { origin, cookie: "__Host-feedreader-session=example" },
      body: JSON.stringify(body),
    });
  }
  const patch = (body: object) =>
    request("/" + id, { ...source, ...body }, "PATCH");
  const preview = (url = next) => request("/" + id + "/preview", { url });
  return { lib, id, sync, request, patch, preview };
}

async function renderManage(lib: Library) {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { default: Manage } = await import("../web/Manage");
  const empty = () => {};
  return (panel: "settings" | Feed = "settings") =>
    renderToStaticMarkup(
      createElement(Manage, {
        panel,
        feeds: lib.feeds(),
        articles: lib.articles().map((a) => ({ ...a, image: !!a.image })),
        syncing: false,
        email: "reader@example.org",
        folder: source.folder,
        reload: empty,
        onDefaultChange: empty,
        close: empty,
        changed: empty,
        notify: empty,
      }),
    );
}

test("unavailable subscriptions can be renamed and moved without a network request", async () => {
  let calls = 0;
  const { lib, id, patch, sync } = setup(async () => {
    ++calls;
    throw new Error("HTTP 410");
  });
  lib.saveFeed(id, fixture(source.url));
  lib.db.exec("UPDATE feeds SET checked=100,lastSuccess=100");
  await sync.start();
  const status = lib.feed(id)!;
  expect(status.error).toContain("410");
  expect(status.checked).toBeGreaterThan(100);
  expect(status.lastSuccess).toBe(100);
  const fields = { title: "Renamed", folder: "Archived" };
  expect((await patch(fields)).status).toBe(200);
  expect((await patch({ ...fields, url: undefined })).status).toBe(200);
  expect(calls).toBe(1);
  expect(lib.feed(id)).toEqual({ ...status, ...fields });
  lib.db.close();
});

test("preview is read only and confirmation preserves identity, history and bookmarks", async () => {
  let calls = 0;
  const { lib, id, patch, preview } = setup(async (url) => {
    ++calls;
    return fixture(url, ["Back", "Third", "Second", "First"]);
  });
  lib.saveFeed(id, fixture(source.url, ["Original"]));
  lib.db.exec("UPDATE articles SET saved=5,opened=4,seen=1");
  lib.db.exec("UPDATE feeds SET error='Previous failure'");
  const original = lib.articles()[0]!;
  expect((await patch({ url: next })).status).toBe(409);
  const response = await preview();
  expect(response.status).toBe(200);
  const result = (await response.json()) as { token: string; titles: string[] };
  expect(result.titles).toEqual(["First", "Second", "Third"]);
  expect(lib.feed(id)?.url).toBe(source.url);
  expect(lib.articles()).toEqual([original]);
  expect(
    (await patch({ url: next + "?other", preview: result.token })).status,
  ).toBe(409);
  const fields = {
    url: next,
    preview: result.token,
    title: "New name",
    folder: "New folder",
  };
  expect((await patch(fields)).status).toBe(200);
  expect(calls).toBe(1);
  expect(lib.feed(id)).toMatchObject({
    id,
    url: next,
    title: fields.title,
    folder: fields.folder,
    error: "",
  });
  expect(lib.articles()).toHaveLength(5);
  expect(lib.articles()).toContainEqual(original);
  expect((await patch(fields)).status).toBe(409);
  lib.db.close();
});

test("an address claimed after preview leaves the old subscription intact", async () => {
  const { lib, id, patch, preview } = setup(async (url) => fixture(url));
  const result = (await (await preview()).json()) as { token: string };
  lib.subscribe([{ ...source, url: next.replace("https:", "http:") }]);
  expect((await patch({ url: next, preview: result.token })).status).toBe(409);
  expect((await preview()).status).toBe(409);
  expect(lib.feed(id)?.url).toBe(source.url);
  lib.db.close();
});

test("removal requires current subscription details and rejects a replaced feed", async () => {
  const { lib, id, patch, preview, request } = setup(async (url) =>
    fixture(url, ["Replacement"]),
  );
  lib.saveFeed(id, fixture(source.url, ["Original"]));
  const original = lib.feed(id)!;
  const remove = (body: object) => request("/" + id, body, "DELETE");
  expect((await remove({})).status).toBe(400);
  expect((await remove({ original: { url: original.url } })).status).toBe(400);
  for (const field of ["title", "folder", "url"]) {
    expect(
      (await remove({ original: { ...original, [field]: "Stale" } })).status,
    ).toBe(409);
  }
  const { token } = (await (await preview()).json()) as { token: string };
  expect((await patch({ url: next, preview: token })).status).toBe(200);
  lib.db.exec("UPDATE articles SET saved=7, opened=8, seen=1");
  const stories = lib.articles();
  expect(stories).toHaveLength(2);
  expect((await remove({ original })).status).toBe(409);
  const current = lib.feed(id)!;
  expect((await remove({ original: { ...original, url: next } })).status).toBe(
    409,
  );
  expect(lib.articles()).toEqual(stories);
  expect((await remove({ original: current })).status).toBe(200);
  expect(lib.articles()).toHaveLength(0);
  lib.db.close();
});

test("manual same host replacements distinguish local identifiers while redirects preserve identity", async () => {
  const story = (name: string, url: string) =>
    parseFeed(
      `<rss><channel><item><guid isPermaLink="false">1</guid><title>${name}</title><link>/${name}</link></item></channel></rss>`,
      url,
    );
  const { lib, id, patch, preview, sync } = setup(async (url) =>
    url === next
      ? story("New", next)
      : story("Redirected", source.url + "/moved"),
  );
  lib.saveFeed(id, story("Original", source.url));
  lib.db.exec("UPDATE articles SET saved=5, opened=4, seen=1");
  await sync.start();
  const before = lib.articles()[0]!;
  expect(lib.articles()).toHaveLength(1);
  expect(before).toMatchObject({
    title: "Redirected",
    saved: 5,
    opened: 4,
    seen: 1,
  });
  const { token } = (await (await preview()).json()) as { token: string };
  expect((await patch({ url: next, preview: token })).status).toBe(200);
  await sync.start();
  expect(lib.articles()).toHaveLength(2);
  expect(lib.articles()).toContainEqual(before);
  expect(lib.articles().find((a) => !a.saved)).toMatchObject({
    title: "New",
    seen: 0,
    opened: 0,
  });
  lib.db.close();
});

test("settings use the last successful batch for activity even with recent retained stories", async () => {
  const { lib, id, patch, preview } = setup(async (url) => fixture(url));
  const settings = await renderManage(lib);
  expect(settings()).not.toContain("No articles yet");
  const recent = fixture(source.url, ["Original"]);
  recent.items[0].published = Date.now();
  lib.saveFeed(id, recent);
  // Existing feeds initially have no record of the last successful batch.
  lib.db.exec(
    "UPDATE articles SET saved=10; UPDATE feeds SET latestPublished=NULL",
  );
  expect(settings()).not.toContain("No articles yet");
  const { token } = (await (await preview()).json()) as { token: string };
  expect((await patch({ url: next, preview: token })).status).toBe(200);
  expect(lib.articles()[0].saved).toBe(10);
  expect(settings()).toContain("No articles yet");
  lib.saveFeed(id, fixture(next, ["Older"]));
  expect(settings()).toContain("Latest article");
  expect(settings()).not.toContain("No articles yet");
  lib.db.close();
});

for (const fails of [false, true]) {
  test(
    "late refresh " +
      (fails ? "failure" : "success") +
      " cannot undo a replacement",
    async () => {
      const pending = Promise.withResolvers<ReturnType<typeof fixture>>();
      const { lib, id, sync, patch, preview } = setup(async (url) =>
        url === source.url ? pending.promise : fixture(url, ["Replacement"]),
      );
      const running = sync.start();
      const result = (await (await preview()).json()) as { token: string };
      expect((await patch({ url: next, preview: result.token })).status).toBe(
        200,
      );
      const status = lib.feed(id)!;
      if (fails) pending.reject(new Error("HTTP 404"));
      else pending.resolve(fixture(source.url, ["Unrelated"]));
      await running;
      expect(lib.feed(id)).toEqual(status);
      expect(lib.articles().map((a) => a.title)).toEqual(["Replacement"]);
      lib.db.close();
    },
  );
}

test("retry selects one feed or only failed subscriptions", async () => {
  const calls: string[] = [];
  const { lib, id, request, sync } = setup(async (url) => {
    calls.push(url);
    return fixture(url);
  });
  lib.subscribe([
    { ...source, url: next },
    { ...source, url: "https://example.org/healthy" },
  ]);
  lib.db.exec("UPDATE feeds SET error='Unavailable' WHERE id IN (1,2)");
  expect((await request("/retry", { id: 999 })).status).toBe(404);
  expect((await request("/retry", { id })).status).toBe(200);
  await sync.start([]);
  expect(calls).toEqual([source.url]);
  expect(lib.feed(id)?.error).toBe("");
  expect(lib.feed(id)!.lastSuccess).toBeGreaterThan(0);
  expect((await request("/retry", {})).status).toBe(200);
  await sync.start([]);
  expect(calls).toEqual([source.url, next]);
  expect(sync.busy()).toBeFalse();
  expect(await (await request("/retry", {})).json()).toEqual({ count: 0 });
  lib.db.close();
});

test("feed failures expose approved reasons only", async () => {
  const details = "https://example.org/?private=hidden";
  const { lib, id, sync, preview, request } = setup(async () => {
    throw new Error("HTTP 503 " + details);
  });
  await sync.start();
  expect(lib.feed(id)?.error).toBe("Could not reach this feed.");
  for (const response of [await preview(), await request("", { url: next })]) {
    expect(response.status).toBe(422);
    expect(await response.text()).not.toContain("hidden");
  }
  expect((await preview("file:///example")).status).toBe(400);
  expect(feedFailure(new Error("HTTP 503"))).toContain("503");
  expect(
    feedFailure(Object.assign(new Error(details), { code: "ETIMEDOUT" })),
  ).toContain("too long");
  expect(
    feedFailure(Object.assign(new Error(details), { code: "ENOTFOUND" })),
  ).toContain("host");
  expect(feedFailure(new Error("No RSS or Atom feed found"))).toContain("Atom");
  lib.db.close();
});

test("failed article storage rolls back the subscription and does not report a network error", async () => {
  const { lib, id, request, sync } = setup(async (url) =>
    fixture(url, ["Article"]),
  );
  lib.db.exec(`CREATE TRIGGER unavailable BEFORE INSERT ON articles
    BEGIN SELECT RAISE(ABORT, 'storage failure'); END`);
  expect((await request("", { url: next })).status).toBe(500);
  expect(lib.feeds()).toHaveLength(1);
  await sync.start();
  expect(lib.feed(id)?.error).toBe("Could not save this feed.");
  expect(lib.feed(id)?.lastSuccess).toBe(0);
  lib.db.close();
});

test("a retry queued during a background check is not dropped", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof fixture>>();
  const calls: string[] = [];
  const { lib, id, sync, request } = setup(async (url) => {
    calls.push(url);
    return url === source.url ? pending.promise : fixture(url);
  });
  const added = lib.subscribe([{ ...source, url: next }])[0]!;
  const running = sync.start([id]);
  expect((await request("/retry", { id: added })).status).toBe(200);
  pending.resolve(fixture(source.url));
  await running;
  expect(calls).toEqual([source.url, next]);
  expect(lib.feed(added)!.lastSuccess).toBeGreaterThan(0);
  // The retry endpoint schedules thumbnail preparation after sync resolves.
  await new Promise<void>((resolve) => setImmediate(resolve));
  lib.db.close();
});

test("a stale edit does not move a subscription back after another device renamed its folder", async () => {
  const { lib, id, patch } = setup(async (url) => fixture(url));
  lib.db.exec("UPDATE feeds SET folder='Morning'");
  expect((await patch({ original: source, title: "Updated" })).status).toBe(
    409,
  );
  expect(lib.feed(id)).toMatchObject({
    title: source.title,
    folder: "Morning",
  });
  lib.db.close();
});

test("paused failures stay out of automatic and manual retries and the latest status is shown in settings", async () => {
  let calls = 0;
  const { lib, id, request, sync } = setup(async (url) => {
    calls++;
    return fixture(url);
  });
  const selected = lib.feed(id)!;
  lib.db.exec("UPDATE feeds SET paused=1,error='Failed'");
  await sync.start();
  expect((await request("/retry", { id })).status).toBe(409);
  expect(await (await request("/retry", {})).json()).toEqual({ count: 0 });
  expect(calls).toBe(0);
  const render = await renderManage(lib);
  const detail = render(selected);
  expect(detail).toContain("Resume");
  expect(detail).not.toContain("Retry");
  expect(detail).not.toContain("Failed");
  const settings = render("settings");
  expect(settings).toContain("Unavailable 0");
  expect(settings).toContain("Paused 1");
  expect(settings).not.toContain("Retry failed");
  lib.db.close();
});
