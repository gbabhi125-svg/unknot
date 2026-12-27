"""Record an agent run, then replay it with one thing changed."""
from __future__ import annotations

import builtins
import dataclasses
import hashlib
import json
import re
import threading
import time
import uuid
from collections import Counter
from typing import Any, Callable


class Stop(BaseException):
    """Ends a run on purpose.

    Not an Exception: agents wrap tool calls in `except Exception`, and that
    would swallow the very signal that is meant to stop them.
    """


class LimitHit(Stop):
    pass


class WriteBlocked(Stop):
    pass


class Diverged(Stop):
    pass


class RecordedError(Exception):
    """Stands in for a recorded error whose class is not a Python builtin."""


@dataclasses.dataclass
class Limits:
    same_call: int | None = 3  # how often one call may repeat with the same input
    steps: int | None = 50
    tokens: int | None = None
    seconds: float | None = None


@dataclasses.dataclass
class Step:
    i: int
    kind: str  # "model" or "tool"
    name: str
    input: Any
    output: Any = None
    error: dict | None = None
    key: str = ""
    writes: bool = False
    source: str = "live"  # live, replayed, edited, blocked
    ms: float = 0.0
    tokens_in: int = 0
    tokens_out: int = 0
    wire: dict | None = None  # how it travelled, for runs recorded with `tracelens run`


@dataclasses.dataclass
class Trace:
    name: str
    params: dict
    id: str = dataclasses.field(default_factory=lambda: uuid.uuid4().hex[:12])
    steps: list[Step] = dataclasses.field(default_factory=list)
    status: str = "running"  # ok, error, stopped
    result: Any = None
    reason: str | None = None
    parent: str | None = None
    started: float = dataclasses.field(default_factory=time.time)

    def to_dict(self) -> dict:
        return dataclasses.asdict(self)

    @classmethod
    def from_dict(cls, data: dict) -> "Trace":
        data = dict(data)
        known = {f.name for f in dataclasses.fields(Step)}
        steps = [Step(**{k: v for k, v in s.items() if k in known}) for s in data.pop("steps", [])]
        known = {f.name for f in dataclasses.fields(cls)}
        return cls(steps=steps, **{k: v for k, v in data.items() if k in known})


# Masks are stable: masking a masked value changes nothing. That is what lets a
# masked trace replay, because the agent hands the mask back and it still matches.
KEYS = [
    re.compile(r"\b(?:sk|gsk|pk|rk|ghp|gho|xoxb)[-_][A-Za-z0-9_\-]{12,}"),
    re.compile(r"\bAIza[A-Za-z0-9_\-]{20,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
]
_SECRETS = [
    *((p, "[key]") for p in KEYS),
    (re.compile(r"\bBearer\s+[A-Za-z0-9._\-]{12,}"), "Bearer [key]"),
    (re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]*\w"), "[email]"),
    (re.compile(r"(?<![\w.])\+\d{1,3}[ -]?\d{5}[ -]?\d{5}(?!\w)"), "[phone]"),
]


def mask(value: Any) -> Any:
    if isinstance(value, str):
        for pattern, label in _SECRETS:
            value = pattern.sub(label, value)
        return value
    if isinstance(value, dict):
        return {k: mask(v) for k, v in value.items()}
    if isinstance(value, list):
        return [mask(v) for v in value]
    return value


def plain(value: Any) -> Any:
    """Turn a value into JSON data. Also takes a copy, so later edits to a
    message list do not rewrite the steps that were already recorded."""
    if hasattr(value, "model_dump"):
        value = value.model_dump()
    elif dataclasses.is_dataclass(value) and not isinstance(value, type):
        value = dataclasses.asdict(value)
    return json.loads(json.dumps(value, default=str))


def _key(kind: str, name: str, value: Any) -> str:
    raw = json.dumps([kind, name, value], sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _pack_error(e: Exception) -> dict:
    try:
        args = json.loads(json.dumps(list(e.args)))
    except (TypeError, ValueError):
        args = [str(e)]
    return {"type": type(e).__name__, "message": str(e), "args": args}


def _unpack_error(err: dict) -> Exception:
    cls = getattr(builtins, err["type"], None)
    if isinstance(cls, type) and issubclass(cls, Exception):
        try:
            return cls(*err.get("args", [err["message"]]))
        except TypeError:
            pass
    return RecordedError(f"{err['type']}: {err['message']}")


def _usage(output: Any) -> tuple[int, int]:
    use = output.get("usage") if isinstance(output, dict) else None
    if not isinstance(use, dict):
        return 0, 0
    return (
        int(use.get("prompt_tokens") or use.get("input_tokens") or 0),
        int(use.get("completion_tokens") or use.get("output_tokens") or 0),
    )


class Session:
    """Handed to the agent. Every model and tool call goes through it."""

    def __init__(
        self,
        trace: Trace,
        limits: Limits | None = None,
        masking: Callable[[Any], Any] | None = mask,
        source: Trace | None = None,
        edits: dict[int, dict] | None = None,
        allow_writes: bool = False,
        on_change: str = "live",
        rerun: set[str] | None = None,
    ):
        self.trace = trace
        self.limits = limits or Limits()
        self._mask = masking or (lambda v: v)
        self._lock = threading.Lock()
        self._seen: Counter = Counter()
        self._left = list(source.steps) if source else []
        self._replaying = source is not None
        self._edits = edits or {}
        self._allow_writes = allow_writes
        self._on_change = on_change
        self._rerun = rerun or set()
        self._wrote = False  # this run has made a write of its own
        self.changed_at: int | None = None
        self._t0 = time.monotonic()

    # What an agent calls -------------------------------------------------

    def model(self, name: str, fn: Callable, **kwargs) -> Any:
        return self.call("model", name, fn, kwargs)

    def tool(self, fn: Callable, **kwargs) -> Any:
        return self.call("tool", fn.__name__, fn, kwargs, writes=getattr(fn, "writes", False))

    def call(self, kind: str, name: str, fn: Callable, kwargs: dict, writes: bool = False) -> Any:
        step, done, args = self._begin(kind, name, kwargs, writes)
        if done:
            return self._answer(step)
        t = time.perf_counter()
        try:
            out = fn(**args)
        except Exception as e:
            self._fail(step, e, t)
            raise
        return self._finish(step, out, t)

    async def acall(self, kind: str, name: str, fn: Callable, kwargs: dict, writes: bool = False) -> Any:
        step, done, args = self._begin(kind, name, kwargs, writes)
        if done:
            return self._answer(step)
        t = time.perf_counter()
        try:
            out = await fn(**args)
        except Exception as e:
            self._fail(step, e, t)
            raise
        return self._finish(step, out, t)

    # Internals -----------------------------------------------------------

    def _begin(self, kind: str, name: str, kwargs: dict, writes: bool) -> tuple[Step, bool, dict]:
        value = self._mask(plain(kwargs))
        key = _key(kind, name, value)
        with self._lock:
            self._check_limits(name, key)
            step = Step(len(self.trace.steps), kind, name, value, key=key, writes=writes)
            done, args = self._replay(step) if self._replaying else (False, None)
            self._seen[key] += 1
            self.trace.steps.append(step)
        if step.source == "blocked":
            raise WriteBlocked(f"{name} changes real data, so the replay did not run it")
        return step, done, kwargs if args is None else args

    def _check_limits(self, name: str, key: str) -> None:
        lim, steps = self.limits, self.trace.steps
        if lim.same_call is not None and self._seen[key] >= lim.same_call:
            raise LimitHit(f"{name} was called {lim.same_call} times with the same input")
        if lim.steps is not None and len(steps) >= lim.steps:
            raise LimitHit(f"reached {lim.steps} steps")
        if lim.tokens is not None and sum(s.tokens_in + s.tokens_out for s in steps) >= lim.tokens:
            raise LimitHit(f"used {lim.tokens} tokens")
        if lim.seconds is not None and time.monotonic() - self._t0 >= lim.seconds:
            raise LimitHit(f"ran for {lim.seconds} seconds")

    def _replay(self, step: Step) -> tuple[bool, dict | None]:
        """Decide where this step's answer comes from. The bool is True if it is already
        known, and the dict holds edited arguments."""
        old = next((s for s in self._left if s.key == step.key), None)

        if old is not None and old.i in self._edits:
            self._left.remove(old)
            edit = self._edits[old.i]
            step.source = "edited"
            self._change(step)
            if "output" in edit:
                step.output = plain(edit["output"])
                return True, None
            step.input = self._mask(plain(edit["input"]))
            step.key = _key(step.kind, step.name, step.input)
            if step.writes and not self._allow_writes:
                step.source = "blocked"
            self._wrote = self._wrote or step.writes
            return False, plain(edit["input"])

        # The recording holds the world as it was during that run. Reading again
        # would show today's world, with that run's own writes already in it. So
        # recorded answers are used until this run writes something new itself.
        # Model calls carry their whole input, and a write must not happen twice,
        # so those two are always reused.
        again = step.name in self._rerun
        if old is not None and not again and (not self._wrote or step.kind == "model" or step.writes):
            self._left.remove(old)
            step.source = "replayed"
            step.output, step.error = old.output, old.error
            step.ms, step.tokens_in, step.tokens_out = old.ms, old.tokens_in, old.tokens_out
            return True, None

        if old is not None:
            self._left.remove(old)
        if self._on_change == "stop":
            want = self._left[0] if self._left else None
            raise Diverged(
                f"step {step.i} called {step.name}, the recording has "
                + (f"{want.name}" if want and want.name != step.name
                   else "different input" if want else "no more steps")
            )
        self._change(step)
        if step.writes and not self._allow_writes:
            step.source = "blocked"
        self._wrote = self._wrote or step.writes
        return False, None

    def _change(self, step: Step) -> None:
        if self.changed_at is None:
            self.changed_at = step.i

    @staticmethod
    def _answer(step: Step) -> Any:
        if step.error:
            raise _unpack_error(step.error)
        return plain(step.output)

    def _finish(self, step: Step, out: Any, t: float) -> Any:
        step.ms = round((time.perf_counter() - t) * 1000, 2)
        out = plain(out)
        step.output = self._mask(out)
        step.tokens_in, step.tokens_out = _usage(out)
        return out

    def _fail(self, step: Step, e: Exception, t: float) -> None:
        step.ms = round((time.perf_counter() - t) * 1000, 2)
        step.error = self._mask(_pack_error(e))


def writes(fn: Callable) -> Callable:
    """Mark a tool that changes real data, such as a payment or an email."""
    fn.writes = True
    return fn


def _drive(session: Session, agent: Callable, params: dict) -> Trace:
    trace = session.trace
    try:
        trace.result = session._mask(plain(agent(session, **params)))
        trace.status = "ok"
    except Stop as e:
        trace.status, trace.reason = "stopped", str(e)
        if isinstance(e, Diverged):
            raise
    except Exception as e:
        trace.status, trace.reason = "error", f"{type(e).__name__}: {e}"
    return trace


def record(agent: Callable, params: dict | None = None, *, name: str | None = None,
           limits: Limits | None = None, masking=mask, store=None) -> Trace:
    """Run agent(session, **params) and return the trace, also when it fails."""
    params = params or {}
    shown = (masking or (lambda v: v))(plain(params))
    trace = Trace(name or agent.__name__, shown)
    _drive(Session(trace, limits, masking), agent, params)
    if store:
        store.save(trace)
    return trace


def fork(source: Trace, agent: Callable, *, edits: dict[int, dict] | None = None,
         params: dict | None = None, limits: Limits | None = None, masking=mask,
         allow_writes: bool = False, rerun: set[str] | None = None, store=None) -> Trace:
    """Run again from a recording with something changed.

    edits maps a step number to {"output": ...} or {"input": ...}.
    params overrides the agent's own parameters, such as its instructions.
    rerun names tools to run for real again, for when you have fixed one.
    """
    for i, edit in (edits or {}).items():
        if not 0 <= i < len(source.steps):
            raise ValueError(f"the trace has no step {i}")
        if len(edit) != 1 or not {"input", "output"} & set(edit):
            raise ValueError('an edit is {"input": ...} or {"output": ...}')
    params = {**source.params, **(params or {})}
    trace = Trace(source.name, plain(params), parent=source.id)
    _drive(Session(trace, limits, masking, source, edits, allow_writes, rerun=rerun), agent, params)
    if store:
        store.save(trace)
    return trace


def check(source: Trace, agent: Callable, *, limits: Limits | None = None, masking=mask) -> None:
    """Assert that today's agent still makes exactly the recorded calls.

    Nothing real runs. Raises AssertionError at the first difference.
    """
    trace = Trace(source.name, source.params, parent=source.id)
    session = Session(trace, limits, masking, source, on_change="stop")
    try:
        _drive(session, agent, dict(source.params))
    except Diverged as e:
        raise AssertionError(str(e)) from None
    if session._left:
        raise AssertionError(f"the agent stopped before step {session._left[0].i} ({session._left[0].name})")
    if (trace.status, trace.result) != (source.status, source.result):
        raise AssertionError(f"ended with {trace.result!r}, the recording ended with {source.result!r}")
