// pnpm check:llm — one tiny schema call through llm.complete (gate item 9).
import { z } from "zod";
import { complete, LlmError } from "../server/llm.ts";

const Schema = z.object({ ok: z.boolean(), word: z.string() });

const t0 = Date.now();
try {
  const out = await complete({
    system: "You return small JSON objects. Follow the schema exactly.",
    prompt: 'Return ok=true and word="ready".',
    schema: Schema,
    effort: "low",
    timeoutMs: 60_000,
  });
  console.log(`ok=${out.ok} word=${JSON.stringify(out.word)} latency_ms=${Date.now() - t0}`);
  process.exit(out.ok ? 0 : 1);
} catch (e) {
  const kind = e instanceof LlmError ? e.kind : "unknown";
  console.error(`FAILED kind=${kind} latency_ms=${Date.now() - t0}: ${(e as Error).message}`);
  process.exit(1);
}
