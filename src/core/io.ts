// Random-access byte source. In the app it wraps a File; in tests a Uint8Array.
export interface ByteSource {
  readonly size: number;
  readonly name: string;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export function fileSource(file: Blob & { name?: string }): ByteSource {
  return {
    size: file.size,
    name: file.name ?? '',
    async read(offset, length) {
      const end = Math.min(file.size, offset + length);
      if (offset >= end) return new Uint8Array(0);
      return new Uint8Array(await file.slice(offset, end).arrayBuffer());
    },
  };
}

export function memorySource(bytes: Uint8Array, name = ''): ByteSource {
  return {
    size: bytes.length,
    name,
    async read(offset, length) {
      return bytes.subarray(offset, Math.min(bytes.length, offset + length));
    },
  };
}

/** Files of one folder, keyed by path relative to that folder (forward slashes). */
export type FolderFiles = Map<string, File>;

/** Group the FileList of an <input webkitdirectory> by take folder. */
export function groupByFolder(files: Iterable<File>): Map<string, FolderFiles> {
  const out = new Map<string, FolderFiles>();
  for (const f of files) {
    const rel = ((f as any).webkitRelativePath as string) || f.name;
    const parts = rel.split('/');
    const folder = parts.length > 1 ? parts.slice(0, -1).join('/') : '';
    if (!out.has(folder)) out.set(folder, new Map());
    out.get(folder)!.set(parts[parts.length - 1], f);
  }
  return out;
}

export class LRU<K, V> {
  private map = new Map<K, V>();
  constructor(private max: number, private onEvict?: (v: V) => void) {}
  get(k: K): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: K, v: V) {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) {
      const first = this.map.keys().next().value as K;
      const ev = this.map.get(first)!;
      this.map.delete(first);
      this.onEvict?.(ev);
    }
  }
  clear() {
    if (this.onEvict) for (const v of this.map.values()) this.onEvict(v);
    this.map.clear();
  }
}

/** Bytes of a file bundled with the app. XMLHttpRequest, because fetch() does not read file:// in the desktop app. */
export function readBundled(url: string): Promise<ArrayBuffer> {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open('GET', url);
    x.responseType = 'arraybuffer';
    x.onload = () => (x.response && (x.status === 0 || x.status === 200) ? res(x.response) : rej(new Error(`cannot read ${url} (${x.status})`)));
    x.onerror = () => rej(new Error(`cannot read ${url}`));
    x.send();
  });
}
