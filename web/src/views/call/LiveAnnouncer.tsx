// One visually hidden polite live region. announce() clears the node, then sets the text on the
// next frame, so the same message can be re-announced. No React state: no re-render per message.
import { memo, useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";

export function useAnnouncer(): { ref: RefObject<HTMLSpanElement | null>; announce: (msg: string) => void } {
  const ref = useRef<HTMLSpanElement | null>(null);
  const raf = useRef(0);
  const announce = useCallback((msg: string) => {
    const el = ref.current;
    if (!el) return;
    el.textContent = "";
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(() => {
      if (ref.current) ref.current.textContent = msg;
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);
  return { ref, announce };
}

export const LiveAnnouncer = memo(function LiveAnnouncer({ nodeRef }: { nodeRef: RefObject<HTMLSpanElement | null> }) {
  return <span ref={nodeRef} className="sr-only" role="status" aria-live="polite" />;
});
