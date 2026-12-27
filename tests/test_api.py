import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).parent.parent / "api"))
from index import app  # noqa: E402

client = TestClient(app)
FIXES = {
    "refund": [{"step": 1, "output": {"error": "Order not found. Use digits only."}},
               {"instructions": "Look an order up first. Order IDs are digits only."}],
    "freight": [{"step": 1, "output": {"shipment_id": "SHP-77", "route": "Chennai to Pune", "weight_lb": 2640}},
                {"instructions": "You quote freight prices. The scale reports pounds."}],
    "sales": [{"step": 1, "input": {"date": "2026-12-03"}},
              {"instructions": "Write dates as YYYY-MM-DD. We use day first."}],
}


@pytest.mark.parametrize("name", FIXES)
def test_scenario_fails_and_each_fix_works(name):
    run = client.post("/api/run", json={"scenario": name}).json()
    assert not run["solved"]
    for fix in FIXES[name]:
        res = client.post("/api/fork", json={"scenario": name, "trace": run["trace"], **fix})
        assert res.status_code == 200, res.text
        assert res.json()["solved"], res.json()["trace"]["result"]
        assert res.json()["diff"]


def test_refund_loop_is_stopped():
    run = client.post("/api/run", json={"scenario": "refund"}).json()
    assert run["trace"]["status"] == "stopped" and run["findings"][0]["rule"] == "repeat"


def test_bad_requests():
    run = client.post("/api/run", json={"scenario": "sales"}).json()
    base = {"scenario": "sales", "trace": run["trace"]}
    assert client.post("/api/run", json={"scenario": "nope"}).status_code == 422
    assert client.post("/api/fork", json={**base, "step": 30, "output": 1}).status_code == 422
    assert client.post("/api/fork", json={**base, "trace": {"steps": [{}]}}).status_code == 422
    assert client.post("/api/fork", json={**base, "instructions": "x" * 601}).status_code == 422
    assert client.post("/api/fork", json={**base, "trace": {"x": "y" * 300_000}}).status_code == 413
    odd = client.post("/api/fork", json={**base, "step": 1, "input": {"wrong": 1}})
    assert odd.status_code == 200 and not odd.json()["solved"]


def test_real_model_needs_a_key(monkeypatch):
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    assert client.get("/api/info").json()["real"] is None
    assert client.post("/api/run", json={"scenario": "sales", "real": True}).status_code == 503


def test_real_model_path(monkeypatch):
    import scenarios
    monkeypatch.setenv("GROQ_API_KEY", "test")
    seen = []

    def fake(model, messages, tools):
        seen.append(tools)
        return {"message": {"role": "assistant", "content": "₹48,200"}, "usage": {"prompt_tokens": 5}}

    monkeypatch.setattr(scenarios, "ask_groq", fake)
    codes = [client.post("/api/run", json={"scenario": "sales", "real": True}).status_code for _ in range(8)]
    assert codes[0] == 200 and codes[-1] == 429
    assert seen[0][0]["function"]["parameters"]["properties"] == {"date": {"type": "string"}}
