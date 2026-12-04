// Sheet / drawer (ui-overhaul.md §4.1, R8): a native modal <dialog> opened with showModal(), so focus is trapped,
// the page behind is inert and Escape closes. Right side at >= 768px (--sheet-w), a bottom sheet up to 85dvh below;
// side="left" is the phone nav drawer. Controlled: Escape, the scrim and the close button call onClose; the parent
// flips `open`. Focus returns to whatever had it before the sheet opened.
import { X } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import "./kit.css";

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  side?: "right" | "bottom" | "left";  // default "right" (bottom below 768px); "left" stays left
  width?: string;                      // CSS length for right/left sheets; default var(--sheet-w), left min(320px, 90vw)
  children: ReactNode;
  footer?: ReactNode;                  // sticky action row (a Sheet may hold one filled primary, R4)
  headerActions?: ReactNode;           // e.g. "Open full page", beside the close button
  hideTitle?: boolean;                 // keep the title for screen readers only (the nav drawer)
  closeLabel?: string;                 // default "Close"
  className?: string;
  id?: string;
}

export default function Sheet({
  open, onClose, title, side = "right", width, children, footer, headerActions, hideTitle, closeLabel = "Close", className, id,
}: SheetProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleId = useId();
  const pressedOnScrim = useRef(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      try { d.showModal(); } catch { d.setAttribute("open", ""); }
    } else if (!open && d.open) {
      d.close();
      const back = opener.current;
      opener.current = null;
      const active = document.activeElement;
      if (back && back.isConnected && (!active || active === document.body || d.contains(active))) back.focus({ preventScroll: true });
    }
  }, [open]);

  // Escape: keep the parent in control. The UA "close" (e.g. a form method=dialog) also reports back.
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    const onCancel = (e: Event) => { e.preventDefault(); onCloseRef.current(); };
    const onNativeClose = () => { if (openRef.current) onCloseRef.current(); };
    d.addEventListener("cancel", onCancel);
    d.addEventListener("close", onNativeClose);
    return () => { d.removeEventListener("cancel", onCancel); d.removeEventListener("close", onNativeClose); };
  }, []);

  // Close if the component unmounts while open (the dialog element goes away; return focus).
  useEffect(() => () => {
    const back = opener.current;
    if (back && back.isConnected) back.focus({ preventScroll: true });
  }, []);

  // Scrim click: a press and release both on the dialog box itself (its ::backdrop), not a drag out of the content.
  const onPointerDown = (e: MouseEvent<HTMLDialogElement>) => { pressedOnScrim.current = e.target === e.currentTarget; };
  const onClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (pressedOnScrim.current && e.target === e.currentTarget) onCloseRef.current();
    pressedOnScrim.current = false;
  };

  const style = width ? ({ "--sheet-width": width } as CSSProperties) : undefined;
  return (
    <dialog
      ref={ref} id={id} aria-labelledby={titleId} style={style}
      className={`sheet sheet--${side}${className ? ` ${className}` : ""}`}
      onPointerDown={onPointerDown} onClick={onClick}
    >
      <span className="sheet-handle" aria-hidden="true" />
      <div className="sheet-head">
        <h2 className={hideTitle ? "sheet-title sr-only" : "sheet-title"} id={titleId}>{title}</h2>
        <div className="sheet-head-actions">
          {headerActions}
          <button type="button" className="kit-icon-btn" aria-label={closeLabel} title={closeLabel} onClick={() => onCloseRef.current()}>
            <X size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="sheet-body">{children}</div>
      {footer ? <div className="sheet-foot">{footer}</div> : null}
    </dialog>
  );
}

export { Sheet };
