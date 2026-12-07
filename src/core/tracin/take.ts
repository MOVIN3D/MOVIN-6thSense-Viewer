// TRACIN-R take reader (TAKE_FORMAT.md, format_version 1). All values little-endian, no padding.
import { decompress } from 'fzstd';
import { ByteSource, LRU } from '../io';

/**
 * How a points / overlay chunk is decompressed. The default runs in place; the app replaces it with a
 * worker, because a points chunk takes tens of milliseconds and would stall playback once a second.
 */
let inflateChunk: (data: Uint8Array) => Promise<Uint8Array> = async (data) => decompress(data);
export function setChunkInflater(fn: (data: Uint8Array) => Promise<Uint8Array>) { inflateChunk = fn; }

export const PARENTS = [
  -1, 0, 1, 2, 3, 4, 5, 6, 7, 5, 9, 10, 11, 12, 13, 14, 12, 16, 17, 12, 19, 20, 12, 22, 23, 12, 25, 26, 5, 28, 29, 30,
  31, 32, 33, 31, 35, 36, 31, 38, 39, 31, 41, 42, 31, 44, 45, 1, 47, 48, 49, 1, 51, 52, 53,
];
export const BONE_COUNT = 55;
/** bone names, the same as the joint names of the MOVIN character rigs */
export const BONE_NAMES = ['Entity', 'Hips', 'Spine', 'Spine1', 'Spine2', 'Spine3', 'Neck', 'Neck1', 'Head',
  'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand', 'RightHandThumb1', 'RightHandThumb2', 'RightHandThumb3', 'RightHandIndex1', 'RightHandIndex2', 'RightHandIndex3',
  'RightHandMiddle1', 'RightHandMiddle2', 'RightHandMiddle3', 'RightHandRing1', 'RightHandRing2', 'RightHandRing3', 'RightHandPinky1', 'RightHandPinky2', 'RightHandPinky3',
  'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandThumb1', 'LeftHandThumb2', 'LeftHandThumb3', 'LeftHandIndex1', 'LeftHandIndex2', 'LeftHandIndex3',
  'LeftHandMiddle1', 'LeftHandMiddle2', 'LeftHandMiddle3', 'LeftHandRing1', 'LeftHandRing2', 'LeftHandRing3', 'LeftHandPinky1', 'LeftHandPinky2', 'LeftHandPinky3',
  'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase'];
export const BONE = { Hips: 1, Head: 8, RightHand: 12, LeftHand: 31, RightToeBase: 50, LeftToeBase: 54 };
/** Right side bones 9..27 and 47..50, left 28..46 and 51..54. */
export const isRightBone = (b: number) => (b >= 9 && b <= 27) || (b >= 47 && b <= 50);
export const isLeftBone = (b: number) => (b >= 28 && b <= 46) || (b >= 51 && b <= 54);

export const PRESENCE = { Image: 1, Motion: 2, Overlay: 4, Points: 8, MotionEmpty: 16 };
export const FLAGS = { HasMotion: 1, PersonLost: 4, PersonSuspect: 8, HandLeftValid: 16, HandRightValid: 32 };
export const NO_VIDEO = 0xffffffff;
const STREAM = { points: 0, motion: 1, overlay: 2 } as const;
type StreamName = keyof typeof STREAM;

export interface Slots {
  count: number;
  sweepId: Float64Array;
  /** slot time relative to the first non-zero frameTimeNs, in seconds; NaN when frameTimeNs is 0 */
  frameTimeRel: Float64Array;
  frameTimeNs: BigInt64Array;
  rxMs: Uint32Array;
  videoFrame: Uint32Array;
  targetTrackId: Int32Array;
  flags: Uint16Array;
  sub: Uint8Array;
  presence: Uint8Array;
  firstSlotSeq: number;
  partialTailBytes: number;
}

export interface ChunkEntry {
  stream: number;
  recordCount: number;
  firstSweepId: number;
  lastSweepId: number;
  fileOffset: number;
  compressedBytes: number;
  rawBytes: number;
}

export function parseSlots(data: Uint8Array): Slots {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 16 || String.fromCharCode(...data.subarray(0, 4)) !== 'LSLT') throw new Error('slots.idx: bad magic');
  const entry = dv.getUint16(6, true);
  if (entry < 36) throw new Error('slots.idx: entryBytes < 36');
  const count = Math.floor((data.length - 16) / entry);
  const s: Slots = {
    count,
    sweepId: new Float64Array(count),
    frameTimeRel: new Float64Array(count),
    frameTimeNs: new BigInt64Array(count),
    rxMs: new Uint32Array(count),
    videoFrame: new Uint32Array(count),
    targetTrackId: new Int32Array(count),
    flags: new Uint16Array(count),
    sub: new Uint8Array(count),
    presence: new Uint8Array(count),
    firstSlotSeq: 0,
    partialTailBytes: (data.length - 16) % entry,
  };
  let t0 = 0n;
  for (let i = 0; i < count; i++) {
    const o = 16 + i * entry;
    s.sweepId[i] = Number(dv.getBigUint64(o, true)); // below 2^53
    const ft = dv.getBigInt64(o + 8, true); // above 2^53: keep as BigInt
    s.frameTimeNs[i] = ft;
    if (t0 === 0n && ft !== 0n) t0 = ft;
    s.rxMs[i] = dv.getUint32(o + 16, true);
    s.videoFrame[i] = dv.getUint32(o + 20, true);
    s.targetTrackId[i] = dv.getInt32(o + 24, true);
    s.flags[i] = dv.getUint16(o + 32, true);
    s.sub[i] = dv.getUint8(o + 34);
    s.presence[i] = dv.getUint8(o + 35);
  }
  for (let i = 0; i < count; i++) s.frameTimeRel[i] = s.frameTimeNs[i] === 0n ? NaN : Number(s.frameTimeNs[i] - t0) / 1e9;
  if (count > 0) s.firstSlotSeq = s.sweepId[0] * 3 + s.sub[0];
  return s;
}

export function parseChunks(data: Uint8Array): ChunkEntry[] {
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 16 || String.fromCharCode(...data.subarray(0, 4)) !== 'LCHK') throw new Error('chunks.idx: bad magic');
  const entry = dv.getUint16(6, true);
  const out: ChunkEntry[] = [];
  for (let o = 16; o + entry <= data.length; o += entry) {
    out.push({
      stream: dv.getUint8(o),
      recordCount: dv.getUint32(o + 4, true),
      firstSweepId: Number(dv.getBigUint64(o + 8, true)),
      lastSweepId: Number(dv.getBigUint64(o + 16, true)),
      fileOffset: Number(dv.getBigUint64(o + 24, true)),
      compressedBytes: dv.getUint32(o + 32, true),
      rawBytes: dv.getUint32(o + 36, true),
    });
  }
  return out;
}

export interface RawRecord {
  sweepId: number;
  epoch: number;
  sub: number;
  payload: Uint8Array;
}

/** Split a decompressed chunk into records (20 B header + payload). Truncated records are dropped. */
export function splitRecords(buf: Uint8Array): RawRecord[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out: RawRecord[] = [];
  let o = 0;
  while (o + 20 <= buf.length) {
    const n = dv.getUint32(o + 16, true);
    if (o + 20 + n > buf.length) break;
    out.push({
      sweepId: Number(dv.getBigUint64(o, true)),
      epoch: dv.getUint32(o + 8, true),
      sub: dv.getUint8(o + 12),
      payload: buf.subarray(o + 20, o + 20 + n),
    });
    o += 20 + n;
  }
  return out;
}

// ---- motion ----

/** 6D rotation [x.x, y.x, x.y, y.y, x.z, y.z] -> column-major 3x3 (columns x, y, z) written at out[o..o+9). */
export function rot6dToMatrix(r: ArrayLike<number>, ro: number, out: Float64Array, o: number) {
  let xx = r[ro], xy = r[ro + 2], xz = r[ro + 4];
  let n = Math.hypot(xx, xy, xz) || 1;
  xx /= n; xy /= n; xz /= n;
  const ax = r[ro + 1], ay = r[ro + 3], az = r[ro + 5];
  let zx = xy * az - xz * ay, zy = xz * ax - xx * az, zz = xx * ay - xy * ax;
  n = Math.hypot(zx, zy, zz) || 1;
  zx /= n; zy /= n; zz /= n;
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
  out[o] = xx; out[o + 1] = xy; out[o + 2] = xz;
  out[o + 3] = yx; out[o + 4] = yy; out[o + 5] = yz;
  out[o + 6] = zx; out[o + 7] = zy; out[o + 8] = zz;
}

/** Column-major 3x3 at m[o..o+9) -> quaternion (x, y, z, w) at out[q..q+4). */
export function matToQuat(m: ArrayLike<number>, o: number, out: Float32Array, q: number) {
  const m00 = m[o], m10 = m[o + 1], m20 = m[o + 2], m01 = m[o + 3], m11 = m[o + 4], m21 = m[o + 5], m02 = m[o + 6], m12 = m[o + 7], m22 = m[o + 8];
  const tr = m00 + m11 + m22;
  let x, y, z, w;
  if (tr > 0) { const s = 0.5 / Math.sqrt(tr + 1); w = 0.25 / s; x = (m21 - m12) * s; y = (m02 - m20) * s; z = (m10 - m01) * s; }
  else if (m00 > m11 && m00 > m22) { const s = 2 * Math.sqrt(1 + m00 - m11 - m22); w = (m21 - m12) / s; x = 0.25 * s; y = (m01 + m10) / s; z = (m02 + m20) / s; }
  else if (m11 > m22) { const s = 2 * Math.sqrt(1 + m11 - m00 - m22); w = (m02 - m20) / s; x = (m01 + m10) / s; y = 0.25 * s; z = (m12 + m21) / s; }
  else { const s = 2 * Math.sqrt(1 + m22 - m00 - m11); w = (m10 - m01) / s; x = (m02 + m20) / s; y = (m12 + m21) / s; z = 0.25 * s; }
  out[q] = x; out[q + 1] = y; out[q + 2] = z; out[q + 3] = w;
}

export interface Pose {
  /** world positions, 55 x 3 */
  pos: Float32Array;
  /**
   * Rotations as quaternions (x, y, z, w), 55 x 4, for driving a character rig: bone 1 (Hips) is its
   * world rotation R(Entity) R(Hips); bones 2..54 are relative to the parent; bone 0 is unused.
   */
  rot: Float32Array;
  /** skeleton offsets (rest offset from the parent, m), 55 x 3; bones 0 and 1 are zero */
  offsets: Float32Array;
  /** world rotation of the Head bone, column-major 3x3 */
  headRot: Float32Array;
  contactL: number;
  contactR: number;
  flags: number;
}

/** motion payload (FrameInfo 48 B + 989 f32) -> world pose by forward kinematics, or null when there is no pose. */
export function poseFromPayload(p: Uint8Array): Pose | null {
  if (p.length < 48) return null;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  if (dv.getUint16(36, true) !== 989 || p.length < 48 + 989 * 4) return null;
  const f = new Float32Array(989);
  for (let i = 0; i < 989; i++) f[i] = dv.getFloat32(48 + 4 * i, true);
  const R = new Float64Array(BONE_COUNT * 9);
  const T = new Float64Array(BONE_COUNT * 3);
  const local = new Float64Array(9);
  for (let b = 0; b < BONE_COUNT; b++) {
    rot6dToMatrix(f, 165 + 6 * b, local, 0);
    const tx = f[3 * b], ty = f[3 * b + 1], tz = f[3 * b + 2];
    const par = PARENTS[b];
    if (par < 0) {
      R.set(local, b * 9);
      T[b * 3] = tx; T[b * 3 + 1] = ty; T[b * 3 + 2] = tz;
    } else {
      const P = par * 9, O = b * 9;
      for (let c = 0; c < 3; c++)
        for (let r = 0; r < 3; r++)
          R[O + c * 3 + r] = R[P + r] * local[c * 3] + R[P + 3 + r] * local[c * 3 + 1] + R[P + 6 + r] * local[c * 3 + 2];
      for (let r = 0; r < 3; r++) T[b * 3 + r] = R[P + r] * tx + R[P + 3 + r] * ty + R[P + 6 + r] * tz + T[par * 3 + r];
    }
  }
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const rot = new Float32Array(BONE_COUNT * 4), offsets = new Float32Array(BONE_COUNT * 3);
  matToQuat(R, 9, rot, 4); // Hips in the world
  for (let b = 2; b < BONE_COUNT; b++) {
    rot6dToMatrix(f, 165 + 6 * b, local, 0);
    matToQuat(local, 0, rot, b * 4);
    for (let k = 0; k < 3; k++) offsets[b * 3 + k] = f[827 + 3 * (b - 1) + k];
  }
  return {
    pos: Float32Array.from(T),
    rot,
    offsets,
    headRot: Float32Array.from(R.subarray(BONE.Head * 9, BONE.Head * 9 + 9)),
    contactL: clamp01(f[825]),
    contactR: clamp01(f[826]),
    flags: dv.getUint32(28, true),
  };
}

// ---- points / overlay ----

export interface PointCloud {
  count: number;
  /** xyz in metres */
  xyz: Float32Array;
  /** null for format 2 (PackedPoint6), which has no intensity */
  intensity: Uint8Array | null;
  isWorld: boolean;
  personCount: number;
}

/** format 2 = PackedPoint6 (x, y, z i16 mm; new takes), 1 = PackedPoint7 (+ u8 intensity; old takes). Read per record. */
export function parsePoints(p: Uint8Array): PointCloud | null {
  if (p.length < 32) return null;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const count = dv.getUint32(0, true);
  const format = dv.getUint8(4);
  const stride = format === 2 ? 6 : format === 1 ? 7 : 0;
  if (!stride || p.length !== 32 + stride * count) return null; // unknown format or wrong length: skip the record
  const flags = dv.getUint16(6, true);
  const xyz = new Float32Array(count * 3);
  const intensity = stride === 7 ? new Uint8Array(count) : null;
  for (let i = 0; i < count; i++) {
    const o = 32 + stride * i;
    xyz[3 * i] = dv.getInt16(o, true) / 1000;
    xyz[3 * i + 1] = dv.getInt16(o + 2, true) / 1000;
    xyz[3 * i + 2] = dv.getInt16(o + 4, true) / 1000;
    if (intensity) intensity[i] = dv.getUint8(o + 6);
  }
  return { count, xyz, intensity, isWorld: dv.getUint8(5) === 1, personCount: flags & 1 ? dv.getUint32(28, true) : 0 };
}

export interface OverlayPerson {
  trackId: number;
  confidence: number;
  bbox: [number, number, number, number];
  selected: boolean;
  rings: Int16Array[];
}
export interface Overlay {
  coordSpace: number;
  people: OverlayPerson[];
  /** COCO 17 keypoints (x, y, conf) or null */
  keypoints: Float32Array | null;
  hands: { label: number; score: number; cx: number; cy: number; side: number }[];
}

export function parseOverlay(p: Uint8Array): Overlay | null {
  if (p.length < 24) return null;
  const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const n = dv.getUint8(1);
  const flags = dv.getUint32(12, true);
  let o = 24;
  const people: OverlayPerson[] = [];
  for (let k = 0; k < n; k++) {
    if (o + 28 > p.length) return null;
    const nRings = dv.getUint8(o + 25), nPoints = dv.getUint16(o + 26, true);
    const size = 28 + 2 * nRings + 4 * nPoints;
    if (o + size > p.length) return null;
    const rings: Int16Array[] = [];
    let q = o + 28 + 2 * nRings;
    for (let r = 0; r < nRings; r++) {
      const len = dv.getUint16(o + 28 + 2 * r, true);
      const ring = new Int16Array(len * 2);
      for (let i = 0; i < len * 2; i++) ring[i] = dv.getInt16(q + 2 * i, true);
      q += 4 * len;
      rings.push(ring);
    }
    people.push({
      trackId: dv.getInt32(o, true),
      confidence: dv.getFloat32(o + 4, true),
      bbox: [dv.getFloat32(o + 8, true), dv.getFloat32(o + 12, true), dv.getFloat32(o + 16, true), dv.getFloat32(o + 20, true)],
      selected: dv.getUint8(o + 24) === 1,
      rings,
    });
    o += size;
  }
  let keypoints: Float32Array | null = null;
  const hands: Overlay['hands'] = [];
  if (flags & 1 && o + 244 <= p.length) {
    keypoints = new Float32Array(51);
    for (let i = 0; i < 51; i++) keypoints[i] = dv.getFloat32(o + 4 * i, true);
    for (let h = 0; h < 2; h++) {
      const b = o + 204 + 20 * h;
      hands.push({ label: dv.getUint8(b), score: dv.getFloat32(b + 4, true), cx: dv.getFloat32(b + 8, true), cy: dv.getFloat32(b + 12, true), side: dv.getFloat32(b + 16, true) });
    }
  }
  return { coordSpace: dv.getUint8(0), people, keypoints, hands };
}

// ---- projection (world -> distorted pixel, OpenCV rational model) ----

export function mat4Mul(a: number[], b: number[]): number[] {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
}
/** Inverse of a rigid row-major 4x4 transform. */
export function rigidInverse(m: number[]): number[] {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 4 + c] = m[c * 4 + r];
  for (let r = 0; r < 3; r++) o[r * 4 + 3] = -(o[r * 4] * m[3] + o[r * 4 + 1] * m[7] + o[r * 4 + 2] * m[11]);
  o[15] = 1;
  return o;
}

export interface Projector {
  /** returns false when the point is behind the camera */
  project(x: number, y: number, z: number, out: Float32Array | number[], o: number): boolean;
}

/** True when the take's video (and overlay) is stored undistorted: a plain pinhole picture (format_version 2). */
export const videoIsUndistorted = (meta: any): boolean => meta?.video?.pixel_space === 'undistorted' && !!meta?.calibration?.undistorted?.intrinsic;

export function makeProjector(meta: any): Projector | null {
  const floorT: number[] | null = meta?.capture?.floor_T ?? null;
  const cal = meta?.calibration;
  const Tcl: number[] | undefined = cal?.extrinsic?.T_cam_lidar;
  const K = cal?.camera?.intrinsic, D = cal?.camera?.distortion;
  if (!floorT || !Tcl) return null; // never substitute identity for a missing floor_T
  const M = mat4Mul(Tcl, rigidInverse(floorT));
  if (videoIsUndistorted(meta)) {
    // the picture was undistorted before it was encoded: its own pinhole intrinsics, no lens model
    const u = cal.undistorted.intrinsic;
    return {
      project(x, y, z, out, o) {
        const X = M[0] * x + M[1] * y + M[2] * z + M[3];
        const Y = M[4] * x + M[5] * y + M[6] * z + M[7];
        const Z = M[8] * x + M[9] * y + M[10] * z + M[11];
        if (Z <= 1e-6) return false;
        out[o] = (u.fx * X) / Z + u.cx;
        out[o + 1] = (u.fy * Y) / Z + u.cy;
        return true;
      },
    };
  }
  if (!K || !D) return null;
  const { fx, fy, cx, cy } = K;
  const { k1 = 0, k2 = 0, p1 = 0, p2 = 0, k3 = 0, k4 = 0, k5 = 0, k6 = 0 } = D;
  return {
    project(x, y, z, out, o) {
      const X = M[0] * x + M[1] * y + M[2] * z + M[3];
      const Y = M[4] * x + M[5] * y + M[6] * z + M[7];
      const Z = M[8] * x + M[9] * y + M[10] * z + M[11];
      if (Z <= 1e-6) return false;
      const a = X / Z, b = Y / Z, r2 = a * a + b * b;
      const radial = (1 + r2 * (k1 + r2 * (k2 + r2 * k3))) / (1 + r2 * (k4 + r2 * (k5 + r2 * k6)));
      out[o] = fx * (a * radial + 2 * p1 * a * b + p2 * (r2 + 2 * a * a)) + cx;
      out[o + 1] = fy * (b * radial + p1 * (r2 + 2 * b * b) + 2 * p2 * a * b) + cy;
      return true;
    },
  };
}

// ---- take ----

export interface TracinFiles {
  takeJson?: ByteSource;
  takeStartJson?: ByteSource;
  slots: ByteSource;
  chunks: ByteSource;
  motion?: ByteSource;
  /** the same motion worked over offline (`motion_offline.bin.zst`), when the take folder has one */
  motionOffline?: ByteSource;
  points?: ByteSource;
  overlay?: ByteSource;
}

/** File name of the offline motion inside a take folder. */
export const OFFLINE_MOTION = 'motion_offline.bin.zst';
/** `schema` of the mark an offline motion file carries after its last record (see offlineMark). */
export const OFFLINE_SCHEMA = 'movin.motion_offline/1';

/** One motion of a take, per slot: what the views draw. */
export interface MotionView {
  /** world joint positions (55 x 3), NaN when there is no pose */
  joints: Float32Array;
  /** rotations of Pose.rot (55 x 4) */
  rot: Float32Array;
  /** world rotation of the Head bone, column-major 3x3 */
  headRot: Float32Array;
  boneOffsets: Float32Array | null;
}
export const viewHasPose = (m: MotionView, slot: number) => slot >= 0 && slot * 165 < m.joints.length && !Number.isNaN(m.joints[slot * 165]);

/**
 * The mark of an offline motion file: a zstd skippable frame (magic 0x184D2A50, u32 length, then UTF-8 JSON)
 * that follows the last record frame. zstd decoders skip it and chunks.idx does not point at it, so the file
 * reads like any motion file. The JSON has `schema` = OFFLINE_SCHEMA and says what made the file.
 */
export function offlineMark(json: Record<string, unknown>): Uint8Array {
  const body = new TextEncoder().encode(JSON.stringify({ schema: OFFLINE_SCHEMA, ...json }));
  const out = new Uint8Array(8 + body.length), dv = new DataView(out.buffer);
  dv.setUint32(0, 0x184d2a50, true); dv.setUint32(4, body.length, true);
  out.set(body, 8);
  return out;
}
/** The JSON of a mark at the start of `tail` (the bytes after the last record frame), or null. */
export function parseOfflineMark(tail: Uint8Array): Record<string, unknown> | null {
  if (tail.length < 8) return null;
  const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  if ((dv.getUint32(0, true) & 0xfffffff0) >>> 0 !== 0x184d2a50) return null;
  const n = dv.getUint32(4, true);
  if (8 + n > tail.length) return null;
  try { const j = JSON.parse(new TextDecoder().decode(tail.subarray(8, 8 + n))); return j && j.schema === OFFLINE_SCHEMA ? j : null; } catch { return null; }
}

export class TracinTake {
  meta: any = null;
  complete = true;
  slots!: Slots;
  chunks: ChunkEntry[] = [];
  /** world joint positions per slot (55 x 3), NaN when there is no pose */
  joints!: Float32Array;
  contacts!: Float32Array;
  headRot!: Float32Array;
  /** per slot the rotations of Pose.rot (55 x 4), NaN when there is no pose */
  rot!: Float32Array;
  /**
   * When set, the views show these instead of what the take holds (same layout as `rot` and `joints`). Used to
   * look at a polished motion; the take's own data, and what an export copies, are not touched.
   */
  shown: { rot: Float32Array; joints: Float32Array } | null = null;
  /** skeleton offsets of the take (55 x 3): those of the last pose, as the BVH export does; null without poses */
  boneOffsets: Float32Array | null = null;
  /** the offline motion of the take, when its folder has one that fits this take */
  offline: MotionView | null = null;
  /** what the offline motion file says about itself (its mark); null when it carries none */
  offlineInfo: Record<string, unknown> | null = null;
  warnings: string[] = [];
  /** dz added to world z so that an old-origin take uses the new origin (0 for new takes) */
  originShiftZ = 0;
  projector: Projector | null = null;
  private chunkCache = new LRU<string, RawRecord[]>(24);
  private chunkPending = new Map<string, Promise<RawRecord[]>>();

  constructor(private files: TracinFiles, public name: string) {}

  get slotCount() { return this.slots.count; }
  get duration() { return this.slots.count / 60; }

  async open(onProgress?: (f: number) => void) {
    const dec = new TextDecoder();
    const readAll = async (s: ByteSource) => s.read(0, s.size);
    if (this.files.takeJson) this.meta = JSON.parse(dec.decode(await readAll(this.files.takeJson)));
    else if (this.files.takeStartJson) {
      this.meta = JSON.parse(dec.decode(await readAll(this.files.takeStartJson)));
      this.complete = false;
      this.warnings.push('take.json is missing (unfinished take); reading from take.start.json and the intact part of the index files.');
    } else {
      this.complete = false;
      this.warnings.push('take.json and take.start.json are both missing; calibration and floor_T are unknown.');
    }
    if (this.meta?.format_version > 2) this.warnings.push(`format_version ${this.meta.format_version} > 2: unknown fields are ignored.`);
    this.slots = parseSlots(await readAll(this.files.slots));
    if (this.slots.partialTailBytes) this.warnings.push(`Dropped a ${this.slots.partialTailBytes} B partial tail of slots.idx.`);
    this.chunks = parseChunks(await readAll(this.files.chunks));

    const floorT: number[] | null = this.meta?.capture?.floor_T ?? null;
    if (floorT) {
      // Old takes have the origin under the sensor (T[11] ~ 0); new ones 3.5 m in front (T[11] ~ 3.5).
      if (Math.abs(floorT[11]) < 1.0) this.originShiftZ = 3.5 - floorT[11];
    } else this.warnings.push('capture.floor_T is missing; projection onto the video and the sensor marker are off.');
    if (this.meta?.capture?.floor_aligned === false) this.warnings.push('floor_aligned is false; y = 0 may not be the real floor.');
    this.projector = makeProjector(this.meta); // projection uses the take's own (unshifted) coordinates

    const n = this.slots.count;
    this.joints = new Float32Array(n * BONE_COUNT * 3).fill(NaN);
    this.contacts = new Float32Array(n * 2).fill(NaN);
    this.headRot = new Float32Array(n * 9).fill(NaN);
    this.rot = new Float32Array(n * BONE_COUNT * 4).fill(NaN);
    let lastPose = -1;
    const motionChunks = this.chunks.filter((c) => c.stream === STREAM.motion);
    let done = 0;
    for (const c of motionChunks) {
      for (const rec of await this.loadChunk('motion', c)) {
        const i = rec.sweepId * 3 + rec.sub - this.slots.firstSlotSeq;
        if (i < 0 || i >= n || !Number.isNaN(this.joints[i * 165])) continue; // duplicate key: keep the first
        const pose = poseFromPayload(rec.payload);
        if (!pose) continue;
        this.joints.set(pose.pos, i * 165);
        this.headRot.set(pose.headRot, i * 9);
        this.rot.set(pose.rot, i * BONE_COUNT * 4);
        if (i > lastPose && pose.offsets.every((v) => Number.isFinite(v))) { lastPose = i; this.boneOffsets = pose.offsets; }
        this.contacts[i * 2] = pose.contactL;
        this.contacts[i * 2 + 1] = pose.contactR;
      }
      onProgress?.(++done / motionChunks.length);
    }
    if (this.files.motionOffline) await this.openOffline(this.files.motionOffline, motionChunks);
  }

  /**
   * The offline motion is the take's motion file with other values in its records: the same record frames at
   * the same places, so chunks.idx serves both. A file that does not fit is left out, with a warning.
   */
  private async openOffline(src: ByteSource, motionChunks: ChunkEntry[]) {
    const n = this.slots.count, end = motionChunks.reduce((m, c) => Math.max(m, c.fileOffset + c.compressedBytes), 0);
    if (src.size < end) { this.warn(`${OFFLINE_MOTION} is shorter than motion.bin.zst: not the offline motion of this take; left out.`); return; }
    const m: MotionView = { joints: new Float32Array(n * 165).fill(NaN), rot: new Float32Array(n * BONE_COUNT * 4).fill(NaN), headRot: new Float32Array(n * 9).fill(NaN), boneOffsets: null };
    let lastPose = -1, poses = 0;
    for (const c of motionChunks) {
      const recs = await this.offlineRecords(c);
      if (!recs) { this.warn(`${OFFLINE_MOTION} does not have the record frames of motion.bin.zst (chunk @${c.fileOffset}); left out.`); return; }
      for (const rec of recs) {
        const i = rec.sweepId * 3 + rec.sub - this.slots.firstSlotSeq;
        if (i < 0 || i >= n || !Number.isNaN(m.joints[i * 165])) continue;
        const pose = poseFromPayload(rec.payload);
        if (!pose) continue;
        m.joints.set(pose.pos, i * 165); m.headRot.set(pose.headRot, i * 9); m.rot.set(pose.rot, i * BONE_COUNT * 4);
        if (i > lastPose && pose.offsets.every((v) => Number.isFinite(v))) { lastPose = i; m.boneOffsets = pose.offsets; }
        poses++;
      }
    }
    if (!poses) { this.warn(`${OFFLINE_MOTION} holds no pose; left out.`); return; }
    this.offline = m;
    this.offlineInfo = src.size > end ? parseOfflineMark(await src.read(end, Math.min(src.size - end, 1 << 16))) : null;
    if (!this.offlineInfo) this.warn(`${OFFLINE_MOTION} carries no offline mark (${OFFLINE_SCHEMA}); shown as the offline motion all the same.`);
  }
  /** The records of the offline motion for one motion entry of chunks.idx; null when the file has no such frame. */
  async offlineRecords(c: ChunkEntry): Promise<RawRecord[] | null> {
    const src = this.files.motionOffline;
    if (!src || c.fileOffset + c.compressedBytes > src.size) return null;
    try {
      const raw = await inflateChunk(await src.read(c.fileOffset, c.compressedBytes));
      return raw.length === c.rawBytes ? splitRecords(raw) : null;
    } catch { return null; }
  }
  get hasMotionFile() { return !!this.files.motion; }
  /** true when the folder has an offline motion file, whether or not it fits the take */
  get hasOfflineFile() { return !!this.files.motionOffline; }
  /** The take's own motion as the views draw it (with the polished fingers, when those are shown). */
  get online(): MotionView { return { joints: this.shown?.joints ?? this.joints, rot: this.shown?.rot ?? this.rot, headRot: this.headRot, boneOffsets: this.boneOffsets }; }

  /** All records of one chunks.idx entry (used by the export). */
  chunkRecords(c: ChunkEntry): Promise<RawRecord[]> {
    const name = (Object.keys(STREAM) as StreamName[]).find((k) => STREAM[k] === c.stream);
    return name ? this.loadChunk(name, c) : Promise.resolve([]);
  }
  private loadChunk(stream: StreamName, c: ChunkEntry): Promise<RawRecord[]> {
    const key = `${stream}:${c.fileOffset}`;
    const hit = this.chunkCache.get(key);
    if (hit) return Promise.resolve(hit);
    let p = this.chunkPending.get(key); // one load per chunk, however many frames ask for it meanwhile
    if (!p) { p = this.readChunk(stream, c, key).finally(() => this.chunkPending.delete(key)); this.chunkPending.set(key, p); }
    return p;
  }
  private async readChunk(stream: StreamName, c: ChunkEntry, key: string): Promise<RawRecord[]> {
    const src = this.files[stream];
    let recs: RawRecord[] = [];
    if (src && c.fileOffset + c.compressedBytes <= src.size) {
      try {
        const raw = await inflateChunk(await src.read(c.fileOffset, c.compressedBytes));
        if (raw.length === c.rawBytes) recs = splitRecords(raw);
        else this.warn(`${stream} chunk @${c.fileOffset}: decompressed length differs from rawBytes.`);
      } catch (e) {
        this.warn(`${stream} chunk @${c.fileOffset}: zstd error (${(e as Error).message}).`);
      }
    }
    this.chunkCache.set(key, recs);
    return recs;
  }
  private warn(m: string) { if (this.warnings.length < 50 && !this.warnings.includes(m)) this.warnings.push(m); }

  private async sweepRecord(stream: 'points' | 'overlay', slot: number): Promise<Uint8Array | null> {
    if (slot < 0 || slot >= this.slots.count) return null;
    const sweep = this.slots.sweepId[slot];
    const id = STREAM[stream];
    for (const c of this.chunks) {
      if (c.stream !== id || sweep < c.firstSweepId || sweep > c.lastSweepId) continue;
      const rec = (await this.loadChunk(stream, c)).find((r) => r.sweepId === sweep);
      if (rec) {
        // playback runs forward: have the following chunk ready before it is needed
        const next = this.chunks.find((n) => n.stream === id && n.firstSweepId === c.lastSweepId + 1);
        if (next) void this.loadChunk(stream, next);
        return rec.payload;
      }
    }
    // A take can begin in the middle of a sweep: its first one or two slots then belong to a sweep whose
    // 20 Hz record was captured before recording started. Show the first record there instead of nothing.
    const first = this.chunks.filter((c) => c.stream === id).sort((a, b) => a.firstSweepId - b.firstSweepId)[0];
    if (first && sweep < first.firstSweepId && first.firstSweepId - sweep <= 1) return (await this.loadChunk(stream, first))[0]?.payload ?? null;
    return null;
  }
  /** 20 Hz data belongs to the sweep: sub 1 and 2 slots use the same sweep's record. */
  async pointsAt(slot: number): Promise<PointCloud | null> {
    const p = await this.sweepRecord('points', slot);
    const pc = p ? parsePoints(p) : null;
    return pc && pc.isWorld ? pc : null; // frame 0 is not floor-aligned: do not treat it as world
  }
  async overlayAt(slot: number): Promise<Overlay | null> {
    const p = await this.sweepRecord('overlay', slot);
    const ov = p ? parseOverlay(p) : null;
    // the overlay is drawn on the video: it must be in the pixel space the video is stored in (0 = as captured, 1 = undistorted)
    return ov && ov.coordSpace === (videoIsUndistorted(this.meta) ? 1 : 0) ? ov : null;
  }

  hasPose(slot: number) { return slot >= 0 && slot < this.slots.count && !Number.isNaN(this.joints[slot * 165]); }
  rotAt(slot: number): Float32Array { return (this.shown?.rot ?? this.rot).subarray(slot * BONE_COUNT * 4, (slot + 1) * BONE_COUNT * 4); }
  jointsAt(slot: number): Float32Array { return (this.shown?.joints ?? this.joints).subarray(slot * 165, slot * 165 + 165); }

  /** video sample index of a slot, or -1 when the slot has no video frame */
  videoSampleOf(slot: number, sampleCount: number): number {
    if (slot < 0 || slot >= this.slots.count) return -1;
    const v = this.slots.videoFrame[slot];
    return v === NO_VIDEO || v >= sampleCount ? -1 : v;
  }

  /** Integrity summary (TAKE_FORMAT 7.5, the parts that need no decompression). */
  check(): string[] {
    const out: string[] = [];
    const s = this.slots;
    for (let i = 0; i < s.count; i++)
      if (s.sweepId[i] * 3 + s.sub[i] !== s.firstSlotSeq + i) { out.push(`slot ${i}: slot_seq does not increase by 1.`); break; }
    const mc = this.meta?.slots?.count;
    if (mc != null && mc !== s.count) out.push(`slots.count ${mc} ≠ ${s.count} index entries.`);
    // A take cut without re-encoding starts its video at a keyframe, so the first referenced sample
    // may be above 0; from there the numbers must still run without holes.
    let expect = -1;
    for (let i = 0; i < s.count; i++) {
      const v = s.videoFrame[i];
      if (v === NO_VIDEO) continue;
      if (expect < 0) expect = this.meta?.movin_alignment ? v : 0;
      if (v !== expect) { out.push(`slot ${i}: videoFrame ${v}, expected ${expect}.`); break; }
      expect++;
    }
    const byStream = new Map<number, number>();
    for (const c of this.chunks) {
      const next = byStream.get(c.stream) ?? 0;
      if (c.fileOffset !== next) { out.push(`chunks.idx stream ${c.stream}: fileOffset is not contiguous.`); break; }
      byStream.set(c.stream, c.fileOffset + c.compressedBytes);
    }
    return out;
  }
}

/** Counts of each presence bit, for the inspector and for tests. */
export function presenceCounts(s: Slots) {
  const c = { image: 0, motion: 0, overlay: 0, points: 0, motionEmpty: 0 };
  for (let i = 0; i < s.count; i++) {
    const p = s.presence[i];
    if (p & 1) c.image++;
    if (p & 2) c.motion++;
    if (p & 4) c.overlay++;
    if (p & 8) c.points++;
    if (p & 16) c.motionEmpty++;
  }
  return c;
}
