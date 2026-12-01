// Manual alignment keeps EGO on the TRACIN slot grid: the EGO frame at the playhead starts exactly on a slot,
// however EGO was moved (step keys, a step past the end of the EGO take, dragging the EGO bar).
import { describe, expect, it } from 'vitest';
import { Session } from '../src/app/session';

const PT = 1 / 60;
/** A real EGO rate: 30.06 fps, so EGO frame times are not on the 1/60 grid by themselves. */
function fakePair(frames = 900, fps = 30.06) {
  const time = Float64Array.from({ length: frames }, (_, i) => i / fps);
  const ego = {
    frameCount: frames, time, period: 1 / fps, duration: frames / fps,
    nearestFrame(t: number) {
      if (t < time[0] - this.period / 2 || t >= time[frames - 1] + this.period / 2) return -1;
      let best = 0; for (let i = 1; i < frames; i++) if (Math.abs(time[i] - t) < Math.abs(time[best] - t)) best = i; return best;
    },
    latestFrame(t: number) { let f = -1; for (let i = 0; i < frames; i++) if (time[i] <= t + 1e-9) f = i; return f; },
    gapBefore() { return 1 / fps; },
  };
  const n = 3600;
  const tracin = { slotCount: n, duration: n / 60, slots: { count: n, sub: Uint8Array.from({ length: n }, (_, s) => s % 3), videoFrame: new Uint32Array(n) }, hasPose: () => true, videoSampleOf: () => 0 };
  const s = new Session();
  (s as any).tracin = tracin; (s as any).ego = ego;
  return { s, ego };
}
/** time of the EGO frame nearest to the playhead, minus the playhead (which is on a slot) */
function dtAtPlayhead(s: Session, ego: { nearestFrame: (t: number) => number; time: Float64Array }) {
  const f = ego.nearestFrame((s.t - s.link.offsetSec) / s.link.scale);
  return f < 0 ? NaN : s.link.scale * ego.time[f] + s.link.offsetSec - s.t;
}

describe('manual alignment stays on the slot grid', () => {
  it('step keys', () => {
    const { s, ego } = fakePair();
    s.t = 600 * PT;
    for (const n of [1, 1, -3, 10, -1]) {
      s.stepEgoOnly(n);
      expect(Math.abs(dtAtPlayhead(s, ego))).toBeLessThan(1e-9);
    }
  });
  it('a step past the end of the EGO take', () => {
    const { s, ego } = fakePair(300);
    s.t = 3000 * PT; // EGO ends at ~10 s, the playhead is at 50 s
    for (const n of [-1, -1, -10]) {
      s.stepEgoOnly(n);
      const f = ego.time.length - 1, tf = ego.time[f] + s.link.offsetSec;
      expect(Math.abs(tf / PT - Math.round(tf / PT))).toBeLessThan(1e-6); // the last EGO frame is on a slot
    }
  });
  it('dragging by any amount', () => {
    const { s, ego } = fakePair();
    s.t = 900 * PT;
    for (const d of [0.0123, 0.4567, -0.0311, 1.234]) {
      s.setOffset(s.link.offsetSec + d);
      expect(Math.abs(dtAtPlayhead(s, ego))).toBeLessThan(1e-9);
    }
  });
  it('a tiny drag that snaps back changes nothing and leaves no undo step', () => {
    const { s } = fakePair();
    s.t = 900 * PT;
    s.stepEgoOnly(1);
    const before = s.link.offsetSec, undo = (s as any).undoStack.length;
    s.setOffset(before + 0.003);
    expect(s.link.offsetSec).toBe(before);
    expect((s as any).undoStack.length).toBe(undo);
  });
});
