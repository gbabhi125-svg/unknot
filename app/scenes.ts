import type { Change, Run, Trace } from "./types";
import type { Kind, Look, Shape } from "./thread";

export type Scene = {
  kind: Kind; at: number; steps: number; tab: string; title: string; text: string;
  word: string; type: string; look: Look; done: Look; fixes: { label: string; change: Change }[];
};

const recorded: Look = { fibres: ["#23272d", "#59616b", "#c9d0d8"], dye: "#8b949f", shade: "#5d6570" };
export const oldLook = recorded;

export const SCENES: Record<string, Scene> = {
  refund: {
    kind: "knot", at: 1, steps: 7, tab: "Stuck",
    title: "This agent tied itself in a knot.",
    text: "Asked to refund a broken lamp, it looked up the order, failed, and tried the same thing again and again. Change one step and it comes loose.",
    word: "STUCK", type: '"wdth" 72, "wght" 900',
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
    title: "This agent more than doubled the price.",
    text: "It quoted ₹23,760 to send a shipment that costs ₹10,777. Nothing crashed, so nobody noticed. Find the step that swelled and fix it.",
    word: "₹23,760", type: '"wdth" 104, "wght" 900',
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
    title: "This agent lost a whole day of sales.",
    text: "The shop sold ₹48,200 on 3 December. The agent read the date the American way, found an empty day, and reported zero with full confidence.",
    word: "₹0", type: '"wdth" 60, "wght" 100',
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
  if (!run) return { kind: scene.kind, at: scene.at, steps: scene.steps, tools: Array.from({ length: scene.steps }, (_, i) => i % 2 === 1) };
  const at = Math.min(run.findings[0]?.step ?? scene.at, Math.max(0, run.trace.steps.length - 1));
  const kind = run.solved ? "clean" : run.trace.status === "stopped" ? "knot" : scene.kind === "knot" ? "vanish" : scene.kind;
  return { kind, at, steps: Math.max(1, run.trace.steps.length), tools: tools(run.trace) };
}

/** Shape for a run from the visitor's own file. */
export function shapeOfFile(t: Trace): Shape {
  const seen = new Map<string, number>();
  let at = -1;
  t.steps.forEach((s, i) => { const k = s.name + JSON.stringify(s.input); if (s.kind === "tool" && seen.has(k) && at < 0) at = seen.get(k)!; seen.set(k, i); });
  if (at < 0) at = t.steps.findIndex((s) => s.error);
  const kind: Kind = t.status === "stopped" ? "knot" : t.status === "error" ? "vanish" : "clean";
  return { kind, at: Math.max(0, at), steps: t.steps.length, tools: tools(t) };
}

export function wordOf(run: Run): string {
  if (run.trace.status !== "ok") return "STUCK";
  return /₹\s?[\d,]+/.exec(String(run.trace.result))?.[0].replace(/\s/g, "") ?? "DONE";
}
