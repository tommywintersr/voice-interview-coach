// pnpm check:llm-stream — two real `claude -p` calls (docs/plans/live-progress.md Gate review G21):
// the check-llm schema call once in stream mode and once with LLM_STREAM=0. Both must be schema-valid.
// Prints tick phase/field/items and the [llm] counts only, never content.
import { z } from "zod";
import { complete, LlmError, type LlmTick } from "../server/llm.ts";

const Schema = z.object({ ok: z.boolean(), word: z.string() });
let fails = 0;

async function run(mode: "stream" | "json"): Promise<void> {
  process.env.LLM_STREAM = mode === "stream" ? "1" : "0";
  const ticks: string[] = [];
  const logs: string[] = [];
  const realLog = console.log;
  console.log = (...a: unknown[]) => { const l = a.map(String).join(" "); logs.push(l); realLog(l); };
  const t0 = Date.now();
  try {
    const out = await complete({
      system: "You return small JSON objects. Follow the schema exactly.",
      prompt: 'Return ok=true and word="ready".',
      schema: Schema,
      effort: "low",
      timeoutMs: 60_000,
      onProgress: (t: LlmTick & { attempt: number }) => { ticks.push(`${t.attempt}:${t.phase}/${t.field ?? "-"}/${t.items}`); },
    });
    const valid = Schema.safeParse(out).success && out.ok === true;
    console.log = realLog;
    const llm = logs.filter((l) => l.startsWith("[llm]"));
    console.log(`${valid ? "PASS" : "FAIL"}  ${mode}: schema-valid result, ok=${out.ok} latency_ms=${Date.now() - t0}`);
    console.log(`      ticks (${ticks.length}): ${ticks.join(" ")}`);
    if (mode === "stream") {
      const last = llm[llm.length - 1] ?? "";
      const has = /events=\d+ stream_bytes=\d+ first_event_ms=\S+/.test(last) && !llm.some((l) => l.includes("stream_no_result"));
      console.log(`${has ? "PASS" : "FAIL"}  stream: ran in stream mode with a result line`);
      if (!has) fails++;
    } else {
      const plain = llm.length > 0 && llm.every((l) => !l.includes("events="));
      console.log(`${plain ? "PASS" : "FAIL"}  json: ran in json mode (no stream counts)`);
      if (!plain) fails++;
    }
    if (!valid) fails++;
  } catch (e) {
    console.log = realLog;
    fails++;
    console.log(`FAIL  ${mode}: kind=${e instanceof LlmError ? e.kind : "unknown"} latency_ms=${Date.now() - t0}`);
  }
}

await run("stream");
await run("json");
console.log(fails ? `FAILED: ${fails}` : "ALL PASS");
process.exit(fails ? 1 : 0);
