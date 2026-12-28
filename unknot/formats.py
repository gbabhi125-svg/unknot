"""The three request formats most programs use: chat completions, responses and messages."""
from __future__ import annotations

import copy
import json
from typing import Any


def parse(text: Any) -> Any:
    if not isinstance(text, str):
        return text
    try:
        return json.loads(text)
    except ValueError:
        return text


def dicts(value: Any) -> list[dict]:
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def style(output: Any) -> str | None:
    if isinstance(output, dict):
        if isinstance(output.get("choices"), list):
            return "chat"
        if isinstance(output.get("output"), list):
            return "responses"
        if isinstance(output.get("content"), list):
            return "messages"
    return None


def tool_calls(output: Any) -> list[tuple[str, str, Any]]:
    """(call id, tool name, arguments) for every tool the model asked for."""
    out: list[tuple[str, str, Any]] = []
    if not isinstance(output, dict):
        return out
    for choice in dicts(output.get("choices")):
        for c in dicts((choice.get("message") or {}).get("tool_calls")):
            f = c.get("function") or {}
            out.append((c.get("id") or "", f.get("name") or "tool", parse(f.get("arguments"))))
    for item in dicts(output.get("output")):
        if item.get("type") == "function_call":
            out.append((item.get("call_id") or "", item.get("name") or "tool", parse(item.get("arguments"))))
    for block in dicts(output.get("content")):
        if block.get("type") == "tool_use":
            out.append((block.get("id") or "", block.get("name") or "tool", block.get("input")))
    return out


def tool_answers(body: dict) -> list[tuple[dict, str, str]]:
    """(message, field that holds the answer, call id) for every tool answer in a request."""
    out = []
    for m in dicts(body.get("messages")):
        if m.get("role") == "tool":
            out.append((m, "content", m.get("tool_call_id") or ""))
        out += [(b, "content", b.get("tool_use_id") or "") for b in dicts(m.get("content")) if b.get("type") == "tool_result"]
    out += [(m, "output", m.get("call_id") or "") for m in dicts(body.get("input")) if m.get("type") == "function_call_output"]
    return out


def asked(body: dict) -> dict[str, tuple[str, Any]]:
    """Tool calls that a request repeats from earlier turns."""
    messages = dicts(body.get("messages"))
    said = {"choices": [{"message": m} for m in messages], "output": body.get("input"),
            "content": [b for m in messages for b in dicts(m.get("content"))]}
    return {i: (name, args) for i, name, args in tool_calls(said)}


def answer_text(value: Any) -> Any:
    """A tool answer as plain data. Some formats wrap text in a list of blocks."""
    blocks = dicts(value)
    if blocks and len(blocks) == len(value) and all(b.get("type") in ("text", "input_text", "output_text") for b in blocks):
        value = "".join(b.get("text") or "" for b in blocks)
    return parse(value)


def text_of(output: Any) -> str | None:
    """What the model said."""
    if not isinstance(output, dict):
        return None
    for c in dicts(output.get("choices")):
        said = (c.get("message") or {}).get("content")
        if said:
            return said if isinstance(said, str) else json.dumps(said)
    blocks = [p for item in dicts(output.get("output")) for p in dicts(item.get("content"))] + dicts(output.get("content"))
    return "".join(b["text"] for b in blocks if isinstance(b.get("text"), str)) or None


def _is_system(m: Any) -> bool:
    return isinstance(m, dict) and m.get("role") in ("system", "developer")


def get_system(path: str, body: dict) -> str | None:
    if "input" in body:
        return body.get("instructions")
    said = body.get("system") if path.endswith("/messages") else next(
        (m.get("content") for m in dicts(body.get("messages")) if _is_system(m)), None)
    return said if isinstance(said, str) or said is None else str(answer_text(said))


def set_system(path: str, body: dict, text: str) -> None:
    if "input" in body:
        body["instructions"] = text
    elif path.endswith("/messages"):
        body["system"] = text
    elif isinstance(body.get("messages"), list):
        body["messages"] = [{"role": "system", "content": text}, *(m for m in body["messages"] if not _is_system(m))]


def edit_answer(output: Any, value: Any) -> dict:
    """The recorded answer with `value` in its place: plain text, new arguments
    for the tool it asked for, or a whole response."""
    kind = style(output)
    if style(value) == kind and kind:
        return value
    if kind is None:
        raise ValueError("that step has no answer that can be changed")
    new = copy.deepcopy(output)
    if isinstance(value, str):
        if kind == "chat":
            new["choices"] = [{"index": 0, "message": {"role": "assistant", "content": value}, "finish_reason": "stop"}]
        elif kind == "responses":
            new["output"] = [{"id": "msg_edit", "type": "message", "role": "assistant", "status": "completed",
                              "content": [{"type": "output_text", "text": value, "annotations": []}]}]
        else:
            new.update(content=[{"type": "text", "text": value}], stop_reason="end_turn")
        return new
    if not isinstance(value, dict) or not tool_calls(new):
        raise ValueError("give plain text, or the new arguments if this step asks for a tool")
    if kind == "chat":
        next(c for ch in new["choices"] for c in dicts(ch["message"].get("tool_calls")))["function"]["arguments"] = json.dumps(value, ensure_ascii=False)
    elif kind == "responses":
        next(i for i in new["output"] if i.get("type") == "function_call")["arguments"] = json.dumps(value, ensure_ascii=False)
    else:
        next(b for b in new["content"] if b.get("type") == "tool_use")["input"] = value
    return new


# Streams ------------------------------------------------------------------

def _merge(into: dict, delta: dict) -> None:
    for k, v in delta.items():
        old = into.get(k)
        if v is None:
            into.setdefault(k, None)
        elif isinstance(v, str) and isinstance(old, str) and k not in ("role", "type", "id", "name"):
            into[k] = old + v
        elif isinstance(v, dict) and isinstance(old, dict):
            _merge(old, v)
        elif isinstance(v, list) and v and all(isinstance(x, dict) and "index" in x for x in v):
            rows = into[k] = old or []
            for x in v:
                row = next((r for r in rows if r["index"] == x["index"]), None)
                if row is None:
                    rows.append(copy.deepcopy(x))
                else:
                    _merge(row, x)
        elif v != "" or old is None:
            into[k] = copy.deepcopy(v)


def _join_chat(events: list[dict]) -> dict:
    out: dict = {"id": None, "object": "chat.completion", "created": None, "model": None, "choices": []}
    for e in events:
        for k in ("id", "created", "model"):
            out[k] = e.get(k) or out[k]
        use = e.get("usage") or (e.get("x_groq") or {}).get("usage")
        if use:
            out["usage"] = use
        for c in dicts(e.get("choices")):
            n = c.get("index", 0)
            row = next((r for r in out["choices"] if r["index"] == n), None)
            if row is None:
                row = {"index": n, "message": {"role": "assistant", "content": None}, "finish_reason": None}
                out["choices"].append(row)
            _merge(row["message"], c.get("delta") or {})
            row["finish_reason"] = c.get("finish_reason") or row["finish_reason"]
    for row in out["choices"]:
        for call in dicts(row["message"].get("tool_calls")):
            call.pop("index", None)
    return out


def _join_messages(events: list[dict]) -> dict:
    out: dict = {"content": []}
    blocks: dict[int, dict] = {}
    raw: dict[int, str] = {}
    for e in events:
        kind, n = e.get("type"), e.get("index", 0)
        if kind == "message_start":
            out = {**copy.deepcopy(e.get("message") or {}), "content": []}
        elif kind == "content_block_start":
            blocks[n] = copy.deepcopy(e.get("content_block") or {})
        elif kind == "content_block_delta" and n in blocks:
            for k, v in (e.get("delta") or {}).items():
                if k == "partial_json":
                    raw[n] = raw.get(n, "") + v
                elif k != "type":
                    blocks[n][k] = blocks[n].get(k, "") + v if isinstance(v, str) else v
        elif kind == "message_delta":
            out.update(e.get("delta") or {})
            out["usage"] = {**(out.get("usage") or {}), **(e.get("usage") or {})}
    for n, text in raw.items():
        blocks[n]["input"] = parse(text or "{}")
    out["content"] = [blocks[n] for n in sorted(blocks)]
    return out


def join_stream(events: list[dict]) -> Any:
    """Put a stream back together as the answer it would have been without streaming."""
    done = next((e["response"] for e in reversed(events) if isinstance(e.get("response"), dict)), None)
    if done:
        return done
    if any("choices" in e for e in events):
        return _join_chat(events)
    if any(e.get("type") == "message_start" for e in events):
        return _join_messages(events)
    return events[-1] if events else None


def split_stream(output: dict) -> list[dict]:
    """The other way round: a whole answer as a short stream that clients accept."""
    kind = style(output)
    if kind == "chat":
        head = {"id": output.get("id"), "object": "chat.completion.chunk", "created": output.get("created"), "model": output.get("model")}
        first, last = [], []
        for c in output["choices"]:
            delta = copy.deepcopy(c["message"])
            if delta.get("tool_calls"):
                delta["tool_calls"] = [{"index": n, **t} for n, t in enumerate(delta["tool_calls"])]
            first.append({"index": c.get("index", 0), "delta": delta, "finish_reason": None})
            last.append({"index": c.get("index", 0), "delta": {}, "finish_reason": c.get("finish_reason") or "stop"})
        use = [{**head, "choices": [], "usage": output["usage"]}] if output.get("usage") else []
        return [{**head, "choices": first}, {**head, "choices": last}, *use]
    if kind == "messages":
        out = [{"type": "message_start", "message": {**output, "content": [], "stop_reason": None}}]
        for n, b in enumerate(output["content"]):
            empty, deltas = dict(b), []
            if b.get("type") == "tool_use":
                empty["input"] = {}
                deltas = [{"type": "input_json_delta", "partial_json": json.dumps(b.get("input"), ensure_ascii=False)}]
            else:
                for k in ("text", "thinking", "signature"):
                    if isinstance(b.get(k), str):
                        empty[k] = ""
                        deltas.append({"type": f"{k}_delta", k: b[k]})
            out.append({"type": "content_block_start", "index": n, "content_block": empty})
            out += [{"type": "content_block_delta", "index": n, "delta": d} for d in deltas]
            out.append({"type": "content_block_stop", "index": n})
        use = {"output_tokens": (output.get("usage") or {}).get("output_tokens", 0)}
        stop = {"stop_reason": output.get("stop_reason"), "stop_sequence": output.get("stop_sequence")}
        return [*out, {"type": "message_delta", "delta": stop, "usage": use}, {"type": "message_stop"}]
    if kind is None:
        return [output]
    out = [{"type": "response.created", "response": {**output, "status": "in_progress", "output": []}}]
    for n, item in enumerate(output["output"]):
        out += [{"type": "response.output_item.added", "output_index": n, "item": item},
                {"type": "response.output_item.done", "output_index": n, "item": item}]
    out.append({"type": "response.completed", "response": output})
    return [{**e, "sequence_number": n} for n, e in enumerate(out)]


def sse(events: list[dict], chat: bool) -> bytes:
    out = "".join((f"event: {e['type']}\n" if not chat and "type" in e else "") + f"data: {json.dumps(e)}\n\n" for e in events)
    return (out + ("data: [DONE]\n\n" if chat else "")).encode()


class Events:
    """Collects the JSON events of a stream while its bytes go past."""

    def __init__(self) -> None:
        self._rest = b""
        self.found: list[dict] = []

    def feed(self, data: bytes) -> None:
        *lines, self._rest = (self._rest + data).split(b"\n")
        for line in lines:
            if line.startswith(b"data:"):
                event = parse(line[5:].strip().decode("utf-8", "replace"))
                if isinstance(event, dict):
                    self.found.append(event)
