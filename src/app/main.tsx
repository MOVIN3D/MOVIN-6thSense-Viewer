import { createRoot } from 'react-dom/client';
import { App } from './App';
import '../index.css';
import './styles.css';
import { setChunkInflater } from '../core/tracin/take';
// inlined so that it also loads from file:// in the desktop app
import ZstdWorker from './zstd.worker?worker&inline';

// Point cloud and overlay chunks are decompressed in a worker so that playback does not stall on them.
try {
  const worker: Worker = new ZstdWorker();
  const waiting = new Map<number, { res: (d: Uint8Array) => void; rej: (e: Error) => void }>();
  let seq = 0;
  worker.onmessage = (e: MessageEvent<{ id: number; out?: Uint8Array; error?: string }>) => {
    const w = waiting.get(e.data.id);
    if (!w) return;
    waiting.delete(e.data.id);
    e.data.out ? w.res(e.data.out) : w.rej(new Error(e.data.error ?? 'zstd error'));
  };
  setChunkInflater((data) => new Promise((res, rej) => {
    const id = ++seq, copy = data.slice(); // the caller keeps its buffer
    waiting.set(id, { res, rej });
    worker.postMessage({ id, data: copy }, [copy.buffer]);
  }));
} catch { /* no worker available: chunks are decompressed in place */ }

createRoot(document.getElementById('root')!).render(<App />);
