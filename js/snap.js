// SPDX-License-Identifier: GPL-3.0-only
// ── snap ────────────────────────────────────────────────────────────────────
// Snapshots over USB MIDI, with the web library of M-Flasher (js/vendor/mflasher, MIT).
//
// A firmware cannot read its own flash for the page. M-Flasher's helper ("stage") can: the firmware
// stores it (about 8 KiB) through its own update route and restarts, and the helper runs from RAM.
// It reads the whole flash, the unit checks the read with its own CRC-32, and a restart goes back to
// the firmware. The MIDI mode of m-bootloader 2.2+ answers the same commands with no helper.
//
// The page uses the helper to READ, before each switch. A fresh install then goes through the
// normal update route (js/device.js), which can continue after a stop. Only "put a snapshot back"
// WRITES through the helper: the unit checks the whole image before it erases, but a write that
// stops in the middle can leave a unit that needs M-Flasher in download mode.

import { FINISH, Link, Unit, UnitLost, findPorts } from "./vendor/mflasher/protocol.js";
import { AppStatus, BOOT_AREA, FLASH_SIZE, appRead, appTable, crc32, packageFlash, packageImage, parsePackage, sha256Hex } from "./vendor/mflasher/formats.js";
import { FM1, analyse, flashText, planRestore } from "./vendor/mflasher/unit.js";

const fail = (code, message) => Object.assign(new Error(message), { code });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the firmwares on which M-Flasher's own page was tried with the helper (its ROUTE_TESTED, FM-1 only)
const TRIED = new Set(["FM-1_015", "FM-1_016", "FM-1_102", "FM-1_918", "FM-1_900", "FM-1_920", "FM-1_91061"]);
const short = (identity) => (/^([^_]+)_(\d{3})\d*$/.exec(identity || "") || []).slice(1).join("_");
export const helperTried = (identity) => TRIED.has(identity) || TRIED.has(short(identity));

// "new" | "old" | "unknown": which of the two flash chips of the FM-1
export const chipOf = (jedec) => (jedec === FM1.flashId ? "old" : FM1.otherFlash.includes(jedec) ? "new" : "unknown");

// Which firmware a flash holds, from the firmware itself and not from what the user said: the list of
// its files (name, length, CRC) in the table of the flash. A package gives the same text for the
// firmware that it installs, so a snapshot can be matched to a catalog entry. null: no firmware found.
export function fingerprint(flash, key) {
  const files = appTable(flash, key).filter((e) => e.attr === 0x82);
  // The 16-bit checksum in the table is not enough: some builds patch their last bytes to keep the
  // checksum of the firmware that they started from (Melodee and CoralFlower share both values).
  const sum = (e) => BOOT_AREA + e.addr + e.len <= flash.length
    ? (crc32(appRead(flash, BOOT_AREA, e.addr, e.len, key)) >>> 0).toString(16).padStart(8, "0") : "short";
  return files.length ? files.map((e) => `${e.name}:${e.len}:${sum(e)}`).sort().join(",") : null;
}

export function packagePrint(fwsc, key) {
  const flash = new Uint8Array(FLASH_SIZE).fill(0xff);
  flash.set(packageFlash(parsePackage(fwsc)));
  return fingerprint(flash, key);
}

async function helperPackage(kind) {
  const r = await fetch(new URL(`./vendor/mflasher/assets/stage-fm1${kind === "listed" ? "-listed" : ""}.fwsc`, import.meta.url));
  if (!r.ok) throw fail("download", "The helper did not load.");
  return parsePackage(new Uint8Array(await r.arrayBuffer()));
}

function open(access) {
  const port = findPorts(access)[0];
  if (!port) return null;
  const link = new Link(port.input, port.output);
  return { link, unit: new Unit(link) };
}

// Start the helper on the firmware that runs (or find MIDI mode / a helper that runs already).
// -> a session { access, link, unit, info }. onStep("helper", done, total) | onStep("restart").
// Errors: notfound, inloader (the unit is in an update loader: nothing was sent), nohelper (the
// firmware refused; it keeps running, nothing changed), helperlost (it took the helper, but the
// helper did not answer), lost.
export async function startHelper(access, identity, { onStep, idleMs = 15000, waitMs = 45000, pollMs = 1000, load = helperPackage } = {}) {
  let s = open(access);
  if (!s) throw fail("notfound", "No FM-1 answered.");
  let info = await s.unit.info(600);
  if (!info) {
    // An update loader writes what it is given: it must never get the helper as if it were a firmware.
    const id = await s.unit.identity(800);
    if (!id || /^ota-/i.test(id)) {
      s.link.close();
      throw id ? fail("inloader", "The unit is in its update loader.") : fail("notfound", "No FM-1 answered.");
    }
    // Felucca-family firmware (numbered from 900) wants a package that lists a flash.bin; M-VAVE's and
    // Baud Girl refuse that one. A refusal changes nothing, so the other package can follow.
    const family = Number(/_(\d{3})/.exec(identity || "")?.[1]) >= 900;
    let accepted = false;
    for (const kind of family ? ["listed", "plain"] : ["plain", "listed"]) {
      const pkg = await load(kind);
      if (access.simulated) access.expectHelper(pkg.image, kind);
      try {
        await s.unit.serveUpdate(pkg.image, { finish: FINISH.APP, idleMs, onProgress: (done) => onStep?.("helper", Math.min(done, pkg.image.length), pkg.image.length) });
        accepted = true;
        break;
      } catch (e) {
        if (!(e instanceof UnitLost)) { s.link.close(); throw e; }
        if (s.link.lost) { s.link.close(); throw fail("lost", "The connection was lost."); }
      }
    }
    s.link.close();
    if (!accepted) throw fail("nohelper", "The firmware did not accept the helper.");
    onStep?.("restart");
    s = null;
    for (const end = Date.now() + waitMs; Date.now() < end && !s;) {
      await sleep(pollMs);
      const t = open(access);
      if (!t) continue;
      info = (await t.unit.identity(800)) ? await t.unit.info(600) : null;
      if (info) s = t; else t.link.close();
    }
    if (!s) throw fail("helperlost", "The helper did not answer.");
  }
  return { ...s, info, access };
}

// Read the whole flash and check it against the CRC-32 that the unit computes itself.
// -> the snapshot record, without the firmware id (the page adds it). Errors: lost, badread.
export async function readSnapshot(s, onProgress) {
  const { unit, info } = s;
  if (info.capacity !== FLASH_SIZE) throw fail("badread", `The unit reports a flash of ${info.capacity} bytes, not 1 MiB.`);
  let flash;
  try {
    flash = await unit.readAll(info.capacity, onProgress);
    if ((await unit.check(0, info.capacity)) !== crc32(flash)) throw fail("badread", "The read does not match the checksum of the unit.");
  } catch (e) {
    if (e instanceof UnitLost) throw fail("lost", "The connection was lost during the read.");
    throw e;
  }
  s.flash = flash;
  s.analysis = analyse(flash, info.jedec, info.key);
  return {
    unit: info.unitId, flash, sha256: await sha256Hex(flash), saved: new Date().toISOString(),
    jedec: info.jedec, chip: chipOf(info.jedec), key: info.key,
    print: fingerprint(flash, info.key), sound: s.analysis.appStatus === AppStatus.OK,      // sound: the firmware in it is complete
    bootloader: s.analysis.bootloaderText, bootloaderKind: s.analysis.bootloaderKind, firmware: s.analysis.firmwareText,
    loader: `${info.kind === "stage" ? "web helper" : "MIDI mode"} ${info.version}`,
  };
}

// leave the helper: the unit starts its firmware again
export function leave(s) {
  try { s.unit.restart(); } catch { /* the unit is away already */ }
  s.link.close();
}

// What "put this snapshot back" changes on the unit that the session read. -> M-Flasher's plan
// ({ sectors, runs, size, target, notes, warnings }); an Error with code "refused" when it must not be written.
export function restorePlan(s, snapshot) {
  try {
    return planRestore({ flash: s.flash, key: s.info.key, unitId: s.info.unitId, analysis: s.analysis }, snapshot.flash, snapshot.unit);
  } catch (e) {
    throw e.refused ? fail("refused", e.message) : e;
  }
}

// Write a plan through the helper. The unit reads the image two times (it checks all of it, then it
// writes) and restarts. onProgress(pass, done, total): pass 0 = the check, 1 = the write. Error: lostwrite.
export async function writePlan(s, plan, onProgress, { product, full = true } = {}) {
  const image = packageImage(plan.target, Math.max(plan.size, BOOT_AREA + 0x1000));
  if (s.access.simulated) s.access.expect(image, product, full);
  let pass = 0, last = -1;
  try {
    await s.unit.serveUpdate(image, {
      finish: FINISH.LOADER,
      onProgress: (done) => {
        // the check reads to the end, in order, one time; the write then starts again from low addresses
        if (!pass && done < last - image.length / 2) pass = 1;
        last = Math.max(done, pass ? 0 : last);
        onProgress?.(pass, Math.min(done, image.length), image.length);
      },
    });
  } catch (e) {
    s.link.close();
    if (e instanceof UnitLost) throw fail("lostwrite", "The connection was lost during the write.");
    throw e;
  }
  s.link.close();
}

// The files of a snapshot, with the names and the fields of an M-Flasher backup: M-Flasher and the
// Mac tool can put them back. -> [{ name, blob }, { name, blob }]
export function snapshotFiles(rec) {
  const d = new Date(rec.saved), p = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const hex = (v, w) => "0x" + v.toString(16).toUpperCase().padStart(w, "0");
  const fields = {
    firmware: rec.firmware, "firmware id": rec.id || "unknown", bootloader: rec.bootloader, "chip key": hex(rec.key, 4),
    flash: hex(rec.jedec, 6), "unit id": rec.unit, loader: rec.loader, sha256: rec.sha256, saved: stamp, tool: "fm1-web",
  };
  return [
    { name: `fm1-${stamp}.bin`, blob: new Blob([rec.flash], { type: "application/octet-stream" }) },
    { name: `fm1-${stamp}.json`, blob: new Blob([JSON.stringify(fields, null, 2) + "\n"], { type: "application/json" }) },
  ];
}

export { flashText };
