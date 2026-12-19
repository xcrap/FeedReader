import { expect, test } from "bun:test";
import {
  downloadBody,
  localLibrary,
  localChanges,
  syncChanges,
  offlineActions,
} from "../web/offline";
import type { Article, Feed } from "../web/common";

test("offline actions survive a failed reconnect and a concurrent poll does not double send", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const real = globalThis.fetch;
  const key = "feedreader:offline-actions";
  const queue = (["open", "save", "unread"] as const).map((action) => ({
    ids: [1],
    action,
  }));
  const storage = new Map([[key, JSON.stringify(queue)]]);
  const row = { id: 1, seen: 0, saved: 0, opened: 0 } as Article;
  const sent: string[] = [];
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key),
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    });
    globalThis.fetch = (async () => {
      throw new TypeError("disconnected");
    }) as unknown as typeof fetch;
    await expect(syncChanges()).rejects.toThrow("disconnected");
    expect(offlineActions()).toEqual(queue);
    localChanges([row]);
    expect(row.seen).toBe(0);
    expect(row.saved).toBeGreaterThan(0);
    expect(row.opened).toBeGreaterThan(0);
    globalThis.fetch = (async (_: unknown, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)).action);
      if (sent.length === 1)
        storage.set(
          key,
          JSON.stringify([...queue, { ids: [1], action: "unsave" }]),
        );
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    await Promise.all([syncChanges(), syncChanges()]);
    expect(sent).toEqual(["open", "save", "unread", "unsave"]);
    expect(offlineActions()).toEqual([]);
  } finally {
    globalThis.fetch = real;
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("the downloaded version retains its title and cover and uses current read state", () => {
  const copy = {
    id: 1,
    feedId: 3,
    title: "Saved",
    published: 1,
    imageVersion: "old",
    seen: 0,
    saved: 0,
    opened: 0,
  } as Article;
  const other = { ...copy, id: 2, published: 2 };
  const updated = {
    ...copy,
    title: "New",
    imageVersion: "new",
    seen: 1,
    saved: 90,
    opened: 55,
  };
  const feed = { id: 3 } as Feed;
  const rows = localLibrary(
    new Map([
      [1, { article: copy, feed }],
      [2, { article: other, feed }],
    ]),
    [updated],
  );
  expect(rows).toEqual([other, { ...copy, seen: 1, saved: 90, opened: 55 }]);
  expect(copy.seen).toBe(0);
});

test("downloads honor expiry, local removal and the previously saved article version", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const records = new Map<string, unknown>([
    ["/.feedreader/account", { expires: Date.now() + 10000 }],
    ["/.feedreader/article/1", {}],
    ["/api/articles/1", { body: "Full text", embeddedCover: false }],
    ["/api/articles/1/full", {}],
  ]);
  const cache = {
    match: async (name: string) =>
      records.has(name) ? Response.json(records.get(name)) : undefined,
  };
  try {
    Object.defineProperty(globalThis, "caches", {
      value: { open: async () => cache },
      configurable: true,
    });
    expect(await downloadBody(1)).toMatchObject({
      body: "Full text",
      offlineFull: true,
    });
    records.set("/api/articles/1", { body: "Summary", offlineFull: false });
    expect(await downloadBody(1)).toMatchObject({
      body: "Summary",
      offlineFull: false,
    });
    records.delete("/.feedreader/article/1");
    await expect(downloadBody(1)).rejects.toThrow("unavailable");
    records.set("/.feedreader/article/1", {});
    records.set("/.feedreader/account", { expires: Date.now() - 1 });
    await expect(downloadBody(1)).rejects.toThrow("unavailable");
  } finally {
    if (original) Object.defineProperty(globalThis, "caches", original);
    else Reflect.deleteProperty(globalThis, "caches");
  }
});
