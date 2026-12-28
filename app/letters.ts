// Letters and figures drawn as one line, so a rope can write them.
// x runs right and y runs up. A capital or a figure is 1.4 high.
export type V3 = [number, number, number];
type P = [number, number];

const GLYPH: Record<string, P[][]> = {
  "0": [[[0.62, 1.32], [0.3, 1.38], [0.05, 1.02], [0.04, 0.42], [0.3, 0.02], [0.66, 0.06], [0.88, 0.48], [0.86, 1.02], [0.6, 1.36], [0.34, 1.4]]],
  "1": [[[0.06, 1.04], [0.34, 1.32], [0.42, 1.38], [0.43, 1.2], [0.43, 0.6], [0.43, 0.0]]],
  "2": [[[0.04, 1.06], [0.2, 1.34], [0.52, 1.41], [0.8, 1.2], [0.76, 0.86], [0.42, 0.42], [0.06, 0.06], [0.14, 0.02], [0.5, 0.04], [0.92, 0.03]]],
  "3": [[[0.08, 1.24], [0.38, 1.41], [0.74, 1.24], [0.68, 0.9], [0.36, 0.76], [0.72, 0.64], [0.86, 0.34], [0.6, 0.03], [0.26, 0.01], [0.02, 0.2]]],
  "4": [[[0.56, 1.4], [0.3, 0.96], [0.03, 0.46], [0.1, 0.4], [0.5, 0.4], [0.98, 0.41]], [[0.7, 0.86], [0.69, 0.5], [0.68, 0.0]]],
  "6": [[[0.76, 1.36], [0.4, 1.18], [0.1, 0.74], [0.05, 0.32], [0.3, 0.02], [0.68, 0.06], [0.86, 0.38], [0.66, 0.74], [0.32, 0.72], [0.1, 0.48]]],
  "7": [[[0.02, 1.36], [0.4, 1.37], [0.82, 1.38], [0.84, 1.28], [0.6, 0.72], [0.36, 0.0]]],
  "8": [[[0.52, 0.76], [0.2, 0.96], [0.2, 1.28], [0.48, 1.42], [0.76, 1.26], [0.72, 0.96], [0.46, 0.76], [0.12, 0.52], [0.1, 0.18], [0.46, 0.0], [0.84, 0.18], [0.82, 0.54], [0.56, 0.74]]],
  "9": [[[0.8, 1.0], [0.56, 0.68], [0.22, 0.7], [0.06, 1.0], [0.24, 1.34], [0.6, 1.38], [0.82, 1.08], [0.76, 0.6], [0.5, 0.2], [0.24, 0.0]]],
  ",": [[[0.2, 0.14], [0.24, 0.02], [0.18, -0.16], [0.02, -0.32]]],
  "₹": [[[0.0, 1.38], [0.4, 1.38], [0.9, 1.38]], [[0.36, 1.36], [0.64, 1.2], [0.62, 0.84], [0.36, 0.66], [0.06, 0.62], [0.34, 0.32], [0.68, 0.0]], [[0.0, 1.02], [0.4, 1.02], [0.9, 1.02]]],
  d: [[[0.68, 0.66], [0.4, 0.8], [0.08, 0.58], [0.1, 0.16], [0.4, 0.0], [0.68, 0.24], [0.76, 0.8], [0.8, 1.4], [0.76, 0.9], [0.76, 0.3], [0.9, 0.02], [1.04, 0.08]]],
  o: [[[0.52, 0.8], [0.2, 0.72], [0.06, 0.36], [0.28, 0.02], [0.64, 0.08], [0.78, 0.44], [0.56, 0.78], [0.42, 0.78]]],
  n: [[[0.08, 0.78], [0.1, 0.4], [0.1, 0.0], [0.14, 0.42], [0.36, 0.78], [0.64, 0.64], [0.66, 0.24], [0.8, 0.0]]],
  e: [[[0.08, 0.4], [0.42, 0.42], [0.74, 0.52], [0.52, 0.8], [0.18, 0.68], [0.06, 0.32], [0.3, 0.02], [0.72, 0.12]]],
  t: [[[0.32, 1.22], [0.3, 0.7], [0.3, 0.2], [0.48, 0.0], [0.68, 0.1]], [[0.02, 0.82], [0.34, 0.82], [0.66, 0.83]]],
  r: [[[0.08, 0.78], [0.1, 0.4], [0.1, 0.0], [0.14, 0.42], [0.34, 0.74], [0.6, 0.74]]],
  a: [[[0.66, 0.64], [0.38, 0.8], [0.08, 0.58], [0.1, 0.16], [0.38, 0.0], [0.64, 0.26], [0.7, 0.76], [0.7, 0.26], [0.86, 0.0]]],
  c: [[[0.7, 0.64], [0.42, 0.8], [0.1, 0.6], [0.1, 0.2], [0.4, 0.0], [0.76, 0.14]]],
  l: [[[0.12, 1.4], [0.1, 0.8], [0.1, 0.22], [0.26, 0.0], [0.4, 0.06]]],
  u: [[[0.08, 0.78], [0.07, 0.4], [0.1, 0.1], [0.34, 0.0], [0.6, 0.2], [0.66, 0.78], [0.66, 0.3], [0.82, 0.0]]],
  k: [[[0.12, 1.4], [0.1, 0.8], [0.1, 0.0]], [[0.66, 0.8], [0.34, 0.5], [0.14, 0.4], [0.36, 0.3], [0.7, 0.0]]],
  s: [[[0.64, 0.68], [0.38, 0.8], [0.12, 0.62], [0.36, 0.42], [0.62, 0.2], [0.38, 0.0], [0.06, 0.12]]],
};
const K = 1.6, SPACE = 0.3;

/** pen is 1 on a letter and falls towards 0 where the line only travels to the next stroke. */
export type Line = { at: V3[]; pen: number[]; len: number[]; mid: V3; wide: number; high: number };

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const canWrite = (text: string) => text.length > 0 && [...text].every((c) => GLYPH[c]);
export const writable = (text: string) => (canWrite(text) ? text : "done");

function curve(p: P[], out: V3[], ox: number, oy: number, z: number) {
  const g = (i: number) => p[Math.max(0, Math.min(p.length - 1, i))];
  for (let i = 0; i < p.length - 1; i++) {
    const [a, b, c, d] = [g(i - 1), g(i), g(i + 1), g(i + 2)];
    for (let k = i ? 1 : 0; k <= 14; k++) {
      const t = k / 14, f = (n: 0 | 1) => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t ** 3);
      // Rise a little along the stroke, so that where it crosses itself one side is on top.
      out.push([ox + f(0) * K, oy + f(1) * K, z + 0.42 * ((i + t) / (p.length - 1))]);
    }
  }
}

function bridge(line: Line, to: V3, toward: V3, first: boolean) {
  const n = line.at.length, a = line.at[n - 1], b = line.at[Math.max(0, n - 2)], far = Math.hypot(to[0] - a[0], to[1] - a[1]);
  const l = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, r = Math.min(first ? 1.6 : 0.7, 0.25 + far * 0.4), back = first ? 0 : -0.75;
  const c1 = [a[0] + ((a[0] - b[0]) / l) * r, a[1] + ((a[1] - b[1]) / l) * r, a[2] + back], c2 = [to[0] - toward[0] * r, to[1] - toward[1] * r, to[2] + back];
  for (let k = 1; k <= 18; k++) {
    const t = k / 19, u = 1 - t;
    line.at.push([0, 1, 2].map((i) => u ** 3 * a[i] + 3 * u * u * t * c1[i] + 3 * u * t * t * c2[i] + t ** 3 * to[i]) as V3);
    line.pen.push(first ? 1 - 0.8 * Math.sin(Math.PI * t) ** 0.8 : 1 - Math.sin(Math.PI * t) ** 0.6);
  }
}

const finish = (line: Line): Line => {
  let d = 0;
  line.len = line.at.map((p, i) => (d += i ? Math.hypot(...p.map((v, k) => v - line.at[i - 1][k])) : 0));
  return line;
};

const kept = new Map<string, Line>();
/** The rope's path from `from` through the text. On a tall screen a long text takes two lines. */
export function write(text: string, tall: boolean, from: V3): Line {
  const key = `${text}|${tall}|${from}`;
  if (kept.has(key)) return kept.get(key)!;
  const comma = text.indexOf(",") + 1, rows = !tall || text.length < 5 || !comma ? [text] : [text.slice(0, comma), text.slice(comma)];
  const size = (row: string) => [...row].reduce((w, c) => w + Math.max(...GLYPH[c].flat().map((p) => p[0])) * K + SPACE, -SPACE);
  const wide = Math.max(...rows.map(size)), drop = 1.4 * K + 0.72, high = 1.4 * K + drop * (rows.length - 1), x0 = from[0] + 2.1;
  const line: Line = { at: [[from[0] - 0.2, from[1], from[2]], from], pen: [1, 1], len: [], mid: [x0 + wide / 2 - 0.12, 0, 0.2], wide, high };
  rows.forEach((row, n) => {
    let x = x0;
    for (const c of row) {
      for (const stroke of GLYPH[c]) {
        const pts: V3[] = [];
        curve(stroke, pts, x, high / 2 - 1.4 * K - n * drop, 0);
        const d = [pts[2][0] - pts[0][0], pts[2][1] - pts[0][1], 0], l = Math.hypot(...d) || 1;
        bridge(line, pts[0], [d[0] / l, d[1] / l, 0], line.at.length === 2);
        line.at.push(...pts); line.pen.push(...pts.map(() => 1));
      }
      x += Math.max(...GLYPH[c].flat().map((p) => p[0])) * K + SPACE;
    }
  });
  kept.set(key, finish(line));
  return line;
}

/** Shapes for the lower half of the page. */
export function figure(name: string): Line {
  if (kept.has(name)) return kept.get(name)!;
  const at: V3[] = [], n = 900, T = Math.PI * 2;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    if (name === "coil") { // in from the left, wound five times, out to the right
      const turns = 5, u = Math.min(1, Math.max(0, (t - 0.14) / 0.72)), a = u * turns * T - Math.PI / 2;
      const out = t < 0.14 ? (t - 0.14) * 46 : t > 0.86 ? (t - 0.86) * 46 : 0;
      at.push([out + mix(-2.3, 2.3, u) + Math.cos(a) * 0.35, -0.1 + (Math.sin(a) + 1) * 1.25 - 1.15, Math.cos(a) * 1.25]);
    } else if (name === "ring") { // a closed figure: the same way round every time
      const a = (t * 1.012 + 0.21) * T;
      at.push([(Math.sin(a) + 2 * Math.sin(2 * a)) * 0.92, (Math.cos(a) - 2 * Math.cos(2 * a)) * 0.92, -Math.sin(3 * a) * 0.75]);
    } else { // "up" and "down" share their first half
      const x = mix(-7.5, 7.5, t), k = Math.max(0, x + 0.6) / 8.1, side = name === "up" ? 1 : -1;
      at.push([x, 0.25 * Math.sin(x * 0.8) + side * (2.6 * k * k * (3 - 2 * k)), 0.3 * Math.cos(x * 0.6) + side * 0.25 * k]);
    }
  }
  const box = name === "coil" ? [5.6, 3.4] : name === "ring" ? [5.4, 5.6] : [9, 4.6];
  const line = finish({ at, pen: at.map(() => 1), len: [], mid: [0, 0, 0], wide: box[0], high: box[1] });
  kept.set(name, line);
  return line;
}
