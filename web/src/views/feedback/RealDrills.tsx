// "Add to my drills" on a real interview's Answers tab and answer Sheet (docs/plans/real-interview-lessons.md, G26).
// Only rendered for `session.real`. The set is one per real interview and is replaced on each add, so the question
// ids added so far are remembered on this computer and sent again with every add.
import { useCallback, useState } from "react";
import { ListPlus } from "lucide-react";
import { api } from "../../api.ts";
import { useToast } from "../../components/Toast.tsx";
import { readPref, writePref } from "../../shell/persist.ts";
import { errMsg } from "../../util.ts";
import { addedMessage, DRILLS_HREF, mergeQuestionIds, REAL_RETAKE_NOTICE } from "./real.ts";
import "./real-drills.css";

const prefKey = (sessionId: string) => `real-drills:${sessionId}`;

export interface AddResult { added: number; skipped: number }

/** Adds question ids to this real interview's drill set; toasts the outcome. `result` stays for the inline Drills link. */
export function useAddToDrills(sessionId: string) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AddResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const add = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return;
    setBusy(true); setErr(null);
    try {
      const all = mergeQuestionIds(readPref<string[]>(prefKey(sessionId), []), ids);
      const r = await api.repsFromReal({ session_id: sessionId, question_ids: all });
      if (r.added > 0) writePref(prefKey(sessionId), all);
      setResult({ added: r.added, skipped: r.skipped });
      toast(addedMessage(r));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }, [sessionId, toast]);
  return { add, busy, result, err };
}

/** The line under the action: the visible notice (R7), then the Drills link after an add, or the error. */
export function DrillsNote({ result, err }: { result: AddResult | null; err: string | null }) {
  return (
    <div className="fb-rd-note">
      <p className="fb-muted small">{REAL_RETAKE_NOTICE}</p>
      {err && <p className="small fb-rd-err" role="alert">{err}</p>}
      {result && result.added > 0 && !err && <p className="small" role="status">{addedMessage(result)}. <a href={DRILLS_HREF}>See your drills</a></p>}
    </div>
  );
}

/** The answer Sheet's outlined button (adds that one question). */
export function AddToDrillsButton({ sessionId, questionId }: { sessionId: string; questionId: string }) {
  const { add, busy, result, err } = useAddToDrills(sessionId);
  return (
    <div className="fb-rd">
      <button type="button" className="btn" disabled={busy} onClick={() => void add([questionId])}>
        <ListPlus size={16} aria-hidden="true" /> Add to my drills
      </button>
      <DrillsNote result={result} err={err} />
    </div>
  );
}

/** The Answers tab action: every weak answer's question at once. Nothing renders when no answer is weak. */
export function AddAllWeak({ sessionId, questionIds }: { sessionId: string; questionIds: string[] }) {
  const { add, busy, result, err } = useAddToDrills(sessionId);
  if (questionIds.length === 0) return null;
  return (
    <div className="fb-rd fb-rd--bar">
      <button type="button" className="btn" disabled={busy} onClick={() => void add(questionIds)}>
        <ListPlus size={16} aria-hidden="true" /> Add all weak ({questionIds.length})
      </button>
      <DrillsNote result={result} err={err} />
    </div>
  );
}
