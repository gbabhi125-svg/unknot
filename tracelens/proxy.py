"""Record a program that calls a model, without changing its code.

A small server on this machine sits between the program and the provider. It passes
every call on as it is, keeps a copy, and can later answer the same calls from it.
"""
from __future__ import annotations

import base64
import copy
import http.client
import json
import os
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable

from .core import KEYS, LimitHit, Step, Trace, _key, _usage, mask
from .compact import first_difference, full_input, pack
from .formats import (Events, answer_text, asked, edit_answer, get_system, join_stream, parse, set_system, split_stream,
                      sse, style, text_of, tool_answers, tool_calls)

HOP = {"host", "connection", "keep-alive", "proxy-connection", "proxy-authorization", "te", "trailer",
       "transfer-encoding", "upgrade", "content-length", "accept-encoding", "content-encoding"}

# Name in the address, the variables that point a client at it, and where it goes by default.
PROVIDERS = {
    "openai": (("OPENAI_BASE_URL", "OPENAI_API_BASE"), "https://api.openai.com/v1"),
    "groq": (("GROQ_BASE_URL",), "https://api.groq.com"),
    "anthropic": (("ANTHROPIC_BASE_URL",), "https://api.anthropic.com"),
}


# What a provider does on a bad day: status and message.
BREAKS = {"429": (429, "Rate limit reached"), "500": (500, "The server had an error"), "slow": (200, "")}
SLOW = 5.0


class Refused(Exception):
    pass


class Recorder:
    """Decides, for each request, whether to pass it on, answer it, or refuse it."""

    def __init__(self, trace: Trace, store=None, *, source: Trace | None = None, edits: dict[int, Any] | None = None,
                 system: str | None = None, offline: bool = False, masking: Callable | None = mask, same_call: int = 5,
                 max_tokens: int | None = None, block_keys: bool = False,
                 breaks: dict[int, str] | None = None, say: Callable[[str], None] = lambda s: None):
        self.trace, self.store, self.source = trace, store, source
        self.system, self.offline, self.say = system, offline, say
        self.same_call, self.max_tokens, self.block_keys = same_call, max_tokens, block_keys
        self.left = [s for s in source.steps if s.kind == "model"] if source else []
        self.missed: list[str] = []
        self.refused = 0
        self._mask = masking or (lambda v: v)
        self._lock = threading.RLock()
        self._calls: dict[str, tuple[str, Any]] = {}
        self._noted: dict[str, int] = {}
        self._warned: set[str] = set()
        self._saved = self._save_cost = 0.0
        self.answers: dict[int, dict] = {}   # model steps with a new answer
        self._tools: dict[str, str] = {}     # tool answers to swap, by call id
        self.breaks: dict[int, str] = {}     # model steps that should fail once
        edits = dict(edits or {})
        for i, how in (breaks or {}).items():
            if source is None or not 0 <= i < len(source.steps):
                raise ValueError(f"the run has no step {i}")
            if source.steps[i].kind == "tool":  # cut off halfway, like a dropped connection
                text = json.dumps(source.steps[i].output, ensure_ascii=False)
                edits[i] = text[:max(1, len(text) // 2)]
            elif how not in BREAKS:
                raise ValueError(f"a model step can break as {', '.join(BREAKS)}")
            else:
                self.breaks[i] = how
        if source:  # a run that was itself changed keeps its changes
            self.system = source.params.get("system") if system is None else system
            for s in source.steps:
                if s.kind == "tool" and s.source == "edited" and (s.wire or {}).get("call"):
                    edits.setdefault(s.i, s.output)
        if self.system is not None:
            trace.params["system"] = self.system
        for i, value in edits.items():
            if source is None or not 0 <= i < len(source.steps):
                raise ValueError(f"the run has no step {i}")
            step = source.steps[i]
            if step.kind == "model":
                self.answers[i] = edit_answer(step.output, value)
            elif (step.wire or {}).get("call"):
                self._tools[step.wire["call"]] = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
            else:
                raise ValueError(f"step {i} has no call id, so its answer cannot be swapped")

    def begin(self, path: str, body: dict) -> tuple[Step, dict, Step | None]:
        """Returns the new step, the body to send, and the recorded step that answers it, if any."""
        with self._lock:
            sent = self._change(path, body)
            self._note_tools(sent)
            self._guard(sent)
            shown = self._mask(sent)
            if "instructions" not in self.trace.params and (said := get_system(path, shown)):
                self.trace.params["instructions"] = said
            step = Step(len(self.trace.steps), "model", str(sent.get("model") or path.rsplit("/", 1)[-1]), None,
                        key=_key("model", path, shown))
            old = next((s for s in self.left if s.key == step.key), None)
            if old is not None and self.breaks.get(old.i, "slow") != "slow":
                step.source = "edited"  # fails once and stays in the recording for the retry
            elif old is not None:
                self.left.remove(old)
                step.source = "edited" if old.i in self.answers else "replayed"
            elif self.source is not None:
                self._explain(step, shown)
                if self.offline:
                    raise Refused(self.missed[-1])
            step.input = pack(shown, self.trace)
            self.trace.steps.append(step)
            return step, sent, old

    def finish(self, step: Step, output: Any, *, wire: dict, ms: float = 0, cut: str | None = None) -> None:
        with self._lock:
            step.ms, step.wire = round(ms, 1), wire
            step.tokens_in, step.tokens_out = _usage(output)
            step.output = self._mask(output)
            if wire["status"] >= 400:
                said = output.get("error", output) if isinstance(output, dict) else output
                said = said.get("message", said) if isinstance(said, dict) else said
                step.error = {"type": f"HTTP {wire['status']}", "message": self._mask(str(said))[:500], "args": []}
            elif cut:
                step.error = {"type": "Cut", "message": cut, "args": []}
            self._calls.update({i: (name, args) for i, name, args in tool_calls(output)})
            self.save()

    def save(self, now: bool = False) -> None:
        # Saved as it goes, so a crash loses little, but never for more than a tenth of the time.
        if self.store and (now or time.monotonic() - self._saved > 10 * self._save_cost):
            t = time.monotonic()
            with self._lock:
                self.store.save(self.trace)
            self._saved = time.monotonic()
            self._save_cost = self._saved - t

    def stop(self, why: str) -> None:
        with self._lock:
            self.refused += 1
            if self.trace.status != "stopped":
                self.trace.status, self.trace.reason = "stopped", why
                self.say(f"stopped it: {why}")

    def _change(self, path: str, body: dict) -> dict:
        if self.system is None and not self._tools:
            return body
        body = copy.deepcopy(body)
        if self.system is not None:
            set_system(path, body, self.system)
        for message, field, call in tool_answers(body):
            if call in self._tools:
                message[field] = self._tools[call]
        return body

    def _note_tools(self, body: dict) -> None:
        """The program ran its tools between two calls. Their answers are in the next request."""
        known, seen = asked(body), {}
        for message, field, call in tool_answers(body):
            name, args = known.get(call) or self._calls.get(call) or (message.get("name") or "tool", None)
            args, answer = self._mask(args), answer_text(self._mask(message.get(field)))
            mark = json.dumps([call, name, args, answer], sort_keys=True)
            seen[mark] = seen.get(mark, 0) + 1
            if seen[mark] <= self._noted.get(mark, 0):
                continue
            self._noted[mark] = seen[mark]
            self.trace.steps.append(Step(
                len(self.trace.steps), "tool", name, args, answer, key=_key("tool", name, args),
                wire={"call": call}, source="edited" if call in self._tools else "live"))

    def _guard(self, body: dict) -> None:
        text = json.dumps(body, ensure_ascii=False)
        found = {m.group() for p in KEYS for m in p.finditer(text)}
        for key in found - self._warned:
            self._warned.add(key)
            self.say(f"step {len(self.trace.steps)} {'tried to send' if self.block_keys else 'sends'} what looks like a key to the model: {key[:7]}...")
        if found and self.block_keys:
            raise LimitHit("a request to the model held a key")
        n = self.same_call
        last = [s for s in self.trace.steps if s.kind == "tool"][-n:] if n else []
        if last and len(last) == n and all(s.key == last[0].key and s.output == last[0].output for s in last):
            raise LimitHit(f"{last[0].name} ran {n} times in a row with the same input and the same answer")
        if self.max_tokens and sum(s.tokens_in + s.tokens_out for s in self.trace.steps if s.source == "live") >= self.max_tokens:
            raise LimitHit(f"used {self.max_tokens} tokens")

    def _explain(self, step: Step, shown: dict) -> None:
        if not self.left:
            why = "is a call the recording does not have"
        else:
            where = first_difference(full_input(self.source, self.left[0].i), shown)
            why = f"differs from step {self.left[0].i} of the recording at {where}" if where else "goes to another address than the recording"
        self.missed.append(f"step {step.i} {why}")


class _Lines:
    """Open connections to the providers, kept for the next call. A new one costs two or three round trips."""

    def __init__(self) -> None:
        self._free: dict[tuple, list] = {}
        self._lock = threading.Lock()
        self._tls: ssl.SSLContext | None = None

    def _new(self, scheme: str, host: str) -> http.client.HTTPConnection:
        via = None if urllib.request.proxy_bypass(host) else urllib.request.getproxies().get(scheme)
        if scheme == "https" and self._tls is None:
            self._tls = ssl.create_default_context()
        kind = {"context": self._tls} if scheme == "https" else {}
        make = http.client.HTTPSConnection if scheme == "https" else http.client.HTTPConnection
        if not via:
            return make(host, timeout=600, **kind)
        p = urllib.parse.urlsplit(via if "://" in via else f"http://{via}")
        line = make(p.hostname, p.port or 80, timeout=600, **kind)
        login = {"Proxy-Authorization": "Basic " + base64.b64encode(
            f"{urllib.parse.unquote(p.username)}:{urllib.parse.unquote(p.password or '')}".encode()).decode()} if p.username else {}
        line.set_tunnel(host, headers=login)
        return line

    def send(self, method: str, url: str, data: bytes, headers: dict) -> tuple[http.client.HTTPResponse, Callable[[], None]]:
        """The response, and a function to call once it has been read to the end."""
        u = urllib.parse.urlsplit(url)
        at, path = (u.scheme, u.netloc), (u.path or "/") + (f"?{u.query}" if u.query else "")
        with self._lock:
            line = self._free[at].pop() if self._free.get(at) else None
        used = line is not None
        while True:
            line = line or self._new(*at)
            try:
                line.request(method, path, data or None, headers)
                res = line.getresponse()
                break
            except (http.client.RemoteDisconnected, ConnectionError):
                line.close()
                if not used:
                    raise
                line, used = None, False  # it had been closed while waiting, so nothing was lost

        def back() -> None:
            if res.isclosed() and not res.will_close:
                with self._lock:
                    self._free.setdefault(at, []).append(line)
            else:
                line.close()
        return res, back


class _Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True
    wbufsize = -1
    server: "Proxy"

    def log_message(self, *args) -> None:
        pass

    def _body(self) -> bytes:
        if "chunked" not in (self.headers.get("Transfer-Encoding") or "").lower():
            return self.rfile.read(int(self.headers.get("Content-Length") or 0))
        out = b""
        while size := int(self.rfile.readline().split(b";")[0] or b"0", 16):
            out += self.rfile.read(size)
            self.rfile.readline()
        while self.rfile.readline().strip():
            pass
        return out

    def _reply(self, status: int, data: bytes, kind: str = "application/json", headers: dict | None = None) -> None:
        self.send_response_only(status)
        for k, v in {**(headers or {}), "Content-Type": kind, "Content-Length": str(len(data))}.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def _refuse(self, status: int, why: str) -> None:
        # 400, because clients retry most other errors by themselves.
        self._reply(status, json.dumps({"error": {"message": f"TraceLens: {why}", "type": "tracelens", "code": "tracelens"}}).encode())

    def _handle(self) -> None:
        name, _, rest = self.path.lstrip("/").partition("/")
        base, rec, raw = self.server.upstreams.get(name), self.server.recorder, self._body()
        if base is None:
            return self._refuse(404, f"no provider called {name!r} here")
        path = "/" + rest.partition("?")[0]
        body = parse(raw.decode("utf-8", "replace")) if self.command == "POST" and "json" in (self.headers.get("Content-Type") or "") else None
        if not isinstance(body, dict):
            if rec.offline:
                return self._refuse(400, f"{self.command} {path} needs the network, and this replay is offline")
            return self._forward(f"{base}/{rest}", raw, None)
        try:
            step, sent, old = rec.begin(path, body)
        except LimitHit as e:
            rec.stop(str(e))
            return self._refuse(400, str(e))
        except Refused as e:
            return self._refuse(400, str(e))
        if old is not None:
            return self._from_recording(step, old)
        self._forward(f"{base}/{rest}", raw if sent is body else json.dumps(sent).encode(), step)

    do_GET = do_POST = do_DELETE = do_PUT = do_PATCH = _handle

    def _from_recording(self, step: Step, old: Step) -> None:
        rec = self.server.recorder
        output, wire = old.output, old.wire or {"status": 200}
        how = rec.breaks.pop(old.i, None)
        if how == "slow":
            time.sleep(SLOW)
        elif how:
            status, why = BREAKS[how]
            output, wire = {"error": {"message": why, "type": "tracelens_break", "code": how}}, {"status": status}
        elif step.source == "edited":
            output, wire = rec.answers[old.i], {"status": 200, "stream": wire.get("stream", False)}
        rec.finish(step, output, wire=wire, ms=old.ms)
        if wire.get("stream"):
            return self._reply(200, sse(wire.get("events") or split_stream(output), style(output) == "chat"), "text/event-stream")
        self._reply(wire["status"], output.encode() if isinstance(output, str) else json.dumps(output).encode())

    def _forward(self, url: str, data: bytes, step: Step | None) -> None:
        rec, t = self.server.recorder, time.perf_counter()
        headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
        try:
            res, done = self.server.lines.send(self.command, url, data, headers)
            try:
                kind = res.headers.get("Content-Type") or "application/octet-stream"
                back = {k: v for k, v in res.headers.items() if k.lower() not in HOP and k.lower() != "content-type"}
                if "event-stream" in kind:
                    return self._stream(res, kind, back, step, t)
                data = res.read()
            finally:
                done()
        except (OSError, http.client.HTTPException) as e:
            why = f"could not reach {url.split('/')[2]}: {getattr(e, 'reason', None) or e or type(e).__name__}"
            if step:
                rec.finish(step, {"error": {"message": why}}, wire={"status": 502})
            return self._refuse(502, why)
        if step:
            output = parse(data.decode("utf-8", "replace")) if "json" in kind or "text" in kind else f"[{len(data)} bytes of {kind}]"
            rec.finish(step, output, wire={"status": res.status}, ms=(time.perf_counter() - t) * 1000)
        self._reply(res.status, data, kind, back)

    def _stream(self, res, kind: str, back: dict, step: Step | None, t: float) -> None:
        rec, events, cut = self.server.recorder, Events(), None
        self.send_response_only(res.status)
        for k, v in {**back, "Content-Type": kind, "Transfer-Encoding": "chunked"}.items():
            self.send_header(k, v)
        self.end_headers()
        try:
            while data := res.read1(65536):
                events.feed(data)
                self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
                self.wfile.flush()
        except (OSError, http.client.HTTPException):
            cut, self.close_connection = "the stream was cut off", True
        if step:
            output = join_stream(events.found)
            wire: dict = {"status": res.status, "stream": True}
            # Most streams can be rebuilt from the whole answer. The rest keep their events, unless
            # an event could hold a piece of something that had to be masked.
            if style(output) in (None, "responses") and rec._mask(output) == output:
                wire["events"] = events.found
            rec.finish(step, output, wire=wire, ms=(time.perf_counter() - t) * 1000, cut=cut)
        if not cut:
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()


class Proxy(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, recorder: Recorder, port: int = 0, env: dict | None = None):
        super().__init__(("127.0.0.1", port), _Handler)
        env = os.environ if env is None else env
        self.recorder, self.lines = recorder, _Lines()
        self.url = f"http://127.0.0.1:{self.server_port}"
        self.upstreams: dict[str, str] = {}
        self.env: dict[str, str] = {}
        for name, (names, default) in PROVIDERS.items():
            self.upstreams[name] = next((env[n] for n in names if env.get(n)), default).rstrip("/")
            self.env.update({n: f"{self.url}/{name}" for n in names})
        # A client that uses a system proxy must still reach this server directly.
        for n in ("NO_PROXY", "no_proxy"):
            self.env[n] = ",".join(filter(None, [env.get(n), "127.0.0.1", "localhost"]))
        threading.Thread(target=self.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()

    def handle_error(self, request, client_address) -> None:
        if not isinstance(sys.exc_info()[1], OSError):  # a client that hung up is not news
            super().handle_error(request, client_address)

    def finish(self, code: int = 0) -> None:
        self.shutdown()
        self.server_close()
        trace = self.recorder.trace
        trace.result = next((t for s in reversed(trace.steps) if s.kind == "model" and not s.error and (t := text_of(s.output))), None)
        if trace.status == "running":
            trace.status = "error" if code else "ok"
            trace.reason = f"the program ended with code {code}" if code else None
        self.recorder.save(now=True)


def run(command: list[str], recorder: Recorder, env: dict | None = None) -> int:
    """Run a program with its model calls going through the recorder. Returns its exit code."""
    env = dict(os.environ if env is None else env)
    proxy = Proxy(recorder, env=env)
    env.update(proxy.env)
    if recorder.offline:  # clients refuse to start without a key, even one that is never used
        for n in ("OPENAI_API_KEY", "GROQ_API_KEY", "ANTHROPIC_API_KEY"):
            env.setdefault(n, "offline")
    code = 1
    try:
        child = subprocess.Popen(command, env=env)
        while True:
            try:
                code = child.wait(0.1)
                break
            except subprocess.TimeoutExpired:
                if recorder.refused > 20:  # it ignores the refusals and keeps asking
                    child.kill()
            except KeyboardInterrupt:  # the program got the same Ctrl C, so give it a moment to finish
                try:
                    code = child.wait(5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    code = child.wait()
                break
    finally:
        proxy.finish(code)
    return code
