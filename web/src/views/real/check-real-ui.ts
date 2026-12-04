// Pure check of views/real/form.ts (consent gating, hide-names limits, no file name in the meta, company-or-listing).
// Run: pnpm exec tsx web/src/views/real/check-real-ui.ts
import {
  buildMeta, canSubmit, emptyForm, fileKind, fileProblem, formProblems, isSwappedError, MAX_BYTES, parseHideNames,
  TRANSCRIPT_MAX_BYTES, transcriptType, uploadErrorMessage,
} from "./form.ts";
import type { RealFormState } from "./form.ts";

let failed = 0;
const check = (name: string, ok: boolean) => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
};

const good = (): RealFormState => ({
  ...emptyForm("recruiter"),
  file: { size: 5 * 1024 * 1024, type: "audio/mp4" },
  company: "Acme", date: "2026-11-20", recordingConsent: true, claudeConsent: true,
});

// consent gating
check("valid form can submit", canSubmit(good()));
check("no recording consent blocks", !canSubmit({ ...good(), recordingConsent: false }) && buildMeta({ ...good(), recordingConsent: false }) === null);
check("no Claude consent blocks", !canSubmit({ ...good(), claudeConsent: false }) && buildMeta({ ...good(), claudeConsent: false }) === null);
const meta = buildMeta(good());
check("meta carries both consents as true", meta?.recording_consent === true && meta?.claude_consent === true);
check("career check defaults off and is sent as a boolean", meta?.check_against_career_history === false);

// no file name, ever
const withName = { ...good(), file: { size: 1000, type: "audio/mp4", name: "Acme final round - Priya.m4a" } } as RealFormState;
const metaJson = JSON.stringify(buildMeta(withName) ?? {});
check("buildMeta never includes a file name", !/name|m4a|Priya/i.test(metaJson));
check("meta keys are only the contract's", Object.keys(meta ?? {}).every((k) => ["real_round", "real_date", "check_against_career_history", "recording_consent", "claude_consent", "company", "role", "jd_id", "interviewer_title", "hide_names", "channel_split"].includes(k)));

// company or listing
check("neither listing nor company blocks", !canSubmit({ ...good(), company: "  " }));
check("a saved listing is enough", canSubmit({ ...good(), company: "", jdId: "jd-1" }) && buildMeta({ ...good(), company: "", jdId: "jd-1" })?.jd_id === "jd-1");
const both = buildMeta({ ...good(), jdId: "jd-1", company: "Acme", role: "PM" });
check("a listing wins; company and role are not sent with it", both?.jd_id === "jd-1" && both.company === undefined && both.role === undefined);

// hide names
check("parses commas, trims, drops empties and repeats", JSON.stringify(parseHideNames(" Priya, marcus ,, PRIYA;Jo-Ann ").names) === JSON.stringify(["Priya", "marcus", "Jo-Ann"]));
check("no names is fine and sends no hide_names", parseHideNames("").problem === null && meta?.hide_names === undefined);
check("8 names is the limit", parseHideNames("aa,bb,cc,dd,ee,ff,gg,hh").problem === null && parseHideNames("aa,bb,cc,dd,ee,ff,gg,hh,ii").problem !== null);
check("1 letter name is refused", parseHideNames("A, Bob").problem !== null && !canSubmit({ ...good(), hideNames: "A, Bob" }));
check("41 letter name is refused", parseHideNames("x".repeat(41)).problem !== null && parseHideNames("x".repeat(40)).problem === null);
check("names reach the meta", JSON.stringify(buildMeta({ ...good(), hideNames: "Priya, Marcus" })?.hide_names) === JSON.stringify(["Priya", "Marcus"]));

// file checks
check("no file blocks", formProblems({ ...good(), file: null })[0] === "Choose the recording or transcript.");
check("512 MB is allowed, one byte over is not", fileProblem({ size: MAX_BYTES, type: "audio/mp4" }) === null && fileProblem({ size: MAX_BYTES + 1, type: "audio/mp4" }) !== null);
check("empty file is refused", fileProblem({ size: 0, type: "audio/mp4" }) !== null);
check("a pdf is refused, unknown type is allowed", fileProblem({ size: 10, type: "application/pdf" }) !== null && fileProblem({ size: 10, type: "" }) === null && fileProblem({ size: 10, type: "video/mp4" }) === null);
// Phase 5: transcript files
check("fileKind: .vtt/.srt/.txt and text types are transcripts", fileKind("a.VTT", "") === "transcript" && fileKind("b.srt", "application/x-subrip") === "transcript" && fileKind("c.txt", "text/plain") === "transcript" && fileKind("d.m4a", "audio/mp4") === "audio");
check("transcriptType: vtt keeps text/vtt, others text/plain", transcriptType("x.vtt") === "text/vtt" && transcriptType("x.srt") === "text/plain");
const tfile = { size: 5000, type: "text/plain", kind: "transcript" as const };
check("a transcript needs no recording consent", canSubmit({ ...good(), file: tfile, recordingConsent: false }));
check("a transcript still needs the Claude consent", !canSubmit({ ...good(), file: tfile, claudeConsent: false }));
const tmeta = buildMeta({ ...good(), file: tfile, recordingConsent: false, channelSplit: true });
check("transcript meta: source transcript, no recording consent, no channel split", tmeta?.source === "transcript" && tmeta.recording_consent === undefined && tmeta.channel_split === undefined && tmeta.claude_consent === true);
check("a recording's meta has no source and keeps its consent", buildMeta(good())?.source === undefined && buildMeta(good())?.recording_consent === true);
check("a transcript over 2 MB is refused, 2 MB is allowed", fileProblem({ ...tfile, size: TRANSCRIPT_MAX_BYTES + 1 }) !== null && fileProblem({ ...tfile, size: TRANSCRIPT_MAX_BYTES }) === null);

// optional fields and flags
check("channel split only sent when ticked", buildMeta(good())?.channel_split === undefined && buildMeta({ ...good(), channelSplit: true })?.channel_split === true);
check("bad date blocks", !canSubmit({ ...good(), date: "2026-02-31" }));
check("title is trimmed and optional", buildMeta({ ...good(), title: "  VP Product " })?.interviewer_title === "VP Product" && buildMeta(good())?.interviewer_title === undefined);

// messages and links
check("fixed error messages", ["consent_required", "no_ffmpeg", "no_transcriber", "disk_full", "too_large", "bad_content_type", "network"].every((c) => !!uploadErrorMessage(c)) && uploadErrorMessage("no_transcriber") === "Speech-to-text isn't installed on this computer." && uploadErrorMessage("zzz") === null);
check("swapped-voices error is recognised", isSwappedError("No interview questions were found. The voices may be swapped: pick your voice again.") && !isSwappedError("Claude timed out."));

if (failed) { console.log(`\n${failed} check(s) failed`); process.exit(1); }
console.log("\nAll real-ui checks passed");
