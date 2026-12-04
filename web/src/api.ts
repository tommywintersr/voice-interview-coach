// Typed fetch wrappers for the local server. Owned by the orchestrator; builders import, do not edit.
import type {
  AppConfigPublic, ArmInboundRequest, DrillOverview, DrillSource, DrillView, ProgressPayload, SessionAudio, ChainCandidate, ProfileSources, ResumeItem, CallStatus, InboundStatus, PhoneLine, ClientTranscriptPayload, JdDetail, JdListItem, Plan, PrepDocItem, DebriefCreate, DebriefView, RepCreate, RepOverview, RepSetRequest, RepView,   RealCreate, RealSpeakersView,
  SessionDetail, SessionListItem, SessionStatus, SetupInput, StartWebResponse,
} from "../../server/types.ts";

export class ApiRequestError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined || method !== "GET" ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : method !== "GET" ? "{}" : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new ApiRequestError(res.status, data?.error?.code ?? "http_error", data?.error?.message ?? `HTTP ${res.status}`);
  }
  return data as T;
}

const s = (id: string) => `/api/sessions/${encodeURIComponent(id)}`;

/** base64url of the UTF-8 JSON (X-Real-Meta header, Gate G11). */
function metaHeader(meta: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(meta));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Upload a real-interview recording as a raw body (no file name is sent). XHR so the Sheet can show progress (0..1). */
export function createRealInterview(meta: RealCreate, file: Blob, onProgress?: (fraction: number) => void): Promise<{ id: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/real-interviews");
    // A transcript (phase 5) arrives as a Blob typed text/plain or text/vtt by RealStart.
    const type = file.type && /^(audio\/|video\/|text\/plain$|text\/vtt$)/.test(file.type) ? file.type : "application/octet-stream";
    xhr.setRequestHeader("Content-Type", type);
    xhr.setRequestHeader("X-Real-Meta", metaHeader(meta));
    if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data: { id?: string; error?: { code?: string; message?: string } } | null = null;
      try { data = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch { data = null; }
      if (xhr.status >= 200 && xhr.status < 300 && data?.id) resolve({ id: data.id });
      else reject(new ApiRequestError(xhr.status, data?.error?.code ?? "http_error", data?.error?.message ?? `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new ApiRequestError(0, "network", "The upload did not reach the app's server."));
    xhr.onabort = () => reject(new ApiRequestError(0, "aborted", "Upload cancelled."));
    xhr.send(file);
  });
}

export const api = {
  realSpeakers: (id: string) => req<RealSpeakersView>("GET", `${s(id)}/speakers`),
  setRealSpeakers: (id: string, body: { me: string; flips?: number[] }) => req<{ status: SessionStatus }>("POST", `${s(id)}/speakers`, body),
  config: () => req<AppConfigPublic>("GET", "/api/config"),
  listJds: (q = "", raw = false) =>
    req<JdListItem[]>("GET", `/api/sources/jds?q=${encodeURIComponent(q)}&raw=${raw ? 1 : 0}`),
  getJd: (id: string) => req<JdDetail>("GET", `/api/sources/jd?id=${encodeURIComponent(id)}`),
  listPrepDocs: () => req<PrepDocItem[]>("GET", "/api/sources/prep-docs"),
  listResumes: () => req<ResumeItem[]>("GET", "/api/sources/resumes"),
  createDebrief: (body: DebriefCreate) => req<{ id: string }>("POST", "/api/debriefs", body),
  getDebrief: (id: string) => req<DebriefView>("GET", `${s(id)}/debrief`),
  profileSources: () => req<ProfileSources>("GET", "/api/sources/profile"),
  chainCandidates: (jd_id = "", company = "") =>
    req<ChainCandidate[]>("GET", `/api/chain-candidates?jd_id=${encodeURIComponent(jd_id)}&company=${encodeURIComponent(company)}`),

  createSession: (input: SetupInput) => req<{ id: string }>("POST", "/api/sessions", input),
  listSessions: () => req<SessionListItem[]>("GET", "/api/sessions"),
  getSession: (id: string) => req<SessionDetail>("GET", s(id)),
  deleteSession: (id: string, opts?: { keepOnPhonic?: boolean }) => req<{ ok: true }>("DELETE", opts?.keepOnPhonic ? `${s(id)}?keep_on_phonic=1` : s(id)),

  startPlan: (id: string) => req<{ status: SessionStatus }>("POST", `${s(id)}/plan`),
  getPlan: (id: string) => req<Plan>("GET", `${s(id)}/plan`),

  startWeb: (id: string) => req<StartWebResponse>("POST", `${s(id)}/start-web`),
  freshToken: (id: string) => req<{ token: string }>("POST", `${s(id)}/token`),
  setWebConversation: (id: string, conversation_id: string) =>
    req<{ ok: true }>("POST", `${s(id)}/web-conversation`, { conversation_id }),
  putClientTranscript: (id: string, payload: ClientTranscriptPayload) =>
    req<{ ok: true }>("PUT", `${s(id)}/client-transcript`, payload),

  callMe: (id: string) => req<{ conversation_id: string }>("POST", `${s(id)}/call-me`),
  cancelCall: (id: string) => req<{ ok: true }>("POST", `${s(id)}/cancel-call`),
  callStatus: (id: string) => req<CallStatus>("GET", `${s(id)}/call-status`),

  finish: (id: string) => req<{ status: SessionStatus }>("POST", `${s(id)}/finish`),
  retryFeedback: (id: string) => req<{ status: SessionStatus }>("POST", `${s(id)}/feedback/retry`),
  deletePhonicData: (id: string, opts?: { withoutAudio?: boolean }) =>
    req<{ ok: true }>("DELETE", `${s(id)}/phonic-data${opts?.withoutAudio ? "?without_audio=1" : ""}`),
  audioUrl: (id: string) => `${s(id)}/audio`,
  fetchAudio: (id: string) => req<{ audio: SessionAudio }>("POST", `${s(id)}/audio/fetch`),
  deleteAudio: (id: string) => req<{ ok: true }>("DELETE", `${s(id)}/audio`),
  createDrill: (parentId: string, source: DrillSource) => req<{ id: string }>("POST", `${s(parentId)}/drills`, { source }),
  drillOverview: (parentId: string) => req<DrillOverview>("GET", `${s(parentId)}/drills`),
  getDrill: (id: string) => req<DrillView>("GET", `${s(id)}/drill`),
  reps: () => req<RepOverview>("GET", "/api/reps"),
  repsGenerating: () => req<RepOverview["generating"]>("GET", "/api/reps/generating"),
  createRepSet: (body: RepSetRequest) => req<{ set_id: string }>("POST", "/api/reps/sets", body),
  deleteRepSet: (setId: string) => req<{ ok: true }>("DELETE", `/api/reps/sets/${encodeURIComponent(setId)}`),
  createRep: (body: RepCreate) => req<{ id: string }>("POST", "/api/reps", body),
  getRep: (id: string) => req<RepView>("GET", `${s(id)}/rep`),
  progress: (view?: "practice" | "real") => req<ProgressPayload>("GET", view === "real" ? "/api/progress?view=real" : "/api/progress"),
  repsFromReal: (body: { session_id: string; question_ids?: string[] }) => req<{ set_id: string; added: number; skipped: number }>("POST", "/api/reps/from-real", body),

  phoneLine: () => req<PhoneLine>("GET", "/api/phone/line"),
  armInbound: (id: string, body: ArmInboundRequest) => req<InboundStatus>("POST", `${s(id)}/arm-inbound`, body),
  extendInbound: (id: string) => req<InboundStatus>("POST", `${s(id)}/extend-inbound`),
  disarmLine: () => req<PhoneLine>("POST", "/api/phone/disarm"),
  inboundStatus: (id: string) => req<InboundStatus>("GET", `${s(id)}/inbound-status`),
};
