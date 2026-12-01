import { describe, expect, it } from 'vitest';
import * as zlib from 'node:zlib';
const zstdCompressSync: (b: Uint8Array) => Uint8Array = (zlib as any).zstdCompressSync; // Node 22.15+; newer than the bundled type definitions
import { memorySource } from '../src/core/io';
import { BONE, PARENTS, TracinTake, makeProjector, parseChunks, parseOverlay, parsePoints, parseSlots, poseFromPayload, presenceCounts, rot6dToMatrix } from '../src/core/tracin/take';

const hex = (s: string) => Uint8Array.from(s.trim().split(/\s+/).map((b) => parseInt(b, 16)));

describe('index files, bytes from TAKE_FORMAT 9.1', () => {
  it('slots.idx first entry', () => {
    const s = parseSlots(hex(`4c 53 4c 54 01 00 24 00 00 00 00 00 00 00 00 00
      3f 4c ab 5c 08 00 00 00 8c 64 87 e2 ef b0 eb 18
      18 00 00 00 00 00 00 00 01 00 00 00 2e 00 00 00 b1 01 02 03`));
    expect(s.count).toBe(1);
    expect(s.sweepId[0]).toBe(35914468415);
    expect(s.frameTimeNs[0]).toBe(1795723420781470860n);
    expect(s.rxMs[0]).toBe(24);
    expect(s.videoFrame[0]).toBe(0);
    expect(s.targetTrackId[0]).toBe(1);
    expect(s.flags[0]).toBe(0x01b1);
    expect(s.sub[0]).toBe(2);
    expect(s.presence[0]).toBe(0x03);
    expect(s.firstSlotSeq).toBe(107743405247);
    expect(presenceCounts(s)).toEqual({ image: 1, motion: 1, overlay: 0, points: 0, motionEmpty: 0 });
  });
  it('chunks.idx first entry', () => {
    const c = parseChunks(hex(`4c 43 48 4b 01 00 28 00 00 00 00 00 00 00 00 00
      01 00 00 00 0d 00 00 00 3f 4c ab 5c 08 00 00 00
      43 4c ab 5c 08 00 00 00 00 00 00 00 00 00 00 00 79 64 00 00 58 cc 00 00`));
    expect(c).toEqual([{ stream: 1, recordCount: 13, firstSweepId: 35914468415, lastSweepId: 35914468419, fileOffset: 0, compressedBytes: 25721, rawBytes: 52312 }]);
  });
  it('drops a partial tail', () => {
    const full = hex(`4c 53 4c 54 01 00 24 00 00 00 00 00 00 00 00 00 ${'00 '.repeat(36)} 01 02 03`);
    const s = parseSlots(full);
    expect(s.count).toBe(1);
    expect(s.partialTailBytes).toBe(3);
  });
});

function motionPayload(build: (f: Float32Array) => void, floats = 989): Uint8Array {
  const p = new Uint8Array(48 + floats * 4);
  const dv = new DataView(p.buffer);
  dv.setUint32(24, 4, true);
  dv.setUint32(28, 0x1b1, true);
  dv.setUint16(36, floats, true);
  const f = new Float32Array(989);
  for (let b = 0; b < 55; b++) { f[165 + 6 * b] = 1; f[165 + 6 * b + 3] = 1; } // identity 6D
  build(f);
  for (let i = 0; i < floats; i++) dv.setFloat32(48 + 4 * i, f[i], true);
  return p;
}

describe('motion', () => {
  it('6D -> matrix: entity rotated 180 degrees about y', () => {
    const m = new Float64Array(9);
    rot6dToMatrix([-1, 0, 0, 1, 0, 0], 0, m, 0);
    expect(Array.from(m).map((v) => Math.round(v))).toEqual([-1, 0, 0, 0, 1, 0, 0, 0, -1]);
  });
  it('forward kinematics chains parents', () => {
    const pose = poseFromPayload(motionPayload((f) => {
      f.set([1, 2, 3], 0); // Entity in world
      f.set([-1, 0, 0, 1, 0, 0], 165); // Entity rotated 180 degrees about y
      f.set([0, 1, 0.5], 3); // Hips relative to Entity
      f.set([0.1, 0.2, 0], 3 * 2); // Spine relative to Hips
      f[825] = 1.0025; f[826] = -0.2;
    }))!;
    const at = (b: number) => Array.from(pose.pos.subarray(b * 3, b * 3 + 3)).map((v) => +v.toFixed(4));
    expect(at(0)).toEqual([1, 2, 3]);
    expect(at(BONE.Hips)).toEqual([1, 3, 2.5]); // z flips under the entity rotation
    expect(at(2)).toEqual([0.9, 3.2, 2.5]);
    expect(pose.contactL).toBe(1);
    expect(pose.contactR).toBe(0);
    expect(PARENTS).toHaveLength(55);
  });
  it('a FrameInfo-only record is "no pose"', () => {
    expect(poseFromPayload(motionPayload(() => {}, 0))).toBeNull();
  });
});

describe('points and overlay', () => {
  it('PackedPoint7', () => {
    const p = new Uint8Array(32 + 14);
    const dv = new DataView(p.buffer);
    dv.setUint32(0, 2, true); dv.setUint8(4, 1); dv.setUint8(5, 1); dv.setUint16(6, 1, true); dv.setUint32(28, 1, true);
    dv.setInt16(32, 723, true); dv.setInt16(34, 680, true); dv.setInt16(36, 15, true); dv.setUint8(38, 2);
    dv.setInt16(39, -1000, true);
    const pc = parsePoints(p)!;
    expect(pc.count).toBe(2);
    expect(Array.from(pc.xyz.subarray(0, 4)).map((v) => +v.toFixed(3))).toEqual([0.723, 0.68, 0.015, -1]);
    expect(pc.intensity![0]).toBe(2);
    expect(pc.isWorld).toBe(true);
    expect(pc.personCount).toBe(1);
    expect(parsePoints(p.subarray(0, 40))).toBeNull(); // wrong length
  });
  it('PackedPoint6 (format 2, no intensity)', () => {
    const p = new Uint8Array(32 + 12);
    const dv = new DataView(p.buffer);
    dv.setUint32(0, 2, true); dv.setUint8(4, 2); dv.setUint8(5, 1); dv.setUint16(6, 1, true); dv.setUint32(28, 1, true);
    dv.setInt16(32, 723, true); dv.setInt16(34, 680, true); dv.setInt16(36, 15, true);
    dv.setInt16(38, -1000, true); dv.setInt16(40, 2000, true); dv.setInt16(42, -5, true);
    const pc = parsePoints(p)!;
    expect(pc.count).toBe(2);
    expect(Array.from(pc.xyz).map((v) => +v.toFixed(3))).toEqual([0.723, 0.68, 0.015, -1, 2, -0.005]);
    expect(pc.intensity).toBeNull();
    expect(pc.personCount).toBe(1);
    expect(parsePoints(p.subarray(0, 43))).toBeNull(); // wrong length
    dv.setUint8(4, 3);
    expect(parsePoints(p)).toBeNull(); // unknown format
  });
  it('overlay with one person and a pose is exactly 24 + (28 + 2 + 4n) + 244 bytes', () => {
    const n = 45;
    const p = new Uint8Array(24 + 28 + 2 + 4 * n + 244);
    const dv = new DataView(p.buffer);
    dv.setUint8(1, 1); dv.setUint32(12, 1, true);
    dv.setInt32(24, 1, true); dv.setFloat32(28, 0.7266, true); dv.setUint8(48, 1); dv.setUint8(49, 1); dv.setUint16(50, n, true); dv.setUint16(52, n, true);
    expect(p.length).toBe(478);
    const ov = parseOverlay(p)!;
    expect(ov.people).toHaveLength(1);
    expect(ov.people[0].rings[0]).toHaveLength(2 * n);
    expect(ov.people[0].selected).toBe(true);
    expect(ov.keypoints).toHaveLength(51);
    expect(ov.hands).toHaveLength(2);
  });
});

describe('projection', () => {
  it('pinhole case and missing floor_T', () => {
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const meta = { capture: { floor_T: I }, calibration: { extrinsic: { T_cam_lidar: I }, camera: { intrinsic: { fx: 1000, fy: 1000, cx: 960, cy: 600 }, distortion: {} } } };
    const out = [0, 0];
    expect(makeProjector(meta)!.project(0.1, -0.2, 2, out, 0)).toBe(true);
    expect(out).toEqual([1010, 500]);
    expect(makeProjector(meta)!.project(0, 0, -1, out, 0)).toBe(false);
    expect(makeProjector({ capture: { floor_T: null }, calibration: meta.calibration })).toBeNull();
  });

  it('uses the undistorted intrinsics, and no lens model, for a video stored undistorted', () => {
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const calibration = { extrinsic: { T_cam_lidar: I }, camera: { intrinsic: { fx: 877, fy: 874, cx: 889, cy: 632 }, distortion: { k1: 94, k2: 79, k3: 24, k4: 94.5, k5: 78, k6: 28 } }, undistorted: { intrinsic: { fx: 930, fy: 926, cx: 959.5, cy: 599.5 } } };
    const out = [0, 0];
    makeProjector({ capture: { floor_T: I }, calibration, video: { pixel_space: 'undistorted' } })!.project(0.4, -0.2, 2, out, 0);
    expect(out[0]).toBeCloseTo(930 * 0.2 + 959.5, 9);
    expect(out[1]).toBeCloseTo(926 * -0.1 + 599.5, 9);
    // the same calibration with a video left as captured: the lens model and the camera's own intrinsics
    const raw = [0, 0];
    makeProjector({ capture: { floor_T: I }, calibration })!.project(0.4, -0.2, 2, raw, 0);
    expect(Math.abs(raw[0] - out[0])).toBeGreaterThan(5);
    // without the undistorted intrinsics there is nothing to project with: fall back to the lens model
    const fallback = [0, 0];
    makeProjector({ capture: { floor_T: I }, calibration: { ...calibration, undistorted: undefined }, video: { pixel_space: 'undistorted' } })!.project(0.4, -0.2, 2, fallback, 0);
    expect(fallback).toEqual(raw);
  });
});

describe('whole take, synthetic', () => {
  it('reads motion through chunks.idx and maps slots', async () => {
    const first = 35914468415 * 3 + 2;
    const N = 6;
    const slots = new Uint8Array(16 + 36 * N);
    slots.set([0x4c, 0x53, 0x4c, 0x54, 1, 0, 36, 0]);
    const sv = new DataView(slots.buffer);
    const recs: Uint8Array[] = [];
    let vf = 0;
    for (let i = 0; i < N; i++) {
      const seq = first + i, sweep = Math.floor(seq / 3), sub = seq % 3, o = 16 + 36 * i;
      sv.setBigUint64(o, BigInt(sweep), true);
      sv.setBigInt64(o + 8, 1795723420781470860n + BigInt(i) * 16666667n, true);
      const missingVideo = i === 3;
      sv.setUint32(o + 20, missingVideo ? 0xffffffff : vf++, true);
      sv.setUint8(o + 34, sub);
      sv.setUint8(o + 35, i === 4 ? 16 : 3);
      const payload = i === 4 ? motionPayload(() => {}, 0) : motionPayload((f) => f.set([i, 1, 0], 0));
      const rec = new Uint8Array(20 + payload.length);
      const rv = new DataView(rec.buffer);
      rv.setBigUint64(0, BigInt(sweep), true); rv.setUint32(8, 46, true); rv.setUint8(12, sub); rv.setUint32(16, payload.length, true);
      rec.set(payload, 20);
      recs.push(rec);
    }
    const raw = new Uint8Array(recs.reduce((s, r) => s + r.length, 0));
    let o = 0;
    for (const r of recs) { raw.set(r, o); o += r.length; }
    const comp = new Uint8Array(zstdCompressSync(raw));
    const chunks = new Uint8Array(16 + 40);
    chunks.set([0x4c, 0x43, 0x48, 0x4b, 1, 0, 40, 0]);
    const cv = new DataView(chunks.buffer);
    cv.setUint8(16, 1); cv.setUint32(20, N, true);
    cv.setBigUint64(24, BigInt(Math.floor(first / 3)), true); cv.setBigUint64(32, BigInt(Math.floor((first + N - 1) / 3)), true);
    cv.setUint32(48, comp.length, true); cv.setUint32(52, raw.length, true);
    const meta = { format_version: 1, slots: { count: N }, capture: { floor_T: [1, 0, 0, 0, 0, 1, 0, 0.75, 0, 0, 1, 0, 0, 0, 0, 1] } };
    const take = new TracinTake({
      takeJson: memorySource(new TextEncoder().encode(JSON.stringify(meta))), slots: memorySource(slots), chunks: memorySource(chunks), motion: memorySource(comp),
    }, 'synthetic');
    await take.open();
    expect(take.slotCount).toBe(N);
    expect(take.check()).toEqual([]);
    expect(take.hasPose(0)).toBe(true);
    expect(take.hasPose(4)).toBe(false); // MotionEmpty
    expect(take.jointsAt(2)[0]).toBe(2);
    expect(take.videoSampleOf(3, 5)).toBe(-1); // slot without a video frame
    expect(take.videoSampleOf(4, 5)).toBe(3); // sample numbers skip that slot
    expect(take.videoSampleOf(5, 4)).toBe(-1); // beyond a truncated video
    expect(take.originShiftZ).toBeCloseTo(3.5); // old origin: sensor right above the origin
    expect(take.slots.frameTimeRel[1]).toBeCloseTo(1 / 60, 6);
  });
});
