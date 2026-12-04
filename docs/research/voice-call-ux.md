# Voice call UX: what makes an AI voice call feel natural, and what to change here

Researched 2026-11-26. This note compares outside evidence with the in-call screen (`web/src/views/call/*`) and the plans `docs/plans/call-ui.md` and `docs/plans/call-sync.md` (Gate review included). Every source in §6 was checked on 2026-11-26. Bracketed numbers like [3] point to that list. **INFERRED** marks my own conclusions where no source says so directly.

---

## 1. Turn-taking, latency and "thinking" in leading voice products

**Human baseline.** In a ten-language study, people avoided both overlap and silence between turns, and average gaps differed by language within about 250 ms of the cross-language mean [1]. Industry write-ups put the typical gap at about 200 ms and treat **about 800 ms to first audio** as a working target, not a standard [2][3]. Twilio's November 2025 benchmark for a cascaded agent is looser: a **1,115 ms median "mouth-to-ear" gap**, measured from the moment the user stops speaking to the moment the reply reaches their ear [4]. Measured speech-to-speech gaps in May 2025: Sesame about 1.0 s, Hume EVI 3 about 1.2 s, Gemini Live about 1.5 s, OpenAI Realtime about 2.6 s (Hume's own test from New York) [5].

**Endpointing has moved from silence timers to models.** Examples from vendors:
- **OpenAI** offers `semantic_vad`, which waits longer when the user "trails off", with an eagerness setting where `low` "lets the user take their time" [6].
- **LiveKit** defaults to a turn-detector model that uses both speech meaning and acoustics on top of VAD. It also has dynamic endpointing that adapts to each session's pause statistics, and it resumes speaking after a "false interruption" [7][8].
- **Pipecat Smart Turn v3** is an open audio-only (prosody) turn model, about 8M parameters [9].
- **Gemini Live API** defaults to about 800 ms of silence. It warns that 100–200 ms fragments turns and that 2,000 ms or more adds latency [10].
- **Vapi** defaults to `waitSeconds` 0.4 and suggests more than 1.0 s for slow, thoughtful callers. It suggests `numWords` 2–3 so that short acknowledgements don't interrupt the agent [11].
- A 2025 AI Engineer talk put the core problem this way: "detecting silence is not the same as detecting a completed thought" [12].

**Interruptions while the user is thinking are the top complaint.**
- OpenAI's March 2025 Advanced Voice update targeted exactly this: the model no longer jumps in when you pause [13].
- OpenAI's July 2026 GPT-Live is full-duplex and says it "waits when a user pauses to think and will stay quiet if asked" [14].
- Vapi users building interviewers report the same failure [15]. Intervu's mock-interviewer build found that being too aggressive cut candidates off and being too passive left dead air. A better end-of-turn model "dramatically reduced" accidental interruptions [16].

**Backchannels and filler.**
- GPT-Live says "mhmm", "yeah" and "got it" to show it is following [14].
- Retell turns backchanneling off by default. It says backchanneling suits long caller narratives and is less useful on short calls [17].
- ElevenLabs treats a user's "okay"/"mm-hmm" as ignorable, so it does not count as an interruption. When the LLM is slow, a soft timeout makes the agent say a short filler line ("Let me think") instead of going silent [18].
- OpenAI's realtime prompting guide recommends a "Variety" rule against robotic repeated phrasing [19].

**Barge-in.**
- OpenAI says a WebSocket client must stop playback, discard queued audio and report how many milliseconds were heard. Truncation then deletes the unplayed transcript, but OpenAI "doesn't provide a truncated transcript" [20].
- Gemini cancels generation, keeps only content already sent, and flags `interrupted` [10].
- Phonic's `interrupted_response.text` already gives the spoken part (call-sync §1.1 item 5). That is better than either.

**"Thinking" states.**
- GPT-Live hands reasoning to a background model while it keeps talking [14].
- I found no vendor guidance on a visual "thinking" indicator in voice calls.
- Before November 2025, ChatGPT's separate voice mode was a blue orb with no transcript. Voice now runs inside the chat thread with a live transcript, and the separate mode stays available as an opt-in setting [21].

**Phonic itself.** The only relevant claim on Phonic's blog is that Phonic-1.1 has "more natural turn-taking" [22]. The docs expose a six-step `turn_taking` enum, `min_words_to_interrupt` and backchannel fields, but no millisecond values (call-sync §1.3). Phonic is speech-to-speech, so a third-party turn model (LiveKit, Smart Turn) cannot be plugged in. **INFERRED.**

## 2. Live caption UX

- **Speed against comfort.** Ofcom's live-subtitling review found a "clear consensus that block subtitles are easier" to read than word-by-word scrolling, but viewers "did not want this to come at the expense of increased latency" [23]. Cited research reports that comprehension drops above about 180 wpm [23]. DCMP's targets are 130–160 wpm, and DCMP allows captions to shift up to 15 frames (0.5 s) against the audio [24].
- **Speaker identification** is "vital for clarity" (DCMP [25]).
- **History.** Google Meet added scrollable caption history (30 minutes) with a "Jump to the bottom" button in February 2025. Before that, captions disappeared once they were no longer current [26].
- **Display settings.** Teams lets users change caption font, size, colour, position and line count [27].
- **Gemini Live captions** are a three-line overlay. At launch they showed only Gemini's speech; a later update added "You" [28].
- **Corrections.** Meet, Teams and Gemini don't document how they revise words that are already shown (searched [26][27][28]). For this app the question mostly doesn't arise: interviewer text is generated, not recognized, so it never gets revised. The candidate's own text arrives only at `input_text` (call-sync §1.4). **INFERRED.**
- **WCAG.**
  - 1.2.4 Captions (Live, AA) is aimed at broadcast media, and the Understanding document says it does not require captions for two-way calls in web apps [29]. So the panel is a usability feature, not a compliance item.
  - 2.2.2 Pause, Stop, Hide (A) covers moving or blinking content that runs longer than 5 s alongside other content [30].
  - 2.3.3 (AAA) covers motion triggered by interaction. It lists `prefers-reduced-motion` as a sufficient technique and does not count opacity-only changes as motion [31].

## 3. Interview realism

- **NN/G (January 2026; 10 participants, two AI interviewers) [32]:**
  - Only 3 of 10 said the conversation "felt natural".
  - One tool's "lengthy pauses" after answers felt stilted. The other "often interrupted", and participants felt "cut off", rushed, or that "it moved on before I wanted it to".
  - One participant said: "I was afraid to make too long of a silence."
  - The only listening cue was a pulsing orb ("I couldn't see anything reacting"). Without lip movement, long questions were harder to follow.
  - Praise felt "too much, too reactive".
- **Think-aloud mock interviewer (Virginia Tech, July 2025) [33]:** quick back-and-forth made it feel like a real conversation. The interviewer's constant positivity was unrealistic, and participants asked for tougher personas.
- **AI mock technical interview study (June 2025, 20 participants) [34]:** rated realistic, but "conversational flow and timing" were the noted problems.
- **Vendors** claim that predicting the end of a turn cuts a roughly 2.4 s silence-then-generate gap [35]. This is a vendor claim only.
- **User reviews of commercial mock-interview products** are thin and mostly vendor-hosted. I found no independent first-hand reviews about pacing (searches noted in §6).

**What this means for the interviewer** (**INFERRED** from the above):
- Silence after the candidate stops is the most sensitive dial. Real interviewers wait through thinking pauses, so the target is "never cuts in mid-thought, and replies within about 1–1.5 s of a finished answer", not 200 ms.
- Interruptions should be rare and deliberate. The prompt's "Let me stop you there" after about 2 minutes fits.
- Acknowledgements should be neutral and varied.

## 4. Visual design and speaker anxiety

- **Meet's speaking cue** is a blue tile outline plus a small corner indicator, with mute and speaking icons made "more subdued" [36][37].
- **Muted-speaking nudge.** Teams shows an on-screen message when you talk while muted [38].
- **Network problems.** Meet shows a red dot and a troubleshooting panel with network and CPU history for 5 minutes, at most once a day, rather than a constant signal meter [39].
- **Self-view.** Stanford's large surveys tie video-call fatigue to "mirror anxiety" from seeing your own image (n = 9,787 in 2023 and 10,591 in 2021). The suggested fix is to hide the self-view [40]. The evidence is correlational.
- **Practice and anxiety.** Studies report less anxiety after virtual mock interviews, but they use pre/post designs without control groups [41].

## 5. Comparison with this app

| Area | Evidence | This app today / planned | Gap |
|---|---|---|---|
| Endpointing | Model-based, with patience tuned to the task [6][7][11][13] | `patient`/`very_patient` today. Web moves to `measured`/`patient` only if the probe's 1.5 s/2.5 s pause tests pass (G11–G12) | The approach is sound. **Measure mouth-to-ear** [4] at p50/p95, not only the mean |
| Think-time reassurance | "Afraid to make too long of a silence" [32] | Prompt: "Take your time" once, then silence | Nothing in the UI tells the candidate pauses are safe |
| Listening cue | Orb-only feedback felt like nobody was listening [32]; GPT-Live backchannels [14] | Interviewer tile is idle while the candidate talks; backchannel off unless Step 0 sees it (G13); the client holds audio during user speech, so a spoken backchannel would play late | No visible "listening" state |
| Thinking state | No industry pattern; false "about to speak" signals hurry people (G8) | Planned: 300/800 ms debounce, cut if dishonest, no aria-live (G7, G8) | Fine as planned |
| Synced captions | Word-by-word is fast; blocks are easier to read but add delay [23] | Planned: word-snapped reveal at audible time, plus an "After each answer" mode | Synced default is right. Make the reveal calm (no per-word motion, no reflow jump) |
| Barge-in text | OpenAI drops unheard text [20] | Planned: show only heard words; saved transcript keeps Phonic's text (G9) | Matches best practice |
| Caption readability | Speaker IDs, size controls [25][27] | Speaker labels yes; fixed 15 px | No text-size control |
| Interviewer output cue | Lip and voice cues help listeners follow [32] | Ring follows player busy, not output level (call-ui non-goal: audio graph frozen) | Glow does not move with the voice |
| Muted while talking | Teams nudge [38] | Non-goal: the worklet zeroes muted samples | Possible without touching frozen files (TODO 5) |
| Connection | Meet: quiet red dot plus panel [39] | Chip shows phase only; Reconnecting overlay | No "slow audio" hint |
| Self-view | Mirror anxiety [40] | Initials avatar plus meter, no camera | Already good |
| Acknowledgement variety | "Variety" rule [19]; NN/G on praise [32] | Prompt: neutral "Okay." / "Got it." / "Thanks.", no praise | Could sound repetitive across 20–40 turns |
| Reduced motion | 2.2.2, 2.3.3 [30][31] | `prefers-reduced-motion` handled; breathing glow runs for as long as he speaks | No in-app animation switch for users who don't set the OS preference |

---

## Proposed TODOs

1. **Pause reassurance line in the green room and the `?` popover.** Text: "Pauses are fine. The interviewer waits. Say 'give me a moment' if you need to think." *Why:* NN/G's participant was "afraid to make too long of a silence" [32], and the prompt already honours "Take your time". *Effort:* S. *Touches:* call-ui.md (GreenRoom, ShortcutHelp).
2. **Interviewer "listening" state while the candidate speaks.** A static, low-contrast cue on the interviewer tile, such as a "Listening" plate subtitle or a faint outline, with no animation. It never shows with the speaking ring or the thinking state. *Why:* orb-only feedback made people feel unheard [32]; GPT-Live backchannels to show attention [14]; spoken backchannels can't play during the client's audio hold (call-sync §1.3). *Effort:* S. *Touches:* call-sync.md (alongside the thinking-state work in `ParticipantTile`/`Stage`).
3. **Report mouth-to-ear latency p50/p95 in `probe-sync.ts`, with an explicit target.** Measure clip end to first audible sample, including `outputLatency`. Proposed target: p50 ≤ 1.5 s at `measured`, and no start inside the 1.5 s pause. *Why:* Twilio's definition and benchmarks [4]; the 800 ms rule is a p50 guide [2][3]; Hume's comparison shows 1–2.6 s is typical for speech-to-speech [5]. *Effort:* S. *Touches:* call-sync.md (§6.3/G14).
4. **Calm caption reveal.** Append revealed words without per-word animation, keep line wrapping stable (no reflow jump on a long word), and keep the caret. Keep "synced" as the default and "After each answer" as the block-style option. *Why:* Ofcom found blocks easier to read but latency unwelcome [23]; word-snap is the scrolling style, so it should stay visually quiet. *Effort:* S. *Touches:* call-sync.md (Sonnet UI step).
5. **"You're muted" nudge using a separate analyser.** Attach an `AnalyserNode` in a separate, preview-style AudioContext to the same `MediaStream` (as `media.ts` already does in the green room). When muted and the level stays above the VAD threshold for about 1 s, show a non-modal hint. *Why:* Teams does this [38]. It reverses the call-ui non-goal without editing the frozen files. **INFERRED** feasible: the analyser reads the raw track, not the worklet output. *Effort:* M (second context lifecycle, a gate review of the media hand-off). *Touches:* call-ui.md (§1 non-goals, `media.ts`).
6. **Prompt "variety" line for acknowledgements.** For example: "Vary short acknowledgements; never use the same one twice in a row." *Why:* OpenAI's realtime guide [19]; NN/G found repetitive responses read as robotic [32]. *Effort:* S, but it changes the prompt sha, so `data/fixtures/prompt-baseline.json` needs an intentional rebaseline and a short A/B by ear. *Touches:* new (prompt; `server/prompt.ts` is currently modified in the working tree, so coordinate).
7. **Transcript text size control** (S/M/L, stored in `prefs.ts`). *Why:* Teams caption styles [27]; DCMP readability [24][25]. *Effort:* S. *Touches:* call-ui.md (prefs, ShortcutHelp).
8. **In-app "Reduce animation" switch** in the `?` popover. It sets `data-reduce-motion` on `.call-root` and reuses the existing reduced-motion CSS. *Why:* the breathing glow can run for more than 5 s next to other content (2.2.2 [30]), and many users never set the OS preference. *Effort:* S. *Touches:* call-ui.md (§7).
9. **Quiet "slow audio" hint.** If the gap from `assistant_started` to first audible audio is over about 3 s on two turns in a row, show a one-time chip note ("Connection slow"). Do not show a permanent meter. *Why:* Meet's once-a-day red dot pattern [39]. *Effort:* M (needs the call-sync clock). *Touches:* call-sync.md (after Path A or B ships).
10. **Optional voice-following glow on the interviewer tile.** On Path B only, drive the glow from the per-chunk RMS that `CaptionClock` already schedules. This would need a gate exception to the O(1) `onTap` contract, or a decode step done in the controller. *Why:* NN/G found lip and voice cues help people follow [32]. *Effort:* L. *Touches:* call-sync.md (G2 contract) and call-ui.md (non-goal).
11. **Check that `no_input_poke_sec` and its text don't fire inside long thinking pauses** in `very_patient` rounds. Recommend a poke of at least 20 s and a neutral wording such as "Take your time; let me know when you're ready." *Why:* participants want room to think [32]; GPT-Live "stays quiet if asked" [14]. *Effort:* S. *Touches:* new (agent config, `server/phonic.ts`).

---

## 6. Sources (all checked 2026-11-26)

1. Stivers et al. 2009, PNAS, https://pubmed.ncbi.nlm.nih.gov/19553212/
2. Soniox, voice agent latency budget, https://soniox.com/wiki/voice-agent-latency-budget
3. Twig, 800 ms rule, https://www.twig.so/blog/voice-ai-agents-latency-budget-800ms
4. Twilio, core latency guide (Nov 2025), https://www.twilio.com/en-us/blog/developers/best-practices/guide-core-latency-ai-voice-agents
5. Hume, Introducing EVI 3 (2025-05-29), https://hume.ai/blog/introducing-evi-3
6. OpenAI, Realtime VAD, https://developers.openai.com/api/docs/guides/realtime-vad
7. LiveKit, turns docs, https://docs.livekit.io/agents/build/turns/
8. LiveKit, turn detector, https://docs.livekit.io/agents/build/turns/turn-detector/
9. Pipecat Smart Turn, https://github.com/pipecat-ai/smart-turn
10. Gemini Live API capabilities, https://aistudio.google.com/docs/live-api/capabilities
11. Vapi, speech configuration, https://docs.vapi.ai/customization/speech-configuration
12. "Why ChatGPT Keeps Interrupting You", AI Engineer 2025, https://ai.engineer/talks/1v9zBiZKlIY-why-chatgpt-keeps-interrupting-you
13. TechCrunch, 2025-03-24, https://techcrunch.com/2025/03/24/openai-says-its-ai-voice-assistant-is-now-better-to-chat-with
14. OpenAI, Introducing GPT-Live (2026-07-08), https://openai.com/index/introducing-gpt-live
15. Vapi community thread on an AI interviewer interrupting candidates (from search results; the page now redirects), https://support.vapi.ai/t/33150583/ai-interrupting-candidate-speech-in
16. Intervu, building an AI mock interviewer (2026-02-21), https://intervu.dev/blog/engineering/building-an-ai-mock-interviewer/
17. Retell, interruptions and turn-taking, https://www.retellai.com/learn/how-ai-voice-agents-handle-interruptions-and-natural-turn-taking
18. ElevenLabs, interaction models (2026-07-16), https://elevenlabs.io/blog/interaction-models
19. OpenAI, realtime prompting guide, https://developers.openai.com/cookbook/examples/realtime_prompting_guide
20. OpenAI, realtime conversations (truncation), https://developers.openai.com/api/docs/guides/realtime-conversations
21. TechCrunch, 2025-11-25, https://techcrunch.com/2025/11/25/chatgpts-voice-mode-is-no-longer-a-separate-interface/ ; Digit, https://www.digit.in/news/general/chatgpt-voice-now-works-right-inside-chats-with-live-transcripts-check-details.html
22. Phonic blog index, https://phonic.ai/blog
23. Ofcom, live subtitling statement, https://www.ofcom.org.uk/__data/assets/pdf_file/0017/51731/qos-statement.pdf
24. DCMP, presentation rate, https://dcmp.org/learn/601-captioning-key---presentation-rate
25. DCMP, Captioning Key, https://dcmp.org/learn/captioningkey
26. Google Workspace Updates, caption history (2025-02-18), https://workspaceupdates.googleblog.com/2025/02/google-meet-caption-history.html
27. Microsoft, Teams live captions, https://support.microsoft.com/en-us/office/use-live-captions-in-microsoft-teams-meetings-4be2d304-f675-4b57-8347-cbd000a21260
28. 9to5Google, Gemini Live captions (2025-06-05), https://9to5google.com/2025/06/05/gemini-live-captions/
29. W3C, Understanding SC 1.2.4, https://www.w3.org/WAI/WCAG22/Understanding/captions-live.html
30. W3C, Understanding SC 2.2.2, https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html
31. W3C, Understanding SC 2.3.3, https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html
32. NN/G, AI-moderated interviews (2026-01-30), https://www.nngroup.com/articles/ai-interviewers/
33. Daryanto et al., arXiv:2507.14418 (2025-07-19), https://arxiv.org/html/2507.14418v1
34. Gomez et al., arXiv:2506.16542 (2025-06-19), https://arxiv.org/abs/2506.16542
35. MockLive (vendor claim), https://mocklive.ai/
36. Google Workspace Updates, Meet visual refresh (2021), https://workspaceupdates.googleblog.com/2021/06/expanding-google-meet-visual-refresh-to.html
37. Google Meet help, https://support.google.com/a/users/answer/13460544?hl=en
38. Microsoft (archived blog), Teams muted-while-talking, https://learn.microsoft.com/en-gb/archive/blogs/skypehybridguy/microsoft-teams-sorry-i-was-talking-on-mute
39. Google Meet help, troubleshoot quality, https://support.google.com/meet/answer/10620583
40. Stanford VHIL, Zoom fatigue mechanisms (2023), https://vhil.stanford.edu/publications/videoconferencing/video-conferencing-usage-dynamics-and-nonverbal-mechanisms
41. Virtual mock interviews for health professions students, https://www.pubmed.gov/37561904/

Searches that found nothing usable (2026-11-26): Reddit or first-hand reviews of AI mock-interview pacing; a Phonic-1.1 announcement page beyond the blog index; how Meet and Teams revise caption words already shown; Hume EVI interruptibility docs (the URL now serves a different product).
