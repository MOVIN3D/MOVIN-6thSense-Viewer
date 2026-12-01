// Export of an aligned pair: both takes cut to their common part and written again in their own formats,
// so the result opens in this viewer like any other take. Video is copied without re-encoding; because a
// cut can only start at a keyframe, a video file may begin a few frames before the take proper. The index
// files (slots.idx for TRACIN, frame_map.csv for EGO) say which frames belong to the take.
import { EgoTake } from '../ego/take';
import { ByteSource } from '../io';
import { VideoIndex, keyframeBefore } from '../media/mp4';
import { ChunkEntry, NO_VIDEO, RawRecord, TracinTake } from '../tracin/take';
import { DirSink, copyMp4Range, zstdRawFrame } from './write';

export interface PairRange {
  /** inclusive TRACIN slot range */
  slot: [number, number];
  /** inclusive EGO frame range */
  ego: [number, number];
  /** t_T = scale * t_E + offsetSec, in the takes being exported */
  scale: number;
  offsetSec: number;
}

/** What both exported takes carry so that the viewer can re-pair them without asking. */
export interface AlignmentTag {
  schema: 'movin.alignment/1';
  pair: string;
  partner: string;
  /** offset between the two exported takes, t_T = t_E + offsetSec; a fraction of a frame */
  offsetSec: number;
  source: { tracin: string; ego: string; tracinSlots: [number, number]; egoFrames: [number, number] };
  exportedAt: string;
}

const text = (s: string) => new TextEncoder().encode(s);
async function writeFile(dir: DirSink, name: string, data: Uint8Array) { const f = await dir.file(name); await f.write(data); await f.close(); }

export async function exportTracin(take: TracinTake, video: { src: ByteSource; index: VideoIndex } | null, range: [number, number], tag: AlignmentTag | null, out: DirSink, onProgress?: (f: number) => void) {
  const [s0, s1] = range, S = take.slots, n = s1 - s0 + 1;
  const sweep0 = S.sweepId[s0], sweep1 = S.sweepId[s1];

  // video: copy from the keyframe at or before the first kept sample up to the last kept one
  let base = 0, frames = 0, firstSample = -1, lastSample = -1;
  for (let i = s0; i <= s1; i++) { const v = S.videoFrame[i]; if (v !== NO_VIDEO && video && v < video.index.count) { if (firstSample < 0) firstSample = v; lastSample = v; frames++; } }
  if (video && firstSample >= 0) {
    base = keyframeBefore(video.index, firstSample);
    await copyMp4Range(video.src, video.index, base, lastSample, await out.file('video.mp4'));
  }
  onProgress?.(0.5);

  // slots.idx: the kept entries, video sample numbers shifted to the new file
  const slots = new Uint8Array(16 + 36 * n);
  slots.set([0x4c, 0x53, 0x4c, 0x54, 1, 0, 36, 0]);
  const dv = new DataView(slots.buffer);
  let motionFrames = 0, imageFrames = 0;
  for (let k = 0; k < n; k++) {
    const i = s0 + k, o = 16 + 36 * k;
    const v = S.videoFrame[i], has = v !== NO_VIDEO && !!video && v < video.index.count;
    dv.setBigUint64(o, BigInt(S.sweepId[i]), true);
    dv.setBigInt64(o + 8, S.frameTimeNs[i], true);
    dv.setUint32(o + 16, S.rxMs[i], true);
    dv.setUint32(o + 20, has ? v - base : NO_VIDEO, true);
    dv.setInt32(o + 24, S.targetTrackId[i], true);
    dv.setUint32(o + 28, take.meta?.capture?.epoch ?? 0, true);
    dv.setUint16(o + 32, S.flags[i], true);
    dv.setUint8(o + 34, S.sub[i]);
    dv.setUint8(o + 35, has ? S.presence[i] : S.presence[i] & ~1);
    if (has) imageFrames++;
    if (take.hasPose(i)) motionFrames++;
  }
  await writeFile(out, 'slots.idx', slots);

  // record files: keep the records of the kept slots (motion) and of the sweeps they belong to (points, overlay)
  const names = ['points.bin.zst', 'motion.bin.zst', 'overlay.bin.zst'];
  const sinks = await Promise.all(names.map((nm) => out.file(nm)));
  const offsets = [0, 0, 0], counts = [0, 0, 0];
  const entries: ChunkEntry[] = [];
  const first = S.firstSlotSeq;
  const keep = (r: RawRecord, stream: number) => {
    if (stream === 1) { const i = r.sweepId * 3 + r.sub - first; return i >= s0 && i <= s1; }
    return r.sweepId >= sweep0 && r.sweepId <= sweep1;
  };
  let done = 0;
  for (const c of take.chunks) {
    done++;
    if (c.stream > 2 || c.lastSweepId < sweep0 || c.firstSweepId > sweep1) continue;
    const recs = (await take.chunkRecords(c)).filter((r) => keep(r, c.stream));
    if (!recs.length) continue;
    const raw = new Uint8Array(recs.reduce((s, r) => s + 20 + r.payload.length, 0));
    const rv = new DataView(raw.buffer);
    let o = 0, maxSweep = 0;
    for (const r of recs) {
      rv.setBigUint64(o, BigInt(r.sweepId), true); rv.setUint32(o + 8, r.epoch, true); rv.setUint8(o + 12, r.sub); rv.setUint32(o + 16, r.payload.length, true);
      raw.set(r.payload, o + 20);
      o += 20 + r.payload.length;
      maxSweep = Math.max(maxSweep, r.sweepId);
    }
    const frame = zstdRawFrame(raw);
    await sinks[c.stream].write(frame);
    entries.push({ stream: c.stream, recordCount: recs.length, firstSweepId: recs[0].sweepId, lastSweepId: maxSweep, fileOffset: offsets[c.stream], compressedBytes: frame.length, rawBytes: raw.length });
    offsets[c.stream] += frame.length;
    counts[c.stream] += recs.length;
    onProgress?.(0.5 + 0.5 * (done / take.chunks.length));
  }
  await Promise.all(sinks.map((s) => s.close()));
  const chunks = new Uint8Array(16 + 40 * entries.length);
  chunks.set([0x4c, 0x43, 0x48, 0x4b, 1, 0, 40, 0]);
  const cv = new DataView(chunks.buffer);
  entries.forEach((e, k) => {
    const o = 16 + 40 * k;
    cv.setUint8(o, e.stream); cv.setUint32(o + 4, e.recordCount, true);
    cv.setBigUint64(o + 8, BigInt(e.firstSweepId), true); cv.setBigUint64(o + 16, BigInt(e.lastSweepId), true); cv.setBigUint64(o + 24, BigInt(e.fileOffset), true);
    cv.setUint32(o + 32, e.compressedBytes, true); cv.setUint32(o + 36, e.rawBytes, true);
  });
  await writeFile(out, 'chunks.idx', chunks);

  // take.json: same document, with the counts of the cut take and the alignment tag
  const meta = JSON.parse(JSON.stringify(take.meta ?? { format_version: 1 }));
  meta.duration_ms = Math.round((n * 1000) / 60);
  meta.slots = { ...(meta.slots ?? {}), count: n, first_slot_seq: first + s0, last_slot_seq: first + s1, first_sweep_id: sweep0, last_sweep_id: sweep1, motion_frames: motionFrames, image_frames: imageFrames };
  if (meta.video && video && firstSample >= 0) {
    meta.video = { ...meta.video, frames: lastSample - base + 1 };
    // first_capture_time_ns stays a decimal string: it is above 2^53
    const t0 = S.frameTimeNs[s0];
    if (t0 !== 0n && base === firstSample) meta.video.first_capture_time_ns = t0.toString();
  } else if (!video || firstSample < 0) meta.video = null;
  meta.gaps = []; meta.missing = undefined;
  if (meta.files) meta.files = undefined;
  if (tag) meta.movin_alignment = tag; else delete meta.movin_alignment; // a single-take trim is no longer half of a pair
  await writeFile(out, 'take.json', text(JSON.stringify(meta, null, 2)));
}

export async function exportEgo(take: EgoTake, files: Map<string, File>, range: [number, number], tag: AlignmentTag | null, out: DirSink, onProgress?: (f: number) => void) {
  const [f0, f1] = range;
  const segs = take.segments;
  const loc = (g: number) => { let k = segs.length - 1; while (k > 0 && segs[k].first > g) k--; return { k, local: g - segs[k].first }; };
  const g0 = take.sampleOf(f0), g1 = take.sampleOf(f1);
  const a = loc(g0), b = loc(g1);
  // per output segment: which source segment, the first and last copied sample
  const plan: { src: number; from: number; to: number }[] = [];
  for (let k = a.k; k <= b.k; k++) {
    const from = k === a.k ? keyframeBefore(segs[k].index, a.local) : 0;
    const to = k === b.k ? b.local : segs[k].index.count - 1;
    plan.push({ src: k, from, to });
  }
  const outNames: string[] = [];
  for (let p = 0; p < plan.length; p++) {
    const { src, from, to } = plan[p];
    const name = `video_live_${String(p).padStart(4, '0')}.mp4`;
    outNames.push(name);
    await copyMp4Range(segs[src].src, segs[src].index, from, to, await out.file(name));
    onProgress?.((p + 1) / plan.length);
  }
  // frame_map.csv: one row per frame of the take; frames a file holds before the take are simply not listed
  const rows = ['segment,frame_in_segment,capture_seq,host_recv_us'];
  for (let f = f0; f <= f1; f++) {
    const { k, local } = loc(take.sampleOf(f));
    const p = k - a.k;
    const seq = take.captureSeq ? take.captureSeq[f] : f - f0 + 1;
    const recv = take.hostRecvUs ? take.hostRecvUs[f] : Math.round(take.time[f] * 1e6);
    rows.push(`${p},${local - plan[p].from},${seq},${Math.round(recv)}`);
  }
  await writeFile(out, 'frame_map.csv', text(rows.join('\n') + '\n'));

  const n = f1 - f0 + 1;
  const meta = JSON.parse(JSON.stringify(take.metadata ?? {}));
  meta.frame_count = n; meta.received_frames = n; meta.written_frames = n;
  meta.duration_s = +(take.time[f1] - take.time[f0] + take.period).toFixed(3);
  meta.capture_span_s = +(take.time[f1] - take.time[f0]).toFixed(3);
  if (meta.live_encode) meta.live_encode = { ...meta.live_encode, segments: outNames.map((file, p) => ({ file, frames: plan[p].to - plan[p].from + 1 })), segment_count: outNames.length, frame_map_rows: n };
  if (tag) meta.movin_alignment = tag; else delete meta.movin_alignment; // a single-take trim is no longer half of a pair
  await writeFile(out, 'metadata.json', text(JSON.stringify(meta, null, 2)));
  if (take.encodeGaps) {
    const g = JSON.parse(JSON.stringify(take.encodeGaps));
    g.frames_offered = n; g.frames_encoded = n; g.frame_map_rows = n;
    g.segments = outNames.map((file, p) => ({ file, frames: plan[p].to - plan[p].from + 1 }));
    await writeFile(out, 'encode_gaps.json', text(JSON.stringify(g, null, 2)));
  }
  // everything else that is small and describes the device, not the frames, is copied as it is
  for (const name of ['calibration.json', 'diagnostics.json', 'take_context.json', 'card_verify.json']) {
    const f = files.get(name);
    if (f) await writeFile(out, name, new Uint8Array(await f.arrayBuffer()));
  }
}
