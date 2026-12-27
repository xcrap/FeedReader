import { validChange, type Action, type Change } from "../src/articleChanges";

const key = "feedreader:unfinished";
const prefix = key + ":";
const clockKey = "feedreader:clock-offset";
const lastKey = "feedreader:last-change";
// Keep ordinary requests small enough for a keepalive fetch during navigation.
// A folder can also contain more than the API limit of 50,000 IDs.
const chunk = 2000;

let offset = 0;
let last = 0;
try {
  offset = Number(localStorage.getItem(clockKey)) || 0;
} catch {}

// Estimate device clock skew from the last successful online snapshot.
// Keep this correction across offline reloads, before any actions are made.
export function syncClock(serverTime: number, midpoint: number) {
  if (!Number.isSafeInteger(serverTime)) return;
  offset = Math.round(serverTime - midpoint);
  try {
    localStorage.setItem(clockKey, String(offset));
  } catch {}
}

export function correctClock(serverTime: number, latest: number) {
  const local = Date.now();
  const difference = Math.max(latest, local + offset) - serverTime;
  syncClock(serverTime, local);
  return difference;
}

export function nextTime() {
  const now = Date.now() + offset;
  // Resolve a click and Undo in the same millisecond, including across tabs.
  // Ignore a previous clock that has since been corrected substantially.
  try {
    last = Math.max(last, Number(localStorage.getItem(lastKey)) || 0);
  } catch {}
  last = last > now + 30000 ? now : Math.max(now, last + 1);
  try {
    localStorage.setItem(lastKey, String(last));
  } catch {}
  return last;
}

function backups() {
  const names: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i);
    if (name?.startsWith(prefix)) names.push(name);
  }
  return names;
}

export function clearPendingWrites() {
  try {
    sessionStorage.removeItem(key);
  } catch {}
  try {
    for (const name of backups()) localStorage.removeItem(name);
    localStorage.removeItem(clockKey);
    localStorage.removeItem(lastKey);
  } catch {}
}

export function articleQueue(
  send: (change: Change) => Promise<void>,
  onError: () => void,
) {
  const waiting: Change[] = [];
  let running: Promise<void> | undefined;
  async function drain() {
    while (waiting.length) {
      const current = waiting[0]!;
      try {
        await send(current);
      } catch {
        onError();
      }
      waiting.shift();
    }
    running = undefined;
  }
  function queue(change: Change) {
    for (let i = 0; i < change.ids.length; i += chunk)
      waiting.push({ ...change, ids: change.ids.slice(i, i + chunk) });
    if (waiting.length && !running) running = drain();
  }
  function add(ids: number[], action: Action) {
    const updated = nextTime();
    const operation = crypto.randomUUID();
    // Only coalesce pending scroll actions made together. A delayed click
    // must not inherit the timestamp of a much earlier queued request.
    const previous = waiting.at(-1);
    if (
      waiting.length > 1 &&
      previous?.action === "read" &&
      action === "read" &&
      previous.updated !== undefined &&
      updated - previous.updated < 50 &&
      previous.ids.length + ids.length <= chunk
    ) {
      previous.ids.push(...ids);
    } else queue({ ids, action, updated, operation });
    return updated;
  }
  function leaving(e: PageTransitionEvent) {
    if (!waiting.length || e.persisted) return;
    // Keep a per-tab backup across reloads and tab closure. Do not start a
    // second writer in parallel with drain(). A surviving keepalive and a
    // retry on the next page carry the same operation ID and timestamp.
    const raw = JSON.stringify({ time: Date.now(), waiting });
    try {
      localStorage.setItem(prefix + crypto.randomUUID(), raw);
    } catch {
      try {
        sessionStorage.setItem(key, raw);
      } catch {}
    }
  }
  function recover(storage: Storage, name: string) {
    const raw = storage.getItem(name);
    if (!raw) return;
    storage.removeItem(name);
    const backup = JSON.parse(raw);
    if (!Array.isArray(backup?.waiting) || !Number.isSafeInteger(backup.time))
      return;
    for (const change of backup.waiting) {
      if (!validChange(change)) continue;
      if (change.operation) queue(change);
      else if (Date.now() - backup.time < 60000) add(change.ids, change.action);
    }
  }
  function resume() {
    try {
      recover(sessionStorage, key);
    } catch {}
    try {
      for (const name of backups()) recover(localStorage, name);
    } catch {}
  }
  return { add, done: () => running, leaving, resume };
}
