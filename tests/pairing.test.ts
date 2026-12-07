import { describe, expect, it } from 'vitest';
import { TakeRef, pairTakes, timeFromName } from '../src/core/pairing';

const ref = (kind: 'tracin' | 'ego', name: string): TakeRef => ({ kind, id: name, name, startMs: timeFromName(name) });

describe('timeFromName', () => {
  it('reads the folder name patterns of both devices', () => {
    const want = new Date(2026, 10, 30, 19, 50, 51).getTime();
    expect(timeFromName('tracin_20261130_195051')).toBe(want);
    expect(timeFromName('take_20261130-195051')).toBe(want);
    expect(timeFromName('ego_20261130_195051_1690CC')).toBe(want);
    expect(timeFromName('take_20261130-195051_aligned')).toBe(want);
    expect(timeFromName('my take')).toBeNull();
    expect(timeFromName('x_20261330_195051')).toBeNull();
  });
});

describe('pairTakes', () => {
  it('pairs by closest start, one to one, and leaves the rest alone', () => {
    const takes = [
      ref('tracin', 'tracin_20261130_100000'), ref('tracin', 'tracin_20261130_100500'), ref('tracin', 'tracin_20261130_120000'),
      ref('ego', 'ego_20261130_100503'), ref('ego', 'ego_20261130_100002'), ref('ego', 'ego_20261130_150000'),
    ];
    const p = pairTakes(takes);
    expect(p.map((x) => [x.tracin?.name ?? null, x.ego?.name ?? null, x.how])).toEqual([
      ['tracin_20261130_100000', 'ego_20261130_100002', 'time'],
      ['tracin_20261130_100500', 'ego_20261130_100503', 'time'],
      ['tracin_20261130_120000', null, 'none'],
      [null, 'ego_20261130_150000', 'none'],
    ]);
    expect(p[0].deltaSec).toBe(2);
  });
  it('one TRACIN and one EGO are a pair even when the clocks disagree', () => {
    const p = pairTakes([ref('tracin', 'take_20261130-195051'), ref('ego', 'ego_20260930_181707_1690CC')]);
    expect(p).toHaveLength(1);
    expect(p[0].how).toBe('only');
  });
  it('a TRACIN and an EGO opened together stay a pair when another take is opened later', () => {
    const t = { ...ref('tracin', 'take_20261201-142750'), batch: 1 }, e = { ...ref('ego', 'ego_20260930_181915_1690CC'), batch: 1 };
    const later = { ...ref('ego', 'ego_20260930_181707_1690CC'), batch: 2 };
    const p = pairTakes([t, e, later]);
    expect(p.map((x) => [x.tracin?.name ?? null, x.ego?.name ?? null, x.how])).toEqual([
      ['take_20261201-142750', 'ego_20260930_181915_1690CC', 'only'],
      [null, 'ego_20260930_181707_1690CC', 'none'],
    ]);
  });
  it('a pair shown before is kept, unless the clocks find a better partner', () => {
    const t = { ...ref('tracin', 'take_20261201-142750'), batch: 1 }, e = { ...ref('ego', 'ego_20260930_181915_1690CC'), batch: 2 };
    const kept = { [t.id]: e.id };
    const other = { ...ref('ego', 'ego_20260930_181707_1690CC'), batch: 3 };
    expect(pairTakes([t, e, other], {}, 60, kept)[0]).toMatchObject({ ego: { id: e.id }, how: 'only' });
    const close = { ...ref('ego', 'ego_20261201_142752_AA'), batch: 3 };
    expect(pairTakes([t, e, close], {}, 60, kept)[0]).toMatchObject({ ego: { id: close.id }, how: 'time' });
  });
  it('of two recordings with the same start, each TRACIN goes with the EGO of its own folder', () => {
    const at = (kind: 'tracin' | 'ego', parent: string): TakeRef => ({ ...ref(kind, kind === 'tracin' ? 'R1_20261201_195623' : 'ego_20261201_195626_1690CC'), id: `${kind}:${parent}`, parent });
    const p = pairTakes([at('tracin', 'A'), at('ego', 'B'), at('ego', 'A'), at('tracin', 'B')]);
    expect(p.map((x) => [x.tracin!.parent, x.ego!.parent])).toEqual([['A', 'A'], ['B', 'B']]);
  });

  it('aligned exports pair among themselves', () => {
    const p = pairTakes([ref('tracin', 'take_20261130-195051'), ref('ego', 'ego_20261130_195052_AA'), ref('tracin', 'take_20261130-195051_aligned'), ref('ego', 'ego_20261130_195052_AA_aligned')]);
    expect(p.map((x) => [x.tracin!.name, x.ego!.name])).toEqual([
      ['take_20261130-195051', 'ego_20261130_195052_AA'], ['take_20261130-195051_aligned', 'ego_20261130_195052_AA_aligned'],
    ]);
  });
  it('a manual pair wins', () => {
    const takes = [ref('tracin', 'tracin_20261130_100000'), ref('ego', 'ego_20261130_100002'), ref('ego', 'ego_20261130_180000')];
    const p = pairTakes(takes, { tracin_20261130_100000: 'ego_20261130_180000' });
    expect(p[0].ego!.name).toBe('ego_20261130_180000');
    expect(p[0].how).toBe('manual');
    expect(p[1]).toMatchObject({ tracin: null, how: 'none' });
  });
});
