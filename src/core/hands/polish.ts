// TRACIN finger motion polished with the hands tracked in the EGO pictures.
//
// Only the 15 finger bones of each hand change. Their rotations are relative to the palm, so nothing here
// depends on where the EGO camera sits on the head: the two takes only have to be aligned in time.
//
// Two ways of combining the two sources:
//
// 'blend' (default) treats every finger angle as one smooth signal that both sources tell something about.
//   - EGO measures it at ~30 Hz, each measurement with its own uncertainty: larger when only one eye saw the
//     hand, when the model was unsure, when the retargeting had to bend the finger back into its limits, and
//     when the angle moves the finger towards or away from the camera rather than across the view.
//   - TRACIN is known at every 60 Hz slot. How much it says about each angle is measured on the take itself
//     (where EGO sees that angle well): the gain is high for angles TRACIN tracks and zero for angles where
//     the two do not move together. That makes "TRACIN as EGO would have seen it".
//   - A Kalman smoother (smoother.ts) joins the two: EGO's jitter is averaged out by as much as the signal's
//     own smoothness allows, holes in EGO are bridged, and where EGO loses the hand the fingers follow
//     calibrated TRACIN first and then, after `holdSec` + `fadeSec`, plain TRACIN.
//   - What landmarks cannot show (the roll of a bone about its own length) is always TRACIN's.
// 'swap' is the first version, kept for comparison: where EGO has the hand its finger rotations replace
//   TRACIN's, with a short cross-fade at the ends of each stretch.
import { BoneBasis, dofsToQuat, fingerBasis, quatToDofs, swingsForDirs } from './dof';
import { Side } from './fuse';
import { Quat, qconj, qmul, qrot, qslerp, unit } from './geometry';
import { FINGER_BONE, FINGER_BONES, HAND_BONE, retargetFingers } from './retarget';
import { maternLength, smoothMatern32 } from './smoother';
import type { FrameHands } from './tracker';

const BONES = 55;
const PARENTS = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 5, 9, 10, 11, 12, 13, 14, 12, 16, 17, 12, 19, 20, 12, 22, 23, 12, 25, 26, 5, 28, 29, 30,
  31, 32, 33, 31, 35, 36, 31, 38, 39, 31, 41, 42, 31, 44, 45, 1, 47, 48, 49, 1, 51, 52, 53];
/** hand flags of a slot / motion record (TRACIN FLAGS) */
const HAND_VALID: Record<Side, number> = { left: 16, right: 32 };
/** first landmark of each finger (wrist 0, then 4 per finger) */
const FINGER_LM = [1, 5, 9, 13, 17];
/** swing angles per hand: 15 bones x (flex, abd) */
const ANGLES = 30;
const DEG = Math.PI / 180;
const PT = 1 / 60;

export interface PolishOptions {
  mode: 'blend' | 'swap';

  // ---- blend ----
  /**
   * What the fingers lean on around the EGO measurements: 'calibrated' = TRACIN scaled and shifted the way
   * it relates to EGO on this take; 'tracin' = TRACIN as it is; 'mean' = the take's typical EGO pose.
   */
  prior: 'calibrated' | 'tracin' | 'mean';
  /** after EGO loses the hand, the fingers stay with calibrated TRACIN for this long (seconds) ... */
  holdSec: number;
  /** ... and then go over to plain TRACIN during this long */
  fadeSec: number;
  /** frames a hand must be seen well before TRACIN is calibrated against it; below that TRACIN is taken as it is */
  minCalibrationFrames: number;
  /** how much noisier (standard deviation) an EGO angle is when it moves the finger along the line of sight */
  depthNoise: number;
  /** EGO measurements further than this many standard deviations from what is expected count for less */
  gate: number;

  // ---- swap ----
  /** EGO hands below this confidence are not used */
  minScore: number;
  /** use hands that only one eye saw (their distance is a guess, their finger pose is still the model's) */
  useMono: boolean;
  /** an EGO hand whose retargeting had to clamp more than this share of its bending joints is not used */
  maxClamped: number;
  /** longest hole between two usable EGO frames that is bridged by interpolation, seconds */
  maxGapSec: number;
  /** the EGO fingers fade in and out over this many slots at the ends of a stretch */
  rampSlots: number;
  /** smoothing over EGO frames: standard deviation of the Gaussian window in frames (0 = none) */
  smoothFrames: number;
}
export const POLISH_DEFAULTS: PolishOptions = {
  mode: 'blend', prior: 'calibrated', holdSec: 0.5, fadeSec: 2, minCalibrationFrames: 150, depthNoise: 2.5, gate: 3,
  minScore: 0.5, useMono: true, maxClamped: 0.25, maxGapSec: 0.12, rampSlots: 8, smoothFrames: 1,
};

export interface PolishInput {
  slotCount: number;
  /** take rotations per slot (55 x 4, parent-relative, bone 1 in the world; NaN without a pose) */
  rot: Float32Array;
  /** world joint positions per slot (55 x 3; NaN without a pose) */
  joints: Float32Array;
  /** skeleton offsets (55 x 3) */
  offsets: Float32Array;
  /** time of every EGO frame on the TRACIN axis, seconds (slot k is at k / 60), ascending */
  egoTime: ArrayLike<number>;
  hands: (FrameHands | null)[];
}

/** What the blend learned about one hand on this take, per swing angle (15 bones x flex, abd). */
export interface BlendInfo {
  /** frames whose hand was good enough to calibrate against */
  frames: number;
  /** how much of TRACIN's movement of each angle is used (0 = none, 1 = as it is) */
  gain: Float32Array;
  /** correlation between TRACIN and EGO for each angle on this take (NaN when not calibrated) */
  correlation: Float32Array;
  /** EGO's typical value minus TRACIN's, radians */
  offset: Float32Array;
  /** frame-to-frame noise of EGO's angle, radians (standard deviation) */
  noise: Float32Array;
  /** how far EGO strays from calibrated TRACIN, radians (standard deviation), and over what time it does (seconds) */
  spread: Float32Array;
  length: Float32Array;
}

export interface PolishResult {
  /** like PolishInput.rot, with the finger bones polished */
  rot: Float32Array;
  /** like PolishInput.joints, with the finger joints moved accordingly */
  joints: Float32Array;
  /** per slot how much the finger pose rests on EGO, 0..1 (0 = the take's own fingers, untouched) */
  weight: Record<Side, Float32Array>;
  stats: Record<Side, { /** EGO frames with a usable hand / with a hand at all */ usable: number; seen: number; /** slots with a pose whose fingers are fully / partly EGO's */ full: number; partial: number }> & { slotsWithPose: number };
  /** blend mode only */
  blend?: Record<Side, BlendInfo>;
}

const get = (a: ArrayLike<number>, o: number): Quat => [a[o], a[o + 1], a[o + 2], a[o + 3]];
const angleBetween = (a: Quat, b: Quat) => 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3])));
/** The bones of the hand in the order their rotations are stored per frame. */
const fingerBones = (side: Side) => FINGER_BONE[side].flatMap((b) => [b, b + 1, b + 2]);

export function polishFingers(input: PolishInput, options: Partial<PolishOptions> = {}): PolishResult {
  const o = { ...POLISH_DEFAULTS, ...options };
  return o.mode === 'swap' ? swapFingers(input, o) : blendFingers(input, o);
}

// ---- blend ----

interface EgoAngles {
  /** per EGO frame: the 30 swing angles as EGO saw them, in the same terms as TRACIN's (its bone rolls included); null without a hand */
  y: (Float32Array | null)[];
  /** per EGO frame: how many times EGO's usual noise variance each angle has */
  mult: (Float32Array | null)[];
  /** per EGO frame: TRACIN's own 30 swing angles at that instant */
  at: (Float32Array | null)[];
  /** per EGO frame: 1 when the hand is good enough to count as "EGO has the hand" */
  usable: Uint8Array;
  seen: number;
}

/** TRACIN's finger rotations of one hand per slot as [flex, abd, twist] per bone (slots x 45), and which slots have a pose. */
function takeAngles(input: PolishInput, basis: BoneBasis[]): { dofs: Float32Array; has: Uint8Array } {
  const n = input.slotCount, dofs = new Float32Array(n * 45), has = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    if (Number.isNaN(input.rot[k * BONES * 4 + 4])) continue;
    has[k] = 1;
    for (let i = 0; i < FINGER_BONES; i++) dofs.set(quatToDofs(input.rot, (k * BONES + basis[i].bone) * 4, basis[i]), k * 45 + i * 3);
  }
  return { dofs, has };
}

/** What EGO says about one hand's swing angles on every frame, with how far each is to be trusted. */
export function egoAngles(input: PolishInput, side: Side, basis: BoneBasis[], take: { dofs: Float32Array; has: Uint8Array }, o: PolishOptions): EgoAngles {
  const m = input.hands.length, n = input.slotCount;
  const out: EgoAngles = { y: new Array(m).fill(null), mult: new Array(m).fill(null), at: new Array(m).fill(null), usable: new Uint8Array(m), seen: 0 };
  const twists = new Float32Array(FINGER_BONES), sight = new Float32Array(FINGER_BONES * 3), along = new Float32Array(ANGLES), k2 = o.depthNoise * o.depthNoise - 1;
  for (let f = 0; f < m; f++) {
    const h = input.hands[f]?.[side];
    if (!h) continue;
    out.seen++;
    if (!(h.score >= 0.2)) continue;
    const ks = input.egoTime[f] / PT, k0 = Math.floor(ks), k1 = Math.min(n - 1, k0 + 1), u = ks - k0;
    if (k0 < 0 || k0 >= n || !take.has[k0] || !take.has[k1]) continue; // no TRACIN pose to hold it against
    const fit = retargetFingers(h.X, side, input.offsets);
    if (fit.clamped > 0.5) continue; // most joints bend the wrong way: these landmarks are not this hand
    // the hand as a whole: one eye only, an unsure model, a palm that does not fit
    const hand = (h.stereo ? 1 : 4) * Math.max(1, (0.8 / h.score) ** 4) * (fit.palmError > 0.35 ? 9 : 1);
    const at = new Float32Array(ANGLES), toHand = qconj(fit.hand);
    for (let i = 0; i < FINGER_BONES; i++) {
      const a = k0 * 45 + i * 3, b = k1 * 45 + i * 3;
      at[i * 2] = take.dofs[a] + u * (take.dofs[b] - take.dofs[a]);
      at[i * 2 + 1] = take.dofs[a + 1] + u * (take.dofs[b + 1] - take.dofs[a + 1]);
      twists[i] = take.dofs[a + 2] + u * (take.dofs[b + 2] - take.dofs[a + 2]);
      const lm = FINGER_LM[(i / 3) | 0] + (i % 3);
      sight.set(qrot(toHand, unit([h.X[lm * 3], h.X[lm * 3 + 1], h.X[lm * 3 + 2]])), i * 3);
    }
    const y = swingsForDirs(fit.dirs, twists, basis, sight, along), mult = new Float32Array(ANGLES);
    for (let j = 0; j < ANGLES; j++) mult[j] = hand * (fit.clampedFingers[(j / 6) | 0] ? 25 : 1) * (1 + along[j] * k2);
    out.y[f] = y; out.mult[f] = mult; out.at[f] = at;
    out.usable[f] = hand <= 4 ? 1 : 0;
  }
  return out;
}

const smoothstep = (x: number) => { const v = Math.max(0, Math.min(1, x)); return v * v * (3 - 2 * v); };

function blendFingers(input: PolishInput, o: PolishOptions): PolishResult {
  const n = input.slotCount, m = input.hands.length, T = input.egoTime;
  const rot = input.rot.slice(), joints = input.joints.slice();
  const weight = { left: new Float32Array(n), right: new Float32Array(n) };
  const stats: any = { slotsWithPose: 0 };
  for (let k = 0; k < n; k++) if (!Number.isNaN(input.rot[k * BONES * 4 + 4])) stats.slotsWithPose++;
  const blend: any = {};
  const period = m > 1 ? (T[m - 1] - T[0]) / (m - 1) : 1 / 30;

  for (const side of ['left', 'right'] as Side[]) {
    const basis = fingerBasis(side, input.offsets), take = takeAngles(input, basis);
    const ego = egoAngles(input, side, basis, take, o);
    const info: BlendInfo = { frames: 0, gain: new Float32Array(ANGLES), correlation: new Float32Array(ANGLES).fill(NaN), offset: new Float32Array(ANGLES), noise: new Float32Array(ANGLES), spread: new Float32Array(ANGLES), length: new Float32Array(ANGLES) };
    let usable = 0;
    for (let f = 0; f < m; f++) if (ego.usable[f]) usable++;
    info.frames = usable;

    // one timeline of slots and EGO frames, in time order
    const withHand: number[] = [];
    for (let f = 0; f < m; f++) if (ego.y[f]) withHand.push(f);
    const events = n + withHand.length, et = new Float64Array(events), slotAt = new Int32Array(n), frameAt = new Int32Array(withHand.length);
    for (let k = 0, i = 0, e = 0; e < events; e++) {
      if (i < withHand.length && (k >= n || T[withHand[i]] <= k * PT)) { et[e] = T[withHand[i]]; frameAt[i++] = e; }
      else { et[e] = k * PT; slotAt[k++] = e; }
    }
    // how long ago, or how soon, EGO had the hand: 1 within holdSec of a usable frame, 0 beyond holdSec + fadeSec
    const near = new Float32Array(n);
    {
      const times: number[] = [];
      for (let f = 0; f < m; f++) if (ego.usable[f]) times.push(T[f]);
      for (let k = 0, i = 0; k < n; k++) {
        const t = k * PT;
        while (i < times.length && times[i] < t) i++;
        const d = Math.min(i < times.length ? times[i] - t : Infinity, i > 0 ? t - times[i - 1] : Infinity);
        near[k] = d <= o.holdSec ? 1 : o.fadeSec > 0 ? smoothstep(1 - (d - o.holdSec) / o.fadeSec) : 0;
      }
    }

    const change = new Float32Array(n * ANGLES), evidence = new Float32Array(n);
    const z = new Float64Array(events), r = new Float64Array(events);
    for (let j = 0; j < ANGLES; j++) {
      const bone = (j / 2) | 0, c = j % 2;
      // ---- how TRACIN relates to EGO for this angle, where EGO sees it well ----
      let cnt = 0, st = 0, se = 0, stt = 0, see = 0, ste = 0;
      for (const f of withHand) {
        if (!ego.usable[f] || ego.mult[f]![j] > 3) continue;
        const t = ego.at[f]![j], e = ego.y[f]![j];
        cnt++; st += t; se += e; stt += t * t; see += e * e; ste += t * e;
      }
      let gain = 1, tMean = 0, level = 0, calibrated = false;
      if (cnt >= o.minCalibrationFrames) {
        tMean = st / cnt;
        const eMean = se / cnt, vt = stt / cnt - tMean * tMean, ve = see / cnt - eMean * eMean, cov = ste / cnt - tMean * eMean;
        const corr = vt > 1e-9 && ve > 1e-9 ? cov / Math.sqrt(vt * ve) : 0;
        info.correlation[j] = corr;
        calibrated = o.prior !== 'tracin';
        if (o.prior === 'calibrated') gain = vt > 1e-9 ? Math.max(0, Math.min(1.2, cov / vt)) * smoothstep((corr - 0.15) / 0.2) : 0;
        else if (o.prior === 'mean') gain = 0;
        level = calibrated ? eMean : tMean;
      }
      // the angle EGO is expected to show when TRACIN shows `t`
      const expect = (t: number) => (calibrated ? level + gain * (t - tMean) : t);
      info.gain[j] = gain; info.offset[j] = calibrated ? level - tMean : 0;

      // ---- how EGO scatters around that: its own frame-to-frame noise, and the slower part that is signal ----
      let noise = 5 * DEG, spread = 15 * DEG, length = 0.3;
      if (cnt >= o.minCalibrationFrames) {
        let s1 = 0, s2 = 0, d1 = 0, n1 = 0, c6 = 0, n6 = 0;
        const res = (f: number) => ego.y[f]![j] - expect(ego.at[f]![j]);
        const good = (f: number) => f >= 0 && f < m && !!ego.y[f] && !!ego.usable[f] && ego.mult[f]![j] <= 3;
        for (const f of withHand) {
          if (!good(f)) continue;
          const e = res(f);
          s1 += e; s2 += e * e;
          if (good(f + 1) && T[f + 1] - T[f] < 1.5 * period) { d1 += (res(f + 1) - e) ** 2; n1++; }
          if (good(f + 6)) { c6 += e * res(f + 6); n6++; }
        }
        const mean = s1 / cnt, total = Math.max(1e-8, s2 / cnt - mean * mean);
        const nv = n1 > 20 ? Math.max((1 * DEG) ** 2, Math.min(0.9 * total, d1 / n1 / 2)) : Math.min(total, (5 * DEG) ** 2);
        const sv = Math.max((0.5 * DEG) ** 2, total - nv);
        noise = Math.sqrt(nv); spread = Math.sqrt(sv);
        if (n6 > 20) length = Math.max(0.08, Math.min(1.2, maternLength(Math.max(0.05, Math.min(0.95, (c6 / n6 - mean * mean) / sv)), 6 * period)));
      }
      info.noise[j] = noise; info.spread[j] = spread; info.length[j] = length;

      // ---- the difference between EGO and what was expected, as one smooth signal over the whole take ----
      z.fill(NaN);
      withHand.forEach((f, i) => { z[frameAt[i]] = ego.y[f]![j] - expect(ego.at[f]![j]); r[frameAt[i]] = noise * noise * ego.mult[f]![j]; });
      const s = smoothMatern32(et, z, r, spread, length, o.gate);
      for (let k = 0; k < n; k++) {
        if (!take.has[k]) continue;
        const t = take.dofs[k * 45 + bone * 3 + c], e = slotAt[k];
        change[k * ANGLES + j] = near[k] * (expect(t) - t) + s.mean[e];
        evidence[k] += (1 - Math.min(1, s.variance[e] / (spread * spread))) / ANGLES;
      }
    }

    // ---- back to rotations: fused swing, TRACIN's own roll ----
    const w = weight[side];
    let full = 0, partial = 0;
    for (let k = 0; k < n; k++) {
      if (!take.has[k]) continue;
      const wk = Math.max(near[k], Math.min(1, evidence[k]));
      if (wk < 1e-3) continue; // nothing known from EGO here: the take's own fingers, bit for bit
      w[k] = wk;
      if (wk >= 0.999) full++; else partial++;
      for (let i = 0; i < FINGER_BONES; i++) {
        const d = k * 45 + i * 3;
        rot.set(dofsToQuat(take.dofs[d] + change[k * ANGLES + i * 2], take.dofs[d + 1] + change[k * ANGLES + i * 2 + 1], take.dofs[d + 2], basis[i]), (k * BONES + basis[i].bone) * 4);
      }
      moveFingerJoints(rot, joints, input.offsets, k, side);
    }
    stats[side] = { usable, seen: ego.seen, full, partial };
    blend[side] = info;
  }
  return { rot, joints, weight, stats, blend };
}

// ---- swap ----

/** Finger rotations of one side per EGO frame (15 x 4 each), or null where there is no usable hand. */
function egoFingers(input: PolishInput, side: Side, o: PolishOptions): { q: (Float32Array | null)[]; seen: number; usable: number } {
  const n = input.hands.length;
  const q: (Float32Array | null)[] = new Array(n).fill(null);
  let seen = 0;
  for (let f = 0; f < n; f++) {
    const h = input.hands[f]?.[side];
    if (!h) continue;
    seen++;
    if (h.score < o.minScore || (!h.stereo && !o.useMono)) continue;
    const r = retargetFingers(h.X, side, input.offsets);
    if (r.clamped > o.maxClamped || !(r.palmError < 0.6)) continue;
    q[f] = r.local;
  }
  // a frame that jumps away from both neighbours, which agree with each other, is a mistake of the model
  const far = (a: Float32Array, b: Float32Array, lim: number) => { for (let k = 0; k < FINGER_BONES; k++) if (angleBetween(get(a, k * 4), get(b, k * 4)) > lim) return true; return false; };
  const drop: number[] = [];
  for (let f = 1; f + 1 < n; f++) { const a = q[f - 1], b = q[f], c = q[f + 1]; if (a && b && c && !far(a, c, 0.45) && far(a, b, 0.9) && far(c, b, 0.9)) drop.push(f); }
  for (const f of drop) q[f] = null;
  let usable = 0;
  for (const x of q) if (x) usable++;
  if (!(o.smoothFrames > 0)) return { q, seen, usable };
  // zero-phase smoothing: a Gaussian window over the usable frames next to each frame
  const R = Math.max(1, Math.ceil(o.smoothFrames * 2)), out: (Float32Array | null)[] = new Array(n).fill(null);
  for (let f = 0; f < n; f++) {
    const c = q[f];
    if (!c) continue;
    const s = new Float32Array(FINGER_BONES * 4);
    for (let d = -R; d <= R; d++) {
      const x = f + d >= 0 && f + d < n ? q[f + d] : null;
      if (!x || Math.abs(input.egoTime[f + d] - input.egoTime[f]) > o.maxGapSec) continue;
      const w = Math.exp(-0.5 * (d / o.smoothFrames) ** 2);
      for (let k = 0; k < FINGER_BONES; k++) {
        const dotp = c[k * 4] * x[k * 4] + c[k * 4 + 1] * x[k * 4 + 1] + c[k * 4 + 2] * x[k * 4 + 2] + c[k * 4 + 3] * x[k * 4 + 3], sg = dotp < 0 ? -w : w;
        for (let i = 0; i < 4; i++) s[k * 4 + i] += sg * x[k * 4 + i];
      }
    }
    for (let k = 0; k < FINGER_BONES; k++) { const mag = Math.hypot(s[k * 4], s[k * 4 + 1], s[k * 4 + 2], s[k * 4 + 3]) || 1; for (let i = 0; i < 4; i++) s[k * 4 + i] /= mag; }
    out[f] = s;
  }
  return { q: out, seen, usable };
}

function swapFingers(input: PolishInput, o: PolishOptions): PolishResult {
  const n = input.slotCount;
  const rot = input.rot.slice(), joints = input.joints.slice();
  const weight = { left: new Float32Array(n), right: new Float32Array(n) };
  const stats: any = { slotsWithPose: 0 };
  for (let k = 0; k < n; k++) if (!Number.isNaN(input.rot[k * BONES * 4 + 4])) stats.slotsWithPose++;
  const T = input.egoTime, m = input.hands.length;

  for (const side of ['left', 'right'] as Side[]) {
    const { q, seen, usable } = egoFingers(input, side, o);
    // per slot: the EGO fingers at the slot's time, from the usable frames before and after it
    const ego: (Float32Array | null)[] = new Array(n).fill(null);
    let f = 0, before = -1;
    for (let k = 0; k < n; k++) {
      const t = k * PT;
      while (f < m && T[f] <= t) { if (q[f]) before = f; f++; }
      let after = -1;
      for (let j = f; j < m && T[j] - t <= o.maxGapSec; j++) if (q[j]) { after = j; break; }
      const a = before >= 0 && t - T[before] <= o.maxGapSec ? before : -1;
      if (a >= 0 && after >= 0 && T[after] - T[a] <= o.maxGapSec) {
        const u = (t - T[a]) / (T[after] - T[a]), out = new Float32Array(FINGER_BONES * 4);
        for (let b = 0; b < FINGER_BONES; b++) out.set(qslerp(get(q[a]!, b * 4), get(q[after]!, b * 4), u), b * 4);
        ego[k] = out;
      } else if (a >= 0 && t - T[a] <= PT) ego[k] = q[a]; // the last frame of a stretch covers its own slots
      else if (after >= 0 && T[after] - t <= PT) ego[k] = q[after];
    }
    // weight: 1 inside a stretch of slots that have EGO fingers, easing to 0 at the ends of the stretch
    // (not at the ends of the take: there is nothing to ease towards)
    const w = weight[side];
    for (let a = 0; a < n; a++) {
      if (!ego[a]) continue;
      let b = a;
      while (b + 1 < n && ego[b + 1]) b++;
      for (let k = a; k <= b; k++) {
        const edge = Math.min(a === 0 ? Infinity : k - a + 1, b === n - 1 ? Infinity : b - k + 1) / o.rampSlots;
        w[k] = smoothstep(edge);
      }
      a = b;
    }
    const bones = fingerBones(side);
    let full = 0, partial = 0;
    for (let k = 0; k < n; k++) {
      const base = k * BONES * 4;
      if (!ego[k] || w[k] <= 0 || Number.isNaN(rot[base + 4])) { w[k] = 0; continue; }
      if (w[k] >= 0.999) full++; else partial++;
      for (let i = 0; i < FINGER_BONES; i++) rot.set(qslerp(get(input.rot, base + bones[i] * 4), get(ego[k]!, i * 4), w[k]), base + bones[i] * 4);
      moveFingerJoints(rot, joints, input.offsets, k, side);
    }
    stats[side] = { usable, seen, full, partial };
  }
  return { rot, joints, weight, stats };
}

// ---- shared ----

/** World rotation of a bone in one slot, from the stored parent-relative rotations (bone 1 is stored in the world). */
function worldRotation(rot: Float32Array, slot: number, bone: number): Quat {
  const chain: number[] = [];
  for (let b = bone; b > 1; b = PARENTS[b]) chain.push(b);
  let q = get(rot, (slot * BONES + 1) * 4);
  for (let i = chain.length - 1; i >= 0; i--) q = qmul(q, get(rot, (slot * BONES + chain[i]) * 4));
  return q;
}

/** Recomputes the world positions of one hand's finger joints in one slot from its rotations (the wrist stays). */
export function moveFingerJoints(rot: Float32Array, joints: Float32Array, offsets: ArrayLike<number>, slot: number, side: Side) {
  const H = HAND_BONE[side], hand = worldRotation(rot, slot, H), J = slot * BONES * 3;
  for (const first of FINGER_BONE[side]) {
    let q = hand, parent = H;
    for (let k = 0; k < 3; k++) {
      const b = first + k;
      const d = qrot(q, [offsets[b * 3], offsets[b * 3 + 1], offsets[b * 3 + 2]]);
      for (let c = 0; c < 3; c++) joints[J + b * 3 + c] = joints[J + parent * 3 + c] + d[c];
      q = qmul(q, get(rot, (slot * BONES + b) * 4));
      parent = b;
    }
  }
}

/**
 * A motion record (FrameInfo 48 B + 989 f32) with the finger rotations of the polished sides written in.
 * `rot` is the polished 55 x 4 of that slot; `sides` says which hands were polished there. Everything else
 * in the record is left as it is. The hand-valid flag of a polished side is set.
 */
export function patchMotionPayload(payload: Uint8Array, rot: ArrayLike<number>, sides: Side[]): Uint8Array {
  if (!sides.length || payload.length < 48 + 989 * 4) return payload;
  const out = payload.slice(), dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  if (dv.getUint16(36, true) !== 989) return payload;
  let flags = dv.getUint32(28, true);
  for (const side of sides) {
    flags |= HAND_VALID[side];
    for (const b of fingerBones(side)) {
      const [x, y, z, w] = get(rot, b * 4), o = 48 + 4 * (165 + 6 * b);
      // 6D = first two columns of the rotation matrix, interleaved by row: [x.x, y.x, x.y, y.y, x.z, y.z]
      dv.setFloat32(o, 1 - 2 * (y * y + z * z), true); dv.setFloat32(o + 4, 2 * (x * y - z * w), true);
      dv.setFloat32(o + 8, 2 * (x * y + z * w), true); dv.setFloat32(o + 12, 1 - 2 * (x * x + z * z), true);
      dv.setFloat32(o + 16, 2 * (x * z - y * w), true); dv.setFloat32(o + 20, 2 * (y * z + x * w), true);
    }
  }
  dv.setUint32(28, flags >>> 0, true);
  return out;
}
