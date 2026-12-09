import { type CSSProperties, useEffect, useRef, useState } from 'react';
import { Hand as HandIcon } from 'lucide-react';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { GloveSample, HANDS, Hand, TAXELS } from '../core/glove/take';
import { TAXEL_XY } from '../core/glove/taxels';
import { Session } from './session';

/** Counts above the unloaded glove that reach the top of the colour scale (the value 6thSense's own viewer uses). */
const FULL_SCALE = 80;
/** 6thSense's colour scale: idle, light touch, ..., hard press. */
const RAMP: [number, [number, number, number]][] = [[0, [46, 50, 60]], [0.18, [36, 86, 156]], [0.4, [40, 178, 152]], [0.62, [214, 200, 60]], [0.82, [240, 130, 36]], [1, [236, 52, 40]]];
function heat(p: number): string {
  p = Math.max(0, Math.min(1, p));
  for (let i = 1; i < RAMP.length; i++) if (p <= RAMP[i][0]) {
    const a = RAMP[i - 1], b = RAMP[i], t = (p - a[0]) / (b[0] - a[0]);
    return `rgb(${a[1].map((v, j) => Math.round(v + (b[1][j] - v) * t)).join(',')})`;
  }
  return `rgb(${RAMP[RAMP.length - 1][1].join(',')})`;
}

/** The part of the 480 x 640 taxel picture that holds a hand, the same size for both. */
const BOX = (() => {
  const of = (hand: Hand) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < TAXELS; i++) {
      const x = TAXEL_XY[hand][2 * i], y = TAXEL_XY[hand][2 * i + 1];
      if (x < 0) continue;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    return { x0, x1, y0, y1 };
  };
  const l = of('left'), r = of('right'), margin = 16;
  const w = Math.max(l.x1 - l.x0, r.x1 - r.x0) + 2 * margin, h = Math.max(l.y1 - l.y0, r.y1 - r.y0) + 2 * margin;
  return { left: { x: l.x0 - margin, y: l.y0 - margin }, right: { x: r.x0 - margin, y: r.y0 - margin }, w, h };
})();
const PX = 2; // canvas pixels per picture unit
const DOT = 4.4;

function draw(canvas: HTMLCanvasElement, hand: Hand, sample: GloveSample | null, message: string) {
  const g = canvas.getContext('2d')!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.setTransform(PX, 0, 0, PX, -BOX[hand].x * PX, -BOX[hand].y * PX);
  const xy = TAXEL_XY[hand];
  g.globalAlpha = sample ? 1 : 0.45;
  for (let i = 0; i < TAXELS; i++) {
    if (xy[2 * i] < 0) continue;
    g.fillStyle = heat(sample ? sample.pressure[i] / FULL_SCALE : 0);
    g.beginPath();
    g.arc(xy[2 * i], xy[2 * i + 1], DOT, 0, 2 * Math.PI);
    g.fill();
  }
  g.globalAlpha = 1;
  if (!sample) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#9aa0aa';
    g.font = `${13 * PX}px system-ui, sans-serif`;
    g.textAlign = 'center';
    g.fillText(message, canvas.width / 2, 26 * PX);
  }
}

/** Pressure of both gloves at the EGO frame on screen. */
export function GlovePanel({ session, frame }: { session: Session; frame: number }) {
  const glove = session.glove!, ego = session.ego!;
  const left = useRef<HTMLCanvasElement>(null), right = useRef<HTMLCanvasElement>(null);
  const made = useRef(0);
  const [peak, setPeak] = useState<Record<Hand, number | null>>({ left: null, right: null });

  useEffect(() => {
    const mine = ++made.current;
    (async () => {
      // the glove is shown at the time of the picture on screen, as 6thSense's own replay does
      const t = frame >= 0 ? ego.time[frame] : NaN;
      const got = await Promise.all(HANDS.map((hand) => (glove.hands[hand] && frame >= 0 ? glove.sample(hand, t) : null)));
      if (mine !== made.current || session.glove !== glove) return;
      HANDS.forEach((hand, k) => {
        const canvas = (hand === 'left' ? left : right).current;
        if (canvas) draw(canvas, hand, got[k], !glove.hands[hand] ? 'no glove' : frame < 0 ? 'outside the take' : 'no data here');
      });
      setPeak((old) => (old.left === (got[0]?.peak ?? null) && old.right === (got[1]?.peak ?? null) ? old : { left: got[0]?.peak ?? null, right: got[1]?.peak ?? null }));
    })();
  }, [session, glove, ego, frame]);

  const rate = HANDS.map((hand) => (glove.hands[hand] ? `${hand === 'left' ? 'L' : 'R'} ${glove.hands[hand]!.hz.toFixed(0)} Hz` : null)).filter(Boolean).join(' · ');
  const show = (v: number | null) => (v == null ? '–' : String(v).padStart(4, ' '));
  return (
    <Card size="sm" className="panel glove">
      <CardHeader className="panel-title" title={`Glove pressure, palm side · ${rate} · counts above the unloaded glove (its first packets); red at ${FULL_SCALE}`}>
        <CardTitle className="flex items-center gap-1.5"><HandIcon className="size-3.5 text-muted-foreground" aria-hidden="true" /><h2>Glove</h2></CardTitle>
        <span className="num frame-readout" title="Highest pressure on each hand, raw counts above the unloaded glove">Peak L {show(peak.left)} · R {show(peak.right)}</span>
      </CardHeader>
      <div className="glove-hands" style={{ '--hand-aspect': BOX.w / BOX.h } as CSSProperties}>
        <div className="glove-hand">
          <canvas ref={left} width={Math.round(BOX.w * PX)} height={Math.round(BOX.h * PX)} aria-label="Left glove pressure" role="img" />
          <span className="view-label eye-label" aria-hidden="true">Left hand</span>
        </div>
        <div className="glove-hand">
          <canvas ref={right} width={Math.round(BOX.w * PX)} height={Math.round(BOX.h * PX)} aria-label="Right glove pressure" role="img" />
          <span className="view-label eye-label" aria-hidden="true">Right hand</span>
        </div>
      </div>
    </Card>
  );
}
