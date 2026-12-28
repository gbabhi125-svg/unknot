// Reads an agent's log in any of the usual shapes and finds where it went wrong.
// It all happens in the browser. Nothing is sent anywhere.
import type { Json, Step, Trace } from "./types";

type Obj = Record<string, unknown>;
type Found = { step: number; rule: string; text: string };
export type Read = { trace: Trace; findings: Found[]; total: number };
const SHOWN = 60;

const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const objs = (v: unknown): Obj[] => (Array.isArray(v) ? (v.map(obj).filter(Boolean) as Obj[]) : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const parse = (v: unknown): Json => { if (typeof v !== "string") return v as Json; try { return JSON.parse(v); } catch { return v; } };
const plain = (v: unknown): string => (typeof v === "string" ? v : objs(v).map((b) => str(b.text) || plain(b.content)).filter(Boolean).join("\n"));

/** One JSON value, or one per line. */
function values(text: string): unknown[] {
  const t = text.trim().replace(/^```\w*\n|\n```$/g, "");
  try { const v = JSON.parse(t); return Array.isArray(v) ? v : [v]; } catch { /* try it line by line */ }
  return t.split("\n").flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

/** Unwraps the envelopes that logs put around messages. */
function messages(v: unknown): Obj[] {
  const o = obj(v);
  if (!o) return [];
  const inner = obj(o.kwargs) ?? obj(o.data);
  if (inner && (inner.content !== undefined || inner.tool_calls)) return [{ role: (str(o.type) || str((o.id as string[])?.at?.(-1))).toLowerCase(), ...inner }];
  if (obj(o.message) && !Array.isArray(o.choices)) return messages({ ...(o.message as Obj) });
  if (obj(o.payload)) return messages(o.payload);
  if (obj(o.request) || obj(o.response)) return [...messages(o.request), ...messages(o.response)];
  const many = [o.messages, o.input, o.inputs, o.output, o.outputs].filter((m) => Array.isArray(m) || obj(m)).flatMap((m) => (Array.isArray(m) ? m : [m]).flatMap(messages));
  const said = objs(o.choices).flatMap((c) => messages(c.message));
  if (many.length || said.length) return [...many, ...said];
  return o.role || o.type || o.tool_calls ? [o] : [];
}

type Call = { id: string; name: string; args: Json };
type Event = { said?: string; calls?: Call[] } | { result: unknown; id: string; name: string; bad: boolean };

function events(m: Obj): Event[] {
  const role = str(m.role) || str(m.type), kind = str(m.type), out: Event[] = [];
  if (kind === "function_call") return [{ calls: [{ id: str(m.call_id), name: str(m.name), args: parse(m.arguments) }] }];
  if (kind === "function_call_output") return [{ result: m.output, id: str(m.call_id), name: "", bad: false }];
  if (/^(tool|function|toolmessage)$/.test(role)) return [{ result: m.content, id: str(m.tool_call_id), name: str(m.name), bad: m.status === "error" }];
  const blocks = objs(m.content);
  if (/^(assistant|ai|aimessage|aimessagechunk|model)$/.test(role)) {
    const calls = [
      ...objs(m.tool_calls).map((c) => { const f = obj(c.function); return { id: str(c.id), name: str(f?.name) || str(c.name) || "tool", args: parse(f ? f.arguments : c.args) }; }),
      ...blocks.filter((b) => b.type === "tool_use").map((b) => ({ id: str(b.id), name: str(b.name), args: b.input as Json })),
    ].filter((c, i, all) => !c.id || all.findIndex((x) => x.id === c.id) === i);
    const said = typeof m.content === "string" ? m.content : plain(blocks.filter((b) => /text/.test(str(b.type))));
    if (said.trim() || calls.length) out.push({ said, calls });
  }
  for (const b of blocks) if (b.type === "tool_result") out.push({ result: b.content, id: str(b.tool_use_id), name: "", bad: b.is_error === true });
  return out;
}

const failed = (v: Json) => { const o = obj(v); return o ? !!(o.error || o.exception) || o.ok === false : /^\s*(error\b|traceback|exception\b|\w+error:)/i.test(String(v ?? "")); };
const empty = (v: Json) => v === null || v === "" || (Array.isArray(v) ? !v.length : !!obj(v) && Object.values(v as object).some((x) => Array.isArray(x) && !x.length) && Object.values(v as object).every((x) => !x || (Array.isArray(x) && !x.length)));

function look(steps: Step[]): Found[] {
  const out: Found[] = [], runs = new Map<string, number[]>();
  for (const s of steps) if (s.kind === "tool") { const k = s.name + JSON.stringify(s.input); runs.set(k, [...(runs.get(k) ?? []), s.i]); }
  for (const at of runs.values()) {
    const same = at.filter((i) => JSON.stringify(steps[i].output) === JSON.stringify(steps[at[0]].output)).length;
    if (same >= 3) out.push({ step: at[0], rule: "repeat", text: `${steps[at[0]].name} ran ${same} times with the same input and gave the same answer` });
  }
  const taken = new Set([...runs.values()].filter((a) => a.length >= 3).flat()), all = steps.reduce((n, s) => n + JSON.stringify(s.output ?? "").length, 0);
  for (const s of steps) {
    if (s.kind !== "tool" || taken.has(s.i)) continue;
    const size = JSON.stringify(s.output ?? "").length;
    if (s.error || failed(s.output)) out.push({ step: s.i, rule: "error", text: `${s.name} failed` });
    else if (empty(s.output)) out.push({ step: s.i, rule: "empty", text: `${s.name} came back empty and the agent carried on` });
    else if (size > 8000 && size > all / 2) out.push({ step: s.i, rule: "large", text: `${s.name} returned ${size.toLocaleString("en-IN")} characters, more than everything else put together` });
  }
  const rank = ["repeat", "empty", "error", "large"];
  return out.sort((a, b) => rank.indexOf(a.rule) - rank.indexOf(b.rule) || a.step - b.step);
}

export function read(text: string, name = "Your agent"): Read {
  const got = values(text), own = obj(got[0]);
  if (got.length === 1 && own && Array.isArray(own.steps) && own.steps.length && own.steps.every((s) => str(obj(s)?.name) && str(obj(s)?.kind))) {
    const trace = own as unknown as Trace;
    return cut({ ...trace, params: trace.params ?? {}, steps: trace.steps.map((s, i) => ({ ...s, i })) });
  }
  const steps: Step[] = [], calls = new Map<string, Call>();
  const add = (kind: "model" | "tool", n: string, input: Json, output: Json, bad = false) => steps.push({
    i: steps.length, kind, name: n, input, output, source: "live", error: bad ? { type: "Error", message: plain(output) || JSON.stringify(output), args: [] } : null, ms: 0,
  } as unknown as Step);
  for (const e of got.flatMap(messages).flatMap(events)) {
    if ("result" in e) {
      const c = calls.get(e.id), v = parse(typeof e.result === "string" ? e.result : plain(e.result) || e.result);
      add("tool", c?.name || e.name || "tool", c?.args ?? null, v ?? null, e.bad);
      continue;
    }
    e.calls?.forEach((c) => calls.set(c.id, c));
    const last = steps[steps.length - 1], tool_calls = (e.calls ?? []).map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } }));
    if (last?.kind === "model") { // logs often write one turn as several lines
      const m = (last.output as { message: { content: string; tool_calls: Json[] } }).message;
      m.content = [m.content, e.said].filter(Boolean).join("\n"); m.tool_calls.push(...tool_calls);
    } else add("model", "model", null, { message: { role: "assistant", content: e.said ?? "", tool_calls } } as unknown as Json);
  }
  if (!steps.length) throw new Error("No agent steps found in that. Paste the list of messages your agent sent and received, as JSON or one JSON object per line.");
  const end = steps[steps.length - 1], m = end.kind === "model" ? (end.output as { message: { content: string; tool_calls: Json[] } }).message : null;
  const answer = m && !m.tool_calls.length ? m.content : null, loop = look(steps).find((f) => f.rule === "repeat");
  return cut({
    id: "pasted", name, params: {}, status: answer !== null ? "ok" : loop ? "stopped" : "error",
    reason: answer !== null ? null : loop ? loop.text : "it ended without an answer", result: answer, steps,
  } as unknown as Trace);
}

/** The drawing holds 60 steps, so a longer run shows the part around its first problem. */
function cut(trace: Trace): Read {
  const total = trace.steps.length, findings = look(trace.steps), start = Math.max(0, Math.min(total, Math.max((findings[0]?.step ?? 0) + SHOWN / 2, SHOWN)) - SHOWN);
  return { total, findings: findings.filter((f) => f.step >= start && f.step < start + SHOWN), trace: { ...trace, steps: trace.steps.slice(start, start + SHOWN) } };
}

export const SAMPLE = JSON.stringify([
  { role: "user", content: "Find me a train from Mysuru to Hampi on Friday." },
  ...[1, 2, 3, 4].flatMap((n) => [
    { role: "assistant", content: null, tool_calls: [{ id: `call_${n}`, type: "function", function: { name: "search_trains", arguments: '{"from": "Mysuru", "to": "Hampi"}' } }] },
    { role: "tool", tool_call_id: `call_${n}`, content: '{"error": "No station called Hampi. The nearest is Hosapete."}' },
  ]),
], null, 1);
