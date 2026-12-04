// pnpm exec tsx scripts/smoke-rep.ts   (docs/plans/generic-drills.md §8.2; $0 Phonic, two or three `claude -p` calls)
// In-process, no server and no HTTP. Two takes of core-influence-no-authority with invented transcripts: take 1 must be
// reviewed as a first-take check, take 2 compared with take 1 (improved or partly, no drift). Runs in a temporary data
// dir (Gate 20) with KEEP_CALL_AUDIO=0, and the sessions have no conversation_id, so flows' transcript step uses the
// browser copy and audio.startCapture returns before any network call (checked in server/audio.ts: it needs a
// conversation_id). If flows.ts does not yet route reps to finishRep (the orchestrator seam), finishRep is called
// directly instead of startFinish, so a rep never runs the interview notes pass.
// Prints modes, verdicts, counts and ms only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
process.env.KEEP_CALL_AUDIO = "0";
import { config } from "../server/config.ts";
import type { ClientTranscriptPayload, Plan, RepResult, Turn } from "../server/types.ts";
import { deleteSessionDir, getSession, listSessions, readJsonArtifact, updateSession, writeArtifact } from "../server/store.ts";
import { computeDelivery } from "../server/feedback.ts";
import { createRep } from "../server/rep.ts";
import { finishRep } from "../server/rep-review.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-rep-"));
(config as { dataDir: string }).dataDir = tmp;
const ITEM = "core-influence-no-authority";
const QUESTION = "Tell me about a time you influenced a decision without having authority over the people involved.";
const seam = fs.readFileSync(path.join(repo, "server/flows.ts"), "utf8").includes("finishRep");

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}

function turns(answer: string, reply: string): Turn[] {
  const t0 = Date.now() - 5 * 60_000;
  const rows: Array<[Turn["role"], string, number]> = [
    ["assistant", "Hi there, I'm Michelle Ortiz. Ready for one quick question?", 3000],
    ["user", "Yes, ready.", 1000],
    ["assistant", `Okay. ${QUESTION}`, 6000],
    ["user", answer, 30_000],
    ["assistant", "What changed in the decision because of you?", 3000],
    ["user", reply, 12_000],
    ["assistant", "Thanks, that's all for this one.", 2000],
  ];
  let at = t0;
  return rows.map(([role, text, d], idx) => { const t: Turn = { idx, role, text, started_at: new Date(at).toISOString(), duration_ms: d, source: "client" }; at += d + 1500; return t; });
}

const VAGUE = turns(
  "So we had a situation where the team wanted to change how we planned releases, and we talked about it a lot in different meetings with other groups. We got everyone together and we agreed on a new approach in the end, and it worked out well for everyone involved, and people were happy with the way we did it.",
  "I think we just kept talking until people agreed with the plan, and then we moved forward together as a group.",
);
const STRONG = turns(
  "At my last company I wanted the payments team to delay a launch, but I had no authority over them. I pulled the failed checkout data from our pilot, showed their lead that one in ten checkouts failed on older phones, and proposed a two-week fix first. I decided to bring their own support tickets to the meeting.",
  "Their lead agreed to the two-week delay, and after the fix failed checkouts on older phones dropped from ten percent to two percent.",
);

async function take(label: string, t: Turn[]): Promise<{ id: string; result: RepResult | null; ms: number }> {
  const { id } = createRep({ item_id: ITEM, voice_id: "michelle" });
  const payload: ClientTranscriptPayload = { turns: t, interrupted_count: 0, conversation_id: null, close_code: 1000 };
  writeArtifact(id, "transcript.client.json", payload);
  updateSession(id, { status: "live", mode: "web", started_at: t[0].started_at, transcript_source: "client", conversation_id: null });
  const t0 = Date.now();
  if (seam) {
    const { startFinish } = await import("../server/flows.ts");
    startFinish(id);
    while (Date.now() - t0 < 180_000) {
      const s = getSession(id);
      if (s?.status === "done" || s?.status === "error") break;
      await new Promise((r) => setTimeout(r, 1000));
    }
  } else {
    const plan = readJsonArtifact<Plan>(id, "plan.json")!;
    const delivery = computeDelivery(t, plan, { candidate_interruptions: 0, interruptions_both_directions: null, call_minutes: null });
    writeArtifact(id, "delivery.json", delivery);
    updateSession(id, { status: "analyzing" });
    try { await finishRep(getSession(id)!, t, delivery, (fn) => fn()); } catch (e) { updateSession(id, { status: "error", error: { stage: "feedback", message: (e as Error).message } }); }
  }
  const ms = Date.now() - t0;
  const s = getSession(id);
  const result = readJsonArtifact<RepResult>(id, "rep_result.json");
  console.log(`      ${label}: status=${s?.status} mode=${result?.mode ?? "-"} target_met=${result?.check?.target_met ?? result?.compare?.target_met?.after ?? "-"} verdict=${result?.compare?.verdict ?? "-"} points=${result?.check?.points.length ?? "-"} deltas=${result?.compare?.deltas.length ?? "-"} removed=${result?.check?.removed_count ?? result?.compare?.removed_count ?? "-"} words=${result?.answer.words ?? "-"} drift=${result?.question_drift ?? "-"} ms=${ms}`);
  return { id, result, ms };
}

const ids: string[] = [];
try {
  console.log(`# smoke-rep (${seam ? "through flows.startFinish" : "flows seam not in yet: finishRep called directly"}; temporary data dir; $0 Phonic)`);
  const a = await take("take 1", VAGUE);
  ids.push(a.id);
  ok(getSession(a.id)?.status === "done" && a.result?.mode === "check", "take 1 is reviewed as a first-take check");
  const b = await take("take 2", STRONG);
  ids.push(b.id);
  ok(getSession(b.id)?.status === "done" && b.result?.mode === "compare" && b.result.compared_with === a.id, "take 2 is compared with take 1");
  ok(!!b.result?.compare && ["improved", "partly"].includes(b.result.compare.verdict), "verdict improved or partly", b.result?.compare?.verdict ?? "-");
  ok(b.result?.question_drift === false, "no question drift");
} finally {
  for (const id of ids) deleteSessionDir(id);
  const left = listSessions().length;
  fs.rmSync(tmp, { recursive: true, force: true });
  ok(left === 0 && !fs.existsSync(tmp), "both folders deleted; temporary data dir removed");
}
console.log(fails ? `\n${fails} check(s) FAILED` : "\nsmoke-rep passed");
process.exit(fails ? 1 : 0);
