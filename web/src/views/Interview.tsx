// Browser interview view: real wiring for the call screen (web/src/views/call/*).
// InterviewClient, audio.ts and the worklets are unchanged; see call/realDeps.ts.
import { useMemo } from "react";
import type { JSX } from "react";
import type { AppConfigPublic, Session } from "../../../server/types.ts";
import CallScreen from "./call/CallScreen.tsx";
import { realDeps } from "./call/realDeps.ts";

export default function Interview(props: {
  session: Session;
  config: AppConfigPublic | null;
  onFinished: () => void;
  /** Green-room Back; pass only while the session is "ready". */
  onLeave?: () => void;
}): JSX.Element {
  const { session, config, onFinished, onLeave } = props;
  const deps = useMemo(() => realDeps(session.id), [session.id]);
  const candidateName = config?.candidate_name?.trim() || "You";
  return (
    <CallScreen session={session} candidateName={candidateName} deps={deps} onFinished={onFinished} onLeave={onLeave} />
  );
}
