// Hands of the EGO wearer, frame by frame, from the stereo fisheye picture.
//
// Per eye: (1) the hand model looks at the whole eye picture, scaled down, to find where hands are;
// (2) each hand found (and each hand of the previous frame the model missed) is looked at again in a
// virtual pinhole view aimed at it, which removes the lens distortion and gives the model a close-up.
// Then the two eyes' hands are matched by how well their rays meet in space and fused (fuse.ts).
import { EgoTake } from '../ego/take';
import { FrameDecoder } from '../media/decoder';
import { EyeHand, Hand, LANDMARKS, STEREO_LIMITS, Side, chirality, fuseMono, fuseStereo, triangulateHand } from './fuse';
import { FisheyeCamera, Pixels, PinholeView, StereoRig, V3, dot, inCam, lookAtView, mtv, projectFisheye, renderView, unit, unprojectFisheye, viewRay } from './geometry';
import { GlViewRenderer } from './glview';
import { HandModel } from './mediapipe';

export interface FrameHands { left: Hand | null; right: Hand | null }

export interface TrackOptions {
  /** the camera is worn upside down (the viewer's "rotate 180°") */
  flip: boolean;
  /** read every frame back and draw the close-ups in memory even where the graphics card could (for comparison) */
  readBack?: boolean;
  /** search every close-up afresh instead of following the hand from the frame before (for comparison) */
  noFollow?: boolean;
}

const DETECT_SCALE = 0.5; // the whole-eye pass runs on a half-size picture
/** With both hands followed from the frame before, the whole-eye pass only runs every this many frames. */
const DETECT_EVERY = 6;
const DETECT_EVERY_SETTLED = 30;
const CROP = 320; // side of the close-up view, pixels
const deg = Math.PI / 180;

/** `stream`: which of the model's streams has been following this hand (one per eye and side), if any */
interface Candidate { dir: V3; radius: number; stream?: number }
const streamOf = (k: 0 | 1, side: Side) => k * 2 + (side === 'right' ? 1 : 0);

function centreOf(rays: ArrayLike<number>): Candidate {
  const c = [0, 0, 0];
  for (let i = 0; i < LANDMARKS; i++) for (let k = 0; k < 3; k++) c[k] += rays[i * 3 + k];
  const dir = unit(c);
  let radius = 0;
  for (let i = 0; i < LANDMARKS; i++) radius = Math.max(radius, Math.acos(Math.min(1, dot(dir, [rays[i * 3], rays[i * 3 + 1], rays[i * 3 + 2]]))));
  return { dir, radius };
}
const angle = (a: V3, b: V3) => Math.acos(Math.max(-1, Math.min(1, dot(a, b))));

export class HandTracker {
  private rgba: Uint8Array | null = null;
  /** draws the close-ups on the graphics card; null where that is not possible, and the frame is read back instead */
  private gl: GlViewRenderer | null;
  private small: OffscreenCanvas;
  private count = 0;
  private crop = new ImageData(CROP, CROP);
  /** share of fused hands whose model label agrees with the hand's own shape (diagnostic) */
  labelChecks = { agree: 0, disagree: 0 };
  /** model runs so far, for timing */
  runs = 0;
  /** where the time went, ms summed over frames; closeUps / searches count the model runs of each kind */
  ms = { copy: 0, render: 0, closeUp: 0, searchDraw: 0, search: 0, closeUps: 0, searches: 0, followed: 0 };
  /** per stream: the model had the hand at its last picture */
  private had: boolean[] = [];

  constructor(private rig: StereoRig, private eyeX: [number, number], private frameW: number, private frameH: number, private model: HandModel, private opts: TrackOptions) {
    this.gl = opts.readBack ? null : GlViewRenderer.create(CROP, frameW, frameH);
    this.small = new OffscreenCanvas(Math.round(rig.cam0.width * DETECT_SCALE), Math.round(rig.cam0.height * DETECT_SCALE));
  }

  private cam(k: 0 | 1): FisheyeCamera { return k === 0 ? this.rig.cam0 : this.rig.cam1; }

  /** Close-up of one eye aimed at `c`; the hand nearest to the middle of the view, in that eye's terms. */
  private closeUp(pixels: Pixels | null, k: 0 | 1, c: Candidate): EyeHand | null {
    const cam = this.cam(k);
    const view: PinholeView = lookAtView(c.dir, Math.max(28 * deg, Math.min(95 * deg, c.radius * 2 * 1.9)), CROP, this.opts.flip);
    const t0 = performance.now();
    if (pixels) renderView(pixels, this.eyeX[k], cam, view, this.crop.data);
    else this.gl!.render(this.eyeX[k], cam, view);
    const t1 = performance.now();
    this.runs++;
    const image = pixels ? this.crop : this.gl!.canvas;
    type Hit = ReturnType<HandModel['detect']>[number];
    // the hand nearest to the middle; whatever is far from it is not the hand this view was aimed at
    const pick = (hits: Hit[]) => {
      let best: { hit: Hit; d: number } | null = null;
      for (const hit of hits) {
        let mx = 0, my = 0;
        for (let i = 0; i < LANDMARKS; i++) { mx += hit.px[i * 2] / LANDMARKS; my += hit.px[i * 2 + 1] / LANDMARKS; }
        const d = Math.hypot(mx - (CROP - 1) / 2, my - (CROP - 1) / 2);
        if (!best || d < best.d) best = { hit, d };
      }
      return best && best.d <= CROP * 0.35 ? best : null;
    };
    let best: ReturnType<typeof pick> = null, searched = false;
    const st = c.stream !== undefined && c.stream < this.model.streams && !this.opts.noFollow ? c.stream : undefined;
    if (st !== undefined) {
      // the view moves with the hand, so to the model this is one steady stream: it goes on from the last picture
      const hits = this.model.follow(st, image, CROP, CROP);
      best = pick(hits);
      this.ms.followed++;
      // nothing right after having had the hand means it slipped, not that the hand is gone: look afresh.
      // (Nothing after nothing was already a fresh look at this picture.)
      searched = !hits.length && !this.had[st];
      if (!best && hits.length) this.model.forget(st); // it follows some other hand
      this.had[st] = !!best;
    }
    if (!best && !searched) best = pick(this.model.detect(image, CROP, CROP));
    this.ms.render += t1 - t0; this.ms.closeUp += performance.now() - t1; this.ms.closeUps++;
    if (!best) return null;
    const px = new Float32Array(LANDMARKS * 2), rays = new Float32Array(LANDMARKS * 3), shape = new Float32Array(LANDMARKS * 3);
    for (let i = 0; i < LANDMARKS; i++) {
      const r = viewRay(view, best.hit.px[i * 2], best.hit.px[i * 2 + 1]);
      rays.set(r, i * 3);
      projectFisheye(cam, r[0], r[1], r[2], px, i * 2);
      shape.set(mtv(view.R, [best.hit.shape[i * 3], best.hit.shape[i * 3 + 1], best.hit.shape[i * 3 + 2]]), i * 3);
    }
    return { cam: k, px, rays, shape, side: best.hit.side, score: best.hit.score };
  }

  /**
   * Every hand of one eye: found in the whole picture (`search`) or carried over from the previous frame,
   * then seen close up.
   */
  private eyeHands(source: CanvasImageSource, pixels: Pixels | null, k: 0 | 1, prev: FrameHands | null, search: boolean): EyeHand[] {
    const cam = this.cam(k), cands: Candidate[] = [];
    if (search) {
      const t0 = performance.now();
      const g = this.small.getContext('2d')!;
      g.drawImage(source, this.eyeX[k], 0, cam.width, cam.height, 0, 0, this.small.width, this.small.height);
      const t1 = performance.now();
      this.runs++;
      const found = this.model.detect(this.small, this.small.width, this.small.height);
      this.ms.searchDraw += t1 - t0; this.ms.search += performance.now() - t1; this.ms.searches++;
      for (const hit of found) {
        const rays = new Float32Array(LANDMARKS * 3);
        for (let i = 0; i < LANDMARKS; i++) rays.set(unprojectFisheye(cam, (hit.px[i * 2] + 0.5) / DETECT_SCALE - 0.5, (hit.px[i * 2 + 1] + 0.5) / DETECT_SCALE - 0.5), i * 3);
        cands.push(centreOf(rays));
      }
    }
    for (const h of prev ? [prev.left, prev.right] : []) {
      if (!h) continue;
      const rays = new Float32Array(LANDMARKS * 3);
      for (let i = 0; i < LANDMARKS; i++) rays.set(unit(inCam(this.rig, k, [h.X[i * 3], h.X[i * 3 + 1], h.X[i * 3 + 2]])), i * 3);
      const c = centreOf(rays);
      if (c.dir[2] <= 0.2) continue;
      const mine: Candidate = { ...c, stream: streamOf(k, h.side) };
      // found afresh in this frame as well: the fresh place is used, the stream goes on
      const fresh = cands.find((o) => angle(o.dir, c.dir) < Math.max(5 * deg, o.radius));
      if (!fresh) cands.push(mine);
      else if (fresh.stream === undefined) fresh.stream = mine.stream;
    }
    const out: EyeHand[] = [];
    for (const c of cands) {
      const e = this.closeUp(pixels, k, c);
      if (!e) continue;
      // two candidates can lead to the same hand: keep the more confident one
      const ec = centreOf(e.rays), same = out.findIndex((o) => angle(centreOf(o.rays).dir, ec.dir) < 4 * deg);
      if (same < 0) out.push(e);
      else if (e.score > out[same].score) out[same] = e;
    }
    return out;
  }

  /** The wearer's hands in one decoded EGO frame. `prev` is the result of the frame before, if any. */
  async track(source: VideoFrame, prev: FrameHands | null): Promise<FrameHands> {
    const tc = performance.now();
    if (this.gl) try { this.gl.setFrame(source); } catch { this.gl.dispose(); this.gl = null; }
    let pixels: Pixels | null = null;
    if (!this.gl) {
      // one read-back of the whole frame; the close-ups are cut from it
      this.rgba ??= new Uint8Array(this.frameW * this.frameH * 4);
      await source.copyTo(this.rgba, { format: 'RGBA' } as VideoFrameCopyToOptions);
      pixels = { data: this.rgba, width: this.frameW, height: this.frameH };
    }
    this.ms.copy += performance.now() - tc;
    // looking for hands in the whole picture costs as much as two close-ups: only when one is missing, and now and then
    // (rarely while both eyes agree on both hands: there is then little it could add)
    const settled = !!prev?.left?.stereo && !!prev?.right?.stereo;
    const search = !prev || !prev.left || !prev.right || this.count % (settled ? DETECT_EVERY_SETTLED : DETECT_EVERY) === 0;
    this.count++;
    const eyes: [EyeHand[], EyeHand[]] = [this.eyeHands(source, pixels, 0, prev, search), this.eyeHands(source, pixels, 1, prev, search)];

    // match across the eyes: the pairs whose rays meet best, one hand each
    const pairs: { a: number; b: number; gap: number }[] = [];
    eyes[0].forEach((ea, a) => eyes[1].forEach((eb, b) => { const gap = triangulateHand(this.rig, ea, eb).gap; if (gap <= STEREO_LIMITS.maxGap) pairs.push({ a, b, gap }); }));
    pairs.sort((x, y) => x.gap - y.gap);
    const used: [Set<number>, Set<number>] = [new Set(), new Set()];
    const hands: Hand[] = [];
    const sideOf = (a: EyeHand, b?: EyeHand): Side => (!b || a.side === b.side || a.score >= b.score ? a.side : b.side);
    for (const p of pairs) {
      if (used[0].has(p.a) || used[1].has(p.b)) continue;
      const h = fuseStereo(this.rig, eyes[0][p.a], eyes[1][p.b], sideOf(eyes[0][p.a], eyes[1][p.b]));
      if (!h) continue;
      used[0].add(p.a); used[1].add(p.b);
      hands.push(h);
    }
    // seen by one eye only: look for it in the other eye where it should be, else keep it as a one-eye hand
    for (const k of [0, 1] as const) eyes[k].forEach((e, i) => {
      if (used[k].has(i)) return;
      const mono = fuseMono(this.rig, e, e.side);
      if (!mono) return;
      const other = (1 - k) as 0 | 1;
      const rays = new Float32Array(LANDMARKS * 3);
      for (let j = 0; j < LANDMARKS; j++) rays.set(unit(inCam(this.rig, other, [mono.X[j * 3], mono.X[j * 3 + 1], mono.X[j * 3 + 2]])), j * 3);
      const c: Candidate = { ...centreOf(rays), stream: streamOf(other, e.side) };
      const again = c.dir[2] > 0.2 ? this.closeUp(pixels, other, c) : null;
      const both = again ? (k === 0 ? fuseStereo(this.rig, e, again, sideOf(e, again)) : fuseStereo(this.rig, again, e, sideOf(e, again))) : null;
      // the same hand may already be there (found from the other eye's side of this loop)
      const dup = (h: Hand) => hands.some((o) => Math.hypot(o.X[0] - h.X[0], o.X[1] - h.X[1], o.X[2] - h.X[2]) < 0.06);
      const h = both ?? mono;
      if (!dup(h)) hands.push(h);
    });

    for (const h of hands) if (h.stereo) { const c = chirality(h.X); if (Math.abs(c) > 0.15) (c > 0 === (h.side === 'right') ? this.labelChecks.agree++ : this.labelChecks.disagree++); }

    // one left and one right at most: the better hand keeps its side, a second one of the same side takes the other
    hands.sort((x, y) => Number(y.stereo) - Number(x.stereo) || y.score - x.score);
    const out: FrameHands = { left: null, right: null };
    for (const h of hands) {
      if (!out[h.side]) out[h.side] = h;
      else { const o: Side = h.side === 'left' ? 'right' : 'left'; if (!out[o]) out[o] = { ...h, side: o, score: h.score * 0.5 }; }
    }
    return out;
  }

  close() { this.gl?.dispose(); this.gl = null; }
}

export interface HandTrack {
  model: string;
  flip: boolean;
  /** per EGO take frame; null where the frame was not processed or could not be decoded */
  frames: (FrameHands | null)[];
  stats: {
    processed: number;
    left: number; right: number;
    /** hands seen by both eyes, out of left + right */
    stereo: number;
    /** median over stereo hands: distance between the eyes' rays (mm), shape fit (mm), scale */
    gapMm: number; fitMm: number; scale: number;
    /** share of stereo hands whose label matches their shape, 0..1 (NaN when none could be judged) */
    labelAgreement: number;
    msPerFrame: number;
    /** ms per frame by step, and model runs per frame */
    timing: { decode: number; copy: number; render: number; closeUp: number; searchDraw: number; search: number; closeUps: number; searches: number; followed: number };
  };
}

const med = (v: number[]) => { const s = v.slice().sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN; };

/**
 * Tracks the hands over EGO take frames [from, to]. Decodes with its own decoder so the viewer's playback
 * is not disturbed. `onProgress` is called after every frame and may be used to draw; returning false stops.
 */
export async function trackTake(ego: EgoTake, rig: StereoRig, model: HandModel, opts: TrackOptions, colorSpace: VideoColorSpaceInit | undefined, from: number, to: number, onProgress: (done: number, total: number, frame: number, hands: FrameHands | null) => boolean | void): Promise<HandTrack> {
  const eyeX: [number, number] = [rig.eye0 === 'right' ? ego.eyeCrop.right[0] : ego.eyeCrop.left[0], rig.eye1 === 'left' ? ego.eyeCrop.left[0] : ego.eyeCrop.right[0]];
  const tracker = new HandTracker(rig, eyeX, ego.width, ego.height, model, opts);
  const decoder = new FrameDecoder(ego.segments, colorSpace);
  const frames: (FrameHands | null)[] = new Array(ego.frameCount).fill(null);
  const gaps: number[] = [], fits: number[] = [], scales: number[] = [];
  let prev: FrameHands | null = null, processed = 0, left = 0, right = 0, stereo = 0;
  const t0 = performance.now();
  let decodeMs = 0;
  try {
    for (let f = from; f <= to; f++) {
      const td = performance.now();
      const d = await decoder.get(ego.sampleOf(f));
      decodeMs += performance.now() - td;
      let hands: FrameHands | null = null;
      if (d) {
        try { hands = await tracker.track(d.frame, prev); } finally { d.frame.close(); }
        processed++;
        for (const h of [hands.left, hands.right]) if (h) { if (h.side === 'left') left++; else right++; if (h.stereo) { stereo++; gaps.push(h.gap * 1000); fits.push(h.fit * 1000); scales.push(h.scale); } }
      }
      frames[f] = hands;
      prev = hands;
      if (onProgress(f - from + 1, to - from + 1, f, hands) === false) break;
    }
  } finally { decoder.close(); tracker.close(); }
  const lc = tracker.labelChecks, tm = tracker.ms, n = Math.max(1, processed);
  return { model: model.name, flip: opts.flip, frames, stats: { processed, left, right, stereo, gapMm: med(gaps), fitMm: med(fits), scale: med(scales), labelAgreement: lc.agree + lc.disagree ? lc.agree / (lc.agree + lc.disagree) : NaN, msPerFrame: processed ? (performance.now() - t0) / processed : NaN, timing: { decode: decodeMs / n, copy: tm.copy / n, render: tm.render / n, closeUp: tm.closeUp / n, searchDraw: tm.searchDraw / n, search: tm.search / n, closeUps: tm.closeUps / n, searches: tm.searches / n, followed: tm.followed / n } } };
}
