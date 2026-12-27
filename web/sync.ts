import { api } from "./common";
import { nextTime } from "./writes";

type Setting = { key: string; value: string; updated: number };
export type Progress = {
  id: number;
  paragraph: number;
  full: number;
  updated: number;
};

type Write = (
  | { key: string; value: unknown }
  | { id: number; paragraph: number; full: boolean }
) & { updated: number };
const prefix = "feedreader:outbox:";
const progressKey = "feedreader:reading-progress";
const pending = new Map<string, Promise<void>>();
const changes = new Map<string, number>();
let revision = 0;
function queued() {
  const entries = new Map<string, Write>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const name = localStorage.key(i);
      if (!name?.startsWith(prefix)) continue;
      try {
        const data = JSON.parse(localStorage.getItem(name) || "null");
        if (Number.isSafeInteger(data?.updated))
          entries.set(name.slice(prefix.length), data);
      } catch {}
    }
  } catch {}
  return entries;
}
export function hasPendingReading() {
  return pending.size > 0 || queued().size > 0;
}
export function clearReadingCache() {
  try {
    for (const key of queued().keys()) localStorage.removeItem(prefix + key);
    localStorage.removeItem(progressKey);
  } catch {}
}
// A PUT that already left this tab must finish before the server moves the
// folder. Otherwise it can recreate the old key after the rename transaction.
export async function finishFolderWrites(folder: string) {
  const view = "folder:" + folder;
  const position = "position:[" + JSON.stringify(view) + ",";
  for (const [key, task] of pending)
    if (key === view || key === "view" || key.startsWith(position)) await task;
}

// Rename the queued setting as well as its storage key. The next library load
// flushes these before it accepts the server's copy of the renamed folder.
export function renameFolderWrites(from: string, to: string) {
  const view = "folder:" + from;
  const next = "folder:" + to;
  const position = "position:[" + JSON.stringify(view) + ",";
  ++request;
  for (const [key, data] of queued()) {
    if (!("key" in data) || data.key !== key) continue;
    if (key === view) data.key = next;
    else if (key.startsWith(position))
      data.key =
        "position:[" + JSON.stringify(next) + "," + key.slice(position.length);
    else if (key === "view" && data.value === view) data.value = next;
    else continue;
    try {
      localStorage.setItem(prefix + data.key, JSON.stringify(data));
      if (key !== data.key) localStorage.removeItem(prefix + key);
      changes.set(data.key, ++revision);
    } catch {}
  }
}
function send(key: string, data: Write, persisted = true) {
  const serialized = JSON.stringify(data);
  const task = (pending.get(key) ?? Promise.resolve())
    .then(async () => {
      // Ignore superseded writes, including those from another tab.
      try {
        const latest = localStorage.getItem(prefix + key);
        if (persisted && latest !== serialized) return;
      } catch {}
      const response = await fetch("/api/reading", {
        method: "PUT",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: serialized,
      });
      if (response.status === 401) {
        location.reload();
        return;
      }
      // Deleted articles and invalid legacy settings cannot be retried.
      if (!response.ok && response.status !== 404 && response.status !== 400)
        return;
      if (localStorage.getItem(prefix + key) === serialized)
        localStorage.removeItem(prefix + key);
    })
    .catch(() => {})
    .finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
  pending.set(key, task);
  return task;
}
function enqueue(key: string, data: Write) {
  changes.set(key, ++revision);
  let persisted = false;
  try {
    localStorage.setItem(prefix + key, JSON.stringify(data));
    persisted = true;
  } catch {}
  if (navigator.onLine !== false) void send(key, data, persisted);
}
export function syncSetting(key: string, value: unknown) {
  if (typeof window !== "undefined")
    enqueue(key, { key, value, updated: nextTime() });
}
export function cachedProgress(): Progress[] {
  try {
    const rows = JSON.parse(localStorage.getItem(progressKey) ?? "[]");
    if (Array.isArray(rows))
      return rows.filter(
        (p) =>
          Number.isSafeInteger(p?.id) &&
          Number.isSafeInteger(p?.paragraph) &&
          Number.isSafeInteger(p?.updated),
      );
  } catch {}
  return [];
}
function cacheProgress(rows: Progress[]) {
  let complete = 0,
    unfinished = 0;
  const recent = rows.filter((row) =>
    row.paragraph ? ++unfinished <= 200 : ++complete <= 100,
  );
  try {
    localStorage.setItem(progressKey, JSON.stringify(recent));
  } catch {}
}
export function saveProgress(id: number, paragraph: number, full = false) {
  const updated = nextTime();
  const row = { id, paragraph, full: Number(full), updated };
  cacheProgress([row, ...cachedProgress().filter((p) => p.id !== id)]);
  enqueue("progress:" + id, { id, paragraph, full, updated });
  return row;
}
// Seed only absent server records on upgrade. Never replace settings from
// another browser with old local values.
export function previousSettings(storage: Storage) {
  const values: { key: string; value: object }[] = [];
  for (let i = 0; i < storage.length && values.length < 250; i++) {
    const name = storage.key(i);
    if (
      !name ||
      !/^feedreader:(folder:.+|position:\["(?:folder:|feed:|all"|saved"|history"))/.test(
        name,
      )
    )
      continue;
    try {
      const raw = storage.getItem(name);
      if (!raw || raw.length > 2400) continue;
      const value = JSON.parse(raw);
      if (value && typeof value === "object" && !Array.isArray(value))
        values.push({ key: name.slice("feedreader:".length), value });
    } catch {}
  }
  return values;
}

let seeded = false;
let request = 0;
export async function fetchReading() {
  const sequence = ++request;
  if (navigator.onLine === false) return cachedProgress();
  const waiting = queued();
  // Flush before fetching so a reconnect cannot replace a local paragraph
  // with the last position that was saved while online.
  for (const [key, data] of waiting) {
    await (pending.get(key) ?? send(key, data));
    if (sequence !== request) return null;
  }
  const start = revision;
  const { state, progress } = await api<{
    state: Setting[];
    progress: Progress[];
  }>("reading");
  if (sequence !== request) return null;
  const unsaved = queued();
  const local = (key: string) =>
    pending.has(key) || unsaved.has(key) || (changes.get(key) ?? 0) > start;
  for (const { key, value } of state) {
    if (!local(key) && /^(view$|autoRead$|folder:|position:\[)/.test(key)) {
      try {
        localStorage.setItem("feedreader:" + key, value);
      } catch {}
    }
  }
  if (!seeded) {
    seeded = true;
    try {
      const known = new Set(state.map((item) => item.key));
      const initial = previousSettings(localStorage).filter(
        (s) => !known.has(s.key) && !changes.has(s.key) && !local(s.key),
      );
      if (initial.length)
        void api("reading/seed", "POST", initial).catch(() => {
          seeded = false;
        });
    } catch {}
  }
  const kept = cachedProgress().filter((row) => local("progress:" + row.id));
  const ids = new Set(kept.map((p) => p.id));
  const result = [...kept, ...progress.filter((row) => !ids.has(row.id))].sort(
    (a, b) => b.updated - a.updated,
  );
  cacheProgress(result);
  return result;
}
