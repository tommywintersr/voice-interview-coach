// Menu (ui-overhaul.md §4.1, R4): APG menu button. Enter, Space or ArrowDown open on the first item, ArrowUp on the
// last; arrows, Home/End and first-letter typeahead move; Escape and Tab close; focus returns to the button before
// the item's action runs (so a confirm or dialog it opens starts from there). Replaces the `rs-more` disclosure.
import { MoreHorizontal } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { useAnchoredPanel } from "./Popover.tsx";
import type { PopoverAlign } from "./Popover.tsx";
import "./kit.css";

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

export interface MenuProps {
  label: string;               // accessible name of the button and the menu ("More actions")
  items: MenuItem[];
  trigger?: ReactNode;         // visible button content; default an ellipsis icon with `label` visually hidden
  triggerClassName?: string;   // default "btn" (an outlined button); icon-only adds "kit-menu-icon"
  align?: PopoverAlign;        // default "end"
}

export default function Menu({ label, items, trigger, triggerClassName, align = "end" }: MenuProps) {
  const focusLast = useRef(false);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusItem = (i: number) => {
    const n = items.length;
    if (n === 0) return;
    itemRefs.current[((i % n) + n) % n]?.focus({ preventScroll: true });
  };
  const a = useAnchoredPanel(align, () => {
    focusItem(focusLast.current ? items.length - 1 : 0);
    focusLast.current = false;
  });

  const current = () => itemRefs.current.findIndex((el) => el === document.activeElement);

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      focusLast.current = e.key === "ArrowUp";
      if (a.open) focusItem(focusLast.current ? items.length - 1 : 0);
      else a.show();
    }
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = current();
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); focusItem(i + 1); return;
      case "ArrowUp": e.preventDefault(); focusItem(i < 0 ? items.length - 1 : i - 1); return;
      case "Home": e.preventDefault(); focusItem(0); return;
      case "End": e.preventDefault(); focusItem(items.length - 1); return;
      case "Escape": e.preventDefault(); e.stopPropagation(); a.hide(true); return;
      case "Tab": a.hide(false); return;
      default:
        if (e.key.length === 1 && /\S/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const ch = e.key.toLowerCase();
          for (let k = 1; k <= items.length; k++) {
            const j = (i + k) % items.length;
            if (items[j].label.toLowerCase().startsWith(ch)) { focusItem(j); break; }
          }
        }
    }
  };

  const select = (item: MenuItem) => {
    if (item.disabled) return;
    a.hide(true);
    item.onSelect();
  };

  const iconOnly = trigger === undefined;
  const cls = triggerClassName ?? (iconOnly ? "btn kit-menu-icon" : "btn");

  return (
    <span className="pop-wrap">
      <button
        type="button" ref={a.triggerRef} className={cls}
        aria-haspopup="menu" aria-expanded={a.open} aria-controls={a.panelId}
        aria-label={iconOnly ? label : undefined} title={iconOnly ? label : undefined}
        onPointerDown={a.triggerHandlers.onPointerDown} onClick={a.triggerHandlers.onClick} onKeyDown={onTriggerKey}
      >
        {iconOnly ? <MoreHorizontal size={16} strokeWidth={1.75} aria-hidden="true" /> : trigger}
      </button>
      <div {...a.panelAttrs} ref={a.panelRef} role="menu" aria-label={label} className="menu" onKeyDown={onMenuKey}>
        {items.map((item, i) => {
          const Icon = item.icon;
          return (
            <button
              key={`${i}-${item.label}`} ref={(el) => { itemRefs.current[i] = el; }}
              type="button" role="menuitem" tabIndex={-1} aria-disabled={item.disabled || undefined}
              className={`menu-item${item.danger ? " menu-item--danger" : ""}`}
              onClick={() => select(item)}
            >
              {Icon ? <Icon className="menu-icon" size={16} strokeWidth={1.75} aria-hidden="true" /> : null}
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>
    </span>
  );
}

export { Menu };
