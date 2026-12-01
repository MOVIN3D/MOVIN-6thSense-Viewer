// MediaPipe Hand Landmarker (Apache-2.0) as a hand model. Everything it needs is bundled with the app: the
// wasm runtime from the npm package and the model file under src/assets. Nothing is fetched from the network.
import { HandLandmarker } from '@mediapipe/tasks-vision';
import loaderUrl from '@mediapipe/tasks-vision/vision_wasm_internal.js?url';
import wasmUrl from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url';
import modelUrl from '../../assets/hand_landmarker.task?url';
import { readBundled } from '../io';
import { Side } from './fuse';

/** One hand found in a picture. */
export interface ModelHit {
  /** landmark positions in pixels of the picture given (pixel centres at whole numbers), 21 x 2 */
  px: Float32Array;
  /** hand shape in metres: x right, y down, z away from the camera, origin near the middle of the hand, 21 x 3 */
  shape: Float32Array;
  side: Side;
  score: number;
}

/** A hand model that works on one picture at a time. The tracker only needs this much, so models can be swapped. */
export interface HandModel {
  readonly name: string;
  detect(image: ImageData | OffscreenCanvas | HTMLCanvasElement, width: number, height: number): ModelHit[];
  /** how many streams follow() can keep apart; 0 when the model cannot follow */
  readonly streams: number;
  /**
   * The one hand of a stream of pictures that show the same hand at about the same place and size, frame
   * after frame. The model starts from where it saw the hand last instead of searching the picture, which
   * takes about half the time of detect(). Empty when it lost the hand.
   */
  follow(stream: number, image: ImageData | OffscreenCanvas | HTMLCanvasElement, width: number, height: number): ModelHit[];
  /** Makes a stream start over with its next picture (it was following the wrong hand). */
  forget(stream: number): void;
  close(): void;
}

/**
 * MediaPipe's "Left" / "Right" is the hand of the person in the picture as long as the picture is not
 * mirrored, which EGO pictures are not. Checked on the sample take two ways: hands it calls right are on the
 * wearer's right side, and the label agrees with the hand's own shape (HandTrack.stats.labelAgreement).
 */
const LABEL_IS_MIRRORED = false;

export async function loadMediaPipeHands(prefer: 'GPU' | 'CPU' = 'GPU', streams = 4): Promise<HandModel> {
  // fetch() cannot read file:// in the desktop app, and MediaPipe loads its runtime with fetch: hand it blob
  // URLs of the bundled files instead, which work the same in the browser and in the app.
  const blobUrl = async (url: string, type: string) => URL.createObjectURL(new Blob([await readBundled(url)], { type }));
  const fileset = { wasmLoaderPath: await blobUrl(loaderUrl, 'text/javascript'), wasmBinaryPath: await blobUrl(wasmUrl, 'application/wasm') };
  const model = new Uint8Array(await readBundled(modelUrl));
  const make = (delegate: 'GPU' | 'CPU', follow = false) => HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetBuffer: model, delegate },
    runningMode: follow ? 'VIDEO' : 'IMAGE', numHands: follow ? 1 : 2,
    // low thresholds: a hand that both eyes agree on is checked by the stereo geometry afterwards
    minHandDetectionConfidence: 0.3, minHandPresenceConfidence: 0.3, minTrackingConfidence: 0.3,
  });
  let landmarker: HandLandmarker, delegate = prefer;
  try { landmarker = await make(prefer); } catch { delegate = prefer === 'GPU' ? 'CPU' : 'GPU'; landmarker = await make(delegate); }
  // one landmarker in video mode per stream: each remembers the hand of its own stream
  const followers: { lm: HandLandmarker; t: number }[] = [];
  for (let i = 0; i < streams; i++) followers.push({ lm: await make(delegate, true), t: 0 });
  let blank: ImageData | null = null;
  const hitsOf = (r: ReturnType<HandLandmarker['detect']>, width: number, height: number): ModelHit[] => {
      const out: ModelHit[] = [];
      for (let h = 0; h < r.landmarks.length; h++) {
        const lm = r.landmarks[h], wl = r.worldLandmarks[h], cat = r.handedness[h]?.[0];
        if (!lm || lm.length < 21 || !wl || wl.length < 21 || !cat) continue;
        const px = new Float32Array(42), shape = new Float32Array(63);
        for (let i = 0; i < 21; i++) {
          px[i * 2] = lm[i].x * width - 0.5; px[i * 2 + 1] = lm[i].y * height - 0.5;
          shape[i * 3] = wl[i].x; shape[i * 3 + 1] = wl[i].y; shape[i * 3 + 2] = wl[i].z;
        }
        const named: Side = cat.categoryName === 'Left' ? 'left' : 'right';
        out.push({ px, shape, side: LABEL_IS_MIRRORED ? (named === 'left' ? 'right' : 'left') : named, score: cat.score });
      }
      return out;
  };
  return {
    name: `mediapipe-hand-landmarker (${delegate})`,
    streams,
    detect(image, width, height) { return hitsOf(landmarker.detect(image as any), width, height); },
    follow(stream, image, width, height) {
      const f = followers[stream];
      return hitsOf(f.lm.detectForVideo(image as any, (f.t += 33)), width, height);
    },
    forget(stream) {
      // a picture with nothing in it: the hand is lost, and the next picture is searched afresh
      const f = followers[stream];
      blank ??= new ImageData(64, 64);
      f.lm.detectForVideo(blank, (f.t += 33));
    },
    close() { landmarker.close(); for (const f of followers) f.lm.close(); URL.revokeObjectURL(fileset.wasmLoaderPath); URL.revokeObjectURL(fileset.wasmBinaryPath); },
  };
}
