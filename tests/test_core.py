import asyncio
import json
import threading
from types import SimpleNamespace

import pytest

from tracelens import (LimitHit, Limits, RecordedError, Store, Trace, check, diff, findings, fork, mask, record,
                       spent, wrap, writes)
from tracelens.__main__ import main


class World:
    """An agent with a model, a read and a write, counting what really runs."""

    def __init__(self):
        self.ran = []
        self.stock = 5

    def think(self, prompt):
        self.ran.append("think")
        return {"text": "buy" if "stock 5" in prompt else "wait" if "stock" in prompt else "look",
                "usage": {"prompt_tokens": 10, "completion_tokens": 2}}

    def look(self, item):
        self.ran.append("look")
        return {"stock": self.stock}

    def buy(self, item, n):
        self.ran.append("buy")
        self.stock -= n
        return {"bought": n}

    def agent(self, t, item, rules="be careful"):
        t.model("m", self.think, prompt=f"{rules}: {item}")
        seen = t.tool(self.look, item=item)
        go = t.model("m", self.think, prompt=f"{rules}: stock {seen['stock']}")
        if go["text"] == "buy":
            t.call("tool", "buy", self.buy, {"item": item, "n": 1}, writes=True)
            return "bought"
        return "waited"


@pytest.fixture
def world():
    return World()


def rec(world, **kw):
    trace = record(world.agent, {"item": "tea"}, **kw)
    world.ran.clear()
    return trace


def test_record(world):
    t = rec(world)
    assert (t.status, t.result) == ("ok", "bought")
    assert [s.name for s in t.steps] == ["m", "look", "m", "buy"]
    assert t.steps[0].tokens_in == 10


def test_replay_without_changes_runs_nothing(world):
    t = rec(world)
    f = fork(t, world.agent)
    assert world.ran == [] and f.result == "bought"
    assert {s.source for s in f.steps} == {"replayed"}
    assert spent(f) == {"live": 0, "replayed": 24}


def test_edited_output_changes_what_follows(world):
    t = rec(world)
    f = fork(t, world.agent, edits={1: {"output": {"stock": 0}}})
    assert [s.source for s in f.steps] == ["replayed", "edited", "live"]
    assert f.result == "waited" and world.ran == ["think"] and f.parent == t.id


def test_edited_input_runs_that_step_for_real(world):
    t = rec(world)
    world.stock = 3
    f = fork(t, world.agent, edits={1: {"input": {"item": "coffee"}}})
    assert f.steps[1].input == {"item": "coffee"} and f.steps[1].output == {"stock": 3}
    assert world.ran == ["look", "think"] and f.result == "waited"


def test_new_write_is_blocked_unless_allowed(world):
    world.stock = 0
    t = rec(world)
    assert t.result == "waited"
    change = {"edits": {1: {"output": {"stock": 5}}}}
    f = fork(t, world.agent, **change)
    assert f.status == "stopped" and "buy" not in world.ran and f.steps[-1].source == "blocked"
    assert fork(t, world.agent, allow_writes=True, **change).result == "bought"
    assert world.ran.count("buy") == 1


def test_a_write_that_already_happened_is_not_repeated(world):
    t = rec(world)
    f = fork(t, world.agent, params={"rules": "be bold"})
    assert f.result == "bought" and "buy" not in world.ran
    assert f.steps[-1].source == "replayed"


def test_reads_show_the_world_as_it_was(world):
    t = rec(world)
    assert world.stock == 4  # the recorded run bought one
    f = fork(t, world.agent, params={"rules": "be bold"})
    assert f.steps[1].output == {"stock": 5} and f.steps[1].source == "replayed"


def test_reads_are_fresh_after_a_new_write():
    box = {"n": 1}

    def read():
        return box["n"]

    @writes
    def put(n):
        box["n"] = n

    def agent(t, n):
        first = t.tool(read)
        t.tool(put, n=n)
        return [first, t.tool(read)]

    t = record(agent, {"n": 2})
    assert t.result == [1, 2]
    assert fork(t, agent, params={"n": 9}, allow_writes=True).result == [1, 9]


def test_rerun_uses_a_fixed_tool(world):
    t = rec(world)
    world.stock = 0
    f = fork(t, world.agent, rerun={"look"})
    assert f.steps[1].output == {"stock": 0} and f.result == "waited" and world.ran == ["look", "think"]


def test_limit_survives_an_agent_that_catches_everything():
    def broken():
        raise TimeoutError("slow")

    def agent(t):
        while True:
            try:
                t.tool(broken)
            except Exception:
                pass

    t = record(agent, limits=Limits(same_call=4))
    assert t.status == "stopped" and len(t.steps) == 4 and "4 times" in t.reason
    assert not issubclass(LimitHit, Exception)
    assert findings(t)[0]["rule"] == "repeat"
    assert len(record(agent, limits=Limits(same_call=None, steps=7)).steps) == 7


def test_errors_replay_as_the_same_type():
    class Odd(Exception):
        pass

    def fails(kind):
        raise {"key": KeyError, "odd": Odd}[kind]("gone")

    def agent(t):
        out = []
        for kind in ("key", "odd"):
            try:
                t.tool(fails, kind=kind)
            except KeyError as e:
                out.append(["KeyError", e.args[0]])
            except (Odd, RecordedError):
                out.append("odd")
        return out

    t = record(agent)
    assert t.result == [["KeyError", "gone"], "odd"]
    assert fork(t, agent).result == t.result


def test_masked_trace_still_replays():
    sent = []

    def find(user):
        return {"email": "asha@example.com", "key": "gsk_abcdefghijklmnop1234"}

    def send(to):
        sent.append(to)
        return "ok"

    def agent(t):
        t.tool(send, to=t.tool(find, user=1)["email"])
        return "sent"

    t = record(agent)
    assert sent == ["asha@example.com"]
    text = json.dumps(t.to_dict())
    assert "asha@" not in text and "gsk_" not in text and "[email]" in text
    assert {s.source for s in fork(t, agent).steps} == {"replayed"} and len(sent) == 1
    assert mask(mask("asha@example.com")) == mask("asha@example.com")


def test_masking_leaves_ordinary_text_alone():
    for text in ("order 4821", "2026-12-28", "9 x 1234567890", "task-force", "a@b"):
        assert mask(text) == text


def test_check_passes_then_catches_a_changed_agent(world):
    t = rec(world)
    check(t, world.agent)
    assert world.ran == []

    def renamed(s, item, rules="be careful"):
        return world.agent(s, item, "be quick")

    with pytest.raises(AssertionError, match="step 0"):
        check(t, renamed)
    with pytest.raises(AssertionError, match="stopped before step 1"):
        check(t, lambda s, item: s.model("m", world.think, prompt="be careful: tea"))
    assert world.ran == []


def test_threads_can_answer_in_any_order():
    def slow(n):
        return n * 2

    def agent(t, order):
        out = {}
        threads = [threading.Thread(target=lambda n=n: out.update({n: t.tool(slow, n=n)})) for n in order]
        for th in threads:
            th.start()
        for th in threads:
            th.join()
        return sum(out.values())

    t = record(agent, {"order": list(range(20))})
    f = fork(t, agent, params={"order": list(reversed(range(20)))})
    assert f.result == t.result == 380 and {s.source for s in f.steps} == {"replayed"}


def test_async_calls():
    async def fetch(n):
        await asyncio.sleep(0)
        return n + 1

    def agent(t):
        async def go():
            return await asyncio.gather(*(t.acall("tool", "fetch", fetch, {"n": n}) for n in range(5)))
        return asyncio.run(go())

    t = record(agent)
    assert t.result == [1, 2, 3, 4, 5] == fork(t, agent).result


def test_wrapped_client():
    calls = []

    def create(**kw):
        calls.append(kw)
        return {"choices": [{"message": {"content": "hi", "tool_calls": None}}],
                "usage": {"prompt_tokens": 3, "completion_tokens": 1}}

    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))

    def agent(t):
        c = wrap(t, client)
        messages = [{"role": "user", "content": "hello"}]
        reply = c.chat.completions.create(model="gpt", messages=messages).choices[0].message
        messages.append(reply.model_dump(exclude_none=True))
        c.chat.completions.create(model="gpt", messages=messages)
        return reply.content

    t = record(agent)
    assert t.result == "hi" and t.steps[0].tokens_in == 3
    assert len(t.steps[0].input["messages"]) == 1 and len(t.steps[1].input["messages"]) == 2
    fork(t, agent)
    assert len(calls) == 2
    assert record(lambda s: wrap(s, client).chat.completions.create(model="g", stream=True)).status == "error"


def test_diff(world):
    t = rec(world)
    f = fork(t, world.agent, edits={1: {"output": {"stock": 0}}})
    assert [r["state"] for r in diff(t, f)] == ["same", "changed", "changed", "removed"]
    assert all(r["state"] == "same" for r in diff(t, t))


def test_store_and_cli(world, tmp_path, capsys):
    db = str(tmp_path / "t.db")
    store = Store(db)
    t = rec(world, store=store)
    f = fork(t, world.agent, edits={1: {"output": {"stock": 0}}}, store=store)
    assert store.load(t.id[:8]).to_dict() == t.to_dict()
    with pytest.raises(KeyError):
        store.load("zzz")
    store.close()
    for args in (["ls"], ["show", t.id], ["diff", t.id, f.id]):
        assert main(["--db", db, *args]) == 0
    assert "edited" in capsys.readouterr().out
    assert main(["--db", db, "export", t.id]) == 0
    assert Trace.from_dict(json.loads(capsys.readouterr().out)).to_dict() == t.to_dict()


def test_bad_edits(world):
    t = rec(world)
    for edits in ({9: {"output": 1}}, {1: {}}, {1: {"input": {}, "output": 1}}):
        with pytest.raises(ValueError):
            fork(t, world.agent, edits=edits)


def test_writes_marker():
    @writes
    def pay():
        return "paid"

    t = record(lambda s: s.tool(pay))
    assert t.steps[0].writes
