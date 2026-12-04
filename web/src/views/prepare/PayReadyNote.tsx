// Ready screen: one line saying whether the pay question and auto-delete are on (pay-rehearsal.md §2.7).
// Renders nothing for sessions with neither.
import type { SetupInput } from "../../../../server/types.ts";
import { payReadyText } from "../setup/summaries.ts";
import "../setup/setup.css";

export default function PayReadyNote({ input }: { input: Pick<SetupInput, "pay_question" | "phonic_auto_delete"> }) {
  const text = payReadyText(input);
  if (!text) return null;
  return <p className="wz-caption wz-pay-ready">{text}</p>;
}
