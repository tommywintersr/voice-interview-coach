// Real-interview debrief routes (docs/plans/competitor-features.md feature 8a, Gate G14, G16, G19).
// Registered by index.ts after registerDrillRoutes(app); index.ts's host, origin and content-type checks run first.
// There is deliberately no upload, import or paste route (G16): the only input is the debrief call itself.
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { DebriefCreate } from "./types.ts";
import { getSession, HttpError } from "./store.ts";
import { createDebrief, debriefView } from "./debrief.ts";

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

export function registerDebriefRoutes(app: Express): void {
  app.post("/api/debriefs", h((req, res) => {
    // G16: consent is checked first, with its own code, before any other field.
    const raw = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
    if (raw.consent !== true) {
      throw new HttpError(400, "consent_required", "Confirm that your recap goes to Phonic and Claude before you start.");
    }
    const body = parse(DebriefCreate, req.body);
    res.status(201).json(createDebrief(body));
  }));

  app.get("/api/sessions/:id/debrief", h((req, res) => {
    res.json(debriefView(need(req.params.id)));
  }));
}
