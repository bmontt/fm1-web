// SPDX-License-Identifier: GPL-3.0-only
// ── ports ──────────────────────────────────────────────────────────────
// The two engines find a unit by the name of its MIDI port ("FM-1", "Felucca", ...), and they
// never ask a port with a different name. Some firmwares give the unit their own name (Hortator,
// Clipper, Matryoshka), so the engines do not see a unit that runs one of them. This is a view
// of the browser's MIDI access that shows such a port under a name that both engines accept.
// It changes the name only: every message goes to the real port and comes from it.
//
// A port gets the name when its own name holds a firmware name of the catalog or a name from
// the list of an engine, or when the user selected it. Other MIDI gear keeps its name, so the
// engines never ask it.

const BOTH = /fm-1|felucca/i;                 // both engines accept a name with one of these
const EITHER = /fm1|ota|composite|sinco|usb-midi|minifm|smk-?37|sloop|snoop|melodee|choralroot|baud/i;   // one engine accepts these
const ALIAS = /^FM-1 \((.*)\)$/;

// the name that the browser gave the port, for a name of this view
export const realName = (name) => ALIAS.exec(name || "")?.[1] ?? (name || "");

// the names that firmwares of the catalog can give the unit: each name and id, in lower case
export const catalogTokens = (catalog) => [...new Set(catalog.items.flatMap((i) => [i.name, i.id]).map((t) => String(t || "").toLowerCase()).filter((t) => t.length >= 3))];

export function portView(access, { tokens = [], allowed = [] } = {}) {
  const picked = new Set(allowed);
  const eligible = (name) => EITHER.test(name) || tokens.some((t) => name.toLowerCase().includes(t)) || picked.has(name);
  const seen = new WeakMap();
  const show = (port) => {
    const name = port.name ?? "";
    if (BOTH.test(name) || !eligible(name)) return port;
    let view = seen.get(port);
    if (!view) {
      view = new Proxy(port, {
        get(t, k) {
          if (k === "name") return `FM-1 (${name})`;
          const v = t[k];
          return typeof v === "function" ? v.bind(t) : v;
        },
        set(t, k, v) { t[k] = v; return true; },
      });
      seen.set(port, view);
    }
    return view;
  };
  const all = (ports) => new Map([...ports.entries()].map(([id, p]) => [id, show(p)]));
  const live = (ports) => [...ports.values()].filter((p) => p.state !== "disconnected");
  return {
    get inputs() { return all(access.inputs); },
    get outputs() { return all(access.outputs); },
    // MIDI ports with both directions that the engines do not ask: the user can select one
    others() {
      const ins = live(access.inputs).map((p) => p.name ?? "");
      return [...new Set(live(access.outputs).map((p) => p.name ?? "").filter((n) => n && ins.includes(n) && !BOTH.test(n) && !eligible(n)))];
    },
  };
}
