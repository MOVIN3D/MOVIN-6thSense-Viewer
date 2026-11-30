import { useEffect, useRef } from 'react';
import { DirSink } from '../core/export/write';
import { PT, Session } from './session';

/** A folder picked with the File System Access API as an export destination. */
function fsDir(handle: any): DirSink {
  return {
    async file(name) {
      const w = await (await handle.getFileHandle(name, { create: true })).createWritable();
      return { write: (d) => w.write(d), close: () => w.close() };
    },
    async dir(name) { return fsDir(await handle.getDirectoryHandle(name, { create: true })); },
  };
}

/** A button that repeats while held, so a large shift does not need hundreds of clicks. */
function HoldButton({ onStep, disabled, title, children }: { onStep: () => void; disabled?: boolean; title: string; children: React.ReactNode }) {
  const timer = useRef<{ t?: number; i?: number }>({});
  const stop = () => { clearTimeout(timer.current.t); clearInterval(timer.current.i); };
  useEffect(() => stop, []);
  return <button className="stepper" disabled={disabled} title={title} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
    onPointerDown={(e) => { if (e.button !== 0 || disabled) return; onStep(); stop(); timer.current.t = window.setTimeout(() => { timer.current.i = window.setInterval(onStep, 60); }, 350); }}>{children}</button>;
}

/**
 * Alignment in three visible steps: shift the EGO picture until both views show the same moment,
 * confirm (which trims both takes to their common part), export.
 */
export function AlignPanel({ session, notify }: { session: Session; notify: (m: string) => void }) {
  if (!session.hasPair) return null;
  const ego = session.ego!, off = session.link.offsetSec, frames = Math.round(off / ego.period);
  const locked = session.confirmed;
  const tr = session.trimRange;
  const abs = Math.abs(off) >= 1 ? `${Math.abs(off).toFixed(2)} s` : `${Math.round(Math.abs(off) * 1000)} ms`;
  const plain = frames === 0 ? 'EGO and TRACIN start together' : `EGO starts ${abs} ${off > 0 ? 'after' : 'before'} TRACIN`;

  // Export writes the two takes, cut to their common part, as two take folders in the same formats as the
  // originals (video copied without re-encoding). They open in this viewer already aligned.
  const exportPair = async () => {
    const pickDir = (window as any).showDirectoryPicker as undefined | ((o?: any) => Promise<any>);
    if (!pickDir) { notify('This browser cannot write folders. Use the desktop app or Chrome / Edge.'); return; }
    try {
      const root = await pickDir({ mode: 'readwrite' });
      const names = await session.exportAligned(fsDir(root), (m) => notify(`Exporting… ${m}`));
      notify(`Exported "${names[0]}" and "${names[1]}" to "${root.name}".`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') notify(`Export failed: ${(e as Error).message}`);
    }
  };

  return (
    <div className={`panel align ${locked ? 'locked' : ''}`}>
      <div className="panel-title"><b>Alignment</b><span className="tools"><span className={`chip ${locked ? 'ok' : ''}`}>{locked ? '✓ Confirmed' : 'Adjusting'}</span></span></div>

      {/* 1. shift */}
      <div className="shift">
        <HoldButton disabled={locked} onStep={() => session.stepEgoOnly(1)} title="EGO starts one frame earlier — hold to repeat  ( [ )">◀</HoldButton>
        <div className="readout" title={`${(off * 1000).toFixed(1)} ms`}>
          {/* + means EGO starts later than TRACIN (the usual case); ▶ moves the EGO bar right on the timeline and counts up */}
          <b>{frames > 0 ? '+' : ''}{frames || 0}</b><span>EGO frames late</span>
        </div>
        <HoldButton disabled={locked} onStep={() => session.stepEgoOnly(-1)} title="EGO starts one frame later — hold to repeat  ( ] )">▶</HoldButton>
      </div>
      {/* one line: what the number means in time, or what confirming did */}
      <div className={`plain ${locked ? 'done' : ''}`}>{locked ? `${plain} · trimmed to ${tr ? (tr.t[1] - tr.t[0] + PT).toFixed(1) : '–'} s` : plain}</div>
      {!locked && <div className="minor">
        <button className="link" disabled={!session.canUndo} onClick={() => session.undo()} title="Ctrl+Z">Undo</button>
        <button className="link" disabled={off === 0} onClick={() => session.setOffset(0)}>Reset</button>
        <span className="shortcut">Shortcut <kbd>[</kbd><kbd>]</kbd><span>Shift ×10</span></span>
      </div>}

      {/* 2. confirm, 3. export */}
      {!locked ? (
        <button className="primary wide" disabled={!tr} onClick={() => session.confirm(true)} title="Locks the offset and trims both takes to the part they share">
          {tr ? `Confirm & trim to ${(tr.t[1] - tr.t[0] + PT).toFixed(1)} s` : 'The takes do not overlap'}
        </button>
      ) : (
        <div className="actions">
          <button className="primary" onClick={exportPair} title="Writes both takes, trimmed, as two take folders in the same formats. Video is copied without re-encoding">{session.dirty ? 'Export…' : 'Export again…'}</button>
          <button onClick={() => session.confirm(false)} title="Unlock to shift EGO again">Edit</button>
        </div>
      )}
    </div>
  );
}
