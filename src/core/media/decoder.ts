// Frame-accurate WebCodecs decoding over one or more MP4 files that form a single virtual track.
import { ByteSource } from '../io';
import { VideoIndex, keyframeBefore } from './mp4';

export interface Segment {
  src: ByteSource;
  index: VideoIndex;
  /** global index of this segment's first sample */
  first: number;
}

export interface DecodedFrame {
  frame: VideoFrame;
  index: number;
}

/**
 * Samples are addressed by a global index in decode order (the takes this viewer reads have no B-frames;
 * `reordered` on the index says when that assumption fails). A request is answered with exactly the
 * requested sample: decode restarts from the previous keyframe unless it simply continues forward.
 */
export class FrameDecoder {
  readonly count: number;
  private decoder: VideoDecoder | null = null;
  private configuredSeg = -1;
  private nextToFeed = -1; // global index the decoder expects next, -1 = needs a keyframe
  private waiting = new Map<number, (f: VideoFrame | null) => void>();
  private queue: Promise<unknown> = Promise.resolve();
  private generation = 0;
  error: string | null = null;

  constructor(private segments: Segment[], private colorSpace?: VideoColorSpaceInit) {
    this.count = segments.length ? segments[segments.length - 1].first + segments[segments.length - 1].index.count : 0;
  }

  static async supported(index: VideoIndex): Promise<boolean> {
    if (typeof VideoDecoder === 'undefined') return false;
    try {
      const r = await VideoDecoder.isConfigSupported({ codec: index.codec, codedWidth: index.width, codedHeight: index.height, description: index.description });
      return !!r.supported;
    } catch {
      return false;
    }
  }

  locate(global: number): { seg: number; local: number } | null {
    if (global < 0 || global >= this.count) return null;
    let lo = 0, hi = this.segments.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.segments[mid].first <= global) lo = mid; else hi = mid - 1;
    }
    return { seg: lo, local: global - this.segments[lo].first };
  }

  private ensure(seg: number) {
    if (this.decoder && this.decoder.state !== 'closed' && this.configuredSeg === seg) return;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    const idx = this.segments[seg].index;
    this.decoder = new VideoDecoder({
      output: (frame) => {
        const i = frame.timestamp; // the global sample index is carried as the timestamp
        const res = this.waiting.get(i);
        if (res) { this.waiting.delete(i); res(frame); } else frame.close();
      },
      error: (e) => { this.error = e.message; this.failAll(); },
    });
    const cfg: VideoDecoderConfig = { codec: idx.codec, codedWidth: idx.width, codedHeight: idx.height, description: idx.description, optimizeForLatency: true };
    if (this.colorSpace) (cfg as any).colorSpace = this.colorSpace;
    this.decoder.configure(cfg);
    this.configuredSeg = seg;
    this.nextToFeed = -1;
  }
  private failAll() {
    for (const r of this.waiting.values()) r(null);
    this.waiting.clear();
    this.nextToFeed = -1;
  }

  private async feed(global: number) {
    const loc = this.locate(global)!;
    const { src, index } = this.segments[loc.seg];
    const data = await src.read(index.offset[loc.local], index.size[loc.local]);
    this.decoder!.decode(new EncodedVideoChunk({ type: index.key[loc.local] ? 'key' : 'delta', timestamp: global, data }));
  }

  /** Decode exactly sample `global`. Resolves null when the request was superseded or decoding failed. */
  get(global: number): Promise<DecodedFrame | null> {
    const gen = ++this.generation;
    const run = async (): Promise<DecodedFrame | null> => {
      if (gen !== this.generation) return null; // a newer request arrived while this one was queued
      const loc = this.locate(global);
      if (!loc) return null;
      try {
        this.ensure(loc.seg);
        const idx = this.segments[loc.seg].index;
        const segFirst = this.segments[loc.seg].first;
        const key = segFirst + keyframeBefore(idx, loc.local);
        let start = this.nextToFeed;
        if (start < 0 || start > global || start < key) {
          // not a forward continuation inside the same GOP: restart from the keyframe
          if (start >= 0) { this.decoder!.reset(); this.configuredSeg = -1; this.ensure(loc.seg); }
          start = key;
        }
        const result = new Promise<VideoFrame | null>((res) => this.waiting.set(global, res));
        for (let i = start; i <= global; i++) await this.feed(i);
        this.nextToFeed = global + 1;
        const wait = (ms: number) => new Promise<undefined>((r) => setTimeout(() => r(undefined), ms));
        // Without B-frames a low-latency decoder emits each frame on its own, so sequential stepping and
        // playback keep decoding forward. Only when nothing comes out is the decoder flushed, which
        // forces the next request to restart from a keyframe.
        let frame = await Promise.race([result, wait(250)]);
        if (frame === undefined) {
          await this.decoder!.flush();
          this.nextToFeed = -1;
          frame = await Promise.race([result, wait(3000)]);
        }
        this.waiting.delete(global);
        if (!frame) result.then((f) => f?.close());
        return frame ? { frame, index: global } : null;
      } catch (e) {
        this.error = (e as Error).message;
        this.failAll();
        return null;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => null);
    return p;
  }

  close() {
    this.generation++;
    this.failAll();
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = null;
  }
}

/** Full-range BT.601 regardless of the tags in the file (TAKE_FORMAT 5.6). */
export const TRACIN_COLOR: VideoColorSpaceInit = { primaries: 'bt709', transfer: 'bt709', matrix: 'smpte170m', fullRange: true };
