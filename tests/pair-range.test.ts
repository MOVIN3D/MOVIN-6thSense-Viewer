import { describe, expect, it } from 'vitest';
import { pairRange } from '../src/core/export/exportPair';

const ego = (n: number, fps = 30, t0 = 0) => Float64Array.from({ length: n }, (_, i) => t0 + i / fps);
const span = (r: { slot: [number, number]; ego: [number, number] }, period: number, link = { scale: 1, offsetSec: 0 }, time = ego(10000)) => ({
  slots: r.slot[1] - r.slot[0] + 1,
  frames: r.ego[1] - r.ego[0] + 1,
  tracinSec: (r.slot[1] - r.slot[0] + 1) / 60,
  egoSec: link.scale * (time[r.ego[1]] - time[r.ego[0]] + period),
});

describe('pairRange: both sides cover the same span', () => {
  it('EGO inside TRACIN at 30 fps: twice as many slots as EGO frames', () => {
    const r = pairRange({ slotCount: 1572, egoTime: ego(786), egoPeriod: 1 / 30, link: { scale: 1, offsetSec: 0 } })!;
    expect(r).toEqual({ slot: [0, 1571], ego: [0, 785] });
  });
  it('EGO starting later than TRACIN', () => {
    const link = { scale: 1, offsetSec: 2.5 };
    const r = pairRange({ slotCount: 6000, egoTime: ego(900), egoPeriod: 1 / 30, link })!;
    expect(r.slot).toEqual([150, 150 + 1800 - 1]);
    expect(r.ego).toEqual([0, 899]);
  });
  it('EGO longer than TRACIN on both ends: EGO is cut, every kept slot has EGO', () => {
    const link = { scale: 1, offsetSec: -1 };
    const r = pairRange({ slotCount: 600, egoTime: ego(600), egoPeriod: 1 / 30, link })!;
    expect(r.ego).toEqual([30, 329]);
    expect(r.slot).toEqual([0, 599]);
  });
  it('In / Out on slot starts, Out kept', () => {
    const r = pairRange({ slotCount: 6000, egoTime: ego(3000), egoPeriod: 1 / 30, link: { scale: 1, offsetSec: 0 }, cut: [300 / 60, 699 / 60] })!;
    expect(r).toEqual({ slot: [300, 699], ego: [150, 349] });
  });
  it('an offset that is not on the slot grid', () => {
    const link = { scale: 1, offsetSec: 0.008 };
    const r = pairRange({ slotCount: 1200, egoTime: ego(300), egoPeriod: 1 / 30, link })!;
    const s = span(r, 1 / 30, link, ego(300));
    expect(s.slots).toBe(2 * s.frames);
    expect(Math.abs(s.tracinSec - s.egoSec)).toBeLessThan(1 / 120 + 1e-9);
  });
  it('a real EGO rate (30.05 fps): the spans still agree to within half a slot', () => {
    const t = ego(2700, 30.05), link = { scale: 1, offsetSec: 0.4 };
    const r = pairRange({ slotCount: 6000, egoTime: t, egoPeriod: 1 / 30.05, link })!;
    const s = span(r, 1 / 30.05, link, t);
    expect(Math.abs(s.tracinSec - s.egoSec)).toBeLessThan(1 / 120 + 1e-9);
  });
  it('no overlap', () => {
    expect(pairRange({ slotCount: 600, egoTime: ego(300), egoPeriod: 1 / 30, link: { scale: 1, offsetSec: 20 } })).toBeNull();
  });
});

describe('pairRange with the slot subs: starts and ends with all three streams together', () => {
  const subs = (n: number, phase: number) => Uint8Array.from({ length: n }, (_, s) => (s + phase) % 3);
  it('a take whose first slot is not a sweep start: moves to the first sub 0 slot with an EGO frame', () => {
    const slotSub = subs(1200, 1); // slot 0 is sub 1, slot 2 is sub 0
    const r = pairRange({ slotCount: 1200, slotSub, egoTime: ego(600), egoPeriod: 1 / 30, link: { scale: 1, offsetSec: 0 } })!;
    expect(r.slot[0]).toBe(2);
    expect(slotSub[r.slot[0]]).toBe(0);
    expect(r.ego[0]).toBe(1); // the EGO frame at slot 2
    expect((r.slot[1] - r.slot[0] + 1) % 6).toBe(0);
    expect(slotSub[r.slot[1]]).toBe(2); // ends with a whole sweep
  });
  it('EGO on odd slots: the start is where a sweep start and an EGO frame meet', () => {
    const slotSub = subs(1200, 0);
    const link = { scale: 1, offsetSec: 1 / 60 }; // EGO frames on slots 1, 3, 5, ...
    const r = pairRange({ slotCount: 1200, slotSub, egoTime: ego(500), egoPeriod: 1 / 30, link })!;
    expect(r.slot[0]).toBe(3);
    expect(r.ego[0]).toBe(1);
  });
  it('at a real EGO rate: the start is exact, the length a whole number of cycles, the EGO frames span the same time', () => {
    const t = ego(2700, 30.05), link = { scale: 1, offsetSec: 0.4 };
    const slotSub = subs(6000, 2);
    const r = pairRange({ slotCount: 6000, slotSub, egoTime: t, egoPeriod: 1 / 30.05, link })!;
    expect(slotSub[r.slot[0]]).toBe(0);
    expect(Math.abs(t[r.ego[0]] + link.offsetSec - r.slot[0] / 60)).toBeLessThan(1 / 120 + 1e-9);
    expect((r.slot[1] - r.slot[0] + 1) % 6).toBe(0);
    // the last EGO frame is the one nearest the last grid row (slot end - 1)
    const lastRow = (r.slot[1] - 1) / 60;
    expect(Math.abs(t[r.ego[1]] + link.offsetSec - lastRow)).toBeLessThan(1 / 60);
  });
  it('In / Out still bound it', () => {
    const slotSub = subs(6000, 0);
    const r = pairRange({ slotCount: 6000, slotSub, egoTime: ego(3000), egoPeriod: 1 / 30, link: { scale: 1, offsetSec: 0 }, cut: [301 / 60, 700 / 60] })!;
    expect(r.slot[0]).toBeGreaterThanOrEqual(301);
    expect(r.slot[1]).toBeLessThanOrEqual(700);
    expect(slotSub[r.slot[0]]).toBe(0);
    expect((r.slot[1] - r.slot[0] + 1) % 6).toBe(0);
  });
  it('shorter than one cycle', () => {
    // the first sweep start with an EGO frame is slot 2; slots 2..7 would be one cycle, but the take ends at 6
    expect(pairRange({ slotCount: 8, slotSub: subs(8, 1), egoTime: ego(4), egoPeriod: 1 / 30, link: { scale: 1, offsetSec: 0 } })).toEqual({ slot: [2, 7], ego: [1, 3] });
    expect(pairRange({ slotCount: 7, slotSub: subs(7, 1), egoTime: ego(4), egoPeriod: 1 / 30, link: { scale: 1, offsetSec: 0 } })).toBeNull();
  });
});

describe('pairRange: unchanged without subs', () => {
  it('no overlap', () => {
    expect(pairRange({ slotCount: 600, egoTime: ego(300), egoPeriod: 1 / 30, link: { scale: 1, offsetSec: 20 } })).toBeNull();
  });
});
