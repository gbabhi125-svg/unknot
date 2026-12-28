"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SCENES, oldLook, shapeOf, shapeOfFile } from "./scenes";
import { read, SAMPLE } from "./import";
import { ending, pluck, snip, sound, stepNote } from "./sound";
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
  const [error, setError] = useState(""), [own, setOwn] = useState(!!local);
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
      {!own && <div className="ways">
        <p>What should have happened here?</p>
        {SCENES[name].fixes.map((f) => <button key={f.label} disabled={busy} onClick={() => go(f.change)}>{f.label}</button>)}
        <div className="row"><button onClick={() => setOwn(true)}>Write it yourself</button><button onClick={close}>Join it again</button></div>
      </div>}
      {own && <div className="own">
        <label>{local ? `Change step ${step.i}:` : "Write it yourself:"}{" "}
          <select value={part} onChange={(e) => choose(e.target.value as Part)}>
            {(Object.keys(PARTS) as Part[]).filter((p) => !local || p !== "input").map((p) => <option key={p} value={p}>{PARTS[p]}</option>)}
          </select>
        </label>
        <textarea aria-label={PARTS[part]} value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} maxLength={local ? undefined : part === "instructions" ? 600 : 20000} rows={5} />
        {error && <p role="alert" className="oops">{error}</p>}
        <div className="row"><button className="solid" disabled={busy} onClick={submit}>Run it from here</button><button onClick={close}>Join it again</button></div>
        {local && <p className="note">This starts your program again. Its own tools really run.</p>}
      </div>}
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
  const [heard, setHeard] = useState(false);
  const [log, setLog] = useState(""), [wrong, setWrong] = useState(""), [total, setTotal] = useState(local?.run.total ?? 0);

  const canvas = useRef<HTMLCanvasElement>(null), stage = useRef<HTMLDivElement>(null), word = useRef<HTMLSpanElement>(null);
  const thread = useRef<Thread | null>(null), turn = useRef(0), glide = useRef(0), still = useRef(false), jump = useRef<number | null>(null), drive = useRef(false), growing = useRef(false);
  const trail = useRef<SVGPolylineElement>(null), cutRef = useRef<(s: number) => void>(() => {});

  const scene = SCENES[name], shown = fork?.trace ?? mine ?? run?.trace, count = shown?.steps.length ?? scene.steps;
  const own = fork?.trace ?? mine;
  // A run that reached an answer has it written by the rope. One that did not gets a word behind it.
  const status = own?.status ?? (scene.answer ? "ok" : "stopped"), big = status === "ok" ? "" : status === "stopped" ? "STUCK" : "BROKE";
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
    th.show(local ? shapeOfFile(local.run.trace) : shapeOf(SCENES.refund), SCENES[local ? sceneOf(local.run.trace) : "refund"].look, true);
    if (process.env.NODE_ENV !== "production") (window as unknown as { th: Thread }).th = th;
    const onScroll = () => { if (!drive.current) look(Math.max(-1, scrollY / unit() - 1)); };
    // Touching the page during a glide hands control back, from where it is.
    const stop = () => { if (drive.current && !growing.current) { cancelAnimationFrame(glide.current); settle(th.view); } };
    // Drag across the rope, or tap it, to cut it.
    let path: [number, number][] = [], down = false, on: number | null = null, done = false;
    const free = (e: PointerEvent) => !(e.target as Element).closest("button, a, select, textarea, label");
    const move = (e: PointerEvent) => {
      th.touch(e.clientX, e.clientY, true);
      const s = th.hit(e.clientX, e.clientY, 6);
      if (s !== null && on === null) pluck([0, 3, 7, 10, 12][Math.abs(Math.round(s * 2)) % 5], 0.16);
      on = s; box.dataset.over = s === null ? "" : "yes";
      if (!down || done) return;
      const at = box.getBoundingClientRect(); path.push([e.clientX - at.left, e.clientY - at.top]);
      const [a, z] = [path[0], path[path.length - 1]];
      trail.current!.setAttribute("points", path.slice(-24).map((p) => p.join()).join(" "));
      if (s !== null && Math.hypot(z[0] - a[0], z[1] - a[1]) > 34) { done = true; cutRef.current(s); }
    };
    const press = (e: PointerEvent) => { if (free(e)) { down = true; done = false; const at = box.getBoundingClientRect(); path = [[e.clientX - at.left, e.clientY - at.top]]; } move(e); };
    const lift = (e: PointerEvent) => {
      if (down && !done && path.length < 6) { const s = th.hit(e.clientX, e.clientY, 10); if (s !== null) cutRef.current(s); }
      down = false; trail.current?.setAttribute("points", "");
      if (e.pointerType !== "mouse") leave();
    };
    const leave = () => { th.touch(-999, -999, false); down = false; on = null; trail.current?.setAttribute("points", ""); };
    const seen = new IntersectionObserver(([e]) => (e.isIntersecting ? th.start() : th.stop()));
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("wheel", stop, { passive: true }); addEventListener("touchstart", stop, { passive: true });
    box.addEventListener("pointermove", move); box.addEventListener("pointerdown", press); box.addEventListener("pointerleave", leave); box.addEventListener("pointerup", lift); box.addEventListener("pointercancel", leave);
    seen.observe(canvas.current!); onScroll();
    return () => { removeEventListener("scroll", onScroll); removeEventListener("wheel", stop); removeEventListener("touchstart", stop); seen.disconnect(); th.dispose(); };
  }, [look, settle]);

  useEffect(() => { if (thread.current) thread.current.focus = at >= 0 && at < count ? at : -9; }, [at, count]);
  // Every step sounds its note as the camera reaches it.
  const note = at >= 0 && at < count ? shown?.steps[at] : undefined, noted = note && stepNote(note.name, note.kind === "model");
  useEffect(() => { if (noted !== undefined) pluck(noted, 0.5); }, [at, noted]);
  useEffect(() => { if (!fork) thread.current?.part(edit || busy && change ? at + 0.4 : null); }, [edit, busy, change, at, fork]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as Element).closest?.("textarea, select, input") || e.metaKey || e.ctrlKey || e.altKey || scrollY > stage.current!.parentElement!.offsetHeight) return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); go(Math.max(-1, Math.min(count, at + (e.key === "ArrowRight" ? 1 : -1))), 600); }
      if (e.key === "c") cutRef.current(at);
      if (e.key === "Escape") setEdit(false);
    };
    addEventListener("keydown", key); return () => removeEventListener("keydown", key);
  }, [at, count, go]);
  useEffect(() => { if (jump.current !== null) { const v = jump.current; jump.current = null; go(v, 0); } });

  // The word behind the thread fills the width, whatever it says.
  useEffect(() => {
    if (!big) return;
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
    thread.current?.show(shapeOf(SCENES[next]), SCENES[next].look, true);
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
        ending(got.solved);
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
  const again = () => { turn.current++; growing.current = false; setFork(null); setChange(null); setLanded(true); setError(""); thread.current?.show(local ? shapeOfFile(local.run.trace) : shapeOf(scene, real ? run ?? undefined : undefined), scene.look, true); jump.current = -1; };
  // The part of the page that knows what a cut means.
  useEffect(() => {
    cutRef.current = (s) => {
      if (busy || fork || !run || edit || (local ? !local.token : mine)) return;
      const found = run.trace.steps.findIndex((x) => x.i === run.findings[0]?.step);
      // From a distance the cut goes to the step that TraceLens points at. Up close it goes where you cut.
      const to = at < 0 || at >= count ? (found >= 0 ? found : local ? 0 : scene.at) : Math.max(0, Math.min(count - 1, Math.round(s - 0.3)));
      snip(); navigator.vibrate?.(18); thread.current!.part(s < 0 ? to + 0.4 : s);
      setTimeout(() => go(to, 900).then(() => setEdit(true)), still.current ? 0 : 380);
    };
  });
  const hear = () => { sound(!heard); setHeard(!heard); };
  const swap = (k: string) => { history.replaceState(null, "", location.pathname); jump.current = -1; open(k, real); };

  async function share() {
    const url = `${location.origin}/#fix=${pack({ s: name, c: change })}`;
    history.replaceState(null, "", url);
    try { if (matchMedia("(pointer: coarse)").matches && navigator.share) await navigator.share({ title: "TraceLens", url }); else await navigator.clipboard.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* the address bar has the link */ }
  }

  /** Read a log that the visitor brought and draw it. */
  function check(text: string) {
    try {
      const got = read(text), t = got.trace, look = sceneOf(t);
      turn.current++; growing.current = false; setFork(null); setEdit(false); setChange(null); setError(""); setWrong(""); setBusy(false); setLanded(true);
      setName(look); setTotal(got.total); setMine(t); setRun({ trace: t, findings: got.findings, spent: { live: 0, replayed: 0 }, solved: false });
      thread.current!.show(shapeOfFile(t), SCENES[look].look, true); jump.current = -1;
    } catch (e) { setWrong((e as Error).message); }
  }
  async function load(file?: File) {
    if (!file) return;
    if (file.size > 3e7) return setWrong("That file is over 30 MB. Paste the part you care about.");
    check(await file.text());
  }

  const step = at >= 0 ? shown?.steps[at] : undefined, end = at >= count;
  const words = step && tell(step), saved = fork?.trace.steps.filter((s) => s.source === "replayed").length ?? 0;

  return (
    <div className="world" data-scene={name} data-fixed={fixed || undefined}>
      <section className="track" style={{ "--n": count + 1, "--gap": GAP } as React.CSSProperties} aria-label="The agent's run">
        <div ref={stage} className="stage" data-edit={(edit && step && !fork) || undefined}>
          <div className="flood" aria-hidden />
          <span ref={word} className="word" aria-hidden data-on={at < 0 || end || undefined} data-wait={!landed || undefined} >{big}</span>
          <canvas ref={canvas} aria-hidden />
          <svg className="trail" aria-hidden><polyline ref={trail} /></svg>

          <header>
            <b>TraceLens</b>
            {!local && <nav aria-label="Failures">{Object.entries(SCENES).map(([k, s]) => <button key={k} aria-pressed={k === name && !mine} onClick={() => swap(k)}>{s.tab}</button>)}</nav>}
            <button className="hear" aria-pressed={heard} aria-label="Sound" onClick={hear}>
              <svg viewBox="0 0 24 24" aria-hidden><path d="M3 9v6h4l6 5V4L7 9z" />{heard ? <path className="wave" d="M16.5 8.5a5 5 0 0 1 0 7M19.3 5.6a9 9 0 0 1 0 12.8" /> : <path className="wave" d="m17 9.5 5 5m0-5-5 5" />}</svg>
            </button>
          </header>

          <div className="say" aria-live="polite">
            {error && <p className="oops" role="alert">{error}</p>}
            {at < 0 && !mine && !fork && (
              <>
                <h1>{scene.title}</h1>
                <p>{scene.text} <b>{scene.kind === "knot" ? "Swipe across the knot to cut it." : "Swipe across the rope to cut it."}</b></p>
                <div className="row">
                  <button className="solid" disabled={!run || busy} onClick={() => cutRef.current(-1)}>Cut it for me</button>
                  <a href="#check">Check my agent</a>
                </div>
              </>
            )}
            {at < 0 && mine && !fork && (
              <>
                <h1>{local ? mine.name || "Your run" : mine.status === "stopped" ? "Your agent got stuck." : mine.status === "error" ? "Your agent never answered." : run?.findings.length ? "It answered, but look closer." : "Nothing looks wrong."}</h1>
                <p>{local ? (mine.reason ? `It stopped after ${total} steps: ${mine.reason}.` : `${total} steps, no crash.`) : <>{run?.findings[0] ? <b>{run.findings[0].text}.</b> : "No loops, errors, empty answers or oversized answers."} {total} steps, read on your device.</>}{total > mine.steps.length && ` Steps ${mine.steps[0].i} to ${mine.steps[mine.steps.length - 1].i} are shown.`}</p>
                <div className="row">
                  {run?.findings[0] ? <><button className="solid" onClick={() => go(mine.steps.findIndex((s) => s.i === run.findings[0].step), 1500)}>Go to the problem</button>{local && <button onClick={() => go(0, 1500)}>Start at step {mine.steps[0].i}</button>}</>
                    : <button className="solid" onClick={() => go(0, 1500)}>Go through it</button>}
                  {!local && <button onClick={() => swap(name)}>Back to the samples</button>}
                </div>
              </>
            )}
            {at < 0 && fork && <><h1>{fixed ? "Fixed." : "Still broken."}</h1><div className="row"><button className="solid" onClick={() => go(count, 1500)}>See the ending</button><button onClick={again}>Start over</button></div></>}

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
                    {mine && !local && run?.findings.some((f) => f.step === step.i) && <p>To change this and run it again, <a href="#record">record it with one command</a>.</p>}
                    <div className="row">
                      {!fork && (local ? local.token : !mine) && <button className="solid" disabled={busy || !run} onClick={() => cutRef.current(at)}>Cut here</button>}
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
                  <><p>It should be {info.scenarios[name].goal}.</p><div className="row"><button className="solid" disabled={busy || !run} onClick={() => cutRef.current(-1)}>Cut it for me</button></div></>
                )}
              </>
            )}
          </div>
        </div>
      </section>

      {!local && <main className="after">
        <section className="part check" id="check" data-tone="green">
          <h2>Check your own agent.</h2>
          <form onSubmit={(e) => { e.preventDefault(); check(log); }}>
            <label htmlFor="log">Paste its messages: the JSON list it sent to the model, or a log with one JSON object per line. It is read in your browser and never uploaded.</label>
            <textarea id="log" value={log} onChange={(e) => { setLog(e.target.value); setWrong(""); }} spellCheck={false} placeholder={'[{"role": "user", "content": "..."}, ...]'} />
            {wrong && <p className="oops" role="alert">{wrong}</p>}
            <div className="row">
              <button className="solid" disabled={!log.trim()}>Find the problem</button>
              <button type="button" onClick={() => { setLog(SAMPLE); setWrong(""); }}>Use a sample</button>
              <span className="file">Open a file<input type="file" aria-label="Open a file" accept=".json,.jsonl,.txt,.log,application/json" onChange={(e) => { load(e.target.files?.[0]); e.target.value = ""; }} /></span>
            </div>
          </form>
        </section>
        {children}
        <footer className="foot">
        <div className="tail">
          <a href="https://github.com/gbabhi125-svg/tracelens">Code on GitHub</a>
          <a href="https://gbabhilash-portfolio.vercel.app">Built by G B Abhilash</a>
        </div>
        <p className="fine">
          {info?.real ? <>{real ? `Answers come from ${info.real}. ` : "The model here is a small set of rules, so everyone sees the same failure. "}<button disabled={busy} onClick={() => { jump.current = -1; open(name, !real); }}>{real ? "Use the rules again" : `Run it with ${info.real}`}</button></>
            : "The tools run for real on sample data. The model is a small set of rules that stands in for one, so everyone sees the same failure."}
        </p>
        </footer>
      </main>}
    </div>
  );
}
