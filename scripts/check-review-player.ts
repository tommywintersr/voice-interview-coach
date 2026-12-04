// pnpm check:review-player   (docs/plans/review-player.md §15.1, Gate 27; orchestrator amendments C1, C6)
// Offline checks for the review player. Pure imports only (model, derive, audioSync, stats math, server detail).
// Synthetic fixtures always run; the scans over local sessions cover whatever is in data/ (read-only).
// Prints PASS/FAIL, ids and counts only: never transcript or note text.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DeliveryMetrics, Feedback, QuestionRef, Session, SessionDetail, Turn } from "../server/types.ts";
import { buildSessionDetail } from "../server/detail.ts";
import { computeDelivery } from "../server/feedback.ts";
import { getSession, listSessions, readJsonArtifact } from "../server/store.ts";
import { PREROLL_SEC } from "../web/src/views/feedback/audioSync.ts";
import { quickStats } from "../web/src/views/feedback/derive.ts";
import { clamp01 } from "../web/src/components/stats/math.ts";
import {
  buildTimeline, clusterMarkers, clusterTicks, collectNotes, followTarget, LOOKAHEAD_SEC, MIN_HIT_PX, preciseOffsets,
  segmentAt, segmentIndexAt, SKIP_SEC, speakerAt, SPEEDS, strongestAccKind, TICK_LABEL_GAP_PX, turnIdxAt, visibleRows,
} from "../web/src/views/feedback/review/model.ts";
import type { Marker, QTick } from "../web/src/views/feedback/review/model.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let fails = 0;
let pending = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
const wait = (label: string) => { console.log(`WAIT  ${label}`); pending++; };
const near = (a: number | undefined | null, b: number, eps = 0.001) => typeof a === "number" && Math.abs(a - b) <= eps;
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);


// ---------- synthetic fixtures ----------
const T0 = Date.UTC(2026, 10, 26, 10, 0, 0);
const iso = (sec: number) => new Date(T0 + Math.round(sec * 1000)).toISOString();
function turn(idx: number, role: Turn["role"], atSec: number | null, durMs: number | null, words = 10): Turn {
  return { idx, role, text: Array.from({ length: words }, (_, i) => `w${i}`).join(" "), started_at: atSec === null ? "garbage" : iso(atSec), duration_ms: durMs, source: "client" };
}
const SYN: Turn[] = [
  turn(0, "assistant", 0, 4000),
  turn(1, "user", 5, 9000),
  turn(2, "assistant", 15, 3000),
  turn(3, "user", null, 6000),       // unparseable start → previous estimated end (15 + 3)
  turn(4, "assistant", 30, 2000),
  turn(5, "user", 33, null, 75),     // last: duration_ms null → 75 words / 150 wpm = 30 s
];
const emptyFb = (): Feedback => ({
  enough_signal: true, overall: { read: "", outcome: "borderline", reason: "" }, went_well: [], gaps: [], improvements: [],
  accuracy: [], asked_questions: false, next_practice: { drills: [], suggested_setup: "" },
});
const SYN_FB: Feedback = {
  ...emptyFb(),
  went_well: [{ point: "p", turn_idx: 1, quote: "w0 w1" }, { point: "p", turn_idx: 5, quote: "w0" }],
  gaps: [{ requirement: "r", status: "weak", evidence: "e", turn_idx: null }, { requirement: "r", status: "not_shown", evidence: "e", turn_idx: 3 }],
  improvements: [{ question_id: "q2", turn_idx: 3, problem: "x", change: "y", better_outline: [], facts_used: [] }],
  accuracy: [
    { turn_idx: 1, quote: "w0", kind: "not_in_record", record_excerpt: null, note: "n" },
    { turn_idx: 1, quote: "w1", kind: "contradicts_record", record_excerpt: null, note: "n" },
    { turn_idx: 5, quote: "w2", kind: "possible_mishearing", record_excerpt: null, note: "n" },
  ],
  consistency: [{ kind: "shifted", turn_idx: 5, quote: "w3", earlier_turn_idx: 2, earlier_quote: "e", note: "n" }],
};
const SYN_Q: QuestionRef[] = [{ id: "q1", label: "Intro", priority: "core" }, { id: "q2", label: "Ownership", priority: "optional" }];

// ===================== constants =====================
console.log("\n# 0. Constants");
ok(eq([...SPEEDS], [0.75, 1, 1.25, 1.5, 2]) && SKIP_SEC === 10, "SPEEDS 0.75–2×, SKIP_SEC 10");
ok(near(LOOKAHEAD_SEC, PREROLL_SEC + 0.02, 1e-9) && near(LOOKAHEAD_SEC, 0.62, 1e-9), "LOOKAHEAD_SEC = PREROLL_SEC + 0.02 = 0.62");
ok(MIN_HIT_PX >= 24, "C1: minimum marker / tick hit size ≥ 24 px", String(MIN_HIT_PX));
ok(TICK_LABEL_GAP_PX >= MIN_HIT_PX, "tick labels need at least the hit spacing", String(TICK_LABEL_GAP_PX));
ok(clamp01(2) === 1 && clamp01(-1) === 0, "stats math importable (clamp01)");

// ===================== 1. transcript axis =====================
console.log("\n# 1. buildTimeline, transcript axis (synthetic)");
{
  const po = preciseOffsets(SYN);
  ok(po.get(0)?.sec === 0 && po.get(1)?.sec === 5 && po.get(3)?.estimated === true && near(po.get(3)?.sec, 18), "starts from the first parseable started_at; unparseable → previous estimated end, estimated");
  const notes = collectNotes(SYN_FB, { accuracyOn: true, showConsistency: true });
  const tl = buildTimeline({ turns: SYN, audio: null, delivery: null, notes, asked: null, questions: null });
  const seg = (i: number) => tl.segments.find((s) => s.turnIdx === i)!;
  ok(tl.axis === "transcript" && tl.segments.length === 6, "axis transcript, one segment per turn");
  ok(near(seg(1).end, 15 - 0.15) && near(seg(3).end, 30 - 0.15) && seg(3).estimated, "end = next start − 0.15");
  ok(near(seg(4).end, 33 - 0.15), "end before the last turn");
  ok(near(seg(5).end, 33 + 30), "last end: duration_ms null → words / 150 wpm");
  const syn2 = [...SYN.slice(0, 5), turn(5, "user", 33, 7000)];
  const tl2 = buildTimeline({ turns: syn2, audio: null, delivery: null, notes: [], asked: null, questions: null });
  ok(near(tl2.segments[5].end, 40) && near(tl2.duration, 40), "last end uses duration_ms; duration = last end");
  ok(near(tl.duration, 63), "duration = last segment end", String(tl.duration));
  const none = buildTimeline({ turns: [], audio: null, delivery: null, notes: [], asked: null, questions: null });
  ok(none.axis === "none" && none.segments.length === 0, "no turns → axis none");
  const long: DeliveryMetrics = { answers: [{ turn_idx: 5, words: 75, seconds: 160, estimated: true, flag: "long" }], talk_ratio: 0.5, candidate_interruptions: null, interruptions_both_directions: null, hedges: {}, call_minutes: null };
  ok(buildTimeline({ turns: SYN, audio: null, delivery: long, notes: [], asked: null, questions: null }).segments[5].long, "delivery flag long → segment long");
}

// ===================== 2. audio axis =====================
console.log("\n# 2. buildTimeline, audio axis");
{
  const t0 = iso(-2);
  const early = { ...turn(9, "assistant", -7, 1000) };   // 5 s before t0
  const turns = [early, ...SYN.filter((t) => t.idx !== 3)];
  const notes = [{ id: "good-0", type: "good" as const, source: "went_well" as const, index: 0, turnIdx: 9 }];
  const tl = buildTimeline({ turns, audio: { t0, durationSec: 100 }, delivery: null, notes, asked: null, questions: null });
  ok(tl.axis === "audio" && !tl.starts.has(9) && tl.markers.length === 0, "synthetic: a turn 5 s before t0 gets no segment and no marker");
  ok(near(tl.starts.get(1), 7) && tl.duration === 100, "synthetic: starts are seconds from t0, duration from the recording");
  const nul = buildTimeline({ turns: SYN, audio: { t0: null, durationSec: 100 }, delivery: null, notes: [], asked: null, questions: null });
  ok(nul.axis === "transcript", "t0 null → axis transcript");

}

// ===================== 3. synthetic speaker rules =====================
console.log("\n# 3b. segmentAt / speakerAt (synthetic)");
{
  const tl = buildTimeline({ turns: SYN, audio: null, delivery: null, notes: [], asked: null, questions: null });
  const segs = tl.segments;
  ok(segmentIndexAt(segs, -1) === -1 && segmentAt(segs, 4.8)?.turnIdx === 0 && segmentAt(segs, 4.9) === null, "segmentIndexAt before start; segmentAt in the 0.15 s gap is null");
  ok(speakerAt(segs, 4.45) === "user" && speakerAt(segs, 4.3) === "assistant", "your turn counts from start − 0.6 s; interviewer before that");
  ok(speakerAt(segs, 14.9) === null && speakerAt(segs, 15) === "assistant", "the interviewer counts from its start (no pre-roll)");
  ok(speakerAt(segs, 100) === null && turnIdxAt(segs, 100) === 5, "after the last end: no speaker, last row");
}

// ===================== 4. markers =====================
console.log("\n# 4. Markers");
{
  const notes = collectNotes(SYN_FB, { accuracyOn: true, showConsistency: true });
  const tl = buildTimeline({ turns: SYN, audio: null, delivery: null, notes, asked: null, questions: null });
  const acc1 = tl.markers.find((m) => m.type === "accuracy" && m.turnIdx === 1)!;
  const acc5 = tl.markers.find((m) => m.type === "accuracy" && m.turnIdx === 5)!;
  ok(tl.markers.length === 6, "synthetic: one marker per (turn, type); null-turn gap has none", String(tl.markers.length));
  ok(acc1.noteIds.length === 2 && acc1.accKind === "contradicts_record" && acc1.filled, "C6: a marker with a contradicts_record note is filled and carries that kind");
  ok(acc5.accKind === "possible_mishearing" && !acc5.filled, "C6: mishearing + shifted → strongest is mishearing, outline");
  ok(tl.markers.filter((m) => m.type !== "accuracy").every((m) => m.filled), "non-accuracy markers are always filled");
  ok(strongestAccKind(["not_in_record", "shifted", "contradicts"]) === "contradicts" && strongestAccKind(["not_in_record", "contradicts_record"]) === "contradicts_record" && strongestAccKind([]) === null,
    "C6: strongestAccKind order contradicts_record > contradicts > mishearing > shifted > not_in_record");
  const noCons = collectNotes(SYN_FB, { accuracyOn: true, showConsistency: false });
  ok(!noCons.some((n) => n.source === "consistency"), "consistency excluded when not shown");
  ok(!collectNotes(SYN_FB, { accuracyOn: false, showConsistency: false }).some((n) => n.type === "accuracy"), "accuracy excluded when not checked");
}

// ===================== 5. clustering =====================
console.log("\n# 5. clusterMarkers / clusterTicks");
{
  const mk = (at: number, type: Marker["type"], turnIdx: number, acc: Marker["accKind"] = null): Marker =>
    ({ key: `${type}-${turnIdx}`, type, turnIdx, at, noteIds: [`${type}-${turnIdx}`], accKind: acc, filled: type !== "accuracy" || acc === "contradicts_record" });
  const merged = clusterMarkers([mk(10, "good", 1), mk(10.5, "gap", 2)], 800, 400);
  ok(merged.length === 1 && merged[0].markers.length === 2 && merged[0].turnIdx === 1, "10.0 s and 10.5 s on 800 s at 400 px merge; earliest turn kept");
  ok(clusterMarkers([mk(10, "good", 1), mk(200, "gap", 2)], 800, 400).length === 2, "10 s and 200 s do not merge");
  const at12 = clusterMarkers([mk(10, "good", 1), mk(40, "gap", 2)], 800, 400, 12);
  const at24 = clusterMarkers([mk(10, "good", 1), mk(40, "gap", 2)], 800, 400);
  ok(at12.length === 2 && at24.length === 1, "C1: 15 px apart stay apart at 12 px but merge at the default 24 px");
  const same = clusterMarkers([mk(10, "accuracy", 1, "not_in_record"), mk(10.2, "accuracy", 2, "contradicts_record"), mk(10.4, "good", 3)], 800, 400);
  ok(same.length === 1 && same[0].markers.length === 2 && same[0].markers.find((m) => m.type === "accuracy")?.accKind === "contradicts_record"
    && !!same[0].markers.find((m) => m.type === "accuracy")?.filled, "≤ 1 shape per type; a clustered accuracy marker carries its strongest kind (C6)");
  const tk = (at: number, id: string): QTick => ({ turnIdx: Math.round(at), questionId: id, label: id.toUpperCase(), name: id, priority: null, at });
  const close = clusterTicks([tk(100, "q1"), tk(102, "q2"), tk(400, "q3")], 800, 800);
  ok(close.length === 2 && !close[0].showLabel && close[0].ticks.length === 2, "ticks 2 px apart share one button and lose their label");
  const far = clusterTicks([tk(100, "q1"), tk(160, "q2")], 800, 800);
  ok(far.length === 2 && far.every((x) => x.showLabel), "ticks 60 px apart keep their labels");
  const mid = clusterTicks([tk(100, "q1"), tk(126, "q2")], 800, 800);
  ok(mid.length === 2 && mid.every((x) => !x.showLabel), "26 px apart: two buttons (≥ 24 px), no labels (< 28 px)");
}

// ===================== 6. Q ticks =====================
console.log("\n# 6. Q ticks");
{
  const tl = buildTimeline({ turns: SYN, audio: null, delivery: null, notes: [], asked: [{ turn_idx: 2, question_id: "q2" }, { turn_idx: 0, question_id: "q1" }, { turn_idx: 99, question_id: "q3" }], questions: SYN_Q });
  ok(tl.ticks.length === 2 && tl.ticks[0].label === "Q1" && tl.ticks[1].label === "Q2" && tl.ticks[1].name === "Ownership" && tl.ticks[1].priority === "optional", "synthetic: plan-id labels, names and priority from questions, unpositioned dropped");
  const fallback = buildTimeline({ turns: SYN, audio: null, delivery: null, notes: [], asked: undefined, questions: SYN_Q });
  ok(fallback.ticks.length === 0, "asked absent → no ticks");
  const drill = listSessions().find((li) => !!li.drill_of);
  if (!drill) console.log("SKIP  drill session (none on disk)");
  else {
    const d = buildSessionDetail(getSession(drill.id)!);
    ok(d.asked === null || d.asked === undefined || d.feedback !== null, `drill ${drill.id}: asked is null (no notes)`, String(d.asked === null));
  }
}

// ===================== 7. filters =====================
console.log("\n# 7. Filters");
{
  const notes = collectNotes(SYN_FB, { accuracyOn: true, showConsistency: true });
  const all = visibleRows(SYN, notes, "all");
  ok([...all.turns.values()].every((v) => v === "shown") && all.header.length === 1, "synthetic All: every row shown, null-turn gap in the header");
  const good = visibleRows(SYN, notes, "good");
  ok(good.turns.get(1) === "shown" && good.turns.get(0) === "context" && good.turns.get(5) === "shown" && good.turns.get(4) === "context" && good.turns.get(2) === "hidden", "synthetic Went well: cited rows shown, asking turns as context, the rest hidden");
  ok(good.header.length === 0 && visibleRows(SYN, notes, "gap").header.length === 1, "null-turn gap only in the All and Gaps headers");
  const sum = visibleRows(SYN, notes, "summary");
  ok(sum.turns.size === SYN.length && [...sum.turns.values()].every((v) => v === "hidden") && [...sum.notes.values()].every((v) => !v), "Summary hides every row and card (kept in the model)");
}

// ===================== 8. followTarget =====================
console.log("\n# 8. followTarget");
{
  const notes = collectNotes(SYN_FB, { accuracyOn: true, showConsistency: true });
  const tl = buildTimeline({ turns: SYN, audio: null, delivery: null, notes, asked: null, questions: null });
  ok(followTarget(visibleRows(SYN, notes, "all"), tl.starts, 20) === 3, "synthetic All: position inside turn 3 → row 3");
  ok(followTarget(visibleRows(SYN, notes, "gap"), tl.starts, 40) === 3, "synthetic Gaps: the last gap row starting ≤ position");
  ok(followTarget(visibleRows(SYN, notes, "summary"), tl.starts, 40) === null, "Summary → null");
}

// ===================== 9. longest answer =====================
console.log("\n# 9. Longest answer");
{
  type QS = ReturnType<typeof quickStats> & { longestWhy?: "no_answers" | "not_measured" | null };
  const stub = (delivery: DeliveryMetrics | null): SessionDetail => ({
    session: { id: "x", created_at: iso(0), updated_at: iso(0), input: {} as Session["input"], title: "", status: "done", error: null, mode: "web", conversation_id: null, started_at: null, ended_at: null, plan_summary: null, outcome: null, transcript_source: null, phonic_deleted: false },
    feedback_markdown: null, transcript: null, feedback: null, delivery, feedback_meta: null, questions: null, basis: null,
  });
  const nm = quickStats(stub(null), new Map()) as QS;
  if (!("longestWhy" in nm)) wait("quickStats.longestWhy not in derive.ts yet (parallel Sonnet builder)");
  else {
    ok(nm.longest === null && nm.longestWhy === "not_measured", "stub with delivery null → not_measured");
    const z = quickStats(stub({ answers: [], talk_ratio: 1, candidate_interruptions: null, interruptions_both_directions: null, hedges: {}, call_minutes: null }), new Map()) as QS;
    ok(z.answers === 0 && z.longest === null && z.longestWhy === "no_answers", "stub with 0 answers → no_answers");
  }
  let scanned = 0, differ = 0, stuck = 0;
  for (const li of listSessions()) {
    const s = getSession(li.id);
    if (!s || s.drill) continue;
    const stored = readJsonArtifact<DeliveryMetrics>(li.id, "delivery.json");
    const d = buildSessionDetail(s);
    if (!d.delivery) continue;
    scanned++;
    if (stored && stored.answers.length !== d.delivery.answers.length) { differ++; console.log(`      recount ${li.id}: stored ${stored.answers.length} → ${d.delivery.answers.length}`); }
    if (d.delivery.answers.length === 0) {
      const plan = readJsonArtifact<Parameters<typeof computeDelivery>[1]>(li.id, "plan.json");
      if (plan && d.transcript) {
        try {
          const fresh = computeDelivery(d.transcript, plan, { candidate_interruptions: null, interruptions_both_directions: null, call_minutes: null });
          if (fresh.answers.length > 0) { stuck++; console.log(`      stuck at 0 ${li.id}: recount ${fresh.answers.length}`); }
        } catch { /* plan without questions */ }
      }
    }
  }
  ok(stuck === 0, "no session stays at 0 answers when a recount gives more", `${scanned} scanned, ${differ} differ from delivery.json`);
}

// ===================== 10. static scans =====================
console.log("\n# 10. Static scans");
function walk(d: string, out: string[] = []): string[] {
  if (!fs.existsSync(d)) return out;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
}
const rel = (f: string) => path.relative(repo, f);
const fbDir = path.join(repo, "web/src/views/feedback");
const fbSrc = walk(fbDir).filter((f) => /\.(tsx?|ts)$/.test(f));
const PLAYBACK = path.join(fbDir, "player/playback.tsx");
{
  const audioTag = fbSrc.filter((f) => fs.readFileSync(f, "utf8").includes("<audio"));
  ok(audioTag.length === 1 && audioTag[0] === PLAYBACK, "`<audio` in exactly one file under feedback/ (player/playback.tsx)", audioTag.map(rel).join(", "));
  const writers = fbSrc.filter((f) => f !== PLAYBACK && /\.currentTime\s*=(?!=)|\.play\(|\.pause\(|\.playbackRate\s*=(?!=)|\.volume\s*=(?!=)|\.muted\s*=(?!=)/.test(fs.readFileSync(f, "utf8")));
  ok(writers.length === 0, ".currentTime =, .play(, .pause(, playbackRate/volume/muted writes only in player/playback.tsx", writers.map(rel).join(", "));
  const importsPlayback = fs.readFileSync(path.join(fbDir, "review/model.ts"), "utf8").match(/from\s+"([^"]+)"/g) ?? [];
  ok(importsPlayback.every((m) => m.includes("server/types.ts") || m.includes("audioSync.ts")), "review/model.ts imports types and audioSync.ts only", String(importsPlayback.length));
}
const NAMED = "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen".split(" ");
const NAMED_SET = new Set(NAMED);
function colourHits(css: string): string[] {
  const out: string[] = [];
  const body = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const decl of body.matchAll(/(?:^|[;{])\s*(--?[\w-]+|[a-z-]+)\s*:\s*([^;{}]+)/g)) {
    const v = decl[2];
    if (/#[0-9a-fA-F]{3,8}\b/.test(v)) out.push(`hex in ${decl[1]}`);
    if (/\b(rgba?|hsla?)\(/.test(v)) out.push(`rgb/hsl in ${decl[1]}`);
    for (const tok of v.match(/-?-?[a-zA-Z][\w-]*/g) ?? []) if (NAMED_SET.has(tok.toLowerCase())) out.push(`${tok} in ${decl[1]}`);
  }
  return out;
}
{
  const cssFiles = [
    path.join(repo, "web/src/views/feedback.css"),
    ...walk(fbDir).filter((f) => f.endsWith(".css")),
    ...walk(path.join(repo, "web/src/components/stats")).filter((f) => f.endsWith(".css")),
  ];
  const bad = cssFiles.flatMap((f) => colourHits(fs.readFileSync(f, "utf8")).map((h) => `${rel(f)}: ${h}`));
  ok(bad.length === 0, "no hex, rgb(, hsl( or named colour in feedback.css, feedback/**/*.css, stats/*.css", bad.slice(0, 6).join("; ") || `${cssFiles.length} files`);
  const styles = fs.readFileSync(path.join(repo, "web/src/styles.css"), "utf8");
  const cut = styles.indexOf("end of tokens");
  ok(cut > 0, "styles.css has the end-of-tokens marker");
  const below = cut > 0 ? styles.slice(styles.indexOf("\n", cut)) : styles;
  const hexBelow = (below.replace(/\/\*[\s\S]*?\*\//g, "").match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).length;
  const rgbBelow = (below.replace(/\/\*[\s\S]*?\*\//g, "").match(/\b(rgba?|hsla?)\(/g) ?? []).length;
  ok(hexBelow === 0 && rgbBelow === 0, "styles.css: no hex, rgb( or hsl( below the end-of-tokens marker", `${hexBelow} hex, ${rgbBelow} rgb/hsl`);
  const newCss = [
    path.join(fbDir, "player/player.css"), path.join(fbDir, "review/review.css"), path.join(fbDir, "summary.css"),
    path.join(repo, "web/src/components/stats/stats.css"),
  ];
  const noRm: string[] = [];
  for (const f of newCss) {
    if (!fs.existsSync(f)) { console.log(`      (not there yet: ${rel(f)})`); continue; }
    const c = fs.readFileSync(f, "utf8");
    if (/\b(transition|animation)\s*:/.test(c) && !c.includes("prefers-reduced-motion")) noRm.push(rel(f));
  }
  ok(noRm.length === 0, "every new CSS file with transition/animation has a prefers-reduced-motion block", noRm.join(", "));
}

// ===================== 11. contrast =====================
console.log("\n# 11. Contrast");
{
  const styles = fs.readFileSync(path.join(repo, "web/src/styles.css"), "utf8");
  const block = (start: number): Record<string, string> => {
    const open = styles.indexOf("{", start);
    let depth = 0, end = open;
    for (let k = open; k < styles.length; k++) {
      if (styles[k] === "{") depth++;
      else if (styles[k] === "}") { depth--; if (depth === 0) { end = k; break; } }
    }
    const out: Record<string, string> = {};
    for (const m of styles.slice(open + 1, end).matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/g)) out[m[1]] = m[2].toLowerCase();
    return out;
  };
  const light = block(styles.indexOf(":root {"));
  const darkMedia = block(styles.indexOf(":root:not([data-theme=\"light\"])"));
  const darkAttr = block(styles.indexOf(":root[data-theme=\"dark\"]"));
  ok(Object.keys(light).length >= 14 && eq(darkMedia, darkAttr), "the two dark blocks are identical value for value", `${Object.keys(darkMedia).length} tokens`);
  const lum = (hex: string) => {
    const c = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const pairs: Array<[string, string, number]> = [
    ["--text", "--surface", 4.5],
    ["--text-muted", "--surface", 4.5], ["--text-muted", "--surface-2", 4.5], ["--text-muted", "--bg", 4.5],
    ["--accent-contrast", "--accent", 4.5], ["--accent", "--surface", 4.5], ["--accent", "--bg", 4.5],
    ["--success", "--surface", 4.5], ["--success", "--surface-2", 3], ["--warning", "--surface", 4.5], ["--warning", "--surface-2", 3],
    ["--danger", "--surface", 4.5], ["--danger", "--surface-2", 3], ["--info", "--surface", 4.5], ["--info", "--surface-2", 3],
    ["--accent", "--surface-2", 3], ["--mark-muted", "--surface-2", 3], ["--text", "--surface-2", 3],
    ["--danger-contrast", "--danger", 4.5],
  ];
  for (const [theme, t] of [["light", light], ["dark", darkMedia]] as const) {
    const bad: string[] = [];
    for (const [fg, bg, need] of pairs) {
      if (!t[fg] || !t[bg]) { bad.push(`${fg}/${bg} missing`); continue; }
      const r = ratio(t[fg], t[bg]);
      if (r < need) bad.push(`${fg} on ${bg} ${r.toFixed(2)} < ${need}`);
    }
    ok(bad.length === 0, `${theme}: every Gate 21 pair passes (4.5 text, 3 marks), --danger-contrast on --danger`, bad.join("; ") || `${pairs.length} pairs`);
  }
}

console.log(fails ? `\n${fails} check(s) FAILED${pending ? `, ${pending} waiting on parallel builders` : ""}` : `\nall review-player checks passed${pending ? ` (${pending} waiting on parallel builders)` : ""}`);
process.exit(fails ? 1 : 0);
