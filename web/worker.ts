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
async function fallback(
  request: Request,
  url: URL,
  missing = Response.error(),
) {
  if (url.pathname === "/" || SHELL_ASSETS.includes(url.pathname)) {
    const shellCache = await caches.open(shell);
    return (
      (await shellCache.match(
        url.pathname === "/" ? "/index.html" : url.pathname,
      )) ?? Response.error()
    );
  }
  const story = /^\/api\/(?:articles|images)\/(\d+)(?:\/|$)/.exec(url.pathname);
  if (!story && url.pathname !== "/api/me" && url.pathname !== "/api/library")
    return missing;
  if (!(await caches.has(downloads))) return missing;
  const cache = await caches.open(downloads);
  const account = await (await cache.match("/.feedreader/account"))?.json();
  // A first download writes its photos before the account. A missing photo
  // must not delete that in-progress cache or make the partial copy readable.
  if (!account) return missing;
  if (!account.expires || account.expires <= Date.now()) {
    await caches.delete(downloads);
    return missing;
  }
  if (story && !(await cache.match("/.feedreader/article/" + story[1])))
    return new Response(null, { status: 404 });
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
  if (url.origin !== location.origin) return;
  // Any API request may be the first to observe session revocation.
  // Only explicitly supported GETs can use an offline response.
  if (
    !url.pathname.startsWith("/api/") &&
    (req.method !== "GET" ||
      (url.pathname !== "/" && !SHELL_ASSETS.includes(url.pathname)))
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
      // Older versions allowed these URLs to stay fresh in the browser's
      // HTTP cache for a day. Always check with the server before reuse.
      const revalidate =
        req.method === "GET" &&
        req.cache !== "no-store" &&
        req.cache !== "reload" &&
        /^\/api\/(images|icons|clips)\//.test(url.pathname);
      let response: Response;
      try {
        response = revalidate
          ? await fetch(req, { cache: "no-cache" })
          : await fetch(req);
      } catch {
        return req.method === "GET" ? fallback(req, url) : Response.error();
      }
      // Never replace an authentication refusal with a cached response,
      // including when the storage backend itself is unavailable.
      const account =
        url.pathname === "/api/me" && response.ok
          ? await response
              .clone()
              .json()
              .catch(() => undefined)
          : undefined;
      if (
        response.status === 401 ||
        response.status === 403 ||
        (url.pathname === "/api/logout" && response.ok) ||
        account?.email === null
      ) {
        await caches.delete(downloads).catch(() => {});
        await caches.delete(previousNamespace + "-downloads").catch(() => {});
      }
      if (
        req.method === "GET" &&
        response.status === 404 &&
        url.pathname.startsWith("/api/images/")
      ) {
        return fallback(req, url, response);
      }
      return response;
    })(),
  );
});
export {};
