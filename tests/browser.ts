// Run against the compiled UI, real API and service worker. Each case gets
// a new loopback origin, an in-memory library and an isolated browser context.
import assert from "node:assert/strict";
import { serveStatic } from "hono/bun";
import { chromium, type Page } from "playwright";
import { reader } from "../src/app";
import { digest } from "../src/auth";
import { openLibrary } from "../src/db";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).first();
async function until(check: () => boolean) {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error("Timed out waiting for " + check);
    await Bun.sleep(25);
  }
}
function story(label: string, index: number, published = Date.now()) {
  const title = label + " article " + index;
  const paragraphs = Array.from(
    { length: 56 },
    (_, n) =>
      "Paragraph " +
      n +
      " in " +
      title +
      ". " +
      "A fictional story for testing reading progress. ".repeat(3),
  );
  return {
    title,
    guid: title,
    link: "",
    image: "",
    published,
    snippet: title,
    body:
      title === "Green article 1"
        ? paragraphs.join(" ")
        : paragraphs.map((s) => "<p>" + s + "</p>").join(""),
  };
}

const browser = await chromium.launch({ channel: "chrome" });
async function scenario(
  name: string,
  run: (f: ReturnType<typeof setup>) => Promise<void>,
) {
  const fixture = setup();
  try {
    await run(fixture);
    assert.deepEqual(fixture.errors, []);
    console.log("Passed", name);
  } finally {
    await fixture.close();
  }
}
function setup() {
  const lib = openLibrary(":memory:");
  const token = crypto.randomUUID();
  const email = "reader@example.org";
  const errors: string[] = [];
  let delay: Promise<void> | undefined;
  const writes: string[] = [];
  const serve = (port: number) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      async fetch(req): Promise<Response> {
        const path = new URL(req.url).pathname;
        if (path.startsWith("/api/icons/"))
          return new Response(null, { status: 404 });
        if (path === "/api/articles" && req.method === "PATCH") {
          const held = delay;
          delay = undefined;
          const { action } = (await req.clone().json()) as { action: string };
          await held;
          const result = await app.fetch(req);
          if (result.ok) writes.push(action);
          return result;
        }
        return app.fetch(req);
      },
    });
  let server = serve(0);
  const port = server.port!;
  const origin = "http://localhost:" + port;
  const { app } = reader(
    lib,
    { AUTH_PUBLIC_URL: origin, ALLOWED_EMAIL: email },
    undefined,
    async (url) => ({
      url,
      title: "Replacement",
      site: "https://example.org/",
      items: url.endsWith("/empty") ? [] : [story("New", 1)],
    }),
  );
  app.use("/*", serveStatic({ root: "./dist" }));
  lib.db
    .query("INSERT INTO sessions VALUES(?,?,?)")
    .run(digest(token), Date.now() + 300000, email);
  const now = Date.now() - 60000;
  for (const [label, count] of [
    ["Blue", 125],
    ["Green", 2],
    ["Orange", 1],
  ] as const) {
    const feed = {
      title: label + " News",
      folder: label,
      site: "",
      url: "https://example.org/" + label,
    };
    const [id] = lib.subscribe([feed]);
    lib.saveFeed(id!, {
      ...feed,
      items: Array.from({ length: count }, (_, i) =>
        story(label, i + 1, now - i * 1000),
      ),
    });
  }
  lib.db.exec("UPDATE articles SET seen=1 WHERE title='Blue article 8'");
  async function visit(mobile = false) {
    const page = await browser.newPage({
      baseURL: origin,
      viewport: mobile
        ? { width: 390, height: 844 }
        : { width: 1440, height: 900 },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(6000);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.context().addCookies([
      {
        name: "feedreader-session",
        value: token,
        url: origin,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    await page.goto(origin);
    await page
      .locator("main.page .stories, main.page .caught-up")
      .first()
      .waitFor({ state: "attached" });
    return page;
  }
  return {
    lib,
    errors,
    writes,
    visit,
    article: (title: string) => lib.articles().find((a) => a.title === title)!,
    hold: (work: Promise<void>) => {
      delay = work;
    },
    stop: () => server.stop(true),
    start: () => {
      server = serve(port);
    },
    async close() {
      await Promise.all(browser.contexts().map((c) => c.close()));
      await server.stop(true);
      lib.db.close();
    },
  };
}
async function folder(p: Page, name: string) {
  if (await button(p, "Show sidebar").isVisible())
    await button(p, "Show sidebar").click();
  await p.locator(".folder-row .nav-row").filter({ hasText: name }).click();
  await p.getByRole("heading", { level: 1, name, exact: true }).waitFor();
}

try {
  await scenario(
    "Deep restoration, intentional scrolling, refresh and Archives",
    async ({ visit, lib }) => {
      const p = await visit();
      await folder(p, "Blue");
      const unread = () =>
        lib.articles().filter((a) => a.feedId === 1 && !a.seen).length;
      const root = p.locator("main.page");
      await root.evaluate((el) => (el.scrollTop = el.scrollHeight));
      const anchor = button(p, "Blue article 65");
      await anchor.waitFor();
      await anchor.evaluate((el) =>
        el.closest("article")!.scrollIntoView({ block: "start" }),
      );
      const position = await root.evaluate((el) => el.scrollTop);
      assert(position > 0);
      await folder(p, "Green");
      await folder(p, "Blue");
      await p.reload();
      await anchor.waitFor();
      await p.waitForFunction(
        (value) =>
          Math.abs(document.querySelector("main.page")!.scrollTop - value) < 2,
        position,
      );
      assert.equal(unread(), 124);
      await p.mouse.move(800, 500);
      await p.mouse.wheel(0, 570);
      await until(() => unread() < 124);
      const before = unread();
      await p.mouse.wheel(0, -510);
      await p.waitForFunction(
        (value) => document.querySelector("main.page")!.scrollTop < value + 100,
        position,
      );
      await folder(p, "Blue");
      await button(p, "Refresh feeds").click();
      await button(p, "New article 1").waitFor();
      assert.equal(unread(), before + 1);
      await button(p, "Archives").click();
      assert.equal(await p.locator("article[data-unread-id]").count(), 0);
      await button(p, "Unread").click();
      await folder(p, "Green");
      await folder(p, "Blue");
      await button(p, "New article 1").waitFor();
      await button(p, "Mark " + (before + 1) + " as read in Blue").waitFor();
      assert.equal(unread(), before + 1);
    },
  );

  await scenario(
    "Undo survives reload and delayed delivery",
    async ({ visit, article, hold, writes }) => {
      const p = await visit();
      await folder(p, "Orange");
      const gate = Promise.withResolvers<void>();
      hold(gate.promise);
      try {
        const request = p.waitForRequest((r) => r.method() === "PATCH");
        await button(p, "Mark all as read").click();
        await request;
        await button(p, "Undo").click();
        await p.reload();
        await until(() => writes.includes("unread"));
        gate.resolve();
        await until(() => writes.at(-1) === "read");
        assert.equal(article("Orange article 1").seen, 0);
      } finally {
        gate.resolve();
      }
    },
  );

  await scenario(
    "A failed filter load cannot expose or mark muted articles",
    async ({ visit, article }) => {
      const p = await visit();
      await folder(p, "Green");
      const response = await p.request.post("/api/collections", {
        headers: { origin: new URL(p.url()).origin },
        data: {
          name: "Mute one",
          kind: "mute",
          filter: {
            text: "Green article 2",
            folder: "",
            state: "all",
            scope: "title",
            since: 0,
            until: 0,
            feed: 0,
          },
        },
      });
      assert(response.ok());
      await p.route("**/api/collections", (r) =>
        r.fulfill({ status: 503, body: "{}" }),
      );
      await p.reload();
      await button(p, "Could not load filters. Retry").waitFor();
      assert.equal(await p.locator("article").count(), 0);
      assert(await button(p, "Mark all as read").isDisabled());
      await p.unroute("**/api/collections");
      await button(p, "Retry filters").click();
      await button(p, "Green article 1").waitFor();
      assert.equal(await p.locator("article").count(), 1);
      await button(p, "Mark all as read").click();
      await until(() => article("Green article 1").seen === 1);
      assert.equal(article("Green article 2").seen, 0);
    },
  );

  await scenario(
    "Daily digest marks only the visible edition",
    async ({ visit, lib }) => {
      const p = await visit();
      await button(p, "Daily digest").click();
      const visible = await p
        .locator("article[data-unread-id]")
        .evaluateAll((rows) =>
          rows.map((el) => Number(el.getAttribute("data-article-id"))),
        );
      assert.equal(visible.length, 12);
      for (const f of lib.feeds())
        lib.saveFeed(f.id, {
          ...f,
          items: Array.from({ length: 5 }, (_, i) => ({
            ...story(f.folder + " fresh", i),
            snippet: "New story ".repeat(40),
          })),
        });
      await p.evaluate(() => window.dispatchEvent(new Event("online")));
      await button(p, "12 new articles").waitFor();
      await button(p, "Mark all as read").click();
      await until(
        () =>
          lib.articles().filter((a) => visible.includes(a.id) && a.seen)
            .length === 12,
      );
      assert(
        lib
          .articles()
          .filter((a) => a.title.includes("fresh"))
          .every((a) => !a.seen),
      );
    },
  );

  for (const mobile of [false, true])
    await scenario(
      "Manual unread while loading on " + (mobile ? "mobile" : "desktop"),
      async ({ visit, article }) => {
        const p = await visit(mobile);
        await folder(p, "Blue");
        await button(p, "Archives").click();
        const gate = Promise.withResolvers<void>();
        await p.route("**/api/articles/*", async (r) => {
          await gate.promise;
          await r.continue();
        });
        try {
          await button(p, "Blue article 8").click();
          await p.locator(".reader-tools").waitFor();
          if (mobile)
            await p.locator('.reader-tools [aria-label="Mark unread"]').click();
          else await p.keyboard.press("m");
          await until(() => !article("Blue article 8").seen);
          gate.resolve();
          await until(() => !!article("Blue article 8").opened);
          assert.equal(article("Blue article 8").seen, 0);
        } finally {
          gate.resolve();
        }
      },
    );
  await scenario(
    "Offline UI, ordered replay and a newer choice on another device",
    async ({ visit, article, stop, start }) => {
      const a = await visit();
      await folder(a, "Orange");
      await button(a, "Article actions").click();
      await a.getByRole("menuitem", { name: "Save offline" }).click();
      await a.getByText("Saved for offline reading").waitFor();
      await a.waitForFunction(() => !!navigator.serviceWorker.controller);
      await stop();
      await a.reload();
      await a.locator(".offline-hint").waitFor();
      await button(a, "Orange article 1").click();
      const queued = (action: string) =>
        a.waitForFunction(
          (expected) =>
            JSON.parse(
              localStorage.getItem("feedreader:offline-actions") || "[]",
            ).at(-1)?.action === expected,
          action,
        );
      await queued("open");
      await a.locator('.reader-tools [aria-label="Mark unread"]').click();
      await queued("unread");
      await a.locator('.reader-tools [aria-label="Mark read"]').waitFor();
      await a.keyboard.press("m");
      await queued("read");
      await a.keyboard.press("s");
      await queued("save");
      start();
      const b = await visit();
      await folder(b, "Orange");
      await button(b, "Orange article 1").click();
      await b.locator(".prose").waitFor();
      await b.locator('.reader-tools [aria-label="Mark unread"]').click();
      await until(
        () =>
          !!article("Orange article 1").opened &&
          !article("Orange article 1").seen,
      );
      const opened = article("Orange article 1").opened;
      await b.keyboard.press("Escape");
      await folder(b, "Green");
      await button(b, "Green article 1").click();
      await until(() => !!article("Green article 1").opened);
      await a.reload();
      await a.waitForFunction(
        () => !localStorage.getItem("feedreader:offline-actions"),
      );
      await a.locator("main.page .stories").waitFor();
      const synced = article("Orange article 1");
      assert.equal(synced.seen, 0);
      assert.equal(synced.opened, opened);
      assert(synced.saved > 0 && synced.saved < opened);
      assert(article("Green article 1").opened > opened);
      await stop();
      await a.reload();
      await a.locator(".offline-hint").waitFor();
      await a
        .locator("article[data-unread-id] .save[aria-pressed=true]")
        .waitFor();
      start();
    },
  );

  await scenario(
    "Plain text progress and shortcuts after a mobile resize",
    async ({ visit }) => {
      const p = await visit(true);
      await folder(p, "Green");
      await button(p, "Green article 1").click();
      await p.locator(".prose").waitFor();
      assert.equal(await p.locator(".prose > *").count(), 0);
      await p.locator(".reading").evaluate((e) => (e.scrollTop = 1250));
      await p.waitForFunction(
        () =>
          JSON.parse(
            localStorage.getItem("feedreader:reading-progress") || "[]",
          )[0]?.paragraph > 0,
      );
      await p.keyboard.press("Escape");
      await p.reload();
      await button(p, "Show sidebar").click();
      await button(p, "Continue reading").click();
      await p.locator(".prose").waitFor();
      await p.waitForFunction(
        () =>
          Math.abs(document.querySelector(".reading")!.scrollTop - 1250) < 5,
      );
      await p.keyboard.press("Escape");
      await button(p, "Show sidebar").click();
      await p.locator(".drawer").waitFor();
      await p.setViewportSize({ width: 1270, height: 840 });
      await p.locator(".drawer").waitFor({ state: "detached" });
      await p.keyboard.press("j");
      await p.locator("dialog.reader").waitFor();
      await p.keyboard.press("Escape");
      await p.locator("dialog.reader").waitFor({ state: "detached" });
      await p.keyboard.press("f");
      await p.locator(".workspace.focus-mode").waitFor();
      await p.keyboard.press("n");
      await p.locator(".workspace:not(.focus-mode)").waitFor();
    },
  );

  await scenario(
    "A failed preference write survives a folder rename",
    async ({ visit, lib }) => {
      const p = await visit();
      await folder(p, "Blue");
      const saved = (folder: string) =>
        lib.db
          .query<{ value: string }, [string]>(
            "SELECT value FROM reader_state WHERE key=?",
          )
          .get("folder:" + folder)?.value;
      await button(p, "Compact view").click();
      await until(() => !!saved("Blue")?.includes("compact"));
      await p.route("**/api/reading", (r) =>
        r.request().method() === "PUT" ? r.abort() : r.continue(),
      );
      const failed = p.waitForEvent(
        "requestfailed",
        (r) => r.method() === "PUT",
      );
      await button(p, "Grid view").click();
      await failed;
      await p.unroute("**/api/reading");
      await button(p, "Settings").click();
      await button(p, "Organize").click();
      await p
        .locator('select[aria-label="Filter by folder"]')
        .selectOption("Blue");
      await button(p, "Rename folder").click();
      await p.locator("dialog form input").fill("Azure");
      await button(p, "Rename folder").click();
      await until(() => !!saved("Azure")?.includes("grid"));
      await p.reload();
      await p.locator("main[aria-label=Azure] .stories.grid").waitFor();
    },
  );

  await scenario(
    "Stale removal, empty replacement and intentional removal",
    async ({ visit, article, lib }) => {
      const a = await visit();
      const b = await visit();
      async function edit(p: Page) {
        await button(p, "Settings").click();
        await p
          .locator(".subscriptions button")
          .filter({ hasText: "Orange News" })
          .click();
      }
      await edit(a);
      await button(a, "Remove").click();
      await folder(b, "Orange");
      await b.locator("article .save").click();
      await until(() => !!article("Orange article 1").saved);
      await edit(b);
      await b.locator("input[name=title]").fill("Replacement");
      await b.locator("input[name=url]").fill("https://example.org/empty");
      await button(b, "Preview feed").click();
      await button(b, "Save changes").click();
      await b.getByRole("heading", { level: 1, name: "Replacement" }).waitFor();
      await button(a, "Remove feed").click();
      await a
        .getByText("This feed changed. Reopen it and try again.")
        .waitFor();
      const row = a
        .locator(".subscriptions button")
        .filter({ hasText: "Replacement" });
      await row.getByText("No articles yet").waitFor();
      assert(article("Orange article 1").saved > 0);
      await row.click();
      await button(a, "Remove").click();
      await button(a, "Remove feed").click();
      await until(() => lib.feeds().length === 2);
      assert(!article("Orange article 1"));
    },
  );
} finally {
  await browser.close();
}
