// Dev-only check of how well a TRACIN + EGO pair is aligned, run in the dev page (window.__session loaded):
//   const m = await import('/tools/sync-check.js'); await m.run()
// The distance between the two wrists does not depend on where the head or either camera is, so the EGO
// stereo hands and the TRACIN skeleton can be compared directly: the time shift at which the two curves
// agree best is the alignment error. Claps (the distance dropping to a sharp minimum) are also timed one by one.
export async function run(log = () => {}) {
  const s = window.__session, E = s.ego, T = s.tracin, N = E.frameCount;
  const TR = await import('/src/core/hands/tracker.ts'), MP = await import('/src/core/hands/mediapipe.ts');
  window.__model ??= await MP.loadMediaPipeHands();
  const tr = await TR.trackTake(E, s.rig, window.__model, { flip: false }, s.egoColor, 0, N - 1, (d) => { log(d); return true; });
  const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  // EGO: wrist distance per frame (both hands seen by both eyes), at EGO take time
  const e = new Float64Array(N).fill(NaN);
  for (let f = 0; f < N; f++) { const h = tr.frames[f]; if (h?.left?.stereo && h?.right?.stereo) e[f] = dist(h.left.X, h.right.X); }
  // TRACIN: wrist distance at any take time (hand joints 31 and 12), linear between slots
  const dT = (t) => { const x = t * 60, i = Math.floor(x), f = x - i; if (i < 0 || i + 1 >= T.slotCount) return NaN; const a = T.jointsAt(i), c = T.jointsAt(i + 1); const d0 = dist(a.subarray(93, 96), a.subarray(36, 39)), d1 = dist(c.subarray(93, 96), c.subarray(36, 39)); return d0 * (1 - f) + d1 * f; };
  // offset = TRACIN time of EGO time 0. corr(offset) over EGO frames [from, to)
  const corrAt = (off, from, to) => { let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0; for (let f = from; f < to; f++) { const x = e[f]; if (!(x === x)) continue; const y = dT(E.time[f] + off); if (!(y === y)) continue; n++; sa += x; sb += y; saa += x * x; sbb += y * y; sab += x * y; } if (n < 20) return NaN; return (sab - sa * sb / n) / Math.sqrt((saa - sa * sa / n) * (sbb - sb * sb / n)); };
  const best = (lo, hi, step, from, to) => { let b = null; const cs = []; for (let o = lo; o <= hi + 1e-9; o += step) { const c = corrAt(o, from, to); cs.push([o, c]); if (c === c && (!b || c > b[1])) b = [o, c, cs.length - 1]; } if (!b) return null; let off = b[0]; const i = b[2]; if (i > 0 && i < cs.length - 1) { const d = cs[i - 1][1] - 2 * cs[i][1] + cs[i + 1][1]; if (d < 0) off += step * 0.5 * (cs[i - 1][1] - cs[i + 1][1]) / d; } return { offset: off, r: b[1] }; };
  // whole take: coarse over +-6 s, then fine
  const coarse = best(-6, 6, 1 / 60, 0, N);
  const fine = coarse && best(coarse.offset - 0.1, coarse.offset + 0.1, 0.002, 0, N);
  // claps in EGO: sharp minima of the wrist distance, hands nearly touching, having been apart shortly before and after
  const claps = [];
  for (let f = 2; f < N - 2; f++) {
    const x = e[f]; if (!(x === x) || x > 0.11) continue;
    let isMin = true, before = 0, after = 0;
    for (let j = Math.max(0, f - 12); j <= Math.min(N - 1, f + 12); j++) { const y = e[j]; if (!(y === y)) continue; if (y < x) isMin = false; if (j < f) before = Math.max(before, y); else if (j > f) after = Math.max(after, y); }
    if (isMin && before - x > 0.08 && after - x > 0.08) claps.push(f);
  }
  // each clap on its own: the shift that fits best in +-0.5 s around it, near the whole-take answer
  const perClap = fine ? claps.map((f) => { const w = Math.round(0.5 / E.period); const b = best(fine.offset - 0.15, fine.offset + 0.15, 0.002, Math.max(0, f - w), Math.min(N, f + w + 1)); return { egoTime: +E.time[f].toFixed(2), offsetMs: b && +(b.offset * 1000).toFixed(1), r: b && +b.r.toFixed(3) }; }) : [];
  window.__sc = { e, dT, time: E.time, corrAt, best }; // kept for a closer look by hand
  const rec = s.recordedOffset?.();
  return {
    egoFrames: N, slots: T.slotCount, hands: { left: tr.stats.left, right: tr.stats.right, stereo: tr.stats.stereo, bothStereo: Array.from(e).filter((x) => x === x).length },
    openedWith: { method: s.method, offsetSec: s.link.offsetSec }, clockOffsetSec: rec ? rec.offsetSec : null,
    measured: fine && { offsetSec: +fine.offset.toFixed(4), r: +fine.r.toFixed(3), rAtZero: +corrAt(0, 0, N).toFixed(3), rAtClock: rec ? +corrAt(rec.offsetSec, 0, N).toFixed(3) : null },
    claps: perClap, egoWarnings: E.warnings,
  };
}
