// UI token guard (docs/plans/ui-overhaul.md §8 Phase 2). Prints every violation as file:line and exits 1 on any.
//   1. No hex / rgb / hsl / named colours in any web/src/**/*.css outside the token blocks of styles.css
//      (the two computed avatar hues are allowed: `hsl(var(--call-hue` on the call screen and
//      `oklch(from var(--accent) l c var(--wz-hue` on the wizard's interviewer avatar).
//   2. Every CSS file that uses transition or animation has a prefers-reduced-motion block.
//   3. No font-size literal outside styles.css tokens (call.css and feedback/player/player.css are exempt, M19).
//   4. No font-weight above 600 outside call.css.
//   5. No filled `btn-primary` link to #/new outside shell/.
//   6. The two dark token blocks match token for token; the print block names every token the dark block names.
//   7. No var() of a removed legacy alias (--muted, --good, --ring, --warn-bg, --warn-text, --shadow, --accent-text).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const SRC = join(ROOT, "web", "src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const rel = (p: string) => relative(ROOT, p);
const files = walk(SRC);
const cssFiles = files.filter((f) => f.endsWith(".css"));
const tsxFiles = files.filter((f) => /\.tsx$/.test(f));

const violations: { file: string; line: number; msg: string }[] = [];
const fail = (file: string, line: number, msg: string) => violations.push({ file: rel(file), line, msg });

/** Blank out comments but keep line breaks, so offsets and line numbers stay valid. */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
const lineOf = (text: string, idx: number) => text.slice(0, idx).split("\n").length;

const NAMED = new Set(("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen").split(" "));
const COLOUR_PROPS = /^(color|background(-color|-image)?|border(-[a-z]+)*|outline(-color)?|fill|stroke|box-shadow|text-shadow|accent-color|caret-color|text-decoration(-color)?|column-rule(-color)?|--[\w-]+)$/;

// ---------- token blocks of styles.css ----------
const stylesPath = join(SRC, "styles.css");
const stylesRaw = readFileSync(stylesPath, "utf8");
const stylesText = stripComments(stylesRaw);
const markerAt = stylesRaw.indexOf("end of tokens");
if (markerAt < 0) fail(stylesPath, 1, 'missing the "end of tokens" marker');
const tokenEnd = markerAt < 0 ? 0 : markerAt;

/** Map of token name -> value for a block that starts at `open` (index of its `{`). */
function blockTokens(text: string, open: number): Map<string, string> {
  let depth = 0, end = open;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) { end = i; break; }
  }
  const body = text.slice(open + 1, end);
  const m = new Map<string, string>();
  for (const d of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) m.set(d[1], d[2].trim().replace(/\s+/g, " "));
  return m;
}
const darkMedia = stylesText.indexOf("@media (prefers-color-scheme: dark)");
const darkAttr = stylesText.indexOf(':root[data-theme="dark"] {');
const printAt = stylesText.indexOf("@media print");
if (darkMedia < 0 || darkAttr < 0 || printAt < 0) {
  fail(stylesPath, 1, "token blocks not found (dark media block, dark attribute block, print block)");
} else {
  const darkA = blockTokens(stylesText, stylesText.indexOf("{", stylesText.indexOf(":root:not([data-theme=\"light\"])", darkMedia)));
  const darkB = blockTokens(stylesText, darkAttr + ':root[data-theme="dark"] '.length);
  const print = blockTokens(stylesText, stylesText.indexOf("{", stylesText.indexOf(":root", printAt)));
  for (const [k, v] of darkA) if (darkB.get(k) !== v) fail(stylesPath, lineOf(stylesText, darkAttr), `dark blocks differ for ${k}: media "${v}" vs attribute "${darkB.get(k) ?? "(missing)"}"`);
  for (const k of darkB) if (!darkA.has(k[0])) fail(stylesPath, lineOf(stylesText, darkAttr), `dark attribute block has ${k[0]} but the media block does not`);
  for (const k of darkA.keys()) if (!print.has(k)) fail(stylesPath, lineOf(stylesText, printAt), `print block does not name ${k}`);
}

// ---------- CSS rules ----------
const FONT_SIZE_EXEMPT = new Set([join(SRC, "views", "call.css"), join(SRC, "views", "feedback", "player", "player.css")]);
const WEIGHT_EXEMPT = new Set([join(SRC, "views", "call.css")]);
const REMOVED_ALIASES = /var\(\s*--(muted|good|ring|warn-bg|warn-text|shadow|accent-text)\s*[,)]/g;

for (const file of cssFiles) {
  const raw = readFileSync(file, "utf8");
  const text = stripComments(raw);
  const from = file === stylesPath ? tokenEnd : 0; // token blocks in styles.css are exempt from colour checks

  // declarations: `prop: value;` at any depth (selectors never contain a `:` followed by `;`)
  const declRe = /([\w-]+)\s*:\s*([^;{}]+)(?=;|})/g;
  let m: RegExpExecArray | null;
  while ((m = declRe.exec(text))) {
    const [, prop, valueRaw] = m;
    const at = m.index;
    const line = lineOf(text, at);
    const value = valueRaw.replace(/\s+/g, " ").trim();
    if (at >= from) {
      // colours
      const bare = value.replace(/var\([^)]*\)/g, "").replace(/url\([^)]*\)/g, "").replace(/(["'])(?:\\.|(?!\1).)*\1/g, "");
      for (const h of bare.matchAll(/#[0-9a-fA-F]{3,8}\b/g)) fail(file, line, `hex colour ${h[0]} in "${prop}: ${value}"`);
      // the one allowed computed colour is hsl(var(--call-hue ...) (call avatar)
      for (const f of value.matchAll(/\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch)\((?!\s*var\(--call-hue|from var\(--accent\) l c var\(--wz-hue)/g)) fail(file, line, `${f[1]}() colour in "${prop}: ${value}"`);
      if (COLOUR_PROPS.test(prop)) {
        for (const w of bare.toLowerCase().matchAll(/[a-z]+/g)) if (NAMED.has(w[0])) fail(file, line, `named colour "${w[0]}" in "${prop}: ${value}"`);
      }
    }
    // font-size literals (styles.css token definitions are `--*` properties, never `font-size`)
    if (prop === "font-size" && !FONT_SIZE_EXEMPT.has(file) && at >= from) {
      const bare = value.replace(/var\([^)]*\)/g, "");
      if (/\d(\.\d+)?\s*(px|rem|em|%|pt|vw|vh|cq\w+|ex|ch)\b/.test(bare) || /^(xx-small|x-small|small|medium|large|x-large|xx-large|larger|smaller)$/.test(bare)) {
        fail(file, line, `font-size literal "${value}" (use a --text-* / --title-* token)`);
      }
    }
    if (prop === "font-weight" && !WEIGHT_EXEMPT.has(file)) {
      const n = /^\d+$/.test(value) ? Number(value) : value === "bold" ? 700 : value === "bolder" ? 900 : 0;
      if (n > 600) fail(file, line, `font-weight ${value} is above 600`);
    }
  }
  // reduced motion
  const usesMotion = /(^|[\s;{])(transition(-[a-z-]+)?|animation(-[a-z-]+)?)\s*:|@keyframes/.exec(text);
  if (usesMotion && !/prefers-reduced-motion/.test(text)) {
    fail(file, lineOf(text, usesMotion.index), "uses transition/animation but has no prefers-reduced-motion block");
  }

  for (const a of text.matchAll(REMOVED_ALIASES)) fail(file, lineOf(text, a.index!), `uses removed alias var(--${a[1]})`);
}

// ---------- TSX: filled btn-primary link to #/new outside shell/ ----------
for (const file of tsxFiles) {
  if (rel(file).startsWith(join("web", "src", "shell") + "/")) continue;
  const text = readFileSync(file, "utf8");
  for (const el of text.matchAll(/<a\b(?:[^>=]|=(?!>)|=>)*?>/gs)) {
    const tag = el[0];
    if (/btn-primary/.test(tag) && /#\/new|newInterview\(/.test(tag)) fail(file, lineOf(text, el.index!), "filled btn-primary link to #/new (the shell owns New interview; use an outlined .btn)");
  }
}

if (violations.length) {
  violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  for (const v of violations) console.log(`${v.file}:${v.line}  ${v.msg}`);
  console.log(`\ncheck-ui-tokens: ${violations.length} violation${violations.length === 1 ? "" : "s"} in ${new Set(violations.map((v) => v.file)).size} file(s)`);
  process.exit(1);
}
console.log(`check-ui-tokens: ok (${cssFiles.length} CSS files, ${tsxFiles.length} TSX files)`);
