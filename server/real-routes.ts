// Real-interview upload and voice-pick routes (docs/plans/real-interview-lessons.md, Gate review G11, G16).
// Registered by index.ts with the LLM queue injected. index.ts's host and origin checks run first; for
// POST /api/real-interviews only, its content-type rule allows audio/*, video/*, application/octet-stream (and the two
// text types for phase 5), and express.json leaves the body stream unread.
// Logging: ids, bytes and ms only. Never the company, role, title, a hidden name or the file name (G5).
import fs from "node:fs";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { IncomingHttpHeaders } from "node:http";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { config } from "./config.ts";
import { RealCreate, RealSpec, SetupInput, type JdListItem } from "./types.ts";
import { decodeTranscript, parseTranscript, TRANSCRIPT_MAX_BYTES, TRANSCRIPT_MSG, TranscriptError, type ParsedTranscript } from "./real-import-text.ts";
import { hideNamesInRaw, rawLabels, realT0 } from "./real-turns.ts";
import { createSession, deleteSessionDir, getSession, HttpError, updateSession, writeArtifact } from "./store.ts";
import { findFfmpeg, MAX_BYTES, MIN_FREE_BYTES } from "./audio.ts";
import { getJd } from "./sources.ts";
import { resolveJob } from "./planner.ts";
import { debriefRound } from "./debrief.ts";
import { debriefRoundLabel } from "./prompt.ts";
import { WhisperCli } from "./real-transcribe.ts";
import { launchReal, speakersViewFor, submitSpeakers, type Enqueue } from "./real-flow.ts";
import {
  REAL_LENGTH_MIN, REAL_META_MAX_BYTES, REAL_MSG, REAL_TOPIC, REAL_UPLOAD_TMP, realDir, writeRealOpts,
} from "./real.ts";

type Handler = (req: Request, res: Response) => Promise<void> | void;
const h = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  Promise.resolve(fn(req, res)).catch(next);
};

function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ");
    throw new HttpError(400, "bad_request", msg.slice(0, 500));
  }
  return r.data;
}

function need(id: unknown): string {
  const s = typeof id === "string" ? getSession(id) : null;
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  return s.id;
}

const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

// ---------- meta (G11 step 1) ----------
/** base64url of UTF-8 JSON, at most 4 KB decoded. 400 bad_request when it cannot be read. */
export function decodeMeta(header: unknown): Record<string, unknown> {
  const v = Array.isArray(header) ? header[0] : header;
  if (typeof v !== "string" || !v || v.length > Math.ceil((REAL_META_MAX_BYTES * 4) / 3) + 4 || !/^[A-Za-z0-9_-]+={0,2}$/.test(v)) {
    throw new HttpError(400, "bad_request", REAL_MSG.badMeta);
  }
  const buf = Buffer.from(v, "base64url");
  if (buf.length === 0 || buf.length > REAL_META_MAX_BYTES) throw new HttpError(400, "bad_request", REAL_MSG.badMeta);
  let j: unknown;
  try { j = JSON.parse(buf.toString("utf8")); } catch { throw new HttpError(400, "bad_request", REAL_MSG.badMeta); }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new HttpError(400, "bad_request", REAL_MSG.badMeta);
  return j as Record<string, unknown>;
}

/** Consent first, each with its own code (G6, G11). */
export function checkConsent(raw: Record<string, unknown>): void {
  if (raw.claude_consent !== true) throw new HttpError(400, "consent_required", REAL_MSG.consent);
  if (raw.source !== "transcript" && raw.recording_consent !== true) throw new HttpError(400, "consent_required", REAL_MSG.consent);
}

// ---------- session shape (G4: inert) ----------
export function realInput(body: RealCreate, jd: JdListItem | null): SetupInput {
  const company = squash(body.company) || squash(jd?.company) || "";
  const role = squash(body.role) || squash(jd?.role) || "";
  const hasJob = !!body.jd_id || (!!company && !!role);
  return SetupInput.parse({
    ...(body.jd_id ? { jd_id: body.jd_id } : {}),
    ...(company ? { company } : {}),
    ...(role ? { role } : {}),
    ...(hasJob ? {} : { topic: REAL_TOPIC }),
    round: debriefRound(body.real_round),
    difficulty: "realistic",
    length_min: REAL_LENGTH_MIN,
    voice_id: body.voice_id ?? "nolan",
    share_background_summary: false,
    check_against_career_history: body.check_against_career_history,
  });
}

/** "Real interview · <company> · <role> · <round label>" (empty parts left out). */
export function realTitle(input: SetupInput, body: RealCreate): string {
  const job = resolveJob(input);
  return ["Real interview", job.company, job.role, debriefRoundLabel(body.real_round)].filter(Boolean).join(" · ").slice(0, 200);
}

export function realSpecFrom(body: RealCreate, now: string): RealSpec {
  const names = [...new Set((body.hide_names ?? []).map(squash).filter((n) => n.length >= 2))];
  return RealSpec.parse({
    real_round: body.real_round,
    real_date: body.real_date,
    interviewer_title: squash(body.interviewer_title) || null,
    source: body.source ?? "recording",
    recording_consent_at: body.source === "transcript" ? null : now,
    claude_consent_at: now,
    hide_names: names,
    speakers: null,
    engine: null,
  });
}

// ---------- upload (G11) ----------
export interface UploadOpts {
  tools?: () => Promise<{ ffmpeg: boolean; transcriber: boolean }>;
  maxBytes?: number;
  minFreeBytes?: number;
  freeBytes?: () => number;
}

async function realTools(): Promise<{ ffmpeg: boolean; transcriber: boolean }> {
  const [ff, tr] = await Promise.all([findFfmpeg(), new WhisperCli().available()]);
  return { ffmpeg: !!ff, transcriber: tr };
}

function freeBytesAt(dir: string): number {
  let p = dir;
  for (;;) {
    try {
      const st = fs.statfsSync(p);
      return Number(st.bavail) * Number(st.bsize);
    } catch {
      const up = path.dirname(p);
      if (up === p) return Number.POSITIVE_INFINITY;
      p = up;
    }
  }
}

class CapError extends Error {}
function capBytes(max: number): Transform {
  let n = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      n += chunk.length;
      if (n > max) cb(new CapError("too_large"));
      else cb(null, chunk);
    },
  });
}

/**
 * Steps 1–6 of G11. Resolves with the new id once the body is on disk; on any refusal nothing is left on disk.
 * Does not start the import (the route does, after answering 201).
 */
export async function acceptUpload(req: Readable & { headers: IncomingHttpHeaders }, o: UploadOpts = {}): Promise<{ id: string; bytes: number }> {
  // 1. meta: consent first, then the schema
  const raw = decodeMeta(req.headers["x-real-meta"]);
  checkConsent(raw);
  const body = parse(RealCreate, raw);
  const ct = String(req.headers["content-type"] ?? "").toLowerCase();
  if (body.source === "transcript") return acceptTranscript(req, body, ct, o);   // phase 5 (G28)
  if (!/^(audio\/|video\/|application\/octet-stream)/.test(ct)) throw new HttpError(415, "bad_content_type", REAL_MSG.textType);

  // 2. tools
  const tools = await (o.tools ?? realTools)();
  if (!tools.ffmpeg) throw new HttpError(409, "no_ffmpeg", REAL_MSG.noFfmpeg);
  if (!tools.transcriber) throw new HttpError(409, "no_transcriber", REAL_MSG.noTranscriber);

  // 3. size and disk
  const maxBytes = o.maxBytes ?? MAX_BYTES;
  const clRaw = req.headers["content-length"];
  const cl = typeof clRaw === "string" && /^\d+$/.test(clRaw) ? Number(clRaw) : null;
  if (cl !== null && cl > maxBytes) throw new HttpError(413, "too_large", REAL_MSG.tooLarge);
  if (cl === 0) throw new HttpError(400, "bad_request", REAL_MSG.empty);
  const required = (o.minFreeBytes ?? MIN_FREE_BYTES) + 2 * (cl ?? maxBytes);
  const free = o.freeBytes ? o.freeBytes() : freeBytesAt(path.join(config.dataDir, "sessions"));
  if (free < required) throw new HttpError(409, "disk_full", REAL_MSG.diskFull);

  // 4. the session (inert: no mode, no conversation, no phonic_auto_delete)
  const jd = body.jd_id ? getJd(body.jd_id).item : null;
  const input = realInput(body, jd);
  const spec = realSpecFrom(body, new Date().toISOString());
  const s = createSession(input, realTitle(input, body));
  const t = Date.now();
  try {
    updateSession(s.id, { real: spec, status: "analyzing" });
    writeRealOpts(s.id, { channel_split: body.channel_split === true });
    // 5. the body, through a byte cap, into a file that must not exist yet
    const dest = path.join(realDir(s.id), REAL_UPLOAD_TMP);
    await pipeline(req, capBytes(maxBytes), fs.createWriteStream(dest, { flags: "wx" }));
    const bytes = fs.statSync(dest).size;
    if (bytes === 0) throw new HttpError(400, "bad_request", REAL_MSG.empty);
    console.log(`[real] upload ${s.id} bytes=${bytes} ms=${Date.now() - t} split=${body.channel_split ? 1 : 0} names=${spec.hide_names.length}`);
    return { id: s.id, bytes };
  } catch (e) {
    // 6. on abort or error the session folder goes
    try { deleteSessionDir(s.id); } catch { /* already gone */ }
    console.log(`[real] upload refused ${s.id} ms=${Date.now() - t}`);
    if (e instanceof HttpError) throw e;
    if (e instanceof CapError) throw new HttpError(413, "too_large", REAL_MSG.tooLarge);
    const code = e && typeof e === "object" ? (e as { code?: unknown }).code : undefined;
    if (code === "ENOSPC") throw new HttpError(409, "disk_full", REAL_MSG.diskFull);
    throw new HttpError(400, "bad_request", REAL_MSG.uploadFailed);
  }
}

// ---------- transcript import (phase 5, G28) ----------
async function readCapped(req: Readable, max: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let n = 0;
  for await (const chunk of req) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    n += b.length;
    if (n > max) throw new CapError("too_large");
    parts.push(b);
  }
  return Buffer.concat(parts);
}

/**
 * A .vtt/.srt/.txt transcript: parsed in memory, then the session is created with real_raw.json already written and
 * status needs_input (no import job, no audio). On any refusal nothing is left on disk.
 */
export async function acceptTranscript(
  req: Readable & { headers: IncomingHttpHeaders }, body: RealCreate, ct: string, o: UploadOpts = {},
): Promise<{ id: string; bytes: number }> {
  if (!/^(text\/plain|text\/vtt)/.test(ct)) throw new HttpError(415, "bad_content_type", REAL_MSG.transcriptType);
  const max = Math.min(o.maxBytes ?? TRANSCRIPT_MAX_BYTES, TRANSCRIPT_MAX_BYTES);
  const clRaw = req.headers["content-length"];
  const cl = typeof clRaw === "string" && /^\d+$/.test(clRaw) ? Number(clRaw) : null;
  if (cl !== null && cl > max) throw new HttpError(413, "too_large", TRANSCRIPT_MSG.tooLarge);
  if (cl === 0) throw new HttpError(400, "bad_request", TRANSCRIPT_MSG.empty);
  let buf: Buffer;
  try {
    buf = await readCapped(req, max);
  } catch (e) {
    if (e instanceof CapError) throw new HttpError(413, "too_large", TRANSCRIPT_MSG.tooLarge);
    throw new HttpError(400, "bad_request", REAL_MSG.uploadFailed);
  }
  if (buf.length === 0) throw new HttpError(400, "bad_request", TRANSCRIPT_MSG.empty);
  let parsed: ParsedTranscript;
  try {
    parsed = parseTranscript(decodeTranscript(buf));
  } catch (e) {
    if (e instanceof TranscriptError) throw new HttpError(400, "bad_transcript", e.message);
    throw new HttpError(400, "bad_transcript", TRANSCRIPT_MSG.unreadable);
  }

  const jd = body.jd_id ? getJd(body.jd_id).item : null;
  const input = realInput(body, jd);
  const spec = realSpecFrom(body, new Date().toISOString());
  const s = createSession(input, realTitle(input, body));
  try {
    // G6: names are hidden before anything is written.
    const raw = hideNamesInRaw(parsed.raw, spec.hide_names);
    writeArtifact(s.id, "real_raw.json", raw);
    const t0 = realT0(spec.real_date);
    const lastMs = raw.turns.reduce((m, t) => Math.max(m, t.end_ms), 0);
    const real: RealSpec = {
      ...spec,
      speakers: { mode: raw.mode, labels: rawLabels(raw), me: null },
      engine: { transcriber: "import", model: parsed.format, diarizer: "none" },
    };
    updateSession(s.id, {
      real,
      status: "needs_input",
      started_at: t0,
      ...(parsed.timed && lastMs > 0 ? { ended_at: new Date(Date.parse(t0) + lastMs).toISOString() } : {}),
    });
    console.log(`[real] transcript ${s.id} bytes=${buf.length} format=${parsed.format} timed=${parsed.timed ? 1 : 0} turns=${raw.turns.length} voices=${rawLabels(raw).length} names=${spec.hide_names.length}`);
    return { id: s.id, bytes: buf.length };
  } catch (e) {
    try { deleteSessionDir(s.id); } catch { /* already gone */ }
    console.log(`[real] transcript refused ${s.id}`);
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "bad_request", REAL_MSG.uploadFailed);
  }
}

const SpeakersBody = z.object({
  me: z.string().min(1).max(8),
  flips: z.array(z.number().int().min(0)).max(10_000).optional(),
});

export function registerRealRoutes(app: Express, deps: { enqueue: Enqueue }): void {
  app.post("/api/real-interviews", h(async (req, res) => {
    const { id } = await acceptUpload(req);
    res.status(201).json({ id });
    // 7. the import job (G15); launchReal never throws. A transcript import is already at needs_input.
    if (getSession(id)?.real?.source !== "transcript") launchReal(id, deps.enqueue);
  }));

  app.get("/api/sessions/:id/speakers", h((req, res) => {
    const view = speakersViewFor(need(req.params.id));
    res.set("Cache-Control", "no-store");
    res.json(view);
  }));

  app.post("/api/sessions/:id/speakers", h((req, res) => {
    const id = need(req.params.id);
    const body = parse(SpeakersBody, req.body);
    res.status(202).json(submitSpeakers(id, body, deps.enqueue));
  }));
}
