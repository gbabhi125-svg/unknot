"use client";

import { useEffect, useRef } from "react";
import { figureShape, type Look, Thread } from "./thread";

type Props = { ropes: string[]; looks: Look[]; cut?: number };

/** A rope that fills its box, writes itself when it comes into view, and turns as you scroll. */
export default function Figure({ ropes, looks, cut = 0 }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current!, still = matchMedia("(prefers-reduced-motion: reduce)").matches, th = new Thread(el, still);
    let begun = false;
    const begin = () => { begun = true; if (ropes[1]) th.pair(figureShape(ropes[0]), figureShape(ropes[1]), cut, looks[0], looks[1]); else th.show(figureShape(ropes[0]), looks[0], true); };
    const turn = () => { const b = el.getBoundingClientRect(); th.lean = still ? 0 : ((b.top + b.height / 2) / innerHeight - 0.5) * 1.1; };
    const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) { if (!begun) begin(); th.start(); } else th.stop(); }, { threshold: 0.12 });
    const move = (e: PointerEvent) => th.touch(e.clientX, e.clientY, true), leave = () => th.touch(-999, -999, false);
    seen.observe(el); addEventListener("scroll", turn, { passive: true }); turn();
    el.addEventListener("pointermove", move); el.addEventListener("pointerleave", leave);
    return () => { seen.disconnect(); removeEventListener("scroll", turn); th.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <canvas ref={ref} aria-hidden />;
}
