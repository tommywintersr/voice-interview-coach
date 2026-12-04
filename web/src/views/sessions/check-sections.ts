// Offline check for the Sessions Practice / Real split (real-interview-lessons.md G7, G9).
// Run: pnpm exec tsx web/src/views/sessions/check-sections.ts
// Not imported by the app, so it never reaches the bundle.
import type { SessionListItem } from "../../../../server/types.ts";
import { applyFilters, countByKind, KIND_FILTERS, sectionOf } from "./derive.ts";

const item = (id: string, o: Partial<SessionListItem> = {}): SessionListItem => ({
  id, title: id, created_at: "2026-11-20T10:00:00Z", status: "done", mode: "web", ...o,
} as SessionListItem);

const items: SessionListItem[] = [
  item("p1"),
  item("p2"),
  item("d1", { drill_of: "p1" }),
  item("g1", { rep_item: "core-1" }),
  item("r1", { real: true, real_date: "2026-11-18" }),
  item("b1", { debrief: true, real_date: "2026-11-19" }),
];

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : ` ${detail}`}`);
};
const ids = (xs: SessionListItem[]) => xs.map((i) => i.id).join(",");

check("sectionOf: plain session is practice", sectionOf(items[0]) === "practice");
check("sectionOf: re-take and generic drill are practice", sectionOf(items[2]) === "practice" && sectionOf(items[3]) === "practice");
check("sectionOf: real is real", sectionOf(items[4]) === "real");
check("sectionOf: debrief is real", sectionOf(items[5]) === "real");
check("KIND_FILTERS has no debriefs", KIND_FILTERS.join(",") === "all,review,practice,drills", KIND_FILTERS.join(","));

const c = countByKind(items, (i) => i.id === "p2" || i.id === "r1");
check("countByKind: practice section only", c.all === 4 && c.practice === 2 && c.drills === 2, JSON.stringify(c));
check("countByKind: review ignores real items", c.review === 1, JSON.stringify(c));

check("applyFilters practice section", ids(applyFilters(items, "", "all", "all", () => false, "practice")) === "p1,p2,d1,g1");
check("applyFilters real section", ids(applyFilters(items, "", "all", "all", () => false, "real")) === "r1,b1");
check("applyFilters drills kind within practice", ids(applyFilters(items, "", "all", "drills", () => false, "practice")) === "d1,g1");

console.log(failed === 0 ? "\nPASS" : `\nFAIL (${failed})`);
process.exit(failed === 0 ? 0 : 1);
