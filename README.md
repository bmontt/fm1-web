# fm1-web

A firmware switcher for the M-VAVE FM-1: a web page that installs a community firmware over USB MIDI,
and a Mac tool that also saves a snapshot of the unit before each switch.

Not affiliated with M-VAVE. A firmware install changes your device; you do it at your own risk.

![The picker, with SLOOP selected](docs/img/picker.png)

## The page

`index.html` is a picker (a list, one symbol and one colour for each firmware) with a guided flow on
top: connect, identify the unit, choose, get ready, install, check.

- Plain static files: no build step, no dependencies, no server code.
- It needs Web MIDI with SysEx: Chrome or Edge on a computer, from `https://` or `localhost`.
- It reads the identity of the firmware on the unit first, and writes only after the "get ready" list.
- It hosts a firmware only when its project states an open licence, as the unchanged release file.
  It checks size, SHA-256 and identity before an install.
- Before a switch it can save a snapshot of the whole unit (1 MiB) in the browser, and a later switch
  back can put that snapshot on the unit again, with the presets in it. This part uses the web library
  and the helper of M-Flasher (`js/vendor/mflasher/`), which M-Flasher calls experimental. The helper
  only reads before a fresh install; the install itself goes through the normal update route, which
  can continue after a stop. Only "put a snapshot back" writes through the helper.
- A snapshot gets its name from the firmware in it, not from the answer of the user: the page compares
  a CRC-32 of the firmware files in the snapshot with the packages that it has. The 16-bit checksums in
  the file table are not enough (Melodee and CoralFlower share them). A snapshot that matches no package
  is kept without a name and is never put back by a switch.
- `?demo` runs every step on a simulated FM-1 inside the page (`?demo=FM-1_900`, `&fast`,
  `&fault=lost|lostread|lostwrite`, `&helper=refuse`). `?browse` opens the list without the first sheet.

What the page does not do: it does not reach a unit in download mode, it needs a firmware that runs,
and it does not install a bootloader. `tui.html` sends people to the Mac tool for that.

## The Mac tool

`mac/fm1` is the same picker in the Terminal, on top of [M-Flasher](https://github.com/jvitkauskas/m-flasher).
A switch saves the whole flash of the unit, and a switch back restores it. See `tui.html` for the guide.
It names a snapshot from the firmware that it recorded at its last switch (`mac/fm1 current ID` corrects
that record after a switch with the page), and it stops when the unit id is not the id of its first snapshot.

```sh
mac/setup.sh     # builds M-Flasher 0.12.1 from source into ~/Library/Application Support/fm1
mac/fm1          # the picker;  mac/fm1 --help  for the commands
```

## Layout

| Path | What |
|---|---|
| `index.html`, `css/app.css`, `js/app.js` | the page |
| `js/device.js` | connect, identify, fetch and check a package, install, resume |
| `js/palette.js` | the colours of one firmware, with contrast checks (the same rules as the Mac picker) |
| `js/snap.js`, `js/store.js` | snapshots: start the helper, read and check the flash, put a snapshot back; storage in IndexedDB |
| `js/ports.js` | finds a unit whose MIDI port has the name of its firmware (Hortator, Clipper, Matryoshka); the engines ask only names such as "FM-1" and "Felucca" |
| `js/sim.js` | the simulated FM-1 for the demo and the tests (update protocol, flash, helper) |
| `js/vendor/` | the update engine (GPL-3.0) and the M-Flasher web library with its helper (MIT); see `NOTICE` |
| `data/catalog.json`, `data/symbols.json` | the firmware list and the symbols; written by `tools/export_catalog.py` |
| `firmware/` | the hosted release files |
| `tui.html`, `about.html`, `js/about.js` | the Mac tool guide; sources and licences |
| `mac/` | the Mac tool: `fm1`, `fm1tui.py`, `setup.sh` |
| `tests/run.js` | tests without a browser and without a unit |

## Work on it

```sh
python3 -m http.server 8000          # then open http://localhost:8000/?demo
deno run --allow-read tests/run.js   # no test opens a real MIDI port; about 80 seconds
python3 tools/export_catalog.py --check
```

`tools/export_catalog.py` writes the catalog, the symbols and `firmware/` again. It reads the picker
content from `mac/fm1tui.py` and a firmware library from `FM1_LIBRARY` (a folder with `manifest.json`
and one folder for each firmware); the library is not in this repository.

## Host it

Every link is relative, so the site runs from any folder of a static host (GitHub Pages, Vercel, a
plain file server) with no settings.

To show it below a path of a different site, for example `example.com/fm1` from a Next.js app, add two
rewrites to the app that point at the static host:

```ts
// next.config.ts
async rewrites() {
  return [
    { source: "/fm1", destination: "https://STATIC-HOST/index.html" },
    { source: "/fm1/:path*", destination: "https://STATIC-HOST/:path*" },
  ];
}
```

Next.js removes a trailing slash, so the page arrives at `/fm1`, where relative links would point at
the folder above. `index.html` adds a `<base>` element for that case. The preload scanner of the
browser can ask for `/css/app.css` and `/js/app.js` one time before the `<base>` takes effect; those two
requests fail and the correct ones follow.

The tests take about 80 seconds: the update engine waits some seconds in each install, as on a real unit.

## Status

- **Real units so far: one FM-1 (new flash chip), 2026-12-07.** Identify passed on Melodee and on
  Clipper. One switch passed: the helper started on Clipper, the page read and checked the 1 MiB flash,
  named the snapshot from its fingerprint, and installed Felucca 1.8.4. Then "put a snapshot back"
  (the helper write) returned the unit to Clipper. The footer of the page says that one unit ran it.
- The page: every step also passes on the simulated FM-1, in the tests and in a browser, with the
  real packages and M-Flasher's own checks. The simulated helper follows a reading of M-Flasher's code.
  Not tested on a real unit: a refused helper, a lost cable, and a start from the M-VAVE stock firmware
  or from Baud Girl.
- The Mac tool: its switch steps ran on one FM-1 (new flash chip) before the tool moved into this
  repository. The copy here is tested with a simulated M-Flasher.
- Known gap: after a helper write that stopped, the page continues only from its error sheet ("Try the
  write again"). After a reload it does not find a unit that still runs the helper; M-Flasher does.

## Licence

GPL-3.0-only (`LICENSE`), because the update engine is GPL-3.0-only. `NOTICE` lists the parts from
other projects. `about.html` lists each firmware with its licence and its source.
