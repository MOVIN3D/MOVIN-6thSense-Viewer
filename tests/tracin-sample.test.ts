// Runs against a real TRACIN take (not in git): the folder TRACIN_SAMPLE names, or the one under sample-data/.
// Skipped when absent.
import { describe, expect, it } from 'vitest';
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ByteSource } from '../src/core/io';
import { indexMp4 } from '../src/core/media/mp4';
import { BONE, TracinTake, presenceCounts } from '../src/core/tracin/take';

const dir = process.env.TRACIN_SAMPLE ?? join(__dirname, '..', 'sample-data', 'T1_office_box', 'take_20261201-142750');
const have = existsSync(join(dir, 'slots.idx'));

function nodeSource(path: string): ByteSource {
  const size = statSync(path).size;
  return {
    size, name: path.split(/[\\/]/).pop()!,
    async read(offset, length) {
      const n = Math.max(0, Math.min(length, size - offset));
      const buf = Buffer.alloc(n);
      const fd = openSync(path, 'r');
      try { readSync(fd, buf, 0, n, offset); } finally { closeSync(fd); }
      return new Uint8Array(buf.buffer, buf.byteOffset, n);
    },
  };
}

describe.skipIf(!have)('real TRACIN take', () => {
  it('reads every stream and passes the integrity checks', async () => {
    const src = (n: string) => (existsSync(join(dir, n)) ? nodeSource(join(dir, n)) : undefined);
    const take = new TracinTake({ takeJson: src('take.json'), takeStartJson: src('take.start.json'), slots: src('slots.idx')!, chunks: src('chunks.idx')!, motion: src('motion.bin.zst'), points: src('points.bin.zst'), overlay: src('overlay.bin.zst') }, 'sample');
    await take.open();
    const meta = take.meta;
    expect(take.slotCount).toBe(meta.slots.count);
    expect(take.slots.firstSlotSeq).toBe(meta.slots.first_slot_seq);
    expect(take.check()).toEqual([]);
    const pc = presenceCounts(take.slots);
    expect(pc.image).toBe(meta.slots.image_frames);
    expect(pc.motion).toBe(meta.slots.motion_frames);

    // poses: count matches, feet near the floor, hips and head at human heights
    let poses = 0, minY = Infinity;
    for (let i = 0; i < take.slotCount; i++) if (take.hasPose(i)) { poses++; const j = take.jointsAt(i); minY = Math.min(minY, j[BONE.LeftToeBase * 3 + 1], j[BONE.RightToeBase * 3 + 1]); }
    expect(poses).toBe(meta.slots.motion_frames);
    const mid = take.jointsAt(Math.floor(take.slotCount / 2));
    const y = (b: number) => mid[b * 3 + 1];
    console.log({ slots: take.slotCount, poses, presence: pc, minToeY: +minY.toFixed(3), hipsY: +y(BONE.Hips).toFixed(3), headY: +y(BONE.Head).toFixed(3), hipsZ: +mid[BONE.Hips * 3 + 2].toFixed(3), originShiftZ: take.originShiftZ, warnings: take.warnings });
    expect(minY).toBeGreaterThan(-0.15);
    expect(y(BONE.Hips)).toBeGreaterThan(0.4);
    expect(y(BONE.Head)).toBeGreaterThan(y(BONE.Hips));
    expect(y(BONE.Head)).toBeLessThan(2.2);
    expect(take.originShiftZ).toBe(0); // new origin: floor_T z translation is 3.5

    // video: one sample per slot with a frame, keyframe every 30, timescale from mdhd
    const vid = await indexMp4(src('video.mp4')!);
    console.log({ samples: vid.count, codec: vid.codec, size: `${vid.width}x${vid.height}`, timescale: vid.timescale, keyframes: Array.from(vid.key).reduce((s, v) => s + v, 0), reordered: vid.reordered, lastPts: vid.pts[vid.count - 1] });
    expect(vid.count).toBe(meta.video.frames);
    expect(vid.width).toBe(1920);
    expect(vid.height).toBe(1200);
    expect(vid.codec).toBe(meta.video.codec);
    expect(vid.reordered).toBe(false);
    for (let i = 0; i < vid.count; i += 30) expect(vid.key[i]).toBe(1);
    // sample time equals frameTimeNs - first_capture_time_ns within 1 ms
    const first = BigInt(meta.video.first_capture_time_ns);
    let worst = 0;
    for (let i = 0; i < take.slotCount; i += 97) {
      const s = take.videoSampleOf(i, vid.count);
      if (s < 0) continue;
      worst = Math.max(worst, Math.abs(vid.pts[s] - Number(take.slots.frameTimeNs[i] - first) / 1e9));
    }
    expect(worst).toBeLessThan(0.001);

    // projection: the head lands inside the picture
    const px = [0, 0];
    expect(take.projector!.project(mid[BONE.Head * 3], mid[BONE.Head * 3 + 1], mid[BONE.Head * 3 + 2], px, 0)).toBe(true);
    console.log({ headPx: px.map((v) => +v.toFixed(1)) });
    expect(px[0]).toBeGreaterThan(0); expect(px[0]).toBeLessThan(1920);
    expect(px[1]).toBeGreaterThan(0); expect(px[1]).toBeLessThan(1200);

    // 20 Hz streams: sub 1 and 2 slots resolve to the record of their sweep
    const slot = Math.floor(take.slotCount / 2);
    const cloud = await take.pointsAt(slot), ov = await take.overlayAt(slot);
    console.log({ points: cloud?.count, person: cloud?.personCount, people: ov?.people.length, keypoints: !!ov?.keypoints, nose: ov?.keypoints ? [ov.keypoints[0], ov.keypoints[1]].map((v) => +v.toFixed(1)) : null });
    expect(cloud!.count).toBeGreaterThan(1000);
    expect(ov!.people.length).toBeGreaterThan(0);
    // the overlay nose keypoint and the projected head agree roughly (same person, same frame)
    if (ov?.keypoints) expect(Math.hypot(ov.keypoints[0] - px[0], ov.keypoints[1] - px[1])).toBeLessThan(150);
  }, 120000);
});
