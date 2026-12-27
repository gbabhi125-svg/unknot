"""The tracelens command."""
from __future__ import annotations

import argparse
import importlib
import json
import os
import re
import shlex
import sys
import time
import webbrowser
from pathlib import Path

from . import Store, Trace, check, demo, diff, findings, spent, viewer
from .analyze import words
from .formats import text_of, tool_calls
from .proxy import Proxy, Recorder, run

TEST = '''"""Runs the program against a recorded run. No model is called, so it is free and needs no key."""
import subprocess
import sys
from pathlib import Path

RUN = Path(__file__).with_name({file!r})
COMMAND = {command}


def test_{name}():
    done = subprocess.run([sys.executable, "-m", "tracelens", "replay", str(RUN), "--offline", "--", *COMMAND])
    assert done.returncode == 0
'''


def _short(value, width: int) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    text = " ".join(text.split())
    return text if len(text) <= width else text[: width - 3] + "..."


def _said(s):
    if s.error:
        return s.error["message"]
    if s.kind == "model" and (calls := tool_calls(s.output)):
        return ", ".join(f"asks for {name} {json.dumps(args, ensure_ascii=False)}" for _, name, args in calls)
    return text_of(s.output) or s.output


def _line(s) -> str:
    return f"{s.i:>3}  {s.source:<8}  {s.kind:<5}  {s.name:<18} {_short(_said(s), 70)}"


def _say(text: str) -> None:
    print(f"tracelens: {text}", file=sys.stderr, flush=True)


def _sum_up(t: Trace, price: tuple[float, float] | None = None) -> None:
    models = sum(s.kind == "model" for s in t.steps)
    if not models:
        _say("no model call came through. If the program sets its own address, let it read OPENAI_BASE_URL instead.")
    use = spent(t)
    parts = [f"{models} model calls", f"{len(t.steps) - models} tool calls", f"{use['live']:,} tokens"]
    if use["replayed"]:
        parts.append(f"{use['replayed']:,} more from the recording for free")
    if price:
        live = [s for s in t.steps if s.source == "live"]
        parts.append(f"cost {sum(s.tokens_in * price[0] + s.tokens_out * price[1] for s in live) / 1e6:.4f}")
    _say(f"run {t.id[:6]}, {', '.join(parts)}")
    for f in findings(t)[:3]:
        _say(f"look at step {f['step']}: {f['text']}")


def _setting(text: str) -> tuple[int, str]:
    step, eq, value = text.partition("=")
    if not eq or not step.strip().isdigit():
        raise argparse.ArgumentTypeError("write it as STEP=VALUE, for example 3='{\"status\": \"paid\"}'")
    return int(step), value


def _value(text: str):
    text = Path(text[1:]).read_text(encoding="utf-8") if text.startswith("@") else text
    try:
        return json.loads(text)
    except ValueError:
        return text


def _price(text: str) -> tuple[float, float]:
    a, b = text.split(",")
    return float(a), float(b)


def _name(command: list[str]) -> str:
    """'python agent.py' is about agent.py."""
    shown = [Path(command[0]).name, *command[1:]]
    return next((Path(a).name for a in shown[1:] if re.search(r"\.\w{1,4}$", a)), " ".join(shown))[:60]


def _again(source: Trace, command: list[str], store: Store | None, **how) -> tuple[int, Recorder]:
    """Run a recorded program again, on top of its recording."""
    params = {k: v for k, v in source.params.items() if k not in ("instructions", "system")}
    rec = Recorder(Trace(source.name, params, parent=source.id), store, source=source, say=_say, **how)
    env = None
    if source.params.get("demo") and not how.get("offline"):
        server = demo.model()
        env = {**os.environ, "OPENAI_BASE_URL": f"http://127.0.0.1:{server.server_port}"}
    return run(command, rec, env), rec


def _recorded(source: Trace) -> list[str]:
    if source.params.get("demo"):
        return demo.COMMAND
    if not source.params.get("command"):
        raise ValueError("this run was recorded from Python code. Use tracelens.fork there, or give a command after --")
    return source.params["command"]


def _open(trace: Trace, store: Store, browser: bool, port: int = 0) -> int:
    def again(edits: dict, system: str | None) -> Trace:
        return _again(trace, _recorded(trace), store, edits=edits, system=system)[1].trace

    server, url = viewer.serve(trace, again, port)
    print(f"{url}\nPress Ctrl C to close.", flush=True)
    if browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print()
    finally:
        server.server_close()
    return 0


def _parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="tracelens", description="Record an AI agent, change one step, and run it again from there.")
    p.add_argument("--db", default=os.environ.get("TRACELENS_DB", "traces.db"), help="where runs are kept (default: traces.db here)")
    sub = p.add_subparsers(dest="cmd", required=True, metavar="COMMAND")

    def limits(q):
        q.add_argument("--same-call", type=int, default=5, metavar="N", help="stop when a tool gives the same answer N times in a row (0 = never)")
        q.add_argument("--max-tokens", type=int, metavar="N", help="stop after N new tokens")
        q.add_argument("--block-keys", action="store_true", help="stop when a request to the model holds an API key")
        q.add_argument("--no-mask", action="store_true", help="store keys, emails and phone numbers as they are")
        q.add_argument("--price", type=_price, metavar="IN,OUT", help="your price for a million tokens, to see the cost")

    q = sub.add_parser("demo", help="try it now, with no key")
    q.add_argument("--no-open", action="store_true", help="do not open the browser")
    q = sub.add_parser("run", aliases=["wrap"], help="record a program: tracelens run -- python agent.py")
    limits(q)
    q = sub.add_parser("replay", help="run it again from the recording: tracelens replay ID --set 3='...'")
    q.add_argument("id", help="a run, or a file made with export")
    q.add_argument("--set", dest="edits", type=_setting, action="append", default=[], metavar="STEP=VALUE", help="change what a step answered (@file reads it from a file)")
    q.add_argument("--system", metavar="TEXT", help="change the agent's instructions")
    q.add_argument("--break", dest="breaks", type=_setting, action="append", default=[], metavar="STEP=HOW", help="make a model step fail once (429, 500, slow), or cut a tool's answer short (STEP=cut)")
    q.add_argument("--offline", action="store_true", help="never call the model, and fail if the agent asks something new")
    limits(q)
    q = sub.add_parser("start", help="record programs you start yourself, until Ctrl C")
    q.add_argument("--port", type=int, default=8080)
    limits(q)
    q = sub.add_parser("open", help="look at a run in the browser and change its steps")
    q.add_argument("id", nargs="?")
    q.add_argument("--port", type=int, default=0)
    q.add_argument("--no-open", action="store_true", help="only print the address")
    sub.add_parser("ls", help="latest runs")
    sub.add_parser("show", help="one run, step by step").add_argument("id", nargs="?")
    q = sub.add_parser("diff", help="what changed between two runs")
    q.add_argument("a")
    q.add_argument("b")
    sub.add_parser("html", help="print a run as one web page, to attach to a bug report").add_argument("id", nargs="?")
    sub.add_parser("export", help="print a run as JSON").add_argument("id", nargs="?")
    q = sub.add_parser("test", help="turn a run into a pytest file")
    q.add_argument("id")
    q.add_argument("--dir", default="tests")
    q = sub.add_parser("check", help="for agents recorded from Python: fail if the calls changed")
    q.add_argument("file")
    q.add_argument("agent", help="module:function")
    return p


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    p = _parser()
    # Everything after the command name belongs to the program, so `tracelens run python agent.py -v` works too.
    split = argv.index("--") if "--" in argv else len(argv)
    args, rest = p.parse_known_args(argv[:split])
    command = argv[split + 1:]
    if rest and (command or args.cmd not in ("run", "wrap")):
        p.error(f"did not expect {' '.join(rest)}")
    if rest and any(a.startswith("-") for a in rest):
        p.error("put -- before the program: tracelens run -- python agent.py -v")
    command = command or rest

    if args.cmd == "check":
        return _check(args)
    store = Store(args.db)
    try:
        return _do(args, command, store)
    except KeyError as e:
        _say(str(e.args[0]))
    except (ValueError, OSError) as e:
        _say(str(e))
    finally:
        store.close()
    return 1


def _check(args) -> int:
    sys.path.insert(0, "")
    module, _, fn = args.agent.partition(":")
    trace = Trace.from_dict(json.loads(Path(args.file).read_text(encoding="utf-8")))
    try:
        check(trace, getattr(importlib.import_module(module), fn))
    except AssertionError as e:
        print(f"changed: {e}")
        return 1
    print(f"same {len(trace.steps)} steps, same ending")
    return 0


def _limits(args) -> dict:
    how = {"same_call": args.same_call, "max_tokens": args.max_tokens, "block_keys": args.block_keys}
    return {**how, "masking": None} if args.no_mask else how


def _do(args, command: list[str], store: Store) -> int:
    if args.cmd in ("run", "wrap"):
        if not command:
            raise ValueError("which program? For example: tracelens run -- python agent.py")
        rec = Recorder(Trace(_name(command), {"command": command}), store, say=_say, **_limits(args))
        code = run(command, rec)
        _sum_up(rec.trace, args.price)
        _say(f"see it: tracelens open {rec.trace.id[:6]}")
        return code

    if args.cmd == "start":
        rec = Recorder(Trace("start", {}), store, say=_say, **_limits(args))
        proxy = Proxy(rec, args.port)
        print("Set these where your program runs, then start it:\n")
        for k, v in proxy.env.items():
            if k.endswith(("_URL", "_BASE")):
                print(f"  export {k}={v}")
        print("\nPress Ctrl C to save the run.", flush=True)
        try:
            while True:
                time.sleep(3600)
        except KeyboardInterrupt:
            print()
        proxy.finish()
        _sum_up(rec.trace, args.price)
        return 0

    if args.cmd == "demo":
        print("A small agent is asked to refund order #4821. TraceLens records it.\n", flush=True)
        server = demo.model()
        rec = Recorder(Trace("demo", {"demo": True}), store, say=_say)
        run(demo.COMMAND, rec, {**os.environ, "OPENAI_BASE_URL": f"http://127.0.0.1:{server.server_port}"})
        _sum_up(rec.trace)
        ident, fix = rec.trace.id[:6], json.dumps(demo.FIX)
        print("\nThe tool never said what was wrong. Change that one answer and run it again:\n\n"
              f"  tracelens replay {ident} --set 1={shlex.quote(fix)}\n", flush=True)
        _sum_up(_again(rec.trace, demo.COMMAND, store, edits={1: demo.FIX})[1].trace)
        print("\nNow try your own change in the browser:")
        return _open(rec.trace, store, not args.no_open)

    if args.cmd == "replay":
        file = Path(args.id)
        if file.is_file():
            source = Trace.from_dict(json.loads(file.read_text(encoding="utf-8")))
            # A file can come from anyone, so the command inside it is not trusted.
            if not command and not source.params.get("demo"):
                raise ValueError(f"say which program to run: tracelens replay {args.id} -- python agent.py")
        else:
            source = store.load(args.id)
        code, rec = _again(source, command or _recorded(source), None if args.offline else store, offline=args.offline,
                           edits={i: _value(v) for i, v in args.edits}, breaks=dict(args.breaks), system=args.system,
                           **_limits(args))
        if args.offline:
            for miss in rec.missed[:3]:
                _say(miss)
            if rec.left and not rec.missed:
                _say(f"it made {len(rec.left)} fewer model calls than the recording")
            good = not rec.missed and not rec.left and (code != 0) == (source.status == "error")
            _say(f"same {len(rec.trace.steps)} steps as the recording" if good else "this is not the same run any more")
            return 0 if good else 1
        _sum_up(rec.trace, args.price)
        if rec.missed and not (args.edits or args.breaks or args.system):
            _say(f"{rec.missed[0]}, so it went on with the real model from there")
        _say(f"compare them: tracelens diff {source.id[:6]} {rec.trace.id[:6]}")
        return code

    if args.cmd == "ls":
        for r in store.list():
            print(f"{r['id'][:6]}  {r['status']:<7}  {time.strftime('%d %b %H:%M', time.localtime(r['started']))}  {r['name']}")
        return 0

    if args.cmd == "diff":
        a, b = store.load(args.a), store.load(args.b)
        was, now = a.params.get("instructions"), b.params.get("instructions")
        if was != now:
            print(f"instructions: {words(str(was), str(now))}")
        sign = {"same": " ", "changed": "~", "added": "+", "removed": "-"}
        for r in diff(a, b):
            s = b.steps[r["b"]] if r["b"] is not None else a.steps[r["a"]]
            print(sign[r["state"]], _line(s))
            if r["state"] == "changed":
                x, y = (v if isinstance(v, str) else json.dumps(v, ensure_ascii=False) for v in (_said(a.steps[r["a"]]), _said(s)))
                if x != y:
                    print(f"       {_short(words(x, y), 400)}")
        return 0

    latest = args.id or next((r["id"] for r in store.list(1)), "")
    if not latest:
        raise ValueError("nothing is recorded yet. Start with: tracelens demo")
    t = store.load(latest)
    if args.cmd == "open":
        return _open(t, store, not args.no_open, args.port)
    if args.cmd == "export":
        print(json.dumps(t.to_dict(), indent=2, ensure_ascii=False))
    elif args.cmd == "html":
        sys.stdout.reconfigure(encoding="utf-8")
        print(viewer.page(t))
    elif args.cmd == "test":
        folder, name = Path(args.dir), f"{re.sub(r'[^a-z0-9]+', '_', Path(t.name).stem.lower()).strip('_') or 'run'}_{t.id[:6]}"
        command = _recorded(t)
        shown = "[sys.executable, " + ", ".join(map(repr, command[1:])) + "]" if Path(command[0]).name.startswith("python") else repr(command)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{name}.json").write_text(json.dumps(t.to_dict(), indent=1, ensure_ascii=False), encoding="utf-8")
        (folder / f"test_{name}.py").write_text(TEST.format(file=f"{name}.json", command=shown, name=name), encoding="utf-8")
        print(f"wrote {folder / f'test_{name}.py'} and {folder / f'{name}.json'}")
    else:
        print(f"{t.name}  {t.status}  {t.reason or ''}".rstrip())
        print(*map(_line, t.steps), sep="\n")
        for f in findings(t):
            print(f"look at step {f['step']}: {f['text']}")
        print(f"result: {_short(t.result, 200)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
