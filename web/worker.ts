import { previousNamespace } from "../src/legacy";
import { upgradeDownloads } from "./upgrade";
// The HTTP shell contains no account data. Only explicitly downloaded stories
// are eligible for private offline fallback, and only on a network failure.
declare const SHELL_ASSETS: string[];
const shell =
  "feedreader-shell-" + SHELL_ASSETS.find((url) => url.endsWith(".js"));
const downloads = "feedreader-downloads";
type Lifetime = { waitUntil(task: Promise<unknown>): void };
declare const self: {
  clients: { claim(): Promise<void> };
  skipWaiting(): Promise<void>;
  addEventListener(
    name: "install" | "activate",
    cb: (e: Lifetime) => void,
  ): void;
  addEventListener(
    name: "fetch",
    cb: (
      e: Lifetime & {
        request: Request;
        respondWith(r: Promise<Response>): void;
      },
    ) => void,
  ): void;
};
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(shell);
      await cache.addAll(SHELL_ASSETS);
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      await upgradeDownloads().catch(() => {});
      for (const name of await caches.keys())
        if (
          (name.startsWith("feedreader-shell-") ||
            name.startsWith(previousNamespace + "-shell-")) &&
          name !== shell
        )
          await caches.delete(name);
      await self.clients.claim();
    })(),
  ),
);
async function fallback(request: Request, url: URL) {
  if (url.pathname === "/api/status") return Response.error();
  if (url.pathname === "/" || SHELL_ASSETS.includes(url.pathname)) {
    const shellCache = await caches.open(shell);
    return (
      (await shellCache.match(
        url.pathname === "/" ? "/index.html" : url.pathname,
      )) ?? Response.error()
    );
  }
  const cache = await caches.open(downloads);
  const account = await (await cache.match("/.feedreader/account"))?.json();
  if (!account?.expires || account.expires <= Date.now()) {
    await caches.delete(downloads);
    return Response.error();
  }
  if (url.pathname === "/api/me")
    return Response.json({ ...account, offline: true });
  if (url.pathname === "/api/library") {
    const entries = (await cache.keys()).filter((k) =>
      new URL(k.url).pathname.startsWith("/.feedreader/article/"),
    );
    const records = (
      await Promise.all(
        entries.map(async (key) => (await cache.match(key))?.json()),
      )
    ).filter(Boolean);
    const feeds = new Map(records.map((r) => [r.feed.id, r.feed]));
    return Response.json({
      offline: true,
      busy: false,
      feeds: [...feeds.values()],
      articles: records
        .map((r) => r.article)
        .sort((a, b) => b.published - a.published),
    });
  }
  if (/^\/api\/articles\/\d+\/full$/.test(url.pathname)) {
    const saved = await cache.match(url.pathname.slice(0, -5));
    if (saved?.headers.get("X-FeedReader-Version") === "full") return saved;
  }
  const item = await cache.match(request);
  return item ?? new Response(null, { status: 404 });
}
self.addEventListener("fetch", (event) => {
  const req = event.request,
    url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (
    url.pathname !== "/" &&
    !SHELL_ASSETS.includes(url.pathname) &&
    !/^\/api\/(me$|status$|library$|articles\/\d+|images\/\d+)/.test(
      url.pathname,
    )
  )
    return;
  event.respondWith(
    (async () => {
      if (
        SHELL_ASSETS.includes(url.pathname) &&
        url.pathname !== "/index.html"
      ) {
        const cached = await (await caches.open(shell)).match(url.pathname);
        if (cached) return cached;
      }
      let response: Response;
      try {
        response = await fetch(req);
      } catch {
        return fallback(req, url);
      }
      // Never replace an authentication refusal with a cached response,
      // including when the storage backend itself is unavailable.
      if (response.status === 401 || response.status === 403) {
        await caches.delete(downloads).catch(() => {});
        await caches.delete(previousNamespace + "-downloads").catch(() => {});
      }
      if (
        response.status === 404 &&
        url.pathname.startsWith("/api/images/") &&
        (await caches.has(downloads))
      ) {
        return fallback(req, url);
      }
      return response;
    })(),
  );
});
export {};
