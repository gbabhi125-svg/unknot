"""Compare two runs, and point at the steps worth reading first."""
from __future__ import annotations

import json
from difflib import SequenceMatcher

from .compact import full_input
from .core import Step, Trace


def _same(a: Step, b: Step) -> bool:
    return a.key == b.key and a.output == b.output and (a.error or {}).get("message") == (b.error or {}).get("message")


def diff(a: Trace, b: Trace) -> list[dict]:
    """Line the two runs up. Each row is {state, a, b} with step numbers."""
    rows: list[dict] = []
    n = 0
    while n < min(len(a.steps), len(b.steps)) and _same(a.steps[n], b.steps[n]):
        rows.append({"state": "same", "a": n, "b": n})
        n += 1
    left, right = a.steps[n:], b.steps[n:]
    names = SequenceMatcher(None, [(s.kind, s.name) for s in left], [(s.kind, s.name) for s in right], autojunk=False)
    for op, i1, i2, j1, j2 in names.get_opcodes():
        if op == "equal":
            for x, y in zip(range(i1, i2), range(j1, j2)):
                state = "same" if _same(left[x], right[y]) else "changed"
                rows.append({"state": state, "a": n + x, "b": n + y})
        else:
            rows += [{"state": "removed", "a": n + x, "b": None} for x in range(i1, i2)]
            rows += [{"state": "added", "a": None, "b": n + y} for y in range(j1, j2)]
    return rows


def words(a: str, b: str) -> str:
    """b, with [-what went-] and {+what came+} marked."""
    x, y, out = a.split(), b.split(), []
    for op, i1, i2, j1, j2 in SequenceMatcher(None, x, y, autojunk=False).get_opcodes():
        if op == "equal":
            out += y[j1:j2]
            continue
        out += [f"[-{' '.join(x[i1:i2])}-]"] * (i2 > i1) + [f"{{+{' '.join(y[j1:j2])}+}}"] * (j2 > j1)
    return " ".join(out)


def _crowds(trace: Trace, s: Step) -> int | None:
    """Percent of the next request that this tool's answer takes up, if it is large and most of it."""
    size = len(json.dumps(s.output, ensure_ascii=False))
    after = next((m for m in trace.steps[s.i + 1:] if m.kind == "model"), None)
    if size < 8000 or after is None or not isinstance(after.input, dict):
        return None
    share = 100 * size // max(size, len(json.dumps(full_input(trace, after.i), ensure_ascii=False)))
    return share if share > 50 else None


def _empty(value) -> bool:
    if value in (None, "", [], {}):
        return True
    return isinstance(value, dict) and any(v == [] for v in value.values())


def findings(trace: Trace) -> list[dict]:
    """Simple rules, no model involved. They say where to look, not what is wrong."""
    out: list[dict] = []
    seen: dict[str, list[int]] = {}
    for s in trace.steps:
        seen.setdefault(s.key, []).append(s.i)
    for steps in seen.values():
        if len(steps) > 1 and trace.steps[steps[0]].kind == "tool":
            out.append({"step": steps[0], "rule": "repeat",
                        "text": f"{trace.steps[steps[0]].name} ran {len(steps)} times with the same input"})
    told = {f["step"] for f in out}
    for s in trace.steps:
        first = seen[s.key][0] == s.i
        if s.kind != "tool" or not first or s.i in told:
            continue
        if s.error or (isinstance(s.output, dict) and s.output.get("error")):
            out.append({"step": s.i, "rule": "error", "text": f"{s.name} returned an error"})
        elif not s.writes and _empty(s.output):
            out.append({"step": s.i, "rule": "empty", "text": f"{s.name} came back empty and the run carried on"})
        elif share := _crowds(trace, s):
            out.append({"step": s.i, "rule": "large", "text": f"{s.name} returned so much that it is {share}% of the next request"})
    return sorted(out, key=lambda f: f["step"])


def spent(trace: Trace) -> dict:
    """Tokens this run really used, and tokens it got from the recording."""
    total = {"live": 0, "replayed": 0}
    for s in trace.steps:
        total["replayed" if s.source == "replayed" else "live"] += s.tokens_in + s.tokens_out
    return total
