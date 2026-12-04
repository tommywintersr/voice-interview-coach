# Voice-Agent Alternatives to Phonic for the Mock Interviewer

Checked 2026-11-25. Every price below comes from the vendor's own pricing page or docs on that date unless it says otherwise. **EST** marks my own estimates and **JUDGMENT** marks my own opinions; everything else comes from a cited source.

**Benchmark (Phonic):** speech-to-speech (S2S). Phonic's pricing page (https://phonic.ai/pricing, checked 2026-11-25) lists:
- Starter at $0.07/min with no minimum; Pro at $0.065/min with a $200/mo minimum.
- Silence over 10 s billed at a 95% discount.
- "$250/mo free credits · sign up by Nov 30" on Starter and Pro. The page gives no year, duration or terms, and no other source confirms the offer.
- WebSocket for browsers, inbound and outbound phone with no Twilio needed, and a `conversation.ended` webhook with the transcript (see `phonic-research.md`).
- Telephony prices are not published.

**Cost assumption for "30-min interview" estimates (EST):** the AI speaks about 10 min, the candidate about 15 min, and about 5 min is silence or thinking. The connection runs the whole 30 minutes, browser only, no telephony. A system prompt with the JD is about 3-5k text tokens.

**Naturalness evidence used throughout:** the Artificial Analysis Speech Agent Arena (https://artificialanalysis.ai/speech-to-speech/arena, read 2026-11-25; its stack table says "As of November 2026").
- Humans hold separate live conversations with two agents and vote on which they prefer. The votes are fit to an Elo score with GPT-Realtime-1.5 = 1000 as the anchor.
- The 95% intervals are ±25-40 per entry (±36 for ElevenLabs Agents Oct 2026, which has only 211 samples), so a gap between two entries under about 40-50 points is not statistically clear.
- Phonic scores: **Phonic 1.1 (High) 1053; Phonic 1 (High) 1010.**
- The tasks are things like booking appointments and ordering takeout, not interviews. Every "Naturalness vs Phonic" label below is a preference result on those tasks and may not carry over to a 30-minute interview with long thinking pauses.
- Cascaded entries are ranked on the vendor's default or vendor-requested stack (ElevenLabs Oct 2026: Scribe v3 Live + DeepSeek V4.1 Flash + Eleven v4 Turbo; Cartesia: GPT-5.5 with undisclosed STT/TTS). Changing the LLM changes what was measured.

---

## 1. Summary table

| Option | Type | Free tier (2026-11-25) | Paid ~$/min all-in, 30-min browser interview | Browser | Phone | Naturalness vs Phonic | Pros | Cons |
|---|---|---|---|---|---|---|---|---|
| **Phonic (benchmark)** | S2S | $250/mo credits if you "sign up by Nov 30" (terms not published) | $0.07 (about $2.10 per interview; less with long silences) | WebSocket (no browser SDK) | In + out, no Twilio | Benchmark (Arena 1053 for 1.1) | Flat price incl. LLM; top AA S2S Index (87.1) and top Cekura score (Cekura is a vendor-run board) | Small company; no browser SDK; broad session-token scope |
| **Gemini 3.8 Live** (Google) | S2S | **Live API free of charge on free tier** (free-tier data **is** used to improve Google products; free-tier rate limits not published) | EST $0.01-0.04 | WebSocket + ephemeral tokens | None native (Twilio bridge, LiveKit or Pipecat) | **Similar** (Arena 1083 ±28 vs 1053 ±26; intervals overlap) | Cheapest paid; free tier; 128k context; low p95 latency | 15-min audio session cap unless compression and resumption are on; about 10-min connection lifetime; no managed webhooks or phone |
| **OpenAI GPT-Live-1** | Full-duplex S2S front end + backend LLM | None (free API tier unsupported) | $0.05 active + backend LLM; EST $0.06-0.09 | WebRTC | "Telephony support" (protocol not stated) | **Similar** (Arena 1013-1022); best pause-handling claim, but vendor-reported only | Full duplex; vendor cites about 80% fewer interruptions in thinking pauses; choose backend LLM | New (Sep 2026); vendor-only pause claims; LLM billed separately |
| **OpenAI gpt-realtime-2.1** (and mini) | S2S | None | EST $0.08-0.35 (mini EST $0.03-0.10) | WebRTC, WebSocket | SIP (own trunk) | **Worse** (Arena 934-941; mini 839) | Mature ecosystem; 128k context; tools | Token pricing grows with context; lower preference Elo than older OpenAI models |
| **Grok Voice 3.0** (xAI) | S2S | No free credits listed | $0.08 + $0.004 per text input (about $2.40-2.50 per interview) | WebSocket (OpenAI-Realtime-style) | Not verified | **Same** (Arena 1053, tied with Phonic 1.1) | Flat per-minute price, billed for the whole session incl. silence; AA S2S Index 86.9 vs Phonic 87.1; 120-min sessions | Browser token and phone details not verified |
| **Eleven Realtime v1 Max/Mini** (ElevenLabs) | S2S | Via ElevenLabs plan minutes | $0.08 + LLM tokens; EST $0.08-0.10 | WebSocket (no WebRTC at launch) | Via ElevenLabs Agents | **Slightly worse** (Max 1000, Mini 980) | Fast first audio (0.57 s AA) | Launched Oct 2026; Mini task success 60% |
| **Amazon Nova 2.5 Sonic** | S2S | None (AWS) | Unverified; secondary sources say $3/$12 per 1M speech tokens (about $0.015/min) | No direct browser path; server bidirectional stream | Via your own telephony | **Worse** (Nova 2.0 Sonic 969, task success 57%; 2.5 not yet ranked) | 256K context; cheap | AWS plumbing; official price not readable on the page |
| **Ultravox** | Speech-in LLM (GLM 4.6 backbone) + TTS | 30 free minutes | $0.05 (about $1.50) | Client SDK (web quickstart) | Twilio, Telnyx, Plivo, SIP; own account in quickstarts; SIP $0.005/min | **Unknown** (not on Arena) | Cheap flat rate; webhooks and transcripts | Not in independent preference benchmarks; open weights but hosted |
| ~~Hume EVI~~ | S2S | **Reported shut down 2026-11-13** (secondary sources; Hume's docs no longer mention EVI) | n/a | n/a | n/a | n/a | n/a | EVI and TTS APIs sunset; data deleted |
| **ElevenLabs Agents** | Managed cascaded (or Eleven Realtime) | 15 min/mo | $0.08 overage + LLM billed separately; EST $0.085-0.11 only when plan minutes are fully used. At 600-1,200 min/mo: EST $48-96/mo on Creator + overage, or $99 on Pro, plus LLM (Pro at 600 min = $0.165/min) | React SDK, widget, WebSocket | Twilio native, SIP, batch outbound | **Probably better, not statistically clear** (Oct 2026 default stack 1098 ±36, 211 samples; overlaps Phonic 1.1) | #2 on Arena (tied with #1-#4); choose or BYO LLM; turn-taking model; full platform | LLM billed on top; most expensive of the top-ranked options and costs more than Phonic at this volume; Arena score is for a DeepSeek V4.1 Flash stack, not the LLM you might pick |
| **Cartesia Managed Agents (Line)** | Managed cascaded | $1/mo prepaid (about 33 min, excl. LLM) | $0.03 + LLM (+$0.014 phone); EST $0.04-0.07 with a cheap LLM; cost with the Arena-ranked GPT-5.5 config is unknown and likely higher | WebSocket API | Cartesia number, Twilio, SIP | **Better** (Arena #1, 1111 ±29; interval just clears Phonic 1.1) | Highest preference Elo; rate halved Nov 2026 | Whether TTS/STT sit inside $0.03 is not stated; no browser SDK documented |
| **Vapi** | Orchestration (BYO STT/LLM/TTS) | $5 credit | $0.05 hosting + providers; EST $0.08-0.13 | `@vapi-ai/web` SDK | 1 number included; in + out | **Unknown** (not on Arena); JUDGMENT: depends on stack | Any provider mix; free WebRTC and WebSocket transport | Many moving parts; 4 concurrent calls on PAYG |
| **Retell AI** | Orchestration (cascaded or S2S) | $10 credit | $0.055 + LLM + TTS (example $0.11); S2S options $0.07-0.38 | `retell-client-js-sdk` | Numbers $0.015/min; in + out | **Unknown** (not on Arena) | Wide LLM list; S2S passthrough incl. GPT Realtime, Grok | Bills during silence; per-component pricing |
| **Deepgram Voice Agent API** | Managed cascaded | **$200 credit, no card, no expiry** | $0.075 standard (about $2.25); BYO LLM+TTS $0.05 | WebSocket | None native (bring Twilio) | **Worse** (Arena 912, task success 74%) | Biggest free credit (EST about 2,670 min, one-time); single price | Lowest preference Elo among managed stacks |
| **Bland** | Managed cascaded, phone-first | Start plan, no card ("two credits" + inbound number) | $0.14 talk rate (about $4.20) | Not verified | Yes (phone-first) | Unknown | All-inclusive price | Expensive; built for outbound call centers |
| **Synthflow** | Managed | **No free plan or trial** | Annual enterprise contract only | n/a | Yes | Unknown | n/a | Not usable for one person |
| **LiveKit Agents** (+ LiveKit Cloud) | OSS framework (S2S or cascaded) | Framework free; Cloud Build: 1,000 agent min, 5,000 WebRTC min, $2.50 inference, 1 US number + 50 inbound min | $0.01 agent session + models; EST $0.035-0.08 with LiveKit Inference; or model API price + $0.01 | WebRTC SDKs | Yes (SIP; free US number) | Depends on model; can run **Phonic itself** via plugin | Swap Phonic, Gemini or OpenAI by config; turn-detector plugins | You write and host agent code; "free" covers the framework and 1,000 agent min/mo only, model APIs are still paid; 20 h/mo (1,200 min) exceeds the free 1,000 |
| **Pipecat** (+ Pipecat Cloud) | OSS framework | Framework free (model APIs paid); Cloud credits not stated | $0.01/min agent-1x + models; 1:1 Daily WebRTC free on Pipecat Cloud | WebRTC (Daily), WebSocket | Daily PSTN $0.018/min, Twilio | Depends on model | Smart Turn v3.2 open turn detector; many services | Python-only server; Hume TTS service deprecated |
| **Fully local** (faster-whisper + Ollama/llama.cpp LLM + Kokoro/Piper + Smart Turn) | Self-hosted cascaded | **Truly free** (your hardware) | $0 marginal (electricity) | Via Pipecat or LiveKit, self-hosted | Only with paid SIP/PSTN | **Clearly worse** (JUDGMENT) | Private; no limits | Latency and voice quality well below Phonic; follow-up quality capped by local LLM size |
| **Kyutai Unmute / Moshi** | Self-hosted cascaded (Unmute) / full-duplex S2S (Moshi) | Free (open source, own GPU) | $0 marginal | Unmute: OpenAI-Realtime-style WebSocket | No | Worse (JUDGMENT) | Unmute wraps any text LLM; low-latency streaming STT/TTS | Needs a GPU; Moshi too weak to follow a JD |
| **Sesame CSM-1B** | TTS only | Free (Apache 2.0 weights) | n/a | n/a | n/a | n/a (no agent) | Expressive TTS | Not a conversational agent; needs separate LLM and STT |

---

## 2. Per-option notes

### 2.1 Speech-to-speech / realtime model APIs

#### Google Gemini 3.8 Live (and 2.5 Flash Native Audio)
- **Type:** native-audio S2S over the Live API. `gemini-3.8-live` was launched 2026-09-15 and is listed as "stable".
  - It has 131,072 input and 65,536 output tokens.
  - Proactive audio is always on.
  - Calls functions asynchronously.
  - Input and output transcription are both available.
- **Free tier:** the pricing page says Live API models are "Free of charge" on the free tier for both input and output. The pricing table's "Used to improve our products" row says **Yes** for the free tier and No for paid, so interview audio and JD text sent on the free tier are used by Google. Free-tier Live rate limits were not on the rate-limits page, so it is unverified that 10-20 h/month fits.
- **Paid prices** (per 1M tokens):
  - Gemini 3.8 Live: audio in $3.00 (or $0.005/min), audio out $12.00 (or $0.018/min), text in $0.75, text out $4.50.
  - Gemini 2.5 Flash Native Audio: audio in $3, audio out $12.
- **All-in EST for 30 min:** $0.30-1.00, or about $0.01-0.04/min. Floor: 30 min input audio × $0.005 + 10 min output × $0.018 = $0.33; the upper end is an allowance for text tokens and undocumented context re-billing. Artificial Analysis' benchmark-normalized cost is $0.84 per hour of input audio. That is a benchmark metric, not a list price.
- **Browser:** WebSocket. Client-side use requires ephemeral tokens.
- **Phone:** none native. You need Twilio plus a media-stream bridge, or LiveKit or Pipecat, both listed partners.
- **Session limits:** "Audio-only sessions are limited to 15 minutes" unless `contextWindowCompression` is enabled. The connection lifetime is about 10 min, so you need `sessionResumption`, with handles valid for 2 h. A 30-min interview needs both.
- **VAD:** configurable via `start/end_of_speech_sensitivity`, `prefix_padding_ms` and `silence_duration_ms`. The default silence is about 800 ms and the recommended range is 500-800 ms. For candidates who pause to think, raise it (JUDGMENT).
- **Latency and quality:**
  - Arena 1083 ±28 (task success 93.2%) vs Phonic 1.1 at 1053 ±26. The intervals overlap (1055-1111 vs 1028-1079), so this is a statistical tie.
  - Variants differ a lot: Gemini 3.1 Flash Live Minimal scores 1092 but with 74.6% task success, and Gemini 3.8 Live Extended Thinking (High) scores only 960. Leave extended thinking off.
  - Coval p95 voice-to-voice latency is 1,253 ms vs Phonic 1 at 1,737 ms (7 days ending 2026-11-09). Coval is a vendor-run board.
  - AA S2S Index 74.5 vs Phonic 87.1. That index measures reasoning and agentic tasks, not naturalness.
- **Custom prompt and LLM:** long system prompts fit (128k). The model is fixed (Gemini).
- **vs Phonic:** JUDGMENT: about as natural on preference (booking/ordering tasks), weaker on hard reasoning. The extra plumbing is the main cost.
- **Sources:** https://aistudio.google.com/docs/pricing, https://aistudio.google.com/docs/models/gemini-3.8-live.md.txt, https://aistudio.google.com/docs/live-api/capabilities.md.txt, https://aistudio.google.com/docs/live-api/session-management.md.txt, https://blog.google/innovation-and-ai/models-and-research/gemini-models/new-gemini-dialogue-models/, https://www.coval.ai/blog/voice-ai-models-2026/ (all checked 2026-11-25).

#### OpenAI GPT-Live-1
- **Type:** full-duplex voice model, announced 2026-09-10. It listens and speaks at once and delegates reasoning and tools to a backend text model, which can be OpenAI or third-party.
- **Pricing:** billed per second, $0.05/min active and $0.02/min standby (WebRTC with inference paused). Backend calls are billed at that model's normal rate.
- **Free tier:** the free API tier is "unsupported".
- **All-in EST:** $0.06-0.09/min, $1.80-2.70 per interview.
- **Browser:** WebRTC on `v1/live/sessions`, not `v1/realtime`.
- **Phone:** the announcement says "telephony support", but no protocol is documented; the model page mentions only WebRTC.
- **Transcripts:** native ASR transcripts and response text.
- **Turn-taking:** OpenAI quotes Speak saying it cut interruptions during learner thinking pauses by almost 80% vs turn-based systems, and claims +30 pts on Full Duplex Bench over GPT-Realtime-2.1. Both are vendor-reported. This is the most interview-relevant claim found anywhere.
- **Third-party scores** (Coval is a vendor-run board):
  - Arena 1022 (Sol, low) and 1013 (Astra, medium).
  - Coval p95 1,700 ms.
  - AA S2S Index 80.1-83.2.
- **vs Phonic:** JUDGMENT: similar on preference. Potentially better at not cutting off a thinking candidate, which is unverified independently.
- **Sources:** https://openai.com/index/introducing-gpt-live-1-in-the-api/, https://developers.openai.com/api/docs/models/gpt-live-1 (checked 2026-11-25).

#### OpenAI Realtime API: gpt-realtime-2.1 / 2 / 1.5 / mini
- **Prices** (per 1M tokens):
  - gpt-realtime-2.1: audio in $32, cached $0.40, audio out $64, text in $4, text out $24.
  - gpt-realtime-2.1-mini: audio in $10, audio out $20.
  - 2.1 has a 128k context, and its reasoning effort is configurable.
- **Token rates:** user audio is 1 token per 100 ms and assistant audio 1 token per 50 ms. The whole conversation is re-sent each response, so later turns cost more. Caching is best-effort.
- **No free tier.**
- **All-in EST:** about $0.08/min best case with good caching, up to about $0.35/min. As cross-checks, Retell resells 2.1 at $0.38/min, and AA's normalized cost is $10.75-11.31 per hour of input audio. Mini EST $0.03-0.10/min, and Retell lists it at $0.07.
- **Browser:** WebRTC or WebSocket with ephemeral keys.
- **Phone:** SIP with your own trunk. This is from OpenAI's 2025 GA announcement and was not rechecked today.
- **Quality:**
  - Arena: 2.1 High 941, 2.1 Minimal 934, mini 839.
  - Cekura pass³: 2.1 79.3% vs Phonic 1 90.2% (board updated 2026-10-22).
- **vs Phonic:** JUDGMENT: noticeably less preferred. Not worth switching to for naturalness.
- **Sources:** https://developers.openai.com/api/docs/pricing, https://developers.openai.com/api/docs/models/gpt-realtime-2.1, https://developers.openai.com/api/docs/guides/realtime-costs, https://www.orcarouter.ai/blog/phonic-1-speech-to-speech-index-debut (checked 2026-11-25).

#### xAI Grok Voice 3.0
- **Price:** $0.08/min ($4.80/hr), plus $0.004 per text input event. grok-voice-2.0 is deprecated.
- **Free credits:** none listed.
- **Session:** max 120 min. Under the default `server_vad`, billing is for the whole session duration (not rechecked by the gate).
- **Browser:** WebSocket with an OpenAI-Realtime-style event model. Ephemeral-token details were not verified.
- **Phone:** not verified. A secondary source says a provisioned number adds $0.01/min.
- **Quality:**
  - Arena 1053, the same as Phonic 1.1.
  - AA S2S Index 86.9 vs Phonic 87.1.
  - AA time to first audio 0.81 s vs Phonic 0.61 s.
  - Cekura median response time 1.34 s, the fastest on that board.
- **vs Phonic:** JUDGMENT: the closest like-for-like S2S peer on both price and preference.
- **Sources:** https://docs.x.ai/developers/pricing, https://docs.x.ai/developers/models/realtime-api, https://artificialanalysis.ai/speech-to-speech (checked 2026-11-25); https://www.eesel.ai/blog/grok-voice-agent-builder-pricing (secondary).

#### ElevenLabs Eleven Realtime v1 (Max / Mini)
- **Background:** an S2S family launched about 2026-10-20 and usable inside ElevenLabs Agents or via the Realtime API.
- **Price:** $0.08 per connected minute. Burst traffic is $0.16/min. LLM tokens are extra:
  - Mini: $0.20 per 1M in, $6 per 1M out.
  - Max: $1.80 per 1M in, $9 per 1M out.
- **Transport:** WebSocket only. WebRTC was not supported at launch, per secondary sources.
- **Quality:**
  - Arena: Max 1000, Mini 980. Mini task success is 60.3%.
  - AA time to first audio 0.57 s.
- **vs Phonic:** JUDGMENT: slightly less preferred. ElevenLabs' own cascaded Agents stack scores higher (see §2.2).
- **Sources:** https://elevenlabs.io/pricing/api (checked 2026-11-25); https://www.journaldunet.com/en/1556895-elevenlabs-unveils-faster-more-accurate-speech-to-speech-models/ (secondary).

#### Amazon Nova 2.5 Sonic (and Nova 2 Sonic)
- **Model:** Nova 2.5 Sonic launched 2026-10-05.
  - 256K context.
  - Asynchronous tool calling.
  - Configurable turn detection.
  - Streaming transcripts.
  - Regions: us-east-1, us-west-2, eu-north-1 and ap-northeast-1.
  - Default limit of 20 concurrent sessions.
- **Access:** only through `InvokeModelWithBidirectionalStream`, so a browser needs your own server relay.
- **Price:** the AWS pricing pages did not render Sonic rates. Secondary sources give $3 per 1M speech tokens in and $12 per 1M out (about $0.015/min, techplained). **Unverified.**
- **Quality:** Arena: Nova 2.0 Sonic 969 (task success 57.1%), original Nova Sonic 910. 2.5 is not yet ranked.
- **vs Phonic:** JUDGMENT: worse, and the most plumbing of any option.
- **Sources:** https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-5-sonic.md, https://aws.amazon.com/bedrock/pricing/ (checked 2026-11-25); https://www.techplained.com/amazon-nova-2 (secondary).

#### Ultravox (Ultravox Realtime)
- **Type:** a speech-understanding LLM (v0.7 on a GLM 4.6 backbone with a Whisper encoder; open weights) plus TTS output. This is "speech-in", not end-to-end S2S.
- **Pricing** (the page notes "prices marked as annual rate"):
  - Pay as You Go: $0/mo base, **30 free minutes**, $0.05/min, SIP $0.005/min, hard cap of 5 concurrent calls.
  - Pro: $100/mo.
- **Browser:** Client SDK and a web quickstart.
- **Phone:** Twilio, Telnyx, Plivo or SIP. The quickstarts use your own Twilio.
- **Post-call data:** webhooks and a call messages (transcript) API.
- **Independent data:** no Arena or Coval entry.
- **vs Phonic:** unknown. JUDGMENT: test it before relying on it.
- **Sources:** https://www.ultravox.ai/pricing, https://docs.ultravox.ai/llms.txt (checked 2026-11-25); https://www.ultravox.ai/blog/introducing-ultravox-v0-7-the-world-s-smartest-speech-understanding-model.

#### Hume EVI: discontinued
- Secondary sources report that Hume sunset its EVI and TTS APIs on **2026-11-13**, with a notice posted to its changelog on 2026-10-02 and account data deleted after that date. No Hume page stating this could be read on 2026-11-25.
- dev.hume.ai's EVI pages now show only the Audio Decisions API, which analyzes audio and does not generate speech.
- **Sources:** https://dev.hume.ai/docs/speech-to-speech-evi/overview (checked 2026-11-25; no EVI content remains); https://www.stork.ai/blog/hume-ai-alternatives-2026 (secondary).

#### Others found (not evaluated in depth)
- **PolyAI Dialog-RSN-1:** Coval p95 1,101 ms. Existing PolyAI customers or early access only.
- **Qwen Audio 3.0 Realtime and Qwen3.x Omni Realtime (Alibaba):** Arena 816-876.
- **Rime Prism:** too few samples on Coval.
- **Inworld Realtime:** Arena 887.
- **Dialt Fast:** Arena 1039.
- **Sources:** https://www.coval.ai/blog/voice-ai-models-2026/, https://artificialanalysis.ai/speech-to-speech/arena.

### 2.2 Managed voice-agent platforms

#### ElevenLabs Agents
- **Plans:**

  | Plan | Price | Included minutes |
  |---|---|---|
  | Free | $0 | 15 |
  | Starter | $6 | 75 |
  | Creator | $22 | 275 |
  | Pro | $99 | 1,238 |
  | Scale | $299 | 3,738 |

  Overage is $0.08/min, and burst traffic is $0.16/min.
- **LLM:** billed separately per model. You can pick from supported LLMs or bring your own custom LLM.
- **Telephony:** billed at cost. Options are native Twilio integration, SIP, and batch outbound.
- **Browser:** React SDK, embeddable widget or WebSocket.
- **Turn-taking:** a proprietary turn-taking model with settings for interruptions and timeouts.
- **Platform:** this report confirmed the LLM, browser and telephony options above. JD-length prompts, transcripts and post-call webhooks are documented elsewhere in ElevenLabs' docs, which were not opened today.
- **All-in EST:** $0.085-0.11/min once plan minutes are used up. At 10-20 h/mo (600-1,200 min), EST monthly cost before LLM:
  - Creator + overage: $22 + (600 − 275) × $0.08 = $48, up to $22 + (1,200 − 275) × $0.08 = $96. This assumes overage is enabled on Creator; the pricing page lists $0.08 overage for every plan.
  - Pro: $99 flat, which is $0.165/min at 600 min and $0.083/min at 1,200 min.
  - Phonic for the same usage: $42-84 with the LLM included.
- **Quality:**
  - Arena: the default cascaded stack scores 1098 ±36 for October 2026 (#2, 211 samples) and 981 for July 2026. The October stack uses DeepSeek V4.1 Flash; no other LLM choice has been ranked.
  - Openbenchmarks caller-side phone latency: median 1,424 ms, p95 1,768 ms (calls through 2026-08-01, via Telnyx's roundup).
- **vs Phonic:** higher preference Elo, but the interval (1062-1135) overlaps Phonic 1.1 (1028-1079). JUDGMENT: a cascaded stack gives you a stronger LLM for follow-ups, though that configuration is unranked.
- **Sources:** https://elevenlabs.io/pricing/agents, https://elevenlabs.io/docs/eleven-agents/overview, https://telnyx.com/resources/voice-ai-agents-compared-latency (checked 2026-11-25).

#### Cartesia Managed Agents (Line)
- **Price:** voice-agent calls cost $0.03/min, "previously $0.06". A Cartesia number adds $0.014/min. LLM is billed separately by model.
- **Free plan:** $1/mo of prepaid agent usage, which the page estimates at about 33 min, plus 1 number and 8 concurrent calls.
- **Paid plans:** Pro $5, Startup $49, Scale $299, each including the same amount in agent dollars.
- **Unclear:** whether the $0.03 includes STT and TTS. The docs only call it the "Base rate for all voice agent calls". It does not draw down TTS credits.
- **Integrations:** a WebSocket API for apps and browsers, plus Cartesia numbers, Twilio or SIP.
- **Quality:** Arena **#1, 1111 ±29** (task success 91.7%), ranked with GPT-5.5 as the LLM.
- **All-in EST:** $0.04-0.07/min, assuming an LLM costing $0.01-0.04/min. Cartesia publishes no per-minute LLM rates; GPT-5.5 is likely above that range (Retell charges $0.16/min for it), so the Arena-ranked configuration may cost well over $0.07/min.
- **vs Phonic:** better on preference Elo. JUDGMENT: browser integration takes more DIY work than ElevenLabs.
- **Sources:** https://cartesia.ai/pricing, https://docs.cartesia.ai/pricing.md, https://docs.cartesia.ai/line/integrations/overview.md (checked 2026-11-25).

#### Vapi
- **Pricing:** PAYG hosting is $0.05/min. Models are billed at cost with no markup. Vapi telephony, WebSocket and Daily WebRTC transport are free. New accounts get $5 in credits.
- **Calculator ranges** (per min): Deepgram STT $0.0095-0.0099, OpenAI LLM $0.0077-0.0452, ElevenLabs voice $0.0146-0.0238.
- **Plan details:** 1 number and 4 concurrent calls on PAYG; Core $29/mo.
- **Browser:** the `@vapi-ai/web` SDK.
- **All-in EST:** $0.08-0.13/min.
- **Latency:** Openbenchmarks median 1,558 ms / p95 2,008 ms; Cekura mean 3.08 s.
- **Not on Arena.**
- **vs Phonic:** JUDGMENT: likely less natural by default. Quality depends on the STT, LLM, TTS and endpointing choices.
- **Sources:** https://vapi.ai/pricing, https://docs.vapi.ai/quickstart/web (checked 2026-11-25).

#### Retell AI
- **Pricing:** $10 in free credits.
  - Voice infra $0.055/min.
  - Most TTS $0.015/min; ElevenLabs $0.04-0.10.
  - LLM per min, e.g., GPT 5.4 mini $0.024, Claude 5.5 Sonnet $0.064, Gemini 3.0 Flash $0.016.
  - Telephony $0.015/min.
  - S2S options: GPT Realtime 2.1 mini $0.07, Grok Voice 3.0 $0.135, GPT Realtime 2.1 $0.38, GPT-Live 1 at $0.05 + LLM.
  - Billing continues during silence.
- **Concurrency:** 20 calls.
- **Browser:** `retell-client-js-sdk` web calls.
- **Post-call data:** `call_ended` and `call_analyzed` webhooks; the Get Call API returns the transcript and recording.
- **All-in EST:** $0.08-0.13/min cascaded.
- **Latency:** Openbenchmarks median 1,740 ms / p95 2,259 ms.
- **vs Phonic:** unknown. JUDGMENT: useful mainly as a host for Grok or GPT-Live with phone numbers and post-call analysis.
- **Sources:** https://www.retellai.com/pricing, https://docs.retellai.com/deploy/web-call (checked 2026-11-25).

#### Deepgram Voice Agent API
- **Pricing:**
  - Standard: $0.075/min PAYG, covering STT, a managed LLM and TTS.
  - Custom BYO LLM: $0.065.
  - BYO LLM+TTS: $0.050.
  - Advanced: $0.163.
- **Free credit:** **$200, no card, no expiry**, one-time. EST: $200 / $0.075 = about 2,670 min (44 h) at the Standard rate, i.e., 2-4 months at this usage.
- **Transport:** WebSocket. No native phone.
- **Quality:** Arena 912 (task success 73.7%).
- **vs Phonic:** JUDGMENT: clearly less preferred. Its value is the free credit.
- **Sources:** https://deepgram.com/pricing (checked 2026-11-25).

#### Bland
- **Pricing:**
  - Start: $0 platform fee, $0.14/min talk, 10 concurrent calls, 100 calls/day. It includes "two credits" and an inbound number, and no card is needed.
  - Build: $299/mo, $0.12/min.
  - Rates include LLM, STT and TTS. Phone is billed at pass-through.
- **Browser:** web calling was not stated on the page.
- **Latency:** Openbenchmarks p95 2,248 ms.
- **vs Phonic:** JUDGMENT: a poor fit. It is designed for outbound call operations.
- **Sources:** https://www.bland.ai/pricing (checked 2026-11-25).

#### Synthflow
- "Sold as an annual enterprise agreement", with "no free plan or trial and no rate by the minute". Not viable for one user.
- **Sources:** https://synthflow.ai/pricing (checked 2026-11-25).

### 2.3 Open-source / self-hostable frameworks

#### LiveKit Agents (+ LiveKit Cloud)
- **Licensing:** the framework is open source. It is Apache-2.0 per its repo, which was not rechecked today.
- **Cloud Build (free):**
  - 1,000 agent-session minutes.
  - 5,000 WebRTC minutes.
  - $2.50 of LiveKit Inference (about 50 min).
  - 1 US number plus 50 inbound minutes.
  - 1,000 third-party SIP minutes.
- **Cloud Ship:** $50/mo, then $0.01/min for agent sessions beyond the included minutes. The Build column lists "1,000 minutes included" with no overage rate, so going past 1,000 min/mo may require Ship.
- **LiveKit Inference examples** (per min):
  - LLM: GPT-5.4 mini $0.003, Gemini 3.1 Flash Lite $0.001.
  - STT: Deepgram Flux $0.0065.
  - TTS: Deepgram Aura-2 $0.018, Cartesia Sonic 3 $0.03.
  - LiveKit's own calculator example totals $0.0479/min, of which $0.01 is telephony and $0.01 is observability.
- **Plugins:** Phonic (`livekit-agents[phonic]`, `@livekit/agents-plugin-phonic`), Ultravox, Gemini Live and OpenAI Realtime.
- **"Free" in practice:** the framework and the Build plan minutes are free, but model APIs are paid unless the model has a free tier, as Gemini Live does. LiveKit server can also be self-hosted.
- **Sources:** https://livekit.com/pricing, https://docs.livekit.io/agents/models/realtime/plugins/phonic.md (checked 2026-11-25).

#### Pipecat (+ Pipecat Cloud)
- **Licensing:** the framework is open source (BSD-2-Clause per its repo, not rechecked today).
- **Pipecat Cloud pricing:**
  - agent-1x: $0.01/min active.
  - Daily WebRTC: "Free for 1:1 voice sessions on Pipecat Cloud".
  - Daily PSTN: $0.018/min.
  - Krisp noise filtering: free up to 10k min.
  - Models are billed by your providers.
  - Free credits for Pipecat Cloud are not stated.
- **Smart Turn v3.2:** an open (BSD-2) native-audio turn-detection model of about 8M parameters with about 65 ms inference. Directly useful for "candidate pausing to think".
- **Hume:** Pipecat deprecated its Hume TTS service after the shutdown.
- **Sources:** https://www.daily.co/pricing/pipecat-cloud/, https://github.com/pipecat-ai/smart-turn (checked 2026-11-25).

#### Fully local stack (faster-whisper + local LLM + Kokoro/Piper)
- **Cost:** truly $0 per minute on your own Mac or GPU.
- **Components:**
  - STT: faster-whisper. Its MIT license was not rechecked.
  - LLM: Ollama or llama.cpp running an open model.
  - TTS: Kokoro-82M (Apache-2.0) or Piper. The original rhasspy/piper is archived; maintained development is OHF-Voice/piper1-gpl, now GPL-3.0, at v1.8.0.
  - Turn detection: Smart Turn.
  - Glue: Pipecat or LiveKit Agents.
- **Latency:** a secondhand benchmark (M2 Max) lists Kokoro P50 at 320 ms and Piper at 75 ms TTS latency (https://github.com/ayutaz/piper-plus/).
- **vs Phonic:** JUDGMENT: clearly worse. Total turn latency on a laptop with a 7-14B LLM is likely well over 1.5 s. Voices are flatter, and follow-up questions are weaker than with frontier models. Good for privacy and unlimited practice, not for realism.
- **Sources:** https://github.com/OHF-Voice/piper1-gpl/releases (checked 2026-11-25).

#### Kyutai Unmute / Moshi
- **Unmute** wraps any text LLM (OpenRouter or self-hosted vLLM) with Kyutai streaming STT and TTS. It exposes an OpenAI-Realtime-style WebSocket and is open source and self-hosted on a GPU.
- **Moshi** is a full-duplex speech-text model.
- **Status:** no 2026 releases were found.
- **vs Phonic:** JUDGMENT: Unmute with a strong hosted LLM is the most natural self-hosted cascaded option. Moshi's own reasoning is too weak to run a JD-driven interview.
- **Sources:** https://kyutai.org/2025/05/22/unmute.html, https://kyutai.org/2025/07/03/tts-unmute-open-source.html (checked 2026-11-25).

#### Sesame CSM-1B
- Apache-2.0 weights. It is TTS only: it "cannot generate text", so you need a separate LLM and STT. It is also listed on OpenRouter as TTS.
- No first-party Sesame agent API was found.
- **Sources:** https://github.com/SesameAILabs/csm, https://openrouter.ai/sesame/csm-1b (checked 2026-11-25).

---

## 3. Recommendations (one user, about 10-20 h/month, i.e., about 600-1,200 min)

### Best free option: Gemini 3.8 Live on the Gemini API free tier
- Google is the only vendor offering a top-tier S2S model on a free tier, and its preference Elo (1083 ±28) is statistically tied with Phonic 1.1 (1053 ±26) on booking/ordering tasks.
- Unverified: the free-tier Live rate limits are not published, so check in AI Studio that 10-20 h/month (20-40 half-hour sessions) fits before relying on it.
- Run it in the browser over WebSocket with ephemeral tokens.
- Enable `contextWindowCompression` and `sessionResumption` so a 30-min interview survives the 15-min session cap and the 10-min connection lifetime.
- Set `silence_duration_ms` at the high end so thinking pauses don't trigger a reply.
- Accept that free-tier content is used to improve Google's products (the pricing page says so). JUDGMENT: for JD text and practice answers this is probably acceptable, but your voice and answers are included, so it is your call.
- If you want a managed platform rather than raw API work, the Deepgram $200 one-time credit (EST about 44 h, so 2-4 months) is the best free credit, but it is less preferred (Arena 912).
- **Time-sensitive:** Phonic's pricing page advertises "$250/mo free credits · sign up by Nov 30". This usage costs EST $42-84/mo on Phonic, so if the offer applies it makes Phonic itself free with no migration. The year, duration and whether an existing account qualifies are not stated; ask Phonic before Nov 30.

### Best paid alternative to Phonic: ElevenLabs Agents
- It is a managed platform with a web SDK, Twilio and SIP phone, a choice of LLM (so you can use a strong model for JD-aware follow-ups) and a turn-taking model.
- Preference Elo is 1098 ±36 (#2). That is higher than Phonic 1.1 but the intervals overlap, the sample is small (211), and it was measured on the default DeepSeek V4.1 Flash stack on booking/ordering tasks. JUDGMENT: the case for it rests on platform features more than on proven naturalness.
- Cost at 600-1,200 min/mo: EST $48-96 on Creator + overage or $99 on Pro, plus LLM. Phonic costs EST $42-84 with the LLM included, so this is a quality-and-features upgrade, not a saving.
- **Cheaper runner-ups:**
  - Gemini 3.8 Live paid, at EST $0.01-0.04/min, if you are willing to build phone and transcript handling yourself.
  - Cartesia Managed Agents (Arena #1, $0.03/min + LLM; EST $18-36/mo before LLM) if its WebSocket-only browser path is acceptable. It is the only option whose Elo interval clears Phonic 1.1, but it was ranked with GPT-5.5, whose cost on Cartesia is not published.
- **Closest like-for-like S2S swap:** Grok Voice 3.0 at $0.08/min flat, with a preference Elo tied with Phonic 1.1. It costs slightly more than Phonic ($0.07), so it is a fallback, not an upgrade.

### Best for keeping Phonic but hedging: LiveKit Agents with the Phonic plugin
- Build the interviewer once on LiveKit Agents, using the Phonic realtime plugin and LiveKit's WebRTC browser SDK.
- Keep a second config that swaps in the Gemini Live or OpenAI GPT-Live-1 plugin.
- LiveKit Cloud's free Build plan (1,000 agent min/mo, 5,000 WebRTC min, 1 US number) covers up to about 16 h/mo. At 20 h (1,200 min) you exceed it, and Build shows no overage rate, so you may need Ship ($50/mo, then $0.01/min) or self-hosted LiveKit.
- Only the framework and those minutes are free. Phonic, Gemini paid or GPT-Live usage is still billed by the model vendor at the rates above.
- Keep transcripts model-agnostic by storing your own transcript from the agent session rather than relying on Phonic's `conversation.ended` webhook format.
- Lower-effort alternative: keep the current direct Phonic integration and run Gemini Live free-tier sessions in parallel for A/B comparison.

---

## 4. Caveats and things I could not verify

1. **Naturalness for interviews was not measured by anyone.**
   - The Arena tasks are bookings and orders. Coval measures bank calls, and Cekura measures customer-service scenarios.
   - None test long thinking pauses or JD-driven follow-ups.
   - The only interview-adjacent claim is OpenAI's quoted Speak result for GPT-Live-1, which is vendor-reported.
   - Test the top 2-3 options yourself with the same JD and script.
2. **Arena Elo intervals** are ±25-40. Phonic 1.1, Grok Voice 3.0 (both 1053), Gemini 3.8 Live (1083), Gemini 3.1 Flash Live High (1063) and ElevenLabs Agents Oct 2026 (1098 ±36) all have overlapping intervals. Only Cartesia (1111 ±29) clears Phonic 1.1, and only just. Rankings moved substantially between August and November 2026.
3. **Benchmark sources are partly vendor-run.** Coval, Cekura and Telnyx (as a roundup author) have commercial interests. Artificial Analysis is independent but is paid by some vendors for listings. Its "cost per hour of input audio" is benchmark-normalized, not a list price.
4. **Amazon Nova Sonic pricing:** the AWS pricing pages did not render Sonic rates. The $3/$12 per 1M speech-token figure is from secondary sources only.
5. **Gemini free-tier Live rate limits** (concurrent sessions, requests per day) were not shown on the rate-limits page. Check AI Studio for your project. Context re-billing per turn on Gemini Live is not documented in what I read, so the cost estimate is rough.
6. **OpenAI Realtime token costs** depend on caching and context growth. My $0.08/min lower bound assumes good caching. Retell's $0.38/min resale price suggests real-world costs can be much higher.
7. **OpenAI Realtime SIP support** and the **LiveKit/Pipecat licenses** are from earlier knowledge and were not rechecked today. The GPT-Live-1 telephony protocol is undocumented.
8. **Grok Voice:** browser ephemeral tokens and native phone numbers were not verified on xAI's site. x.ai/api/voice returned 403.
9. **Cartesia:** it is not stated whether STT and TTS sit inside the $0.03/min, and no browser SDK is documented.
10. **Ultravox, Vapi, Retell and Bland** have no entries on the independent preference leaderboards. Their naturalness depends on configuration.
11. **ElevenLabs Agents** transcript and webhook details and system-prompt limits were not confirmed on the overview page. ElevenLabs is known to offer them, but I did not open that page today.
12. **Phonic's $250/mo credit offer** reads "for sign-ups by Nov 30". It is unclear whether it applies to existing accounts, or how long the credits last.
13. **Hume's shutdown and its date** come from secondary sources plus the disappearance of the EVI docs. No Hume page stating the sunset could be read.
14. **All all-in $/min figures marked EST** are my arithmetic using the 30-minute assumption at the top. They exclude your own server hosting.

---

## Gate review (2026-11-25)

Independent fact-check against vendor pages on 2026-11-25. No recommendation was replaced; the reasoning behind all three was qualified.

### Changes made

1. **Gemini 3.8 Live "above Phonic 1.1 by more than the CI" was wrong.** 1083 ±28 (1055-1111) and 1053 ±26 (1028-1079) overlap. Changed to "statistical tie" in §1, §2.1 and §3. Source: https://artificialanalysis.ai/speech-to-speech/arena
2. **ElevenLabs Agents "Better" downgraded to "probably better, not statistically clear".** 1098 ±36 on 211 samples overlaps Phonic 1.1, and the ranked stack uses DeepSeek V4.1 Flash, not a user-chosen LLM. Same source.
3. **Arena interval width corrected** from "±16-40" to "±25-40", and the "not meaningful" threshold raised from 30 to about 40-50 points. Caveat 2 rewritten to match. Same source.
4. **ElevenLabs cost for 10-20 h/mo corrected.** "$0.085-0.11/min" only holds when plan minutes are used up; Pro at 600 min is $0.165/min. Added Creator + overage arithmetic ($48-96) and the Phonic comparison ($42-84 incl. LLM). §1 and §3 previously disagreed ($0.085 vs $0.09 floor). Source: https://elevenlabs.io/pricing/agents
5. **LiveKit Build plan does not cover the full range.** 1,000 agent min is under 20 h (1,200 min), and the Build column shows no overage rate. Also stated that model APIs remain paid, and that the $0.0479 example includes telephony and observability. Source: https://livekit.com/pricing
6. **Gemini free-tier privacy wording strengthened** from "may be used" to "is used": the pricing table says "Used to improve our products: Yes" for the free tier. Added that unpublished free-tier Live rate limits make the 10-20 h fit unverified. Sources: https://aistudio.google.com/docs/pricing, https://aistudio.google.com/docs/rate-limits
7. **Cartesia estimate qualified.** $0.04-0.07/min assumes a cheap LLM; the Arena entry used GPT-5.5 and Cartesia publishes no per-minute LLM rate. Sources: https://cartesia.ai/pricing, https://docs.cartesia.ai/pricing.md, https://www.retellai.com/pricing (GPT 5.5 at $0.16/min, as an indication only)
8. **Phonic promo quote corrected** to the page's wording ("$250/mo free credits · sign up by Nov 30") and flagged as time-sensitive with unpublished terms. Added that it would make Phonic free at this usage. Source: https://phonic.ai/pricing
9. **Hume shutdown softened to "reported".** Neither https://dev.hume.ai/docs/speech-to-speech-evi/overview nor https://dev.hume.ai/docs/empathic-voice-interface-evi/overview shows a sunset notice today; both show only Audio Decisions. The date rests on secondary sources (https://www.stork.ai/blog/hume-ai-alternatives-2026).
10. **Deepgram credit arithmetic fixed**: $200 / $0.075 = 2,667 min, not "about 2,600"; marked as one-time (2-4 months at this usage). Source: https://deepgram.com/pricing
11. **Interview-generalization caveat added** next to the Arena description and in §3, plus a note that cascaded entries are ranked on vendor-chosen stacks. Source: Arena page.
12. **Vendor-reported labels added**: GPT-Live-1 pause-handling claim in §1; Coval and Cekura marked vendor-run where they were listed as "independent" or unlabelled. Gemini variant spread noted (3.1 Flash Live Minimal 1092, Extended Thinking 960).
13. **Minor**: Grok row notes whole-session billing and that it costs more than Phonic; Ultravox page says prices are "marked as annual rate"; Gemini estimate floor shown ($0.33 per interview).

### Verified unchanged

Phonic $0.07 / $0.065 with $200 minimum and 95% silence discount; Gemini 3.8 Live $3.00/$12.00 audio and $0.75/$4.50 text, free tier; Gemini session limits (15 min, ~10 min connection, 2 h handles); Grok Voice 3.0 $0.08/min + $0.004 per text input, no free credits listed; GPT-Live-1 $0.05/$0.02, free tier unsupported; gpt-realtime-2.1 and mini token prices; Eleven Realtime $0.08 + tokens; ElevenLabs plan table; Cartesia $0.03 (was $0.06), $0.014 phone, $1 free plan; Deepgram tiers and $200 credit; Vapi $0.05 and $5; Retell $0.055, $10, S2S prices, $0.11 example; Ultravox 30 min and $0.05; LiveKit Build contents and Inference prices; Pipecat Cloud $0.01 and $0.018 PSTN; all Arena scores cited.

### Could not verify

- Phonic promo year, duration and eligibility for existing accounts; no source besides the pricing page mentions it.
- Hume shutdown from any Hume-owned page.
- Gemini free-tier Live rate limits.
- Whether overage billing is actually enabled on the ElevenLabs Creator plan (the page lists the rate for every plan).
- LiveKit Build behaviour past 1,000 agent minutes.
- Cartesia LLM per-minute cost and whether STT/TTS are inside $0.03.
- GPT-Live-1 telephony and the Speak / Full Duplex Bench claims (announcement post not re-read); Grok whole-session billing and 120-min cap; Vapi calculator ranges; Bland, Synthflow, Nova Sonic, Coval, Cekura, Openbenchmarks and AA S2S Index figures (not rechecked).

