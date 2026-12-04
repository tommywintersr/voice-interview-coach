// Re-take drill routes (docs/plans/drills.md §4.4). Registered by index.ts after registerAudioRoutes(app);
// index.ts's host, origin and content-type checks run before any route.
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { DrillSource } from "./types.ts";
import { getSession, HttpError } from "./store.ts";
import { createDrill, drillOverview, drillView } from "./drill.ts";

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

const IdParam = "/api/sessions/:id";

export function registerDrillRoutes(app: Express): void {
  app.post(`${IdParam}/drills`, h((req, res) => {
    const id = need(req.params.id);
    const { source } = parse(z.object({ source: DrillSource }), req.body);
    const r = createDrill(id, source);
    res.status(r.reused ? 200 : 201).json({ id: r.id });
  }));

  app.get(`${IdParam}/drills`, h((req, res) => {
    res.json(drillOverview(need(req.params.id)));
  }));

  app.get(`${IdParam}/drill`, h((req, res) => {
    res.json(drillView(need(req.params.id)));
  }));
}
