"""A small agent that gets stuck, and a stand-in for the model, so TraceLens can be tried with no key.

`python -m tracelens.demo` is the agent. It only knows OPENAI_BASE_URL, like any other program.
"""
from __future__ import annotations

import json
import os
import re
import sys
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TASK = "My lamp arrived broken. Please refund order #4821."
RULES = "You help customers with orders. Look an order up before you refund it."
ORDERS = {"4821": {"order_id": "4821", "item": "Table lamp", "paid_inr": 1499}}
FIX = {"error": "Order not found. Use digits only, without the #."}
COMMAND = [sys.executable, "-m", "tracelens.demo"]


def get_order(order_id: str) -> dict:
    return ORDERS.get(order_id) or {"error": "Order not found"}


def refund_order(order_id: str, amount_inr: int) -> dict:
    return {"refunded_inr": amount_inr, "order_id": order_id}


TOOLS = {f.__name__: f for f in (get_order, refund_order)}


def agent() -> int:
    messages = [{"role": "system", "content": RULES}, {"role": "user", "content": TASK}]
    schema = [{"type": "function", "function": {"name": n, "parameters": {"type": "object"}}} for n in TOOLS]
    while True:
        body = json.dumps({"model": "demo-rules", "messages": messages, "tools": schema}).encode()
        ask = urllib.request.Request(os.environ["OPENAI_BASE_URL"] + "/chat/completions", body, {"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(ask, timeout=30) as res:
                said = json.load(res)["choices"][0]["message"]
        except urllib.error.HTTPError as e:
            print("agent: the model call failed:", json.load(e)["error"]["message"])
            return 1
        messages.append(said)
        if not said.get("tool_calls"):
            print("agent:", said["content"])
            return 0
        for call in said["tool_calls"]:
            name, args = call["function"]["name"], json.loads(call["function"]["arguments"])
            answer = TOOLS[name](**args)
            print(f"agent: {name}({', '.join(map(str, args.values()))}) -> {json.dumps(answer)}")
            messages.append({"role": "tool", "tool_call_id": call["id"], "content": json.dumps(answer)})


def think(messages: list[dict]) -> dict:
    """The stand-in model. It repeats itself for the reason real ones do: nothing told it what was wrong."""
    answers = [json.loads(m["content"]) for m in messages if m["role"] == "tool"]
    order = next((a for a in answers if "paid_inr" in a), None)
    done = next((a for a in answers if "refunded_inr" in a), None)
    told = " ".join(m["content"] for m in messages if m["role"] in ("system", "tool")).lower()
    if done:
        return {"role": "assistant", "content": f"Your refund of ₹{done['refunded_inr']:,} for order {done['order_id']} is on its way."}
    if order:
        name, args = "refund_order", {"order_id": order["order_id"], "amount_inr": order["paid_inr"]}
    else:
        number = re.search(r"#?\d+", messages[1]["content"]).group()
        name, args = "get_order", {"order_id": number.lstrip("#") if "digits" in told else number}
    call = {"id": f"call_{len(messages)}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
    return {"role": "assistant", "content": None, "tool_calls": [call]}


class _Model(BaseHTTPRequestHandler):
    def log_message(self, *args) -> None:
        pass

    def do_POST(self) -> None:
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        said = think(json.loads(raw)["messages"])
        data = json.dumps({
            "id": "demo", "object": "chat.completion", "created": 0, "model": "demo-rules",
            "choices": [{"index": 0, "message": said, "finish_reason": "tool_calls" if said.get("tool_calls") else "stop"}],
            "usage": {"prompt_tokens": len(raw) // 4, "completion_tokens": len(json.dumps(said)) // 4},
        }).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def model() -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


if __name__ == "__main__":
    sys.exit(agent())
