// LLM access through headless Claude Code (`claude -p`), gate item 9.
// No API key on this machine; this is the only backend. Keep `complete` as the single entry point.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { StreamReader, type LlmTick, type StreamStats } from "./llm-stream.ts";

export type { LlmTick } from "./llm-stream.ts";

export type LlmErrorKind = "timeout" | "usage_limit" | "bad_output" | "process";

export class LlmError extends Error {
  kind: LlmErrorKind;
  constructor(kind: LlmErrorKind, message: string) {
    super(message);
    this.name = "LlmError";
    this.kind = kind;
  }
}

const KILL_GRACE_MS = 5_000;
const USAGE_LIMIT_RE =
  /(usage limit|limit reached|limit will reset|rate limit|rate_limit|out of (extra )?usage|credit balance is too low|quota exceeded|\b5-hour limit|weekly limit)/i;

function cleanedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (k === "ANTHROPIC_API_KEY" || k === "PHONIC_API_KEY" || k === "MY_PHONE_NUMBER" || k === "CLAUDECODE") continue;
    if (k.startsWith("CLAUDE_CODE_")) continue;
    env[k] = v;
  }
  return env;
}

export interface RawRun {
  stdout: string; stderr: string; code: number | null; ms: number;
  stream?: StreamStats & { result: boolean };   // stream mode only
}

// G4: set once a stream run exits 0 without a result line; json mode for the rest of the process.
let streamOff = false;
const STREAM_FLAGS = ["--output-format", "stream-json", "--verbose", "--include-partial-messages"];

function runClaude(args: string[], stdin: string, timeoutMs: number, stream?: { onTick?: (t: LlmTick) => void }): Promise<RawRun> {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "interview-llm-"));
  const t0 = Date.now();
  return new Promise<RawRun>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let killTimer: NodeJS.Timeout | null = null;
    const cleanup = () => {
      if (killTimer) clearTimeout(killTimer);
      try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* ignore */ }
    };
    const child = spawn("claude", args, { cwd, env: cleanedEnv(), stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let resultLine: string | null = null;
    const reader = stream
      ? new StreamReader({ onTick: stream.onTick, onResult: (line) => { resultLine = line; }, t0 })
      : null;
    child.stdout.on("data", (b: Buffer) => {
      if (!reader) out.push(b);
      else if (!timedOut) reader.push(b);   // G8: no tick after a timeout
    });
    child.stderr.on("data", (b: Buffer) => err.push(b));
    child.stdin.on("error", () => { /* child may exit before reading stdin; surfaced via exit code */ });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      killTimer = setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, KILL_GRACE_MS);
    }, timeoutMs);

    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new LlmError("process", `Could not start claude: ${e.message}`));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (timedOut) {
        reject(new LlmError("timeout", "Claude took too long. Try again."));
        return;
      }
      if (reader) {
        reader.end();
        const line = resultLine as string | null;
        resolve({
          stdout: line ?? reader.tail(),
          stderr: Buffer.concat(err).toString("utf8"),
          code,
          ms: Date.now() - t0,
          stream: { ...reader.stats(), result: line !== null },
        });
        return;
      }
      resolve({
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        code,
        ms: Date.now() - t0,
      });
    });
    child.stdin.end(stdin);
  });
}

function stripFence(s: string): string {
  const t = s.trim();
  const m = t.match(/^```(?:json)?\s*\n([\s\S]*?)\n?```\s*$/i);
  return m ? m[1] : t;
}

function firstLine(s: string, max = 300): string {
  const line = s.trim().split("\n").find((l) => l.trim()) ?? "";
  return line.length > max ? line.slice(0, max) + "…" : line;
}

/** Parse the CLI envelope. Returns the candidate payload (object for schema calls, string otherwise). Exported for check-jobs. */
export function parseEnvelope(run: RawRun, wantStructured: boolean): unknown {
  let env: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(run.stdout.trim());
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) env = parsed as Record<string, unknown>;
  } catch { /* handled below */ }

  const resultText = typeof env?.result === "string" ? (env.result as string) : "";
  const usageHay = `${run.stderr}\n${resultText}\n${env ? "" : run.stdout}`;
  if (USAGE_LIMIT_RE.test(usageHay) && (run.code !== 0 || env?.is_error === true || !env)) {
    const msg = firstLine(USAGE_LIMIT_RE.test(resultText) ? resultText : USAGE_LIMIT_RE.test(run.stderr) ? run.stderr : run.stdout);
    throw new LlmError("usage_limit", msg || "Claude usage limit reached.");
  }
  if (run.code !== 0) {
    throw new LlmError("process", `claude exited with code ${run.code}: ${firstLine(run.stderr || resultText || run.stdout) || "no output"}`);
  }
  if (!env) throw new LlmError("bad_output", "claude returned output that is not JSON.");
  if (env.is_error === true) {
    throw new LlmError("process", `claude reported an error: ${firstLine(resultText) || String(env.subtype ?? "unknown")}`);
  }
  if (!wantStructured) return resultText;
  if (env.structured_output !== undefined && env.structured_output !== null) return env.structured_output;
  if (!resultText) throw new LlmError("bad_output", "claude returned no structured output.");
  try {
    return JSON.parse(stripFence(resultText));
  } catch {
    throw new LlmError("bad_output", "claude returned text that is not valid JSON.");
  }
}

function formatZodError(e: z.ZodError): string {
  return e.issues
    .slice(0, 12)
    .map((i) => `- ${i.path.length ? i.path.join(".") : "(root)"}: ${i.message}`)
    .join("\n");
}

export async function complete<T>(opts: {
  system: string;
  prompt: string;
  schema?: z.ZodType<T>;
  effort: "low" | "medium" | "high";
  timeoutMs: number;
  onProgress?: (t: LlmTick & { attempt: number }) => void;
}): Promise<T> {
  const { system, schema, effort, timeoutMs, onProgress } = opts;
  const head = ["-p", "--model", "opus", "--fallback-model", "sonnet", "--effort", effort];
  const args: string[] = [];
  if (schema) {
    // The CLI's validator does not know the 2020-12 meta-schema URI; drop `$schema`.
    const { $schema: _ignored, ...jsonSchema } = z.toJSONSchema(schema, { io: "output" }) as Record<string, unknown>;
    args.push("--json-schema", JSON.stringify(jsonSchema));
  }
  args.push(
    "--system-prompt", system,
    "--tools", "",
    "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--disable-slash-commands",
    "--safe-mode",
    "--permission-prompts", "none",
    "--no-session-persistence",
  );

  // G9: json mode is byte-identical to the old args; stream mode swaps the format flags at the same position.
  const argsFor = (stream: boolean) => [...head, ...(stream ? STREAM_FLAGS : ["--output-format", "json"]), ...args];
  const progress = (t: LlmTick & { attempt: number }) => {
    try { onProgress?.(t); } catch { /* progress is decoration */ }
  };

  let prompt = opts.prompt;
  for (let attempt = 0; attempt < 2; attempt++) {
    const n = attempt + 1;
    progress({ phase: "starting", field: null, items: 0, chars: 0, attempt: n });
    // G3: read at call time.
    const stream = process.env.LLM_STREAM !== "0" && !streamOff;
    let run = await runClaude(argsFor(stream), prompt, timeoutMs,
      stream ? { onTick: onProgress ? (t) => progress({ ...t, attempt: n }) : undefined } : undefined);
    if (stream && run.code === 0 && run.stream && !run.stream.result) {
      // G4: no result line from a clean exit. Switch this process to json mode and redo this attempt.
      const s = run.stream;
      console.log(`[llm] stream_no_result attempt=${n} ms=${run.ms} events=${s.events} stream_bytes=${s.bytes} parse_errors=${s.parse_errors}`);
      streamOff = true;
      progress({ phase: "starting", field: null, items: 0, chars: 0, attempt: n });
      run = await runClaude(argsFor(false), prompt, timeoutMs);
    }
    const st = run.stream;
    console.log(`[llm] attempt=${n} effort=${effort} ms=${run.ms} code=${run.code} out_bytes=${run.stdout.length}${st
      ? ` events=${st.events} stream_bytes=${st.bytes} first_event_ms=${st.first_event_ms ?? "-"} parse_errors=${st.parse_errors} broken=${st.broken ? 1 : 0}`
      : ""}`);
    let payload: unknown;
    try {
      payload = parseEnvelope(run, !!schema);
    } catch (e) {
      if (e instanceof LlmError && e.kind === "bad_output" && attempt === 0) {
        prompt = `${opts.prompt}\n\n---\nYour previous reply could not be parsed: ${e.message} Reply with only a JSON object that matches the schema.`;
        continue;
      }
      throw e;
    }
    if (!schema) return payload as T;
    const parsed = schema.safeParse(payload);
    if (parsed.success) return parsed.data;
    if (attempt === 0) {
      prompt = `${opts.prompt}\n\n---\nYour previous reply failed validation:\n${formatZodError(parsed.error)}\nReply again with a JSON object that fixes these errors and matches the schema.`;
      continue;
    }
    throw new LlmError("bad_output", `Claude's reply did not match the expected shape:\n${formatZodError(parsed.error)}`);
  }
  throw new LlmError("bad_output", "Claude's reply could not be used.");
}
