// zstd decompression off the main thread.
import { decompress } from 'fzstd';

self.onmessage = (e: MessageEvent<{ id: number; data: Uint8Array }>) => {
  try {
    const out = decompress(e.data.data);
    (self as any).postMessage({ id: e.data.id, out }, [out.buffer]);
  } catch (err) {
    (self as any).postMessage({ id: e.data.id, error: (err as Error).message });
  }
};
