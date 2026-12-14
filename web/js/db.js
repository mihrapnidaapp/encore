// IndexedDB storage. "meta" holds the library JSON; "media" holds the song and video files;
// "art" holds cover images. Everything stays on this device.
const NAME = "encore";
const STORES = ["meta", "media", "art"];
let dbPromise;

function open() {
  dbPromise ||= new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbPromise;
}

async function run(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Storage write was aborted (the phone may be out of space)."));
  });
}

export const DB = {
  get: (store, key) => run(store, "readonly", (s) => s.get(key)),
  put: (store, key, value) => run(store, "readwrite", (s) => s.put(value, key)),
  del: (store, key) => run(store, "readwrite", (s) => s.delete(key)),
  keys: (store) => run(store, "readonly", (s) => s.getAllKeys()),
};

/** Asks the browser not to clear our data when the phone is low on space. */
export async function persistStorage() {
  try {
    if (navigator.storage?.persisted && await navigator.storage.persisted()) return true;
    return (await navigator.storage?.persist?.()) || false;
  } catch { return false; }
}

export async function storageEstimate() {
  try { return await navigator.storage.estimate(); } catch { return null; }
}
