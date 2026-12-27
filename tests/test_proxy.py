import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from tracelens import Store, Trace, demo, findings, proxy
from tracelens.__main__ import main
from tracelens.compact import full_input
from tracelens.formats import join_stream, split_stream
from tracelens.proxy import Proxy, Recorder

ENV = {**os.environ, "PYTHONPATH": os.getcwd()}


class Provider:
    """A fake provider that speaks all three formats, with and without streaming."""

    def __init__(self):
        self.asked, self.headers = [], []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"
            disable_nagle_algorithm = True

            def log_message(self, *a):
                pass

            def do_GET(self):
                self.reply(200, b'{"data": []}')

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.asked.append(body)
                outer.headers.append(dict(self.headers))
                if outer.status != 200:
                    return self.reply(outer.status, b'{"error": {"message": "no"}}')
                whole = outer.answer(self.path, body)
                if not body.get("stream"):
                    return self.reply(200, json.dumps(whole).encode())
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                chat = "choices" in whole
                for e in split_stream(whole):
                    data = (f"event: {e['type']}\n" if not chat else "") + f"data: {json.dumps(e)}\n\n"
                    self.wfile.write(b"%x\r\n%s\r\n" % (len(data.encode()), data.encode()))
                    self.wfile.flush()
                    time.sleep(outer.gap)
                if chat:
                    self.wfile.write(b"e\r\ndata: [DONE]\n\n\r\n")
                self.wfile.write(b"0\r\n\r\n")

            def reply(self, status, data):
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.status, self.gap = 200, 0
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def answer(self, path, body):
        n = len(self.asked)
        if "messages" in path:
            done = any(isinstance(m["content"], list) for m in body["messages"])
            content = [{"type": "text", "text": "It is sunny."}] if done else [
                {"type": "text", "text": "Let me look."}, {"type": "tool_use", "id": f"tu_{n}", "name": "weather", "input": {"city": "Mysuru"}}]
            return {"id": f"m{n}", "type": "message", "role": "assistant", "model": body["model"], "content": content,
                    "stop_reason": "end_turn" if done else "tool_use", "stop_sequence": None, "usage": {"input_tokens": 9, "output_tokens": 4}}
        if "responses" in path:
            done = isinstance(body["input"], list)
            item = {"id": f"msg_{n}", "type": "message", "role": "assistant", "status": "completed", "content": [
                {"type": "output_text", "text": "It is sunny.", "annotations": []}]} if done else {
                "id": f"fc_{n}", "type": "function_call", "call_id": f"c_{n}", "name": "weather", "arguments": '{"city": "Mysuru"}', "status": "completed"}
            return {"id": f"r{n}", "object": "response", "created_at": 1, "status": "completed", "model": body["model"], "output": [item],
                    "parallel_tool_calls": True, "tool_choice": "auto", "tools": [], "usage": {
                        "input_tokens": 9, "output_tokens": 4, "total_tokens": 13, "input_tokens_details": {"cached_tokens": 0}, "output_tokens_details": {"reasoning_tokens": 0}}}
        told = [m["content"] for m in body["messages"] if m["role"] == "tool"]
        said = {"role": "assistant", "content": f"It is {told[-1]}."} if told else {"role": "assistant", "content": None, "tool_calls": [
            {"id": f"c_{n}", "type": "function", "function": {"name": "weather", "arguments": '{"city": "Mysuru"}'}}]}
        return {"id": f"c{n}", "object": "chat.completion", "created": 1, "model": body["model"],
                "choices": [{"index": 0, "message": said, "finish_reason": "stop" if told else "tool_calls"}],
                "usage": {"prompt_tokens": 9, "completion_tokens": 4, "total_tokens": 13}}


@pytest.fixture
def provider():
    p = Provider()
    yield p
    p.server.shutdown()


def through(provider, recorder):
    return Proxy(recorder, env={"OPENAI_BASE_URL": provider.url + "/v1", "GROQ_BASE_URL": provider.url, "ANTHROPIC_BASE_URL": provider.url})


def ask(url, body, **headers):
    req = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json", **headers})
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, json.load(e)


def chat(p, weather="sunny", stream=False, first="Weather?"):
    """An agent with one tool, over plain HTTP."""
    url, messages = p.env["OPENAI_BASE_URL"] + "/chat/completions", [{"role": "system", "content": "Be brief."}, {"role": "user", "content": first}]
    status, out = ask(url, {"model": "m", "messages": messages})
    if status != 200:
        return status, out
    said = out["choices"][0]["message"]
    messages += [said, {"role": "tool", "tool_call_id": said["tool_calls"][0]["id"], "content": weather}]
    return ask(url, {"model": "m", "messages": messages})


def recorded(provider, agent=chat, **how):
    rec = Recorder(Trace("t", {}), **how)
    p = through(provider, rec)
    out = agent(p)
    p.finish()
    return rec.trace, out


def again(provider, source, agent=chat, **how):
    rec = Recorder(Trace("t", {}), source=source, **how)
    p = through(provider, rec)
    out = agent(p)
    p.finish()
    return rec, out


def test_records_models_and_the_tools_between_them(provider):
    t, (status, out) = recorded(provider)
    assert status == 200 and out["choices"][0]["message"]["content"] == "It is sunny."
    assert [(s.kind, s.name) for s in t.steps] == [("model", "m"), ("tool", "weather"), ("model", "m")]
    assert t.steps[1].input == {"city": "Mysuru"} and t.steps[1].output == "sunny"
    assert (t.status, t.result, t.params["instructions"]) == ("ok", "It is sunny.", "Be brief.")
    assert t.steps[0].tokens_in == 9


def test_a_step_stores_only_what_is_new_and_can_be_put_back(provider):
    t, _ = recorded(provider)
    assert len(t.steps[2].input["messages"]) == 2 and full_input(t, 2) == provider.asked[1]


def test_replay_calls_nothing(provider):
    t, first = recorded(provider)
    provider.asked.clear()
    rec, out = again(provider, Trace.from_dict(json.loads(json.dumps(t.to_dict()))), offline=True)
    assert out == first and provider.asked == [] and not rec.missed and not rec.left
    assert [s.source for s in rec.trace.steps] == ["replayed", "live", "replayed"]


def test_a_tool_answer_can_be_swapped_without_touching_the_program(provider):
    t, _ = recorded(provider)
    rec, (_, out) = again(provider, t, edits={1: "raining"})
    assert out["choices"][0]["message"]["content"] == "It is raining."
    assert [s.source for s in rec.trace.steps] == ["replayed", "edited", "live"]
    # and a replay of the changed run keeps the change
    provider.asked.clear()
    _, (_, out) = again(provider, rec.trace, offline=True)
    assert out["choices"][0]["message"]["content"] == "It is raining." and provider.asked == []


def test_a_model_answer_can_be_swapped(provider):
    t, _ = recorded(provider)
    _, (_, out) = again(provider, t, edits={2: "No idea."})
    assert out["choices"][0]["message"]["content"] == "No idea."
    rec, _ = again(provider, t, edits={0: {"city": "Hampi"}})
    assert rec.trace.steps[1].input == {"city": "Hampi"}
    with pytest.raises(ValueError):
        Recorder(Trace("t", {}), source=t, edits={9: "x"})


def test_new_instructions_reach_the_model(provider):
    t, _ = recorded(provider)
    provider.asked.clear()
    rec, _ = again(provider, t, system="Be long.")
    assert provider.asked[0]["messages"][0] == {"role": "system", "content": "Be long."}
    assert rec.trace.steps[0].source == "live" and rec.trace.params["system"] == "Be long."


def test_offline_says_where_the_agent_changed(provider):
    t, _ = recorded(provider)
    rec, (status, out) = again(provider, t, lambda p: chat(p, first="Rain?"), offline=True)
    assert status == 400 and "messages[1].content" in out["error"]["message"] and rec.missed


@pytest.mark.parametrize("how,want", [("429", 429), ("500", 500)])
def test_a_step_can_be_made_to_fail_once(provider, how, want):
    t, _ = recorded(provider)
    url = "/chat/completions"
    rec = Recorder(Trace("t", {}), source=t, breaks={0: how})
    p = through(provider, rec)
    body = full_input(t, 0)
    assert ask(p.env["OPENAI_BASE_URL"] + url, body)[0] == want
    status, _ = ask(p.env["OPENAI_BASE_URL"] + url, body)  # the retry gets the recorded answer
    p.finish()
    assert status == 200 and rec.trace.steps[1].source == "replayed"


def test_a_tool_answer_can_be_cut_short(provider):
    t, _ = recorded(provider, lambda p: chat(p, '{"sky": "sunny"}'))
    rec, _ = again(provider, t, lambda p: chat(p, '{"sky": "sunny"}'), breaks={1: "cut"})
    assert rec.trace.steps[1].output == '{"sky": '


def test_errors_are_recorded_and_replayed(provider):
    provider.status = 401
    t, first = recorded(provider)
    assert first[0] == 401 and t.steps[0].error["message"] == "no"
    provider.status = 200
    assert again(provider, t, offline=True)[1] == first


def test_unreachable_provider_is_an_answer_not_a_crash():
    rec = Recorder(Trace("t", {}))
    p = Proxy(rec, env={"OPENAI_BASE_URL": "http://127.0.0.1:9"})
    status, out = ask(p.env["OPENAI_BASE_URL"] + "/chat/completions", {"model": "m", "messages": []})
    p.finish()
    assert status == 502 and "could not reach" in out["error"]["message"] and rec.trace.steps[0].error


def test_a_connection_closed_by_the_provider_is_replaced(provider):
    def agent(p):
        out = [chat(p)[0]]
        for line in [c for free in p.lines._free.values() for c in free]:
            line.sock.shutdown(2)
        return out + [chat(p)[0]]
    t, codes = recorded(provider, agent)
    assert codes == [200, 200] and len(provider.asked) == 4


def test_loops_budgets_and_keys(provider):
    def loop(p, n=9):
        messages, out = [{"role": "user", "content": "go"}], (200, None)
        for i in range(n):
            messages += [{"role": "assistant", "content": None, "tool_calls": [{"id": f"a{i}", "type": "function", "function": {"name": "f", "arguments": "{}"}}]},
                         {"role": "tool", "tool_call_id": f"a{i}", "content": "same"}]
            out = ask(p.env["OPENAI_BASE_URL"] + "/chat/completions", {"model": "m", "messages": messages})
        return out

    t, (status, out) = recorded(provider, loop, same_call=4)
    assert status == 400 and "4 times in a row" in t.reason and t.status == "stopped" and len(provider.asked) == 3
    assert recorded(provider, loop, same_call=0)[1][0] == 200
    t, _ = recorded(provider, loop, same_call=0, max_tokens=20)
    assert t.reason == "used 20 tokens"

    key, told = "sk-" + "a1b2c3d4" * 4, []
    provider.asked.clear()
    t, _ = recorded(provider, lambda p: chat(p, first=f"use {key}"), say=told.append)
    assert len(told) == 1 and key not in told[0] and key not in json.dumps(t.to_dict()) and key in json.dumps(provider.asked)
    provider.asked.clear()
    assert recorded(provider, lambda p: chat(p, first=f"use {key}"), block_keys=True)[1][0] == 400 and provider.asked == []


def test_the_login_is_passed_on_but_never_stored(provider):
    def agent(p):
        return ask(p.env["OPENAI_BASE_URL"] + "/chat/completions", {"model": "m", "messages": []}, Authorization="Bearer hush-hush-secret-1")
    t, _ = recorded(provider, agent)
    assert provider.headers[0]["Authorization"] == "Bearer hush-hush-secret-1" and "hush" not in json.dumps(t.to_dict())


def test_a_stream_is_passed_on_as_it_arrives(provider):
    provider.gap = 0.3
    rec = Recorder(Trace("t", {}))
    p = through(provider, rec)
    req = urllib.request.Request(p.env["OPENAI_BASE_URL"] + "/chat/completions", b'{"model": "m", "messages": [], "stream": true}', {"Content-Type": "application/json"})
    t = time.monotonic()
    with urllib.request.urlopen(req) as r:
        r.readline()
        first = time.monotonic() - t
        r.read()
        whole = time.monotonic() - t
    p.finish()
    assert first < 0.25 and whole > 0.8
    assert rec.trace.steps[0].output["choices"][0]["message"]["tool_calls"][0]["function"]["name"] == "weather"


def test_pieces_of_a_stream_go_back_together():
    def e(delta, finish=None):
        return {"id": "x", "model": "m", "created": 1, "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
    out = join_stream([e({"role": "assistant", "content": ""}), e({"content": "Hel"}), e({"content": "lo"}),
                       e({"tool_calls": [{"index": 0, "id": "a", "type": "function", "function": {"name": "f", "arguments": ""}}]}),
                       e({"tool_calls": [{"index": 0, "function": {"arguments": '{"a"'}}, {"index": 1, "id": "b", "type": "function", "function": {"name": "g", "arguments": "{}"}}]}),
                       e({"tool_calls": [{"index": 0, "function": {"arguments": ": 1}"}}]}), e({}, "tool_calls"),
                       {"id": "x", "choices": [], "usage": {"prompt_tokens": 1, "completion_tokens": 2}}])
    m = out["choices"][0]["message"]
    assert m["content"] == "Hello" and [c["function"]["arguments"] for c in m["tool_calls"]] == ['{"a": 1}', "{}"]
    assert out["usage"]["completion_tokens"] == 2 and out["choices"][0]["finish_reason"] == "tool_calls"
    assert join_stream(split_stream(out))["choices"] == out["choices"]


def test_large_answers_are_pointed_out(provider):
    t, _ = recorded(provider, lambda p: chat(p, "x" * 20000))
    assert [f["rule"] for f in findings(t)] == ["large"] and "98%" in findings(t)[0]["text"]


# The real clients, when they are installed ----------------------------------

@pytest.mark.parametrize("stream", [False, True])
def test_openai_client(provider, stream):
    openai = pytest.importorskip("openai")

    def agent(p):
        c = openai.OpenAI(base_url=p.env["OPENAI_BASE_URL"], api_key="k", max_retries=0)
        messages = [{"role": "user", "content": "Weather?"}]
        tools = [{"type": "function", "function": {"name": "weather", "parameters": {"type": "object", "properties": {}}}}]
        while True:
            if stream:
                with c.chat.completions.stream(model="m", messages=messages, tools=tools, stream_options={"include_usage": True}) as s:
                    said = s.get_final_completion().choices[0].message
            else:
                said = c.chat.completions.create(model="m", messages=messages, tools=tools).choices[0].message
            if not said.tool_calls:
                return said.content
            call = said.tool_calls[0]
            messages += [{"role": "assistant", "tool_calls": [{"id": call.id, "type": "function", "function": {"name": "weather", "arguments": call.function.arguments}}]},
                         {"role": "tool", "tool_call_id": call.id, "content": "sunny"}]

    t, first = recorded(provider, agent)
    provider.asked.clear()
    assert first == "It is sunny." and again(provider, t, agent, offline=True)[1] == first and provider.asked == []


@pytest.mark.parametrize("stream", [False, True])
def test_openai_responses(provider, stream):
    openai = pytest.importorskip("openai")

    def agent(p):
        c = openai.OpenAI(base_url=p.env["OPENAI_BASE_URL"], api_key="k", max_retries=0)

        def go(**kw):
            if not stream:
                return c.responses.create(model="m", instructions="Be brief.", **kw)
            return [e for e in c.responses.create(model="m", instructions="Be brief.", stream=True, **kw)][-1].response
        call = go(input="Weather?").output[0]
        return go(input=[{"role": "user", "content": "Weather?"}, call.model_dump(exclude_none=True),
                         {"type": "function_call_output", "call_id": call.call_id, "output": "sunny"}]).output_text

    t, first = recorded(provider, agent)
    provider.asked.clear()
    assert first == "It is sunny." and [s.name for s in t.steps] == ["m", "weather", "m"] and t.params["instructions"] == "Be brief."
    assert again(provider, t, agent, offline=True)[1] == first and provider.asked == []
    assert again(provider, t, agent, edits={2: "Raining."})[1] == "Raining."


@pytest.mark.parametrize("stream", [False, True])
def test_messages_client(provider, stream):
    client = pytest.importorskip("anthropic")

    def agent(p):
        c = client.Anthropic(base_url=p.env["ANTHROPIC_BASE_URL"], api_key="k", max_retries=0)
        messages = [{"role": "user", "content": "Weather?"}]
        while True:
            kw = dict(model="m", max_tokens=50, system="Be brief.", messages=messages)
            if stream:
                with c.messages.stream(**kw) as s:
                    said = s.get_final_message()
            else:
                said = c.messages.create(**kw)
            if said.stop_reason != "tool_use":
                return said.content[0].text
            messages += [{"role": "assistant", "content": [b.model_dump(exclude_none=True) for b in said.content]},
                         {"role": "user", "content": [{"type": "tool_result", "tool_use_id": said.content[1].id, "content": [{"type": "text", "text": "sunny"}]}]}]

    t, first = recorded(provider, agent)
    provider.asked.clear()
    assert first == "It is sunny." and [s.name for s in t.steps] == ["m", "weather", "m"]
    assert t.steps[1].output == "sunny" and t.steps[1].input == {"city": "Mysuru"} and t.steps[0].tokens_out == 4
    assert again(provider, t, agent, offline=True)[1] == first and provider.asked == []
    assert again(provider, t, agent, edits={2: "Raining."})[1] == "Raining."


def test_groq_client(provider):
    groq = pytest.importorskip("groq")
    t, out = recorded(provider, lambda p: groq.Groq(base_url=p.env["GROQ_BASE_URL"], api_key="k").chat.completions.create(
        model="m", messages=[{"role": "user", "content": "hi"}]).choices[0].message.tool_calls[0].function.name)
    assert out == "weather" and len(t.steps) == 1


# The command ------------------------------------------------------------------

@pytest.fixture
def shop(tmp_path, monkeypatch):
    """The demo agent as if it were someone's own program, with its provider running."""
    monkeypatch.setenv("PYTHONPATH", os.getcwd())
    monkeypatch.chdir(tmp_path)
    server = demo.model()
    monkeypatch.setenv("OPENAI_BASE_URL", f"http://127.0.0.1:{server.server_port}")
    yield server
    server.shutdown()


def test_command_line(shop, capfd, tmp_path):
    assert main(["run", "--", *demo.COMMAND]) == 1
    store = Store("traces.db")
    bad = store.load(store.list()[0]["id"])
    assert bad.status == "stopped" and bad.params["command"] == demo.COMMAND
    assert main(["replay", bad.id, "--set", "1=" + json.dumps(demo.FIX)]) == 0
    good = store.load(store.list()[0]["id"])
    assert good.status == "ok" and "₹1,499" in good.result and good.parent == bad.id
    assert main(["diff", bad.id, good.id]) == 0 and "{+" in capfd.readouterr().out
    assert main(["test", good.id]) == 0
    shop.shutdown()  # the test must not need the provider
    env = {**os.environ, "OPENAI_BASE_URL": "http://127.0.0.1:9"}
    assert subprocess.run([sys.executable, "-m", "pytest", "-q", "tests"], env=env).returncode == 0
    file = next((tmp_path / "tests").glob("*.json"))
    assert main(["replay", str(file)]) == 1 and "say which program" in capfd.readouterr().err
    assert main(["html", good.id]) == 0
    page = capfd.readouterr().out
    assert "order_id" in page and "/*RUN*/null" not in page and 'src="http' not in page and "@import" not in page


def test_mistakes_are_explained(shop, capfd):
    assert main(["run"]) == 1 and main(["show"]) == 1 and main(["run", "no-such-program"]) == 1
    err = capfd.readouterr().err
    assert "which program" in err and "tracelens demo" in err and "no-such-program" in err
    with pytest.raises(SystemExit):
        main(["run", "python", "agent.py", "-v"])


def test_a_program_that_ignores_the_stop_is_ended(shop, monkeypatch, tmp_path):
    (tmp_path / "stubborn.py").write_text(
        "import json, os, urllib.request\n"
        "u = os.environ['OPENAI_BASE_URL'] + '/chat/completions'\n"
        "ms = [{'role': 'system', 'content': ''}, {'role': 'user', 'content': 'order 1'}]\n"
        "for i in range(3): ms += [{'role': 'assistant', 'tool_calls': [{'id': str(i), 'function': {'name': 'f', 'arguments': '{}'}}]}, {'role': 'tool', 'tool_call_id': str(i), 'content': '{}'}]\n"
        "while True:\n"
        "    try: urllib.request.urlopen(urllib.request.Request(u, json.dumps({'messages': ms}).encode(), {'Content-Type': 'application/json'}))\n"
        "    except Exception: pass\n")
    rec = Recorder(Trace("t", {}), same_call=3)
    t = time.monotonic()
    proxy.run([sys.executable, "stubborn.py"], rec)
    assert rec.trace.status == "stopped" and time.monotonic() - t < 10


def test_the_viewer_only_answers_its_own_page(shop):
    from tracelens import viewer
    rec = Recorder(Trace("t", {"command": demo.COMMAND}))
    proxy.run(demo.COMMAND, rec)
    ran = []

    def redo(edits, system):
        ran.append((edits, system))
        new = Recorder(Trace("t", {}), source=rec.trace, edits=edits, system=system)
        proxy.run(demo.COMMAND, new)
        return new.trace

    server, url = viewer.serve(rec.trace, redo)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base, token = url.rsplit("/", 1)
    assert urllib.request.urlopen(url).status == 200
    for path, headers in [("/api/fork", {}), ("/api/fork", {"X-Token": "wrong"}), ("/api/fork", {"X-Token": token, "Host": "evil.example"})]:
        assert ask(base + path, {"step": 1, "output": "x"}, **headers)[0] == 404
    assert ran == []
    status, out = ask(base + "/api/fork", {"step": 1, "output": demo.FIX}, **{"X-Token": token})
    assert status == 200 and out["solved"] and out["trace"]["steps"][1]["source"] == "edited"
    assert ask(base + "/api/fork", {"step": 99, "output": 1}, **{"X-Token": token})[0] == 422
    server.shutdown()
