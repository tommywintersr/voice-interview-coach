// One session row (ui-overhaul.md §7.1): a ListRow linking to the session page. Kind icon, title, one status pill
// (§4.2 map), time and kind as the subtitle; "Follow-up" is muted subtitle text and follow-ups are indented.
// Props in, link out; no page state.
import { AudioLines, CircleDashed, ClipboardCheck, Dumbbell, FileText, Monitor, PhoneIncoming, PhoneOutgoing, Repeat } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { SessionListItem, SessionMode } from "../../../../server/types.ts";
import ListRow from "../../components/ListRow.tsx";
import { StatusPill } from "../../components/Pill.tsx";
import { sessionStatus } from "../../components/status.ts";
import { hrefs } from "../../shell/routes.ts";
import { MODE_LABEL } from "../../util.ts";
import { realDay, sectionOf, statusPill, timeOfDay } from "./derive.ts";

const MODE_ICON: Record<SessionMode, LucideIcon> = { web: Monitor, call_in: PhoneIncoming, call_me: PhoneOutgoing };

function kindIcon(item: SessionListItem): { icon: LucideIcon; label: string } {
  if (item.real) return { icon: item.real_source === "transcript" ? FileText : AudioLines, label: item.real_source === "transcript" ? "Transcript" : "Recording" };
  if (item.debrief) return { icon: ClipboardCheck, label: "Debrief call" };
  if (item.drill_of) return { icon: Repeat, label: "Re-take" };
  if (item.rep_item) return { icon: Dumbbell, label: "Drill" };
  if (item.mode) return { icon: MODE_ICON[item.mode], label: MODE_LABEL[item.mode] ?? item.mode };
  return { icon: CircleDashed, label: "Not started" };
}

/** The session's one status pill. */
export function SessionStatusPill({ item }: { item: Pick<SessionListItem, "status" | "outcome"> }) {
  const spec = sessionStatus(item.status, item.outcome);
  return <StatusPill status={spec.status} lead={spec.lead ?? undefined} bold={spec.bold} size="sm">{statusPill(item).label}</StatusPill>;
}

export default function SessionRow({ item }: { item: SessionListItem }) {
  const k = kindIcon(item);
  const Icon = k.icon;
  const time = timeOfDay(item.created_at);
  if (sectionOf(item) === "real") {
    const day = realDay(item.real_date);
    return (
      <ListRow
        href={hrefs.session(item.id)}
        leading={<Icon size={16} strokeWidth={1.75} aria-hidden="true" />}
        title={item.title}
        subtitle={<>{day ? `${day} · ` : ""}{item.real ? (item.real_source === "transcript" ? "Transcript" : "Recording") : "Debrief call"}</>}
        meta={<SessionStatusPill item={item} />}
      />
    );
  }
  return (
    <ListRow
      href={hrefs.session(item.id)}
      leading={<Icon size={16} strokeWidth={1.75} aria-hidden="true" />}
      title={item.title}
      subtitle={<>{time ? `${time} · ` : ""}{k.label}{item.follow_up_of ? " · Follow-up" : ""}</>}
      meta={<SessionStatusPill item={item} />}
      indent={!!item.follow_up_of}
    />
  );
}
