import { describe, expect, it } from 'vitest';
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { decompress } from 'fzstd';
import * as zlib from 'node:zlib';
import { EgoTake } from '../src/core/ego/take';
import { AlignmentTag, exportEgo, exportTracin } from '../src/core/export/exportPair';
import { MemoryDir, zstdRawFrame } from '../src/core/export/write';
import { ByteSource, memorySource } from '../src/core/io';
import { indexMp4, keyframeBefore } from '../src/core/media/mp4';
import { TracinTake } from '../src/core/tracin/take';

describe('zstd raw frame', () => {
  it('round-trips through two independent decoders, across block boundaries', () => {
    for (const n of [0, 1, 131072, 131073, 400000]) {
      const data = new Uint8Array(n);
      for (let i = 0; i < n; i++) data[i] = (i * 31 + 7) & 255;
      const frame = zstdRawFrame(data);
      expect(Buffer.from(decompress(frame)).equals(Buffer.from(data))).toBe(true);
      expect(Buffer.from((zlib as any).zstdDecompressSync(frame)).equals(Buffer.from(data))).toBe(true);
    }
  });
});

const tDir = process.env.TRACIN_SAMPLE ?? join(__dirname, '..', 'sample-data', 'T1_office_box', 'take_20261201-142750');
const eDir = join(__dirname, '..', 'sample-data', 'ego', 'ego_20260930_181707_1690CC');
const have = existsSync(join(tDir, 'slots.idx')) && existsSync(eDir);

function nodeSource(path: string): ByteSource {
  const size = statSync(path).size;
  return { size, name: path.split(/[\\/]/).pop()!, async read(offset, length) {
    const n = Math.max(0, Math.min(length, size - offset)); const buf = Buffer.alloc(n); const fd = openSync(path, 'r');
    try { readSync(fd, buf, 0, n, offset); } finally { closeSync(fd); }
    return new Uint8Array(buf.buffer, buf.byteOffset, n);
  } };
}
const tag: AlignmentTag = { schema: 'movin.alignment/1', pair: 'p', partner: 'x', offsetSec: 0.004, source: { tracin: 't', ego: 'e', tracinSlots: [0, 0], egoFrames: [0, 0] }, exportedAt: '2026-11-30T00:00:00Z' };

describe.skipIf(!have)('export of real takes, then reading them back', () => {
  it('TRACIN: a cut that starts between keyframes', async () => {
    const src = (n: string) => (existsSync(join(tDir, n)) ? nodeSource(join(tDir, n)) : undefined);
    const take = new TracinTake({ takeJson: src('take.json'), slots: src('slots.idx')!, chunks: src('chunks.idx')!, motion: src('motion.bin.zst'), points: src('points.bin.zst'), overlay: src('overlay.bin.zst') }, 'sample');
    await take.open();
    const vsrc = src('video.mp4')!, vidx = await indexMp4(vsrc);
    const s0 = 617, s1 = 1203; // 617 is not on a keyframe (keyframes every 30 samples)
    const out = new MemoryDir();
    await exportTracin(take, { src: vsrc, index: vidx }, [s0, s1], tag, out);

    const f = (n: string) => memorySource(out.files.get(n)!, n);
    const back = new TracinTake({ takeJson: f('take.json'), slots: f('slots.idx'), chunks: f('chunks.idx'), motion: f('motion.bin.zst'), points: f('points.bin.zst'), overlay: f('overlay.bin.zst') }, 'back');
    await back.open();
    expect(back.warnings).toEqual([]);
    expect(back.check()).toEqual([]);
    expect(back.slotCount).toBe(s1 - s0 + 1);
    expect(back.slots.firstSlotSeq).toBe(take.slots.firstSlotSeq + s0);
    expect(back.meta.movin_alignment.pair).toBe('p');
    // every pose is byte-identical to the source take
    for (const k of [0, 1, 250, back.slotCount - 1]) expect(Array.from(back.jointsAt(k))).toEqual(Array.from(take.jointsAt(s0 + k)));
    // 20 Hz data of the first slot's sweep is still there
    expect((await back.pointsAt(0))!.count).toBe((await take.pointsAt(s0))!.count);
    expect((await back.overlayAt(5))!.people.length).toBe((await take.overlayAt(s0 + 5))!.people.length);

    // video: starts at the keyframe before the cut, and each slot still points at its own picture
    const bidx = await indexMp4(f('video.mp4'));
    const base = keyframeBefore(vidx, take.slots.videoFrame[s0]);
    expect(base).toBe(600);
    expect(bidx.count).toBe(take.slots.videoFrame[s1] - base + 1);
    expect(bidx.key[0]).toBe(1);
    expect(bidx.codec).toBe(vidx.codec);
    expect(Buffer.from(bidx.description).equals(Buffer.from(vidx.description))).toBe(true);
    expect(back.slots.videoFrame[0]).toBe(17);
    for (const k of [0, 100, back.slotCount - 1]) {
      const a = back.slots.videoFrame[k], b = take.slots.videoFrame[s0 + k];
      const x = await f('video.mp4').read(bidx.offset[a], bidx.size[a]), y = await vsrc.read(vidx.offset[b], vidx.size[b]);
      expect(Buffer.from(x).equals(Buffer.from(y))).toBe(true); // the encoded picture is the same bytes
    }
    console.log({ tracinVideoBytes: out.files.get('video.mp4')!.length, slots: back.slotCount, videoSamples: bidx.count, motionBytes: out.files.get('motion.bin.zst')!.length, pointsBytes: out.files.get('points.bin.zst')!.length });
  }, 180000);

  it('EGO: frames before the take stay in the file but not in the take', async () => {
    const files = new Map<string, File>();
    for (const n of readdirSync(eDir)) files.set(n, new File([readFileSync(join(eDir, n))], n));
    const take = new EgoTake('ego_20260930_181707_1690CC', files as any);
    await take.open();
    const f0 = 47, f1 = 401;
    const out = new MemoryDir();
    await exportEgo(take, files, [f0, f1], tag, out);
    const backFiles = new Map<string, File>();
    for (const [n, b] of out.files) backFiles.set(n, new File([b as unknown as BlobPart], n));
    const back = new EgoTake('back', backFiles as any);
    await back.open();
    expect(back.warnings).toEqual([]);
    expect(back.frameCount).toBe(f1 - f0 + 1);
    expect(back.timeBasis).toBe('frame_map');
    expect(back.segments[0].index.count).toBe(f1 - 30 + 1); // file starts at keyframe 30
    expect(back.sampleOf(0)).toBe(17);
    expect(back.captureSeq![0]).toBe(take.captureSeq![f0]);
    expect(back.metadata.movin_alignment.schema).toBe('movin.alignment/1');
    expect(back.eyeCrop).toEqual(take.eyeCrop);
    // frame spacing is preserved to within the fit: same frames, same order
    expect(back.duration).toBeCloseTo(take.time[f1] - take.time[f0] + take.period, 1);
    const bi = back.segments[0].index, si = take.segments[0].index;
    for (const k of [0, 200, back.frameCount - 1]) {
      const a = back.sampleOf(k), b = take.sampleOf(f0 + k);
      const x = await back.segments[0].src.read(bi.offset[a], bi.size[a]), y = await take.segments[0].src.read(si.offset[b], si.size[b]);
      expect(Buffer.from(x).equals(Buffer.from(y))).toBe(true);
    }
  }, 60000);
});
