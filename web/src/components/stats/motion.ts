// Motion helpers for the animated stats. Reduced motion is read live; nothing here touches the DOM at import time.
import { useEffect, useState } from "react";
import type { RefObject } from "react";

/** The in-app "Reduce animation" switch or the system setting (shell/motion.ts). */
export { useReducedMotionPref as useReducedMotion } from "../../shell/motion.ts";

/** True once the element has been at least `threshold` visible; stays true. Without IntersectionObserver it is true at once. */
export function useInViewOnce(ref: RefObject<Element | null>, threshold = 0.5): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen) return;
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setSeen(true); return; }
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); }
    }, { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [ref, threshold, seen]);
  return seen;
}
