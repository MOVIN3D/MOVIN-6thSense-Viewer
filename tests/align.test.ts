import { describe, expect, it } from 'vitest';
import { Anchor, TimeBases, anchorOffset, describeOffset, egoToTracin, invertLink, invertedAnchors, latestIndex, nearestIndex, parseRecord, solve, tracinToEgo } from '../src/core/align/align';

const PT = 1 / 60, PE = 1 / 30;
const tb: TimeBases = { periodT: PT, egoTime: (f) => f * PE, egoGapBefore: () => PE };
const mk = (slot: number, egoFrame: number, o: Partial<Anchor> = {}): Anchor => ({ id: `${slot}-${egoFrame}`, slot, slotSeq: 1000 + slot, egoFrame, pick: 'instant', grade: 'fine', enabled: true, ...o });

describe('link', () => {
  it('maps and inverts', () => {
    const l = { scale: 1.0001, offsetSec: 37 / 60 };
    expect(tracinToEgo(l, egoToTracin(l, 12.5))).toBeCloseTo(12.5, 12);
    const inv = invertLink(l);
    expect(inv.scale * egoToTracin(l, 3) + inv.offsetSec).toBeCloseTo(3, 12);
  });
  it('describes the sign in words', () => {
    expect(describeOffset({ scale: 1, offsetSec: 0.05 }, PT, PE)).toContain('after TRACIN · EGO frame 0 = TRACIN frame 3.0');
    expect(describeOffset({ scale: 1, offsetSec: -3.2 }, PT, PE)).toContain('before TRACIN · TRACIN frame 0 = EGO frame 96.0');
  });
});

describe('frame choice', () => {
  it('nearest picks the later frame on an exact tie (30 fps vs 60 Hz is exactly 2:1)', () => {
    expect(nearestIndex(0.5 * PE, PE, 10)).toBe(1);
    expect(nearestIndex(0.49 * PE, PE, 10)).toBe(0);
    expect(nearestIndex(-PE, PE, 10)).toBe(-1);
    expect(nearestIndex(9.6 * PE, PE, 10)).toBe(-1);
  });
  it('latest never shows a future frame', () => {
    expect(latestIndex(0.99 * PE, PE, 10)).toBe(0);
    expect(latestIndex(PE, PE, 10)).toBe(1);
  });
});

describe('anchors', () => {
  // synthetic pair of PLAN M0.5: EGO = every other TRACIN frame starting at slot 37, so offset = 37/60 s
  const truth = 37 / 60;
  it('an instant anchor on matching frames gives the true offset', () => {
    expect(anchorOffset(mk(37 + 2 * 50, 50), tb)).toBeCloseTo(truth, 12);
  });
  it('first-visible picks are corrected by half a frame on each side', () => {
    // event at TRACIN time 2.006 s: first visible in slot ceil(2.006*60)=121 and in EGO frame ceil((2.006-truth)*30)=42
    const a = mk(121, 42, { pick: 'first_visible' });
    const corrected = anchorOffset(a, tb);
    const naive = anchorOffset({ ...a, pick: 'instant' }, tb);
    expect(Math.abs(corrected - truth)).toBeLessThanOrEqual((PT + PE) / 2);
    expect(naive - corrected).toBeCloseTo((PT - PE) / 2, 12); // the -8.3 ms bias that the correction removes
  });
  it('fine anchors take over from coarse ones', () => {
    const s = solve([mk(100, 10, { grade: 'coarse' }), mk(137, 50), mk(237, 100)], tb)!;
    expect(s.used).toHaveLength(2);
    expect(s.offsetSec).toBeCloseTo(truth, 12);
    expect(Math.abs(s.residualMs['100-10'])).toBeGreaterThan(100);
  });
  it('returns null without enabled anchors and flags inverted order', () => {
    expect(solve([mk(1, 1, { enabled: false })], tb)).toBeNull();
    expect(invertedAnchors([mk(100, 50), mk(200, 40)])).toEqual(['200-40']);
  });
});

describe('record', () => {
  it('refuses a newer major schema', () => {
    expect(() => parseRecord(JSON.stringify({ schema: 'mssv.alignment/2', scale: 1, offsetSec: 0 }))).toThrow();
    expect(parseRecord(JSON.stringify({ schema: 'mssv.alignment/1', scale: 1, offsetSec: 0.5 })).anchors).toEqual([]);
  });
});
