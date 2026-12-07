// Which TRACIN take belongs to which EGO take, decided from when each recording started.

export interface TakeRef {
  kind: 'tracin' | 'ego';
  /** unique within the library */
  id: string;
  name: string;
  /** name of the folder the take folder lies in ('' when unknown): what people call the recording */
  parent?: string;
  /** recording start, ms since epoch; null when neither the folder name nor the metadata says */
  startMs: number | null;
  /** takes opened in one go (one Open folder or one drop) share a batch number */
  batch?: number;
}

export interface PairEntry {
  tracin: TakeRef | null;
  ego: TakeRef | null;
  /** EGO start minus TRACIN start, seconds; null when unknown */
  deltaSec: number | null;
  how: 'time' | 'only' | 'manual' | 'none';
}

/** Start time written in a take folder name: ..._YYYYMMDD_HHMMSS or ..._YYYYMMDD-HHMMSS (local time). */
export function timeFromName(name: string): number | null {
  const m = /(?:^|[^0-9])(\d{4})(\d{2})(\d{2})[_\-T ]?(\d{2})(\d{2})(\d{2})(?![0-9])/.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  return new Date(y, mo - 1, d, h, mi, s).getTime();
}

/** Takes written by this viewer's export; they pair among themselves, never with a raw take. */
export const isAlignedExport = (name: string) => /_aligned$/i.test(name);

/**
 * One-to-one pairing. `manual` (tracin id -> ego id) wins; then closest start times, within `toleranceSec`.
 * Takes the clocks cannot pair are still a pair when there is no doubt which belong together: `kept` (pairs
 * shown before, so that opening more folders does not break them), then one TRACIN and one EGO opened in
 * the same batch, then one TRACIN and one EGO in the whole pool. Raw takes and aligned exports are paired
 * as two separate pools.
 */
export function pairTakes(takes: TakeRef[], manual: Record<string, string> = {}, toleranceSec = 60, kept: Record<string, string> = {}): PairEntry[] {
  const out: PairEntry[] = [];
  const delta = (t: TakeRef, e: TakeRef) => (t.startMs != null && e.startMs != null ? (e.startMs - t.startMs) / 1000 : null);
  const usedT = new Set<string>(), usedE = new Set<string>();
  const add = (t: TakeRef, e: TakeRef, how: PairEntry['how']) => { usedT.add(t.id); usedE.add(e.id); out.push({ tracin: t, ego: e, deltaSec: delta(t, e), how }); };

  for (const [tid, eid] of Object.entries(manual)) {
    const t = takes.find((x) => x.kind === 'tracin' && x.id === tid), e = takes.find((x) => x.kind === 'ego' && x.id === eid);
    if (t && e && !usedT.has(t.id) && !usedE.has(e.id)) add(t, e, 'manual');
  }
  for (const aligned of [false, true]) {
    const T = takes.filter((x) => x.kind === 'tracin' && isAlignedExport(x.name) === aligned && !usedT.has(x.id));
    const E = takes.filter((x) => x.kind === 'ego' && isAlignedExport(x.name) === aligned && !usedE.has(x.id));
    const cand: { t: TakeRef; e: TakeRef; d: number }[] = [];
    for (const t of T) for (const e of E) { const d = delta(t, e); if (d != null && Math.abs(d) <= toleranceSec) cand.push({ t, e, d: Math.abs(d) }); }
    // nearest start first; of equally near ones, the two that lie in the same folder belong together
    const apart = (c: { t: TakeRef; e: TakeRef }) => (c.t.parent && c.t.parent === c.e.parent ? 0 : 1);
    cand.sort((a, b) => a.d - b.d || apart(a) - apart(b));
    for (const c of cand) if (!usedT.has(c.t.id) && !usedE.has(c.e.id)) add(c.t, c.e, 'time');
    for (const [tid, eid] of Object.entries(kept)) {
      const t = T.find((x) => x.id === tid), e = E.find((x) => x.id === eid);
      if (t && e && !usedT.has(t.id) && !usedE.has(e.id)) add(t, e, 'only');
    }
    const batches = new Set(T.map((x) => x.batch).filter((b) => b != null));
    for (const b of batches) {
      const bt = T.filter((x) => x.batch === b), be = E.filter((x) => x.batch === b);
      if (bt.length === 1 && be.length === 1 && !usedT.has(bt[0].id) && !usedE.has(be[0].id)) add(bt[0], be[0], 'only');
    }
    const restT = T.filter((x) => !usedT.has(x.id)), restE = E.filter((x) => !usedE.has(x.id));
    if (restT.length === 1 && restE.length === 1 && T.length === 1 && E.length === 1) add(restT[0], restE[0], 'only');
  }
  for (const x of takes) {
    if (x.kind === 'tracin' && !usedT.has(x.id)) out.push({ tracin: x, ego: null, deltaSec: null, how: 'none' });
    if (x.kind === 'ego' && !usedE.has(x.id)) out.push({ tracin: null, ego: x, deltaSec: null, how: 'none' });
  }
  // pairs first, by recording time; then the takes left alone
  const when = (p: PairEntry) => p.tracin?.startMs ?? p.ego?.startMs ?? Infinity;
  const rank = (p: PairEntry) => (p.tracin && p.ego ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || when(a) - when(b) || (a.tracin ?? a.ego)!.name.localeCompare((b.tracin ?? b.ego)!.name));
}
