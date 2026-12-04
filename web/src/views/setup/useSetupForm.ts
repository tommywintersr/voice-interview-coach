// All New-interview state and effects, moved verbatim from Setup.tsx (ui-shell-wizard.md §4.4). Only the
// source tab and the quick-start prefill (ui-overhaul.md §7.6 L, setup/prefill.ts) are new. The submitted
// SetupInput comes from summaries.buildInput (checked by check-setup.ts).
import { useEffect, useMemo, useState } from "react";
import type {
  AppConfigPublic, ChainCandidate, Difficulty, JdListItem, LengthMin, Pace, PayQuestion, PmLevel, PrepDocItem, ProfileSources,
  ResumeItem, RoundType, VoiceId,
} from "../../../../server/types.ts";
import { api } from "../../api.ts";
import { errMsg, go } from "../../util.ts";
import type { JobLink } from "./link.ts";
import { VOICES } from "./choices.ts";
import type { Prefill } from "./prefill.ts";
import { buildInput, PAY_DEFAULT, readStoredPace, storePace } from "./summaries.ts";
import type { SetupFormValues } from "./summaries.ts";

export type SourceTab = "listing" | "paste" | "company";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Quick start (§7.6 L): a prefill from an earlier session plus its saved listing, if it still loads. */
export interface QuickStart { prefill: Prefill; jd: JdListItem | null }

function initialTab(quick: QuickStart | null): SourceTab {
  if (quick) {
    const v = quick.prefill.values;
    return quick.jd ? "listing" : v.jdText.trim() ? "paste" : v.company.trim() || v.role.trim() ? "company" : "listing";
  }
  return "listing";
}

export function useSetupForm(config: AppConfigPublic | null, link: JobLink | null = null, quick: QuickStart | null = null) {
  // A quick start fills every field from the earlier session; its picks count as his (touched), so no default,
  // link round or resume preselect overrides them.
  const p = quick?.prefill.values ?? null;
  const prefilled = !!quick;
  const [q, setQ] = useState("");
  const [raw, setRaw] = useState(false);
  const [jds, setJds] = useState<JdListItem[] | null>(null);
  const [jdErr, setJdErr] = useState<string | null>(null);
  const [jd, setJd] = useState<JdListItem | null>(quick?.jd ?? null);
  const [jdText, setJdText] = useState(p?.jdText ?? "");
  const [company, setCompany] = useState(p?.company ?? "");
  const [role, setRole] = useState(p?.role ?? "");
  const [topic, setTopic] = useState(p?.topic ?? "");
  const [round, setRoundRaw] = useState<RoundType>(p?.round ?? "hiring_manager");
  const [roundTouched, setRoundTouched] = useState(prefilled);
  const setRound = (r: RoundType) => { setRoundRaw(r); setRoundTouched(true); };
  const [difficulty, setDifficulty] = useState<Difficulty>(p?.difficulty ?? "realistic");
  const [length, setLength] = useState<LengthMin>(p?.length ?? 20);
  const [level, setLevel] = useState<PmLevel | "">(p?.level ?? "");
  // Interviewer pace: the wizard default is his last choice (localStorage); changing it remembers the new one.
  // A quick start keeps the earlier session's pace without storing it.
  const [pace, setPaceRaw] = useState<Pace>(() => p?.pace ?? readStoredPace());
  const setPace = (v: Pace) => { setPaceRaw(v); storePace(v); };
  // Recruiter pay question and auto-delete (pay-rehearsal.md Gate 24): derived from the round until he touches them.
  const [payOnPick, setPayOn] = useState<boolean | null>(quick?.prefill.payOn ?? null);
  const [payVariant, setPayVariant] = useState<PayQuestion>(p?.payQuestion ?? PAY_DEFAULT);
  const [autoPick, setAutoDelete] = useState<boolean | null>(p ? !!p.autoDelete : null);
  const payOn = round === "recruiter" && (payOnPick ?? true);
  const payQuestion: PayQuestion | null = payOn ? payVariant : null;
  const autoDelete = autoPick ?? round === "recruiter";
  const [voice, setVoiceRaw] = useState<VoiceId>(p?.voice ?? "nolan");
  const [voiceTouched, setVoiceTouched] = useState(prefilled);
  const setVoice = (v: VoiceId) => { setVoiceRaw(v); setVoiceTouched(true); };
  const [candidates, setCandidates] = useState<ChainCandidate[]>([]);
  const [followId, setFollowId] = useState(p?.followId ?? "");
  const [shareHandoff, setShareHandoff] = useState(p?.shareHandoff ?? true);
  const [resumes, setResumes] = useState<ResumeItem[]>([]);
  const [resumeId, setResumeId] = useState(p?.resumeId ?? "");
  const [resumeTouched, setResumeTouched] = useState(prefilled);
  const [profile, setProfile] = useState<ProfileSources | null>(null);
  const [useLinkedin, setUseLinkedin] = useState(p?.useLinkedin ?? false);
  const [notes, setNotes] = useState(p?.notes ?? "");
  const [prepDocs, setPrepDocs] = useState<PrepDocItem[]>([]);
  const [prepId, setPrepId] = useState(p?.prepId ?? "");
  const [share, setShare] = useState(p?.share ?? true);
  const [check, setCheck] = useState(p?.check ?? true);
  const [useHistory, setUseHistory] = useState(p?.useHistory ?? true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // New in the wizard: which source tab is showing. Switching never clears a value.
  const [tab, setTab] = useState<SourceTab>(() => initialTab(quick));

  // ---- job link (`#/new?jd=<id>[&round=]`). Prefills only; every value stays editable. ----
  useEffect(() => {
    if (!link) return;
    let live = true;
    if (link.round) setRoundRaw(link.round);
    api.getJd(link.jd).then((r) => { if (live) setJd((cur) => cur ?? r.item); }).catch(() => { /* ignore */ });
    return () => { live = false; };
    // The link is fixed for this form instance (Setup keys the form by the query).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      api.listJds(q, raw).then((r) => { setJds(r); setJdErr(null); }).catch((e) => setJdErr(errMsg(e)));
    }, 200);
    return () => clearTimeout(t);
  }, [q, raw]);
  useEffect(() => { api.listPrepDocs().then(setPrepDocs).catch(() => setPrepDocs([])); }, []);
  useEffect(() => {
    api.listResumes().then(setResumes).catch(() => setResumes([]));
    api.profileSources().then(setProfile).catch(() => setProfile(null));
  }, []);

  // Earlier rounds for the same job; re-queried when the job changes.
  const jobCompany = jd?.company || company.trim();
  useEffect(() => {
    const t = setTimeout(() => {
      api.chainCandidates(jd?.id ?? "", jobCompany).then((r) => {
        setCandidates(r);
        setFollowId((cur) => (cur && !r.some((c) => c.id === cur) ? "" : cur));
      }).catch(() => setCandidates([]));
    }, 250);
    return () => clearTimeout(t);
  }, [jd?.id, jobCompany]);

  // Preselect the resume sent for this JD, only while the background summary is on.
  useEffect(() => {
    if (resumeTouched) return;
    if (!share) { setResumeId(""); return; }
    const hit = jd ? resumes.find((r) => r.available && r.jd_id === jd.id) : undefined;
    setResumeId(hit?.id ?? "");
  }, [jd?.id, resumes, share, resumeTouched]);

  // G11: an AI screen cannot chain in v1; the follow-up is ignored (and not offered) while it is the round.
  const followBlocked = round === "ai_screen";
  const effFollowId = followBlocked ? "" : followId;
  const followed = candidates.find((c) => c.id === effFollowId) ?? null;
  const suggestion = !followBlocked && !followId && candidates.length > 0 ? candidates[0] : null;
  const chooseFollow = (id: string) => {
    setFollowId(id);
    const c = candidates.find((x) => x.id === id);
    if (!c) return;
    if (!hasSource) {
      if (c.company) setCompany(c.company);
      if (c.role) setRole(c.role);
      if (c.jd_id) api.getJd(c.jd_id).then((r) => setJd(r.item)).catch(() => { /* company and role are enough */ });
    }
    if (!roundTouched && c.round === "recruiter") setRoundRaw("hiring_manager");
    if (!voiceTouched && voice === c.voice_id) {
      const i = VOICES.findIndex((v) => v.id === voice);
      setVoiceRaw(VOICES[(i + 1) % VOICES.length].id);
    }
  };

  const careerOk = config?.career_history_available ?? false;
  const companySlug = slug(jd?.company || company);
  const orderedDocs = useMemo(() => {
    if (!companySlug) return prepDocs;
    const hit = (d: PrepDocItem) => slug(d.id).includes(companySlug);
    return [...prepDocs.filter(hit), ...prepDocs.filter((d) => !hit(d))];
  }, [prepDocs, companySlug]);

  const hasSource = !!(jd || jdText.trim() || (company.trim() && role.trim()) || topic.trim());
  const canSubmit = hasSource || !!effFollowId;

  const linkedinAvailable = !!profile?.linkedin?.available;
  const values: SetupFormValues = {
    jd, jdText, company, role, topic, round, difficulty, length, voice, pace,
    followId: effFollowId, shareHandoff, resumeId, useLinkedin, linkedinAvailable, notes, prepId,
    share, check, careerOk, useHistory, level, payQuestion, autoDelete,
  };

  const submit = async () => {
    if (busy) return;
    if (!canSubmit) { setErr("Give a job listing, pasted JD, company + role, or a topic."); return; }
    const input = buildInput(values);
    setBusy(true); setErr(null);
    try {
      const { id } = await api.createSession(input);
      await api.startPlan(id);
      go(`/s/${id}`);
    } catch (e2) { setErr(errMsg(e2)); setBusy(false); }
  };

  return {
    config, values,
    // source
    q, setQ, raw, setRaw, jds, jdErr, jd, setJd, jdText, setJdText, company, setCompany, role, setRole,
    topic, setTopic, tab, setTab,
    // format and interviewer
    round, setRound, difficulty, setDifficulty, length, setLength, level, setLevel, voice, setVoice, pace, setPace,
    payOn, setPayOn, payVariant, setPayVariant, autoDelete, setAutoDelete,
    // context
    candidates, followId: effFollowId, followBlocked, followed, suggestion, chooseFollow, shareHandoff, setShareHandoff,
    resumes, resumeId, setResumeId, setResumeTouched, profile, useLinkedin, setUseLinkedin,
    notes, setNotes, orderedDocs, prepId, setPrepId, share, setShare, useHistory, setUseHistory,
    // review
    check, setCheck, careerOk,
    hasSource, canSubmit, busy, err, submit,
  };
}

export type SetupForm = ReturnType<typeof useSetupForm>;
