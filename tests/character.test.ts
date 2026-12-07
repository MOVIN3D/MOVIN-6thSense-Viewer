// The character rig driven by a real take: its joints must sit on the skeleton computed by forward kinematics.
// Needs the sample TRACIN take (not in git); skipped when absent.
import { describe, expect, it } from 'vitest';
import { closeSync, existsSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';
import { ByteSource } from '../src/core/io';
import { BONE_COUNT, BONE_NAMES, TracinTake } from '../src/core/tracin/take';

const dir = process.env.TRACIN_SAMPLE ?? join(__dirname, '..', 'sample-data', 'T1_office_box', 'take_20261201-142750');
const fbx = join(__dirname, '..', 'src', 'assets', 'MOVINman_V3_Puppet.fbx');
const have = existsSync(join(dir, 'slots.idx'));

function nodeSource(path: string): ByteSource {
  const size = statSync(path).size;
  return {
    size, name: path.split(/[\\/]/).pop()!,
    async read(offset, length) {
      const n = Math.max(0, Math.min(length, size - offset));
      const buf = Buffer.alloc(n);
      const fd = openSync(path, 'r');
      try { readSync(fd, buf, 0, n, offset); } finally { closeSync(fd); }
      return new Uint8Array(buf.buffer, buf.byteOffset, n);
    },
  };
}

describe('character rig', () => {
  it.skipIf(!have)('every joint sits on the FK skeleton of the take', async () => {
    // FBXLoader expects a browser; it only touches the DOM for textures, which this file has none of
    (globalThis as any).self ??= globalThis; (globalThis as any).window ??= globalThis;
    (globalThis as any).document ??= { createElementNS: () => ({ style: {}, addEventListener() {}, removeEventListener() {} }), createElement: () => ({ style: {}, getContext: () => null }) };
    const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
    const { characterFrom, poseCharacter } = await import('../src/app/character');
    const b = readFileSync(fbx);
    const rig = characterFrom(new FBXLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), ''));
    expect(rig.bones.slice(1).every(Boolean)).toBe(true); // all 54 joints found by name
    const restPos = rig.bones.map((bone) => bone?.position.clone() ?? null);

    const src = (n: string) => (existsSync(join(dir, n)) ? nodeSource(join(dir, n)) : undefined);
    const take = new TracinTake({ takeJson: src('take.json'), slots: src('slots.idx')!, chunks: src('chunks.idx')!, motion: src('motion.bin.zst') }, 'sample');
    await take.open();
    expect(take.boneOffsets).not.toBeNull();
    let worst = 0, worstBone = '', checked = 0;
    const p = new THREE.Vector3();
    for (let slot = 0; slot < take.slotCount; slot += 97) {
      if (!poseCharacter(rig, take.online, slot, 0)) continue;
      const j = take.jointsAt(slot);
      for (let k = 1; k < BONE_COUNT; k++) {
        rig.bones[k]!.getWorldPosition(p);
        const d = Math.hypot(p.x - j[k * 3], p.y - j[k * 3 + 1], p.z - j[k * 3 + 2]);
        if (d > worst) { worst = d; worstBone = BONE_NAMES[k]; }
      }
      checked++;
    }
    console.log({ checked, worstMm: +(worst * 1000).toFixed(2), worstBone });
    expect(checked).toBeGreaterThan(40);
    // positions use the take's fixed offsets, FK uses each frame's; they agree to about a millimetre
    expect(worst).toBeLessThan(0.005);

    // The mesh is bound to the rig's own joint frames: in those frames a joint's offset must point the way
    // it does in the rig's rest pose (only its length may change), or the mesh of that part turns away from
    // its joints. The thumbs and first finger joints have rest rotations of their own, so this catches a
    // pose that drops them.
    let worstDeg = 0, worstDir = '';
    for (let k = 2; k < BONE_COUNT; k++) {
      const a = rig.bones[k]!.position, r = restPos[k]!;
      if (a.length() < 1e-4 || r.length() < 1e-4) continue;
      const deg = THREE.MathUtils.radToDeg(a.angleTo(r));
      if (deg > worstDeg) { worstDeg = deg; worstDir = BONE_NAMES[k]; }
    }
    console.log({ worstOffsetDirectionDeg: +worstDeg.toFixed(1), worstDir });
    expect(worstDeg).toBeLessThan(15);
  });
});
