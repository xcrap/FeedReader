import { expect, test } from "bun:test";
import {
  cachedProgress,
  clearReadingCache,
  fetchReading,
  hasPendingReading,
  finishFolderWrites,
  renameFolderWrites,
  saveProgress,
  syncSetting,
} from "../web/sync";
import { syncClock } from "../web/writes";
import {
  defaultAutoRead,
  hasAutoReadOverride,
  preferences,
  savePreferences,
  setDefaultAutoRead,
} from "../web/timeline";

async function browserFixture(
  run: (
    data: Map<string, string>,
    network: { onLine: boolean },
  ) => Promise<void>,
) {
  const data = new Map<string, string>();
  const network = { onLine: false };
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const mock = (name: string, value: unknown) => {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true });
  };
  const originalFetch = globalThis.fetch;
  try {
    mock("localStorage", {
      get length() {
        return data.size;
      },
      key: (n: number) => [...data.keys()][n],
      getItem: (s: string) => data.get(s) ?? null,
      setItem: (s: string, value: string) => data.set(s, value),
      removeItem: (s: string) => data.delete(s),
    });
    mock("window", {});
    mock("navigator", network);
    await run(data, network);
  } finally {
    globalThis.fetch = originalFetch;
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
}
test("offline reconnect retries the latest paragraph before applying server results", () =>
  browserFixture(async (data, network) => {
    saveProgress(6, 2, true);
    const last = saveProgress(6, 5, true);
    syncSetting("folder:Books", { reverse: true });
    expect(await fetchReading()).toEqual([last]);
    expect([...data.keys()].filter((k) => k.includes("outbox"))).toHaveLength(
      2,
    );
    network.onLine = true;
    const sent: unknown[] = [];
    let ok = false;
    globalThis.fetch = (async (_: unknown, init: RequestInit) => {
      if (init.method === "PUT") {
        if (!ok) return new Response(null, { status: 503 });
        sent.push(JSON.parse(String(init.body)));
        return Response.json({ ok: true });
      }
      return Response.json({
        state: [
          { key: "folder:Books", value: JSON.stringify({ reverse: ok }) },
        ],
        progress: [ok ? last : { ...last, paragraph: 2 }],
      });
    }) as unknown as typeof fetch;
    expect(await fetchReading()).toEqual([last]);
    expect(data.has("feedreader:folder:Books")).toBeFalse();
    ok = true;
    expect(await fetchReading()).toEqual([last]);
    expect(sent).toEqual([
      { id: 6, paragraph: 5, full: true, updated: last.updated },
      {
        key: "folder:Books",
        value: { reverse: true },
        updated: expect.any(Number),
      },
    ]);
    expect(data.get("feedreader:folder:Books")).toBe('{"reverse":true}');
    expect([...data.keys()].some((k) => k.includes("outbox"))).toBeFalse();
    clearReadingCache();
    expect(cachedProgress()).toEqual([]);
  }));
test("a rename waits for the current folder write and retains a failed position", () =>
  browserFixture(async (data, network) => {
    network.onLine = true;
    const reply = Promise.withResolvers<Response>();
    globalThis.fetch = (() => reply.promise) as unknown as typeof fetch;
    syncSetting('position:["folder:Art",true,false,0]', { id: 45, top: 460 });
    let finished = false;
    const wait = finishFolderWrites("Art").then(() => {
      finished = true;
    });
    await finishFolderWrites("Artist");
    expect(finished).toBeFalse();
    reply.resolve(new Response(null, { status: 503 }));
    await wait;
    renameFolderWrites("Art", "Design");
    const entry = data.get(
      'feedreader:outbox:position:["folder:Design",true,false,0]',
    );
    expect(JSON.parse(entry!)).toMatchObject({
      key: 'position:["folder:Design",true,false,0]',
      value: { id: 45, top: 460 },
    });
  }));
test("folder rename preserves deferred settings, view and positions with their original times", () =>
  browserFixture(async (data, network) => {
    syncSetting("view", "folder:Art");
    syncSetting("folder:Art", { layout: "list" });
    syncSetting('position:["folder:Art",true,false,0]', { top: 12 });
    syncSetting("folder:Art books", { layout: "grid" });
    const before = [...data]
      .filter(([key]) => key.startsWith("feedreader:outbox:"))
      .map(([, value]) => JSON.parse(value));
    const to = 'New "Art"';
    const destination = "folder:" + to;
    const position =
      "position:" + JSON.stringify([destination, true, false, 0]);
    renameFolderWrites("Art", to);
    expect(data.has("feedreader:outbox:folder:Art")).toBeFalse();
    expect(data.has("feedreader:outbox:" + position)).toBeTrue();
    network.onLine = true;
    const sent: unknown[] = [];
    globalThis.fetch = (async (_: unknown, init: RequestInit) => {
      if (init.method === "PUT") sent.push(JSON.parse(String(init.body)));
      return Response.json({ state: [], progress: [] });
    }) as unknown as typeof fetch;
    syncSetting("folder:Old", { layout: "compact" });
    renameFolderWrites("Old", "Modern");
    await fetchReading();
    expect(sent).toHaveLength(5);
    expect(sent).toContainEqual({ ...before[0], value: destination });
    expect(sent).toContainEqual({ ...before[1], key: destination });
    expect(sent).toContainEqual({ ...before[2], key: position });
    expect(sent).toContainEqual(before[3]);
    expect(sent).toContainEqual({
      key: "folder:Modern",
      value: { layout: "compact" },
      updated: expect.any(Number),
    });
    expect(
      [...data.keys()].some((k) => k.startsWith("feedreader:outbox:")),
    ).toBeFalse();
  }));
test("a poll cannot rewind a paragraph saved while its response was in flight", () =>
  browserFixture(async (_, network) => {
    network.onLine = true;
    const reply = Promise.withResolvers<Response>();
    globalThis.fetch = (async (_: unknown, init: RequestInit) =>
      init.method === "GET"
        ? reply.promise
        : Response.json({ ok: true })) as unknown as typeof fetch;
    const loading = fetchReading();
    const latest = saveProgress(22, 9);
    reply.resolve(
      Response.json({ state: [], progress: [{ ...latest, paragraph: 1 }] }),
    );
    expect(await loading).toEqual([latest]);
    expect(cachedProgress()).toEqual([latest]);
  }));
test("recently completed articles cannot evict an unfinished offline story", () =>
  browserFixture(async () => {
    const first = saveProgress(101, 3);
    for (let i = 200; i < 425; i++) saveProgress(i, 0);
    expect(cachedProgress()).toContainEqual(first);
    expect(cachedProgress()).toHaveLength(101);
    clearReadingCache();
    expect(await fetchReading()).toHaveLength(0);
  }));

test("offline paragraph and preference times follow the shared clock across reconnects", () =>
  browserFixture(async (_, network) => {
    try {
      for (const offset of [30000, -30000]) {
        network.onLine = false;
        const device = Date.now();
        const now = device + offset;
        syncClock(now, device);
        const first = saveProgress(9, 20);
        const latest = saveProgress(9, 21);
        setDefaultAutoRead(false);
        expect(first.updated).toBeGreaterThanOrEqual(now);
        expect(latest.updated).toBeGreaterThan(first.updated);
        expect(latest.updated).toBeLessThan(now + 1000);
        expect(hasPendingReading()).toBeTrue();
        const writes: unknown[] = [];
        globalThis.fetch = (async (_: unknown, init: RequestInit) => {
          if (init.method === "PUT") {
            writes.push(JSON.parse(String(init.body)));
            return Response.json({ ok: true });
          }
          return Response.json({
            state: [{ key: "autoRead", value: "true" }],
            progress: [latest],
          });
        }) as unknown as typeof fetch;
        network.onLine = true;
        expect(await fetchReading()).toEqual([latest]);
        expect(writes).toEqual([
          { id: 9, paragraph: 21, full: false, updated: latest.updated },
          { key: "autoRead", value: false, updated: expect.any(Number) },
        ]);
        const time = (writes[1] as { updated: number }).updated;
        expect(time).toBeGreaterThan(latest.updated);
        expect(time).toBeLessThan(now + 1000);
        expect(hasPendingReading()).toBeFalse();
        expect(defaultAutoRead()).toBeTrue();
      }
    } finally {
      syncClock(0, 0);
    }
  }));

test("layout changes inherit the scroll default and explicit folder choices retain priority", () =>
  browserFixture(async (data) => {
    expect(defaultAutoRead()).toBeTrue();
    savePreferences(
      "Design",
      { ...preferences("Design"), layout: "grid" },
      false,
      "keep",
    );
    data.set("feedreader:folder:Art", '{"autoRead":true}');
    setDefaultAutoRead(false);
    expect(preferences("").autoRead).toBeFalse();
    expect(preferences("Design", true).autoRead).toBeFalse();
    expect(preferences("Art").autoRead).toBeTrue();
    expect(hasAutoReadOverride("Design")).toBeFalse();
    savePreferences(
      "Design",
      { ...preferences("Design"), autoRead: true },
      false,
      "set",
    );
    savePreferences(
      "Design",
      { ...preferences("Design"), layout: "compact" },
      false,
      "keep",
    );
    expect(hasAutoReadOverride("Design")).toBeTrue();
    expect(preferences("Design", true).autoRead).toBeTrue();
    savePreferences("Design", preferences("Design"), false, "reset");
    expect(hasAutoReadOverride("Design")).toBeFalse();
    expect(preferences("Design")).toMatchObject({
      autoRead: false,
      layout: "compact",
    });
    setDefaultAutoRead(true);
    expect(preferences("Design").autoRead).toBeTrue();
  }));
