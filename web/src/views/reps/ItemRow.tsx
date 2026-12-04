// One drill in a list (ItemRow, a divider row) or in the core grid (ItemTile, a compact card). Glance = the last take's one
// status pill, summary = skills and origin on one line, detail = ItemSheet (R8). The action is outlined (R4).
import { Play, RotateCw } from "lucide-react";
import type { RepItemView } from "../../../../server/types.ts";
import { ListRow } from "../../components/ListRow.tsx";
import { StatusText } from "../drill/pills.tsx";
import { competencyLabel, originLabel, rowAction, takePill } from "./derive.ts";
import "../drill/drill.css";
import "./reps.css";

interface Props {
  view: RepItemView;
  busy: boolean;                       // a start request is in flight somewhere on the page
  onStart: (v: RepItemView) => void;   // Start: create. Continue: opens the pending take.
  onOpen: (v: RepItemView) => void;    // opens the item's Sheet
  selected?: boolean;
}

export function itemSummary(v: RepItemView): string {
  const origin = originLabel(v.item.origin);
  return [...v.item.competencies.map(competencyLabel), ...(origin ? [origin] : [])].join(" · ");
}

export function ActionButton({ view: v, busy, onStart, primary }: { view: RepItemView; busy: boolean; onStart: (v: RepItemView) => void; primary?: boolean }) {
  const act = rowAction(v);
  return (
    <button
      type="button"
      className={`btn btn-sm dr-act${primary ? " btn-primary" : ""}`}
      disabled={act.kind === "busy" || busy}
      aria-label={`${act.label}: ${v.item.label}`}
      onClick={() => onStart(v)}
    >
      {act.kind === "continue" ? <RotateCw size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />} {act.label}
    </button>
  );
}

export default function ItemRow({ view: v, busy, onStart, onOpen, selected }: Props) {
  const last = v.takes.length > 0 ? v.takes[v.takes.length - 1] : null;
  return (
    <ListRow
      title={v.item.label}
      subtitle={itemSummary(v)}
      selected={selected}
      onClick={() => onOpen(v)}
      meta={last ? <StatusText size="sm" p={takePill(last)} /> : undefined}
      trailing={<ActionButton view={v} busy={busy} onStart={onStart} />}
    />
  );
}

export function ItemTile({ view: v, busy, onStart, onOpen }: Props) {
  const last = v.takes.length > 0 ? v.takes[v.takes.length - 1] : null;
  return (
    <li className="dr-tile">
      <button type="button" className="dr-tile-open" onClick={() => onOpen(v)} aria-label={`Details: ${v.item.label}`} title={v.item.label}>
        <span className="dr-tile-title">{v.item.label}</span>
        <span className="dr-tile-sub">{itemSummary(v)}</span>
      </button>
      <div className="dr-tile-foot">
        <span className="dr-tile-pill">{last ? <StatusText size="sm" p={takePill(last)} /> : <span className="rt-muted rt-small">No takes yet</span>}</span>
        <ActionButton view={v} busy={busy} onStart={onStart} />
      </div>
    </li>
  );
}
