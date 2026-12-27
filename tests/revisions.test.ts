import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectionRoutes, type Collections } from "../src/collections";
import { openLibrary } from "../src/db";
import { mediaStore } from "../src/media";
import { readingRoutes } from "../src/reading";
import { revisions } from "../src/revisions";
import { blankFilter } from "../web/collectionLogic";

const feed = {
  title: "Test journal",
  folder: "Ocean",
  url: "https://example.org/feed",
  site: "https://example.org",
};

function story(n: number) {
  return {
    title: "Story " + n,
    published: 1000 + n,
    guid: String(n),
    link: feed.site + "/" + n,
    body: "<p>Voyage</p>",
    snippet: "Voyage",
    image: "",
  };
}

function fixture(filename = ":memory:") {
  const lib = openLibrary(filename);
  readingRoutes(lib, mediaStore(lib));
  const app = collectionRoutes(lib);
  const [id] = lib.subscribe([feed]);
  lib.saveFeed(id!, { ...feed, items: [story(1)] });
  const get = async () => {
    const response = await app.request("/api/collections");
    expect(response.status).toBe(200);
    return (await response.json()) as Collections;
  };
  const filter = { ...blankFilter, text: "Voyage", folder: feed.folder };
  lib.db
    .query(
      "INSERT INTO feedreader_rules(name,kind,filter) VALUES('Ocean','smart',?)",
    )
    .run(JSON.stringify(filter));
  return { lib, db: lib.db, id: id!, get, app };
}

test("only changes to visible fields advance each snapshot and cache hits skip rule and duplicate queries", async () => {
  const { lib, db, get } = fixture();
  try {
    const original = revisions(lib);
    const first = await get();
    expect(first.revision).toBe(original.collections);
    expect(first.rules[0]!.ids).toEqual([1]);
    expect(revisions(lib)).toEqual(original);
    db.exec(`
      UPDATE articles SET title=title,snippet=snippet,body=body,guid='updated';
      UPDATE feeds SET folder=folder,paused=paused;
      INSERT INTO media VALUES('https://example.org/1.jpg',x'AB','image/jpeg',1);
      INSERT INTO sessions VALUES('fake',1,'reader@example.org');
    `);
    expect(revisions(lib)).toEqual(original);
    db.exec("UPDATE feeds SET checked=checked+1");
    expect(revisions(lib)).toEqual({ ...original, feeds: original.feeds + 1 });
    db.exec(`
      INSERT INTO progress(id,paragraph,updated) VALUES(1,2,3);
      UPDATE progress SET paragraph=5,updated=6;
      INSERT INTO reader_state VALUES('view','"today"',3);
      UPDATE reader_state SET value='"all"',updated=4;
    `);
    expect(revisions(lib).reading).toBe(original.reading + 4);
    db.exec("UPDATE articles SET seen=1,opened=20,saved=30");
    expect(revisions(lib)).toEqual({
      ...original,
      feeds: original.feeds + 1,
      reading: original.reading + 4,
      library: original.library + 1,
    });
    const query = spyOn(db, "query");
    try {
      expect(await get()).toEqual(first);
      expect(
        query.mock.calls.every(([sql]) => sql.includes("feedreader_revisions")),
      ).toBeTrue();
    } finally {
      query.mockRestore();
    }
    db.exec("UPDATE articles SET image='https://example.org/1.jpg'");
    expect(revisions(lib).library).toBe(original.library + 2);
    expect(revisions(lib).collections).toBe(original.collections);
    const beforeRollback = revisions(lib);
    db.exec("BEGIN; DELETE FROM feeds; ROLLBACK;");
    expect(revisions(lib)).toEqual(beforeRollback);
    collectionRoutes(lib);
    expect(revisions(lib)).toEqual(beforeRollback);
  } finally {
    db.close();
  }
});

test("persistent triggers track importer commits, moves, pauses, full text and cascades", async () => {
  const folder = mkdtempSync(join(tmpdir(), "feedreader-revisions-"));
  const path = join(folder, "example.sqlite");
  const { lib, db, get } = fixture(path);
  const importer = openLibrary(path);
  try {
    const first = await get();
    expect(first.duplicates).toEqual([]);
    const original = revisions(lib);
    const source = { ...feed, url: "https://other.example.org/feed" };
    const [id] = importer.subscribe([source]);
    importer.saveFeed(id!, { ...source, items: [story(1)] });
    const next = revisions(lib);
    for (const key of ["feeds", "library", "collections"] as const)
      expect(next[key]).toBeGreaterThan(original[key]);
    expect(next.reading).toBe(original.reading);
    const added = await get();
    expect(added.revision).toBe(next.collections);
    expect(added.duplicates).toEqual([[2, 1]]);
    expect(added.rules[0]!.ids).toEqual([2, 1]);
    importer.db.exec("UPDATE feeds SET folder='Science' WHERE id=2");
    expect((await get()).rules[0]!.ids).toEqual([1]);
    importer.db.exec("UPDATE feeds SET paused=1 WHERE id=2");
    expect((await get()).duplicates).toEqual([]);
    importer.db.exec("UPDATE articles SET body='',snippet='' WHERE id=1");
    expect((await get()).rules[0]!.ids).toEqual([]);
    const before = revisions(lib);
    importer.db.exec(
      "INSERT INTO full_stories SELECT id,link,'Voyage',10 FROM articles WHERE id=1",
    );
    expect(revisions(lib)).toEqual({
      ...before,
      collections: before.collections + 1,
    });
    expect((await get()).rules[0]!.ids).toEqual([1]);
    importer.db.exec("UPDATE full_stories SET body='Maps' WHERE id=1");
    expect((await get()).rules[0]!.ids).toEqual([]);
    db.exec("INSERT INTO progress(id,paragraph,updated) VALUES(1,2,3)");
    const beforeDelete = revisions(lib);
    importer.db.exec("DELETE FROM feeds WHERE id=1");
    const deleted = revisions(lib);
    for (const key of ["feeds", "library", "collections", "reading"] as const)
      expect(deleted[key]).toBeGreaterThan(beforeDelete[key]);
    expect((await get()).revision).toBe(deleted.collections);
  } finally {
    importer.db.close();
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("a rule edited while FTS indexing yields is evaluated in the returned revision", async () => {
  const { lib, db, id, get, app } = fixture();
  try {
    lib.saveFeed(id, {
      ...feed,
      items: Array.from({ length: 110 }, (_, i) => story(i + 1)),
    });
    const result = get();
    const pending = db
      .query<{ n: number }, []>(
        "SELECT count(*) AS n FROM feedreader_search_dirty",
      )
      .get()!.n;
    expect(pending).toBeGreaterThan(0);
    expect(pending).toBeLessThan(110);
    const filter = { ...blankFilter, text: "Harbour" };
    db.query("UPDATE feedreader_rules SET kind='mute',filter=?").run(
      JSON.stringify(filter),
    );
    db.exec("UPDATE articles SET body='<p>Harbour</p>' WHERE id=1");
    const search = app.request("/api/collections/search", {
      method: "POST",
      body: JSON.stringify(filter),
    });
    const revision = revisions(lib).collections;
    const snapshot = await result;
    expect(snapshot.revision).toBe(revision);
    expect(snapshot.rules[0]).toMatchObject({ kind: "mute", ids: [1] });
    expect(await (await search).json()).toEqual({ revision, ids: [1] });
    expect(await get()).toEqual(snapshot);
  } finally {
    db.close();
  }
});
