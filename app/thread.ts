// Draws a run as a rope of silk. One unit of s is one step of the run.
// The shape of the rope is worked out here and handed to the shader as a
// texture. The shader then lays a few hundred fibres around it. After its last
// step the rope goes on and writes the agent's answer.

import { figure, write, type Line, type V3 } from "./letters";

export type Kind = "knot" | "swell" | "vanish" | "clean";
export type Look = { fibres: [string, string, string]; dye: string; shade: string };

const D = 2.6; // length of one step
const W = 2048; // samples along the rope
const ROWS = 4;
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const rgb = (hex: string): V3 => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as V3;

const base = (s: number): V3 => [s * D, 0.42 * Math.sin(s * 0.95 + 0.4) + 0.12 * Math.sin(s * 2.3), 0.55 * Math.cos(s * 0.75)];

export type Shape = {
  kind: Kind; at: number; steps: number; tools: boolean[];
  text?: string; // what the rope writes after the last step
  figure?: string; // or a fixed figure, with no steps at all
  tall?: boolean; from?: Shape; cut?: number;
};

const starts = (r: Shape) => (r.figure ? 0 : r.steps - 0.2);
const line = (r: Shape): Line | null => (r.figure ? figure(r.figure) : r.text ? write(r.text, !!r.tall, base(starts(r))) : null);
export const endOf = (r: Shape) => { const l = line(r); return l ? starts(r) + l.len[l.len.length - 1] / D : r.steps + 0.55; };

/** Place on a written line, and how firmly the pen is down there. */
function along(r: Shape, l: Line, s: number): { p: V3; pen: number } {
  const d = (s - starts(r)) * D;
  let a = 0, b = l.len.length - 1;
  while (b - a > 1) { const m = (a + b) >> 1; if (l.len[m] <= d) a = m; else b = m; }
  const t = clamp((d - l.len[a]) / (l.len[b] - l.len[a] || 1));
  return { p: [0, 1, 2].map((i) => mix(l.at[a][i], l.at[b][i], t)) as V3, pen: mix(l.pen[a], l.pen[b], t) };
}

function knotCentre(r: Shape): V3 { return add(base(r.at + 0.25), [1.9, 0, -0.1]); }

function centre(r: Shape, s: number): V3 {
  if (r.from && r.cut !== undefined && s < r.cut + 0.9) {
    const old = centre(r.from, s), now = shaped(r, s), t = smooth(r.cut, r.cut + 0.9, s);
    return [mix(old[0], now[0], t), mix(old[1], now[1], t), mix(old[2], now[2], t)];
  }
  return shaped(r, s);
}

function shaped(r: Shape, s: number): V3 {
  const l = line(r);
  if (l && s >= starts(r)) return along(r, l, s).p;
  const p = base(s), from = r.at + 0.25;
  if (r.kind !== "knot" || s <= from) return p;
  const u = (s - from) / (endOf(r) - from), a = u * Math.PI * 2 * 3 - Math.PI, b = u * Math.PI * 2 * 4;
  const c = knotCentre(r), ring = 1.12 + 0.5 * Math.cos(b), pull = 1 - 0.12 * u;
  const k: V3 = [c[0] + ring * Math.cos(a) * pull, c[1] + ring * Math.sin(a) * pull, c[2] + 0.62 * Math.sin(b) * pull];
  const t = smooth(0, 0.09, u);
  return [mix(p[0], k[0], t), mix(p[1], k[1], t), mix(p[2], k[2], t)];
}

function thickness(r: Shape, s: number): number {
  let w = 0.27;
  const l = line(r);
  if (l && s >= starts(r)) {
    const { pen } = along(r, l, s), t = (s - starts(r)) / (endOf(r) - starts(r));
    if (r.figure) return r.figure === "ring" ? 0.3 : 0.27;
    const full = r.kind === "swell" ? mix(0.2, 0.3, t) : r.kind === "vanish" ? 0.17 : 0.19;
    return mix(r.kind === "swell" ? 0.62 : w, full, smooth(0, 0.07, t)) * mix(0.2, 1, smooth(0, 1, pen));
  }
  if (r.kind === "knot" && s > r.at) w = mix(0.27, 0.24, smooth(r.at, r.at + 1, s));
  if (r.kind === "swell") w = mix(0.24, 0.62, smooth(r.at + 0.35, r.at + 1.5, s));
  if (r.kind === "vanish") w = mix(0.3, 0.1, smooth(r.at, r.at + 1.6, s));
  for (let i = 0; i < r.steps; i++) w *= 1 - 0.34 * Math.exp(-(((s - i) / 0.075) ** 2));
  return w;
}

/** Share of the fibres that are still there at s. */
function alive(r: Shape, s: number): number {
  return r.kind === "vanish" ? 1 - (r.text ? 0.9 : 0.985) * smooth(r.at + 0.1, r.text ? endOf(r) - 2 : r.at + 1.9, s) : 1;
}

function bake(r: Shape): { data: Float32Array; top: number } {
  const top = endOf(r) + 0.2, data = new Float32Array(W * ROWS * 4), pts: V3[] = [];
  for (let i = 0; i < W; i++) pts.push(centre(r, (i / (W - 1)) * top));
  let n: V3 = [0, 1, 0];
  for (let i = 0; i < W; i++) {
    const s = (i / (W - 1)) * top;
    const t = unit(add(pts[Math.min(W - 1, i + 1)], pts[Math.max(0, i - 1)], -1));
    n = unit(add(n, t, -dot(n, t))); // carry the frame along so the rope never flips
    const b = cross(t, n);
    let band = 0;
    for (let k = 0; k < r.steps; k++) band += (r.tools[k] ? 1 : 0.35) * Math.exp(-(((s - k) / 0.17) ** 4));
    data.set([...pts[i], thickness(r, s)], i * 4);
    data.set([...n, Math.min(1, band)], (W + i) * 4);
    data.set([...b, alive(r, s)], (2 * W + i) * 4);
    data.set([...t, 0], (3 * W + i) * 4);
  }
  return { data, top };
}

const VERT = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D uRope; uniform mat4 uView, uProj;
uniform float uTop, uLo, uHi, uEnd, uStart, uTime, uLoose, uCut, uPull, uWidth, uFlat, uGap, uGapAt;
uniform int uSeg; uniform vec3 uHand;
out vec3 vT, vP; out float vDeep, vMix, vBand, vS, vEdge;
const float TAU = 6.2831853;
float h(float n) { return fract(sin(n * 91.3458) * 47453.5453); }
vec4 at(int row, float s) {
  float x = clamp(s / uTop, 0., 1.) * ${W - 1}.; int i = min(int(x), ${W - 2});
  return mix(texelFetch(uRope, ivec2(i, row), 0), texelFetch(uRope, ivec2(i + 1, row), 0), x - float(i));
}
vec3 fibre(float s, float id, out vec2 off, out float gone) {
  vec4 c = at(0, s), n = at(1, s), b = at(2, s);
  float ply = floor(h(id + .1) * 5.), r = sqrt(h(id + .3)), a = h(id + .7) * TAU;
  float turn = s * 2.9 + uTime * .05, tight = 1. - .2 * uPull;
  vec2 o = vec2(cos(ply / 5. * TAU + turn), sin(ply / 5. * TAU + turn)) * .58;
  o += vec2(cos(a - s * 7.), sin(a - s * 7.)) * r * .47;
  float wild = step(.93, h(id + .9));
  float w1 = sin(s * (2. + 3. * h(id + 1.1)) + a * 3. + uTime * .5), w2 = cos(s * (2.6 + 2. * h(id + 1.3)) + a + uTime * .4);
  o += vec2(w1, w2) * (.035 + wild * .42);
  // Dying fibres peel away from the rope before they end.
  float left = h(id + 2.1); gone = smoothstep(left - .02, left + .16, b.w);
  o *= 1. + (1. - gone) * 5. * h(id + 2.3) * (1. - smoothstep(.8, .995, b.w));
  // Cut: the two ends spring apart and fray.
  float gd = s - uGapAt;
  if (uGap > 0.) {
    float half_ = uGap * (.1 + .16 * h(id + 9.1)); gone *= smoothstep(half_ - .03, half_ + .03, abs(gd));
    o *= 1. + 2.2 * uGap * exp(-abs(gd) * 5.);
  }
  off = o * tight;
  vec3 p = c.xyz + (n.xyz * off.x + b.xyz * off.y) * c.w;
  if (uGap > 0.) p += (gd > 0. ? vec3(.5, -.16, 0.) : vec3(-.22, .05, 0.)) * uGap * exp(-abs(gd) * .25);
  // A finger near the rope draws the fibres towards it.
  vec3 d = uHand - p; float near = exp(-dot(d.xy, d.xy) * 1.6) * uHand.z;
  p.xy += d.xy * near * (.35 + .5 * h(id + 3.3)); 
  if (uLoose > 0. && s > uCut) {
    float k = clamp(uLoose * 2.6 - (s - uCut) * .09 - h(id + 4.1) * .35, 0., 1.), q = k * k;
    vec3 dir = vec3(h(id + 5.1) - .5, h(id + 5.3) - .35, h(id + 5.7) - .5);
    p += dir * q * 7. + vec3(sin(s * 3. + a) * .5, -3.4 * q * k, cos(s * 2. + a) * .5) * q;
    gone *= 1. - q;
  }
  return p;
}
void main() {
  float id = float(gl_InstanceID) + 1.; int k = gl_VertexID / 2; float side = float(gl_VertexID % 2) * 2. - 1.;
  float s = clamp(mix(uLo, uHi, float(k) / float(uSeg)), uStart, uEnd - .03 * h(id + 6.));
  vec2 off, o2; float gone, g2;
  vec3 p = fibre(s, id, off, gone), q = fibre(s + .012, id, o2, g2);
  vec3 t = normalize(q - p + vec3(1e-5, 0., 0.));
  if (uFlat > .5) { p = vec3(p.x + .34 + p.z * .1, p.y - .62 + p.z * .12, -1.7); t = normalize(vec3(t.xy, 0.) + 1e-5); }
  vec4 v = uView * vec4(p, 1.); vec3 tv = mat3(uView) * t, look = normalize(-v.xyz);
  vec3 across = normalize(cross(tv, look) + 1e-5);
  float tip = smoothstep(0., .35, uEnd - s);
  float w = uWidth * (.55 + .9 * h(id + 7.)) * gone * mix(.15, 1., tip);
  v.xyz += across * side * w;
  vec4 n = at(1, s), b = at(2, s);
  vec3 out3 = mat3(uView) * (n.xyz * off.x + b.xyz * off.y);
  vDeep = dot(out3, look); vT = tv; vP = v.xyz; vMix = h(id + 8.); vBand = n.w; vS = s; vEdge = side;
  gl_Position = uProj * v;
}`;

const FRAG = `#version 300 es
precision highp float;
uniform vec3 uA, uB, uC, uDye; uniform float uFlat, uGlow, uFocus;
in vec3 vT, vP; in float vDeep, vMix, vBand, vS, vEdge; out vec4 o;
void main() {
  if (uFlat > .5) { o = vec4(1.); return; }
  vec3 t = normalize(vT), v = normalize(-vP), l = normalize(vec3(-.45, .85, .55)), l2 = normalize(vec3(.9, -.15, .35));
  vec3 c = vMix < .62 ? mix(uA, uB, vMix / .62) : mix(uB, uC, (vMix - .62) / .38 * .55);
  c = mix(c, uDye, vBand * (.55 + .45 * step(.25, vMix)));
  float tl = dot(t, l), diff = sqrt(max(0., 1. - tl * tl));
  float deep = smoothstep(-.55, .85, vDeep);
  vec3 col = c * (.16 + 1.02 * diff * mix(.12, 1., deep));
  float th = dot(t, normalize(l + v)), th2 = dot(t, normalize(l2 + v));
  float s1 = pow(sqrt(max(0., 1. - th * th)), 130.), s2 = pow(sqrt(max(0., 1. - th2 * th2)), 38.);
  col += (mix(uC, vec3(1.), .55) * s1 * .85 + uC * s2 * .22) * deep * (.5 + .8 * vMix);
  float here = exp(-pow((vS - uFocus) / .16, 2.)); col += uDye * here * uGlow * (.35 + .3 * deep);
  col *= 1. - .25 * abs(vEdge);
  o = vec4(col, 1.);
}`;

const QUAD = `#version 300 es
out vec2 u; void main() { u = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.; gl_Position = vec4(u * 2. - 1., 0., 1.); }`;
const BLUR = `#version 300 es
precision mediump float; uniform sampler2D uTex; uniform vec2 uDir; in vec2 u; out vec4 o;
void main() { float a = 0., n = 0.; for (int i = -6; i <= 6; i++) { float w = exp(-float(i * i) / 14.); a += texture(uTex, u + uDir * float(i)).r * w; n += w; } o = vec4(a / n); }`;
const SHADE = `#version 300 es
precision mediump float; uniform sampler2D uTex; uniform vec3 uCol; in vec2 u; out vec4 o;
void main() { float a = smoothstep(0., .9, texture(uTex, u).r) * .5; o = vec4(uCol * a, a); }`;

type Rope = { shape: Shape; top: number; tex?: WebGLTexture; data: Float32Array; look: Look };

export class Thread {
  view = -1; // which step the camera is at. -1 is the opening shot
  focus = -9;
  lean = 0; // extra turn of the camera, for the figures
  onTip?: (s: number) => void;
  private gl: WebGL2RenderingContext | null = null;
  private pen: CanvasRenderingContext2D | null = null;
  private rope: Program | null = null; private blur: Program | null = null; private shade: Program | null = null;
  private small: { fb: WebGLFramebuffer; tex: WebGLTexture }[] = [];
  private old: Rope | null = null; private now: Rope | null = null;
  private ink = 1; private gap = 0; private gapTo = 0; private gapAt = 0;
  private loose = 0; private tip = 0; private busy = false;
  private hand: V3 = [0, 0, 0]; private handTo: V3 = [0, 0, 0]; private handOn = 0;
  private eye: V3 = [0, 0, 9]; private aim: V3 = [0, 0, 0]; private pull = 0; private last = -1;
  private raf = 0; private t = 0; private stamp = 0; private slow = 0; private full = 1; private fresh = true;
  private w = 0; private h = 0; private dpr = 1;

  constructor(private canvas: HTMLCanvasElement, private still: boolean) {
    const gl = canvas.getContext("webgl2", { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" });
    if (gl) {
      try { this.gl = gl; this.setup(); } catch { this.gl = null; }
      canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.stop(); });
      canvas.addEventListener("webglcontextrestored", () => { this.setup(); this.start(); });
    } else this.pen = canvas.getContext("2d");
  }

  private setup() {
    const gl = this.gl!;
    this.rope = program(gl, VERT, FRAG); this.blur = program(gl, QUAD, BLUR); this.shade = program(gl, QUAD, SHADE);
    gl.bindVertexArray(gl.createVertexArray());
    this.small = []; this.w = 0;
    for (const r of [this.old, this.now]) if (r) r.tex = undefined;
  }

  /** Lay a rope. With `drawn` it writes itself while you watch. */
  show(shape: Shape, look: Look, drawn = false) {
    this.free(this.old); this.free(this.now);
    this.old = this.make(shape, look); this.now = null;
    this.loose = 0; this.busy = false; this.fresh = true; this.gap = this.gapTo = 0;
    this.ink = drawn && !this.still ? 0 : 1;
  }
  /** Two ropes that are the same up to `cut`. */
  pair(a: Shape, b: Shape, cut: number, lookA: Look, lookB: Look) {
    this.show(a, lookA); this.now = this.make({ ...b, cut }, lookB); this.tip = endOf(b);
  }
  private tall() { const b = this.canvas.getBoundingClientRect(); return b.height > b.width * 1.05; }
  private make(shape: Shape, look: Look): Rope {
    const s = { ...shape, tall: this.tall() };
    return { shape: s, look, ...bake(s) };
  }

  /** Part the rope at s, or let it close again. */
  part(s: number | null) { if (s !== null) this.gapAt = s; this.gapTo = s === null ? 0 : 1; }

  /** The place on the rope under a point on the screen, if there is one. */
  hit(x: number, y: number, reach = 22): number | null {
    const r = this.now ?? this.old;
    if (!r || !this.w) return null;
    const box = this.canvas.getBoundingClientRect(), { view: m, proj: p } = this.matrices(), [lo, hi] = this.range(r);
    let best = Infinity, at: number | null = null;
    for (let i = Math.floor((lo / r.top) * (W - 1)); i < (hi / r.top) * (W - 1); i += 3) {
      const o = r.data, q = i * 4, e = [0, 1, 2].map((k) => m[k] * o[q] + m[4 + k] * o[q + 1] + m[8 + k] * o[q + 2] + m[12 + k]);
      const sx = ((p[0] * e[0] + p[8] * e[2]) / -e[2] / 2 + 0.5) * this.w, sy = (0.5 - (p[5] * e[1] + p[9] * e[2]) / -e[2] / 2) * this.h;
      const d = Math.hypot(sx - (x - box.left), sy - (y - box.top)) - ((o[q + 3] * p[5]) / -e[2] / 2) * this.h;
      if (d < best) { best = d; at = (i / (W - 1)) * r.top; }
    }
    return best < reach ? at : null;
  }

  /** Cut the rope at s, let the rest fall, and grow the new one. */
  regrow(shape: Omit<Shape, "from">, oldLook: Look, newLook: Look, done: () => void) {
    if (!this.old) return;
    this.free(this.now);
    const next: Shape = { ...shape, from: this.old.shape };
    this.now = this.make(next, newLook); this.ink = 1;
    this.old.look = oldLook;
    this.busy = true; this.loose = 0; this.tip = shape.cut ?? 0;
    const end = endOf(this.now.shape), from = this.tip, t0 = performance.now();
    if (this.still) { this.loose = 1; this.tip = end; this.busy = false; done(); return; }
    const mine = this.now, grow = 1500 + 330 * (next.steps - from) + 230 * Math.max(0, end - next.steps);
    const tick = () => {
      if (this.now !== mine) return;
      const t = performance.now() - t0;
      this.loose = clamp(t / 1700);
      const g = clamp((t - 650) / grow);
      this.tip = mix(from, end, g < 0.5 ? 2 * g * g : 1 - (2 - 2 * g) ** 2 / 2);
      if (t > 500) this.gapTo = 0;
      this.onTip?.(this.tip);
      if (g < 1) requestAnimationFrame(tick); else { this.busy = false; done(); }
    };
    tick();
  }

  touch(x: number, y: number, on: boolean) {
    this.handOn = on ? 1 : 0;
    const box = this.canvas.getBoundingClientRect(), { px, py, d } = this.lens();
    const half = Math.tan(0.305) * d;
    this.handTo = [this.aim[0] + (((x - box.left) / box.width) * 2 - 1 - px) * half * (box.width / box.height), this.aim[1] - (((y - box.top) / box.height) * 2 - 1 + py) * half, 0];
  }

  start() { if (!this.raf) { this.stamp = 0; this.raf = requestAnimationFrame(this.frame); } }
  stop() { cancelAnimationFrame(this.raf); this.raf = 0; }
  dispose() { this.stop(); this.free(this.old); this.free(this.now); this.old = this.now = null; }
  private free(r: Rope | null) { if (r?.tex) this.gl?.deleteTexture(r.tex); }

  // Camera --------------------------------------------------------------
  private lead(): Rope | null { return this.now && this.view > (this.now.shape.cut ?? 0) - 0.5 ? this.now : this.now && this.view < 0 ? this.now : this.old; }

  /** 1 when the camera should take in the whole answer, 0 when it is at a step. */
  private far(r: Shape) { return r.figure ? 1 : !r.text ? 0 : this.view < 0 ? smooth(0, 1, -this.view) : smooth(r.steps - 1, r.steps, this.view); }

  private lens() {
    const tall = this.h > this.w * 1.05, r = this.lead()?.shape, v = this.view, l = r && line(r);
    let d = tall ? 6.4 : 5.4;
    if (r && l) {
      const e = this.far(r), room = r.figure ? (tall ? 0.5 : 0.66) : tall ? 0.46 : 0.56, half = Math.tan(0.305) * 2;
      const all = Math.max((l.wide + (r.figure ? 0.6 : 1.7)) / (half * (this.w / this.h || 1)), (l.high + 0.7) / (half * room));
      return { d: mix(d, all, e) * (1 + (tall ? 0.55 : 0.12) * this.gap * (1 - e)), px: tall || r.figure === "up" || r.figure === "down" ? 0 : mix(0.32, r.figure ? 0.34 : 0, e), py: r.figure ? (tall ? 0.06 : 0) : mix(tall ? 0.22 : 0.04, tall ? 0.3 : 0.24, e) };
    }
    if (r?.kind === "knot") d = mix(d, tall ? 11 : 7.2, v < 0 ? 1 : smooth(r.at + 0.2, r.at + 1.2, v));
    else if (v < 0) d = mix(d, tall ? 7.4 : 5.6, -v);
    d *= 1 + (tall ? 0.55 : 0.12) * this.gap;
    return { d, px: tall ? 0 : 0.32, py: tall ? 0.22 : r?.kind === "knot" ? 0.12 : 0.04 };
  }

  private spot(): V3 {
    const r = this.lead()?.shape;
    if (!r) return [0, 0, 0];
    const l = line(r), view = this.view + (this.view >= 0 ? 0.42 * this.gap : 0);
    if (l) { const p = r.figure ? l.mid : centre(r, clamp(view, 0, r.steps - 0.2)), e = this.far(r); return [mix(p[0], l.mid[0], e), mix(p[1], l.mid[1], e), mix(p[2], l.mid[2], e)]; }
    const hero = r.kind === "swell" ? r.at + 1.25 : r.kind === "vanish" ? r.at + 0.75 : r.kind === "clean" ? r.steps - 0.6 : r.at + 2;
    const s = this.view < 0 ? mix(0, hero, -this.view) : Math.min(view, r.steps - 0.1);
    const p = centre(r, s);
    if (r.kind !== "knot") return p;
    const c = knotCentre(r), t = this.view < 0 ? smooth(0, 1, -this.view) : smooth(r.at, r.at + 1.1, s) * 0.8;
    return [mix(p[0], c[0], t), mix(p[1], c[1], t), mix(p[2], c[2], t)];
  }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = this.stamp ? Math.min(50, now - this.stamp) : 16;
    // Drop fibres before dropping frames.
    if (this.stamp && now - this.stamp < 200) this.slow = this.slow * 0.95 + (now - this.stamp) * 0.05;
    if (this.slow > 27 && this.full > 0.4 && this.t > 1) { this.full -= 0.04; this.slow = 20; }
    this.stamp = now;
    if (!this.still) this.t += dt / 1000;
    const box = this.canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, box.width < 700 ? 2 : 1.6);
    if (box.width !== this.w || box.height !== this.h || dpr !== this.dpr) this.resize(box.width, box.height, dpr);
    if (!this.old || !this.w) return;

    const k = this.still || this.fresh ? 1 : 1 - Math.exp(-dt / 130), p = this.spot(), { d } = this.lens(), wide = this.lead() ? this.far(this.lead()!.shape) : 0;
    this.ink = Math.min(1, this.ink + dt / 2400);
    this.gap = mix(this.gap, this.gapTo, this.still ? 1 : 1 - Math.exp(-dt / 90)); if (this.gap < 0.004) this.gap = 0;
    const orbit = (this.still ? 0 : Math.sin(this.t * 0.35) * 0.15) + 0.22 * Math.sin(this.view * 0.8) * (1 - wide) + this.lean;
    this.aim = add(this.aim, add(p, this.aim, -1), k);
    const want: V3 = [p[0] + Math.sin(orbit) * d, p[1] + 0.35, p[2] + Math.cos(orbit) * d];
    this.eye = add(this.eye, add(want, this.eye, -1), k); this.fresh = false;
    this.pull = mix(this.pull, clamp(Math.abs(this.view - this.last) * 9), 0.12); this.last = this.view;
    this.hand = [mix(this.hand[0], this.handTo[0], 0.14), mix(this.hand[1], this.handTo[1], 0.14), mix(this.hand[2], this.handOn, 0.09)];
    if (this.gl) this.paint(); else this.sketch();
  };

  private resize(w: number, h: number, dpr: number) {
    this.w = w; this.h = h; this.dpr = dpr;
    // Turning a phone changes how the answer is laid out.
    for (const r of [this.old, this.now]) if (r && r.shape.text && r.shape.tall !== this.tall()) { r.shape.tall = this.tall(); Object.assign(r, bake(r.shape)); this.free(r); r.tex = undefined; if (r === this.now && !this.busy) this.tip = endOf(r.shape); }
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    const gl = this.gl;
    if (!gl) return;
    for (const s of this.small) { gl.deleteFramebuffer(s.fb); gl.deleteTexture(s.tex); }
    this.small = [0, 1].map(() => {
      const tex = gl.createTexture()!, fb = gl.createFramebuffer()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, this.sw(), this.sh(), 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      for (const [a, b] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, a, b);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { fb, tex };
    });
  }
  private sw() { return Math.max(2, Math.round(this.w / 3)); }
  private sh() { return Math.max(2, Math.round(this.h / 3)); }

  private matrices() {
    const z = unit(add(this.eye, this.aim, -1)), x = unit(cross([0, 1, 0], z)), y = cross(z, x), e = this.eye;
    const view = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, e), -dot(y, e), -dot(z, e), 1];
    const f = 1 / Math.tan(0.305), near = 0.1, far = 60, { px, py } = this.lens();
    const proj = [f / (this.w / this.h), 0, 0, 0, 0, f, 0, 0, -px, -py, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
    return { view, proj };
  }

  private range(r: Rope): [number, number] {
    if (r.shape.figure) return [0, endOf(r.shape)];
    const { d } = this.lens(), reach = Math.max(1.6, (d * 0.45 * Math.max(1, this.w / this.h)) / D + 1.7);
    const mid = this.aim[0] / D, end = endOf(r.shape);
    const tangled = r.shape.text ? mid + reach > r.shape.steps - 0.5 : r.shape.kind === "knot" && mid + reach > r.shape.at;
    return [clamp(mid - reach - (this.w > this.h ? 1.2 : 0), 0, end), tangled ? end : clamp(mid + reach, 0, end)];
  }

  private paint() {
    const gl = this.gl!, { view, proj } = this.matrices(), P = this.rope!;
    const phone = this.w < 700, count = Math.round((phone ? 330 : 520) * this.full);
    const draw = (r: Rope, flat: boolean) => {
      const isOld = r === this.old, cut = this.now?.shape.cut ?? 0;
      if (isOld && this.now && this.loose >= 1 && this.aim[0] / D > cut + 5) return;
      if (!r.tex) {
        r.tex = gl.createTexture()!; gl.bindTexture(gl.TEXTURE_2D, r.tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, ROWS, 0, gl.RGBA, gl.FLOAT, r.data);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      }
      gl.bindTexture(gl.TEXTURE_2D, r.tex);
      const e = this.ink < 0.5 ? 2 * this.ink ** 2 : 1 - (2 - 2 * this.ink) ** 2 / 2, full = endOf(r.shape);
      const [lo, hi] = this.range(r), u = P.u, end = isOld ? (this.ink < 1 ? mix(Math.max(0, lo), full, e) : full) : Math.max(this.tip, cut + 0.02);
      gl.uniformMatrix4fv(u("uView"), false, view); gl.uniformMatrix4fv(u("uProj"), false, proj);
      const seg = Math.round(clamp((hi - lo) * 62, phone ? 300 : 420, phone ? 620 : 860));
      const set: Record<string, number> = {
        uTop: r.top, uLo: isOld ? lo : Math.max(lo, cut), uHi: isOld ? Math.min(hi, end) : Math.max(cut + 0.02, Math.min(hi, end)), uEnd: isOld && this.now && this.loose >= 1 ? cut + 0.05 : end,
        uStart: isOld ? 0 : cut, uTime: this.t, uLoose: isOld && this.now && this.loose < 1 ? this.loose : 0, uCut: cut, uPull: this.pull,
        uGap: isOld ? this.gap : 0, uGapAt: this.gapAt, uWidth: flat ? 0.05 : phone ? 0.0108 : 0.0085, uFlat: flat ? 1 : 0, uFocus: this.focus, uGlow: this.busy ? 0 : 1,
      };
      for (const [k, v] of Object.entries(set)) gl.uniform1f(u(k), v);
      gl.uniform1i(u("uSeg"), seg); gl.uniform3fv(u("uHand"), this.hand);
      const l = r.look;
      gl.uniform3fv(u("uA"), rgb(l.fibres[0])); gl.uniform3fv(u("uB"), rgb(l.fibres[1])); gl.uniform3fv(u("uC"), rgb(l.fibres[2])); gl.uniform3fv(u("uDye"), rgb(l.dye));
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (seg + 1), flat ? 60 : count);
    };
    const all = [this.old!, this.now].filter(Boolean) as Rope[];
    gl.disable(gl.BLEND);

    // Shadow: draw the rope flat, blur it, lay it under everything.
    gl.disable(gl.DEPTH_TEST); gl.viewport(0, 0, this.sw(), this.sh());
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.small[0].fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(P.id); for (const r of all) draw(r, true);
    gl.useProgram(this.blur!.id);
    for (const [src, dst, dx, dy] of [[0, 1, 1.4 / this.sw(), 0], [1, 0, 0, 1.4 / this.sh()]] as const) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.small[dst].fb); gl.bindTexture(gl.TEXTURE_2D, this.small[src].tex);
      gl.uniform2f(this.blur!.u("uDir"), dx, dy); gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.shade!.id); gl.bindTexture(gl.TEXTURE_2D, this.small[0].tex);
    gl.uniform3fv(this.shade!.u("uCol"), rgb((this.now ?? this.old!).look.shade)); gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.enable(gl.DEPTH_TEST); gl.useProgram(P.id); for (const r of all) draw(r, false);
  }

  /** Without WebGL the same rope is drawn with a pen and fewer fibres. */
  private sketch() {
    const c = this.pen;
    if (!c) return;
    const { view: m, proj: p } = this.matrices(), hash = (n: number) => { const x = Math.sin(n * 91.3458) * 47453.5453; return x - Math.floor(x); };
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); c.clearRect(0, 0, this.w, this.h); c.lineCap = "round";
    for (const r of [this.old!, this.now].filter(Boolean) as Rope[]) {
      const isOld = r === this.old, cut = this.now?.shape.cut ?? 0;
      let [lo, hi] = this.range(r);
      if (!isOld) { lo = Math.max(lo, cut); hi = Math.min(hi, this.tip); } else if (this.now) hi = Math.min(hi, mix(hi, cut, this.loose));
      if (isOld) hi = Math.min(hi, mix(lo, endOf(r.shape), this.ink));
      if (hi <= lo) continue;
      const lines: { z: number; path: [number, number][]; col: string; w: number }[] = [], n = Math.round(clamp((hi - lo) * 34, 120, 420));
      for (let id = 1; id <= 70; id++) {
        const ply = Math.floor(hash(id + 0.1) * 5), rad = Math.sqrt(hash(id + 0.3)), a = hash(id + 0.7) * 6.283, run: [number, number][] = [];
        let depth = 0;
        for (let i = 0; i <= n; i++) {
          const s = mix(lo, hi, i / n), x = Math.min(W - 1, Math.round((s / r.top) * (W - 1))) * 4, o = r.data;
          if (o[2 * W * 4 + x + 3] < hash(id + 2.1)) break;
          const turn = s * 2.9 + this.t * 0.05, u = Math.cos((ply / 5) * 6.283 + turn) * 0.58 + Math.cos(a - s * 7) * rad * 0.47, v = Math.sin((ply / 5) * 6.283 + turn) * 0.58 + Math.sin(a - s * 7) * rad * 0.47;
          const q = [0, 1, 2].map((k) => o[x + k] + (o[W * 4 + x + k] * u + o[2 * W * 4 + x + k] * v) * o[x + 3]);
          const e = [0, 1, 2].map((k) => m[k] * q[0] + m[4 + k] * q[1] + m[8 + k] * q[2] + m[12 + k]);
          run.push([((p[0] * e[0] + p[8] * e[2]) / -e[2] * 0.5 + 0.5) * this.w, (0.5 - ((p[5] * e[1] + p[9] * e[2]) / -e[2]) * 0.5) * this.h]);
          depth += e[2];
        }
        if (run.length > 1) lines.push({ z: depth / run.length, path: run, col: r.look.fibres[id % 7 === 0 ? 2 : id % 2], w: 1.4 + hash(id) * 1.6 });
      }
      for (const l of lines.sort((a, b) => a.z - b.z)) {
        c.strokeStyle = l.col; c.lineWidth = l.w; c.beginPath(); l.path.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y))); c.stroke();
      }
    }
  }
}

type Program = { id: WebGLProgram; u: (name: string) => WebGLUniformLocation | null };
function program(gl: WebGL2RenderingContext, vert: string, frag: string): Program {
  const id = gl.createProgram()!, seen = new Map<string, WebGLUniformLocation | null>();
  for (const [type, src] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]] as const) {
    const sh = gl.createShader(type)!; gl.shaderSource(sh, src); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? "shader");
    gl.attachShader(id, sh);
  }
  gl.linkProgram(id);
  if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(id) ?? "link");
  return { id, u: (n) => { if (!seen.has(n)) seen.set(n, gl.getUniformLocation(id, n)); return seen.get(n)!; } };
}

/** A rope for the lower half of the page. "write:..." spells something out. */
export const figureShape = (name: string): Shape => ({ kind: "clean", at: 0, steps: 0, tools: [], ...(name.startsWith("write:") ? { text: name.slice(6) } : { figure: name }) });
