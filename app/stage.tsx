"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SCENES, oldLook, shapeOf, shapeOfFile, wordOf } from "./scenes";
import { Thread } from "./thread";
import type { Change, Info, Json, Run, Step, Trace } from "./types";

/** Set when this page is a run from someone's own machine, opened by `tracelens open` or `tracelens html`. */
type Local = { run: Run & { total: number }; token: string | null };
const local = typeof window === "undefined" ? undefined : (window as unknown as { TRACELENS?: Local }).TRACELENS;
const sceneOf = (t: Trace) => (t.status === "stopped" ? "refund" : t.status === "error" ? "sales" : "freight");
const GAP = 0.72; // share of the screen's height that one step takes to scroll
const SOURCE = { live: "Ran again", replayed: "From the recording", edited: "Your change", blocked: "Blocked" };
type Part = "output" | "input" | "instructions";
const PARTS: Record<Part, string> = { output: "Its answer", input: "What it was sent", instructions: "The agent's instructions" };

async function call<T>(path: string, body?: object): Promise<T> {
  const res = await fetch(path, body && { method: "POST", headers: { "Content-Type": "application/json", ...(local?.token && { "X-Token": local.token }) }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(typeof data?.detail === "string" ? data.detail : "That did not work. Check your change and try again.");
  return data as T;
}
const pretty = (v: Json) => JSON.stringify(v, null, 2);
const list = (v: Json) => (v && typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k.replace(/_/g, " ")} ${x && typeof x === "object" ? (Array.isArray(x) ? (x.length ? `${x.length} rows` : "nothing") : "…") : x}`).join(", ") : String(v ?? "nothing"));

type Part_ = { type?: string; text?: string; name?: string; input?: Json; arguments?: string; content?: Part_[] };
type Message = { content?: string | Part_[] | null; tool_calls?: { function: { name: string; arguments: string } }[] };
/** What a model said and which tools it asked for, in any of the formats TraceLens records. */
function said(output: Json): { text: string; calls: { name: string; args: Json }[] } {
  const o = (output ?? {}) as { message?: Message; choices?: { message?: Message }[]; output?: Part_[]; content?: Part_[] };
  const m = o.message ?? o.choices?.[0]?.message, args = (t?: string): Json => { try { return JSON.parse(t || "{}"); } catch { return t; } };
  const parts = [...(Array.isArray(o.output) ? o.output : []), ...(Array.isArray(o.content) ? o.content : []), ...(Array.isArray(m?.content) ? m.content : [])];
  return {
    text: typeof m?.content === "string" ? m.content : parts.flatMap((p) => p.content ?? [p]).map((p) => p.text ?? "").join(""),
    calls: [...(m?.tool_calls ?? []).map((c) => ({ name: c.function.name, args: args(c.function.arguments) })),
      ...parts.filter((p) => p.type === "tool_use" || p.type === "function_call").map((p) => ({ name: p.name ?? "a tool", args: p.input ?? args(p.arguments) }))],
  };
}

function tell(s: Step): { head: string; body: string } {
  if (s.kind === "model") {
    if (s.error) return { head: "The model call failed", body: s.error.message };
    const { text, calls } = said(s.output);
    if (calls.length) return { head: `The model asks for ${calls.map((c) => c.name).join(" and ")}`, body: calls.map((c) => list(c.args)).join("; ") };
    return { head: "The model answers", body: text || list(s.output) };
  }
  return { head: `${s.name} replies`, body: s.error?.message ?? list(s.output) };
}

const pack = (o: object) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function unpack(hash: string): { s: string; c: Change } | null {
  try {
    const raw = atob(hash.replace(/^#fix=/, "").replace(/-/g, "+").replace(/_/g, "/"));
    const o = JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, (c) => c.charCodeAt(0))));
    return SCENES[o?.s] && o.c && typeof o.c === "object" ? o : null;
  } catch { return null; }
}

function Editor({ step, trace, busy, name, close, go }: { step: Step; trace: Trace; busy: boolean; name: string; close: () => void; go: (c: Change) => void }) {
  const [part, setPart] = useState<Part>("output");
  const first = local && step.kind === "model" ? (([c]) => (c ? pretty(c.args) : said(step.output).text))(said(step.output).calls) : pretty(step.error ?? step.output);
  const [text, setText] = useState(first);
  const [error, setError] = useState("");
  const choose = (p: Part) => { setPart(p); setError(""); setText(p === "instructions" ? String(trace.params.instructions ?? "") : p === "input" ? pretty(step.input) : first); };
  const submit = () => {
    if (part === "instructions") return go({ instructions: text });
    let v: Json;
    try { v = JSON.parse(text); } catch { if (local) return go({ step: step.i, output: text }); return setError("That is not valid JSON. Text needs double quotes around it."); }
    if (part === "input" && (!v || typeof v !== "object" || Array.isArray(v))) return setError('This has to be an object, like {"date": "2026-12-03"}.');
    go(part === "input" ? { step: step.i, input: v } : { step: step.i, output: v });
  };
  return (
    <div className="editor">
      {!local && <div className="ways">
        <p>Try one of these</p>
        {SCENES[name].fixes.map((f) => <button key={f.label} disabled={busy} onClick={() => go(f.change)}>{f.label}</button>)}
      </div>}
      <div className="own">
        <label>{local ? `Change step ${step.i}:` : `Or change step ${step.i} yourself:`}{" "}
          <select value={part} onChange={(e) => choose(e.target.value as Part)}>
            {(Object.keys(PARTS) as Part[]).filter((p) => !local || p !== "input").map((p) => <option key={p} value={p}>{PARTS[p]}</option>)}
          </select>
        </label>
        <textarea aria-label={PARTS[part]} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} maxLength={local ? undefined : part === "instructions" ? 600 : 20000} rows={5} />
        {error && <p role="alert" className="oops">{error}</p>}
        <div className="row"><button className="solid" disabled={busy} onClick={submit}>Run it from here</button><button onClick={close}>Close</button></div>
        {local && <p className="note">This starts your program again. Its own tools really run.</p>}
      </div>
    </div>
  );
}

export default function Stage({ children }: { children: React.ReactNode }) {
  const [name, setName] = useState(local ? sceneOf(local.run.trace) : "refund");
  const [real, setReal] = useState(false);
  const [info, setInfo] = useState<Info | null>(null);
  const [run, setRun] = useState<Run | null>(local?.run ?? null);
  const [fork, setFork] = useState<Run | null>(null);
  const [mine, setMine] = useState<Trace | null>(local?.run.trace ?? null); // a run from the visitor's own file
  const [change, setChange] = useState<Change | null>(null);
  const [at, setAt] = useState(-1);
  const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [landed, setLanded] = useState(true);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  const canvas = useRef<HTMLCanvasElement>(null), stage = useRef<HTMLDivElement>(null), word = useRef<HTMLSpanElement>(null);
  const thread = useRef<Thread | null>(null), turn = useRef(0), glide = useRef(0), still = useRef(false), jump = useRef<number | null>(null), drive = useRef(false), growing = useRef(false);

  const scene = SCENES[name], shown = fork?.trace ?? mine ?? run?.trace, count = shown?.steps.length ?? scene.steps;
  const own = fork?.trace ?? mine;
  const big = mine && own ? (own.status === "ok" ? "DONE" : own.status === "stopped" ? "STUCK" : "BROKE") : fork ? wordOf(fork) : scene.word;
  const fixed = !!fork?.solved;

  // Scrolling and the camera ---------------------------------------------
  const unit = () => (stage.current?.clientHeight ?? 800) * GAP;
  const look = useCallback((v: number) => { thread.current!.view = v; setAt(Math.round(v)); }, []);
  // The camera moves on its own and the scrollbar catches up at the end. The
  // stage is pinned, so nobody sees the scrollbar jump, and nothing can stutter.
  const settle = useCallback((v: number) => { scrollTo(0, (v + 1) * unit()); look(v); drive.current = false; }, [look]);
  const go = useCallback((v: number, ms = 900) => {
    cancelAnimationFrame(glide.current);
    if (still.current || !ms) { settle(v); return Promise.resolve(); }
    const from = thread.current!.view, t0 = performance.now();
    drive.current = true;
    return new Promise<void>((done) => {
      const tick = () => {
        const t = Math.min(1, (performance.now() - t0) / ms), e = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
        look(from + (v - from) * e);
        if (t < 1) glide.current = requestAnimationFrame(tick); else { settle(v); done(); }
      };
      tick();
    });
  }, [look, settle]);

  useEffect(() => {
    still.current = matchMedia("(prefers-reduced-motion: reduce)").matches;
    history.scrollRestoration = "manual";
    const th = (thread.current = new Thread(canvas.current!, still.current)), box = stage.current!;
    th.show(local ? shapeOfFile(local.run.trace) : shapeOf(SCENES.refund), SCENES[local ? sceneOf(local.run.trace) : "refund"].look);
    if (process.env.NODE_ENV !== "production") (window as unknown as { th: Thread }).th = th;
    const onScroll = () => { if (!drive.current) look(Math.max(-1, scrollY / unit() - 1)); };
    // Touching the page during a glide hands control back, from where it is.
    const stop = () => { if (drive.current && !growing.current) { cancelAnimationFrame(glide.current); settle(th.view); } };
    const move = (e: PointerEvent) => th.touch(e.clientX, e.clientY, true), leave = () => th.touch(-999, -999, false);
    const seen = new IntersectionObserver(([e]) => (e.isIntersecting ? th.start() : th.stop()));
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("wheel", stop, { passive: true }); addEventListener("touchstart", stop, { passive: true });
    box.addEventListener("pointermove", move); box.addEventListener("pointerdown", move); box.addEventListener("pointerleave", leave); box.addEventListener("pointerup", (e) => e.pointerType !== "mouse" && leave()); box.addEventListener("pointercancel", leave);
    seen.observe(canvas.current!); onScroll();
    return () => { removeEventListener("scroll", onScroll); removeEventListener("wheel", stop); removeEventListener("touchstart", stop); seen.disconnect(); th.dispose(); };
  }, [look, settle]);

  useEffect(() => { if (thread.current) thread.current.focus = at >= 0 && at < count ? at : -9; }, [at, count]);
  useEffect(() => { if (jump.current !== null) { const v = jump.current; jump.current = null; go(v, 0); } });

  // The word behind the thread fills the width, whatever it says.
  useEffect(() => {
    const el = word.current!, fit = () => {
      const box = stage.current!; el.style.fontSize = "100px";
      const w = el.scrollWidth || 1;
      el.style.fontSize = `${Math.min((box.clientWidth * 0.95 * 100) / w, box.clientHeight * 0.62)}px`;
    };
    fit(); document.fonts?.ready.then(fit); addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, [big, fixed, fork, mine, name]);

  // Runs -------------------------------------------------------------------
  const open = useCallback(async (next: string, useReal = false) => {
    const me = ++turn.current; growing.current = false;
    setName(next); setReal(useReal); setFork(null); setMine(null); setRun(null); setEdit(false); setError(""); setChange(null); setLanded(true); setBusy(true);
    thread.current?.show(shapeOf(SCENES[next]), SCENES[next].look);
    try {
      const got = await call<Run>("/api/run", { scenario: next, real: useReal });
      if (me !== turn.current) return null;
      setRun(got);
      if (useReal) thread.current?.show(shapeOf(SCENES[next], got), SCENES[next].look);
      return got;
    } catch (e) { if (me === turn.current) setError((e as Error).message); return null; }
    finally { if (me === turn.current) setBusy(false); }
  }, []);

  const apply = useCallback(async (which: string, base: Run, c: Change, useReal: boolean) => {
    const me = ++turn.current, th = thread.current!;
    setBusy(true); setError(""); setEdit(false); setChange(c);
    try {
      const asked = call<Run>("/api/fork", { scenario: which, real: useReal, trace: base.trace, ...c });
      asked.catch(() => {});
      const first = c.step === undefined ? 0 : Math.max(0, base.trace.steps.findIndex((s) => s.i === c.step));
      await go(first, 1100);
      const got = await asked;
      if (me !== turn.current) return;
      const cut = Math.max(0, got.trace.steps.findIndex((s) => s.source !== "replayed")), s = SCENES[which], shape = local ? shapeOfFile(got.trace) : shapeOf(s, got);
      th.show(local ? shapeOfFile(base.trace) : shapeOf(s, base), s.look);
      setLanded(false); setFork(got);
      drive.current = growing.current = true;
      const n = got.trace.steps.length;
      th.onTip = (tip) => { if (me === turn.current && !still.current) look(Math.min(n, tip)); };
      th.regrow({ ...shape, cut }, got.solved ? oldLook : s.look, got.solved ? s.done : s.look, () => {
        growing.current = false;
        if (me !== turn.current) return;
        th.onTip = undefined; setLanded(true); go(n, 400);
      });
    } catch (e) { if (me === turn.current) setError((e as Error).message); }
    finally { if (me === turn.current) setBusy(false); }
  }, [go, look]);

  useEffect(() => {
    if (local) return;
    call<Info>("/api/info").then(setInfo).catch(() => {});
    const link = location.hash.startsWith("#fix=") ? unpack(location.hash) : null;
    open(link?.s ?? "refund").then((got) => { if (link && got) setTimeout(() => apply(link.s, got, link.c, false), 1200); });
  }, [open, apply]);

  const fix = (c: Change) => run && apply(name, run, c, real);
  const again = () => { turn.current++; growing.current = false; setFork(null); setChange(null); setLanded(true); setError(""); thread.current?.show(local ? shapeOfFile(local.run.trace) : shapeOf(scene, real ? run ?? undefined : undefined), scene.look); jump.current = -1; };
  const swap = (k: string) => { history.replaceState(null, "", location.pathname); jump.current = -1; open(k, real); };

  async function share() {
    const url = `${location.origin}/#fix=${pack({ s: name, c: change })}`;
    history.replaceState(null, "", url);
    try { if (matchMedia("(pointer: coarse)").matches && navigator.share) await navigator.share({ title: "TraceLens", url }); else await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the address bar has the link */ }
  }

  async function load(file?: File) {
    if (!file) return;
    try {
      if (file.size > 3e6) throw 0;
      const t = JSON.parse(await file.text()) as Trace;
      if (!Array.isArray(t.steps) || !t.steps.length || t.steps.length > 60 || t.steps.some((s) => typeof s?.name !== "string")) throw 0;
      turn.current++; setFork(null); setRun(null); setMine(t); setError(""); setBusy(false); setEdit(false); setLanded(true);
      thread.current!.show(shapeOfFile(t), scene.look); jump.current = -1;
    } catch { setError("That file is not a TraceLens run. Make one with: tracelens export ID > run.json"); go(-1); }
  }

  const step = at >= 0 ? shown?.steps[at] : undefined, end = at >= count;
  const words = step && tell(step), saved = fork?.trace.steps.filter((s) => s.source === "replayed").length ?? 0;

  return (
    <div className="world" data-scene={name} data-fixed={fixed || undefined}>
      <section className="track" style={{ "--n": count + 1, "--gap": GAP } as React.CSSProperties} aria-label="The agent's run">
        <div ref={stage} className="stage" data-edit={(edit && step && !fork) || undefined}>
          <div className="flood" aria-hidden />
          <span ref={word} className="word" aria-hidden data-on={at < 0 || end || undefined} data-wait={!landed || undefined} data-kind={fork ? (fixed ? "clean" : "") : mine ? "" : scene.kind} style={{ "--type": fork || mine ? '"wdth" 100, "wght" 800' : scene.type } as React.CSSProperties}>{big}</span>
          <canvas ref={canvas} aria-hidden />

          <header>
            <b>TraceLens</b>
            {!local && <nav aria-label="Failures">{Object.entries(SCENES).map(([k, s]) => <button key={k} aria-pressed={k === name && !mine} onClick={() => swap(k)}>{s.tab}</button>)}</nav>}
          </header>

          <div className="say" aria-live="polite">
            {error && <p className="oops" role="alert">{error}</p>}
            {at < 0 && !mine && !fork && (
              <>
                <h1>{scene.title}</h1>
                <p>{scene.text}</p>
                <div className="row">
                  <button className="solid" disabled={!run || busy} onClick={() => fix(scene.fixes[0].change)}>Fix one step</button>
                  <button onClick={() => go(0, 1500)}>See what happened</button>
                </div>
              </>
            )}
            {at < 0 && mine && !fork && (
              <>
                <h1>{mine.name || "Your run"}</h1>
                {local ? <p>{mine.reason ? `It stopped after ${local.run.total} steps: ${mine.reason}.` : `${local.run.total} steps, no crash.`}{local.run.total > mine.steps.length && ` Steps ${mine.steps[0].i} to ${mine.steps[mine.steps.length - 1].i} are shown.`}</p>
                  : <p>{mine.steps.length} steps, read on your device. Nothing was uploaded.</p>}
                <div className="row">
                  {local && run?.findings[0] ? <><button className="solid" onClick={() => go(mine.steps.findIndex((s) => s.i === run.findings[0].step), 1500)}>Go to the problem</button><button onClick={() => go(0, 1500)}>Start at step {mine.steps[0].i}</button></>
                    : <button className="solid" onClick={() => go(0, 1500)}>Go through it</button>}
                  {!local && <button onClick={() => swap(name)}>Back to the samples</button>}
                </div>
              </>
            )}
            {at < 0 && fork && <><h1>{fixed ? "Loose again." : "Still broken."}</h1><div className="row"><button className="solid" onClick={() => go(count, 1500)}>See the ending</button><button onClick={again}>Start over</button></div></>}

            {step && words && (
              <>
                <small>Step {step.i}{fork && <mark data-source={step.source}>{SOURCE[step.source]}</mark>}</small>
                {edit && run && !fork ? (
                  <Editor key={step.i} step={step} trace={run.trace} busy={busy} name={name} close={() => setEdit(false)} go={fix} />
                ) : (
                  <>
                    <h2>{words.head}</h2>
                    <p className="body">{words.body}</p>
                    {!fork && run?.findings.filter((f) => f.step === step.i).map((f) => <p key={f.rule} className="hot">{f.text}. Look here first.</p>)}
                    <div className="row">
                      {!fork && (local ? local.token : !mine) && <button className="solid" disabled={busy || !run} onClick={() => setEdit(true)}>Change it</button>}
                      <button aria-label="Previous step" onClick={() => go(at - 1, 600)}>Back</button>
                      <button aria-label="Next step" onClick={() => go(at + 1, 600)}>Next</button>
                    </div>
                  </>
                )}
              </>
            )}

            {end && landed && shown && (
              <>
                <h2>{shown.status === "ok" ? String(shown.result ?? "It ended without a last word.") : `Stopped. ${shown.reason ?? ""}`}</h2>
                {fork ? (
                  <>
                    <p>{fixed ? `${local ? "It ran to the end." : "That is right."} ${saved ? `${saved} of ${count} steps came from the recording` : "Every step ran again"}, and ${fork.spent.live.toLocaleString("en-IN")} new tokens were used${real || local ? "" : ", by estimate"}.` : local ? "It still does not finish." : "That change did not help. The real cause is still there."}</p>
                    <div className="row">
                      <button className="solid" onClick={again}>{fixed ? "Try another fix" : "Try something else"}</button>
                      {!local && <button onClick={share}>{copied ? "Link copied" : "Share this fix"}</button>}
                    </div>
                  </>
                ) : !mine && info && (
                  <><p>It should be {info.scenarios[name].goal}.</p><div className="row"><button className="solid" disabled={busy || !run} onClick={() => fix(scene.fixes[0].change)}>Fix one step</button></div></>
                )}
              </>
            )}
          </div>
        </div>
      </section>

      {!local && <main className="after">
        {children}
        <div className="tail">
          <label className="file">Open your own run<input type="file" accept=".json,application/json" onChange={(e) => { load(e.target.files?.[0]); e.target.value = ""; }} /></label>
          <a href="https://github.com/gbabhi125-svg/tracelens">Code on GitHub</a>
          <a href="https://gbabhilash-portfolio.vercel.app">Built by G B Abhilash</a>
        </div>
        <p className="fine">
          {info?.real ? <>{real ? `Answers come from ${info.real}. ` : "The model here is a small set of rules, so everyone sees the same failure. "}<button disabled={busy} onClick={() => { jump.current = -1; open(name, !real); }}>{real ? "Use the rules again" : `Run it with ${info.real}`}</button></>
            : "The tools run for real on sample data. The model is a small set of rules that stands in for one, so everyone sees the same failure."}
        </p>
      </main>}
    </div>
  );
}
