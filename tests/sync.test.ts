import { expect, test } from "bun:test";
import {
  cachedProgress,
  clearReadingCache,
  fetchReading,
  forgetFolderWrites,
  saveProgress,
  syncSetting,
} from "../web/sync";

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
test("folder rename cancels queued writes only for the exact old name", () =>
  browserFixture(async (data, network) => {
    syncSetting("view", "folder:Art");
    syncSetting("folder:Art", { layout: "list" });
    syncSetting('position:["folder:Art",true,false,0]', { top: 12 });
    syncSetting("folder:Art books", { layout: "grid" });
    forgetFolderWrites("Art");
    expect([...data.keys()]).toEqual(["feedreader:outbox:folder:Art books"]);
    network.onLine = true;
    const sent: string[] = [];
    globalThis.fetch = (async (_: unknown, init: RequestInit) => {
      if (init.method === "PUT") sent.push(JSON.parse(String(init.body)).key);
      return Response.json({ state: [], progress: [] });
    }) as unknown as typeof fetch;
    syncSetting("folder:Old", { layout: "compact" });
    forgetFolderWrites("Old");
    await fetchReading();
    expect(sent).toEqual(["folder:Art books"]);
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
