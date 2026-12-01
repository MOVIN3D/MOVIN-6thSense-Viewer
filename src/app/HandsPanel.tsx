import { fsDir } from './AlignPanel';
import { Session } from './session';

const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : '–');

/**
 * EGO hand tracking and what it is used for: find the wearer's hands in every EGO frame, show them on the
 * EGO pictures, and polish the TRACIN finger motion with them (shown in the 3D view, written by its own export).
 */
export function HandsPanel({ session, flip, show, onShow, takeFingers, onTakeFingers, notify }: { session: Session; flip: boolean; show: boolean; onShow: (v: boolean) => void; takeFingers: boolean; onTakeFingers: (v: boolean) => void; notify: (m: string) => void }) {
  const busy = session.handsBusy, H = session.hands, st = H?.stats;
  const P = H && !busy ? session.polishShown : null, share = P ? session.tracinShare : null;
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
    <div className="panel info hands">
      <div className="panel-title"><b>Hands</b>
        <span className="tools">{H && <label title="Draw the tracked hands on the EGO pictures"><input type="checkbox" checked={show} onChange={() => onShow(!show)} />show</label>}</span>
      </div>
      {!session.rig ? <p className="small muted">This EGO take has no stereo calibration.</p> : <>
        <div className="row">
          {busy
            ? <><button onClick={() => session.stopHands()}>Stop</button><span className="time">{busy.done} / {busy.total} frames</span></>
            : <button onClick={run} disabled={!session.egoDecoder} title="Find the wearer's hands in every EGO frame (MediaPipe Hand Landmarker, both eyes)">{H ? 'Track again' : 'Track hands'}</button>}
          {H && !busy && H.flip !== flip && <span className="warn small">tracked with the other rotation</span>}
        </div>
        {st && <table className="kv"><tbody>
          <tr><th>Found</th><td>left {pct(st.left, st.processed)} · right {pct(st.right, st.processed)} of {st.processed} frames</td></tr>
          <tr><th>Both eyes</th><td>{pct(st.stereo, st.left + st.right)} · rays meet within {Number.isFinite(st.gapMm) ? st.gapMm.toFixed(1) : '–'} mm</td></tr>
          {P && <tr><th>Fingers</th><td title="TRACIN frames whose finger pose rests on the EGO hands. The others keep the take's own fingers, untouched.">left {pct(P.stats.left.full + P.stats.left.partial, P.stats.slotsWithPose)} · right {pct(P.stats.right.full + P.stats.right.partial, P.stats.slotsWithPose)} of the TRACIN frames</td></tr>}
          {share && <tr><th>TRACIN</th><td title="How much of TRACIN's own finger movement the blend uses, learned on this take by comparing it with EGO where EGO sees well: 1 = all of it, 0 = none (that angle then follows EGO alone)">knuckle bend ×{share.knuckleBend.toFixed(2)} · other angles ×{share.others.toFixed(2)}</td></tr>}
        </tbody></table>}
        {P && <div className="row">
          <label title="Draw the finger pose of the TRACIN motion (blue) on the tracked hands in the EGO pictures: the take's own, or the polished one when that is switched on"><input type="checkbox" checked={takeFingers} onChange={() => onTakeFingers(!takeFingers)} />TRACIN fingers on EGO</label>
        </div>}
        {P && <div className="row">
          <label title="Show the TRACIN skeleton and character with the polished fingers. The take itself is not changed."><input type="checkbox" checked={session.usePolished} onChange={() => session.setUsePolished(!session.usePolished)} />polished fingers</label>
          <select value={session.polishMode} onChange={(e) => session.setPolishMode(e.target.value as 'blend' | 'swap')} title="blend: every finger angle is one smooth signal that EGO measures (each measurement weighted by how sure it is) and TRACIN supports as far as it has followed EGO on this take; the roll of the bones stays TRACIN's. swap: EGO simply replaces TRACIN where it has the hand.">
            <option value="blend">blend</option>
            <option value="swap">swap</option>
          </select>
          <button onClick={exportPolished} title="Writes the TRACIN take with the polished fingers as a new take folder (…_polished). The original stays as it is.">Export polished…</button>
        </div>}
      </>}
    </div>
  );
}
