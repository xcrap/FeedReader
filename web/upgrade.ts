import { previousNamespace } from "../src/legacy";

export function upgradeKeys(storage: Storage) {
  const prefix = previousNamespace + ":";
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const value = storage.getItem(key);
    if (value === null) continue;
    const dest = "feedreader:" + key.slice(prefix.length);
    if (storage.getItem(dest) === null) storage.setItem(dest, value);
    storage.removeItem(key);
  }
}

// Preserve downloads when the new worker activates before the next page load.
// Copy the account last so a partial transfer cannot serve private content.
export async function upgradeDownloads() {
  const previous = previousNamespace + "-downloads";
  if (typeof caches === "undefined" || !(await caches.has(previous))) return;
  const transfer = async () => {
    if (!(await caches.has(previous))) return;
    const from = await caches.open(previous);
    const prefix = "/." + previousNamespace + "/";
    const account = await from.match(prefix + "account");
    if (!account || !((await account.clone().json()).expires > Date.now())) {
      await caches.delete(previous);
      return;
    }
    const to = await caches.open("feedreader-downloads");
    if (await to.match("/.feedreader/account")) {
      await caches.delete(previous);
      return;
    }
    for (const req of await from.keys()) {
      const url = new URL(req.url);
      if (url.pathname === prefix + "account") continue;
      if (url.pathname.startsWith(prefix))
        url.pathname = "/.feedreader/" + url.pathname.slice(prefix.length);
      const response = await from.match(req);
      if (response) await to.put(url.href, response);
    }
    await to.put("/.feedreader/account", account);
    await caches.delete(previous);
  };
  if (navigator.locks)
    await navigator.locks.request("feedreader-upgrade", transfer);
  else await transfer();
}
export async function upgradeBrowserStorage() {
  try {
    upgradeKeys(localStorage);
  } catch {}
  try {
    upgradeKeys(sessionStorage);
  } catch {}
  await upgradeDownloads().catch(() => {});
}
