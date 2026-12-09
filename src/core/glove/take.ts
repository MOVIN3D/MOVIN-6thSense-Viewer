// 6thSense glove streams of an EGO take: glove_<name>.bin beside the video files, each a run of 1006-byte
// packets (484 pressure cells and one IMU sample), with a table that gives the packets a host time:
//   glove_<name>.timing.csv   frame_index,device_us,sequence,hand_byte,host_recv_unix_ns   one row per packet
//   glove_<name>.anchors.csv  frame_index,device_us,host_us                                a few rows; the rest
//                                                                                          is interpolated
// The host time is the clock frame_map.csv uses for the video frames, so a packet lands on the EGO take's own
// time axis. This is the time the data arrived at the host, not the time it was measured.
//
// Packet, big endian: 0 header aa 55 ea 03 · 4 message type · 5 device time (u64, µs) · 13 sequence (u32) ·
// 17 IMU (9 x i16: accel, gyro, mag) · 35 hand (0 left, 1 right) · 36 pressure (484 x u16, at most 4095) ·
// 1004 CRC-16/CCITT-FALSE of bytes 2..1003.
//
// Only the time and place of each packet are kept in memory; the pressure of the packet on screen is read
// from the file when it is asked for.
import { ByteSource, FolderFiles, fileSource } from '../io';

export const PACKET_BYTES = 1006;
export const TAXELS = 484;
export type Hand = 'left' | 'right';
export const HANDS: Hand[] = ['left', 'right'];
/** packets at the start of a stream whose median is taken as the unloaded glove */
const BASELINE_PACKETS = 24;

const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    t[i] = c;
  }
  return t;
})();
export function crc16(bytes: Uint8Array, from: number, to: number): number {
  let c = 0xffff;
  for (let i = from; i < to; i++) c = ((c << 8) & 0xffff) ^ CRC_TABLE[(c >> 8) ^ bytes[i]];
  return c;
}

/** Hand (0 or 1) of the packet at `at`, or -1 when it is not a whole, undamaged packet. */
export function checkPacket(b: Uint8Array, at: number): number {
  if (at + PACKET_BYTES > b.length) return -1;
  if (b[at] !== 0xaa || b[at + 1] !== 0x55 || b[at + 2] !== 0xea || b[at + 3] !== 0x03) return -1;
  const type = b[at + 4], hand = b[at + 35];
  if (!(type === 0x03 || (type >= 0x10 && type < 0x20)) || hand > 1) return -1;
  if (crc16(b, at + 2, at + 1004) !== ((b[at + 1004] << 8) | b[at + 1005])) return -1;
  for (let i = 0, p = at + 36; i < TAXELS; i++, p += 2) if (((b[p] << 8) | b[p + 1]) > 4095) return -1;
  return hand;
}
function pressureOf(b: Uint8Array, at: number): Uint16Array {
  const out = new Uint16Array(TAXELS);
  for (let i = 0, p = at + 36; i < TAXELS; i++, p += 2) out[i] = (b[p] << 8) | b[p + 1];
  return out;
}
const u32 = (b: Uint8Array, p: number) => b[p] * 0x1000000 + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3];

export interface GloveStream {
  hand: Hand;
  count: number;
  /** time of each packet on the EGO take's axis, seconds; never decreasing */
  time: Float64Array;
  /** which file a packet is in, and which packet of that file */
  file: Uint8Array;
  packet: Int32Array;
  sequence: Float64Array;
  /** packets per second over the stream */
  hz: number;
  /** pressure of the unloaded glove, per cell */
  baseline: Int32Array;
}
export interface GloveSample {
  /** raw counts, 0..4095 */
  raw: Uint16Array;
  /** counts above the unloaded glove */
  pressure: Int32Array;
  peak: number;
  time: number;
  sequence: number;
}

interface Part { hand: Hand; file: number; time: number[]; packet: number[]; sequence: number[]; first: Uint16Array[] }

export class GloveTake {
  hands: Partial<Record<Hand, GloveStream>> = {};
  warnings: string[] = [];
  private sources: ByteSource[] = [];
  private last: Partial<Record<Hand, { i: number; sample: GloveSample }>> = {};

  static has(files: FolderFiles): boolean { return GloveTake.binaries(files).length > 0; }
  /** Names of every file that belongs to the glove streams (for export). */
  static fileNames(files: FolderFiles): string[] {
    return [...files.keys()].filter((n) => /^glove_.*\.(bin|timing\.csv|anchors\.csv)$/i.test(n)).sort();
  }
  private static binaries(files: FolderFiles): string[] {
    return [...files.keys()].filter((n) => /^glove_.*\.bin$/i.test(n) && !/\.wire\.bin$/i.test(n) && files.get(n)!.size > 0).sort();
  }

  /**
   * @param epochUs host time (epoch µs) of the EGO take's time zero
   */
  async open(files: FolderFiles, epochUs: number, onProgress?: (f: number) => void) {
    const names = GloveTake.binaries(files);
    const total = names.reduce((s, n) => s + files.get(n)!.size, 0);
    let done = 0;
    const parts: Part[] = [];
    for (const name of names) {
      const stem = name.replace(/\.bin$/i, '');
      try {
        const found = await this.readStream(fileSource(files.get(name)!), stem, files.get(`${stem}.timing.csv`), files.get(`${stem}.anchors.csv`), epochUs,
          (bytes) => onProgress?.((done + bytes) / total));
        parts.push(...found);
      } catch (e) { this.warnings.push(`${name}: ${(e as Error).message}`); }
      done += files.get(name)!.size;
    }
    for (const hand of HANDS) {
      const mine = parts.filter((p) => p.hand === hand && p.time.length).sort((a, b) => a.time[0] - b.time[0]);
      const kept: Part[] = [];
      for (const p of mine) {
        if (kept.length && p.time[0] <= kept[kept.length - 1].time.at(-1)!) { this.warnings.push(`${this.sources[p.file].name}: overlaps another ${hand} glove stream and is not shown.`); continue; }
        kept.push(p);
      }
      if (!kept.length) continue;
      const time = Float64Array.from(kept.flatMap((p) => p.time));
      const count = time.length;
      let spans = 0, steps = 0;
      for (const p of kept) { spans += p.time.at(-1)! - p.time[0]; steps += p.time.length - 1; }
      const first = kept[0].first, baseline = new Int32Array(TAXELS), column = new Array<number>(first.length);
      for (let i = 0; i < TAXELS; i++) {
        for (let k = 0; k < first.length; k++) column[k] = first[k][i];
        column.sort((a, b) => a - b);
        const m = first.length >> 1;
        baseline[i] = first.length % 2 ? column[m] : Math.floor((column[m - 1] + column[m]) / 2);
      }
      this.hands[hand] = {
        hand, count, time, baseline, hz: spans > 0 ? steps / spans : 0,
        file: Uint8Array.from(kept.flatMap((p) => p.time.map(() => p.file))),
        packet: Int32Array.from(kept.flatMap((p) => p.packet)),
        sequence: Float64Array.from(kept.flatMap((p) => p.sequence)),
      };
    }
  }

  private async readStream(src: ByteSource, stem: string, timing: File | undefined, anchorsFile: File | undefined, epochUs: number, onBytes: (n: number) => void): Promise<Part[]> {
    if (!timing && !anchorsFile) throw new Error(`neither ${stem}.timing.csv nor ${stem}.anchors.csv is there, so the packets have no time.`);
    const fileNo = this.sources.push(src) - 1;
    const expected = /^glove_(left|right)$/i.exec(stem)?.[1].toLowerCase();
    const count = Math.floor(src.size / PACKET_BYTES);

    // host time per packet index, from the per-packet table when there is one
    let recvUs: Float64Array | null = null;
    if (timing) {
      const { rows, col } = csv(await timing.text(), ['frame_index', 'device_us', 'host_recv_unix_ns']);
      recvUs = new Float64Array(count).fill(NaN);
      for (let r = 0; r < rows.length; r++) {
        const index = Number(rows[r][col.frame_index]);
        if (index !== r) throw new Error(`${stem}.timing.csv: row ${r} is for packet ${rows[r][col.frame_index]}.`);
        if (index < count) recvUs[index] = Number(BigInt(rows[r][col.host_recv_unix_ns]) / 1000n); // ns do not fit a double
      }
    }

    const part: Record<Hand, Part> = { left: { hand: 'left', file: fileNo, time: [], packet: [], sequence: [], first: [] }, right: { hand: 'right', file: fileNo, time: [], packet: [], sequence: [], first: [] } };
    const deviceUs = new Float64Array(count).fill(NaN);
    let invalid = 0;
    const CHUNK = 2048;
    for (let at = 0; at < count; at += CHUNK) {
      const n = Math.min(CHUNK, count - at);
      const b = await src.read(at * PACKET_BYTES, n * PACKET_BYTES);
      for (let k = 0; k < n; k++) {
        const o = k * PACKET_BYTES, h = checkPacket(b, o);
        if (h < 0 || (expected && HANDS[h] !== expected)) { invalid++; continue; }
        const p = part[HANDS[h]], index = at + k;
        deviceUs[index] = u32(b, o + 5) * 4294967296 + u32(b, o + 9);
        p.packet.push(index);
        p.sequence.push(u32(b, o + 13));
        if (p.first.length < BASELINE_PACKETS) p.first.push(pressureOf(b, o));
      }
      onBytes((at + n) * PACKET_BYTES);
    }
    const tail = src.size % PACKET_BYTES;
    if (invalid || tail) this.warnings.push(`${src.name}: ${invalid} damaged packets${tail ? ` and ${tail} bytes at the end` : ''} are left out.`);

    let hostOf: (index: number) => number;
    if (recvUs) {
      const table = recvUs;
      hostOf = (index) => table[index];
    } else {
      const { rows, col } = csv(await anchorsFile!.text(), ['frame_index', 'device_us', 'host_us']);
      const x: number[] = [], y: number[] = [];
      for (const row of rows) {
        const index = Number(row[col.frame_index]), device = Number(row[col.device_us]);
        if (deviceUs[index] !== device) throw new Error(`${stem}.anchors.csv does not belong to this packet file (packet ${index}).`);
        x.push(device); y.push(Number(row[col.host_us]));
      }
      if (x.length < 2) throw new Error(`${stem}.anchors.csv needs at least two rows.`);
      for (let i = 1; i < x.length; i++) {
        const slope = (y[i] - y[i - 1]) / (x[i] - x[i - 1]);
        if (!(x[i] > x[i - 1]) || !(slope > 0.9 && slope < 1.1)) throw new Error(`${stem}.anchors.csv has a jump in one of the clocks; the glove cannot be placed in time.`);
      }
      hostOf = (index) => {
        const d = deviceUs[index];
        let i = 0;
        while (i < x.length - 2 && d >= x[i + 1]) i++;
        return y[i] + (d - x[i]) * (y[i + 1] - y[i]) / (x[i + 1] - x[i]);
      };
    }
    const out: Part[] = [];
    for (const hand of HANDS) {
      const p = part[hand];
      if (!p.packet.length) continue;
      for (const index of p.packet) {
        const us = hostOf(index);
        if (!Number.isFinite(us)) throw new Error(`${stem}.timing.csv has no row for packet ${index}.`);
        p.time.push((us - epochUs) / 1e6);
      }
      for (let i = 1; i < p.time.length; i++)
        if (p.time[i] < p.time[i - 1]) throw new Error(`the ${recvUs ? 'host' : 'glove'} clock runs backwards at packet ${p.packet[i]}; the glove cannot be placed in time.`);
      out.push(p);
    }
    return out;
  }

  /** Latest packet at or before take time t, or -1 when the glove sent nothing around then. */
  indexAt(hand: Hand, t: number): number {
    const s = this.hands[hand];
    if (!s) return -1;
    let lo = 0, hi = s.count;
    while (lo < hi) { const m = (lo + hi) >> 1; if (s.time[m] <= t) lo = m + 1; else hi = m; }
    const i = lo - 1;
    return i >= 0 && t - s.time[i] <= Math.max(0.1, 3 / Math.max(s.hz, 1)) ? i : -1;
  }

  async sample(hand: Hand, t: number): Promise<GloveSample | null> {
    const s = this.hands[hand], i = this.indexAt(hand, t);
    if (!s || i < 0) return null;
    const held = this.last[hand];
    if (held?.i === i) return held.sample;
    const b = await this.sources[s.file[i]].read(s.packet[i] * PACKET_BYTES, PACKET_BYTES);
    const raw = pressureOf(b, 0), pressure = new Int32Array(TAXELS);
    let peak = 0;
    for (let k = 0; k < TAXELS; k++) { pressure[k] = Math.max(0, raw[k] - s.baseline[k]); if (pressure[k] > peak) peak = pressure[k]; }
    const sample = { raw, pressure, peak, time: s.time[i], sequence: s.sequence[i] };
    this.last[hand] = { i, sample };
    return sample;
  }
}

function csv<K extends string>(text: string, need: K[]): { rows: string[][]; col: Record<K, number> } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length);
  const head = (lines[0] ?? '').split(',').map((c) => c.trim());
  const col = {} as Record<K, number>;
  for (const k of need) { col[k] = head.indexOf(k); if (col[k] < 0) throw new Error(`column ${k} is missing (${head.join(', ')}).`); }
  return { rows: lines.slice(1).map((l) => l.split(',')), col };
}
