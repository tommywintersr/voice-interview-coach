// Generic-drill routes (docs/plans/generic-drills.md §3.5 contract, Gate 15, 22). Registered by index.ts after
// registerDebriefRoutes(app), with the flows LLM queue injected (so rep-library.ts never imports flows.ts).
// index.ts's host, origin and content-type checks run before any route.
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import { REP_SET_ID_RE, RepCreate, RepSetRequest, SESSION_ID_RE } from "./types.ts";
import { getSession, HttpError } from "./store.ts";
import { createRep, repOverview, repView } from "./rep.ts";
import { addRealSet, deleteSet, generatingState, startGeneration, type Enqueue } from "./rep-library.ts";

const FromRealBody = z.object({
  session_id: z.string().regex(SESSION_ID_RE),
  question_ids: z.array(z.string().regex(/^q\d{1,3}$/)).max(20).optional(),
});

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

export function registerRepRoutes(app: Express, deps: { enqueue: Enqueue }): void {
  app.get("/api/reps", h((_req, res) => { res.json(repOverview()); }));

  app.get("/api/reps/generating", h((_req, res) => { res.json(generatingState()); }));

  app.post("/api/reps/sets", h(async (req, res) => {
    const body = parse(RepSetRequest, req.body);
    const r = await startGeneration(body, deps.enqueue);
    res.status(202).json({ set_id: r.set_id });
  }));

  // real-interview-lessons.md G26: one set per real interview; a second call rebuilds it (409 not_real | not_done | no_items).
  app.post("/api/reps/from-real", h((req, res) => {
    const body = parse(FromRealBody, req.body);
    res.status(201).json(addRealSet(body.session_id, body.question_ids));
  }));

  app.delete("/api/reps/sets/:setId", h((req, res) => {
    const id = String(req.params.setId ?? "");
    if (!REP_SET_ID_RE.test(id)) throw new HttpError(400, "bad_request", "Bad set id.");
    if (!deleteSet(id)) throw new HttpError(404, "not_found", "That set is not in the library.");
    res.json({ ok: true });
  }));

  app.post("/api/reps", h((req, res) => {
    const r = createRep(parse(RepCreate, req.body));
    res.status(r.reused ? 200 : 201).json({ id: r.id });
  }));

  app.get("/api/sessions/:id/rep", h((req, res) => {
    res.json(repView(need(req.params.id)));
  }));
}
