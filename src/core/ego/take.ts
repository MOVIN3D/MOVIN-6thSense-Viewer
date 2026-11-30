// 6thSense EGO take reader. The side-car schemas (metadata.json, frame_map.csv, encode_gaps.json) are not
// documented, so they are parsed generically and shown, never interpreted. Frame time uses the "sample" grade
// of PLAN 3.6.2: MP4 sample times inside each segment, segments laid end to end.
import { ByteSource, FolderFiles, fileSource } from '../io';
import { Segment } from '../media/decoder';
import { indexMp4 } from '../media/mp4';

export const EGO_FOLDER_RE = /^ego_(\d{8})_(\d{6})_([A-Za-z0-9]{6})(?:_(\d+))?$/;

export interface EgoLayout {
  /** IMU strip width at the left edge, px */
  strip: number;
  eyeWidth: number;
  height: number;
}

export interface CsvTable {
  columns: string[];
  rows: number;
}

export class EgoTake {
  segments: Segment[] = [];
  frameCount = 0;
  /** time of each global frame, seconds from the first frame */
  time!: Float64Array;
  /** median frame period, seconds */
  period = 1 / 30;
  width = 0;
  height = 0;
  layout: EgoLayout = { strip: 0, eyeWidth: 0, height: 0 };
  metadata: any = null;
  calibration: any = null;
  frameMap: CsvTable | null = null;
  encodeGaps: any = null;
  warnings: string[] = [];
  deviceId: string | null = null;
  /** 'frame_map' when frame_map.csv was understood, otherwise 'sample' */
  timeBasis = 'sample';
  /** take frame -> decoder sample index; null when every sample is a take frame */
  decodeIndex: Int32Array | null = null;
  /** raw host_recv_us per frame as written in frame_map.csv (kept for export) */
  hostRecvUs: Float64Array | null = null;
  /** capture sequence number per frame (frame_map grade only) */
  captureSeq: Float64Array | null = null;
  /** camera host wall clock (epoch µs) of frame 0, from frame_map.csv; 0 when unknown */
  hostEpochUs = 0;
  /** x range of each eye inside the side-by-side frame */
  eyeCrop: { left: [number, number]; right: [number, number] } = { left: [0, 0], right: [0, 0] };

  constructor(public name: string, private files: FolderFiles) {
    const m = EGO_FOLDER_RE.exec(name);
    if (m) this.deviceId = m[3].toUpperCase();
  }

  static isEgoFolder(files: FolderFiles): boolean {
    for (const n of files.keys()) if (/^video(_live_\d+)?\.mp4$/i.test(n)) return true;
    return false;
  }

  get duration() { return this.frameCount ? this.time[this.frameCount - 1] + this.period : 0; }

  async open(onProgress?: (f: number) => void) {
    const names = [...this.files.keys()];
    let videos = names.filter((n) => /^video_live_\d+\.mp4$/i.test(n)).sort();
    if (!videos.length && this.files.has('video.mp4')) videos = ['video.mp4'];
    if (!videos.length) {
      if (this.files.has('capture.egoc')) throw new Error('This take only has a raw container (capture.egoc); encode it on the camera first.');
      throw new Error('No video file (video_live_NNNN.mp4 or video.mp4).');
    }
    // a hole in the segment numbering would silently shift every later frame by ~900
    const nums = videos.map((n) => Number(/(\d+)\.mp4$/i.exec(n)?.[1] ?? NaN)).filter((v) => !Number.isNaN(v));
    for (let i = 1; i < nums.length; i++)
      if (nums[i] !== nums[i - 1] + 1) { this.warnings.push(`Segment numbering has a hole (${nums[i - 1]} is followed by ${nums[i]}); frame numbers after it are shifted.`); break; }

    let first = 0;
    const times: number[] = [];
    let tBase = 0;
    for (let k = 0; k < videos.length; k++) {
      const src: ByteSource = fileSource(this.files.get(videos[k])!);
      try {
        const index = await indexMp4(src);
        if (index.reordered) this.warnings.push(`${videos[k]}: has B-frames; frame numbers may not match display order.`);
        if (!this.width) { this.width = index.width; this.height = index.height; }
        this.segments.push({ src, index, first });
        const t0 = index.count ? index.pts[0] : 0;
        for (let i = 0; i < index.count; i++) times.push(tBase + index.pts[i] - t0);
        const deltas: number[] = [];
        for (let i = 1; i < index.count; i++) deltas.push(index.pts[i] - index.pts[i - 1]);
        deltas.sort((a, b) => a - b);
        const med = deltas.length ? deltas[deltas.length >> 1] : this.period;
        if (k === 0 && med > 0) this.period = med;
        tBase += index.count ? index.pts[index.count - 1] - t0 + med : 0;
        first += index.count;
      } catch (e) {
        this.warnings.push(`${videos[k]}: could not be read (${(e as Error).message}).`);
      }
      onProgress?.((k + 1) / videos.length);
    }
    this.frameCount = first;
    this.time = Float64Array.from(times);
    if (!this.frameCount) throw new Error('No readable video frames.');

    // side-by-side stereo with an IMU strip at the left edge: width = strip + 2 x eye
    const eye = 1920;
    if (this.width >= 2 * eye) this.layout = { strip: this.width - 2 * eye, eyeWidth: eye, height: this.height };
    else this.layout = { strip: 0, eyeWidth: Math.floor(this.width / 2), height: this.height };

    this.metadata = await this.readJson('metadata.json');
    this.calibration = await this.readJson('calibration.json');
    this.encodeGaps = await this.readJson('encode_gaps.json');
    const fm = this.files.get('frame_map.csv');
    if (fm) this.applyFrameMap(await fm.text(), videos);
    else this.warnings.push('frame_map.csv is missing; frame times come from the video sample times only.');

    // calibration.json states where each eye sits in the side-by-side frame (cam0 = right eye)
    const crop = this.calibration?.eye_crop_x;
    if (crop?.cam0 && crop?.cam1) {
      this.eyeCrop = { right: [crop.cam0[0], crop.cam0[1]], left: [crop.cam1[0], crop.cam1[1]] };
      this.layout = { strip: Math.min(crop.cam0[0], crop.cam1[0]), eyeWidth: crop.cam0[1] - crop.cam0[0], height: this.height };
    } else {
      const { strip, eyeWidth } = this.layout;
      this.eyeCrop = { right: [strip, strip + eyeWidth], left: [strip + eyeWidth, strip + 2 * eyeWidth] };
    }
    if (this.calibration?.image_size && this.calibration.image_size[0] !== this.layout.eyeWidth)
      this.warnings.push(`calibration image_size ${this.calibration.image_size[0]} differs from the cropped eye width ${this.layout.eyeWidth}.`);
    const cs = this.clockSource();
    if (cs && cs !== 'client' && cs !== 'ntp') this.warnings.push(`Clock source is ${cs}; the absolute time of this take cannot be trusted.`);
  }

  /**
   * frame_map.csv: segment,frame_in_segment,capture_seq,host_recv_us (seen on firmware 1.8.17).
   * host_recv_us is the camera host's wall clock when the frame arrived and jitters by tens of ms, so the
   * frame time is a straight line fitted to (capture_seq, host_recv_us) per 60 s window. Frames the encoder
   * dropped leave a hole in capture_seq and therefore in time, which sample counting would not show.
   */
  private applyFrameMap(text: string, videos: string[]) {
    const lines = text.split(/\r?\n/).filter((l) => l.length);
    const columns = (lines[0] ?? '').split(',').map((c) => c.trim());
    this.frameMap = { columns, rows: Math.max(0, lines.length - 1) };
    const ci = { seg: columns.indexOf('segment'), fis: columns.indexOf('frame_in_segment'), seq: columns.indexOf('capture_seq'), recv: columns.indexOf('host_recv_us') };
    if (ci.seg < 0 || ci.fis < 0 || ci.seq < 0 || ci.recv < 0) {
      this.warnings.push(`Unknown frame_map.csv columns (${columns.join(', ')}); frame times come from the video sample times.`);
      return;
    }
    const segFirst = new Map<number, number>();
    this.segments.forEach((s) => { const n = Number(/(\d+)\.mp4$/i.exec(s.src.name)?.[1] ?? 0); segFirst.set(videos.length === 1 && !/live/.test(s.src.name) ? 0 : n, s.first); });
    const rows: { g: number; seq: number; r: number }[] = [];
    for (let i = 1; i < lines.length; i++) {
      const p = lines[i].split(',');
      const first = segFirst.get(Number(p[ci.seg]));
      if (first === undefined) continue;
      const g = first + Number(p[ci.fis]);
      if (!(g >= 0 && g < this.frameCount)) continue;
      rows.push({ g, seq: Number(p[ci.seq]), r: Number(p[ci.recv]) }); // host_recv_us: epoch microseconds, below 2^53
    }
    rows.sort((x, y) => x.g - y.g);
    const mapped = rows.length;
    // A take exported by this viewer is cut without re-encoding, so its video files start at a keyframe and
    // can hold a few frames before the take proper. frame_map.csv lists the frames that belong to the take;
    // the others are never shown.
    const trimmed = !!this.metadata?.movin_alignment;
    if (mapped !== this.frameCount && !(trimmed && mapped > 0)) {
      this.warnings.push(`frame_map.csv covers only ${mapped} of ${this.frameCount} video frames; frame times come from the video sample times.`);
      return;
    }
    this.decodeIndex = Int32Array.from(rows, (x) => x.g);
    this.frameCount = mapped;
    const recv0 = rows[0].r;
    this.hostEpochUs = recv0;
    const seq = Float64Array.from(rows, (x) => x.seq);
    const recv = Float64Array.from(rows, (x) => (x.r - recv0) / 1e6);
    const time = new Float64Array(this.frameCount);
    const WINDOW = 60;
    let a = 0;
    while (a < this.frameCount) {
      let b = a;
      while (b < this.frameCount && recv[b] - recv[a] < WINDOW) b++;
      if (this.frameCount - b < 30) b = this.frameCount; // do not leave a tiny last window
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      const n = b - a;
      for (let i = a; i < b; i++) { const x = seq[i] - seq[a]; sx += x; sy += recv[i]; sxx += x * x; sxy += x * recv[i]; }
      const den = n * sxx - sx * sx;
      const slope = n > 1 && den > 0 ? (n * sxy - sx * sy) / den : this.period;
      const icpt = (sy - slope * sx) / n;
      for (let i = a; i < b; i++) time[i] = icpt + slope * (seq[i] - seq[a]);
      a = b;
    }
    const t0 = time[0];
    for (let i = 0; i < this.frameCount; i++) time[i] -= t0;
    for (let i = 1; i < this.frameCount; i++) if (time[i] <= time[i - 1]) time[i] = time[i - 1] + 1e-6; // window joins stay monotonic
    const first = seq[0], last = seq[this.frameCount - 1];
    if (last > first) this.period = (time[this.frameCount - 1] - time[0]) / (last - first);
    this.time = time;
    this.captureSeq = seq;
    this.hostRecvUs = Float64Array.from(rows, (x) => x.r);
    this.hostEpochUs += t0 * 1e6;
    this.timeBasis = 'frame_map';
    const holes = last - first + 1 - this.frameCount;
    if (holes > 0) this.warnings.push(`${holes} frames are missing from the capture sequence.`);
  }

  private async readJson(name: string): Promise<any> {
    const f = this.files.get(name);
    if (!f) return null;
    try { return JSON.parse(await f.text()); } catch { this.warnings.push(`${name}: not valid JSON.`); return null; }
  }

  /** nearest frame to take time t, or -1 outside the take */
  nearestFrame(t: number): number {
    const n = this.frameCount;
    if (!n || t < this.time[0] - this.period / 2 || t >= this.time[n - 1] + this.period / 2) return -1;
    let i = this.lowerBound(t);
    if (i > 0 && (i >= n || t - this.time[i - 1] < this.time[i] - t - 1e-9)) i--;
    return i;
  }
  /** latest frame at or before t, or -1 outside the take */
  latestFrame(t: number): number {
    const n = this.frameCount;
    if (!n || t < this.time[0] - 1e-6 || t >= this.time[n - 1] + this.period) return -1;
    const i = this.lowerBound(t + 1e-6);
    return Math.max(0, i - 1);
  }
  private lowerBound(t: number): number {
    let lo = 0, hi = this.frameCount;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.time[m] < t) lo = m + 1; else hi = m; }
    return lo;
  }
  gapBefore(frame: number): number {
    return frame > 0 && frame < this.frameCount ? this.time[frame] - this.time[frame - 1] : this.period;
  }
  /** segment file name and in-file sample of a global frame */
  where(frame: number): { file: string; sample: number } | null {
    if (frame < 0 || frame >= this.frameCount) return null;
    frame = this.sampleOf(frame);
    for (let k = this.segments.length - 1; k >= 0; k--)
      if (this.segments[k].first <= frame) return frame - this.segments[k].first < this.segments[k].index.count ? { file: this.segments[k].src.name, sample: frame - this.segments[k].first } : null;
    return null;
  }
  /** decoder sample index (over all segment files) of a take frame */
  sampleOf(frame: number): number { return this.decodeIndex ? this.decodeIndex[frame] : frame; }
  /** metadata.json clock_source: client, ntp, restored or unsynced */
  clockSource(): string | null {
    return this.metadata?.clock_source ?? this.metadata?.clock_anchors?.camera_clock?.source ?? null;
  }
}
