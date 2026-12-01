// A smooth signal recovered from noisy, unevenly spaced observations, with the uncertainty of the result.
//
// The signal is modelled as a Matérn-3/2 Gaussian process: it wanders around zero with standard deviation
// `sigma`, and values `length` seconds apart are only loosely related. Each observation carries its own noise
// variance, so a doubtful one pulls less than a sure one. The estimate at every point uses the observations
// before and after it (a Kalman filter forwards, a Rauch–Tung–Striebel pass backwards), which is the best
// linear estimate for this model: it follows the observations where they are dense and sure, smooths their
// jitter by the right amount, bridges holes smoothly, and far from any observation returns to zero with the
// variance back at sigma².
//
// Observations that land far outside what the filter expects (more than `gate` standard deviations) are
// given a larger noise instead of being believed: a single wild value moves the result only a little.

export interface Smoothed {
  mean: Float64Array;
  /** variance of the estimate at each point (sigma² where nothing is known) */
  variance: Float64Array;
}

/**
 * `t`: times of all points, ascending (seconds; equal times are allowed). `z`: the observation at each point,
 * NaN where there is none. `r`: noise variance of each observation.
 */
export function smoothMatern32(t: ArrayLike<number>, z: ArrayLike<number>, r: ArrayLike<number>, sigma: number, length: number, gate = 3): Smoothed {
  const n = t.length, lam = Math.sqrt(3) / length, p0 = sigma * sigma, p1 = lam * lam * p0;
  if (!n) return { mean: new Float64Array(0), variance: new Float64Array(0) };
  // predicted (before the point's own observation) and filtered (after it) state and covariance
  const sp = new Float64Array(n * 2), Pp = new Float64Array(n * 3), sf = new Float64Array(n * 2), Pf = new Float64Array(n * 3);
  let s0 = 0, s1 = 0, P00 = p0, P01 = 0, P11 = p1;
  const step = (dt: number): [number, number, number, number] => {
    const e = Math.exp(-lam * dt);
    return [e * (1 + lam * dt), e * dt, -e * lam * lam * dt, e * (1 - lam * dt)];
  };
  for (let i = 0; i < n; i++) {
    if (i > 0) {
      const dt = Math.max(0, t[i] - t[i - 1]);
      if (dt > 0) {
        const [a, b, c, d] = step(dt);
        const n0 = a * s0 + b * s1, n1 = c * s0 + d * s1;
        // A P Aᵀ + Q with Q = P∞ - A P∞ Aᵀ, i.e. P∞ + A (P - P∞) Aᵀ
        const d00 = P00 - p0, d01 = P01, d11 = P11 - p1;
        const m00 = a * (a * d00 + b * d01) + b * (a * d01 + b * d11);
        const m01 = a * (c * d00 + d * d01) + b * (c * d01 + d * d11);
        const m11 = c * (c * d00 + d * d01) + d * (c * d01 + d * d11);
        s0 = n0; s1 = n1; P00 = p0 + m00; P01 = m01; P11 = p1 + m11;
      }
    }
    sp[i * 2] = s0; sp[i * 2 + 1] = s1; Pp[i * 3] = P00; Pp[i * 3 + 1] = P01; Pp[i * 3 + 2] = P11;
    const zi = z[i];
    if (zi === zi && r[i] >= 0 && Number.isFinite(r[i])) {
      const nu = zi - s0;
      let S = P00 + r[i];
      if (gate > 0 && nu * nu > gate * gate * S) S = (nu * nu) / (gate * gate); // far out: believe it less
      const k0 = P00 / S, k1 = P01 / S;
      s0 += k0 * nu; s1 += k1 * nu;
      const q00 = P00 * (1 - k0), q01 = P01 * (1 - k0), q11 = P11 - k1 * P01;
      P00 = q00; P01 = q01; P11 = q11;
    }
    sf[i * 2] = s0; sf[i * 2 + 1] = s1; Pf[i * 3] = P00; Pf[i * 3 + 1] = P01; Pf[i * 3 + 2] = P11;
  }
  const mean = new Float64Array(n), variance = new Float64Array(n);
  let b0 = sf[(n - 1) * 2], b1 = sf[(n - 1) * 2 + 1], B00 = Pf[(n - 1) * 3], B01 = Pf[(n - 1) * 3 + 1], B11 = Pf[(n - 1) * 3 + 2];
  if (n) { mean[n - 1] = b0; variance[n - 1] = B00; }
  for (let i = n - 2; i >= 0; i--) {
    const dt = Math.max(0, t[i + 1] - t[i]);
    const f0 = sf[i * 2], f1 = sf[i * 2 + 1], F00 = Pf[i * 3], F01 = Pf[i * 3 + 1], F11 = Pf[i * 3 + 2];
    const q0 = sp[(i + 1) * 2], q1 = sp[(i + 1) * 2 + 1], Q00 = Pp[(i + 1) * 3], Q01 = Pp[(i + 1) * 3 + 1], Q11 = Pp[(i + 1) * 3 + 2];
    const det = Q00 * Q11 - Q01 * Q01;
    let c00 = 1, c01 = 0, c10 = 0, c11 = 1;
    if (dt > 0 && det > 1e-300) {
      const [a, b, c, d] = step(dt);
      // C = Pf Aᵀ Pp(next)⁻¹
      const g00 = F00 * a + F01 * b, g01 = F00 * c + F01 * d, g10 = F01 * a + F11 * b, g11 = F01 * c + F11 * d;
      c00 = (g00 * Q11 - g01 * Q01) / det; c01 = (g01 * Q00 - g00 * Q01) / det;
      c10 = (g10 * Q11 - g11 * Q01) / det; c11 = (g11 * Q00 - g10 * Q01) / det;
    }
    const e0 = b0 - q0, e1 = b1 - q1, E00 = B00 - Q00, E01 = B01 - Q01, E11 = B11 - Q11;
    b0 = f0 + c00 * e0 + c01 * e1; b1 = f1 + c10 * e0 + c11 * e1;
    const h00 = c00 * E00 + c01 * E01, h01 = c00 * E01 + c01 * E11, h10 = c10 * E00 + c11 * E01, h11 = c10 * E01 + c11 * E11;
    B00 = F00 + h00 * c00 + h01 * c01; B01 = F01 + h00 * c10 + h01 * c11; B11 = F11 + h10 * c10 + h11 * c11;
    mean[i] = b0; variance[i] = Math.max(0, B00);
  }
  return { mean, variance };
}

/** Length scale of a Matérn-3/2 process whose values `lag` seconds apart correlate by `rho` (0 < rho < 1). */
export function maternLength(rho: number, lag: number): number {
  // solve (1 + x) e^-x = rho for x = sqrt(3) lag / length; the left side falls from 1 to 0
  let lo = 1e-4, hi = 50;
  for (let i = 0; i < 60; i++) { const x = (lo + hi) / 2; if ((1 + x) * Math.exp(-x) > rho) lo = x; else hi = x; }
  return (Math.sqrt(3) * lag) / ((lo + hi) / 2);
}
