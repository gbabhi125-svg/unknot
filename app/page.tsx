import Copy from "./copy";
import Figure from "./figure";
import Stage from "./stage";

const FROM = "git+https://github.com/gbabhi125-svg/tracelens";
const PLUM = { fibres: ["#26082f", "#7d1f6a", "#ffa8d8"], dye: "#ffe3f3", shade: "#8a5a00" } as const;
const GREY = { fibres: ["#1a2380", "#3c4bd8", "#8f9cff"], dye: "#8f9cff", shade: "#0a1270" } as const;
const GOLD = { fibres: ["#b86a00", "#ffc400", "#fff3bf"], dye: "#ffffff", shade: "#0a1270" } as const;
const TEAL = { fibres: ["#003b36", "#00857a", "#a8fff0"], dye: "#e4fffa", shade: "#b0487f" } as const;
const RED = { fibres: ["#a81c00", "#ff4b1f", "#ffc8b5"], dye: "#ffe1d6", shade: "#8a93a0" } as const;
const look = (l: { fibres: readonly string[]; dye: string; shade: string }) => ({ ...l, fibres: [...l.fibres] as [string, string, string] });

export default function Page() {
  return (
    <Stage>
      <section className="part" id="record" data-tone="yellow">
        <Figure ropes={["coil"]} looks={[look(PLUM)]} />
        <h2>Record your own agent.</h2>
        <div>
          <p>Put one command in front of the one you already use. Your code stays as it is, and the run stays on your machine.</p>
          <Copy>{`pip install ${FROM}\ntracelens run -- python agent.py`}</Copy>
        </div>
      </section>
      <section className="part" data-tone="blue">
        <Figure ropes={["down", "up"]} looks={[look(GREY), look(GOLD)]} cut={2.65} />
        <h2>Change one step.</h2>
        <div>
          <p>Everything before your change comes from the recording, so it costs nothing. Everything after it runs again.</p>
          <Copy>tracelens open</Copy>
        </div>
      </section>
      <section className="part" data-tone="pink">
        <Figure ropes={["ring"]} looks={[look(TEAL)]} />
        <h2>Keep the fix.</h2>
        <div>
          <p>Turn the run into a test. It goes the same way every time, with no key and no network.</p>
          <Copy>tracelens test ID</Copy>
        </div>
      </section>
      <section className="part" data-tone="white">
        <Figure ropes={["write:tracelens"]} looks={[look(RED)]} />
        <div>
          <p>No agent yet? This gives you one that gets stuck. It needs no key.</p>
          <Copy>{`uvx --from ${FROM} tracelens demo`}</Copy>
        </div>
      </section>
    </Stage>
  );
}
