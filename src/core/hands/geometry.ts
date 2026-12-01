// Geometry for hand tracking on the EGO stereo pair: the fisheye camera model, virtual pinhole views cut out
// of a fisheye picture, two-ray triangulation and rigid fitting. No DOM here, so it runs in the unit tests.
//
// Conventions: camera frames are OpenCV (x right, y down, z forward), metres. Matrices are row-major 3x3
// (number[9]); quaternions are [x, y, z, w]. cam0 of calibration.json is the reference frame of the rig.

export type V3 = [number, number, number];
export type M3 = number[];
export type Quat = [number, number, number, number];

export const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const mul = (a: ArrayLike<number>, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const len = (a: ArrayLike<number>) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: ArrayLike<number>): V3 => { const n = len(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
/** M v */
export const mv = (m: M3, v: ArrayLike<number>): V3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
/** Mᵀ v */
export const mtv = (m: M3, v: ArrayLike<number>): V3 => [m[0] * v[0] + m[3] * v[1] + m[6] * v[2], m[1] * v[0] + m[4] * v[1] + m[7] * v[2], m[2] * v[0] + m[5] * v[1] + m[8] * v[2]];
export const IDENTITY: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// ---- quaternions ----

export const qmul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
export const qconj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
export const qnorm = (q: Quat): Quat => { const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1; return [q[0] / n, q[1] / n, q[2] / n, q[3] / n]; };
export function qrot(q: Quat, v: ArrayLike<number>): V3 {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
}
export function qFromAxisAngle(axis: ArrayLike<number>, angle: number): Quat {
  const s = Math.sin(angle / 2), a = unit(axis);
  return [a[0] * s, a[1] * s, a[2] * s, Math.cos(angle / 2)];
}
export const qAngle = (q: Quat) => 2 * Math.acos(Math.min(1, Math.abs(q[3])));
export function qslerp(a: Quat, b: Quat, t: number): Quat {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = d < 0 ? -1 : 1;
  d = Math.abs(d);
  if (d > 0.9995) return qnorm([a[0] + t * (s * b[0] - a[0]), a[1] + t * (s * b[1] - a[1]), a[2] + t * (s * b[2] - a[2]), a[3] + t * (s * b[3] - a[3])]);
  const th = Math.acos(d), k0 = Math.sin((1 - t) * th) / Math.sin(th), k1 = (s * Math.sin(t * th)) / Math.sin(th);
  return [a[0] * k0 + b[0] * k1, a[1] * k0 + b[1] * k1, a[2] * k0 + b[2] * k1, a[3] * k0 + b[3] * k1];
}
/** The smallest rotation that turns unit vector `from` into unit vector `to`. */
export function qswing(from: ArrayLike<number>, to: ArrayLike<number>): Quat {
  const d = dot(from, to);
  if (d > 1 - 1e-9) return [0, 0, 0, 1];
  if (d < -1 + 1e-9) { // opposite: any axis perpendicular to `from`
    const p = Math.abs(from[0]) < 0.9 ? cross(from, [1, 0, 0]) : cross(from, [0, 1, 0]);
    return qFromAxisAngle(p, Math.PI);
  }
  const c = cross(from, to);
  return qnorm([c[0], c[1], c[2], 1 + d]);
}
export function qToMat(q: Quat): M3 {
  const [x, y, z, w] = q;
  return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];
}

// ---- Kannala–Brandt fisheye (OpenCV cv2.fisheye) ----

export interface FisheyeCamera { fx: number; fy: number; cx: number; cy: number; k: [number, number, number, number]; width: number; height: number }

/** Camera-frame point -> distorted pixel. False when the point is on the optical centre plane or behind it too far to image. */
export function projectFisheye(c: FisheyeCamera, x: number, y: number, z: number, out: Float32Array | number[], o = 0): boolean {
  const r = Math.hypot(x, y);
  const th = Math.atan2(r, z);
  if (th > 1.9) return false; // ~109 degrees off axis: outside any lens this model is fitted to
  const t2 = th * th;
  const thd = th * (1 + t2 * (c.k[0] + t2 * (c.k[1] + t2 * (c.k[2] + t2 * c.k[3]))));
  const s = r > 1e-12 ? thd / r : 0;
  out[o] = c.fx * x * s + c.cx;
  out[o + 1] = c.fy * y * s + c.cy;
  return true;
}

/** Distorted pixel -> unit ray in the camera frame. */
export function unprojectFisheye(c: FisheyeCamera, u: number, v: number): V3 {
  const mx = (u - c.cx) / c.fx, my = (v - c.cy) / c.fy;
  const thd = Math.hypot(mx, my);
  if (thd < 1e-12) return [0, 0, 1];
  let th = thd;
  for (let i = 0; i < 12; i++) { // Newton on th * (1 + k1 th^2 + ...) = thd
    const t2 = th * th;
    const f = th * (1 + t2 * (c.k[0] + t2 * (c.k[1] + t2 * (c.k[2] + t2 * c.k[3])))) - thd;
    const df = 1 + t2 * (3 * c.k[0] + t2 * (5 * c.k[1] + t2 * (7 * c.k[2] + t2 * 9 * c.k[3])));
    const step = f / df;
    th -= step;
    if (Math.abs(step) < 1e-12) break;
  }
  const s = Math.sin(th) / thd;
  return [mx * s, my * s, Math.cos(th)];
}

export interface StereoRig {
  cam0: FisheyeCamera;
  cam1: FisheyeCamera;
  /** X_cam1 = R · X_cam0 + T (OpenCV stereoCalibrate) */
  R: M3;
  T: V3;
  /** which eye each camera is, from calibration.json */
  eye0: 'left' | 'right';
  eye1: 'left' | 'right';
}

/** The rig of an EGO take's calibration.json, or null when it is not a Kannala–Brandt stereo calibration. */
export function rigFromCalibration(cal: any): StereoRig | null {
  if (!cal?.cam0?.K || !cal?.cam1?.K || !cal?.stereo?.R || !cal?.stereo?.T) return null;
  if (cal.distortion_model && cal.distortion_model !== 'kannala_brandt') return null;
  const [w, h] = cal.image_size ?? [1920, 1200];
  const cam = (c: any): FisheyeCamera => ({ fx: c.K[0][0], fy: c.K[1][1], cx: c.K[0][2], cy: c.K[1][2], k: [c.dist[0] ?? 0, c.dist[1] ?? 0, c.dist[2] ?? 0, c.dist[3] ?? 0], width: w, height: h });
  const eye = (c: any, d: 'left' | 'right') => (c.position === 'left' || c.position === 'right' ? c.position : d);
  return { cam0: cam(cal.cam0), cam1: cam(cal.cam1), R: cal.stereo.R.flat(), T: [cal.stereo.T[0], cal.stereo.T[1], cal.stereo.T[2]], eye0: eye(cal.cam0, 'right'), eye1: eye(cal.cam1, 'left') };
}
/** A cam0-frame point seen from camera `k` (0 or 1). */
export const inCam = (rig: StereoRig, k: 0 | 1, X: ArrayLike<number>): V3 => (k === 0 ? [X[0], X[1], X[2]] : add(mv(rig.R, X), rig.T));
/** A direction given in camera k's frame, turned into the cam0 frame. */
export const dirToCam0 = (rig: StereoRig, k: 0 | 1, d: ArrayLike<number>): V3 => (k === 0 ? [d[0], d[1], d[2]] : mtv(rig.R, d));
/** Optical centre of camera k in the cam0 frame. */
export const originInCam0 = (rig: StereoRig, k: 0 | 1): V3 => (k === 0 ? [0, 0, 0] : mul(mtv(rig.R, rig.T), -1));

// ---- virtual pinhole views ----

/**
 * A square pinhole camera at the same optical centre as a fisheye camera, looking somewhere else.
 * R turns camera-frame vectors into the view frame; pixel (u, v) of the view sees the view-frame ray
 * ((u - c) / f, (v - c) / f, 1) with c = (size - 1) / 2.
 */
export interface PinholeView { R: M3; f: number; size: number }

/**
 * A view looking along `dir` (camera frame) with the given field of view. The view keeps the camera's
 * sense of "up" (its x axis stays horizontal in the camera frame); `flip` turns it by 180 degrees about
 * its axis, for a camera worn upside down.
 */
export function lookAtView(dir: ArrayLike<number>, fovRad: number, size: number, flip = false): PinholeView {
  const z = unit(dir);
  let x = cross([0, 1, 0], z);
  if (len(x) < 1e-6) x = [1, 0, 0]; // looking straight down the camera's y axis
  x = unit(x);
  let y = cross(z, x);
  if (flip) { x = mul(x, -1); y = mul(y, -1); }
  return { R: [x[0], x[1], x[2], y[0], y[1], y[2], z[0], z[1], z[2]], f: (size / 2) / Math.tan(fovRad / 2), size };
}
/** Pixel of a view -> unit ray in the camera frame. */
export function viewRay(view: PinholeView, u: number, v: number): V3 {
  const c = (view.size - 1) / 2;
  return unit(mtv(view.R, [(u - c) / view.f, (v - c) / view.f, 1]));
}
/** Camera-frame direction or point -> pixel of a view; false behind the view. */
export function projectView(view: PinholeView, p: ArrayLike<number>, out: number[] | Float32Array, o = 0): boolean {
  const q = mv(view.R, p);
  if (q[2] <= 1e-9) return false;
  const c = (view.size - 1) / 2;
  out[o] = (view.f * q[0]) / q[2] + c;
  out[o + 1] = (view.f * q[1]) / q[2] + c;
  return true;
}

export interface Pixels { data: Uint8ClampedArray | Uint8Array; width: number; height: number }

/**
 * Draws a pinhole view from a fisheye picture (RGBA, bilinear). `x0` is the column of the picture where the
 * camera's image starts (the eyes sit side by side in one frame). Pixels the lens did not see stay black.
 * Where each view pixel comes from is worked out exactly on a coarse grid and interpolated in between: the
 * lens mapping is smooth, and this is several times faster than doing the trigonometry per pixel.
 */
export function renderView(src: Pixels, x0: number, cam: FisheyeCamera, view: PinholeView, out: Uint8ClampedArray) {
  const N = view.size, c = (N - 1) / 2, R = view.R, inv = 1 / view.f;
  const { fx, fy, cx, cy, k } = cam, W = cam.width, H = cam.height, sw = src.width, sd = src.data;
  const STEP = 8, gn = Math.ceil((N - 1) / STEP) + 1;
  const gu = new Float32Array(gn * gn), gv = new Float32Array(gn * gn);
  for (let gj = 0; gj < gn; gj++) {
    const b = (gj * STEP - c) * inv;
    for (let gi = 0; gi < gn; gi++) {
      const a = (gi * STEP - c) * inv;
      // camera-frame ray = Rᵀ (a, b, 1)
      const X = R[0] * a + R[3] * b + R[6], Y = R[1] * a + R[4] * b + R[7], Z = R[2] * a + R[5] * b + R[8];
      const r = Math.sqrt(X * X + Y * Y);
      const th = Math.atan2(r, Z), t2 = th * th;
      const s = r > 1e-12 ? (th * (1 + t2 * (k[0] + t2 * (k[1] + t2 * (k[2] + t2 * k[3]))))) / r : 0;
      const o = gj * gn + gi;
      if (th > 1.9) { gu[o] = gv[o] = NaN; continue; } // outside the lens: the cells around it stay black
      gu[o] = fx * X * s + cx; gv[o] = fy * Y * s + cy;
    }
  }
  for (let j = 0; j < N; j++) {
    const gj = Math.min(gn - 2, (j / STEP) | 0), tj = j / STEP - gj;
    for (let i = 0; i < N; i++) {
      const gi = Math.min(gn - 2, (i / STEP) | 0), ti = i / STEP - gi;
      const g00 = gj * gn + gi, g10 = g00 + 1, g01 = g00 + gn, g11 = g01 + 1;
      const u = (gu[g00] * (1 - ti) + gu[g10] * ti) * (1 - tj) + (gu[g01] * (1 - ti) + gu[g11] * ti) * tj;
      const v = (gv[g00] * (1 - ti) + gv[g10] * ti) * (1 - tj) + (gv[g01] * (1 - ti) + gv[g11] * ti) * tj;
      const o = (j * N + i) * 4;
      if (!(u >= 0 && v >= 0 && u <= W - 1 && v <= H - 1)) { out[o] = out[o + 1] = out[o + 2] = 0; out[o + 3] = 255; continue; }
      const iu = Math.min(W - 2, u | 0), iv = Math.min(H - 2, v | 0), du = u - iu, dv = v - iv;
      const p = (iv * sw + iu + x0) * 4, q = p + sw * 4;
      const w00 = (1 - du) * (1 - dv), w10 = du * (1 - dv), w01 = (1 - du) * dv, w11 = du * dv;
      out[o] = sd[p] * w00 + sd[p + 4] * w10 + sd[q] * w01 + sd[q + 4] * w11;
      out[o + 1] = sd[p + 1] * w00 + sd[p + 5] * w10 + sd[q + 1] * w01 + sd[q + 5] * w11;
      out[o + 2] = sd[p + 2] * w00 + sd[p + 6] * w10 + sd[q + 2] * w01 + sd[q + 6] * w11;
      out[o + 3] = 255;
    }
  }
}

// ---- rays and fitting ----

/**
 * Closest approach of two rays (origins o, unit directions d): the midpoint, the distance between the rays
 * there, and the distance along each ray (negative = behind that camera). Null for parallel rays.
 */
export function triangulate(o0: ArrayLike<number>, d0: ArrayLike<number>, o1: ArrayLike<number>, d1: ArrayLike<number>): { p: V3; gap: number; s: number; t: number } | null {
  const w = sub(o0, o1), b = dot(d0, d1), d = dot(d0, w), e = dot(d1, w);
  const den = 1 - b * b;
  if (den < 1e-9) return null;
  const s = (b * e - d) / den, t = (e - b * d) / den;
  const p0 = add(o0, mul(d0, s)), p1 = add(o1, mul(d1, t));
  return { p: mul(add(p0, p1), 0.5), gap: len(sub(p0, p1)), s, t };
}

/** Largest eigenvector of a symmetric 4x4 matrix (row-major), by cyclic Jacobi rotations. */
function maxEigenvector4(a: number[]): [number, number, number, number] {
  const A = a.slice(), V = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 24; sweep++) {
    let off = 0;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += A[p * 4 + q] * A[p * 4 + q];
    if (off < 1e-22) break;
    for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) {
      const apq = A[p * 4 + q];
      if (Math.abs(apq) < 1e-300) continue;
      const th = (A[q * 4 + q] - A[p * 4 + p]) / (2 * apq);
      const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 4; k++) { const akp = A[k * 4 + p], akq = A[k * 4 + q]; A[k * 4 + p] = c * akp - s * akq; A[k * 4 + q] = s * akp + c * akq; }
      for (let k = 0; k < 4; k++) { const apk = A[p * 4 + k], aqk = A[q * 4 + k]; A[p * 4 + k] = c * apk - s * aqk; A[q * 4 + k] = s * apk + c * aqk; }
      for (let k = 0; k < 4; k++) { const vkp = V[k * 4 + p], vkq = V[k * 4 + q]; V[k * 4 + p] = c * vkp - s * vkq; V[k * 4 + q] = s * vkp + c * vkq; }
    }
  }
  let best = 0;
  for (let k = 1; k < 4; k++) if (A[k * 4 + k] > A[best * 4 + best]) best = k;
  return [V[best], V[4 + best], V[8 + best], V[12 + best]];
}

/**
 * The rotation that best turns vectors a_i into b_i (least squares, Horn's quaternion method). `a` and `b`
 * are flat xyz arrays of the same length; `w` are optional weights. Vectors are used as given (not centred).
 */
export function fitRotation(a: ArrayLike<number>, b: ArrayLike<number>, w?: ArrayLike<number>): Quat {
  let Sxx = 0, Sxy = 0, Sxz = 0, Syx = 0, Syy = 0, Syz = 0, Szx = 0, Szy = 0, Szz = 0;
  for (let i = 0, n = a.length / 3; i < n; i++) {
    const k = w ? w[i] : 1, ax = a[i * 3] * k, ay = a[i * 3 + 1] * k, az = a[i * 3 + 2] * k, bx = b[i * 3], by = b[i * 3 + 1], bz = b[i * 3 + 2];
    Sxx += ax * bx; Sxy += ax * by; Sxz += ax * bz; Syx += ay * bx; Syy += ay * by; Syz += ay * bz; Szx += az * bx; Szy += az * by; Szz += az * bz;
  }
  const q = maxEigenvector4([
    Sxx + Syy + Szz, Syz - Szy, Szx - Sxz, Sxy - Syx,
    Syz - Szy, Sxx - Syy - Szz, Sxy + Syx, Szx + Sxz,
    Szx - Sxz, Sxy + Syx, -Sxx + Syy - Szz, Syz + Szy,
    Sxy - Syx, Szx + Sxz, Syz + Szy, -Sxx - Syy + Szz,
  ]);
  return qnorm([q[1], q[2], q[3], q[0]]);
}

export interface Similarity { q: Quat; s: number; t: V3; /** root mean square distance after the fit */ rms: number }

/**
 * Similarity transform b ≈ s · R a + t (weighted least squares). With `withScale` false the scale stays 1.
 * `rms` is over the points with weight above zero.
 */
export function fitSimilarity(a: ArrayLike<number>, b: ArrayLike<number>, w: ArrayLike<number> | undefined, withScale: boolean): Similarity {
  const n = a.length / 3;
  let sw = 0;
  const ca: V3 = [0, 0, 0], cb: V3 = [0, 0, 0];
  for (let i = 0; i < n; i++) { const k = w ? w[i] : 1; sw += k; for (let c = 0; c < 3; c++) { ca[c] += k * a[i * 3 + c]; cb[c] += k * b[i * 3 + c]; } }
  if (sw <= 0) return { q: [0, 0, 0, 1], s: 1, t: [0, 0, 0], rms: Infinity };
  for (let c = 0; c < 3; c++) { ca[c] /= sw; cb[c] /= sw; }
  const A = new Float64Array(n * 3), B = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { A[i * 3 + c] = a[i * 3 + c] - ca[c]; B[i * 3 + c] = b[i * 3 + c] - cb[c]; }
  const q = fitRotation(A, B, w);
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { const k = w ? w[i] : 1, r = qrot(q, [A[i * 3], A[i * 3 + 1], A[i * 3 + 2]]); num += k * (r[0] * B[i * 3] + r[1] * B[i * 3 + 1] + r[2] * B[i * 3 + 2]); den += k * (A[i * 3] ** 2 + A[i * 3 + 1] ** 2 + A[i * 3 + 2] ** 2); }
  const s = withScale && den > 0 ? num / den : 1;
  const t = sub(cb, mul(qrot(q, ca), s));
  let err = 0, m = 0;
  for (let i = 0; i < n; i++) {
    const k = w ? w[i] : 1;
    if (k <= 0) continue;
    const r = add(mul(qrot(q, [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]]), s), t);
    err += (r[0] - b[i * 3]) ** 2 + (r[1] - b[i * 3 + 1]) ** 2 + (r[2] - b[i * 3 + 2]) ** 2; m++;
  }
  return { q, s, t, rms: Math.sqrt(err / Math.max(1, m)) };
}

/**
 * Where to put a shape of known size so that its points lie on the given rays through `origin`: the
 * translation t minimising the distances of (shape_i + t) to ray i. This is how a hand seen by one eye only
 * gets its distance: from how large it looks.
 */
export function placeOnRays(shape: ArrayLike<number>, rays: ArrayLike<number>, origin: ArrayLike<number> = [0, 0, 0]): V3 {
  // sum_i P_i (shape_i + t - origin) = 0 with P_i = I - r_i r_iᵀ
  const A = [0, 0, 0, 0, 0, 0, 0, 0, 0], g: V3 = [0, 0, 0];
  for (let i = 0, n = shape.length / 3; i < n; i++) {
    const r = [rays[i * 3], rays[i * 3 + 1], rays[i * 3 + 2]], p = [shape[i * 3] - origin[0], shape[i * 3 + 1] - origin[1], shape[i * 3 + 2] - origin[2]];
    const rp = dot(r, p);
    for (let a = 0; a < 3; a++) { for (let b = 0; b < 3; b++) A[a * 3 + b] += (a === b ? 1 : 0) - r[a] * r[b]; g[a] -= p[a] - r[a] * rp; }
  }
  return solve3(A, g);
}

/** Solves the 3x3 system A x = b (Cramer). */
export function solve3(A: number[], b: ArrayLike<number>): V3 {
  const det = A[0] * (A[4] * A[8] - A[5] * A[7]) - A[1] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * A[7] - A[4] * A[6]);
  if (Math.abs(det) < 1e-18) return [NaN, NaN, NaN];
  const x = (b[0] * (A[4] * A[8] - A[5] * A[7]) - A[1] * (b[1] * A[8] - A[5] * b[2]) + A[2] * (b[1] * A[7] - A[4] * b[2])) / det;
  const y = (A[0] * (b[1] * A[8] - A[5] * b[2]) - b[0] * (A[3] * A[8] - A[5] * A[6]) + A[2] * (A[3] * b[2] - b[1] * A[6])) / det;
  const z = (A[0] * (A[4] * b[2] - b[1] * A[7]) - A[1] * (A[3] * b[2] - b[1] * A[6]) + b[0] * (A[3] * A[7] - A[4] * A[6])) / det;
  return [x, y, z];
}
