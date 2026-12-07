import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FLAGS, presenceCounts } from '../core/tracin/take';
import { Session } from './session';

type Level = 'error' | 'warn' | 'info';
interface Notice { level: Level; text: string }

const NOTICE_STYLE = {
  error: { icon: CircleAlert, color: 'text-destructive', label: 'Error' },
  warn: { icon: TriangleAlert, color: 'text-amber-400', label: 'Warning' },
  info: { icon: Info, color: 'text-muted-foreground', label: 'Information' },
};

const span = (sec: number) => {
  const s = Math.abs(sec);
  if (s < 90) return `${s.toFixed(1)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
};

/** Everything about the open takes that the person aligning them should look at before exporting. */
export function collectNotices(session: Session): Notice[] {
  const out: Notice[] = [];
  const T = session.tracin, E = session.ego;
  for (const m of session.errors) out.push({ level: 'error', text: m });

  if (T) {
    if (!T.complete) out.push({ level: 'warn', text: 'TRACIN take is unfinished (recording did not close cleanly).' });
    const pc = presenceCounts(T.slots);
    let noPose = 0, lost = 0;
    for (let i = 0; i < T.slotCount; i++) { if (!T.hasPose(i)) noPose++; if (T.slots.flags[i] & FLAGS.PersonLost) lost++; }
    if (pc.image < T.slotCount) out.push({ level: 'warn', text: `TRACIN: ${T.slotCount - pc.image} frames have no video picture.` });
    if (noPose) out.push({ level: 'warn', text: `TRACIN: ${noPose} frames have no pose.` });
    if (lost) out.push({ level: 'warn', text: `TRACIN: the tracker lost the person on ${lost} frames.` });
    for (const m of [...T.warnings, ...T.check()]) out.push({ level: 'warn', text: `TRACIN: ${m}` });
  }
  if (E) {
    const dropped: number | null = E.metadata?.dropped_frames ?? E.encodeGaps?.frames_dropped ?? null;
    if (dropped) out.push({ level: 'warn', text: `EGO: the camera dropped ${dropped} frames.` });
    if (E.metadata?.truncated) out.push({ level: 'warn', text: 'EGO take is truncated.' });
    let holes = 0;
    if (E.captureSeq) for (let f = 1; f < E.frameCount; f++) if (E.captureSeq[f] - E.captureSeq[f - 1] > 1) holes++;
    if (holes) out.push({ level: 'warn', text: `EGO: the frame sequence has ${holes} gap${holes > 1 ? 's' : ''}.` });
    for (const m of E.warnings) out.push({ level: 'warn', text: `EGO: ${m}` });
  }

  if (T && E) {
    const tagT = T.meta?.movin_alignment, tagE = E.metadata?.movin_alignment;
    const exportedPair = !!tagT && !!tagE && tagT.pair === tagE.pair;
    if (exportedPair) out.push({ level: 'info', text: 'These two takes were exported together, already aligned.' });
    else if (tagT || tagE) out.push({ level: 'warn', text: 'One of these takes is an aligned export of a different pair.' });

    // wall-clock start of each recording: far apart means these are probably not the same session
    const t0 = Date.parse(T.meta?.started_at ?? ''), e0 = Date.parse(E.metadata?.start_time ?? '');
    if (!exportedPair && isFinite(t0) && isFinite(e0)) {
      const d = (e0 - t0) / 1000;
      if (Math.abs(d) > T.duration + E.duration) out.push({ level: 'error', text: `Recording times are ${span(d)} apart. These takes may not be from the same session.` });
      else if (Math.abs(d) > 2) out.push({ level: 'info', text: `EGO recording started ${span(d)} ${d > 0 ? 'after' : 'before'} TRACIN.` });
    }

    const dLen = T.duration - E.duration;
    if (Math.abs(dLen) > 1) out.push({ level: 'info', text: `${dLen > 0 ? 'TRACIN' : 'EGO'} is ${span(dLen)} longer than ${dLen > 0 ? 'EGO' : 'TRACIN'}.` });

    if (session.method === 'clock') out.push({ level: 'info', text: `Placed by the recorded clocks: EGO starts ${session.link.offsetSec.toFixed(2)} s after TRACIN. Check it on the pictures before confirming.` });
    const tr = session.trimRange;
    if (!tr) out.push({ level: 'error', text: 'With this shift the takes do not overlap. Nothing can be exported.' });
    if (session.confirmed && session.dirty) out.push({ level: 'warn', text: 'Alignment is confirmed but not exported yet.' });
  }
  const rank = { error: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

export function Notices({ session }: { session: Session }) {
  const list = collectNotices(session);
  const count = list.filter((notice) => notice.level !== 'info').length;
  const hasErrors = list[0]?.level === 'error';
  return (
    <Card size="sm" className="min-h-20 flex-auto shrink-0 gap-2">
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle><h3>Alerts</h3></CardTitle>
        {count > 0 && (
          <Badge variant={hasErrors ? 'destructive' : 'outline'} className={hasErrors ? 'tabular-nums' : 'border-amber-400/30 text-amber-400 tabular-nums'}>
            {count}
          </Badge>
        )}
      </CardHeader>
      <CardContent>
        {list.length === 0 ? <p className="text-muted-foreground">No alerts</p> : (
          <ul className="space-y-1.5">
            {list.map(({ level, text }, index) => {
              const { icon: Icon, color, label } = NOTICE_STYLE[level];
              return (
                <li key={index} className="flex items-start gap-2">
                  <Icon aria-hidden="true" className={`mt-0.5 size-3.5 shrink-0 ${color}`} />
                  <span className={level === 'info' ? 'min-w-0 wrap-anywhere text-muted-foreground' : 'min-w-0 wrap-anywhere'}>
                    <span className="sr-only">{label}: </span>{text}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
