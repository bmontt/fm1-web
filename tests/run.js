// SPDX-License-Identifier: GPL-3.0-only
// Tests without a browser and without an FM-1:  deno run --allow-read tests/run.js
// The unit is js/sim.js. No test opens a real MIDI port.

import { openAccess, identify, match, sameProduct, readPackage, install, resume, sha256hex } from "../js/device.js";
import { palette, contrast } from "../js/palette.js";
import { portView, realName, catalogTokens } from "../js/ports.js";
import { Link, Unit, findPorts } from "../js/vendor/mflasher/protocol.js";
import { startHelper, readSnapshot, leave, restorePlan, writePlan, snapshotFiles, helperTried, chipOf, packagePrint } from "../js/snap.js";
import { putSnapshot, getSnapshot, listSnapshots } from "../js/store.js";
import { SimAccess } from "../js/sim.js";

const root = new URL("..", import.meta.url);
const read = (p) => Deno.readFile(new URL(p, root));
const catalog = JSON.parse(new TextDecoder().decode(await read("data/catalog.json")));
const symbols = JSON.parse(new TextDecoder().decode(await read("data/symbols.json")));
const item = (id) => catalog.items.find((i) => i.id === id);

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log("ok   ", name); }
  catch (e) { failed++; console.log("FAIL ", name, "\n      ", e.message); }
}
const eq = (a, b, what = "") => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`); };
const ok = (v, what) => { if (!v) throw new Error(what); };

await test("catalog: every hosted package matches its size, checksum and identity", async () => {
  const hosted = catalog.items.filter((i) => i.how === "hosted");
  ok(hosted.length >= 20, "hosted count");
  for (const i of hosted) {
    const b = await read(i.file);
    eq(b.length, i.size, i.id);
    eq(await sha256hex(b), i.sha256, i.id);
    eq(readPackage(b).product, i.product, i.id);
    ok(i.source.startsWith("https://github.com/") && i.license, `${i.id}: source link and licence`);
  }
});

await test("catalog: closed or vendor firmware is not hosted", () => {
  for (const id of ["baudgirl", "stock15", "stock16"]) ok(!item(id).file && item(id).how !== "hosted", id);
});

await test("catalog: every firmware has a symbol with something in it", () => {
  for (const i of catalog.items) {
    const rows = symbols[i.id];
    ok(rows && rows.length === catalog.grid && rows.every((r) => r.length === catalog.grid), `${i.id}: grid`);
    const on = rows.join("").split("1").length - 1;
    ok(on > 40 && on < catalog.grid * catalog.grid * 0.9, `${i.id}: ${on} cells`);
  }
});

await test("palette: text passes WCAG AA for every firmware, light and dark", () => {
  for (const i of catalog.items) for (const dark of [true, false]) {
    const p = palette(i.accent, dark);
    const checks = [["ink on bg", p.ink, p.bg, 4.5], ["ink on side", p.ink, p.side, 4.5], ["selInk on sel", p.selInk, p.sel, 4.5],
      ["dim on side", p.dim, p.side, 4.5], ["dim on bg", p.dim, p.bg, 4.5], ["accent on side", p.accent, p.side, 4.5], ["accent on bg", p.accent, p.bg, 4.5],
      ["ink on chip", p.ink, p.chip, 4.5], ["buttonInk on button", p.buttonInk, p.button, 4.5], ["art on bg", p.art, p.bg, 3]];
    for (const [what, fg, bg, min] of checks) ok(contrast(fg, bg) >= min, `${i.id} ${dark ? "dark" : "light"}: ${what} ${contrast(fg, bg).toFixed(2)}`);
  }
});

await test("identify: stock firmware answers the short identity", async () => {
  const a = await openAccess({ sim: { product: "FM-1_016" } });
  const id = await identify(a);
  eq([id.text, id.model, id.loader], ["FM-1_016", "FM-1", false]);
  eq(match(catalog, id.text).map((i) => i.id), ["stock16"]);
});

await test("identify: a Felucca-family firmware answers its whole identity", async () => {
  const a = await openAccess({ sim: { product: item("x0x").product, full: true } });
  const id = await identify(a);
  eq(id.text, item("x0x").product);
  eq(match(catalog, id.text).map((i) => i.id), ["x0x"]);
});

await test("identify: an identity that several firmwares share gives all of them", async () => {
  const a = await openAccess({ sim: { product: "FM-1_900", full: true } });
  const ids = match(catalog, (await identify(a)).text).map((i) => i.id).sort();
  eq(ids, catalog.items.filter((i) => i.product === "FM-1_900").map((i) => i.id).sort());
  ok(ids.length > 1, "more than one");
});

await test("identify: the short form of a long identity finds its firmware; an unknown one finds nothing", () => {
  eq(match(catalog, item("x0x").product.slice(0, 8)).map((i) => i.id).includes("x0x"), true);
  eq(match(catalog, "FM-1_555"), []);
  eq(match(catalog, ""), []);
});

await test("sameProduct: whole and three-digit forms of one identity agree, others do not", () => {
  eq([sameProduct("FM-1_9010301", "FM-1_901"), sameProduct("FM-1_900", "FM-1_900"), sameProduct("FM-1_9010301", "FM-1_900"), sameProduct("FM-1_9010301", "FM-1_90103")],
    [true, true, false, false]);
});

await test("readPackage: a file that is not a package is refused", () => {
  for (const b of [new Uint8Array(10), new Uint8Array(4096).fill(0x41)]) {
    let code = null;
    try { readPackage(b); } catch (e) { code = e.code; }
    eq(code, "notpackage");
  }
});

await test("install: stock to SLOOP, the unit reads the image it was given and reports the new identity", async () => {
  const pkg = readPackage(await read(item("sloop").file));
  const a = await openAccess({ sim: { product: "FM-1_016", stride: 16, rebootMs: 50 } });
  const steps = [];
  const got = await install(a, pkg, (name) => { if (steps[steps.length - 1] !== name) steps.push(name); });
  eq(got, item("sloop").product);
  eq(steps, ["start", "verify", "loader", "write", "reboot", "done"]);
  ok(a.log.some((l) => l.startsWith("ota done")) && !a.log.some((l) => l.startsWith("bad data")), a.log.join("; "));
  eq((await identify(a)).text, item("sloop").product);
});

await test("install: a firmware with a long identity that answers only the short form is success", async () => {
  const pkg = readPackage(await read(item("x0x").file));
  const a = await openAccess({ sim: { product: "FM-1_900", full: true, stride: 16, rebootMs: 50 } });
  eq(await install(a, pkg, null, { full: false }), "FM-1_901");
});

await test("install: a lost cable in the write step is reported, and resume completes the write", async () => {
  const pkg = readPackage(await read(item("felucca").file));
  const a = await openAccess({ sim: { product: "FM-1_016", stride: 16, rebootMs: 50, fault: "lost" } });
  let code = null;
  try { await install(a, pkg, null); } catch (e) { code = e.code; }
  eq(code, "lost");
  a.replug();
  eq((await identify(a)).loader, true, "the unit waits in its update loader");
  eq(await resume(a, pkg, null), true);
  await new Promise((r) => setTimeout(r, 120));
  eq((await identify(a)).text, item("felucca").product);
});

await test("install: no unit gives notfound, and nothing is asked of other MIDI gear", async () => {
  const a = await openAccess({ sim: { product: "FM-1_016" } });
  a.input.name = a.output.name = "Some Other Keyboard";
  let code = null;
  try { await install(a, readPackage(await read(item("sloop").file)), null); } catch (e) { code = e.code; }
  eq(code, "notfound");
  eq(await identify(a), null);
});

await test("ports: a unit with the name of its firmware is found; other MIDI gear is not asked", async () => {
  const tokens = catalogTokens(catalog);
  ok(tokens.includes("hortator") && tokens.includes("clipper") && tokens.includes("x0x"), "the catalog gives the names");
  const a = await openAccess({ sim: { product: "FM-1_900", full: true } });
  a.input.name = a.output.name = "Hortator";
  eq(await identify(a), null, "the engine alone does not ask a port with this name");
  const view = portView(a, { tokens });
  const id = await identify(view);
  eq(id && id.text, "FM-1_900");
  eq(id.port, "Hortator", "the sheet shows the name that the browser gave");
  const pair = findPorts(view)[0];
  ok(pair, "the snapshot library finds the same port");
  const link = new Link(pair.input, pair.output);
  eq(await new Unit(link).identity(800), "FM-1_900", "and its messages reach the real port");
  link.close();
  eq(a.input.onmidimessage, null, "close releases the real port");

  // a name that is no firmware name: not asked, listed for the user, asked after the user selects it
  a.input.name = a.output.name = "Some Other Keyboard";
  eq(await identify(portView(a, { tokens })), null);
  eq(portView(a, { tokens }).others(), ["Some Other Keyboard"]);
  const chosen = portView(a, { tokens, allowed: ["Some Other Keyboard"] });
  eq((await identify(chosen)).text, "FM-1_900");
  eq(chosen.others(), []);

  // names that both engines know stay as they are
  a.input.name = a.output.name = "Melodee FM-1";
  ok([...portView(a, { tokens }).inputs.values()][0] === a.input, "the port itself, with no new name");
  eq(realName("FM-1 (Hortator 8ch)"), "Hortator 8ch");
  eq(realName("Felucca"), "Felucca");
});

// ---- snapshots (the helper of M-Flasher on the simulated unit) ----

const fwsc = async (id) => await read(item(id).file);
const unitWith = async (id, opts = {}) => {
  const sim = new SimAccess({ product: item(id).product, full: true, stride: 16, rebootMs: 30, delay: 0, ...opts });
  sim.loadPackage(await fwsc(id));
  return sim;
};
const quick = { idleMs: 300, waitMs: 4000, pollMs: 20 };

await test("snapshot: the helper starts on a Felucca-family firmware, reads 1 MiB, the CRC matches, and the firmware comes back", async () => {
  const sim = await unitWith("felucca");
  const before = sim.flash.slice();
  const s = await startHelper(sim, "FM-1_918", quick);
  eq(s.info.kind, "stage"); eq(s.info.capacity, 0x100000); eq(s.info.key, 0x980f);
  const snap = await readSnapshot(s);
  eq(snap.flash.length, 0x100000);
  ok(snap.flash.every((b, i) => b === before[i]), "the snapshot is the flash");
  eq(snap.chip, "new"); eq(snap.unit, "55aa0102030405f6");
  ok(/Felucca/.test(snap.firmware), `firmware text: ${snap.firmware}`);
  eq(snap.sha256, await sha256hex(before));
  leave(s);
  await new Promise((r) => setTimeout(r, 80));
  eq((await identify(sim)).text, "FM-1_918", "back in the firmware");
  ok(sim.log.includes("helper started (listed)") && sim.log.includes("helper left"), sim.log.join("; "));
  ok(sim.flash.every((b, i) => b === before[i]), "a snapshot changes nothing in the flash");
});

await test("snapshot: a firmware that takes only the other helper package gets it second", async () => {
  const sim = await unitWith("felucca", { helper: "plain" });
  const s = await startHelper(sim, "FM-1_918", quick);
  eq(sim.log.filter((l) => l.startsWith("helper")), ["helper refused (listed)", "helper started (plain)"]);
  leave(s);
});

await test("snapshot: a firmware that refuses the helper gives nohelper, and it keeps running", async () => {
  const sim = await unitWith("sloop", { helper: "refuse" });
  let code = null;
  try { await startHelper(sim, "FM-1_900", quick); } catch (e) { code = e.code; }
  eq(code, "nohelper");
  eq((await identify(sim)).text, "FM-1_900");
});

await test("snapshot: a lost cable during the read is reported, and the flash is unchanged", async () => {
  const sim = await unitWith("felucca", { fault: "lostread" });
  const before = sim.flash.slice();
  const s = await startHelper(sim, "FM-1_918", quick);
  let code = null;
  try { await readSnapshot(s); } catch (e) { code = e.code; }
  eq(code, "lost");
  ok(sim.flash.every((b, i) => b === before[i]), "unchanged");
});

await test("switch with data: snapshot of A, install B, put the snapshot of A back: the flash of A returns, byte for byte", async () => {
  const sim = await unitWith("felucca");
  sim.flash.fill(0x5A, 0xEA000, 0xEB000);                   // "presets" of Felucca, outside its firmware
  const a = sim.flash.slice();
  // 1. snapshot of Felucca, then leave the helper
  let s = await startHelper(sim, "FM-1_918", quick);
  const snapA = { ...(await readSnapshot(s)), id: "felucca" };
  await putSnapshot(snapA);
  leave(s);
  await new Promise((r) => setTimeout(r, 80));
  // 2. X0X through the normal update route
  const x0x = readPackage(await fwsc("x0x"));
  eq(await install(sim, x0x, null, { full: true }), "FM-1_9010301");
  ok(!sim.flash.every((b, i) => b === a[i]), "the flash is X0X now");
  // 3. snapshot of X0X, then put Felucca back through the helper
  s = await startHelper(sim, "FM-1_9010301", quick);
  await putSnapshot({ ...(await readSnapshot(s)), id: "x0x" });
  const stored = await getSnapshot(snapA.unit, "felucca");
  const plan = restorePlan(s, stored);
  ok(plan.sectors.length > 0 && plan.sectors[0] >= 0x4000, "the plan does not touch the boot area");
  const passes = new Set();
  await writePlan(s, plan, (pass) => passes.add(pass), { product: "FM-1_918" });
  eq([...passes].sort(), [0, 1], "the check pass and the write pass");
  await new Promise((r) => setTimeout(r, 80));
  eq((await identify(sim)).text, "FM-1_918");
  ok(sim.flash.subarray(0x4000, 0xFF000).every((b, i) => b === a[0x4000 + i]), "the firmware and its data are back");
  eq([...(await listSnapshots(snapA.unit)).keys()].sort(), ["felucca", "x0x"]);
  // unnamed snapshots keep their own keys (the newest three), and never take the place of a named one
  for (const n of [1, 2, 3, 4]) await putSnapshot({ ...snapA, id: null, saved: `2026-12-07T10:00:0${n}.000Z`, sha256: "u" + n });
  eq([...(await listSnapshots(snapA.unit)).keys()].sort(), ["felucca", "x0x"]);
  eq((await getSnapshot(snapA.unit, null)).sha256, "u4");
  eq((await getSnapshot(snapA.unit, "felucca")).sha256, snapA.sha256);
});

await test("restore: a snapshot that is not a whole flash, or holds no firmware, is refused before a write", async () => {
  const sim = await unitWith("felucca");
  const s = await startHelper(sim, "FM-1_918", quick);
  await readSnapshot(s);
  for (const flash of [new Uint8Array(1000), new Uint8Array(0x100000).fill(0xFF)]) {
    let code = null;
    try { restorePlan(s, { flash, unit: "55aa0102030405f6" }); } catch (e) { code = e.code; }
    eq(code, "refused");
  }
  leave(s);
});

await test("restore: a lost cable during the helper write is reported as lostwrite", async () => {
  const sim = await unitWith("felucca");
  let s = await startHelper(sim, "FM-1_918", quick);
  const snap = await readSnapshot(s);
  leave(s);
  await new Promise((r) => setTimeout(r, 80));
  await install(sim, readPackage(await fwsc("x0x")), null, { full: true });
  sim.fault = "lostwrite";
  s = await startHelper(sim, "FM-1_9010301", quick);
  await readSnapshot(s);
  let code = null;
  try { await writePlan(s, restorePlan(s, snap), null, { product: "FM-1_918" }); } catch (e) { code = e.code; }
  eq(code, "lostwrite");
});

await test("fingerprint: a snapshot names its firmware; firmwares that share one identity give different fingerprints", async () => {
  const sim = await unitWith("clipper");
  sim.flash.fill(0x33, 0xEA000, 0xEC000);                   // presets do not change the fingerprint
  const s = await startHelper(sim, "FM-1_900", quick);
  const snap = await readSnapshot(s);
  leave(s);
  ok(snap.sound && snap.print, "a complete firmware with a fingerprint");
  const shared = catalog.items.filter((i) => i.product === "FM-1_900");
  ok(shared.length >= 5, "several firmwares share FM-1_900");
  const hits = [];
  for (const i of shared) if (packagePrint(await read(i.file), snap.key) === snap.print) hits.push(i.id);
  eq(hits, ["clipper"], "only the package of the firmware on the unit matches");
  const all = new Set();
  for (const i of catalog.items.filter((i) => i.how === "hosted")) all.add(packagePrint(await read(i.file), 0x980f));
  eq(all.size, catalog.items.filter((i) => i.how === "hosted").length, "every hosted firmware has its own fingerprint");
});

await test("snapshot: an update loader never gets the helper, and a half-written flash is not sound", async () => {
  const sim = await unitWith("felucca");
  sim.mode = "ota";
  let code = null;
  try { await startHelper(sim, "FM-1_918", quick); } catch (e) { code = e.code; }
  eq(code, "inloader");
  ok(!sim.log.some((l) => l.includes("done") || l.includes("helper")), `nothing was sent: ${sim.log.join("; ")}`);
  sim.mode = "app";
  sim.flash.fill(0xFF, 0x6000, 0x9000);                     // a write that stopped in the firmware
  const s = await startHelper(sim, "FM-1_918", quick);
  const snap = await readSnapshot(s);
  leave(s);
  eq(snap.sound, false);
});

await test("snapshot files: the names and fields of an M-Flasher backup; helperTried and chipOf", async () => {
  const files = snapshotFiles({ unit: "55aa0102030405f6", id: "sloop", flash: new Uint8Array(0x100000), sha256: "ab", saved: "2026-12-07T10:20:30.000Z", jedec: 0xB36014, key: 0x980f, firmware: "SLOOP 2.8.5", bootloader: "stock (M-VAVE)", loader: "web helper 1" });
  ok(/^fm1-\d{8}-\d{6}\.bin$/.test(files[0].name) && files[1].name.endsWith(".json"), files[0].name);
  eq(files[0].blob.size, 0x100000);
  const fields = JSON.parse(await files[1].blob.text());
  eq(fields.flash, "0xB36014"); eq(fields["chip key"], "0x980F"); eq(fields["unit id"], "55aa0102030405f6");
  ok(helperTried("FM-1_016") && helperTried("FM-1_900") && !helperTried("FM-1_9010301") && !helperTried(null), "helperTried");
  eq([chipOf(0xB36014), chipOf(0x856014), chipOf(1)], ["new", "old", "unknown"]);
});

await test("pages: the caveat note links to the Mac tool guide, and every local link has its file", async () => {
  const text = async (p) => new TextDecoder().decode(await read(p));
  const index = await text("index.html");
  const caveat = index.slice(index.indexOf('class="caveat"'), index.indexOf("</footer>"));
  ok(/needs a firmware that runs/.test(caveat) && /snapshots are experimental/.test(caveat) && /href="tui\.html"/.test(caveat), "the caveat names the limits and links to tui.html");
  for (const page of ["index.html", "tui.html", "about.html"]) {
    for (const [, href] of (await text(page)).matchAll(/(?:href|src)="([^"#:' ]+)"/g)) await read(href === "./" ? "index.html" : href).catch(() => { throw new Error(`${page}: ${href} is missing`); });
  }
});

await test("mac tool: it reads the same catalog, and every package that it carries is in the repository", async () => {
  const tool = new TextDecoder().decode(await read("mac/fm1"));
  ok(tool.includes('ROOT / "data/catalog.json"'), "mac/fm1 reads data/catalog.json");
  ok(!/Documents\/Coding/.test(tool), "no path of one machine in mac/fm1");
  await read("mac/fm1tui.py"); await read("mac/setup.sh");
});

console.log(`\nfm1-web tests: ${passed} passed, ${failed} failed`);
Deno.exit(failed ? 1 : 0);
