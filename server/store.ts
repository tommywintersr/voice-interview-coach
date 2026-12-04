import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.ts";
import type { Session, SessionListItem, SetupInput } from "./types.ts";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const ID_RE = /^\d{8}-\d{6}-[0-9a-f]{4}$/;
const sessionsDir = () => path.join(config.dataDir, "sessions");

export type ArtifactName =
  | "plan.json" | "transcript.json" | "transcript.client.json" | "feedback.json" | "feedback.md"
  | "delivery.json" | "feedback.meta.json" | "drill_result.json" | "job.json" | "debrief.json" | "debrief.md" | "rep_result.json" | "real_raw.json";

export function newSessionId(): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  return `${stamp}-${crypto.randomBytes(2).toString("hex")}`;
}

function dirFor(id: string): string {
  if (!ID_RE.test(id)) throw new HttpError(400, "bad_id", "Invalid session id.");
  return path.join(sessionsDir(), id);
}

function atomicWrite(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, file);
}

export function createSession(input: SetupInput, title: string): Session {
  const id = newSessionId();
  const now = new Date().toISOString();
  const session: Session = {
    id, created_at: now, updated_at: now, input, title,
    status: "draft", error: null, mode: null, conversation_id: null,
    started_at: null, ended_at: null, plan_summary: null, outcome: null,
    transcript_source: null, phonic_deleted: false,
  };
  atomicWrite(path.join(dirFor(id), "session.json"), JSON.stringify(session, null, 2));
  return session;
}

export function getSession(id: string): Session | null {
  if (!ID_RE.test(id)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(sessionsDir(), id, "session.json"), "utf8")) as Session;
  } catch {
    return null;
  }
}

export function updateSession(id: string, patch: Partial<Session>): Session {
  const cur = getSession(id);
  if (!cur) throw new HttpError(404, "not_found", "Session not found.");
  const next: Session = { ...cur, ...patch, id: cur.id, updated_at: new Date().toISOString() };
  atomicWrite(path.join(dirFor(id), "session.json"), JSON.stringify(next, null, 2));
  return next;
}

export function listSessions(): SessionListItem[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(sessionsDir());
  } catch {
    return [];
  }
  const out: SessionListItem[] = [];
  for (const n of names) {
    const s = getSession(n);
    if (s) out.push({ id: s.id, title: s.title, created_at: s.created_at, status: s.status, mode: s.mode, outcome: s.outcome, follow_up_of: s.input.follow_up_of ?? null, drill_of: s.drill?.parent_id ?? null, debrief: !!s.debrief, real: !!s.real, ...(s.real?.source === "transcript" ? { real_source: "transcript" as const } : {}), real_date: s.real?.real_date ?? s.debrief?.real_date ?? null, rep_item: s.rep?.item_id ?? null });
  }
  return out.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id.localeCompare(a.id)));
}

export function deleteSessionDir(id: string): void {
  fs.rmSync(dirFor(id), { recursive: true, force: true });
}

export function writeArtifact(id: string, name: ArtifactName, data: unknown): void {
  const content = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  atomicWrite(path.join(dirFor(id), name), content);
}

export function readTextArtifact(id: string, name: ArtifactName): string | null {
  try {
    return fs.readFileSync(path.join(dirFor(id), name), "utf8");
  } catch {
    return null;
  }
}

export function readJsonArtifact<T>(id: string, name: ArtifactName): T | null {
  const t = readTextArtifact(id, name);
  if (t === null) return null;
  try {
    return JSON.parse(t) as T;
  } catch {
    return null;
  }
}
