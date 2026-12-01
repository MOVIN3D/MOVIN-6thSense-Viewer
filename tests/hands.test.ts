// Hand tracking maths: fisheye model, virtual views, triangulation, stereo fusion and finger retargeting.
import { describe, expect, it } from 'vitest';
import { FisheyeCamera, Quat, V3, add, fitRotation, fitSimilarity, inCam, lookAtView, mv, placeOnRays, projectFisheye, projectView, qFromAxisAngle, qrot, renderView, rigFromCalibration, triangulate, unit, unprojectFisheye, viewRay } from '../src/core/hands/geometry';
import { EyeHand, chirality, fuseMono, fuseStereo, triangulateHand } from '../src/core/hands/fuse';
import { FINGER_BONE, fingersToLandmarks, retargetFingers } from '../src/core/hands/retarget';

// the calibration of the sample camera (device 1690CC)
const CAL = {
  image_size: [1920, 1200], distortion_model: 'kannala_brandt',
  cam0: { K: [[837.6373637383274, 0, 972.243461956785], [0, 836.8082391960944, 612.8941170486908], [0, 0, 1]], dist: [-0.036761653841921635, 0.00019427219150023033, -0.0035565358120089275, 0.0005205222504355266], position: 'right' },
  cam1: { K: [[836.9144974188722, 0, 988.9158066583295], [0, 836.1469398427174, 625.2069551251443], [0, 0, 1]], dist: [-0.035909824894011504, -0.0040122706475483015, 0.0007259689868934021, -0.0008522244813231072], position: 'left' },
  stereo: { R: [[0.999960744095297, -1.2533008477366736e-05, -0.008860593168876978], [-8.1440299451643e-05, 0.9999437587198674, -0.010605317753905259], [0.008860227754312139, 0.010605623041923612, 0.9999045040022744]], T: [0.0592067488752102, -0.0016217296428097105, 0.00033162392591168377] },
};
const rig = rigFromCalibration(CAL)!;

// skeleton offsets of the sample take's hands (metres); the left hand mirrors the right in x
const OFF = new Float32Array(55 * 3);
const RIGHT: Record<number, V3> = {
  13: [-0.0417, -0.0201, 0.0277], 14: [-0.0171, 0.0018, 0.0273], 15: [-0.0209, -0.0047, 0.017],
  16: [-0.1061, -0.0086, 0.0211], 17: [-0.0333, 0.0016, 0.0037], 18: [-0.0235, -0.0027, -0.0002],
  19: [-0.1142, -0.0059, -0.004], 20: [-0.0318, 0.0004, -0.0044], 21: [-0.0244, -0.0025, -0.0044],
  22: [-0.1019, -0.0089, -0.0289], 23: [-0.0296, 0.0006, -0.0051], 24: [-0.0239, -0.0023, -0.0068],
  25: [-0.0881, -0.0147, -0.0465], 26: [-0.017, -0.0017, -0.012], 27: [-0.0167, -0.002, -0.0112],
};
for (const [b, o] of Object.entries(RIGHT)) { OFF.set(o, Number(b) * 3); OFF.set([-o[0], o[1], o[2]], (Number(b) + 19) * 3); }

let seed = 7;
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const randomQuat = (maxAngle = Math.PI): Quat => qFromAxisAngle([rnd() - 0.5, rnd() - 0.5, rnd() - 0.5], (rnd() * 2 - 1) * maxAngle);
const O = (b: number): V3 => [OFF[b * 3], OFF[b * 3 + 1], OFF[b * 3 + 2]];
const crossV = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

describe('fisheye camera', () => {
  it('projects and unprojects consistently across the field of view', () => {
    const px = [0, 0];
    for (const [u, v] of [[972, 612], [100, 100], [1900, 1190], [30, 600], [960, 20]]) {
      const r = unprojectFisheye(rig.cam0, u, v);
      expect(projectFisheye(rig.cam0, r[0] * 0.4, r[1] * 0.4, r[2] * 0.4, px)).toBe(true);
      expect(px[0]).toBeCloseTo(u, 6);
      expect(px[1]).toBeCloseTo(v, 6);
    }
    // straight ahead lands on the principal point
    projectFisheye(rig.cam0, 0, 0, 1, px);
    expect(px).toEqual([rig.cam0.cx, rig.cam0.cy]);
    // the left edge of the picture is about 60 degrees off axis (the lens covers ~121 degrees across)
    const edge = unprojectFisheye(rig.cam0, 0, rig.cam0.cy);
    expect((Math.acos(edge[2]) * 180) / Math.PI).toBeGreaterThan(55);
    expect((Math.acos(edge[2]) * 180) / Math.PI).toBeLessThan(75);
  });

  it('cuts a pinhole view whose pixels look where the view says', () => {
    // picture: red = column / 8, green = row / 8 (smooth, so bilinear sampling is exact enough)
    const cam: FisheyeCamera = rig.cam0, x0 = 160, W = 4000, H = 1200;
    const data = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; data[o] = (x - x0) / 8; data[o + 1] = y / 8; data[o + 3] = 255; }
    const dir = unprojectFisheye(cam, 1400, 800);
    for (const flip of [false, true]) {
      const view = lookAtView(dir, (50 * Math.PI) / 180, 65, flip);
      const out = new Uint8ClampedArray(65 * 65 * 4);
      renderView({ data, width: W, height: H }, x0, cam, view, out);
      const centre = (32 * 65 + 32) * 4;
      expect(Math.abs(out[centre] - 1400 / 8)).toBeLessThanOrEqual(1);
      expect(Math.abs(out[centre + 1] - 800 / 8)).toBeLessThanOrEqual(1);
      // a pixel off centre: its ray, projected through the fisheye, is where its colour came from
      const ray = viewRay(view, 50, 12), px = [0, 0];
      projectFisheye(cam, ray[0], ray[1], ray[2], px);
      const o = (12 * 65 + 50) * 4;
      expect(Math.abs(out[o] - px[0] / 8)).toBeLessThanOrEqual(1);
      expect(Math.abs(out[o + 1] - px[1] / 8)).toBeLessThanOrEqual(1);
      // and back: the ray lands on the pixel it came from
      const back = [0, 0];
      expect(projectView(view, ray, back)).toBe(true);
      expect(back[0]).toBeCloseTo(50, 6);
      expect(back[1]).toBeCloseTo(12, 6);
    }
    // an upright view keeps "right" on the right; a flipped one turns the picture upside down
    const up = lookAtView([0, 0, 1], 1, 64), down = lookAtView([0, 0, 1], 1, 64, true);
    expect(mv(up.R, [1, 0, 0])[0]).toBeCloseTo(1, 9);
    expect(mv(down.R, [1, 0, 0])[0]).toBeCloseTo(-1, 9);
    expect(mv(down.R, [0, 1, 0])[1]).toBeCloseTo(-1, 9);
  });
});

describe('fitting', () => {
  it('triangulates a point from two rays', () => {
    const p: V3 = [0.05, 0.12, 0.4], o1: V3 = [-0.06, 0, 0];
    const r = triangulate([0, 0, 0], unit(p), o1, unit([p[0] - o1[0], p[1] - o1[1], p[2] - o1[2]]))!;
    for (let k = 0; k < 3; k++) expect(r.p[k]).toBeCloseTo(p[k], 9);
    expect(r.gap).toBeLessThan(1e-9);
    expect(triangulate([0, 0, 0], [0, 0, 1], o1, [0, 0, 1])).toBeNull();
  });

  it('recovers a rotation, a similarity and a placement on rays', () => {
    for (let trial = 0; trial < 20; trial++) {
      const q = randomQuat(), s = 0.7 + rnd() * 0.6, t: V3 = [rnd() - 0.5, rnd() - 0.5, 0.3 + rnd()];
      const a: number[] = [], b: number[] = [], c: number[] = [], rays: number[] = [];
      for (let i = 0; i < 21; i++) {
        const p: V3 = [(rnd() - 0.5) * 0.2, (rnd() - 0.5) * 0.2, (rnd() - 0.5) * 0.1];
        const r = qrot(q, p);
        a.push(...p); b.push(...r);
        c.push(...add([r[0] * s, r[1] * s, r[2] * s], t));
        rays.push(...unit(add(p, t)));
      }
      const got = fitRotation(a, b);
      expect(Math.abs(got[0] * q[0] + got[1] * q[1] + got[2] * q[2] + got[3] * q[3])).toBeCloseTo(1, 9);
      const sim = fitSimilarity(a, c, undefined, true);
      expect(sim.s).toBeCloseTo(s, 9);
      expect(sim.rms).toBeLessThan(1e-9);
      for (let k = 0; k < 3; k++) expect(sim.t[k]).toBeCloseTo(t[k], 9);
      const placed = placeOnRays(a, rays);
      for (let k = 0; k < 3; k++) expect(placed[k]).toBeCloseTo(t[k], 9);
    }
  });
});

/** A posed skeleton hand: every finger joint bent towards the palm, a random hand rotation, at `at` in the cam0 frame. */
function syntheticHand(side: 'left' | 'right', at: V3) {
  const local = new Float32Array(60);
  const n = crossV(O(FINGER_BONE[side][1]), O(FINGER_BONE[side][4]));
  const palm = unit(side === 'left' ? [-n[0], -n[1], -n[2]] : n);
  for (let f = 0; f < 5; f++) for (let k = 0; k < 3; k++) {
    const bone = FINGER_BONE[side][f] + k;
    const rest = unit(O(k < 2 ? bone + 1 : bone));
    local.set(qFromAxisAngle(unit(crossV(rest, palm)), 0.15 + rnd() * 1.1), (f * 3 + k) * 4);
  }
  const hand = randomQuat();
  const lm = fingersToLandmarks(local, hand, side, OFF);
  const X = new Float32Array(63);
  for (let i = 0; i < 21; i++) X.set(add([lm[i * 3], lm[i * 3 + 1], lm[i * 3 + 2]], at), i * 3);
  return { local, hand, X };
}

/** What a perfect hand model would report for camera `cam`; `noisePx` jitters the landmark pixels. */
function observe(X: Float32Array, cam: 0 | 1, side: 'left' | 'right', noisePx = 0): EyeHand {
  const c = cam === 0 ? rig.cam0 : rig.cam1;
  const px = new Float32Array(42), rays = new Float32Array(63), shape = new Float32Array(63);
  for (let i = 0; i < 21; i++) {
    const p = inCam(rig, cam, [X[i * 3], X[i * 3 + 1], X[i * 3 + 2]]);
    projectFisheye(c, p[0], p[1], p[2], px, i * 2);
    px[i * 2] += (rnd() - 0.5) * 2 * noisePx; px[i * 2 + 1] += (rnd() - 0.5) * 2 * noisePx;
    rays.set(unprojectFisheye(c, px[i * 2], px[i * 2 + 1]), i * 3);
    shape.set([p[0] + 3, p[1] - 2, p[2] + 1], i * 3); // the model's shape has an arbitrary origin
  }
  return { cam, px, rays, shape, side, score: 0.9 };
}

describe('stereo fusion', () => {
  it('places a hand seen by both eyes, and by one eye, where it is', () => {
    for (let trial = 0; trial < 10; trial++) {
      const { X } = syntheticHand('right', [(rnd() - 0.5) * 0.3, 0.1 + rnd() * 0.15, 0.3 + rnd() * 0.3]);
      const both = fuseStereo(rig, observe(X, 0, 'right'), observe(X, 1, 'right'), 'right')!;
      expect(both).not.toBeNull();
      expect(both.scale).toBeCloseTo(1, 4);
      for (let i = 0; i < 63; i++) expect(Math.abs(both.X[i] - X[i])).toBeLessThan(1e-4);
      for (const cam of [0, 1] as const) {
        const one = fuseMono(rig, observe(X, cam, 'right'), 'right')!;
        for (let i = 0; i < 63; i++) expect(Math.abs(one.X[i] - X[i])).toBeLessThan(1e-4);
      }
    }
  });

  it('is closer to the truth than plain triangulation when the landmark pixels are noisy', () => {
    let fused = 0, plain = 0, n = 0;
    for (let trial = 0; trial < 20; trial++) {
      const { X } = syntheticHand(trial % 2 ? 'left' : 'right', [(rnd() - 0.5) * 0.3, 0.15, 0.45 + rnd() * 0.1]);
      const a = observe(X, 0, 'left', 3), b = observe(X, 1, 'left', 3);
      const h = fuseStereo(rig, a, b, 'left')!, tri = triangulateHand(rig, a, b);
      expect(h).not.toBeNull();
      for (let i = 0; i < 21; i++) {
        fused += Math.hypot(h.X[i * 3] - X[i * 3], h.X[i * 3 + 1] - X[i * 3 + 1], h.X[i * 3 + 2] - X[i * 3 + 2]);
        plain += Math.hypot(tri.P[i * 3] - X[i * 3], tri.P[i * 3 + 1] - X[i * 3 + 1], tri.P[i * 3 + 2] - X[i * 3 + 2]);
        n++;
      }
    }
    // 3 px of noise is ~10 mm of depth per landmark at this distance; the fused hand shares one depth error
    // among its 21 landmarks instead of having 21 of them
    expect(plain / n).toBeGreaterThan(0.008);
    expect(fused / n).toBeLessThan(0.006);
    expect(fused).toBeLessThan(plain * 0.6);
  });

  it('rejects two observations that are not the same hand', () => {
    const a = syntheticHand('right', [0.1, 0.15, 0.4]).X, b = syntheticHand('right', [-0.15, 0.25, 0.4]).X;
    expect(fuseStereo(rig, observe(a, 0, 'right'), observe(b, 1, 'right'), 'right')).toBeNull();
  });

  it('tells a right hand from a left hand by its shape', () => {
    for (let trial = 0; trial < 10; trial++) {
      expect(chirality(syntheticHand('right', [0, 0, 0.4]).X)).toBeGreaterThan(0.1);
      expect(chirality(syntheticHand('left', [0, 0, 0.4]).X)).toBeLessThan(-0.1);
    }
  });
});

describe('finger retargeting', () => {
  it('returns the rotations that made the landmarks, for both hands and any hand orientation', () => {
    for (const side of ['right', 'left'] as const) for (let trial = 0; trial < 10; trial++) {
      const { local, hand, X } = syntheticHand(side, [rnd(), rnd(), rnd()]);
      const got = retargetFingers(X, side, OFF);
      expect(got.clamped).toBe(0);
      expect(got.palmError).toBeLessThan(1e-3);
      expect(Math.abs(got.hand[0] * hand[0] + got.hand[1] * hand[1] + got.hand[2] * hand[2] + got.hand[3] * hand[3])).toBeCloseTo(1, 5);
      // the retargeted skeleton shows the same landmarks
      const again = fingersToLandmarks(got.local, got.hand, side, OFF);
      for (let i = 3; i < 63; i++) expect(Math.abs(again[i] - (X[i] - X[i % 3]))).toBeLessThan(1e-4);
      // and the bending joints of the four fingers get exactly the bend that was put in
      for (let k = 3; k < 15; k++) if (k % 3 > 0) for (let c = 0; c < 4; c++) expect(got.local[k * 4 + c]).toBeCloseTo(local[k * 4 + c], 4);
    }
  });

  it('straightens fingers instead of bending them backwards when given the other hand', () => {
    const { X } = syntheticHand('right', [0, 0, 0]);
    expect(retargetFingers(X, 'left', OFF).clamped).toBeGreaterThan(0.4);
  });

  it('gives (nearly) the identity for the rest pose', () => {
    const rest = fingersToLandmarks(new Float32Array(60).map((_, i) => (i % 4 === 3 ? 1 : 0)), [0, 0, 0, 1], 'right', OFF);
    const got = retargetFingers(rest, 'right', OFF);
    expect(Math.abs(got.hand[3])).toBeCloseTo(1, 6);
    for (let k = 0; k < 15; k++) expect(Math.abs(got.local[k * 4 + 3])).toBeGreaterThan(0.999);
  });
});
