/**
 * Live2D-style WebGL2 2D puppet mesh-deformation renderer.
 * Renders painted single-frame character art on a 9px weighted triangle mesh with
 * painted blink overlay, independent tail mesh, breathing, ear/ahoge/hair physics,
 * entrance gestures, and smooth cursor eye-tracking.
 */
import { uiAssetUrl } from '../bridge/hostBridge';
import type { PuppetActionSpec, PuppetGestureName, PuppetMotionProfile } from './puppetCatalog';

interface RigPoseInfo {
  size: [number, number];
  eyes?: [[number, number], [number, number]];
  ahoge?: [number, number];
  earL?: [number, number];
  earR?: [number, number];
  tail?: [number, number][];
  blink?: [number, number];
  tailRect?: [number, number, number, number];
}

type RigManifest = Record<string, RigPoseInfo>;

interface AlphaGrid {
  grid: Uint8Array;
  w: number;
  h: number;
  step: number;
}

interface MeshBuffers {
  vao: WebGLVertexArrayObject;
  uvBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  count: number;
}

interface TailLayer extends MeshBuffers {
  positionBuffer: WebGLBuffer;
  texture: WebGLTexture;
  rest: Float32Array;
  pos: Float32Array;
  n: number;
  along: Float32Array;
  root: [number, number];
}

interface Landmarks {
  mx: number;
  my: number;
  gap: number;
  neck: [number, number];
  crown: [number, number];
  earL: [number, number] | null;
  earR: [number, number] | null;
  earPivotL: [number, number] | null;
  earPivotR: [number, number] | null;
  ahoge: [number, number] | null;
  ahogeRoot: [number, number] | null;
}

interface Weights {
  head: Float32Array;
  face: Float32Array;
  back: Float32Array;
  earL: Float32Array;
  earR: Float32Array;
  ahoge: Float32Array;
  hairL: Float32Array;
  hairR: Float32Array;
  skirt: Float32Array;
  legL: Float32Array;
  legR: Float32Array;
  chest: Float32Array;
  spine: Float32Array;
}

interface BuiltPose {
  poseName: string;
  width: number;
  height: number;
  centerX: number;
  alpha: AlphaGrid;
  rest: Float32Array;
  pos: Float32Array;
  n: number;
  positionBuffer: WebGLBuffer;
  body: MeshBuffers;
  blink: (MeshBuffers & { texture: WebGLTexture }) | null;
  tail: TailLayer | null;
  texture: WebGLTexture;
  L: Landmarks;
  W: Weights;
  lastUsed: number;
}

interface PuppetParams {
  rot: number;
  squash: number;
  bob: number;
  shiftX: number;
  shiftY: number;
  lean: number;
  head: number;
  nod: number;
  lookX: number;
  lookY: number;
  earL: number;
  earR: number;
  ahoge: number;
  hairSwayL: number;
  hairSwayR: number;
  hairWave: number;
  hairLift: number;
  tailBase: number;
  tailAmp: number;
  tailFreq: number;
  tailSpring: number;
  tailPhase: number;
  kick: number;
  skirt: number;
  breath: number;
  opacity: number;
}

interface ActiveGesture {
  name: PuppetGestureName;
  elapsedMs: number;
  ms: number;
  run: (p: number, add: PuppetParams, t: number) => void;
}

const CELL = 9;
const MAX_CACHED_POSES = 4;

const REST_PARAMS: PuppetParams = {
  rot: 0,
  squash: 0,
  bob: 0,
  shiftX: 0,
  shiftY: 0,
  lean: 0,
  head: 0,
  nod: 0,
  lookX: 0,
  lookY: 0,
  earL: 0,
  earR: 0,
  ahoge: 0,
  hairSwayL: 0,
  hairSwayR: 0,
  hairWave: 2.2,
  hairLift: 0.2,
  tailBase: 0,
  tailAmp: 0.12,
  tailFreq: 0.58,
  tailSpring: 0,
  tailPhase: 0,
  kick: 0,
  skirt: 0,
  breath: 1,
  opacity: 1,
};

const PARAM_KEYS = Object.keys(REST_PARAMS) as (keyof PuppetParams)[];

const PUPPET_VERT_SRC = `#version 300 es
in vec2 position;
in vec2 uv;
uniform mat3 view;
out vec2 vUv;
void main() {
  vec3 p = view * vec3(position, 1.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
  vUv = uv;
}
`;

const PUPPET_FRAG_SRC = `#version 300 es
precision mediump float;
uniform sampler2D tex;
uniform float opacity;
in vec2 vUv;
out vec4 color;
void main() {
  color = texture(tex, vUv, -0.75) * opacity;
}
`;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const rand = (lo: number, hi: number): number => lo + Math.random() * (hi - lo);
const hump = (p: number): number => Math.sin(Math.PI * p);

function smooth(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

function gauss(x: number, y: number, cx: number, cy: number, sx: number, sy: number): number {
  const dx = (x - cx) / sx;
  const dy = (y - cy) / sy;
  return Math.exp(-0.5 * (dx * dx + dy * dy));
}

function rotateAround(q: { x: number; y: number }, px: number, py: number, angle: number): void {
  if (!angle) return;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dx = q.x - px;
  const dy = q.y - py;
  q.x = px + dx * c - dy * s;
  q.y = py + dx * s + dy * c;
}

const GESTURE_DEFS: Record<
  PuppetGestureName,
  { ms: number; run: (p: number, a: PuppetParams, t: number) => void }
> = {
  hop: {
    ms: 780,
    run(p, a) {
      a.bob -= 56 * hump(p);
      a.squash += p < 0.16 ? -0.08 * hump(p / 0.16) : p > 0.84 ? -0.06 * hump((1 - p) / 0.16) : 0.032;
      a.hairLift += 0.55 * hump(p);
    },
  },
  bounce: {
    ms: 1420,
    run(p, a) {
      const q = (p * 2) % 1;
      const big = p < 0.5 ? 1 : 0.62;
      a.bob -= 54 * big * hump(q);
      a.squash += q < 0.14 ? -0.07 * hump(q / 0.14) : q > 0.86 ? -0.05 * hump((1 - q) / 0.14) : 0.028;
      a.hairLift += 0.5 * hump(q);
    },
  },
  shiver: {
    ms: 880,
    run(p, a, t) {
      a.shiftX += Math.sin(t * 42) * 3.0 * (1 - p);
    },
  },
  nod: {
    ms: 980,
    run(p, a) {
      a.nod += 8.5 * Math.sin(p * Math.PI * 4) * (1 - p * 0.4);
    },
  },
  shake: {
    ms: 1040,
    run(p, a) {
      a.head += 0.095 * Math.sin(p * Math.PI * 6) * (1 - p);
      a.lookX += 0.75 * Math.sin(p * Math.PI * 6) * (1 - p);
    },
  },
  earFlick: {
    ms: 440,
    run(p, a) {
      a.earR += 0.3 * hump(p);
    },
  },
  earFlickL: {
    ms: 440,
    run(p, a) {
      a.earL -= 0.3 * hump(p);
    },
  },
  tailSwish: {
    ms: 1360,
    run(p, a) {
      const e = hump(p);
      a.tailAmp += 0.48 * e;
      a.tailFreq += 0.95 * e;
    },
  },
  lookAround: {
    ms: 3050,
    run(p, a) {
      const e = Math.min(1, Math.min(p, 1 - p) * 5);
      a.lookX += Math.sin(p * Math.PI * 3) * 0.9 * e;
      a.lookY -= 0.18 * e;
      a.head += Math.sin(p * Math.PI * 3) * 0.04 * e;
    },
  },
  gasp: {
    ms: 680,
    run(p, a) {
      const e = hump(p);
      a.squash += 0.068 * e;
      a.shiftY -= 20 * e;
      a.ahoge -= 0.22 * e;
      a.tailSpring -= 0.28 * e;
    },
  },
  squish: {
    ms: 600,
    run(p, a) {
      a.squash -= 0.085 * hump(p);
    },
  },
  pop: {
    ms: 440,
    run(p, a) {
      a.squash += 0.036 * Math.sin(p * Math.PI * 2) * (1 - p);
    },
  },
  drift: {
    ms: 5000,
    run(p, a) {
      const e = hump(p);
      a.shiftY -= 32 * e;
      a.hairLift += 0.8 * e;
      a.kick += 2.4 * e;
      a.rot += Math.sin(p * Math.PI * 2) * 0.065;
      a.tailBase -= 0.1 * e;
    },
  },
  flop: {
    ms: 1120,
    run(p, a) {
      const e = hump(p);
      a.squash -= 0.068 * e;
      a.ahoge += 0.42 * e;
      a.head += 0.075 * e;
    },
  },
};

let sharedRigPromise: Promise<RigManifest> | null = null;

function fetchRigManifest(): Promise<RigManifest> {
  if (!sharedRigPromise) {
    sharedRigPromise = fetch(uiAssetUrl('rig/rig.json'))
      .then((r) => {
        if (!r.ok) throw new Error(`Failed to fetch rig.json (${r.status})`);
        return r.json() as Promise<RigManifest>;
      })
      .catch((err) => {
        sharedRigPromise = null;
        throw err;
      });
  }
  return sharedRigPromise;
}

async function loadBitmap(relativePath: string): Promise<ImageBitmap | null> {
  try {
    const resp = await fetch(uiAssetUrl(relativePath));
    if (!resp.ok) return null;
    const blob = await resp.blob();
    return await createImageBitmap(blob);
  } catch {
    return null;
  }
}

function buildAlphaGrid(bitmap: ImageBitmap): AlphaGrid {
  const step = 4;
  const w = Math.max(1, Math.ceil(bitmap.width / step));
  const h = Math.max(1, Math.ceil(bitmap.height / step));
  const probe = new OffscreenCanvas(w, h);
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { grid: new Uint8Array(w * h), w, h, step };
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  const grid = new Uint8Array(w * h);
  for (let i = 0; i < grid.length; i += 1) {
    grid[i] = data[i * 4 + 3];
  }
  return { grid, w, h, step };
}

function alphaAt(a: AlphaGrid, x: number, y: number): number {
  const gx = Math.floor(x / a.step);
  const gy = Math.floor(y / a.step);
  return gx < 0 || gy < 0 || gx >= a.w || gy >= a.h ? 0 : a.grid[gy * a.w + gx];
}

function cellVisible(a: AlphaGrid, x: number, y: number): boolean {
  for (let py = y - 2; py <= y + CELL + 2; py += 4) {
    for (let px = x - 2; px <= x + CELL + 2; px += 4) {
      if (alphaAt(a, px, py) > 0) return true;
    }
  }
  return false;
}

export class PuppetRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uView: WebGLUniformLocation | null;
  private readonly uTex: WebGLUniformLocation | null;
  private readonly uOpacity: WebGLUniformLocation | null;
  private readonly aPosition: number;
  private readonly aUv: number;

  private rigManifest: RigManifest | null = null;
  private cache = new Map<string, BuiltPose>();
  private loading = new Map<string, Promise<BuiltPose | null>>();

  private currentPose: BuiltPose | null = null;
  private prevPose: BuiltPose | null = null;
  private currentSpec: PuppetActionSpec | null = null;
  private fade = 1;
  private elapsedSec = 0;

  // Live procedural animation state
  private P: PuppetParams = { ...REST_PARAMS };
  private target: PuppetParams = { ...REST_PARAMS };
  private tailPhase = 0;
  private blink = 0;
  private blinkStage = 0;
  private blinkClock = 0;
  private nextBlink = rand(1.4, 3.6);
  private doubleBlink = false;
  private nextFidget = rand(5.5, 11);
  private gestures: ActiveGesture[] = [];

  // Smooth cursor gaze tracking (-1..1)
  private cursorTargetX = 0;
  private cursorTargetY = 0;
  private cursorSmoothX = 0;
  private cursorSmoothY = 0;

  // Last render transform for exact O(1) hit-testing
  private lastAnchorX = 260;
  private lastAnchorY = 446;
  private lastScale = 0.41;
  private lastFlipped = false;

  private readonly viewMatrix = new Float32Array(9);

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const vs = this.compile(gl.VERTEX_SHADER, PUPPET_VERT_SRC);
    const fs = this.compile(gl.FRAGMENT_SHADER, PUPPET_FRAG_SRC);
    const prog = gl.createProgram();
    if (!prog) {
      throw new Error('WebGL2 context lost during puppet createProgram');
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`Puppet shader link failed: ${gl.getProgramInfoLog(prog)}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    this.program = prog;

    this.uView = gl.getUniformLocation(prog, 'view');
    this.uTex = gl.getUniformLocation(prog, 'tex');
    this.uOpacity = gl.getUniformLocation(prog, 'opacity');
    this.aPosition = gl.getAttribLocation(prog, 'position');
    this.aUv = gl.getAttribLocation(prog, 'uv');
  }

  async init(): Promise<void> {
    if (!this.rigManifest) {
      this.rigManifest = await fetchRigManifest();
    }
  }

  getCachedCount(): number {
    return this.cache.size;
  }

  /** Set normalized cursor direction (-1..1) for smooth Live2D gaze tracking. */
  setCursorLook(nx: number, ny: number, active: boolean): void {
    if (active) {
      this.cursorTargetX = clamp(nx, -1, 1);
      this.cursorTargetY = clamp(ny, -1, 1);
    } else {
      this.cursorTargetX = 0;
      this.cursorTargetY = 0;
    }
  }

  triggerGesture(name: PuppetGestureName): void {
    const def = GESTURE_DEFS[name];
    if (!def) return;
    this.gestures = this.gestures.filter((g) => g.name !== name);
    this.gestures.push({ name, elapsedMs: 0, ms: def.ms, run: def.run });
  }

  async activate(spec: PuppetActionSpec): Promise<boolean> {
    if (!this.rigManifest) {
      await this.init();
    }
    const built = await this.loadPose(spec.pose);
    if (!built) return false;

    if (this.currentPose && this.currentPose.poseName !== built.poseName) {
      this.prevPose = this.currentPose;
      this.fade = 0;
    } else {
      this.fade = 1;
    }
    this.currentPose = built;
    this.currentSpec = spec;

    if (spec.motion.entryGesture) {
      this.triggerGesture(spec.motion.entryGesture);
    }
    return true;
  }

  async preloadPose(poseName: string): Promise<void> {
    if (!this.rigManifest) {
      try {
        await this.init();
      } catch {
        return;
      }
    }
    try {
      await this.loadPose(poseName);
    } catch {
      /* ignore speculative preload errors */
    }
  }

  /** Step procedural physics, blink, fidgets, gaze, and draw onto the bound WebGL2 canvas. */
  stepAndDraw(
    dt: number,
    anchorXCss: number,
    anchorYCss: number,
    renderScale: number,
    dpr: number,
    flipped: boolean,
    scaleMultiplier = 0.5,
  ): void {
    if (!this.currentPose || !this.currentSpec || this.gl.isContextLost()) return;

    this.elapsedSec += dt;
    const t = this.elapsedSec;
    const motion: PuppetMotionProfile = this.currentSpec.motion;

    // Crossfade between consecutive Live2D poses
    if (this.fade < 1) {
      this.fade = Math.min(1, this.fade + dt / 0.3);
      if (this.fade >= 1) this.prevPose = null;
    }

    // Smooth cursor gaze
    const gazeRate = 1 - Math.exp(-dt * 5.2);
    this.cursorSmoothX = lerp(this.cursorSmoothX, this.cursorTargetX, gazeRate);
    this.cursorSmoothY = lerp(this.cursorSmoothY, this.cursorTargetY, gazeRate);

    // Base motion targets
    Object.assign(this.target, REST_PARAMS);
    const fl = motion.float ?? 0.35;
    if (motion.rot !== undefined) this.target.rot = motion.rot;
    if (motion.head !== undefined) this.target.head = motion.head;
    if (motion.lookY !== undefined) this.target.lookY = motion.lookY;
    if (motion.earL !== undefined) this.target.earL = motion.earL;
    if (motion.earR !== undefined) this.target.earR = motion.earR;
    if (motion.ahoge !== undefined) this.target.ahoge = motion.ahoge;
    if (motion.tailBase !== undefined) this.target.tailBase = motion.tailBase;
    if (motion.tailAmp !== undefined) this.target.tailAmp = motion.tailAmp;
    if (motion.tailFreq !== undefined) this.target.tailFreq = motion.tailFreq;

    this.target.shiftY = -fl * 8;
    this.target.hairLift = motion.hairLift ?? 0.08 + fl * 0.38;
    this.target.hairWave = motion.hairWave ?? 1.6 + fl * 1.15;
    this.target.kick = motion.kick ?? fl * 1.1;
    this.target.bob = Math.sin(t * 1.2) * (1.5 + fl * 7.5);
    if (motion.bounce && motion.bounceRate) {
      this.target.bob -= Math.abs(Math.sin(t * motion.bounceRate * 0.72 * Math.PI)) * motion.bounce;
    }
    this.target.breath = (motion.breath ?? 1) * (Math.sin(t * 1.5) * 0.5 + 0.5) * 2.2;
    if (motion.squeeze) {
      this.target.squash = motion.squeeze * (Math.sin(t * 2.3) * 0.5 + 0.5);
    }
    if (motion.sway) {
      this.target.head += Math.sin(t * 1.0) * motion.sway;
    }
    if (motion.nodRate && motion.nodSize) {
      this.target.nod = Math.sin(t * motion.nodRate * 0.72 * 6.283) * motion.nodSize;
    }
    if (motion.lookSweep) {
      this.target.lookX = Math.sin(t * 1.35) * motion.lookSweep;
    } else if (!motion.noBlink) {
      // Natural eye & subtle head tracking toward user's cursor
      const lx = flipped ? -this.cursorSmoothX : this.cursorSmoothX;
      this.target.lookX += lx * 0.85;
      this.target.lookY += this.cursorSmoothY * 0.65;
      this.target.head += lx * 0.032;
    }
    if (motion.wobble) {
      this.target.rot += Math.sin(t * 3.8) * motion.wobble;
      this.target.head += Math.sin(t * 4.8) * motion.wobble * 0.6;
    }
    if (motion.shake) {
      this.target.shiftX = Math.sin(t * 42) * motion.shake;
    }

    // Gesture additives (stepped by dt so gestures stay in sync with pause & animationSpeed)
    const dtMs = dt * 1000;
    const add: PuppetParams = { ...REST_PARAMS };
    for (const k of PARAM_KEYS) add[k] = 0;
    this.gestures = this.gestures.filter((g) => {
      g.elapsedMs += dtMs;
      const p = g.elapsedMs / g.ms;
      if (p >= 1) return false;
      g.run(p, add, t);
      return true;
    });

    const smoothRate = 1 - Math.exp(-dt * 5.0);
    for (const k of PARAM_KEYS) {
      this.P[k] = lerp(this.P[k], this.target[k], smoothRate);
    }

    const out: PuppetParams = { ...REST_PARAMS };
    for (const k of PARAM_KEYS) {
      out[k] = this.P[k] + add[k];
    }
    out.ahoge += Math.sin(t * 1.75) * 0.016;
    out.skirt += Math.sin(t * 0.92) * 0.9;
    this.tailPhase = (this.tailPhase + dt * Math.max(0, out.tailFreq) * 0.72 * 6.283) % 6.283;
    out.tailPhase = this.tailPhase;
    out.opacity = clamp(1 + add.opacity, 0, 1);

    // Blink controller
    this.nextBlink -= dt;
    if (this.blinkStage === 0 && this.nextBlink <= 0 && !motion.noBlink) {
      this.blinkStage = 1;
      this.blinkClock = 0;
      this.doubleBlink = Math.random() < 0.18;
      this.nextBlink = rand(2.4, 5.8);
    }
    if (this.blinkStage === 1) {
      this.blinkClock += dt;
      this.blink = clamp(this.blinkClock / 0.075, 0, 1);
      if (this.blinkClock >= 0.12) {
        this.blinkStage = 2;
        this.blinkClock = 0;
      }
    } else if (this.blinkStage === 2) {
      this.blinkClock += dt;
      this.blink = 1 - clamp(this.blinkClock / 0.12, 0, 1);
      if (this.blinkClock >= 0.12) {
        if (this.doubleBlink) {
          this.doubleBlink = false;
          this.blinkStage = 1;
          this.blinkClock = 0;
        } else {
          this.blinkStage = 0;
        }
      }
    } else {
      this.blink = 0;
    }

    // Subtle organic fidgets during sustained holds
    this.nextFidget -= dt;
    if (this.nextFidget <= 0 && !motion.noBlink) {
      this.nextFidget = rand(5.5, 11.5);
      const pool: PuppetGestureName[] = ['earFlick', 'earFlickL', 'tailSwish', 'pop'];
      this.triggerGesture(pool[(Math.random() * pool.length) | 0]);
    }

    // Draw onto WebGL2 context
    const gl = this.gl;
    const cw = gl.canvas.width;
    const ch = gl.canvas.height;
    gl.viewport(0, 0, cw, ch);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.uTex, 0);

    const effScale = renderScale * scaleMultiplier;
    this.lastAnchorX = anchorXCss;
    this.lastAnchorY = anchorYCss;
    this.lastScale = effScale;
    this.lastFlipped = flipped;

    this.setViewMatrix(cw, ch, anchorXCss * dpr, anchorYCss * dpr, effScale * dpr, flipped, out);

    if (this.prevPose && this.fade < 1) {
      this.deformBody(this.prevPose, out, t);
      const fading = out.opacity * clamp((1 - this.fade) * 2.2, 0, 1);
      this.drawMesh(this.prevPose.body, this.prevPose.texture, fading);
      if (this.prevPose.tail) {
        this.deformTail(this.prevPose, out);
        this.drawMesh(this.prevPose.tail, this.prevPose.tail.texture, fading);
      }
    }

    this.deformBody(this.currentPose, out, t);
    const showing = out.opacity * clamp(this.fade * 1.8, 0, 1);
    this.drawMesh(this.currentPose.body, this.currentPose.texture, showing);
    if (this.currentPose.blink && this.fade >= 1 && this.blink > 0.005) {
      this.drawMesh(this.currentPose.blink, this.currentPose.blink.texture, out.opacity * this.blink);
    }
    if (this.currentPose.tail) {
      this.deformTail(this.currentPose, out);
      this.drawMesh(this.currentPose.tail, this.currentPose.tail.texture, showing);
    }
  }

  /** Instant O(1) hit-test & head/body zone classification against the active pose's alpha grid. */
  hitZoneAt(cssX: number, cssY: number): 'none' | 'head' | 'body' {
    const pose = this.currentPose;
    if (!pose || this.lastScale <= 0) return 'none';
    const footY = 632;
    const dx = (cssX - this.lastAnchorX) / this.lastScale;
    const artX = (this.lastFlipped ? -dx : dx) + pose.centerX;
    const artY = (cssY - this.lastAnchorY) / this.lastScale + footY;
    if (artX < -10 || artY < -10 || artX > pose.width + 10 || artY > pose.height + 10) return 'none';
    const probes: [number, number][] = [
      [0, 0],
      [-6, 0],
      [6, 0],
      [0, -6],
      [0, 6],
    ];
    let opaque = false;
    for (const [ox, oy] of probes) {
      if (alphaAt(pose.alpha, artX + ox, artY + oy) > 36) {
        opaque = true;
        break;
      }
    }
    if (!opaque) return 'none';
    return artY <= pose.L.neck[1] ? 'head' : 'body';
  }

  /** Instant O(1) hit-test against the active pose's alpha grid. */
  isOpaqueAt(cssX: number, cssY: number): boolean {
    return this.hitZoneAt(cssX, cssY) !== 'none';
  }

  trimUnused(keepPose?: string): void {
    for (const [name, built] of [...this.cache.entries()]) {
      if (name === keepPose) continue;
      this.cache.delete(name);
      this.freePose(built);
    }
    if (!keepPose) {
      this.currentPose = null;
      this.prevPose = null;
      this.currentSpec = null;
    }
  }

  destroy(): void {
    if (!this.gl.isContextLost()) {
      for (const built of this.cache.values()) {
        this.freePose(built);
      }
      this.gl.deleteProgram(this.program);
    }
    this.cache.clear();
    this.loading.clear();
    this.currentPose = null;
    this.prevPose = null;
    this.currentSpec = null;
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type);
    if (!sh) {
      throw new Error('WebGL2 context lost during puppet createShader');
    }
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(`Puppet shader compile failed: ${gl.getShaderInfoLog(sh)}`);
    }
    return sh;
  }

  private makeTexture(source: ImageBitmap | OffscreenCanvas): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) {
      throw new Error('WebGL2 context lost during puppet createTexture');
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  private async loadPose(poseName: string): Promise<BuiltPose | null> {
    if (this.gl.isContextLost()) return null;
    const existing = this.cache.get(poseName);
    if (existing) {
      existing.lastUsed = performance.now();
      return existing;
    }
    const inflight = this.loading.get(poseName);
    if (inflight) return inflight;

    const info = this.rigManifest?.[poseName];
    if (!info) return null;

    const promise = (async () => {
      const [bodyBmp, blinkBmp, tailBmp, underBmp, cutBmp] = await Promise.all([
        loadBitmap(`rig/${poseName}.webp`),
        info.blink ? loadBitmap(`rig/blink/${poseName}.webp`) : Promise.resolve(null),
        info.tailRect ? loadBitmap(`rig/tail/${poseName}.webp`) : Promise.resolve(null),
        info.tailRect ? loadBitmap(`rig/under/${poseName}.webp`) : Promise.resolve(null),
        info.tailRect ? loadBitmap(`rig/cut/${poseName}.webp`) : Promise.resolve(null),
      ]);
      if (!bodyBmp) throw new Error(`Failed to load rig/${poseName}.webp`);

      try {
        if (this.gl.isContextLost()) {
          return null;
        }
        const built = this.buildPose(poseName, bodyBmp, blinkBmp, tailBmp, underBmp, cutBmp, info);
        this.cache.set(poseName, built);
        this.evictIfNeeded(poseName);
        return built;
      } finally {
        bodyBmp.close();
        blinkBmp?.close();
        tailBmp?.close();
        underBmp?.close();
        cutBmp?.close();
      }
    })();

    this.loading.set(poseName, promise);
    try {
      return await promise;
    } finally {
      this.loading.delete(poseName);
    }
  }

  private evictIfNeeded(protectPose: string): void {
    const cur = this.currentPose?.poseName;
    const prev = this.prevPose?.poseName;
    const evictable = [...this.cache.values()]
      .filter((p) => p.poseName !== protectPose && p.poseName !== cur && p.poseName !== prev)
      .sort((a, b) => a.lastUsed - b.lastUsed);

    while (this.cache.size > MAX_CACHED_POSES && evictable.length > 0) {
      const victim = evictable.shift()!;
      this.cache.delete(victim.poseName);
      this.freePose(victim);
    }
  }

  private buildBodyTexture(
    bodyBmp: ImageBitmap,
    cutBmp: ImageBitmap | null,
    underBmp: ImageBitmap | null,
    rect?: [number, number, number, number],
  ): WebGLTexture {
    if (!cutBmp || !rect) return this.makeTexture(bodyBmp);
    const canvas = new OffscreenCanvas(bodyBmp.width, bodyBmp.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bodyBmp, 0, 0);
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(cutBmp, rect[0], rect[1]);
    ctx.globalCompositeOperation = 'source-over';
    if (underBmp) ctx.drawImage(underBmp, rect[0], rect[1]);
    return this.makeTexture(canvas);
  }

  private makeTailLayer(tailBmp: ImageBitmap, info: RigPoseInfo, root: [number, number]): TailLayer | null {
    if (!info.tailRect) return null;
    const gl = this.gl;
    const [x0, y0, w, h] = info.tailRect;
    const step = 6;
    const cols = Math.ceil(w / step) + 1;
    const rows = Math.ceil(h / step) + 1;
    const alpha = buildAlphaGrid(tailBmp);
    const used = new Int32Array(cols * rows).fill(-1);
    const points: number[] = [];
    const indices: number[] = [];
    const edges: [number, number][] = [];

    const vertex = (c: number, r: number): number => {
      const key = r * cols + c;
      if (used[key] < 0) {
        used[key] = points.length / 2;
        points.push(Math.min(c * step, w), Math.min(r * step, h));
      }
      return used[key];
    };

    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < cols - 1; c += 1) {
        let visible = false;
        for (let py = r * step - 2; py <= (r + 1) * step + 2 && !visible; py += 3) {
          for (let px = c * step - 2; px <= (c + 1) * step + 2; px += 3) {
            if (alphaAt(alpha, px, py) > 0) {
              visible = true;
              break;
            }
          }
        }
        if (!visible) continue;
        const a = vertex(c, r);
        const b = vertex(c + 1, r);
        const d = vertex(c, r + 1);
        const e = vertex(c + 1, r + 1);
        indices.push(a, b, d, b, e, d);
        edges.push([a, b], [a, d], [b, e], [d, e]);
      }
    }

    const n = points.length / 2;
    if (!n) return null;
    const rest = new Float32Array(n * 2);
    const uvs = new Float32Array(n * 2);
    for (let i = 0; i < n; i += 1) {
      rest[i * 2] = points[i * 2] + x0;
      rest[i * 2 + 1] = points[i * 2 + 1] + y0;
      uvs[i * 2] = points[i * 2] / w;
      uvs[i * 2 + 1] = points[i * 2 + 1] / h;
    }

    // BFS walk along the tail mesh from the root so curled tails bend cleanly without tearing
    let start = 0;
    let best = Infinity;
    for (let i = 0; i < n; i += 1) {
      const d = Math.hypot(rest[i * 2] - root[0], rest[i * 2 + 1] - root[1]);
      if (d < best) {
        best = d;
        start = i;
      }
    }
    const links: number[][] = Array.from({ length: n }, () => []);
    for (const [a, b] of edges) {
      links[a].push(b);
      links[b].push(a);
    }
    const walked = new Float32Array(n).fill(Infinity);
    const queue = [start];
    walked[start] = 0;
    for (let head = 0; head < queue.length; head += 1) {
      const i = queue[head];
      for (const j of links[i]) {
        if (walked[j] === Infinity) {
          walked[j] = walked[i] + step;
          queue.push(j);
        }
      }
    }
    let longest = 1;
    for (let i = 0; i < n; i += 1) {
      if (walked[i] !== Infinity && walked[i] > longest) longest = walked[i];
    }
    const along = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      along[i] = walked[i] === Infinity ? 1 : walked[i] / longest;
    }

    const positionBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, rest.byteLength, gl.DYNAMIC_DRAW);

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.enableVertexAttribArray(this.aPosition);
    gl.vertexAttribPointer(this.aPosition, 2, gl.FLOAT, false, 0, 0);

    const uvBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.aUv);
    gl.vertexAttribPointer(this.aUv, 2, gl.FLOAT, false, 0, 0);

    const indexBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    return {
      vao,
      uvBuffer,
      indexBuffer,
      positionBuffer,
      count: indices.length,
      rest,
      pos: new Float32Array(n * 2),
      n,
      along,
      root: [rest[start * 2], rest[start * 2 + 1]],
      texture: this.makeTexture(tailBmp),
    };
  }

  private buildPose(
    poseName: string,
    bodyBmp: ImageBitmap,
    blinkBmp: ImageBitmap | null,
    tailBmp: ImageBitmap | null,
    underBmp: ImageBitmap | null,
    cutBmp: ImageBitmap | null,
    info: RigPoseInfo,
  ): BuiltPose {
    const gl = this.gl;
    const width = bodyBmp.width;
    const height = bodyBmp.height;
    const centerX = info.eyes ? (info.eyes[0][0] + info.eyes[1][0]) / 2 : width / 2;
    const alpha = buildAlphaGrid(bodyBmp);
    const cols = Math.ceil(width / CELL) + 1;
    const rows = Math.ceil(height / CELL) + 1;
    const used = new Int32Array(cols * rows).fill(-1);
    const restList: number[] = [];
    const cellIndices: [number, number, number, number, number, number][] = [];

    const vertex = (c: number, r: number): number => {
      const key = r * cols + c;
      if (used[key] < 0) {
        used[key] = restList.length / 2;
        restList.push(Math.min(c * CELL, width), Math.min(r * CELL, height));
      }
      return used[key];
    };

    for (let r = 0; r < rows - 1; r += 1) {
      for (let c = 0; c < cols - 1; c += 1) {
        if (!cellVisible(alpha, c * CELL, r * CELL)) continue;
        const a = vertex(c, r);
        const b = vertex(c + 1, r);
        const d = vertex(c, r + 1);
        const e = vertex(c + 1, r + 1);
        cellIndices.push([a, b, d, e, c * CELL, r * CELL]);
      }
    }

    const rest = new Float32Array(restList);
    const n = rest.length / 2;
    const uvs = new Float32Array(n * 2);
    for (let i = 0; i < n; i += 1) {
      uvs[i * 2] = rest[i * 2] / width;
      uvs[i * 2 + 1] = rest[i * 2 + 1] / height;
    }

    const positionBuffer = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, rest.byteLength, gl.DYNAMIC_DRAW);

    const makeBuffers = (uvData: Float32Array, indices: number[]): MeshBuffers => {
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.enableVertexAttribArray(this.aPosition);
      gl.vertexAttribPointer(this.aPosition, 2, gl.FLOAT, false, 0, 0);

      const uvBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, uvData, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(this.aUv);
      gl.vertexAttribPointer(this.aUv, 2, gl.FLOAT, false, 0, 0);

      const indexBuffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      return { vao, uvBuffer, indexBuffer, count: indices.length };
    };

    const allIndices: number[] = [];
    for (const [a, b, d, e] of cellIndices) {
      allIndices.push(a, b, d, b, e, d);
    }
    const body = makeBuffers(uvs, allIndices);

    let blink: (MeshBuffers & { texture: WebGLTexture }) | null = null;
    if (blinkBmp && info.blink) {
      const [bx, by] = info.blink;
      const bw = blinkBmp.width;
      const bh = blinkBmp.height;
      const blinkUv = new Float32Array(n * 2);
      for (let i = 0; i < n; i += 1) {
        blinkUv[i * 2] = (rest[i * 2] - bx) / bw;
        blinkUv[i * 2 + 1] = (rest[i * 2 + 1] - by) / bh;
      }
      const blinkIndices: number[] = [];
      for (const [a, b, d, e, x, y] of cellIndices) {
        if (x + CELL > bx && x < bx + bw && y + CELL > by && y < by + bh) {
          blinkIndices.push(a, b, d, b, e, d);
        }
      }
      blink = { ...makeBuffers(blinkUv, blinkIndices), texture: this.makeTexture(blinkBmp) };
    }

    const L = this.computeLandmarks(info, width);
    const W = this.bindWeights(rest, n, L);
    const tail = tailBmp && info.tail && info.tail.length > 0 ? this.makeTailLayer(tailBmp, info, info.tail[0]) : null;

    return {
      poseName,
      width,
      height,
      centerX,
      alpha,
      rest,
      pos: new Float32Array(n * 2),
      n,
      positionBuffer,
      body,
      blink,
      tail,
      texture: this.buildBodyTexture(bodyBmp, tail ? cutBmp : null, underBmp, info.tailRect),
      L,
      W,
      lastUsed: performance.now(),
    };
  }

  private computeLandmarks(info: RigPoseInfo, width: number): Landmarks {
    const eyes = info.eyes ?? [
      [width / 2 - 50, 240],
      [width / 2 + 50, 240],
    ];
    const mx = (eyes[0][0] + eyes[1][0]) / 2;
    const my = (eyes[0][1] + eyes[1][1]) / 2;
    const gap = Math.max(50, Math.hypot(eyes[1][0] - eyes[0][0], eyes[1][1] - eyes[0][1]));
    const ux = (eyes[1][0] - eyes[0][0]) / gap;
    const uy = (eyes[1][1] - eyes[0][1]) / gap;
    const neck: [number, number] = [mx - uy * gap * 0.78, my + ux * gap * 0.78];
    const crown: [number, number] = [mx + uy * gap * 0.5, my - ux * gap * 0.5];
    const earPivot = (tip?: [number, number]): [number, number] | null =>
      tip ? [tip[0] + (crown[0] - tip[0]) * 0.44, tip[1] + (crown[1] - tip[1]) * 0.44] : null;

    return {
      mx,
      my,
      gap,
      neck,
      crown,
      earL: info.earL ?? null,
      earR: info.earR ?? null,
      earPivotL: earPivot(info.earL),
      earPivotR: earPivot(info.earR),
      ahoge: info.ahoge ?? null,
      ahogeRoot: info.ahoge ? [info.ahoge[0], info.ahoge[1] + 58] : null,
    };
  }

  private bindWeights(rest: Float32Array, n: number, L: Landmarks): Weights {
    const ch = () => new Float32Array(n);
    const W: Weights = {
      head: ch(),
      face: ch(),
      back: ch(),
      earL: ch(),
      earR: ch(),
      ahoge: ch(),
      hairL: ch(),
      hairR: ch(),
      skirt: ch(),
      legL: ch(),
      legR: ch(),
      chest: ch(),
      spine: ch(),
    };
    const { mx, my, gap, neck, crown } = L;
    const axis = (
      x: number,
      y: number,
      px: number,
      py: number,
      tx: number,
      ty: number,
      near: number,
      far: number,
      half: number,
    ): number => {
      const dx = tx - px;
      const dy = ty - py;
      const len = Math.hypot(dx, dy) || 1;
      const ax = dx / len;
      const ay = dy / len;
      const qx = x - px;
      const qy = y - py;
      const t = (qx * ax + qy * ay) / len;
      const perp = Math.abs(qx * -ay + qy * ax);
      return smooth(near, far, t) * smooth(half * 1.35, half, perp);
    };

    for (let i = 0; i < n; i += 1) {
      const x = rest[i * 2];
      const y = rest[i * 2 + 1];
      W.head[i] = 1 - smooth(neck[1] - 22, neck[1] + 23 + 0.22 * Math.abs(x - neck[0]), y);
      W.face[i] = gauss(x, y, mx, my + gap * 0.1, gap, gap * 0.66);
      W.back[i] = smooth(gap * 1.25, gap * 1.95, Math.hypot(x - crown[0], y - crown[1])) * smooth(neck[1] + 8, neck[1] - 85, y);
      if (L.earL && L.earPivotL) {
        W.earL[i] = axis(x, y, L.earPivotL[0], L.earPivotL[1], L.earL[0], L.earL[1], -0.1, 0.55, gap * 0.48);
      }
      if (L.earR && L.earPivotR) {
        W.earR[i] = axis(x, y, L.earPivotR[0], L.earPivotR[1], L.earR[0], L.earR[1], -0.1, 0.55, gap * 0.48);
      }
      if (L.ahoge && L.ahogeRoot && y < L.ahogeRoot[1] + 2 && Math.abs(x - L.ahoge[0]) < 56) {
        W.ahoge[i] = smooth(4, 60, Math.hypot(x - L.ahogeRoot[0], y - L.ahogeRoot[1]));
      }
      const torso = gauss(x, y, mx, neck[1] + 100, gap * 0.95, gap * 1.1);
      W.hairL[i] = smooth(neck[1] - 115, neck[1] + 85, y) * smooth(mx - gap * 0.42, mx - gap * 1.2, x) * (1 - torso) * smooth(560, 500, y);
      W.hairR[i] = smooth(neck[1] - 115, neck[1] + 85, y) * smooth(mx + gap * 0.42, mx + gap * 1.2, x) * (1 - torso) * smooth(560, 500, y);
      W.skirt[i] = smooth(430, 515, y) * smooth(575, 530, y);
      const legs = smooth(505, 600, y);
      W.legL[i] = x < mx ? legs : 0;
      W.legR[i] = x >= mx ? legs : 0;
      W.chest[i] = gauss(x, y, mx, neck[1] + 65, gap * 0.8, gap * 0.52);
      W.spine[i] = smooth(495, 360, y);
    }
    return W;
  }

  private deformBody(pose: BuiltPose, P: PuppetParams, t: number): void {
    const { rest, pos, n, W, L, height, centerX } = pose;
    const q = { x: 0, y: 0 };
    const liftFar = P.hairLift * 15;
    const spreadFar = P.hairLift * 9;
    const { neck, mx } = L;

    for (let i = 0; i < n; i += 1) {
      q.x = rest[i * 2];
      q.y = rest[i * 2 + 1];
      const hl = W.hairL[i];
      const hr = W.hairR[i];
      if (hl) {
        q.x += hl * (P.hairSwayL + P.hairWave * Math.sin(q.y * 0.021 + t * 0.92) + P.hairWave * 0.5 * Math.sin(q.y * 0.047 - t * 0.64) - spreadFar);
        q.y -= hl * (liftFar + P.hairWave * 0.35 * Math.sin(q.x * 0.03 + t * 0.72));
      }
      if (hr) {
        q.x += hr * (P.hairSwayR + P.hairWave * Math.sin(q.y * 0.023 + t * 0.84 + 1.6) + P.hairWave * 0.5 * Math.sin(q.y * 0.05 - t * 0.56 + 2.2) + spreadFar);
        q.y -= hr * (liftFar + P.hairWave * 0.35 * Math.sin(q.x * 0.03 + t * 0.68 + 1));
      }
      if (W.earL[i] && L.earPivotL) rotateAround(q, L.earPivotL[0], L.earPivotL[1], P.earL * W.earL[i]);
      if (W.earR[i] && L.earPivotR) rotateAround(q, L.earPivotR[0], L.earPivotR[1], P.earR * W.earR[i]);
      if (W.ahoge[i] && L.ahogeRoot) rotateAround(q, L.ahogeRoot[0], L.ahogeRoot[1], P.ahoge * W.ahoge[i]);
      if (W.skirt[i]) {
        q.x += W.skirt[i] * P.skirt;
        q.y -= W.skirt[i] * P.hairLift * 3;
      }
      if (W.legL[i]) q.x += W.legL[i] * P.kick * Math.sin(t * 3.6);
      if (W.legR[i]) q.x += W.legR[i] * P.kick * Math.sin(t * 3.6 + Math.PI);
      if (W.chest[i]) q.y -= W.chest[i] * P.breath;
      if (W.face[i]) {
        q.x += W.face[i] * P.lookX * 6;
        q.y += W.face[i] * P.lookY * 4;
      }
      if (W.back[i]) {
        q.x -= W.back[i] * P.lookX * 3;
        q.y -= W.back[i] * P.lookY * 1.8;
      }
      if (W.head[i]) {
        rotateAround(q, neck[0], neck[1], P.head * W.head[i]);
        q.y += W.head[i] * P.nod;
      }
      if (W.spine[i]) rotateAround(q, mx, 490, P.lean * W.spine[i]);
      q.x = mx + (q.x - mx) * (1 - P.squash * 0.55);
      q.y = height + (q.y - height) * (1 + P.squash);
      // Store centered around x=0 (eyes midpoint) and foot at y=632
      pos[i * 2] = q.x - centerX;
      pos[i * 2 + 1] = q.y;
    }

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, pose.positionBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);
  }

  private deformTail(pose: BuiltPose, P: PuppetParams): void {
    const tail = pose.tail;
    if (!tail) return;
    const { rest, pos, n, along, root } = tail;
    const { L, height, centerX } = pose;
    const q = { x: 0, y: 0 };
    const followX = smooth(430, 515, root[1]) * smooth(575, 530, root[1]) * P.skirt;

    for (let i = 0; i < n; i += 1) {
      q.x = rest[i * 2];
      q.y = rest[i * 2 + 1];
      const u = along[i];
      const wave = P.tailAmp * Math.sin(P.tailPhase - u * 3.2);
      rotateAround(q, root[0], root[1], (wave * 0.72 + P.tailBase + P.tailSpring) * u * (0.35 + u * 0.65));
      q.x += followX;
      q.x = L.mx + (q.x - L.mx) * (1 - P.squash * 0.55);
      q.y = height + (q.y - height) * (1 + P.squash);
      pos[i * 2] = q.x - centerX;
      pos[i * 2 + 1] = q.y;
    }

    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, tail.positionBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos);
  }

  private setViewMatrix(
    cw: number,
    ch: number,
    anchorXPx: number,
    anchorYPx: number,
    scalePx: number,
    flipped: boolean,
    P: PuppetParams,
  ): void {
    // Vertices are in art pixels centered at x=0, with soles at y=632.
    // Rotate around torso pivot (0, 420), then anchor (0, 632) cleanly to (anchorXPx, anchorYPx).
    const pivotY = 420;
    const footY = 632;
    const flipSign = flipped ? -1 : 1;
    const c = Math.cos(P.rot);
    const s = Math.sin(P.rot);
    const sx = scalePx * flipSign;
    const sy = scalePx;

    const ox = anchorXPx + P.shiftX * scalePx;
    const oy = anchorYPx - (footY - pivotY) * scalePx + (P.bob + P.shiftY) * scalePx;

    const m = this.viewMatrix;
    // Column-major mat3 mapping art (x, y, 1) -> NDC (-1..1, -1..1)
    m[0] = (c * sx * 2) / cw;
    m[1] = (-s * sx * 2) / ch;
    m[2] = 0;
    m[3] = (-s * sy * 2) / cw;
    m[4] = (-c * sy * 2) / ch;
    m[5] = 0;
    m[6] = ((ox + s * pivotY * sy) * 2) / cw - 1;
    m[7] = 1 - ((oy - c * pivotY * sy) * 2) / ch;
    m[8] = 1;
    this.gl.uniformMatrix3fv(this.uView, false, m);
  }

  private drawMesh(mesh: MeshBuffers, texture: WebGLTexture, opacity: number): void {
    if (opacity <= 0.002 || !mesh.count) return;
    const gl = this.gl;
    gl.uniform1f(this.uOpacity, opacity);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);
  }

  private freePose(pose: BuiltPose): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    gl.deleteTexture(pose.texture);
    gl.deleteBuffer(pose.positionBuffer);
    for (const mesh of [pose.body, pose.blink]) {
      if (!mesh) continue;
      gl.deleteBuffer(mesh.uvBuffer);
      gl.deleteBuffer(mesh.indexBuffer);
      gl.deleteVertexArray(mesh.vao);
    }
    if (pose.blink) gl.deleteTexture(pose.blink.texture);
    if (pose.tail) {
      gl.deleteTexture(pose.tail.texture);
      gl.deleteBuffer(pose.tail.positionBuffer);
      gl.deleteBuffer(pose.tail.uvBuffer);
      gl.deleteBuffer(pose.tail.indexBuffer);
      gl.deleteVertexArray(pose.tail.vao);
    }
  }
}
