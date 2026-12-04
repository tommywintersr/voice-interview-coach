// Incremental reader for `claude -p --output-format stream-json --verbose --include-partial-messages`
// (docs/plans/live-progress.md §3.2, Gate review G1, G2, G5, G6, G7). Pure: no I/O, never throws.
// Privacy: model text (thinking, text, partial JSON values) is never stored; only lengths, the top-level
// schema key (mapped through an allowlist by jobs.ts) and array item counts leave this module.

export interface LlmTick {
  phase: "starting" | "thinking" | "writing" | "finishing";
  field: string | null;       // current top-level schema key (raw; jobs.ts maps it through an allowlist)
  items: number;              // completed elements in the current top-level array value (0 if not an array)
  chars: number;              // partial_json (or text_delta) characters of the current output block
}

export interface StreamStats {
  events: number;             // valid JSON lines
  bytes: number;              // raw stdout bytes
  first_event_ms: number | null;
  parse_errors: number;       // lines that were not valid JSON
  broken: boolean;            // progress stopped after an internal or callback error; result capture continues
}

const KEY_MAX = 64;
const TAIL_MAX = 8 * 1024;
const CHARS_TICK_MS = 250;
const NL = 0x0a;

/** Incremental scanner over concatenated partial JSON: tracks string/escape state and depth only (G7). */
export class JsonFieldTracker {
  private inString = false;
  private escape = false;
  private depth = 0;
  private expectKey = false;
  private capturingKey = false;
  private keyBuf = "";
  private keyOverflow = false;
  private lastKey: string | null = null;
  private arrayAtDepth1 = false;
  private _field: string | null = null;
  private _items = 0;

  feed(s: string): void {
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (this.inString) {
        if (this.escape) {
          this.escape = false;
          if (this.capturingKey) this.keyChar(c);
          continue;
        }
        if (c === "\\") {
          this.escape = true;
          if (this.capturingKey) this.keyChar(c);
          continue;
        }
        if (c === '"') {
          this.inString = false;
          if (this.capturingKey) {
            this.capturingKey = false;
            this.lastKey = this.keyOverflow ? null : this.keyBuf;
            this.keyBuf = "";
          } else if (this.depth === 2 && this.arrayAtDepth1) {
            this._items++;
          }
          continue;
        }
        if (this.capturingKey) this.keyChar(c);
        continue;
      }
      switch (c) {
        case '"':
          this.inString = true;
          if (this.depth === 1 && this.expectKey) {
            this.expectKey = false;
            this.capturingKey = true;
            this.keyBuf = "";
            this.keyOverflow = false;
          }
          break;
        case ":":
          if (this.depth === 1) {
            this._field = this.lastKey;
            this._items = 0;
            this.arrayAtDepth1 = false;
          }
          break;
        case ",":
          if (this.depth === 1) this.expectKey = true;
          break;
        case "{":
          this.depth++;
          if (this.depth === 1) this.expectKey = true;
          break;
        case "[":
          this.depth++;
          if (this.depth === 2) this.arrayAtDepth1 = true;
          break;
        case "}":
        case "]":
          if (this.depth > 0) this.depth--;
          if (this.depth === 2 && this.arrayAtDepth1) this._items++;
          break;
        default:
          break;
      }
    }
  }

  private keyChar(c: string): void {
    if (this.keyBuf.length < KEY_MAX) this.keyBuf += c;
    else this.keyOverflow = true;
  }

  get field(): string | null { return this._field; }
  get items(): number { return this._items; }
}

type BlockKind = "structured" | "text" | "other";

/** Feed raw stdout Buffers; calls onResult(line) for each `type:"result"` line and onTick on meaningful changes. Never throws. */
export class StreamReader {
  private readonly onTick?: (t: LlmTick) => void;
  private readonly onResult: (line: string) => void;
  private readonly t0: number;
  private pending: Buffer[] = [];
  private _tail = "";
  private _events = 0;
  private _bytes = 0;
  private _firstMs: number | null = null;
  private _parseErrors = 0;
  private _broken = false;

  private phase: LlmTick["phase"] | null = null;
  private tracker: JsonFieldTracker | null = null;
  private chars = 0;
  private structuredEnded = false;
  private blocks = new Map<number, BlockKind>();
  private last: LlmTick | null = null;
  private lastTickAt = 0;

  constructor(opts: { onTick?: (t: LlmTick) => void; onResult: (line: string) => void; t0?: number }) {
    this.onTick = opts.onTick;
    this.onResult = opts.onResult;
    this.t0 = opts.t0 ?? Date.now();
  }

  /** Splits on byte 0x0A and decodes only complete lines, so multi-byte characters never break (G1). */
  push(chunk: Buffer): void {
    try {
      this._bytes += chunk.length;
      let start = 0;
      for (;;) {
        const nl = chunk.indexOf(NL, start);
        if (nl < 0) break;
        const piece = chunk.subarray(start, nl);
        const lineBuf = this.pending.length ? Buffer.concat([...this.pending, piece]) : piece;
        this.pending = [];
        this.line(lineBuf.toString("utf8"));
        start = nl + 1;
      }
      if (start < chunk.length) this.pending.push(Buffer.from(chunk.subarray(start)));
    } catch {
      this._broken = true;
    }
  }

  /** Processes any final unterminated line. */
  end(): void {
    try {
      if (this.pending.length) {
        const buf = Buffer.concat(this.pending);
        this.pending = [];
        this.line(buf.toString("utf8"));
      }
    } catch {
      this._broken = true;
    }
  }

  stats(): StreamStats {
    return {
      events: this._events, bytes: this._bytes, first_event_ms: this._firstMs,
      parse_errors: this._parseErrors, broken: this._broken,
    };
  }

  /** Last 8 KB of lines that do not start with `{` (usage-limit or error text). */
  tail(): string {
    return this._tail;
  }

  private addTail(line: string): void {
    this._tail = this._tail ? `${this._tail}\n${line}` : line;
    if (this._tail.length > TAIL_MAX) this._tail = this._tail.slice(this._tail.length - TAIL_MAX);
  }

  private line(raw: string): void {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line.trim()) return;
    if (!line.trimStart().startsWith("{")) {
      this._parseErrors++;
      this.addTail(line);
      return;
    }
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      // G2: a truncated JSON line is counted and dropped, never added to the tail.
      this._parseErrors++;
      return;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      this._parseErrors++;
      return;
    }
    this._events++;
    if (this._firstMs === null) this._firstMs = Date.now() - this.t0;
    const o = obj as { type?: unknown; event?: unknown };
    if (o.type === "result") {
      try { this.onResult(line); } catch { /* the caller's problem; capture continues */ }
      return;
    }
    if (o.type !== "stream_event" || this._broken) return;
    try {
      this.event(o.event);
    } catch {
      this._broken = true;
    }
  }

  private event(ev: unknown): void {
    if (!ev || typeof ev !== "object") return;
    const e = ev as { type?: unknown; index?: unknown; content_block?: unknown; delta?: unknown };
    const index = typeof e.index === "number" ? e.index : -1;
    switch (e.type) {
      case "message_start":
        if (this.phase === null) this.phase = "starting";
        break;
      case "content_block_start": {
        const cb = (e.content_block ?? {}) as { type?: unknown; name?: unknown };
        if (cb.type === "tool_use" && cb.name === "StructuredOutput") {
          // G6: a second StructuredOutput block only resets the tracker and chars.
          this.blocks.set(index, "structured");
          this.tracker = new JsonFieldTracker();
          this.chars = 0;
          this.structuredEnded = false;
          this.phase = "writing";
        } else if (cb.type === "text") {
          this.blocks.set(index, "text");
          if (!this.structuredEnded) {
            this.tracker = null;
            this.phase = "writing";
          }
        } else {
          this.blocks.set(index, "other");
          if (!this.structuredEnded) this.phase = "thinking";
        }
        break;
      }
      case "content_block_delta": {
        const kind = this.blocks.get(index);
        const d = (e.delta ?? {}) as { type?: unknown; partial_json?: unknown; text?: unknown };
        if (d.type === "input_json_delta" && kind === "structured" && typeof d.partial_json === "string") {
          this.tracker?.feed(d.partial_json);
          this.chars += d.partial_json.length;
        } else if (d.type === "text_delta" && kind === "text" && !this.structuredEnded && typeof d.text === "string") {
          this.chars += d.text.length;   // G19(d): length only
        }
        // thinking_delta / signature_delta: content ignored.
        break;
      }
      case "content_block_stop":
        if (this.blocks.get(index) === "structured") {
          this.structuredEnded = true;   // G5: stays finishing until another StructuredOutput block starts
          this.phase = "finishing";
        }
        break;
      case "message_stop":
        this.phase = "finishing";
        break;
      default:
        return;
    }
    this.tick();
  }

  private tick(): void {
    if (!this.onTick || this._broken || this.phase === null) return;
    const t: LlmTick = {
      phase: this.phase,
      field: this.phase === "writing" ? this.tracker?.field ?? null : null,
      items: this.phase === "writing" ? this.tracker?.items ?? 0 : 0,
      chars: this.chars,
    };
    const l = this.last;
    const changed = !l || l.phase !== t.phase || l.field !== t.field || l.items !== t.items;
    const now = Date.now();
    if (!changed) {
      if (l && l.chars === t.chars) return;
      if (now - this.lastTickAt < CHARS_TICK_MS) return;
    }
    this.last = t;
    this.lastTickAt = now;
    try {
      this.onTick(t);
    } catch {
      this._broken = true;
    }
  }
}
