"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Change, Info, Json, Row, Run, Step } from "./types";

const FIX: Record<string, { label: string; change: Change }> = {
  refund: { label: "make the error say what is wrong", change: { step: 1, output: { error: "Order not found. Use digits only, without the #." } } },
  freight: { label: "say that the weight is in pounds", change: { step: 1, output: { shipment_id: "SHP-77", route: "Chennai to Pune", weight_lb: 2640 } } },
  sales: { label: "send the date the tool expects", change: { step: 1, input: { date: "2026-12-03" } } },
};
const SOURCE = { live: "ran", replayed: "from recording", edited: "your change", blocked: "blocked" };

async function call<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(typeof data?.detail === "string" ? data.detail : "That did not work. Check your change and try again.");
  return data as T;
}

const show = (v: Json) => JSON.stringify(v, null, 2);

function gist(step: Step): string {
  if (step.error) return step.error.message;
  const out = step.output as { message?: { content?: string; tool_calls?: { function: { name: string; arguments: string } }[] } } | null;
  const made = out?.message?.tool_calls?.[0]?.function;
  if (made) return `asks for ${made.name}(${Object.values(JSON.parse(made.arguments || "{}")).join(", ")})`;
  if (out?.message) return out.message.content ?? "";
  if (step.kind === "tool" && out && typeof out === "object")
    return Object.entries(out).map(([k, v]) => `${k}: ${typeof v === "object" ? (Array.isArray(v) ? `${v.length} rows` : "…") : v}`).join(", ");
  return String(out ?? "");
}

function Cell({ step, side, on, pick, flag }: { step?: Step; side: "a" | "b"; on: boolean; pick: () => void; flag?: boolean }) {
  if (!step) return <span className="cell gap" aria-hidden />;
  return (
    <button className={`cell ${side} ${step.source}`} aria-pressed={on} onClick={pick}>
      <span className="who">
        <b>{step.i}</b> {step.kind === "model" ? "model" : step.name}{" "}
        {flag && <i title="Worth a look">look here</i>}
      </span>
      <span className="gist">{gist(step)}</span>
      {side === "b" && <span className="src">{SOURCE[step.source]}</span>}
    </button>
  );
}

function End({ run, label, goal }: { run: Run; label: string; goal: string }) {
  const t = run.trace;
  return (
    <div className={`end ${run.solved ? "good" : "bad"}`}>
      <h3>{label}</h3>
      <p>{t.status === "ok" ? String(t.result) : `Stopped: ${t.reason}.`}</p>
      <small>{run.solved ? "Right answer." : `Wrong. It should be ${goal}.`}</small>
    </div>
  );
}

export default function Recorder() {
  const [info, setInfo] = useState<Info | null>(null);
  const [name, setName] = useState("refund");
  const [real, setReal] = useState(false);
  const [base, setBase] = useState<Run | null>(null);
  const [fork, setFork] = useState<Run | null>(null);
  const [at, setAt] = useState<{ side: "a" | "b"; i: number }>({ side: "a", i: 1 });
  const [tab, setTab] = useState<"output" | "input" | "instructions">("output");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const turn = useRef(0);
  const tape = useRef<HTMLDivElement>(null);

  const start = useCallback(async (next: string, useReal: boolean) => {
    const mine = ++turn.current;
    setName(next); setReal(useReal); setFork(null); setBase(null); setError(""); setBusy(true);
    try {
      const run = await call<Run>("/api/run", { scenario: next, real: useReal });
      if (mine !== turn.current) return;
      setBase(run);
      setAt({ side: "a", i: Math.min(run.findings[0]?.step ?? 1, run.trace.steps.length - 1) });
      setTab("output");
    } catch (e) {
      if (mine === turn.current) setError((e as Error).message);
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    call<Info>("/api/info").then(setInfo).catch(() => setError("The server did not answer. Reload the page to try again."));
    start("refund", false);
  }, [start]);

  const run = at.side === "b" && fork ? fork : base;
  const step = run?.trace.steps[at.i];

  useEffect(() => {
    if (!step || !run) return;
    setText(tab === "instructions" ? String(run.trace.params.instructions ?? "") : show(tab === "input" ? step.input : step.error ?? step.output));
  }, [step, run, tab]);

  async function replay(change: Change) {
    if (!base) return;
    const mine = ++turn.current;
    setBusy(true); setError("");
    try {
      const next = await call<Run>("/api/fork", { scenario: name, real, trace: base.trace, ...change });
      if (mine !== turn.current) return;
      setFork(next);
      tape.current?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    } catch (e) {
      if (mine === turn.current) setError((e as Error).message);
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  }

  function submit() {
    if (tab === "instructions") return replay({ instructions: text });
    let value: Json;
    try { value = JSON.parse(text); } catch { return setError("That is not valid JSON. Text needs double quotes around it."); }
    if (tab === "input" && (typeof value !== "object" || value === null || Array.isArray(value))) return setError('The input has to be an object, like {"date": "2026-12-03"}.');
    return replay({ step: at.i, [tab]: value });
  }

  function fill() {
    const { change } = FIX[name];
    const side = change.output !== undefined ? "output" : "input";
    const target = base?.trace.steps.find((s) => s.kind === "tool");
    if (!target) return;
    setAt({ side: "a", i: target.i }); setTab(side);
    // Runs after the effect that loads the recorded value into the editor.
    setTimeout(() => setText(show(change[side])), 0);
  }

  const scenario = info?.scenarios[name];
  const rows: Row[] = fork?.diff ?? base?.trace.steps.map((s) => ({ state: "same", a: s.i, b: null })) ?? [];
  const canEdit = at.side === "a";

  return (
    <section className="lab" aria-busy={busy}>
      <div className="pick" role="group" aria-label="Choose an agent">
        {Object.entries(info?.scenarios ?? {}).map(([k, s]) => (
          <button key={k} aria-pressed={k === name} onClick={() => start(k, real)}>{s.title}</button>
        ))}
      </div>
      {scenario && <p className="task"><b>Task</b> {scenario.task}</p>}

      {error && <p className="error" role="alert">{error}</p>}

      <div className={`tape ${fork ? "two" : ""}`} ref={tape}>
        {fork && <div className="heads" aria-hidden><span>Recorded</span><span>With your change</span></div>}
        <ol>
          {rows.map((r, n) => (
            <li key={n} className={r.state}>
              <Cell side="a" step={r.a === null ? undefined : base?.trace.steps[r.a]} on={at.side === "a" && at.i === r.a}
                flag={!!base?.findings.some((f) => f.step === r.a)} pick={() => setAt({ side: "a", i: r.a! })} />
              {fork && <Cell side="b" step={r.b === null ? undefined : fork.trace.steps[r.b]} on={at.side === "b" && at.i === r.b}
                pick={() => setAt({ side: "b", i: r.b! })} />}
            </li>
          ))}
        </ol>
      </div>

      <div className="ends" aria-live="polite">
        {base && scenario && <End run={base} label="Recorded run" goal={scenario.goal} />}
        {fork && scenario && <End run={fork} label="With your change" goal={scenario.goal} />}
        {fork && fork.spent.replayed > 0 && (
          <p className="saved"><b>{fork.spent.replayed.toLocaleString("en-IN")}</b> tokens came from the recording, <b>{fork.spent.live.toLocaleString("en-IN")}</b> were new{real ? "" : " (estimated)"}.</p>
        )}
      </div>

      {step && base && (
        <div className="edit">
          <div className="edithead">
            <h3>Step {step.i}: {step.kind === "model" ? "model call" : step.name}</h3>
            {base.findings.filter((f) => canEdit && f.step === step.i).map((f) => <p key={f.rule}>{f.text}.</p>)}
          </div>
          <div className="tabs" role="group" aria-label="Part of the step">
            {(["output", "input", "instructions"] as const).map((t) => (
              <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{{ output: "Answer", input: "Input", instructions: "Agent's instructions" }[t]}</button>
            ))}
          </div>
          <textarea aria-label={`Step ${step.i} ${tab}`} value={text} readOnly={!canEdit} spellCheck={false} maxLength={tab === "instructions" ? 600 : 20000}
            rows={Math.min(14, Math.max(4, text.split("\n").length + 1))} onChange={(e) => setText(e.target.value)} />
          {canEdit ? (
            <div className="act">
              <button className="go" disabled={busy} onClick={submit}>{busy ? "Running" : tab === "instructions" ? "Replay with these instructions" : `Replay from step ${step.i}`}</button>
              <button className="hint" disabled={busy} onClick={fill}>Show me a fix: {FIX[name].label}</button>
            </div>
          ) : <p className="note">This step is from the replay. Pick a step in the recorded run to change it.</p>}
        </div>
      )}

      <p className="note">
        {info?.real ? (
          <>
            {real ? `Answers come from ${info.real}. ` : "Answers come from a small set of rules that stands in for a model, so every visitor sees the same failure. "}
            <button className="link" disabled={busy} onClick={() => start(name, !real)}>{real ? "Use the stand-in" : `Run it with ${info.real}`}</button>
          </>
        ) : "The tools run for real on sample data. The model is a small set of rules that stands in for one, so every visitor sees the same failure."}
      </p>
    </section>
  );
}
