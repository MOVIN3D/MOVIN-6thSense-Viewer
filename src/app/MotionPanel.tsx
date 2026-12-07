import { OFFLINE_MOTION, TracinTake } from '../core/tracin/take';
import { MOTION_COLORS } from './VideoPanels';

/**
 * Which motions the take folder holds: its own (worked out while recording) and the one worked over offline.
 * Always there for a TRACIN take (with dashes while the take is being read). Showing the offline motion puts a second 3D view next to the first.
 */
export function MotionPanel({ take, showOffline, onShowOffline }: { take: TracinTake | null; showOffline: boolean; onShowOffline: (v: boolean) => void }) {
  const info = take?.offlineInfo, made = info ? [info.model, info.version].filter((v) => typeof v === 'string' || typeof v === 'number').join(' ') : '';
  const swatch = (which: 'online' | 'offline') => <span className="swatch">{(['left', 'body', 'right'] as const).map((k) => <i key={k} style={{ background: MOTION_COLORS[which][k] }} />)}</span>;
  const yes = (text: string) => <><span className="ok">✓</span> {text}</>;
  return <div className="panel info motion">
    <div className="panel-title"><b>Motion</b></div>
    <table className="kv"><tbody>
      <tr><th>{swatch('online')}Online</th><td>{!take ? '–' : take.hasMotionFile ? yes('motion.bin.zst') : <span className="muted">– no file</span>}</td></tr>
      <tr><th>{swatch('offline')}Offline</th><td>
        {!take ? '–' : take.offline ? <>{yes(OFFLINE_MOTION)}{made && <span className="muted"> · {made}</span>}</>
          : take.hasOfflineFile ? <span className="warn" title="See Alerts">file does not fit this take</span>
          : <span className="muted">– no file</span>}
      </td></tr>
    </tbody></table>
    <label className={`show ${take?.offline ? '' : 'off'}`} title={take?.offline ? 'Puts a second 3D view next to the first, and draws both motions on the TRACIN video' : `This take folder has no ${OFFLINE_MOTION}`}>
      <input type="checkbox" disabled={!take?.offline} checked={!!take?.offline && showOffline} onChange={() => onShowOffline(!showOffline)} />Show offline next to online
    </label>
  </div>;
}
