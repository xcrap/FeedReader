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
  const failOnce = new Set<string>();
  const serve = (port: number) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      async fetch(req): Promise<Response> {
        const path = new URL(req.url).pathname;
        if (failOnce.delete(path)) return new Response(null, { status: 503 });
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
  async function visit(mobile = false, skew = 0) {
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
    if (skew) await page.clock.install({ time: new Date(Date.now() + skew) });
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
    failOnce,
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
  if (
    !(await p.locator("dialog.drawer[open]").count()) &&
    (await button(p, "Show sidebar").isVisible())
  )
    await button(p, "Show sidebar").click();
  await p.locator(".folder-row .nav-row").filter({ hasText: name }).click();
  await p.getByRole("heading", { level: 1, name, exact: true }).waitFor();
}

try {
  await scenario(
    "Unchanged polls, feed health, reading and mute revisions",
    async ({ visit, lib, article }) => {
      const p = await visit();
      const seen: string[] = [];
      p.on("request", (r) => {
        if (r.method() === "GET" && !r.url().includes("/api/icons/"))
          seen.push(new URL(r.url()).pathname);
      });
      const poll = async () => {
        const reply = p.waitForResponse(
          (r) => new URL(r.url()).pathname === "/api/status",
        );
        await p.evaluate(() =>
          document.dispatchEvent(new Event("visibilitychange")),
        );
        const res = await reply;
        assert(res.ok());
        const status = await res.json();
        assert(!status.articles);
        await p.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
        return status;
      };
      await poll();
      await p.waitForFunction(
        () => localStorage.getItem("feedreader:view") !== null,
      );
      seen.length = 0;
      await p.evaluate(async () => {
        Object.defineProperty(document, "hidden", {
          value: true,
          configurable: true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        Reflect.deleteProperty(document, "hidden");
      });
      for (let i = 0; i < 10; i++) await poll();
      assert.deepEqual(seen, Array(10).fill("/api/status"));
      lib.db.exec(
        "UPDATE feeds SET error='Temporary outage' WHERE folder='Orange'",
      );
      const { feeds } = await poll();
      assert(
        feeds.some((f: { error: string }) => f.error === "Temporary outage"),
      );
      assert(!seen.includes("/api/library"));
      lib.db
        .query("INSERT INTO progress VALUES(?,?,?,?)")
        .run(article("Orange article 1").id, 7, 0, Date.now());
      await poll();
      await button(p, "Continue reading").waitFor();
      assert(seen.includes("/api/reading"));
      assert(!seen.includes("/api/library"));
      assert(!seen.includes("/api/collections"));
      lib.db
        .query(
          "INSERT INTO feedreader_rules(name,kind,filter) VALUES('Muted','mute',?)",
        )
        .run(
          JSON.stringify({
            text: "Orange article 1",
            folder: "",
            state: "all",
            scope: "title",
            since: 0,
            until: 0,
            feed: 0,
          }),
        );
      await poll();
      assert(seen.includes("/api/collections"));
      assert(!seen.includes("/api/library"));
      assert.equal(await button(p, "Orange article 1").count(), 0);
      lib.db.exec("UPDATE articles SET saved=1 WHERE title='Blue article 1'");
      await poll();
      assert(seen.includes("/api/library"));
      await p.locator("article .save[aria-pressed=true]").first().waitFor();
      assert.equal(article("Orange article 1").seen, 0);
    },
  );

  await scenario(
    "An old offline bookmark disappears after a superseded replay",
    async ({ visit, article, lib, failOnce }) => {
      const p = await visit();
      await folder(p, "Orange");
      const id = article("Orange article 1").id;
      // Another device already removed the bookmark. Replaying a save from
      // before that removal will not advance the library revision.
      lib.db
        .query("INSERT INTO article_versions VALUES(?,?,?,?)")
        .run(id, "", String(Date.now()).padStart(16, "0") + "later", "");
      failOnce.add("/api/articles");
      await p.evaluate((id) => {
        localStorage.setItem(
          "feedreader:offline-actions",
          JSON.stringify([
            {
              ids: [id],
              action: "save",
              operation: "earlier",
              updated: Date.now() - 40000,
            },
          ]),
        );
        window.dispatchEvent(new Event("online"));
      }, id);
      await p.locator("article .save[aria-pressed=true]").waitFor();
      await p.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await p.locator("article .save[aria-pressed=false]").waitFor();
      assert.equal(article("Orange article 1").saved, 0);
      assert.equal(
        await p.evaluate(() =>
          localStorage.getItem("feedreader:offline-actions"),
        ),
        null,
      );
    },
  );
  await scenario(
    "Concurrent refreshes keep active search, mute rules and stories together",
    async ({ visit, lib, article }) => {
      const p = await visit();
      await button(p, "Advanced search").click();
      await p.getByRole("textbox", { name: "Keywords" }).fill("Green");
      await button(p, "Search library").click();
      await button(p, "Green article 2").waitFor();
      let requests = 0;
      await p.route("**/api/collections", async (route) => {
        // Simulate a publisher committing newer content while each
        // standalone collection request is on its way.
        requests++;
        lib.db
          .query("UPDATE articles SET snippet=snippet||'x' WHERE title=?")
          .run("Blue article 8");
        await route.continue();
      });
      lib.db.exec(
        "UPDATE articles SET title='Green revised' WHERE title='Green article 1'",
      );
      lib.db
        .query(
          "INSERT INTO feedreader_rules(name,kind,filter) VALUES('Muted','mute',?)",
        )
        .run(
          JSON.stringify({
            text: "Green article 2",
            folder: "",
            state: "all",
            scope: "title",
            since: 0,
            until: 0,
            feed: 0,
          }),
        );
      await p.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await button(p, "Green revised").waitFor();
      assert.equal(requests, 1);
      assert.equal(await p.locator("main article").count(), 1);
      assert.equal(await button(p, "Could not load filters. Retry").count(), 0);
      assert.equal(article("Green article 2").seen, 0);
    },
  );

  await scenario(
    "Keyboard reading ahead restores the current headline and fresh controls",
    async ({ visit, article }) => {
      const p = await visit();
      await p.emulateMedia({ reducedMotion: "no-preference" });
      await folder(p, "Blue");
      await button(p, "Blue article 1").click();
      await p.locator("dialog.reader .prose").waitFor();
      for (let n = 2; n <= 52; n++) {
        if (n === 8) continue;
        await p.keyboard.press("j");
        await p
          .getByRole("heading", {
            level: 2,
            name: "Blue article " + n,
            exact: true,
          })
          .waitFor();
      }
      await p.keyboard.press("s");
      await until(() => article("Blue article 52").saved > 0);
      await p.keyboard.press("Escape");
      await p.locator("dialog.reader").waitFor({ state: "detached" });
      await p.waitForFunction(
        () => document.activeElement?.textContent === "Blue article 52",
      );
      const top = () => p.locator("main.page").evaluate((el) => el.scrollTop);
      const baseline = await top();
      assert(baseline > 5000);
      await p.keyboard.press("Tab");
      assert(Math.abs((await top()) - baseline) < 2);
      const row = p
        .locator("article")
        .filter({ has: button(p, "Blue article 52") });
      await row.getByRole("button", { name: "Remove bookmark" }).click();
      await until(() => !article("Blue article 52").saved);
      assert.equal(article("Blue article 53").seen, 0);
    },
  );

  await scenario(
    "Mobile defaults, explicit folder choice, Reset and article menu",
    async ({ visit, article }) => {
      const p = await visit(true);
      await p.setViewportSize({ width: 320, height: 680 });
      const toggle = p.getByRole("switch", { name: "Mark as read on scroll" });
      await button(p, "Show sidebar").click();
      await button(p, "Settings").click();
      await toggle.uncheck();
      await button(p, "Close").click();
      await p.locator("dialog.manage").waitFor({ state: "detached" });
      await folder(p, "Blue");
      await button(p, "Folder preferences").click();
      assert(!(await toggle.isChecked()));
      await toggle.check();
      await button(p, "Done").click();
      await folder(p, "Green");
      await button(p, "Folder preferences").click();
      assert(!(await toggle.isChecked()));
      await button(p, "Done").click();
      await folder(p, "Blue");
      await p.reload();
      await button(p, "Folder preferences").click();
      assert(await toggle.isChecked());
      await button(p, "Use default (off)").click();
      assert(!(await toggle.isChecked()));
      await toggle.check();
      await button(p, "Reset").click();
      assert(!(await toggle.isChecked()));
      await button(p, "Done").click();
      await p.locator("dialog").waitFor({ state: "detached" });
      await button(p, "Article actions").click();
      await p.getByRole("menuitem", { name: "Mark read" }).click();
      await until(() => !!article("Blue article 1").seen);
      await button(p, "Archives").click();
      await button(p, "Article actions").click();
      await p.getByRole("menuitem", { name: "Mark unread" }).click();
      await until(() => !article("Blue article 1").seen);
      assert(!article("Blue article 1").opened);
    },
  );

  await scenario(
    "Mixed inline text restores from a device with a slow clock",
    async ({ visit, article, lib }) => {
      const id = article("Green article 1").id;
      lib.db
        .query(
          "UPDATE articles SET body='<strong>Intro</strong> '||body WHERE id=?",
        )
        .run(id);
      const p = await visit(false, -30000);
      await folder(p, "Green");
      await button(p, "Green article 1").click();
      await p.locator(".prose strong").waitFor();
      await p.locator(".reading").evaluate((el) => (el.scrollTop = 1250));
      const progress = () =>
        lib.db
          .query<{ paragraph: number; updated: number }, [number]>(
            "SELECT paragraph,updated FROM progress WHERE id=?",
          )
          .get(id);
      await until(() => !!progress()?.paragraph);
      assert(progress()!.paragraph >= 60001);
      assert(Math.abs(progress()!.updated - Date.now()) < 5000);
      await p.keyboard.press("Escape");
      await p.reload();
      await button(p, "Continue reading").click();
      await p.waitForFunction(
        () =>
          Math.abs(document.querySelector(".reading")!.scrollTop - 1250) < 5,
      );
    },
  );
  await scenario(
    "Versioned offline cover survives replacement but never an expired session",
    async ({ visit, article, lib }) => {
      const id = article("Orange article 1").id;
      const url = "https://example.org/a.jpg";
      const version = Bun.hash(url).toString(36);
      lib.db.query("UPDATE articles SET image=? WHERE id=?").run(url, id);
      for (const source of [url, "card:" + url])
        lib.db
          .query("INSERT INTO media VALUES(?,?,?,?)")
          .run(source, Buffer.from("original"), "image/webp", Date.now());
      const p = await visit();
      await folder(p, "Orange");
      await button(p, "Article actions").click();
      await p.getByRole("menuitem", { name: "Save offline" }).click();
      await p.getByText("Saved for offline reading").waitFor();
      await p.waitForFunction(() => !!navigator.serviceWorker.controller);
      lib.db
        .query("UPDATE articles SET image=? WHERE id=?")
        .run("https://example.org/b.jpg", id);
      const fetchPhoto = (size: string) =>
        p.evaluate(
          async (path) => {
            const response = await fetch(path, { cache: "no-store" });
            return [response.status, await response.text()];
          },
          "/api/images/" + id + "?size=" + size + "&v=" + version,
        );
      for (const size of ["card", "full"])
        assert.deepEqual(await fetchPhoto(size), [200, "original"]);
      lib.db.exec("DELETE FROM sessions");
      assert.equal((await fetchPhoto("full"))[0], 401);
      assert(!(await p.evaluate(() => caches.has("feedreader-downloads"))));
    },
  );
  await scenario(
    "Offline digest retries one failure and survives disconnection without a reload",
    async ({ visit, failOnce, stop, start, lib }) => {
      const p = await visit();
      await button(p, "Daily digest").click();
      const rows = p.locator("main article");
      const edition = await rows.evaluateAll((els) =>
        els.map((el) => Number(el.dataset.articleId)),
      );
      assert.equal(edition.length, 12);
      const failed = edition[2]!;
      const title = lib.articles().find((a) => a.id === failed)!.title;
      failOnce.add("/api/articles/" + failed);
      await button(p, "Save digest offline (12)").click();
      await button(p, "Retry " + title).waitFor();
      await button(p, "Retry " + title).click();
      await p.getByText("Digest saved offline").waitFor();
      await p.waitForFunction(() => !!navigator.serviceWorker.controller);
      assert.equal(lib.articles().filter((a) => a.opened).length, 0);
      await stop();
      await p.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await p.locator(".offline-hint").waitFor();
      const downloaded = await rows.evaluateAll((els) =>
        els.map((el) => Number(el.dataset.articleId)),
      );
      assert.deepEqual(downloaded.sort(), edition.sort());
      await button(p, title).click();
      await p.locator(".prose").waitFor();
      start();
    },
  );

  await scenario(
    "Summary survives failed upgrade and full text reopens offline",
    async ({ visit, article, lib, failOnce, stop, start }) => {
      const id = article("Orange article 1").id,
        link = "https://example.org/hills";
      lib.db.query("UPDATE articles SET link=? WHERE id=?").run(link, id);
      lib.db
        .query("INSERT INTO full_stories VALUES(?,?,?,?)")
        .run(id, link, "<p>Complete mountain story</p>", Date.now());
      const p = await visit(true);
      await folder(p, "Orange");
      await button(p, "Orange article 1").click();
      await button(p, "Save offline").click();
      await p.getByText("Saved for offline reading").waitFor();
      await button(p, "Full article").click();
      await p.getByText("Complete mountain story").waitFor();
      failOnce.add("/api/articles/" + id + "/full");
      await button(p, "Upgrade offline copy").click();
      await p.getByText("Could not download this story.").waitFor();
      const body = await p.evaluate(
        async (id) =>
          (await (
            await caches.open("feedreader-downloads")
          ).match("/api/articles/" + id))!.json(),
        id,
      );
      assert.equal(body.offlineFull, false);
      assert(body.body.includes("Paragraph 1"));
      await button(p, "Upgrade offline copy").click();
      await p.getByText("Full article saved offline").waitFor();
      await stop();
      await p.reload();
      await p.locator(".offline-hint").waitFor();
      await button(p, "Orange article 1").click();
      await p.getByText("Complete mountain story").waitFor();
      start();
    },
  );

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
    "Keyboard focus on mobile navigation, search and folder preferences",
    async ({ visit }) => {
      const p = await visit(true);
      await button(p, "Show sidebar").press("Enter");
      const drawer = p.getByRole("dialog", { name: "Navigation" });
      await drawer.waitFor();
      await p.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached" });
      await p.keyboard.press("Control+k");
      await p.locator("input[type=search]:focus").waitFor();
      await p.keyboard.press("Escape");
      await drawer.waitFor({ state: "detached" });
      await folder(p, "Blue");
      await p.locator("dialog.drawer").waitFor({ state: "detached" });
      await button(p, "Folder preferences").press("Enter");
      const prefs = p.getByRole("dialog", { name: "Folder preferences" });
      await prefs.waitFor();
      await p.keyboard.press("Escape");
      await prefs.waitFor({ state: "detached" });
    },
  );
  await scenario(
    "Mobile folder preferences and offline confirmation above the reader",
    async ({ visit }) => {
      const p = await visit(true);
      await folder(p, "Blue");
      await button(p, "Folder preferences").click();
      const dialog = p.getByRole("dialog", { name: "Folder preferences" });
      const autoRead = dialog.getByRole("switch", {
        name: "Mark as read on scroll",
      });
      assert(await autoRead.isChecked());
      await autoRead.click();
      assert(!(await autoRead.isChecked()));
      await dialog.getByRole("button", { name: "5 column grid view" }).click();
      await button(p, "Done").click();
      await p.locator("main .stories.grid5").waitFor();
      await button(p, "Blue article 1").click();
      await button(p, "Save offline").click();
      await p.getByText("Saved for offline reading").waitFor();
      // An element behind a native dialog can have a visible bounding box.
      await p.waitForFunction(() => {
        const toast = document.querySelector('[data-fui="toast"]');
        if (!toast) return false;
        const { x, y, width, height } = toast.getBoundingClientRect();
        return toast.contains(
          document.elementFromPoint(x + width / 2, y + height / 2),
        );
      });
    },
  );
  await scenario(
    "Search menus, calendar dismissal and saving a result to a board",
    async ({ visit }) => {
      const p = await visit();
      await button(p, "Advanced search").click();
      await p.getByRole("textbox", { name: "Keywords" }).fill("article");
      await button(p, "Search in Entire article").click();
      await p.getByRole("option", { name: "Title", exact: true }).click();
      await button(p, "Folder All folders").click();
      await p.getByRole("option", { name: "Orange", exact: true }).click();
      await button(p, "Choose date").click();
      await p.keyboard.press("Escape");
      await button(p, "Search library").click();
      await button(p, "Orange article 1").waitFor();
      assert.equal(await p.locator("main article").count(), 1);
      await button(p, "Orange article 1").click();
      await button(p, "Save to board").click();
      await p.getByRole("textbox", { name: "Board name" }).fill("Landscapes");
      await p.getByRole("textbox", { name: "Note" }).fill("A reading note");
      await p
        .locator("dialog form")
        .getByRole("button", { name: "Save to board" })
        .click();
      await p.getByText("Saved to Landscapes").waitFor();
      await p.locator("dialog:not(.reader)").waitFor({ state: "detached" });
      await p.keyboard.press("Escape");
      await p.locator("dialog.reader").waitFor({ state: "detached" });
      await button(p, "Moodboards").click();
      await p.locator(".clip").getByText("A reading note").waitFor();
    },
  );
  await scenario(
    "Keyboard photo navigation and Escape inside the mobile reader",
    async ({ visit, lib, article }) => {
      const { default: sharp } = await import("sharp");
      const photo = await sharp({
        create: { width: 80, height: 60, channels: 3, background: "#467375" },
      })
        .webp()
        .toBuffer();
      let body = "";
      for (const caption of ["Hill", "Sun"]) {
        const url = "https://example.org/" + caption + ".webp";
        lib.db
          .query("INSERT INTO media VALUES(?,?,?,?)")
          .run(url, photo, "image/webp", Date.now());
        body += `<p>${caption}</p><feedreader-image data-url="${url}" alt="${caption}"></feedreader-image>`;
      }
      lib.db
        .query("UPDATE articles SET link=?,body=? WHERE id=?")
        .run(
          "https://example.org/orange",
          body,
          article("Orange article 1").id,
        );
      const p = await visit(true);
      await p.setViewportSize({ width: 320, height: 680 });
      await folder(p, "Orange");
      await button(p, "Orange article 1").click();
      await p.locator(".prose img").first().press("Enter");
      const gallery = p.getByRole("dialog", { name: "Photo gallery" });
      await gallery.waitFor();
      await p.keyboard.press("ArrowRight");
      await gallery.getByAltText("Sun").waitFor();
      await p.keyboard.press("Escape");
      await gallery.waitFor({ state: "detached" });
      assert(await p.locator("dialog.reader").isVisible());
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
  await scenario(
    "Reading shortcuts keep focus inside the current article",
    async ({ visit }) => {
      const p = await visit();
      await folder(p, "Blue");
      await button(p, "Blue article 1").click();
      await p.locator(".reading .prose").waitFor();
      await p.keyboard.press("j");
      await p
        .getByRole("heading", { name: "Blue article 2", exact: true, level: 2 })
        .waitFor();
      await p.locator(".reading .prose").waitFor();
      assert(
        await p
          .locator(".reading")
          .evaluate((el) => el === document.activeElement),
      );
      const top = () => p.locator("main.page").evaluate((el) => el.scrollTop);
      const initial = await top();
      await p.keyboard.press("PageDown");
      await p.waitForFunction(
        () => document.querySelector(".reading")!.scrollTop > 100,
      );
      assert.equal(await top(), initial);
      await p.keyboard.press("f");
      await p.locator("dialog.reader-focus").waitFor();
    },
  );
  await scenario(
    "Article menu keeps keyboard focus on the next unread row",
    async ({ visit, article }) => {
      const p = await visit();
      await folder(p, "Blue");
      const row = p
        .locator("article")
        .filter({ has: button(p, "Blue article 17") });
      await row.getByRole("button", { name: "Article actions" }).focus();
      await p.keyboard.press("Enter");
      await p.getByRole("menuitem", { name: "Mark read" }).waitFor();
      await p.keyboard.press("Enter");
      await until(() => !!article("Blue article 17").seen);
      await p.waitForFunction(
        () => document.activeElement?.textContent === "Blue article 18",
      );
      await p.keyboard.press("Tab");
      assert(
        await p
          .locator("article")
          .filter({ has: button(p, "Blue article 18") })
          .evaluate((el) => el.contains(document.activeElement)),
      );
    },
  );
  await scenario(
    "Focus mode preserves the position in mixed text and keyboard scrolling",
    async ({ visit, lib }) => {
      lib.db.exec(
        "UPDATE articles set body='<strong>Intro</strong>'||body where title='Green article 1'",
      );
      const p = await visit();
      await p.setViewportSize({ width: 760, height: 740 });
      await folder(p, "Green");
      await button(p, "Green article 1").click();
      await p.locator(".prose").waitFor();
      const scroller = p.locator(".reading");
      await scroller.evaluate((el) => (el.scrollTop = 1450));
      const fraction = () =>
        scroller.evaluate((el) => {
          const body = el.querySelector(".prose")!.getBoundingClientRect();
          return (el.getBoundingClientRect().top + 14 - body.top) / body.height;
        });
      const initial = await fraction();
      await p.keyboard.press("f");
      await p.locator("dialog.reader-focus").waitFor();
      assert(Math.abs((await fraction()) - initial) < 0.001);
      await p.keyboard.press("f");
      await p.locator("dialog.reader:not(.reader-focus)").waitFor();
      assert(Math.abs((await fraction()) - initial) < 0.001);
      await p.keyboard.press("PageDown");
      await p.waitForFunction(
        () => document.querySelector(".reading")!.scrollTop > 1600,
      );
    },
  );

  await scenario(
    "A missing cover cannot erase a first download or expose incomplete copies",
    async ({ visit, article, lib, stop, start }) => {
      const id = article("Orange article 1").id,
        url = "https://example.org/a.jpg";
      lib.db.query("UPDATE articles SET image=? WHERE id=?").run(url, id);
      for (const source of [url, "card:" + url])
        lib.db
          .query("INSERT INTO media VALUES(?,?,?,?)")
          .run(source, Buffer.from("original"), "image/webp", Date.now());
      const p = await visit();
      await folder(p, "Orange");
      await button(p, "Article actions").click();
      lib.db.query("UPDATE articles SET image='' WHERE id=?").run(id);
      await p.getByRole("menuitem", { name: "Save offline" }).click();
      await p
        .getByText("Saved offline. Some images were unavailable.")
        .waitFor();
      await stop();
      await p.reload();
      await p.locator(".offline-hint").waitFor();
      await button(p, "Orange article 1").waitFor();
      const statuses = await p.evaluate(async (id) => {
        const cache = await caches.open("feedreader-downloads");
        const path = "/api/articles/" + id;
        const read = await fetch(path);
        const write = await fetch(path, { method: "POST" }).catch(() => null);
        await cache.delete("/.feedreader/article/" + id);
        const orphan = await fetch(path);
        return [read.status, write?.status ?? null, orphan.status];
      }, id);
      assert.deepEqual(statuses, [200, null, 404]);
      start();
    },
  );

  await scenario(
    "Remote bookmark survives disconnection and a filter rejection clears offline access",
    async ({ visit, article, lib, stop, start }) => {
      const p = await visit();
      await folder(p, "Orange");
      await button(p, "Article actions").click();
      await p.getByRole("menuitem", { name: "Save offline" }).click();
      await p.getByText("Saved for offline reading").waitFor();
      const id = article("Orange article 1").id;
      lib.db
        .query("UPDATE articles SET saved=? WHERE id=?")
        .run(Date.now(), id);
      await p.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await p.locator("article .save[aria-pressed=true]").waitFor();
      await p.waitForFunction(async (id) => {
        const cache = await caches.open("feedreader-downloads");
        return (
          (await (await cache.match("/.feedreader/article/" + id))!.json())
            .article.saved > 0
        );
      }, id);
      await stop();
      await p.reload();
      await p.locator(".offline-hint").waitFor();
      await p.locator("article .save[aria-pressed=true]").waitFor();
      start();
      lib.db.exec("DELETE FROM sessions");
      assert.equal(
        await p.evaluate(async () => (await fetch("/api/collections")).status),
        401,
      );
      assert(!(await p.evaluate(() => caches.has("feedreader-downloads"))));
    },
  );
  for (const worker of [false, true])
    await scenario(
      "Legacy HTTP image cache requires a live session " +
        (worker ? "with a worker" : "without a worker"),
      async ({ visit, lib, stop, start }) => {
        const p = await visit();
        await folder(p, "Orange");
        const image = "/api/images/9000?size=full&v=older";
        const fetchImage = () =>
          p.evaluate(async (path) => {
            const response = await fetch(path);
            await response.arrayBuffer();
            return response.status;
          }, image);
        // Prime the HTTP cache with the previous one day lifetime before
        // the worker takes control.
        await stop();
        let requests = 0;
        const legacy = Bun.serve({
          hostname: "127.0.0.1",
          port: Number(new URL(p.url()).port),
          fetch(request) {
            if (!request.url.endsWith(image))
              return new Response(null, { status: 404 });
            requests++;
            return new Response("Old image", {
              headers: {
                "Cache-Control": "private, max-age=86400",
                "Content-Type": "image/webp",
              },
            });
          },
        });
        try {
          assert.equal(await fetchImage(), 200);
          assert.equal(await fetchImage(), 200);
          assert.equal(requests, 1);
        } finally {
          await legacy.stop(true);
          start();
        }
        if (worker) {
          await button(p, "Article actions").click();
          await p.getByRole("menuitem", { name: "Save offline" }).click();
          await p.getByText("Saved for offline reading").waitFor();
          await p.waitForFunction(() => !!navigator.serviceWorker.controller);
          // Even before sign out, the old URL is no longer a valid cover.
          assert.equal(await fetchImage(), 404);
        }
        lib.db.exec("DELETE FROM sessions");
        assert.equal(
          await p.evaluate(
            async () => (await fetch("/api/collections")).status,
          ),
          401,
        );
        assert.equal(await fetchImage(), 401);
      },
    );
} finally {
  await browser.close();
}
