import type { Action } from "./common";

type Change = { action: Action; ids: number[] };
const key = "feedreader:unfinished";
// Keep ordinary requests small enough for a keepalive fetch during navigation.
// A folder can also contain more than the API limit of 50,000 IDs.
const chunk = 2000;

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
  function add(ids: number[], action: Action) {
    // The first request may already be on the wire. Only merge subsequent
    // scroll events, preserving the order of Undo and explicit user actions.
    const last = waiting.at(-1);
    if (
      waiting.length > 1 &&
      last?.action === "read" &&
      action === "read" &&
      last.ids.length + ids.length <= chunk
    ) {
      last.ids.push(...ids);
      return;
    }
    for (let i = 0; i < ids.length; i += chunk)
      waiting.push({ ids: ids.slice(i, i + chunk), action });
    if (waiting.length && !running) running = drain();
  }
  function leaving(e: PageTransitionEvent) {
    if (!waiting.length || e.persisted) return;
    // Keep an ordered copy in this tab for a reload during an in-flight write.
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({ time: Date.now(), waiting }),
      );
    } catch {}
    for (const change of waiting.slice(1)) void send(change).catch(() => {});
  }
  function resume() {
    try {
      const raw = sessionStorage.getItem(key);
      if (!raw) return;
      sessionStorage.removeItem(key);
      const backup = JSON.parse(raw);
      if (Date.now() - backup.time < 60000) {
        for (const { ids, action } of backup.waiting)
          if (
            Array.isArray(ids) &&
            ids.every(Number.isSafeInteger) &&
            ["save", "unsave", "open", "read", "unread"].includes(action)
          )
            add(ids, action);
      }
    } catch {}
  }
  return { add, done: () => running, leaving, resume };
}
