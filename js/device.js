// SPDX-License-Identifier: GPL-3.0-only
// ── device ──────────────────────────────────────────────────────────────────
// What the page does with an FM-1: get MIDI access (real or simulated), read the identity of the
// firmware that runs, name it from the catalog, load a package, and install it. The update itself
// is js/vendor/fm1ota.js (the M-UPGRADE compatible protocol over Web MIDI). Nothing here reads
// the flash: snapshots are in js/snap.js.

import { Updater } from "./vendor/fm1ota.js";
import { productOf, logicalImage } from "./vendor/fm1pkg.js";
import { SimAccess } from "./sim.js";
import { portView, realName } from "./ports.js";

const fail = (code, message) => Object.assign(new Error(message), { code });

export const webMidiSupported = () => typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";

// real access asks the browser for MIDI with SysEx; the user sees the browser's own permission prompt.
// tokens: names that a firmware can give the unit;  allowed: port names that the user selected (js/ports.js)
export async function openAccess({ sim = null, tokens = [], allowed = [] } = {}) {
  if (sim) return new SimAccess(sim);
  if (!webMidiSupported()) throw fail("nomidi", "This browser has no Web MIDI.");
  try {
    return portView(await navigator.requestMIDIAccess({ sysex: true }), { tokens, allowed });
  } catch (e) {
    throw fail("denied", "The browser did not give access to MIDI devices.");
  }
}

// -> { text, model, version, loader } or null when no FM-1 answers
export async function identify(access) {
  const dev = await new Updater(access).find();
  if (!dev) return null;
  dev.link.close();
  return { ...dev.id, port: realName(dev.name), loader: /^ota-/i.test(dev.id.model) };
}

// The catalog entries that an identity can be. A firmware answers either its whole identity or the
// name with three digits, and several firmwares share one identity, so the answer can be a list.
export function match(catalog, text) {
  if (!text) return [];
  const exact = catalog.items.filter((i) => i.product === text);
  if (exact.length) return exact;
  return catalog.items.filter((i) => i.product && i.product.length > text.length && i.product.startsWith(text) && /^\d+$/.test(i.product.slice(text.length)));
}

// the same firmware, as the unit names it after an install (whole identity, or the first three digits)
export function sameProduct(product, reported) {
  if (!product || !reported) return false;
  if (product === reported) return true;
  const [long, short] = product.length >= reported.length ? [product, reported] : [reported, product];
  return long.startsWith(short) && /^[^_]+_\d{3}$/.test(short);
}

// bytes: Uint8Array of a .fwsc -> { bytes, product, image }; throws when it is not an FM-1 package
export function readPackage(bytes) {
  let product;
  try { product = productOf(bytes); } catch (e) { throw fail("notpackage", "This file is not an FM-1 package."); }
  if (!/^FM-1_\d+$/.test(product)) throw fail("notpackage", `This file is not an FM-1 package (it names "${product.replace(/[^\x20-\x7e]/g, "?").slice(0, 24)}").`);
  return { bytes, product, image: logicalImage(bytes) };
}

export async function sha256hex(bytes) {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

// a hosted package of the catalog: fetched from this site and checked against the catalog's checksum
export async function fetchPackage(item, base = "") {
  const r = await fetch(base + item.file);
  if (!r.ok) throw fail("download", `The package did not load (${r.status}).`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length !== item.size || (await sha256hex(bytes)) !== item.sha256) throw fail("checksum", "The package does not match its checksum. It was not used.");
  const pkg = readPackage(bytes);
  if (pkg.product !== item.product) throw fail("checksum", "The package names a different firmware. It was not used.");
  return pkg;
}

// Install a package. onStep(name, detail): start, verify, loader, write, reboot, done.
// -> the identity the unit reports afterwards. Errors carry .code (fm1ota's: notfound, model, stopped,
// noloader, lost, noreturn, badreq; a mismatch that is only the short form of the identity is success).
export async function install(access, pkg, onStep, { full = true } = {}) {
  if (access.simulated) access.expect(pkg.image, pkg.product, full, pkg.bytes);
  const total = Math.ceil(pkg.image.length / 512);
  const step = (name, detail) => onStep && onStep(name, detail, total);
  try {
    return await new Updater(access).install(pkg.image, pkg.product, step);
  } catch (e) {
    if (e.code === "mismatch" && sameProduct(pkg.product, e.detail)) { step("done", e.detail); return e.detail; }
    throw e;
  }
}

// the unit is in its update loader (an install that stopped): write again -> true when it finished
export async function resume(access, pkg, onStep) {
  if (access.simulated) access.expect(pkg.image, pkg.product, true, pkg.bytes);
  const total = Math.ceil(pkg.image.length / 512);
  return new Updater(access).resume(pkg.image, (name, detail) => onStep && onStep(name, detail, total));
}
