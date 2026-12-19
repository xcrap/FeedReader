import { expect, test } from "bun:test";
import { previousNamespace as old } from "../src/legacy";
import { openLibrary } from "../src/db";
import { auth, digest } from "../src/auth";
import { upgradeKeys } from "../web/upgrade";
import { collectionRoutes } from "../src/collections";

test("existing logins move to the new cookie without extending their deadline", async () => {
  const lib = openLibrary(":memory:");
  const email = "reader@example.org",
    origin = "https://reader.example.org";
  const app = auth(lib, { ALLOWED_EMAIL: email, AUTH_PUBLIC_URL: origin });
  const deadline = Date.now() + 42000;
  lib.db.run("INSERT INTO sessions VALUES(?,?,?)", [
    digest("test"),
    deadline,
    email,
  ]);
  const previous = "__Host-" + old + "-session";
  const response = await app.request("/api/me", {
    headers: { cookie: previous + "=test" },
  });
  expect(await response.json()).toMatchObject({ email, expires: deadline });
  const cookies = response.headers.getSetCookie();
  const active = cookies.find((s) =>
    s.startsWith("__Host-feedreader-session=test;"),
  )!;
  expect(active).toContain(new Date(deadline).toUTCString());
  expect(active).toContain("HttpOnly");
  expect(active).toContain("Secure");
  expect(cookies.some((s) => s.startsWith(previous + "=;"))).toBeTrue();
  expect(
    await (
      await app.request("/api/me", {
        headers: { cookie: previous + "=invalid" },
      })
    ).json(),
  ).toEqual({ email: null });
  lib.db.close();
});

test("browser upgrade keeps positions and unsent actions without overwriting newer values", () => {
  const keys = new Map([
    [old + ":offline-actions", "pending"],
    [old + ":view", "old"],
    [old + ":position:1", "row"],
    ["feedreader:view", "new"],
    ["layout", "grid5"],
  ]);
  const storage = {
    get length() {
      return keys.size;
    },
    key: (i: number) => [...keys.keys()][i] ?? null,
    getItem: (k: string) => keys.get(k) ?? null,
    setItem: (k: string, v: string) => keys.set(k, v),
    removeItem: (k: string) => keys.delete(k),
  } as unknown as Storage;
  upgradeKeys(storage);
  upgradeKeys(storage);
  expect(Object.fromEntries(keys)).toEqual({
    "feedreader:offline-actions": "pending",
    "feedreader:view": "new",
    "feedreader:position:1": "row",
    layout: "grid5",
  });
});

test("existing smart folders keep their IDs through repeated upgrades", () => {
  const lib = openLibrary(":memory:");
  lib.db.run(
    `CREATE TABLE ${old}_rules(id INTEGER PRIMARY KEY, name TEXT,kind TEXT, enabled INTEGER, filter TEXT)`,
  );
  lib.db.run(`INSERT INTO ${old}_rules VALUES(5,'Daily','smart',1,'{}')`);
  const [id] = lib.subscribe([
    {
      url: "https://site.example/feed",
      site: "https://site.example",
      title: "Test",
      folder: "Daily",
    },
  ]);
  lib.db.run(
    `INSERT INTO articles(feedId, title,link,canonical,body,snippet,image,published) VALUES(?, 'A','https://site.example/post','https://site.example/post', ?, '', '', 1)`,
    [
      id!,
      `<${old}-image data-url="https://site.example/cover"></${old}-image>`,
    ],
  );
  collectionRoutes(lib);
  expect(lib.db.query("SELECT body FROM articles").get()).toEqual({
    body: '<feedreader-image data-url="https://site.example/cover"></feedreader-image>',
  });
  collectionRoutes(lib);
  expect(lib.db.query("SELECT id,name FROM feedreader_rules").all()).toEqual([
    { id: 5, name: "Daily" },
  ]);
  lib.db.close();
});
