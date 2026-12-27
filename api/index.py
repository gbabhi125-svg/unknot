from __future__ import annotations

import os
import sys
import time
from collections import deque
from pathlib import Path
from typing import Any, Literal

sys.path[:0] = [str(Path(__file__).parent), str(Path(__file__).parent.parent)]

from fastapi import FastAPI, HTTPException, Request  # noqa: E402
from fastapi.responses import JSONResponse  # noqa: E402
from pydantic import BaseModel, Field  # noqa: E402

from scenarios import REAL_MODEL, SCENARIOS, make_agent, solved  # noqa: E402
from tracelens import Limits, Trace, diff, findings, fork, record, spent  # noqa: E402

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
MAX_BODY = 200_000
LIMITS = Limits(same_call=3, steps=16, seconds=40)

# Per server copy, so this slows abuse down rather than stopping it. The hard
# limit is the one on the provider's own account.
_calls: dict[str, deque] = {}


def _allow_real(ip: str) -> None:
    if not os.environ.get("GROQ_API_KEY"):
        raise HTTPException(503, "The real model is not set up on this server.")
    now = time.time()
    for who, limit in ((ip, 6), ("everyone", 40)):
        times = _calls.setdefault(who, deque())
        while times and now - times[0] > 60:
            times.popleft()
        if len(times) >= limit:
            raise HTTPException(429, "Too many real runs right now. Wait a minute, or use the stand-in model.")
    for who in (ip, "everyone"):
        _calls[who].append(now)
    if len(_calls) > 2000:
        _calls.clear()


class RunBody(BaseModel):
    scenario: Literal["refund", "freight", "sales"]
    real: bool = False


class ForkBody(RunBody):
    trace: dict
    step: int | None = Field(None, ge=0, le=40)
    output: Any = None
    input: dict | None = None
    instructions: str | None = Field(None, max_length=600)


def _pack(scenario: str, trace: Trace) -> dict:
    return {"trace": trace.to_dict(), "findings": findings(trace), "spent": spent(trace),
            "solved": solved(scenario, trace)}


def _ip(request: Request) -> str:
    return request.headers.get("x-real-ip") or (request.client.host if request.client else "unknown")


@app.middleware("http")
async def small_bodies(request: Request, call_next):
    if int(request.headers.get("content-length") or 0) > MAX_BODY:
        return JSONResponse({"detail": "That run is too large for the live page."}, 413)
    return await call_next(request)


@app.get("/api/info")
def info() -> dict:
    keys = ("title", "task", "goal", "instructions")
    return {"real": REAL_MODEL if os.environ.get("GROQ_API_KEY") else None,
            "scenarios": {k: {x: v[x] for x in keys} for k, v in SCENARIOS.items()}}


@app.post("/api/run")
def run(body: RunBody, request: Request) -> dict:
    if body.real:
        _allow_real(_ip(request))
    spec = SCENARIOS[body.scenario]
    trace = record(make_agent(body.scenario, body.real),
                   {"task": spec["task"], "instructions": spec["instructions"]}, name=body.scenario, limits=LIMITS)
    return _pack(body.scenario, trace)


@app.post("/api/fork")
def fork_run(body: ForkBody, request: Request) -> dict:
    if body.real:
        _allow_real(_ip(request))
    spec = SCENARIOS[body.scenario]
    try:
        source = Trace.from_dict(body.trace)
        # The task comes from here, not from the page, so that the real model
        # cannot be used as a free API.
        source.params = {"task": spec["task"], "instructions": str(source.params.get("instructions", ""))[:600]}
        edits = {}
        if body.step is not None:
            edits[body.step] = {"input": body.input} if body.input is not None else {"output": body.output}
        params = {"instructions": body.instructions} if body.instructions is not None else {}
        trace = fork(source, make_agent(body.scenario, body.real), edits=edits, params=params, limits=LIMITS,
                     allow_writes=True)
        rows = diff(source, trace)
    except (TypeError, ValueError, KeyError, AttributeError) as e:
        raise HTTPException(422, f"That change could not be run: {e}") from None
    return {**_pack(body.scenario, trace), "diff": rows}
