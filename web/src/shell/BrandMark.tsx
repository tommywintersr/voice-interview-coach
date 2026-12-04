// The waveform mark (5 rounded bars in a rounded square) and the product name. Inline SVG on a 24 grid:
// square radius 6 in --accent, bars in --accent-contrast, width 2.5 with round caps, gap 1.5, heights 6/11/16/11/6.
import { hrefs } from "./routes.ts";
import "./brand.css";

// Bar centres are 4 apart (2.5 wide + 1.5 gap) around x = 12; a round-capped line is its length plus 2.5 tall.
const BARS: ReadonlyArray<{ x: number; h: number }> = [
  { x: 4, h: 6 }, { x: 8, h: 11 }, { x: 12, h: 16 }, { x: 16, h: 11 }, { x: 20, h: 6 },
];

export function BrandGlyph({ size = 24 }: { size?: number }) {
  return (
    <svg className="brand-glyph" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect className="brand-glyph-bg" width="24" height="24" rx="6" />
      {BARS.map(({ x, h }) => {
        const half = (h - 2.5) / 2;
        return <line key={x} className="brand-glyph-bar" x1={x} x2={x} y1={12 - half} y2={12 + half} strokeWidth="2.5" strokeLinecap="round" />;
      })}
    </svg>
  );
}

export interface BrandMarkProps { collapsed?: boolean; asLink?: boolean }

export default function BrandMark({ collapsed = false, asLink = true }: BrandMarkProps) {
  const inner = (
    <>
      <BrandGlyph />
      {collapsed ? null : <span className="brand-word">Interview Practice</span>}
    </>
  );
  const cls = `brand${collapsed ? " brand--collapsed" : ""}`;
  return asLink
    ? <a className={cls} href={hrefs.home()} aria-label="Interview Practice, home">{inner}</a>
    : <span className={cls}>{inner}</span>;
}

export { BrandMark };
