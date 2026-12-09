import { describe, expect, it } from 'vitest';
import { GloveTake, PACKET_BYTES, TAXELS, checkPacket, crc16 } from '../src/core/glove/take';
import { TAXEL_XY } from '../src/core/glove/taxels';

/** One glove packet as the firmware writes it. */
function packet(hand: 0 | 1, deviceUs: number, sequence: number, pressure: (i: number) => number): Uint8Array {
  const b = new Uint8Array(PACKET_BYTES), v = new DataView(b.buffer);
  b.set([0xaa, 0x55, 0xea, 0x03, 0x03]);
  v.setBigUint64(5, BigInt(deviceUs));
  v.setUint32(13, sequence);
  b[35] = hand;
  for (let i = 0; i < TAXELS; i++) v.setUint16(36 + 2 * i, pressure(i));
  v.setUint16(1004, crc16(b, 2, 1004));
  return b;
}
const join = (parts: Uint8Array[]) => { const out = new Uint8Array(parts.length * PACKET_BYTES); parts.forEach((p, i) => out.set(p, i * PACKET_BYTES)); return out; };
const file = (name: string, body: Uint8Array | string) => new File([body as BlobPart], name);

const EPOCH = 1_796_122_589_000_000; // host µs of the take's time zero

describe('glove packets', () => {
  it('knows the checksum of the standard test string', () => {
    expect(crc16(new TextEncoder().encode('123456789'), 0, 9)).toBe(0x29b1);
  });
  it('accepts a whole packet and refuses a damaged one', () => {
    const p = packet(1, 5, 7, () => 100);
    expect(checkPacket(p, 0)).toBe(1);
    p[500] ^= 1;
    expect(checkPacket(p, 0)).toBe(-1);
    expect(checkPacket(packet(0, 5, 7, () => 5000), 0)).toBe(-1); // more than 12 bits
  });
});

describe('glove take', () => {
  it('places packets by clock anchors and takes the first packets as the unloaded glove', async () => {
    // 50 packets, 20 ms apart; the glove clock started at 1 s; packet 40 presses cell 3
    const packets = Array.from({ length: 50 }, (_, k) => packet(0, 1_000_000 + k * 20_000, k, (i) => 10 + (k === 40 && i === 3 ? 500 : 0)));
    const files = new Map([
      ['glove_left.bin', file('glove_left.bin', join(packets))],
      ['glove_left.anchors.csv', file('glove_left.anchors.csv', `frame_index,device_us,host_us\n0,1000000,${EPOCH + 2_000_000}\n49,1980000,${EPOCH + 2_980_000}\n`)],
    ]);
    const g = new GloveTake();
    await g.open(files, EPOCH);
    expect(g.warnings).toEqual([]);
    const s = g.hands.left!;
    expect(g.hands.right).toBeUndefined();
    expect(s.count).toBe(50);
    expect(s.time[0]).toBeCloseTo(2, 6);
    expect(s.time[49]).toBeCloseTo(2.98, 6);
    expect(s.hz).toBeCloseTo(50, 3);
    expect(s.baseline[3]).toBe(10);
    expect(await g.sample('left', 1.9)).toBeNull(); // before the first packet
    const at = (await g.sample('left', 2.805))!;
    expect(at.sequence).toBe(40);
    expect(at.raw[3]).toBe(510);
    expect(at.pressure[3]).toBe(500);
    expect(at.pressure[4]).toBe(0);
    expect(at.peak).toBe(500);
    expect(await g.sample('left', 3.2)).toBeNull(); // long after the last one
  });

  it('uses the per-packet table when there is one and leaves damaged packets out', async () => {
    const packets = Array.from({ length: 10 }, (_, k) => packet(1, 7_000 + k * 5_000, 100 + k, () => 20));
    packets[4][600] ^= 0xff;
    const rows = packets.map((_, k) => `${k},${7_000 + k * 5_000},${100 + k},1,${BigInt(EPOCH + 500_000 + k * 5_000) * 1000n}`);
    const files = new Map([
      ['glove_right.bin', file('glove_right.bin', join(packets))],
      ['glove_right.timing.csv', file('glove_right.timing.csv', `frame_index,device_us,sequence,hand_byte,host_recv_unix_ns\n${rows.join('\n')}\n`)],
    ]);
    const g = new GloveTake();
    await g.open(files, EPOCH);
    const s = g.hands.right!;
    expect(s.count).toBe(9);
    expect(Array.from(s.packet)).toEqual([0, 1, 2, 3, 5, 6, 7, 8, 9]);
    expect(s.time[4]).toBeCloseTo(0.525, 6);
    expect(g.warnings.join(' ')).toMatch(/1 damaged/);
    expect((await g.sample('right', 0.5261))!.sequence).toBe(105);
  });

  it('says why a stream cannot be shown', async () => {
    const g = new GloveTake();
    await g.open(new Map([['glove_left.bin', file('glove_left.bin', join([packet(0, 1, 0, () => 0)]))]]), EPOCH);
    expect(g.hands.left).toBeUndefined();
    expect(g.warnings[0]).toMatch(/no time/);
  });
});

describe('taxel positions', () => {
  it('has 484 cells per hand, 20 of them off the glove, mirrored between the hands', () => {
    for (const hand of ['left', 'right'] as const) {
      expect(TAXEL_XY[hand].length).toBe(2 * TAXELS);
      let off = 0;
      for (let i = 0; i < TAXELS; i++) if (TAXEL_XY[hand][2 * i] < 0) off++;
      expect(off).toBe(20);
    }
    const xs = (hand: 'left' | 'right') => TAXEL_XY[hand].filter((v, i) => i % 2 === 0 && v >= 0);
    expect(Math.min(...xs('left')) + Math.max(...xs('right'))).toBeCloseTo(480, 0);
  });
});
