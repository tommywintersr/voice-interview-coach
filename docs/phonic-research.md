# Phonic Platform: Technical Reference for the Interview-Practice Agent

Researched 2026-11-25. Sources: the docs index (`https://docs.phonic.ai/llms.txt`), the OpenAPI 3.1 spec (`https://docs.phonic.ai/openapi.json`), the AsyncAPI 2.6 spec for the WebSocket (`https://docs.phonic.ai/asyncapi.json`), the npm package `phonic@0.33.7` (README, `reference.md`, `.d.ts` files), PyPI `phonic@0.33.10` (GitHub `Phonic-Co/phonic-python` README/reference), Phonic's official repos (`Phonic-Co/phonic-web-demo`, `Phonic-Co/phonic-examples`, `Phonic-Co/skills`), and read-only GET calls against the live API.

Conventions:
- Every doc page has a clean Markdown version at `<page URL>.md`. The URLs below are the canonical page URLs.
- **INFERRED** marks anything I concluded without reading it directly.
- `docs.phonic.co` serves the same content as `docs.phonic.ai`. Phonic's own skills say "Always use the `.ai` domain ... `phonic.co` addresses still resolve for backward compatibility" (https://github.com/Phonic-Co/skills/blob/main/skills/phonic-websockets/SKILL.md). The dashboard links in the docs still point to `phonic.co/...` in places.

---

## TL;DR: recommended architecture

| Concern | Recommendation | Source |
|---|---|---|
| Browser sessions | The backend mints a session token (`POST /v1/auth/session_token`). The browser opens `wss://api.phonic.ai/v1/sts/ws?session_token=...` with a raw browser `WebSocket`, sends a `config` message (`agent` plus per-session `template_variables`), then streams base64 PCM16 `audio_chunk`s of about 20 ms. There is no browser SDK; Phonic's Next.js demo does exactly this. | §3 |
| Phone: agent calls user | `POST /v1/conversations/outbound_call` with `to_phone_number` plus `config.agent` and `config.template_variables`. It goes out through Phonic's own Twilio account, so **no Twilio account is needed**. | §4 |
| Phone: user calls agent | Create or update the agent with `phone_number: "assign-automatically"`. Set an agent `configuration_endpoint` so that at call start your server gets `from_phone_number` and returns the interview's `template_variables` or `system_prompt`. | §4 |
| Per-session JD/role/topic | Use custom template variables (`{{company}}`, `{{role}}`, `{{job_description}}`, ...) in the agent prompt, passed per conversation as plain strings. | §2.3 |
| Ending the interview | Add the built-in tool `natural_conversation_ending`, set `max_conversation_duration_sec`, and use `no_input_*`. | §2.5, §2.7 |
| Post-call feedback | The `conversation.ended` webhook (svix-signed) carries the full conversation object with `items[]` (role, transcript, `started_at`, `duration_ms`). Feed it to your own LLM. Optionally use Phonic extraction schemas for typed scores. | §5 |

---

## 1. Auth, base URL, versioning

**Base URL:** `https://api.phonic.ai/v1`. OpenAPI `servers: [{url: "https://api.phonic.ai/v1"}]` (https://docs.phonic.ai/openapi.json). The WebSocket host is `wss://api.phonic.ai/` and the channel is `/v1/sts/ws` (https://docs.phonic.ai/asyncapi.json).

**Versioning:** a path prefix, `/v1`. The OpenAPI `info.version` is `"1.0.0"`. I found no version header and no date-based versioning.

**REST auth header** (https://docs.phonic.ai/docs/platform/authentication/overview):
```http
Authorization: Bearer <PHONIC_API_KEY or JWT>
```
Keys look like `ph_...`. The OpenAPI security scheme is `bearerAuth` (`http`, `bearer`).

**The three auth mechanisms** (https://docs.phonic.ai/docs/platform/authentication/overview):

| Mechanism | Lifetime | Use |
|---|---|---|
| API key | until rotated or deleted | server-to-server; "Never expose to a browser" |
| Session token (`ph_session_...`) | 60 s–1 h (default 300 s) | browser or mobile; minted from the API key |
| JWT (customer-signed, EdDSA/RS256/ES256) | your choice (≤ 15 min recommended) | enterprise; requires a `conversation_id` claim |

**WebSocket auth:** pass credentials as a query parameter, because browsers can't set headers. Use `?session_token=<token>` or `?jwt=<jwt>`. Server-side clients can instead send the `Authorization: Bearer` header on the handshake (https://docs.phonic.ai/docs/platform/authentication/overview).

**API key scopes** (https://docs.phonic.ai/docs/platform/authentication/api-keys):
- `scope.project_access` is `all` or `selected` (with `project_ids`).
- `scope.workspace_access` is a boolean. It is needed for `GET/PATCH /v1/workspace`, creating projects, and managing keys.
- Creating webhooks also needs workspace access (https://docs.phonic.ai/api-reference/webhooks/create).

**Projects:** most endpoints take an optional `?project=<name>` query parameter (default `main`).

**SDK clients:**
```ts
// npm i phonic   (v0.33.7, Fern-generated, dependency: ws)
import { PhonicClient, PhonicError, Phonic } from "phonic";
const client = new PhonicClient({ apiKey: process.env.PHONIC_API_KEY });
// options: baseUrl, environment, headers, timeoutInSeconds, maxRetries (default 2), fetch,
//          logging, auth, reconnectConversationOnAbnormalDisconnect
```
```python
# pip install phonic   (v0.33.10)
from phonic import Phonic, AsyncPhonic
client = Phonic(api_key=os.getenv("PHONIC_API_KEY"))
```
Sources: https://docs.phonic.ai/docs/get-started/installation/typescript_sdk, https://docs.phonic.ai/docs/get-started/installation/python_sdk, and the npm `phonic` README. The README lists TS SDK runtimes as "Node.js 18+, Vercel, Cloudflare Workers, Deno v1.25+, Bun 1.0+, React Native". **Browsers are not listed** (see §3.5).

**Errors:**
- `400` returns `{ "error": { "message": "..." }, "param_errors": { "<field>": "<msg>" } }`.
- Other errors return `{ "error": { "message", "code"? } }`.
- The TS SDK throws `PhonicError` with `statusCode`, `message`, `body`, and `rawResponse`.

---

## 2. Agents

### 2.1 Endpoints

All of these are under `https://api.phonic.ai/v1` (https://docs.phonic.ai/api-reference/agents/*).

| Op | HTTP | TS SDK | Python SDK |
|---|---|---|---|
| List | `GET /agents?project=main` | `client.agents.list({ project })` | `client.agents.list(...)` |
| Create | `POST /agents?project=main` | `client.agents.create({...})` | `client.agents.create(...)` |
| Upsert (by name) | `PUT /agents/upsert` | `client.agents.upsert({...})` | `client.agents.upsert(...)` |
| Get | `GET /agents/{nameOrId}?project=main` | `client.agents.get(nameOrId, { project })` | `client.agents.get(...)` |
| Update | `PATCH /agents/{nameOrId}?project=main` | `client.agents.update(nameOrId, {...})` | `client.agents.update(...)` |
| Delete | `DELETE /agents/{nameOrId}` | `client.agents.delete(nameOrId)` | `client.agents.delete(...)` |
| Disable / Enable | `POST /agents/{nameOrId}/disable` and `/enable` | `client.agents.disable/enable` | same |
| Add custom number (SIP) | `POST /agents/{nameOrId}/custom-phone-numbers` | `addCustomPhoneNumber` | `add_custom_phone_number` |
| Delete custom number | `DELETE /agents/{nameOrId}/custom-phone-numbers` | `deleteCustomPhoneNumber` | `delete_custom_phone_number` |
| Per-number config endpoint | `PATCH /agents/{nameOrId}/phone-numbers` with body `{phone_number, configuration_endpoint}` | `updatePhoneNumber` | `update_phone_number` |

Responses:
- Create returns `201 { "id": "agent_...", "name": "..." }`.
- Get returns `{ "agent": Agent }`.
- List returns `{ "agents": Agent[] }`.

`upsert` is "create-or-update by name (idempotent)" (https://github.com/Phonic-Co/skills/blob/main/skills/phonic-agents/SKILL.md). That makes it the right call for a deploy script.

### 2.2 Create-agent fields that matter here

From https://docs.phonic.ai/api-reference/agents/create. Only `name` is required.

| Field | Type / default | Notes |
|---|---|---|
| `name` (alias of `slug`) | string, **required** | lowercase, digits, hyphens; unique per project |
| `system_prompt` | string; default is a date/time boilerplate using `{{system_date}}` etc. | may contain `{{template_vars}}` |
| `welcome_message` | string \| null; default `"Hey there, how's it going?"` | the first line the agent speaks; may contain template variables; ignored if `generate_welcome_message` is true |
| `generate_welcome_message` | bool; defaults to `false` if `welcome_message` is non-empty, otherwise `true` | |
| `is_welcome_message_interruptible` | bool, default `true` | |
| `voice_id` | string, default `"grant"` (the WS config default is `"sabrina"`) | see §6 |
| `additional_voice_ids` | string[] | a random voice per conversation |
| `audio_speed` | number, default 1.2 (agent) or 1 (WS config) | multiple of 0.1 |
| `model` | `"phonic-0.5"` \| `"phonic-1"` \| `"phonic-1.1"` \| string; omit for the current default | `phonic_model` is deprecated |
| `intelligence_level` | `"standard"` (lower latency) \| `"high"` (more capable) | |
| `default_language` | ISO 639-1, e.g. `"en"` | `additional_languages`, `multilingual_mode` (`auto`, `request`, `initial`) |
| `template_variables` | `{ [snake_name]: { default_value: string, is_boosted_keyword?: bool } }` | a variable with no default is **required per conversation** (§2.3) |
| `tools` | (built-in name \| custom tool name)[] | built-ins: `keypad_input`, `natural_conversation_ending`, `choose_not_to_respond`, `web_search` |
| `built_in_tool_configs` | keyed `tool_<name>` | e.g. `{"tool_natural_conversation_ending":{"speech_before_tool_call":"suppressed"}}` |
| `tasks` | `{name, description}[]` | goals the assistant should accomplish |
| `turn_taking` | `eager` \| `standard` (default) \| `relaxed` \| `measured` \| `patient` \| `very_patient` | how long it waits after the user stops talking |
| `min_words_to_interrupt` | int, default 1 | |
| `enable_assistant_backchannel` / `assistant_backchannel_aggressiveness` | bool false / 0.1 | "mm-hmm" while the user speaks |
| `no_input_poke_sec` / `no_input_poke_text` / `generate_no_input_poke_text` | null / "Are you still there?" / false | idle prompt |
| `no_input_end_conversation_sec` | int, default 180 | ends the call after this much silence (WS close 4500) |
| `max_conversation_duration_sec` | int, default 7200 | hard limit (WS close 4505) |
| `websocket_timeout_sec` | int, default 60 | WS closes 4506 if your side sends nothing |
| `push_to_talk` | bool | |
| `boosted_keywords` | string[] | ASR biasing, useful for company or tech names |
| `pronunciation_dictionary` | `{word, pronunciation}[]` | |
| `detect_voicemail_tone` | bool, default true | runs for the first 45 s of outbound **and WebSocket** conversations |
| `phone_number` | `null` \| `"assign-automatically"` \| `"custom"` | see §4 |
| `custom_phone_numbers` | E.164[] | for `"custom"` (SIP trunk) |
| `configuration_endpoint` | `{url, headers?, timeout_ms? (1000–20000, default 3000)}` \| null | per-call dynamic configuration (§2.4) |
| `audio_format` | `pcm_44100` (default) \| `pcm_24000` \| `pcm_16000` \| `pcm_8000` \| `mulaw_8000` | becomes `mulaw_8000` if the agent has a phone number |
| `input_modality` / `output_modality` | `speech` \| `text` | text agents can't have phone numbers |
| `timezone` | IANA | used by `{{system_time}}` |
| `data_retention_policy` | standard (keep forever) by default | custom windows and ZDR are **Enterprise-only** (403 `data_retention_not_allowed`) |
| `enable_redaction` | bool | **Enterprise-only** (403 `redaction_not_allowed`) |
| `vad_*` (on the agent) | deprecated and ignored at runtime | use `turn_taking`, or VAD fields in the WS `config` |

**Example: an interview agent** (shape follows the official example at https://docs.phonic.ai/api-reference/agents/create; the content is ours):
```ts
await client.agents.upsert({
  name: "interviewer",
  voice_id: "nolan",                 // "Confident, Direct, Professional"
  model: "phonic-1",
  intelligence_level: "high",        // trade some latency for better follow-ups
  default_language: "en",
  timezone: "America/New_York",
  welcome_message: "Hi {{candidate_name}}, thanks for joining. I'm interviewing you today for the {{role}} role at {{company}}. Ready to start?",
  generate_welcome_message: false,
  system_prompt: `You are a realistic interviewer at {{company}} for the {{role}} position.
Interview focus: {{topic}}. Difficulty: {{difficulty}}.
Job description:
{{job_description}}
Ask one question at a time, follow up on vague answers, and keep your turns short.
After about {{num_questions}} questions, thank the candidate and end the call.`,
  template_variables: {
    candidate_name: { default_value: "there", is_boosted_keyword: true },
    company:        { default_value: "", is_boosted_keyword: true },
    role:           { default_value: "" },
    topic:          { default_value: "behavioral" },
    difficulty:     { default_value: "medium" },
    num_questions:  { default_value: "5" },
    job_description:{ default_value: "" },
  },
  tools: ["natural_conversation_ending", "choose_not_to_respond"],
  built_in_tool_configs: {
    tool_natural_conversation_ending: { speech_before_tool_call: "required" },
    tool_choose_not_to_respond: { respond_after_sec: 8 },
  },
  turn_taking: "patient",            // candidates pause to think
  min_words_to_interrupt: 2,
  no_input_poke_sec: 20,
  generate_no_input_poke_text: true,
  no_input_end_conversation_sec: 120,
  max_conversation_duration_sec: 1800,
  detect_voicemail_tone: false,      // set true only for the outbound-phone path, if wanted
  phone_number: null,                // or "assign-automatically" (see §4)
});
```
The specific choices above are INFERRED recommendations: `turn_taking: "patient"`, giving every variable a default, and `respond_after_sec: 8`.

### 2.3 Template variables (per-session JD, role, topic)

Source: https://docs.phonic.ai/docs/build/agents/template-variables

- **Syntax:** `{{snake_case_name}}`, with no spaces. Anything else (for example `{{ name }}` or `{{Name}}`) is left as literal text.
- **On the agent**, the value is an object: `{"default_value": "...", "is_boosted_keyword": false}`. **Per conversation** you pass plain strings: `template_variables: { "role": "SWE II" }`.
- A variable **with no default is required**. If a conversation doesn't provide it, the conversation does not start (outbound returns 422 `template_variable_resolution_failed`).
- The agent keeps only variables that its `system_prompt`, `welcome_message`, or `listen_only_inbound_message` actually use. Others are dropped.
- **Where you pass values:**
  - outbound and SIP outbound: `config.template_variables`
  - WebSocket: the `config` message's `template_variables`
  - inbound: the response from your `configuration_endpoint`
- **Precedence:** if the start request includes `template_variables`, the configuration endpoint's `template_variables` are **ignored, not merged**.
- **Filled once, at start.** Variables are not filled into tool descriptions or URLs, `add_system_message`, or `update_system_prompt` (which rejects custom variables).
- **System variables:** `{{system_date}}`, `{{system_year}}`, `{{system_month}}`, `{{system_day}}`, `{{system_weekday}}`, `{{system_time}}`, `{{system_next_2_weeks}}`, `{{system_conversation_timezone}}`, `{{system_from_phone_number}}`, `{{system_to_phone_number}}`, `{{system_conversation_id}}`, `{{system_project_name}}`, `{{system_workspace}}`, `{{system_past_conversations_summary}}`.
  - `system_past_conversations_summary` is a recap of the caller's last 5 conversations, **phone only** and matched by phone number. It's useful for "welcome back, last time we did system design..." on phone sessions. It is empty for browser sessions.
- **The reserved `{{metadata}}` variable:** if the configuration endpoint returns a `metadata` object, it is injected into the system prompt as a JSON string. It works only in the system prompt.
- You can also skip the agent and pass `system_prompt` and `welcome_message` inline in the WS config or outbound `config`.

**Size limits on variable values are not documented.** A long JD in a variable is untested (see Open questions).

### 2.4 Configuration endpoint (dynamic per-call config)

Source: https://docs.phonic.ai/docs/build/with-webhooks/agent-configuration-endpoint

- Set it on the agent as `configuration_endpoint: { url, headers, timeout_ms }`, or per custom phone number. The URL must be a publicly routable HTTPS URL.
- Phonic sends `POST` with:
```json
{ "project": {"name":"main"},
  "agent": {"name":"...","welcome_message":"...","voice_id":"...","additional_voice_ids":[],"system_prompt":"...","tools":["..."],"tasks":[],"boosted_keywords":[]},
  "template_variables": {"system_conversation_timezone":"America/Los_Angeles"},
  "conversation_id": "conv_...",
  "from_phone_number": "+1...", "to_phone_number": "+1...", "twilio_call_sid": "..." }
```
- The response is **every field optional**, accepts the same fields as Create Agent, and is **strictly validated** (unknown fields are rejected). Example: `{ "welcome_message", "system_prompt", "template_variables", "voice_id", "default_language", "metadata" }`. `outbound_number_pool` and `configuration_endpoint` are not accepted.
- Fields set directly on the conversation (WS config or outbound request) take precedence over the endpoint's response.
- **Failure ends the conversation; it does not fall back to the agent.** WS close codes: 4305 (timeout), 4306 (non-2xx, unreachable, or not JSON; redirects are not followed), 4307 (validation).
- TS types: `Phonic.PhonicConfigurationEndpointRequestPayload` and `Phonic.PhonicConfigurationEndpointResponsePayload`.

### 2.5 Tools

Sources: https://docs.phonic.ai/docs/build/tools/tools_overview, https://docs.phonic.ai/docs/build/tools/built_in_tools, https://docs.phonic.ai/docs/build/tools/webhook_tools, https://docs.phonic.ai/api-reference/tools/create

**Built-ins** are added by bare name in `tools`:
- `natural_conversation_ending`: the agent hangs up. On a WebSocket you receive `assistant_ended_conversation` and then close the socket with code 1000 yourself.
- `choose_not_to_respond`: the agent stays silent this turn. `respond_after_sec` is 1–30 or null. An agent created without `built_in_tool_configs` starts with `respond_after_sec: 3`.
- `keypad_input`: DTMF.
- `web_search`.

Configure built-ins via `built_in_tool_configs` with keys `tool_<name>`. On update, `built_in_tool_configs` **replaces** the whole map.

**Custom tools** are created with `POST /v1/tools` (`client.tools.create`). Tool `type` is one of:
- `custom_webhook`
- `custom_websocket`
- `custom_context`
- `built_in_transfer_to_phone_number`
- `built_in_transfer_to_agent`
- `built_in_natural_conversation_ending`
- `built_in_keypad_input`
- `built_in_choose_not_to_respond`

Shared tool fields:
- **Required:** `name` (snake_case, unique per org), `description`, `type`, `execution_mode` (`sync` | `async`).
- **Optional:** `parameters` (a flat array of `{name, description, type, is_required, location?}`, or a JSON Schema object).

Webhook tool fields:
- `endpoint_method` is `GET` or `POST`.
- `endpoint_url` must be HTTPS and may contain `{name}` placeholders with `url_path` params.
- `endpoint_headers` may use custom template variables.
- `endpoint_timeout_ms` is 1000–180000 (default 5000).

What a webhook tool receives:
- **POST body:** `{ "call_info": { "conversation_id", "from_phone_number", "to_phone_number" }, ...params }`. GET sends the same values as query parameters.
- **Response:** the response body enters the agent's context, truncated past 16,000 JSON characters.

WebSocket tools (`custom_websocket`):
- They take `tool_call_output_timeout_ms` (default 5000).
- At runtime you get `tool_call {tool_call_id, tool_name, parameters}` and must reply with `tool_call_output {tool_call_id, output}`.
- They can be defined inline in the WS config's `tools`.

Behavior flags: `require_speech_before_tool_call`, `wait_for_speech_before_tool_call`, `forbid_speech_after_tool_call`, `forbid_tool_call_after_speech`, `allow_tool_chaining`, `wait_for_response`, `uninterruptible`, `can_run_during_user_speech`.

Possible interview uses (INFERRED):
- a `custom_webhook` such as `get_next_question` (pulls from your question bank), or a `custom_context` tool for a static rubric;
- a `custom_websocket` such as `show_question_on_screen` for the browser UI.

### 2.6 VAD / turn-taking

- The main knob is `turn_taking` (enum above) plus `min_words_to_interrupt` (https://docs.phonic.ai/api-reference/agents/create).
- Raw VAD exists **only in the WS `config` message**: `vad_prebuffer_duration_ms`, `vad_min_speech_duration_ms`, `vad_min_silence_duration_ms`, and `vad_threshold` (0.2–0.8). Each is "Only applied when sent in the config; there is no default" (https://docs.phonic.ai/asyncapi.json).
- The agent-level `vad_*` fields are deprecated and ignored.
- Push-to-talk: `push_to_talk: true` plus `unmute`/`mute` messages. Audio must keep streaming while muted (https://docs.phonic.ai/docs/build/with-web-sockets/push_to_talk). A PTT mode is a nice option for "thinking time" in interviews (INFERRED).

### 2.7 Duration and idle handling

| Setting | Default | Effect / close code |
|---|---|---|
| `max_conversation_duration_sec` | 7200 | ends the conversation; WS close **4505** |
| `no_input_poke_sec` | null (off) | speaks `no_input_poke_text`, or generated text if `generate_no_input_poke_text` |
| `no_input_end_conversation_sec` | 180 | ends after silence; WS close **4500**. "The timer pauses while the user speaks and restarts when the assistant finishes speaking." |
| `websocket_timeout_sec` | 60 | no frames from your side; WS close **4506**. "Send silence rather than pausing the audio stream." |

Source: https://docs.phonic.ai/docs/build/with-web-sockets/via-web-sockets. The conversation `ended_by` enum includes `assistant_silence_limit_reached` and `assistant_time_limit_reached` (https://docs.phonic.ai/api-reference/conversations/get).

---

## 3. Browser / web conversations

### 3.1 Transport

**Endpoint:** a single bidirectional JSON WebSocket, `wss://api.phonic.ai/v1/sts/ws`. The full message schema is in AsyncAPI (https://docs.phonic.ai/asyncapi.json) and rendered at https://docs.phonic.ai/api-reference/conversations/conversations. Audio travels as base64 inside JSON, not as binary frames.

Phonic's recommended browser pattern (https://github.com/Phonic-Co/skills/blob/main/skills/phonic-websockets/SKILL.md):
1. The server creates a session token.
2. The browser connects **directly** to `wss://api.phonic.ai/v1/sts/ws?session_token=<token>` ("Don't add a relay server in between; the direct connection is the supported, lowest-latency pattern").
3. Send `config`.
4. Stream base64 16-bit PCM `audio_chunk`s of about 20 ms. Chunks over 40 ms are rejected. Mic access needs HTTPS or localhost.

The reference implementation is https://github.com/Phonic-Co/phonic-web-demo (Next.js, a hand-written `WebSocket` client in `src/lib/phonic/client.ts`, AudioWorklets in `public/`).

### 3.2 Tokens

**Session token** (https://docs.phonic.ai/api-reference/auth/create-session-token, https://docs.phonic.ai/docs/platform/authentication/session-tokens):
```http
POST /v1/auth/session_token
{ "ttl_seconds": 300, "conversation_ids": ["conv_..."] }     // both optional; ttl 60–3600, default 300
→ { "session_token": "ph_session_...", "expires_at": "2025-07-30T23:50:00.000Z" }
```
```ts
const { session_token, expires_at } = await client.auth.createSessionToken({ ttl_seconds: 300 });
```
```python
r = client.auth.create_session_token(ttl_seconds=300)
```
- Only API keys can mint tokens; other callers get 403.
- **A token without `conversation_ids` can start conversations on `/v1/sts/ws` AND observe any live conversation in the org.**
- A token with `conversation_ids` can only observe those conversations through the Live WebSocket and HLS, and **cannot** open `/v1/sts/ws`.

**Conversation token** (https://docs.phonic.ai/api-reference/auth/create-conversation-token):
```http
POST /v1/auth/conversation_token
{ "agent_id": "agent_...", "ttl_seconds": 30 }               // agent_id required; default ttl 30
→ { "conversation_token": "ph_conversation_...", "expires_at": "..." }
```
- SDK methods: `client.auth.createConversationToken` and `client.auth.create_conversation_token`.
- Described as "scoped to a specific agent ... start a conversation with a single agent without exposing your API key".
- **The docs never say how it is passed to `/v1/sts/ws`.** The auth overview and AsyncAPI list only `session_token` and `jwt`. It is probably `?conversation_token=` (INFERRED, unverified).

**JWT** (https://docs.phonic.ai/docs/platform/authentication/jw-ts):
- Use `?jwt=` on the WebSocket.
- Required claims: `iss`, `aud`, `sub`, `conversation_id`, `exp`, `iat`; `jti` is recommended.
- You register a JWKS in the dashboard.
- **Gotcha:** the token needs a `conversation_id` before the conversation exists, and the docs don't explain how that works for a new STS session (see Open questions).

### 3.3 Message protocol

Source: AsyncAPI, https://docs.phonic.ai/asyncapi.json.

**Client → server:**

| `type` | Fields | Notes |
|---|---|---|
| `config` | see below | **must be the first message** |
| `audio_chunk` | `audio` (base64; Int16 for PCM, Uint8 for mulaw); `iso_date_time` (optional, ignored) | **at most 40 ms per chunk**; send about 20 ms frames continuously, including silence |
| `add_system_message` | `system_message` | adds context without making the agent speak; applies to the next reply |
| `update_system_prompt` | `system_prompt` | no template variables; **deprecated per Phonic skills** in favor of `add_system_message` |
| `update_tools_subset` | `tools` | |
| `set_external_id` | `external_id` | map to your session ID |
| `tool_call_output` | `tool_call_id`, `output` | reply to `tool_call` |
| `mute` / `unmute` | none | push-to-talk only |
| `generate_reply` | `system_message?`, `user_message?` | force a turn; "Use `generate_reply` rarely" |
| `say` | `text`, `interruptible` (default true) | the agent speaks exact text |
| `reset` | `config` | soft-resets memory, prompt, and tools mid-stream |

**`config` message fields:**
- `type: "config"`, `agent`, `project` (default `main`)
- `system_prompt`, `welcome_message`, `generate_welcome_message`, `is_welcome_message_interruptible`
- `voice_id`, `additional_voice_ids`, `audio_speed`
- `input_format` / `output_format` (`pcm_44100` default, `pcm_24000`, `pcm_16000`, `pcm_8000`, `mulaw_8000`)
- `model`, `intelligence_level`, `turn_taking`, `min_words_to_interrupt`
- `vad_*`
- `max_conversation_duration_sec`, `no_input_poke_sec`, `no_input_poke_text`, `generate_no_input_poke_text`, `no_input_end_conversation_sec`, `websocket_timeout_sec`
- `detect_voicemail_tone`
- `default_language`, `additional_languages`, `multilingual_mode`
- `push_to_talk`, `stream_ahead_of_real_time` (default false)
- `boosted_keywords`, `pronunciation_dictionary`
- `tools` (names, `{type:"built_in",name,tool_config}`, or inline WS tools), `tasks`, `mcp_servers`
- `template_variables` (string → string)
- `external_id`
- `enable_assistant_backchannel`, `assistant_backchannel_aggressiveness`
- `configuration_endpoint`, `additional_params`
- `data_retention_policy`, `enable_redaction`, `redaction_entities`, `enable_watermarking`, `external_storage_policy`, `observability_integrations`, `outbound_number_pool`
- `input_modality` / `output_modality`

Fields in `config` override the agent's values. Per Phonic's skills, unknown fields or out-of-range values cause `{"error":{"message":"Invalid parameters"}, "param_errors":{...}}`, and the served AsyncAPI omits min and max constraints.

**Server → client:**

| `type` | Fields | Notes |
|---|---|---|
| `ready_to_start_conversation` | none | config accepted; start sending audio |
| `conversation_created` | `conversation_id` | **store this**; it is the key for the REST/webhook transcript |
| `input_text` | `text`, `language` | **user transcript** (ASR) |
| `input_cancelled` | none | VAD fired but there was no speech |
| `audio_chunk` | `audio` (base64), `text`, `timings?` | **assistant audio plus its transcript text**; trailing chunks may have empty text |
| `user_started_speaking` / `user_finished_speaking` | none | on `user_started_speaking`, **flush queued playback** (barge-in) |
| `assistant_started_speaking` / `assistant_finished_speaking` | none | start a new transcript bubble on `assistant_started_speaking` |
| `interrupted_response` | `text` | the part of the assistant turn actually spoken before the interruption |
| `tool_call` | `tool_call_id`, `tool_name`, `parameters` | WS tools |
| `tool_call_output_processed` | details | |
| `tool_call_interrupted` | `tool_call_id`, `tool_name` | |
| `dtmf` | `digits` | |
| `assistant_chose_not_to_respond` | none | |
| `assistant_ended_conversation` | none | **you close the socket with 1000** after playback finishes |
| `error` | `error`, `param_errors?` | |
| `warning` | `warning` | |
| `conversation_reconnected` | none | after an SDK session reconnect (https://docs.phonic.ai/docs/build/with-web-sockets/via-web-sockets) |

**There is no explicit `transcript` or `conversation_ended` WS event.** Build the live transcript from `input_text` plus `audio_chunk.text`. The end of a conversation shows up as `assistant_ended_conversation` or a close code.

**Close codes** (https://docs.phonic.ai/docs/build/with-web-sockets/via-web-sockets):

| Code | Meaning |
|---|---|
| 1000 | normal close |
| 4001 | cancelled via `POST /conversations/{id}/cancel` |
| 4500 | inactive |
| 4505 | time limit |
| 1006 | connection lost (recoverable) |
| 1012, or 1001 with reason `"restarting"` | proxy redeploy (recoverable) |
| 4506 | I/O timeout |
| 4800 | reconnect session expired (about 30 s hold) |
| 4004 | capacity |
| 4010 | concurrency limit |
| 4429 | rate limit |
| 4100–4108, 4300–4323 | bad params or config, including configuration endpoint errors 4305/4306/4307 |
| 4501–4504, 4206 | Phonic-side errors |

The SDK's automatic resume uses `?reconnect_conv_id=<conversation_id>`.

**Audio format details:**
- PCM is 16-bit signed little-endian mono. "Int16Array" is documented; little-endian and mono are **INFERRED** from the browser demo, which averages channels and sends `Int16Array.buffer`.
- The default rate is 44.1 kHz. The demo uses `new AudioContext({ sampleRate: 44100 })`, a 1024-sample worklet buffer (about 23 ms), and `pcm_44100` defaults.
- Push-to-talk docs compute silence frames as `44100 * 0.1` samples × 2 bytes.

**Minimal browser flow** (pattern from phonic-web-demo):
```ts
// server (Next.js server action / API route) — API key never leaves the server
const { session_token } = await client.auth.createSessionToken({ ttl_seconds: 120 });
return { session_token, config: {
  type: "config", agent: "interviewer",
  input_format: "pcm_24000", output_format: "pcm_24000",
  template_variables: { company: "Acme", role: "Backend Engineer", topic: "system design",
                        job_description: jdText, candidate_name: "Sam", difficulty: "hard", num_questions: "6" },
  external_id: sessionId,
}};

// browser
const ws = new WebSocket(`wss://api.phonic.ai/v1/sts/ws?session_token=${encodeURIComponent(token)}`);
ws.onopen = () => ws.send(JSON.stringify(config));
ws.onmessage = (e) => { const m = JSON.parse(e.data); switch (m.type) {
  case "conversation_created": conversationId = m.conversation_id; break;
  case "audio_chunk": enqueuePcm16(base64ToInt16(m.audio)); appendAssistantText(m.text); break;
  case "input_text": appendUserText(m.text); break;
  case "user_started_speaking": flushPlayback(); break;
  case "assistant_ended_conversation": afterPlaybackDrains(() => ws.close(1000)); break;
}};
// mic worklet → every ~20ms: ws.send(JSON.stringify({ type: "audio_chunk", audio: int16ToBase64(frame) }))
```

### 3.4 Server-side SDK helpers (proxy / bridge pattern)

TS (`phonic` `.d.ts`):
```ts
const socket = await client.conversations.connect(
  { /* ConnectArgs */ queryParams?, headers?, protocols?, debug?, reconnectAttempts? /* default 30 */,
    connectionTimeoutInSeconds?, abortSignal?, downstream_websocket_url? });
socket.on("open" | "message" | "close" | "error", handler);   // message: ConversationsSocket.Response union
socket.sendConfig(Phonic.ConfigPayload); socket.sendAudioChunk({ type:"audio_chunk", audio });
socket.sendAddSystemMessage / sendUpdateSystemPrompt / sendUpdateToolsSubset / sendSetExternalId /
       sendToolCallOutput / sendMute / sendUnmute / sendGenerateReply / sendSay / sendReset;
socket.waitForOpen(); socket.close();
// new PhonicClient({ apiKey, reconnectConversationOnAbnormalDisconnect: true }) → ReconnectableConversationsSocket
```
- `downstream_websocket_url` is an undocumented `connect()` argument.
- The Python equivalents are `with client.conversations.connect() as socket:` (sync) and `async with AsyncPhonic(...).conversations.connect() as socket:`, using `socket.on("message", cb)`, `socket.start_listening()`, `socket.send_config(ConfigPayload(...))`, and `socket.send_audio_chunk(AudioChunkPayload(audio=...))` (https://docs.phonic.ai/docs/build/with-web-sockets/via-web-sockets).
- The Python reconnect option is `reconnect_conversation_on_abnormal_disconnect=True`.

A server relay (browser ↔ your server ↔ Phonic) keeps config and prompt fully server-controlled. It costs a hop of latency, and Phonic advises against it for browsers.

### 3.5 Is there a JS/React browser SDK?

**No published one.**
- `phonic` (npm) is a Node/edge SDK. Its runtime list excludes browsers, although its WebSocket wrapper falls back to `globalThis.WebSocket` outside Node.
- Using it in a browser with `auth: false` plus `queryParams: { session_token }` might work, but that is INFERRED and untested.
- `Phonic-Co/phonic-web` ("Web SDK") is an empty stub repo, last pushed 2025-08.
- Phonic's skill states: "there's no browser SDK to do it for you" (https://github.com/Phonic-Co/skills/blob/main/skills/phonic-websockets/SKILL.md).
- LiveKit plugins exist: `@livekit/agents-plugin-phonic` (npm) and `livekit-plugins-phonic` (https://docs.phonic.ai/docs/build/with-livekit).

### 3.6 Live observation (optional)

Source: https://docs.phonic.ai/docs/build/with-web-sockets/live_websocket. It is marked "Preview".

- **Endpoint:** `wss://api.phonic.ai/v1/conversations/{conversation_id}/live/ws?session_token=...`. Use a token restricted with `conversation_ids`.
- **Events:** `conversation-audio` (an HLS URL), `conversation-updated` (the full conversation object; reduced fields for session tokens), `conversation-ended`, `conversation-saved`.
- **Use case:** a live transcript view for a **phone** interview in the web UI. The example is https://github.com/Phonic-Co/phonic-examples/tree/main/06-conversation-browser.

---

## 4. Phone

### 4.1 Inbound (user calls the agent)

- **Phonic-provided number:** create or update the agent with `phone_number: "assign-automatically"`. That assigns "a random phone number" (https://docs.phonic.ai/api-reference/agents/create, https://docs.phonic.ai/docs/build/with-webhooks/via-webhooks).
  - The number then shows in `agent.phone_numbers[]`.
  - **There is no separate "list or buy numbers" endpoint**, and the API offers no way to choose an area code (INFERRED from its absence in OpenAPI).
- **Your own number (Twilio, Telnyx, or another SIP trunk):** set `phone_number: "custom"` and `custom_phone_numbers: ["+1..."]`, or call `POST /agents/{nameOrId}/custom-phone-numbers` with the headers `X-Sip-Address`, `X-Sip-Auth-Username`, and `X-Sip-Auth-Password`, and body `{phone_number, sip?:{transport, media_encryption}}`.
  - Point the trunk's Origination URI at `sip:2j1rahun317.sip.livekit.cloud` (https://docs.phonic.ai/docs/phone-numbers/using_custom_phone_numbers).
- **Per-caller customization** comes from the agent's or number's `configuration_endpoint` (§2.4). It gets `from_phone_number`, `to_phone_number`, and `conversation_id`, and returns `template_variables` and `system_prompt`. For inbound interview practice, look the caller up by phone number to find their scheduled interview config. INFERRED design: the user registers their phone in your app first.
- Phone conversations use `mulaw_8000` (https://docs.phonic.ai/api-reference/agents/get).

### 4.2 Outbound (agent calls user)

**Endpoint** (https://docs.phonic.ai/api-reference/conversations/outbound-call):
```http
POST https://api.phonic.ai/v1/conversations/outbound_call
Authorization: Bearer <PHONIC_API_KEY>
{
  "to_phone_number": "+15551234567",          // required, E.164
  "config": {                                  // optional; overrides agent settings
    "agent": "interviewer",
    "project": "main",
    "welcome_message": "Hi {{candidate_name}}, this is your practice interview for {{role}} at {{company}}.",
    "template_variables": { "candidate_name": "Sam", "company": "Acme", "role": "PM", "topic": "product sense",
                            "job_description": "...", "difficulty": "medium", "num_questions": "5" },
    "max_conversation_duration_sec": 1800,
    "detect_voicemail_tone": true
  },
  "dry_run": false                             // true → validate only, 200 with conversation_id: null
}
→ 201 { "conversation_id": "conv_...", "dry_run": false }
```
```ts
await client.conversations.outboundCall({ to_phone_number, config: { agent: "interviewer", template_variables: {...} } });
```
```python
client.conversations.outbound_call(to_phone_number=..., config={"agent": "interviewer", "template_variables": {...}})
```
- **No Twilio account is needed.** The endpoint "Initiates a call to a given phone number using Phonic's Twilio account."
- `config` accepts nearly all agent fields: prompt, voice, tools, turn-taking, limits, `outbound_number_pool {active[], blocked[]}`, and `configuration_endpoint`.
- **`config` has no `external_id` field** (checked in OpenAPI). Map your session using the returned `conversation_id` instead.
- **Caller ID:** the caller ID for Phonic-number outbound calls isn't documented. It is probably the agent's assigned number or `outbound_number_pool` (INFERRED).
- **Errors:**

| Status | `error.code` |
|---|---|
| 402 | `payment_method_required` |
| 403 | `international_calling_not_permitted`, `phone_number_blocked`, `data_retention_not_allowed` |
| 404 | agent or project not found |
| 409 | `no_answer`, `call_ended`, `sip_call_failed`, or the agent is disabled |
| 422 | `template_variable_resolution_failed`, `configuration_endpoint_*`, `voice_not_accessible`, ... |
| 429 | concurrency, rate, or daily conversation limit |
| 503 | capacity |

  - The 409 on `no_answer` suggests the HTTP call may block until the call connects or fails (INFERRED).
- **Countries reachable from Phonic numbers:** US/CA (+1), UK (+44), AU, BR, FR, DE, IN, IL, JP. Others return 403 (https://docs.phonic.ai/docs/phone-numbers/using_custom_phone_numbers).
- **Rate limit:** **5 requests/s** for `/conversations/outbound_call` (https://docs.phonic.ai/docs/platform/rate_limits).

**Own-trunk outbound** (https://docs.phonic.ai/api-reference/conversations/sip-outbound-call):
- `POST /v1/conversations/sip/outbound_call`
- headers `X-Sip-Address` (required), `X-Sip-Auth-Username`, `X-Sip-Auth-Password`
- body `{from_phone_number, to_phone_number, from_display_name?, config, dry_run?, sip?}`
- returns `201 {conversation_id, twilio_call_sid, dry_run}`

**Cancel a live call:** `POST /v1/conversations/{id}/cancel` (`client.conversations.cancel(id)`); the WS closes with 4001.

---

## 5. Conversations, transcripts, recordings, webhooks, evaluation

### 5.1 Endpoints

| Op | HTTP | TS / Python |
|---|---|---|
| List | `GET /conversations?project=&external_id=&duration_min=&duration_max=&started_at_min=&started_at_max=&before=&after=&limit=20&audio_container=wav.gz\|wav` | `conversations.list` |
| Get | `GET /conversations/{id}?audio_container=wav.gz\|wav` | `conversations.get(id)` |
| Delete | `DELETE /conversations/{id}` | `conversations.delete` |
| Cancel | `POST /conversations/{id}/cancel` | `conversations.cancel` |
| Analysis | `GET /conversations/{id}/analysis` → `{analysis:{id, latencies_ms[], interruptions_count}}` | `getAnalysis` / `get_analysis` |
| Run extraction | `POST /conversations/{id}/extractions` `{schema_id}` → `{result:{...}}` | `extractData` / `extract_data` |
| List extractions | `GET /conversations/{id}/extractions` | `listExtractions` |
| Run eval | `POST /conversations/{id}/evals` `{prompt_id}` → `{evaluation:{result: successful\|unsuccessful\|undecided\|error}}` | `evaluate` |
| List evals | `GET /conversations/{id}/evals` | `listEvaluations` |
| Replay | `POST /conversations/{id}/replay`, `POST /conversation_items/{id}/replay` | for prompt iteration |

List behavior:
- It returns `{conversations[], pagination:{prev_cursor,next_cursor}}`.
- If `external_id` matches exactly one conversation, it returns `{conversation}` instead (https://docs.phonic.ai/api-reference/conversations/list).

### 5.2 Conversation object and transcript format

Source: https://docs.phonic.ai/api-reference/conversations/get

**Top level:**
- identity: `id`, `agent{id,name,is_deleted}`, `workspace`, `project{id,name}`, `external_id`, `origin` (`web`, `sdk-js`, `inbound`, `outbound`, ...), `model`
- start config: `welcome_message`, `template_variables`, `system_prompt`
- transcript: per item only (see `items[]` below). **Correction (2026-11-25 GET):** list items have no per-item `post_call_transcript`; `conversationToTurns()` falls back to `live_transcript`. `summary` (a 1–2 sentence summary Phonic writes after every call, per https://docs.phonic.ai/docs/build/agents/template-variables)
- timing: `duration_ms`, `started_at`, `ended_at`, `ended_by` (`user`, `assistant`, `assistant_silence_limit_reached`, `assistant_time_limit_reached`, `error`, ...)
- results: `items[]`, `call_info` (`{from_phone_number,to_phone_number,twilio_call_sid?}` or null for web), `analysis{latencies_ms[],interruptions_count}`, `task_results`, `metadata`
- audio: `audio_url`

**`items[]`** (speaker turns):
```json
{ "id": "conv_...-0", "item_idx": 0, "role": "assistant" /* | "user" */,
  "live_transcript": "Hey, how can I help?", "post_call_transcript": null,
  "duration_ms": 1800, "started_at": "2025-07-14T11:35:41.717Z",
  "voice_id": "grant", "audio_speed": 1, "tool_calls": [ ... ] }
```
- Timestamps are absolute per-turn ISO `started_at` plus `duration_ms`.
- There are **no word-level timestamps** (none documented).

**Recording:** `audio_url` is a "Presigned URL to the conversation audio file. Expires in 1 day."
- The default container is `wav.gz`; pass `?audio_container=wav` for plain WAV.
- Whether the file is a single mixed track or stereo is undocumented.
- Copy it promptly if you need to keep it.

### 5.3 Post-call webhooks

Sources: https://docs.phonic.ai/docs/build/with-webhooks/post-call-webhooks, …/conversation-ended, …/conversation-analysis, https://docs.phonic.ai/api-reference/webhooks/create

**Events:** `conversation.ended`, `conversation.analysis`, `conversation.transferred`.

**Register them in the dashboard or by API:**
```http
POST /v1/webhooks   (API key needs workspace_access)
{ "endpoint_url": "https://yourapp.com/webhooks/phonic", "events": ["conversation.ended","conversation.analysis"],
  "project_ids": ["proj_XXXXXXXX"] }
→ 201 { "id": "...", "signing_secret": "..." }      // later: GET /v1/webhooks/{id}/secret
```
SDK: `client.webhooks.create/list/get/update/delete/getSecret`. The URL must be HTTPS, unique per workspace, and can't be changed later.

**`conversation.ended` payload:**
```json
{ "event_type": "conversation.ended",
  "data": { "conversation": { /* full Conversation object, incl. items[], template_variables, audio_url, ended_by */ },
            "call_info": { "from_phone_number": "+1...", "to_phone_number": "+1..." } /* null for web */ },
  "created_at": "2025-07-14T11:36:33.768Z" }
```

**`conversation.analysis` payload:** `data.conversation = { id, latencies_ms[], interruptions_count }` plus `call_info`.

**Verification is via svix.** Use the `svix-id`, `svix-timestamp`, and `svix-signature` headers with `new Webhook(PHONIC_WEBHOOK_SECRET).verify(rawBody, headers)` (npm `svix` / pip `svix`). The TS type is `Phonic.ConversationEndedWebhookPayload`.

Delivery is **at-least-once**, with svix retries that can duplicate. Dedupe on the event id and acknowledge fast (https://github.com/Phonic-Co/skills/blob/main/skills/phonic-post-call/SKILL.md).

**Fallback for web sessions:** you already know `conversation_id` from the `conversation_created` WS event. You can poll `GET /conversations/{id}` after close until `ended_at` is set (INFERRED).

### 5.4 Built-in "feedback-like" features

**Extraction schemas** (https://docs.phonic.ai/docs/build/agents/evals_guide, https://docs.phonic.ai/api-reference/extraction-schemas/create):
```http
POST /v1/extraction_schemas?project=main
{ "name": "interview_feedback", "prompt": "Evaluate the candidate's answers...",
  "fields": [ {"name":"overall_score","type":"int","description":"1-10"},
              {"name":"strengths","type":"string[]","description":"..."},
              {"name":"improvements","type":"string[]","description":"..."},
              {"name":"used_star_method","type":"bool","description":null} ] }
→ 201 {id, name}
POST /v1/conversations/{id}/extractions { "schema_id": "..." } → 201 { "result": { ... } }
```
- Field types are `string`, `int`, `float`, `bool`, `string[]`, `int[]`, `float[]`, `bool[]`. `description` must be present but may be null.
- The recommended trigger is the `conversation.ended` webhook.
- **Limitation:** the schema `prompt` is static per schema. It doesn't take template variables, so it can't see the per-session JD unless the JD is in the transcript (INFERRED).

**Eval prompts:**
- Create one per project: `POST /v1/projects/{id}/conversation_eval_prompts` `{name, prompt}`.
- Run it: `POST /v1/conversations/{id}/evals` `{prompt_id}`. It returns `successful`, `unsuccessful`, `undecided`, or `error`.
- They are binary QA checks, good for "did the interviewer ask follow-ups", not for candidate feedback.

**Other:**
- `summary`: an automatic 1–2 sentence summary on each conversation.
- `analysis`: latencies and interruptions. INFERRED use: "you interrupted the interviewer N times".
- `observability_integrations: ["braintrust"]`.

**Recommendation (INFERRED):** generate the written feedback yourself with an LLM over `items[]`, the `template_variables` (JD, role, topic), and the timings. Optionally run an extraction schema for a few typed scores to store alongside.

---

## 6. Voices and models

**Endpoints** (https://docs.phonic.ai/api-reference/voices/list):
- `GET /v1/voices` returns `{ voices: Voice[] }` (`client.voices.list()`).
- `GET /v1/voices/{id}` (`client.voices.get(id)`).
- `POST /v1/tts` is the preview (`client.voices.preview` / `client.tts.stream`).
- `Voice` = `{ id, name, description, audio_url (signed sample), gender, accent, style_tags[], language_proficiency{lang: 1–4} }`.
- The `model` query parameter is deprecated and ignored.

**Good English voices for an interviewer** (en proficiency 4, no strong accent; from the live API and https://docs.phonic.ai/docs/build/agents/voices):

| voice_id | Gender | Style | Fit |
|---|---|---|---|
| `nolan` | M | Confident, Direct, Professional | **best "interviewer"** |
| `phillip` | M | Empathetic, Professional, Friendly | friendly screener |
| `michelle` | F | Deep, Serious, Measured | tough or senior panel |
| `eleanor` | F | Grounded, Patient, Reassuring | junior or behavioral |
| `amelia` / `william` | F / M | British, Professional / Brisk | UK roles |
| `landon` | M | Confident, Firm, Deep | used by the existing agent |

The defaults are `grant` (agent create) and `sabrina` (WS and outbound config).

**Models:**
- `model` accepts `"phonic-0.5"`, `"phonic-1"`, `"phonic-1.1"`, or any string. Omit it for the current default.
- The docs overview calls **Phonic-1** "our latest model" and says to use model ID `phonic-1` (https://docs.phonic.ai/docs/get-started/overview). The existing agent on this account uses `phonic-1`.
- `intelligence_level` is `standard` or `high`.
- It is a speech-to-speech model, so there is no separate LLM or TTS choice.

---

## 7. Pricing, limits, gotchas

**Pricing:** "One price per minute, starting at $0.07, with no LLM pass-throughs or per-token charges" (https://docs.phonic.ai/docs/get-started/overview). No detailed price sheet is in the docs. Telephony minutes and phone-number rental costs are undocumented.

**Rate limits** (per org; https://docs.phonic.ai/docs/platform/rate_limits):

| Endpoint group | Limit |
|---|---|
| `/conversations/sip/outbound_call` + `/sts/ws` | 500 req/s total, shared |
| `/conversations/outbound_call` | 5 req/s |
| everything else | 500 req/s, shared |

HTTP 429 means you are rate-limited. Responses carry `ratelimit-policy: 500;w=1` and `ratelimit: limit=500, remaining=..., reset=1` (observed). JWT requests are limited per `(iss, sub, conversation_id)`.

**Account limits (observed via `GET /v1/workspace`):** `max_active_conversations: 10`, `max_agents: 10`. Going over the concurrency limit gives WS close 4010 or HTTP 429.

**Plan gates:** custom data retention, ZDR, and PII redaction are Enterprise-only (https://docs.phonic.ai/docs/platform/retention). On other plans, transcripts and audio are retained indefinitely by default.

**Gotchas:**
1. **Session-token scope is broad.** An unrestricted session token (needed to start `/sts/ws`) can also observe **any live conversation in the org**, and the `config` comes from the browser. A user could alter the prompt, voice, or limits, or snoop on other users' live sessions while the TTL lasts.
   - Fixes: a short TTL (60 s), one token per session, and maybe a server relay; or the agent-scoped conversation token once its WS parameter is confirmed.
   - Phonic's own demo hands a 300 s unrestricted token to the browser.
   - Source: https://docs.phonic.ai/docs/platform/authentication/session-tokens.
2. **Audio chunks may be at most 40 ms.** Stream continuously, including silence, or you get close 4506 after `websocket_timeout_sec` (60 s).
3. **You close the socket.** After `assistant_ended_conversation`, close it yourself with code 1000 once playback drains.
4. **Transcript bubbles key on events.** Start assistant transcript entries on `assistant_started_speaking`, not on `audio_chunk`. Trailing empty-text chunks arrive after `assistant_finished_speaking`. Flush playback on `user_started_speaking`.
5. **Template variable rules.** A required variable (no default) that is missing means the conversation won't start. Template variables in the start request **replace**, not merge with, those from the configuration endpoint. Names must be exact snake_case.
6. **Configuration endpoint failures are fatal.** A timeout, non-2xx, or invalid response ends the call (4305/4306/4307). It does not fall back. Validation is strict, so unknown fields are rejected.
7. **Outbound calls have no `external_id`.** Store the returned `conversation_id`. For WebSocket sessions, use `external_id` in the config or `set_external_id`.
8. **`audio_url` expires in 1 day.**
9. **Voicemail detection runs on WebSocket conversations too.** `detect_voicemail_tone` defaults to true for the first 45 s of outbound and WebSocket conversations. Consider disabling it for browser sessions.
10. **Agent-level `vad_*` fields are ignored.** Put VAD fields in the WS `config`, or use `turn_taking`.
11. **`built_in_tool_configs` replaces the whole map on update.**
12. **Webhook URLs are fixed.** You can't change a webhook's URL after creation, and creating one requires a workspace-access key. Delivery is at-least-once.
13. **Caller memory is phone-only.** `{{system_past_conversations_summary}}` is empty for web conversations.
14. **The SDK isn't for browsers.** The npm `phonic` SDK targets Node and edge runtimes. In a browser, use a raw `WebSocket` like the demo does.
15. **Use the `.ai` domain.** It is canonical: `api.phonic.ai` and `docs.phonic.ai`. Some dashboard links still say `phonic.co`.

---

## Verified via API (read-only GETs, 2026-11-25)

All calls used `Authorization: Bearer $PHONIC_API_KEY` (key read from `.env`, not printed) against `https://api.phonic.ai/v1`. Every call returned HTTP 200.

| GET | Result |
|---|---|
| `/workspace` | `active_conversations: 0`, `max_active_conversations: 10`, `active_agents: 1`, `max_agents: 10`, `ip_allowlist: []`, alert emails empty |
| `/projects` | 1 project: `main` (`proj_XXXXXXXX`); `default_agent: scheduling-agent`; per-project `max_active_conversations: null`, `max_conversation_starts_per_minute: null` |
| `/agents` | **1 agent:** `scheduling-agent` (`agent_XXXXXXXX`). Details below the table. |
| `/voices` | **42 voices.** 34 are in the docs table, plus `isabella`, `martina`, and `darawat`, which are in the API but not the docs page. |
| `/tools` | `[]` (0) |
| `/webhooks` | `[]` (0), so no post-call webhook is configured yet |
| `/extraction_schemas` | `[]` (0) |
| `/mcp_servers` | `[]` (0) |
| `/external_storage_policies` | `[]` (0) |
| `/projects/{id}/conversation_eval_prompts` | `[]` (0) |
| `/projects/{id}/conversation_evals` | `[]` (0) |
| `/conversations?limit=5` | `[]` (0); this account has never had a conversation |

`scheduling-agent` settings:
- `phone_number: null`, `phone_numbers: []`, so **the account has no phone numbers**
- `voice_id: landon`, `model: phonic-1`, `intelligence_level: standard`
- `tools: ["natural_conversation_ending"]`
- `template_variables: {company_name: {default_value: "Phonic"}}`
- `turn_taking: standard`, `no_input_poke_sec: 15`, `generate_no_input_poke_text: true`, `no_input_end_conversation_sec: 180`
- `max_conversation_duration_sec: 7200`, `detect_voicemail_tone: false`
- `audio_format: pcm_44100`
- `data_retention_policy`: standard, keep forever
- `is_disabled: false`

This looks like a dashboard template agent.

**Outbound-call readiness:** not verifiable with GETs.
- The endpoint is available to all accounts.
- It may fail with **402 `payment_method_required`** if there's no payment method on file.
- The account has no phone numbers. Whether outbound needs the agent to own a number is undocumented.
- `POST /conversations/outbound_call` with `"dry_run": true` validates setup without dialing. I did not run it, because it is a POST and the instructions allowed only GETs. It is the recommended next check.

---

## Verified for the phone line (2026-11-25 / 2026-11-26)

Sources: read-only GETs and one gated arm cycle (`pnpm check:phone --arm-cycle`), plan `docs/plans/phone-in.md`.
- `GET /v1/agents/interview-practice?project=main`: `phone_numbers: ["+1555XXXXXXX"]`, `audio_format: "mulaw_8000"`, `configuration_endpoint: null`, `is_disabled: false`, `inbound_rollout: 1`.
- `GET /v1/conversations` list items include `system_prompt`, `welcome_message`, `started_at`, `ended_at`, `ended_by`, `agent.name`. That makes matching an inbound call by the hash of its stored prompt possible from the list alone. `no_input_*` come back as strings (`"120.00"`).
- `Conversation.Origin` in the SDK has both `"inbound"` and `"telephony-inbound"`; which one a Phonic-number call gets is still unverified, so the matcher accepts both.
- **`PATCH /agents/{name}` without `phone_number` keeps the number** (plan §8 step 2). First seen 2026-11-26 00:08 local, when a running `pnpm dev` restarted on a file save and its boot check sent the neutral PATCH (336 ms, verified by one GET); then confirmed three more times by the arm cycle: neutral → armed fixture → neutral, each PATCH 236–264 ms, the verifying GET 82–160 ms, every sent key read back equal on the first GET, `phone_numbers` unchanged after every step.
- PATCH accepts `max_conversation_duration_sec: 45`, `no_input_end_conversation_sec: 30`, `audio_speed: 1.0`, `generate_welcome_message: false` with a fixed `welcome_message` on this agent.
- Still unverified (needs a real call, plan §8 steps 3 and 7): whether an in-progress inbound call is listed and how soon; the inbound `origin` value; the `call_info.from_phone_number` format; `ended_by` when the caller hangs up; whether the stored `system_prompt` of an inbound call equals the agent's byte for byte; whether a PATCH during a live call changes it; propagation delay before the next inbound call.

## Open questions / uncertainties

1. **How does a browser start an STS session safely?** The conversation token (`POST /v1/auth/conversation_token`, agent-scoped, 30 s TTL) has no documented WebSocket parameter. `?conversation_token=` is a guess. JWTs require a `conversation_id` claim, but it's unclear how one is obtained before the session starts. The only documented browser path is an **unrestricted** session token that can also observe other live conversations, with the config coming from the client.
2. **Does an open WebSocket survive session-token expiry?** The docs say "To extend a session, mint a new one", which is ambiguous. Phonic's demo uses 300 s tokens, and interviews may run 30+ minutes. INFERRED: the token is only checked at handshake, but this is unverified.
3. **Outbound prerequisites for this account:** whether a payment method is needed (402), whether the agent needs an assigned number for caller ID, and what number the callee sees. Run `dry_run: true` to check.
4. **Phone number provisioning:** `"assign-automatically"` picks a random number. Area code or country choice, monthly cost, and number limits are undocumented.
5. **Template variable size limits:** unknown. Is a 5–10 KB job description in `template_variables` acceptable? The only documented limit is 50 chars for boosted variables. The alternative is an inline `system_prompt` in the WS or outbound `config`, or a `custom_context` / `custom_webhook` tool.
6. **Is `items[].started_at` precise enough for answer-length metrics?** There are no word-level timestamps. Whether `post_call_transcript` is always filled, and how soon after the call, is unknown.
7. **`audio_url` format:** mono-mixed versus stereo is undocumented.
8. **Webhooks for web conversations:** the payload example is from a phone call. I assume `conversation.ended` fires for WebSocket conversations too, with `call_info: null` (the docs say null for web).
9. **Audio specifics:** endianness, mono, and whether `pcm_24000`/`pcm_16000` behave identically in browsers are INFERRED from the demo. It uses 44.1 kHz.
10. **`phonic-1.1`** appears in the `model` enum, but the docs call `phonic-1` the latest. Its status (beta or GA) is unknown.
11. **Detailed pricing** beyond "from $0.07/min" is not published in the docs, including telephony surcharges and number rental. The plan tier of this workspace is unknown.
12. **`downstream_websocket_url`** is an undocumented `conversations.connect()` argument in the TS SDK. Its purpose is unknown.
