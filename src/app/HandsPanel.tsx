import { Download } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { fsDir } from './AlignPanel';
import { Session } from './session';

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '–');

/**
 * EGO hand tracking and what it is used for: find the wearer's hands in every EGO frame, show them on the
 * EGO pictures, and polish the TRACIN finger motion with them (shown in the 3D view, written by its own export).
 */
export function HandsPanel({ session, flip, show, onShow, takeFingers, onTakeFingers, notify }: { session: Session; flip: boolean; show: boolean; onShow: (v: boolean) => void; takeFingers: boolean; onTakeFingers: (v: boolean) => void; notify: (m: string) => void }) {
  const id = useId();
  const busy = session.handsBusy;
  const track = session.hands;
  const stats = track?.stats;
  const polish = track && !busy ? session.polishShown : null;
  const share = polish ? session.tracinShare : null;
  const run = async () => { const why = await session.trackHands(flip); if (why) notify(why); };
  const exportPolished = async () => {
    const pickDir = (window as any).showDirectoryPicker as undefined | ((o?: any) => Promise<any>);
    if (!pickDir) { notify('This browser cannot write folders. Use the desktop app or Chrome / Edge.'); return; }
    try {
      const root = await pickDir({ mode: 'readwrite' });
      const name = await session.exportPolished(fsDir(root), (m) => notify(`Exporting… ${m}`));
      notify(`Exported "${name}" to "${root.name}".`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') notify(`Export failed: ${(e as Error).message}`);
    }
  };
  return (
    <Card size="sm" className="shrink-0 gap-2">
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle><h3>Hands</h3></CardTitle>
        {track && (
          <label htmlFor={`${id}-show`} className="flex items-center gap-2" title="Draw the tracked hands on the EGO pictures">
            <Checkbox id={`${id}-show`} checked={show} onCheckedChange={(value) => onShow(value === true)} />
            Show on EGO
          </label>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {!session.rig ? <p className="text-muted-foreground">This EGO take has no stereo calibration.</p> : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {busy ? (
                <>
                  <Button size="sm" variant="outline" onClick={() => session.stopHands()}>Stop</Button>
                  <span role="progressbar" aria-label="Tracking EGO hands" aria-valuemin={0} aria-valuemax={busy.total} aria-valuenow={busy.done}
                    className="text-muted-foreground tabular-nums">{busy.done} / {busy.total} frames</span>
                </>
              ) : (
                <Button size="sm" variant="outline" onClick={run} disabled={!session.egoDecoder}
                  title="Find the wearer's hands in every EGO frame (MediaPipe Hand Landmarker, both eyes)">
                  {track ? 'Track again' : 'Track hands'}
                </Button>
              )}
              {track && !busy && track.flip !== flip && <span className="text-amber-400">Tracked with the other rotation</span>}
            </div>
            {stats && (
              <dl className="grid grid-cols-[4.75rem_minmax(0,1fr)] gap-x-2 gap-y-1 tabular-nums">
                <dt className="text-muted-foreground">Found</dt>
                <dd>left {pct(stats.left, stats.processed)} · right {pct(stats.right, stats.processed)} of {stats.processed} frames</dd>
                <dt className="text-muted-foreground">Both eyes</dt>
                <dd>{pct(stats.stereo, stats.left + stats.right)} · rays meet within {Number.isFinite(stats.gapMm) ? stats.gapMm.toFixed(1) : '–'} mm</dd>
                {polish && (
                  <>
                    <dt className="text-muted-foreground">Fingers</dt>
                    <dd title="TRACIN frames whose finger pose uses the EGO hands. Other frames keep the recorded TRACIN pose.">
                      left {pct(polish.stats.left.full + polish.stats.left.partial, polish.stats.slotsWithPose)} · right {pct(polish.stats.right.full + polish.stats.right.partial, polish.stats.slotsWithPose)} of the TRACIN frames
                    </dd>
                  </>
                )}
                {share && (
                  <>
                    <dt className="text-muted-foreground">TRACIN</dt>
                    <dd title="Share of TRACIN's finger motion learned by comparing it with EGO. A value of 1 uses all of it. A value of 0 follows EGO alone.">
                      knuckle bend ×{share.knuckleBend.toFixed(2)} · other angles ×{share.others.toFixed(2)}
                    </dd>
                  </>
                )}
              </dl>
            )}
            {polish && (
              <div className="flex flex-col gap-2 border-t border-border/60 pt-2">
                <label htmlFor={`${id}-tracin`} className="flex items-center gap-2"
                  title="Draw the finger pose of the TRACIN motion (blue) on the tracked hands in the EGO pictures">
                  <Checkbox id={`${id}-tracin`} checked={takeFingers} onCheckedChange={(value) => onTakeFingers(value === true)} />
                  TRACIN fingers on EGO
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label htmlFor={`${id}-polished`} className="flex items-center gap-2"
                    title="Show the TRACIN skeleton and character with the polished fingers">
                    <Checkbox id={`${id}-polished`} checked={session.usePolished} onCheckedChange={(value) => session.setUsePolished(value === true)} />
                    Polished fingers
                  </label>
                  <NativeSelect size="sm" value={session.polishMode} onChange={(event) => session.setPolishMode(event.target.value as 'blend' | 'swap')}
                    aria-label="Finger polish mode"
                    title="Blend weights EGO measurements by confidence and fills in the motion with TRACIN where they agree. Swap uses the EGO measurement where it sees the hand.">
                    <NativeSelectOption value="blend">Blend</NativeSelectOption>
                    <NativeSelectOption value="swap">Swap</NativeSelectOption>
                  </NativeSelect>
                </div>
                <Button size="sm" variant="outline" onClick={exportPolished}
                  title="Writes the TRACIN take with the polished fingers as a new take folder (…_polished)">
                  <Download aria-hidden="true" data-icon="inline-start" />
                  Export polished…
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
