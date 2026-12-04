# Interview Practice (Phonic)

A local, single-user voice mock interviewer. You give it a job description (or just a company and role, or a topic), it plans an interview, a speech-to-speech voice agent runs the interview with you in the browser or over the phone, and afterwards you get written notes: what went well (with verbatim quotes), gaps against the job description, better-answer outlines, delivery stats and what to drill next.

<!-- Demo GIF goes here: docs/demo.gif (about 30 seconds: set up a round, a few turns of the call, the notes page). -->

**Status:** a personal project I built for my own interview practice. I directed the design and reviewed the work; Claude Code agents wrote most of the code and the research notes in `docs/`, which is why comments mention an orchestrator, builders and review gates. It runs on one machine for one person. It has no accounts, no hosting and no other users, and it is not production software. It needs your own Phonic API key and a logged-in Claude Code CLI.

## What it does

- **Plan, then interview.** A planner turns the job description, round type (recruiter screen, hiring manager, behavioral, product sense, technical, AI screen), level and difficulty into a question plan with follow-ups. You only see a count and the topics, so you are not primed.
- **Voice call.** A Phonic speech-to-speech agent interviews you in the browser (mic and speaker, live transcript), calls your phone, or waits for you to dial in on a short-lived armed line.
- **Notes.** A schema-validated feedback pass: overall read, quoted strengths, gaps against the JD, improvements with outlines, an optional accuracy check against your own career history, a level read, and delivery stats (pace, fillers, talk share).
- **Practice loop.** Re-take drills on one weak answer, short generic drills, round chaining (the next round's interviewer gets a scrubbed handoff note from the last one), and a Progress page across sessions.
- **Review player.** The call audio with a timeline synced to the transcript, so you can jump to any answer.
- **Real-interview debriefs.** Import a recording of a real interview, or a Zoom / Teams / Otter transcript. Transcription and speaker separation run on your machine; the same notes pass then runs on it.
- **Pay-question rehearsal.** An optional recruiter pay question, with the figures you say masked wherever they would otherwise be stored or shown.

## How it works

```
 Browser (React + Vite, :5173)                        Server (Express, 127.0.0.1:8787)
 ┌──────────────────────────────┐   /api (proxy)    ┌────────────────────────────────────────┐
 │ Setup wizard · Call · Notes  │ ────────────────► │ routes ─► flows (plan, finish, notes)  │
 │ Drills · Progress · Review   │                   │   ├─► llm.ts: `claude -p`, zod schemas │
 └──────────────┬───────────────┘                   │   ├─► phonic.ts / phoneline.ts         │
                │ WebSocket audio (short-lived      │   ├─► store.ts: data/sessions/<id>/    │
                │ session token from the server)    │   ├─► real-*.ts: whisper.cpp and       │
                ▼                                   │   │     sherpa-onnx (on-device)        │
     Phonic speech-to-speech agent  ◄───────────────┤   └─► sources.ts: optional jobs folder │
     (browser, outbound call, inbound line)         └────────────────────────────────────────┘
```

- `server/`: Express API, session store (JSON files under `data/`, git-ignored), planner, prompt composer, feedback, drills, chaining, Phonic client and clean-up, phone line, real-interview import.
- `web/`: React 19 and Vite. Audio capture and playback use AudioWorklets (`web/public/*-worklet.js`).
- LLM calls go through headless Claude Code (`claude -p`) with a zod schema on every output. There is one entry point, `server/llm.ts`.
- Voice is Phonic's speech-to-speech API. `docs/alternatives.md` compares the other voice platforms considered, with cost arithmetic.

## Setup

Requirements: Node 22.12+, pnpm, Chrome, headphones, a Phonic account and API key, and the Claude Code CLI installed and logged in.

```bash
pnpm install
cp .env.example .env        # add PHONIC_API_KEY; the rest is optional
pnpm setup:agent --create   # first time only: creates the "interview-practice" Phonic agent
pnpm dev
```

Open http://127.0.0.1:5173 in Chrome and allow the microphone.

Optional extras:
- **Call my phone:** set `MY_PHONE_NUMBER` (E.164).
- **Real-interview import:** install `whisper-cli` (whisper.cpp) and ffmpeg, put a ggml model at `data/models/ggml-small.en.bin` (or set `WHISPER_MODEL_PATH`), and the sherpa-onnx diarization models at `data/models/sherpa/`.
- **Jobs folder (`JOB_APPS_DIR`):** if you keep job-search files in a folder, the app can read them (read-only): `03-job-descriptions/*.md`, `05-interview-prep/*.md`, `01-profile/career-history.md` and resumes under `04-tailored-resumes/`. Without it, paste a JD or type a company and role.

## Checks

The project leans on offline check scripts rather than a test framework. Most run with no network, no Phonic and no Claude calls, against fixtures and temporary data folders. Any non-empty `PHONIC_API_KEY` is enough to run them offline.

| Command | What it checks |
|---|---|
| `pnpm typecheck` | TypeScript, whole repo |
| `pnpm check:pay` | pay masking, the Phonic clean-up core against a fake client and clock, a prompt-hash baseline |
| `pnpm check:real` | real-interview import: transcript parsing, speaker turns, pay masking, notes verification |
| `pnpm check:review-player`, `check:jobs`, `check:ui`, `check:ui-tokens` | review player sync, live progress, UI models, design-token guard |
| `npx tsx scripts/check-*.ts` | the rest (audio, levels, AI screen, debrief, pace, phone, money filter, ...) |
| `pnpm check:llm`, `check:feedback`, `check:llm-stream` | real `claude -p` calls |
| `pnpm check:call`, `check:outbound` | real Phonic traffic (a short test call costs a few cents) |

A few checks (`check:chaining`, `check:reps`, `check-drills`, `check-progress`, `check-levels`, `check-ai-screen`, `check:phone`) also compare against baselines or fixtures recorded from local sessions under `data/` (git-ignored). On a fresh clone they report those files as missing until you have sessions and record a baseline with the script's `--record-baseline` flag.

## Privacy design

- **Local first.** Sessions, transcripts, audio and notes live in `data/` on your machine. Nothing leaves it except what a call or an LLM pass needs.
- **No pay figures reach the voice agent.** Planner input, interviewer context and chaining notes go through money and contact scrubbers (`server/pay.ts`, `server/planner.ts`, `server/handoff.ts`). The checks include adversarial cases such as split sentences and spelled-out numbers.
- **Phonic clean-up.** Once the local copy of a call is saved, the app deletes the conversation from Phonic and checks that it is gone. It never deletes the only copy of a recording.
- **On-device transcription.** Real-interview recordings are transcribed with whisper.cpp and diarized with sherpa-onnx locally; the audio never leaves the machine.
- **Logs** carry ids, counts, states and timings only, never transcript, prompt or note text.
- **Secrets** stay in `.env` (git-ignored). The Phonic key is used server-side only; the browser gets a short-lived session token.

## Docs

- `docs/phonic-research.md`: Phonic API reference, built by reading the docs and probing the API
- `docs/alternatives.md`: voice platforms compared (latency, naturalness, cost per interview)
- `docs/research/`: practice science, PM interview bar and rubric design, voice-call UX, review-player UX, Phonic updates

Code comments cite internal design plans (`docs/plans/...`) and review-gate ids (G1, change 12, ...). Those planning docs are not part of this public copy.

## License

No license has been chosen yet.
