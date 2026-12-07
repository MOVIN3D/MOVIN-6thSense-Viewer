import { useMemo } from 'react';
import { BONE, TracinTake, viewHasPose } from '../core/tracin/take';
import { MOTION_COLORS, MotionChoice } from './VideoPanels';

const dist = (a: Float32Array, b: Float32Array, slot: number, bone: number) => {
  const o = slot * 165 + bone * 3;
  return Math.hypot(a[o] - b[o], a[o + 1] - b[o + 1], a[o + 2] - b[o + 2]);
};
/** mean distance between the two motions over joints 1..54 of one slot, metres */
const meanDist = (a: Float32Array, b: Float32Array, slot: number) => { let s = 0; for (let k = 1; k < 55; k++) s += dist(a, b, slot, k); return s / 54; };
const cm = (m: number) => `${(m * 100).toFixed(1)} cm`;

/**
 * Shown only for a take that comes with an offline motion (motion_offline.bin.zst): which of the two motions
 * the views draw, in which colours, and how far apart they are at the frame on screen and over the take.
 */
export function MotionPanel({ take, slot, motions, onChange }: { take: TracinTake; slot: number; motions: MotionChoice; onChange: (m: MotionChoice) => void }) {
  const off = take.offline;
  const whole = useMemo(() => {
    if (!off) return null;
    let s = 0, n = 0;
    for (let i = 0; i < take.slotCount; i++) if (take.hasPose(i) && viewHasPose(off, i)) { s += meanDist(take.joints, off.joints, i); n++; }
    return n ? s / n : null;
  }, [take, off]);
  if (!off) return null;
  const both = slot >= 0 && take.hasPose(slot) && viewHasPose(off, slot);
  const info = take.offlineInfo, made = info ? [info.model, info.version].filter((v) => typeof v === 'string' || typeof v === 'number').join(' ') : '';
  const swatch = (which: 'online' | 'offline') => <span className="swatch">{(['left', 'body', 'right'] as const).map((k) => <i key={k} style={{ background: MOTION_COLORS[which][k] }} />)}</span>;
  return <div className="panel info motion">
    <div className="panel-title"><b>Motion</b>{info ? '' : <span className="warn" title="motion_offline.bin.zst carries no offline mark">unmarked file</span>}</div>
    <div className="pick">
      <label title="The motion worked out while recording (motion.bin.zst)"><input type="checkbox" checked={motions.online} onChange={() => onChange({ ...motions, online: !motions.online })} />{swatch('online')}Online</label>
      <label title={`The same take worked over offline (motion_offline.bin.zst)${made ? `: ${made}` : ''}`}><input type="checkbox" checked={motions.offline} onChange={() => onChange({ ...motions, offline: !motions.offline })} />{swatch('offline')}Offline</label>
    </div>
    <table className="kv"><tbody>
      <tr><th>Apart here</th><td>{both ? <>{cm(meanDist(take.joints, off.joints, slot))} <span className="muted">· hips {cm(dist(take.joints, off.joints, slot, BONE.Hips))} · hands {cm(dist(take.joints, off.joints, slot, BONE.LeftHand))} / {cm(dist(take.joints, off.joints, slot, BONE.RightHand))}</span></> : '–'}</td></tr>
      <tr><th>Whole take</th><td>{whole != null ? cm(whole) : '–'} <span className="muted">mean over all joints</span></td></tr>
    </tbody></table>
  </div>;
}
