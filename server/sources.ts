// Read-only access to the optional jobs folder (JOB_APPS_DIR). Nothing here writes to it.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import { HttpError } from "./store.ts";
import type { JdDetail, JdListItem, PrepDocItem, ProfileSources, ResumeItem } from "./types.ts";

const MAX_BYTES = 200_000;
const STUB_LIMIT = 2500;
const RAW_STUB_LIMIT = 800;

function root(): string {
  if (!config.jobAppsDir) throw new HttpError(503, "no_job_apps_dir", "JOB_APPS_DIR is not set in .env.");
  return config.jobAppsDir;
}
const jdBase = () => path.join(root(), "03-job-descriptions");
const prepBase = () => path.join(root(), "05-interview-prep");

const bad = () => new HttpError(400, "bad_path", "That file path is not allowed.");

export function safeRead(baseDir: string, rel: string): string {
  if (typeof rel !== "string" || !rel || rel.includes("\0") || path.isAbsolute(rel)) throw bad();
  let base: string;
  try {
    base = fs.realpathSync(baseDir);
    const allowed = [jdBase(), prepBase()].map((p) => {
      try { return fs.realpathSync(p); } catch { return null; }
    });
    if (!allowed.includes(base)) throw bad();
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(404, "not_found", "File not found.");
  }
  return confinedRead(base, rel);
}

/** `base` is already a realpath. Same file checks as safeRead, without the allowed-base list (prep listing with a test root). */
function confinedRead(base: string, rel: string): string {
  if (typeof rel !== "string" || !rel || rel.includes("\0") || path.isAbsolute(rel)) throw bad();
  let full: string;
  try {
    full = fs.realpathSync(path.join(base, rel));
  } catch {
    throw new HttpError(404, "not_found", "File not found.");
  }
  if (!full.startsWith(base + path.sep)) throw bad();
  if (path.extname(full) !== ".md") throw bad();
  if (path.basename(full).startsWith("_")) throw bad();
  if (fs.statSync(full).size > MAX_BYTES) throw bad();
  return fs.readFileSync(full, "utf8");
}

function field(text: string, names: string[]): string | null {
  const head = text.split("\n").slice(0, 40);
  for (const n of names) {
    const re = new RegExp(`^-\\s*(?:\\*\\*)?${n}:(?:\\*\\*)?\\s*(.+)$`, "i");
    for (const line of head) {
      const m = re.exec(line.trim());
      if (m && m[1].trim()) return m[1].trim();
    }
  }
  return null;
}

function clean(v: string | null): string | null {
  if (!v) return null;
  let s = v.replace(/\*\*/g, "").replace(/`/g, "").trim();
  s = s.split(/ \(|; |, reports| - reports|\. /)[0].trim();
  s = s.replace(/^"|"$/g, "");
  return s.slice(0, 100) || null;
}

function parseTitle(text: string): { company: string | null; role: string | null } {
  const m = /^#\s+(.+)$/m.exec(text);
  if (!m) return { company: null, role: null };
  const t = m[1].trim();
  const parts = t.split(/\s+[—–-]\s+/);
  if (parts.length < 2) return { company: null, role: clean(t) };
  // "Company — Role" (one ATS style) or "Role — Company" (GitHub style)
  const [a, b] = [parts[0], parts.slice(1).join(" — ")];
  if (/product|manager|engineer|builder|lead|director|architect|designer/i.test(a) && !/product|manager|engineer|builder|lead|director|architect|designer/i.test(b)) {
    return { company: clean(b), role: clean(a) };
  }
  return { company: clean(a), role: clean(b) };
}

function parseDate(text: string, name: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(name);
  if (m) return m[1];
  const d = field(text, ["Date saved", "Date pulled", "Date"]);
  const m2 = d ? /\d{4}-\d{2}-\d{2}/.exec(d) : null;
  return m2 ? m2[0] : null;
}

const POINTER_RE = /Raw (?:JD|pull)[^:\n]*:[\s*]*`?([^\s`]+\.md)`?/i;

function pointerOf(text: string): string | null {
  for (const line of text.split("\n").slice(0, 30)) {
    const m = POINTER_RE.exec(line);
    if (m) return m[1];
  }
  return null;
}

/** The `- URL:` field of a JD file (header or raw pull), first http(s) link only. */
function urlOf(text: string): string | null {
  const v = field(text, ["URL"]);
  const m = v ? /https?:\/\/[^\s`<>)\]]+/.exec(v) : null;
  return m ? m[0] : null;
}

function readPointer(ptr: string): string | null {
  const rel = ptr.replace(/^03-job-descriptions\//, "");
  try {
    return safeRead(jdBase(), rel);
  } catch {
    return null;
  }
}

interface Resolved { item: JdListItem; text: string }

function resolve(id: string, text: string, raw: boolean): Resolved {
  const name = path.basename(id);
  let company = clean(field(text, ["Company"]));
  let role = clean(field(text, ["Role"]));
  const t = parseTitle(text);
  if (!company) company = t.company;
  if (!role) role = t.role;
  let body = text;
  let pointerResolved = false;
  if (!raw) {
    const ptr = pointerOf(text);
    if (ptr) {
      const rawText = readPointer(ptr);
      if (rawText) {
        body = `${text.trimEnd()}\n\n---\nFull job description text:\n\n${rawText.trim()}\n`;
        pointerResolved = true;
      }
    }
  }
  const location = clean(field(text, ["Location", "Location/workplace"]));
  const quality = pointerResolved || body.length >= (raw ? RAW_STUB_LIMIT : STUB_LIMIT) ? "full" : "stub";
  const folderDate = /_(?:linkedin|boards)-(\d{4}-\d{2}-\d{2})\//.exec(id)?.[1] ?? null;
  return {
    item: {
      id,
      company: company ?? "Unknown company",
      role: role ?? name.replace(/\.md$/, ""),
      date: parseDate(text, name) ?? folderDate,
      location,
      chars: body.length,
      jd_quality: quality,
      raw,
      url: urlOf(text),
    },
    text: body,
  };
}

function readQuiet(base: string, rel: string): string | null {
  try { return safeRead(base, rel); } catch { return null; }
}

export function listJds(opts: { q?: string; raw?: boolean }): JdListItem[] {
  const base = jdBase();
  const out: JdListItem[] = [];
  const top = fs.readdirSync(base).filter((n) => /^\d{4}-\d{2}-\d{2}-.+\.md$/.test(n)).sort().reverse();
  for (const n of top) {
    const text = readQuiet(base, n);
    if (text !== null) out.push(resolve(n, text, false).item);
  }
  if (opts.raw) {
    const dirs = fs.readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^_(linkedin|boards)-/.test(d.name))
      .map((d) => d.name).sort().reverse();
    const rawItems: JdListItem[] = [];
    const walk = (rel: string) => {
      for (const e of fs.readdirSync(path.join(base, rel), { withFileTypes: true })) {
        if (e.name.startsWith("_") && !e.isDirectory()) continue;
        const r = path.join(rel, e.name);
        if (e.isDirectory()) walk(r);
        else if (e.isFile() && e.name.endsWith(".md")) {
          const text = readQuiet(base, r);
          if (text !== null) rawItems.push(resolve(r, text, true).item);
        }
      }
    };
    for (const d of dirs) walk(d);
    out.push(...rawItems);
  }
  const q = opts.q?.trim().toLowerCase();
  return q ? out.filter((i) => `${i.company} ${i.role} ${i.id}`.toLowerCase().includes(q)) : out;
}

export function getJd(id: string): JdDetail {
  const text = safeRead(jdBase(), id);
  const raw = path.dirname(id) !== ".";
  const r = resolve(id, text, raw);
  return { item: r.item, text: r.text };
}

const prepNameOk = (n: string) => !!n && !n.startsWith("_") && !n.startsWith(".");

/** Top-level `.md` files and `.md` files one real folder deep (`<folder>/<file>.md`); no `_` or `.` names, no symlinks.
 *  `rootDir` (the jobs folder) is for tests. Ids are what readPrepDoc accepts. */
export function listPrepDocs(rootDir?: string): PrepDocItem[] {
  const baseDir = rootDir ? path.join(rootDir, "05-interview-prep") : prepBase();
  let base: string;
  let entries: fs.Dirent[];
  try {
    base = fs.realpathSync(baseDir);
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch { return []; }
  const rels: string[] = [];
  for (const e of entries) {
    if (!prepNameOk(e.name)) continue;
    if (e.isFile() && e.name.endsWith(".md")) rels.push(e.name);
    else if (e.isDirectory()) {   // a symlinked folder is not a directory entry here, so it is skipped
      let inner: fs.Dirent[];
      try { inner = fs.readdirSync(path.join(base, e.name), { withFileTypes: true }); } catch { continue; }
      for (const f of inner) {
        if (prepNameOk(f.name) && f.isFile() && f.name.endsWith(".md")) rels.push(`${e.name}/${f.name}`);
      }
    }
  }
  rels.sort((a, b) => path.basename(b).localeCompare(path.basename(a)) || a.localeCompare(b));
  const out: PrepDocItem[] = [];
  for (const rel of rels) {
    let text: string;
    try { text = confinedRead(base, rel); } catch { continue; }
    const name = path.basename(rel);
    const title = /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? name.replace(/\.md$/, "");
    out.push({ id: rel, title, date: /^(\d{4}-\d{2}-\d{2})/.exec(name)?.[1] ?? null });
  }
  return out;
}

export function readPrepDoc(id: string): string {
  const segs = typeof id === "string" ? id.split("/") : [];
  if (!segs.length || segs.length > 2 || segs.some((s) => !prepNameOk(s)) || id.includes("\\")) throw bad();
  return safeRead(prepBase(), id);
}

export function readCareerHistory(): string | null {
  if (!config.jobAppsDir) return null;
  try {
    return fs.readFileSync(path.join(config.jobAppsDir, "01-profile", "career-history.md"), "utf8");
  } catch {
    return null;
  }
}

// ---------- resumes and LinkedIn (docs/plans/round-chaining.md §3) ----------
// Read-only. Only the three rules below are readable; every check runs before a byte is opened.

const PROFILE_RULES = {
  resume_json: { dir: "04-tailored-resumes/_content", name: /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.content\.json$/, maxBytes: 100_000 },
  resume_pdf: { dir: "04-tailored-resumes", name: /^(?![_.\-])(?!.*cover[- ]?letter)[^/\\\0]+\.pdf$/i, maxBytes: 2_000_000 },
  linkedin_pdf: { dir: "01-profile", name: /^linkedin-profile-\d{4}-\d{2}-\d{2}\.pdf$/, maxBytes: 2_000_000 },
} as const;
type ProfileKind = keyof typeof PROFILE_RULES;

const TEXT_CAP = 12_000;

/** Returns the realpath of an allowed profile file, or throws HttpError (400 bad_path, 404 not_found). `rootDir` is for tests. */
export function readProfilePath(kind: ProfileKind, name: string, rootDir?: string): string {
  const rule = PROFILE_RULES[kind];
  if (typeof name !== "string" || !name || name.includes("\0") || !rule.name.test(name)) throw bad();
  const top = rootDir ?? root();
  let base: string;
  let full: string;
  try {
    base = fs.realpathSync(path.join(top, rule.dir));
    full = fs.realpathSync(path.join(base, name));
  } catch {
    throw new HttpError(404, "not_found", "File not found.");
  }
  if (path.dirname(full) !== base) throw bad();
  const st = fs.lstatSync(full);
  if (!st.isFile() || st.size > rule.maxBytes) throw bad();
  return full;
}

// ----- pdftotext -----
let pdftotextCandidates = ["/opt/homebrew/bin/pdftotext", "/usr/local/bin/pdftotext", "/usr/bin/pdftotext"];
let pdftotextCache: string | null | undefined;
/** Test hook: replace the fixed path list (null restores the default). */
export function setPdftotextCandidates(list: string[] | null): void {
  pdftotextCandidates = list ?? ["/opt/homebrew/bin/pdftotext", "/usr/local/bin/pdftotext", "/usr/bin/pdftotext"];
  pdftotextCache = undefined;
}
export function pdftotextPath(): string | null {
  if (pdftotextCache !== undefined) return pdftotextCache;
  pdftotextCache = null;
  for (const c of pdftotextCandidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK);
      pdftotextCache = c;
      break;
    } catch { /* try the next */ }
  }
  return pdftotextCache;
}

const pdfCache = new Map<string, string>();
async function pdfText(full: string, kind: string): Promise<string> {
  const bin = pdftotextPath();
  if (!bin) throw new HttpError(409, "no_pdftotext", "pdftotext is not installed, so PDF files cannot be read.");
  const st = fs.statSync(full);
  const key = `${full}|${st.mtimeMs}|${st.size}`;
  const hit = pdfCache.get(key);
  if (hit !== undefined) return hit;
  const t0 = Date.now();
  const out = await new Promise<string>((resolve, reject) => {
    execFile(bin, ["-enc", "UTF-8", "-nopgbrk", "-l", "8", full, "-"],
      { timeout: 10_000, maxBuffer: 1_000_000, env: {} },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  }).catch(() => { throw new HttpError(500, "pdf_read_failed", "Could not read that PDF."); });
  console.log(`pdftotext kind=${kind} bytes=${st.size} ms=${Date.now() - t0}`);
  pdfCache.set(key, out);
  return out;
}

// ----- cleaning -----
const EMAIL_RE = /[\w.%+-]+@[\w.-]+\.[a-z]{2,}/i;
const URL_RE = /https?:\/\/|www\.|linkedin\.com/i;
const LABEL_TAIL_RE = /\((?:LinkedIn|Mobile|Personal|Portfolio|Company|Home)\)\s*$/i;
const PHONE_RE = /\+?\d[\d\s().-]{7,}\d/g;
const YEAR_RANGE_RE = /^(19|20)\d{2}\D+(19|20)\d{2}$/;

function hasPhone(line: string): boolean {
  for (const m of line.matchAll(PHONE_RE)) {
    const digits = m[0].replace(/\D/g, "").length;
    if (digits >= 10 && digits <= 15 && !YEAR_RANGE_RE.test(m[0].trim())) return true;
  }
  return false;
}

function capAtLine(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const cut = text.slice(0, cap);
  const nl = cut.lastIndexOf("\n");
  return (nl > cap * 0.5 ? cut.slice(0, nl) : cut).trimEnd();
}

/** Drops contact lines, URLs, page markers; keeps everything else. Exported for the offline check. */
export function cleanExtractedText(raw: string): string {
  const out: string[] = [];
  for (const l of raw.replace(/\r/g, "").split("\n")) {
    const line = l.trimEnd();
    const t = line.trim();
    if (t && (EMAIL_RE.test(t) || URL_RE.test(t) || LABEL_TAIL_RE.test(t) || hasPhone(t)
      || /^Page \d+ of \d+$/i.test(t) || /^Contact$/i.test(t))) continue;
    if (!t && out.length && out[out.length - 1] === "") continue;
    out.push(t ? line : "");
  }
  return capAtLine(out.join("\n").trim(), TEXT_CAP);
}

// ----- resume JSON: keep-list renderer -----
type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const runsText = (v: unknown): string => arr(v).map((r) => (isObj(r) ? str(r.text) : typeof r === "string" ? r : "")).join("").replace(/\s+/g, " ").trim();

/** Keeps summary, skills, experience, education. Drops meta, name, contact and every maps_to. */
export function renderResumeJson(j: unknown): string {
  if (!isObj(j)) return "";
  const lines: string[] = [];
  const summary = runsText(j.summary);
  if (summary) lines.push(summary, "");
  for (const sk of arr(j.skills)) {
    if (!isObj(sk)) continue;
    const label = str(sk.label).trim();
    const text = str(sk.text).trim();
    if (label || text) lines.push(`Skills: ${label}${label && text ? ": " : ""}${text}`);
  }
  if (arr(j.skills).length) lines.push("");
  for (const job of arr(j.experience)) {
    if (!isObj(job)) continue;
    const head = `${str(job.company)}${str(job.company_rest)}`.trim();
    const dates = str(job.dates).trim();
    const ctx = str(job.context).trim();
    lines.push(`${head}${dates ? ` (${dates})` : ""}${ctx ? `: ${ctx}` : ""}`);
    for (const role of arr(job.roles)) {
      if (!isObj(role)) continue;
      const title = `${str(role.title)}${str(role.title_rest)}`.trim();
      const rd = str(role.dates).trim();
      lines.push(`${title}${rd ? ` (${rd})` : ""}`);
      const rctx = str(role.context).trim();
      if (rctx) lines.push(rctx);
      for (const b of arr(role.bullets)) {
        const t = isObj(b) ? runsText(b.runs) : "";
        if (t) lines.push(`- ${t}`);
      }
    }
    lines.push("");
  }
  for (const ed of arr(j.education)) {
    const t = Array.isArray(ed) ? runsText(ed) : isObj(ed) ? runsText(ed.runs) : str(ed);
    if (t) lines.push(t);
  }
  return capAtLine(lines.join("\n").replace(/\n{3,}/g, "\n\n").trim(), TEXT_CAP);
}

// ----- listing -----
const dateOfName = (n: string) => /^(\d{4}-\d{2}-\d{2})/.exec(n)?.[1] ?? null;
const norm = (s: string) => s.trim().toLowerCase();

interface JsonResume { name: string; full: string; data: Json; item: ResumeItem }

function jsonItem(name: string, full: string): JsonResume | null {
  let data: unknown;
  try { data = JSON.parse(fs.readFileSync(full, "utf8")); } catch { return null; }
  if (!isObj(data)) return null;
  const meta = isObj(data.meta) ? data.meta : {};
  const company = str(meta.company).trim() || null;
  const role = str(meta.role).trim() || null;
  const status = str(meta.status);
  const sent = /^SUBMITTED (\d{4}-\d{2}-\d{2})/.exec(status);
  let jd_id: string | null = null;
  const jf = str(meta.jd_file).replace(/^03-job-descriptions\//, "");
  if (jf) {
    try { jd_id = getJd(jf).item.id; } catch { jd_id = null; }
  }
  const item: ResumeItem = {
    id: `json:${name}`,
    label: company || role ? [company, role].filter(Boolean).join(" · ") : name.replace(/\.content\.json$/, ""),
    company, role,
    date: dateOfName(name),
    format: "json",
    jd_id,
    status: sent ? "sent" : /^DRAFT/.test(status) ? "draft" : "unknown",
    sent_on: sent ? sent[1] : null,
    available: true,
  };
  return { name, full, data, item };
}

function pdfItem(name: string, full: string): ResumeItem {
  let date = dateOfName(name);
  if (!date) {
    try { date = fs.statSync(full).mtime.toISOString().slice(0, 10); } catch { date = null; }
  }
  return {
    id: `pdf:${name}`,
    label: name.replace(/\.pdf$/i, ""),
    company: null, role: null, date,
    format: "pdf", jd_id: null, status: "unknown", sent_on: null,
    available: pdftotextPath() !== null,
  };
}

function safeNames(dir: string, re: RegExp): string[] {
  try {
    return fs.readdirSync(path.join(root(), dir)).filter((n) => re.test(n));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    return [];
  }
}

export function listResumes(): ResumeItem[] {
  root();
  const jsons: JsonResume[] = [];
  for (const n of safeNames(PROFILE_RULES.resume_json.dir, PROFILE_RULES.resume_json.name)) {
    try {
      const j = jsonItem(n, readProfilePath("resume_json", n));
      if (j) jsons.push(j);
    } catch { /* skip */ }
  }
  const copies = new Set<string>();
  for (const j of jsons) {
    const meta = isObj(j.data.meta) ? j.data.meta : {};
    copies.add(norm(j.name.replace(/\.content\.json$/, "")));
    for (const k of ["submission_name", "basename"]) {
      const v = str(meta[k]).replace(/\.pdf$/i, "");
      if (v.trim()) copies.add(norm(v));
    }
  }
  const items: ResumeItem[] = jsons.map((j) => j.item);
  for (const n of safeNames(PROFILE_RULES.resume_pdf.dir, PROFILE_RULES.resume_pdf.name)) {
    if (copies.has(norm(n.replace(/\.pdf$/i, "")))) continue;
    try { items.push(pdfItem(n, readProfilePath("resume_pdf", n))); } catch { /* skip */ }
  }
  return items.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.id.localeCompare(b.id));
}

export async function readResumeText(id: string): Promise<{ item: ResumeItem; text: string }> {
  const m = /^(json|pdf):(.+)$/.exec(typeof id === "string" ? id : "");
  if (!m) throw bad();
  if (m[1] === "json") {
    const full = readProfilePath("resume_json", m[2]);
    const j = jsonItem(m[2], full);
    if (!j) throw new HttpError(400, "bad_resume", "That resume file could not be read.");
    return { item: j.item, text: renderResumeJson(j.data) };
  }
  const full = readProfilePath("resume_pdf", m[2]);
  const item = pdfItem(m[2], full);
  if (!item.available) throw new HttpError(409, "no_pdftotext", "pdftotext is not installed, so PDF resumes cannot be read.");
  return { item, text: cleanExtractedText(await pdfText(full, "resume")) };
}

// ----- LinkedIn -----
function linkedinFile(): { name: string; date: string | null } | null {
  const names = safeNames(PROFILE_RULES.linkedin_pdf.dir, PROFILE_RULES.linkedin_pdf.name).sort().reverse();
  for (const n of names) {
    try {
      readProfilePath("linkedin_pdf", n);
      return { name: n, date: /(\d{4}-\d{2}-\d{2})/.exec(n)?.[1] ?? null };
    } catch { /* next */ }
  }
  return null;
}

export function profileSources(): ProfileSources {
  const f = linkedinFile();
  if (!f) return { linkedin: null };
  const ok = pdftotextPath() !== null;
  return { linkedin: { date: f.date, available: ok, reason: ok ? null : "pdftotext is not installed" } };
}

export async function readLinkedinText(): Promise<{ date: string | null; text: string } | null> {
  const f = linkedinFile();
  if (!f) return null;
  return { date: f.date, text: cleanExtractedText(await pdfText(readProfilePath("linkedin_pdf", f.name), "linkedin")) };
}
