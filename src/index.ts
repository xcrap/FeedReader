import { serveStatic } from "hono/bun";
import { reader } from "./app";
import { openLibrary } from "./db";
import { dueFeedIds } from "./sync";

const lib = openLibrary();
const { app, run, sync, warm } = reader(lib);
app.use("/*", serveStatic({ root: "./dist" }));
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT || 3999),
  fetch: app.fetch,
  idleTimeout: 60,
});
console.log("FeedReader listening on", server.url.origin);
function refresh() {
  if (sync.busy()) return;
  const due = dueFeedIds(lib);
  if (due.length) void run(due);
  else void warm().catch(() => console.warn("Image preparation interrupted"));
}
refresh();
setInterval(refresh, 60000);
