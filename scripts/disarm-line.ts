// pnpm phone:disarm — put the phone line back to neutral when the server is down (docs/plans/phone-in.md §1).
// GET → PATCH NEUTRAL_PATCH (only if the agent is not already neutral) → GET, verifying the number is unchanged.
// Exit codes: 0 neutral, 1 failed, 2 NUMBER CHANGED / no number. Never prints the API key or prompt text.
import { LineSafetyError, NEUTRAL_PATCH, diffSent, getAgent, isNeutral, patchAndVerify, toPhonicApiError } from "../server/phonic.ts";

async function main() {
  const t0 = Date.now();
  const agent = await getAgent();
  const numbers = agent.phone_numbers ?? [];
  console.log(`GET agent: ${Date.now() - t0} ms; phone numbers attached: ${numbers.length}${numbers.length ? ` (${numbers.join(", ")})` : ""}`);
  if (!numbers.length) {
    console.error("No phone number is attached to the agent. Add one in the Phonic dashboard. Nothing was sent.");
    process.exit(2);
  }
  if (isNeutral(agent) && !diffSent(NEUTRAL_PATCH, agent).length) {
    console.log("The line is already neutral. No PATCH sent.");
    return;
  }
  const r = await patchAndVerify(NEUTRAL_PATCH, { before: agent });
  console.log(`PATCH neutral: ${r.patch_ms} ms; verified in ${r.verify_ms} ms (${r.verify_gets} GET)`);
  console.log(`Phone numbers after: ${JSON.stringify(r.after.phone_numbers)} (unchanged)`);
  console.log("The line is neutral: callers hear the 'no session' line.");
}

main().catch((e) => {
  if (e instanceof LineSafetyError) {
    console.error(`${e.kind === "number_changed" ? "NUMBER CHANGED: " : ""}${e.message}`);
    process.exit(e.kind === "verify_failed" ? 1 : 2);
  }
  if (e instanceof Error && !e.name.startsWith("Phonic")) {
    console.error(`phone:disarm failed: ${e.message}`);
    process.exit(1);
  }
  const err = toPhonicApiError(e);
  console.error(`phone:disarm failed: ${err.message}. ${err.userMessage}`);
  process.exit(1);
});
