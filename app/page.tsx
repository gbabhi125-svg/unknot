import Recorder from "./recorder";

const CODE = `import tracelens as tl

@tl.writes                      # never repeated by a replay
def refund(order_id, amount): ...

def agent(t, task, instructions):
    client = tl.wrap(t, OpenAI())            # model calls are recorded
    order = t.tool(get_order, order_id=...)  # and so are tools
    ...

run = tl.record(agent, {"task": "...", "instructions": "..."})

# Step 3 gave a bad answer. What if it had not?
again = tl.fork(run, agent, edits={3: {"output": {"status": "paid"}}})

# Keep a good run as a test. No model or tool runs for real.
tl.check(run, agent)`;

export default function Page() {
  return (
    <>
      <header className="top">
        <span className="brand">TraceLens</span>
        <a href="https://github.com/gbabhi125-svg/tracelens">Code on GitHub</a>
      </header>
      <main>
        <section className="intro">
          <h1>Your agent went wrong at one step. Change that step and run the rest again.</h1>
          <p>
            Here are three agents that fail. Pick a step, fix it, and replay. Everything before your change comes from
            the recording, so it costs nothing and nothing is done twice.
          </p>
        </section>
        <Recorder />
        <section className="more">
          <div>
            <h2>What a replay runs for real</h2>
            <dl>
              <dt>A call it has seen, with the same input</dt>
              <dd>Answered from the recording.</dd>
              <dt>A call it has not seen</dt>
              <dd>Runs for real.</dd>
              <dt>A payment, an email or any other write</dt>
              <dd>Never repeated. A new one is blocked unless you allow it. The sample tools here allow it.</dd>
              <dt>A read, after the replay has written something new</dt>
              <dd>Runs for real, because the recorded answer may be out of date.</dd>
            </dl>
          </div>
          <div>
            <h2>Use it on your own agent</h2>
            <p>A Python package with no dependencies.</p>
            <pre tabIndex={0}><code>pip install git+https://github.com/gbabhi125-svg/tracelens</code></pre>
            <pre tabIndex={0}><code>{CODE}</code></pre>
          </div>
        </section>
      </main>
      <footer>
        Built by <a href="https://gbabhilash-portfolio.vercel.app">G B Abhilash</a>
      </footer>
    </>
  );
}
