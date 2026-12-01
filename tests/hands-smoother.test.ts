// The pieces the finger blend is built from: bone rotations as swing angles plus roll, and the smoother.
import { describe, expect, it } from 'vitest';
import { dofsToQuat, fingerBasis, quatToDofs, swingsForDirs } from '../src/core/hands/dof';
import { Quat, V3, qFromAxisAngle, qmul, qrot } from '../src/core/hands/geometry';
import { maternLength, smoothMatern32 } from '../src/core/hands/smoother';

const OFF = new Float32Array(55 * 3);
const RIGHT: Record<number, V3> = {
  13: [-0.0417, -0.0201, 0.0277], 14: [-0.0171, 0.0018, 0.0273], 15: [-0.0209, -0.0047, 0.017],
  16: [-0.1061, -0.0086, 0.0211], 17: [-0.0333, 0.0016, 0.0037], 18: [-0.0235, -0.0027, -0.0002],
  19: [-0.1142, -0.0059, -0.004], 20: [-0.0318, 0.0004, -0.0044], 21: [-0.0244, -0.0025, -0.0044],
  22: [-0.1019, -0.0089, -0.0289], 23: [-0.0296, 0.0006, -0.0051], 24: [-0.0239, -0.0023, -0.0068],
  25: [-0.0881, -0.0147, -0.0465], 26: [-0.017, -0.0017, -0.012], 27: [-0.0167, -0.002, -0.0112],
};
for (const [b, o] of Object.entries(RIGHT)) { OFF.set(o, Number(b) * 3); OFF.set([-o[0], o[1], o[2]], (Number(b) + 19) * 3); }

let seed = 11;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
/** roughly normal, standard deviation 1 */
const gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * Math.sqrt(3);

describe('swing angles and roll of a bone', () => {
  it('split a rotation and put it together again, for both hands', () => {
    for (const side of ['left', 'right'] as const) {
      const basis = fingerBasis(side, OFF);
      expect(basis).toHaveLength(15);
      for (const B of basis) {
        // the three axes are at right angles
        const d = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        expect(d(B.r, B.h)).toBeCloseTo(0, 6); expect(d(B.r, B.a)).toBeCloseTo(0, 6); expect(d(B.h, B.a)).toBeCloseTo(0, 6);
        for (let trial = 0; trial < 20; trial++) {
          const flex = (rnd() - 0.3) * 2, abd = (rnd() - 0.5) * 1.2, twist = (rnd() - 0.5) * 2;
          const q = dofsToQuat(flex, abd, twist, B), back = quatToDofs(q, 0, B);
          expect(back[0]).toBeCloseTo(flex, 5); expect(back[1]).toBeCloseTo(abd, 5); expect(back[2]).toBeCloseTo(twist, 5);
          // the roll does not move the bone: it points where the swing alone points
          const a = qrot(q, B.r), b = qrot(dofsToQuat(flex, abd, 0, B), B.r);
          for (let c = 0; c < 3; c++) expect(a[c]).toBeCloseTo(b[c], 6);
        }
        // flex carries the bone towards the palm side (h = r x palm, so the bone moves along palm)
        const bent = qrot(dofsToQuat(0.5, 0, 0, B), B.r), palmward: V3 = [B.h[1] * B.r[2] - B.h[2] * B.r[1], B.h[2] * B.r[0] - B.h[0] * B.r[2], B.h[0] * B.r[1] - B.h[1] * B.r[0]];
        expect(d(bent, palmward)).toBeGreaterThan(0.4);
      }
    }
  });

  it('finds the swings that reach given bone directions through any rolls', () => {
    const basis = fingerBasis('right', OFF);
    for (let trial = 0; trial < 10; trial++) {
      // a posed chain with rolls: where its bones point
      const angles = new Float32Array(30), twists = new Float32Array(15), dirs = new Float32Array(45);
      for (let f = 0; f < 5; f++) {
        let world: Quat = [0, 0, 0, 1];
        for (let k = 0; k < 3; k++) {
          const i = f * 3 + k;
          angles[i * 2] = rnd() * 1.2; angles[i * 2 + 1] = (rnd() - 0.5) * 0.5; twists[i] = (rnd() - 0.5) * 1.4;
          world = qmul(world, dofsToQuat(angles[i * 2], angles[i * 2 + 1], twists[i], basis[i]));
          dirs.set(qrot(world, basis[i].r), i * 3);
        }
      }
      const got = swingsForDirs(dirs, twists, basis);
      for (let j = 0; j < 30; j++) expect(got[j]).toBeCloseTo(angles[j], 4);
      // with other rolls the angles differ, but the bones still point the same way
      const other = twists.map((t) => t + 0.6), again = swingsForDirs(dirs, other, basis);
      for (let f = 0; f < 5; f++) {
        let world: Quat = [0, 0, 0, 1];
        for (let k = 0; k < 3; k++) {
          const i = f * 3 + k;
          world = qmul(world, dofsToQuat(again[i * 2], again[i * 2 + 1], other[i], basis[i]));
          const d = qrot(world, basis[i].r);
          for (let c = 0; c < 3; c++) expect(d[c]).toBeCloseTo(dirs[i * 3 + c], 4);
        }
      }
    }
  });

  it('says which angles move a bone along the line of sight', () => {
    const basis = fingerBasis('right', OFF), dirs = new Float32Array(45), twists = new Float32Array(15), sight = new Float32Array(45), along = new Float32Array(30);
    for (let i = 0; i < 15; i++) dirs.set(basis[i].r, i * 3); // the rest pose
    // looking along the palm normal: bending moves the fingers towards the viewer, spreading moves them across
    for (let i = 0; i < 15; i++) { const B = basis[i]; sight.set([B.h[1] * B.r[2] - B.h[2] * B.r[1], B.h[2] * B.r[0] - B.h[0] * B.r[2], B.h[0] * B.r[1] - B.h[1] * B.r[0]], i * 3); }
    swingsForDirs(dirs, twists, basis, sight, along);
    for (let i = 0; i < 15; i++) { expect(along[i * 2]).toBeGreaterThan(0.95); expect(along[i * 2 + 1]).toBeLessThan(0.05); }
  });
});

describe('smoother', () => {
  const sigma = 0.3, length = 0.3;
  /** a smooth test signal with about that spread and time scale */
  const signal = (t: number) => 0.25 * Math.sin(2 * Math.PI * 0.6 * t) + 0.15 * Math.sin(2 * Math.PI * 1.1 * t + 1);

  it('takes the jitter out of noisy observations', () => {
    const n = 600, t = new Float64Array(n), z = new Float64Array(n), r = new Float64Array(n).fill(0.08 ** 2);
    for (let i = 0; i < n; i++) { t[i] = i / 30; z[i] = signal(t[i]) + 0.08 * gauss(); }
    const s = smoothMatern32(t, z, r, sigma, length);
    let raw = 0, smooth = 0;
    for (let i = 30; i < n - 30; i++) { raw += (z[i] - signal(t[i])) ** 2; smooth += (s.mean[i] - signal(t[i])) ** 2; }
    expect(Math.sqrt(raw / (n - 60))).toBeGreaterThan(0.07);
    expect(Math.sqrt(smooth / (n - 60))).toBeLessThan(0.045); // about half the noise that went in, for a signal this lively
    // and it says how sure it is: far less than the noise of one observation
    expect(Math.sqrt(s.variance[300])).toBeLessThan(0.05);
  });

  it('gives values between the observations, and bridges a hole', () => {
    // observations at 30 Hz with a hole of 0.25 s, estimates wanted at 60 Hz
    const t: number[] = [], z: number[] = [], r: number[] = [];
    for (let k = 0; k < 600; k++) {
      const tk = k / 60, observed = k % 2 === 0 && !(tk > 5 && tk < 5.25);
      t.push(tk); z.push(observed ? signal(tk) : NaN); r.push(1e-6);
    }
    const s = smoothMatern32(t, z, r, sigma, length);
    for (let k = 60; k < 540; k++) expect(Math.abs(s.mean[k] - signal(t[k]))).toBeLessThan(k / 60 > 4.95 && k / 60 < 5.3 ? 0.03 : 0.004);
    // inside the hole it is less sure than next to an observation
    expect(s.variance[307]).toBeGreaterThan(s.variance[241] * 5);
  });

  it('returns to zero, and to knowing nothing, far from any observation', () => {
    const t: number[] = [], z: number[] = [], r: number[] = [];
    for (let k = 0; k < 600; k++) { t.push(k / 60); z.push(k < 120 ? 0.4 : NaN); r.push(1e-4); }
    const s = smoothMatern32(t, z, r, sigma, length);
    expect(s.mean[100]).toBeCloseTo(0.4, 2);
    expect(Math.abs(s.mean[130])).toBeGreaterThan(0.2); // 0.18 s after the last one: still most of it
    expect(Math.abs(s.mean[400])).toBeLessThan(1e-3); // 4.7 s after: gone
    expect(s.variance[400]).toBeCloseTo(sigma * sigma, 4);
    // the way down is smooth: no step larger than a small part of the whole
    for (let k = 120; k < 400; k++) expect(Math.abs(s.mean[k] - s.mean[k - 1])).toBeLessThan(0.02);
  });

  it('believes a doubtful observation less, and a wild one hardly at all', () => {
    const n = 300, t = new Float64Array(n), z = new Float64Array(n), r = new Float64Array(n).fill(0.02 ** 2);
    for (let i = 0; i < n; i++) { t[i] = i / 30; z[i] = 0.1; }
    z[150] = 1.5; // a wild value
    const gated = smoothMatern32(t, z, r, sigma, length), plain = smoothMatern32(t, z, r, sigma, length, 0);
    expect(Math.abs(gated.mean[150] - 0.1)).toBeLessThan(0.02);
    expect(Math.abs(plain.mean[150] - 0.1)).toBeGreaterThan(0.1);
    // the same value marked as very noisy does no harm without the gate either
    r[150] = 100;
    expect(Math.abs(smoothMatern32(t, z, r, sigma, length, 0).mean[150] - 0.1)).toBeLessThan(0.005);
  });

  it('handles points at the same time and an empty timeline', () => {
    const s = smoothMatern32([0, 0, 0.1, 0.1, 0.2], [0.2, NaN, NaN, 0.3, NaN], [1e-6, 0, 0, 1e-6, 0], sigma, length);
    expect(s.mean[0]).toBeCloseTo(s.mean[1], 9);
    expect(s.mean[2]).toBeCloseTo(s.mean[3], 9);
    expect(s.mean[1]).toBeCloseTo(0.2, 3);
    expect(s.mean[3]).toBeCloseTo(0.3, 3);
    expect(smoothMatern32([], [], [], sigma, length).mean).toHaveLength(0);
  });

  it('finds the time scale that gives a correlation', () => {
    for (const len of [0.1, 0.3, 1]) {
      const x = (Math.sqrt(3) * 0.2) / len, rho = (1 + x) * Math.exp(-x);
      expect(maternLength(rho, 0.2)).toBeCloseTo(len, 4);
    }
  });
});
