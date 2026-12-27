"""Show one run in the browser: as a file to send to someone, or live, with steps you can change."""
from __future__ import annotations

import json
import secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib.resources import files
from typing import Any, Callable

from .analyze import findings, spent
from .core import Trace

SHOWN = 60  # the drawing holds this many steps, so a longer run shows the part around its problem


def _start(trace: Trace) -> int:
    n = len(trace.steps)
    if n <= SHOWN:
        return 0
    found = findings(trace)
    around = n if trace.status == "stopped" or not found else found[0]["step"] + SHOWN // 2
    return max(0, min(n, max(around, SHOWN)) - SHOWN)


def pack(trace: Trace, start: int = 0) -> dict:
    end = start + SHOWN
    body = trace.to_dict()
    body["steps"] = [{k: v for k, v in s.items() if k != "wire"} for s in body["steps"][start:end]]
    return {"trace": body, "findings": [f for f in findings(trace) if start <= f["step"] < end], "spent": spent(trace),
            "solved": trace.status == "ok", "total": len(trace.steps)}


def page(trace: Trace, token: str | None = None) -> str:
    """One HTML file with everything in it. It loads nothing from the network."""
    data = json.dumps({"run": pack(trace, _start(trace)), "token": token}, ensure_ascii=False)
    data = data.replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
    return (files("tracelens") / "viewer.html").read_text(encoding="utf-8").replace("/*RUN*/null", data, 1)


def serve(trace: Trace, again: Callable[..., Trace], port: int = 0) -> tuple[ThreadingHTTPServer, str]:
    """Serve the run on this machine. `again(edits, system)` runs the program with a change.

    That starts a program, so only the page itself may ask for it: the address holds a
    random token, and requests that come through another host name are refused.
    """
    token = secrets.token_urlsafe(18)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args) -> None:
            pass

        def _send(self, status: int, body: Any, kind: str = "application/json") -> None:
            data = (body if isinstance(body, str) else json.dumps(body)).encode()
            self.send_response(status)
            for k, v in {"Content-Type": f"{kind}; charset=utf-8", "Content-Length": str(len(data)),
                         "Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}.items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(data)

        def _ours(self, given: str) -> bool:
            host = f"127.0.0.1:{self.server.server_port}"
            return self.headers.get("Host") == host and secrets.compare_digest(given.encode(), token.encode())

        def do_GET(self) -> None:
            if not self._ours(self.path.partition("?")[0].strip("/")):
                return self._send(404, "Open the address that tracelens printed.", "text/plain")
            self._send(200, page(trace, token), "text/html")

        def do_POST(self) -> None:
            raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            if self.path != "/api/fork" or not self._ours(self.headers.get("X-Token") or ""):
                return self._send(404, {"detail": "Open the address that tracelens printed."})
            try:
                ask = json.loads(raw)
                new = again({int(ask["step"]): ask["output"]} if "output" in ask else {}, ask.get("instructions"))
            except (ValueError, KeyError, TypeError, OSError) as e:
                return self._send(422, {"detail": f"That change could not be run: {e}"})
            self._send(200, pack(new, _start(trace)))

    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    return server, f"http://127.0.0.1:{server.server_port}/{token}"
