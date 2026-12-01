// The close-up views of renderView (geometry.ts), drawn on the graphics card instead.
//
// Reading a decoded 4000x1200 frame back into memory costs about as much as the hand model's own work on it,
// and the model then sends the close-up to the graphics card again. Here the frame stays there: it is used
// as a texture, and a shader draws each pinhole view from the fisheye picture into a canvas the model reads.
// Same mapping as renderView, worked out per pixel.
import { FisheyeCamera, PinholeView } from './geometry';

const VERT = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D frame;
uniform vec3 rx, ry, rz;      // the view's axes in the camera frame
uniform float invF, c, n;     // 1 / focal length, centre and side of the view in pixels
uniform vec4 lens;            // fx, fy, cx, cy
uniform vec4 k;
uniform vec4 src;             // x0 of the eye in the frame, eye width, eye height, unused
uniform vec2 frameSize;
out vec4 o;
void main() {
  float i = gl_FragCoord.x - 0.5, j = n - 0.5 - gl_FragCoord.y;
  vec3 X = rx * ((i - c) * invF) + ry * ((j - c) * invF) + rz;
  float r = length(X.xy), th = atan(r, X.z), t2 = th * th;
  float s = r > 1e-12 ? th * (1.0 + t2 * (k.x + t2 * (k.y + t2 * (k.z + t2 * k.w)))) / r : 0.0;
  vec2 uv = lens.xy * X.xy * s + lens.zw;
  if (th > 1.9 || uv.x < 0.0 || uv.y < 0.0 || uv.x > src.y - 1.0 || uv.y > src.z - 1.0) { o = vec4(0.0, 0.0, 0.0, 1.0); return; }
  o = vec4(texture(frame, (uv + vec2(src.x + 0.5, 0.5)) / frameSize).rgb, 1.0);
}`;

export class GlViewRenderer {
  readonly canvas: OffscreenCanvas;
  private gl: WebGL2RenderingContext;
  private loc: Record<string, WebGLUniformLocation | null> = {};
  private lost = false;

  /** Null where WebGL2 is not available (the caller then draws the views itself). */
  static create(size: number, frameW: number, frameH: number): GlViewRenderer | null {
    try { return typeof OffscreenCanvas === 'undefined' ? null : new GlViewRenderer(size, frameW, frameH); } catch { return null; }
  }

  private constructor(private size: number, private frameW: number, private frameH: number) {
    this.canvas = new OffscreenCanvas(size, size);
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('no WebGL2');
    if (gl.getParameter(gl.MAX_TEXTURE_SIZE) < Math.max(frameW, frameH)) throw new Error('frame larger than the largest texture');
    this.gl = gl;
    this.canvas.addEventListener('webglcontextlost', () => { this.lost = true; });
    const shader = (type: number, text: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT)); gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    gl.useProgram(prog);
    for (const u of ['frame', 'rx', 'ry', 'rz', 'invF', 'c', 'n', 'lens', 'k', 'src', 'frameSize']) this.loc[u] = gl.getUniformLocation(prog, u);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); // one triangle over the view
    const p = gl.getAttribLocation(prog, 'p');
    gl.enableVertexAttribArray(p); gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(this.loc.frame, 0);
    gl.uniform2f(this.loc.frameSize, frameW, frameH);
    gl.viewport(0, 0, size, size);
  }

  /** The frame the next views are drawn from. Throws when the graphics context is gone. */
  setFrame(frame: VideoFrame) {
    if (this.lost) throw new Error('graphics context lost');
    const gl = this.gl;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('frame could not be used as a texture');
  }

  /** Draws `view` of the eye whose image starts at column `x0` of the frame into `canvas`. */
  render(x0: number, cam: FisheyeCamera, view: PinholeView) {
    const gl = this.gl, R = view.R, L = this.loc;
    gl.uniform3f(L.rx, R[0], R[1], R[2]); gl.uniform3f(L.ry, R[3], R[4], R[5]); gl.uniform3f(L.rz, R[6], R[7], R[8]);
    gl.uniform1f(L.invF, 1 / view.f); gl.uniform1f(L.c, (view.size - 1) / 2); gl.uniform1f(L.n, view.size);
    gl.uniform4f(L.lens, cam.fx, cam.fy, cam.cx, cam.cy);
    gl.uniform4f(L.k, cam.k[0], cam.k[1], cam.k[2], cam.k[3]);
    gl.uniform4f(L.src, x0, cam.width, cam.height, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose() { this.gl.getExtension('WEBGL_lose_context')?.loseContext(); }
}
