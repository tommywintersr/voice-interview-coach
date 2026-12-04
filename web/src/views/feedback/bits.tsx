// Small shared pieces for the notes page: jump context, media query hook, TimeRef, CopyButton, QuoteBlock.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowUpLeft, Check, Clock, Copy } from "lucide-react";
import type { Turn } from "../../../../server/types.ts";
import { findQuoteRange, fmtClock, spokenClock } from "./derive.ts";
import { prefersReducedMotion as reducedMotion } from "../../shell/motion.ts";
import type { ReviewTab } from "./review/model.ts";

// ---------- media queries ----------

export function useMediaQuery(query: string): boolean {
  const get = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [match, setMatch] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

export function prefersReducedMotion(): boolean {
  return reducedMotion();
}

/** Keep the previous reference while the JSON is unchanged, so the 2 s poll does not re-render every row. */
export function useStable<T>(value: T): T {
  const ref = useRef<{ json: string; value: T } | null>(null);
  const json = JSON.stringify(value) ?? "";
  if (!ref.current || ref.current.json !== json) ref.current = { json, value };
  return ref.current.value;
}

// ---------- page scrolling (shared by jumps and auto-follow, review-player.md §6.4, §7.1) ----------

let programmaticUntil = 0;
/** Scrolls we start ourselves must not read as user scrolls (follow would turn off). */
export function markProgrammaticScroll(ms = 800): void { programmaticUntil = performance.now() + ms; }
export function isProgrammaticScroll(): boolean { return performance.now() < programmaticUntil; }

/** Bottom edge of the mini player when it is shown, else 0. */
export function miniPlayerBottom(): number {
  const el = document.querySelector<HTMLElement>(".rp-mini[data-shown=\"true\"]");
  return el ? Math.max(0, el.getBoundingClientRect().bottom) : 0;
}

/** Scroll the page so the element's top sits at 30% of the viewport (below the mini player). */
export function scrollToReading(el: HTMLElement): void {
  const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
  const r = el.getBoundingClientRect();
  const offset = Math.max(miniPlayerBottom() + 16, window.innerHeight * 0.3);
  markProgrammaticScroll();
  window.scrollTo({ top: Math.max(0, window.scrollY + r.top - offset), behavior });
}

// ---------- page context: jump + live region ----------

export interface Highlight { idx: number; range: [number, number] | null; n: number }

export interface PageCtx {
  offsets: Map<number, number | null>;
  turnsByIdx: Map<number, Turn>;
  highlighted: Highlight | null;
  jumpToTurn: (idx: number, opts: { fromEl?: HTMLElement | null; quote?: string | null }) => void;
  clear: () => void;
  announce: (msg: string) => void;
}

const Ctx = createContext<PageCtx | null>(null);
export const PageProvider = Ctx.Provider;
export function usePage(): PageCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("usePage outside the notes page");
  return c;
}

const afterLayout = (fn: () => void) => requestAnimationFrame(() => requestAnimationFrame(fn));

/** Jump state for the page (§6.4, Gate 13). Switches to All when the target is hidden by the filter and remembers the tab it came from.
 *  The transcript lives on the page's Recording tab (ui-overhaul.md §7.3): a jump selects that tab, and "Back to note" returns
 *  to the page tab the jump started on. */
export function useJumpController(opts: {
  turns: Turn[] | null;
  tab: ReviewTab;
  setTab: (t: ReviewTab) => void;
  pageTab: string;
  setPageTab: (t: string) => void;
  transcriptTab: string;
  rowVisible: (idx: number) => boolean;
  noteVisible: (id: string) => boolean;
  announce: (msg: string) => void;
}) {
  const [highlighted, setHighlighted] = useState<Highlight | null>(null);
  const [cardHl, setCardHl] = useState<{ id: string; n: number } | null>(null);
  const [backVisible, setBackVisible] = useState(false);
  const fromRef = useRef<{ el: HTMLElement | null; tab: ReviewTab; page: string } | null>(null);
  const counter = useRef(0);
  const o = useRef(opts);
  o.current = opts;

  const showAll = useCallback(() => {
    o.current.setTab("all");
    o.current.announce("Showing all");
  }, []);

  const jumpToTurn = useCallback((idx: number, j: { fromEl?: HTMLElement | null; quote?: string | null; focus?: boolean }) => {
    const turn = o.current.turns?.find((t) => t.idx === idx);
    const fromEl = j.fromEl ?? null;
    fromRef.current = { el: fromEl, tab: o.current.tab, page: o.current.pageTab };
    counter.current += 1;
    setHighlighted({ idx, range: turn ? findQuoteRange(turn.text, j.quote) : null, n: counter.current });
    if (o.current.pageTab !== o.current.transcriptTab) o.current.setPageTab(o.current.transcriptTab);
    if (!o.current.rowVisible(idx)) showAll();
    afterLayout(() => {
      const el = document.getElementById(`fb-turn-${idx}`);
      if (!el) return;
      scrollToReading(el);
      if (j.focus !== false) el.focus({ preventScroll: true });
    });
    setBackVisible(!!fromEl && !fromEl.closest(".fb-tx"));
  }, [showAll]);

  /** A timeline marker: scroll to and flash the card (focus stays on the marker). */
  const jumpToNote = useCallback((id: string) => {
    counter.current += 1;
    setCardHl({ id, n: counter.current });
    if (!o.current.noteVisible(id)) showAll();
    afterLayout(() => {
      const el = document.getElementById(`rp-note-${id}`);
      if (el) scrollToReading(el);
    });
    setBackVisible(false);
  }, [showAll]);

  const clear = useCallback(() => { setHighlighted(null); setCardHl(null); }, []);

  const returnFocus = useCallback(() => {
    const from = fromRef.current;
    setBackVisible(false);
    if (!from) return;
    const go = () => {
      if (!from.el || !from.el.isConnected) return;
      const behavior: ScrollBehavior = prefersReducedMotion() ? "auto" : "smooth";
      markProgrammaticScroll();
      from.el.scrollIntoView({ block: "center", behavior });
      from.el.focus({ preventScroll: true });
    };
    let moved = false;
    if (from.page !== o.current.pageTab) { o.current.setPageTab(from.page); moved = true; }
    if (from.tab !== o.current.tab) { o.current.setTab(from.tab); moved = true; }
    if (moved) afterLayout(go); else go();
  }, []);

  /** Esc: clear the highlight; if focus is in the transcript, go back to where the jump started. */
  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== "Escape") return;
    const inTranscript = !!(document.activeElement as HTMLElement | null)?.closest(".fb-tx");
    if (!highlighted && !cardHl && !inTranscript) return;
    setHighlighted(null);
    setCardHl(null);
    if (inTranscript) {
      e.preventDefault();
      returnFocus();
    } else {
      setBackVisible(false);
    }
  }, [highlighted, cardHl, returnFocus]);

  return { highlighted, cardHl, jumpToTurn, jumpToNote, clear, onKeyDown, backVisible, returnFocus };
}

// ---------- TimeRef ----------

export function TimeRef({ turnIdx, quote, label, className, children, srExtra }: {
  turnIdx: number;
  quote?: string | null;
  label?: string;          // who is speaking, for the accessible name ("your answer")
  className?: string;
  children?: ReactNode;    // extra content inside the button (the delivery bar row)
  srExtra?: string;        // appended to the accessible name
}) {
  const { offsets, turnsByIdx, jumpToTurn } = usePage();
  const turn = turnsByIdx.get(turnIdx);
  if (!turn) {
    return children
      ? <span className={`fb-time fb-time--plain${className ? ` ${className}` : ""}`}><span className="fb-time-text">turn {turnIdx}</span>{children}</span>
      : <span className="fb-time fb-time--plain">turn {turnIdx}</span>;
  }
  const off = offsets.get(turnIdx) ?? null;
  const who = label ?? (turn.role === "user" ? "your answer" : "the interviewer");
  const text = off === null ? `#${turnIdx}` : fmtClock(off);
  const spoken = off === null ? `turn ${turnIdx}` : `${spokenClock(off)}`;
  return (
    <button
      type="button"
      className={`fb-time${className ? ` ${className}` : ""}`}
      aria-label={`Show in transcript: ${who} at ${spoken}${srExtra ? `, ${srExtra}` : ""}`}
      title="Show in transcript"
      onClick={(e) => jumpToTurn(turnIdx, { fromEl: e.currentTarget, quote })}
    >
      <Clock size={13} aria-hidden="true" className="fb-time-icon" />
      <span className="fb-time-text">{text}</span>
      {children}
    </button>
  );
}

// ---------- CopyButton ----------

export function CopyButton({ text, label, done = "Copied", selectEl, compact = true }: {
  text: string;
  label: string;                         // accessible name, e.g. "Copy quote"
  done?: string;                         // live-region message, e.g. "Quote copied"
  selectEl?: () => HTMLElement | null;   // selected on clipboard failure so Cmd+C works
  compact?: boolean;                     // icon only (true) or icon + label
}) {
  const { announce } = usePage();
  const [ok, setOk] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const onClick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setOk(true);
      announce(done);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setOk(false), 1500);
    } catch {
      const el = selectEl?.();
      if (el) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
      announce("Press Cmd+C to copy");
    }
  };
  const Icon = ok ? Check : Copy;
  return (
    <button type="button" className={`fb-copy${compact ? "" : " fb-copy--label"}${ok ? " is-done" : ""}`} aria-label={compact ? label : undefined} title={label} onClick={onClick}>
      <Icon size={14} aria-hidden="true" />
      {!compact && <span>{ok ? "Copied" : label}</span>}
    </button>
  );
}

// ---------- QuoteBlock ----------

export function QuoteBlock({ quote, turnIdx }: { quote: string; turnIdx: number }) {
  const { offsets, turnsByIdx } = usePage();
  const ref = useRef<HTMLQuoteElement>(null);
  const off = offsets.get(turnIdx);
  const who = turnsByIdx.get(turnIdx)?.role === "assistant" ? "Interviewer" : "You";
  const when = off === null || off === undefined ? `turn ${turnIdx}` : fmtClock(off);
  return (
    <figure className="fb-quote">
      <blockquote ref={ref} className="fb-quote-text">“{quote}”</blockquote>
      <figcaption className="fb-quote-actions">
        <TimeRef turnIdx={turnIdx} quote={quote} />
        <CopyButton text={`“${quote}” (${who}, ${when})`} label="Copy quote" done="Quote copied" selectEl={() => ref.current} />
      </figcaption>
    </figure>
  );
}

// ---------- EmptyState ----------

export function EmptyState({ children, tone = "muted", icon }: { children: ReactNode; tone?: "muted" | "success"; icon?: ReactNode }) {
  return <p className={`fb-empty fb-empty--${tone}`}>{icon}{children}</p>;
}

// ---------- BackToNote ----------

/** A zero-height sticky anchor at the end of the page (not position: fixed: `.shell-main` and the kit Page are size
 *  containers, which makes them the containing block for fixed descendants). It pins the button 16px above the bottom
 *  of the viewport while the page is in view. */
export function BackToNote({ visible, onClick }: { visible: boolean; onClick: () => void }) {
  if (!visible) return null;
  return (
    <div className="fb-back-anchor">
      <button type="button" className="fb-back" onClick={onClick}>
        <ArrowUpLeft size={16} aria-hidden="true" /> Back to note
      </button>
    </div>
  );
}
