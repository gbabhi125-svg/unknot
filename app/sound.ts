// Each kind of step has its own note, so a run can be heard. An agent that
// repeats itself sounds like a stuck record.

const SCALE = [0, 3, 5, 7, 10, 12, 15];
let ctx: AudioContext | null = null, out: GainNode | null = null;
const strings = new Map<number, AudioBuffer>();

export function sound(on: boolean) {
  if (!on) { void ctx?.suspend(); return; }
  if (!ctx) {
    ctx = new AudioContext(); out = ctx.createGain(); out.gain.value = 0.5;
    const soft = ctx.createDynamicsCompressor(); out.connect(soft).connect(ctx.destination);
  }
  void ctx.resume();
}
const ready = () => ctx?.state === "running";

/** A plucked string: a burst of noise that goes round and round and loses its edge. */
function string(freq: number): AudioBuffer {
  const key = Math.round(freq * 10);
  if (strings.has(key)) return strings.get(key)!;
  const rate = ctx!.sampleRate, n = Math.round(rate / freq), buf = ctx!.createBuffer(1, rate * 1.6, rate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = i < n ? Math.random() * 2 - 1 : (d[i - n] + d[i - n + (i > n ? -1 : 0)]) * 0.4975;
  strings.set(key, buf);
  return buf;
}

export function pluck(note: number, loud = 0.5, after = 0) {
  if (!ready()) return;
  const src = ctx!.createBufferSource(), vol = ctx!.createGain();
  src.buffer = string(146.83 * 2 ** (note / 12)); vol.gain.value = loud;
  src.connect(vol).connect(out!); src.start(ctx!.currentTime + after);
}

export function stepNote(name: string, model: boolean): number {
  if (model) return 0;
  let h = 7;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return SCALE[1 + (h % (SCALE.length - 1))];
}

export function snip() {
  if (!ready()) return;
  for (const after of [0, 0.055]) {
    const rate = ctx!.sampleRate, buf = ctx!.createBuffer(1, rate * 0.05, rate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3;
    const src = ctx!.createBufferSource(), high = ctx!.createBiquadFilter(), vol = ctx!.createGain();
    src.buffer = buf; high.type = "highpass"; high.frequency.value = after ? 3800 : 2400; vol.gain.value = 0.55;
    src.connect(high).connect(vol).connect(out!); src.start(ctx!.currentTime + after);
  }
}

export const ending = (good: boolean) => (good ? [0, 7, 12, 16, 19, 24] : [0, 1, -11]).forEach((n, i) => pluck(n, 0.42, i * (good ? 0.075 : 0.02)));
