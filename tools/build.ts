import { basename } from "node:path";
const outdir = process.argv[2] || "dist";
const site = await Bun.build({
  entrypoints: ["web/index.html"],
  outdir,
  minify: true,
});
if (!site.success) throw new AggregateError(site.logs, "Web build failed");
const assets = site.outputs.map((f) => "/" + basename(f.path));
const worker = await Bun.build({
  entrypoints: ["web/worker.ts"],
  target: "browser",
  outdir,
  minify: true,
  define: { SHELL_ASSETS: JSON.stringify(assets) },
});
if (!worker.success)
  throw new AggregateError(worker.logs, "Offline build failed");
console.log("Built", assets.length, "web assets and offline worker");
