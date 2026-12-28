import assert from "node:assert/strict";
import { test } from "node:test";
import { read, SAMPLE } from "../app/import.ts";

const lines = (...o: object[]) => o.map((x) => JSON.stringify(x)).join("\n");
const shape = (t: string) => { const r = read(t); return [r.trace.status, r.trace.steps.map((s) => `${s.kind}:${s.name}`).join(" "), r.findings.map((f) => `${f.step}${f.rule}`).join()]; };

test("chat messages with a loop", () => {
  const r = read(SAMPLE);
  assert.equal(r.trace.status, "stopped");
  assert.deepEqual(r.findings.map((f) => [f.step, f.rule]), [[1, "repeat"]]);
  assert.deepEqual(r.trace.steps[1].input, { from: "Mysuru", to: "Hampi" });
});
test("a request with its response", () => {
  assert.deepEqual(shape(JSON.stringify({
    request: { messages: [{ role: "user", content: "hi" }, { role: "assistant", tool_calls: [{ id: "a", function: { name: "f", arguments: "{}" } }] }, { role: "tool", tool_call_id: "a", content: "[]" }] },
    response: { choices: [{ message: { role: "assistant", content: "Nothing there." } }] },
  })), ["ok", "model:model tool:f model:model", "1empty"]);
});
test("content blocks, one message a line, in envelopes", () => {
  assert.deepEqual(shape(lines(
    { type: "user", message: { role: "user", content: "go" } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Looking." }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t", name: "read", input: { path: "a" } }] } },
    { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", is_error: true, content: [{ type: "text", text: "no such file" }] }] } },
    { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "It is gone." }] } },
  )), ["ok", "model:model tool:read model:model", "1error"]);
});
test("responses items, bare and in payloads", () => {
  const items = [{ type: "message", role: "user", content: "x" }, { type: "function_call", call_id: "c", name: "f", arguments: '{"a":1}' }, { type: "function_call_output", call_id: "c", output: "ok" }];
  assert.deepEqual(shape(JSON.stringify(items)), ["error", "model:model tool:f", ""]);
  assert.deepEqual(shape(lines(...items.map((payload) => ({ type: "response_item", payload })))), ["error", "model:model tool:f", ""]);
});
test("messages typed human, ai and tool", () => {
  assert.deepEqual(shape(JSON.stringify({ messages: [
    { type: "human", data: { content: "x" } }, { type: "ai", data: { content: "", tool_calls: [{ name: "f", args: { a: 1 }, id: "c" }] } },
    { type: "tool", data: { content: "Error: boom", tool_call_id: "c" } }, { type: "ai", data: { content: "Sorry." } }] })),
  ["ok", "model:model tool:f model:model", "1error"]);
});
test("a long run shows the part around its problem", () => {
  const many = Array.from({ length: 100 }, (_, i) => [
    { role: "assistant", tool_calls: [{ id: `${i}`, function: { name: "f", arguments: `{"i":${i}}` } }] }, { role: "tool", tool_call_id: `${i}`, content: i === 70 ? "Error: bad" : "fine" }]).flat();
  const r = read(JSON.stringify(many));
  assert.equal(r.total, 200); assert.equal(r.trace.steps.length, 60);
  assert.ok(r.trace.steps.some((s) => s.i === r.findings[0].step));
});
test("things that are not a run say so", () => {
  for (const t of ["", "hello", "[]", '{"a":1}', "null", '[1,"x",null]', '{"steps":[{}]}', '{"messages":[{"role":"user","content":"hi"}]}']) assert.throws(() => read(t), /No agent steps/, t);
});
