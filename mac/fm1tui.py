# SPDX-License-Identifier: GPL-3.0-only
"""fm1 TUI: pick a firmware for the M-VAVE FM-1.

Left: the firmwares, in groups. Right: a symbol for the selected one, its
description and its state. Each firmware has its own accent, and the whole
view takes that theme. Enter switches (through `sudo fm1 switch ID`).

Standard library only. 24-bit colour, with a 256-colour fallback.
"""
import functools, math, os, select, signal, subprocess, sys, termios, textwrap, threading, tty

# ---------------------------------------------------------------- content

GROUPS = [
    ("M-VAVE and Baud Girl", ["baudgirl", "stock16", "stock15"]),
    ("Grooveboxes", ["sloop", "skiff", "loom8", "mc1"]),
    ("Drums and acid", ["x0x", "hortator", "drum"]),
    ("Synths", ["felucca", "clipper", "gammawave", "melodee", "obervave", "fmini1", "matryoshka"]),
    ("Plays itself", ["amb1", "dub1", "mutable-dreams"]),
    ("Dark", ["grimm", "ghoulbox"]),
    ("Chords and play", ["fomni", "coralflower", "rainbow"]),
]

# id: (accent, kind, description)
META = {
    "baudgirl": ("#E86A92", "synth", "Keeps M-VAVE's FM engine and adds a Virtual Analog engine, an 8-Bit engine, a 64-step sequencer and four hands-on knobs on every screen."),
    "stock16": ("#B9B09F", "synth", "M-VAVE's newest firmware: eight parts on eight MIDI channels, 20 voices, a 64-step sequencer and DX7 bank import."),
    "stock15": ("#A49B8C", "synth", "M-VAVE's own six-operator FM synth. It plays DX7 voices, with four banks of 32 presets, effects, an arpeggiator and a sequencer."),
    "sloop": ("#F2A541", "groovebox", "Live four-track groovebox: three synths and a drum machine, 37 drum kits, punch-in effects and a song mode. The most popular firmware."),
    "skiff": ("#6C9BD2", "groovebox", "Six tracks, fourteen synth and drum engines, 143 factory sounds, parameter locks, patterns and songs. A deeper SLOOP."),
    "loom8": ("#5FAD56", "groovebox", "Eight colour-coded tracks after the OP-XY: 85 presets, 64 steps with step tricks and parameter locks, weave and throws."),
    "mc1": ("#D9A441", "groovebox", "Three melodic parts and a sixteen-lane drum part. Eight kits, with CLUB 909 and HOUSE, 128 presets and a song mode."),
    "x0x": ("#E9724C", "drums", "A 909, an 808 and two 303s with an acid line generator and a breakbeat slicer. The box for house and techno."),
    "hortator": ("#D64545", "drums", "Eight-track drum machine with 808, 909 and Plaits drum models, Grids patterns, resonators and a pumping compressor."),
    "drum": ("#C9A227", "drums", "Eight sample lanes with a sample adjuster, ratchets, Euclidean fills and punch-in effects: stutter, half speed, reverse, tape stop. Slice a loop, resample the output."),
    "felucca": ("#4FA3A5", "synth", "The multi-engine synth that most other firmwares grew from: FM, virtual analog, phase distortion, chiptune, sampler, granular and drums."),
    "clipper": ("#3FB8AF", "synth", "A synthesizer, not a groovebox: 23 engines and 407 sounds, DX7 banks, and wavetables that load your own Serum-style WAV files."),
    "gammawave": ("#B565A7", "synth", "Dual-core wavetable synth with a spectrogram filter, a four-track tape deck and a song generator."),
    "melodee": ("#D98C5F", "synth", "Ten engines with an eye on the 80s: a Prophet-5, a Casio CZ, a DX7 with SysEx slots, an 808 kit and microtonal tuning."),
    "obervave": ("#6A8EAE", "synth", "An eight-voice analog poly synth in the Oberheim style."),
    "fmini1": ("#C0763D", "synth", "A Minimoog Model D emulation with effects, an arpeggiator and a sequencer."),
    "matryoshka": ("#D1495B", "synth", "A patchable modular synth made of nested, reusable assemblies, with a patch editor in the browser."),
    "amb1": ("#9AB8D8", "generative", "A generative ambient machine after Music for Airports. It plays from power-on; you pick a piece and a scale, and tend it."),
    "dub1": ("#2E9E86", "generative", "Generative dub techno that plays itself: chord stabs into a tape echo, sub bass, kick and hats on an eight-bar arrangement."),
    "mutable-dreams": ("#79C7C5", "generative", "A six-track generative instrument with twelve engines, with thanks to Mutable Instruments."),
    "grimm": ("#8E7CC3", "dark ambient", "Dark ambient and dungeon synth: four tracks, seven sound sources, long dark effects and one-key chords."),
    "ghoulbox": ("#A68DAD", "dungeon synth", "Dungeon synth: cathedral reverb, worn tape, a hurdy-gurdy engine with drones and an old-RPG screen."),
    "fomni": ("#7FB069", "chords", "A chord harp after the Omnichord: strum the white keys, pick chords on the black ones, with rhythm patterns and auto bass."),
    "coralflower": ("#F28482", "chords", "A chord instrument: rich chords from single keys."),
    "rainbow": ("#F25F5C", "for children", "A music toy for small children: coloured notes, 40 animal friends and a volume limit. The full Felucca synth sits behind a key combination."),
}

# ---------------------------------------------------------------- symbols
# Each symbol is drawn from a few shapes on a unit square (u right, v down),
# then shown with half blocks, so it scales with the pane.

def disc(cx, cy, r): return lambda u, v: (u - cx) ** 2 + (v - cy) ** 2 <= r * r
def ring(cx, cy, r, t=0.07): return lambda u, v: abs(math.hypot(u - cx, v - cy) - r) <= t / 2
def box(x0, y0, x1, y1): return lambda u, v: x0 <= u <= x1 and y0 <= v <= y1
def ell(cx, cy, rx, ry): return lambda u, v: ((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2 <= 1
def both(a, b): return lambda u, v: a(u, v) and b(u, v)

def ellring(cx, cy, rx, ry, t=0.07):
    outer, inner = ell(cx, cy, rx, ry), ell(cx, cy, rx - t, ry - t)
    return lambda u, v: outer(u, v) and not inner(u, v)

def seg(x0, y0, x1, y1, t=0.07):
    dx, dy = x1 - x0, y1 - y0
    n = dx * dx + dy * dy or 1e-9
    def f(u, v):
        k = max(0.0, min(1.0, ((u - x0) * dx + (v - y0) * dy) / n))
        return math.hypot(u - x0 - k * dx, v - y0 - k * dy) <= t / 2
    return f

def tri(ax, ay, bx, by, cx, cy):
    def f(u, v):
        d1 = (u - bx) * (ay - by) - (ax - bx) * (v - by)
        d2 = (u - cx) * (by - cy) - (bx - cx) * (v - cy)
        d3 = (u - ax) * (cy - ay) - (cx - ax) * (v - ay)
        return not ((d1 < 0 or d2 < 0 or d3 < 0) and (d1 > 0 or d2 > 0 or d3 > 0))
    return f

def wave(fn, x0, x1, t=0.08, steps=36):
    xs = [x0 + (x1 - x0) * i / steps for i in range(steps + 1)]
    segs = path([(x, fn(x)) for x in xs], t)
    return lambda u, v: any(f(u, v) for f in segs)

def path(points, t=0.07):
    return [seg(*a, *b, t) for a, b in zip(points, points[1:])]

def frame(x0, y0, x1, y1, t=0.06):
    return path([(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)], t)

def doll(s, base=0.94):
    body, head = ell(0.5, base - 0.31 * s, 0.29 * s, 0.31 * s), disc(0.5, base - 0.7 * s, 0.17 * s)
    return lambda u, v: body(u, v) or head(u, v)

def sym_x0x():
    on = [[1, 0, 0, 1], [0, 1, 1, 0], [0, 1, 1, 0], [1, 0, 0, 1]]
    out = []
    for r in range(4):
        for c in range(4):
            x, y = 0.2 + c * 0.2, 0.2 + r * 0.2
            out.append(("+", box(x - 0.075, y - 0.075, x + 0.075, y + 0.075) if on[r][c] else disc(x, y, 0.045)))
    return out

def sym_loom():
    xs = ys = (0.26, 0.5, 0.74)
    out = [("+", box(0.1, y - 0.055, 0.9, y + 0.055)) for y in ys] + [("+", box(x - 0.055, 0.1, x + 0.055, 0.9)) for x in xs]
    for i, x in enumerate(xs):
        for j, y in enumerate(ys):
            if (i + j) % 2 == 0:  # the vertical band is over: a gap in the horizontal one
                out += [("-", box(x - 0.09, y - 0.055, x - 0.058, y + 0.055)), ("-", box(x + 0.058, y - 0.055, x + 0.09, y + 0.055))]
            else:
                out += [("-", box(x - 0.055, y - 0.09, x + 0.055, y - 0.058)), ("-", box(x - 0.055, y + 0.058, x + 0.055, y + 0.09))]
    return out

def P(*shapes): return [("+", s) for s in shapes]
def M(*shapes): return [("-", s) for s in shapes]

SYMBOLS = {
    "drum": lambda: P(box(.12, .12, .30, .30), box(.41, .12, .59, .30), box(.70, .12, .88, .30),
                      box(.12, .41, .30, .59), box(.70, .41, .88, .59),
                      box(.12, .70, .30, .88), box(.41, .70, .59, .88), box(.70, .70, .88, .88)),
    # two waves: a saw (virtual analog) over a square (8-bit)
    "baudgirl": lambda: P(*path([(.12, .42), (.40, .14), (.40, .42), (.68, .14), (.68, .42), (.88, .22)]),
                          *path([(.12, .86), (.12, .62), (.31, .62), (.31, .86), (.5, .86), (.5, .62), (.69, .62), (.69, .86), (.88, .86)])),
    # eight parts in a circle
    "stock16": lambda: P(*[disc(.5 + .34 * math.cos(k * math.pi / 4), .5 + .34 * math.sin(k * math.pi / 4), .075) for k in range(8)], disc(.5, .5, .05)),
    # an FM algorithm: two stacks of three operators
    "stock15": lambda: P(*[s for x in (.22, .58) for y in (.1, .4, .7) for s in frame(x, y, x + .2, y + .2)],
                         *[seg(x + .1, y, x + .1, y + .1) for x in (.22, .58) for y in (.3, .6)], seg(.22, .96, .78, .96, .05)),
    "sloop": lambda: P(ring(.31, .5, .2, .08), ring(.69, .5, .2, .08)),
    "skiff": lambda: P(tri(.46, .12, .46, .64, .8, .64), seg(.46, .1, .46, .72, .05), box(.26, .74, .74, .86), tri(.14, .74, .26, .74, .26, .86), tri(.74, .74, .86, .74, .74, .86)),
    "loom8": sym_loom,
    "mc1": lambda: P(*frame(.14, .12, .86, .3), *[box(.14 + c * .19, y, .14 + c * .19 + .15, y + .17) for c in range(4) for y in (.42, .68)]),
    "x0x": sym_x0x,
    # a drum and two sticks
    "hortator": lambda: P(ellring(.5, .46, .36, .13), seg(.14, .46, .14, .76), seg(.86, .46, .86, .76),
                          both(ellring(.5, .76, .36, .13), lambda u, v: v >= .76), seg(.26, .06, .58, .4, .05), seg(.74, .06, .42, .4, .05)),
    # a felucca: two lateen sails over a round hull
    "felucca": lambda: P(tri(.5, .06, .5, .64, .13, .64), tri(.57, .2, .57, .64, .86, .64), both(ell(.5, .7, .42, .2), lambda u, v: v >= .72)),
    # a sine wave with its tops cut
    "clipper": lambda: P(wave(lambda u: .5 - max(-.2, min(.2, .46 * math.sin(2 * math.pi * (u - .1) / .8))), .1, .9, .09),
                         seg(.1, .2, .9, .2, .03), seg(.1, .8, .9, .8, .03)),
    # a wavetable: three frames
    "gammawave": lambda: P(*[wave((lambda k: lambda u: .28 + .2 * k - .1 * math.sin(2 * math.pi * (u - .1) / .8 + k * .9))(k), .1 + .04 * k, .82 + .04 * k, .07) for k in range(3)]),
    "melodee": lambda: P(*frame(.1, .2, .9, .82), *[seg(.1 + .16 * i, .2, .1 + .16 * i, .82, .04) for i in range(1, 5)],
                         *[box(x - .05, .2, x + .05, .56) for x in (.26, .42, .74)]),
    # two knobs and eight voices
    "obervave": lambda: P(ring(.3, .4, .19), seg(.3, .4, .19, .27), ring(.7, .4, .19), seg(.7, .4, .81, .27), *[disc(.15 + .1 * i, .82, .032) for i in range(8)]),
    # the ladder filter
    "fmini1": lambda: P(seg(.32, .08, .32, .92), seg(.68, .08, .68, .92), *[seg(.32, y, .68, y) for y in (.22, .4, .58, .76)]),
    "matryoshka": lambda: P(doll(1.0)) + M(doll(.86, .9)) + P(doll(.62, .87)) + M(doll(.48, .84)) + P(doll(.26, .81)),
    # ripples
    "amb1": lambda: P(disc(.5, .5, .07), ring(.5, .5, .2, .05), ring(.5, .5, .34, .05), ring(.5, .5, .46, .035)),
    # echoes
    "dub1": lambda: P(disc(.2, .5, .16), disc(.49, .5, .11), disc(.71, .5, .07), disc(.87, .5, .04)),
    "mutable-dreams": lambda: P(disc(.34, .5, .17), disc(.53, .38, .22), disc(.71, .52, .15), box(.34, .5, .71, .67), disc(.36, .86, .03), disc(.5, .9, .03), disc(.64, .86, .03)),
    # a crescent moon
    "grimm": lambda: P(disc(.46, .5, .38)) + M(disc(.62, .41, .33)) + P(disc(.8, .2, .03)),
    "ghoulbox": lambda: P(disc(.5, .4, .3), box(.2, .4, .8, .86)) + M(disc(.35, .88, .08), disc(.65, .88, .08), disc(.4, .4, .06), disc(.6, .4, .06)),
    # harp strings
    "fomni": lambda: P(seg(.12, .62, .88, .14, .06), seg(.12, .9, .88, .9, .06),
                       *[seg(x, .62 - (x - .12) * .632, x, .9, .035) for x in (.2, .3, .4, .5, .6, .7, .8)]),
    "coralflower": lambda: P(*[disc(.5 + .25 * math.cos(k * math.pi / 3), .5 + .25 * math.sin(k * math.pi / 3), .15) for k in range(6)]) + M(disc(.5, .5, .11)) + P(disc(.5, .5, .055)),
    "rainbow": lambda: P(*[both(ring(.5, .8, r, .075), lambda u, v: v <= .8) for r in (.42, .29, .16)]),
}


@functools.lru_cache(maxsize=None)
def symbol_rows(id_, n):
    """The symbol as text rows (n columns, n/2 rows) of half blocks."""
    shapes = SYMBOLS.get(id_, lambda: P(ring(.5, .5, .3)))()
    px = [[False] * n for _ in range(n)]
    for y in range(n):
        for x in range(n):
            u, v = (x + .5) / n, (y + .5) / n
            on = False
            for op, f in shapes:
                if f(u, v):
                    on = op == "+"
            px[y][x] = on
    rows = []
    for r in range(n // 2):
        rows.append("".join(" ▄▀█"[(2 if px[2 * r][c] else 0) + (1 if px[2 * r + 1][c] else 0)] for c in range(n)))
    return rows

# ---------------------------------------------------------------- colour

def rgb(h): return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))
def mix(a, b, k): return tuple(round(a[i] + (b[i] - a[i]) * k) for i in range(3))

def lum(c):
    f = lambda x: x / 12.92 if x <= .03928 else ((x + .055) / 1.055) ** 2.4
    r, g, b = (f(v / 255) for v in c)
    return .2126 * r + .7152 * g + .0722 * b

def contrast(a, b):
    la, lb = sorted((lum(a), lum(b)), reverse=True)
    return (la + .05) / (lb + .05)

def readable(c, bg, toward, target=4.5):
    """Move a colour toward white or black until text in it passes WCAG AA on bg."""
    k = 0.0
    while contrast(mix(c, toward, k), bg) < target and k < 1:
        k += .05
    return mix(c, toward, min(k, 1))

def palette(accent_hex, dark):
    a = rgb(accent_hex)
    if dark:
        base, ink, pole = (17, 16, 15), (236, 232, 224), (255, 255, 255)
    else:
        base, ink, pole = (248, 244, 236), (33, 30, 27), (0, 0, 0)
    bg = mix(base, a, .06 if dark else .08)
    side = mix(base, a, .12 if dark else .16)
    sel = mix(base, a, .34 if dark else .38)
    return {
        "bg": bg, "side": side, "sel": sel, "ink": ink,
        "sel_ink": readable(ink, sel, pole),
        "dim": readable(mix(ink, bg, .45), side, pole),
        "faint": mix(ink, bg, .72),
        "accent": readable(a, side, pole),
        "art": readable(a, bg, pole, 3.0),
        "chip": mix(base, a, .24 if dark else .26),
    }

TRUECOLOR = os.environ.get("COLORTERM", "").lower() in ("truecolor", "24bit")

def sgr(fg, bg, bold):
    def code(c, base):
        if TRUECOLOR:
            return f"{base};2;{c[0]};{c[1]};{c[2]}"
        r, g, b = (round(v / 255 * 5) for v in c)
        return f"{base};5;{16 + 36 * r + 6 * g + b}"
    return f"\x1b[0;{'1;' if bold else ''}{code(fg, 38)};{code(bg, 48)}m"

# ---------------------------------------------------------------- screen

class Screen:
    def __init__(self, w, h, bg, ink):
        self.w, self.h = w, h
        self.cells = [[(" ", ink, bg, False)] * w for _ in range(h)]

    def fill(self, x, y, w, h, bg):
        for r in range(max(0, y), min(self.h, y + h)):
            for c in range(max(0, x), min(self.w, x + w)):
                ch, fg, _, b = self.cells[r][c]
                self.cells[r][c] = (ch, fg, bg, b)

    def put(self, x, y, text, fg, bg=None, bold=False):
        if not 0 <= y < self.h:
            return
        for i, ch in enumerate(text):
            c = x + i
            if 0 <= c < self.w:
                self.cells[y][c] = (ch, fg, bg if bg is not None else self.cells[y][c][2], bold)

    def render(self):
        out = ["\x1b[H"]
        for r, row in enumerate(self.cells):
            last = None
            for ch, fg, bg, bold in row:
                key = (fg, bg, bold)
                if key != last:
                    out.append(sgr(fg, bg, bold))
                    last = key
                out.append(ch)
            if r < self.h - 1:
                out.append("\x1b[0m\r\n")
        out.append("\x1b[0m")
        return "".join(out)

# ---------------------------------------------------------------- app

class App:
    def __init__(self, core, dark):
        self.core, self.dark = core, dark
        self.reload()
        self.rows = []  # ("group", title) or ("item", id)
        for title, ids in GROUPS:
            ids = [i for i in ids if i in self.entries]
            if ids:
                self.rows.append(("group", title))
                self.rows += [("item", i) for i in ids]
        known = {i for _, ids in GROUPS for i in ids}
        extra = [i for i in self.entries if i not in known]
        if extra:
            self.rows.append(("group", "Other"))
            self.rows += [("item", i) for i in extra]
        self.items = [i for k, i in self.rows if k == "item"]
        self.sel = self.items.index(self.current) if self.current in self.items else 0
        self.top = 0
        self.message = ""
        self.confirm = False
        self.device = "…"
        threading.Thread(target=self.probe, daemon=True).start()

    def reload(self):
        self.entries = self.core.entries()
        self.current = self.core.state().get("current")

    def probe(self):
        try:
            r = self.core.as_user(["find"])
            text = (r.stdout + r.stderr).strip()
            self.device = "connected" if text.startswith("midi") else "in download mode" if text.startswith("usb") else "not found"
        except Exception:
            self.device = "not found"
        self.dirty = True

    dirty = True

    @property
    def id(self): return self.items[self.sel]

    def move(self, d):
        self.sel = max(0, min(len(self.items) - 1, self.sel + d))
        self.message, self.confirm = "", False

    # -- drawing

    def draw(self, w, h):
        e = self.entries[self.id]
        accent, kind, desc = META.get(self.id, ("#B9B09F", "firmware", ""))
        p = palette(accent, self.dark)
        s = Screen(w, h, p["bg"], p["ink"])
        if w < 30 or h < 8:
            s.put(1, 0, f"Too small: {w}x{h}"[: w - 1], p["ink"])
            return s.render()
        compact = w < 64 or h < 18          # a small panel: the list only, with two detail lines below it
        side = w if compact else max(26, min(34, w // 3))
        s.fill(0, 0, side, h, p["side"])

        # app bar
        s.put(2, 1, "fm1", p["accent"], bold=True)
        if w >= 56:
            s.put(6, 1, "firmware switcher", p["dim"])
        mark = "●" if self.device == "connected" else "○"
        status = f"{mark} FM-1 {self.device}"
        s.put(w - len(status) - 2, 1, status, p["accent"] if self.device == "connected" else p["dim"])

        # list
        groups = sum(1 for k, _ in self.rows if k == "group")
        top, bottom, art, dl = 3, h - 2, [], []
        if compact:
            # stacked: the list, then (if rows are free) the symbol, the name, the description, the keys
            top = 3 if h >= 14 else 2
            dl = [self.message] if self.message else textwrap.wrap(desc, w - 4) or [""]
            dl = dl[: 1 if self.confirm or h < 20 else 3]
            y0 = h - 3 - len(dl)                                   # the name line
            if h >= 20:                                            # the symbol keeps its place; the list scrolls
                n = min(2 * max(6, min(11, (h - 6) // 3)), w - 8)
                art = symbol_rows(self.id, n - n % 2)
            bottom = y0 - (len(art) + 2 if art else 0)
        height = bottom - top
        rows = self.rows
        if len(rows) + groups - 1 <= height:
            rows = [r for i, row in enumerate(self.rows) for r in ([("gap", "")] if row[0] == "group" and i else []) + [row]]
        line = next(i for i, (k, v) in enumerate(rows) if k == "item" and v == self.id)
        if line < self.top + 1: self.top = max(0, line - 1)
        if line >= self.top + height: self.top = line - height + 1
        for i in range(height):
            j = self.top + i
            if j >= len(rows): break
            k, v = rows[j]
            y = top + i
            if k == "gap":
                continue
            if k == "group":
                s.put(2, y, v, p["dim"])
                continue
            it = self.entries[v]
            chosen = v == self.id
            if chosen:
                s.fill(1, y, side - 2, 1, p["sel"])
            fg = p["sel_ink"] if chosen else p["ink"]
            s.put(2, y, "▸" if chosen else " ", p["sel_ink"] if chosen else p["dim"])
            s.put(4, y, it["name"][: side - 9], fg, bold=chosen)
            marks = ("●" if v == self.current else "") + ("◦" if self.core.latest_snapshot(v) and v != self.current else "") + ("!" if it["new_chip"] is False else "")
            s.put(side - 2 - len(marks) - 1, y, marks, p["sel_ink"] if chosen else p["accent"] if v == self.current else p["dim"])
        if self.top > 0: s.put(side - 3, top, "↑", p["dim"])
        if self.top + height < len(rows): s.put(side - 3, bottom - 1, "↓", p["dim"])

        if compact:
            fy = h - 2
            s.fill(0, bottom, w, h - bottom, p["bg"])
            for r, row in enumerate(art):
                s.put((w - len(row)) // 2, bottom + 1 + r, row, p["art"])
            s.put(2, y0, f"{e['name']} · {kind} · {e['tag']}"[: w - 4], p["accent"], bold=True)
            if self.confirm:
                cur = self.entries.get(self.current, {}).get("name", "the current firmware")
                s.put(2, y0 + 1, f"Switch to {e['name']}? {cur} is saved first."[: w - 4], p["ink"], bold=True)
                self.keys(s, 2, fy, p, [("enter", "switch"), ("esc", "cancel")])
            else:
                short = len(dl) < len(textwrap.wrap(desc, w - 4)) and not self.message
                for i, line in enumerate(dl):
                    if short and i == len(dl) - 1:
                        line = line[: w - 5] + "…"
                    s.put(2, y0 + 1 + i, line[: w - 4], p["accent"] if self.message else p["ink"])
                self.keys(s, 2, fy, p, [("↑↓", "choose"), ("enter", "switch"), ("q", "quit")])
            return s.render()

        # detail
        x0, pw = side, w - side
        text_w = max(24, min(58, pw - 8))
        lines = textwrap.wrap(desc, text_w)
        facts = self.facts(e)
        below = 2 + 1 + len(lines) + 1 + sum(len(textwrap.wrap(f[1], text_w - 2)) for f in facts)
        n = max(12, min(34, pw - 8, 2 * (h - 6 - below)))
        n -= n % 2
        art = symbol_rows(self.id, n)
        block = len(art) + 1 + below
        y = max(3, 3 + (h - 5 - block) // 2)
        ax = x0 + (pw - n) // 2
        for r, row in enumerate(art):
            s.put(ax, y + r, row, p["art"])
        y += len(art) + 1
        tx = x0 + (pw - text_w) // 2
        s.put(tx, y, e["name"], p["accent"], bold=True)
        s.put(tx, y + 1, f"{kind} · {e['tag']}", p["dim"])
        y += 3
        for l in lines:
            s.put(tx, y, l, p["ink"])
            y += 1
        y += 1
        for mark, text, strong in facts:
            s.put(tx, y, mark, p["accent"])
            for part in textwrap.wrap(text, text_w - 2):
                s.put(tx + 2, y, part, p["ink"] if strong else p["dim"])
                y += 1

        # footer: the message or the legend, and the keys next to what they do
        fy = h - 2
        if self.confirm:
            cur = self.entries.get(self.current, {}).get("name", "the current firmware")
            s.put(x0 + 3, fy - 1, f"Switch to {e['name']}? {cur} is saved first. About 20 seconds.", p["ink"], bold=True)
            self.keys(s, x0 + 3, fy, p, [("enter", "switch"), ("esc", "cancel")])
        else:
            if self.message:
                s.put(x0 + 3, fy - 1, self.message[: pw - 6], p["accent"])
            self.keys(s, x0 + 3, fy, p, [("↑↓", "choose"), ("enter", "switch"), ("r", "refresh"), ("q", "quit")])
        s.put(2, fy, "● now  ◦ saved  ! chip"[: side - 3], p["dim"])
        return s.render()

    def keys(self, s, x, y, p, pairs):
        for key, label in pairs:
            s.put(x, y, f" {key} ", p["ink"], p["chip"], bold=True)
            x += len(key) + 3
            s.put(x, y, label, p["dim"])
            x += len(label) + 3

    def facts(self, e):
        out = []
        snap = self.core.latest_snapshot(e["id"])
        if e["id"] == self.current:
            out.append(("●", "On the FM-1 now", True))
        elif snap:
            when = snap.stem.replace("fm1-", "")
            out.append(("◦", f"Your data comes back (saved {when[:4]}-{when[4:6]}-{when[6:8]} {when[9:11]}:{when[11:13]})", True))
        else:
            out.append(("·", "First install: it starts with its own factory data", False))
        if e["new_chip"] is False:
            out.append(("!", "No stated support for the new flash chip", True))
        elif e["new_chip"] is None:
            out.append(("·", "Older base: check that a saved preset stays after power-off", False))
        return out

    # -- actions

    def enter(self):
        e = self.entries[self.id]
        if self.confirm:
            self.confirm = False
            return "switch"
        if self.id == self.current:
            self.message = f"{e['name']} is on the FM-1 now."
        elif e["new_chip"] is False:
            self.message = f"Not from here: settings can be lost. Use: sudo fm1 switch {self.id} --force"
        else:
            self.confirm = True
        return None


def read_key(fd, timeout):
    if not select.select([fd], [], [], timeout)[0]:
        return None
    data = os.read(fd, 32)
    table = {b"\x1b[A": "up", b"\x1b[B": "down", b"\x1bOA": "up", b"\x1bOB": "down", b"k": "up", b"j": "down",
             b"\x1b[5~": "pgup", b"\x1b[6~": "pgdn", b"\x1b[H": "home", b"\x1b[F": "end", b"g": "home", b"G": "end",
             b"\r": "enter", b"\n": "enter", b"\x1b": "esc", b"q": "quit", b"\x03": "quit", b"r": "refresh"}
    return table.get(data, "other")


def is_dark():
    forced = os.environ.get("FM1_THEME", "").lower()
    if forced in ("dark", "light"):
        return forced == "dark"
    try:
        r = subprocess.run(["defaults", "read", "-g", "AppleInterfaceStyle"], capture_output=True, text=True, timeout=2)
        return "Dark" in r.stdout
    except Exception:
        return True


def main(core):
    if not (sys.stdin.isatty() and sys.stdout.isatty()):
        core.cmd_list()
        return
    app = App(core, is_dark())
    fd = sys.stdin.fileno()
    saved = termios.tcgetattr(fd)
    signal.signal(signal.SIGWINCH, lambda *_: setattr(app, "dirty", True))

    def enter_screen():
        tty.setcbreak(fd)
        sys.stdout.write("\x1b[?1049h\x1b[?25l")

    def leave_screen():
        sys.stdout.write("\x1b[0m\x1b[?25h\x1b[?1049l")
        sys.stdout.flush()
        termios.tcsetattr(fd, termios.TCSADRAIN, saved)

    enter_screen()
    try:
        while True:
            if app.dirty:
                size = os.get_terminal_size()
                if size != getattr(app, "size", None):      # a new size: clear, or old text stays outside the frame
                    sys.stdout.write("\x1b[2J")
                    app.size = size
                sys.stdout.write(app.draw(size.columns, size.lines))
                sys.stdout.flush()
                app.dirty = False
            key = read_key(fd, 0.25)
            if key is None:
                continue
            app.dirty = True
            if key == "quit" or (key == "esc" and not app.confirm):
                break
            elif key == "esc":
                app.confirm = False
            elif key == "up": app.move(-1)
            elif key == "down": app.move(1)
            elif key == "pgup": app.move(-8)
            elif key == "pgdn": app.move(8)
            elif key == "home": app.move(-999)
            elif key == "end": app.move(999)
            elif key == "refresh":
                app.reload()
                app.device = "…"
                threading.Thread(target=app.probe, daemon=True).start()
            elif key == "enter" and app.enter() == "switch":
                leave_screen()
                target = app.id
                print(f"\nfm1: switch to {app.entries[target]['name']}. macOS asks for your password, because only root can talk to the unit in download mode.\n")
                code = subprocess.call(["sudo", sys.executable, str(core.SELF), "switch", target, "-y"])
                input("\nPress Enter to go back to the list. " if code == 0 else "\nThe switch did not finish (see above). Press Enter to go back. ")
                app.reload()
                app.message = f"{app.entries[target]['name']} is on the FM-1 now." if app.current == target else "The switch did not finish."
                app.device = "…"
                threading.Thread(target=app.probe, daemon=True).start()
                enter_screen()
    finally:
        leave_screen()
