// SPDX-License-Identifier: GPL-3.0-only
// ── store ───────────────────────────────────────────────────────────────────
// Snapshots in the browser: one for each firmware of each unit (the newest), in IndexedDB.
// Where there is no IndexedDB (the tests), and for the demo, they stay in memory.
// A record: { unit, id, flash (Uint8Array, 1 MiB), sha256, saved (ISO), jedec, chip, key, bootloader, firmware, loader,
//             print (which firmware is in it, js/snap.js), verified (the print matched the package of id) }
// A snapshot that the page cannot name has no id: those keep their own key each (the newest three stay).

let memory = typeof indexedDB === "undefined" ? new Map() : null;
export function useMemory() { memory = new Map(); }

export const snapKey = (unit, id, saved = "") => (id ? `${unit}/${id}` : `${unit}/_unknown/${saved}`);

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("fm1", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("snapshots");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction("snapshots", mode);
    const request = fn(t.objectStore("snapshots"));
    t.oncomplete = () => { db.close(); resolve(request.result); };
    t.onerror = t.onabort = () => { db.close(); reject(t.error); };
  });
}

export async function putSnapshot(rec) {
  const key = snapKey(rec.unit, rec.id, rec.saved);
  if (memory) memory.set(key, rec);
  else await tx("readwrite", (s) => s.put(rec, key));
  if (!rec.id) {                       // unnamed snapshots: keep the newest three of this unit
    const mine = (await keys()).filter((k) => k.startsWith(`${rec.unit}/_unknown/`)).sort();
    for (const old of mine.slice(0, -3)) { if (memory) memory.delete(old); else await tx("readwrite", (s) => s.delete(old)); }
  }
  if (memory) return;
  // ask the browser to keep the storage of this site; it can refuse, hence the "save a copy" button
  try { await navigator.storage?.persist?.(); } catch { /* not available */ }
}

const keys = async () => (memory ? [...memory.keys()] : await tx("readonly", (s) => s.getAllKeys()));

// id null: the newest unnamed snapshot of the unit
export async function getSnapshot(unit, id) {
  const key = id ? snapKey(unit, id) : (await keys()).filter((k) => k.startsWith(`${unit}/_unknown/`)).sort().pop();
  if (!key) return null;
  if (memory) return memory.get(key) ?? null;
  return (await tx("readonly", (s) => s.get(key))) ?? null;
}

// the snapshots of one unit, without their data: Map of firmware id -> { saved, sha256, firmware, chip }
export async function listSnapshots(unit) {
  const all = memory ? [...memory.values()] : await tx("readonly", (s) => s.getAll());
  const out = new Map();
  for (const r of all) if (r.unit === unit && r.id) out.set(r.id, { saved: r.saved, sha256: r.sha256, firmware: r.firmware, chip: r.chip, print: r.print, verified: !!r.verified });
  return out;
}

export async function deleteSnapshot(unit, id) {
  if (!id) return;
  const key = snapKey(unit, id);
  if (memory) { memory.delete(key); return; }
  await tx("readwrite", (s) => s.delete(key));
}
