import { useCallback, useEffect, useRef } from 'react';
import { PRESENCE } from '../core/tracin/take';
import { PT, Session } from './session';

const LANES = [
  { label: 'Points', bit: PRESENCE.Points, color: 'points', sweep: true },
  { label: 'Video', bit: PRESENCE.Image, color: 'video', sweep: false },
  { label: 'Motion', bit: PRESENCE.Motion, color: 'motion', sweep: false }, // a slot without a pose leaves a gap
] as const;
const LANE_H = 11, GAP = 3, GROUP_GAP = 5, LEFT = 124, INDENT = 62;

function readTimelineTheme(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    font: style.fontFamily,
    text: token('--foreground'), secondary: token('--muted-foreground'), track: token('--muted'),
    points: token('--timeline-points'), video: token('--timeline-video'),
    motion: token('--timeline-motion'), ego: token('--timeline-ego'),
  };
}

export function Timeline({ session, version }: { session: Session; version: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<false | 'seek' | 'in' | 'out' | { x: number; offset: number; span: number }>(false);
  const egoLane = useRef({ y0: -1, y1: -1 });
  const cutX = useRef<{ in: number | null; out: number | null }>({ in: null, out: null });

  const theme = useRef<ReturnType<typeof readTimelineTheme> | null>(null);
  const draw = useCallback(() => {
    const cv = ref.current!;
    const palette = theme.current ??= readTimelineTheme(cv);
    const dpr = window.devicePixelRatio || 1;
    const w = cv.clientWidth, h = cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const ctx = cv.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const [a, b] = session.range;
    const X = (t: number) => LEFT + ((t - a) / Math.max(1e-9, b - a)) * (w - LEFT - 8);
    ctx.font = `11px ${palette.font}`;
    // Two groups, TRACIN and EGO. A bar is drawn only where the data exists: a missing frame breaks
    // the bar and leaves the track empty there, so gaps are read straight off the bars.
    let y = 2;
    // Inside a take, the stretches without data are hatched in red; outside the take the track stays empty.
    const hatch = (x0: number, x1: number, yy: number) => {
      const a0 = Math.max(LEFT, x0), a1 = Math.min(w - 8, x1);
      if (a1 <= a0) return;
      ctx.save();
      ctx.beginPath(); ctx.rect(a0, yy, a1 - a0, LANE_H); ctx.clip();
      ctx.fillStyle = 'rgba(248,113,113,0.16)'; ctx.fillRect(a0, yy, a1 - a0, LANE_H);
      ctx.strokeStyle = '#f87171'; ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let x = Math.floor(a0 / 6) * 6 - LANE_H; x < a1; x += 6) { ctx.moveTo(x, yy + LANE_H); ctx.lineTo(x + LANE_H, yy); }
      ctx.stroke();
      ctx.restore();
    };
    const group = (name: string) => {
      ctx.fillStyle = palette.text;
      ctx.font = `600 11px ${palette.font}`;
      ctx.fillText(name, 4, y + 10);
      ctx.font = `11px ${palette.font}`;
    };
    const T = session.tracin;
    if (T) {
      const x0 = X(0), x1 = X(T.duration), px = Math.max(1, Math.round(x1 - x0));
      const cx0 = Math.max(LEFT, x0), cx1 = Math.min(w - 8, x1);
      group('TRACIN');
      for (const lane of LANES) {
        ctx.fillStyle = palette.secondary; ctx.fillText(lane.label, INDENT, y + 10);
        ctx.fillStyle = palette.track; ctx.fillRect(LEFT, y, w - 8 - LEFT, LANE_H); // empty track
        hatch(cx0, cx1, y); // the whole take first; the bars drawn next cover the parts that have data
        ctx.fillStyle = palette[lane.color];
        // one column per pixel: lit when any slot in it has the data (points come once per sweep, on the sub 0 slot)
        const per = T.slotCount / px;
        let run = -1;
        for (let p = 0; p <= px; p++) {
          let on = false;
          if (p < px) { const s0 = Math.floor(p * per), s1 = Math.max(s0 + 1, Math.min(T.slotCount, Math.ceil((p + 1) * per) + (lane.sweep ? 2 : 0))); for (let s = s0; s < s1 && !on; s++) on = (T.slots.presence[s] & lane.bit) !== 0; }
          if (on && run < 0) run = p;
          if (!on && run >= 0) { const a0 = Math.max(cx0, x0 + run), a1 = Math.min(cx1, x0 + p); if (a1 > a0) ctx.fillRect(a0, y, a1 - a0, LANE_H); run = -1; }
        }
        y += LANE_H + GAP;
      }
      y += GROUP_GAP;
    }
    const E = session.ego;
    if (E) {
      group('EGO');
      egoLane.current = { y0: y - 2, y1: y + 2 * (LANE_H + GAP) };
      for (const label of ['Video (L)', 'Video (R)']) { // both eyes come from the same frames, so their bars match
        ctx.fillStyle = palette.secondary; ctx.fillText(label, INDENT, y + 10);
        ctx.fillStyle = palette.track; ctx.fillRect(LEFT, y, w - 8 - LEFT, LANE_H);
        hatch(X(session.sessionTimeOfEgo(0)), X(session.sessionTimeOfEgo(E.duration)), y);
        ctx.fillStyle = palette.ego;
        // contiguous runs of the capture sequence; a hole in the sequence ends the bar
        let start = 0;
        for (let f = 1; f <= E.frameCount; f++) {
          const brk = f === E.frameCount || (E.captureSeq ? E.captureSeq[f] - E.captureSeq[f - 1] > 1 : false);
          if (!brk) continue;
          const a0 = Math.max(LEFT, X(session.sessionTimeOfEgo(E.time[start]))), a1 = Math.min(w - 8, X(session.sessionTimeOfEgo(E.time[f - 1] + E.period)));
          if (a1 > a0) ctx.fillRect(a0, y, Math.max(1, a1 - a0), LANE_H);
          start = f;
        }
        y += LANE_H + GAP;
      }
    }
    // trim: outside In / Out is dimmed, the edges are handles that can be dragged
    if (session.hasCut) {
      const xi = session.cutIn != null ? X(session.cutIn) : LEFT, xo = session.cutOut != null ? X(session.cutOut + (T ? PT : E ? E.period : 0)) : w - 8;
      ctx.fillStyle = 'rgba(10,12,16,0.62)';
      if (xi > LEFT) ctx.fillRect(LEFT, 0, xi - LEFT, h - 16);
      if (xo < w - 8) ctx.fillRect(xo, 0, w - 8 - xo, h - 16);
      ctx.fillStyle = palette.points;
      const edge = (x: number, dir: 1 | -1) => { ctx.fillRect(x - 1, 0, 2, h - 16); ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + 7 * dir, 0); ctx.lineTo(x, 8); ctx.fill(); };
      if (session.cutIn != null) edge(xi, 1);
      if (session.cutOut != null) edge(xo, -1);
    }
    cutX.current = { in: session.cutIn != null ? X(session.cutIn) : null, out: session.cutOut != null ? X(session.cutOut + (T ? PT : E ? E.period : 0)) : null };
    // ruler
    ctx.fillStyle = palette.secondary;
    const span = b - a, stepT = [0.1, 0.5, 1, 2, 5, 10, 30, 60, 300, 600].find((s) => span / s <= 12) ?? 1800;
    for (let t = Math.ceil(a / stepT) * stepT; t <= b; t += stepT) { ctx.fillRect(X(t), h - 14, 1, 4); ctx.fillText(`${t.toFixed(stepT < 1 ? 1 : 0)}s`, X(t) + 2, h - 2); }
    // playhead (in split mode each source has its own)
    const line = (t: number, color: string) => { ctx.fillStyle = color; ctx.fillRect(X(t) - 0.5, 0, 1.5, h); };
    if (session.mode === 'split') { line(session.splitSlot * PT, palette.video); if (E) line(session.sessionTimeOfEgo(E.time[session.splitEgo]), palette.ego); }
    else line(session.t, palette.text);
  }, [session]);

  useEffect(draw, [draw, version]);
  useEffect(() => {
    const observer = new ResizeObserver(draw);
    observer.observe(ref.current!);
    document.fonts.addEventListener('loadingdone', draw);
    return () => {
      observer.disconnect();
      document.fonts.removeEventListener('loadingdone', draw);
    };
  }, [draw]);

  const timeAt = (e: React.MouseEvent) => {
    const cv = ref.current!, r = cv.getBoundingClientRect();
    const k = r.width / cv.clientWidth; // the app is drawn scaled: convert screen px to layout px
    const [a, b] = session.range;
    return a + (((e.clientX - r.left) / k - LEFT) / (cv.clientWidth - LEFT - 8)) * (b - a);
  };
  const seekAt = (e: React.MouseEvent) => {
    if (session.mode === 'split') return;
    session.pause();
    session.seek(timeAt(e));
  };
  // Dragging the EGO bar moves the EGO take against TRACIN in whole EGO frames (coarse placement).
  const down = (e: React.MouseEvent) => {
    const cv = ref.current!, r = cv.getBoundingClientRect(), k = r.width / cv.clientWidth, x = (e.clientX - r.left) / k, y = (e.clientY - r.top) / k;
    // the In / Out edges are grabbed anywhere along their height
    const near = (v: number | null) => v != null && Math.abs(x - v) <= 5;
    if (near(cutX.current.in) || near(cutX.current.out)) { session.pause(); drag.current = near(cutX.current.in) ? 'in' : 'out'; return; }
    if (session.hasPair && y >= egoLane.current.y0 && y <= egoLane.current.y1) {
      session.pause();
      const [a, b] = session.range;
      drag.current = { x: e.clientX, offset: session.link.offsetSec, span: (b - a) / ((cv.clientWidth - LEFT - 8) * k) };
    } else { drag.current = 'seek'; seekAt(e); }
  };
  const move = (e: React.MouseEvent) => {
    const d = drag.current;
    if (d === 'seek') seekAt(e);
    else if (d === 'in' || d === 'out') {
      // one frame is the shortest part; dragging an edge past the other one stops there
      const step = session.tracin ? PT : session.ego?.period ?? 0;
      if (d === 'in') { session.setIn(Math.min(timeAt(e), (session.cutOut ?? Infinity) - step)); session.seek(session.cutIn!); }
      else { session.setOut(Math.max(timeAt(e) - step, (session.cutIn ?? -Infinity) + step)); session.seek(session.cutOut!); }
    }
    else if (d) {
      const p = session.ego!.period * session.link.scale;
      const want = d.offset + Math.round(((e.clientX - d.x) * d.span) / p) * p;
      if (Math.abs(want - session.link.offsetSec) > 1e-9) session.setOffset(want);
    }
  };
  return <canvas className="timeline" aria-label="Recording timeline" ref={ref} onMouseDown={down} onMouseMove={move}
    onMouseUp={() => (drag.current = false)} onMouseLeave={() => (drag.current = false)} />;
}
