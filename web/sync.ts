import { api } from "./common";

type Setting = { key: string; value: string; updated: number };
export type Progress = {
  id: number;
  paragraph: number;
  full: number;
  updated: number;
};
const pending = new Map<string, Promise<void>>();
const changes = new Map<string, number>();
let revision = 0;
function send(key: string, data: object) {
  changes.set(key, ++revision);
  const task = (pending.get(key) ?? Promise.resolve())
    .then(async () => {
      await fetch("/api/reading", {
        method: "PUT",
        keepalive: true,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
    })
    .catch(() => {})
    .finally(() => {
      if (pending.get(key) === task) pending.delete(key);
    });
  pending.set(key, task);
}
export function syncSetting(key: string, value: unknown) {
  if (typeof window === "undefined" || !navigator.onLine) return;
  send(key, { key, value });
}

// Seed only absent server records on upgrade. Never replace settings from
// another browser with old local values.
export function previousSettings(storage: Storage) {
  const values: { key: string; value: object }[] = [];
  for (let i = 0; i < storage.length && values.length < 250; i++) {
    const name = storage.key(i);
    if (
      !name ||
      !/^folio:(folder:.+|position:\["(?:folder:|feed:|all"|saved"|history"))/.test(
        name,
      )
    )
      continue;
    try {
      const raw = storage.getItem(name);
      if (!raw || raw.length > 2400) continue;
      const value = JSON.parse(raw);
      if (value && typeof value === "object" && !Array.isArray(value))
        values.push({ key: name.slice(6), value });
    } catch {}
  }
  return values;
}
let seeded = false;
export async function fetchReading() {
  const start = revision;
  const { state, progress } = await api<{
    state: Setting[];
    progress: Progress[];
  }>("reading");
  for (const { key, value } of state) {
    // A scroll may finish saving after the state request started.
    if (
      !pending.has(key) &&
      (changes.get(key) ?? 0) <= start &&
      /^(view$|folder:|position:\[)/.test(key)
    ) {
      try {
        localStorage.setItem("folio:" + key, value);
      } catch {}
    }
  }
  if (!seeded) {
    seeded = true;
    try {
      const known = new Set(state.map((item) => item.key));
      const initial = previousSettings(localStorage).filter(
        (s) => !known.has(s.key) && !changes.has(s.key),
      );
      if (initial.length)
        void api("reading/seed", "POST", initial).catch(() => {
          seeded = false;
        });
    } catch {}
  }
  return progress;
}
export function saveProgress(id: number, paragraph: number, full = false) {
  send("progress:" + id, { id, paragraph, full });
}
