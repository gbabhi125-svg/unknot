"""Requests repeat the whole conversation each time. This keeps one copy of it."""
from __future__ import annotations

from typing import Any

from .core import Trace


def pack(body: dict, trace: Trace) -> dict:
    """The parts of a request that the last model step did not already have."""
    base = next((s for s in reversed(trace.steps) if s.kind == "model"), None)
    if base is None:
        return body
    old = full_input(trace, base.i)
    out, same, more = {}, [], {}
    for k, v in body.items():
        was = old.get(k)
        if k in old and was == v:
            same.append(k)
        elif isinstance(v, list) and isinstance(was, list) and was and v[:len(was)] == was:
            more[k], out[k] = len(was), v[len(was):]
        else:
            out[k] = v
    return {**out, "earlier": {"step": base.i, "same": same, "more": more}} if same or more else body


def full_input(trace: Trace, i: int) -> dict:
    """The whole request of a model step, with the parts that earlier steps hold."""
    chain, body = [], trace.steps[i].input
    while isinstance(body.get("earlier"), dict) and "same" in body["earlier"]:
        chain.append(body)
        body = trace.steps[body["earlier"]["step"]].input
    full = dict(body)
    for part in reversed(chain):
        ref = part["earlier"]
        new = {k: v for k, v in part.items() if k != "earlier"}
        new.update({k: full[k] + part[k] for k in ref["more"]})
        new.update({k: full[k] for k in ref["same"]})
        full = new
    return full


def first_difference(a: Any, b: Any, at: str = "") -> str | None:
    if isinstance(a, dict) and isinstance(b, dict):
        for k in [*a, *(k for k in b if k not in a)]:
            here = f"{at}.{k}".lstrip(".")
            if k not in a or k not in b:
                return here
            if found := first_difference(a[k], b[k], here):
                return found
        return None
    if isinstance(a, list) and isinstance(b, list):
        for n, (x, y) in enumerate(zip(a, b)):
            if found := first_difference(x, y, f"{at}[{n}]"):
                return found
        return f"{at}[{min(len(a), len(b))}]" if len(a) != len(b) else None
    return None if a == b else at
