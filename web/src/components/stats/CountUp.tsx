// Animated number: 0 -> value once when first >= 50% in view; later value changes jump (the 2 s poll never replays it).
import { useEffect, useRef, useState } from "react";
import "../components.css";
import "./stats.css";
import { tweenAt } from "./math";
import { useInViewOnce, useReducedMotion } from "./motion";

export interface CountUpProps {
  value: number;
  format?: (n: number) => string;   // default: String(Math.round(n))
  durationMs?: number;              // default 700
  className?: string;
}

const defaultFormat = (n: number) => String(Math.round(n));

export default function CountUp({ value, format = defaultFormat, durationMs = 700, className }: CountUpProps) {
  const rootRef = useRef<HTMLSpanElement>(null);
  const reduced = useReducedMotion();
  const inView = useInViewOnce(rootRef, 0.5);
  const played = useRef(false);
  const [shown, setShown] = useState<number>(reduced ? value : 0);

  useEffect(() => {
    if (reduced) { played.current = true; setShown(value); return; }
    if (!inView) return;
    if (played.current) { setShown(value); return; }   // later changes jump
    played.current = true;
    let raf = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const elapsed = now - t0;
      setShown(tweenAt(0, value, elapsed, durationMs));
      if (elapsed < durationMs) raf = requestAnimationFrame(step);
      else setShown(value);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [inView, reduced, value, durationMs]);

  return (
    <span ref={rootRef} className={`st-count${className ? ` ${className}` : ""}`}>
      <span aria-hidden="true">{format(shown)}</span>
      <span className="sr-only">{format(value)}</span>
    </span>
  );
}
