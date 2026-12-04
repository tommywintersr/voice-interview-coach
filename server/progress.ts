// GET /api/progress payload (docs/plans/progress.md §4.1). Derived on every read; writes nothing, no LLM call.
// The payload carries ids, dates, titles, counts, signals and story labels only: no transcript, quote,
// improvement, gap, plan or handoff text. One exception: the real view (G27) lists the non-private interviewer
// questions asked in two or more real interviews (`repeated_questions`).
import type {
  Competency, CompetencyObs, DeliveryMetrics, Plan, ProgressDelivery, ProgressJob, ProgressPayload, ProgressSession,
  RepeatedQuestion, Session, SessionDetail, SpeechStats,
} from "./types.ts";
import { buildSessionDetail } from "./detail.ts";
import { getSession, listSessions, readJsonArtifact } from "./store.ts";
import { PRIVATE_OUT_RE, privateTurnsFor } from "./handoff.ts";
import { hasPayFigure } from "./pay.ts";
import { contentOverlap } from "./drill.ts";
import { speechStats } from "./speech.ts";
import { COMPETENCY_INFO, signalFor } from "./competencies.ts";
import { clusterStories, openingWords, type StoryUse } from "./stories.ts";

/** Job key: jd:<jd_id>, else co:<company>, else topic:<first 40 chars>, else pasted. Label = title minus " · <round>". */
export function jobKey(s: Session): { key: string; label: string } {
  const jd = s.input.jd_id?.trim();
  const co = s.input.company?.trim().toLowerCase();
  const topic = s.input.topic?.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 40);
  const key = jd ? `jd:${jd}` : co ? `co:${co}` : topic ? `topic:${topic}` : "pasted";
  const title = (s.title ?? "").trim();
  const cut = title.lastIndexOf(" · ");
  return { key, label: cut > 0 ? title.slice(0, cut) : title };
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function progressDelivery(d: DeliveryMetrics, transcript: SessionDetail["transcript"]): ProgressDelivery {
  const answers = Array.isArray(d.answers) ? d.answers : [];
  const speech: SpeechStats | null = d.speech ?? (transcript ? speechStats(transcript) : null);
  // Uploaded recordings: um/uh are not counted (real-interview-lessons.md G17); absent flag = as before.
  const fillers = speech && !speech.fillers_unreliable ? speech : null;
  return {
    answers: answers.length,
    median_answer_sec: median(answers.map((a) => a.seconds)),
    long_answers: answers.filter((a) => a.flag === "long").length,
    estimated: answers.some((a) => a.estimated),
    talk_ratio: answers.length ? d.talk_ratio : null,
    fillers_total: fillers ? Object.values(fillers.fillers).reduce((n, v) => n + v, 0) : null,
    fillers_per_min: fillers ? fillers.fillers_per_min : null,
    wpm_median: speech ? speech.wpm_median : null,
    call_minutes: d.call_minutes ?? null,
  };
}

/** Pure: no file reads. The check script feeds it invented details. */
export function deriveProgress(details: SessionDetail[], builtAt: string): ProgressPayload {
  const rows: Array<{ ps: ProgressSession; uses: StoryUse[] }> = [];
  for (const d of details) {
    const s = d.session;
    if (!d.feedback && s.status !== "done") continue;
    const fb = d.feedback;
    const enough = fb?.enough_signal ?? false;
    const job = jobKey(s);
    const competencies: CompetencyObs[] = [];
    const uses: StoryUse[] = [];
    let unplaced = 0;

    if (fb && enough) {
      unplaced = fb.gaps.filter((g) => g.turn_idx === null).length;
      if (fb.answer_tags) {
        const priv = new Set(privateTurnsFor(d.session, d.transcript ?? []).omitted);   // pay-rehearsal.md change 5
        const tags = fb.answer_tags.filter((t) => !priv.has(t.turn_idx));
        const W = new Set(fb.went_well.map((w) => w.turn_idx));
        const N = new Set<number>([
          ...fb.improvements.map((i) => i.turn_idx),
          ...fb.gaps.flatMap((g) => (g.turn_idx === null ? [] : [g.turn_idx])),
        ]);
        for (const info of COMPETENCY_INFO) {
          const T = new Set(tags.filter((t) => t.competencies.includes(info.id)).map((t) => t.turn_idx));
          if (!T.size) continue;
          const praised = [...T].filter((i) => W.has(i)).length;
          const toFix = [...T].filter((i) => N.has(i)).length;
          competencies.push({ id: info.id, signal: signalFor(praised, toFix), answers: T.size, praised, to_fix: toFix });
        }
        for (const t of tags) {
          if (!t.story) continue;
          uses.push({
            label: t.story, session_id: s.id, created_at: s.created_at, job_key: job.key, turn_idx: t.turn_idx,
            competencies: [...t.competencies] as Competency[],
            opening: openingWords(d.transcript?.find((x) => x.idx === t.turn_idx && x.role === "user")?.text),
          });
        }
      }
    }

    rows.push({
      ps: {
        id: s.id, created_at: s.created_at, title: s.title,
        job_key: job.key, job_label: job.label,
        round: s.input.round,
        outcome: s.outcome,
        enough_signal: enough,
        tagged: !!fb?.answer_tags,
        competencies,
        unplaced_gaps: unplaced,
        delivery: d.delivery ? progressDelivery(d.delivery, d.transcript) : null,
        story_keys: [],
      },
      uses,
    });
  }

  rows.sort((a, b) => (a.ps.created_at < b.ps.created_at ? -1 : a.ps.created_at > b.ps.created_at ? 1 : a.ps.id.localeCompare(b.ps.id)));
  const sessions = rows.map((r) => r.ps);

  // Jobs: most recent activity first; session ids oldest first; label from the newest session.
  const jobMap = new Map<string, { job: ProgressJob; last: string }>();
  for (const ps of sessions) {
    const cur = jobMap.get(ps.job_key);
    if (cur) {
      cur.job.session_ids.push(ps.id);
      cur.job.label = ps.job_label;
      cur.last = ps.created_at;
    } else {
      jobMap.set(ps.job_key, { job: { key: ps.job_key, label: ps.job_label, session_ids: [ps.id] }, last: ps.created_at });
    }
  }
  const jobs = [...jobMap.values()].sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0)).map((j) => j.job);

  const stories = clusterStories(rows.flatMap((r) => r.uses));
  const byId = new Map(sessions.map((ps) => [ps.id, ps]));
  for (const st of stories) {
    for (const u of st.uses) {
      const ps = byId.get(u.session_id);
      if (ps && !ps.story_keys.includes(st.key)) ps.story_keys.push(st.key);
    }
  }

  return { built_at: builtAt, competencies: COMPETENCY_INFO.map((c) => ({ ...c })), sessions, jobs, stories };
}

const REPEAT_OVERLAP = 0.6;

/** Pure: questions asked in two or more of the given sessions (real-interview-lessons.md G27). Two texts are one question
 *  when contentOverlap >= 0.6 both ways against the cluster's first-seen text; a session asking it twice counts once.
 *  Private (pay, logistics) questions are left out. Sessions are read oldest first, so `text` is the earliest wording.
 *  Order: count desc, then the most recent session desc, then text. */
export function repeatedQuestions(
  sessions: Array<{ id: string; created_at: string; job_key: string; questions: string[] }>,
): RepeatedQuestion[] {
  const ordered = [...sessions].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id.localeCompare(b.id)));
  const clusters: Array<{ text: string; ids: string[]; jobs: Set<string>; last: string }> = [];
  for (const s of ordered) {
    for (const raw of s.questions) {
      const text = (raw ?? "").replace(/\s+/g, " ").trim();
      if (!text || PRIVATE_OUT_RE.test(text) || hasPayFigure(text, "any")) continue;
      const c = clusters.find((k) => contentOverlap(k.text, text) >= REPEAT_OVERLAP && contentOverlap(text, k.text) >= REPEAT_OVERLAP);
      if (!c) { clusters.push({ text, ids: [s.id], jobs: new Set([s.job_key]), last: s.created_at }); continue; }
      if (!c.ids.includes(s.id)) { c.ids.push(s.id); c.jobs.add(s.job_key); c.last = s.created_at; }
    }
  }
  return clusters
    .filter((c) => c.ids.length >= 2)
    .sort((a, b) => b.ids.length - a.ids.length || (a.last < b.last ? 1 : a.last > b.last ? -1 : 0) || a.text.localeCompare(b.text))
    .map((c) => ({ text: c.text, count: c.ids.length, jobs: c.jobs.size, session_ids: c.ids }));
}

/** I/O: loads every finished interview session, then derives. "practice" (default): practice interviews only, the
 *  payload exactly as before. "real": uploaded real interviews only (debriefs stay out: no plan/notes in that form),
 *  plus `view` and `repeated_questions`. */
export function buildProgress(view: "practice" | "real" = "practice"): ProgressPayload {
  const details: SessionDetail[] = [];
  for (const li of listSessions()) {
    if (li.drill_of) continue;   // re-take drill sessions are not interviews (drills plan, change 6)
    if (li.debrief) continue;    // real-interview debriefs have no notes (competitor-features.md G18)
    if (li.rep_item) continue;   // generic drills are practice reps, not interviews (generic-drills.md Gate 5)
    if (view === "practice" ? li.real : !li.real) continue;   // never mixed (real-interview-lessons.md G8, G27)
    const s = getSession(li.id);
    if (!s) continue;
    const d = buildSessionDetail(s);
    if (!d.feedback && s.status !== "done") continue;
    details.push(d);
  }
  const payload = deriveProgress(details, new Date().toISOString());
  if (view === "practice") return payload;
  const listed = new Set(payload.sessions.map((p) => p.id));
  const qs = details
    .filter((d) => listed.has(d.session.id))
    .map((d) => ({
      id: d.session.id, created_at: d.session.created_at, job_key: jobKey(d.session).key,
      questions: (readJsonArtifact<Plan>(d.session.id, "plan.json")?.questions ?? []).map((q) => q.text),
    }));
  return { ...payload, view: "real", repeated_questions: repeatedQuestions(qs) };
}
