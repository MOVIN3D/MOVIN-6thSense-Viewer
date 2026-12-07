import { describe, expect, it, vi } from 'vitest';
import { EgoTake } from '../src/core/ego/take';

vi.mock('../src/core/media/mp4', () => ({
  indexMp4: async () => ({ count: 1, width: 4000, height: 1200, pts: Float64Array.of(0), reordered: false }),
}));

describe('EGO device ID', () => {
  it.each([
    ['prefers the metadata ID', 'ego_20261202_172858_1690CC', '{"device_id":" a1b2c3 "}', 'A1B2C3'],
    ['reads metadata for a renamed take', 'renamed take', '{"device_id":"1690cc"}', '1690CC'],
    ['reads the aligned folder ID', 'ego_20261202_172858_1690cc_aligned', null, '1690CC'],
    ['reads the numbered trim folder ID', 'ego_20261202_172858_1690cc_2_trim', '{}', '1690CC'],
    ['falls back for a blank metadata ID', 'ego_20261202_172858_1690cc', '{"device_id":" "}', '1690CC'],
    ['falls back for a numeric metadata ID', 'ego_20261202_172858_1690cc', '{"device_id":123456}', '1690CC'],
    ['falls back for invalid JSON', 'ego_20261202_172858_1690cc', '{', '1690CC'],
    ['leaves the ID unset when unknown', 'renamed take', '{}', null],
  ])('%s', async (_description, name, metadata, expected) => {
    const video = new File([], 'video.mp4');
    const files = new Map([[video.name, video]]);
    if (metadata !== null) files.set('metadata.json', new File([metadata], 'metadata.json'));
    const take = new EgoTake(name, files);

    await take.open();

    expect(take.deviceId).toBe(expected);
  });
});
