// SPDX-License-Identifier: GPL-3.0-only
// ── palette ─────────────────────────────────────────────────────────────────
// One accent for each firmware re-themes the whole view. The same rules as the Mac picker
// (fm1tui.py): tints of a warm base, and text that passes WCAG AA in the light and the dark theme.

export const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const mix = (a, b, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k));
export const css = (c) => `rgb(${c[0]} ${c[1]} ${c[2]})`;

export function lum(c) {
  const f = (x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = c.map((v) => f(v / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// move a colour toward white or black until text in it passes the target on bg
export function readable(c, bg, toward, target = 4.5) {
  let k = 0;
  while (contrast(mix(c, toward, k), bg) < target && k < 1) k += 0.05;
  return mix(c, toward, Math.min(k, 1));
}

export function palette(accentHex, dark) {
  const a = rgb(accentHex);
  const [base, ink, pole] = dark ? [[17, 16, 15], [236, 232, 224], [255, 255, 255]] : [[248, 244, 236], [33, 30, 27], [0, 0, 0]];
  const bg = mix(base, a, dark ? 0.06 : 0.08);
  const side = mix(base, a, dark ? 0.12 : 0.16);
  const sel = mix(base, a, dark ? 0.34 : 0.38);
  const chip = mix(base, a, dark ? 0.24 : 0.26);
  // a filled button: the accent as the fill, moved away from its ink until the label passes AA
  const dark0 = [17, 16, 15], white = [255, 255, 255];
  const buttonInk = contrast(dark0, a) >= contrast(white, a) ? dark0 : white;
  const button = readable(a, buttonInk, buttonInk === dark0 ? white : [0, 0, 0]);
  return {
    bg, side, sel, ink, chip, button, buttonInk,
    selInk: readable(ink, sel, pole),
    dim: readable(mix(ink, bg, 0.45), side, pole),
    faint: mix(ink, bg, 0.72),
    accent: readable(a, side, pole),
    art: readable(a, bg, pole, 3.0),
  };
}
