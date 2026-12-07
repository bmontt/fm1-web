// SPDX-License-Identifier: GPL-3.0-only
// ── sim ─────────────────────────────────────────────────────────────────────
// A simulated FM-1 behind the Web MIDI interface that the updater uses (inputs, outputs, send,
// onmidimessage). It follows the update protocol as js/vendor/fm1ota.js speaks it: the identity
// handshakes, step 1 (the running firmware reads parts of the package), the update loader, and
// step 2 (the loader reads the whole image). It also has a flash (1 MiB) and the helper of
// M-Flasher (js/vendor/mflasher: info, read, check, write a flash image, restart), which the page
// uses for snapshots. It is for the demo mode and the tests; it writes nothing and proves nothing
// about a real unit.
//
// One shortcut: a real unit learns the image size from the package. The simulation gets it from
// expect(), which the page calls with each package before it installs.

import { pack7, unpack7 } from "./vendor/fm1ota.js";
import { crc32, parsePackage, packageFlash } from "./vendor/mflasher/formats.js";

const FLASH_SIZE = 0x100000, BOOT_AREA = 0x4000, IMAGE_OFFSET = 0x400;

const HS_QUERY = "f0,0,32,45,0,0,0,40,7f,f7";
const HS_FULL = "f0,0,32,45,8,0,0,40,0,7e,1,f7";
const UPGRADE = "f0,22,24,35,7f,f7";
const RESTART = "f0,22,24,35,7e,f7";
const key = (bytes) => Array.from(bytes, (b) => b.toString(16)).join(",");

// one frame of the service protocol: 00 59, the command, the body length (3 bytes), the body, a checksum
function frame(command, body) {
  const n = body.length;
  const b = [0, 0x59, command, n & 0xFF, (n >> 8) & 0xFF, (n >> 16) & 0xFF, ...body];
  let s = 0;
  for (let i = 6; i < b.length; i++) s += b[i];
  b.push(~s & 0xFF);
  return [0xF0, ...pack7(b), 0xF7];
}

function parseFrame(pkt) {
  if (pkt[0] !== 0xF0 || pkt[pkt.length - 1] !== 0xF7) return null;
  const u = unpack7(pkt.slice(1, -1));
  if (u.length < 7 || u[0] !== 0 || u[1] !== 0x59) return null;
  const n = u[3] | (u[4] << 8) | (u[5] << 16);
  if (u.length !== n + 7) return null;
  return { command: u[2], body: u.slice(6, 6 + n) };
}

function identityPacket(text) {
  const body = new Array(27).fill(0);
  for (let i = 0; i < text.length && i < 26; i++) body[i] = text.charCodeAt(i);
  return frame(0x11, body);
}

const meta = (addr, len) => [addr & 0xFF, (addr >>> 8) & 0xFF, (addr >>> 16) & 0xFF, (addr >>> 24) & 0xFF, len & 0xFF, (len >> 8) & 0xFF, (len >> 16) & 0xFF];
const requestPacket = (addr, len, fl = 0) => frame(0x30, [fl, ...meta(addr, len)]);
const u32 = (b, at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

function parseResponse(pkt) {
  const u = unpack7(pkt.slice(1, -1));
  if (u.length < 15 || u[0] !== 0 || u[1] !== 0x59 || u[2] !== 0x30) return null;
  const len = u[11] | (u[12] << 8);
  return { addr: (u[7] | (u[8] << 8) | (u[9] << 16) | (u[10] << 24)) >>> 0, len, data: u.slice(14, 14 + len) };
}

class Port {
  constructor(type, dev) { this.type = type; this.name = "FM-1"; this.id = `sim-${type}`; this.state = "connected"; this.dev = dev; this.onmidimessage = null; }
  async open() { return this; }
  send(bytes) {
    if (this.state !== "connected") throw new Error("InvalidStateError");
    const copy = Array.from(bytes);
    if (this.dev.mode === "stage") queueMicrotask(() => this.dev.receive(copy));    // 2048 reads: no timer clamp
    else setTimeout(() => this.dev.receive(copy), 0);
  }
}

export class SimAccess {
  // product: the identity of the firmware "on" the unit; full: it answers the long handshake (Felucca family)
  // delay: ms before each read request; stride: read every n-th block only (tests); fault: "lost" | "model" | null
  // helper: "ok" | "refuse" (the firmware takes no helper) | "plain" | "listed" (it takes only that package)
  // jedec: the flash chip; readDelay: ms for each 16th read of the helper (the demo shows the progress)
  constructor({ product = "FM-1_015", full = false, delay = 1, stride = 1, fault = null, rebootMs = 1200,
    helper = "ok", jedec = 0xB36014, unitId = "55aa0102030405f6", readDelay = 0 } = {}) {
    Object.assign(this, { product, full, delay, stride, fault, rebootMs, helper, jedec, unitId, readDelay });
    this.sysexEnabled = true;
    this.simulated = true;
    this.mode = "app";                  // app | reboot | ota | stage
    this.flash = new Uint8Array(FLASH_SIZE).fill(0xFF);
    this.reads = 0;
    this.helperNext = null;             // the helper package set by expectHelper()
    this.next = null;                   // the package set by expect()
    this.job = null;
    this.log = [];                      // what the simulated unit did, for the tests
    this.input = new Port("input", this);
    this.output = new Port("output", this);
    this.inputs = new Map([[this.input.id, this.input]]);
    this.outputs = new Map([[this.output.id, this.output]]);
  }

  // the package the next update brings: its logical image, its identity, and if its firmware answers the long handshake
  expect(image, product, full = true, fwsc = null) { this.next = { image, product, full, fwsc }; this.helperNext = null; }

  // the helper package that the next update brings (js/snap.js calls this), and which of the two it is
  expectHelper(image, kind) { this.helperNext = { image, kind }; this.next = null; }

  // put the firmware of a package in the flash, as a factory would: the demo and the tests start from this
  loadPackage(fwsc) {
    const flash = packageFlash(parsePackage(fwsc));
    this.flash.fill(0xFF);
    this.flash.set(flash.subarray(0, Math.min(flash.length, 0xFF000)));
  }

  // the user connects the cable again after a "lost" fault
  // mode "app": the user also set the unit to off and on, and the firmware runs again
  replug(mode = null) { this.input.state = this.output.state = "connected"; this.fault = null; this.job = null; if (mode) this.mode = mode; }

  emit(bytes) {
    if (this.input.state !== "connected") return;
    const h = this.input.onmidimessage;
    if (h) h({ data: Uint8Array.from(bytes) });
  }

  short() {                             // the answer to the plain handshake: the name, '_' and three digits
    const m = /^([^_]+)_(\d+)$/.exec(this.product);
    return m ? `${m[1]}_${m[2].slice(0, 3)}` : this.product;
  }

  receive(bytes) {
    if (this.mode === "reboot") return;
    const k = key(bytes);
    if (k === HS_QUERY) return this.emit(identityPacket(this.mode === "ota" ? "OTA-FM-1_100" : this.mode === "stage" ? "ota-" + this.short() : this.short()));
    if (k === HS_FULL) { if (this.mode === "app" && this.full) this.emit(identityPacket(this.product)); return; }
    if (k === UPGRADE) return this.mode === "stage" ? this.startWrite() : this.start();
    if (this.mode === "stage") {
      if (k === RESTART) { this.log.push("helper left"); return this.reboot("app"); }
      const f = parseFrame(bytes);
      if (f && f.command !== 0x30) return this.helper_(f);
    }
    const r = parseResponse(bytes);
    if (r && this.job) this.job.answer(r);
  }

  reboot(to, then) {
    this.mode = "reboot";
    setTimeout(() => { this.mode = to; if (then) then(); }, this.rebootMs);
  }

  // the helper's own commands: 0x12 what answers, 0x23 read flash, 0x24 the CRC-32 of a range
  helper_(f) {
    if (f.command === 0x12) {
      const b = new Array(28).fill(0);
      "MBOOT".split("").forEach((c, i) => { b[i] = c.charCodeAt(0); });
      b[5] = 1; b[6] = 2;                                   // protocol 1, kind 2 = the helper ("stage")
      b[8] = 0x0F; b[9] = 0x98;                             // the chip key 0x980F
      [FLASH_SIZE, this.jedec].forEach((v, n) => { for (let i = 0; i < 4; i++) b[10 + 4 * n + i] = (v >>> (8 * i)) & 0xFF; });
      for (let i = 0; i < 8; i++) b[18 + i] = parseInt(this.unitId.slice(2 * i, 2 * i + 2), 16);
      return this.emit(frame(0x12, [...b, ..."sim-1".split("").map((c) => c.charCodeAt(0)), 0]));
    }
    if ((f.command === 0x23 || f.command === 0x24) && f.body.length === 8) {
      const addr = u32(f.body, 1), len = f.body[5] | (f.body[6] << 8) | (f.body[7] << 16);
      if (addr + len > FLASH_SIZE) return;
      const part = this.flash.subarray(addr, addr + len);
      if (f.command === 0x24) {
        const c = crc32(part);
        return this.emit(frame(0x24, [...f.body, c & 0xFF, (c >>> 8) & 0xFF, (c >>> 16) & 0xFF, (c >>> 24) & 0xFF]));
      }
      if (this.fault === "lostread" && addr >= FLASH_SIZE / 2) {
        this.log.push("cable lost");
        this.input.state = this.output.state = "disconnected";
        return;
      }
      const reply = () => this.emit(frame(0x23, [...f.body, ...part]));
      if (this.readDelay && ++this.reads % 16 === 0) setTimeout(reply, this.readDelay); else reply();
    }
  }

  // the helper writes a flash image: it reads the whole image, then keeps what is above the boot area
  startWrite() {
    if (!this.next) { this.log.push("write without an image"); return; }
    const { image, product, full } = this.next;
    const reads = [];                   // two passes, as the real helper: it checks the whole image, then it writes
    for (let pass = 0; pass < 2; pass++) for (let a = 0; a < image.length; a += 512 * this.stride) reads.push([a, Math.min(512, image.length - a)]);
    reads.push([0xF0000000, 0]);
    let i = 0;
    const ask = () => setTimeout(() => this.emit(requestPacket(reads[i][0], reads[i][1])), this.delay);
    this.job = {
      answer: (r) => {
        const [addr, len] = reads[i];
        if (r.addr !== addr) return;
        if (addr < 0xE0000000) for (let j = 0; j < len; j++) if (r.data[j] !== image[addr + j]) { this.log.push(`bad data at ${addr}`); this.job = null; return; }
        i++;
        if (this.fault === "lostwrite" && i === Math.floor(reads.length * 3 / 4)) {
          this.log.push("cable lost"); this.job = null;
          this.input.state = this.output.state = "disconnected";
          return;
        }
        if (i < reads.length) return ask();
        this.job = null;
        this.flash.set(image.subarray(IMAGE_OFFSET + BOOT_AREA), BOOT_AREA);
        this.log.push(`helper wrote ${image.length - IMAGE_OFFSET - BOOT_AREA} bytes`);
        this.reboot("app", () => { this.product = product; this.full = full; });
      },
    };
    ask();
  }

  start() {
    const helper = this.mode === "app" && !this.next && this.helperNext;
    if (helper && (this.helper === "refuse" || (this.helper !== "ok" && this.helper !== helper.kind))) {
      this.log.push(`helper refused (${helper.kind})`); this.helperNext = null;      // the firmware asks for nothing, and keeps running
      return;
    }
    if (!this.next && !helper) { this.log.push("upgrade without a package"); return; }
    const { image } = helper || this.next;
    const reads = [];
    if (this.mode === "app") {
      // step 1: the running firmware reads the head and a few parts, then asks to go on
      reads.push([0, 512]);
      for (let i = 1; i <= 8; i++) reads.push([Math.min(image.length - 512, Math.floor(image.length * i / 9) & ~0x1FF), 512]);
      reads.push([0xE0000000, 0]);
    } else {
      for (let a = 0; a < image.length; a += 512 * this.stride) reads.push([a, Math.min(512, image.length - a)]);
      reads.push([0xF0000000, 0]);
    }
    const stage = this.mode;
    let i = 0, written = 0;
    const ask = () => setTimeout(() => this.emit(requestPacket(reads[i][0], reads[i][1])), this.delay);
    this.job = {
      answer: (r) => {
        const [addr, len] = reads[i];
        if (r.addr !== addr) return;
        if (addr < 0xE0000000) {
          for (let j = 0; j < len; j++) if (r.data[j] !== image[addr + j]) { this.log.push(`bad data at ${addr}`); this.job = null; return; }
          written += len;
        }
        i++;
        if (stage === "ota" && this.fault === "lost" && i === Math.floor(reads.length / 2)) {
          this.log.push("cable lost"); this.job = null;
          this.input.state = this.output.state = "disconnected";
          return;
        }
        if (i < reads.length) return ask();
        this.job = null;
        if (helper) {                   // the firmware stored the helper: it runs from RAM after the restart
          this.log.push(`helper started (${helper.kind})`); this.helperNext = null;
          return this.reboot("stage");
        }
        this.log.push(`${stage} done, ${written} bytes`);
        const next = this.next;
        if (stage === "app") return this.reboot("ota");
        if (next.fwsc) this.loadPackage(next.fwsc);          // the loader wrote the firmware of the package
        this.reboot("app", () => { this.product = next.product; this.full = next.full; });
      },
    };
    ask();
  }
}
