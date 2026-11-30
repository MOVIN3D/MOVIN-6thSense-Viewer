// Runs against the real EGO take under sample-data/ (not in git). Skipped when the folder is absent.
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { EgoTake } from '../src/core/ego/take';

const dir = join(__dirname, '..', 'sample-data', 'ego', 'ego_20260930_181707_1690CC');
const have = existsSync(dir);

describe.skipIf(!have)('real EGO take', () => {
  it('indexes the video and reads frame_map.csv', async () => {
    const files = new Map<string, File>();
    for (const n of readdirSync(dir)) files.set(n, new File([readFileSync(join(dir, n))], n));
    const take = new EgoTake('ego_20260930_181707_1690CC', files as any);
    await take.open();
    console.log({ frames: take.frameCount, size: `${take.width}x${take.height}`, codec: take.segments[0].index.codec, period: take.period, duration: take.duration,
      basis: take.timeBasis, keyframes: Array.from(take.segments[0].index.key).reduce((s, v) => s + v, 0), reordered: take.segments[0].index.reordered,
      timescale: take.segments[0].index.timescale, eyeCrop: take.eyeCrop, warnings: take.warnings });
    expect(take.frameCount).toBe(430); // metadata.json frame_count and frame_map.csv rows
    expect(take.width).toBe(4000);
    expect(take.height).toBe(1200);
    expect(take.timeBasis).toBe('frame_map');
    expect(take.eyeCrop).toEqual({ right: [160, 2080], left: [2080, 4000] });
    expect(take.deviceId).toBe('1690CC');
    expect(take.clockSource()).toBe('client');
    expect(1 / take.period).toBeGreaterThan(29.5);
    expect(1 / take.period).toBeLessThan(30.5);
    expect(take.duration).toBeCloseTo(14.3, 0);
    for (let i = 1; i < take.frameCount; i++) expect(take.time[i]).toBeGreaterThan(take.time[i - 1]);
    expect(take.nearestFrame(take.time[200] + take.period * 0.4)).toBe(200);
    expect(take.latestFrame(take.time[200] + take.period * 0.9)).toBe(200);
    expect(take.where(429)).toEqual({ file: 'video_live_0000.mp4', sample: 429 });
    expect(take.segments[0].index.description.length).toBeGreaterThan(20); // hvcC present
  });
});
