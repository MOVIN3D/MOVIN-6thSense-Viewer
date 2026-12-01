#!/usr/bin/env python3
"""Check an exported TRACIN + EGO pair against docs/ALIGNED_EXPORT_SPEC.md.

    python tools/check_export.py <folder holding the two *_aligned folders>
    python tools/check_export.py <tracin folder> <ego folder>

Written from the spec alone (it shares no code with the viewer), so it also checks the viewer.
Needs Python 3.9+ and `zstandard` (pip install zstandard). Exit code 0 when nothing failed.
"""
import csv
import json
import math
import os
import struct
import sys

import zstandard

FAIL, WARN, OK = [], [], []


def fail(msg): FAIL.append(msg)
def warn(msg): WARN.append(msg)
def ok(msg): OK.append(msg)


def check(cond, good, bad):
    (ok if cond else fail)(good if cond else bad)
    return cond


# ---------------------------------------------------------------- MP4 (just enough to count samples)

def boxes(buf, start, end):
    o = start
    while o + 8 <= end:
        size, typ = struct.unpack_from('>I4s', buf, o)
        head = 8
        if size == 1:
            size = struct.unpack_from('>Q', buf, o + 8)[0]
            head = 16
        elif size == 0:
            size = end - o
        if size < head or o + size > end:
            break
        yield typ.decode('latin1'), o + head, o + size
        o += size


def find(buf, start, end, path):
    for typ, a, b in boxes(buf, start, end):
        if typ == path[0]:
            return (a, b) if len(path) == 1 else find(buf, a, b, path[1:])
    return None


def mp4_info(path):
    """codec fourcc, width, height, sample count, keyframe sample numbers (0-based) or None."""
    with open(path, 'rb') as f:
        data = f.read()
    moov = find(data, 0, len(data), ['moov'])
    if not moov:
        raise ValueError('no moov box')
    stbl = find(data, moov[0], moov[1], ['trak', 'mdia', 'minf', 'stbl'])
    stsd = find(data, stbl[0], stbl[1], ['stsd'])
    entry = stsd[0] + 8  # version/flags + entry count
    fourcc = data[entry + 4:entry + 8].decode('latin1')
    width, height = struct.unpack_from('>HH', data, entry + 8 + 6 + 2 + 16)
    stsz = find(data, stbl[0], stbl[1], ['stsz'])
    count = struct.unpack_from('>I', data, stsz[0] + 8)[0]
    keys = None
    stss = find(data, stbl[0], stbl[1], ['stss'])
    if stss:
        n = struct.unpack_from('>I', data, stss[0] + 4)[0]
        keys = [v - 1 for v in struct.unpack_from('>%dI' % n, data, stss[0] + 8)]
    fragmented = any(t == 'moof' for t, _, _ in boxes(data, 0, len(data)))
    if fragmented:
        for typ, a, b in boxes(data, 0, len(data)):
            if typ != 'moof':
                continue
            for t2, c, d in boxes(data, a, b):
                if t2 == 'traf':
                    for t3, e, g in boxes(data, c, d):
                        if t3 == 'trun':
                            count += struct.unpack_from('>I', data, e + 4)[0]
        keys = None
    return {'codec': fourcc, 'width': width, 'height': height, 'count': count, 'keys': keys, 'fragmented': fragmented}


# ---------------------------------------------------------------- TRACIN

def read_slots(path):
    with open(path, 'rb') as f:
        data = f.read()
    magic, ver, eb = struct.unpack_from('<4sHH', data, 0)
    check(magic == b'LSLT' and ver == 1 and eb == 36, 'slots.idx header', f'slots.idx header {magic} v{ver} entry {eb}')
    n = (len(data) - 16) // eb
    check((len(data) - 16) % eb == 0, 'slots.idx size', 'slots.idx has a partial entry')
    out = []
    for i in range(n):
        sweep, ftime, rx, vf, track, epoch, flags, sub, pres = struct.unpack_from('<QqIIiIHBB', data, 16 + i * eb)
        out.append({'sweep': sweep, 'sub': sub, 'videoFrame': vf, 'presence': pres})
    return out


def read_chunks(path):
    with open(path, 'rb') as f:
        data = f.read()
    magic, ver, eb = struct.unpack_from('<4sHH', data, 0)
    check(magic == b'LCHK' and ver == 1 and eb == 40, 'chunks.idx header', f'chunks.idx header {magic} v{ver} entry {eb}')
    out = []
    for o in range(16, len(data) - eb + 1, eb):
        stream = data[o]
        count, = struct.unpack_from('<I', data, o + 4)
        first, last, off = struct.unpack_from('<QQQ', data, o + 8)
        comp, raw = struct.unpack_from('<II', data, o + 32)
        out.append({'stream': stream, 'count': count, 'first': first, 'last': last, 'offset': off, 'comp': comp, 'raw': raw})
    return out


def inflate(frame, raw_size):
    return zstandard.ZstdDecompressor().decompress(frame, max_output_size=max(raw_size, 1))


def check_tracin(d):
    take = json.load(open(os.path.join(d, 'take.json'), encoding='utf-8'))
    slots = read_slots(os.path.join(d, 'slots.idx'))
    n = len(slots)
    S = take.get('slots', {})
    check(n == S.get('count'), f'slots.idx has {n} entries = take.json slots.count', f'slots.idx has {n} entries, take.json slots.count = {S.get("count")}')
    seqs = [s['sweep'] * 3 + s['sub'] for s in slots]
    check(all(b == a + 1 for a, b in zip(seqs, seqs[1:])), 'slot_seq runs without holes', 'slot_seq is not consecutive')
    check(seqs[0] == S.get('first_slot_seq') and seqs[-1] == S.get('last_slot_seq'), 'first/last slot_seq match take.json',
          f'slot_seq {seqs[0]}..{seqs[-1]} vs take.json {S.get("first_slot_seq")}..{S.get("last_slot_seq")}')
    check(take.get('duration_ms') == round(n * 1000 / 60), 'duration_ms = slots / 60', f'duration_ms {take.get("duration_ms")} vs {round(n * 1000 / 60)}')
    check('missing' not in take and take.get('gaps') == [], 'gaps = [] and no missing', 'take.json still has gaps / missing')

    # records: every chunk decompresses to its rawBytes and holds its records
    chunks = read_chunks(os.path.join(d, 'chunks.idx'))
    names = {0: 'points.bin.zst', 1: 'motion.bin.zst', 2: 'overlay.bin.zst'}
    pose = {}  # slot index -> has 989 floats
    point_formats = set()
    bad = 0
    for c in chunks:
        p = os.path.join(d, names.get(c['stream'], '?'))
        if not os.path.exists(p):
            bad += 1
            continue
        with open(p, 'rb') as f:
            f.seek(c['offset'])
            frame = f.read(c['comp'])
        raw = inflate(frame, c['raw'])
        if len(raw) != c['raw']:
            bad += 1
            continue
        o, recs = 0, []
        while o + 20 <= len(raw):
            sweep, epoch, sub = struct.unpack_from('<QIB', raw, o)
            plen, = struct.unpack_from('<I', raw, o + 16)
            recs.append((sweep, sub, raw[o + 20:o + 20 + plen]))
            o += 20 + plen
        if o != len(raw) or len(recs) != c['count'] or recs[0][0] != c['first'] or max(r[0] for r in recs) != c['last']:
            bad += 1
            continue
        for sweep, sub, pl in recs:
            if c['stream'] == 1:
                i = sweep * 3 + sub - seqs[0]
                if not 0 <= i < n:
                    bad += 1
                    continue
                floats, = struct.unpack_from('<H', pl, 36)
                pose.setdefault(i, floats == 989 and len(pl) == 48 + 989 * 4)
            elif c['stream'] == 0 and len(pl) >= 32:
                count, fmt = struct.unpack_from('<IB', pl, 0)
                stride = {1: 7, 2: 6}.get(fmt)
                point_formats.add(fmt)
                if stride is None or len(pl) != 32 + stride * count:
                    bad += 1
    check(bad == 0, f'{len(chunks)} chunks decompress to rawBytes and hold their records', f'{bad} bad chunks or records')
    check(len(pose) > 0, f'motion records for {len(pose)} of {n} slots ({sum(pose.values())} with a pose)', 'no motion records')
    check(S.get('motion_frames') == sum(pose.values()), 'motion_frames = slots with a pose', f'motion_frames {S.get("motion_frames")} vs {sum(pose.values())}')
    if point_formats:
        ok(f'points format {sorted(point_formats)}')

    # video
    vf = [s['videoFrame'] for s in slots]
    vpath = os.path.join(d, 'video.mp4')
    if os.path.exists(vpath):
        v = mp4_info(vpath)
        check(v['codec'] in ('hvc1', 'hev1') and (v['width'], v['height']) == (1920, 1200), f'video.mp4 {v["codec"]} {v["width"]}x{v["height"]}, {v["count"]} frames',
              f'video.mp4 is {v["codec"]} {v["width"]}x{v["height"]}')
        check(not v['fragmented'], 'video.mp4 is a plain MP4', 'video.mp4 is fragmented (not an export?)')
        used = [x for x in vf if x != 0xFFFFFFFF]
        check(all(x < v['count'] for x in used), 'every slots.idx videoFrame is inside video.mp4', 'a videoFrame points past the end of video.mp4')
        check(v['keys'] is None or v['keys'][:1] == [0], 'video.mp4 starts on a keyframe', 'video.mp4 does not start on a keyframe')
        lead = min(used) if used else 0
        check(lead < 30, f'{lead} frames before the first slot', f'{lead} frames before the first slot (expected < 30)')
        check((take.get('video') or {}).get('frames') == v['count'], 'take.json video.frames = frames in video.mp4', f'take.json video.frames {(take.get("video") or {}).get("frames")} vs {v["count"]}')
    else:
        warn('no video.mp4')
    return take, slots, pose


# ---------------------------------------------------------------- EGO

def check_ego(d):
    meta = json.load(open(os.path.join(d, 'metadata.json'), encoding='utf-8'))
    with open(os.path.join(d, 'frame_map.csv'), newline='') as f:
        rows = list(csv.reader(f))
    check(rows[0] == ['segment', 'frame_in_segment', 'capture_seq', 'host_recv_us'], 'frame_map.csv header', f'frame_map.csv header {rows[0]}')
    fm = [list(map(int, r)) for r in rows[1:] if r]
    check(len(fm) == meta.get('frame_count'), f'frame_map.csv has {len(fm)} rows = metadata frame_count', f'frame_map.csv {len(fm)} rows, frame_count {meta.get("frame_count")}')
    seq = [r[2] for r in fm]
    check(all(b > a for a, b in zip(seq, seq[1:])), 'capture_seq increases', 'capture_seq does not increase')
    holes = seq[-1] - seq[0] + 1 - len(seq)
    (warn if holes else ok)(f'{holes} frames missing from capture_seq' if holes else 'no holes in capture_seq')
    recv = [r[3] for r in fm]
    if recv[0] < 10 ** 15:
        warn('frame_map.csv host_recv_us is not an epoch time: exported by a build that rebuilt an incomplete frame_map (spec 4.3); export again from the original takes')
    else:
        ok('host_recv_us is the camera wall clock')

    calib = json.load(open(os.path.join(d, 'calibration.json'), encoding='utf-8'))
    crop = calib.get('eye_crop_x', {})
    w = calib.get('image_size', [0, 0])[0]
    check(all(b - a == w for a, b in crop.values()), f'eye_crop_x widths = image_size {w}', f'eye_crop_x {crop} vs image_size {w}')
    check(calib.get('cam0', {}).get('position') == 'right' and calib.get('cam1', {}).get('position') == 'left', 'cam0 = right eye, cam1 = left eye', 'eye positions differ from the spec')

    files = sorted(x for x in os.listdir(d) if x.startswith('video_live_') and x.endswith('.mp4'))
    check(files == ['video_live_%04d.mp4' % i for i in range(len(files))], f'{len(files)} video files numbered from 0000', f'video files {files}')
    counts = []
    for i, name in enumerate(files):
        v = mp4_info(os.path.join(d, name))
        counts.append(v['count'])
        check(v['codec'] in ('hvc1', 'hev1') and (v['width'], v['height']) == (4000, 1200) and not v['fragmented'],
              f'{name}: {v["codec"]} {v["width"]}x{v["height"]}, {v["count"]} frames', f'{name}: {v["codec"]} {v["width"]}x{v["height"]} fragmented={v["fragmented"]}')
        check(v['keys'] is None or v['keys'][:1] == [0], f'{name} starts on a keyframe', f'{name} does not start on a keyframe')
    segs = meta.get('live_encode', {}).get('segments', [])
    check([s.get('file') for s in segs] == files and [s.get('frames') for s in segs] == counts, 'metadata live_encode.segments = files and frame counts',
          f'metadata segments {[(s.get("file"), s.get("frames")) for s in segs]} vs {list(zip(files, counts))}')
    check(all(0 <= r[0] < len(files) and 0 <= r[1] < counts[r[0]] for r in fm), 'every frame_map row points at a frame in its file', 'a frame_map row points past its file')
    order = [(r[0], r[1]) for r in fm]
    check(all(b > a for a, b in zip(order, order[1:])), 'frame_map rows are in file order', 'frame_map rows are out of order')
    lead = fm[0][1] if fm else 0
    check(fm[0][0] == 0 and lead < 30, f'{lead} frames before the take in video_live_0000.mp4', f'take starts at segment {fm[0][0]} frame {lead}')
    check(fm[-1][1] == counts[fm[-1][0]] - 1 and fm[-1][0] == len(files) - 1, 'the last file ends on the last take frame', 'frames after the take in the last file')
    rng = meta.get('live_encode', {}).get('range', {}).get('coded') or (segs[0].get('range', {}).get('coded') if segs else None)
    (ok if rng == 'full' else warn)(f'video range: {rng}')
    return meta, fm


# ---------------------------------------------------------------- pair

def check_pair(td, ed):
    print(f'TRACIN {td}\nEGO    {ed}\n')
    take, slots, pose = check_tracin(td)
    meta, fm = check_ego(ed)
    n = len(slots)

    ta, ea = take.get('movin_alignment'), meta.get('movin_alignment')
    if not check(bool(ta) and bool(ea), 'both carry movin_alignment', 'movin_alignment missing'):
        return
    check(ta['schema'] == ea['schema'] == 'movin.alignment/1', 'schema movin.alignment/1', f'schema {ta["schema"]} / {ea["schema"]}')
    check(ta['pair'] == ea['pair'], 'same pair id', f'pair ids differ: {ta["pair"]} / {ea["pair"]}')
    check(ta['partner'] == os.path.basename(ed.rstrip('/\\')) and ea['partner'] == os.path.basename(td.rstrip('/\\')), 'partner names = the two folder names',
          f'partner {ta["partner"]} / {ea["partner"]}')
    for name in (os.path.basename(td.rstrip('/\\')), os.path.basename(ed.rstrip('/\\'))):
        check(not name.endswith('_aligned_aligned'), f'{name}: one _aligned suffix', f'{name}: _aligned twice (made by a build before 2026-12-01 PM)')
    est = ea.get('egoFrameMapEstimated') or []
    if est:
        n_est = sum(b - a + 1 for a, b in est)
        check(all(0 <= a <= b < len(fm) for a, b in est), 'egoFrameMapEstimated ranges are inside frame_map.csv', f'egoFrameMapEstimated {est} outside frame_map.csv')
        warn(f'{n_est} of {len(fm)} frame_map.csv rows are estimates (the camera\'s frame_map.csv did not list them, spec 4.3): rows {est}')
    ts, es = ta['source']['tracinSlots'], ta['source']['egoFrames']
    check(ts[1] - ts[0] + 1 == n, f'source.tracinSlots {ts} = {n} slots', f'source.tracinSlots {ts} vs {n} slots')
    check(es[1] - es[0] + 1 == len(fm), f'source.egoFrames {es} = {len(fm)} frames', f'source.egoFrames {es} vs {len(fm)} frames')

    sp = [os.path.join(x, 'sync.csv') for x in (td, ed)]
    if not check(all(os.path.exists(p) for p in sp), 'sync.csv in both folders', 'sync.csv missing (exported by a build before 2026-12-01 PM: export again)'):
        return
    a, b = (open(p, 'rb').read() for p in sp)
    check(a == b, 'the two sync.csv are identical', 'the two sync.csv differ')
    rows = list(csv.reader(a.decode('ascii').splitlines()))
    head = ['row', 'slot', 'ego_frame', 'segment', 'frame_in_segment', 'capture_seq', 'ego_t_s', 'dt_ms', 'has_pose', 'tracin_video_frame']
    if not check(rows[0] == head, 'sync.csv header (30 Hz grid table)', f'sync.csv header {rows[0]} (an older sync.csv: export again)'):
        return
    rows = rows[1:]

    # the pattern: whole 6-slot cycles, starting with a lidar sweep; one row per two slots
    check(n % 6 == 0, f'{n} slots = {n // 6} cycles of 6', f'{n} slots is not a whole number of 6-slot cycles')
    check(slots[0]['sub'] == 0 and slots[-1]['sub'] == 2, 'starts on a sweep start (sub 0), ends on a sweep end (sub 2)', f'first sub {slots[0]["sub"]}, last sub {slots[-1]["sub"]}')
    check(len(rows) * 2 == n, f'sync.csv has {len(rows)} rows = slots / 2', f'sync.csv {len(rows)} rows for {n} slots')
    errs = {'row/slot': 0, 'ego order': 0, 'frame_map': 0, 'ego time': 0, 'dt': 0, 'pose': 0, 'video': 0}
    seen_t, prev, repeats, skipped = {}, -1, 0, 0
    for k, r in enumerate(rows):
        rk, s, f, seg, fis, cs = (int(x) for x in r[:6])
        t, dt, hp, tv = float(r[6]), float(r[7]), int(r[8]), r[9]
        if rk != k or s != 2 * k:
            errs['row/slot'] += 1
        if f < prev or f - prev > 2:
            errs['ego order'] += 1
        repeats += f == prev
        skipped += max(0, f - prev - 1) if prev >= 0 else f
        prev = f
        if not 0 <= f < len(fm) or (seg, fis, cs) != tuple(fm[f][:3]):
            errs['frame_map'] += 1
        if seen_t.setdefault(f, t) != t:
            errs['ego time'] += 1
        if abs(dt - (t - s / 60) * 1000) > 0.002:
            errs['dt'] += 1
        if hp != int(pose.get(s, False)):
            errs['pose'] += 1
        v = slots[s]['videoFrame'] if 0 <= s < n else None
        if (tv == '' and v != 0xFFFFFFFF) or (tv != '' and int(tv) != v):
            errs['video'] += 1
    for key, c in errs.items():
        check(c == 0, f'sync.csv {key}: consistent', f'sync.csv {key}: {c} rows disagree')
    f0, f1 = int(rows[0][2]), int(rows[-1][2])
    check(f0 == 0 and f1 == len(fm) - 1, 'the table starts on the first EGO frame and ends on the last', f'table uses EGO frames {f0}..{f1} of 0..{len(fm) - 1}')
    t0, t1 = float(rows[0][6]), float(rows[-1][6])
    period = (t1 - t0) / (f1 - f0) if f1 > f0 else 1 / 30
    ok(f'EGO frame period {period * 1000:.3f} ms ({1 / period:.3f} fps), {skipped} EGO frames left out of the table, {repeats} shown twice')
    worst = max(abs(float(r[7])) for r in rows)
    check(worst <= period * 500 + 0.01, f'|dt_ms| <= {worst:.3f} (half an EGO frame is {period * 500:.3f})', f'|dt_ms| up to {worst:.3f}')
    check(abs(t0) <= 1 / 120 + 1e-6, f'the first EGO frame sits on the first slot ({t0 * 1000:.2f} ms)', f'the first EGO frame is {t0 * 1000:.2f} ms from the first slot')
    check(abs(t0 - ta['offsetSec']) < 2e-6, 'offsetSec = time of the first EGO frame', f'offsetSec {ta["offsetSec"]} vs first ego_t_s {t0}')

def pick(root):
    subs = [os.path.join(root, x) for x in sorted(os.listdir(root)) if os.path.isdir(os.path.join(root, x))]
    t = [s for s in subs if os.path.exists(os.path.join(s, 'slots.idx'))]
    e = [s for s in subs if os.path.exists(os.path.join(s, 'frame_map.csv'))]
    if len(t) != 1 or len(e) != 1:
        sys.exit(f'expected one TRACIN and one EGO folder in {root}, found {len(t)} and {len(e)}')
    return t[0], e[0]


def main():
    args = sys.argv[1:]
    if len(args) == 1:
        td, ed = pick(args[0])
    elif len(args) == 2:
        td, ed = args
    else:
        sys.exit(__doc__)
    try:
        check_pair(td, ed)
    except Exception as e:  # report and fail instead of a traceback halfway
        fail(f'stopped: {type(e).__name__}: {e}')
    for m in OK:
        print('  ok    ' + m)
    for m in WARN:
        print('  WARN  ' + m)
    for m in FAIL:
        print('  FAIL  ' + m)
    print(f'\n{len(OK)} ok, {len(WARN)} warnings, {len(FAIL)} failed')
    sys.exit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
