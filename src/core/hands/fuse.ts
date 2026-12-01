// One hand seen by one or both eyes -> 21 points in metres in the rig (cam0) frame.
//
// A hand model gives two things per eye: where the 21 landmarks are in the picture (rays), and the shape of
// the hand around its own centre in metres (no position). The shape carries the finger articulation; the
// rays carry where the hand is. With both eyes the rays are triangulated and the shape is laid onto the
// triangulated points by a similarity fit, so the 21 depth errors of the triangulation are averaged into
// one rigid placement instead of bending the fingers. With one eye the shape is slid along the rays until
// it fits them (distance from apparent size).
import { Quat, StereoRig, V3, add, dirToCam0, fitSimilarity, len, mul, originInCam0, placeOnRays, qrot, sub, triangulate } from './geometry';

export const LANDMARKS = 21;
export type Side = 'left' | 'right';

/** What a hand model found in one eye. */
export interface EyeHand {
  /** camera index in the rig */
  cam: 0 | 1;
  /** landmark pixels in that eye's picture, 21 x 2 */
  px: Float32Array;
  /** unit rays of the landmarks in that camera's frame, 21 x 3 */
  rays: Float32Array;
  /** hand shape in metres, axes of that camera's frame, origin anywhere, 21 x 3 */
  shape: Float32Array;
  /** which hand the model says it is */
  side: Side;
  /** confidence of that, 0..1 */
  score: number;
}

export interface Hand {
  side: Side;
  /** landmarks in the cam0 frame, metres, 21 x 3 */
  X: Float32Array;
  /** per eye (index = camera) the landmark pixels, or null when that eye did not see the hand */
  px: [Float32Array | null, Float32Array | null];
  stereo: boolean;
  /** stereo: median distance between the two eyes' rays at the landmarks, metres */
  gap: number;
  /** stereo: rms distance across the line of sight between the placed shape and the triangulated landmarks, metres (before the landmarks are moved onto their lines of sight) */
  fit: number;
  /** stereo: size of the placed shape relative to what the model said */
  scale: number;
  /** distance of the wrist from cam0, metres */
  depth: number;
  score: number;
}

const median = (v: number[]) => { const s = v.slice().sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN; };
const centred = (p: ArrayLike<number>) => { const c = [0, 0, 0], n = p.length / 3, out = new Float32Array(p.length); for (let i = 0; i < p.length; i++) c[i % 3] += p[i] / n; for (let i = 0; i < p.length; i++) out[i] = p[i] - c[i % 3]; return out; };
/** A shape given in camera k's axes, in cam0's axes. */
function shapeInCam0(rig: StereoRig, e: EyeHand): Float32Array {
  const out = new Float32Array(LANDMARKS * 3);
  for (let i = 0; i < LANDMARKS; i++) out.set(dirToCam0(rig, e.cam, [e.shape[i * 3], e.shape[i * 3 + 1], e.shape[i * 3 + 2]]), i * 3);
  return centred(out);
}
const apply = (shape: ArrayLike<number>, q: Quat, s: number, t: V3) => { const out = new Float32Array(shape.length); for (let i = 0; i < shape.length / 3; i++) out.set(add(mul(qrot(q, [shape[i * 3], shape[i * 3 + 1], shape[i * 3 + 2]]), s), t), i * 3); return out; };

/** Limits for accepting a stereo pair as one hand. */
export const STEREO_LIMITS = { maxGap: 0.02, minDepth: 0.08, maxDepth: 1.5, minScale: 0.6, maxScale: 1.6 };

/** Triangulated landmarks of two observations and how well the rays meet. */
export function triangulateHand(rig: StereoRig, a: EyeHand, b: EyeHand): { P: Float32Array; ok: Uint8Array; gap: number; depth: number } {
  const oa = originInCam0(rig, a.cam), ob = originInCam0(rig, b.cam);
  const P = new Float32Array(LANDMARKS * 3), ok = new Uint8Array(LANDMARKS), gaps: number[] = [];
  for (let i = 0; i < LANDMARKS; i++) {
    const da = dirToCam0(rig, a.cam, [a.rays[i * 3], a.rays[i * 3 + 1], a.rays[i * 3 + 2]]), db = dirToCam0(rig, b.cam, [b.rays[i * 3], b.rays[i * 3 + 1], b.rays[i * 3 + 2]]);
    const r = triangulate(oa, da, ob, db);
    if (!r || r.s <= 0 || r.t <= 0) continue;
    P.set(r.p, i * 3); ok[i] = 1; gaps.push(r.gap);
  }
  return { P, ok, gap: gaps.length >= 8 ? median(gaps) : Infinity, depth: ok[0] ? len([P[0], P[1], P[2]]) : NaN };
}

/**
 * A hand from both eyes, or null when the two observations do not meet in space like one hand.
 *
 * What each source is good for, measured on the sample take (hands ~0.5 m away, 59 mm baseline): the
 * landmark pixels are good to a couple of pixels, which is ~1 mm across the line of sight but ~15-20 mm
 * along it once triangulated; the model's shape is consistent in depth but its size wanders. So:
 * the shape is turned onto the triangulated points (rotation from all 21, which averages the depth noise),
 * sized by how wide the hand is across the line of sight, and then every landmark is moved sideways onto
 * its triangulated line of sight. Across the view the result follows the pixels; in depth it follows the shape.
 */
export function fuseStereo(rig: StereoRig, a: EyeHand, b: EyeHand, side: Side): Hand | null {
  const tri = triangulateHand(rig, a, b);
  if (!(tri.gap <= STEREO_LIMITS.maxGap)) return null;
  // the shape both eyes agree on, weighted by how sure each was
  const sa = shapeInCam0(rig, a), sb = shapeInCam0(rig, b), wa = a.score / (a.score + b.score || 1);
  const shape = new Float32Array(LANDMARKS * 3);
  for (let i = 0; i < shape.length; i++) shape[i] = wa * sa[i] + (1 - wa) * sb[i];
  const w = Array.from(tri.ok);
  const q = fitSimilarity(shape, tri.P, w, true).q;
  // centroids over the triangulated landmarks; the line of sight runs from between the eyes to the hand
  const eyes = mul(add(originInCam0(rig, a.cam), originInCam0(rig, b.cam)), 0.5);
  const R = new Float32Array(LANDMARKS * 3), cA: V3 = [0, 0, 0], cB: V3 = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < LANDMARKS; i++) {
    R.set(qrot(q, [shape[i * 3], shape[i * 3 + 1], shape[i * 3 + 2]]), i * 3);
    if (!tri.ok[i]) continue;
    n++;
    for (let k = 0; k < 3; k++) { cA[k] += R[i * 3 + k]; cB[k] += tri.P[i * 3 + k]; }
  }
  for (let k = 0; k < 3; k++) { cA[k] /= n; cB[k] /= n; }
  const sight = sub(cB, eyes), sl = len(sight) || 1;
  const across = (v: V3): V3 => { const d = (v[0] * sight[0] + v[1] * sight[1] + v[2] * sight[2]) / (sl * sl); return [v[0] - d * sight[0], v[1] - d * sight[1], v[2] - d * sight[2]]; };
  let num = 0, den = 0;
  for (let i = 0; i < LANDMARKS; i++) {
    if (!tri.ok[i]) continue;
    const p = across([R[i * 3] - cA[0], R[i * 3 + 1] - cA[1], R[i * 3 + 2] - cA[2]]), t = across([tri.P[i * 3] - cB[0], tri.P[i * 3 + 1] - cB[1], tri.P[i * 3 + 2] - cB[2]]);
    num += p[0] * t[0] + p[1] * t[1] + p[2] * t[2]; den += p[0] * p[0] + p[1] * p[1] + p[2] * p[2];
  }
  const s = den > 0 ? num / den : 1;
  if (!(s >= STEREO_LIMITS.minScale && s <= STEREO_LIMITS.maxScale)) return null;
  const X = new Float32Array(LANDMARKS * 3);
  let err = 0;
  for (let i = 0; i < LANDMARKS; i++) {
    const x: V3 = [s * (R[i * 3] - cA[0]) + cB[0], s * (R[i * 3 + 1] - cA[1]) + cB[1], s * (R[i * 3 + 2] - cA[2]) + cB[2]];
    if (tri.ok[i]) {
      // keep the shape's distance along this landmark's own line of sight, take the triangulated position across it
      const p: V3 = [tri.P[i * 3], tri.P[i * 3 + 1], tri.P[i * 3 + 2]], d = sub(p, eyes), dl = len(d) || 1;
      const r = sub(x, p), along = (r[0] * d[0] + r[1] * d[1] + r[2] * d[2]) / dl;
      err += r[0] * r[0] + r[1] * r[1] + r[2] * r[2] - along * along;
      for (let k = 0; k < 3; k++) x[k] = p[k] + (along * d[k]) / dl;
    }
    X.set(x, i * 3);
  }
  const depth = len([X[0], X[1], X[2]]);
  if (!(depth >= STEREO_LIMITS.minDepth && depth <= STEREO_LIMITS.maxDepth)) return null;
  const px: Hand['px'] = [null, null];
  px[a.cam] = a.px; px[b.cam] = b.px;
  return { side, X, px, stereo: true, gap: tri.gap, fit: Math.sqrt(Math.max(0, err) / Math.max(1, n)), scale: s, depth, score: Math.min(a.score, b.score) };
}

/** A hand from one eye: the model's shape, placed at the distance where it looks as large as it does. */
export function fuseMono(rig: StereoRig, e: EyeHand, side: Side): Hand | null {
  const shape = shapeInCam0(rig, e), rays = new Float32Array(LANDMARKS * 3), o = originInCam0(rig, e.cam);
  for (let i = 0; i < LANDMARKS; i++) rays.set(dirToCam0(rig, e.cam, [e.rays[i * 3], e.rays[i * 3 + 1], e.rays[i * 3 + 2]]), i * 3);
  const t = placeOnRays(shape, rays, o);
  if (!t.every(Number.isFinite)) return null;
  const X = apply(shape, [0, 0, 0, 1], 1, t);
  const depth = len(sub([X[0], X[1], X[2]], o));
  if (!(depth >= STEREO_LIMITS.minDepth && depth <= STEREO_LIMITS.maxDepth)) return null;
  const px: Hand['px'] = [null, null];
  px[e.cam] = e.px;
  return { side, X, px, stereo: false, gap: NaN, fit: NaN, scale: 1, depth, score: e.score * 0.6 };
}

/**
 * Which hand a set of 21 landmarks is, from its own shape: fingers and thumb curl towards the palm, and the
 * palm side of (index knuckle - wrist) x (little finger knuckle - wrist) differs between the two hands.
 * Positive = right hand, negative = left; near zero (a flat hand) = cannot tell. Any right-handed frame.
 */
export function chirality(X: ArrayLike<number>): number {
  const P = (i: number): V3 => [X[i * 3], X[i * 3 + 1], X[i * 3 + 2]];
  const w = P(0), a = sub(P(5), w), b = sub(P(17), w);
  let n: V3 = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const nn = len(n) || 1;
  n = [n[0] / nn, n[1] / nn, n[2] / nn];
  let s = 0;
  for (const [mcp, tip] of [[5, 8], [9, 12], [13, 16], [17, 20]]) { const d = sub(P(tip), P(mcp)); s += (d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / (len(d) || 1); }
  const th = sub(P(4), P(5)); // the thumb tip sits on the palm side of the index knuckle
  s += (th[0] * n[0] + th[1] * n[1] + th[2] * n[2]) / (len(th) || 1);
  return s / 5;
}
