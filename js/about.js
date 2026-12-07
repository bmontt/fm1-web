// SPDX-License-Identifier: GPL-3.0-only
// The table on about.html, from the same catalog as the picker.
const cell = (...kids) => { const td = document.createElement("td"); td.append(...kids); return td; };
const link = (href, text) => Object.assign(document.createElement("a"), { href, textContent: text, target: "_blank", rel: "noopener" });
const HOW = { hosted: "hosted here", file: "your file", installer: "its installer" };

const catalog = await fetch("data/catalog.json").then((r) => r.json());
const table = document.getElementById("firmwares").tBodies[0];
for (const i of catalog.items) {
  const tr = document.createElement("tr");
  tr.append(cell(i.name), cell(i.tag || ""), cell(i.license || "not stated"),
    cell(i.source ? link(i.source, i.repo) : link(i.home, new URL(i.home).hostname.replace(/^www\./, ""))), cell(HOW[i.how]));
  table.append(tr);
}
