// Routes for the local call recording (docs/plans/audio.md §3.2 with its gate amendments).
import path from "node:path";
import type { Express, NextFunction, Request, Response } from "express";
import { config } from "./config.ts";
import { audioEnabled, audioFilePath, cancelCapture, deleteAudio, fetchNow } from "./audio.ts";
import { schedulePhonicCleanup } from "./phonic-cleanup.ts";
import { getSession, HttpError } from "./store.ts";
import { SESSION_ID_RE, type Session } from "./types.ts";

const IdParam = "/api/sessions/:id";

function need(id: unknown): Session {
  const s = typeof id === "string" && SESSION_ID_RE.test(id) ? getSession(id) : null;
  if (!s) throw new HttpError(404, "not_found", "Session not found.");
  return s;
}

const h = (fn: (req: Request, res: Response) => Promise<void> | void) =>
  (req: Request, res: Response, next: NextFunction) => { Promise.resolve().then(() => fn(req, res)).catch(next); };

// Headers send/our options may have set before an error; the JSON error must not go out as audio/mp4.
const SEND_HEADERS = ["Content-Type", "Content-Length", "Content-Range", "ETag", "Last-Modified", "Accept-Ranges", "Cache-Control"];

export function registerAudioRoutes(app: Express): void {
  // Plain handler: the outcome arrives in sendFile's callback.
  app.get(`${IdParam}/audio`, (req: Request, res: Response, next: NextFunction) => {
    let s: Session;
    try {
      s = need(req.params.id);
    } catch (e) {
      return next(e);
    }
    const found = audioFilePath(s);
    if (!found) return next(new HttpError(404, "no_audio", "No recording is saved for this session."));
    // Literal name from audioFilePath's switch; root keeps send's dotfile rule to the file name only.
    const file = found.file === "audio.m4a" ? "audio.m4a" : "audio.wav";
    const root = path.join(config.dataDir, "sessions", s.id);
    res.sendFile(file, {
      root,
      dotfiles: "deny",
      acceptRanges: true,
      etag: true,
      lastModified: true,
      headers: { "Content-Type": found.mime, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" },
    }, (err?: Error & { status?: number; statusCode?: number; code?: string }) => {
      if (!err || res.headersSent || err.code === "ECONNABORTED") return;
      for (const name of SEND_HEADERS) res.removeHeader(name);
      const st = err.status ?? err.statusCode;
      next(st === 416
        ? new HttpError(416, "bad_range", "The requested range is outside the recording.")
        : new HttpError(404, "no_audio", "No recording is saved for this session."));
    });
  });

  app.post(`${IdParam}/audio/fetch`, h((req, res) => {
    const s = need(req.params.id);
    if (!audioEnabled()) throw new HttpError(409, "recording_off", "Saving call recordings is turned off (KEEP_CALL_AUDIO=0).");
    if (["draft", "planning", "ready", "live"].includes(s.status)) {
      throw new HttpError(409, "bad_state", `Cannot get the recording while ${s.status}.`);
    }
    if (!s.conversation_id) throw new HttpError(409, "no_conversation", "This session has no Phonic conversation.");
    if (s.phonic_deleted) throw new HttpError(409, "phonic_deleted", "This call was deleted from Phonic.");
    const a = fetchNow(s.id);
    if (s.input.phonic_auto_delete) schedulePhonicCleanup(s.id, "auto");
    res.status(202).json({ audio: a });
  }));

  app.delete(`${IdParam}/audio`, h(async (req, res) => {
    const s = need(req.params.id);
    if (s.status === "live") throw new HttpError(409, "session_live", "This session is live. End it first.");
    await cancelCapture(s.id);
    deleteAudio(s.id);
    res.json({ ok: true });
  }));
}
