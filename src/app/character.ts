// The MOVIN character (MOVINman V3 Puppet) driven by the TRACIN motion.
//
// The rig has the same joint names as the 55 MOVIN bones. The motion is written for a rest pose in which
// every joint frame is aligned with the world; the rig's rest pose is the same T-pose, but some joints (the
// first finger joints, the thumbs) have a rest rotation of their own, and the mesh is bound to those frames.
// So each joint gets the motion's rotation with the rig's rest rotation carried along:
//   world = W(motion) · Rrest(joint), i.e. local = Rrest(parent)⁻¹ · q(motion) · Rrest(joint)
// and its offset, the take's skeleton offset seen from the rig's parent frame: Rrest(parent)⁻¹ · offset.
// The character then takes the recorded person's proportions, its joints sit exactly on the drawn
// skeleton, and every part of the mesh turns with its joint.
import * as THREE from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { BONE_COUNT, BONE_NAMES, PARENTS, TracinTake } from '../core/tracin/take';

let template: Promise<THREE.Group> | null = null;

/** Bytes of a bundled file. XMLHttpRequest, because fetch() does not read file:// in the desktop app. */
function readBundled(url: string): Promise<ArrayBuffer> {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    x.open('GET', url);
    x.responseType = 'arraybuffer';
    x.onload = () => (x.response && (x.status === 0 || x.status === 200) ? res(x.response) : rej(new Error(`cannot read ${url} (${x.status})`)));
    x.onerror = () => rej(new Error(`cannot read ${url}`));
    x.send();
  });
}

/** Loads the rig once; the file is bundled with the app. */
function loadTemplate(): Promise<THREE.Group> {
  template ??= (async () => {
    const { default: url } = await import('../assets/MOVINman_V3_Puppet.fbx?url');
    const root = new FBXLoader().parse(await readBundled(url), '');
    // the file has no textures: one plain material, lit by the scene
    const mat = new THREE.MeshStandardMaterial({ color: 0xc8ccd4, roughness: 0.75, metalness: 0.0 });
    root.traverse((o) => { if ((o as THREE.Mesh).isMesh) { (o as THREE.Mesh).material = mat; o.frustumCulled = false; } });
    return root;
  })();
  return template;
}

export interface Character {
  root: THREE.Object3D;
  /** rig joint of each MOVIN bone (index 0, Entity, has none) */
  bones: (THREE.Bone | null)[];
  /** rest rotation of each joint relative to the rig root (identity where the rig has none) */
  rest: THREE.Quaternion[];
}

export async function makeCharacter(): Promise<Character> {
  return characterFrom(cloneSkinned(await loadTemplate()) as THREE.Group);
}

/** Finds the joint of every MOVIN bone in a loaded rig, by name. */
export function characterFrom(root: THREE.Object3D): Character {
  const byName = new Map<string, THREE.Bone>();
  root.traverse((o) => { if ((o as THREE.Bone).isBone) byName.set(o.name, o as THREE.Bone); });
  const bones = BONE_NAMES.map((n, b) => (b === 0 ? null : byName.get(n) ?? null));
  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.frustumCulled = false; });
  // rest rotations, read before the rig is first posed
  const rest = bones.map((bone) => {
    const q = new THREE.Quaternion();
    for (let o: THREE.Object3D | null = bone; o && o !== root; o = o.parent) q.premultiply(o.quaternion);
    return q;
  });
  return { root, bones, rest };
}

/** Puts the character in the pose of one slot. Returns false when the slot has no pose. */
export function poseCharacter(c: Character, take: TracinTake, slot: number, dz: number): boolean {
  if (slot < 0 || !take.hasPose(slot)) return false;
  const j = take.jointsAt(slot), rot = take.rotAt(slot), off = take.boneOffsets;
  const hips = c.bones[1];
  if (hips) {
    // Hips: world position (the FK result) and world rotation, brought into the space of its parent
    const p = new THREE.Vector3(j[3], j[4], j[5] + dz);
    const q = new THREE.Quaternion().fromArray(rot, 4).multiply(c.rest[1]);
    const parent = hips.parent;
    if (parent) {
      parent.updateWorldMatrix(true, false);
      const pq = new THREE.Quaternion();
      parent.matrixWorld.decompose(new THREE.Vector3(), pq, new THREE.Vector3());
      parent.worldToLocal(p);
      q.premultiply(pq.invert());
    }
    hips.position.copy(p);
    hips.quaternion.copy(q);
  }
  const inv = new THREE.Quaternion();
  for (let b = 2; b < BONE_COUNT; b++) {
    const bone = c.bones[b];
    if (!bone) continue;
    inv.copy(c.rest[PARENTS[b]]).invert();
    bone.quaternion.fromArray(rot, b * 4).premultiply(inv).multiply(c.rest[b]);
    if (off) bone.position.fromArray(off, b * 3).applyQuaternion(inv);
  }
  c.root.updateMatrixWorld(true);
  return true;
}
