// 21 hand landmarks -> rotations of the 15 finger bones of one TRACIN hand.
//
// The TRACIN rest pose has every bone frame aligned with the world, so a bone's rest direction is simply the
// offset of its child. Each finger bone gets the rotation that points it where the landmarks say it points:
// the first joint of a finger swings freely, the two joints after it only bend (one axis, towards the palm),
// which is how fingers move and keeps landmark noise from twisting them sideways. The thumb swings at all
// three joints. Twist about a bone's own axis cannot be seen in landmarks and is left at zero.
//
// Only directions are used, never lengths, so it does not matter that the tracked hand and the take's
// skeleton have different proportions, and no camera pose is needed: everything is relative to the palm.
import { Quat, V3, cross, dot, fitRotation, len, qFromAxisAngle, qconj, qmul, qrot, qswing, sub, unit } from './geometry';
import { Side } from './fuse';

/** TRACIN bone index of the Hand bone and of the first bone of each finger (thumb, index, middle, ring, little). */
export const HAND_BONE: Record<Side, number> = { right: 12, left: 31 };
export const FINGER_BONE: Record<Side, number[]> = { right: [13, 16, 19, 22, 25], left: [32, 35, 38, 41, 44] };
/** First landmark of each finger in the 21-landmark layout (wrist 0, then 4 per finger from the base to the tip). */
const FINGER_LM = [1, 5, 9, 13, 17];
export const FINGER_BONES = 15;

/** Bend limits of the middle and end joints, radians (a little past straight, to a closed fist). */
const BEND_MIN = -0.26, BEND_MAX = 2.0;
/** A first joint is not swung further than this from its rest direction. */
const SWING_MAX = 1.9;

export interface FingerPose {
  /** rotations of the 15 finger bones relative to their parents (x, y, z, w), in the order of FINGER_BONE: 5 fingers x 3 bones */
  local: Float32Array;
  /** rotation of the Hand bone in the frame the landmarks were given in (rest frame -> that frame) */
  hand: Quat;
  /** how well the palm of the skeleton lies on the tracked knuckles after the fit, as an angle (radians, rms) */
  palmError: number;
  /** share of the 8 bending joints that had to be clamped; high when the landmarks belong to the other hand */
  clamped: number;
  /** per finger (thumb first): 1 when one of its joints had to be clamped, so its pose is not what the landmarks said */
  clampedFingers: Uint8Array;
  /** where each of the 15 bones points, as a unit vector in the hand's rest frame (the palm removed), 15 x 3 */
  dirs: Float32Array;
}

/**
 * `X`: 21 landmarks x 3 in any right-handed metric frame. `offsets`: the take's skeleton offsets (55 x 3).
 */
export function retargetFingers(X: ArrayLike<number>, side: Side, offsets: ArrayLike<number>): FingerPose {
  const P = (i: number): V3 => [X[i * 3], X[i * 3 + 1], X[i * 3 + 2]];
  const O = (b: number): V3 => [offsets[b * 3], offsets[b * 3 + 1], offsets[b * 3 + 2]];
  const first = FINGER_BONE[side], wrist = P(0);

  // palm: the knuckles of the four fingers as seen from the wrist, rest against tracked
  const a: number[] = [], b: number[] = [];
  for (let f = 1; f < 5; f++) { a.push(...unit(O(first[f]))); b.push(...unit(sub(P(FINGER_LM[f]), wrist))); }
  const hand = fitRotation(a, b);
  let e = 0;
  for (let f = 0; f < 4; f++) { const r = qrot(hand, a.slice(f * 3, f * 3 + 3)); e += Math.acos(Math.min(1, dot(r, b.slice(f * 3, f * 3 + 3)))) ** 2; }

  // out of the palm, in the rest frame: this side of the knuckle fan for a right hand, the other for a left
  let palm = unit(cross(O(first[1]), O(first[4])));
  if (side === 'left') palm = [-palm[0], -palm[1], -palm[2]];

  const local = new Float32Array(FINGER_BONES * 4), dirs = new Float32Array(FINGER_BONES * 3), clampedFingers = new Uint8Array(5);
  let clamped = 0;
  for (let f = 0; f < 5; f++) {
    let world = hand; // rotation of the parent bone in the landmark frame
    let inHand: Quat = [0, 0, 0, 1]; // the same without the hand's own rotation
    for (let k = 0; k < 3; k++) {
      const bone = first[f] + k, lm = FINGER_LM[f] + k;
      // rest direction of this bone: towards its child; the last bone has no child and continues straight
      const rest = unit(O(k < 2 ? bone + 1 : bone));
      const seen = sub(P(lm + 1), P(lm));
      let q: Quat = [0, 0, 0, 1];
      if (len(seen) > 1e-6) {
        const d = qrot(qconj(world), unit(seen)); // tracked direction in the parent's frame
        if (f > 0 && k > 0) {
          // bending joint: turn about the axis that carries `rest` towards the palm
          const axis = unit(cross(rest, palm));
          const inPlane = sub(d, [axis[0] * dot(d, axis), axis[1] * dot(d, axis), axis[2] * dot(d, axis)]);
          let ang = Math.atan2(dot(cross(rest, inPlane), axis), dot(rest, inPlane));
          if (ang < BEND_MIN || ang > BEND_MAX) { clamped++; clampedFingers[f] = 1; ang = Math.max(BEND_MIN, Math.min(BEND_MAX, ang)); }
          q = qFromAxisAngle(axis, ang);
        } else {
          q = qswing(rest, d);
          const ang = 2 * Math.acos(Math.min(1, Math.abs(q[3])));
          if (ang > SWING_MAX) { clampedFingers[f] = 1; const s = Math.hypot(q[0], q[1], q[2]) || 1; q = qFromAxisAngle([q[0] / s, q[1] / s, q[2] / s], SWING_MAX * Math.sign(q[3] || 1)); }
        }
      }
      local.set(q, (f * 3 + k) * 4);
      world = qmul(world, q);
      inHand = qmul(inHand, q);
      dirs.set(qrot(inHand, rest), (f * 3 + k) * 3);
    }
  }
  return { local, hand, palmError: Math.sqrt(e / 4), clamped: clamped / 8, clampedFingers, dirs };
}

/**
 * The 21 landmarks a skeleton hand would show for the given finger rotations: the inverse of retargetFingers,
 * used to draw a retargeted hand and to test the retargeting. `tip` is the length given to the last bones
 * (the skeleton has no fingertip joints), as a fraction of the bone before them.
 */
export function fingersToLandmarks(local: ArrayLike<number>, hand: Quat, side: Side, offsets: ArrayLike<number>, tip = 0.8): Float32Array {
  const O = (b: number): V3 => [offsets[b * 3], offsets[b * 3 + 1], offsets[b * 3 + 2]];
  const out = new Float32Array(63), first = FINGER_BONE[side];
  for (let f = 0; f < 5; f++) {
    let world = hand, pos = qrot(hand, O(first[f]));
    for (let k = 0; k < 3; k++) {
      out.set(pos, (FINGER_LM[f] + k) * 3);
      const q: Quat = [local[(f * 3 + k) * 4], local[(f * 3 + k) * 4 + 1], local[(f * 3 + k) * 4 + 2], local[(f * 3 + k) * 4 + 3]];
      world = qmul(world, q);
      const step = k < 2 ? O(first[f] + k + 1) : (() => { const o = O(first[f] + 2); return [o[0] * tip, o[1] * tip, o[2] * tip] as V3; })();
      const d = qrot(world, step);
      pos = [pos[0] + d[0], pos[1] + d[1], pos[2] + d[2]];
    }
    out.set(pos, (FINGER_LM[f] + 3) * 3);
  }
  return out;
}
