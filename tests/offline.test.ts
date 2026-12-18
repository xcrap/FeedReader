import { expect, test } from "bun:test";
import { localChanges, syncChanges, offlineActions } from "../web/offline";
import type { Article } from "../web/common";

test("offline actions survive a failed reconnect and a concurrent poll does not double send", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const real = globalThis.fetch;
  const key = "folio:offline-actions";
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
