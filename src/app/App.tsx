import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { EgoTake } from '../core/ego/take';
import { FolderFiles, groupByFolder } from '../core/io';
import { PairEntry, TakeRef, isAlignedExport, pairTakes, timeFromName } from '../core/pairing';
import { FLAGS, presenceCounts } from '../core/tracin/take';
import { AlignPanel } from './AlignPanel';
import { HandsPanel } from './HandsPanel';
import { MotionPanel } from './MotionPanel';
import { Notices } from './Notices';
import { Scene3D, makeViewSync } from './Scene3D';
import { Timeline } from './Timeline';
import { EgoStereo, TracinPictures } from './VideoPanels';
import { PT, Session } from './session';
import { Btn, Check, Pick } from './ui';
import { CaretLeftIcon, CaretRightIcon, ArrowsInSimpleIcon, ArrowsOutSimpleIcon, FolderOpenIcon, PauseIcon, PlayIcon } from '@phosphor-icons/react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Badge } from '@/components/ui/badge';

/** The hand panel can be left out of a build: VITE_HANDS=0 npm run dist */
const HANDS = import.meta.env.VITE_HANDS !== '0';

interface Found extends TakeRef { files: FolderFiles }

/** Start of a recording: the folder name when it carries one, otherwise what the take's own metadata says. */
async function startOf(kind: Found['kind'], name: string, files: FolderFiles): Promise<number | null> {
  const t = timeFromName(name);
  if (t != null) return t;
  try {
    const f = kind === 'tracin' ? files.get('take.json') ?? files.get('take.start.json') : files.get('metadata.json');
    if (f) { const j = JSON.parse(await f.text()); const v = Date.parse(kind === 'tracin' ? j.started_at : j.start_time); if (isFinite(v)) return v; }
  } catch { /* unreadable metadata: the take simply has no known start */ }
  return null;
}

/** Every take folder among the given folders, whatever the folders are called: the content decides. */
async function classify(folders: Map<string, FolderFiles>, batch: number): Promise<Found[]> {
  const out: Found[] = [];
  for (const [folder, files] of folders) {
    const name = folder.split('/').pop() || folder || '(selected folder)';
    const kind = files.has('slots.idx') && files.has('chunks.idx') ? 'tracin' : EgoTake.isEgoFolder(files) ? 'ego' : null;
    // the id is the whole path: two recordings may hold take folders of the same name
    if (kind) out.push({ kind, id: `${kind}:${folder || name}`, name, parent: folder.split('/').slice(-2, -1)[0] ?? '', files, startMs: await startOf(kind, name, files), batch });
  }
  return out;
}

/** Files of a drag and drop, grouped by folder. Folders are walked to any depth. */
async function foldersOfDrop(items: DataTransferItemList): Promise<Map<string, FolderFiles>> {
  const roots = Array.from(items).map((i) => (i as any).webkitGetAsEntry?.()).filter(Boolean); // must be read before the first await
  const out = new Map<string, FolderFiles>();
  const walk = async (e: any, path: string) => {
    if (e.isFile) {
      const f = await new Promise<File>((res, rej) => e.file(res, rej));
      if (!out.has(path)) out.set(path, new Map());
      out.get(path)!.set(e.name, f);
    } else {
      const reader = e.createReader(), here = path ? `${path}/${e.name}` : e.name;
      for (;;) { // readEntries hands out the listing in batches
        const batch = await new Promise<any[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const c of batch) await walk(c, here);
      }
    }
  };
  for (const r of roots) await walk(r, '');
  return out;
}

const keyOf = (p: PairEntry) => `${p.tracin?.id ?? ''}|${p.ego?.id ?? ''}`;
const stamp = (ms: number) => new Date(ms).toLocaleString('en-CA', { hour12: false }).replace(',', '');
const gap = (sec: number) => { const a = Math.abs(sec), sign = sec < 0 ? '−' : '+'; return a < 90 ? `${sign}${Math.round(a)} s` : a < 5400 ? `${sign}${Math.round(a / 60)} min` : a < 172800 ? `${sign}${Math.round(a / 3600)} h` : `${sign}${Math.round(a / 86400)} d`; };

export function App() {
  const session = useMemo(() => new Session(), []);
  const version = useSyncExternalStore(session.subscribe, session.getVersion);
  // every take handed to the viewer so far (Open folder and drops add up), and which pair is on screen
  const [lib, setLib] = useState<Found[]>([]);
  const [manual, setManual] = useState<Record<string, string>>({});
  const [current, setCurrent] = useState('');
  const [dropping, setDropping] = useState(false);
  // pairs made without clock evidence stay as they are when more folders are opened
  const [kept, setKept] = useState<Record<string, string>>({});
  const batchNo = useRef(0);
  const state = useRef({ lib, manual, current, kept });
  state.current = { lib, manual, current, kept };
  const entries = useMemo(() => pairTakes(lib, manual, 60, kept), [lib, manual, kept]);
  const [toast, setToast] = useState('');
  const [layers, setLayers] = useState({ skeleton: true, contour: true, keypoints: true, points: false, character: false, ego: false });
  // a take that comes with an offline motion shows it next to its own until told otherwise
  const [showOffline, setShowOffline] = useState(true);
  // the 3D views (one, or two side by side) share the view mode and the camera
  const [viewMode, setViewMode] = useState<'ego' | 'free'>('ego');
  const viewSync = useMemo(makeViewSync, []);
  // the TRACIN video sits in a corner of each 3D view, with that view's motion drawn on it; it can be made larger
  const [pictureBig, setPictureBig] = useState(false);
  const [pictureOnline, setPictureOnline] = useState<HTMLCanvasElement | null>(null);
  const [pictureOffline, setPictureOffline] = useState<HTMLCanvasElement | null>(null);
  const [rotate, setRotate] = useState(false);
  const [showHands, setShowHands] = useState(true);
  const [takeFingers, setTakeFingers] = useState(false);
  // the layout is fixed at 1600 x 900 and scaled as a whole to the window
  const [scale, setScale] = useState(() => Math.min(window.innerWidth / 1600, window.innerHeight / 900));
  useEffect(() => {
    const on = () => setScale(Math.min(window.innerWidth / 1600, window.innerHeight / 900));
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const pick = useRef<HTMLInputElement>(null);
  // the left-eye canvas doubles as the texture of the EGO camera shown in the 3D view
  const [egoView, setEgoView] = useState<{ canvas: [HTMLCanvasElement, HTMLCanvasElement] | null; tick: number }>({ canvas: null, tick: 0 });
  const onEgoDrawn = useCallback((l: HTMLCanvasElement, r: HTMLCanvasElement) => setEgoView((p) => ({ canvas: [l, r], tick: p.tick + 1 })), []);
  const notify = useCallback((m: string) => { setToast(m); setTimeout(() => setToast((t) => (t === m ? '' : t)), 6000); }, []);

  const openEntry = async (p: PairEntry, ask = true) => {
    if (ask && session.dirty && !window.confirm('This alignment has not been exported yet. Switch to another take anyway?')) return;
    const find = (r: TakeRef | null) => (r ? state.current.lib.find((x) => x.id === r.id) ?? null : null);
    const t = find(p.tracin), e = find(p.ego);
    setCurrent(keyOf(p)); state.current.current = keyOf(p);
    session.errors = [];
    try {
      if (t) await session.openTracin(t.name, t.files); else session.drop('tracin');
      if (e) await session.openEgo(e.name, e.files); else session.drop('ego');
    } catch (err) { session.status = ''; notify(`${(t ?? e)?.name}: ${(err as Error).message}`); }
  };
  /** Add take folders to the library; pairs are worked out again and the right one is put on screen. */
  const addFolders = async (folders: Map<string, FolderFiles>) => {
    const items = await classify(folders, ++batchNo.current);
    if (!items.length) { notify('No TRACIN take (slots.idx) or EGO take (video_live_*.mp4) found there.'); return; }
    const next = [...state.current.lib.filter((p) => !items.some((i) => i.id === p.id)), ...items];
    // the pairs on the list so far that rest on nothing but being alone together are kept
    const kept: Record<string, string> = {};
    for (const p of pairTakes(state.current.lib, state.current.manual, 60, state.current.kept)) if (p.how === 'only' && p.tracin && p.ego) kept[p.tracin.id] = p.ego.id;
    state.current.lib = next; setLib(next);
    state.current.kept = kept; setKept(kept);
    const all = pairTakes(next, state.current.manual, 60, kept);
    // show what was just opened (with its partner, which may be the take already on screen)
    const isNew = (p: PairEntry) => items.some((i) => i.id === p.tracin?.id || i.id === p.ego?.id);
    const target = all.find(isNew) ?? all[0];
    await openEntry(target, keyOf(target) !== state.current.current);
    const pairs = all.filter((p) => p.tracin && p.ego).length;
    notify(`Added ${items.length} take${items.length > 1 ? 's' : ''} · ${pairs} pair${pairs === 1 ? '' : 's'} in the list`);
  };
  const onPick = async (list: FileList | null) => { if (list?.length) await addFolders(groupByFolder(Array.from(list))); };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault(); setDropping(false);
    const folders = await foldersOfDrop(e.dataTransfer.items);
    if (folders.size) await addFolders(folders);
  };
  /** Pair the open TRACIN take with an EGO take by hand ('' = back to automatic). */
  const pairWith = async (egoId: string) => {
    const tid = state.current.current.split('|')[0];
    if (!tid) return;
    const m = { ...state.current.manual };
    for (const k of Object.keys(m)) if (m[k] === egoId) delete m[k];
    if (egoId) m[tid] = egoId; else delete m[tid];
    state.current.manual = m; setManual(m);
    const p = pairTakes(state.current.lib, m, 60, state.current.kept).find((x) => x.tracin?.id === tid);
    if (p) await openEntry(p);
  };
  useEffect(() => { pick.current?.setAttribute('webkitdirectory', ''); }, []);

  // Development aid: ?ego=/sample-data/ego/<take> loads an EGO take served by the dev server.
  useEffect(() => {
    // ?tracin=/@fs/C:/path/to/take does the same for a TRACIN take.
    const q = new URLSearchParams(location.search);
    const url = q.get('ego'), turl = q.get('tracin');
    if (!import.meta.env.DEV || (!url && !turl)) return;
    (window as any).__session = session;
    const grabInto = (base: string, files: FolderFiles) => async (n: string) => {
      const r = await fetch(`${base}/${n}`);
      if (r.ok && !(r.headers.get('content-type') ?? '').includes('text/html')) files.set(n, new File([await r.blob()], n));
      return files.has(n);
    };
    // the take folder and the folder it lies in, as a folder picked by hand would give them
    const lastTwo = (u: string) => u.replace(/\/$/, '').split('/').slice(-2).join('/');
    (async () => {
      const folders = new Map<string, FolderFiles>();
      if (turl) {
        const files: FolderFiles = new Map(), grab = grabInto(turl, files);
        for (const n of ['take.json', 'take.start.json', 'slots.idx', 'chunks.idx', 'motion.bin.zst', 'motion_offline.bin.zst', 'overlay.bin.zst', 'points.bin.zst', 'video.mp4']) await grab(n);
        folders.set(lastTwo(turl), files);
      }
      if (url) {
        const files: FolderFiles = new Map(), grab = grabInto(url, files);
        for (const n of ['metadata.json', 'calibration.json', 'frame_map.csv', 'encode_gaps.json']) await grab(n);
        for (let k = 0; k < 500; k++) if (!(await grab(`video_live_${String(k).padStart(4, '0')}.mp4`))) break;
        folders.set(lastTwo(url), files);
      }
      await addFolders(folders);
    })();
  }, []);

  // remember the 180 degree setting per device: the camera does not write it into the take
  const E = session.ego;
  const rotationKey = E?.deviceId ? `rot180:${E.deviceId}` : null;
  useLayoutEffect(() => {
    try { setRotate(rotationKey !== null && localStorage.getItem(rotationKey) === '1'); }
    catch { setRotate(false); }
  }, [E, rotationKey]);
  const toggleRotate = () => {
    const next = !rotate;
    setRotate(next);
    if (rotationKey) { try { localStorage.setItem(rotationKey, next ? '1' : '0'); } catch { /* storage unavailable */ } }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return;
      const big = e.shiftKey ? 10 : 1;
      let used = true;
      switch (e.code) { // e.code is independent of the Korean/English input state
        case 'Space': session.toggle(); break;
        case 'ArrowLeft': e.ctrlKey ? session.jump(-1) : session.step(-big); break;
        case 'ArrowRight': e.ctrlKey ? session.jump(1) : session.step(big); break;
        case 'Home': session.seek(session.overlap?.[0] ?? session.range[0]); break;
        case 'End': session.seek((session.overlap?.[1] ?? session.range[1]) - PT); break;
        case 'BracketLeft': session.stepEgoOnly(big); break;
        case 'BracketRight': session.stepEgoOnly(-big); break;
        case 'KeyI': if (!e.ctrlKey) { session.pause(); session.setIn(); } else used = false; break;
        case 'KeyO': if (!e.ctrlKey) { session.pause(); session.setOut(); } else used = false; break;
        case 'KeyZ': if (e.ctrlKey) session.undo(); else used = false; break;
        case 'KeyY': if (e.ctrlKey) session.redo(); else used = false; break;
        default: used = false;
      }
      if (used) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    const onLeave = (e: BeforeUnloadEvent) => { if (session.dirty) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onLeave);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('beforeunload', onLeave); };
  }, [session, notify]);

  const idx = entries.findIndex((p) => keyOf(p) === current), cur = idx >= 0 ? entries[idx] : null;
  const egoChoices = cur?.tracin ? lib.filter((x) => x.kind === 'ego' && isAlignedExport(x.name) === isAlignedExport(cur.tracin!.name)) : [];
  const exported = (p: PairEntry) => !!p.tracin && lib.some((x) => x.kind === 'tracin' && x.name === `${p.tracin!.name}_aligned`);
  const entryLabel = (p: PairEntry) => {
    // the folder the takes lie in comes first: that is the name people know the recording by
    const one = p.tracin ?? p.ego!, stampOrName = one.startMs != null ? stamp(one.startMs) : one.name;
    const when = one.parent ? `${one.parent} · ${stampOrName}` : stampOrName;
    if (!p.tracin || !p.ego) return `${when} · ${p.tracin ? 'TRACIN' : 'EGO'} only`;
    const tail = isAlignedExport(one.name) ? ' · aligned export' : exported(p) ? ' · ✓ exported' : '';
    return `${when} · TRACIN + EGO${p.deltaSec != null ? ` (${gap(p.deltaSec)})` : ''}${p.how === 'manual' ? ' · manual' : ''}${tail}`;
  };
  const v = session.view;
  const T = session.tracin;
  const pc = T ? presenceCounts(T.slots) : null;
  // frames the camera reports as dropped; null when the take does not say
  const egoMissing: number | null = E?.metadata?.dropped_frames ?? E?.encodeGaps?.frames_dropped ?? null;
  // slots without a pose and slots where the tracker lost the person: what an editor checks first
  const tq = useMemo(() => {
    if (!T) return null;
    let noPose = 0, lost = 0;
    for (let i = 0; i < T.slotCount; i++) { if (!T.hasPose(i)) noPose++; if (T.slots.flags[i] & FLAGS.PersonLost) lost++; }
    return { noPose, lost };
  }, [T]);

  const split = !!T?.offline && showOffline;
  const scene3d = { session, slot: v.slot, viewMode, sync: viewSync, zoom: scale, showPoints: layers.points, showCharacter: layers.character, showEgo: layers.ego, egoCanvas: E ? egoView.canvas : null, egoFrame: v.egoFrame, egoTick: egoView.tick };
  const picture = (set: (c: HTMLCanvasElement | null) => void) => <div className={`picture ${pictureBig ? 'big' : ''}`} onClick={() => setPictureBig(!pictureBig)} title={pictureBig ? 'TRACIN video with this motion drawn on it. Click to make it small' : 'TRACIN video with this motion drawn on it. Click to enlarge'}>
    <canvas ref={set} />
    <Btn variant="secondary" size="icon-xs" className="absolute top-1 right-1 opacity-80">{pictureBig ? <ArrowsInSimpleIcon /> : <ArrowsOutSimpleIcon />}</Btn>
  </div>;
  const sceneTools = <>
    <Check checked={layers.skeleton} onChange={() => setLayers({ ...layers, skeleton: !layers.skeleton })}>skeleton</Check>
    <Check checked={layers.contour} onChange={() => setLayers({ ...layers, contour: !layers.contour })}>contour</Check>
    <Check checked={layers.keypoints} onChange={() => setLayers({ ...layers, keypoints: !layers.keypoints })}>keypoint</Check>
    <span className="sep" />
    <Check title="Show the motion on the MOVIN character, with the recorded person's bone lengths" checked={layers.character} onChange={() => setLayers({ ...layers, character: !layers.character })}>character</Check>
    <Check checked={layers.points} onChange={() => setLayers({ ...layers, points: !layers.points })}>points</Check>
    {E && <Check title="The EGO camera and its pictures on the head" checked={layers.ego} onChange={() => setLayers({ ...layers, ego: !layers.ego })}>ego</Check>}
  </>;

  return (
    <div className="stage" style={{ width: 1600 * scale, height: 900 * scale }}>
    <div className={`app ${dropping ? 'dropping' : ''}`} style={{ transform: `scale(${scale})` }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDropping(true); } }} onDragLeave={(e) => { if (e.currentTarget === e.target) setDropping(false); }} onDrop={onDrop}>
      <header>
        <b>MOVIN × 6thSense Viewer</b>
        <Btn onClick={() => pick.current!.click()}><FolderOpenIcon />Open folder</Btn>
        <input ref={pick} type="file" multiple hidden onChange={(e) => { onPick(e.target.files); e.target.value = ''; }} />
{entries.length > 0 && <>
          <span className="seg">
            <Btn disabled={idx <= 0} onClick={() => openEntry(entries[idx - 1])} size="icon-sm" className="size-7" title="Previous in the list"><CaretLeftIcon /></Btn>
            <Pick className="takes" value={current} onChange={(e) => { const p = entries.find((x) => keyOf(x) === e.target.value); if (p) openEntry(p); }}>
              {entries.map((p) => <option key={keyOf(p)} value={keyOf(p)}>{entryLabel(p)}</option>)}
            </Pick>
            <Btn disabled={idx < 0 || idx >= entries.length - 1} onClick={() => openEntry(entries[idx + 1])} size="icon-sm" className="size-7" title="Next in the list"><CaretRightIcon /></Btn>
          </span>
          <span className="muted">{idx + 1} / {entries.length}</span>
          {/* pairing by hand: only offered when the automatic choice can be wrong or is missing */}
          {cur?.tracin && egoChoices.length > 0 && (egoChoices.length > 1 || !cur.ego) && (
            <label className="muted">EGO <Pick value={cur.how === 'manual' ? cur.ego!.id : ''} onChange={(e) => pairWith(e.target.value)} title="Choose the EGO take for this TRACIN take by hand">
              <option value="">{cur.how === 'manual' ? 'automatic' : cur.ego ? `auto · ${cur.ego.name}` : 'no match'}</option>
              {egoChoices.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </Pick></label>
          )}
        </>}
        <span className="muted status" title={session.status}>{session.status}</span>
      </header>

      {!T && !E ? (
        <div className="empty">
          <p className="muted">Drop take folders here, or use "Open folder".<br />A TRACIN take, an EGO take, or a folder that holds many of both: takes recorded together are paired by their start time.</p>
        </div>
      ) : (
        <main>
          <div className="views">
            <div className="quad">
              {/* TRACIN on top, EGO under it: one panel each */}
              {/* each panel carries its own view options in its title bar */}
              {/* the TRACIN panel: one 3D view, or two side by side (named in their corners) when the offline motion is shown,
                  each with the TRACIN video in its corner */}
              {T ? <div className="panel scene">
                <div className="panel-title" title={T.name}><b>TRACIN</b><span className="num" title={v.slot >= 0 ? `slot_seq ${T.slots.firstSlotSeq + v.slot} · sample ${v.sample >= 0 ? v.sample : 'none'}` : ''}>{v.slot >= 0 ? v.slot : '–'}</span>
                  <ToggleGroup className="mr-2" variant="outline" size="sm" spacing={0} value={[viewMode]} onValueChange={(v) => { if (v[0]) setViewMode(v[0] as 'ego' | 'free'); }}>
                    <ToggleGroupItem className="h-6 px-2 text-xs aria-pressed:border-primary/50 aria-pressed:bg-primary/15 aria-pressed:text-primary" value="ego" title="Behind the EGO camera, looking where it looks. Follows the head; wheel changes the distance (view direction is estimated from the head pose)">EGO view</ToggleGroupItem>
                    <ToggleGroupItem className="h-6 px-2 text-xs aria-pressed:border-primary/50 aria-pressed:bg-primary/15 aria-pressed:text-primary" value="free" title="Orbit freely with the mouse">Free view</ToggleGroupItem>
                  </ToggleGroup>
                  <span className="tools">{sceneTools}</span>
                </div>
                <div className={`scene-views ${split ? 'two' : ''}`}>
                  <div className="scene-cell" key="online"><Scene3D {...scene3d} which="online" label={split ? 'Online' : undefined} />{picture(setPictureOnline)}</div>
                  {split && <div className="scene-cell" key="offline"><Scene3D {...scene3d} which="offline" label="Offline" />{picture(setPictureOffline)}</div>}
                </div>
                <TracinPictures session={session} slot={v.slot} sample={v.sample} layers={layers} size={`${pictureBig}${split}`} targets={[{ which: 'online', canvas: pictureOnline }, { which: 'offline', canvas: split ? pictureOffline : null }]} />
              </div> : <div className="panel" />}
              {E ? <EgoStereo session={session} frame={v.egoFrame} rotate={rotate} onDrawn={onEgoDrawn} hands={showHands && v.egoFrame >= 0 ? session.hands?.frames[v.egoFrame] ?? null : null} slot={v.slot} takeFingers={takeFingers}
                tools={<Check checked={rotate} onChange={toggleRotate}>rotate 180°</Check>} /> : <div className="panel ego" />}
            </div>
            <div className="side">
              {/* The panels of a take stay in place, with dashes, while the take is being read: the entry on screen
                  says which takes are coming. Otherwise the whole column would jump on every change of take. */}
              {(T || cur?.tracin) && <div className="panel info">
                <div className="panel-title"><b>TRACIN</b></div>
                <table className="kv"><tbody>
                  <tr><th>File</th><td title={T?.name}>{T ? `${T.name}${T.complete ? '' : ' (unfinished)'}` : cur!.tracin!.name}</td></tr>
                  <tr><th>Device</th><td>{T ? `${T.meta?.app?.name ?? '–'} ${T.meta?.app?.version ?? ''}` : '–'}</td></tr>
                  <tr><th>Recorded</th><td>{T?.meta?.started_at ? new Date(T.meta.started_at).toLocaleString('en-CA', { hour12: false }) : '–'}</td></tr>
                  <tr><th>Length</th><td>{T ? `${T.slotCount} frame · ${T.duration.toFixed(2)} s` : '–'}</td></tr>
                  <tr><th>Frame rate</th><td>60 fps</td></tr>
                  <tr><th>Missing</th><td className={T && (pc!.image < T.slotCount || tq!.noPose) ? 'warn' : ''}>{T ? `video ${T.slotCount - pc!.image} · pose ${tq!.noPose}` : '–'}</td></tr>
                </tbody></table>
              </div>}
              {(T || cur?.tracin) && <MotionPanel take={T} showOffline={showOffline} onShowOffline={setShowOffline} />}
              {(E || cur?.ego) && <div className="panel info">
                <div className="panel-title"><b>EGO</b></div>
                <table className="kv"><tbody>
                  <tr><th>File</th><td title={E?.name}>{E ? E.name : cur!.ego!.name}</td></tr>
                  <tr><th>Device</th><td>{E ? `${E.deviceId ?? '–'} · fw ${E.metadata?.fw ?? '–'}` : '–'}</td></tr>
                  <tr><th>Recorded</th><td>{E?.metadata?.start_time ? new Date(E.metadata.start_time).toLocaleString('en-CA', { hour12: false }) : '–'}</td></tr>
                  <tr><th>Length</th><td>{E ? `${E.frameCount} frame · ${E.duration.toFixed(2)} s` : '–'}</td></tr>
                  <tr><th>Frame rate</th><td>{E ? `${(1 / E.period).toFixed(2)} fps` : '–'}</td></tr>
                  <tr><th>Missing</th><td className={egoMissing ? 'warn' : ''}>{E ? `frame ${egoMissing ?? '–'}${E.metadata?.truncated ? ' · truncated' : ''}` : '–'}</td></tr>
                </tbody></table>
              </div>}
              {E && HANDS && <HandsPanel session={session} flip={rotate} show={showHands} onShow={setShowHands} takeFingers={takeFingers} onTakeFingers={setTakeFingers} notify={notify} />}
              <Notices session={session} />
              <AlignPanel session={session} notify={notify} />
            </div>
          </div>
          <div className="transport">
            <Btn onClick={() => session.step(-1)} size="icon-sm" className="size-7" title="Previous frame, both (←, Shift: 10 frames)"><CaretLeftIcon /></Btn>
            <Btn variant="default" className="w-[78px]" onClick={() => session.toggle()} title="Space">{session.playing ? <><PauseIcon weight="fill" />Pause</> : <><PlayIcon weight="fill" />Play</>}</Btn>
            <Btn onClick={() => session.step(1)} size="icon-sm" className="size-7" title="Next frame, both (→, Shift: 10 frames)"><CaretRightIcon /></Btn>
            <Pick value={session.rate} onChange={(e) => { session.rate = Number(e.target.value); session.seek(session.t); }}>{[0.1, 0.25, 0.5, 1, 2].map((r) => <option key={r} value={r}>{r}×</option>)}</Pick>
            <span className="time">{session.t.toFixed(2)} s</span>
            {/* trim: the part Export writes, picked at the playhead or by dragging its edges on the timeline */}
            <span className="trim">
              <span className="muted">Trim</span>
              <Btn onClick={() => session.setIn()} title="Start of the part to export, at the playhead (I)">In</Btn>
              <span className="time">{session.cutIn != null ? `${session.cutIn.toFixed(2)} s` : 'start'}</span>
              <span className="muted">–</span>
              <span className="time">{session.cutOut != null ? `${session.cutOut.toFixed(2)} s` : 'end'}</span>
              <Btn onClick={() => session.setOut()} title="End of the part to export, at the playhead; the frame shown is kept (O)">Out</Btn>
              <Btn variant="link" disabled={!session.hasCut} onClick={() => session.clearCut()} title="Export the whole take again">Clear</Btn>
              <span className="shortcut"><kbd>I</kbd><kbd>O</kbd></span>
            </span>
          </div>
          <Timeline session={session} version={version} />
        </main>
      )}
      {toast && <div className="toast" onClick={() => setToast('')}>{toast}</div>}
    </div>
    </div>
  );
}
