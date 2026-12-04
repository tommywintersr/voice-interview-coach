// Single mount point for notes-page extras of features 6/7/8 (gate G4). Self-contained; renders nothing without data.
import type { SessionDetail } from "../../../../../server/types.ts";
import LevelRead from "./LevelRead.tsx";
import ScreenReport from "./ScreenReport.tsx";
import PracticalSection from "../practical/PracticalSection.tsx";

export default function NotesExtras({ detail }: { detail: SessionDetail }) {
  const level = detail.feedback?.level_read;
  const screen = detail.feedback?.screen_report;
  const practical = detail.feedback?.practical;
  if (!level && !screen && !practical) return null;
  return (
    <>
      {level && <LevelRead level={level} />}
      {screen && <ScreenReport report={screen} questions={detail.questions} />}
      {practical && <PracticalSection practical={practical} />}
    </>
  );
}
