// Notes page for a finished session (docs/plans/review-player.md; ui-overhaul.md §7.3). An object page: header with key
// facts and outlined actions, four URL-addressable tabs (Summary · Answers · Delivery · Recording), the Details
// rail for status and housekeeping, the answer Sheet, and one NextStepCard. Orchestrates derived data, the review
// filter, the jump/highlight context, actions and the polite live region; the pieces live in ./feedback/.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CloudOff, Copy, Download, FileAudio, FileText, Play, Printer, RotateCw, Trash2 } from "lucide-react";
import type { AskedQuestion, DeliveryMetrics, Feedback as FeedbackT, ProgressDelivery, QuestionRef, Session, SessionDetail, Turn } from "../../../server/types.ts";
import { api, ApiRequestError } from "../api.ts";
import Callout from "../components/Callout.tsx";
import DetailsRail, { DetailsToggle } from "../components/DetailsRail.tsx";
import type { DetailsFact } from "../components/DetailsRail.tsx";
import Menu from "../components/Menu.tsx";
import type { MenuItem } from "../components/Menu.tsx";
import NextStepCard from "../components/NextStepCard.tsx";
import Page from "../components/Page.tsx";
import PageHeader from "../components/PageHeader.tsx";
import PhonicCleanupLine from "../components/PhonicCleanupLine.tsx";
import Pill, { StatusPill } from "../components/Pill.tsx";
import { outcomeStatus } from "../components/status.ts";
import StatTile from "../components/stats/StatTile.tsx";
import { AnswerBars } from "./feedback/tileCharts.tsx";
import Tabs, { TabPanel } from "../components/Tabs.tsx";
import { useToast } from "../components/Toast.tsx";
import { hashQuery, hrefs, useHashParam } from "../shell/routes.ts";
import { errMsg, go, MODE_LABEL, OUTCOME_LABEL, ROUND_LABEL } from "../util.ts";
import { AnswerSheet, AnswersList } from "./feedback/AnswersTab.tsx";
import { RecordingFact } from "./feedback/AudioPlayer.tsx";
import { BackToNote, PageProvider, TimeRef, useJumpController, useStable } from "./feedback/bits.tsx";
import type { PageCtx } from "./feedback/bits.tsx";
import Delivery from "./feedback/Delivery.tsx";
import { fmtClock, fmtLen, lastSessionDelivery, monthDay, plural, quickStats, ROUND_LABELS, sectionCounts, titleWithoutRound, turnOffsets } from "./feedback/derive.ts";
import { FILLERS_NOT_COUNTED, nextRoundHref, REAL_PILL_LABEL, realDateLong, realRoundLabel, realSourceLabel, transcriptionLine } from "./feedback/real.ts";
import MiniPlayer from "./feedback/player/MiniPlayer.tsx";
import { PlaybackProvider, usePlayback } from "./feedback/player/playback.tsx";
import ReviewPlayer from "./feedback/player/ReviewPlayer.tsx";
import RedoButton from "./feedback/retake/RedoButton.tsx";
import RetakeSection, { useDrillOverview } from "./feedback/retake/RetakeSection.tsx";
import { groupAnswers, NOTES_TAB_LABEL, notesTabKeys, weakestRetake } from "./feedback/review/answers.ts";
import type { AnswerGroup, NotesTab } from "./feedback/review/answers.ts";
import { collectNotes, visibleRows } from "./feedback/review/model.ts";
import type { MarkerStack, ReviewTab, TickStack } from "./feedback/review/model.ts";
import ReviewTabs from "./feedback/review/ReviewTabs.tsx";
import type { TabSpec } from "./feedback/review/ReviewTabs.tsx";
import ReviewTranscript from "./feedback/review/ReviewTranscript.tsx";
import "./feedback/review/review.css";
import { accuracyChecked, useDrills } from "./feedback/sections.tsx";
import SummaryCard, { oneDecimal, RerunBanner, RerunErrorBanner } from "./feedback/SummaryCard.tsx";
import SummaryTab, { FULL_ASSESSMENT_ID } from "./feedback/SummaryTab.tsx";
import { saveText, transcriptText } from "./feedback/exportText.ts";
import SegmentedControl from "../components/SegmentedControl.tsx";
import { readPref, writePref } from "../shell/persist.ts";

type TextSize = "s" | "m" | "l";
const TX_SIZE_KEY = "review.textSize";
import "./feedback.css";

export interface FeedbackProps {
  detail: SessionDetail;
  onChanged: () => void;
  rerun?: { since: string };   // status is "analyzing" and notes already exist
  rerunError?: string;         // status is "error" at stage "feedback" and notes already exist
}

/** Values stabilised once in the wrapper (Gate 8): the 2 s poll hands down a new `detail` every time. */
interface Stable {
  session: Session;
  transcript: Turn[] | null;
  delivery: DeliveryMetrics | null;
  feedback: FeedbackT | null;
  asked: AskedQuestion[] | null;
  questions: QuestionRef[] | null;
  showConsistency: boolean;
  accuracyOn: boolean;
}

const TAB_ANNOUNCE: Record<Exclude<ReviewTab, "all" | "summary">, string> = {
  good: "went-well", gap: "gap", improve: "improve", accuracy: "accuracy",
};
const RAIL_KEY = "app.rail.notes";
const ID_BASE = "fb";

const fullDate = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const shortStamp = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function FeedbackInner({ detail, onChanged, rerun, rerunError, st }: FeedbackProps & { st: Stable }) {
  const playback = usePlayback();
  const toast = useToast();
  const s = detail.session;
  const fb = st.feedback;
  const transcript = st.transcript;
  const delivery = st.delivery;
  const { showConsistency, accuracyOn } = st;
  const md = detail.feedback_markdown;
  const meta = detail.feedback_meta;

  // ---------- derived ----------
  const offsets = useMemo(() => turnOffsets(transcript), [transcript]);
  const turnsByIdx = useMemo(() => new Map((transcript ?? []).map((t) => [t.idx, t])), [transcript]);
  const answers = useMemo(() => new Map((delivery?.answers ?? []).map((a) => [a.turn_idx, a])), [delivery]);
  const stats = useMemo(() => quickStats({ ...detail, transcript, delivery }, offsets), [detail, transcript, delivery, offsets]);
  const counts = fb ? sectionCounts(fb) : null;
  const chain = detail.chain;
  const parent = useStable(chain?.parent ?? null);
  const drills = useDrills(s.id, fb?.next_practice.drills ?? []);
  const notes = useMemo(() => collectNotes(fb, { accuracyOn, showConsistency }), [fb, accuracyOn, showConsistency]);
  const groups = useMemo(() => groupAnswers({ turns: transcript, asked: st.asked, notes, fb, delivery, questions: st.questions }),
    [transcript, st.asked, notes, fb, delivery, st.questions]);
  const overview = useDrillOverview(s.id, !!fb?.enough_signal);
  const interviewer = s.plan_summary?.interviewer.name || "Interviewer";
  const interviewerTitle = s.plan_summary?.interviewer.title ?? "";
  const real = s.real ?? null;   // a real interview from an uploaded recording (G21, G24): no outcome, no Phonic
  const outcome = real ? null : fb?.overall.outcome ?? s.outcome;
  const when = s.started_at ?? s.created_at;

  // ---------- page tabs (R10: in the hash; object pages open on Summary unless the URL names a tab, R14) ----------
  const hasTranscript = (transcript?.length ?? 0) > 0;
  const tabKeys = notesTabKeys({ answers: groups.length, delivery: !!delivery, transcript: hasTranscript });
  const [pageTab, setPageTabState] = useHashParam<NotesTab>("tab", tabKeys, "summary");
  const setPageTab = useCallback((t: string) => setPageTabState(t as NotesTab), [setPageTabState]);
  const onRecording = pageTab === "recording";
  // Transcript text size (research TODO: display prefs), remembered on this computer for every session.
  const [txSize, setTxSizeState] = useState<TextSize>(() => { const v = readPref<string>(TX_SIZE_KEY, "m"); return v === "s" || v === "l" ? v : "m"; });
  const setTxSize = (v: TextSize) => { setTxSizeState(v); writePref(TX_SIZE_KEY, v === "m" ? null : v); };

  // ---------- answer Sheet (?answer=<n>; opening pushes a history entry, Back closes it, R8) ----------
  const answerKeys = useMemo(() => ["", ...groups.map((g) => String(g.n))], [groups]);
  const [answerParam, setAnswerParam] = useHashParam<string>("answer", answerKeys, "");
  const openGroup = groups.find((g) => String(g.n) === answerParam) ?? null;
  const pushed = useRef(false);
  useEffect(() => { if (!answerParam) pushed.current = false; }, [answerParam]);
  const openAnswer = useCallback((n: number) => {
    const q = hashQuery();
    q.set("answer", String(n));
    pushed.current = true;
    window.location.hash = hrefs.session(s.id, q);
  }, [s.id]);
  /** "back" undoes the pushed entry (the close button, Escape, the scrim); "replace" drops the param in place (a jump out). */
  const closeAnswer = useCallback((how: "back" | "replace") => {
    if (how === "back" && pushed.current) { pushed.current = false; window.history.back(); return; }
    pushed.current = false;
    setAnswerParam("");
  }, [setAnswerParam]);
  const closeAnswerRef = useRef(closeAnswer);
  closeAnswerRef.current = closeAnswer;

  // ---------- "last session" comparisons (R13): the previous counted session from the Progress payload ----------
  const [prev, setPrev] = useState<ProgressDelivery | null>(null);
  const hasDelivery = !!delivery;
  const isReal = real !== null;
  useEffect(() => {
    if (!hasDelivery) return;
    let alive = true;
    // G24: a real session compares with the previous real session only (the real view never mixes in practice).
    (isReal ? api.progress("real") : api.progress())
      .then((p) => { if (alive) setPrev(lastSessionDelivery(p.sessions, s.id, s.created_at)); })
      .catch(() => { /* no comparison: the tiles stand alone */ });
    return () => { alive = false; };
  }, [hasDelivery, isReal, s.id, s.created_at]);

  // ---------- review filter (inside the Recording tab; never "summary" in the UI) ----------
  const [tab, setTabState] = useState<ReviewTab>("all");
  const rows = useMemo(() => visibleRows(transcript, notes, tab), [transcript, notes, tab]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const setTab = useCallback((t: ReviewTab) => { setTabState(t === "summary" ? "all" : t); playback.setFollow(true); }, [playback.setFollow]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- live region ----------
  const [liveMsg, setLiveMsg] = useState("");
  const announce = useCallback((m: string) => {
    setLiveMsg("");
    requestAnimationFrame(() => setLiveMsg(m));
  }, []);

  const wasRerun = useRef(false);
  useEffect(() => {
    const now = !!rerun;
    if (now && !wasRerun.current) announce("Writing fresh notes");
    if (!now && wasRerun.current && !rerunError) announce("Notes updated");
    wasRerun.current = now;
  }, [rerun, rerunError, announce]);

  // "Recording ready", once, when a fetched recording turns the page from transcript mode into a player.
  const prevMode = useRef(playback.mode);
  useEffect(() => {
    if (prevMode.current === "transcript" && playback.mode !== "transcript") announce("Recording ready");
    prevMode.current = playback.mode;
  }, [playback.mode, announce]);

  // C2: focus never lands under the mini player, the phone top bar or the "Jump to current" button.
  useEffect(() => {
    const root = document.documentElement;
    const prevPad = { top: root.style.scrollPaddingTop, bottom: root.style.scrollPaddingBottom };
    root.style.scrollPaddingTop = playback.mode === "transcript" ? "calc(var(--fb-sticky-top, 0px) + 16px)" : "calc(var(--fb-sticky-top, 0px) + 48px + 16px)";
    root.style.scrollPaddingBottom = "72px";
    return () => { root.style.scrollPaddingTop = prevPad.top; root.style.scrollPaddingBottom = prevPad.bottom; };
  }, [playback.mode]);

  const onSelectTab = useCallback((t: ReviewTab) => {
    setTab(t);
    if (t === "all" || t === "summary") announce(`Showing all ${plural(transcript?.length ?? 0, "turn")}`);
    else {
      const n = notes.filter((x) => x.type === t).length;
      announce(`Showing ${n} ${TAB_ANNOUNCE[t]} ${n === 1 ? "note" : "notes"}`);
    }
  }, [setTab, announce, transcript, notes]);

  // ---------- jump ----------
  const jump = useJumpController({
    turns: transcript, tab, setTab, pageTab, setPageTab, transcriptTab: "recording",
    rowVisible: (idx) => (rowsRef.current.turns.get(idx) ?? "hidden") !== "hidden",
    noteVisible: (id) => !!rowsRef.current.notes.get(id) || rowsRef.current.header.includes(id),
    announce,
  });
  const ctx: PageCtx = useMemo(() => ({
    offsets, turnsByIdx, highlighted: jump.highlighted,
    jumpToTurn: (idx, o) => {
      // From inside the answer Sheet: close it in place (no Back button: its opener is gone with the modal).
      let fromEl = o.fromEl ?? null;
      if (fromEl?.closest("dialog")) { closeAnswerRef.current("replace"); fromEl = null; }
      jump.jumpToTurn(idx, { ...o, fromEl });
      playback.seekToTurn(idx);
      playback.setFollow(true);
    },
    clear: jump.clear, announce,
  }), [offsets, turnsByIdx, jump.highlighted, jump.jumpToTurn, jump.clear, announce, playback.seekToTurn, playback.setFollow]); // eslint-disable-line react-hooks/exhaustive-deps

  const jumpedTo = useCallback((idx: number) => {
    const off = offsets.get(idx);
    const who = turnsByIdx.get(idx)?.role === "user" ? "your answer" : "the interviewer";
    announce(`Jumped to ${off === null || off === undefined ? `turn ${idx}` : fmtClock(off)}, ${who}`);
  }, [offsets, turnsByIdx, announce]);
  const onMarker = useCallback((m: MarkerStack) => {
    playback.seekToTurn(m.turnIdx);
    playback.setFollow(true);
    jump.jumpToNote(m.firstNoteId);
    jumpedTo(m.turnIdx);
  }, [playback.seekToTurn, playback.setFollow, jump.jumpToNote, jumpedTo]); // eslint-disable-line react-hooks/exhaustive-deps
  const onTick = useCallback((t: TickStack) => {
    playback.seekToTurn(t.turnIdx);
    playback.setFollow(true);
    jump.jumpToTurn(t.turnIdx, { fromEl: null, focus: false });
    jumpedTo(t.turnIdx);
  }, [playback.seekToTurn, playback.setFollow, jump.jumpToTurn, jumpedTo]); // eslint-disable-line react-hooks/exhaustive-deps

  /** "Play this answer" (answer Sheet): close the Sheet, select Recording, seek through the jump controller, play. */
  const onPlayAnswer = (g: AnswerGroup) => {
    const idx = g.answerTurns[0] ?? g.askTurn;
    closeAnswer("replace");
    ctx.jumpToTurn(idx, { fromEl: null });
    if (g.answerTurns.length > 0 && playback.isLinked(idx)) playback.playAnswer(idx);
  };

  // ---------- print: open every <details> while printing, then restore ----------
  useEffect(() => {
    let opened: HTMLDetailsElement[] = [];
    const before = () => {
      opened = Array.from(document.querySelectorAll<HTMLDetailsElement>("details.fb-details:not([open])"));
      opened.forEach((d) => { d.open = true; });
    };
    const after = () => { opened.forEach((d) => { d.open = false; }); opened = []; };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => { window.removeEventListener("beforeprint", before); window.removeEventListener("afterprint", after); };
  }, []);

  // ---------- actions (same API calls and confirms as before; "Working…" and notices are toasts, R6) ----------
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label); setErr(null);
    toast("Working…");
    try { await fn(); } catch (e) { setErr(errMsg(e)); } finally { setBusy(null); }
  };
  const rerunning = !!rerun;
  const blocked = !!busy || rerunning;
  const onRerun = () => {
    if (!window.confirm("Replace these notes with a fresh pass? It takes about a minute; the current notes stay until the new ones are ready.")) return;
    void run("rerun", async () => { await api.retryFeedback(s.id); onChanged(); });
  };
  const copyMd = async () => {
    if (!md) return;
    try { await navigator.clipboard.writeText(md); toast("Notes copied as Markdown"); }
    catch { toast("Copy failed: use Download instead"); }
  };
  const downloadMd = () => {
    if (!md) return;
    saveText(md, `interview-notes-${s.id}.md`, "text/markdown;charset=utf-8");
  };
  const downloadTranscript = () => {
    if (!transcript?.length) return;
    const date = real ? realDateLong(real.real_date) : s.started_at ? fullDate(s.started_at) : null;
    saveText(transcriptText(transcript, { title: s.title, date, interviewer }), `interview-transcript-${s.id}.txt`);
  };
  // The local file only (never Phonic's copy): a same-origin link with the download attribute.
  const downloadAudio = () => {
    const ext = playback.audio?.file === "audio.wav" ? "wav" : "m4a";
    const a = document.createElement("a");
    a.href = api.audioUrl(s.id);
    a.download = `interview-recording-${s.id}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  const onDeleteAudio = () => {
    if (!window.confirm(`Delete the recording of this ${real ? "interview" : "call"} from this computer? Notes and transcript stay.`)) return;
    void run("audio", async () => { await api.deleteAudio(s.id); onChanged(); });
  };
  const onDeletePhonic = () => {
    const msg = playback.saved
      ? "Delete the audio and transcript of this call from Phonic? The recording and notes on this computer stay."
      : "Delete the audio and transcript of this call from Phonic? Local notes stay.";
    if (!window.confirm(msg)) return;
    void run("phonic", async () => {
      try {
        await api.deletePhonicData(s.id);
      } catch (e) {
        if (!(e instanceof ApiRequestError) || e.code !== "audio_not_saved") throw e;
        if (!window.confirm("The recording isn't saved on this computer. Delete from Phonic anyway? The recording will be gone for good.")) return;
        await api.deletePhonicData(s.id, { withoutAudio: true });
      }
      toast("Deleted from Phonic.");
      onChanged();
    });
  };
  const onDeleteSession = () => {
    if (!window.confirm("Delete this session from this computer? This can't be undone.")) return;
    void run("delete", async () => {
      try {
        await api.deleteSession(s.id);
      } catch (e) {
        // pay-rehearsal.md: an auto-delete call that can't be matched on Phonic is never deleted there blind.
        if (!(e instanceof ApiRequestError) || e.code !== "phonic_not_matched") throw e;
        if (!window.confirm("This call couldn't be matched on Phonic, so it can't be deleted there safely. Delete the session here and keep the call on Phonic?")) return;
        await api.deleteSession(s.id, { keepOnPhonic: true });
      }
      go("/sessions");
    });
  };

  const menuItems: MenuItem[] = [
    { label: "Re-run notes", icon: RotateCw, onSelect: onRerun, disabled: blocked },
    { label: "Copy as Markdown", icon: Copy, onSelect: () => void copyMd(), disabled: !md },
    { label: "Download .md", icon: Download, onSelect: downloadMd, disabled: !md },
    ...(transcript?.length ? [{ label: "Download transcript (.txt)", icon: FileText, onSelect: downloadTranscript }] : []),
    ...(playback.saved && playback.audio ? [{ label: "Download recording", icon: FileAudio, onSelect: downloadAudio }] : []),
    { label: "Print", icon: Printer, onSelect: () => window.print() },
  ];
  if (playback.saved && playback.audio) menuItems.push({ label: "Delete recording", icon: Trash2, danger: true, onSelect: onDeleteAudio, disabled: blocked });
  if (s.conversation_id && !real) {
    menuItems.push({
      label: s.phonic_deleted ? "Deleted from Phonic" : "Delete from Phonic", icon: CloudOff, danger: true,
      onSelect: onDeletePhonic, disabled: blocked || s.phonic_deleted,
    });
  }
  menuItems.push({ label: "Delete session", icon: Trash2, danger: true, onSelect: onDeleteSession, disabled: blocked });

  const skipToTranscript = (e: React.MouseEvent) => {
    e.preventDefault();
    setPageTab("recording");
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById("fb-transcript")?.focus()));
  };

  const [fullOpen, setFullOpen] = useState(false);
  const onShowAssessment = useCallback(() => {
    setPageTab("summary");
    setFullOpen(true);
    announce("Showing the summary");
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const sec = document.getElementById(FULL_ASSESSMENT_ID);
      sec?.scrollIntoView({ block: "start" });
      sec?.querySelector<HTMLElement>(".cl-toggle")?.focus({ preventScroll: true });
    }));
  }, [setPageTab, announce]);

  // ---------- review filter tabs (the Recording tab's nested tablist; no "Summary" entry) ----------
  const tabs: TabSpec[] = useMemo(() => {
    const all: TabSpec = { key: "all", label: "All", count: transcript?.length ?? 0, sr: plural(transcript?.length ?? 0, "turn") };
    if (!fb || !counts) return [all];
    const accN = (accuracyOn ? fb.accuracy.length : 0) + (showConsistency && fb.consistency ? fb.consistency.length : 0);
    const accSkipped = !accuracyOn && !(showConsistency && fb.consistency);
    const danger = counts.contradicts > 0 || counts.contradicts_earlier > 0;
    return [
      all,
      { key: "good", label: "Went well", count: counts.wentWell, sr: plural(counts.wentWell, "note") },
      { key: "gap", label: "Gaps", count: fb.gaps.length, sr: plural(fb.gaps.length, "note") },
      { key: "improve", label: "Improve", count: counts.improvements, sr: plural(counts.improvements, "note") },
      {
        key: "accuracy", label: "Accuracy", count: accSkipped ? "skipped" : accN,
        sr: accSkipped ? "skipped" : `${plural(accN, "note")}${danger ? `, ${counts.contradicts + counts.contradicts_earlier} contradicts` : ""}`,
        tone: danger ? "danger" : "neutral",
      },
    ];
  }, [fb, counts?.wentWell, counts?.improvements, counts?.contradicts, counts?.contradicts_earlier, transcript, accuracyOn, showConsistency]); // eslint-disable-line react-hooks/exhaustive-deps

  const sentinelRef = useRef<HTMLSpanElement>(null);

  // ---------- next step (R11): re-take the weakest answer; no card when none can be re-taken ----------
  const weakest = weakestRetake(fb, overview.data);
  const nextStep = weakest && fb ? (
    <NextStepCard
      className="fb-next"
      title="Re-take your weakest answer"
      reason={fb.improvements[weakest.index].problem}
      action={weakest.state.kind === "continue"
        ? <button type="button" className="btn btn-primary" onClick={() => go(`/s/${(weakest.state as { id: string }).id}`)}>Continue re-take</button>
        : weakest.state.kind === "start"
          ? <RedoButton parentId={s.id} source={weakest.state.source} label="Re-take this answer" variant="primary" real={isReal} />
          : null}
    />
  ) : null;
  const retakes = fb?.enough_signal ? <RetakeSection parentId={s.id} overview={overview} real={isReal} /> : null;

  // ---------- header ----------
  const header = (
    <PageHeader
      size="object"
      back={{ label: "Sessions", href: hrefs.list() }}
      titleId="fb-title"
      title={<span title={s.title}>{titleWithoutRound(s.title)}</span>}
      meta={(
        <>
          {real ? (
            <>
              <span>{realRoundLabel(real.real_round)}</span>
              <span aria-hidden="true">·</span>
              <time dateTime={real.real_date}>{monthDay(real.real_date)}</time>
            </>
          ) : (
            <>
              <span>{ROUND_LABEL[s.input.round] ?? s.input.round}</span>
              <span aria-hidden="true">·</span>
              <time dateTime={when}>{monthDay(when)}</time>
            </>
          )}
          {stats.durationSec !== null && <><span aria-hidden="true">·</span><span>{fmtLen(stats.durationSec)} long</span></>}
          {real && <Pill tone="neutral">{REAL_PILL_LABEL}</Pill>}
          {outcome && <StatusPill status={outcomeStatus(outcome)}>{OUTCOME_LABEL[outcome] ?? outcome}</StatusPill>}
        </>
      )}
      actions={(
        <>
          <a className="btn" href={real ? nextRoundHref(s, hrefs.newInterview) : hrefs.newInterview(new URLSearchParams({ from: s.id }))}>
            <Play size={16} aria-hidden="true" /> {real ? "Practise the next round" : "Practise again"}
          </a>
          <DetailsToggle persistKey={RAIL_KEY} />
          <Menu label="More actions" items={menuItems} />
        </>
      )}
      tabs={(
        <Tabs<NotesTab>
          idBase={ID_BASE} label="Notes" active={pageTab} onSelect={setPageTab}
          tabs={tabKeys.map((k) => (k === "answers"
            ? { key: k, label: NOTES_TAB_LABEL[k], count: groups.length, srCount: plural(groups.length, "answer") }
            // An imported transcript (phase 5) has no audio: its review tab reads "Transcript".
            : { key: k, label: k === "recording" && real?.source === "transcript" ? "Transcript" : NOTES_TAB_LABEL[k] }))}
        />
      )}
    />
  );

  // ---------- Details rail (R3, R6): status and housekeeping ----------
  // A real interview's clock is a fixed noon on the interview date, so it shows a date and never a time.
  const facts: DetailsFact[] = [real
    ? { label: "Date", value: <time dateTime={real.real_date}>{realDateLong(real.real_date)}</time> }
    : { label: "Date", value: <time dateTime={when}>{fullDate(when)}</time> }];
  if (real) {
    facts.push({ label: "Source", value: realSourceLabel(real) });
    if (real.recording_consent_at) facts.push({ label: "Recording consent", value: <time dateTime={real.recording_consent_at}>{fullDate(real.recording_consent_at)}</time> });
    facts.push({ label: "Claude consent", value: <time dateTime={real.claude_consent_at}>{fullDate(real.claude_consent_at)}</time> });
    const tx = transcriptionLine(real);
    if (tx) facts.push({ label: "Transcription", value: tx });
  } else if (s.mode) facts.push({ label: "Mode", value: MODE_LABEL[s.mode] ?? s.mode });
  if (s.plan_summary?.interviewer.name) {
    // A real upload has no interviewer name (names are hidden): show the title alone, never "Interviewer, Interviewer".
    const name = s.plan_summary.interviewer.name;
    const same = !!interviewerTitle && interviewerTitle.trim().toLowerCase() === name.trim().toLowerCase();
    facts.push({ label: "Interviewer", value: <>{name}{interviewerTitle && !same ? <span className="fb-muted">, {interviewerTitle}</span> : null}</> });
  }
  if (stats.durationSec !== null) facts.push({ label: "Length", value: fmtLen(stats.durationSec) });
  if (chain?.parent || (chain?.children.length ?? 0) > 0) {
    facts.push({
      label: "Round chain",
      value: (
        <span className="fb-chain">
          {chain?.parent && <span>Follow-up to <a href={hrefs.session(chain.parent.id)}>{ROUND_LABELS[chain.parent.round]}{chain.parent.interviewer_name ? ` with ${chain.parent.interviewer_name}` : ""}, {monthDay(chain.parent.created_at)}</a></span>}
          {chain?.children.map((c) => (
            <span key={c.id}>Next round: <a href={hrefs.session(c.id)}>{ROUND_LABELS[c.round]}, {monthDay(c.created_at)}</a></span>
          ))}
        </span>
      ),
    });
  }
  if (real?.source !== "transcript") facts.push({ label: "Recording", value: <RecordingFact phonicDeleted={s.phonic_deleted} real={isReal} /> });
  if (meta) {
    facts.push({
      label: "Notes",
      value: (
        <span className="fb-rec-fact">
          <span>Written <time dateTime={meta.generated_at}>{shortStamp(meta.generated_at)}</time></span>
          <span className="fb-muted">
            {meta.removed_count > 0
              ? `${meta.removed_count} item${meta.removed_count === 1 ? "" : "s"} removed: ${meta.removed_count === 1 ? "its quote" : "their quotes"} did not match the transcript`
              : "All quotes matched the transcript"}
          </span>
          <span className="fb-muted">Career-history check {accuracyOn ? "on" : "off"}</span>
        </span>
      ),
    });
  }
  const rail = (
    <DetailsRail persistKey={RAIL_KEY} facts={facts} collapsed={onRecording}>
      {s.phonic_cleanup && !real ? <PhonicCleanupLine id={s.id} cleanup={s.phonic_cleanup} onChanged={onChanged} /> : null}
    </DetailsRail>
  );

  return (
    <PageProvider value={ctx}>
      <div className="fb-root" onKeyDown={jump.onKeyDown}>
        {hasTranscript && <a href="#fb-transcript" className="fb-skip" onClick={skipToTranscript}>Skip to transcript</a>}

        <Page width="wide" header={header} rail={rail}>
          {err
            ? <Callout tone="danger" role="alert" className="fb-callout">{err}</Callout>
            : rerunError && !rerun ? <RerunErrorBanner message={rerunError} busy={!!busy} onRetry={onRerun} /> : null}
          {rerun && <RerunBanner since={rerun.since} job={detail.job ?? null} />}

          <MiniPlayer sentinelRef={sentinelRef} name={interviewer} onRecording={onRecording} />

          <TabPanel idBase={ID_BASE} k="summary" active={pageTab} className="fb-panel">
            <SummaryTab
              detail={detail} stats={stats} prev={prev} drills={drills}
              fullOpen={fullOpen} onFullOpen={setFullOpen} nextStep={nextStep}
              extra={tabKeys.includes("answers") ? null : retakes}
              busy={!!busy} rerunning={rerunning} onRerun={onRerun}
            />
          </TabPanel>

          {tabKeys.includes("answers") && (
            <TabPanel idBase={ID_BASE} k="answers" active={pageTab} className="fb-panel">
              <AnswersList groups={groups} openN={openGroup?.n ?? null} onOpen={openAnswer} drills={isReal && fb ? { session: s, fb } : undefined} />
              {retakes && <div className="fb-retakes">{retakes}</div>}
            </TabPanel>
          )}

          {tabKeys.includes("delivery") && (
            <TabPanel idBase={ID_BASE} k="delivery" active={pageTab} className="fb-panel">
              <dl className="st-grid fb-tiles fb-tiles--two">
                <StatTile
                  label="Longest answer"
                  value={stats.longest ? `${stats.longest.estimated ? "~" : ""}${fmtLen(stats.longest.seconds)}` : null}
                  extra={stats.longest ? <TimeRef turnIdx={stats.longest.turn_idx} /> : undefined}
                  compare={stats.longest ? "guide: under 2:30" : undefined}
                  chart={detail.delivery && stats.longest ? <AnswerBars answers={detail.delivery.answers} highlightTurn={stats.longest.turn_idx} /> : undefined}
                  empty={stats.longestWhy === "not_measured" ? { text: "Not measured", why: "Delivery stats were not saved" } : { text: "None", why: "No answers detected" }}
                />
                <StatTile
                  label="Um / uh"
                  value={stats.fillersTotal === null ? null : stats.fillersTotal > 0 ? `≥ ${stats.fillersTotal}` : "None"}
                  caption={stats.fillersTotal === null ? undefined : stats.fillersTotal > 0
                    ? (stats.fillersPerMin !== null ? `about ${oneDecimal(stats.fillersPerMin)} a minute` : undefined)
                    : "transcribed"}
                  empty={stats.fillersUnreliable ? FILLERS_NOT_COUNTED : { text: "Not measured", why: "Speech stats were not saved" }}
                />
              </dl>
              <Delivery delivery={delivery} feedback={fb} />
            </TabPanel>
          )}

          {hasTranscript && (
            <TabPanel idBase={ID_BASE} k="recording" active={pageTab} className="fb-panel fb-panel--rec">
              <div className="rp-grid">
                <ReviewPlayer name={interviewer} title={interviewerTitle} onMarker={onMarker} onTick={onTick} />

                <div className="rp-side">
                  <SummaryCard detail={detail} stats={stats} onShowAssessment={onShowAssessment} />
                </div>

                <div className="rp-below">
                  <span className="rp-sentinel" ref={sentinelRef} aria-hidden="true" />
                  <div className="rp-tabbar">
                    <ReviewTabs tabs={tabs} active={tab} onSelect={onSelectTab} />
                    <SegmentedControl
                      className="rp-size" label="Transcript text size" value={txSize} onChange={setTxSize}
                      options={[{ value: "s", label: "S" }, { value: "m", label: "M" }, { value: "l", label: "L" }]}
                    />
                  </div>
                  <div id="rp-panel" className="rp-panel" role="tabpanel" aria-labelledby={`rp-tab-${tab}`}>
                    <ReviewTranscript
                      textSize={txSize}
                      turns={transcript} notes={notes} rows={rows} tab={tab} fb={fb} answers={answers} cardHl={jump.cardHl}
                      session={s} meta={detail.feedback_meta} basis={detail.basis} questions={st.questions} parent={parent}
                      showConsistency={showConsistency} accuracyOn={accuracyOn} visible={onRecording}
                    />
                  </div>
                </div>
              </div>
            </TabPanel>
          )}

          <BackToNote visible={jump.backVisible} onClick={jump.returnFocus} />
        </Page>

        <AnswerSheet
          group={openGroup} onClose={() => closeAnswer("back")} fb={fb} notes={notes} questions={st.questions}
          session={s} parent={parent} overview={overview} canPlay={playback.isLinked} onPlay={onPlayAnswer}
        />
        <div id="fb-live" className="sr-only" role="status" aria-live="polite">{liveMsg}</div>
      </div>
    </PageProvider>
  );
}

export default function Feedback(props: FeedbackProps) {
  const d = props.detail;
  const session = useStable<Session>(d.session);
  const transcript = useStable<Turn[] | null>(d.transcript);
  const delivery = useStable<DeliveryMetrics | null>(d.delivery);
  const feedback = useStable<FeedbackT | null>(d.feedback);
  const asked = useStable<AskedQuestion[] | null>(d.asked ?? null);
  const questions = useStable<QuestionRef[] | null>(d.questions);
  const showConsistency = !!feedback && (feedback.consistency !== undefined || !!d.chain?.parent);
  const accuracyOn = accuracyChecked(session, d.feedback_meta);
  const st = useMemo<Stable>(() => ({ session, transcript, delivery, feedback, asked, questions, showConsistency, accuracyOn }),
    [session, transcript, delivery, feedback, asked, questions, showConsistency, accuracyOn]);
  return (
    <PlaybackProvider
      session={session} turns={transcript} delivery={delivery} feedback={feedback} asked={asked} questions={questions}
      showConsistency={showConsistency} accuracyOn={accuracyOn} onChanged={props.onChanged}
    >
      <FeedbackInner {...props} st={st} />
    </PlaybackProvider>
  );
}
