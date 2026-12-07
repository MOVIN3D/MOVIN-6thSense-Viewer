import { ArrowLeft, ArrowRight, Check, Download } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { DirSink } from '../core/export/write';
import { Session } from './session';

/** A folder picked with the File System Access API as an export destination. */
export function fsDir(handle: any): DirSink {
  return {
    async file(name) {
      const w = await (await handle.getFileHandle(name, { create: true })).createWritable();
      return { write: (d) => w.write(d), close: () => w.close() };
    },
    async dir(name) { return fsDir(await handle.getDirectoryHandle(name, { create: true })); },
  };
}

/** A button that repeats while held, so a large shift does not need hundreds of clicks. */
function HoldButton({ onStep, disabled, label, shortcut, children }: {
  onStep: () => void;
  disabled: boolean;
  label: string;
  shortcut: string;
  children: ReactNode;
}) {
  const timer = useRef<{ delay?: number; repeat?: number }>({});
  const stop = () => {
    window.clearTimeout(timer.current.delay);
    window.clearInterval(timer.current.repeat);
  };
  useEffect(() => stop, [disabled]);

  return (
    <Button
      type="button"
      variant="outline"
      className="h-full touch-none select-none"
      disabled={disabled}
      aria-label={label}
      title={`${label} (${shortcut}). Hold to repeat.`}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onBlur={stop}
      onPointerDown={(event) => {
        if (event.button !== 0 || disabled) return;
        stop();
        onStep();
        timer.current.delay = window.setTimeout(() => {
          timer.current.repeat = window.setInterval(onStep, 60);
        }, 350);
      }}
      onClick={(event) => {
        // Pointer presses already stepped on pointerdown. Keyboard activation only dispatches a click.
        if (event.detail === 0) onStep();
      }}
    >
      {children}
    </Button>
  );
}

/**
 * Alignment in three visible steps: shift the EGO picture until both views show the same moment,
 * confirm (which trims both takes to their common part), export.
 */
export function AlignPanel({ session, notify }: { session: Session; notify: (m: string) => void }) {
  if (!session.tracin && !session.ego) return null;
  const pickAndExport = async () => {
    const pickDir = (window as any).showDirectoryPicker as undefined | ((o?: any) => Promise<any>);
    if (!pickDir) { notify('This browser cannot write folders. Use the desktop app or Chrome / Edge.'); return; }
    try {
      const root = await pickDir({ mode: 'readwrite' });
      const names = await session.exportAligned(fsDir(root), (m) => notify(`Exporting… ${m}`));
      notify(`Exported ${names.map((n) => `"${n}"`).join(' and ')} to "${root.name}".`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') notify(`Export failed: ${(e as Error).message}`);
    }
  };
  const duration = session.exportSeconds.toFixed(1);
  if (!session.hasPair) {
    return (
      <Card size="sm" className="shrink-0 gap-2">
        <CardHeader><CardTitle><h3>Export</h3></CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground">
            {session.hasCut ? `In / Out keeps ${duration} s` : `Whole take, ${duration} s · set In / Out to cut a part`}
          </p>
          <Button size="sm" disabled={!session.exportRange} onClick={pickAndExport}
            title="Writes the take, cut to In / Out, as a take folder in the same format. Video is copied without re-encoding">
            <Download aria-hidden="true" data-icon="inline-start" />
            Export {duration} s…
          </Button>
        </CardContent>
      </Card>
    );
  }
  const ego = session.ego!, off = session.link.offsetSec, frames = Math.round(off / ego.period);
  const locked = session.confirmed;
  const tr = session.exportRange;
  const abs = Math.abs(off) >= 1 ? `${Math.abs(off).toFixed(2)} s` : `${Math.round(Math.abs(off) * 1000)} ms`;
  const plain = frames === 0 ? 'EGO and TRACIN start together' : `EGO starts ${abs} ${off > 0 ? 'after' : 'before'} TRACIN`;

  return (
    <Card size="sm" className="shrink-0 gap-2">
      <CardHeader className="flex flex-row items-center justify-between gap-2">
        <CardTitle><h3>Alignment</h3></CardTitle>
        <Badge variant={locked ? 'outline' : 'secondary'} className={locked ? 'border-emerald-400/30 text-emerald-400' : undefined}>
          {locked && <Check aria-hidden="true" data-icon="inline-start" />}
          {locked ? 'Confirmed' : 'Adjusting'}
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <div className="grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] gap-1.5" role="group" aria-label="EGO offset">
          <HoldButton disabled={locked} onStep={() => session.stepEgoOnly(1)} label="Move EGO one frame earlier" shortcut="[">
            <ArrowLeft aria-hidden="true" />
          </HoldButton>
          <div className="flex flex-col items-center justify-center rounded-md border border-border bg-background py-1.5" title={`${(off * 1000).toFixed(1)} ms`}>
            <span className="font-mono text-xl leading-none font-semibold tabular-nums">{frames > 0 ? '+' : ''}{frames || 0}</span>
            <span className="text-xs text-muted-foreground">EGO frames late</span>
          </div>
          <HoldButton disabled={locked} onStep={() => session.stepEgoOnly(-1)} label="Move EGO one frame later" shortcut="]">
            <ArrowRight aria-hidden="true" />
          </HoldButton>
        </div>
        <p className="text-center text-xs text-muted-foreground">
          {plain}{locked && ` · ${session.hasCut ? 'In / Out' : 'common part'} ${tr ? duration : '–'} s`}
        </p>
        {locked ? (
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-1.5">
            <Button size="sm" disabled={!tr} onClick={pickAndExport}
              title="Writes both takes, trimmed, as two take folders in the same formats. Video is copied without re-encoding">
              <Download aria-hidden="true" data-icon="inline-start" />
              {session.dirty ? 'Export…' : 'Export again…'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => session.confirm(false)} title="Unlock to shift EGO again">Edit</Button>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-1">
              <Button size="xs" variant="ghost" disabled={!session.canUndo} onClick={() => session.undo()} title="Ctrl+Z">Undo</Button>
              <Button size="xs" variant="ghost" disabled={off === 0} onClick={() => session.setOffset(0)}>Reset</Button>
              <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground" title="Use the bracket keys to shift one frame. Hold Shift to step ten frames.">
                <kbd className="rounded-sm border px-1 font-mono">[</kbd>
                <kbd className="rounded-sm border px-1 font-mono">]</kbd>
                <span className="ml-1">Shift ×10</span>
              </div>
            </div>
            <Button size="sm" disabled={!tr} onClick={() => session.confirm(true)}
              title="Locks the offset and trims both takes to the part they share (and to In / Out when set)">
              {tr ? `Confirm & trim to ${duration} s` : session.trimRange ? 'In / Out is outside the common part' : 'The takes do not overlap'}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
