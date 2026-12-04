// Small date helpers shared by views. No React, no DOM.

/** Local calendar date for a YYYY-MM-DD string (not a UTC parse); null when it does not parse. */
export function parseDay(s: string | null | undefined): Date | null {
  const m = s?.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}
/** "Nov 26, 2026" style for a YYYY-MM-DD string; "" when it does not parse. */
export function fmtDay(s: string | null | undefined): string {
  const d = parseDay(s);
  return d ? d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
}
