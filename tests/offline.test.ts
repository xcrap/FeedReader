import { expect, test } from "bun:test";
import {
  applyChange,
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

test("a queued open does not undo a newer optimistic unread on the offline toolbar", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const actions = [
    { ids: [1], action: "open", updated: 44, operation: "original" },
  ];
  const entry = { id: 1, feedId: 3, seen: 0, saved: 0, opened: 0 } as Article;
  const feed = { id: 3 } as Feed;
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: () => JSON.stringify(actions) },
    });
    localChanges([entry]);
    expect(entry).toMatchObject({ seen: 1, opened: 44 });
    const live = { ...entry };
    applyChange(live, "unread", 45);
    const copies = new Map([[1, { article: entry, feed }]]);
    expect(localLibrary(copies, [live])[0]).toMatchObject({
      seen: 0,
      opened: 44,
    });
    applyChange(live, "history", 46);
    expect(live).toMatchObject({ seen: 0, opened: 46 });
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("replay reconciles a downloaded article with the server's newer state", async () => {
  const props = ["localStorage", "window", "location", "caches", "fetch"];
  const originals = props.map((key) =>
    Object.getOwnPropertyDescriptor(globalThis, key),
  );
  const queue = [
    { ids: [1], action: "open", updated: 40, operation: "offline" },
  ];
  const entry = {
    article: { id: 1, title: "Saved", seen: 0, saved: 0, opened: 0 },
    feed: { id: 1 },
  };
  let copy = entry;
  const cache = {
    match: async () => Response.json(copy),
    put: async (_: Request, value: Response) => {
      copy = await value.json();
    },
  };
  const globals = [
    { getItem: () => JSON.stringify(queue), removeItem: () => queue.pop() },
    { caches: true },
    { origin: "https://reader.example.org" },
    { has: async () => true, open: async () => cache },
    async () =>
      Response.json({
        ok: true,
        states: [{ id: 1, seen: 0, saved: 80, opened: 70 }],
      }),
  ];
  try {
    props.forEach((key, i) =>
      Object.defineProperty(globalThis, key, {
        configurable: true,
        value: globals[i],
      }),
    );
    await syncChanges();
    expect(copy.article).toEqual({
      id: 1,
      title: "Saved",
      seen: 0,
      saved: 80,
      opened: 70,
    });
    expect(queue).toHaveLength(0);
  } finally {
    props.forEach((key, i) => {
      const old = originals[i];
      if (old) Object.defineProperty(globalThis, key, old);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
});

test("an offline device clock correction survives a failed retry without blocking later choices", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const real = globalThis.fetch;
  const key = "feedreader:offline-actions";
  const now = Date.now();
  const queue = [
    {
      ids: [1],
      action: "read" as const,
      updated: now + 120000,
      operation: "first",
    },
    {
      ids: [1],
      action: "unread" as const,
      updated: now + 120020,
      operation: "undo",
    },
  ];
  const storage = new Map([[key, JSON.stringify(queue)]]);
  const sent: unknown[] = [];
  try {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key),
        removeItem: (key: string) => storage.delete(key),
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
    globalThis.fetch = (async (_: unknown, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      if (sent.length === 1)
        return Response.json(
          { serverTime: now, error: "Clock" },
          { status: 400 },
        );
      if (sent.length === 2) throw new TypeError("disconnected");
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    await expect(syncChanges()).rejects.toThrow("disconnected");
    const corrected = [
      { ...queue[0], updated: now - 20 },
      { ...queue[1], updated: now },
    ];
    expect(offlineActions()).toEqual(corrected);
    await syncChanges();
    expect(sent).toEqual([queue[0], corrected[0], ...corrected]);
    expect(offlineActions()).toEqual([]);
  } finally {
    globalThis.fetch = real;
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
