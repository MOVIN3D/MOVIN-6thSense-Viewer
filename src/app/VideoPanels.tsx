import { ReactNode, useEffect, useRef } from 'react';
import { Overlay, PARENTS, isLeftBone, isRightBone } from '../core/tracin/take';
import { Session } from './session';

export const LEFT_COLOR = '#ff9d3c';
export const RIGHT_COLOR = '#4ade80';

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

export function TracinVideo({ session, slot, sample, layers, focused, onFocus, tools }: { session: Session; slot: number; sample: number; layers: TracinLayers; focused: boolean; onFocus: () => void; tools?: ReactNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const shown = useRef({ sample: -2, has: false });
  // Requests are numbered: a decoded picture is drawn unless a newer one is already on screen. Dropping
  // every picture that arrives after the next request was made would freeze the panel under load.
  const req = useRef({ made: 0, drawn: 0 });
  const take = session.tracin!, vid = session.tracinVideo;
  const W = vid?.width ?? take.meta?.calibration?.camera?.width ?? 1920, H = vid?.height ?? take.meta?.calibration?.camera?.height ?? 1200;

  useEffect(() => {
    const mine = ++req.current.made;
    const stale = () => mine < req.current.drawn;
    const cv = ref.current!;
    const ctx = cv.getContext('2d')!;
    const overlays = async () => {
      if (slot < 0) return;
      const proj = take.projector;
      if (layers.skeleton && proj && take.hasPose(slot)) {
        const j = take.jointsAt(slot), px = new Float32Array(110), ok = new Uint8Array(55);
        for (let b = 0; b < 55; b++) ok[b] = proj.project(j[b * 3], j[b * 3 + 1], j[b * 3 + 2], px, b * 2) ? 1 : 0;
        ctx.lineWidth = 3;
        for (let b = 2; b < 55; b++) { // bone 0 (Entity) is a reference frame, not a joint
          const p = PARENTS[b];
          if (!ok[b] || !ok[p]) continue;
          ctx.strokeStyle = isLeftBone(b) ? LEFT_COLOR : isRightBone(b) ? RIGHT_COLOR : '#e6e8eb';
          ctx.beginPath(); ctx.moveTo(px[p * 2], px[p * 2 + 1]); ctx.lineTo(px[b * 2], px[b * 2 + 1]); ctx.stroke();
        }
      }
      if (layers.contour || layers.keypoints) {
        const ov: Overlay | null = await take.overlayAt(slot);
        if (!ov || mine !== req.current.drawn) return;
        if (layers.contour) for (const p of ov.people) {
          ctx.strokeStyle = p.selected ? '#38bdf8' : 'rgba(148,163,184,0.8)'; ctx.lineWidth = 2;
          for (const ring of p.rings) {
            ctx.beginPath();
            for (let i = 0; i < ring.length; i += 2) i ? ctx.lineTo(ring[i], ring[i + 1]) : ctx.moveTo(ring[i], ring[i + 1]);
            ctx.closePath(); ctx.stroke();
          }
          ctx.strokeRect(p.bbox[0], p.bbox[1], p.bbox[2] - p.bbox[0], p.bbox[3] - p.bbox[1]);
        }
        if (layers.keypoints && ov.keypoints) {
          ctx.fillStyle = '#fde047';
          for (let k = 0; k < 17; k++) if (ov.keypoints[k * 3 + 2] > 0.2) { ctx.beginPath(); ctx.arc(ov.keypoints[k * 3], ov.keypoints[k * 3 + 1], 6, 0, 7); ctx.fill(); }
          for (const hnd of ov.hands) if (hnd.label) {
            ctx.strokeStyle = hnd.label === 1 ? LEFT_COLOR : RIGHT_COLOR; ctx.lineWidth = 3;
            ctx.strokeRect(hnd.cx - hnd.side / 2, hnd.cy - hnd.side / 2, hnd.side, hnd.side);
          }
        }
      }
    };
    (async () => {
      if (slot < 0) { req.current.drawn = mine; drawMissing(ctx, W, H, 'outside the take', false); shown.current = { sample: -2, has: false }; return; }
      if (sample < 0 || !session.tracinDecoder) {
        // no video frame for this slot: keep the previous picture dimmed and say so
        req.current.drawn = mine;
        drawMissing(ctx, W, H, session.tracinDecoder ? 'no video frame for this frame' : 'no video', shown.current.has);
        shown.current.sample = -2;
        await overlays();
        return;
      }
      const d = await session.tracinDecoder.get(sample);
      if (!d) return;
      if (stale()) { d.frame.close(); return; }
      req.current.drawn = mine;
      ctx.drawImage(d.frame, 0, 0, W, H);
      d.frame.close();
      shown.current = { sample, has: true };
      await overlays();
    })();
  }, [session, slot, sample, layers.skeleton, layers.contour, layers.keypoints]);

  return (
    <div className={`panel video ${focused ? 'focused-t' : ''}`} onMouseDown={onFocus}>
      <div className="panel-title" title={take.name}><b>TRACIN</b><span className="num" title={slot >= 0 ? `slot_seq ${take.slots.firstSlotSeq + slot} · sample ${sample >= 0 ? sample : 'none'}` : ''}>{slot >= 0 ? slot : '–'}</span><span className="tools">{tools}</span></div>
      <canvas ref={ref} width={W} height={H} />
    </div>
  );
}

/** Both eyes of the EGO frame as two panels, drawn from one decoded frame so they always show the same instant. */
export function EgoStereo({ session, frame, rotate, onDrawn, tools }: { session: Session; frame: number; rotate: boolean; onDrawn?: (left: HTMLCanvasElement, right: HTMLCanvasElement) => void; tools?: ReactNode }) {
  const left = useRef<HTMLCanvasElement>(null), right = useRef<HTMLCanvasElement>(null);
  const ego = session.ego!;
  const crop = ego.eyeCrop, H = ego.height;
  const wL = crop.left[1] - crop.left[0], wR = crop.right[1] - crop.right[0];
  const req = useRef({ made: 0, drawn: 0 });

  useEffect(() => {
    const mine = ++req.current.made;
    const cl = left.current!.getContext('2d')!, cr = right.current!.getContext('2d')!;
    (async () => {
      if (frame < 0 || !session.egoDecoder) {
        const msg = session.egoDecoder ? 'outside the take' : 'cannot decode the video';
        req.current.drawn = mine;
        drawMissing(cl, wL, H, msg, false); drawMissing(cr, wR, H, msg, false);
        return;
      }
      const d = await session.egoFrameImage(frame);
      if (!d) return;
      if (mine < req.current.drawn) { d.frame.close(); return; }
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
      onDrawn?.(left.current!, right.current!);
    })();
  }, [session, frame, rotate]);

  const w = frame >= 0 ? ego.where(frame) : null;
  const tip = w ? `${w.file} #${w.sample}${ego.captureSeq ? ` · capture_seq ${ego.captureSeq[frame]}` : ''}` : '';
  return <>
    <div className="panel video"><div className="panel-title" title={ego.name}><b>EGO L</b><span className="num" title={tip}>{frame >= 0 ? frame : '–'}</span><span className="tools">{tools}</span></div><canvas ref={left} width={wL} height={H} /></div>
    <div className="panel video"><div className="panel-title" title={ego.name}><b>EGO R</b><span className="num" title={tip}>{frame >= 0 ? frame : '–'}</span><span className="tools">{tools}</span></div><canvas ref={right} width={wR} height={H} /></div>
  </>;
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
    <div className={`panel video ${focused ? 'focused-e' : ''}`} onMouseDown={onFocus}>
      <div className="panel-title" title={ego.name}><b>EGO</b><span className="num" title={w ? `${w.file} #${w.sample}${ego.captureSeq ? ` · capture_seq ${ego.captureSeq[frame]}` : ''}` : ''}>{frame >= 0 ? frame : '–'}</span></div>
      <canvas ref={ref} width={sw} height={H} />
    </div>
  );
}
