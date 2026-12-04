# Phonic updates since the 2026-11-25 reference

Checked 2026-11-26. Baseline: `docs/phonic-research.md` (2026-11-25), `server/phonic.ts`, `web/src/phonic/client.ts`, `phonic@^0.33.7` in `package.json`. Research only: no Phonic API calls were made, and no key was used.

Sources fetched (all 2026-11-26): https://docs.phonic.ai/llms.txt, https://phonic.ai/pricing, https://docs.phonic.ai/docs/get-started/overview.md, https://docs.phonic.ai/docs/get-started/installation/mcp_server.md, https://docs.phonic.ai/docs/platform/retention.md, https://docs.phonic.ai/docs/platform/rate_limits.md, https://docs.phonic.ai/docs/build/tools/transfer_tools.md, https://docs.phonic.ai/docs/build/agents/voices.md, https://docs.phonic.ai/asyncapi.json, https://registry.npmjs.org/phonic, https://github.com/Phonic-Co/phonic-node/releases, plus one web search on the Phonic-1 launch.

Limits of this research: Phonic publishes **no changelog or release-notes page** (the docs index has none), and the GitHub releases are bare "SDK regeneration" bot entries with no notes. "What changed" is therefore inferred from the live specs and secondary coverage, and I mark that where it matters.

## Findings

**Models.** Phonic-1 is "the latest" per the docs overview, model ID `phonic-1`. Secondary coverage dates the launch to 2026-10-29, with a $27.5M Series A, sub-600 ms speech-in to speech-out claimed (Artificial Analysis measured 0.61 s to first audio), and 50+ languages (siliconangle, speechtechmag, orcarouter.ai, explainx.ai; vendor claims, unverified). One aggregator gives the ID as `phonic_v1`; the docs say `phonic-1`, and we already use `phonic-1` successfully. `phonic-1.1` is in the `model` enum in the AsyncAPI spec with no description anywhere. Treat it as unreleased or beta; do not pin it. `phonic_model` is deprecated in favour of `model` (we do not send it).

**Config fields.** Nothing in the docs is new relative to our reference. Checked against the AsyncAPI spec:
- `turn_taking` (six values), `min_words_to_interrupt`, `enable_assistant_backchannel` and its aggressiveness, `audio_speed`, `push_to_talk`, `additional_voice_ids`, `additional_params` (an open object with no documented keys) are all as before.
- There is **no emotion or style control parameter**. Voices carry a fixed "style" tag only. The voices page lists 39 base voices (the live API returned 42 on 2026-11-25, so the page lags). Custom voices appear in `voices.list` for Enterprise.
- Language support is not listed on the voices page; the overview says 50+ with mid-call switching.

**Word timings: not available.** `audio_chunk.timings` exists but is only latency-breakdown metrics (named millisecond durations, first chunk of a turn only). It is not word-level. Per-turn `started_at` plus `duration_ms` remains the only timing in transcripts. For caption sync we must either estimate word positions inside a turn (proportional to character count) or run our own forced alignment on the `audio_url` recording.

**Multi-agent / panel.** The only built-in is `built_in_transfer_to_agent` (`agents_to_transfer_to`, always `sync`, only `require_speech_before_tool_call` applies, other flags return 400). The page does not say whether context carries over, whether the voice changes, or whether it works over WebSocket. There is no true multi-voice-in-one-call feature. `additional_voice_ids` picks one random voice per conversation, not several. Two-interviewer panel options, in order of cost:
1. One agent, one voice, prompt plays both interviewers (cheapest, no voice change).
2. Two agents, transfer tool (needs a spike; the voice change and context carry are unknown).
3. Our server drives two sequential WebSocket sessions with a hand-off summary through `add_system_message` or template variables (most control, most work).

**Tools.** Unchanged from the reference (built-ins, webhook, WebSocket, context tools). Phonic-1 is advertised as able to call tools while the caller is still speaking.

**Retention and deletion.** `conversations.delete` removes transcripts and audio. It is irreversible, scheduled immediately but **asynchronous** (data may exist briefly afterwards), and **refused while the conversation is active**. Custom retention windows, zero data retention and PII redaction are **Enterprise-only** (403 `data_retention_not_allowed` / `redaction_not_allowed`). Deleting transcripts also removes tool calls, extractions, summaries, prompts and template variables. Audit logs are Enterprise-only. Webhooks are not affected by retention windows.

**Webhooks.** Events are `conversation.ended`, `conversation.analysis`, `conversation.transferred` (new in the docs index since we last looked: `conversation.transferred` has its own page). Svix-signed, as before. We have none registered and do not need one (we poll).

**MCP server.** `https://mcp.phonic.ai/mcp` exposes **every REST endpoint as an MCP tool** (agents, conversations, voices, projects) plus `get_doc_page` for reading the docs. Auth is OAuth through the browser, or an API key as a bearer token (with that key's permissions). Supported clients include Claude Code, Codex, Cursor and Claude custom connectors. Useful for a developer inspecting agents and conversations from Claude Code. Not useful at runtime. Caution: connecting it with our real key gives an assistant write access to the production agent that holds the phone number.

**Rate limits.** Unchanged: 500 req/s shared for `/sts/ws` plus SIP outbound, 5 req/s for `/conversations/outbound_call`, 500 req/s for everything else. No concurrency numbers on that page. Concurrency comes from the plan: Starter 10 concurrent calls and 10 agents (matches the 10 and 10 we observed on the workspace, so we are on Starter or equivalent), Pro 50.

**Pricing and free credits** (https://phonic.ai/pricing, 2026-11-26):
- Starter $0.07/min, no minimum. Pro $0.065/min with a $200 monthly minimum. Enterprise custom.
- **Free credits: $250 per month for sign-ups by Nov 30** (4 days from today). Whether our workspace qualifies, and whether it renews monthly, is not stated; check the dashboard.
- **Silence over 10 seconds is billed at a 95% discount.** Good for an interview app: candidate thinking time is nearly free.
- Telephony minutes and phone-number rental are **not listed** on the pricing page. Still unknown.
- Overview page repeats "starting at $0.07".

**SDK.** npm `latest` is **0.33.7** (released 23 Nov), which is exactly what we resolve. The 0.33.x line is eight bot regenerations from 3 Nov to 23 Nov, roughly one every few days; no breaking changes are announced. Our caret range `^0.33.7` on a 0.x package allows only 0.33.x, so a 0.34 release will not install automatically. The docs index also lists `llms.txt`-style `.md` pages for every doc page, which we already know.

## Cost per minute (our usage)

- Browser interview: $0.07/min. A 15-minute interview is about $1.05; a 30-minute one about $2.10. Long silences cost 5% of that, so real cost is slightly lower.
- $250 of credits covers about 3,570 minutes at Starter, enough for roughly 240 fifteen-minute sessions in a month.
- Phone (dial-in on `interview-practice`): the same per-minute rate applies at least; any telephony surcharge and number rental are undocumented. Verify on the first invoice.
- Pay-rehearsal (replaying a call): the replay endpoints exist; their cost is not documented.

## What might break us

Nothing found that is a confirmed break. Risks, in order:
1. **`phonic-1.1` or a new default model.** We pin `model: "phonic-1"` via `buildStablePatch`, so a silent default change does not hit the agent, but an inline conversation `config` sends no `model`. If Phonic changes the default, web and outbound conversations would move while the agent stays on `phonic-1`. Low probability; cheap fix (send `model` in `perSessionFields`).
2. **Deprecations that touch us: none.** We do not use `phonic_model`, agent-level `vad_*`, or `update_system_prompt`.
3. **SDK drift.** Bot regenerations ship every few days with no notes. `^0.33.7` is safe from minor bumps, but a lockfile refresh could pick up a regeneration that changes a type (`Phonic.ConfigPayload`, `Phonic.BuiltInToolConfigs`). `pnpm typecheck` is our canary.
4. **Delete races.** `deleteConversation` is asynchronous and refused for active conversations; code that deletes right after hang-up can get an error or leave data briefly visible.
5. **Free-credit deadline** is a business issue, not a break.

## What the app could use

- Silence discount: raise `no_input_poke_sec` thinking time is nearly free; no change needed, but worth knowing when tuning `very_patient`.
- Delete API for pay rehearsal: usable today, with the async and active-call caveats. Retention windows need Enterprise, so deletion must be explicit from our server.
- Panel interviewers: see the three options above; start with option 1, spike option 2.
- Better captions: no word timings from Phonic. Estimate within turns or align `audio_url` audio ourselves.

## Proposed TODOs

1. Claim the free credits before 2026-11-30: check the dashboard for the $250 offer on this workspace. Evidence: phonic.ai/pricing "sign-ups by Nov 30". Effort S. Plan: new.
2. Send `model: "phonic-1"` in `perSessionFields` so web and outbound conversations cannot drift if the default changes. Evidence: `server/phonic.ts` sets model only on the agent; spec says "omit to use current default". Effort S. Plan: call-sync.
3. Review player: estimate word offsets inside each turn from `started_at` and `duration_ms`; do not wait for Phonic word timings. Evidence: AsyncAPI `timings` is latency only; items have turn-level times only. Effort M. Plan: review-player.
4. Make `deleteConversation` robust: skip or retry while active, treat async removal as eventual, and confirm with a follow-up GET returning 404. Evidence: retention page ("active conversation cannot be deleted", "runs asynchronously"). Effort S. Plan: pay-rehearsal.
5. Spike a two-interviewer panel: one agent playing two roles first; then test `built_in_transfer_to_agent` over a WebSocket for voice change and context carry-over (docs silent). Evidence: transfer_tools page. Effort M. Plan: new.
6. Add a per-session cost estimate ($0.07/min, 95% off silence over 10 s) to the session summary, and confirm phone-minute and number costs on the first invoice. Evidence: pricing page; telephony not listed. Effort S. Plan: phone-next.
7. Optionally connect the Phonic MCP server (`https://mcp.phonic.ai/mcp`) to a developer Claude Code with OAuth only, never our API key. Evidence: MCP page. Effort S. Plan: new.
8. Pin a regenerated-SDK canary: run `pnpm typecheck` on every lockfile change before bumping `phonic`. Evidence: eight bot-only releases in 20 days, no notes. Effort S. Plan: new.
