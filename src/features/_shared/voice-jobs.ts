// Röstinspelningens bakgrundsjobb (docs/PLAN-ROST.md, docs/AI.md, SPEC §8.3). Isomorf – samma kod i alla körlägen:
//   minnesläget och prototypen  jobbet körs direkt i kommandot (enqueueVoiceJob, ingen kö – deterministiskt: id via
//                               ctx.newId, tid via ctx.now)
//   supabase-läget              jobbet läggs i tabellen jobs och körs med after() direkt efter svaret, annars av cron
//                               (/api/jobs/run varje minut) – src/server/jobs/voice.ts. Ctx har då fältet jobs (JobKick).
//
// Jobben:
//   transcribe_recording    coachens inspelning/ljudfil: transcribe -> ljudet raderas -> extract -> förslag med belägg i
//                           ai_runs (och i avstämningsutkastet om det finns) – coachen godkänner i veckoavstämningen
//   transcribe_dictation    kommunens "Tala in": transcribe -> ljudet raderas -> texten i ai_runs.output (gallras efter 24 h)
//   transcribe_participant  deltagarens länk: transcribe -> ljudet raderas -> translate till svenska -> participant_voice_notes
//   draft_monthly           utkast till månadsbedömningen – BARA från godkända avstämningar, registrerad närvaro och (med
//                           samtycke) anteckningarna i deltagarkortet utan personnummer (beslut 4 2026-10-09) och den godkända
//                           kartläggningen (Karims beslut 2026-12-02 e). Nivåförslag 1–3 per område bara med ett citat som finns i
//                           underlaget (verifyLevelSuggestion, Karims beslut 2026-10-22) – aldrig ur kartläggningen. AI:s observation
//                           och nivåförslag skrivs in automatiskt där de fortfarande är AI:s (Karims beslut 2026-12-02 a, applyAiDraft)
//                           – märkta och loggade. Saknas raden skapas den förifylld (src/core/monthly-prefill.ts).
//   retention_audio         ljud som inte raderats efter 24 timmar raderas (CLAUDE.md punkt 7)
//   retention_transcripts   råtranskript raderas när avstämningen godkänts, senast efter 30 dagar; dikteringens text efter 24 h
//
// Regler (CLAUDE.md punkt 5–8): AI sätter aldrig samlad status, avslutsorsak eller resultat. Nivåförslag 1–3 med kontrollerat citat
// fylls i automatiskt i månadsbedömningen, märkta och loggade (Karims beslut 2026-12-02) – coachen går igenom, ändrar och godkänner.
// Aldrig AI för skyddade
// personuppgifter och aldrig coachens inspelning utan samtycke – kontrolleras när jobbet läggs OCH när det körs (samtycket
// kan ha återkallats). Ljudet raderas direkt efter lyckad transkribering. Ogiltiga AI-svar sparas som fel och visas aldrig.
// Varje körning i ai_runs (leverantör, modell, tid, token, kostnad), varje radering och körning i revisionsloggen (bara id).
// Felorsaker är fasta texter utan personuppgifter.
//
// Alla läsningar och skrivningar går via ctx.system: jobbet är ett systemsteg (bakgrundsjobb) som körs efter att
// hanteraren kontrollerat behörigheten (startAudioUpload/confirmOwnUpload i voice-upload.ts, eller coachens ärende).
import { z } from "zod";
import type { Ctx } from "@/api/server";
import { aiAllowed } from "@/core/cases";
import { aiLanguages, isOperational, progressionAreas, recordingEnabled, requireOperational, type ContractConfig } from "@/core/config";
import { aiAppliedCount, aiNeedsReviewCount, applyAiDraft, type AiAreaDraft, type AiApplied, type AiNeedsReview } from "@/core/monthly-prefill";
import { needsAssessment } from "@/core/report-schedule";
import { addDays, addMinutes, monthKey, type LocalDateTime, type MonthKey } from "@/core/time";
import type { AiRun, AiRunKind, AiRunStatus, AudioUpload, Case, CheckIn, CheckInAiDraft, Job, MonthlyAssessment, MonthlyPlan, ParticipantVoiceNote, Person } from "@/data/schema";
import { UniqueError } from "@/data/repo";
import {
  AI_OFF_TEXT,
  aiRunRow, approvedCheckIns, cleanDraftText, draftInputFor, draftIntake, requireMonthSource, draftNotes, internalNoteIds, EXTRACT_SCHEMAS, recordingBlock, requireAi, sumRuns, transcriptLines, TranscriptSchema, verifyLevelSuggestion,
  type AiRunMeta, type CheckInSuggestions, type DraftInput, type DraftOptions, type DraftTemplateKey, type DraftText, type RecordingBlock, type Transcript,
} from "./ai-port";
import { SIMULATED_PROVIDER } from "./ai-sim";
import { AUDIO_RETENTION_HOURS, requireAudio } from "./audio-port";
import { AI_FIELDS, type AiSource } from "./ai-types";
import { loadPrefill, planFieldsOf, prefillAssessmentId, prefilledAssessment, prefilledPlan, prefillPlanId } from "./monthly-prefill";

// ---------------------------------------------------------------- Jobbtyperna och deras innehåll
export const VOICE_JOB_KINDS = [
  "transcribe_recording", "transcribe_dictation", "transcribe_participant", "draft_monthly", "retention_audio", "retention_transcripts",
] as const;
export type VoiceJobKind = (typeof VOICE_JOB_KINDS)[number];
export const isVoiceJobKind = (k: string): k is VoiceJobKind => (VOICE_JOB_KINDS as readonly string[]).includes(k);

const Id = z.string().min(1).max(200);
const LocalDateTimeSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
/** Jobbens payload (jobs.payload). Bara id:n och fasta värden – aldrig personuppgifter. */
export const VOICE_JOB_PAYLOADS = {
  transcribe_recording: z.strictObject({ aiRunId: Id, uploadId: Id, source: z.enum(["recording", "upload"]), checkInId: Id.nullable() }),
  transcribe_dictation: z.strictObject({ aiRunId: Id, uploadId: Id, contractId: Id }),
  transcribe_participant: z.strictObject({
    aiRunId: Id, uploadId: Id, linkId: Id, language: z.string().regex(/^[a-z]{2}$/), consentTextVersion: z.string().min(1).max(200), consentGivenAt: LocalDateTimeSchema,
  }),
  draft_monthly: z.strictObject({ aiRunId: Id, caseId: Id, month: z.string().regex(/^\d{4}-\d{2}$/) }),
  retention_audio: z.strictObject({}),
  retention_transcripts: z.strictObject({}),
} as const;
export type VoiceJobPayloads = { [K in VoiceJobKind]: z.infer<(typeof VOICE_JOB_PAYLOADS)[K]> };

/** AI-körningens typ (ai_runs.kind) per jobb. */
const RUN_KIND: Partial<Record<VoiceJobKind, AiRunKind>> = {
  transcribe_recording: "transcribe_extract",
  transcribe_dictation: "transcribe_dictation",
  transcribe_participant: "transcribe_participant",
  draft_monthly: "monthly_draft",
};

// ---------------------------------------------------------------- Fel (fasta texter, inga personuppgifter)
export const VOICE_JOB_ERRORS = [
  "not_found", "audio_missing", "blocked_disabled", "blocked_protected", "blocked_no_consent", "language", "invalid_response", "provider_blocked",
  "provider_unavailable", "provider_config", "audio_too_large", "audio_unsupported", "audio_expired", "unexpected", "ai_off", "not_needed",
] as const;
export type VoiceJobErrorCode = (typeof VOICE_JOB_ERRORS)[number];
/** Texten till användaren (och jobs.last_error). */
export const VOICE_JOB_ERROR_TEXT: Record<VoiceJobErrorCode, string> = {
  not_found: "Underlaget för AI-körningen finns inte längre.",
  audio_missing: "Ljudfilen saknas. Spela in eller ladda upp igen.",
  blocked_disabled: "Inspelning är inte påslagen i avtalet.",
  blocked_protected: "Inspelning och AI används aldrig för personer med skyddade personuppgifter.",
  blocked_no_consent: "Deltagaren har inte gett sitt samtycke till inspelning. Fyll i formuläret själv.",
  language: "Språket finns inte bland avtalets språk.",
  invalid_response: "AI-svaret kunde inte användas. Fyll i formuläret själv eller försök igen.",
  provider_blocked: "AI-tjänsten stoppade svaret. Fyll i formuläret själv.",
  provider_unavailable: "AI-tjänsten svarar inte just nu. Försök igen om en stund.",
  provider_config: "AI-tjänsten är inte rätt inställd. Kontakta administratören.",
  audio_too_large: "Inspelningen är för lång för att transkriberas. Dela upp den eller fyll i formuläret själv.",
  audio_unsupported: "Ljudformatet kunde inte läsas. Använd m4a, mp3, wav eller webm.",
  audio_expired: "Ljudet raderades efter 24 timmar utan att ha transkriberats.",
  unexpected: "Något gick fel i AI-körningen. Fyll i formuläret själv eller försök igen.",
  // AI av (produktion utan leverantör, beslut 2026-10-08).
  ai_off: AI_OFF_TEXT,
  // Månadsutkastet för en månad som inte behöver någon månadsbedömning (needsAssessment) – t.ex. efter ett ändrat startdatum.
  not_needed: "Månaden har för få inskrivna dagar för en månadsbedömning och får ingen månadsrapport. Inget AI-utkast har gjorts.",
};
const BLOCK_CODE: Record<RecordingBlock, VoiceJobErrorCode> = { ai_off: "ai_off", disabled: "blocked_disabled", protected: "blocked_protected", no_consent: "blocked_no_consent" };

/** Längsta tekniska felorsak som följer med i jobs.last_error och ai_runs.output.detail. */
export const VOICE_JOB_DETAIL_MAX = 300;

/** Fel i ett röstjobb. retryable = värt att försöka igen senare (servern lägger tillbaka jobbet i kön). */
export class VoiceJobError extends Error {
  readonly code: VoiceJobErrorCode;
  readonly retryable: boolean;
  /** Mätvärden för AI-anrop som hann göras (token förbrukade även när svaret var ogiltigt). */
  readonly runs: AiRunMeta[];
  /**
   * Teknisk felorsak utan personuppgifter från AI-adaptern (AiProviderError.detail), t.ex. "Vertex AI gav HTTP 400:
   * INVALID_ARGUMENT: …". Visas aldrig för användaren – sparas i jobs.last_error och ai_runs.output.detail för felsökning.
   */
  readonly detail: string | null;
  constructor(code: VoiceJobErrorCode, opts: { retryable?: boolean; runs?: AiRunMeta[]; detail?: string | null } = {}) {
    super(VOICE_JOB_ERROR_TEXT[code]);
    this.name = "VoiceJobError";
    this.code = code;
    this.retryable = opts.retryable ?? false;
    this.runs = opts.runs ?? [];
    this.detail = opts.detail ? opts.detail.slice(0, VOICE_JOB_DETAIL_MAX) : null;
  }
}

/** Texten till jobs.last_error: den fasta texten, följd av den tekniska felorsaken inom parentes när den finns. */
export const voiceJobErrorText = (err: VoiceJobError): string => (err.detail ? `${err.message} (${err.detail})` : err.message);

/** Leverantörens fel (src/server/ai/errors.ts: code, retryable, run) -> VoiceJobError. Känner inte till serverns klasser. */
export function toVoiceJobError(e: unknown, spent: AiRunMeta[] = []): VoiceJobError {
  if (e instanceof VoiceJobError) return spent.length ? new VoiceJobError(e.code, { retryable: e.retryable, runs: [...spent, ...e.runs], detail: e.detail }) : e;
  const x = (e && typeof e === "object" ? e : {}) as { code?: unknown; retryable?: unknown; run?: unknown; detail?: unknown };
  const run = x.run && typeof x.run === "object" ? [x.run as AiRunMeta] : [];
  const runs = [...spent, ...run];
  const map: Record<string, VoiceJobErrorCode> = {
    invalid_response: "invalid_response", blocked: "provider_blocked", unavailable: "provider_unavailable", config: "provider_config",
    too_large: "audio_too_large", unsupported: "audio_unsupported",
  };
  const code = typeof x.code === "string" && map[x.code] ? map[x.code] : x.retryable === true ? "provider_unavailable" : "unexpected";
  // Bara adapterns fasta detalj (AiProviderError.detail) följer med – aldrig ett okänt fels meddelande.
  const detail = typeof x.code === "string" && map[x.code] && typeof x.detail === "string" ? x.detail : null;
  return new VoiceJobError(code, { retryable: x.retryable === true, runs, detail });
}

/** Felkoden ur jobs.last_error (texten, eventuellt följd av " (teknisk felorsak)") – för onGiveUp på servern. */
export const voiceErrorCodeFromText = (text: string): VoiceJobErrorCode =>
  (Object.entries(VOICE_JOB_ERROR_TEXT).find(([, t]) => t === text || text.startsWith(`${t} (`))?.[0] as VoiceJobErrorCode | undefined) ?? "unexpected";

/** Felet för en misslyckad AI-körning (ai_runs.output.error), eller null. */
export function aiRunError(run: Pick<AiRun, "status" | "output"> | null | undefined): { code: VoiceJobErrorCode; text: string } | null {
  if (!run || run.status !== "failed") return null;
  const c = (run.output as { error?: unknown } | null)?.error;
  const code = typeof c === "string" && (VOICE_JOB_ERRORS as readonly string[]).includes(c) ? (c as VoiceJobErrorCode) : "unexpected";
  return { code, text: VOICE_JOB_ERROR_TEXT[code] };
}

// ---------------------------------------------------------------- Kön
/** Serverns kö (supabase-läget): kör jobben snart (after()). Finns inte i minnesläget – där körs jobbet direkt. Fältet ctx.jobs. */
export type { JobKick } from "@/api/server";
/** Ctx med serverns kö – samma som Ctx (fältet jobs finns i Ctx sedan 2026-10-01). Kvar som namn för befintlig kod. */
export type CtxWithJobs = Ctx;

/** Det som sparas i ai_runs.output för en avstämning (samma form som coach/handlers.ts läser vid checkinSave). */
export type CheckInAiOutput = { source: AiSource; suggestions: CheckInSuggestions; transcript: ReturnType<typeof transcriptLines> };
/** Deltagarens och dikteringens resultat. */
export type DictationOutput = { text: string | null; clearedAt?: LocalDateTime };
export type ParticipantOutput = { noteId: string };
export type MonthlyDraftOutput = { month: MonthKey; areas: Record<string, DraftText>; summary: DraftText; plan: DraftText; assessmentId: string | null };

export type VoiceJobRequest =
  | { kind: "transcribe_recording"; uploadId: string; source: "recording" | "upload"; checkInId?: string | null }
  | { kind: "transcribe_dictation"; uploadId: string; contractId: string }
  | { kind: "transcribe_participant"; uploadId: string; linkId: string; language: string; consentTextVersion: string; consentGivenAt: LocalDateTime }
  | { kind: "draft_monthly"; caseId: string; month: MonthKey };

export type EnqueueResult = {
  jobId: string;
  /** AI-körningen – frågan om läget läser den (status running -> succeeded/failed, output). */
  aiRunId: string;
  /** running = ligger i kön (servern). succeeded/failed = kördes direkt (minnesläget). */
  status: AiRunStatus;
  /** Felet om körningen misslyckades direkt. */
  error: { code: VoiceJobErrorCode; text: string } | null;
};

const zeroRun = (ctx: Ctx): AiRunMeta => {
  const ai = requireAi(ctx);
  return { provider: ai.provider, model: ai.model, latencyMs: 0, tokensIn: null, tokensOut: null, audioSeconds: null, costOre: 0 };
};

/**
 * Lägg ett röstjobb: AI-körningen (ai_runs, status running) och jobbet (jobs). Hanteraren har kontrollerat behörigheten
 * (ärendet via ctx.repo, confirmOwnUpload). Minnesläget: jobbet körs direkt och resultatet finns när kommandot svarar.
 * Supabase-läget: jobbet körs direkt efter svaret (after()) – frågan om läget läser ai_runs tills status ändras.
 */
export async function enqueueVoiceJob(
  ctx: CtxWithJobs,
  req: VoiceJobRequest,
  /**
   * ids: fasta id:n för körningen och jobbet (det automatiska månadsutkastet – två samtidiga körningar av rapportjobbet lägger
   * aldrig två: den andra får UniqueError). runAfter: när jobbet får köras (sprider de automatiska utkasten i kön).
   */
  opts: { ids?: { aiRunId: string; jobId: string }; runAfter?: LocalDateTime } = {},
): Promise<EnqueueResult> {
  const now = ctx.now();
  const { kind } = req;
  // ctx.system: systemsteg – körningen och jobbet skrivs av systemet efter hanterarens behörighetskontroll.
  let caseId: string | null;
  let inputRef: string | null;
  if (req.kind === "draft_monthly") {
    caseId = req.caseId;
    inputRef = req.month;
  } else {
    const u = await ctx.system.table("audio_uploads").get(req.uploadId);
    caseId = u?.caseId ?? null;
    inputRef = req.uploadId;
  }
  const aiRunId = opts.ids?.aiRunId ?? ctx.newId("ai");
  await ctx.system.table("ai_runs").insert(aiRunRow({ id: aiRunId, now, caseId, kind: RUN_KIND[kind] as AiRunKind, inputRef, status: "running", run: zeroRun(ctx) }));
  const payload = payloadOf(req, aiRunId);
  const jobId = opts.ids?.jobId ?? ctx.newId("job");
  const job: Job = {
    id: jobId, kind, payload, status: ctx.jobs ? "queued" : "running", attempts: ctx.jobs ? 0 : 1, runAfter: opts.runAfter && opts.runAfter > now ? opts.runAfter : now, lastError: null, createdAt: now,
    createdBy: ctx.actor.userId, finishedAt: null,
  };
  await ctx.system.table("jobs").insert(job);
  if (ctx.jobs) {
    ctx.jobs.schedule();
    return { jobId, aiRunId, status: "running", error: null };
  }
  // Minnesläget och prototypen: kör direkt (inga nya försök – felet visas och den manuella vägen gäller).
  try {
    await runVoiceJob(ctx, kind, payload);
    await ctx.system.table("jobs").update(jobId, { status: "done", finishedAt: ctx.now() });
  } catch (e) {
    const err = toVoiceJobError(e);
    await failVoiceJob(ctx, kind, payload, err);
    await ctx.system.table("jobs").update(jobId, { status: "failed", lastError: voiceJobErrorText(err), finishedAt: ctx.now() });
  }
  const run = await ctx.system.table("ai_runs").get(aiRunId);
  return { jobId, aiRunId, status: run?.status ?? "failed", error: aiRunError(run) };
}

function payloadOf(req: VoiceJobRequest, aiRunId: string): Record<string, unknown> {
  switch (req.kind) {
    case "transcribe_recording":
      return { aiRunId, uploadId: req.uploadId, source: req.source, checkInId: req.checkInId ?? null };
    case "transcribe_dictation":
      return { aiRunId, uploadId: req.uploadId, contractId: req.contractId };
    case "transcribe_participant":
      return { aiRunId, uploadId: req.uploadId, linkId: req.linkId, language: req.language, consentTextVersion: req.consentTextVersion, consentGivenAt: req.consentGivenAt };
    case "draft_monthly":
      return { aiRunId, caseId: req.caseId, month: req.month };
  }
}

/** Kontrollera jobbets payload. Ogiltig payload: inte värt att försöka igen. */
export function parseVoicePayload<K extends VoiceJobKind>(kind: K, payload: unknown): VoiceJobPayloads[K] {
  const p = VOICE_JOB_PAYLOADS[kind].safeParse(payload ?? {});
  if (!p.success) throw new VoiceJobError("not_found");
  return p.data as VoiceJobPayloads[K];
}

// ---------------------------------------------------------------- Körning
/** Kör ett röstjobb. Returnerar ett kort utfall ("succeeded", "already_done", "removed:3" …). Kastar VoiceJobError. */
export async function runVoiceJob(ctx: Ctx, kind: VoiceJobKind, payload: unknown): Promise<string> {
  switch (kind) {
    case "transcribe_recording":
      return transcribeRecording(ctx, parseVoicePayload(kind, payload));
    case "transcribe_dictation":
      return transcribeDictation(ctx, parseVoicePayload(kind, payload));
    case "transcribe_participant":
      return transcribeParticipant(ctx, parseVoicePayload(kind, payload));
    case "draft_monthly":
      return draftMonthly(ctx, parseVoicePayload(kind, payload));
    case "retention_audio":
      return retentionAudio(ctx);
    case "retention_transcripts":
      return retentionTranscripts(ctx);
  }
}

/**
 * Jobbet gav upp: körningen markeras som misslyckad (felkoden, aldrig AI-svaret), ett råtranskript som sparats för nya
 * försök töms, och ljudet markeras failed (gallras senast efter 24 timmar – eller raderas direkt om det inte fick användas).
 * Deltagarens länk (transcribe_participant) går att använda igen (usedAt = null), så att deltagaren kan försöka på nytt.
 */
export async function failVoiceJob(ctx: Ctx, kind: VoiceJobKind, payload: unknown, error: unknown): Promise<void> {
  const err = error instanceof VoiceJobError ? error : toVoiceJobError(error);
  const p = (payload ?? {}) as { aiRunId?: unknown; uploadId?: unknown };
  const runId = typeof p.aiRunId === "string" ? p.aiRunId : null;
  const run = runId ? await ctx.system.table("ai_runs").get(runId) : null;
  // Bara en körning som pågår markeras – ett andra anrop (t.ex. onGiveUp efter sista försöket) ändrar ingenting.
  if (run && run.status === "running") {
    // Felets mätvärden innehåller redan transkriberingen när felet kom efter den; annars de sparade från tidigare försök.
    const spent = err.runs.length ? err.runs : pendingOf(run).runs;
    const m = spent.length ? sumRuns(spent) : null;
    await ctx.system.table("ai_runs").update(run.id, {
      status: "failed",
      // Felkoden och adapterns tekniska felorsak (t.ex. Googles felmeddelande vid HTTP 400) – aldrig AI-svaret.
      output: { error: err.code, ...(err.detail ? { detail: err.detail } : {}) },
      evidence: null,
      ...(m ? { tokensIn: m.tokensIn, tokensOut: m.tokensOut, costOre: m.costOre, latencyMs: m.latencyMs, audioSeconds: m.audioSeconds ?? run.audioSeconds } : {}),
    });
    await ctx.audit({ action: "ai.run_failed", entity: "ai_run", entityId: run.id, contractId: await contractIdOf(ctx, run.caseId), details: { kind: run.kind, code: err.code } });
    // Deltagarens länk: rost.send förbrukade den när jobbet lades (supabase-läget). Transkriberingen gick inte – länken
    // öppnas igen så att deltagaren kan försöka på nytt (den gäller fortfarande bara till expiresAt). Bara en gång per körning.
    const linkId = kind === "transcribe_participant" && typeof (p as { linkId?: unknown }).linkId === "string" ? (p as { linkId: string }).linkId : null;
    const link = linkId ? await ctx.system.table("voice_links").get(linkId) : null;
    if (link?.usedAt) {
      await ctx.system.table("voice_links").update(link.id, { usedAt: null });
      await ctx.audit({ action: "voice.link_reopened", entity: "voice_link", entityId: link.id, contractId: await contractIdOf(ctx, link.caseId), details: { caseId: link.caseId, aiRunId: run.id, code: err.code } });
    }
  }
  const uploadId = typeof p.uploadId === "string" ? p.uploadId : null;
  if (uploadId && ctx.audio) {
    const u = await ctx.system.table("audio_uploads").get(uploadId);
    if (u && u.status !== "deleted") {
      if (err.code.startsWith("blocked_")) await deleteAudio(ctx, u, run?.id ?? null, "Inspelningen fick inte användas");
      else await ctx.audio.mark(u.id, "failed");
    }
  }
}

// ---------------------------------------------------------------- Hjälpare
type Pending = { transcript: Transcript | null; runs: AiRunMeta[] };
/** Råtranskript som sparats i körningen innan ljudet raderades (för nya försök utan ljud). */
function pendingOf(run: AiRun): Pending {
  const p = (run.output as { pending?: { transcript?: unknown; runs?: unknown } } | null)?.pending;
  const t = p?.transcript ? TranscriptSchema.safeParse(p.transcript) : null;
  return { transcript: t?.success ? t.data : null, runs: Array.isArray(p?.runs) ? (p.runs as AiRunMeta[]) : [] };
}

async function contractIdOf(ctx: Ctx, caseId: string | null): Promise<string | null> {
  if (!caseId) return null;
  return (await ctx.system.table("cases").get(caseId))?.contractId ?? null;
}

type CaseCtx = { c: Case; person: Person | null; config: ContractConfig | null };
async function caseCtx(ctx: Ctx, caseId: string | null): Promise<CaseCtx | null> {
  if (!caseId) return null;
  const c = await ctx.system.table("cases").get(caseId);
  if (!c) return null;
  const [person, contract] = await Promise.all([ctx.system.table("persons").get(c.personId), ctx.system.table("contracts").get(c.contractId)]);
  return { c, person, config: contract?.config ?? null };
}

/** Radera ljudet (ctx.audio.remove), notera det i körningen och revisionsloggen. */
async function deleteAudio(ctx: Ctx, u: AudioUpload, runId: string | null, reason: string): Promise<LocalDateTime | null> {
  const r = await requireAudio(ctx).remove(u.id);
  const deletedAt = r?.deletedAt ?? null;
  if (runId && deletedAt) await ctx.system.table("ai_runs").update(runId, { inputDeletedAt: deletedAt });
  await ctx.audit({ action: "audio.deleted", entity: "audio_upload", entityId: u.id, contractId: await contractIdOf(ctx, u.caseId), details: { reason, purpose: u.purpose, aiRunId: runId } });
  return deletedAt;
}

/**
 * Transkribera ljudet – eller använd råtranskriptet från ett tidigare försök. Efter lyckad transkribering sparas
 * transkriptet i körningen (för nya försök) och ljudet raderas direkt (CLAUDE.md punkt 7).
 */
async function transcribeOnce(ctx: Ctx, run: AiRun, u: AudioUpload, language: string): Promise<{ transcript: Transcript; runs: AiRunMeta[]; deletedAt: LocalDateTime | null }> {
  const pending = pendingOf(run);
  if (pending.transcript) return { transcript: pending.transcript, runs: pending.runs, deletedAt: run.inputDeletedAt };
  const audio = requireAudio(ctx);
  const data = await audio.read(u.id);
  if (!data) throw new VoiceJobError(u.status === "deleted" ? "audio_expired" : "audio_missing");
  let r: Awaited<ReturnType<ReturnType<typeof requireAi>["transcribe"]>>;
  try {
    r = await requireAi(ctx).transcribe(data, { language });
  } catch (e) {
    throw toVoiceJobError(e);
  }
  const t = TranscriptSchema.safeParse(r.value);
  if (!t.success) throw new VoiceJobError("invalid_response", { runs: [r.run] });
  await audio.mark(u.id, "transcribed");
  await ctx.system.table("ai_runs").update(run.id, { output: { pending: { transcript: t.data, runs: [r.run] } }, audioSeconds: r.run.audioSeconds ?? u.durationSec });
  const deletedAt = await deleteAudio(ctx, u, run.id, "Transkribering klar");
  return { transcript: t.data, runs: [r.run], deletedAt };
}

async function finishRun(ctx: Ctx, run: AiRun, runs: AiRunMeta[], patch: Partial<AiRun>): Promise<void> {
  const m = sumRuns(runs.length ? runs : [zeroRun(ctx)]);
  await ctx.system.table("ai_runs").update(run.id, {
    status: "succeeded", provider: m.provider, model: m.model, tokensIn: m.tokensIn, tokensOut: m.tokensOut, costOre: m.costOre, latencyMs: m.latencyMs,
    audioSeconds: m.audioSeconds ?? run.audioSeconds, ...patch,
  });
  await ctx.audit({ action: "ai.run", entity: "ai_run", entityId: run.id, contractId: await contractIdOf(ctx, run.caseId), details: { kind: run.kind, caseId: run.caseId } });
}

async function runFor(ctx: Ctx, aiRunId: string): Promise<AiRun> {
  const run = await ctx.system.table("ai_runs").get(aiRunId);
  if (!run) throw new VoiceJobError("not_found");
  return run;
}

// ---------------------------------------------------------------- Belägg
const NO_EVIDENCE_TEXT = "Framgår inte av samtalet. Fyll i själv.";
const NO_PHASE_TEXT = "Framgår inte av samtalet. Fasen ändras inte.";
const norm = (s: string) => s.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Förslagen efter kontroll: ett förslag utan värde är "Framgår inte". Ett citat som inte finns i transkriptet (efter
 * normalisering av skiljetecken och versaler) räknas som saknat belägg – påhittade belägg visas aldrig (SPEC §8.4:
 * påhittade uppgifter ska vara noll). Anteckningen är en sammanfattning och undantas från citatkontrollen.
 * Returnerar också fälten vars citat inte hittades (ai_runs.evidence).
 */
export function checkEvidence(s: CheckInSuggestions, t: Transcript): { suggestions: CheckInSuggestions; unverified: string[] } {
  const hay = ` ${norm([t.text, ...t.segments.map((x) => x.text)].join(" "))} `;
  const out = { ...s } as Record<(typeof AI_FIELDS)[number], CheckInSuggestions[(typeof AI_FIELDS)[number]]>;
  const unverified: string[] = [];
  for (const f of AI_FIELDS) {
    const x = s[f];
    const none = { value: null, quote: f === "phase" ? NO_PHASE_TEXT : NO_EVIDENCE_TEXT, t: null, noEvidence: true };
    if (x.noEvidence || x.value === null) {
      out[f] = none;
      continue;
    }
    if (f === "note") continue;
    const parts = x.quote.split(/\.{3}|…/).map(norm).filter((q) => q.length >= 3);
    if (!parts.length || parts.some((q) => !hay.includes(q))) {
      unverified.push(f);
      out[f] = none;
    }
  }
  return { suggestions: out as CheckInSuggestions, unverified };
}

// ---------------------------------------------------------------- transcribe_recording
async function transcribeRecording(ctx: Ctx, p: VoiceJobPayloads["transcribe_recording"]): Promise<string> {
  const run = await runFor(ctx, p.aiRunId);
  if (run.status === "succeeded") return "already_done";
  const u = await ctx.system.table("audio_uploads").get(p.uploadId);
  if (!u || u.purpose !== "checkin" || (run.caseId && u.caseId !== run.caseId)) throw new VoiceJobError("audio_missing");
  const cc = await caseCtx(ctx, u.caseId);
  if (!cc) throw new VoiceJobError("not_found");
  // Samtycket och skyddet kontrolleras igen när jobbet körs – samtycket kan ha återkallats sedan inspelningen.
  const block = recordingBlock({ cfg: cc.config, kind: "coach", person: cc.person, consent: cc.c.aiConsentStatus });
  if (block) throw new VoiceJobError(BLOCK_CODE[block]);
  const tr = await transcribeOnce(ctx, run, u, "sv");
  const spent = [...tr.runs];
  let ex: Awaited<ReturnType<ReturnType<typeof requireAi>["extract"]>>;
  try {
    ex = await requireAi(ctx).extract(tr.transcript, "check_in");
  } catch (e) {
    throw toVoiceJobError(e, spent);
  }
  spent.push(ex.run);
  const v = EXTRACT_SCHEMAS.check_in.safeParse(ex.value);
  if (!v.success) throw new VoiceJobError("invalid_response", { runs: spent });
  const { suggestions, unverified } = checkEvidence(v.data, tr.transcript);
  const output: CheckInAiOutput = { source: p.source, suggestions, transcript: transcriptLines(tr.transcript) };
  await finishRun(ctx, run, spent, { output, evidence: unverified.length ? { unverifiedQuotes: unverified } : null, inputDeletedAt: tr.deletedAt });
  if (p.checkInId) await fillCheckInDraft(ctx, p.checkInId, { ...run, inputDeletedAt: tr.deletedAt }, output);
  return "succeeded";
}

/** Förslagen i avstämningsutkastet – bara ett utkast i samma ärende som inte redan har andra AI-förslag. */
async function fillCheckInDraft(ctx: Ctx, checkInId: string, run: AiRun, out: CheckInAiOutput): Promise<void> {
  const ci: CheckIn | null = await ctx.system.table("check_ins").get(checkInId);
  if (!ci || ci.caseId !== run.caseId || ci.status === "approved" || (ci.aiRunId && ci.aiRunId !== run.id)) return;
  // Förslag utan belägg ("Framgår inte") har value null – samma form som checkinSave (coach/handlers.ts) sparar.
  const ai = { ...out.suggestions, transcript: out.transcript, audioDeletedAt: run.inputDeletedAt, rawTranscriptDeleteBy: addDays(run.createdAt, RAW_TRANSCRIPT_DAYS) } as unknown as CheckInAiDraft;
  await ctx.system.table("check_ins").update(ci.id, { ai, aiRunId: run.id, inputMethod: out.source === "upload" ? "ai_upload" : "ai_recording" });
}

// ---------------------------------------------------------------- transcribe_dictation
async function transcribeDictation(ctx: Ctx, p: VoiceJobPayloads["transcribe_dictation"]): Promise<string> {
  const run = await runFor(ctx, p.aiRunId);
  if (run.status === "succeeded") return "already_done";
  const u = await ctx.system.table("audio_uploads").get(p.uploadId);
  if (!u || u.purpose !== "dictation") throw new VoiceJobError("audio_missing");
  if (u.caseId) {
    const cc = await caseCtx(ctx, u.caseId);
    if (!cc) throw new VoiceJobError("not_found");
    const block = recordingBlock({ cfg: cc.config, kind: "customer", person: cc.person });
    if (block) throw new VoiceJobError(BLOCK_CODE[block]);
  } else {
    const config = (await ctx.system.table("contracts").get(p.contractId))?.config ?? null;
    if (!recordingEnabled(config, "customer")) throw new VoiceJobError("blocked_disabled");
  }
  const tr = await transcribeOnce(ctx, run, u, "sv");
  const output: DictationOutput = { text: tr.transcript.text };
  await finishRun(ctx, run, tr.runs, { output, inputDeletedAt: tr.deletedAt });
  return "succeeded";
}

// ---------------------------------------------------------------- transcribe_participant
async function transcribeParticipant(ctx: Ctx, p: VoiceJobPayloads["transcribe_participant"]): Promise<string> {
  const run = await runFor(ctx, p.aiRunId);
  if (run.status === "succeeded") return "already_done";
  const link = await ctx.system.table("voice_links").get(p.linkId);
  const u = await ctx.system.table("audio_uploads").get(p.uploadId);
  if (!link || !u || u.purpose !== "participant" || u.caseId !== link.caseId) throw new VoiceJobError("audio_missing");
  const cc = await caseCtx(ctx, link.caseId);
  if (!cc) throw new VoiceJobError("not_found");
  const block = recordingBlock({ cfg: cc.config, kind: "participant", person: cc.person });
  if (block) throw new VoiceJobError(BLOCK_CODE[block]);
  if (!aiLanguages(cc.config).includes(p.language)) throw new VoiceJobError("language");
  // Idempotent: finns röstmeddelandet redan för körningen är jobbet klart.
  const existing = await ctx.system.table("participant_voice_notes").first({ aiRunId: run.id });
  if (existing) {
    await finishRun(ctx, run, pendingOf(run).runs, { output: { noteId: existing.id } satisfies ParticipantOutput });
    return "already_done";
  }
  const tr = await transcribeOnce(ctx, run, u, p.language);
  const spent = [...tr.runs];
  const spoken = tr.transcript.language || p.language;
  let textSv = tr.transcript.text;
  let textOriginal: string | null = null;
  if (spoken !== "sv") {
    try {
      const t = await requireAi(ctx).translate(tr.transcript.text, spoken, "sv");
      spent.push(t.run);
      textSv = t.value.text;
    } catch (e) {
      throw toVoiceJobError(e, spent);
    }
    textOriginal = tr.transcript.text;
  }
  const note: ParticipantVoiceNote = {
    id: ctx.newId("pvn"), caseId: link.caseId, linkId: link.id, language: spoken, textSv, textOriginal, consentTextVersion: p.consentTextVersion,
    consentGivenAt: p.consentGivenAt, status: "new", createdAt: ctx.now(), reviewedBy: null, reviewedAt: null, aiRunId: run.id,
  };
  await ctx.system.table("participant_voice_notes").insert(note);
  // Texten finns bara i röstmeddelandet (underlag för coachen) – körningen sparar bara id:t.
  await finishRun(ctx, run, spent, { output: { noteId: note.id } satisfies ParticipantOutput, inputDeletedAt: tr.deletedAt });
  return "succeeded";
}

// ---------------------------------------------------------------- draft_monthly (bara godkända uppgifter och anteckningar)
/**
 * Underlaget för månadens utkast: godkända avstämningar, registrerad närvaro (tillfällen som redan varit) och – bara när
 * deltagaren har registrerat samtycke till AI (samma samtycke som inspelningen, aiAllowed) – månadens anteckningar i
 * deltagarkortet, med personnummer tvättade och utan författare (Karims beslut 4, 2026-10-09) – utom motiveringen till ett byte
 * av yrkesområde (Karims beslut 2026-10-22) – och den godkända kartläggningens textfält (Karims beslut 2026-12-02 e). Nivå,
 * grupper, taggar och gruppaktiviteter läses aldrig här och skickas aldrig till AI.
 */
export async function monthlyDraftInput(ctx: Ctx, caseId: string, month: MonthKey): Promise<DraftInput> {
  const now = ctx.now();
  const [cis, acts, att, c] = await Promise.all([
    ctx.system.table("check_ins").list({ caseId, status: "approved" }),
    ctx.system.table("activities").list({ caseId }),
    ctx.system.table("attendance").list({ caseId }),
    ctx.system.table("cases").get(caseId),
  ]);
  const monthActs = acts.filter((a) => monthKey(a.startsAt) === month && a.startsAt < now);
  const byActivity = new Map(att.map((x) => [x.activityId, x]));
  const attendance = monthActs.map((a) => byActivity.get(a.id)).filter((x): x is NonNullable<typeof x> => !!x).map((x) => ({ status: x.status }));
  const person = c ? await ctx.system.table("persons").get(c.personId) : null;
  // Motiveringen till ett byte av yrkesområde eller ett ändrat startdatum är en anteckning men aldrig underlag till AI (internalNoteIds).
  const allowed = aiAllowed(c, person);
  const notes = allowed
    ? draftNotes(await ctx.system.table("case_notes").list({ caseId }), month, { exclude: internalNoteIds(await ctx.system.table("case_area_changes").list({ caseId }), await ctx.system.table("case_start_changes").list({ caseId })) })
    : [];
  // Den godkända kartläggningen (Karims beslut 2026-12-02 e): bara textfälten, samma samtycke som anteckningarna.
  const intake = allowed ? draftIntake(latestApproved(await ctx.system.table("intake_assessments").list({ caseId, status: "approved" }))) : null;
  return { caseId, month, checkIns: approvedCheckIns(cis.filter((c) => monthKey(c.heldAt) === month)), attendance, notes, intake };
}

/** Den senast godkända kartläggningen (en per ärende i praktiken). */
function latestApproved<T extends { approvedAt: LocalDateTime | null; id: string }>(rows: readonly T[]): T | null {
  return [...rows].sort((a, b) => ((a.approvedAt ?? "") < (b.approvedAt ?? "") ? -1 : (a.approvedAt ?? "") > (b.approvedAt ?? "") ? 1 : a.id < b.id ? -1 : 1)).pop() ?? null;
}

/** Så många gånger skrivs AI-utkastet om när coachen sparade samtidigt (versionen ändrades) innan det bara finns i körningen. */
const DRAFT_WRITE_ATTEMPTS = 3;
/** Så många AI-anrop åt gången i ett månadsutkast. */
export const DRAFT_CONCURRENCY = 4;

/**
 * fn för varje värde, högst limit åt gången; resultaten i samma ordning som värdena. Efter första felet startas inga nya anrop,
 * och de som redan pågår får bli klara innan felet kastas vidare – så att inget AI-anrop skickas efter att jobbet gett upp, och
 * kostnaden för alla anrop som skickades kommer med i körningen (ai_runs).
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failure: { e: unknown } | null = null;
  const worker = async () => {
    while (!failure && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i]);
      } catch (e) {
        failure ??= { e };
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  if (failure) throw (failure as { e: unknown }).e;
  return out;
}

async function draftMonthly(ctx: Ctx, p: VoiceJobPayloads["draft_monthly"]): Promise<string> {
  const run = await runFor(ctx, p.aiRunId);
  if (run.status === "succeeded") return "already_done";
  const cc = await caseCtx(ctx, p.caseId);
  if (!cc) throw new VoiceJobError("not_found");
  // AI bara med samtycke och aldrig för skyddade personuppgifter (samma regel som coachens AI-förslag).
  if (!cc.person || cc.person.protectedIdentity) throw new VoiceJobError("blocked_protected");
  if (!aiAllowed(cc.c, cc.person)) throw new VoiceJobError("blocked_no_consent");
  if (!cc.config || !isOperational(cc.config)) throw new VoiceJobError("not_found");
  const cfg = requireOperational(cc.config);
  // En månad som inte behöver någon månadsbedömning (för få inskrivna dagar – t.ex. ett utkast som låg i kön när startdatumet
  // ändrades, Karims beslut 2026-10-29) får ingen ny rad: finns ingen bedömning görs inga AI-anrop. Inget fel i jobbet (det är
  // klart, inget nytt försök) – körningen får orsaken not_needed i klartext i stället för "Underlaget … finns inte längre".
  // coach.monthlyDraft lägger aldrig ett sådant jobb.
  const needed = needsAssessment(cc.c, p.month, cfg.reportSchedule?.monthly?.minEnrolledDays);
  if (!needed && !(await ctx.system.table("monthly_assessments").first({ caseId: cc.c.id, month: p.month }))) {
    await failVoiceJob(ctx, "draft_monthly", p, new VoiceJobError("not_needed"));
    return "not_needed";
  }
  const input = await monthlyDraftInput(ctx, cc.c.id, p.month);
  const ai = requireAi(ctx);
  // Alla anrop som skickades, också de som misslyckades (felets run) – kostnaden i körningen (ai_runs) även när jobbet ger upp.
  const spent: AiRunMeta[] = [];
  const runOf = (e: unknown): unknown => (e && typeof e === "object" ? (e as { run?: unknown }).run : undefined);
  const draft = async (key: DraftTemplateKey, opts?: DraftOptions): Promise<DraftText> => {
    try {
      // Planen får aldrig kartläggningens anpassningar (draftInputFor – granskningen av Karims beslut 2026-12-02 e och f).
      const r = await ai.draft(draftInputFor(input, key), key, opts);
      spent.push(r.run);
      // Rena hänvisningar till underlaget bort och en hänvisning som står kvar märkt (needsReview – Karims beslut 2026-12-02 d och
      // samordnarens beslut 2026-12-03) – oavsett leverantör, utan att någon mening skrivs om. Observationen per område bygger på
      // månaden – bara kartläggningen är ingen iakttagelse (requireMonthSource). Ett kontrollerat nivåförslag behåller sin text
      // (keepLevel – nivåns belägg försvinner aldrig tyst; ett okontrollerat förslag slängs nedan).
      return requireMonthSource(cleanDraftText(r.value, input, (s) => !!verifyLevelSuggestion(s, input)), key);
    } catch (e) {
      const run = runOf(e);
      if (run && typeof run === "object") spent.push(run as AiRunMeta);
      throw e;
    }
  };
  // Skalans texter ur avtalet till instruktionerna (nivåförslagen 1–3).
  const levelScale = { 1: cfg.progression.scale["1"], 2: cfg.progression.scale["2"], 3: cfg.progression.scale["3"] };
  const areas: Record<string, DraftText> = {};
  const verified: Record<string, ReturnType<typeof verifyLevelSuggestion>> = {};
  // Utkasten hämtas några i taget (DRAFT_CONCURRENCY) i stället för ett i taget: Botkyrkas tio områden plus sammanfattning och plan
  // är tolv anrop, och jobbet ska bli klart långt inom jobbkörningens tidsgräns (maxDuration 60 s, src/server/jobs/runner.ts).
  const keys = progressionAreas(cc.config).map((a) => a.key);
  // Ett anrop som misslyckas: inga nya startas, de pågående blir klara, och felet får alla anrops kostnad (felets egen run
  // räknas en gång – toVoiceJobError lägger till den).
  let texts: DraftText[];
  try {
    texts = await mapLimit([...keys.map((k) => `monthly_area:${k}` as DraftTemplateKey), "monthly_summary", "monthly_plan"] as DraftTemplateKey[], DRAFT_CONCURRENCY, (key) =>
      draft(key, key.startsWith("monthly_area:") ? { levelScale } : undefined));
  } catch (e) {
    throw toVoiceJobError(e, spent.filter((r) => r !== runOf(e)));
  }
  keys.forEach((k, i) => {
    const d = texts[i];
    // Kontrollen på servern, oavsett leverantör: förslaget gäller bara om citatet finns i underlaget – annars slängs det.
    const v = d.levelSuggestion && !d.noEvidence ? verifyLevelSuggestion(d.levelSuggestion, input) : null;
    verified[k] = v;
    areas[k] = { ...d, levelSuggestion: v ? { level: v.level as 1 | 2 | 3, quote: v.evidence.quote, sourceId: d.levelSuggestion?.sourceId ?? "" } : null };
  });
  const summary = texts[keys.length];
  const plan = texts[keys.length + 1];
  // Utkasten in i månadsbedömningen (om den inte redan är godkänd) – Karims beslut 2026-12-02 a: AI:s observation skrivs in där
  // observationen fortfarande är AI:s att skriva (den automatiska texten, tom eller förra AI-utkastets oförändrade text), med källorna
  // och märkningen "Ifyllt automatiskt från AI-utkastet – kontrollera", och det kontrollerade nivåförslaget (1–3 med citat) där nivån
  // fortfarande är automatisk eller ett tidigare ifyllt förslag. Coachens text och val, nästa steg och den samlade statusen rörs
  // aldrig. Sammanfattningen och planens aktiviteter fylls i bara där de fortfarande är förifyllda eller tomma (applyAiDraft). Saknas
  // raden skapas den förifylld (Karims beslut 2026-10-22), med fasta id:n – utom i en månad som inte behöver någon bedömning.
  // Villkorat (version och status): coachen kan spara eller godkänna medan AI arbetar. Missar villkoret läses raden om och utkastet
  // läggs in i den nya versionen bara där fälten fortfarande är AI:s – en godkänd bedömning ändras aldrig, och coachens sparade
  // ändringar skrivs aldrig över. Skapas raden samtidigt av jobbet eller coachen (samma fasta id) läses den om på samma sätt. Missar
  // villkoret varje gång skrivs ingenting in och det loggas (assessment.ai_apply_conflict).
  const table = ctx.system.table("monthly_assessments");
  const plans = ctx.system.table("monthly_plans");
  const drafts: Record<string, AiAreaDraft> = {};
  for (const [k, d] of Object.entries(areas)) {
    drafts[k] = { observation: { text: d.text, sources: d.sources, noEvidence: d.noEvidence, ...(d.needsReview ? { needsReview: true } : {}) }, suggestion: verified[k] ?? null };
  }
  const aiSummaryDraft = summary.noEvidence ? null : summary.text;
  let assessmentId: string | null = null;
  let approved = false;
  let gone = false;
  let applied: AiApplied | null = null;
  let review: AiNeedsReview | null = null;
  let seenId = prefillAssessmentId(cc.c.id, p.month);
  for (let attempt = 0; attempt < DRAFT_WRITE_ATTEMPTS && !assessmentId && !approved; attempt++) {
    // Samtycket kan ha återkallats medan AI arbetade eller mellan två försök: då skrivs ingenting in (körningen misslyckas –
    // blocked_no_consent). Kontrollen görs i varje försök, precis före skrivningen (granskningen efter Karims beslut 2026-12-02).
    const fresh = await caseCtx(ctx, p.caseId);
    if (!fresh || !aiAllowed(fresh.c, fresh.person)) throw new VoiceJobError("blocked_no_consent", { runs: spent });
    const cur = await table.first({ caseId: cc.c.id, month: p.month });
    if (cur) seenId = cur.id;
    if (cur?.status === "approved") {
      approved = true;
      break;
    }
    // Raden togs bort medan AI arbetade (startdatumet ändrades och månaden blev utan rapport): skapas inte på nytt.
    if (!cur && !needed) {
      gone = true;
      break;
    }
    // Förifyllnaden utan AI: raden när den saknas, och det som står när AI:s ifyllda sammanfattning eller plan inte ersätts (fallback).
    const pre = await loadPrefill(ctx.system, cc.c, p.month, cfg, ctx.now());
    const ma: MonthlyAssessment = cur ?? prefilledAssessment(prefillAssessmentId(cc.c.id, p.month), cc.c.id, p.month, pre);
    const curPlan = (await plans.first({ caseId: cc.c.id, month: p.month })) ?? (!cur ? prefilledPlan(prefillPlanId(cc.c.id, p.month), cc.c.id, p.month, pre) : null);
    const next = applyAiDraft(ma, curPlan && curPlan.status !== "approved" ? planFieldsOf(curPlan) : null, {
      areas: drafts, summary: summary.noEvidence ? null : summary.text, plan: plan.noEvidence ? null : plan.text,
      summaryNeedsReview: summary.needsReview === true, planNeedsReview: plan.needsReview === true,
    }, { fallback: pre });
    // Ändras något i raden – också bara utkasten och förslagen som coachen ser – får den en ny version: ett öppet formulär får då
    // "ändrats i en annan flik" i stället för att skriva över utkastet, och ett godkännande med den äldre versionen (genomgången gjordes
    // före det nya AI-innehållet) nekas – en ny genomgång krävs.
    if (cur) {
      const draftChanged = (cur.aiSummaryDraft ?? null) !== aiSummaryDraft;
      const version = next.changed || draftChanged ? cur.version + 1 : cur.version;
      const done = await table.updateIf(cur.id, { version: cur.version, status: cur.status }, { areas: next.ma.areas, aiSummaryDraft, summary: next.ma.summary, prefill: next.ma.prefill, version });
      if (!done) continue;
    } else {
      try {
        await table.insert({ ...next.ma, aiSummaryDraft });
      } catch (e) {
        if (e instanceof UniqueError) continue;
        throw e;
      }
    }
    if (curPlan && next.plan && curPlan.status !== "approved") {
      const row: MonthlyPlan = { ...curPlan, ...next.plan };
      // Bara fälten som utkastet ändrade (planerade aktiviteter) – coachens samtidiga ändringar i andra fält ligger kvar.
      const patch = Object.fromEntries(Object.entries(next.plan).filter(([k, v]) => curPlan[k as keyof MonthlyPlan] !== v)) as Partial<MonthlyPlan>;
      if (await plans.get(curPlan.id)) {
        if (Object.keys(patch).length) await plans.update(curPlan.id, patch);
      } else {
        try {
          await plans.insert(row);
        } catch (e) {
          // Coachen hann spara planen (samma fasta id) – coachens plan gäller.
          if (!(e instanceof UniqueError)) throw e;
        }
      }
    }
    assessmentId = ma.id;
    applied = next.applied;
    review = next.review;
  }
  const output: MonthlyDraftOutput = { month: p.month, areas, summary, plan, assessmentId };
  await finishRun(ctx, run, spent, { output, evidence: { sourceIds: [...new Set([...Object.values(areas), summary, plan].flatMap((d) => d.sourceIds))] } });
  // Revisionsloggen (Karims beslut 2026-12-02 a): det som AI-utkastet skrev in – bara id:n, områdenas nycklar och antal, aldrig text.
  // Systemets steg (automatic) – samma stil som assessment.ai_accepted.
  if (assessmentId && applied && aiAppliedCount(applied)) {
    await ctx.audit({
      action: "assessment.ai_applied", entity: "monthly_assessment", entityId: assessmentId, contractId: cc.c.contractId,
      details: {
        caseId: cc.c.id, month: p.month, aiRunId: run.id, count: aiAppliedCount(applied), observations: applied.observations, levels: applied.levels,
        summary: applied.summary ? 1 : 0, plan: applied.plan ? 1 : 0, automatic: true,
      },
    });
  }
  // Utkast som inte fylldes i för att texten har en hänvisning till underlaget kvar (samordnarens beslut 2026-12-03): de står kvar som
  // förslag och märks "kontrollera" i månadsbedömningen. Bara id:n, områdenas nycklar och antal – aldrig text.
  if (assessmentId && review && aiNeedsReviewCount(review)) {
    await ctx.audit({
      action: "assessment.ai_needs_review", entity: "monthly_assessment", entityId: assessmentId, contractId: cc.c.contractId,
      details: {
        caseId: cc.c.id, month: p.month, aiRunId: run.id, count: aiNeedsReviewCount(review), areas: review.areas, summary: review.summary ? 1 : 0, plan: review.plan ? 1 : 0,
        automatic: true,
      },
    });
  }
  if (!assessmentId && !approved && !gone) {
    await ctx.audit({
      action: "assessment.ai_apply_conflict", entity: "monthly_assessment", entityId: seenId, contractId: cc.c.contractId,
      details: { caseId: cc.c.id, month: p.month, aiRunId: run.id, attempts: DRAFT_WRITE_ATTEMPTS, automatic: true },
    });
  }
  // Redan godkänd månadsbedömning (eller ändrad hela tiden medan utkastet skrevs): utkasten finns bara i körningen.
  return assessmentId ? "succeeded" : approved ? "succeeded_approved" : gone ? "succeeded_not_needed" : "succeeded_conflict";
}

// ---------------------------------------------------------------- Gallring
/** Gallringen körs varje timme; ljud raderas när det är 23–24 timmar gammalt, så att inget blir äldre än 24 timmar. */
export const RETENTION_INTERVAL_MINUTES = 60;
/** Råtranskript raderas senast efter så här många dagar (CLAUDE.md punkt 7). */
export const RAW_TRANSCRIPT_DAYS = 30;
/** Kommunens dikterade text (ai_runs.output) finns kvar så här länge – handläggaren har då skickat eller kastat den. */
export const DICTATION_TEXT_HOURS = 24;
/** Så långt bakåt gallringen letar efter körningar (äldre har redan gallrats vid tidigare körningar). */
const RETENTION_LOOKBACK_DAYS = 120;
/** Högst så många ljudfiler per körning (resten tas nästa timme). */
const AUDIO_BATCH = 200;

/** Ljud som inte raderats inom 24 timmar (misslyckad transkribering, avbruten uppladdning) raderas. */
export async function retentionAudio(ctx: Ctx): Promise<string> {
  const now = ctx.now();
  const cutoff = addMinutes(now, -(AUDIO_RETENTION_HOURS * 60 - RETENTION_INTERVAL_MINUTES));
  const rows = await ctx.system.table("audio_uploads").list({ status: { neq: "deleted" }, createdAt: { lte: cutoff } }, { orderBy: "createdAt", limit: AUDIO_BATCH });
  for (const u of rows) {
    const runs = await ctx.system.table("ai_runs").list({ inputRef: u.id });
    const deletedAt = (await deleteAudio(ctx, u, null, "Gallring: ljudet raderas senast efter 24 timmar")) ?? now;
    for (const r of runs) {
      if (r.status === "running") {
        // Transkriberingen blev aldrig klar – körningen avslutas som misslyckad.
        await ctx.system.table("ai_runs").update(r.id, { status: "failed", output: { error: "audio_expired" satisfies VoiceJobErrorCode }, inputDeletedAt: deletedAt });
      } else if (!r.inputDeletedAt) {
        await ctx.system.table("ai_runs").update(r.id, { inputDeletedAt: deletedAt });
      }
    }
  }
  return `removed:${rows.length}`;
}

const TRANSCRIPT_RUN_KINDS: AiRunKind[] = ["transcribe_extract", "extract_teams", "extract_notes"];

/**
 * Råtranskript raderas när avstämningen godkänts, senast efter 30 dagar – i avstämningen (ai.transcript) och i körningen
 * (ai_runs.output.transcript). Kommunens dikterade text raderas efter 24 timmar. Förslagen och beläggen (citaten) finns
 * kvar tills avstämningen godkänts; det godkända är det som sparas.
 */
export async function retentionTranscripts(ctx: Ctx): Promise<string> {
  const now = ctx.now();
  let checkIns = 0;
  let runs = 0;
  // 1. Avstämningarna: godkända, eller där sista dagen passerats.
  const withAi = await ctx.system.table("check_ins").list({ aiRunId: { isNull: false } });
  const approvedRuns = new Set(withAi.filter((c) => c.status === "approved").map((c) => c.aiRunId));
  for (const ci of withAi) {
    const ai = ci.ai;
    if (!ai || !ai.transcript?.length) continue;
    const due = ci.status === "approved" || (ai.rawTranscriptDeleteBy != null && ai.rawTranscriptDeleteBy <= now);
    if (!due) continue;
    await ctx.system.table("check_ins").update(ci.id, { ai: { ...ai, transcript: [], rawTranscriptDeletedAt: now } });
    await ctx.audit({ action: "transcript.deleted", entity: "check_in", entityId: ci.id, contractId: await contractIdOf(ctx, ci.caseId), details: { reason: ci.status === "approved" ? "Avstämningen godkänd" : "Gallring efter 30 dagar" } });
    checkIns++;
  }
  // 2. Körningarna: transkript äldre än 30 dagar, eller vars avstämning är godkänd. Råtranskript som sparats för nya försök.
  const from = addDays(now, -RETENTION_LOOKBACK_DAYS);
  const cands = await ctx.system.table("ai_runs").list({ createdAt: { gte: from } });
  for (const r of cands) {
    const out = (r.output ?? null) as Record<string, unknown> | null;
    if (!out) continue;
    const age30 = r.createdAt <= addDays(now, -RAW_TRANSCRIPT_DAYS);
    const age24h = r.createdAt <= addMinutes(now, -DICTATION_TEXT_HOURS * 60);
    let patch: Record<string, unknown> | null = null;
    if (TRANSCRIPT_RUN_KINDS.includes(r.kind) && Array.isArray(out.transcript) && out.transcript.length && (age30 || approvedRuns.has(r.id))) {
      patch = { ...out, transcript: [] };
    }
    if (out.pending && (r.status !== "running" || age24h)) patch = { ...(patch ?? out), pending: undefined };
    if (r.kind === "transcribe_dictation" && typeof out.text === "string" && age24h) patch = { text: null, clearedAt: now } satisfies DictationOutput;
    if (!patch) continue;
    const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    await ctx.system.table("ai_runs").update(r.id, { output: clean });
    runs++;
  }
  if (checkIns || runs) {
    await ctx.audit({ action: "retention.transcripts", entity: "ai_run", entityId: null, details: { checkIns, runs } });
  }
  return `cleared:${checkIns + runs}`;
}

// ---------------------------------------------------------------- Frågor för skärmarna
/** Läget för en AI-körning som skärmen väntar på (ingen text – den hämtas av respektive fråga med rätt behörighet). */
/**
 * Läget för en röstkörning. simulated = körningen gjordes av den simulerade AI-leverantören (testmiljön, prototypen och
 * minnesläget) – texten är påhittad och inte det som sades (synpunkt #8, beslut 2026-10-07). Produktionen kör aldrig den.
 */
export type VoiceRunState = { aiRunId: string; status: AiRunStatus; error: { code: VoiceJobErrorCode; text: string } | null; audioDeletedAt: LocalDateTime | null; simulated: boolean };
export const voiceRunState = (run: AiRun): VoiceRunState => ({
  aiRunId: run.id, status: run.status, error: aiRunError(run), audioDeletedAt: run.inputDeletedAt, simulated: run.provider === SIMULATED_PROVIDER,
});

/**
 * Kommunens dikterade text – bara för den som talade in (ljudfilens ägare). ctx.system: kommunen läser inte ai_runs
 * (policy.ts), men den egna dikteringen ska tillbaka i textfältet. Null om körningen inte finns eller inte är den egna.
 */
export async function ownDictation(ctx: Ctx, aiRunId: string): Promise<(VoiceRunState & { text: string | null }) | null> {
  const run = await ctx.system.table("ai_runs").get(aiRunId);
  if (!run || run.kind !== "transcribe_dictation" || !run.inputRef) return null;
  const u = await ctx.system.table("audio_uploads").get(run.inputRef);
  if (!u || u.ownerId !== ctx.actor.userId || ctx.actor.role === "deltagare") return null;
  const text = run.status === "succeeded" ? ((run.output as DictationOutput | null)?.text ?? null) : null;
  return { ...voiceRunState(run), text };
}
