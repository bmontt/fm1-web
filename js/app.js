// SPDX-License-Identifier: GPL-3.0-only
// ── app ─────────────────────────────────────────────────────────────────────
// The page: the picker (list, symbol, description, one theme for each firmware) and the guided
// flow on top of it: connect, identify the unit, choose, get ready, install, check.
// The flow never starts a write by itself: an install needs the "get ready" list and one button.
// Before a switch the page can save a snapshot of the whole unit in the browser (js/snap.js), and a
// later switch back can put that snapshot on the unit again, with the presets and projects in it.

import { openAccess, identify, match, sameProduct, readPackage, fetchPackage, install, resume, webMidiSupported } from "./device.js";
import { catalogTokens } from "./ports.js";
import { palette, css } from "./palette.js";
import { startHelper, readSnapshot, leave, restorePlan, writePlan, snapshotFiles, helperTried, packagePrint } from "./snap.js";
import { putSnapshot, getSnapshot, listSnapshots, useMemory } from "./store.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const store = {
  get(k, d = null) { try { return JSON.parse(localStorage.getItem("fm1." + k)) ?? d; } catch { return d; } },
  set(k, v) { if (S.demo) return; try { localStorage.setItem("fm1." + k, JSON.stringify(v)); } catch { /* private mode */ } },   // the demo keeps nothing
};

// h("p.cls", {attrs}, ...children): a small DOM builder; text goes in as text, never as HTML
function h(tag, attrs = {}, ...kids) {
  const [name, ...cls] = tag.split(".");
  const el = document.createElement(name || "div");
  if (cls.length) el.className = cls.join(" ");
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "checked" || k === "disabled" || k === "hidden") el[k] = !!v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid);
  return el;
}
const key = (k) => h("kbd", {}, k);

const S = {
  catalog: null, symbols: null, sel: 0,
  access: null, demo: false,
  id: null,            // the identity the unit answered: { text, model, version, port, loader }
  current: null,       // the catalog id of the firmware on the unit, when known
  chip: store.get("chip", null),   // "new" | "old" | "unknown" | null (not asked yet)
  files: new Map(),    // catalog id -> package from a file the user gave
  unit: null,          // the id of the unit, from the helper (the snapshots belong to one unit)
  snaps: new Map(),    // catalog id -> { saved, ... }: the snapshots of this unit in the browser
  busy: false,         // an install runs: no keys, no close
  probe: false,        // the page asks the unit for its identity: no install can start, no sheet can close
  sheet: null,
};
const item = () => S.catalog.items[S.sel];
const byId = (id) => S.catalog.items.find((i) => i.id === id);
// the name with its version, without a repeat ("M-VAVE stock V15", not "M-VAVE stock V15 V15")
const full = (i) => (i.tag && !i.name.includes(i.tag) ? `${i.name} ${i.tag}` : i.name);
const dark = () => !matchMedia("(prefers-color-scheme: light)").matches;
const fail = (code, message) => Object.assign(new Error(message), { code });
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

async function loadSnaps() {
  try { S.snaps = S.unit ? await listSnapshots(S.unit) : new Map(); } catch { S.snaps = new Map(); }
}

// a snapshot as two files (the same form as an M-Flasher backup): the browser can clear its storage, a file stays
async function saveCopy(id) {
  const rec = await getSnapshot(S.unit, id);
  if (!rec) return;
  for (const f of snapshotFiles(rec)) {
    const url = URL.createObjectURL(f.blob);
    const a = h("a", { href: url, download: f.name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    await new Promise((r) => setTimeout(r, 400));
  }
}
const copyLink = (id) => h("button.link", { type: "button", onclick: () => saveCopy(id) }, "save a copy");

// ---------------------------------------------------------------- picker

function theme() {
  const p = palette(item().accent, dark());
  const r = document.documentElement.style;
  for (const [k, v] of Object.entries({ bg: p.bg, side: p.side, sel: p.sel, ink: p.ink, "sel-ink": p.selInk, dim: p.dim, faint: p.faint,
    accent: p.accent, art: p.art, chip: p.chip, button: p.button, "button-ink": p.buttonInk })) r.setProperty("--" + k, css(v));
}

function symbolSvg(rows) {
  const n = rows.length;
  let d = "";
  rows.forEach((row, y) => {
    for (let x = 0; x < n; x++) {
      if (row[x] !== "1") continue;
      let w = 1;
      while (x + w < n && row[x + w] === "1") w++;
      d += `M${x} ${y}h${w}v1h-${w}z`;
      x += w;
    }
  });
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${n} ${n}`);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

function marks(i) {
  return (i.id === S.current ? "●" : "") + (i.new_chip === false ? "!" : "");
}

function renderList() {
  const list = $("list");
  list.replaceChildren();
  let group = null;
  S.catalog.items.forEach((i, n) => {
    if (i.group !== group) { group = i.group; list.append(h("li.group", { role: "presentation" }, group)); }
    list.append(h("li.item" + (i.id === S.current ? ".current" : ""), {
      role: "option", id: "opt-" + i.id, "aria-selected": n === S.sel ? "true" : "false",
      onclick: () => { select(n); list.focus(); },
      ondblclick: () => primary(),
    }, h("span.n", {}, i.name), h("span.m", { title: i.id === S.current ? "on your FM-1" : i.new_chip === false ? "no stated support for the new flash chip" : null }, marks(i))));
  });
  list.setAttribute("aria-activedescendant", "opt-" + item().id);
}

function facts(i) {
  const out = [];
  const snap = S.snaps.get(i.id);
  if (i.id === S.current) out.push(["●", "On your FM-1 now", "strong"]);
  else if (snap) out.push(["◦", `Your data can come back: snapshot of ${when(snap.saved)}. `, "strong", copyLink(i.id)]);
  else if (i.how !== "installer") out.push(["·", "A switch replaces the firmware on the unit. This one starts with its own factory data.", ""]);
  if (i.new_chip === false) out.push(["!", "No stated support for the new flash chip (units sold from late 2026): it can lose its settings at power-off.", S.chip === "old" ? "" : "warn strong"]);
  else if (i.new_chip == null && i.how === "hosted") out.push(["·", "An older base, from before the new flash chip: check that a saved preset stays after power-off.", ""]);
  if (i.prerelease) out.push(["·", "A pre-release version.", ""]);
  if (i.note) out.push(["·", i.note, ""]);
  return out;
}

// what Enter does for the selected firmware: { label, run, disabled, extra }
function action(i) {
  if (i.how === "installer") return { link: i.home, label: "Open its installer" };
  if (!S.access || !S.id) return { label: "Connect FM-1", run: () => onboarding() };
  if (i.id === S.current) return { label: "On your FM-1 now", disabled: true };
  if (S.snaps.has(i.id) && !S.id.loader) return { label: `Switch to ${i.name}`, run: () => ready(i), file: i.how === "file" };
  if (i.how === "file" && !S.files.has(i.id)) return { label: `Install ${i.name}`, disabled: true, file: true };
  return { label: `Install ${i.name}`, run: () => ready(i), file: i.how === "file" };
}

function renderDetail() {
  const i = item();
  $("art").replaceChildren(symbolSvg(S.symbols[i.id]));
  $("name").textContent = i.name;
  const meta = [i.kind, i.tag, i.license].filter(Boolean).join(" · ");
  $("meta").replaceChildren(meta, i.source ? " · " : "", i.source ? h("a", { href: i.source, target: "_blank", rel: "noopener" }, "source") : "");
  $("desc").textContent = i.desc;
  $("facts").replaceChildren(...facts(i).map(([m, t, c, extra]) => h("li" + (c ? "." + c.split(" ").join(".") : ""), {}, h("b", {}, m), h("span", {}, t, extra))));
  const a = action(i);
  const box = $("action");
  box.replaceChildren();
  if (a.file) {
    box.append(h("label", {}, h("span.dim", {}, "The .fwsc file: "), h("input", {
      type: "file", accept: ".fwsc", onchange: async (ev) => {
        const f = ev.target.files[0];
        if (!f) return;
        try {
          const pkg = readPackage(new Uint8Array(await f.arrayBuffer()));
          if (i.product && pkg.product !== i.product) throw new Error(`This file is ${pkg.product}, not ${i.name} (${i.product}).`);
          S.files.set(i.id, { ...pkg, fileName: f.name });
        } catch (e) { S.files.delete(i.id); alertLine(e.message); return; }
        renderDetail();
      },
    })));
    const got = S.files.get(i.id);
    if (got) box.append(h("span.note", {}, `${got.fileName}: ${got.product}`));
  }
  if (a.link) box.append(h("a.btn", { href: a.link, target: "_blank", rel: "noopener", id: "primary" }, a.label, " ↗"));
  else box.append(h("button.btn", { type: "button", id: "primary", disabled: a.disabled, onclick: a.run }, a.label, a.disabled ? null : key("enter")));
  if (i.home && !a.link) box.append(h("a", { href: i.home, target: "_blank", rel: "noopener" }, "project page"));
  renderKeys();
}

function alertLine(text) {
  $("action").append(h("span.note", { role: "alert", style: "color:var(--warn)" }, text));
}

function renderKeys() {
  const k = $("keys");
  if (S.sheet) k.replaceChildren(...(S.busy ? [h("span", {}, "Do not disconnect the FM-1.")] : [h("span", {}, key("esc"), "close")]));
  else k.replaceChildren(h("span", {}, key("↑↓"), "choose"), h("span", {}, key("enter"), action(item()).label));
}

function select(n) {
  if (S.busy) return;
  S.sel = Math.max(0, Math.min(S.catalog.items.length - 1, n));
  for (const el of $("list").querySelectorAll(".item")) el.setAttribute("aria-selected", el.id === "opt-" + item().id ? "true" : "false");
  $("list").setAttribute("aria-activedescendant", "opt-" + item().id);
  document.getElementById("opt-" + item().id).scrollIntoView({ block: "nearest" });
  theme();
  renderDetail();
  history.replaceState(null, "", "#" + item().id);
}

function primary() {
  if (S.busy || S.probe) return;
  const a = action(item());
  if (a.link) window.open(a.link, "_blank", "noopener");
  else if (!a.disabled && a.run) a.run();
}

function renderStatus() {
  const b = $("status");
  // after a write that stopped, the last identity is not a fact about the unit
  const name = S.current ? byId(S.current).name : S.unsure ? "state not known" : S.id ? S.id.text : null;
  b.textContent = S.id ? `● FM-1${S.demo ? " (demo)" : ""}: ${S.id.loader ? "update loader" : name}` : "○ No FM-1";
  b.classList.toggle("on", !!S.id);
  b.title = S.id ? "Identify the unit again" : "Connect the FM-1";
  const now = S.sheet === "install" ? "install" : !S.id ? (S.sheet === "found" ? "identify" : "connect") : S.sheet === "found" ? "identify" : S.sheet === "ready" ? "install" : "choose";
  const order = ["connect", "identify", "choose", "install"];
  for (const li of $("steps").children) {
    const at = order.indexOf(li.dataset.step), cur = order.indexOf(now);
    li.className = at < cur ? "done" : at === cur ? "now" : "";
    if (at === cur) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
  }
}

// ---------------------------------------------------------------- sheet (the guided steps)

function sheet(name, ...content) {
  if (S.busy && !["install", "done", "error"].includes(name)) return;      // nothing covers an install that runs
  S.sheet = name;
  $("sheet-body").replaceChildren(...content.flat().filter((c) => c != null && c !== false));
  $("sheet").hidden = false;
  const first = $("sheet-body").querySelector("[autofocus], button, input, a");
  if (first) first.focus();
  renderStatus(); renderKeys();
}

function closeSheet() {
  if (S.busy || S.probe) return;
  S.sheet = null;
  $("sheet").hidden = true;
  renderStatus(); renderDetail();
  $("list").focus();
}

const title = (t) => h("h2", { id: "sheet-title" }, t);

const picked = [];       // MIDI ports that the user selected by name, because the page did not know the name

function onboarding(message = null, others = []) {
  const midi = webMidiSupported();
  sheet("connect",
    title("Connect your FM-1"),
    message ? h("p.warn", { role: "alert" }, message) : null,
    // a firmware can give the unit a name that the page does not know: the user says which port it is
    others.length ? h("div", {},
      h("p", {}, "The page asks only MIDI ports with the name of an FM-1 firmware. ", others.length === 1 ? "One more port is on this computer." : "More ports are on this computer.", " If one is your FM-1, select it:"),
      h("div.row", {}, others.slice(0, 6).map((name) => h("button.btn.quiet", { type: "button", onclick: () => { picked.push(name); connect(null); } }, `Ask "${name}"`)))) : null,
    midi ? h("ol.todo", {},
      h("li", {}, "Connect the FM-1 to this computer with a USB data cable, without a hub."),
      h("li", {}, "Set the FM-1 to on."),
      h("li", {}, "Close other apps that use it: your DAW, M-UPGRADE, another installer tab."),
      h("li", {}, "Press Connect. The browser asks for access to MIDI devices: allow it."))
      : h("p", {}, "This browser cannot talk to MIDI devices. Use Chrome or Edge on a computer. On a Mac, the ", h("a", { href: "tui.html" }, "Mac tool"), " is an alternative."),
    h("p.dim", {}, "This step only reads the name of the firmware on the unit. It writes nothing."),
    h("div.row", {},
      midi ? h("button.btn", { type: "button", autofocus: true, onclick: () => connect(null) }, "Connect FM-1") : null,
      h("button.btn.quiet", { type: "button", onclick: () => connect({ product: "FM-1_918", full: true, delay: 1, readDelay: 20 }) }, "Try the demo"),
      h("button.btn.quiet", { type: "button", onclick: closeSheet }, "Look at the firmwares first")),
    h("p.demo", {}, "The demo uses a simulated FM-1 in this page. It shows every step and touches no device."));
}

async function connect(sim) {
  if (S.busy || S.probe) return;
  sheet("connect", title(sim ? "Start the demo" : "Connect your FM-1"), h("p", { role: "status" }, sim ? "Start the simulated FM-1…" : "Look for the FM-1…"));
  S.probe = true;
  try {
    S.access = await openAccess({ sim, tokens: catalogTokens(S.catalog), allowed: picked });
    S.demo = !!sim;
    if (sim) {                        // the simulated unit: snapshots in memory, and the firmware of a real package in its flash
      useMemory();
      const on = S.catalog.items.find((c) => c.how === "hosted" && c.product === sim.product);
      if (on) S.access.loadPackage((await fetchPackage(on)).bytes);
    }
    S.unit = sim ? null : store.get("unit", null);
    await loadSnaps();
    S.id = await identify(S.access);
    S.unsure = false;
  } catch (e) {
    S.access = null; S.id = null; S.probe = false;
    return onboarding(e.code === "denied" ? "The browser did not give access to MIDI devices. Allow MIDI for this page in the site settings, then press Connect again." : e.message);
  }
  S.probe = false;
  if (!S.id) {
    const others = S.access.others?.() ?? [];
    S.access = null;
    return onboarding("No FM-1 answered. Check the cable and the power, close other apps that use the unit, then press Connect again. "
      + "If an install stopped and the unit shows no MIDI port, it can wait in download mode: the Mac tool or M-Flasher writes a firmware there.", others);
  }
  found();
}

// identify the unit that is connected already (the status button)
async function again() {
  // an error sheet holds the only button that continues a stopped write: the status button does not replace it
  if (S.busy || S.probe || S.sheet === "error") return;
  sheet("connect", title("Identify the FM-1"), h("p", { role: "status" }, "Look for the FM-1…"));
  S.probe = true;
  let id = null;
  try { id = await identify(S.access); } catch { /* the same as no answer */ }
  S.probe = false;
  if (!id) { S.access = null; S.id = null; S.current = null; renderList(); return onboarding("No FM-1 answered. Check the cable and the power, then press Connect again."); }
  S.id = id;
  S.unsure = false;
  found();
}

function found() {
  const id = S.id;
  const cands = match(S.catalog, id.text);
  const last = store.get("last", null);
  let pick = cands.length === 1 ? cands[0].id : (last && last.text === id.text && cands.some((c) => c.id === last.id) ? last.id : null);
  let chip = S.chip || "unknown";
  const radio = (name, value, label, on, set) => h("li", {}, h("label", {}, h("input", { type: "radio", name, value, checked: on, onchange: () => set(value) }), h("span", {}, label)));
  const which = id.loader ? h("p.warn", {}, "The unit waits in its update loader: an install stopped before the end. Choose the firmware again, and the page writes it.")
    : cands.length === 0 ? h("p", {}, "This identity is not in the list of this page. You can still install a firmware from the list.")
      : cands.length === 1 ? null
        : [h("p", {}, "Several firmwares use this identity. Which one is on your unit?"),
          h("ul.opts", {}, cands.map((c) => radio("which", c.id, c.name, pick === c.id, (v) => { pick = v; })), radio("which", "", "I do not know", pick == null, () => { pick = null; }))];
  sheet("found",
    title(S.demo ? "Found the simulated FM-1" : "Found your FM-1"),
    h("div.found", {}, h("dl", {},
      h("dt", {}, "MIDI port"), h("dd", {}, id.port || "FM-1"),
      h("dt", {}, "Identity"), h("dd", {}, id.text),
      h("dt", {}, "Firmware"), h("dd", {}, id.loader ? "update loader" : cands.length === 1 ? full(cands[0]) : cands.length ? `one of ${cands.length} firmwares` : "not in the list"))),
    which,
    h("p", {}, "When did you buy the unit? Units sold from late 2026 have a new flash chip, and some firmwares do not support it."),
    h("ul.opts", {},
      radio("chip", "new", "Late 2026 or later (new chip)", chip === "new", (v) => { chip = v; }),
      radio("chip", "old", "Before late 2026 (old chip)", chip === "old", (v) => { chip = v; }),
      radio("chip", "unknown", "I do not know (the page warns as for the new chip)", chip === "unknown", (v) => { chip = v; })),
    h("div.row", {}, h("button.btn", {
      type: "button", autofocus: true, onclick: () => {
        S.chip = chip; store.set("chip", chip);
        S.current = id.loader ? null : pick;
        if (S.current) store.set("last", { text: id.text, id: S.current });
        renderList();
        closeSheet();
      },
    }, "Continue to the firmwares")));
}

function ready(i, opts = {}) {
  const cur = S.current ? byId(S.current).name : "the firmware on the unit now";
  const have = S.snaps.get(i.id);                               // a snapshot of this firmware, from an earlier switch
  const pkg = i.how === "hosted" || S.files.has(i.id);          // the page can install it fresh
  const tried = helperTried(S.id.text);
  const loader = !!S.id.loader;                                  // an update loader cannot run the helper: no snapshot, nothing to put back
  if (loader && !pkg) return;
  const o = { snap: !loader && (opts.snap ?? tried), back: !loader && (opts.back ?? !!have) };
  if (!have) o.back = false;
  if (!pkg) o.back = true;
  if (o.back) o.snap = true;                                     // the helper reads the unit before it writes a snapshot
  const lines = ["The FM-1 is connected with a data cable, without a hub, and it stays connected."];
  if (!o.snap) lines.push(`I saved what I want to keep. The presets and projects of ${cur} can be lost.`);
  lines.push("No other app uses the FM-1 (a DAW, M-UPGRADE, another installer tab).");
  if (i.new_chip === false && S.chip !== "old") lines.push(`${i.name} does not state support for the new flash chip. It can lose its settings when the unit is set to off.`);
  if (o.back) lines.push("The helper writes the snapshot. If this write stops in the middle, the unit can need M-Flasher on a computer, and a USB_KEY dongle if it has M-VAVE's bootloader.");
  lines.push(S.demo ? "This is the demo: the simulated FM-1 gets the firmware, and no device is touched."
    : i.license === "M-VAVE" ? "I understand that this page is not from M-VAVE, and that I install at my own risk."
      : "I understand that this firmware is not from the maker of my device, and that I install it at my own risk.");
  const go = h("button.btn", { type: "button", disabled: true, onclick: () => run(i, o) }, o.back ? `Put ${i.name} back` : `Install ${i.name}`);
  const boxes = lines.map(() => h("input", { type: "checkbox", onchange: () => { go.disabled = !boxes.every((b) => b.checked); } }));
  const again = (change) => ready(i, { ...o, ...change });
  const option = (type, name, on, label, note, set, disabled = false) => h("li", {}, h("label", {},
    h("input", { type, name, checked: on, disabled, onchange: set }), h("span", {}, label, note ? h("span.sub", {}, note) : null)));
  sheet("ready",
    title(`Get ready: ${full(i)}`),
    h("ul.opts", {},
      have && pkg && !loader ? option("radio", "how", o.back, `Put my snapshot of ${i.name} back`, `Saved ${when(have.saved)}. Its presets and projects come back.`
        + (have.verified ? "" : ` The page could not check which firmware this snapshot holds; it reads as "${have.firmware}".`), () => again({ back: true })) : null,
      have && pkg && !loader ? option("radio", "how", !o.back, `Install ${i.name} fresh`, "It starts with its own factory data. The snapshot stays in this browser.", () => again({ back: false })) : null,
      loader ? h("li.dim", {}, "The unit is in its update loader, so the page cannot read a snapshot now.") : option("checkbox", "snap", o.snap, `Save a snapshot of the unit first`,
        o.back ? "The page reads the unit before it puts a snapshot back."
          : `${cur} and its presets can then come back later.` + (tried ? "" : " The helper for this was not tried on this firmware. If the firmware refuses it, nothing changes."),
        (ev) => again({ snap: ev.target.checked }), o.back)),
    h("p", {}, o.snap ? "The page starts a small helper on the unit, reads the whole unit (1 MiB), and keeps that snapshot in this browser. " : "",
      o.back ? `Then the helper writes your snapshot of ${i.name}.` : `${o.snap ? "Then it" : "The page"} sends ${i.name} to the unit over USB MIDI.`,
      " The unit restarts more than one time. This can take some minutes."),
    h("ul.checks", {}, lines.map((t, n) => h("li", {}, h("label", {}, boxes[n], h("span", {}, t))))),
    h("p.dim", {}, o.back ? "Keep the unit connected and on until the page shows the result." : "If the install stops, keep the unit connected and on. The page can continue from the update loader."),
    h("div.row", {}, go, h("button.btn.quiet", { type: "button", onclick: closeSheet }, "Cancel")));
  boxes[0].focus();
}

const STEPS_SNAP = [["helper", "Start the helper on the unit"], ["read", "Read the unit"], ["save", "Keep the snapshot in this browser"]];
const STEPS = [["start", "Start the update"], ["verify", "The unit checks the package"], ["loader", "The unit starts its update loader"],
  ["write", "Write the firmware"], ["reboot", "The unit restarts"], ["done", "Check the new firmware"]];
const STEPS_BACK = [["plan", "Compare the snapshot with the unit"], ["check", "The unit checks the data"], ["write", "Write the snapshot"],
  ["reboot", "The unit restarts"], ["done", "Check the firmware"]];
const METERED = new Set(["helper", "read", "check", "write"]);

function progress(heading, steps) {
  const lis = steps.map(([k, t]) => h("li", { "data-k": k }, h("span", {}, t)));
  const bar = h("i");
  const pct = h("span.dim", {}, "");
  let shown = null;
  sheet("install",
    title(heading),
    h("p.warn", {}, "Do not disconnect the FM-1, and do not close this page."),
    h("ol.prog", { "aria-live": "polite" }, lis),
    h("div.meter", { role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-label": "Progress of this step" }, bar), pct);
  return (name, detail, total) => {
    const at = steps.findIndex(([k]) => k === name);
    if (at < 0) return;
    lis.forEach((li, n) => { li.className = n < at ? "done" : n === at ? (name === "done" ? "done" : "now") : ""; });
    let p = null;
    if (METERED.has(name) && typeof detail === "number" && total) p = Math.min(100, Math.round((100 * detail) / total));
    else if (name !== shown) p = METERED.has(name) ? 0 : shown && METERED.has(shown) ? 100 : null;
    if (p != null) { bar.style.width = p + "%"; pct.textContent = METERED.has(name) ? `${p}%` : ""; bar.parentElement.setAttribute("aria-valuenow", p); }
    shown = name;
  };
}

async function packageOf(i) {
  return i.how === "hosted" ? fetchPackage(i) : S.files.get(i.id);
}

// o: { snap: save a snapshot first, back: put the snapshot of i back, again: continue a write that stopped,
//      keep: do not save a snapshot again (a second try after a helper write that stopped) }
async function run(i, o = {}) {
  const onStep = progress(o.back ? `Put ${i.name} back` : `Install ${i.name}`, [...(o.snap ? STEPS_SNAP : []), ...(o.back ? STEPS_BACK : STEPS)]);
  S.busy = true; renderKeys();
  let was = S.current, note = null;
  let session = null, saved = false, phase = "start";
  try {
    const pkg = o.back ? null : await packageOf(i);
    if (!o.back && !pkg) throw fail("nofile", "Choose the .fwsc file first.");
    // the simulated unit after a "lost cable": the user connects it again (and sets it to off and on, unless a write waits)
    if (S.access.simulated && o.retry) S.access.replug(o.again || o.keep ? null : "app");
    let text;
    if (o.snap) {
      phase = "snap";
      onStep("helper");
      session = await startHelper(S.access, S.id.text, { onStep: (n, d, t) => onStep("helper", d, t), ...(S.demo ? { idleMs: 1500, waitMs: 10000, pollMs: 250 } : {}) });
      onStep("read", 0, 1);
      const rec = await readSnapshot(session, (d, t) => onStep("read", d, t));
      onStep("save");
      S.unit = rec.unit;                                    // the unit says which unit and which flash chip it is
      if (rec.chip !== "unknown") S.chip = rec.chip;
      store.set("unit", S.unit); store.set("chip", S.chip);
      await loadSnaps();
      if (!o.keep) {
        // which firmware the snapshot holds comes from the firmware in it, not from what the user chose
        const named = rec.sound ? await nameOf(rec, was) : { id: null, verified: false };
        if (named.id && named.id !== was) {
          note = `The unit had ${byId(named.id).name}${was ? `, not ${byId(was).name}` : ""}: the snapshot has that name.`;
          S.current = was = named.id;
          store.set("last", { text: S.id.text, id: was });
          renderList();
        } else if (!named.id) {
          note = "The page could not confirm which firmware the snapshot holds, so the snapshot has no name and cannot go back from the list.";
          was = null;
        }
        await putSnapshot({ ...rec, id: named.id, verified: named.verified });
        saved = true;
        await loadSnaps();
      }
      if (o.back) {
        onStep("plan");
        const snap = await getSnapshot(S.unit, i.id);
        if (!snap) throw fail("nosnap", `This browser has no snapshot of ${i.name} for this unit.`);
        const plan = restorePlan(session, snap);
        if (plan.sectors.length) {
          phase = "back";                                   // from here the unit can be written
          await writePlan(session, plan, (pass, d, t) => onStep(pass ? "write" : "check", d, t), { product: i.product, full: i.how === "hosted" });
          phase = "after";
        } else leave(session);
        session = null;
        onStep("reboot");
        text = await comeBack();
        if (i.product && !sameProduct(i.product, text)) throw Object.assign(fail("mismatch", "The unit reports a different firmware."), { detail: text });
      } else {
        leave(session); session = null;
        await comeBack();                                   // the firmware runs again, unchanged
      }
    }
    if (!o.back) {
      phase = "install";
      if (o.again) {
        const loader = await identify(S.access);
        if (loader && loader.loader) {
          onStep("write", 0, 1);
          if (!(await resume(S.access, pkg, onStep))) throw fail("stopped", "The write stopped again.");
          onStep("reboot");
          text = await comeBack();
        } else text = await install(S.access, pkg, onStep, { full: i.how === "hosted" });
      } else text = await install(S.access, pkg, onStep, { full: i.how === "hosted" });
    }
    onStep("done");
    S.busy = false;
    S.id = (await identify(S.access)) || { ...S.id, text, loader: false };
    S.unsure = false;
    S.current = i.id;
    store.set("last", { text: S.id.text, id: i.id });
    renderList();
    const before = was ? byId(was).name : "the firmware that was on the unit";
    sheet("done", title(`Done: ${i.name} is on your FM-1`),
      h("div.found", {}, h("dl", {}, h("dt", {}, "Firmware"), h("dd", {}, full(i)), h("dt", {}, "Identity"), h("dd", {}, S.id.text),
        o.back ? [h("dt", {}, "Data"), h("dd", {}, "from your snapshot")] : null)),
      h("p", {}, S.demo ? "The simulated FM-1 now reports the new firmware. No device was touched." : "The firmware stays on the unit after you disconnect it."),
      note ? h("p", {}, note) : null,
      saved ? h("p", {}, was ? `A snapshot of ${before} is in this browser, so it can come back with its presets. ` : "The snapshot is in this browser. ", "The browser can clear its storage: ", copyLink(was), " as a file.") : null,
      i.home ? h("p", {}, "Its manual and its own tools are on the ", h("a", { href: i.home, target: "_blank", rel: "noopener" }, "project page"), ".") : null,
      h("div.row", {}, h("button.btn", { type: "button", autofocus: true, onclick: closeSheet }, "OK")));
  } catch (e) {
    S.busy = false;
    // back to the firmware, but never a restart in the middle of a write
    if (session && phase !== "back" && e.code !== "lost" && e.code !== "lostwrite") leave(session);
    failed(i, e, { ...o, phase, saved, was });
  }
}

// Which catalog firmware a snapshot holds. A package that the page has gives the same fingerprint as the
// firmware that it installs, so the name does not depend on what the user chose in "Found your FM-1".
const prints = new Map();            // catalog id -> the fingerprint of its package
async function nameOf(rec, was) {
  if (!rec.print) return { id: null, verified: false };
  const cands = [...new Set([...(was ? [byId(was)] : []), ...match(S.catalog, S.id.text)])].filter((c) => c.how === "hosted" || S.files.has(c.id));
  for (const c of cands) {
    try {
      if (!prints.has(c.id)) prints.set(c.id, packagePrint((await packageOf(c)).bytes, rec.key));
      if (prints.get(c.id) === rec.print) return { id: c.id, verified: true };
    } catch { /* a package that does not load cannot confirm a name */ }
  }
  // No package confirms it (M-VAVE's firmware, Baud Girl, a different version). The name that the user gave
  // stays only if nothing speaks against it: its own package did not differ, and no snapshot with that
  // name in this browser holds a different firmware. A snapshot with a wrong name could go back on the unit.
  const old = was && S.snaps.get(was);
  if (!was || cands.some((c) => c.id === was) || (old && old.print && old.print !== rec.print)) return { id: null, verified: false };
  return { id: was, verified: false };
}

// after a resumed write: wait for the firmware to answer again
async function comeBack() {
  for (let n = 0; n < 40; n++) {
    await new Promise((r) => setTimeout(r, 1000));
    const id = await identify(S.access);
    if (id && !id.loader) return id.text;
  }
  throw Object.assign(new Error("noreturn"), { code: "noreturn" });
}

function failed(i, e, o = {}) {
  const cur = S.current ? byId(S.current).name : "The firmware on the unit";
  const written = o.phase === "install" && !(e.step === 1) && ["lost", "stopped", "noloader"].includes(e.code);
  const inWrite = o.phase === "back";          // the helper wrote the snapshot when it stopped: every error here is a stopped write
  // the firmware on the unit is as before only when the error came before a write
  const untouched = o.phase === "start" || o.phase === "snap" || e.step === 1 || ["notfound", "model", "nofile", "download", "checksum"].includes(e.code);
  // the helper part: nothing of the firmware is written before the write of a snapshot starts
  const helper = {
    nohelper: `${cur} did not accept the helper, and it still runs. Nothing changed.` + (o.back ? " A snapshot goes back only through the helper; the Mac tool can also put it back."
      : " You can install without a snapshot: the presets of the firmware on the unit can then be lost."),
    helperlost: "The firmware took the helper, but the helper did not answer. Set the FM-1 to off and to on: it starts its firmware again. Then identify the unit with the button at the top right.",
    lost: "The connection was lost while the page read the unit. Nothing was written. Set the FM-1 to off and to on, connect it again, then try again.",
    badread: "The read did not match the checksum of the unit. Nothing was written. Try again.",
    refused: `This snapshot cannot go back on this unit: ${e.message}. Nothing was written.`,
    nosnap: `${e.message} Nothing was written.`,
    notfound: "No FM-1 answered. Check the cable and the power, and close other apps that use the unit. Nothing was written.",
    inloader: "The unit is in its update loader, so the page cannot read it. Nothing was sent. You can install without a snapshot.",
    noreturn: "The page read the unit and left the helper, but the firmware did not answer afterwards. The page wrote no firmware. Set the FM-1 to off and to on, then identify it with the button at the top right.",
  }[e.code];
  const text = (o.phase === "snap" && helper) || (inWrite && e.code !== "lostwrite"
    && `The write of the snapshot stopped: ${e.message}. Parts of the unit can be written already. Keep the FM-1 on, then press Try the write again.`) || {
    notfound: "No FM-1 answered. Check the cable and the power, and close other apps that use the unit. Nothing was written.",
    model: `${e.message}. Nothing was written.`,
    nofile: e.message,
    download: `${e.message} Nothing was written.`,
    checksum: `${e.message} Nothing was written.`,
    badreq: "The unit asked for data outside the package. The install stopped.",
    noreturn: "The write completed, but the unit did not answer afterwards. Set it to off and to on again, then identify it with the button at the top right.",
    mismatch: `The write completed, but the unit reports ${e.detail || "a different identity"}. Identify the unit with the button at the top right.`,
    lost: e.step === 1 ? "The connection was lost before anything was written. The firmware on the unit is unchanged."
      : "The connection was lost during the write. The unit now waits in its update loader. Connect the cable again, then press Continue the install.",
    stopped: e.step === 1 ? "The unit stopped before anything was written. The firmware on the unit is unchanged."
      : "The write stopped. The unit waits in its update loader. Keep it connected, then press Continue the install.",
    noloader: "The update loader did not appear. Connect the cable again, then press Continue the install.",
    lostwrite: "The connection was lost while the helper wrote the snapshot. Keep the FM-1 on. Connect the cable again, then press Try the write again.",
  }[e.code] || `The install stopped: ${e.message}`;
  if (written && S.id) { S.id = { ...S.id, loader: true }; S.current = null; renderList(); }
  if (!untouched) { S.current = null; S.unsure = !(written && S.id); renderList(); }     // what the unit holds now is not known
  const retry = inWrite ? ["Try the write again", { snap: true, back: true, keep: true, retry: true }]
    : written ? ["Continue the install", { again: true, retry: true }]
      : e.code === "nohelper" || e.code === "inloader" ? (o.back ? null : ["Install without a snapshot", null])
        : ["helperlost", "refused", "nosnap", "noreturn", "mismatch", "badreq"].includes(e.code) ? null
          : ["Try again", { snap: o.snap, back: o.back, keep: o.saved || o.keep, retry: true }];
  sheet("error", title(`${i.name} is not installed`),
    h("p", { role: "alert" }, text),
    o.saved ? h("p", {}, "The snapshot that the page read in this try is in this browser: ", copyLink(o.was), " as a file.") : null,
    written ? h("p.dim", {}, "The unit stays in its update loader until a write completes. If this page cannot continue, the Mac tool or the installer of the firmware can.") : null,
    inWrite ? h("p.dim", {}, "If the unit does not answer, M-Flasher on a computer can write a snapshot file in download mode: ", copyLink(i.id), " of the snapshot of ", i.name, ". The Mac tool page says more.") : null,
    h("div.row", {},
      retry ? h("button.btn", { type: "button", autofocus: true, onclick: () => (retry[1] ? run(i, retry[1]) : ready(i, { snap: false, back: false })) }, retry[0]) : null,
      h("button.btn.quiet", { type: "button", onclick: closeSheet }, "Close")));
}

// ---------------------------------------------------------------- start

function keys(ev) {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const tag = (ev.target.tagName || "").toLowerCase();
  if (S.sheet) {
    if (ev.key === "Escape") { ev.preventDefault(); closeSheet(); }
    return;
  }
  if (tag === "input" || tag === "textarea" || tag === "select") return;
  const move = { ArrowUp: -1, k: -1, ArrowDown: 1, j: 1, PageUp: -8, PageDown: 8 }[ev.key];
  if (move) { ev.preventDefault(); select(S.sel + move); }
  else if (ev.key === "Home") { ev.preventDefault(); select(0); }
  else if (ev.key === "End") { ev.preventDefault(); select(S.catalog.items.length - 1); }
  else if (ev.key === "Enter" && tag !== "button" && tag !== "a") { ev.preventDefault(); primary(); }
}

async function start() {
  const [catalog, symbols] = await Promise.all(["data/catalog.json", "data/symbols.json"].map((u) => fetch(u).then((r) => r.json())));
  S.catalog = catalog; S.symbols = symbols;
  const want = catalog.items.findIndex((i) => i.id === location.hash.slice(1));
  S.sel = want >= 0 ? want : 0;
  renderList(); theme(); renderDetail(); renderStatus();
  document.addEventListener("keydown", keys);
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", theme);
  // A swipe, a back key or a closed tab must not stop a write without a question: the browser asks first.
  addEventListener("beforeunload", (ev) => { if (S.busy) { ev.preventDefault(); ev.returnValue = ""; } });
  $("status").addEventListener("click", () => { if (!S.busy && !S.probe) (S.access ? again() : onboarding()); });
  $("sheet").addEventListener("click", (ev) => { if (ev.target === $("sheet")) closeSheet(); });
  if (params.has("demo")) {
    // ?demo            a simulated unit with Felucca;  ?demo=FM-1_900  a unit with that identity
    // &fault=lost      the cable "fails" in the middle of the write;  &fast  a shorter write (tests)
    // &helper=refuse   the firmware takes no helper;  &fault=lostread | lostwrite  the cable "fails" in a helper step
    const product = /^FM-1_\d+$/.test(params.get("demo")) ? params.get("demo") : "FM-1_918";
    connect({ product, full: product !== "FM-1_016" && product !== "FM-1_015" && product !== "FM-1_102", fault: params.get("fault"), helper: params.get("helper") || "ok",
      stride: params.has("fast") ? 16 : 1, rebootMs: params.has("fast") ? 200 : 1200, readDelay: params.has("fast") ? 0 : 20 });
  } else if (!params.has("browse")) onboarding();
  window.fm1 = S;      // for the tests in a browser
}

start().catch((e) => {
  document.body.append(h("p.noscript", { role: "alert" }, `The page did not start: ${e.message}`));
});
