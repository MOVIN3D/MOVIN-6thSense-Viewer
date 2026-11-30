// Writers used by the export: a destination abstraction, zstd frames, and a lossless MP4 copy.
import { ByteSource } from '../io';
import { VideoIndex, keyframeBefore } from '../media/mp4';

export interface FileSink {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}
export interface DirSink {
  file(name: string): Promise<FileSink>;
  dir(name: string): Promise<DirSink>;
}

/** In-memory destination, for tests. */
export class MemoryDir implements DirSink {
  files = new Map<string, Uint8Array>();
  dirs = new Map<string, MemoryDir>();
  async file(name: string): Promise<FileSink> {
    const parts: Uint8Array[] = [];
    return {
      write: async (d) => { parts.push(d.slice()); },
      close: async () => { const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } this.files.set(name, out); },
    };
  }
  async dir(name: string) { if (!this.dirs.has(name)) this.dirs.set(name, new MemoryDir()); return this.dirs.get(name)!; }
}

/**
 * One zstd frame holding `data` in raw (uncompressed) blocks: single segment, 4-byte content size, no
 * checksum. Any zstd decoder reads it. The export writes records this way so that it needs no compressor;
 * the price is file size, not validity.
 */
export function zstdRawFrame(data: Uint8Array): Uint8Array {
  const BLOCK = 128 * 1024;
  const nBlocks = Math.max(1, Math.ceil(data.length / BLOCK));
  const out = new Uint8Array(4 + 1 + 4 + nBlocks * 3 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0xfd2fb528, true); // magic
  out[4] = 0xa0; // Frame_Content_Size flag 2 (4 bytes) | Single_Segment
  dv.setUint32(5, data.length, true);
  let o = 9;
  for (let b = 0; b < nBlocks; b++) {
    const chunk = data.subarray(b * BLOCK, Math.min(data.length, (b + 1) * BLOCK));
    const header = (b === nBlocks - 1 ? 1 : 0) | (chunk.length << 3); // Last_Block | Raw_Block (type 0) | size
    out[o] = header & 0xff; out[o + 1] = (header >> 8) & 0xff; out[o + 2] = (header >> 16) & 0xff;
    out.set(chunk, o + 3);
    o += 3 + chunk.length;
  }
  return out;
}

// ---- MP4 ----

const enc = new TextEncoder();
function box(type: string, ...parts: Uint8Array[]): Uint8Array {
  const size = 8 + parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size, false);
  out.set(enc.encode(type), 4);
  let o = 8;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function u32s(...v: number[]): Uint8Array { const o = new Uint8Array(v.length * 4); const d = new DataView(o.buffer); v.forEach((x, i) => d.setUint32(i * 4, x >>> 0, false)); return o; }
function u16s(...v: number[]): Uint8Array { const o = new Uint8Array(v.length * 2); const d = new DataView(o.buffer); v.forEach((x, i) => d.setUint16(i * 2, x, false)); return o; }
const MATRIX = u32s(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/**
 * Copy samples [first, last] of one video track into a new plain MP4 without touching the bitstream.
 * `first` must be a keyframe. The sample entry (codec configuration, colour tags) is copied verbatim.
 */
export async function copyMp4Range(src: ByteSource, idx: VideoIndex, first: number, last: number, out: FileSink): Promise<void> {
  if (idx.reordered) throw new Error('Cannot cut a video with B-frames without re-encoding.');
  if (!idx.key[first]) throw new Error('The first copied sample must be a keyframe.');
  const n = last - first + 1;
  let dataBytes = 0;
  for (let i = first; i <= last; i++) dataBytes += idx.size[i];
  const ftyp = box('ftyp', enc.encode('isom'), u32s(0x200), enc.encode('isomiso6mp41'));
  // mdat with a 64-bit size, so that long takes fit
  const mdatHead = new Uint8Array(16);
  const mh = new DataView(mdatHead.buffer);
  mh.setUint32(0, 1, false); mdatHead.set(enc.encode('mdat'), 4); mh.setBigUint64(8, BigInt(dataBytes + 16), false);
  await out.write(ftyp);
  await out.write(mdatHead);
  // samples usually lie back to back in the source: read them in large contiguous runs
  let i = first;
  while (i <= last) {
    let j = i, bytes = idx.size[i];
    while (j < last && idx.offset[j] + idx.size[j] === idx.offset[j + 1] && bytes + idx.size[j + 1] <= 8 << 20) { j++; bytes += idx.size[j]; }
    await out.write(await src.read(idx.offset[i], bytes));
    i = j + 1;
  }
  const ts = idx.timescale;
  const tick = (k: number) => Math.round(idx.dts[k] * ts);
  const deltas: number[] = [];
  for (let k = first; k < last; k++) deltas.push(Math.max(1, tick(k + 1) - tick(k)));
  deltas.push(deltas.length ? deltas[deltas.length - 1] : Math.round(ts / 30));
  const duration = deltas.reduce((s, d) => s + d, 0);
  const runs: number[] = []; // stts: (count, delta) runs
  for (let k = 0; k < n; k++) { if (runs.length && runs[runs.length - 1] === deltas[k]) runs[runs.length - 2]++; else runs.push(1, deltas[k]); }
  const sync: number[] = [];
  for (let k = first; k <= last; k++) if (idx.key[k]) sync.push(k - first + 1);
  const sizes = new Uint8Array(n * 4);
  const sd = new DataView(sizes.buffer);
  for (let k = 0; k < n; k++) sd.setUint32(k * 4, idx.size[first + k], false);
  const co64 = new Uint8Array(8);
  new DataView(co64.buffer).setBigUint64(0, BigInt(ftyp.length + 16), false);
  const stbl = box('stbl',
    idx.stsd,
    box('stts', u32s(0, runs.length / 2, ...runs)),
    box('stss', u32s(0, sync.length, ...sync)),
    box('stsc', u32s(0, 1, 1, n, 1)),
    box('stsz', u32s(0, 0, n), sizes),
    box('co64', u32s(0, 1), co64));
  const minf = box('minf', box('vmhd', u32s(1), u16s(0, 0, 0, 0)), box('dinf', box('dref', u32s(0, 1), box('url ', u32s(1)))), stbl);
  const mdia = box('mdia',
    box('mdhd', u32s(0, 0, 0, ts, duration), u16s(0x55c4, 0)),
    box('hdlr', u32s(0, 0), enc.encode('vide'), u32s(0, 0, 0), enc.encode('VideoHandler\0')),
    minf);
  const tkhd = box('tkhd', u32s(3, 0, 0, 1, 0, duration, 0, 0), u16s(0, 0, 0, 0), MATRIX, u32s(idx.width << 16, idx.height << 16));
  const mvhd = box('mvhd', u32s(0, 0, 0, ts, duration, 0x10000), u16s(0x100, 0), u32s(0, 0), MATRIX, u32s(0, 0, 0, 0, 0, 0, 2));
  await out.write(box('moov', mvhd, box('trak', tkhd, mdia)));
  await out.close();
}

export { keyframeBefore };
