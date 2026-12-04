// Job link into the wizard: `#/new?jd=<listing id>[&round=]`. Pure: no React, no I/O.
// Everything is after the `#`, so a query before the `#` never reaches this parser (routes.parseHash only reads the hash).
import type { RoundType } from "../../../../server/types.ts";

const ROUNDS: readonly RoundType[] = ["recruiter", "hiring_manager", "behavioral", "product_sense", "technical"];
export const JD_ID_MAX = 300;

export interface JobLink {
  /** A valid `round=` param. */
  round: RoundType | null;
  /** `jd=` preselects that saved listing. */
  jd: string;
}

/** null when the query holds no usable jd id. */
export function parseJobLink(q: URLSearchParams): JobLink | null {
  const jd = (q.get("jd") ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, JD_ID_MAX);
  if (!jd || jd.includes("..")) return null;
  const r = q.get("round");
  return { round: r !== null && (ROUNDS as readonly string[]).includes(r) ? (r as RoundType) : null, jd };
}
