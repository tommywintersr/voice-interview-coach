// The call surface (Meet/Zoom-like): green room -> call -> ended. Owns the screen machine, the
// transcript panel state, the dialog and hotkeys; the real/demo wiring comes in through `deps`.
import { RETAKE_SHOWN_MIN } from "../drill/constants.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "../../../../server/types.ts";
import "../call.css";
import { ControlBar } from "./ControlBar.tsx";
import type { CallDeps } from "./deps.ts";
import { interviewerActive, pairHues, wentLive } from "./derive.ts";
import { EndedOverlay } from "./EndedOverlay.tsx";
import { ErrorBanner } from "./ErrorBanner.tsx";
import { GreenRoom } from "./GreenRoom.tsx";
import { HangUpDialog } from "./HangUpDialog.tsx";
import { LiveAnnouncer, useAnnouncer } from "./LiveAnnouncer.tsx";
import { applyReveal } from "./captions.ts";
import type { TextTiming } from "./captions.ts";
import { getBoolPref, getTextTiming, setPref } from "./prefs.ts";
import { Stage } from "./Stage.tsx";
import { TopBar } from "./TopBar.tsx";
import { TranscriptPanel } from "./TranscriptPanel.tsx";
import { useCallController } from "./useCallController.ts";
import { useHotkeys } from "./useHotkeys.ts";
import type { CallScreenName } from "./useHotkeys.ts";

const WIDE_QUERY = "(min-width: 960px)";

function useMediaQuery(q: string): boolean {
  const [m, setM] = useState(() => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(q).matches : true));
  useEffect(() => {
    const mql = window.matchMedia(q);
    const on = () => setM(mql.matches);
    on();
    mql.addEventListener("change", on);
    return () => mql.removeEventListener("change", on);
  }, [q]);
  return m;
}

export interface CallScreenProps {
  session: Session;
  candidateName: string;
  deps: CallDeps;
  onFinished: () => void;
  /** Green-room "Back"; App offers it only while the session is "ready". */
  onLeave?: () => void;
  /** Demo only: `panel=open|closed` overrides the stored pref and width default for this load. */
  initialPanel?: "open" | "closed";
  /** Demo only: start in the call screen (the demo's beginJoin needs no user gesture). */
  autoJoin?: boolean;
}

export default function CallScreen(props: CallScreenProps) {
  const { session, candidateName, deps, onFinished, onLeave, initialPanel, autoJoin } = props;
  const { ref: announcerRef, announce } = useAnnouncer();
  const c = useCallController(deps, onFinished, announce, autoJoin === true);

  const interviewerName = session.plan_summary?.interviewer.name?.trim() || "Interviewer";
  const interviewerTitle = session.plan_summary?.interviewer.title?.trim() || "";
  const candidatePlate = candidateName === "You" ? "You" : `${candidateName} (you)`;
  const [hueI, hueC] = useMemo(() => pairHues(interviewerName, candidateName), [interviewerName, candidateName]);
  const lengthMin = c.state?.lengthMin ?? (session.drill || session.rep ? RETAKE_SHOWN_MIN : session.input.length_min);

  const phase = c.state?.phase ?? null;
  const reachedLive = wentLive(c.state);
  // client.ts emits phase "ended" just before onEnded{started:false}: never show "Ended" for a failed join.
  const shownPhase = phase === "ended" && !reachedLive ? "connecting" : phase;
  const screen: CallScreenName = !c.inCall ? "greenroom"
    : c.ended || (phase === "ended" && reachedLive) ? "ended" : "call";
  const joining = c.inCall && (phase === null || phase === "idle");
  const inCallPhase = phase === "connecting" || phase === "live" || phase === "reconnecting" || phase === "ending";

  // ---------- transcript panel ----------
  const wide = useMediaQuery(WIDE_QUERY);
  const wideRef = useRef(wide);
  const [panelOpen, setPanelOpen] = useState<boolean>(() => {
    if (initialPanel) return initialPanel === "open";
    return wide ? getBoolPref("call.transcriptOpen", true) : false;
  });
  const panelOpenRef = useRef(panelOpen);
  panelOpenRef.current = panelOpen;
  useEffect(() => {
    if (wideRef.current === wide) return;
    wideRef.current = wide;
    // wide -> narrow closes the drawer; narrow -> wide restores the stored/default docked state.
    setPanelOpen(wide ? getBoolPref("call.transcriptOpen", true) : false);
  }, [wide]);

  const micRef = useRef<HTMLButtonElement | null>(null);
  const transcriptRef = useRef<HTMLButtonElement | null>(null);
  const hangRef = useRef<HTMLButtonElement | null>(null);
  const helpRef = useRef<HTMLButtonElement | null>(null);
  const panelCloseRef = useRef<HTMLButtonElement | null>(null);

  const setPanel = useCallback((open: boolean) => {
    if (wideRef.current) setPref("call.transcriptOpen", open ? "1" : "0"); // docked mode only
    setPanelOpen(open);
  }, []);
  const togglePanel = useCallback(() => setPanel(!panelOpenRef.current), [setPanel]);
  const closePanel = useCallback(() => setPanel(false), [setPanel]);

  // Focus: the drawer takes focus when opened; closing returns it to the Transcript button
  // (docked: only if focus was inside the panel). Skipped on first render.
  const prevPanel = useRef(panelOpen);
  useEffect(() => {
    if (prevPanel.current === panelOpen) return;
    prevPanel.current = panelOpen;
    if (panelOpen) {
      if (!wide) panelCloseRef.current?.focus();
    } else {
      const panel = document.getElementById("call-transcript");
      const inside = !!panel && panel.contains(document.activeElement);
      if (!wide || inside) transcriptRef.current?.focus();
    }
  }, [panelOpen, wide]);

  // ---------- dialog, help, shortcuts ----------
  const [dialogOpen, setDialogOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [shortcutsEnabled, setShortcutsEnabled] = useState(() => getBoolPref("call.shortcutsEnabled", true));
  const shortcutsRef = useRef(shortcutsEnabled);
  shortcutsRef.current = shortcutsEnabled;
  const toggleShortcuts = useCallback(() => {
    const next = !shortcutsRef.current;
    setPref("call.shortcutsEnabled", next ? "1" : "0");
    setShortcutsEnabled(next);
  }, []);
  const openHangUp = useCallback(() => { setHelpOpen(false); setDialogOpen(true); }, []);
  const cancelHangUp = useCallback(() => {
    setDialogOpen(false);
    hangRef.current?.focus();
  }, []);
  const { end } = c;
  const confirmHangUp = useCallback(() => {
    setDialogOpen(false);
    end();
  }, [end]);
  const toggleHelp = useCallback(() => setHelpOpen((v) => !v), []);
  const closeHelp = useCallback(() => { setHelpOpen(false); helpRef.current?.focus(); }, []);

  useEffect(() => { if (screen !== "call") setDialogOpen(false); }, [screen]);

  // Focus the Mic button once it first becomes usable after Join.
  const micDisabled = screen !== "call" || !inCallPhase;
  const focusedMic = useRef(false);
  useEffect(() => {
    if (screen === "greenroom") { focusedMic.current = false; return; }
    if (!micDisabled && !focusedMic.current) {
      focusedMic.current = true;
      micRef.current?.focus();
    }
  }, [micDisabled, screen]);

  useHotkeys(
    { dialogOpen, shortcutsEnabled, screen, phase },
    {
      mute: c.toggleMute,
      transcript: togglePanel,
      hangUp: openHangUp,
      help: toggleHelp,
      escape: () => {
        if (!wideRef.current && panelOpenRef.current) closePanel();
        else if (helpOpen) closeHelp();
      },
    },
  );

  // Interviewer text timing (call-sync G10): "synced" (default) or "after" each answer. Takes effect at once.
  const [textTiming, setTextTimingState] = useState<TextTiming>(() => getTextTiming());
  const setTextTiming = useCallback((t: TextTiming) => {
    setPref("call.textTiming", t);
    setTextTimingState(t);
  }, []);
  // Words held back until heard; the saved transcript is never touched, and an ended call fails open (G5).
  const { turns: shownTurns, hiddenIdx } = useMemo(
    () => applyReveal(c.turns, c.reveal, textTiming, phase === "ended"),
    [c.turns, c.reveal, textTiming, phase],
  );

  const speaking = interviewerActive(c.state);
  const continueToNotes = useCallback(() => onFinished(), [onFinished]);
  const { retryFinish } = c;
  const onRetry = useCallback(() => { void retryFinish(); }, [retryFinish]);

  return (
    <div className={`call-root${screen === "greenroom" ? " call-root--greenroom" : ""}`} data-screen={screen}>
      <LiveAnnouncer nodeRef={announcerRef} />
      {screen === "greenroom" ? (
        <GreenRoom
          interviewerName={interviewerName}
          interviewerTitle={interviewerTitle}
          interviewerHue={hueI}
          lengthMin={lengthMin}
          coreCount={session.plan_summary?.core_count ?? null}
          candidateName={candidateName}
          candidatePlate={candidatePlate}
          candidateHue={hueC}
          media={deps.media}
          joinError={c.joinError}
          rejoin={session.status === "live"}
          onJoin={c.join}
          onLeave={onLeave}
        />
      ) : (
        <>
          <TopBar
            title={session.title}
            phase={shownPhase}
            joining={joining}
            readyAtMs={c.state?.readyAtMs ?? null}
            lengthMin={lengthMin}
            announce={announce}
          />
          <div className="call-banner-slot">
            {c.error && <ErrorBanner error={c.error} onDismiss={c.dismissError} />}
          </div>
          <div className="call-main" data-panel={wide ? "docked" : "drawer"}>
            <Stage
              phase={shownPhase}
              interviewerName={interviewerName}
              interviewerTitle={interviewerTitle}
              interviewerHue={hueI}
              interviewerSpeaking={speaking}
              candidateName={candidateName}
              candidatePlate={candidatePlate}
              candidateHue={hueC}
              userSpeaking={c.state?.userSpeaking ?? false}
              muted={c.state?.muted ?? false}
              bus={c.bus}
              thinking={c.thinking}
            />
            {!wide && (
              <div className="call-scrim" data-open={panelOpen ? "true" : "false"} onClick={closePanel} aria-hidden="true" />
            )}
            <TranscriptPanel
              turns={shownTurns}
              interviewerName={interviewerName}
              callStartWallMs={c.callStartWallMs}
              streaming={speaking}
              thinking={screen === "call" && !speaking && !(c.state?.userSpeaking ?? false) ? c.thinking : null}
              hiddenIdx={hiddenIdx}
              open={panelOpen}
              mode={wide ? "docked" : "drawer"}
              onClose={closePanel}
              closeRef={panelCloseRef}
            />
            {screen === "ended" && (
              <EndedOverlay ended={c.ended} retrying={c.retrying} onRetry={onRetry} onContinue={continueToNotes} />
            )}
          </div>
          <ControlBar
            muted={c.state?.muted ?? false}
            micDisabled={micDisabled}
            panelOpen={panelOpen}
            hangDisabled={screen !== "call" || !inCallPhase}
            ending={phase === "ending"}
            shortcutsEnabled={shortcutsEnabled}
            helpOpen={helpOpen}
            onMute={c.toggleMute}
            onTranscript={togglePanel}
            onHangUp={openHangUp}
            onHelp={toggleHelp}
            onCloseHelp={closeHelp}
            onToggleShortcuts={toggleShortcuts}
            textTiming={textTiming}
            onTextTiming={setTextTiming}
            micRef={micRef}
            transcriptRef={transcriptRef}
            hangRef={hangRef}
            helpRef={helpRef}
          />
          <HangUpDialog open={dialogOpen} ending={phase === "ending"} onCancel={cancelHangUp} onConfirm={confirmHangUp} />
        </>
      )}
    </div>
  );
}
