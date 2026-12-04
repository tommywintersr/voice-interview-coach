// Detail for one drill, in a right Sheet (R8): the question's skills, every take (each links to its own page) and Start / Continue.
import type { RepItemView } from "../../../../server/types.ts";
import Sheet from "../../components/Sheet.tsx";
import { ListRow, ListRows } from "../../components/ListRow.tsx";
import { hrefs } from "../../shell/routes.ts";
import { fmtDate } from "../../util.ts";
import { StatusText } from "../drill/pills.tsx";
import { competencyLabel, originLabel, rowAction, takePill } from "./derive.ts";
import "../drill/drill.css";
import "./reps.css";

export default function ItemSheet(props: {
  view: RepItemView | null;
  busy: boolean;
  onClose: () => void;
  onStart: (v: RepItemView) => void;
}) {
  const { view: v, busy, onClose, onStart } = props;
  const act = v ? rowAction(v) : null;
  const origin = v ? originLabel(v.item.origin) : null;
  return (
    <Sheet
      open={!!v}
      onClose={onClose}
      title={v?.item.label ?? "Drill"}
      footer={v && act ? (
        <button type="button" className="btn btn-primary" disabled={act.kind === "busy" || busy} onClick={() => onStart(v)}>
          {act.label}
        </button>
      ) : undefined}
    >
      {v && (
        <div className="dr-sheet">
          <p className="rt-muted dr-sheet-sub">
            {v.item.competencies.map(competencyLabel).join(" · ")}{origin ? ` · ${origin}` : ""}
          </p>
          <h3 className="dr-sheet-h">Takes</h3>
          {v.takes.length === 0 ? (
            <p className="rt-muted">No takes yet. Your first take gets a short check against the target.</p>
          ) : (
            <ListRows label={`Takes of ${v.item.label}`}>
              {v.takes.map((t, i) => (
                <ListRow
                  key={t.id}
                  href={hrefs.session(t.id)}
                  title={`Take ${i + 1}`}
                  subtitle={fmtDate(t.created_at)}
                  meta={<StatusText size="sm" p={takePill(t)} />}
                />
              ))}
            </ListRows>
          )}
        </div>
      )}
    </Sheet>
  );
}
