import { expect, test } from "bun:test";
import { reader } from "../src/app";
import { digest } from "../src/auth";
import { openLibrary } from "../src/db";
import { parseFeed } from "../src/parse";

function fixture() {
  const lib = openLibrary(":memory:");
  const url = "https://example.org/feed";
  const [id] = lib.subscribe([
    { title: "Journal", url, site: url, folder: "Studio" },
  ]);
  lib.saveFeed(
    id,
    parseFeed(
      "<rss><channel><item><title>A</title><link>/a</link></item><item><title>B</title><link>/b</link></item></channel></rss>",
      url,
    ),
  );
  const origin = "https://reader.example.org";
  const email = "reader@example.org";
  const { app } = reader(lib, {
    AUTH_PUBLIC_URL: origin,
    ALLOWED_EMAIL: email,
  });
  lib.db
    .query("INSERT INTO sessions VALUES (?,?,?)")
    .run(digest("fixture"), Date.now() + 10000, email);
  const request = (body: unknown) =>
    app.request("/api/articles", {
      method: "PATCH",
      headers: { origin, cookie: "__Host-feedreader-session=fixture" },
      body: JSON.stringify(body),
    });
  const first = () => lib.articles().find((a) => a.id === 1)!;
  return { lib, request, first };
}

test("late reads, repeated retries and an older bookmark cannot reverse newer choices", async () => {
  const { lib, request, first } = fixture();
  try {
    const initial = {
      ids: [1],
      action: "read",
      updated: 100,
      operation: "late",
    };
    const undo = {
      ids: [1],
      action: "unread",
      updated: 101,
      operation: "undo",
    };
    for (const change of [initial, undo, initial, initial, undo]) {
      expect((await request(change)).status).toBe(200);
    }
    await request({
      ids: [1],
      action: "unsave",
      updated: 200,
      operation: "new",
    });
    await request({ ids: [1], action: "save", updated: 199, operation: "old" });
    expect(first()).toMatchObject({ seen: 0, saved: 0, opened: 0 });
    // Clocks survive clearing both flags, then disappear with the article.
    expect(lib.db.query("SELECT id FROM article_versions").all()).toHaveLength(
      1,
    );
    lib.db.exec("DELETE FROM articles");
    expect(lib.db.query("SELECT id FROM article_versions").all()).toHaveLength(
      0,
    );
    expect((await request(initial)).status).toBe(200);
  } finally {
    lib.db.close();
  }
});

test("reconnecting preserves the newer device's read status, history order and bookmark", async () => {
  const { lib, request, first } = fixture();
  try {
    await request({
      ids: [1],
      action: "open",
      updated: 200,
      operation: "online",
    });
    await request({
      ids: [1],
      action: "unread",
      updated: 201,
      operation: "undo",
    });
    await request({
      ids: [2],
      action: "open",
      updated: 202,
      operation: "next",
    });
    await request({
      ids: [1],
      action: "save",
      updated: 203,
      operation: "bookmark",
    });
    const replay = await request({
      ids: [1],
      action: "open",
      updated: 100,
      operation: "offline",
    });
    expect(await replay.json()).toEqual({
      ok: true,
      states: [{ id: 1, seen: 0, opened: 200, saved: 203 }],
    });
    expect(
      lib
        .articles()
        .sort((a, b) => b.opened - a.opened)
        .map((a) => a.id),
    ).toEqual([2, 1]);
    // A real open can still be recorded independently of a later manual unread.
    await request({
      ids: [1],
      action: "unread",
      updated: 300,
      operation: "manual",
    });
    await request({
      ids: [1],
      action: "open",
      updated: 250,
      operation: "intermediate",
    });
    expect(first()).toMatchObject({ seen: 0, opened: 250, saved: 203 });
    await request({
      ids: [1],
      action: "history",
      updated: 350,
      operation: "finished",
    });
    expect(first()).toMatchObject({ seen: 0, opened: 350, saved: 203 });
  } finally {
    lib.db.close();
  }
});

test("versions protect existing timestamps, reject invalid clocks and resolve ties consistently", async () => {
  const { lib, request, first } = fixture();
  try {
    lib.db.exec("UPDATE articles SET opened=100,saved=200 WHERE id=1");
    const initial = { ids: [1], action: "open", updated: 99, operation: "a" };
    await request(initial);
    await request({ ...initial, action: "unsave" });
    expect(first()).toMatchObject({ seen: 0, opened: 100, saved: 200 });
    for (const change of [
      { updated: Date.now() + 86400000 },
      { updated: -1 },
      { updated: 1.5 },
      { operation: undefined },
      { operation: "" },
      { operation: "x".repeat(65) },
      { action: "unknown" },
      { ids: ["bad"] },
    ])
      expect((await request({ ...initial, ...change })).status).toBe(400);
    const one = {
      ...initial,
      ids: [1],
      action: "save",
      updated: 300,
      operation: "a",
    };
    const two = { ...one, action: "unsave", operation: "b" };
    for (const change of [one, two, two, one]) await request(change);
    expect(first().saved).toBe(0);
    expect((await request({ ids: [1], action: "open" })).status).toBe(200);
    expect(first().seen).toBe(1);
  } finally {
    lib.db.close();
  }
});
