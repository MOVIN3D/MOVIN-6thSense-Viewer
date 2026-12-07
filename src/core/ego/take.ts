// 6thSense EGO take reader. When frame_map.csv is unavailable or unrecognized, frame time uses the
// "sample" grade of PLAN 3.6.2: MP4 sample times inside each segment, segments laid end to end.
import { ByteSource, FolderFiles, fileSource } from '../io';
import { Segment } from '../media/decoder';
import { indexMp4 } from '../media/mp4';

export const EGO_FOLDER_RE = /^ego_(\d{8})_(\d{6})_([A-Za-z0-9]{6})(?:_(\d+))?(?:_aligned|_trim)*$/i;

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
  /** 1 for frames whose capture_seq / host_recv_us were estimated (frame_map.csv did not list them); null when none */
  estimated: Uint8Array | null = null;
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
    const metadataDeviceId: unknown = this.metadata?.device_id;
    if (typeof metadataDeviceId === 'string') this.deviceId = metadataDeviceId.trim().toUpperCase() || this.deviceId;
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
   *
   * A frame_map.csv that lists only some of the video frames (seen: the rows of the last segment missing)
   * is still used: the listed frames keep their own values, and the others get a capture_seq that continues
   * from their neighbours (no dropped frames assumed there) and a time from the line fitted to the listed
   * ones, so the take keeps the camera's real frame rate. Those frames are marked in `estimated`.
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
    const listed = new Map<number, { seq: number; r: number }>();
    for (let i = 1; i < lines.length; i++) {
      const p = lines[i].split(',');
      const first = segFirst.get(Number(p[ci.seg]));
      if (first === undefined) continue;
      const g = first + Number(p[ci.fis]);
      if (!(g >= 0 && g < this.frameCount) || listed.has(g)) continue;
      listed.set(g, { seq: Number(p[ci.seq]), r: Number(p[ci.recv]) }); // host_recv_us: epoch microseconds, below 2^53
    }
    if (!listed.size) {
      this.warnings.push('frame_map.csv lists none of the video frames; frame times come from the video sample times.');
      return;
    }
    // A take exported by this viewer is cut without re-encoding, so its video files start at a keyframe and
    // can hold a few frames before the take proper. There frame_map.csv lists exactly the take's frames.
    const trimmed = !!this.metadata?.movin_alignment;
    let gs: number[];
    if (trimmed) gs = [...listed.keys()].sort((x, y) => x - y);
    else {
      gs = Array.from({ length: this.frameCount }, (_, g) => g);
      const missing = this.frameCount - listed.size;
      if (missing > 0) this.warnings.push(`frame_map.csv lists ${listed.size} of ${this.frameCount} video frames; capture_seq and times of the other ${missing} are estimated from the listed ones.`);
    }
    const n = gs.length;
    const seq = new Float64Array(n), recvUs = new Float64Array(n), est = new Uint8Array(n);
    // capture_seq: listed, or continued from the nearest listed frame before (else after) by the frame count
    let lastK = -1;
    for (let k = 0; k < n; k++) {
      const row = listed.get(gs[k]);
      if (row) { seq[k] = row.seq; recvUs[k] = row.r; lastK = k; }
      else { est[k] = 1; seq[k] = lastK >= 0 ? seq[lastK] + (gs[k] - gs[lastK]) : NaN; }
    }
    for (let k = n - 1, next = -1; k >= 0; k--) {
      if (!est[k]) { next = k; continue; }
      if (Number.isNaN(seq[k])) seq[k] = seq[next] - (gs[next] - gs[k]);
    }
    for (let k = 1; k < n; k++) if (seq[k] <= seq[k - 1]) seq[k] = seq[k - 1] + 1; // a guess must not run into a listed number

    // time: straight lines fitted to the listed frames, 60 s windows; estimated frames use the window around them
    const known = Array.from({ length: n }, (_, k) => k).filter((k) => !est[k]);
    const recv0 = recvUs[known[0]];
    const WINDOW = 60;
    const fits: { from: number; to: number; s0: number; slope: number; icpt: number }[] = [];
    let a = 0;
    while (a < known.length) {
      let b = a;
      const ra = (recvUs[known[a]] - recv0) / 1e6;
      while (b < known.length && (recvUs[known[b]] - recv0) / 1e6 - ra < WINDOW) b++;
      if (known.length - b < 30) b = known.length; // do not leave a tiny last window
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      const m = b - a, s0 = seq[known[a]];
      for (let i = a; i < b; i++) { const x = seq[known[i]] - s0, y = (recvUs[known[i]] - recv0) / 1e6; sx += x; sy += y; sxx += x * x; sxy += x * y; }
      const den = m * sxx - sx * sx;
      const slope = m > 1 && den > 0 ? (m * sxy - sx * sy) / den : this.period;
      fits.push({ from: seq[known[a]], to: seq[known[b - 1]], s0, slope, icpt: (sy - slope * sx) / m });
      a = b;
    }
    const lineAt = (q: number) => { let w = fits[0]; for (const f of fits) if (q >= f.from) w = f; return w.icpt + w.slope * (q - w.s0); };
    const time = new Float64Array(n);
    for (let k = 0; k < n; k++) time[k] = lineAt(seq[k]);
    const t0 = time[0];
    for (let k = 0; k < n; k++) time[k] -= t0;
    for (let k = 1; k < n; k++) if (time[k] <= time[k - 1]) time[k] = time[k - 1] + 1e-6; // window joins stay monotonic
    for (let k = 0; k < n; k++) if (est[k]) recvUs[k] = Math.round(recv0 + (time[k] + t0) * 1e6);

    this.decodeIndex = trimmed ? Int32Array.from(gs) : null;
    this.frameCount = n;
    const first = seq[0], last = seq[n - 1];
    if (last > first) this.period = (time[n - 1] - time[0]) / (last - first);
    this.time = time;
    this.captureSeq = seq;
    this.hostRecvUs = recvUs;
    this.estimated = est.some((v) => v) ? est : null;
    this.hostEpochUs = recv0 + t0 * 1e6;
    this.timeBasis = 'frame_map';
    // a pair exported from a take with an incomplete frame_map.csv says which rows were estimated then
    const marked: [number, number][] = this.metadata?.movin_alignment?.egoFrameMapEstimated ?? [];
    const nMarked = marked.reduce((sum, [x, y]) => sum + (y - x + 1), 0);
    if (nMarked > 0) this.warnings.push(`${nMarked} rows of frame_map.csv were estimated when this pair was exported (the camera's frame_map.csv was incomplete).`);
    const holes = last - first + 1 - n;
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
