// Offline checks for the wizard's pure helpers (ui-shell-wizard.md Gate 16).
// Run: pnpm exec tsx web/src/views/setup/check-setup.ts
// Not imported by the app, so it never reaches the bundle.
import assert from "node:assert/strict";
import type { JdListItem, PhonicCleanup, SetupInput } from "../../../../server/types.ts";
import { parseHash } from "../../shell/routes.ts";
import { cleanupText, NO_REPLAY_TEXT } from "../../components/phonicCleanupText.ts";
import { parseJobLink } from "./link.ts";
import {
  buildInput, contextSummary, formatSummary, hasSourceOf, interviewerSummary, PACE_STORAGE_KEY,
  paceName, PAY_VARIANTS, payReadyText, payVariantLabel, prepOptionLabel, privacyLines, readStoredPace, RETENTION_LINE,
  RETENTION_LINE_AUTO, retentionLine, sourceSummary, storePace,
} from "./summaries.ts";
import type { SetupFormValues } from "./summaries.ts";
import {
  formFromInput, parseFromId, quickStartFrom, quickStartStep, SESSION_ID_RE,
} from "./prefill.ts";
import type { Prefill } from "./prefill.ts";
import { SESSION_ID_RE as SERVER_SESSION_ID_RE } from "../../../../server/types.ts";

let n = 0;
const check = (name: string, fn: () => void) => { fn(); n++; console.log(`ok  ${name}`); };

/** Today's Setup.tsx `submit` body before the wizard (commit 2281a20), copied verbatim with the form's
 *  closure variables read from `v`. buildInput must match it key for key, in the same key order. */
function legacySubmitInput(v: SetupFormValues): SetupInput {
  const { jd, jdText, company, role, topic, round, difficulty, length, voice, followId, shareHandoff, resumeId,
    useLinkedin, notes, prepId, share, check, careerOk, useHistory } = v;
  const profile = { linkedin: { available: v.linkedinAvailable } };
  const input: SetupInput = {
    round, difficulty, length_min: length, voice_id: voice,
    share_background_summary: share,
    check_against_career_history: careerOk && check,
    use_history: useHistory,
  };
  if (jd) input.jd_id = jd.id;
  if (jdText.trim()) input.jd_text = jdText.trim();
  if (company.trim()) input.company = company.trim();
  if (role.trim()) input.role = role.trim();
  if (topic.trim()) input.topic = topic.trim();
  if (prepId) input.prep_doc_id = prepId;
  if (followId) { input.follow_up_of = followId; input.share_handoff = shareHandoff; }
  if (resumeId) input.resume_id = resumeId;
  if (useLinkedin && profile?.linkedin?.available) input.use_linkedin = true;
  if (notes.trim()) input.interviewer_notes = notes.trim();
  return input;
}

const BASE: SetupFormValues = {
  jd: null, jdText: "", company: "", role: "", topic: "",
  round: "hiring_manager", difficulty: "realistic", length: 20, voice: "nolan",
  followId: "", shareHandoff: true, resumeId: "",
  useLinkedin: false, linkedinAvailable: false, notes: "", prepId: "",
  share: true, check: true, careerOk: true, useHistory: true, level: "", pace: "normal",
};
const form = (patch: Partial<SetupFormValues>): SetupFormValues => ({ ...BASE, ...patch });

const JD: JdListItem = {
  id: "2026-11-25-acme-senior-pm-platform.md", company: "Acme", role: "Senior PM, Platform",
  date: "2026-11-25", location: "Remote", chars: 4200, jd_quality: "full", raw: false,
};
const FOLLOW_ID = "20261124-101500-ab12";

const DEFAULTS = {
  round: "hiring_manager", difficulty: "realistic", length_min: 20, voice_id: "nolan",
  share_background_summary: true, check_against_career_history: true, use_history: true,
} as const;

/** buildInput equals the expected literal, equals the legacy submit, and serialises to the same bytes. */
function same(v: SetupFormValues, expected: SetupInput) {
  const got = buildInput(v);
  assert.deepStrictEqual(got, expected);
  assert.deepStrictEqual(got, legacySubmitInput(v));
  assert.equal(JSON.stringify(got), JSON.stringify(legacySubmitInput(v)));
  for (const [k, val] of Object.entries(got)) assert.notEqual(val, undefined, `${k} is undefined`);
}

check("buildInput: topic only", () => {
  same(form({ topic: "  API platform strategy " }), { ...DEFAULTS, topic: "API platform strategy" });
});

check("buildInput: listing plus every optional field", () => {
  same(
    form({
      jd: JD, jdText: "  Full JD text\n", company: " Acme ", role: " Senior PM ", topic: " pricing ",
      round: "behavioral", difficulty: "tough", length: 30, voice: "eleanor",
      followId: FOLLOW_ID, shareHandoff: true, resumeId: "pdf:Acme PM 2026.pdf",
      useLinkedin: true, linkedinAvailable: true, notes: "  The HM is ex-Hooli  ", prepId: "acme/prep.md",
      share: true, check: true, careerOk: true, useHistory: false,
    }),
    {
      round: "behavioral", difficulty: "tough", length_min: 30, voice_id: "eleanor",
      share_background_summary: true, check_against_career_history: true, use_history: false,
      jd_id: JD.id, jd_text: "Full JD text", company: "Acme", role: "Senior PM", topic: "pricing",
      prep_doc_id: "acme/prep.md", follow_up_of: FOLLOW_ID, share_handoff: true,
      resume_id: "pdf:Acme PM 2026.pdf", use_linkedin: true, interviewer_notes: "The HM is ex-Hooli",
    },
  );
});

check("buildInput: follow-up only (no source)", () => {
  same(form({ followId: FOLLOW_ID }), { ...DEFAULTS, follow_up_of: FOLLOW_ID, share_handoff: true });
});

check("buildInput: careerOk false with check true", () => {
  same(form({ topic: "x", careerOk: false, check: true }), { ...DEFAULTS, topic: "x", check_against_career_history: false });
});

check("buildInput: LinkedIn ticked but unavailable", () => {
  same(form({ topic: "x", useLinkedin: true, linkedinAvailable: false }), { ...DEFAULTS, topic: "x" });
});

check("buildInput: whitespace-only text fields", () => {
  same(
    form({ jdText: "   \n\t", company: "  ", role: " ", topic: "\n", notes: "   " }),
    { ...DEFAULTS },
  );
});

check("buildInput: background summary off", () => {
  same(form({ topic: "x", share: false }), { ...DEFAULTS, topic: "x", share_background_summary: false });
});

check("buildInput: shareHandoff false", () => {
  same(form({ topic: "x", followId: FOLLOW_ID, shareHandoff: false }), {
    ...DEFAULTS, topic: "x", follow_up_of: FOLLOW_ID, share_handoff: false,
  });
});

check("buildInput: shareHandoff without a follow-up is not sent", () => {
  same(form({ topic: "x", shareHandoff: false }), { ...DEFAULTS, topic: "x" });
});

check("buildInput matches the legacy submit over a sweep of combinations", () => {
  const texts = ["", "  ", " a "];
  let count = 0;
  for (const jd of [null, JD])
    for (const jdText of texts)
      for (const company of texts)
        for (const role of texts)
          for (const followId of ["", FOLLOW_ID])
            for (const shareHandoff of [true, false])
              for (const useLinkedin of [true, false])
                for (const linkedinAvailable of [true, false])
                  for (const careerOk of [true, false])
                    for (const check of [true, false]) {
                      const v = form({
                        jd, jdText, company, role, followId, shareHandoff, useLinkedin, linkedinAvailable, careerOk, check,
                        topic: count % 3 === 0 ? " t " : "", notes: count % 4 === 0 ? " n " : "",
                        prepId: count % 5 === 0 ? "p.md" : "", resumeId: count % 7 === 0 ? "json:r" : "",
                        share: count % 2 === 0, useHistory: count % 3 !== 1,
                      });
                      assert.equal(JSON.stringify(buildInput(v)), JSON.stringify(legacySubmitInput(v)));
                      count++;
                    }
  assert.ok(count > 1000);
});

check("buildInput: no level override means no target_level key (legacy bytes)", () => {
  const got = buildInput(form({ jd: JD, notes: "n", level: "" }));
  assert.ok(!("target_level" in got));
  assert.equal(JSON.stringify(got), JSON.stringify(legacySubmitInput(form({ jd: JD, notes: "n" }))));
});

check("buildInput: a level override adds target_level as the last key", () => {
  for (const level of ["pm", "senior", "staff", "principal", "group"] as const) {
    const v = form({
      jd: JD, jdText: "t", company: "A", role: "R", topic: "x", prepId: "p.md", followId: FOLLOW_ID,
      resumeId: "r", useLinkedin: true, linkedinAvailable: true, notes: "n", level,
    });
    const got = buildInput(v);
    assert.equal(got.target_level, level);
    assert.equal(Object.keys(got).at(-1), "target_level");
    const { target_level: _t, ...rest } = got;
    assert.equal(JSON.stringify(rest), JSON.stringify(legacySubmitInput(v)));
  }
  assert.deepStrictEqual(buildInput(form({ topic: "x", level: "staff" })), { ...DEFAULTS, topic: "x", target_level: "staff" });
});

check("buildInput: ai_screen never sends follow_up_of or share_handoff", () => {
  const got = buildInput(form({ round: "ai_screen", topic: "x", followId: FOLLOW_ID, shareHandoff: true, level: "staff" }));
  assert.ok(!("follow_up_of" in got) && !("share_handoff" in got));
  assert.deepStrictEqual(got, { ...DEFAULTS, round: "ai_screen", topic: "x", target_level: "staff" });
  assert.equal(buildInput(form({ round: "behavioral", followId: FOLLOW_ID })).follow_up_of, FOLLOW_ID);
});

check("ai_screen: summaries and privacy lines ignore a stale follow-up", () => {
  const v = form({ round: "ai_screen", topic: "x", followId: FOLLOW_ID });
  const followed = { title: "t", round: "recruiter" as const, created_at: "2026-11-24T10:15:00Z" };
  assert.ok(!contextSummary(v, { followed, resume: null, prepDoc: null }).includes("Follow-up"));
  assert.ok(!privacyLines(v).planner.includes("The earlier round's transcript"));
  assert.ok(!privacyLines(v).phonic.includes("A short handoff note from the earlier round"));
  assert.equal(formatSummary(form({ round: "ai_screen" })), "AI screen · Realistic · 20 min");
});

check("formatSummary: level suffix only on an override", () => {
  assert.equal(formatSummary(form({ level: "staff" })), "Hiring manager interview · Realistic · 20 min · Staff PM bar");
  assert.equal(formatSummary(form({ level: "" })), "Hiring manager interview · Realistic · 20 min");
});

// ---------- interviewer pace (docs/plans/interviewer-pace.md §4.3) ----------

/** The legacy submit body with `pace` appended last (the only difference a non-normal pace makes). */
function sameWithPace(v: SetupFormValues, expected: SetupInput) {
  const got = buildInput(v);
  assert.deepStrictEqual(got, expected);
  assert.equal(Object.keys(got).at(-1), "pace");
  const { pace: _p, ...rest } = got;
  assert.equal(JSON.stringify(rest), JSON.stringify(legacySubmitInput(v)));
}

check("buildInput: pace slower and brisk append pace as the last key", () => {
  sameWithPace(form({ topic: "x", pace: "slower" }), { ...DEFAULTS, topic: "x", pace: "slower" });
  sameWithPace(form({ topic: "x", pace: "brisk" }), { ...DEFAULTS, topic: "x", pace: "brisk" });
});

check("buildInput: pace normal is omitted (legacy bytes)", () => {
  const v = form({ topic: "x", pace: "normal" });
  assert.ok(!("pace" in buildInput(v)));
  assert.equal(JSON.stringify(buildInput(v)), JSON.stringify(legacySubmitInput(v)));
});

check("buildInput: pace with every other optional field", () => {
  const v = form({
    jd: JD, jdText: "t", company: "A", role: "R", topic: "x", prepId: "p.md", followId: FOLLOW_ID,
    resumeId: "r", useLinkedin: true, linkedinAvailable: true, notes: "n", level: "staff",
    pace: "brisk",
  });
  const got = buildInput(v);
  assert.deepStrictEqual(Object.keys(got).slice(-2), ["target_level", "pace"]);
  assert.equal(got.pace, "brisk");
});

check("formatSummary: pace suffix only for slower and brisk", () => {
  const base = "Hiring manager interview · Realistic · 20 min";
  assert.equal(formatSummary(form({ pace: "normal" })), base);
  assert.equal(formatSummary({ round: "hiring_manager", difficulty: "realistic", length: 20 }), base);
  assert.equal(formatSummary(form({ pace: "slower" })), `${base} · Slower pace`);
  assert.equal(formatSummary(form({ pace: "brisk", level: "staff" })), `${base} · Staff PM bar · Brisk pace`);
});

check("paceName and the remembered pace (no storage in node: normal)", () => {
  assert.equal(paceName(undefined), null);
  assert.equal(paceName("normal"), null);
  assert.equal(paceName("slower"), "Slower pace");
  assert.equal(paceName("brisk"), "Brisk pace");
  const store = new Map<string, string>();
  const g = globalThis as unknown as { localStorage?: unknown };
  const had = g.localStorage;
  try {
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    assert.equal(readStoredPace(), "normal");
    storePace("brisk");
    assert.equal(readStoredPace(), "brisk");
    storePace("slower");
    assert.equal(readStoredPace(), "slower");
    storePace("normal");
    assert.equal(readStoredPace(), "normal");
    store.set(PACE_STORAGE_KEY, "garbage");
    assert.equal(readStoredPace(), "normal");
    g.localStorage = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    assert.equal(readStoredPace(), "normal");
    storePace("brisk"); // must not throw
  } finally {
    if (had === undefined) delete g.localStorage; else g.localStorage = had;
  }
});

check("privacyLines ignore pace", () => {
  assert.deepStrictEqual(privacyLines(form({ topic: "x", pace: "brisk" })), privacyLines(form({ topic: "x", pace: "normal" })));
});

// ---------- recruiter pay question and Phonic auto-delete (docs/plans/pay-rehearsal.md §2.7, Gate 24) ----------

check("buildInput: recruiter + payQuestion + autoDelete go just before pace; pace stays last", () => {
  const v = form({ round: "recruiter", topic: "x", payQuestion: "expectations", autoDelete: true, pace: "brisk" });
  const got = buildInput(v);
  assert.equal(got.pay_question, "expectations");
  assert.equal(got.phonic_auto_delete, true);
  assert.deepStrictEqual(Object.keys(got).slice(-3), ["pay_question", "phonic_auto_delete", "pace"]);
  const { pay_question: _p, phonic_auto_delete: _a, pace: _c, ...rest } = got;
  assert.equal(JSON.stringify(rest), JSON.stringify(legacySubmitInput(v)));
  assert.deepStrictEqual(
    buildInput(form({ round: "recruiter", topic: "x", payQuestion: "logistics", autoDelete: true })),
    { ...DEFAULTS, round: "recruiter", topic: "x", pay_question: "logistics", phonic_auto_delete: true },
  );
});

check("buildInput: pay_question is never sent for another round, even if a value is set", () => {
  for (const round of ["behavioral", "hiring_manager", "product_sense", "technical", "ai_screen"] as const) {
    const got = buildInput(form({ round, topic: "x", payQuestion: "expectations" }));
    assert.ok(!("pay_question" in got), round);
    assert.equal(JSON.stringify(got), JSON.stringify(legacySubmitInput(form({ round, topic: "x" }))), round);
  }
  // auto-delete is offered for other rounds, and sent only when on
  const off = form({ round: "behavioral", topic: "x", autoDelete: false });
  assert.equal(JSON.stringify(buildInput(off)), JSON.stringify(legacySubmitInput(off)));
  assert.deepStrictEqual(buildInput(form({ round: "behavioral", topic: "x", autoDelete: true })), {
    ...DEFAULTS, round: "behavioral", topic: "x", phonic_auto_delete: true,
  });
});

check("buildInput: recruiter with both toggles off is byte-identical to today's", () => {
  for (const v of [form({ round: "recruiter", topic: "x" }), form({ round: "recruiter", topic: "x", payQuestion: null, autoDelete: false })]) {
    const got = buildInput(v);
    assert.ok(!("pay_question" in got) && !("phonic_auto_delete" in got));
    assert.equal(JSON.stringify(got), JSON.stringify(legacySubmitInput(v)));
  }
  // pay question with auto-delete off: only pay_question is added
  assert.deepStrictEqual(
    buildInput(form({ round: "recruiter", topic: "x", payQuestion: "expectations", autoDelete: false })),
    { ...DEFAULTS, round: "recruiter", topic: "x", pay_question: "expectations" },
  );
});

check("formatSummary: ' · Pay question' only for a recruiter screen with the question on", () => {
  const base = "Recruiter screen · Realistic · 20 min";
  assert.equal(formatSummary(form({ round: "recruiter" })), base);
  assert.equal(formatSummary(form({ round: "recruiter", payQuestion: "current" })), `${base} · Pay question`);
  assert.equal(formatSummary(form({ round: "recruiter", payQuestion: "current", pace: "slower" })), `${base} · Slower pace · Pay question`);
  assert.equal(formatSummary(form({ round: "behavioral", payQuestion: "current" })), "Behavioral · Realistic · 20 min");
});

check("privacyLines: the new 'after' group for every session; pay lines only with the question on", () => {
  const CLAUDE = "Claude on this computer reads the transcript to write your notes.";
  const MASK = "Amounts you say are masked in the saved notes. The transcript and recording on this computer keep them.";
  const SENT1 = "One practice pay question, worded by the app. No figures, not yours and not the job's.";
  const SENT2 = "Whatever you say on the call, numbers included, is in Phonic's audio and transcript until the call is deleted.";
  const plain = privacyLines(form({ topic: "x" }));
  assert.deepStrictEqual(plain.after, [CLAUDE]);
  assert.deepStrictEqual(privacyLines(form({ round: "ai_screen", topic: "x" })).after, [CLAUDE]);
  const pay = privacyLines(form({ round: "recruiter", topic: "x", payQuestion: "expectations" }));
  assert.deepStrictEqual(pay.after, [CLAUDE, MASK]);
  assert.deepStrictEqual(pay.phonic.slice(-2), [SENT1, SENT2]);
  assert.deepStrictEqual(pay.phonic.slice(0, -2), privacyLines(form({ round: "recruiter", topic: "x" })).phonic);
  assert.deepStrictEqual(privacyLines(form({ round: "recruiter", topic: "x" })).after, [CLAUDE]);
  // a stale payQuestion on another round adds nothing
  assert.deepStrictEqual(privacyLines(form({ round: "behavioral", topic: "x", payQuestion: "expectations" })), plain);
  // auto-delete does not change the lists (only the retention line)
  assert.deepStrictEqual(privacyLines(form({ topic: "x", autoDelete: true })), plain);
  // no privacy or retention line carries a digit
  for (const v of [form({ topic: "x" }), form({ round: "recruiter", topic: "x", payQuestion: "logistics", autoDelete: true, followId: FOLLOW_ID, notes: "n" })]) {
    const p = privacyLines(v);
    for (const l of [...p.after, ...p.phonic.filter((x) => /pay question|call, numbers/.test(x))]) assert.ok(!/\d/.test(l), l);
  }
  assert.ok(!/\d/.test(retentionLine(form({ autoDelete: true }))) && !/\d/.test(retentionLine(form({ autoDelete: false }))));
});

check("retentionLine: auto-delete on and off", () => {
  assert.equal(retentionLine(form({})), RETENTION_LINE);
  assert.equal(retentionLine(form({ autoDelete: false })), RETENTION_LINE);
  const on = retentionLine(form({ autoDelete: true }));
  assert.equal(on, RETENTION_LINE_AUTO);
  assert.match(on, /^After the call, once the transcript and recording are saved here, the app deletes the call from Phonic and checks it is gone\./);
  assert.match(on, /Phonic does not say how long its backups keep data\./);
  assert.match(on, /If the recording can't be saved, the call stays on Phonic until you choose\.$/);
});

check("payReadyText: the ready-screen line", () => {
  assert.equal(payReadyText({}), null);
  assert.equal(
    payReadyText({ pay_question: "expectations", phonic_auto_delete: true }),
    "Pay question: on (what you're looking for). Delete from Phonic after the call: on.",
  );
  assert.equal(payReadyText({ pay_question: "current" }), "Pay question: on (what you make now). Delete from Phonic after the call: off.");
  assert.equal(payReadyText({ pay_question: "logistics", phonic_auto_delete: true }), "Pay question: on (notice and start date). Delete from Phonic after the call: on.");
  assert.equal(payReadyText({ phonic_auto_delete: true }), "Delete from Phonic after the call: on.");
  assert.deepStrictEqual(PAY_VARIANTS.map((p) => p.id), ["expectations", "current", "logistics"]);
  assert.equal(payVariantLabel("expectations"), "What you're looking for");
});

check("cleanupText: all five states, no id or URL", () => {
  const base: PhonicCleanup = {
    state: "waiting", trigger: "auto", reason: null, verified: false, audio_kept: true, conversations: 1, attempts: 0, at: null, message: null,
  };
  assert.equal(cleanupText(base), "Deleting from Phonic once the recording is saved…");
  assert.equal(cleanupText({ ...base, state: "deleting" }), "Deleting from Phonic…");
  assert.equal(cleanupText({ ...base, state: "deleted", verified: true }), "Deleted from Phonic (confirmed)");
  assert.equal(cleanupText({ ...base, state: "deleted", verified: false }), "Deleted from Phonic; Phonic is still finishing the removal");
  assert.equal(cleanupText({ ...base, state: "held", reason: "audio_not_saved" }), "The recording couldn't be saved, so this call is still on Phonic.");
  assert.match(cleanupText({ ...base, state: "held", reason: "no_transcript" }), /No transcript was saved/);
  assert.equal(cleanupText({ ...base, state: "failed", reason: "phonic_error", message: "Phonic is unavailable." }), "Phonic is unavailable.");
  assert.match(cleanupText({ ...base, state: "failed", reason: "phonic_error" }), /Couldn't delete this call from Phonic/);
  assert.match(NO_REPLAY_TEXT, /no replay for this call/);
});

check("hasSourceOf: the unchanged canSubmit source rule", () => {
  assert.equal(hasSourceOf(form({})), false);
  assert.equal(hasSourceOf(form({ company: "Acme" })), false);
  assert.equal(hasSourceOf(form({ company: "Acme", role: "PM" })), true);
  assert.equal(hasSourceOf(form({ jd: JD })), true);
  assert.equal(hasSourceOf(form({ jdText: " x " })), true);
  assert.equal(hasSourceOf(form({ topic: "  " })), false);
  assert.equal(hasSourceOf(form({ topic: "x" })), true);
});

check("summaries: source, format, interviewer, context", () => {
  assert.equal(
    sourceSummary(form({ jd: JD, topic: "API platform strategy" }), null),
    'Acme · Senior PM, Platform (saved listing) + Focus: "API platform strategy"',
  );
  assert.equal(sourceSummary(form({ jdText: "x".repeat(12480) }), null), "Pasted JD (12,480 characters)");
  assert.equal(sourceSummary(form({ company: "Acme", role: "PM" }), null), "Acme · PM");
  assert.equal(
    sourceSummary(form({ topic: "a".repeat(50) }), null),
    `Focus: "${"a".repeat(40)}…"`,
  );
  const followed = { title: "Acme · PM · Recruiter screen", round: "recruiter" as const, created_at: "2026-11-24T10:15:00Z" };
  assert.equal(sourceSummary(form({ followId: FOLLOW_ID }), followed), "Follow-up to Acme · PM · Recruiter screen");
  assert.equal(formatSummary(form({})), "Hiring manager interview · Realistic · 20 min");
  assert.equal(interviewerSummary(form({})), "Nolan: Confident, direct");
  const ctx = contextSummary(
    form({ followId: FOLLOW_ID, resumeId: "pdf:x", notes: "hello", share: true, useHistory: false }),
    { followed, resume: { label: "PM 2026" }, prepDoc: null },
  );
  assert.match(ctx, /^Follow-up to Recruiter screen \(.+\) · handoff shared · Resume: PM 2026 · Notes \(5 characters\) · Background summary on · Past notes off$/);
});

check("privacyLines follow the toggles (Gate 17)", () => {
  const min = privacyLines(form({ topic: "x", share: false, useHistory: false, careerOk: false }));
  assert.deepStrictEqual(min.phonic, [
    "The interview plan: company and role, a role brief and the questions.",
    "Your name, for the greeting.",
  ]);
  assert.deepStrictEqual(min.planner, ["Your topic or focus"]);
  assert.deepStrictEqual(min.local, []);
  const all = privacyLines(form({
    jd: JD, followId: FOLLOW_ID, shareHandoff: true, notes: "n", resumeId: "pdf:x", useLinkedin: true,
    linkedinAvailable: true, prepId: "p.md", share: true, careerOk: true, check: true, useHistory: true,
  }));
  assert.equal(all.phonic.length, 6);
  assert.ok(all.planner.includes("Your career history file, to write the background summary"));
  assert.ok(all.planner.includes("The earlier round's transcript"));
  assert.deepStrictEqual(all.local, ["The career-history check"]);
  const noHandoff = privacyLines(form({ topic: "x", followId: FOLLOW_ID, shareHandoff: false }));
  assert.ok(!noHandoff.phonic.includes("A short handoff note from the earlier round"));
});

// ---------- job link: #/new?jd=<listing id>[&round=] ----------

const qs = (s: string) => new URLSearchParams(s);

check("parseJobLink: jd with an optional round; bad values give no link", () => {
  assert.deepStrictEqual(parseJobLink(qs("jd=2026-11-21-acme-pm.md")), { round: null, jd: "2026-11-21-acme-pm.md" });
  assert.deepStrictEqual(parseJobLink(qs("jd=a.md&round=technical")), { round: "technical", jd: "a.md" });
  assert.equal(parseJobLink(qs("jd=a.md&round=nope"))?.round, null);
  assert.equal(parseJobLink(qs("jd=a.md&round=ai_screen"))?.round, null);
  assert.equal(parseJobLink(qs("")), null);
  assert.equal(parseJobLink(qs("company=Acme&role=PM")), null);
  assert.equal(parseJobLink(qs("jd=..%2Fx.md")), null);
  assert.equal(parseJobLink(qs(`jd=${"j".repeat(400)}`))?.jd.length, 300);
});

check("a link with params before the # is ignored (only the hash is read)", () => {
  const before = parseHash("#/new");
  assert.equal(before.name, "new");
  if (before.name === "new") assert.equal(parseJobLink(before.query), null);
  const after = parseHash("#/new?jd=a.md");
  assert.equal(after.name, "new");
  if (after.name === "new") assert.equal(parseJobLink(after.query)?.jd, "a.md");
});

check("prepOptionLabel: title and date", () => {
  assert.equal(prepOptionLabel({ id: "x.md", title: "Interview Prep: Acme", date: "2026-11-25" }), "Interview Prep: Acme (2026-11-25)");
});

// ---------- quick start: #/new?from=<sessionId> (ui-overhaul.md §7.6 L) ----------

/** The form a prefill gives, with the listing found and the career file and LinkedIn available. */
const fromPrefill = (p: Prefill): SetupFormValues => ({
  ...p.values,
  jd: p.jdId ? { ...JD, id: p.jdId } : null,
  careerOk: true, linkedinAvailable: true,
});

check("formFromInput: buildInput round trip over a sweep of wizard inputs", () => {
  let k = 0;
  const rounds = ["recruiter", "hiring_manager", "ai_screen", "technical"] as const;
  for (const round of rounds) for (const jd of [null, JD]) for (const follow of ["", FOLLOW_ID])
  for (const pay of [null, "current", "logistics"] as const) for (const pace of ["normal", "slower", "brisk"] as const)
  for (const extras of [false, true]) {
    const v = form({
      round, jd, followId: follow, payQuestion: pay, pace,
      ...(extras ? {
        jdText: " pasted ", company: " Acme ", role: "PM", topic: " pricing ", difficulty: "tough", length: 30,
        voice: "eleanor", shareHandoff: false, resumeId: "pdf:Acme.pdf", useLinkedin: true, linkedinAvailable: true,
        notes: " HM ex-Hooli ", prepId: "acme/prep.md", share: false, check: false, useHistory: false, level: "staff",
        autoDelete: true,
      } : {}),
    });
    const input = buildInput(v);
    const back = buildInput(fromPrefill(formFromInput(input)));
    assert.deepStrictEqual(back, input, JSON.stringify(input));
    assert.equal(JSON.stringify(back), JSON.stringify(input));
    k++;
  }
  assert.equal(k, 288);
});

check("formFromInput: older inputs default like the server (use_history, share_handoff true)", () => {
  const p = formFromInput({ ...DEFAULTS, use_history: undefined, topic: "x", follow_up_of: FOLLOW_ID } as SetupInput);
  assert.equal(p.values.useHistory, true);
  assert.equal(p.values.shareHandoff, true);
  assert.equal(p.values.pace, "normal");
  assert.equal(p.values.level, "");
  assert.equal(p.payOn, null);
  const rec = formFromInput({ ...DEFAULTS, round: "recruiter", topic: "x" });
  assert.equal(rec.payOn, false);   // a recruiter screen saved without the question keeps it off
  assert.equal(formFromInput({ ...DEFAULTS, round: "recruiter", topic: "x", pay_question: "current" }).payOn, true);
});

check("parseFromId: session ids only", () => {
  assert.equal(SESSION_ID_RE.source, SERVER_SESSION_ID_RE.source);
  assert.equal(parseFromId(qs("from=20261124-101500-ab12")), "20261124-101500-ab12");
  for (const bad of ["", "abc", "../x", "20261124-101500-AB12", "20261124-101500-ab12x"]) {
    assert.equal(parseFromId(qs(`from=${encodeURIComponent(bad)}`)), null, bad);
  }
  assert.equal(parseFromId(qs("jd=a.md")), null);
  const r = parseHash("#/new?from=20261124-101500-ab12");
  assert.equal(r.name, "new");
  if (r.name === "new") {
    assert.equal(parseFromId(r.query), "20261124-101500-ab12");
    assert.equal(parseJobLink(r.query), null);   // a from= link is not a job link
  }
});

check("quick start: Review for an interview session; step 1 when missing, unknown or a drill/rep/debrief", () => {
  const input: SetupInput = { ...DEFAULTS, jd_id: JD.id, round: "behavioral" };
  assert.equal(quickStartStep(quickStartFrom({ input }), true), 4);
  // missing / unknown: the fetch fails or there is no from= at all
  assert.equal(quickStartStep(quickStartFrom(null), false), 0);
  assert.equal(quickStartStep(quickStartFrom(undefined), false), 0);
  assert.equal(quickStartStep(null, true), 0);
  // drill, rep and debrief sessions never pre-fill
  for (const kind of ["drill", "rep", "debrief"] as const) {
    const s = { input, [kind]: { any: true } } as unknown as Parameters<typeof quickStartFrom>[0];
    assert.equal(quickStartFrom(s), null, kind);
    assert.equal(quickStartStep(quickStartFrom(s), true), 0, kind);
  }
  // a listing that no longer loads and no other source: step 1
  assert.equal(quickStartStep(quickStartFrom({ input }), false), 0);
  // other sources, or a follow-up alone, still open at Review
  assert.equal(quickStartStep(quickStartFrom({ input: { ...input, topic: "pricing" } }), false), 4);
  assert.equal(quickStartStep(quickStartFrom({ input: { ...DEFAULTS, company: "Acme", role: "PM" } }), false), 4);
  assert.equal(quickStartStep(quickStartFrom({ input: { ...DEFAULTS, company: "Acme" } }), false), 0);
  assert.equal(quickStartStep(quickStartFrom({ input: { ...DEFAULTS, follow_up_of: FOLLOW_ID, share_handoff: true } }), false), 4);
});

console.log(`\n${n} checks passed`);
