import Stage from "./stage";

const CODE = `import tracelens as tl

@tl.writes                      # a replay never repeats this
def refund(order_id, amount): ...

def agent(t, task, instructions):
    client = tl.wrap(t, OpenAI())
    order = t.tool(get_order, order_id="4821")
    ...

run = tl.record(agent, {"task": "...", "instructions": "..."})

# What if step 3 had answered differently?
tl.fork(run, agent, edits={3: {"output": {"status": "paid"}}})

# Keep a good run as a test that costs nothing.
tl.check(run, agent)`;

export default function Page() {
  return (
    <Stage>
      <h2>Do this to your own agent.</h2>
      <pre tabIndex={0}><code>pip install git+https://github.com/gbabhi125-svg/tracelens</code></pre>
      <pre tabIndex={0}><code>{CODE}</code></pre>
      <dl>
        <div><dt>It asked this before</dt><dd>The answer comes from the recording. No tokens, no waiting.</dd></div>
        <div><dt>It asks something new</dt><dd>That call runs for real.</dd></div>
        <div><dt>It already paid someone</dt><dd>Never paid twice. A new payment is blocked unless you allow it, as these sample tools do.</dd></div>
        <div><dt>It reads after a new write</dt><dd>That runs for real, because the old answer may be out of date.</dd></div>
      </dl>
    </Stage>
  );
}
