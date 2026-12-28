"use client";

import { useState } from "react";

export default function Copy({ children }: { children: string }) {
  const [done, setDone] = useState(false);
  const copy = () => navigator.clipboard.writeText(children).then(() => { setDone(true); setTimeout(() => setDone(false), 1800); }, () => {});
  return <div className="cmd"><pre tabIndex={0}><code>{children}</code></pre><button onClick={copy}>{done ? "Copied" : "Copy"}</button></div>;
}
