// Tiny IndexedDB key-value store (persisted execution log, resumes across reloads).
let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    try {
      const r = indexedDB.open('flopkizuna', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('kv'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  });
  return dbp;
}
export async function kvGet(k) {
  try {
    const db = await open();
    return await new Promise((res, rej) => {
      const req = db.transaction('kv', 'readonly').objectStore('kv').get(k);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  } catch { return null; }
}
export async function kvSet(k, v) {
  try {
    const db = await open();
    return await new Promise((res, rej) => {
      const st = db.transaction('kv', 'readwrite').objectStore('kv');
      st.put(v, k);
      st.oncomplete = () => res(true);
      st.onerror = () => rej(st.error);
    });
  } catch { return false; }
}
export async function kvDel(k) {
  try {
    const db = await open();
    return await new Promise((res) => {
      const st = db.transaction('kv', 'readwrite').objectStore('kv');
      st.delete(k);
      st.oncomplete = () => res(true);
    });
  } catch { return false; }
}
