// Auto-follow and "Jump to current" (review-player.md §7.1–7.2). Follow scrolls only while playing (or when the
// transcript-mode cursor moves), only when the target row is outside the comfort band, and never moves focus.
import { useCallback, useEffect, useRef, useState } from "react";
import { isProgrammaticScroll, miniPlayerBottom, scrollToReading } from "../bits.tsx";
import { usePlayback, usePlaybackNow } from "../player/playback.tsx";
import { followTarget } from "./model.ts";
import type { ReviewTab, RowsModel } from "./model.ts";

const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
const OWN_KEYS = "input, select, textarea, button, [role=slider], [role=toolbar], [role=tablist], [contenteditable]";

type Where = "up" | "down" | null;
function whereOf(el: HTMLElement): Where {
  const r = el.getBoundingClientRect();
  const top = miniPlayerBottom() + 8;
  const bottom = window.innerHeight - 8;
  if (r.top < top) return "up";
  if (r.top > bottom - Math.min(r.height, 40)) return "down";
  return null;
}

/** `visible`: the transcript's page tab (Recording) is selected; a hidden transcript never scrolls the page. */
export function useFollow(rows: RowsModel, tab: ReviewTab, visible = true) {
  const p = usePlayback();
  const { playing, currentIdx } = usePlaybackNow();
  const [dir, setDir] = useState<Where>(null);
  const active = visible && tab !== "summary" && (p.mode === "linked" || p.mode === "transcript");

  const live = useRef({ rows, p, active });
  live.current = { rows, p, active };

  const targetIdx = useCallback(() => {
    const { rows: r, p: q } = live.current;
    return followTarget(r, q.timeline.starts, q.position.get());
  }, []);
  const targetEl = useCallback(() => {
    const idx = targetIdx();
    return idx === null ? null : document.getElementById(`fb-turn-${idx}`);
  }, [targetIdx]);

  // Follow on turn change.
  const lastIdx = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    // The first row the provider settles on (page load, or a mode change) is not a move: never scroll for it.
    const first = lastIdx.current === undefined || lastIdx.current === null;
    const changed = lastIdx.current !== currentIdx;
    lastIdx.current = currentIdx;
    if (first || !changed || !active) return;
    const el = targetEl();
    if (!el) return;
    if (!p.follow) { setDir(whereOf(el)); return; }
    if (p.mode === "linked" && !playing) return;
    if (whereOf(el) !== null) scrollToReading(el);
    setDir(null);
  }, [currentIdx, playing, active, p.follow, p.mode, targetEl]);

  // User scrolls turn follow off; it resumes by itself once the target is back in the band.
  useEffect(() => {
    let settle = 0;
    const onUser = () => {
      if (!live.current.active) return;
      live.current.p.setFollow(false);
      window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        const el = targetEl();
        const w = el ? whereOf(el) : null;
        if (el && w === null) { live.current.p.setFollow(true); setDir(null); } else setDir(w);
      }, 150);
    };
    const onScroll = () => { if (!isProgrammaticScroll()) onUser(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !SCROLL_KEYS.has(e.key)) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.(OWN_KEYS)) return;
      onUser();
    };
    window.addEventListener("wheel", onUser, { passive: true });
    window.addEventListener("touchmove", onUser, { passive: true });
    window.addEventListener("keydown", onKey, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.clearTimeout(settle);
      window.removeEventListener("wheel", onUser);
      window.removeEventListener("touchmove", onUser);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll);
    };
  }, [targetEl]);

  useEffect(() => { if (p.follow || !active) setDir(null); }, [p.follow, active]);

  /** "Jump to current": returns the turn it went to (for the announcement), or null. */
  const jump = useCallback((byKeyboard: boolean): number | null => {
    const idx = targetIdx();
    const el = idx === null ? null : document.getElementById(`fb-turn-${idx}`);
    live.current.p.setFollow(true);
    setDir(null);
    if (!el) return null;
    scrollToReading(el);
    if (byKeyboard) el.focus({ preventScroll: true });
    return idx;
  }, [targetIdx]);

  return { showJump: active && !p.follow && dir !== null, dir, jump };
}
