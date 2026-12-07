#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-only
"""Build data/catalog.json and data/symbols.json for the FM-1 switcher site, and copy the firmware
packages that the site may host into firmware/.

  tools/export_catalog.py            write the data files and copy the packages
  tools/export_catalog.py --check    exit 1 if the data files are not up to date

Sources: the picker of the Mac tool (mac/fm1tui.py: groups, accents, descriptions and the symbol
shapes) and a firmware library (FM1_LIBRARY, a folder with manifest.json: versions, licences,
checksums, and the package of each firmware). A package is hosted only when its project states an open licence; the site links to
the source of each one. Closed or vendor firmware (Baud Girl, M-VAVE stock) is never copied.
"""
import hashlib, json, os, shutil, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# the firmware library is not in this repository: a folder with manifest.json and one folder for each firmware
LIB = Path(os.environ.get("FM1_LIBRARY") or ROOT.parent / "fm1-images" / "library")
sys.path.insert(0, str(ROOT / "mac"))
sys.dont_write_bytecode = True
import fm1tui  # noqa: E402

OPEN = {"GPL-3.0", "GPL-3.0-only", "GPL-3.0-or-later", "MPL-2.0", "MIT", "Apache-2.0"}
GRID = 40          # the symbol bitmap: GRID x GRID cells

# firmware that the site names but does not host: the user gets it from its maker
EXTERNAL = [
    {"id": "baudgirl", "name": "Baud Girl FM-1+VA", "tag": "102", "product": "FM-1_102", "license": "closed source",
     "home": "https://baudgirl.com/work/FM-1+VA/install", "how": "installer",
     "note": "Closed source. Baud Girl's own page installs it."},
    {"id": "stock16", "name": "M-VAVE stock V16", "tag": "V16", "product": "FM-1_016", "license": "M-VAVE",
     "home": "https://www.m-vave.com/download", "how": "file",
     "note": "M-VAVE's firmware. Download FM-1.fwsc from M-VAVE, then give the file to this page."},
    {"id": "stock15", "name": "M-VAVE stock V15", "tag": "V15", "product": "FM-1_015", "license": "M-VAVE",
     "home": "https://www.m-vave.com/download", "how": "file",
     "note": "M-VAVE's older firmware, from before the new flash chip: check that a saved preset stays after power-off."},
]


def product_of(fwsc: bytes) -> str:
    """the package identity ("FM-1_904"): one marker byte after each of the first 20 blocks (as fm1pkg.js)"""
    s = ""
    for i in range(20):
        m = fwsc[i * 0x30 + 0x2F]
        if m != 0x7D:
            s += chr((m - i - 1) & 0xFF)
    return s


def symbol(id_):
    shapes = fm1tui.SYMBOLS.get(id_, lambda: fm1tui.P(fm1tui.ring(.5, .5, .3)))()
    rows = []
    for y in range(GRID):
        row = ""
        for x in range(GRID):
            u, v = (x + .5) / GRID, (y + .5) / GRID
            on = False
            for op, f in shapes:
                if f(u, v):
                    on = op == "+"
            row += "1" if on else "0"
        rows.append(row)
    return rows


def build():
    manifest = {e["id"]: e for e in json.loads((LIB / "manifest.json").read_text()) if e.get("status") == "ok"}
    ext = {e["id"]: e for e in EXTERNAL}
    items, symbols, copies = [], {}, []
    for group, ids in fm1tui.GROUPS:
        for id_ in ids:
            accent, kind, desc = fm1tui.META.get(id_, ("#B9B09F", "firmware", ""))
            it = {"id": id_, "group": group, "accent": accent, "kind": kind, "desc": desc}
            if id_ in manifest:
                m = manifest[id_]
                src = LIB / id_ / m["file"]
                data = src.read_bytes()
                assert hashlib.sha256(data).hexdigest() == m["sha256"], id_
                hosted = m.get("license") in OPEN
                it.update(name=m["name"], tag=m["tag"], license=m.get("license"), repo=m["repo"],
                          source=f"https://github.com/{m['repo']}/tree/{m['tag']}",
                          home=f"https://github.com/{m['repo']}", product=product_of(data), size=len(data),
                          sha256=m["sha256"], new_chip=bool(m.get("new_chip_evidence")),
                          prerelease=bool(m.get("prerelease")), how="hosted" if hosted else "file")
                if hosted:
                    it["file"] = f"firmware/{id_}/{m['file']}"
                    copies.append((src, ROOT / it["file"]))
            elif id_ in ext:
                e = ext[id_]
                it.update(name=e["name"], tag=e["tag"], license=e["license"], home=e["home"], product=e["product"],
                          how=e["how"], note=e["note"], new_chip=True if id_ == "stock16" else None)
            else:
                continue
            items.append(it)
            symbols[id_] = symbol(id_)
    catalog = {"groups": [g for g, _ in fm1tui.GROUPS], "items": items, "grid": GRID}
    return catalog, symbols, copies


def main():
    catalog, symbols, copies = build()
    out = {ROOT / "data" / "catalog.json": json.dumps(catalog, indent=1, ensure_ascii=False) + "\n",
           ROOT / "data" / "symbols.json": json.dumps(symbols, separators=(",", ":")) + "\n"}
    if "--check" in sys.argv:
        stale = [p.name for p, text in out.items() if not p.exists() or p.read_text() != text]
        stale += [str(dst.relative_to(ROOT)) for src, dst in copies if not dst.exists() or dst.read_bytes() != src.read_bytes()]
        if stale:
            sys.exit("not up to date: " + ", ".join(stale))
        print("up to date")
        return
    for p, text in out.items():
        p.write_text(text)
    for src, dst in copies:
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)
    hosted = [i for i in catalog["items"] if i["how"] == "hosted"]
    print(f"{len(catalog['items'])} firmwares, {len(hosted)} hosted ({sum(i['size'] for i in hosted) // 1024} KiB)")
    for i in catalog["items"]:
        print(f"  {i['id']:15s} {i['product']:12s} {i['how']:9s} {str(i.get('license')):14s} new_chip={i['new_chip']}")


if __name__ == "__main__":
    main()
