"""tracelens ls | show ID | diff ID ID | export ID | check FILE module:agent"""
from __future__ import annotations

import argparse
import importlib
import json
import sys
import time

from . import Store, Trace, check, diff, findings


def _short(value, width: int) -> str:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    text = " ".join(text.split())
    return text if len(text) <= width else text[: width - 3] + "..."


def _line(s) -> str:
    out = s.error["message"] if s.error else s.output
    return f"{s.i:>3}  {s.source:<8}  {s.kind:<5}  {s.name:<18} {_short(out, 70)}"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="tracelens", description="Read and compare recorded agent runs.")
    p.add_argument("--db", default="traces.db")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("ls", help="latest runs")
    sub.add_parser("show", help="one run, step by step").add_argument("id")
    d = sub.add_parser("diff", help="two runs side by side")
    d.add_argument("a")
    d.add_argument("b")
    sub.add_parser("export", help="print a run as JSON").add_argument("id")
    c = sub.add_parser("check", help="fail if the agent no longer makes the recorded calls")
    c.add_argument("file")
    c.add_argument("agent", help="module:function")
    args = p.parse_args(argv)

    if args.cmd == "check":
        sys.path.insert(0, "")
        module, _, fn = args.agent.partition(":")
        with open(args.file, encoding="utf-8") as f:
            trace = Trace.from_dict(json.load(f))
        try:
            check(trace, getattr(importlib.import_module(module), fn))
        except AssertionError as e:
            print(f"changed: {e}")
            return 1
        print(f"same {len(trace.steps)} steps, same ending")
        return 0

    store = Store(args.db)
    try:
        if args.cmd == "ls":
            for r in store.list():
                print(f"{r['id']}  {r['status']:<7}  {time.strftime('%d %b %H:%M', time.localtime(r['started']))}  {r['name']}")
        elif args.cmd == "export":
            print(json.dumps(store.load(args.id).to_dict(), indent=2, ensure_ascii=False))
        elif args.cmd == "show":
            t = store.load(args.id)
            print(f"{t.name}  {t.status}  {t.reason or ''}".rstrip())
            print(*map(_line, t.steps), sep="\n")
            for f in findings(t):
                print(f"look at step {f['step']}: {f['text']}")
            print(f"result: {_short(t.result, 200)}")
        else:
            a, b = store.load(args.a), store.load(args.b)
            sign = {"same": " ", "changed": "~", "added": "+", "removed": "-"}
            for r in diff(a, b):
                s = b.steps[r["b"]] if r["b"] is not None else a.steps[r["a"]]
                print(sign[r["state"]], _line(s))
    except KeyError as e:
        print(e.args[0], file=sys.stderr)
        return 1
    finally:
        store.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
