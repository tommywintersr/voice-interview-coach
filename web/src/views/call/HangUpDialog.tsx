// Hang-up confirmation in a native modal <dialog>. "Keep going" gets focus so a stray Enter is harmless.
import { memo, useEffect, useRef } from "react";

interface Props {
  open: boolean;
  ending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const HangUpDialog = memo(function HangUpDialog({ open, ending, onCancel, onConfirm }: Props) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const keepRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      keepRef.current?.focus();
    } else if (!open && d.open) {
      d.close();
    }
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="call-dialog"
      aria-labelledby="call-dialog-title"
      aria-describedby="call-dialog-desc"
      onClose={() => { if (open) onCancel(); }}
      onClick={(e) => { if (e.target === ref.current) onCancel(); }}
    >
      <div className="call-dialog-inner">
        <h2 id="call-dialog-title" className="call-dialog-title">End the interview?</h2>
        <p id="call-dialog-desc" className="call-dialog-desc">
          {ending ? "The interviewer is saying goodbye. Leave now?" : "Your notes will be written from what's been said so far."}
        </p>
        <div className="call-dialog-actions">
          <button ref={keepRef} type="button" className="call-btn" onClick={onCancel}>Keep going</button>
          <button type="button" className="call-btn call-btn--danger" onClick={onConfirm}>End interview</button>
        </div>
      </div>
    </dialog>
  );
});
