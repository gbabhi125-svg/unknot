import type { Change, Run, Trace } from "./types";
import { writable } from "./letters";
import type { Kind, Look, Shape } from "./thread";

export type Scene = {
  kind: Kind; at: number; steps: number; tab: string; title: string; text: string;
  answer?: string; look: Look; done: Look; fixes: { label: string; change: Change }[];
};

const recorded: Look = { fibres: ["#23272d", "#59616b", "#c9d0d8"], dye: "#8b949f", shade: "#5d6570" };
export const oldLook = recorded;

export const SCENES: Record<string, Scene> = {
  refund: {
    kind: "knot", at: 1, steps: 7, tab: "Stuck",
    title: "Your AI agent got stuck. Cut it loose.",
    text: "It was asked to refund a lamp and kept looking up the same order. This rope is that run, step by step.",
    look: { fibres: ["#1b0408", "#6d0f18", "#ffb8a0"], dye: "#ffd9c9", shade: "#7a1200" },
    done: { fibres: ["#b32100", "#ff4b1f", "#ffc2ad"], dye: "#ffe1d6", shade: "#8a93a0" },
    fixes: [
      { label: "Make the error say what is wrong", change: { step: 1, output: { error: "Order not found. Use digits only, without the #." } } },
      { label: "Tell the agent that order numbers are digits", change: { instructions: "You help customers with orders. Look an order up before you refund it. Order numbers are digits only." } },
      { label: "Just tell it to try harder", change: { instructions: "You help customers with orders. Look an order up before you refund it. Try harder and never give up." } },
    ],
  },
  freight: {
    kind: "swell", at: 1, steps: 5, tab: "Double",
    title: "Your AI agent doubled the price.",
    text: "The right quote is ₹10,777. Nothing crashed, so nobody noticed. This rope is that run, step by step.",
    answer: "₹23,760",
    look: { fibres: ["#26082f", "#7d1f6a", "#ffa8d8"], dye: "#ffe3f3", shade: "#8a5a00" },
    done: { fibres: ["#8f5200", "#f0a400", "#fff0b8"], dye: "#fff8dc", shade: "#8a93a0" },
    fixes: [
      { label: "Send the weight with its unit", change: { step: 1, output: { shipment_id: "SHP-77", route: "Chennai to Pune", weight_lb: 2640 } } },
      { label: "Tell the agent that the scale reports pounds", change: { instructions: "You quote freight prices. Give the total in rupees. The scale reports pounds, and the rate is for a kilo." } },
      { label: "Just tell it to double check", change: { instructions: "You quote freight prices. Give the total in rupees. Double check your work." } },
    ],
  },
  sales: {
    kind: "vanish", at: 1, steps: 3, tab: "Zero",
    title: "Your AI agent lost a day of sales.",
    text: "The shop sold ₹48,200. The agent read the date the wrong way round and reported nothing. This rope is that run, step by step.",
    answer: "₹0",
    look: { fibres: ["#8fa6ff", "#dbe4ff", "#ffffff"], dye: "#ffe14d", shade: "#060c4a" },
    done: { fibres: ["#0a1690", "#2b3dff", "#b9c6ff"], dye: "#e6ebff", shade: "#8a93a0" },
    fixes: [
      { label: "Send the date the tool expects", change: { step: 1, input: { date: "2026-12-03" } } },
      { label: "Tell the agent how to write dates", change: { instructions: "You answer questions about sales in India, where the day comes first. Write dates as YYYY-MM-DD." } },
      { label: "Just tell it to be careful", change: { instructions: "You answer questions about sales in India. Be careful." } },
    ],
  },
};

const tools = (t: Trace) => t.steps.map((s) => s.kind === "tool");

export function shapeOf(scene: Scene, run?: Run): Shape {
  if (!run) return { kind: scene.kind, at: scene.at, steps: scene.steps, text: scene.answer, tools: Array.from({ length: scene.steps }, (_, i) => i % 2 === 1) };
  const at = Math.min(run.findings[0]?.step ?? scene.at, Math.max(0, run.trace.steps.length - 1));
  const kind = run.solved ? "clean" : run.trace.status === "stopped" ? "knot" : scene.kind === "knot" ? "vanish" : scene.kind;
  return { kind, at, steps: Math.max(1, run.trace.steps.length), text: wordOf(run.trace), tools: tools(run.trace) };
}

/** Shape for a run from the visitor's own file. */
export function shapeOfFile(t: Trace): Shape {
  const seen = new Map<string, number>();
  let at = -1;
  t.steps.forEach((s, i) => { const k = s.name + JSON.stringify(s.input); if (s.kind === "tool" && seen.has(k) && at < 0) at = seen.get(k)!; seen.set(k, i); });
  if (at < 0) at = t.steps.findIndex((s) => s.error);
  const kind: Kind = t.status === "stopped" ? "knot" : t.status === "error" ? "vanish" : "clean";
  return { kind, at: Math.max(0, at), steps: t.steps.length, text: wordOf(t), tools: tools(t) };
}

/** What the rope writes at the end: the amount in the answer, or "done". Nothing if there was no answer. */
export function wordOf(t: Trace): string | undefined {
  if (t.status !== "ok") return undefined;
  return writable(/₹\s?[\d,]+\d|₹\s?\d/.exec(String(t.result))?.[0].replace(/\s/g, "").slice(0, 8) ?? "done");
}
