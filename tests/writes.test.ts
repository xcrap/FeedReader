import { expect, test, setSystemTime } from "bun:test";
import type { Change } from "../src/articleChanges";
import { articleQueue, syncClock } from "../web/writes";

test("scroll coalescing preserves explicit Undo and bookmark order", async () => {
  const log: string[] = [];
  const writer = articleQueue(
    async ({ ids, action }) => {
      log.push(action + " " + ids.join(","));
    },
    () => {
      throw new Error("failed");
    },
  );
  writer.add([1], "read");
  writer.add([2], "read");
  writer.add([3], "read");
  writer.add([2, 3], "unread");
  writer.add([3], "save");
  writer.add([4], "read");
  await writer.done();
  expect(log).toEqual(["read 1", "read 2,3", "unread 2,3", "save 3", "read 4"]);
});

test("a folder above the request limit can be marked and restored", async () => {
  const counts = { read: 0, unread: 0 };
  let max = 0;
  const writer = articleQueue(
    async ({ ids, action }) => {
      max = Math.max(max, ids.length);
      if (action === "read" || action === "unread")
        counts[action] += ids.length;
    },
    () => {
      throw new Error("failed");
    },
  );
  const all = Array.from({ length: 50010 }, (_, i) => i + 1);
  writer.add(all, "read");
  writer.add(all, "unread");
  await writer.done();
  expect(counts).toEqual({ read: all.length, unread: all.length });
  expect(max).toBeLessThanOrEqual(50000);
});
test("a reload recovers an outstanding read followed by Undo in the same tab", async () => {
  const original = Object.getOwnPropertyDescriptor(
    globalThis,
    "sessionStorage",
  );
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  try {
    const first = articleQueue(
      async () => {},
      () => {},
    );
    first.add([10], "read");
    first.add([10], "unread");
    first.leaving({ persisted: false } as PageTransitionEvent);
    const actions: string[] = [];
    const next = articleQueue(
      async ({ action }) => {
        actions.push(action);
      },
      () => {},
    );
    next.resume();
    await next.done();
    expect(actions).toEqual(["read", "unread"]);
    expect(storage.size).toBe(0);
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original);
    else Reflect.deleteProperty(globalThis, "sessionStorage");
  }
});

test("a delayed write and the reloaded page share the same operation identity", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return storage.size;
      },
      key: (i: number) => [...storage.keys()][i],
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
  });
  const { promise, resolve } = Promise.withResolvers<void>();
  const captured: Change[] = [];
  const old = articleQueue(
    async (change) => {
      captured.push(change);
      await promise;
    },
    () => {},
  );
  try {
    const time = Date.now();
    setSystemTime(time);
    syncClock(time - 120000, time);
    old.add([1], "read");
    old.add([1], "unread");
    old.leaving({ persisted: false } as PageTransitionEvent);
    expect(captured.map((c) => c.action)).toEqual(["read"]);
    const recovered: Change[] = [];
    const next = articleQueue(
      async (change) => {
        recovered.push(change);
      },
      () => {},
    );
    next.resume();
    await next.done();
    expect(recovered.map((c) => c.action)).toEqual(["read", "unread"]);
    expect(recovered[0]!.updated).toBe(time - 120000);
    expect(recovered[1]!.updated).toBeGreaterThan(recovered[0]!.updated!);
    expect(recovered[0]!.operation).toBeTruthy();
    expect(recovered[0]!.operation).not.toBe(recovered[1]!.operation);
    resolve();
    await old.done();
    expect(captured).toEqual(recovered);
    next.resume();
    expect(recovered.length).toBe(2);
  } finally {
    resolve();
    setSystemTime();
    syncClock(1000, 1000);
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
