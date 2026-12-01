// Manual frame alignment (PLAN 3.6). Canonical direction of a pair: t_T = scale * t_E + offsetSec,
// both in seconds inside their own take. offsetSec > 0 means EGO frame 0 is later than TRACIN slot 0.

export interface PairLink {
  scale: number;
  offsetSec: number;
}

export const egoToTracin = (l: PairLink, tE: number) => l.scale * tE + l.offsetSec;
export const tracinToEgo = (l: PairLink, tT: number) => (tT - l.offsetSec) / l.scale;
/** The same link seen from the other side: t_E = scale' * t_T + offset'. */
export const invertLink = (l: PairLink): PairLink => ({ scale: 1 / l.scale, offsetSec: -l.offsetSec / l.scale });

/** Nearest frame on a uniform grid; exactly between two frames the later one wins. */
export function nearestIndex(t: number, period: number, count: number): number {
  const i = Math.floor(t / period + 0.5 + 1e-9);
  return i < 0 || i >= count ? -1 : i;
}
/** Latest frame at or before t (playback rule). */
export function latestIndex(t: number, period: number, count: number): number {
  const i = Math.floor(t / period + 1e-6);
  return i < 0 || i >= count ? -1 : i;
}

export type Pick = 'first_visible' | 'instant';
export type Grade = 'coarse' | 'fine';

export interface Anchor {
  id: string;
  /** TRACIN slot index inside the take and its absolute slot_seq */
  slot: number;
  slotSeq: number;
  /** EGO global frame index, with the file and in-file sample it maps to */
  egoFrame: number;
  egoFile?: string;
  egoSample?: number;
  pick: Pick;
  grade: Grade;
  enabled: boolean;
  note?: string;
}

export interface TimeBases {
  /** TRACIN slot period, 1/60 s */
  periodT: number;
  /** EGO frame time (s) for a global frame index */
  egoTime(frame: number): number;
  /** actual gap between a frame and the previous existing one (s) */
  egoGapBefore(frame: number): number;
}

/**
 * Offset implied by one anchor. For 'first_visible' picks the event lies between the picked frame and
 * the one before it, so half of that gap is subtracted on both sides; skipping this biases the result
 * by about 8 ms (60 Hz vs 30 fps).
 */
export function anchorOffset(a: Anchor, tb: TimeBases, scale = 1): number {
  let tT = a.slot * tb.periodT;
  let tE = tb.egoTime(a.egoFrame);
  if (a.pick === 'first_visible') {
    tT -= tb.periodT / 2;
    tE -= tb.egoGapBefore(a.egoFrame) / 2;
  }
  return tT - scale * tE;
}

export interface Solution {
  offsetSec: number;
  used: string[];
  residualMs: Record<string, number>;
  rmsMs: number;
  spreadMs: number;
  /** worst-case half width of one anchor: half a slot + half an EGO frame */
  limitMs: number;
}

/**
 * Mean of the enabled anchors. Fine anchors take over as soon as one exists; coarse ones then
 * only get a residual. Returns null when no anchor is enabled.
 */
export function solve(anchors: Anchor[], tb: TimeBases, scale = 1): Solution | null {
  const on = anchors.filter((a) => a.enabled);
  if (!on.length) return null;
  const fine = on.filter((a) => a.grade === 'fine');
  const used = fine.length ? fine : on;
  const offs = used.map((a) => anchorOffset(a, tb, scale));
  const offsetSec = offs.reduce((s, v) => s + v, 0) / offs.length;
  const residualMs: Record<string, number> = {};
  for (const a of on) residualMs[a.id] = (anchorOffset(a, tb, scale) - offsetSec) * 1000;
  const rmsMs = Math.sqrt(offs.reduce((s, v) => s + (v - offsetSec) ** 2, 0) / offs.length) * 1000;
  const spreadMs = (Math.max(...offs) - Math.min(...offs)) * 1000;
  const meanGap = used.reduce((s, a) => s + tb.egoGapBefore(a.egoFrame), 0) / used.length;
  return { offsetSec, used: used.map((a) => a.id), residualMs, rmsMs, spreadMs, limitMs: ((tb.periodT + meanGap) / 2) * 1000 };
}

/** Two anchors are inverted when their order differs between the two sources. */
export function invertedAnchors(anchors: Anchor[]): string[] {
  const on = anchors.filter((a) => a.enabled).slice().sort((a, b) => a.slot - b.slot);
  const bad: string[] = [];
  for (let i = 1; i < on.length; i++) if (on[i].egoFrame < on[i - 1].egoFrame) bad.push(on[i].id);
  return bad;
}

/** Sentence shown next to the signed number, so the sign cannot be misread. */
export function describeOffset(l: PairLink, periodT: number, egoPeriod: number): string {
  const ms = Math.abs(l.offsetSec) * 1000;
  const mag = ms >= 1000 ? `${(ms / 1000).toFixed(3)} s` : `${ms.toFixed(1)} ms`;
  if (Math.abs(l.offsetSec) < 5e-4) return 'both takes start at the same instant';
  if (l.offsetSec > 0) return `EGO starts ${mag} after TRACIN · EGO frame 0 = TRACIN frame ${(l.offsetSec / periodT).toFixed(1)}`;
  return `EGO starts ${mag} before TRACIN · TRACIN frame 0 = EGO frame ${(tracinToEgo(l, 0) / egoPeriod).toFixed(1)}`;
}

export interface AlignmentRecord {
  schema: 'mssv.alignment/1';
  tracin: { name: string; firstSlotSeq: number; slotCount: number };
  ego: { name: string; frameCount: number; timeBasis: string; periodSec: number };
  scale: number;
  offsetSec: number;
  method: 'manual' | 'start' | 'clock' | 'none';
  confirmed: boolean;
  anchors: Anchor[];
  /** the part both takes cover, inclusive ranges; null when they do not overlap */
  common?: { slot: [number, number]; slotSeq: [number, number]; egoFrame: [number, number]; durationSec: number } | null;
  note?: string;
  savedAt: string;
  app: string;
}

export function parseRecord(text: string): AlignmentRecord {
  const r = JSON.parse(text);
  const major = /^mssv\.alignment\/(\d+)$/.exec(r?.schema ?? '');
  if (!major) throw new Error('Not an alignment record.');
  if (Number(major[1]) > 1) throw new Error(`Alignment record schema ${r.schema} is newer than this viewer; it was not applied.`);
  if (typeof r.offsetSec !== 'number' || typeof r.scale !== 'number') throw new Error('The alignment record has no offsetSec or scale.');
  r.anchors = Array.isArray(r.anchors) ? r.anchors : [];
  return r as AlignmentRecord;
}
