import { type CSSProperties, ReactNode, useEffect, useRef } from 'react';
import { Video } from 'lucide-react';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Hand } from '../core/hands/fuse';
import { StereoRig, inCam, projectFisheye } from '../core/hands/geometry';
import { FINGER_BONE, fingersToLandmarks, retargetFingers } from '../core/hands/retarget';
import { FrameHands } from '../core/hands/tracker';
import { Overlay, PARENTS, isLeftBone, isRightBone, viewHasPose } from '../core/tracin/take';
import { Session } from './session';

export const LEFT_COLOR = '#ff9d3c';
export const RIGHT_COLOR = '#4ade80';
/** Which motions of the take are drawn: its own (worked out while recording) and the one worked over offline. */
export interface MotionChoice { online: boolean; offline: boolean }
/** The offline motion is drawn in colours of its own, so that both can be on screen together. */
export const MOTION_COLORS = {
  online: { left: LEFT_COLOR, right: RIGHT_COLOR, body: '#e6e8eb' },
  offline: { left: '#f472b6', right: '#818cf8', body: '#c4b5fd' },
} as const;

function drawMissing(ctx: CanvasRenderingContext2D, w: number, h: number, text: string, keep: boolean) {
  if (keep) { ctx.fillStyle = 'rgba(15,17,20,0.6)'; ctx.fillRect(0, 0, w, h); }
  else { ctx.fillStyle = '#0c0d10'; ctx.fillRect(0, 0, w, h); }
  ctx.fillStyle = '#e6e8eb';
  ctx.font = `${Math.round(h / 22)}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText(text, w / 2, h / 2);
  ctx.textAlign = 'left';
}

export interface TracinLayers { skeleton: boolean; contour: boolean; keypoints: boolean }
/** A canvas that shows the TRACIN video with one motion of the take projected onto it. */
export interface TracinTarget { which: 'online' | 'offline'; canvas: HTMLCanvasElement | null }
/** The pictures are drawn at half the video's size: they are shown small, in a corner of the 3D views. */
const PICTURE_SCALE = 0.5;

/**
 * Draws the TRACIN video frame of a slot into every target canvas, each with the skeleton of its own motion
 * (and the contour and keypoints of the take). One decode serves all of them. Renders nothing itself.
 */
export function TracinPictures({ session, slot, sample, layers, targets, size }: { session: Session; slot: number; sample: number; layers: TracinLayers; targets: TracinTarget[]; /** changes when the pictures are shown at another size: they are drawn again, with lines to match */ size?: unknown }) {
  const shown = useRef({ sample: -2, has: false });
  // Requests are numbered: a decoded picture is drawn unless a newer one is already on screen. Dropping
  // every picture that arrives after the next request was made would freeze the panel under load.
  const req = useRef({ made: 0, drawn: 0 });
  const take = session.tracin!, vid = session.tracinVideo;
  const W = vid?.width ?? take.meta?.calibration?.camera?.width ?? 1920, H = vid?.height ?? take.meta?.calibration?.camera?.height ?? 1200;
  const live = targets.filter((t) => t.canvas);
  const key = live.map((t) => t.which).join();

  useEffect(() => {
    const mine = ++req.current.made;
    const stale = () => mine < req.current.drawn;
    const ctxs = live.map((t) => {
      const cv = t.canvas!, w = Math.round(W * PICTURE_SCALE), h = Math.round(H * PICTURE_SCALE);
      if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
      const ctx = cv.getContext('2d')!;
      ctx.setTransform(PICTURE_SCALE, 0, 0, PICTURE_SCALE, 0, 0); // everything below is in video pixels
      // lines keep about 1.5 px on screen however small the picture is shown
      const thick = Math.max(3, (1.5 * W) / Math.max(1, cv.clientWidth));
      return { ctx, which: t.which, thick };
    });
    if (!ctxs.length) return;
    const overlays = async () => {
      if (slot < 0) return;
      const proj = take.projector;
      for (const { ctx, which, thick } of ctxs) {
        const m = (which === 'offline' ? take.offline : null) ?? take.online;
        if (!layers.skeleton || !proj || !viewHasPose(m, slot)) continue;
        const j = m.joints.subarray(slot * 165, slot * 165 + 165), px = new Float32Array(110), ok = new Uint8Array(55), col = MOTION_COLORS[which];
        for (let b = 0; b < 55; b++) ok[b] = proj.project(j[b * 3], j[b * 3 + 1], j[b * 3 + 2], px, b * 2) ? 1 : 0;
        ctx.lineWidth = thick;
        for (let b = 2; b < 55; b++) { // bone 0 (Entity) is a reference frame, not a joint
          const p = PARENTS[b];
          if (!ok[b] || !ok[p]) continue;
          ctx.strokeStyle = isLeftBone(b) ? col.left : isRightBone(b) ? col.right : col.body;
          ctx.beginPath(); ctx.moveTo(px[p * 2], px[p * 2 + 1]); ctx.lineTo(px[b * 2], px[b * 2 + 1]); ctx.stroke();
        }
      }
      if (layers.contour || layers.keypoints) {
        const ov: Overlay | null = await take.overlayAt(slot);
        if (!ov || mine !== req.current.drawn) return;
        for (const { ctx, thick } of ctxs) {
          if (layers.contour) for (const p of ov.people) {
            ctx.strokeStyle = p.selected ? '#38bdf8' : 'rgba(148,163,184,0.8)'; ctx.lineWidth = thick * 0.7;
            for (const ring of p.rings) {
              ctx.beginPath();
              for (let i = 0; i < ring.length; i += 2) i ? ctx.lineTo(ring[i], ring[i + 1]) : ctx.moveTo(ring[i], ring[i + 1]);
              ctx.closePath(); ctx.stroke();
            }
            ctx.strokeRect(p.bbox[0], p.bbox[1], p.bbox[2] - p.bbox[0], p.bbox[3] - p.bbox[1]);
          }
          if (layers.keypoints && ov.keypoints) {
            ctx.fillStyle = '#fde047';
            for (let k = 0; k < 17; k++) if (ov.keypoints[k * 3 + 2] > 0.2) { ctx.beginPath(); ctx.arc(ov.keypoints[k * 3], ov.keypoints[k * 3 + 1], thick * 2, 0, 7); ctx.fill(); }
            for (const hnd of ov.hands) if (hnd.label) {
              ctx.strokeStyle = hnd.label === 1 ? LEFT_COLOR : RIGHT_COLOR; ctx.lineWidth = thick;
              ctx.strokeRect(hnd.cx - hnd.side / 2, hnd.cy - hnd.side / 2, hnd.side, hnd.side);
            }
          }
        }
      }
    };
    (async () => {
      if (slot < 0) { req.current.drawn = mine; for (const { ctx } of ctxs) drawMissing(ctx, W, H, 'outside the take', false); shown.current = { sample: -2, has: false }; return; }
      if (sample < 0 || !session.tracinDecoder) {
        // no video frame for this slot: keep the previous picture dimmed and say so
        req.current.drawn = mine;
        for (const { ctx } of ctxs) drawMissing(ctx, W, H, session.tracinDecoder ? 'no video frame for this frame' : 'no video', shown.current.has);
        shown.current.sample = -2;
        await overlays();
        return;
      }
      const d = await session.tracinDecoder.get(sample);
      if (!d) return;
      if (stale()) { d.frame.close(); return; }
      req.current.drawn = mine;
      for (const { ctx } of ctxs) ctx.drawImage(d.frame, 0, 0, W, H);
      d.frame.close();
      shown.current = { sample, has: true };
      await overlays();
    })();
  }, [session, slot, sample, layers.skeleton, layers.contour, layers.keypoints, key, targets[0]?.canvas ?? null, targets[1]?.canvas ?? null, take.shown, size]);

  return null;
}

/** The 21 hand landmarks as a skeleton: wrist to each finger base, then along each finger. */
const HAND_LINKS: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

/**
 * One tracked hand on one eye's picture. The lines are the fused 3D hand projected into that eye; the dots
 * are where the hand model put the landmarks in that eye (absent when only the other eye saw the hand), so
 * the distance between dots and line ends shows how well the two eyes agree.
 */
function drawHand(ctx: CanvasRenderingContext2D, rig: StereoRig, cam: 0 | 1, hand: Hand, w: number, h: number, rotate: boolean) {
  const c = cam === 0 ? rig.cam0 : rig.cam1, p = new Float32Array(42), ok = new Uint8Array(21);
  for (let i = 0; i < 21; i++) { const q = inCam(rig, cam, [hand.X[i * 3], hand.X[i * 3 + 1], hand.X[i * 3 + 2]]); ok[i] = projectFisheye(c, q[0], q[1], q[2], p, i * 2) ? 1 : 0; }
  const X = (u: number) => (rotate ? w - 1 - u : u), Y = (v: number) => (rotate ? h - 1 - v : v);
  const color = hand.side === 'left' ? LEFT_COLOR : RIGHT_COLOR;
  ctx.strokeStyle = color; ctx.lineWidth = 4; ctx.globalAlpha = hand.stereo ? 1 : 0.55;
  ctx.beginPath();
  for (const [a, b] of HAND_LINKS) if (ok[a] && ok[b]) { ctx.moveTo(X(p[a * 2]), Y(p[a * 2 + 1])); ctx.lineTo(X(p[b * 2]), Y(p[b * 2 + 1])); }
  ctx.stroke();
  const seen = hand.px[cam];
  if (seen) { ctx.fillStyle = '#ffffff'; for (let i = 0; i < 21; i++) { ctx.beginPath(); ctx.arc(X(seen[i * 2]), Y(seen[i * 2 + 1]), 5, 0, 7); ctx.fill(); } }
  ctx.globalAlpha = 1;
  if (ok[0]) {
    ctx.fillStyle = color; ctx.font = '34px system-ui, sans-serif';
    ctx.fillText(`${hand.side === 'left' ? 'L' : 'R'} ${(hand.depth * 100).toFixed(0)} cm${hand.stereo ? '' : ' (one eye)'}`, X(p[0]) + 14, Y(p[1]) + 40);
  }
}

/**
 * The finger pose the TRACIN motion has at this instant, drawn on an EGO picture: the skeleton's hand is laid
 * on the tracked hand (same wrist, same palm orientation, scaled to the same palm size), so the only thing
 * that differs from the tracked hand is how the fingers are bent. This is how the take's fingers, or the
 * polished ones, can be judged against the picture without knowing where the camera sits on the head.
 */
function skeletonHandOnEgo(hand: Hand, rot: ArrayLike<number>, offsets: ArrayLike<number>): Float32Array {
  const fit = retargetFingers(hand.X, hand.side, offsets), first = FINGER_BONE[hand.side];
  const local = new Float32Array(60);
  for (let f = 0; f < 5; f++) for (let k = 0; k < 3; k++) for (let c = 0; c < 4; c++) local[(f * 3 + k) * 4 + c] = rot[(first[f] + k) * 4 + c];
  const lm = fingersToLandmarks(local, fit.hand, hand.side, offsets);
  // palm size: mean distance from the wrist to the four knuckles, tracked against skeleton
  let a = 0, b = 0;
  for (const i of [5, 9, 13, 17]) { a += Math.hypot(hand.X[i * 3] - hand.X[0], hand.X[i * 3 + 1] - hand.X[1], hand.X[i * 3 + 2] - hand.X[2]); b += Math.hypot(lm[i * 3], lm[i * 3 + 1], lm[i * 3 + 2]); }
  const s = b > 0 ? a / b : 1;
  for (let i = 0; i < 21; i++) for (let c = 0; c < 3; c++) lm[i * 3 + c] = lm[i * 3 + c] * s + hand.X[c];
  return lm;
}
function drawSkeletonHand(ctx: CanvasRenderingContext2D, rig: StereoRig, cam: 0 | 1, X: Float32Array, w: number, h: number, rotate: boolean) {
  const c = cam === 0 ? rig.cam0 : rig.cam1, p = new Float32Array(42), ok = new Uint8Array(21);
  for (let i = 0; i < 21; i++) { const q = inCam(rig, cam, [X[i * 3], X[i * 3 + 1], X[i * 3 + 2]]); ok[i] = projectFisheye(c, q[0], q[1], q[2], p, i * 2) ? 1 : 0; }
  const PX = (u: number) => (rotate ? w - 1 - u : u), PY = (v: number) => (rotate ? h - 1 - v : v);
  ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 5;
  ctx.beginPath();
  for (const [a, b] of HAND_LINKS) if (a !== 0 && b !== 17 && ok[a] && ok[b]) { ctx.moveTo(PX(p[a * 2]), PY(p[a * 2 + 1])); ctx.lineTo(PX(p[b * 2]), PY(p[b * 2 + 1])); }
  ctx.stroke();
}

/** Both eyes of the EGO frame as two panels, drawn from one decoded frame so they always show the same instant. */
export function EgoStereo({ session, frame, rotate, hands, slot, takeFingers, onDrawn, tools }: { session: Session; frame: number; rotate: boolean; hands?: FrameHands | null; /** TRACIN slot on screen and whether to draw its finger pose on the tracked hands */ slot?: number; takeFingers?: boolean; onDrawn?: (left: HTMLCanvasElement, right: HTMLCanvasElement) => void; tools?: ReactNode }) {
  const left = useRef<HTMLCanvasElement>(null), right = useRef<HTMLCanvasElement>(null);
  const ego = session.ego!;
  const crop = ego.eyeCrop, H = ego.height;
  const wL = crop.left[1] - crop.left[0], wR = crop.right[1] - crop.right[0];
  const req = useRef({ made: 0, drawn: 0 });
  // The TRACIN slot changes twice per EGO frame. It is read when the picture is drawn, not watched: watching it
  // decoded every EGO frame a second time, from the keyframe, and made playback stutter.
  const slotNow = useRef(slot);
  slotNow.current = slot;

  useEffect(() => {
    const mine = ++req.current.made;
    const leftCanvas = left.current!, rightCanvas = right.current!;
    const cl = leftCanvas.getContext('2d')!, cr = rightCanvas.getContext('2d')!;
    (async () => {
      if (frame < 0 || !session.egoDecoder) {
        const msg = session.egoDecoder ? 'outside the take' : 'cannot decode the video';
        req.current.drawn = mine;
        drawMissing(cl, wL, H, msg, false); drawMissing(cr, wR, H, msg, false);
        return;
      }
      const d = await session.egoFrameImage(frame);
      if (!d) return;
      if (mine < req.current.drawn || session.ego !== ego || left.current !== leftCanvas || right.current !== rightCanvas) { d.frame.close(); return; }
      req.current.drawn = mine;
      // a camera mounted upside down swaps the eyes as well as turning each picture
      const draw = (ctx: CanvasRenderingContext2D, w: number, src: [number, number]) => {
        ctx.save();
        if (rotate) { ctx.translate(w, H); ctx.rotate(Math.PI); }
        ctx.drawImage(d.frame, src[0], 0, src[1] - src[0], H, 0, 0, w, H); // the IMU strip at the left edge is never drawn
        ctx.restore();
      };
      draw(cl, wL, rotate ? crop.right : crop.left);
      draw(cr, wR, rotate ? crop.left : crop.right);
      d.frame.close();
      // the 3D view takes its EGO pictures from these canvases, before anything is drawn over them
      onDrawn?.(leftCanvas, rightCanvas);
      const rig = session.rig;
      if (hands && rig) for (const hand of [hands.left, hands.right]) {
        if (!hand) continue;
        // the left panel shows the left eye, or the right eye turned round when the camera is upside down
        const camOf = (eye: 'left' | 'right'): 0 | 1 => (rig.eye0 === eye ? 0 : 1);
        drawHand(cl, rig, camOf(rotate ? 'right' : 'left'), hand, wL, H, rotate);
        drawHand(cr, rig, camOf(rotate ? 'left' : 'right'), hand, wR, H, rotate);
        const T = session.tracin;
        const at = slotNow.current;
        if (takeFingers && T && T.boneOffsets && at != null && T.hasPose(at)) {
          const sk = skeletonHandOnEgo(hand, T.rotAt(at), T.boneOffsets);
          drawSkeletonHand(cl, rig, camOf(rotate ? 'right' : 'left'), sk, wL, H, rotate);
          drawSkeletonHand(cr, rig, camOf(rotate ? 'left' : 'right'), sk, wR, H, rotate);
        }
      }
    })();
  }, [session, ego, frame, rotate, hands, takeFingers, onDrawn, session.tracin?.shown]);

  const w = frame >= 0 ? ego.where(frame) : null;
  const tip = w ? `${w.file} #${w.sample}${ego.captureSeq ? ` · capture_seq ${ego.captureSeq[frame]}` : ''}` : '';
  return (
    <Card size="sm" className="panel video ego">
      <CardHeader className="panel-title" title={ego.name}>
        <CardTitle className="flex items-center gap-1.5"><Video className="size-3.5 text-muted-foreground" aria-hidden="true" /><h2>EGO stereo</h2></CardTitle>
        <span className="num frame-readout" title={tip}>Frame {frame >= 0 ? frame : '–'}</span>
        <div className="tools">{tools}</div>
      </CardHeader>
      <div className="eyes" style={{ '--widest-eye-aspect': Math.max(wL, wR) / H } as CSSProperties}>
        <div className="eye">
          <canvas ref={left} width={wL} height={H} aria-label="Left eye video" role="img" />
          <span className="view-label eye-label" aria-hidden="true">Left eye</span>
        </div>
        <div className="eye">
          <canvas ref={right} width={wR} height={H} aria-label="Right eye video" role="img" />
          <span className="view-label eye-label" aria-hidden="true">Right eye</span>
        </div>
      </div>
    </Card>
  );
}

export type EgoEye = 'left' | 'right' | 'both';

export function EgoVideo({ session, frame, eye, rotate, focused, onFocus }: { session: Session; frame: number; eye: EgoEye; rotate: boolean; focused: boolean; onFocus: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const ego = session.ego!;
  const crop = ego.eyeCrop;
  const sx = eye === 'both' ? Math.min(crop.left[0], crop.right[0]) : crop[eye][0];
  const sw = eye === 'both' ? Math.max(crop.left[1], crop.right[1]) - sx : crop[eye][1] - crop[eye][0];
  const H = ego.height;
  const has = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const ctx = ref.current!.getContext('2d')!;
    (async () => {
      if (frame < 0 || !session.egoDecoder) { drawMissing(ctx, sw, H, session.egoDecoder ? 'outside the take' : 'cannot decode the video', false); has.current = false; return; }
      const d = await session.egoFrameImage(frame);
      if (!d) return;
      if (cancelled) { d.frame.close(); return; }
      ctx.save();
      if (rotate) { ctx.translate(sw, H); ctx.rotate(Math.PI); } // the camera never rotates recordings; this is a per-device view setting
      ctx.drawImage(d.frame, sx, 0, sw, H, 0, 0, sw, H); // the IMU strip at the left edge is cropped away
      ctx.restore();
      d.frame.close();
      has.current = true;
    })();
    return () => { cancelled = true; };
  }, [session, frame, eye, rotate, sx, sw]);

  const w = frame >= 0 ? ego.where(frame) : null;
  return (
    <Card size="sm" className={`panel video ${focused ? 'focused-e' : ''}`} onMouseDown={onFocus}>
      <CardHeader className="panel-title" title={ego.name}>
        <CardTitle className="flex items-center gap-1.5"><Video className="size-3.5 text-muted-foreground" aria-hidden="true" /><h2>EGO</h2></CardTitle>
        <span className="num frame-readout" title={w ? `${w.file} #${w.sample}${ego.captureSeq ? ` · capture_seq ${ego.captureSeq[frame]}` : ''}` : ''}>Frame {frame >= 0 ? frame : '–'}</span>
      </CardHeader>
      <canvas ref={ref} width={sw} height={H} />
    </Card>
  );
}
