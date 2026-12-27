import { expect, test } from "bun:test";
import type { Article, Feed } from "../web/common";
import { syncDownloadedState } from "../web/offline";

test("fresh snapshots only update changed downloaded state, preserving concurrent and queued choices", async () => {
  const priorCache = Object.getOwnPropertyDescriptor(globalThis, "caches");
  const priorStorage = Object.getOwnPropertyDescriptor(
    globalThis,
    "localStorage",
  );
  const priorLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  const saved = [1, 2, 3, 4].map(
    (id) =>
      ({
        id,
        title: "Saved",
        imageVersion: "initial",
        opened: 0,
        seen: 0,
        saved: 0,
      }) as Article,
  );
  const copies = new Map(
    saved.map((article) => [article.id, { article, feed: { id: 5 } as Feed }]),
  );
  const rows = new Map(
    saved.map((article) => [
      "/.feedreader/article/" + article.id,
      { article: { ...article }, feed: { id: 5 } },
    ]),
  );
  const seen: string[] = [];
  const locks: string[] = [];
  const writes: string[] = [];
  const cache = {
    async match(key: string) {
      seen.push(key);
      return Response.json(rows.get(key));
    },
    async put(key: string, value: Response) {
      writes.push(key);
      rows.set(key, await value.json());
    },
  };
  try {
    Object.defineProperty(globalThis, "caches", {
      configurable: true,
      value: { has: async () => true, open: async () => cache },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: () => JSON.stringify([{ ids: [3], action: "save" }]) },
    });
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request(key: string, run: () => Promise<void>) {
          locks.push(key);
          if (key.endsWith("/2")) rows.get(key)!.article.saved = 99;
          return run();
        },
      },
    });
    expect(await syncDownloadedState(copies, saved)).toBe(copies);
    expect(seen).toEqual([]);
    const newer = saved.map((article) =>
      article.id === 4
        ? article
        : {
            ...article,
            title: "New",
            imageVersion: "updated",
            saved: 80,
            seen: 1,
            opened: 42,
          },
    );
    const updated = await syncDownloadedState(copies, newer);
    expect(locks).toEqual(["/.feedreader/article/1", "/.feedreader/article/2"]);
    expect(seen).toEqual(locks);
    expect(writes).toEqual(["/.feedreader/article/1"]);
    expect(rows.get("/.feedreader/article/2")!.article.saved).toBe(99);
    expect(rows.get("/.feedreader/article/3")!.article.saved).toBe(0);
    expect(updated.get(1)).toMatchObject({
      article: { ...saved[0]!, saved: 80, seen: 1, opened: 42 },
      feed: { id: 5 },
    });
    expect(rows.get("/.feedreader/article/1")).toEqual(updated.get(1));
    expect(copies.get(1)!.article.saved).toBe(0);
  } finally {
    if (priorCache) Object.defineProperty(globalThis, "caches", priorCache);
    else Reflect.deleteProperty(globalThis, "caches");
    if (priorStorage)
      Object.defineProperty(globalThis, "localStorage", priorStorage);
    else Reflect.deleteProperty(globalThis, "localStorage");
    if (priorLocks) Object.defineProperty(navigator, "locks", priorLocks);
    else Reflect.deleteProperty(navigator, "locks");
  }
});
