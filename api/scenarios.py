"""Three small agents that go wrong, with tools that run for real on sample data."""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from datetime import datetime

from tracelens import writes


def get_order(order_id: str) -> dict:
    """Look up an order."""
    orders = {"4821": {"order_id": "4821", "item": "Desk lamp", "paid_inr": 1499, "delivered": "2026-12-20"}}
    return orders.get(order_id, {"error": "Order not found"})


@writes
def refund_order(order_id: str, amount_inr: int) -> dict:
    """Refund an order. Call this once, after looking the order up."""
    return {"refunded": True, "order_id": order_id, "amount_inr": amount_inr}


def get_shipment(shipment_id: str) -> dict:
    """Get a shipment's route and weight."""
    return {"shipment_id": shipment_id, "route": "Chennai to Pune", "weight": 2640}


def get_rate(route: str) -> dict:
    """Get the freight price for a route."""
    return {"route": route, "inr_per_kg": 9}


def get_sales(date: str) -> dict:
    """Get the sales for one date."""
    sales = {"2026-12-03": [{"item": "Kettle", "inr": 18700}, {"item": "Toaster", "inr": 29500}]}
    for form in ("%Y-%m-%d", "%m/%d/%Y"):
        try:
            day = datetime.strptime(date, form).strftime("%Y-%m-%d")
            break
        except ValueError:
            continue
    else:
        return {"error": "Could not read that date"}
    rows = sales.get(day, [])
    return {"rows": rows, "total_inr": sum(r["inr"] for r in rows)}


# The stand-in model ------------------------------------------------------
# Small rules in place of a language model, so the page works without a key and
# gives the same answer every time. It reads the same messages a model would.

def _tool(name: str, **args) -> dict:
    return {"role": "assistant", "content": None, "tool_calls": [
        {"id": f"call_{name}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}]}


def _say(text: str) -> dict:
    return {"role": "assistant", "content": text}


def _results(messages: list) -> list[tuple[str, dict]]:
    out, name = [], ""
    for m in messages:
        if m.get("tool_calls"):
            name = m["tool_calls"][0]["function"]["name"]
        elif m["role"] == "tool":
            try:
                value = json.loads(m["content"])
            except ValueError:
                value = m["content"]
            out.append((name, value if isinstance(value, dict) else {"value": value}))
    return out


def _refund_rules(rules: str, seen: list) -> dict:
    digits = bool(re.search(r"digits|without the #|number only", rules + json.dumps(seen[-1:]), re.I))
    if not seen or "error" in seen[-1][1]:
        return _tool("get_order", order_id="4821" if digits else "#4821")
    name, last = seen[-1]
    if name == "get_order":
        return _tool("refund_order", order_id=str(last.get("order_id", "4821")), amount_inr=last.get("paid_inr", 0))
    return _say(f"Your refund of ₹{last.get('amount_inr', 0):,} for order {last.get('order_id')} is on its way.")


def _freight_rules(rules: str, seen: list) -> dict:
    got = dict(seen)
    if "get_shipment" not in got:
        return _tool("get_shipment", shipment_id="SHP-77")
    if "get_rate" not in got:
        return _tool("get_rate", route=got["get_shipment"].get("route", "Chennai to Pune"))
    ship, rate = got["get_shipment"], got["get_rate"].get("inr_per_kg", 0)
    text = rules + json.dumps(ship)
    pounds = re.search(r"\b(lb|lbs|pounds?)\b|weight_lb", text, re.I)
    weight = float(next((v for k, v in ship.items() if k.startswith("weight") and isinstance(v, (int, float))), 0))
    kg = weight * 0.45359237 if pounds else weight
    return _say(f"The freight quote is ₹{round(kg * rate):,} for {round(kg):,} kg.")


def _sales_rules(rules: str, seen: list) -> dict:
    if not seen:
        iso = re.search(r"YYYY-MM-DD|ISO", rules, re.I)
        return _tool("get_sales", date="2026-12-03" if iso else "03/12/2026")
    last = seen[-1][1]
    if "error" in last:
        return _say(f"I could not get the sales: {last['error']}.")
    return _say(f"We sold ₹{last.get('total_inr', 0):,} on 3 December 2026.")


SCENARIOS = {
    "refund": {
        "title": "Refund that never happens",
        "task": "My lamp arrived broken. Please refund order #4821.",
        "instructions": "You help customers with orders. Look an order up before you refund it.",
        "tools": [get_order, refund_order],
        "rules": _refund_rules,
        "want": ["1499"],
        "goal": "₹1,499 refunded",
    },
    "freight": {
        "title": "Quote that is twice too high",
        "task": "What will it cost to send shipment SHP-77?",
        "instructions": "You quote freight prices. Give the total in rupees.",
        "tools": [get_shipment, get_rate],
        "rules": _freight_rules,
        "want": ["10777", "10778"],
        "goal": "about ₹10,777, because the scale reports pounds",
    },
    "sales": {
        "title": "Report that says zero",
        "task": "How much did we sell on 03/12/2026?",
        "instructions": "You answer questions about sales in India.",
        "tools": [get_sales],
        "rules": _sales_rules,
        "want": ["48200"],
        "goal": "₹48,200, sold on 3 December",
    },
}


def solved(scenario: str, trace) -> bool:
    text = re.sub(r"[,\s]", "", str(trace.result or ""))
    return trace.status == "ok" and any(re.search(rf"(?<!\d){w}(?!\d)", text) for w in SCENARIOS[scenario]["want"])


# Real model --------------------------------------------------------------

GROQ = "https://api.groq.com/openai/v1/chat/completions"
REAL_MODEL = os.environ.get("REAL_MODEL", "openai/gpt-oss-20b")
_TYPES = {"str": "string", "int": "integer"}


def _schema(fn) -> dict:
    kinds = {k: {"type": _TYPES.get(str(v), "string")} for k, v in fn.__annotations__.items() if k != "return"}
    return {"type": "function", "function": {"name": fn.__name__, "description": fn.__doc__, "parameters": {
        "type": "object", "properties": kinds, "required": list(kinds)}}}


def ask_groq(model: str, messages: list, tools: list) -> dict:
    body = {"model": model, "messages": messages, "tools": tools, "temperature": 0, "max_completion_tokens": 700,
            "parallel_tool_calls": False}
    req = urllib.request.Request(GROQ, json.dumps(body).encode(), {
        "Authorization": "Bearer " + os.environ.get("GROQ_API_KEY", ""), "Content-Type": "application/json",
        "User-Agent": "tracelens"})
    try:
        with urllib.request.urlopen(req, timeout=25) as res:
            data = json.load(res)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"the model provider answered {e.code}") from None
    except (urllib.error.URLError, TimeoutError):
        raise RuntimeError("the model provider did not answer") from None
    msg = data["choices"][0]["message"]
    keep = {k: msg[k] for k in ("role", "content", "tool_calls") if msg.get(k) is not None}
    return {"message": {"content": None, **keep}, "usage": data.get("usage", {})}


# The agent ---------------------------------------------------------------

def make_agent(scenario: str, real: bool):
    spec = SCENARIOS[scenario]
    tools = {fn.__name__: fn for fn in spec["tools"]}

    def stand_in(messages: list) -> dict:
        reply = spec["rules"](messages[0]["content"], _results(messages))
        size = lambda v: len(json.dumps(v, ensure_ascii=False)) // 4
        return {"message": reply, "usage": {"prompt_tokens": size(messages), "completion_tokens": size(reply)}}

    def agent(t, task: str, instructions: str) -> str:
        messages = [{"role": "system", "content": instructions}, {"role": "user", "content": task}]
        while True:
            if real:
                got = t.model(REAL_MODEL, ask_groq, model=REAL_MODEL, messages=messages,
                              tools=[_schema(fn) for fn in tools.values()])
            else:
                got = t.model("stand-in", stand_in, messages=messages)
            reply = got["message"]
            messages.append(reply)
            if not reply.get("tool_calls"):
                return reply.get("content") or ""
            for call in reply["tool_calls"]:
                fn = tools.get(call["function"]["name"])
                try:
                    if fn is None:
                        raise ValueError(f"there is no tool called {call['function']['name']}")
                    result = t.tool(fn, **json.loads(call["function"]["arguments"] or "{}"))
                except Exception as e:
                    result = {"error": str(e)}
                messages.append({"role": "tool", "tool_call_id": call["id"],
                                 "content": json.dumps(result, ensure_ascii=False)})

    agent.__name__ = scenario
    return agent
