#!/usr/bin/env python3
"""Mark motion_offline.bin.zst of a TRACIN take as an offline motion (or show its mark).

    python tools/mark_offline_motion.py <TRACIN take folder> [--model NAME] [--version V] [--note TEXT]
    python tools/mark_offline_motion.py <TRACIN take folder> --show

The offline motion of a take is a copy of its motion.bin.zst with other values inside the records: the same
record frames at the same byte offsets, so the take's chunks.idx serves both files. It lives in the take
folder as motion_offline.bin.zst.

The mark is a zstd skippable frame after the last record frame:

    u32 LE  0x184D2A50          skippable-frame magic
    u32 LE  N                   length of the JSON
    N bytes UTF-8 JSON          {"schema": "movin.motion_offline/1", "source": "motion.bin.zst", ...}

zstd decoders skip it and chunks.idx does not point at it, so the file still reads like any motion file.
Running this again replaces the mark. Needs only the Python standard library.
"""
import argparse
import datetime
import json
import os
import struct
import sys

NAME = 'motion_offline.bin.zst'
SCHEMA = 'movin.motion_offline/1'
MAGIC = 0x184D2A50


def motion_end(folder):
    """Byte offset just after the last motion record frame, from chunks.idx."""
    data = open(os.path.join(folder, 'chunks.idx'), 'rb').read()
    if data[:4] != b'LCHK':
        sys.exit('chunks.idx: not a chunk index')
    size = struct.unpack_from('<H', data, 6)[0]
    end = 0
    for o in range(16, len(data) - size + 1, size):
        if data[o] == 1:  # stream 1 = motion
            offset, = struct.unpack_from('<Q', data, o + 24)
            length, = struct.unpack_from('<I', data, o + 32)
            end = max(end, offset + length)
    return end


def read_mark(path, end):
    with open(path, 'rb') as f:
        f.seek(end)
        tail = f.read()
    if len(tail) < 8:
        return None
    magic, n = struct.unpack_from('<II', tail, 0)
    if magic & 0xFFFFFFF0 != MAGIC or 8 + n > len(tail):
        return None
    try:
        return json.loads(tail[8:8 + n].decode('utf-8'))
    except ValueError:
        return None


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('folder')
    ap.add_argument('--model', help='name of the model or pipeline that made the motion')
    ap.add_argument('--version', help='its version')
    ap.add_argument('--note', help='free text')
    ap.add_argument('--show', action='store_true', help='print the mark and change nothing')
    a = ap.parse_args()

    path = os.path.join(a.folder, NAME)
    if not os.path.isfile(path):
        sys.exit(f'{path}: not found')
    end = motion_end(a.folder)
    size = os.path.getsize(path)
    online = os.path.join(a.folder, 'motion.bin.zst')
    if size < end:
        sys.exit(f'{NAME} is {size} B, shorter than the {end} B of record frames chunks.idx lists: not the offline motion of this take')
    if os.path.isfile(online) and os.path.getsize(online) < end:
        sys.exit('motion.bin.zst is shorter than chunks.idx says: the take itself is damaged')
    if a.show:
        print(json.dumps(read_mark(path, end), ensure_ascii=False, indent=2))
        return
    mark = {'schema': SCHEMA, 'source': 'motion.bin.zst'}
    for k in ('model', 'version', 'note'):
        if getattr(a, k):
            mark[k] = getattr(a, k)
    mark['marked_at'] = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    body = json.dumps(mark, ensure_ascii=False).encode('utf-8')
    with open(path, 'r+b') as f:
        f.truncate(end)  # drops an earlier mark
        f.seek(end)
        f.write(struct.pack('<II', MAGIC, len(body)) + body)
    print(f'{path}: marked', json.dumps(mark, ensure_ascii=False))


if __name__ == '__main__':
    main()
