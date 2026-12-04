// pnpm check:chaining (first half) — offline checks for server/sources.ts (docs/plans/round-chaining.md §11.1 items 2-3).
// Reads JOB_APPS_DIR, never writes there. Prints counts only, never resume text. No LLM, no Phonic.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "../server/config.ts";
import {
  cleanExtractedText, listResumes, pdftotextPath, profileSources, readLinkedinText, readProfilePath,
  readResumeText, renderResumeJson, setPdftotextCandidates,
} from "../server/sources.ts";

let fails = 0;
function ok(cond: boolean, label: string, extra = ""): void {
  console.log(`${cond ? "PASS" : "FAIL"}  ${label}${extra ? `  (${extra})` : ""}`);
  if (!cond) fails++;
}
async function rejects(fn: () => unknown, label: string): Promise<void> {
  try { await fn(); ok(false, `${label} refused`); } catch { ok(true, `${label} refused`); }
}

const J = config.jobAppsDir;
if (!J) { console.log("SKIP  JOB_APPS_DIR not set"); process.exit(0); }

const marker = path.join(os.tmpdir(), `check-sources-marker-${process.pid}`);
fs.writeFileSync(marker, "");
await new Promise((r) => setTimeout(r, 1100));

const EMAIL = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i;
const URL_ = /https?:\/\/|www\./i;
const phone10to15 = (t: string) => [...t.matchAll(/\+?\d[\d\s().-]{7,}\d/g)].some((m) => {
  const d = m[0].replace(/\D/g, "").length;
  return d >= 10 && d <= 15 && !/^(19|20)\d{2}\D+(19|20)\d{2}$/.test(m[0].trim());
});

// ----- 2. listing -----
const items = listResumes();
ok(items.length >= 11, "listResumes returns at least the 11 resumes present at gate time (the folder grows)", String(items.length));
const forbidden = /_base|_analysis|_archive|_build|_submitted|\.cover\.json|cover[- ]?letter/i;
ok(items.every((i) => !forbidden.test(i.id) && !forbidden.test(i.label)), "no base, analysis, archive, build, submitted, cover files");
ok(items.every((i) => /^(json|pdf):/.test(i.id)), "ids are json:/pdf:");

// ----- JSON rendering keeps no meta, name, contact or maps_to -----
const dir = path.join(J, "04-tailored-resumes", "_content");
let rendered = 0;
let leaks = 0;
const strings = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, out));
  return out;
};
for (const it of items.filter((i) => i.format === "json")) {
  const name = it.id.slice(5);
  const data = JSON.parse(fs.readFileSync(readProfilePath("resume_json", name), "utf8")) as Record<string, any>;
  const text = renderResumeJson(data);
  const banned = [...strings(data.meta), ...strings(data.name), ...strings(data.contact), ...strings(data.summary_maps_to)];
  for (const sk of data.skills ?? []) banned.push(...strings(sk?.maps_to));
  for (const job of data.experience ?? []) for (const r of job.roles ?? []) for (const b of r.bullets ?? []) banned.push(...strings(b?.maps_to));
  // A hidden-field string that the resume also states in its own visible text (e.g. the target role in the summary) is not a leak.
  const visible = [...strings(data.summary), ...strings(data.section_titles)];
  for (const job of data.experience ?? []) { visible.push(...strings(job?.company), ...strings(job?.title)); for (const r of job.roles ?? []) { visible.push(...strings(r?.title)); for (const bl of r.bullets ?? []) visible.push(...strings(bl?.text ?? bl)); } }
  for (const sk of data.skills ?? []) visible.push(...strings(sk?.name ?? sk?.items ?? sk));
  const shown = visible.join("\n");
  const hit = banned.some((b) => b.trim().length >= 14 && text.includes(b.trim()) && !shown.includes(b.trim()));
  if (hit || EMAIL.test(text) || URL_.test(text)) leaks++;
  const viaApi = await readResumeText(it.id);
  if (viaApi.text !== text) leaks++;
  rendered++;
}
const jsonCount = items.filter((i) => i.format === "json").length;
ok(rendered === jsonCount && rendered >= 9 && leaks === 0, "rendered JSON has no meta/name/contact/maps_to, email or URL", `${rendered} files, ${leaks} leaks`);
ok(renderResumeJson({ unknown: 1, experience: [{ roles: [{}] }], skills: [{}], education: [] }) !== undefined, "renderer tolerates missing keys");
ok(renderResumeJson(null) === "" && renderResumeJson({ summary: "x" }) === "", "renderer tolerates odd shapes");
void dir;

// ----- PDF cleaning -----
const cleaned = cleanExtractedText("Role\n2019 - 2023\n(555) 123-4567\n+1 555 123 4567\nname@example.com\nhttps://x.example/y\nwww.x.example\nlinkedin.com/in/x\nsome-handle (LinkedIn)\nPage 1 of 4\nContact\nShipped the thing\n");
ok(cleaned.split("\n").includes("2019 - 2023"), "year range line kept");
ok(!/555/.test(cleaned) && !/@|http|www|linkedin|Page 1|Contact|\(LinkedIn\)/i.test(cleaned) && cleaned.includes("Shipped the thing"), "phone, email, URL, label and page lines dropped");

// ----- real PDF resumes and LinkedIn -----
const pdfs = items.filter((i) => i.format === "pdf");
for (const p of pdfs) {
  const r = await readResumeText(p.id);
  ok(r.text.length > 200 && r.text.length <= 12_000 && !EMAIL.test(r.text) && !URL_.test(r.text) && !phone10to15(r.text), "PDF resume cleaned", `${r.text.length} chars`);
}
const ps = profileSources();
if (ps.linkedin?.available) {
  const li = await readLinkedinText();
  ok(!!li && li.text.length > 500 && li.text.length <= 12_000 && !EMAIL.test(li.text) && !URL_.test(li.text) && !phone10to15(li.text), "LinkedIn text cleaned, capped", `${li?.text.length} chars`);
} else {
  console.log(`NOTE  LinkedIn unavailable (${ps.linkedin ? ps.linkedin.reason : "no file"})`);
}

// ----- refusals -----
const refused = [
  "json:../x", "json:_base-2026-11-09.content.json", "pdf:../01-profile/reference-resume-2023.pdf", "pdf:_submitted/x.pdf",
  "pdf:2026-11-21-fernscale-pm-platform-projects-cover-letter.pdf", "pdf:a\0b.pdf", "json:2026-11-21-fernscale-pm-platform-projects.cover.json",
  "pdf:Alex-Example - Fernscale-PM Platform Projects - Cover Letter.pdf", "txt:x", "pdf:.hidden.pdf",
];
for (const id of refused) await rejects(() => readResumeText(id), `readResumeText(${JSON.stringify(id).slice(0, 40)})`);
await rejects(() => readProfilePath("linkedin_pdf", "reference-resume-2023.pdf"), "linkedin rule refuses reference resume");
await rejects(() => readProfilePath("resume_json", "2026-11-21-x.content.json/../../x"), "traversal in name");

// symlink pointing out of its directory (temp tree, root overridden)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "check-sources-"));
try {
  fs.mkdirSync(path.join(tmp, "04-tailored-resumes", "_content"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "elsewhere"));
  fs.writeFileSync(path.join(tmp, "elsewhere", "secret.json"), "{}");
  fs.writeFileSync(path.join(tmp, "04-tailored-resumes", "_content", "2026-01-01-real.content.json"), "{}");
  fs.symlinkSync(path.join(tmp, "elsewhere", "secret.json"), path.join(tmp, "04-tailored-resumes", "_content", "2026-01-01-link.content.json"));
  ok(typeof readProfilePath("resume_json", "2026-01-01-real.content.json", tmp) === "string", "temp tree: regular file accepted");
  await rejects(() => readProfilePath("resume_json", "2026-01-01-link.content.json", tmp), "temp tree: symlink out of directory");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ----- pdftotext missing -----
const had = pdftotextPath();
setPdftotextCandidates(["/nonexistent/pdftotext"]);
try {
  const noBin = listResumes();
  ok(noBin.filter((i) => i.format === "pdf").every((i) => !i.available) && noBin.filter((i) => i.format === "json").every((i) => i.available), "pdftotext missing: PDF items unavailable, JSON fine");
  const lp = profileSources().linkedin;
  ok(lp === null || lp.available === false, "pdftotext missing: LinkedIn unavailable");
  if (pdfs[0]) await rejects(() => readResumeText(pdfs[0].id), "pdftotext missing: PDF read refused (no throw out of the process)");
} finally {
  setPdftotextCandidates(null);
}
ok(pdftotextPath() === had, "pdftotext path restored", had ?? "none");

// ----- 3. no writes -----
let changed = "?";
try {
  changed = execFileSync("/usr/bin/find", [J, "-newer", marker, "-not", "-type", "d"], { encoding: "utf8" }).trim();
} catch { changed = "find failed"; }
ok(changed === "", "JOB_APPS_DIR untouched since the run began", changed ? `${changed.split("\n").length} changed` : "0 changed");
fs.rmSync(marker, { force: true });

console.log(fails ? `\n${fails} check(s) FAILED` : "\nall source checks passed");
process.exit(fails ? 1 : 0);
