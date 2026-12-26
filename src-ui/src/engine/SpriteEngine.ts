import type { ActionDef, ActionManifest } from '../types';
import { assetUrl } from '../bridge/hostBridge';
import {
  clampAnimationSpeed,
  DEFAULT_ANIMATION_SPEED,
  normalizeSpriteAction,
  resolveNaturalPuppetDurationMs,
} from './animationTiming';
import { getPuppetSpec, PUPPET_ACTION_DEFS, type PuppetActionSpec, type PuppetGestureName } from './puppetCatalog';
import { PuppetRenderer } from './PuppetRenderer';

type PlayMode = 'once' | 'loop' | 'hold';
export type PetHitZone = 'none' | 'head' | 'body';

export interface SpriteEngineContextEvent {
  kind: 'lost' | 'restored' | 'recoveryFailed';
  detail?: string;
}

export interface SpriteEngineOptions {
  force2d?: boolean;
  onContextEvent?: (event: SpriteEngineContextEvent) => void;
}

interface LoadedAction {
  action: ActionDef;
  bitmaps: ImageBitmap[];
  textures: (WebGLTexture | null)[];
  lastUsed: number;
}

const PINNED_ID = 'idle_breathe';
const MAX_HOT_CACHE = 2; // Pinned idle + up to 2 hot actions keeps VRAM lean even at 2x HD
const HIT_SCALE = 0.25;

const VERT_SRC = `#version 300 es
precision highp float;
in vec2 a_pos;
in vec2 a_uv;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// Crisp mipmapped sampling + subtle Contrast Adaptive Sharpening (CAS) in premultiplied space
const FRAG_SRC = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform vec4 u_uvClamp; // minU, minV, maxU, maxV
uniform float u_sharpen;
in vec2 v_uv;
out vec4 outColor;

vec4 sampleClamped(vec2 uv) {
  return texture(u_tex, clamp(uv, u_uvClamp.xy, u_uvClamp.zw));
}

void main() {
  vec4 c = sampleClamped(v_uv);
  if (c.a < 0.002) {
    outColor = vec4(0.0);
    return;
  }
  if (u_sharpen <= 0.001) {
    outColor = c;
    return;
  }
  vec4 n = sampleClamped(v_uv + vec2(0.0, -u_texel.y));
  vec4 s = sampleClamped(v_uv + vec2(0.0,  u_texel.y));
  vec4 w = sampleClamped(v_uv + vec2(-u_texel.x, 0.0));
  vec4 e = sampleClamped(v_uv + vec2( u_texel.x, 0.0));

  // Unsharp mask weighted by alpha so transparent boundaries stay smooth without halos
  vec3 avgRgb = (n.rgb + s.rgb + w.rgb + e.rgb) * 0.25;
  float avgA = (n.a + s.a + w.a + e.a) * 0.25;
  vec3 sharpRgb = c.rgb + (c.rgb - avgRgb) * u_sharpen;
  float sharpA = clamp(c.a + (c.a - avgA) * (u_sharpen * 0.55), 0.0, 1.0);
  // Keep premultiplied invariant: rgb <= alpha
  sharpRgb = clamp(sharpRgb, vec3(0.0), vec3(sharpA));
  outColor = vec4(sharpRgb, sharpA);
}
`;

class WebGLSpriteRenderer {
  readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vao: WebGLVertexArrayObject;
  private vbo: WebGLBuffer;
  private uTexLoc: WebGLUniformLocation | null;
  private uTexelLoc: WebGLUniformLocation | null;
  private uUvClampLoc: WebGLUniformLocation | null;
  private uSharpenLoc: WebGLUniformLocation | null;
  private maxAniso = 1;
  private anisoExt: EXT_texture_filter_anisotropic | null = null;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    });
    if (!gl || gl.isContextLost()) throw new Error('WebGL2 unavailable');
    this.gl = gl;

    this.anisoExt = gl.getExtension('EXT_texture_filter_anisotropic');
    if (this.anisoExt) {
      this.maxAniso = Math.min(8, gl.getParameter(this.anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1);
    }

    const vs = this.compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = this.compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    const prog = gl.createProgram();
    if (!prog) throw new Error('WebGL2 context lost during createProgram');
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`Shader link failed: ${gl.getProgramInfoLog(prog)}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    this.program = prog;

    this.uTexLoc = gl.getUniformLocation(prog, 'u_tex');
    this.uTexelLoc = gl.getUniformLocation(prog, 'u_texel');
    this.uUvClampLoc = gl.getUniformLocation(prog, 'u_uvClamp');
    this.uSharpenLoc = gl.getUniformLocation(prog, 'u_sharpen');

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) throw new Error('WebGL2 context lost during buffer init');
    this.vao = vao;
    this.vbo = vbo;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(24), gl.DYNAMIC_DRAW);

    const posLoc = gl.getAttribLocation(prog, 'a_pos');
    const uvLoc = gl.getAttribLocation(prog, 'a_uv');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(uvLoc);
    gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);
    gl.bindVertexArray(null);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private compile(type: number, src: string): WebGLShader {
    const gl = this.gl;
    const sh = gl.createShader(type);
    if (!sh) throw new Error('WebGL2 context lost during createShader');
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(sh)}`);
    }
    return sh;
  }

  uploadTexture(bmp: ImageBitmap): WebGLTexture | null {
    const gl = this.gl;
    if (gl.isContextLost()) return null;
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.anisoExt && this.maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, this.anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, this.maxAniso);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  deleteTexture(tex: WebGLTexture | null): void {
    if (tex && !this.gl.isContextLost()) this.gl.deleteTexture(tex);
  }

  destroy(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.vbo);
    gl.deleteProgram(this.program);
  }

  clear(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  drawFrame(
    tex: WebGLTexture,
    texW: number,
    texH: number,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    destX: number,
    destY: number,
    destW: number,
    destH: number,
    flipped: boolean,
    sharpenStrength: number,
  ): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    const cw = gl.canvas.width;
    const ch = gl.canvas.height;
    gl.viewport(0, 0, cw, ch);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    // Pixel-snap destination quad to physical pixels for zero sub-pixel softness
    const x0Px = Math.round(destX);
    const y0Px = Math.round(destY);
    const x1Px = Math.round(destX + destW);
    const y1Px = Math.round(destY + destH);

    const x0 = (x0Px / cw) * 2 - 1;
    const x1 = (x1Px / cw) * 2 - 1;
    const y0 = 1 - (y0Px / ch) * 2;
    const y1 = 1 - (y1Px / ch) * 2;

    const uMin = sx / texW;
    const uMax = (sx + sw) / texW;
    const vMin = sy / texH;
    const vMax = (sy + sh) / texH;

    const uL = flipped ? uMax : uMin;
    const uR = flipped ? uMin : uMax;

    const verts = new Float32Array([
      x0, y0, uL, vMin,
      x1, y0, uR, vMin,
      x0, y1, uL, vMax,
      x0, y1, uL, vMax,
      x1, y0, uR, vMin,
      x1, y1, uR, vMax,
    ]);

    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.uTexLoc, 0);
    // Texel step in destination-pixel space so sharpen radius adapts cleanly to any zoom
    const stepU = (sw / Math.max(1, x1Px - x0Px)) / texW;
    const stepV = (sh / Math.max(1, y1Px - y0Px)) / texH;
    gl.uniform2f(this.uTexelLoc, stepU, stepV);
    gl.uniform4f(this.uUvClampLoc, uMin + 0.5 / texW, vMin + 0.5 / texH, uMax - 0.5 / texW, vMax - 0.5 / texH);
    gl.uniform1f(this.uSharpenLoc, sharpenStrength);

    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }
}

export class SpriteEngine {
  private manifest: ActionManifest | null = null;
  private actionMap = new Map<string, ActionDef>();
  private cache = new Map<string, LoadedAction>();
  private loading = new Map<string, Promise<LoadedAction>>();

  private canvas: HTMLCanvasElement;
  private glRenderer: WebGLSpriteRenderer | null = null;
  private puppet: PuppetRenderer | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private hitCanvas: HTMLCanvasElement;
  private hitCtx: CanvasRenderingContext2D;

  private cssWidth = 520;
  private cssHeight = 460;
  private dpr = 1;
  private renderScale = 0.82;
  private playbackSpeed = DEFAULT_ANIMATION_SPEED;
  private anchorX = 260;
  private anchorY = 446;

  private current: LoadedAction | null = null;
  private activePuppetSpec: PuppetActionSpec | null = null;
  private puppetElapsedMs = 0;
  private playSeq = 0;
  private currentMode: PlayMode = 'loop';
  private flipped = false;
  private holding = false;
  private frameFloat = 0;
  private lastDrawnFrame = -1;
  private lastDrawnActionId = '';
  private lastDrawnFlipped = false;
  private paused = false;
  private hidden = false;
  private rafId = 0;
  private lastTs = 0;
  private idleTrimTimer: number | null = null;
  private onContextEvent?: (event: SpriteEngineContextEvent) => void;
  private webglListenersAttached = false;
  private contextLost = false;
  private destroyed = false;
  private recoveryEpoch = 0;
  private restoreTimer: number | null = null;
  private pendingResume: {
    actionId: string;
    mode: PlayMode;
    flipped: boolean;
    onComplete: (() => void) | null;
  } | null = null;

  private onCompleteCb: (() => void) | null = null;

  private readonly handleContextLost = (e: Event): void => {
    // Calling preventDefault() tells Chromium to restore the WebGL2 context once the GPU recovers,
    // instead of permanently replacing the canvas with the opaque white "Sad Canvas" placeholder.
    e.preventDefault();
    this.enterContextLost('webglcontextlost');
  };

  private readonly handleContextRestored = (): void => {
    void this.recoverFromContextLoss();
  };

  constructor(canvas: HTMLCanvasElement, options: SpriteEngineOptions = {}) {
    this.canvas = canvas;
    this.onContextEvent = options.onContextEvent;
    if (!options.force2d) {
      try {
        this.glRenderer = new WebGLSpriteRenderer(canvas);
        this.puppet = new PuppetRenderer(this.glRenderer.gl);
        this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
        this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);
        this.webglListenersAttached = true;
      } catch {
        this.glRenderer = null;
        this.puppet = null;
      }
    }
    if (!this.glRenderer) {
      const ctx = canvas.getContext('2d', { alpha: true });
      if (!ctx) throw new Error('Neither WebGL2 nor 2D Canvas is available');
      this.ctx2d = ctx;
    }

    this.hitCanvas = document.createElement('canvas');
    const hitCtx = this.hitCanvas.getContext('2d', { willReadFrequently: true });
    if (!hitCtx) throw new Error('Hit-test 2D context unavailable');
    this.hitCtx = hitCtx;

    this.resize(this.cssWidth, this.cssHeight);
  }

  getRendererMode(): 'webgl2' | '2d' {
    return this.ctx2d ? '2d' : 'webgl2';
  }

  async init(): Promise<ActionManifest> {
    const res = await fetch(assetUrl(`manifest.json?t=${Date.now()}`));
    if (!res.ok) throw new Error(`Failed to fetch manifest.json (${res.status})`);
    const manifest = (await res.json()) as ActionManifest;
    this.actionMap.clear();
    manifest.actions = manifest.actions.map((raw) => {
      const normalized = normalizeSpriteAction(raw);
      this.actionMap.set(normalized.id, normalized);
      return normalized;
    });

    // Load Live2D puppet rig manifest (51 dynamic poses) alongside the 100 sprite actions
    if (this.puppet) {
      try {
        await this.puppet.init();
        for (const pa of PUPPET_ACTION_DEFS) {
          this.actionMap.set(pa.id, pa);
          manifest.actions.push(pa);
        }
      } catch {
        // Non-fatal: keep running smoothly with the 100 sprite actions if rig assets are absent
      }
    }
    this.manifest = manifest;

    const idle = this.actionMap.get(PINNED_ID) || manifest.actions[0];
    if (idle) {
      const loaded = await this.loadAction(idle.id);
      this.current = loaded;
      this.activePuppetSpec = null;
      this.currentMode = 'loop';
      this.frameFloat = 0;
      this.drawCurrentFrame(true);
    }
    this.syncLoopState();
    return manifest;
  }

  getManifest(): ActionManifest | null {
    return this.manifest;
  }

  getAction(id: string): ActionDef | undefined {
    return this.actionMap.get(id);
  }

  getCurrentActionId(): string {
    return this.activePuppetSpec?.id ?? this.current?.action.id ?? '';
  }

  getCachedCount(): number {
    return this.cache.size + (this.puppet?.getCachedCount() ?? 0);
  }

  /** Feed cursor position in canvas CSS coordinates for smooth Live2D gaze tracking. */
  setCursor(cssX: number, cssY: number, insideWindow: boolean): void {
    if (!this.puppet) return;
    const faceY = this.anchorY - 210 * this.renderScale;
    const nx = (cssX - this.anchorX) / 220;
    const ny = (cssY - faceY) / 180;
    this.puppet.setCursorLook(nx, ny, insideWindow);
  }

  getAnchor(): { x: number; y: number } {
    return { x: this.anchorX, y: this.anchorY };
  }

  getScale(): number {
    return this.renderScale;
  }

  getPlaybackSpeed(): number {
    return this.playbackSpeed;
  }

  setPlaybackSpeed(speed: number): void {
    this.playbackSpeed = clampAnimationSpeed(speed);
  }

  setScale(scale: number): void {
    this.renderScale = Math.max(0.4, Math.min(1.4, scale));
    if (this.contextLost) return;
    if (this.activePuppetSpec && this.puppet && !this.hidden) {
      this.puppet.stepAndDraw(0, this.anchorX, this.anchorY, this.renderScale, this.dpr, this.flipped);
    } else {
      this.drawCurrentFrame(true);
    }
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) {
      this.lastTs = performance.now();
    }
    this.syncLoopState();
  }

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    if (hidden) {
      this.glRenderer?.clear();
      this.ctx2d?.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.hitCtx.clearRect(0, 0, this.hitCanvas.width, this.hitCanvas.height);
    } else if (!this.contextLost) {
      this.lastTs = performance.now();
      if (this.activePuppetSpec && this.puppet) {
        this.puppet.stepAndDraw(0, this.anchorX, this.anchorY, this.renderScale, this.dpr, this.flipped);
      } else {
        this.drawCurrentFrame(true);
      }
    }
    this.syncLoopState();
  }

  resize(cssWidth: number, cssHeight: number, footMarginBottom = 14): void {
    this.cssWidth = cssWidth;
    this.cssHeight = cssHeight;
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(cssWidth * this.dpr);
    this.canvas.height = Math.round(cssHeight * this.dpr);
    this.canvas.style.width = `${cssWidth}px`;
    this.canvas.style.height = `${cssHeight}px`;

    this.hitCanvas.width = Math.max(1, Math.round(cssWidth * HIT_SCALE));
    this.hitCanvas.height = Math.max(1, Math.round(cssHeight * HIT_SCALE));

    this.anchorX = Math.round(cssWidth / 2);
    this.anchorY = Math.round(cssHeight - footMarginBottom);
    if (this.contextLost) return;
    if (this.activePuppetSpec && this.puppet && !this.hidden) {
      this.puppet.stepAndDraw(0, this.anchorX, this.anchorY, this.renderScale, this.dpr, this.flipped);
    } else {
      this.drawCurrentFrame(true);
    }
  }

  async preload(actionId: string): Promise<void> {
    if (this.contextLost || !this.actionMap.has(actionId)) return;
    const puppetSpec = getPuppetSpec(actionId);
    if (puppetSpec && this.puppet) {
      await this.puppet.preloadPose(puppetSpec.pose);
      return;
    }
    try {
      await this.loadAction(actionId);
    } catch {
      /* ignore speculative preload errors */
    }
  }

  async play(
    actionId: string,
    options: {
      mode?: PlayMode;
      flipped?: boolean;
      onComplete?: () => void;
    } = {},
  ): Promise<boolean> {
    if (!this.actionMap.has(actionId)) return false;
    if (this.contextLost) {
      const act = this.actionMap.get(actionId);
      this.pendingResume = {
        actionId,
        mode: options.mode ?? (act?.loop ? 'loop' : 'once'),
        flipped: Boolean(options.flipped),
        onComplete: options.onComplete ?? null,
      };
      return false;
    }
    const seq = ++this.playSeq;

    const puppetSpec = getPuppetSpec(actionId);
    if (puppetSpec && this.puppet) {
      let ok = false;
      try {
        ok = await this.puppet.activate(puppetSpec);
      } catch {
        if (this.glRenderer?.gl.isContextLost()) {
          this.enterContextLost('gl.isContextLost during puppet.activate');
        }
        return false;
      }
      if (!ok || seq !== this.playSeq || this.contextLost) return false;
      this.activePuppetSpec = puppetSpec;
      this.current = null;
      this.currentMode = options.mode ?? 'once';
      this.flipped = Boolean(options.flipped);
      this.holding = this.currentMode === 'hold';
      this.puppetElapsedMs = 0;
      this.onCompleteCb = options.onComplete ?? null;
      this.lastTs = performance.now();
      if (!this.hidden) {
        this.puppet.stepAndDraw(0.016, this.anchorX, this.anchorY, this.renderScale, this.dpr, this.flipped);
      }
      this.syncLoopState();
      this.scheduleIdleTrim(actionId);
      return true;
    }

    let loaded: LoadedAction;
    try {
      loaded = await this.loadAction(actionId);
    } catch {
      if (this.contextLost || this.glRenderer?.gl.isContextLost()) {
        if (!this.contextLost) this.enterContextLost('gl.isContextLost during loadAction');
        this.pendingResume = {
          actionId,
          mode: options.mode ?? (this.actionMap.get(actionId)?.loop ? 'loop' : 'once'),
          flipped: Boolean(options.flipped),
          onComplete: options.onComplete ?? null,
        };
      }
      return false;
    }
    if (seq !== this.playSeq || this.contextLost) return false;
    this.activePuppetSpec = null;
    this.current = loaded;
    this.currentMode = options.mode ?? (loaded.action.loop ? 'loop' : 'once');
    this.flipped = Boolean(options.flipped);
    this.holding = this.currentMode === 'hold';
    this.frameFloat = 0;
    this.onCompleteCb = options.onComplete ?? null;
    this.lastTs = performance.now();
    this.drawCurrentFrame(true);
    this.syncLoopState();
    this.scheduleIdleTrim(actionId);
    return true;
  }

  releaseHold(onComplete?: () => void): void {
    this.holding = false;
    if (onComplete) {
      this.onCompleteCb = onComplete;
    }
    if (this.currentMode === 'hold') {
      this.currentMode = 'once';
    }
    if (this.activePuppetSpec) {
      const targetDurationMs = resolveNaturalPuppetDurationMs(this.activePuppetSpec.durationMs);
      this.puppetElapsedMs = Math.max(this.puppetElapsedMs, targetDurationMs - 260);
    }
  }

  /** Trigger a subtle tactile Live2D gesture (e.g., ear flick / squish) on the active puppet pose. */
  triggerPuppetGesture(name: PuppetGestureName): boolean {
    if (!this.activePuppetSpec || !this.puppet || this.paused || this.hidden) return false;
    this.puppet.triggerGesture(name);
    return true;
  }

  /** Extend the remaining play duration of the active Live2D once-pose (useful for continuous petting). */
  refreshPuppetDuration(): void {
    if (this.activePuppetSpec && this.currentMode === 'once') {
      this.puppetElapsedMs = 0;
    }
  }

  /** Classify a canvas CSS coordinate into head (ears/hair/face), body, or transparent background. */
  getHitZoneAt(cssX: number, cssY: number): PetHitZone {
    if (this.hidden || this.contextLost) return 'none';
    if (cssX < 0 || cssY < 0 || cssX >= this.cssWidth || cssY >= this.cssHeight) return 'none';
    if (this.activePuppetSpec && this.puppet) {
      return this.puppet.hitZoneAt(cssX, cssY);
    }
    if (!this.isOpaqueAt(cssX, cssY)) return 'none';
    const act = this.current?.action;
    if (!act) return 'body';
    const effectiveScale = this.renderScale / (act.pixelRatio ?? 1);
    const charTopSpan = Math.max(
      170 * this.renderScale,
      Math.min(340 * this.renderScale, act.pivotY * effectiveScale),
    );
    const headBottomY = this.anchorY - charTopSpan * 0.54;
    return cssY <= headBottomY ? 'head' : 'body';
  }

  isOpaqueAt(cssX: number, cssY: number): boolean {
    if (this.hidden || this.contextLost) return false;
    if (cssX < 0 || cssY < 0 || cssX >= this.cssWidth || cssY >= this.cssHeight) return false;
    if (this.activePuppetSpec && this.puppet) {
      return this.puppet.isOpaqueAt(cssX, cssY);
    }
    if (!this.current) return false;
    const hx = Math.floor(cssX * HIT_SCALE);
    const hy = Math.floor(cssY * HIT_SCALE);
    const x0 = Math.max(0, hx - 1);
    const y0 = Math.max(0, hy - 1);
    const w = Math.min(this.hitCanvas.width - x0, 3);
    const h = Math.min(this.hitCanvas.height - y0, 3);
    if (w <= 0 || h <= 0) return false;
    const pixels = this.hitCtx.getImageData(x0, y0, w, h).data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] > 18) return true;
    }
    return false;
  }

  destroy(): void {
    this.destroyed = true;
    this.stopLoop();
    this.clearRestoreTimer();
    if (this.idleTrimTimer !== null) {
      window.clearTimeout(this.idleTrimTimer);
      this.idleTrimTimer = null;
    }
    if (this.webglListenersAttached) {
      this.canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
      this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored, false);
      this.webglListenersAttached = false;
    }
    for (const item of this.cache.values()) {
      for (const tex of item.textures) this.glRenderer?.deleteTexture(tex);
      for (const bmp of item.bitmaps) bmp.close();
    }
    this.cache.clear();
    this.loading.clear();
    this.puppet?.destroy();
    this.puppet = null;
    this.glRenderer?.destroy();
    this.glRenderer = null;
  }

  private clearRestoreTimer(): void {
    if (this.restoreTimer !== null) {
      window.clearTimeout(this.restoreTimer);
      this.restoreTimer = null;
    }
  }

  private enterContextLost(detail: string): void {
    // Hide immediately so no white/sad-face placeholder ever blocks the user's desktop
    this.canvas.style.visibility = 'hidden';
    if (this.contextLost || this.destroyed) return;

    this.contextLost = true;
    const epoch = ++this.recoveryEpoch;
    this.stopLoop();
    if (this.idleTrimTimer !== null) {
      window.clearTimeout(this.idleTrimTimer);
      this.idleTrimTimer = null;
    }

    const activeId = this.activePuppetSpec?.id ?? this.current?.action.id ?? PINNED_ID;
    this.pendingResume = {
      actionId: activeId,
      mode: this.currentMode,
      flipped: this.flipped,
      onComplete: this.onCompleteCb,
    };

    for (const item of this.cache.values()) {
      for (const bmp of item.bitmaps) bmp.close();
    }
    this.cache.clear();
    this.loading.clear();
    this.puppet?.destroy();
    this.puppet = null;
    this.glRenderer?.destroy();
    this.glRenderer = null;
    this.current = null;
    this.activePuppetSpec = null;
    this.lastDrawnFrame = -1;
    this.lastDrawnActionId = '';
    this.hitCtx.clearRect(0, 0, this.hitCanvas.width, this.hitCanvas.height);

    this.onContextEvent?.({ kind: 'lost', detail });

    this.clearRestoreTimer();
    this.restoreTimer = window.setTimeout(() => {
      this.restoreTimer = null;
      if (this.destroyed || !this.contextLost || epoch !== this.recoveryEpoch) return;
      this.onContextEvent?.({
        kind: 'recoveryFailed',
        detail: 'webglcontextrestored timeout (4500ms)',
      });
    }, 4500);
  }

  private async recoverFromContextLoss(): Promise<void> {
    if (this.destroyed) return;
    this.clearRestoreTimer();
    const epoch = ++this.recoveryEpoch;

    try {
      const renderer = new WebGLSpriteRenderer(this.canvas);
      if (renderer.gl.isContextLost()) {
        throw new Error('WebGL2 context remained lost during restore');
      }

      let puppet: PuppetRenderer | null = null;
      try {
        const candidate = new PuppetRenderer(renderer.gl);
        await candidate.init();
        if (this.destroyed || epoch !== this.recoveryEpoch || renderer.gl.isContextLost()) {
          candidate.destroy();
          renderer.destroy();
          return;
        }
        puppet = candidate;
      } catch {
        puppet = null;
      }

      if (this.destroyed || epoch !== this.recoveryEpoch || renderer.gl.isContextLost()) {
        puppet?.destroy();
        renderer.destroy();
        return;
      }

      this.glRenderer = renderer;
      this.puppet = puppet;
      this.dpr = window.devicePixelRatio || 1;
      this.canvas.width = Math.round(this.cssWidth * this.dpr);
      this.canvas.height = Math.round(this.cssHeight * this.dpr);
      this.contextLost = false;

      if (this.actionMap.has(PINNED_ID)) {
        try {
          await this.loadAction(PINNED_ID);
        } catch {
          /* continue to resume target action */
        }
      }
      if (this.destroyed || epoch !== this.recoveryEpoch || this.contextLost) return;

      const resume = this.pendingResume;
      this.pendingResume = null;
      const targetId =
        resume && this.actionMap.has(resume.actionId) && (!getPuppetSpec(resume.actionId) || this.puppet)
          ? resume.actionId
          : PINNED_ID;

      const played = await this.play(targetId, {
        mode: resume && targetId === resume.actionId ? resume.mode : 'loop',
        flipped: resume ? resume.flipped : false,
        onComplete: resume && targetId === resume.actionId ? (resume.onComplete ?? undefined) : undefined,
      });
      if (!played && targetId !== PINNED_ID && this.actionMap.has(PINNED_ID)) {
        await this.play(PINNED_ID, { mode: 'loop', flipped: false });
      }
      if (this.destroyed || epoch !== this.recoveryEpoch || this.contextLost) return;

      this.canvas.style.visibility = '';
      this.syncLoopState();
      this.onContextEvent?.({ kind: 'restored', detail: targetId });
    } catch (err: unknown) {
      if (this.destroyed || epoch !== this.recoveryEpoch) return;
      this.contextLost = true;
      this.canvas.style.visibility = 'hidden';
      this.onContextEvent?.({
        kind: 'recoveryFailed',
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async loadAction(actionId: string): Promise<LoadedAction> {
    if (this.contextLost || this.glRenderer?.gl.isContextLost()) {
      throw new Error('WebGL2 context lost');
    }
    const existing = this.cache.get(actionId);
    if (existing) {
      existing.lastUsed = performance.now();
      return existing;
    }
    const inflight = this.loading.get(actionId);
    if (inflight) return inflight;

    const action = this.actionMap.get(actionId);
    if (!action) throw new Error(`Unknown action: ${actionId}`);

    const epoch = this.recoveryEpoch;
    const promise = (async () => {
      const bitmaps: ImageBitmap[] = [];
      const textures: (WebGLTexture | null)[] = [];
      try {
        for (const sheet of action.sheets) {
          const resp = await fetch(assetUrl(sheet.file));
          if (!resp.ok) throw new Error(`Failed loading ${sheet.file}`);
          const blob = await resp.blob();
          const bmp = await createImageBitmap(blob);
          if (this.destroyed || this.contextLost || epoch !== this.recoveryEpoch || this.glRenderer?.gl.isContextLost()) {
            bmp.close();
            throw new Error('WebGL2 context lost while loading action');
          }
          bitmaps.push(bmp);
          if (this.glRenderer) {
            const tex = this.glRenderer.uploadTexture(bmp);
            if (!tex) {
              throw new Error('WebGL2 texture upload failed (context lost)');
            }
            textures.push(tex);
          } else {
            textures.push(null);
          }
        }
      } catch (err) {
        for (const tex of textures) this.glRenderer?.deleteTexture(tex);
        for (const bmp of bitmaps) bmp.close();
        throw err;
      }

      const loaded: LoadedAction = {
        action,
        bitmaps,
        textures,
        lastUsed: performance.now(),
      };
      this.cache.set(actionId, loaded);
      this.evictIfNeeded(actionId);
      return loaded;
    })();

    this.loading.set(actionId, promise);
    try {
      return await promise;
    } finally {
      this.loading.delete(actionId);
    }
  }

  private evictIfNeeded(protectId: string): void {
    const currentId = this.current?.action.id;
    const evictable = [...this.cache.values()]
      .filter((entry) => entry.action.id !== PINNED_ID && entry.action.id !== protectId && entry.action.id !== currentId)
      .sort((a, b) => a.lastUsed - b.lastUsed);

    while (this.cache.size > MAX_HOT_CACHE + 1 && evictable.length > 0) {
      const victim = evictable.shift()!;
      this.cache.delete(victim.action.id);
      for (const tex of victim.textures) this.glRenderer?.deleteTexture(tex);
      for (const bmp of victim.bitmaps) bmp.close();
    }
  }

  private scheduleIdleTrim(actionId: string): void {
    if (this.idleTrimTimer !== null) {
      window.clearTimeout(this.idleTrimTimer);
      this.idleTrimTimer = null;
    }
    if (actionId !== PINNED_ID) return;
    // After 45s resting on idle_breathe, release hot non-pinned bitmaps & textures to keep VRAM lean
    this.idleTrimTimer = window.setTimeout(() => {
      this.idleTrimTimer = null;
      if (this.current?.action.id !== PINNED_ID) return;
      for (const [id, entry] of [...this.cache.entries()]) {
        if (id === PINNED_ID) continue;
        this.cache.delete(id);
        for (const tex of entry.textures) this.glRenderer?.deleteTexture(tex);
        for (const bmp of entry.bitmaps) bmp.close();
      }
      this.puppet?.trimUnused();
    }, 45_000);
  }

  private syncLoopState(): void {
    const shouldRun =
      !this.paused && !this.hidden && !this.contextLost && (this.current !== null || this.activePuppetSpec !== null);
    if (shouldRun && !this.rafId) {
      this.startLoop();
    } else if (!shouldRun && this.rafId) {
      this.stopLoop();
    }
  }

  private stopLoop(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private startLoop(): void {
    if (this.rafId) return;
    this.lastTs = performance.now();
    const tick = (now: number) => {
      if (this.paused || this.hidden || this.contextLost || (!this.current && !this.activePuppetSpec)) {
        this.rafId = 0;
        return;
      }
      if (this.glRenderer?.gl.isContextLost()) {
        this.rafId = 0;
        this.enterContextLost('gl.isContextLost in rAF');
        return;
      }
      this.rafId = requestAnimationFrame(tick);
      const dt = Math.min(0.1, (now - this.lastTs) / 1000);
      this.lastTs = now;
      const speed = this.playbackSpeed;

      if (this.activePuppetSpec && this.puppet) {
        const effDt = dt * speed;
        this.puppet.stepAndDraw(effDt, this.anchorX, this.anchorY, this.renderScale, this.dpr, this.flipped);
        if (!this.holding && this.currentMode === 'once') {
          this.puppetElapsedMs += effDt * 1000;
          const targetDurationMs = resolveNaturalPuppetDurationMs(this.activePuppetSpec.durationMs);
          if (this.puppetElapsedMs >= targetDurationMs) {
            const cb = this.onCompleteCb;
            this.onCompleteCb = null;
            cb?.();
          }
        }
        return;
      }

      if (!this.current) return;
      const act = this.current.action;
      this.frameFloat += dt * act.fps * speed;

      if (this.holding && act.loopRange) {
        const [loopStart, loopEnd] = act.loopRange;
        if (this.frameFloat >= loopEnd) {
          const span = Math.max(1, loopEnd - loopStart);
          this.frameFloat = loopStart + ((this.frameFloat - loopStart) % span);
        }
      } else if (this.currentMode === 'loop' || this.holding) {
        if (this.frameFloat >= act.frameCount) {
          this.frameFloat = this.frameFloat % act.frameCount;
        }
      } else {
        if (this.frameFloat >= act.frameCount - 0.001) {
          this.frameFloat = act.frameCount - 1;
          this.drawCurrentFrame(false);
          const cb = this.onCompleteCb;
          this.onCompleteCb = null;
          cb?.();
          return;
        }
      }

      this.drawCurrentFrame(false);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private drawCurrentFrame(force: boolean): void {
    if (this.hidden || this.contextLost || !this.current) return;
    if (this.glRenderer?.gl.isContextLost()) {
      this.enterContextLost('gl.isContextLost in drawCurrentFrame');
      return;
    }
    const act = this.current.action;
    const frameIndex = Math.max(0, Math.min(act.frameCount - 1, Math.floor(this.frameFloat)));
    if (
      !force &&
      frameIndex === this.lastDrawnFrame &&
      act.id === this.lastDrawnActionId &&
      this.flipped === this.lastDrawnFlipped
    ) {
      return;
    }

    this.lastDrawnFrame = frameIndex;
    this.lastDrawnActionId = act.id;
    this.lastDrawnFlipped = this.flipped;

    let pageIdx = 0;
    for (let i = 0; i < act.sheets.length; i++) {
      const sh = act.sheets[i];
      if (frameIndex >= sh.startFrame && frameIndex < sh.startFrame + sh.count) {
        pageIdx = i;
        break;
      }
    }
    const sheet = act.sheets[pageIdx];
    const bmp = this.current.bitmaps[pageIdx];
    const tex = this.current.textures[pageIdx];
    if (!sheet || !bmp) return;

    const localIdx = frameIndex - sheet.startFrame;
    const col = localIdx % sheet.cols;
    const row = Math.floor(localIdx / sheet.cols);
    const sx = col * act.frameWidth;
    const sy = row * act.frameHeight;

    const effectiveScale = this.renderScale / (act.pixelRatio ?? 1);
    const dwCss = act.frameWidth * effectiveScale;
    const dhCss = act.frameHeight * effectiveScale;
    const dxCss = -act.pivotX * effectiveScale;
    const dyCss = -act.pivotY * effectiveScale;

    if (this.glRenderer && tex) {
      const destW = dwCss * this.dpr;
      const destH = dhCss * this.dpr;
      const pivotXPx = this.flipped ? (act.frameWidth - act.pivotX) * effectiveScale * this.dpr : act.pivotX * effectiveScale * this.dpr;
      const destX = this.anchorX * this.dpr - pivotXPx;
      const destY = this.anchorY * this.dpr - act.pivotY * effectiveScale * this.dpr;
      // Adaptive subtle sharpening: crisper when downscaling below native 1:1
      const physRatio = destH / act.frameHeight;
      const sharpen = physRatio < 0.95 ? 0.34 : physRatio > 1.05 ? 0.24 : 0.16;
      this.glRenderer.drawFrame(
        tex,
        sheet.width,
        sheet.height,
        sx,
        sy,
        act.frameWidth,
        act.frameHeight,
        destX,
        destY,
        destW,
        destH,
        this.flipped,
        sharpen,
      );
    } else if (this.ctx2d) {
      const ctx = this.ctx2d;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.scale(this.dpr, this.dpr);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.translate(this.anchorX, this.anchorY);
      if (this.flipped) ctx.scale(-1, 1);
      ctx.drawImage(bmp, sx, sy, act.frameWidth, act.frameHeight, dxCss, dyCss, dwCss, dhCss);
      ctx.restore();
    }

    // Update 1/4-scale hit-test buffer
    const hctx = this.hitCtx;
    hctx.save();
    hctx.setTransform(1, 0, 0, 1, 0, 0);
    hctx.clearRect(0, 0, this.hitCanvas.width, this.hitCanvas.height);
    hctx.scale(HIT_SCALE, HIT_SCALE);
    hctx.translate(this.anchorX, this.anchorY);
    if (this.flipped) hctx.scale(-1, 1);
    hctx.drawImage(bmp, sx, sy, act.frameWidth, act.frameHeight, dxCss, dyCss, dwCss, dhCss);
    hctx.restore();
  }
}
