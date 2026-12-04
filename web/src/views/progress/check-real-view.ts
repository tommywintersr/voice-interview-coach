// Pure checks for the Real view of Progress and "Add to my drills" (docs/plans/real-interview-lessons.md G26, G27).
// Run: source ~/.nvm/nvm.sh && nvm use 22 >/dev/null && pnpm exec tsx web/src/views/progress/check-real-view.ts
import type { ProgressSession, RepeatedQuestion } from "../../../../server/types.ts";
import { originLabel } from "../reps/derive.ts";
import { addedMessage, mergeQuestionIds, REAL_RETAKE_NOTICE, weakQuestionIds } from "../feedback/real.ts";
import {
  ADD_REAL_HREF, fillersNotCounted, fmtRecorded, REAL_MIN_COUNTED, realEmptyBody, realReady, recordedMinutes, repeatedLine, repeatedList,
} from "./real.ts";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && detail ? ` (${detail})` : ""}`);
  if (!ok) failed++;
};

const sess = (id: string, o: Partial<ProgressSession> & { minutes?: number | null; fillers?: number | null } = {}): ProgressSession => ({
  id, created_at: `2026-11-${String(10 + Number(id.slice(1))).padStart(2, "0")}T12:00:00.000Z`, title: id,
  job_key: "j", job_label: "Acme", round: "hiring_manager", outcome: null,
  enough_signal: o.enough_signal ?? true, tagged: true, competencies: [], unplaced_gaps: 0, story_keys: [],
  delivery: o.delivery !== undefined ? o.delivery : {
    answers: 5, median_answer_sec: 90, long_answers: 0, estimated: false, talk_ratio: 0.5,
    fillers_total: o.fillers ?? null, fillers_per_min: o.fillers ?? null, wpm_median: 140, call_minutes: o.minutes === undefined ? 30 : o.minutes,
  },
});

// readiness: 3 real interviews with enough signal
check("min is 3", REAL_MIN_COUNTED === 3);
check("0 sessions not ready", !realReady([]));
check("2 counted not ready", !realReady([sess("s1"), sess("s2")]));
check("3 total but 2 counted not ready", !realReady([sess("s1"), sess("s2"), sess("s3", { enough_signal: false })]));
check("3 counted ready", realReady([sess("s1"), sess("s2"), sess("s3")]));
check("empty body names the number", realEmptyBody([sess("s1")]).includes("1 real interview") && realEmptyBody([sess("s1")]).includes("2 more"));
check("empty body with none omits the count", !realEmptyBody([]).includes("so far"));
check("add link", ADD_REAL_HREF === "#/sessions?tab=real&add=1");

// recorded time
check("recorded sums call minutes", recordedMinutes([sess("s1", { minutes: 30 }), sess("s2", { minutes: 44.6 }), sess("s3", { delivery: null })]) === 75);
check("fmt under an hour", fmtRecorded(45) === "45 min");
check("fmt hours", fmtRecorded(125) === "2 h 5 min" && fmtRecorded(120) === "2 h");
check("fmt none", fmtRecorded(0) === "");

// fillers
check("fillers not counted when all null", fillersNotCounted([sess("s1"), sess("s2")]));
check("fillers counted when one has a rate", !fillersNotCounted([sess("s1"), sess("s2", { fillers: 1.5 })]));
check("fillers not counted with no sessions is false", !fillersNotCounted([]));

// repeated questions
const rq = (text: string, count: number, jobs: number, ids: string[]): RepeatedQuestion => ({ text, count, jobs, session_ids: ids });
check("repeated line plural", repeatedLine({ count: 3, jobs: 2 }) === "asked in 3 interviews · 2 companies");
check("repeated line singular company", repeatedLine({ count: 2, jobs: 1 }) === "asked in 2 interviews · 1 company");
const list = repeatedList([rq("a", 2, 1, ["s1", "s2"]), rq("b", 4, 2, ["s1", "s2", "s3", "s4"]), rq("c", 1, 1, ["s1"]), rq("d", 2, 1, [])]);
check("repeated drops count < 2 and empty links", list.length === 2);
check("repeated sorted by count, stable", list[0]?.text === "b" && list[1]?.text === "a");
check("repeated undefined", repeatedList(undefined).length === 0);

// add to drills
const groups = [
  { questionId: "q1", improvements: [0] }, { questionId: "q2", improvements: [] }, { questionId: "q3", improvements: [1, 2] },
];
check("weak ids are answers with an improvement", weakQuestionIds(groups).join() === "q1,q3");
check("merge dedupes and keeps order", mergeQuestionIds(["q1", "q3"], ["q3", "q2"]).join() === "q1,q3,q2");
check("added message", addedMessage({ added: 2, skipped: 0 }) === "Added 2 to your drills");
check("added message with skipped", addedMessage({ added: 1, skipped: 1 }) === "Added 1 to your drills, 1 skipped");
check("added none", addedMessage({ added: 0, skipped: 2 }).startsWith("Nothing added"));
check("notice keeps the Phonic disclosure", REAL_RETAKE_NOTICE.includes("to Phonic"));

// reps origin
check("origin real", originLabel("real") === "From a real interview");
check("origin job unchanged", originLabel("job") === "From the job" && originLabel("core") === null);

console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
