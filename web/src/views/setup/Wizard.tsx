// Step machine for /new (ui-shell-wizard.md §4.2, §6, Gate 13 and 15; ui-overhaul.md §7.6, P6). State is exactly
// { open, furthest }; "needs attention" is derived (only step 1 can be invalid). Only the open step renders in the
// main column; the summary rail (StepRail) sits on the right when the main column is >= 960 px, and below that it
// is a closed "Your choices" section directly above the footer. One <form>: Enter in a single-line field and
// Ctrl/Cmd+Enter anywhere mean Continue, or submit on Review. Every step change focuses the step heading.
// R4: the only filled button is "Plan my interview" (or "Fix step 1 first") on Review; Continue is outlined, Back quiet.
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import Collapsible from "../../components/Collapsible.tsx";
import InfoTip from "../../components/InfoTip.tsx";
import Page from "../../components/Page.tsx";
import PageHeader from "../../components/PageHeader.tsx";
import StepRail from "./StepRail.tsx";
import type { RailStep } from "./StepRail.tsx";
import StepSection, { stepHeadId, stepPanelId } from "./StepSection.tsx";
import ContextStep from "./steps/ContextStep.tsx";
import FormatStep from "./steps/FormatStep.tsx";
import InterviewerStep from "./steps/InterviewerStep.tsx";
import ReviewStep from "./steps/ReviewStep.tsx";
import SourceStep from "./steps/SourceStep.tsx";
import { contextSummary, formatSummary, interviewerSummary, sourceSummary } from "./summaries.ts";
import type { ContextExtras } from "./summaries.ts";
import type { SetupForm } from "./useSetupForm.ts";

type StepIdx = 0 | 1 | 2 | 3 | 4;
const STEPS: RailStep[] = [
  { id: "source", title: "What you're practising for" },
  { id: "format", title: "Round & format" },
  { id: "interviewer", title: "Interviewer" },
  { id: "context", title: "Context for the interviewer", optional: true },
  { id: "review", title: "Review & plan" },
];
const TOTAL = STEPS.length;
const REVIEW: StepIdx = 4;
const SOURCE_ERR_ID = "wz-source-err";

/** Each step's explanation (R7: in an InfoTip by the heading; consent lines stay visible under their fields). */
const STEP_INFO: Partial<Record<StepIdx, { label: string; text: string }>> = {
  0: {
    label: "How the sources combine",
    text: "Use any of these. They combine, for example a job listing plus a topic to focus on. Only this step needs an answer; the rest start with sensible defaults.",
  },
  3: { label: "Who reads this", text: "Optional. The planner (Claude) reads these on this computer to write better questions." },
};

const FIELD_SELECTOR = [
  'input:not([type="hidden"]):not(:disabled)', "select:not(:disabled)", "textarea:not(:disabled)",
  "button:not(:disabled)", "a[href]", '[tabindex]:not([tabindex="-1"])',
].join(", ");

function focusById(id: string) {
  document.getElementById(id)?.focus();
}

/** The step's first field: a [data-wz-first] field if one is showing, else the first focusable one. A radio
 *  resolves to the checked radio of its group, as Tab would. Used when step 1 needs attention. */
function focusFirstField(i: number) {
  const panel = document.getElementById(stepPanelId(i));
  if (!panel) return;
  const showing = (el: Element) => !el.closest("[hidden]");
  let el: HTMLElement | undefined =
    Array.from(panel.querySelectorAll<HTMLElement>("[data-wz-first]")).find(showing)
    ?? Array.from(panel.querySelectorAll<HTMLElement>(FIELD_SELECTOR)).find(showing);
  if (el instanceof HTMLInputElement && el.type === "radio" && el.name) {
    const checked = panel.querySelector<HTMLInputElement>(`input[type="radio"][name="${CSS.escape(el.name)}"]:checked`);
    if (checked) el = checked;
  }
  el?.focus();
}

export default function Wizard({ f, initialStep = 0 }: { f: SetupForm; initialStep?: 0 | 4 }) {
  const [open, setOpen] = useState<StepIdx>(initialStep);
  const [furthest, setFurthest] = useState<StepIdx>(initialStep);
  const [showSourceErr, setShowSourceErr] = useState(false);
  const [choicesOpen, setChoicesOpen] = useState(false);
  const [announce, setAnnounce] = useState("");
  const pendingFocus = useRef<(() => void) | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  const announceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touched = useRef(false);

  // Run a queued focus move after the step change has rendered.
  useEffect(() => {
    const fn = pendingFocus.current;
    pendingFocus.current = null;
    fn?.();
  }, [focusTick]);
  const queueFocus = (fn: () => void) => { pendingFocus.current = fn; setFocusTick((t) => t + 1); };

  useEffect(() => () => { if (announceTimer.current) clearTimeout(announceTimer.current); }, []);
  const say = (msg: string) => {
    // Clear first so the same sentence is spoken again.
    setAnnounce("");
    if (announceTimer.current) clearTimeout(announceTimer.current);
    announceTimer.current = setTimeout(() => setAnnounce(msg), 60);
  };

  useEffect(() => { if (f.canSubmit) setShowSourceErr(false); }, [f.canSubmit]);

  // A failed submit moves focus to the Review alert.
  useEffect(() => {
    if (f.err && open === REVIEW) focusById("wz-submit-err");
  }, [f.err, open]);

  const needsAttention = furthest >= 1 && !f.canSubmit;

  const goTo = (to: StepIdx) => {
    setOpen(to);
    setFurthest((cur) => (to > cur ? to : cur));
    setChoicesOpen(false);
    queueFocus(() => focusById(stepHeadId(to)));
  };

  const continueStep = () => {
    if (open === 0 && !f.canSubmit) {
      setShowSourceErr(true);
      say("Step 1 needs attention");
      queueFocus(() => focusFirstField(0));
      return;
    }
    if (open < REVIEW) goTo((open + 1) as StepIdx);
  };
  const back = () => { if (open > 0) goTo((open - 1) as StepIdx); };
  const skipToReview = () => { setFurthest(REVIEW); goTo(REVIEW); };
  const edit = (i: number) => goTo(i as StepIdx);
  const fixSource = () => {
    setShowSourceErr(true);
    goTo(0);
  };
  const submitPlan = () => {
    if (!f.canSubmit) { fixSource(); return; }
    void f.submit();
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (open === REVIEW) submitPlan(); else continueStep();
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (open === REVIEW) submitPlan(); else continueStep();
    }
  };

  const v = f.values;
  const extras: ContextExtras = {
    followed: f.followed,
    resume: f.resumes.find((r) => r.id === f.resumeId) ?? null,
    prepDoc: f.orderedDocs.find((d) => d.id === f.prepId) ?? null,
  };
  const summaries: Array<string | undefined> = [
    sourceSummary(v, f.followed),
    formatSummary(v),
    interviewerSummary(v),
    contextSummary(v, extras),
    undefined,
  ];
  const attention = needsAttention && open !== 0 ? 0 : null;
  const rail = (
    <StepRail steps={STEPS} open={open} furthest={furthest} summaries={summaries} attention={attention} onEdit={edit} />
  );

  const body = (i: StepIdx) => {
    switch (i) {
      case 0: return <SourceStep f={f} showErr={showSourceErr} errId={SOURCE_ERR_ID} />;
      case 1: return <FormatStep f={f} />;
      case 2: return <InterviewerStep f={f} />;
      case 3: return <ContextStep f={f} />;
      case 4: return <ReviewStep f={f} extras={extras} onEdit={edit} />;
    }
  };
  const info = STEP_INFO[open];

  return (
    <Page width="wide" className="wz-page">
      <form className="wz" onSubmit={onSubmit} onKeyDown={onKeyDown} onChange={() => { touched.current = true; }} noValidate>
        <PageHeader title="New interview" />
        <div className="sr-only" role="status" aria-live="polite">{announce}</div>
        <div className="wz-grid">
          <div className="wz-main">
            <StepSection
              key={open} index={open} total={TOTAL} title={STEPS[open].title} optional={STEPS[open].optional}
              info={info ? <InfoTip label={info.label}>{info.text}</InfoTip> : undefined}
            >
              {body(open)}
            </StepSection>

            {/* Phone and narrow main column: the summary sits directly above the footer (§14). On Review the full
                summary is the step itself, so the section is not repeated there. */}
            {open !== REVIEW && (
              <div className="wz-choices">
                <Collapsible
                  id="wz-choices" title={`Your choices (${open + 1} of ${TOTAL})`} headingLevel={2}
                  open={choicesOpen} onOpenChange={setChoicesOpen}
                >
                  {rail}
                </Collapsible>
              </div>
            )}

            <div className="wz-footer-wrap">
              <div className="wz-footer">
                {open > 0 && (
                  <button type="button" className="btn btn-quiet wz-back" onClick={back}>
                    <ArrowLeft size={16} aria-hidden="true" />Back
                  </button>
                )}
                {open < REVIEW && f.canSubmit && (
                  <button type="button" className="btn btn-quiet wz-skip" onClick={skipToReview}>Skip to review</button>
                )}
                {open < REVIEW ? (
                  <button type="submit" className="btn wz-continue">
                    Continue<ArrowRight size={16} aria-hidden="true" />
                  </button>
                ) : f.canSubmit ? (
                  <button type="submit" className="btn btn-primary btn-lg wz-continue" disabled={f.busy}>
                    {f.busy ? "Setting up…" : "Plan my interview"}
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary btn-lg wz-continue" onClick={fixSource}>Fix step 1 first</button>
                )}
              </div>
              {open === REVIEW && (
                <p className="wz-plan-caption">Planning takes under a minute (up to two for a follow-up round). You can leave the page.</p>
              )}
            </div>
          </div>

          <aside className="wz-rail" aria-labelledby="wz-rail-h">
            <h2 id="wz-rail-h" className="wz-rail-h">Your choices</h2>
            {rail}
          </aside>
        </div>
      </form>
    </Page>
  );
}
