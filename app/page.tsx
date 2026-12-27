import Stage from "./stage";

const TRY = `uvx --from git+https://github.com/gbabhi125-svg/tracelens tracelens demo`;
const USE = `pip install git+https://github.com/gbabhi125-svg/tracelens

tracelens run -- python agent.py
tracelens open`;

export default function Page() {
  return (
    <Stage>
      <h2>Do this to your own agent.</h2>
      <p>No code changes and no account. It runs on your machine and your data stays there.</p>
      <pre tabIndex={0}><code>{USE}</code></pre>
      <p>No agent yet? This gives you one that gets stuck. It needs no key.</p>
      <pre tabIndex={0}><code>{TRY}</code></pre>
      <dl>
        <div><dt>It asks the same thing again</dt><dd>The answer comes from the recording. No tokens, no waiting.</dd></div>
        <div><dt>It asks something new</dt><dd>That goes to the real model.</dd></div>
        <div><dt>It goes round in circles</dt><dd>After five times the next model call is refused, so a loop cannot run up a bill.</dd></div>
        <div><dt>You found the fix</dt><dd>Save the run as a test. It runs with no key and no network.</dd></div>
      </dl>
    </Stage>
  );
}
