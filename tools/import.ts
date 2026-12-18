import { outlines } from "../src/parse";
import { openLibrary } from "../src/db";
import { synchronizer } from "../src/sync";
const path = process.argv[2];
if (!path) throw new Error("Provide an OPML file path");
const lib = openLibrary();
const entries = outlines(await Bun.file(path).text());
const added = lib.subscribe(entries);
console.log("New subscriptions:", added.length);
await synchronizer(lib).start(added);
console.log(
  "Unavailable feeds:",
  lib.feeds().filter((f) => f.error).length,
  "Articles:",
  lib.articles().length,
);
lib.db.close();
