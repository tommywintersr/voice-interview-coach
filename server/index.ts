import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { config, publicConfig } from "./config.ts";
import { retryFeedback, recoverOnBoot, startFinish, startPlanning, enqueueLlm } from "./flows.ts";
import { buildSessionDetail } from "./detail.ts";
import { buildProgress } from "./progress.ts";
import { composeConversation } from "./prompt.ts";
import * as phonic from "./phonic.ts";
import * as phoneline from "./phoneline.ts";
import * as audio from "./audio.ts";
import { registerAudioRoutes } from "./audio-routes.ts";
import { deleteDrillsOf } from "./drill.ts";
import { deletePhonicDataNow, phonicCleanupRecoverOnBoot } from "./phonic-cleanup.ts";
import { registerDrillRoutes } from "./drill-routes.ts";
import { registerDebriefRoutes } from "./debrief-routes.ts";
import { registerRepRoutes } from "./rep-routes.ts";
import { registerRealRoutes } from "./real-routes.ts";
import { cancelReal } from "./real-flow.ts";
import { sessionTitle } from "./rounds.ts";
import { assertChainable, chainCandidates } from "./handoff.ts";
import { levelFromTitle } from "./levels.ts";
import {
  getJd, listJds, listPrepDocs, listResumes, pdftotextPath, profileSources, readPrepDoc, readResumeText,
} from "./sources.ts";
import {
  createSession, deleteSessionDir, getSession, HttpError, listSessions, readJsonArtifact,
  readTextArtifact, updateSession, writeArtifact,
} from "./store.ts";
import {
  DRILL_SHOWN_MIN, PHONIC_WS_URL, SERVER_HOST, SERVER_PORT, SESSION_ID_RE, SetupInput,
  type Plan, type Session, type StartWebResponse,
} from "./types.ts";


const app = express();
app.disable("x-powered-by");

// ---------- logging (method, route pattern, status, ms; nothing else) ----------
app.use((req, res, next) => {
  const t0 = Date.now();
  res.on("finish", () => {
    const pattern = req.route ? `${req.baseUrl}${req.route.path}` : "(no route)";
    console.log(`${req.method} ${pattern} ${res.statusCode} ${Date.now() - t0}ms`);
  });
  next();
});

// ---------- cross-site hardening (gate item 18) ----------
const HOSTS = new Set([`127.0.0.1:${SERVER_PORT}`, `localhost:${SERVER_PORT}`, "127.0.0.1:5173", "localhost:5173"]);
const ORIGINS = new Set(["http://localhost:5173", "http://127.0.0.1:5173"]);
app.use((req, _res, next) => {
  if (!HOSTS.has((req.headers.host ?? "").toLowerCase())) return next(new HttpError(403, "bad_host", "Host not allowed."));
  if (req.method !== "GET" && req.method !== "HEAD") {
    const ct = (req.headers["content-type"] ?? "").toLowerCase();
    // Real-interview upload (Gate G11): raw body with a non-simple type plus X-Real-Meta; Origin still checked below.
    const realUpload = req.method === "POST" && req.path === "/api/real-interviews";
    if (realUpload) {
      if (!/^(audio\/|video\/|application\/octet-stream|text\/plain|text\/vtt)/.test(ct)) return next(new HttpError(415, "bad_content_type", "Content-Type must be an audio or video type."));
    } else if (!ct.startsWith("application/json")) return next(new HttpError(415, "bad_content_type", "Content-Type must be application/json."));
    const origin = req.headers.origin;
    if (origin && !ORIGINS.has(origin)) return next(new HttpError(403, "bad_origin", "Origin not allowed."));
  }
  next();
});
app.use(express.json({ limit: "2mb" }));

// ---------- helpers ----------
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

function need(id: unknown): Session {
  const s = typeof id === "string" ? getSession(id) : null;
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  return s;
}
/** Real interviews never reach Phonic (real-interview-lessons Gate G4). */
function refuseReal(s: Session): void {
  if (s.real) throw new HttpError(409, "real_session", "A real interview has no call.");
}

function phonicError(e: unknown): never {
  if (e instanceof phonic.PhonicApiError) {
    const st = [402, 403, 409, 429].includes(e.status) ? e.status : 502;
    throw new HttpError(st, e.code ?? `phonic_${e.status}`, e.userMessage);
  }
  throw e;
}

function ttlFor(s: Session): number {
  return Math.min(3600, s.input.length_min * 60 + 600);
}

function loadPlan(id: string): Plan {
  const p = readJsonArtifact<Plan>(id, "plan.json");
  if (!p) throw new HttpError(409, "no_plan", "This session has no plan yet.");
  return p;
}

const IdParam = "/api/sessions/:id";

// ---------- sources & config ----------
app.get("/api/config", h((_req, res) => { res.json(publicConfig()); }));
app.get("/api/sources/jds", h((req, res) => {
  const q = typeof req.query.q === "string" ? req.query.q : undefined;
  res.json(listJds({ q, raw: req.query.raw === "1" || req.query.raw === "true" }));
}));
app.get("/api/sources/jd", h((req, res) => {
  const id = typeof req.query.id === "string" ? req.query.id : "";
  res.json(getJd(id));
}));
app.get("/api/sources/prep-docs", h((_req, res) => { res.json(listPrepDocs()); }));
app.get("/api/sources/resumes", h((_req, res) => { res.json(listResumes()); }));
app.get("/api/sources/profile", h((_req, res) => { res.json(profileSources()); }));
app.get("/api/chain-candidates", h((req, res) => {
  const q = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  res.json(chainCandidates({ jd_id: q(req.query.jd_id), company: q(req.query.company) }));
}));

// ---------- sessions ----------
app.post("/api/sessions", h(async (req, res) => {
  let body: unknown = req.body;
  // A follow-up with no source of its own inherits the earlier round's job (checked on the raw body).
  const rawFollow = body && typeof body === "object" ? (body as Record<string, unknown>).follow_up_of : undefined;
  if (typeof rawFollow === "string" && SESSION_ID_RE.test(rawFollow)) {
    const b = { ...(body as Record<string, unknown>) };
    const has = (k: string) => typeof b[k] === "string" && (b[k] as string).trim() !== "";
    if (!has("jd_id") && !has("jd_text") && !(has("company") && has("role")) && !has("topic")) {
      const parent = getSession(rawFollow);
      if (!parent) throw new HttpError(404, "not_found", "The earlier session was not found.");
      for (const k of ["jd_id", "jd_text", "company", "role", "topic"] as const) {
        const v = parent.input[k];
        if (typeof v === "string" && v.trim()) b[k] = v;
      }
    }
    body = b;
  }
  const input = parse(SetupInput, body);
  let jd = null;
  if (input.jd_id) {
    jd = getJd(input.jd_id).item;
  }
  if (!input.target_level) { const l = levelFromTitle(input.role?.trim() || jd?.role || null); if (l) input.target_level = l; }
  if (input.prep_doc_id) readPrepDoc(input.prep_doc_id);
  if (input.follow_up_of) {
    assertChainable(input.follow_up_of, { jd_id: input.jd_id, company: jd?.company ?? input.company?.trim() });
  }
  if (input.resume_id) await readResumeText(input.resume_id);
  if (input.use_linkedin) {
    const li = profileSources().linkedin;
    if (!li || !li.available || !pdftotextPath()) {
      throw new HttpError(409, "no_linkedin", "No LinkedIn PDF found, or pdftotext is not installed.");
    }
  }
  const s = createSession(input, sessionTitle(input, jd));
  res.status(201).json({ id: s.id });
}));

app.get("/api/sessions", h((_req, res) => { res.json(listSessions().filter((i) => !i.drill_of && !i.rep_item)); }));
app.get("/api/progress", h((req, res) => { res.json(req.query.view === "real" ? buildProgress("real") : buildProgress()); }));

app.get(IdParam, h((req, res) => {
  const session = need(req.params.id);
  res.json(buildSessionDetail(session));
}));

app.delete(IdParam, h(async (req, res) => {
  const s = need(req.params.id);
  if (s.status === "live") throw new HttpError(409, "session_live", "This session is live. End it first.");
  const keepOnPhonic = req.query.keep_on_phonic === "1";
  await deleteDrillsOf(s.id, async (childId) => {
    const c = getSession(childId);
    if (c) await deletePhonicDataNow(c, { trigger: "session_delete", withoutAudio: true, keepOnPhonic });
    await phoneline.releaseIfHeld(childId);
    await audio.cancelCapture(childId);
  }, () => deletePhonicDataNow(s, { trigger: "session_delete", withoutAudio: true, keepOnPhonic }));
  await phoneline.releaseIfHeld(s.id);
  await audio.cancelCapture(s.id);
  await cancelReal(s.id);
  deleteSessionDir(s.id);
  res.json({ ok: true });
}));

app.post(`${IdParam}/plan`, h((req, res) => {
  const s = need(req.params.id);
  refuseReal(s);
  if (s.drill) throw new HttpError(409, "drill_no_plan", "A re-take has no planning step.");
  if (s.debrief) throw new HttpError(409, "debrief_no_plan", "A debrief has no planning step.");
  if (s.rep) throw new HttpError(409, "rep_no_plan", "A drill has no planning step.");
  if (!["draft", "planning", "ready", "error"].includes(s.status)) throw new HttpError(409, "bad_state", `Cannot plan while ${s.status}.`);
  if (s.status === "error" && s.error?.stage !== "plan") throw new HttpError(409, "bad_state", "This session is not in a planning error.");
  startPlanning(s.id);
  res.status(202).json({ status: getSession(s.id)?.status ?? "planning" });
}));

app.get(`${IdParam}/plan`, h((req, res) => {
  const s = need(req.params.id);
  const plan = readJsonArtifact<Plan>(s.id, "plan.json");
  if (!plan) throw new HttpError(404, "no_plan", "No plan yet.");
  res.json(plan);
}));

app.post(`${IdParam}/start-web`, h(async (req, res) => {
  const s = need(req.params.id);
  refuseReal(s);
  const resume = s.status === "live" && s.mode === "web";
  if (s.status !== "ready" && !resume) throw new HttpError(409, "bad_state", `Cannot start while ${s.status}.`);
  if (s.call_in?.state === "armed") throw new HttpError(409, "line_armed", "Close the phone line first.");
  const plan = loadPlan(s.id);
  const composed = composeConversation(s, plan, "web");
  let token: string;
  let wsConfig: Record<string, unknown>;
  try {
    wsConfig = phonic.buildWebConfig(s, composed);
    token = await phonic.mintSessionToken(ttlFor(s));
  } catch (e) { phonicError(e); }
  if (!resume) updateSession(s.id, { status: "live", mode: "web", started_at: new Date().toISOString(), error: null });
  const body: StartWebResponse = {
    token, ws_url: PHONIC_WS_URL, config: wsConfig,
    time_checks: composed.time_checks, length_min: s.drill || s.rep ? DRILL_SHOWN_MIN : s.input.length_min,
  };
  res.json(body);
}));

app.post(`${IdParam}/token`, h(async (req, res) => {
  const s = need(req.params.id);
  refuseReal(s);
  if (s.status !== "live") throw new HttpError(409, "not_live", "Session is not live.");
  try {
    res.json({ token: await phonic.mintSessionToken(ttlFor(s)) });
  } catch (e) { phonicError(e); }
}));

app.post(`${IdParam}/web-conversation`, h((req, res) => {
  const s = need(req.params.id);
  refuseReal(s);
  const { conversation_id } = parse(z.object({ conversation_id: z.string().min(1).max(200) }), req.body);
  if (s.status !== "live") throw new HttpError(409, "not_live", "Session is not live.");
  updateSession(s.id, { conversation_id });
  res.json({ ok: true });
}));

const ClientTranscript = z.object({
  turns: z.array(z.object({
    idx: z.number().int(),
    role: z.enum(["assistant", "user"]),
    text: z.string(),
    started_at: z.string(),
    duration_ms: z.number().nullable(),
    source: z.enum(["phonic", "client"]),
  })).max(2000),
  interrupted_count: z.number().int().min(0),
  conversation_id: z.string().max(200).nullable(),
  close_code: z.number().int().nullable(),
});

app.put(`${IdParam}/client-transcript`, h((req, res) => {
  const s = need(req.params.id);
  refuseReal(s);
  const payload = parse(ClientTranscript, req.body);
  if (!["live", "wrapping_up", "analyzing", "error"].includes(s.status)) throw new HttpError(409, "bad_state", `Cannot save a transcript while ${s.status}.`);
  writeArtifact(s.id, "transcript.client.json", payload);
  if (payload.conversation_id && !s.conversation_id) updateSession(s.id, { conversation_id: payload.conversation_id });
  res.json({ ok: true });
}));

app.post(`${IdParam}/call-me`, h(async (req, res) => {
  const s = need(req.params.id);
  refuseReal(s);
  if (s.status === "live") throw new HttpError(409, "already_live", "A call is already in progress for this session.");
  if (!config.myPhoneNumber) throw new HttpError(400, "phone_disabled", "Calling is disabled: set MY_PHONE_NUMBER in .env.");
  if (s.status !== "ready") throw new HttpError(409, "bad_state", `Cannot call while ${s.status}.`);
  if (s.call_in?.state === "armed") throw new HttpError(409, "line_armed", "Close the phone line first.");
  const composed = composeConversation(s, loadPlan(s.id), "call_me");
  let conversation_id: string;
  try {
    conversation_id = await phonic.outboundCall(s, composed, config.myPhoneNumber);
  } catch (e) { phonicError(e); }
  updateSession(s.id, { status: "live", mode: "call_me", conversation_id, started_at: new Date().toISOString(), error: null });
  res.json({ conversation_id });
}));

app.post(`${IdParam}/cancel-call`, h(async (req, res) => {
  const s = need(req.params.id);
  refuseReal(s);
  if (!s.conversation_id) throw new HttpError(409, "no_conversation", "No call to cancel.");
  try {
    await phonic.cancelConversation(s.conversation_id);
  } catch (e) { phonicError(e); }
  updateSession(s.id, { ended_at: new Date().toISOString() });
  res.json({ ok: true });
}));

app.get(`${IdParam}/call-status`, h(async (req, res) => {
  const s = need(req.params.id);
  if (!s.conversation_id) throw new HttpError(409, "no_conversation", "No call yet.");
  try {
    res.json(await phonic.getCallStatus(s.conversation_id));
  } catch (e) { phonicError(e); }
}));

app.post(`${IdParam}/finish`, h((req, res) => {
  const s = need(req.params.id);
  const ok = s.status === "live" || s.status === "wrapping_up" || s.status === "analyzing" || s.status === "done"
    || (s.status === "error" && s.error?.stage === "transcript");
  if (!ok) throw new HttpError(409, "bad_state", `Cannot finish while ${s.status}.`);
  startFinish(s.id);
  res.status(202).json({ status: getSession(s.id)?.status });
}));

app.post(`${IdParam}/feedback/retry`, h((req, res) => {
  const s = need(req.params.id);
  if (s.status !== "error" && s.status !== "done" && s.status !== "analyzing") throw new HttpError(409, "bad_state", `Cannot retry while ${s.status}.`);
  retryFeedback(s.id);
  res.status(202).json({ status: getSession(s.id)?.status });
}));

app.delete(`${IdParam}/phonic-data`, h(async (req, res) => {
  const s = need(req.params.id);
  if (!s.conversation_id) throw new HttpError(409, "no_conversation", "This session has no Phonic conversation.");
  if (s.status === "live") throw new HttpError(409, "session_live", "End the session first.");
  // The checks (local transcript, saved recording unless without_audio) run inside the clean-up lock (pay-rehearsal.md gate 10–20).
  const withoutAudio = req.query.without_audio === "1";
  try {
    await deletePhonicDataNow(s, { trigger: "manual", withoutAudio });
  } catch (e) { phonicError(e); }
  res.json({ ok: true });
}));

// ---------- phone line: "I call the interviewer" (docs/plans/phone-in.md) ----------
app.get("/api/phone/line", h((_req, res) => { res.json(phoneline.getLine()); }));

app.post("/api/phone/disarm", h(async (_req, res) => {
  res.json(await phoneline.disarm("button"));
}));

app.post(`${IdParam}/arm-inbound`, h(async (req, res) => {
  const s = need(req.params.id);
  refuseReal(s);
  const body = parse(z.object({ include_background: z.boolean() }), req.body);
  res.json(await phoneline.arm(s.id, body));
}));

app.post(`${IdParam}/extend-inbound`, h(async (req, res) => {
  const s = need(req.params.id);
  refuseReal(s);
  res.json(await phoneline.extend(s.id));
}));

app.get(`${IdParam}/inbound-status`, h((req, res) => {
  const s = need(req.params.id);
  const fake = typeof req.query.state === "string" ? req.query.state : undefined;
  res.json(phoneline.inboundStatus(s.id, fake));
}));

registerAudioRoutes(app);
registerDrillRoutes(app);
registerDebriefRoutes(app);
registerRepRoutes(app, { enqueue: enqueueLlm });
registerRealRoutes(app, { enqueue: enqueueLlm });

// ---------- errors ----------
app.use((_req, _res, next) => next(new HttpError(404, "not_found", "No such route.")));
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  void _next;
  let status = 500;
  let code = "internal";
  let message = "Something went wrong on the server.";
  if (err instanceof HttpError) {
    ({ status, code, message } = { status: err.status, code: err.code, message: err.message });
  } else if (err && typeof err === "object" && "status" in err && typeof (err as { status: unknown }).status === "number") {
    const st = (err as { status: number }).status;
    if (st >= 400 && st < 500) {
      status = st;
      code = st === 413 ? "too_large" : "bad_request";
      message = st === 413 ? "Request body too large." : "Malformed request.";
    }
  }
  if (status >= 500) console.error(`error ${code}: ${err instanceof Error ? err.name : "unknown"}`);
  res.status(status).json({ error: { code, message } });
});

recoverOnBoot();
audio.recoverOnBoot();
phonicCleanupRecoverOnBoot();
phoneline.installSignalHandlers();
app.listen(SERVER_PORT, SERVER_HOST, () => {
  console.log(`interview-practice server on http://${SERVER_HOST}:${SERVER_PORT}`);
  phoneline.resumeOnBoot();
});
