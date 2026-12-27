import { basename, join, resolve } from "node:path";
const outdir = process.argv[2] || "dist";
// Bundle only the styles used in React. Bun handles the referenced assets
// so the offline shell gets the same hashed files as the online interface.
const forma = resolve("node_modules/.cache/feedreader/forma");
const styles =
  await Bun.$`bun run --bun fui build -i 'web/**/*.tsx' -o ${forma}`
    .quiet()
    .nothrow();
if (styles.exitCode)
  console.warn("Using the full Forma stylesheet.", styles.stderr.toString());
const site = await Bun.build({
  entrypoints: ["web/index.html"],
  outdir,
  minify: true,
  plugins: [
    {
      name: "forma",
      setup(build) {
        if (styles.exitCode) return;
        build.onResolve({ filter: /^formafui\/styles\.css$/ }, () => ({
          path: join(forma, "forma.min.css"),
        }));
      },
    },
  ],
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
