// Starting a drill from any page (Drills list, Progress callout, "Again", "Next in this set").
// The one place that talks to POST /api/reps: it sends the remembered pace (speech speed only) and handles the soft daily cap.
import type { RepCreate, VoiceId } from "../../../../server/types.ts";
import { api, ApiRequestError } from "../../api.ts";
import { readStoredPace } from "../setup/summaries.ts";
import { capPrompt, clearQueue } from "./derive.ts";

export function createBody(itemId: string, voice: VoiceId, over?: boolean): RepCreate {
  const pace = readStoredPace();
  return { item_id: itemId, voice_id: voice, ...(pace !== "normal" ? { pace } : {}), ...(over ? { over_cap: true } : {}) };
}

/**
 * Creates (or reuses the pending) drill and returns its session id, or null when he declined the cap confirm.
 * A drill started outside a mixed set drops the set's queue; `keepQueue` is for "Next in this set" and the set's first drill.
 */
export async function startRep(itemId: string, voice: VoiceId, opts: { keepQueue?: boolean } = {}): Promise<string | null> {
  if (!opts.keepQueue) clearQueue();
  try {
    return (await api.createRep(createBody(itemId, voice))).id;
  } catch (e) {
    if (e instanceof ApiRequestError && e.code === "rep_daily_cap") {
      if (!window.confirm(capPrompt())) return null;
      return (await api.createRep(createBody(itemId, voice, true))).id;
    }
    throw e;
  }
}
