import { describe, expect, it } from 'vitest';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decompress } from 'fzstd';
import * as zlib from 'node:zlib';
import { EgoTake } from '../src/core/ego/take';
import { AlignmentTag, exportAlignedPair, exportEgo, exportTracin, pairRange } from '../src/core/export/exportPair';
import { DirSink, MemoryDir, zstdRawFrame } from '../src/core/export/write';
import { ByteSource, memorySource } from '../src/core/io';
import { indexMp4, keyframeBefore } from '../src/core/media/mp4';
import { OFFLINE_MOTION, TracinTake, offlineMark, parseOfflineMark } from '../src/core/tracin/take';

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

// A take that comes with an offline motion: here the motion file itself stands in for it, marked as the
// offline tool marks its files.
describe.skipIf(!have)('a take with an offline motion', () => {
  it('is read next to the motion, and a cut keeps it', async () => {
    const src = (n: string) => (existsSync(join(tDir, n)) ? nodeSource(join(tDir, n)) : undefined);
    const motion = readFileSync(join(tDir, 'motion.bin.zst')), mark = offlineMark({ source: 'motion.bin.zst', model: 'test', version: '1' });
    const offline = (bytes: Uint8Array) => new TracinTake({ takeJson: src('take.json'), slots: src('slots.idx')!, chunks: src('chunks.idx')!, motion: src('motion.bin.zst'), motionOffline: memorySource(bytes, OFFLINE_MOTION) }, 'sample');
    const marked = new Uint8Array(motion.length + mark.length); marked.set(motion); marked.set(mark, motion.length);
    const take = offline(marked);
    await take.open();
    expect(take.warnings).toEqual([]);
    expect(take.offlineInfo).toMatchObject({ schema: 'movin.motion_offline/1', model: 'test' });
    expect(Array.from(take.offline!.joints.subarray(0, 165 * 3))).toEqual(Array.from(take.joints.subarray(0, 165 * 3)));
    expect(Array.from(take.offline!.boneOffsets!)).toEqual(Array.from(take.boneOffsets!));

    // without the mark it is still shown, with a warning; a file that is not this take's motion is left out
    const bare = offline(new Uint8Array(motion));
    await bare.open();
    expect(bare.offline).not.toBeNull();
    expect(bare.offlineInfo).toBeNull();
    expect(bare.warnings.join()).toContain('no offline mark');
    const short = offline(new Uint8Array(motion.subarray(0, motion.length - 100)));
    await short.open();
    expect(short.offline).toBeNull();
    expect(short.warnings.join()).toContain('left out');

    // a cut writes both motion files with their record frames at the same places, and the mark after them
    const s0 = 618, s1 = 1217, out = new MemoryDir();
    await exportTracin(take, null, [s0, s1], null, out);
    const f = (n: string) => memorySource(out.files.get(n)!, n);
    const a = out.files.get('motion.bin.zst')!, b = out.files.get(OFFLINE_MOTION)!;
    expect(Buffer.from(b.subarray(0, a.length)).equals(Buffer.from(a))).toBe(true);
    expect(parseOfflineMark(b.subarray(a.length))).toMatchObject({ model: 'test', version: '1' });
    const back = new TracinTake({ takeJson: f('take.json'), slots: f('slots.idx'), chunks: f('chunks.idx'), motion: f('motion.bin.zst'), motionOffline: f(OFFLINE_MOTION) }, 'back');
    await back.open();
    expect(back.warnings).toEqual([]);
    expect(back.offlineInfo).toMatchObject({ model: 'test' });
    for (const k of [0, 300, back.slotCount - 1]) expect(Array.from(back.offline!.joints.subarray(k * 165, k * 165 + 165))).toEqual(Array.from(take.jointsAt(s0 + k)));
  }, 60000);
});

// A whole pair, cut to an In/Out part, as the app writes it. EXPORT_OUT=<folder> writes it to disk
// (for tools/check_export.py); otherwise it stays in memory.
const pairEgo = join(tDir, '..', 'ego_20260930_181915_1690CC');
describe.skipIf(!have || !existsSync(pairEgo))('export of an aligned pair', () => {
  it('writes both takes, the tag and sync.csv', async () => {
    const src = (n: string) => (existsSync(join(tDir, n)) ? nodeSource(join(tDir, n)) : undefined);
    const T = new TracinTake({ takeJson: src('take.json'), slots: src('slots.idx')!, chunks: src('chunks.idx')!, motion: src('motion.bin.zst'), points: src('points.bin.zst'), overlay: src('overlay.bin.zst') }, 'take_20261201-142750');
    await T.open();
    const files = new Map<string, File>();
    for (const n of readdirSync(pairEgo)) files.set(n, new File([readFileSync(join(pairEgo, n))], n));
    const E = new EgoTake('ego_20260930_181915_1690CC', files as any);
    await E.open();
    const vsrc = src('video.mp4')!;
    // EGO started about 0.25 s after TRACIN; aligned as the app does it, with an EGO frame put on slot 300
    const link = { scale: 1, offsetSec: 300 / 60 - E.time[E.nearestFrame(300 / 60 - 0.25)] };
    // this EGO take's frame_map.csv lists only 1802 of its 2592 frames: the rest are estimated, at the real rate
    expect(E.timeBasis).toBe('frame_map');
    expect(E.estimated!.reduce((s, v) => s + v, 0)).toBe(E.frameCount - 1802);
    expect(1 / E.period).toBeGreaterThan(30.03);
    const egoOnT = (f: number) => link.scale * E.time[f] + link.offsetSec;
    // In 5.00 s, Out 11.65 s, as the app works it out
    const r = pairRange({ slotCount: T.slotCount, slotSub: T.slots.sub, egoTime: E.time, egoPeriod: E.period, link, cut: [300 / 60, 699 / 60] })!;
    const slot = r.slot, [e0, e1] = r.ego, n = slot[1] - slot[0] + 1;
    expect(T.slots.sub[slot[0]]).toBe(0); // starts with a sweep
    expect(n % 6).toBe(0); // whole 6-slot cycles
    const out: DirSink = process.env.EXPORT_OUT ? diskDir(process.env.EXPORT_OUT) : new MemoryDir();
    const names = await exportAlignedPair({ tracin: T, video: { src: vsrc, index: await indexMp4(vsrc) }, ego: E, egoFiles: files, link, slot, egoFrames: [e0, e1], out });
    expect(names).toEqual(['take_20261201-142750_aligned', 'ego_20260930_181915_1690CC_aligned']);
    if (!(out instanceof MemoryDir)) return;
    const sub = (out as any).dirs as Map<string, MemoryDir>;
    const tOut = sub.get(names[0])!, eOut = sub.get(names[1])!;
    const sync = new TextDecoder().decode(tOut.files.get('sync.csv')!);
    expect(sync).toBe(new TextDecoder().decode(eOut.files.get('sync.csv')!));
    const head = sync.split('\n')[0];
    expect(head).toBe('row,slot,ego_frame,segment,frame_in_segment,capture_seq,ego_t_s,dt_ms,has_pose,tracin_video_frame');
    const rows = sync.trim().split('\n').slice(1).map((l) => l.split(','));
    expect(rows.length).toBe(n / 2); // one row per two slots
    let prev = -1;
    for (const [k, c] of rows.entries()) {
      expect(Number(c[0])).toBe(k);
      expect(Number(c[1])).toBe(2 * k);
      const f = Number(c[2]), t = Number(c[6]), dt = Number(c[7]);
      expect(f - prev).toBeGreaterThanOrEqual(1); // forward, one frame per row (two when one is left out)
      expect(f - prev).toBeLessThanOrEqual(prev < 0 ? 1 : 2);
      prev = f;
      expect(Math.abs(t - (egoOnT(e0 + f) - slot[0] / 60))).toBeLessThan(1e-6);
      expect(Math.abs(dt - (t - 2 * k / 60) * 1000)).toBeLessThan(0.01);
      expect(Math.abs(dt)).toBeLessThanOrEqual(E.period * 500 + 0.01); // within half an EGO frame
    }
    expect(Number(rows[0][2])).toBe(0);
    expect(Number(rows[0][7])).toBeCloseTo(0, 6); // the first EGO frame sits on the first slot
  }, 180000);
});

describe.skipIf(!have || !existsSync(pairEgo))('an EGO take whose frame_map.csv is incomplete', () => {
  it('keeps the camera rows as they are, estimates the others in the same clock and marks them in the tag', async () => {
    const src = (n: string) => (existsSync(join(tDir, n)) ? nodeSource(join(tDir, n)) : undefined);
    const T = new TracinTake({ takeJson: src('take.json'), slots: src('slots.idx')!, chunks: src('chunks.idx')!, motion: src('motion.bin.zst') }, 'take_20261201-142750');
    await T.open();
    const files = new Map<string, File>();
    for (const n of readdirSync(pairEgo)) files.set(n, new File([readFileSync(join(pairEgo, n))], n));
    const E = new EgoTake('ego_20260930_181915_1690CC', files as any);
    await E.open();
    const camera = readFileSync(join(pairEgo, 'frame_map.csv'), 'utf8').trim().split(/\r?\n/).slice(1); // 1802 rows
    // frames 1780..1830 cross the end of the camera's rows (1801 is its last)
    const e0 = 1780, e1 = 1830, link = { scale: 1, offsetSec: 600 / 60 - E.time[e0] };
    const out = new MemoryDir();
    const names = await exportAlignedPair({ tracin: T, video: null, ego: E, egoFiles: files, link, slot: [600, 701], egoFrames: [e0, e1], out });
    const eOut = (out as any).dirs.get(names[1]) as MemoryDir;
    const rows = new TextDecoder().decode(eOut.files.get('frame_map.csv')!).trim().split('\n').slice(1).map((l) => l.split(','));
    expect(rows.length).toBe(e1 - e0 + 1);
    // the camera's own capture_seq and host_recv_us, untouched
    for (let k = 0; k <= 1801 - e0; k++) {
      const c = camera[e0 + k].split(',');
      expect([rows[k][2], rows[k][3]]).toEqual([c[2], c[3]]);
    }
    // the estimated ones continue the sequence and stay on the camera's epoch clock at its frame rate
    const lastSeq = Number(camera[1801].split(',')[2]), lastRecv = Number(camera[1801].split(',')[3]);
    for (let k = 1802 - e0; k < rows.length; k++) {
      const n = k - (1801 - e0);
      expect(Number(rows[k][2])).toBe(lastSeq + n);
      expect(Math.abs(Number(rows[k][3]) - (lastRecv + n * E.period * 1e6))).toBeLessThan(30000); // the last camera row jitters
    }
    const meta = JSON.parse(new TextDecoder().decode(eOut.files.get('metadata.json')!));
    expect(meta.movin_alignment.egoFrameMapEstimated).toEqual([[1802 - e0, e1 - e0]]);
    // opened again, the exported take says so
    const back = new Map<string, File>();
    for (const [n, b] of eOut.files) back.set(n, new File([b as unknown as BlobPart], n));
    const B = new EgoTake(names[1], back as any);
    await B.open();
    expect(B.warnings.join(' ')).toContain(`${e1 - 1801} rows of frame_map.csv were estimated`);
  }, 180000);
});

/** A folder on disk as an export destination. */
function diskDir(path: string): DirSink {
  mkdirSync(path, { recursive: true });
  return {
    async file(name) {
      const p = join(path, name); writeFileSync(p, new Uint8Array(0));
      return { write: async (d: Uint8Array) => appendFileSync(p, d), close: async () => {} };
    },
    async dir(name) { return diskDir(join(path, name)); },
  };
}
