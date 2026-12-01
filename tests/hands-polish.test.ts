// Finger polishing: EGO finger poses combined with the TRACIN finger rotations over time, and written back into motion records.
import { describe, expect, it } from 'vitest';
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dofsToQuat, fingerBasis, quatToDofs } from '../src/core/hands/dof';
import type { Hand } from '../src/core/hands/fuse';
import { Quat, V3, qFromAxisAngle, unit } from '../src/core/hands/geometry';
import { PolishInput, moveFingerJoints, patchMotionPayload, polishFingers } from '../src/core/hands/polish';
import { FINGER_BONE, fingersToLandmarks } from '../src/core/hands/retarget';
import type { FrameHands } from '../src/core/hands/tracker';
import { ByteSource } from '../src/core/io';
import { TracinTake, poseFromPayload } from '../src/core/tracin/take';

const OFF = new Float32Array(55 * 3);
const RIGHT: Record<number, V3> = {
  13: [-0.0417, -0.0201, 0.0277], 14: [-0.0171, 0.0018, 0.0273], 15: [-0.0209, -0.0047, 0.017],
  16: [-0.1061, -0.0086, 0.0211], 17: [-0.0333, 0.0016, 0.0037], 18: [-0.0235, -0.0027, -0.0002],
  19: [-0.1142, -0.0059, -0.004], 20: [-0.0318, 0.0004, -0.0044], 21: [-0.0244, -0.0025, -0.0044],
  22: [-0.1019, -0.0089, -0.0289], 23: [-0.0296, 0.0006, -0.0051], 24: [-0.0239, -0.0023, -0.0068],
  25: [-0.0881, -0.0147, -0.0465], 26: [-0.017, -0.0017, -0.012], 27: [-0.0167, -0.002, -0.0112],
};
for (const [b, o] of Object.entries(RIGHT)) { OFF.set(o, Number(b) * 3); OFF.set([-o[0], o[1], o[2]], (Number(b) + 19) * 3); }
const O = (b: number): V3 => [OFF[b * 3], OFF[b * 3 + 1], OFF[b * 3 + 2]];
const crossV = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const BASIS = fingerBasis('right', OFF);
const DEG = Math.PI / 180;

let seed = 5;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * Math.sqrt(3);

/** Finger rotations with every joint of the right hand bent by `bend` radians, and the landmarks they show. */
function bentRight(bend: number) {
  const local = new Float32Array(60), palm = unit(crossV(O(16), O(25)));
  for (let f = 0; f < 5; f++) for (let k = 0; k < 3; k++) {
    const bone = FINGER_BONE.right[f] + k, rest = unit(O(k < 2 ? bone + 1 : bone));
    local.set(qFromAxisAngle(unit(crossV(rest, palm)), bend), (f * 3 + k) * 4);
  }
  return { local, X: fingersToLandmarks(local, [0, 0, 0, 1], 'right', OFF) };
}
/** Landmarks of a right hand whose bone `i` is bent by `flex(i)` (no spreading, no roll), half a metre in front of the camera. */
function landmarks(flex: (i: number) => number): Float32Array {
  const local = new Float32Array(60);
  for (let i = 0; i < 15; i++) local.set(dofsToQuat(flex(i), 0, 0, BASIS[i]), i * 4);
  const X = fingersToLandmarks(local, [0, 0, 0, 1], 'right', OFF);
  for (let p = 0; p < 21; p++) { X[p * 3 + 1] += 0.1; X[p * 3 + 2] += 0.5; }
  return X;
}
const hand = (X: Float32Array): Hand => ({ side: 'right', X, px: [null, null], stereo: true, gap: 0.001, fit: 0.002, scale: 1, depth: 0.5, score: 0.9 });

/**
 * A take of `n` slots whose right-hand finger bone `i` has the angles `take(i, t)` = [flex, abd, roll] at time t
 * (the left hand and everything else at rest), and EGO frames at 30 Hz showing `ego(f)` (landmarks or null).
 */
function scene(n: number, frames: number, ego: (f: number) => Float32Array | null, take: (i: number, t: number) => [number, number, number] = () => [0, 0, 0]): PolishInput {
  const rot = new Float32Array(n * 55 * 4), joints = new Float32Array(n * 165);
  for (let k = 0; k < n; k++) {
    for (let b = 0; b < 55; b++) rot[(k * 55 + b) * 4 + 3] = 1;
    for (let i = 0; i < 15; i++) { const [f, a, r] = take(i, k / 60); rot.set(dofsToQuat(f, a, r, BASIS[i]), (k * 55 + BASIS[i].bone) * 4); }
    for (const side of ['left', 'right'] as const) moveFingerJoints(rot, joints, OFF, k, side);
  }
  const hands: (FrameHands | null)[] = Array.from({ length: frames }, (_, f) => { const X = ego(f); return { left: null, right: X ? hand(X) : null }; });
  return { slotCount: n, rot, joints, offsets: OFF, egoTime: Array.from({ length: frames }, (_, f) => f / 30), hands };
}
const quatOf = (a: ArrayLike<number>, o: number): Quat => [a[o], a[o + 1], a[o + 2], a[o + 3]];
const same = (a: Quat, b: Quat) => Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
const bendOf = (rot: Float32Array, slot: number, bone: number) => 2 * Math.acos(Math.min(1, Math.abs(rot[(slot * 55 + bone) * 4 + 3])));
/** flex angle of finger bone `i` (0..14) of the right hand in a slot */
const flexOf = (rot: Float32Array, slot: number, i: number) => quatToDofs(rot, (slot * 55 + BASIS[i].bone) * 4, BASIS[i])[0];
/** largest distance (metres) between the right hand's finger joints in a slot and where the landmarks X put them */
function jointError(joints: Float32Array, slot: number, X: Float32Array): number {
  let worst = 0;
  for (let f = 0; f < 5; f++) for (let k = 0; k < 3; k++) {
    const b = FINGER_BONE.right[f] + k, lm = 1 + f * 4 + k;
    worst = Math.max(worst, Math.hypot(joints[slot * 165 + b * 3] - (X[lm * 3] - X[0]), joints[slot * 165 + b * 3 + 1] - (X[lm * 3 + 1] - X[1]), joints[slot * 165 + b * 3 + 2] - (X[lm * 3 + 2] - X[2])));
  }
  return worst;
}

describe('finger blending', () => {
  it('follows EGO where it sees the hand, without its jitter, and keeps the roll of the take', () => {
    // the take: straight fingers, but every thumb bone rolled by 0.5 rad and the others by 0.1 (the rig's own convention)
    const roll = (i: number) => (i < 3 ? 0.5 : 0.1);
    // EGO: every joint bent by 0.6 rad, with 2 degrees of jitter per frame, for 10 s
    const truth = landmarks(() => 0.6);
    const input = scene(600, 300, () => landmarks(() => 0.6 + 2 * DEG * gauss()), (i) => [0, 0, roll(i)]);
    const r = polishFingers(input);
    let step = 0, worst = 0;
    for (let k = 60; k < 540; k++) {
      worst = Math.max(worst, jointError(r.joints, k, truth));
      step = Math.max(step, Math.abs(flexOf(r.rot, k, 4) - flexOf(r.rot, k - 1, 4)));
      expect(r.weight.right[k]).toBe(1);
    }
    expect(worst).toBeLessThan(0.0015); // the finger joints sit within 1.5 mm of where EGO's un-jittered hand has them
    expect(step).toBeLessThan(0.3 * DEG); // against 2 degrees of jitter per frame going in
    for (const k of [100, 300, 500]) for (let i = 0; i < 15; i++) expect(quatToDofs(r.rot, (k * 55 + BASIS[i].bone) * 4, BASIS[i])[2]).toBeCloseTo(roll(i), 5);
    // nothing but the right hand's fingers changed
    for (let b = 0; b < 55; b++) if (b < 13 || b > 27) expect(Array.from(r.rot.subarray((300 * 55 + b) * 4, (300 * 55 + b) * 4 + 4))).toEqual(Array.from(input.rot.subarray((300 * 55 + b) * 4, (300 * 55 + b) * 4 + 4)));
    expect(r.stats.left.seen).toBe(0);
    expect(r.weight.left.every((v) => v === 0)).toBe(true);
    expect(r.stats.right.seen).toBe(300);
    expect(r.stats.right.usable).toBe(300);
  });

  it('goes back to the take, smoothly, when EGO has lost the hand for long, and leaves it untouched after that', () => {
    const truth = landmarks(() => 0.6);
    // EGO sees the hand for the first 7 s of a 20 s take whose own fingers are straight
    const input = scene(1200, 600, (f) => (f < 210 ? truth : null));
    const r = polishFingers(input);
    const last = 418; // slot of the last EGO frame (6.97 s)
    expect(jointError(r.joints, 300, truth)).toBeLessThan(0.001);
    // 0.3 s later: still EGO's pose (within the hold time)
    expect(flexOf(r.rot, last + 18, 4)).toBeGreaterThan(0.55);
    // 1.5 s later: on the way back
    expect(flexOf(r.rot, last + 90, 4)).toBeGreaterThan(0.1);
    expect(flexOf(r.rot, last + 90, 4)).toBeLessThan(0.5);
    // the way back has no jumps
    for (let k = last; k < last + 300; k++) expect(Math.abs(flexOf(r.rot, k + 1, 4) - flexOf(r.rot, k, 4))).toBeLessThan(1.2 * DEG);
    // long after: the take's own numbers, bit for bit
    for (const k of [700, 900, 1199]) {
      expect(r.weight.right[k]).toBe(0);
      expect(Array.from(r.rot.subarray(k * 220, k * 220 + 220))).toEqual(Array.from(input.rot.subarray(k * 220, k * 220 + 220)));
      expect(Array.from(r.joints.subarray(k * 165, k * 165 + 165))).toEqual(Array.from(input.joints.subarray(k * 165, k * 165 + 165)));
    }
    expect(r.stats.right.full).toBeGreaterThan(400);
    expect(r.stats.right.partial).toBeGreaterThan(60);
  });

  it('bridges a hole in EGO and gives values between its frames', () => {
    // the bend swings slowly; EGO misses 0.3 s in the middle
    const bend = (t: number) => 0.6 + 0.3 * Math.sin(2 * Math.PI * 0.4 * t);
    const input = scene(600, 300, (f) => (f >= 150 && f < 159 ? null : landmarks(() => bend(f / 30))));
    const r = polishFingers(input);
    for (let k = 60; k < 540; k++) {
      const inHole = k > 298 && k < 318;
      expect(Math.abs(flexOf(r.rot, k, 7) - bend(k / 60))).toBeLessThan((inHole ? 2.5 : 0.8) * DEG);
      expect(r.weight.right[k]).toBe(1);
    }
  });

  it('uses the take for an angle exactly as far as the take has been telling the truth about it', () => {
    // the index knuckle (bone 3) swings; the take shows 1.25 times that swing around another level: informative but off.
    // the middle knuckle (bone 6) stays at 0.4 for EGO while the take wiggles it for no reason.
    const swing = (t: number) => 0.3 * Math.sin(2 * Math.PI * 0.4 * t);
    // a quick extra bend at 10 s that EGO misses (it loses the hand from 9.6 s to 10.4 s) but the take shows
    const bump = (t: number) => 0.4 * Math.exp(-0.5 * ((t - 10) / 0.1) ** 2);
    const truth = (i: number, t: number) => (i === 3 ? 0.5 + swing(t) + bump(t) : 0.4);
    const take = (i: number, t: number): [number, number, number] => (i === 3 ? [0.1 + 1.25 * (swing(t) + bump(t)), 0, 0] : i === 6 ? [0.3 * Math.sin(2 * Math.PI * 0.9 * t + 1), 0, 0] : [0, 0, 0]);
    const ego = (f: number) => (f >= 288 && f < 312 ? null : landmarks((i) => truth(i, f / 30)));
    const input = scene(1200, 600, ego, take);
    const r = polishFingers(input), info = r.blend!.right;
    // what it learned: the index knuckle follows the take at 1 / 1.25, the middle knuckle not at all
    expect(info.gain[3 * 2]).toBeCloseTo(0.8, 1);
    expect(info.correlation[3 * 2]).toBeGreaterThan(0.95);
    expect(info.gain[6 * 2]).toBe(0);
    expect(info.offset[3 * 2]).toBeGreaterThan(0.3); // EGO's level is well above the take's
    // in the hole the quick bend is there, because the take showed it ...
    expect(Math.abs(flexOf(r.rot, 600, 3) - truth(3, 10))).toBeLessThan(5 * DEG);
    // ... and the middle knuckle keeps EGO's value instead of the take's wiggle
    for (let k = 576; k < 624; k++) expect(Math.abs(flexOf(r.rot, k, 6) - 0.4)).toBeLessThan(2 * DEG);
    // without the take (EGO alone) the bend in the hole is missed; with the take as it is, its wiggle comes through
    const alone = polishFingers(input, { prior: 'mean' }), raw = polishFingers(input, { prior: 'tracin' });
    expect(Math.abs(flexOf(alone.rot, 600, 3) - truth(3, 10))).toBeGreaterThan(12 * DEG);
    let wiggle = 0;
    for (let k = 576; k < 624; k++) wiggle = Math.max(wiggle, Math.abs(flexOf(raw.rot, k, 6) - 0.4));
    expect(wiggle).toBeGreaterThan(4 * DEG);
  });

  it('is hardly moved by one wild EGO frame', () => {
    const input = scene(600, 300, (f) => landmarks(() => (f === 150 ? 1.5 : 0.3)));
    const r = polishFingers(input);
    for (let k = 280; k < 320; k++) expect(Math.abs(flexOf(r.rot, k, 4) - 0.3)).toBeLessThan(3 * DEG);
  });

  it('trusts a hand seen by one eye, or with a low score, less', () => {
    // two EGO hands disagree: frames alternate between a sure hand at 0.3 and a doubtful one at 0.9
    const make = (doubt: Partial<Hand>) => {
      const input = scene(600, 300, (f) => landmarks(() => (f % 2 ? 0.9 : 0.3)));
      input.hands.forEach((h, f) => { if (f % 2) Object.assign(h!.right!, doubt); });
      return flexOf(polishFingers(input).rot, 300, 4);
    };
    expect(make({})).toBeGreaterThan(0.5); // equally sure: about the middle
    expect(make({})).toBeLessThan(0.7);
    expect(make({ stereo: false })).toBeLessThan(0.48); // one eye only: nearer the sure one
    expect(make({ score: 0.4 })).toBeLessThan(0.42);
  });
});

describe('finger swapping (the first method, kept for comparison)', () => {
  it('uses the EGO fingers where EGO sees the hand and leaves the take alone elsewhere', () => {
    const pose = bentRight(0.7);
    // EGO sees the right hand on frames 10..39 only: slots 20..79
    const input = scene(120, 60, (f) => (f >= 10 && f < 40 ? pose.X : null));
    const r = polishFingers(input, { mode: 'swap' });
    const bone = FINGER_BONE.right[1] + 1; // middle joint of the index finger
    for (const k of [40, 50, 60]) {
      expect(r.weight.right[k]).toBe(1);
      expect(same(quatOf(r.rot, (k * 55 + bone) * 4), quatOf(pose.local, 4 * 4))).toBeCloseTo(1, 5);
      for (const [b, lm] of [[17, 6], [18, 7], [26, 18]]) for (let c = 0; c < 3; c++) expect(r.joints[k * 165 + b * 3 + c]).toBeCloseTo(pose.X[lm * 3 + c], 5);
    }
    for (const k of [0, 10, 90, 119]) {
      expect(r.weight.right[k]).toBe(0);
      expect(Array.from(r.rot.subarray(k * 220, k * 220 + 220))).toEqual(Array.from(input.rot.subarray(k * 220, k * 220 + 220)));
    }
    // (the stretch starts one slot early: the first EGO frame also stands for the slot just before it)
    expect(r.weight.right[18]).toBe(0);
    for (let k = 19; k <= 26; k++) expect(r.weight.right[k]).toBeGreaterThan(r.weight.right[k - 1]);
    expect(r.weight.right[26]).toBe(1);
    expect(r.stats.right.seen).toBe(30);
    expect(r.stats.right.usable).toBe(30);
    expect(r.blend).toBeUndefined();
  });

  it('interpolates between EGO frames, bridges a short hole and drops a single jumping frame', () => {
    const frames = (f: number) => (f === 20 || f === 21 ? null : bentRight(0.2 + f * 0.02).X);
    const r = polishFingers(scene(80, 40, frames), { mode: 'swap', smoothFrames: 0 });
    expect(bendOf(r.rot, 30, 17)).toBeCloseTo(0.2 + 15 * 0.02, 4);
    expect(bendOf(r.rot, 31, 17)).toBeCloseTo(0.2 + 15.5 * 0.02, 4);
    expect(r.weight.right[41]).toBe(1);
    expect(bendOf(r.rot, 41, 17)).toBeCloseTo(0.2 + 20.5 * 0.02, 3);
    const j = polishFingers(scene(60, 30, (f) => (f === 15 ? bentRight(1.6).X : bentRight(0.3).X)), { mode: 'swap' });
    for (let k = 20; k < 40; k++) expect(bendOf(j.rot, k, 17)).toBeCloseTo(0.3, 3);
    expect(j.stats.right.usable).toBe(29);
  });
});

describe('writing polished fingers', () => {
  it('writes them into a motion record and nothing else', () => {
    // a record with identity rotations everywhere
    const payload = new Uint8Array(48 + 989 * 4), dv = new DataView(payload.buffer);
    dv.setUint16(36, 989, true); dv.setUint32(28, 1, true);
    for (let b = 0; b < 55; b++) { dv.setFloat32(48 + 4 * (165 + 6 * b), 1, true); dv.setFloat32(48 + 4 * (165 + 6 * b + 3), 1, true); }
    const rot = new Float32Array(55 * 4);
    for (let b = 0; b < 55; b++) rot.set(qFromAxisAngle([b + 1, 2, -3], 0.1 + b * 0.02), b * 4);
    const out = patchMotionPayload(payload, rot, ['right']);
    const pose = poseFromPayload(out)!;
    for (let b = 2; b < 55; b++) {
      const isRightFinger = b >= 13 && b <= 27;
      expect(same(quatOf(pose.rot, b * 4), isRightFinger ? quatOf(rot, b * 4) : [0, 0, 0, 1])).toBeCloseTo(1, 6);
    }
    expect(pose.flags).toBe(1 | 32); // right hand marked valid
    // only the 15 x 6 rotation floats and the flags changed
    let changed = 0;
    for (let i = 0; i < out.length; i++) if (out[i] !== payload[i]) changed++;
    expect(changed).toBeGreaterThan(100);
    expect(changed).toBeLessThanOrEqual(15 * 6 * 4 + 1);
    expect(patchMotionPayload(payload, rot, [])).toBe(payload);
  });
});

// The same against a real take: recomputing the finger joints from the rotations of the take must give its own joints.
const dir = process.env.TRACIN_SAMPLE ?? join(__dirname, '..', 'sample-data', 'T1_office_box', 'take_20261201-142750');
function nodeSource(path: string): ByteSource {
  const size = statSync(path).size;
  return { size, name: path.split(/[\\/]/).pop()!, async read(offset, length) { const n = Math.max(0, Math.min(length, size - offset)); const buf = Buffer.alloc(n); const fd = openSync(path, 'r'); try { readSync(fd, buf, 0, n, offset); } finally { closeSync(fd); } return new Uint8Array(buf.buffer, buf.byteOffset, n); } };
}
describe.skipIf(!existsSync(join(dir, 'slots.idx')))('fingers of a real take', () => {
  it('have joints that follow from its rotations and skeleton offsets, and rotations that survive being split into angles', async () => {
    const take = new TracinTake({ takeJson: nodeSource(join(dir, 'take.json')), slots: nodeSource(join(dir, 'slots.idx')), chunks: nodeSource(join(dir, 'chunks.idx')), motion: nodeSource(join(dir, 'motion.bin.zst')) }, 'sample');
    await take.open();
    let worst = 0, worstQuat = 1, checked = 0;
    for (let k = 0; k < take.slotCount; k += 37) {
      if (!take.hasPose(k)) continue;
      const joints = take.joints.slice();
      for (const side of ['left', 'right'] as const) {
        moveFingerJoints(take.rot, joints, take.boneOffsets!, k, side);
        for (const B of fingerBasis(side, take.boneOffsets!)) {
          const o = (k * 55 + B.bone) * 4, [f, a, t] = quatToDofs(take.rot, o, B);
          worstQuat = Math.min(worstQuat, same(dofsToQuat(f, a, t, B), quatOf(take.rot, o)));
        }
      }
      for (let i = k * 165; i < (k + 1) * 165; i++) worst = Math.max(worst, Math.abs(joints[i] - take.joints[i]));
      checked++;
    }
    expect(checked).toBeGreaterThan(10);
    expect(worst).toBeLessThan(1e-3); // within a millimetre
    expect(worstQuat).toBeGreaterThan(1 - 1e-6);
  });
});
