// A finger bone's rotation split into what can be seen and what cannot.
//
// Every bone rotation is a swing (which way the bone points) followed by a twist (a roll about the bone's own
// length). Hand landmarks show where a bone points, never its roll, so the two are kept apart: the swing is
// what gets fused between sources; the roll is carried over from the TRACIN motion, where it holds the rig's
// own conventions (the thumb bones of the sample take carry a constant roll of about 30 degrees).
//
// The swing is written as two angles: `flex` about the axis that bends the finger towards the palm, and `abd`
// about the axis across it (spreading). Together they are the swing's rotation vector, so swings near each
// other have numbers near each other and can be averaged and filtered like ordinary signals.
import { Side } from './fuse';
import { Quat, V3, cross, dot, qFromAxisAngle, qconj, qmul, qrot, qswing, unit } from './geometry';
import { FINGER_BONE } from './retarget';

export interface BoneBasis {
  /** TRACIN bone index */
  bone: number;
  /** rest direction of the bone (towards its child) in its parent's frame */
  r: V3;
  /** flexion axis: turning about it carries the bone towards the palm */
  h: V3;
  /** abduction axis, across the other two */
  a: V3;
}

/** The 15 finger bones of one hand (5 fingers x 3 bones, thumb first) with their axes, from the skeleton offsets. */
export function fingerBasis(side: Side, offsets: ArrayLike<number>): BoneBasis[] {
  const O = (b: number): V3 => [offsets[b * 3], offsets[b * 3 + 1], offsets[b * 3 + 2]];
  const first = FINGER_BONE[side];
  let palm = unit(cross(O(first[1]), O(first[4])));
  if (side === 'left') palm = [-palm[0], -palm[1], -palm[2]];
  const out: BoneBasis[] = [];
  for (let f = 0; f < 5; f++) for (let k = 0; k < 3; k++) {
    const bone = first[f] + k, r = unit(O(k < 2 ? bone + 1 : bone)), h = unit(cross(r, palm));
    out.push({ bone, r, h, a: cross(r, h) });
  }
  return out;
}

/** A rotation (at q[o..o+4), x y z w) as [flex, abd, twist] in radians: first the roll about the bone, then the swing. */
export function quatToDofs(q: ArrayLike<number>, o: number, B: BoneBasis): [number, number, number] {
  let x = q[o], y = q[o + 1], z = q[o + 2], w = q[o + 3];
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  // twist: the part of the rotation about r; swing: what is left, an axis across r
  const p = x * B.r[0] + y * B.r[1] + z * B.r[2], n = Math.hypot(p, w) || 1;
  const twist: Quat = [(B.r[0] * p) / n, (B.r[1] * p) / n, (B.r[2] * p) / n, w / n];
  const s = qmul([x, y, z, w], qconj(twist));
  const v = Math.hypot(s[0], s[1], s[2]);
  if (v < 1e-12) return [0, 0, 2 * Math.atan2(p, w)];
  const ang = (2 * Math.atan2(v, s[3])) / v;
  return [ang * dot(s, B.h), ang * dot(s, B.a), 2 * Math.atan2(p, w)];
}

/** The inverse of quatToDofs. */
export function dofsToQuat(flex: number, abd: number, twist: number, B: BoneBasis): Quat {
  const ang = Math.hypot(flex, abd);
  const swing: Quat = ang < 1e-12 ? [0, 0, 0, 1] : qFromAxisAngle([(flex * B.h[0] + abd * B.a[0]) / ang, (flex * B.h[1] + abd * B.a[1]) / ang, (flex * B.h[2] + abd * B.a[2]) / ang], ang);
  return twist === 0 ? swing : qmul(swing, qFromAxisAngle(B.r, twist));
}

/**
 * Swings that make a chain of bones point along given directions when every bone also carries a given roll.
 * `dirs`: where the 15 bones point, in the hand's frame (15 x 3). `twists`: the roll of each bone (15).
 * Returns per bone [flex, abd] (15 x 2), and with `along` (15 x 2, optional) how much of the bone's movement
 * under each of the two angles runs along `sight` (a unit vector in the hand's frame for every bone, 15 x 3):
 * 0 = across the view, 1 = straight towards or away from the viewer.
 */
export function swingsForDirs(dirs: ArrayLike<number>, twists: ArrayLike<number>, basis: BoneBasis[], sight?: ArrayLike<number>, along?: Float32Array): Float32Array {
  const out = new Float32Array(30);
  for (let f = 0; f < 5; f++) {
    let world: Quat = [0, 0, 0, 1];
    for (let k = 0; k < 3; k++) {
      const i = f * 3 + k, B = basis[i];
      const d = qrot(qconj(world), [dirs[i * 3], dirs[i * 3 + 1], dirs[i * 3 + 2]]);
      const s = qswing(B.r, d), v = Math.hypot(s[0], s[1], s[2]);
      const ang = v < 1e-12 ? 0 : (2 * Math.atan2(v, s[3])) / v;
      out[i * 2] = ang * dot(s, B.h); out[i * 2 + 1] = ang * dot(s, B.a);
      if (sight && along) {
        const u: V3 = [sight[i * 3], sight[i * 3 + 1], sight[i * 3 + 2]];
        for (let c = 0; c < 2; c++) {
          const m = qrot(world, cross(c === 0 ? B.h : B.a, d)), n = Math.hypot(m[0], m[1], m[2]);
          along[i * 2 + c] = n < 1e-9 ? 0 : (dot(m, u) / n) ** 2;
        }
      }
      world = qmul(world, twists[i] === 0 ? s : qmul(s, qFromAxisAngle(B.r, twists[i])));
    }
  }
  return out;
}
