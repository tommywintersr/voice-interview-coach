# Research: review player UX (call replay, feedback that changes behaviour, stats and accessibility)

Written 2026-11-26 for the gate of `docs/plans/review-player.md`. I checked every source on **2026-11-26**. Where a page shows a publish or update date, I give it. Vendor pages describe what the vendor says the product does. I did not check them against the live products. Third-party reviews are marked as such. The section that matters most for the gate is **"Change before build"** in the Proposed TODOs at the end.

---

## 1. How call review and coaching players lay things out

### 1.1 Summary table

| Product | Player + transcript + insights layout | Timeline | Stats and benchmarks | Notes on the moment |
|---|---|---|---|---|
| **Gong** | Player in the centre, talk-time bar below it, transcript and AI outline with timestamps in the left panel, briefs (highlights, recap, next steps) at the top, comments and host stats in the right panel ([call page](https://help.gong.io/docs/intro-to-the-call-page)) | Colored bars per participant, plus a separate screen-share lane; click or drag to seek; ±15 s skip; speeds 0.75–2.5×; CC; speaker isolation ([listen and navigate](https://help.gong.io/docs/listen-to-and-navigate-a-call-recording)). Points of interest (questions, pricing, competitors) appear as timeline markers; search inside the Transcript tab highlights matching lines ([explore call content](https://help.gong.io/hc/articles/360049938431)) | Talk ratio, longest monologue ([call page](https://help.gong.io/docs/intro-to-the-call-page)); advice to keep monologues under 2:30 ([team stats](https://help.gong.io/docs/understand-your-team-s-call-stats)); in 2025 data the average seller talks 60% of the time, 57% on won deals, 62% on lost ones ([Gong Labs, published 2025-08-21, modified 2026-03-04](https://www.gong.io/resources/labs/talk-to-listen-conversion-ratio/)) | Timestamped comments in the right panel |
| **Chorus (ZoomInfo)** | Moments (pricing, competitors, commitments) flagged on the call timeline with the transcript beside it ([ZoomInfo CI](https://www.zoominfo.com/solutions/conversation-intelligence)) | Tracker markers | n/a | Timestamped comments email the rep; reviewers ask for better filters, such as unread comments ([G2 reviews](https://www.g2.com/products/chorus-ai/reviews), third-party) |
| **Avoma** | Speaker percentages and monologues sit directly below the transcript ([help](https://help.avoma.com/speaker-percentages-and-monologues)) | n/a | Filler words, talk speed and patience per speaker, coloured "green is ideal, yellow is ok, red is poor" (same page); recommends 40–60% talk time ([interaction help](https://help.avoma.com/conversation-insights-interaction)) | n/a |
| **Zoom Revenue Accelerator** | Recording overview shows how long and how fast you talked ([Zoom blog](https://www.zoom.com/en/blog/zoom-revenue-accelerator)) | n/a | Recommended ranges: filler words 0.6–3.0 a minute, talking speed 110–160 wpm, patience 0.5–1.5 s, longest spiel under 2:30; the talk-listen range depends on how many internal participants there are ([Zoom support KB0059299](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0059299)) | Playlists of clips, coaching tasks ([explainer](https://library.zoom.com/business-services/zoom-revenue-accelerator/zoom-revenue-accelerator-explainer)) |
| **Grain** | Interaction tab: talk/listen ratio, fillers a minute, longest monologue, wpm, patience; compares the last 90 days with the 90 before ([blog, updated 2026-09-25](https://grain.com/blog/how-to-leverage-grains-insights-page-to-improve-your-conversation-skills)) | n/a | No ranges stated | n/a |
| **Fireflies** | Per-meeting talk time %, wpm, longest monologue, monologue count, sentiment; topic tracker ([guide](https://guide.fireflies.ai/articles/2608597716-understand-fireflies-analytics-and-conversation-intelligence)) | n/a | n/a | n/a |
| **Otter** | Click a word and playback starts there; during playback the text follows along; colour-coded speaker timeline; keyword search that steps through each hit ([CRM.org](https://crm.org/news/otterai-from-voice-to-text), third-party) | Speaker lanes | n/a | AI outline that links to moments ([Fast Company](https://fastcompanyme.com/technology/transcription-app-otter-wants-to-make-meetings-more-useful/)) |
| **Fathom** | Transcript under the video; clicking transcript text seeks; highlights appear in the transcript ([Zapier](https://zapier.com/blog/fathom-features), third-party) | Highlight marks | n/a | Highlight clips, shared as links |
| **Hello Interview (AI Live Practice)** | Replay with whiteboard, transcript and audio in sync; **coaching points sit on the timeline where they happened, each quotes what you said and shows how to fix it**; the report gives a hire/no-hire verdict with confidence and per-competency ratings, with no numeric score ([hellointerview.com/live](https://www.hellointerview.com/live)) | Coaching-point markers | Competency ratings | Quote + fix per point |
| **Final Round AI** | The Interview Debrief covers "what worked, what needs work and what to do next", and it feeds the next session ([debrief](https://www.finalroundai.com/interview-debrief)) | n/a | n/a | n/a |
| **Big Interview** | Percentage scorecard for pace, eye contact, vocabulary, filler words, plus an action plan; pace target 115–180 wpm ([VideoAI](https://biginterview.com/video-ai)); one user complains it graded delivery and not answer content ([Final Round community](https://www.finalroundai.com/community/t/big-interview-graded-my-eye-contact-not-my-lp-answers/226), anecdote) | n/a | Scores | n/a |
| **Yoodli** | After each roleplay: fillers, pacing, talk-to-listen ratio, conciseness, with timestamped comments from coaches ([speech coaches](https://yoodli.ai/use-cases/speech-coaches)); "fewer than 3%" filler words counts as normal ([blog, 2023-08-30](https://yoodli.ai/blog/yoodli-skill-reduce-um-filler-words)); 115–180 wpm conversational ([blog](https://yoodli.ai/blog/yoodli-weekly-tip-slow-down)) | n/a | Ranges | Coach comments |

### 1.2 Patterns that hold across products
1. **One clock across player, transcript and insights.** Clicking the transcript or a marker seeks the player, and the transcript follows playback (Gong, Otter, Fathom, Hello Interview). The plan's §6 controller is the same idea.
2. **Speaker lanes under the scrubber** (Gong, Otter). Lanes are coloured per speaker, and the stats sit next to them or just below. The plan's two speaker lanes, note lane and Q-tick lane, are richer than Gong's and closest to Hello Interview's coaching points.
3. **A short brief comes before the detail.** Gong puts highlights, recap and next steps at the top. Final Round uses worked / needs work / next. Hello Interview gives a verdict and then takeaways. The plan's summary card has a one-sentence lede and "Read the full assessment ›", but **nothing that says "work on these two things"** (see 2.3).
4. **Ranges, not raw numbers.** Every sales tool that shows pace, fillers or monologues shows them against a recommended range or a traffic-light colour (Zoom, Avoma, Big Interview, Yoodli). The plan shows raw numbers only.
5. **In-call search** is standard (Gong, Otter, Fathom). The plan defers it to Cmd+F (feedback-ui §11). With the new filter tabs that is weaker, because browser find does not match rows hidden with `hidden` on a filtered tab (see TODO L2).
6. **Comments and clips** are the main sharing tools in team products (Gong, Chorus, Fathom). In a local, single-user practice app, sharing matters less. **Self-reflection** does matter (see 2.4).
7. **No numeric score in the interview tools that coach content.** Hello Interview uses a verdict plus competency ratings, and the Big Interview criticism is that its scores track delivery and not content. This supports the plan's Q3 answer (no score, outcome pill).

---

## 2. Feedback that changes behaviour

### 2.1 Where the feedback points attention matters more than how much there is
- Kluger and DeNisi's meta-analysis (607 effects) found feedback helps on average (d ≈ .41), but **over a third of feedback interventions made performance worse**. Effectiveness drops as attention moves "closer to the self and away from the task" ([abstract, Hebrew University](https://pluto.huji.ac.il/%7Emskluger/files/Download/Kluger%20&%20%20DeNisi%20abstract.doc), Psych. Bulletin 1996).
- Wisniewski, Zierer and Hattie (435 studies, d = 0.48) found the effect is "substantially influenced by the information content", while praise, rewards and punishment had low effects ([Frontiers in Psychology, Jan 2020](https://www.frontiersin.org/articles/10.3389/fpsyg.2019.03087/full)).
- Hattie and Timperley's model asks three questions: where am I going (feed up), how am I going (feed back), where to next (feed forward). Feed forward is the part most often missing ([summary, NSW Education](https://education.nsw.gov.au/teaching-and-learning/professional-learning/teacher-quality-and-accreditation/strong-start-great-teachers/refining-practice/feedback-to-students.html)).

**For the plan:** the notes are already task-level (verbatim quote, moment, better outline), which is the effective kind. "Redo this answer" on improvement cards is a feed-forward step. Make it the main next action rather than one button among many.

### 2.2 Few priorities, not everything at once
- Teaching-centre guidance recommends "no more than 2 or 3 areas of concern", because many comments overload working memory and readers can't tell which matter ([UAlbany](https://www.albany.edu/teaching-and-learning/teaching-resources/better-feedback-less-time); [UVA](https://teaching.virginia.edu/resources/a-guide-to-giving-writing-feedback-that-sticks)). This is a rule of thumb, not a measured threshold.
- Conversate (PACMHCI vol. 9, 2025; [arXiv 2410.05570](https://arxiv.org/html/2410.05570v2)) is a mock-interview study (n = 19) with AI highlights on the transcript and the audio bar, and click-to-seek. Highlights cut the effort of reviewing the whole recording. The authors advise highlighting a **balanced subset**, because flagging everything discourages people.

**For the plan:** on `…6517` the All tab shows 37 turns, about 22 inline cards and 19 markers, 6 of them red accuracy triangles, on a call whose outcome is "Would advance". Every note is useful as reference. As the first view it is a lot. The fix is a small "Start here" block, not hiding notes.

### 2.3 Strengths first?
- The evidence for the "feedback sandwich" is thin. One 2020 experiment found a partial benefit, and other studies found no effect on motivation ([Macquarie summary](https://teche.mq.edu.au/2023/10/teachers-beware-the-feedback-sandwich-might-be-off-the-menu/)).
- Finkelstein and Fishbach (JCR 2012): **novices respond more to positive feedback, experts to negative** ([PDF](https://blogs.cuit.columbia.edu/sf2559/files/2011/08/FF_JCR_Feedback.pdf)).

**For the plan:** keep "went well" first (tab order, card order). A candidate practising for a specific job is closer to the novice case. Keep praise specific (quotes), not about the person.

### 2.4 Reflection and pushback
In Conversate, people wrote self-reflections on highlighted ranges, argued with the feedback, and re-recorded right away. Re-recording right after feedback helped them remember the advice. The study also warns that the model tended to agree when users pushed back, and that endless revise loops frustrated people. These are later ideas (L3, L4); the plan's Redo seam already covers re-recording.

---

## 3. Data-viz patterns for these stats

- **Share of words (ring).** Donut charts read about as accurately as pies, and angle is the weakest cue ([Skau & Kosara, EuroVis 2016](https://www.tableau.com/research/publications/arcs-angles-or-areas-individual-data-encodings-pie-and-donut-charts)). A two-part ring for "you 80% / interviewer 20%" is fine. The plan's text label carries the number.
- **Ranges belong on a line, not a ring.** Few's bullet graph is a linear scale with a featured measure, an optional comparative mark, and 2–5 qualitative bands in shades of one hue, which also helps colour-blind readers. It was designed to replace radial gauges ([spec PDF](https://www.telerik.com/docs/default-source/blogs-docs/bullet_graph_design_spec-pdf); [Wikipedia](https://en.wikipedia.org/wiki/Bullet_graph)). If pace or answer length get a range, draw a thin bullet bar, not a second ring.
- **Which benchmarks are safe for an interview candidate:**
  - *Pace:* 110–160 wpm (Zoom), 115–180 wpm (Big Interview, Yoodli). Sources agree roughly, so a caption like "typical 110–180" is defensible.
  - *Longest answer:* Gong and Zoom both use 2:30, which equals the existing `LONG_SEC = 150`. Answer-length guidance runs from 1–2 min ([common guides](https://topresume.com/career-advice/learn-how-to-answer-interview-questions-with-the-star-method)) to 2–3 min ([LinkedIn Talent](https://business.linkedin.com/talent-solutions/resources/interviewing-talent/star-method)), so 2:30 is a reasonable upper guide.
  - *Talk share:* **no interview source.** Sales ranges (Avoma 40–60%; Gong's average of 60%) describe a seller who should listen. A candidate answering questions should talk most of the time. Applying them would mark a normal recruiter screen (80%) as bad. Show no "ideal" for talk share.
  - *Fillers:* Zoom's 0.6–3.0 a minute and Yoodli's "< 3%" are for sales reps and speakers. Our count is a lower bound from the transcript (`≥`). A range would imply precision we don't have, so keep the plain caption.
- **Trends.** A sparkline is a "word-sized" graphic that sits inline with the number ([Tufte](https://www.edwardtufte.com/notebook/sparkline-theory-and-practice-edward-tufte/)). It fits a stat tile once there are ≥ 3 sessions, which is the Progress rule (progress.md §1, "Score display"). Later.
- **Colour.** Avoma uses green/yellow/red. The plan's rule that colour is never the only signal (shapes, text) is stronger, so keep it.

---

## 4. Accessibility of timelines and players

| Requirement | Source | Plan status |
|---|---|---|
| Audio-only media needs a text alternative; a transcript that names speakers meets it | [WCAG 2.2 SC 1.2.1](https://www.w3.org/WAI/WCAG22/Understanding/audio-only-and-video-only-prerecorded.html) | Met (transcript with speaker labels) |
| Anything done by dragging must also work with one pointer action; clicking a point on the track counts; keyboard alone does not | [SC 2.5.7](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html) | Met (click on the lanes seeks, §10.2). Keep it. |
| Targets ≥ 24×24 px, or a 24 px circle around each target must not touch another target | [SC 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) | **Gap.** Markers are 8 px shapes, the 44 px hit area applies only under 720 px (§10.3), and stacks merge only when closer than **12 px** (§5.3). On desktop, stacks 12–23 px apart fail. |
| Keyboard focus must not be fully hidden by author content such as sticky bars; CSS `scroll-padding` is a sufficient technique (C43) | [SC 2.4.11](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html) | **Gap.** The 48 px sticky mini player sits at the top. `scroll-margin-top` is set only for programmatic jumps (§6.4), so tabbing through rows, cards or "Play answer" can land focus under the bar. The sticky "Jump to current" at the bottom has the same issue. |
| Seek slider: arrows step, Page Up/Down take big steps, Home/End; valuetext as "4 minutes, 3 seconds"; the **maximum is included only when focus lands**, "to avoid unnecessary screen reader verbosity" | [APG media seek slider](https://www.w3.org/WAI/ARIA/apg/patterns/slider/examples/slider-seek/) | Mostly met. The plan's valuetext repeats "of 13 minutes 33 seconds" on every update (§10.2). Drop it from updates. Updating only on turn change is good. |
| No single-key shortcuts | WCAG 2.1.4 (feedback-ui §5) | Met |

---

## 5. The plan compared with the research

**What the plan already does well:**
- One clock with click-to-seek everywhere.
- Coaching points on the timeline with verbatim quotes and a better version, the same pattern as Hello Interview.
- Shapes plus colour.
- No score.
- Honest empty states.
- A Redo seam for practising the answer again.
- Reduced-motion handling and live regions that stay quiet during playback.
- Speeds of 0.75–2× (Gong goes to 2.5×), which supports Q7.
- Custom controls with a real slider, which supports Q5.

**Where it differs from the research:**
1. No "work on these first" view. Everything is inline at once (2.2).
2. Stats have no reference context. Pace and longest answer have defensible guides; talk share does not (3).
3. Six red accuracy triangles on a passing call. Accuracy uses `--danger` for every kind, including "not in record" and "possible mishearing", which aren't errors. That pulls attention toward criticism of the person rather than the task (2.1).
4. Two WCAG 2.2 AA gaps (2.5.8, 2.4.11) and one verbosity issue (APG).
5. Browser find (Cmd+F, the stated stand-in for search) misses rows hidden by a filter tab.
6. Q1 (tick labels): timelines and outlines in Gong and Hello Interview run in time order. "Q1, Q2, Q4, Q3" on a scrubber can look like a bug. This is an input for the gate, not a finding: the plan's choice (plan id) keeps the labels consistent with the improvement pills, so if it stays, put the question name in the tooltip and accessible name, as §5.4 already does.

---

## Proposed TODOs

### Change before build (send to the gate)
| # | TODO | Evidence | Effort | Touches |
|---|---|---|---|---|
| C1 | Make marker and Q-tick hit areas ≥ 24 px at every width, or cluster at `minGapPx = 24` (not 12), so the WCAG spacing exception holds on desktop | SC 2.5.8 | S | review-player now, §5.3, §5.4, §10.3, check 15.1 item 5 |
| C2 | Add `scroll-padding-top: calc(var(--rp-mini-h) + 16px)` on the scrolling root while the review page is mounted (for example `html:has(.fb-root)`), plus `scroll-padding-bottom` for "Jump to current", so tab focus never sits under the sticky bars | SC 2.4.11, technique C43 | S | review-player now, §7.2, §7.3, `feedback.css` |
| C3 | Add a "Start here" block to the summary card under the lede: 1 went-well item and the top 2 improvements in model order. Each gets its TimeRef, and the first gets **Redo this answer**. Derived from existing `fb` fields only; no new data or prompt change. | Feed forward (Hattie & Timperley), 2–3 priorities (UAlbany, UVA), balanced subset (Conversate), brief before detail (Gong, Final Round) | S–M | review-player now, §4.5 (Sonnet S2); the Redo seam index rule from §1.3 applies |
| C4 | Stat captions with guides as plain text, not verdict colours: pace "typical 110–180 wpm", longest answer "guide: under 2:30" (the existing `LONG_SEC`). **No ideal for talk share and no range for um/uh.** | Zoom, Big Interview, Yoodli, Gong; no interview source for talk share | S | review-player now, §4.5 (S2 caption strings) |
| C5 | Seek slider `aria-valuetext` without the total on each update ("2 minutes 31 seconds, you speaking, long answer"); give the total once through `aria-describedby` or on focus | APG media seek slider | S | review-player now, §10.2 |
| C6 | Accuracy markers: fill the triangle with `--danger` only for "contradicts record"; use an outline in the accuracy token for "not in record" and "possible mishearing" (card labels unchanged). Needs `Marker` to carry the strongest kind. | Task-level vs self-level attention (Kluger & DeNisi); balanced highlights (Conversate) | S | review-player now (optional, gate decides), §5.1, §5.3, §9 |

### Later
| # | TODO | Evidence | Effort | Touches |
|---|---|---|---|---|
| L1 | Show a preview of the note when a marker gets hover or focus: type and first line, like Hello Interview's coaching points | Hello Interview, Gong points of interest | M | review-player later |
| L2 | Transcript search that steps through matches and switches to All. Until then, the filtered tabs say "Search with Cmd+F works on All" | Gong, Otter, Fathom; `hidden` rows are not found by browser find | M | review-player later; reverses the feedback-ui §11 deferral |
| L3 | "My note" on a moment: a local self-reflection saved with the session | Conversate reflection; Gong and Chorus comments | M–L | later; needs a storage decision |
| L4 | "I disagree" flag on a note card, with no sycophantic re-write | Conversate dialogic feedback and its sycophancy warning | M | later |
| L5 | Bullet-graph range bar in `components/stats` for pace and answer length | Few's bullet graph spec | M | later, shared with Progress |
| L6 | Sparkline in stat tiles ("your last sessions") once there are ≥ 3 sessions | Tufte; progress.md "from 3" rule | M | Progress / ui-shell Gate 26 |
| L7 | Download the recording (.m4a) and a plain transcript next to Download .md | Gong share menu (downloads of audio and transcript) | S | later, Summary "Session data" |
| L8 | Per-answer pace or filler marks on the timeline (needs word timings) | Yoodli pace timeline (third-party description) | L | later; needs data the transcript lacks |
