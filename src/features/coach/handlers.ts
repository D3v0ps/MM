// Hanterare för området coach (frågor och kommandon). Registreras via src/api/handlers.ts – importeras aldrig av skärmar.
import { fail, ok } from "@/api/contract";
import { AI_OFF_TEXT, aiOff, internalNoteIds } from "@/features/_shared/ai-port";
import type { Role } from "@/api/roles";
import { handleCommand, type Ctx } from "@/api/server";
import { aiAllowed } from "@/core/cases";
import { latestCheckIn } from "@/core/db-index";
import { plural } from "@/core/format";
import { LEVEL_REQUIRED_TEXT } from "@/core/groupings";
import { needsAssessment } from "@/core/report-schedule";
import { addDays, dayOf, isoWeek, monthKey, timeOf, type LocalDate, type LocalDateTime } from "@/core/time";
import { by, uniq } from "@/core/util";
import { UniqueError } from "@/data/repo";
import { TRACKS } from "@/data/seed/constants";
import type { Activity, AiRun, AiRunKind, AreaAssessment, Attendance, Case, CheckIn, CheckInAiDraft, Deviation, IntakeAssessment, MonthlyAssessment, TranscriptLine } from "@/data/schema";
import { simulateCheckInSuggestions, simulatedTranscript, type AiSource, type CheckInSuggestions } from "../_shared/ai-sim";
import { canEditCase, contractOf, customerDecisionTask, notifyReferrer, upsert } from "../_shared/context";
import { blankArea, newAssessment, newCheckIn, newIntake, newPlan } from "../_shared/rows";
import { closeHeldTask } from "./auto-approve";
import { assessmentNotNeededText, loadPrefill, prefillAssessmentId, prefilledPlan, prefillPlanId, refreshMonthlyPrefill, refreshPrefillAfterAttendance } from "../_shared/monthly-prefill";
import { approvalCounts, hasAiFilled, keptPrefill, levelSourceOf, missingAreas, nextLevelSource, observationSourcesFor, withAutoAreas } from "@/core/monthly-prefill";
import {
  aiRun, assessmentSave, attendanceSet, attendanceSetAll, checkinDiscard, checkinSave, deviationCallCustomer, deviationSave, eventAdd, intakeDiscard, intakeSave, NOT_REVIEWED_TEXT,
  resultVerify,
} from "./api";
import { publishWeeklyIfComplete, type WeeklyPublished } from "../_shared/weekly";
import { trainFromAttendance } from "../_shared/progress-goals";
import { checkAbsenceDeviations } from "../_shared/absence-deviation";
import { ensureBonusClaims } from "../bonus/ensure";
import { otherDeviationLockFor } from "../_shared/other-deviation";
import { DEVIATION_PNR_TEXT, deviationHasPnr, OTHER_DEVIATION_LOCK_TEXT, otherDeviationCreatedAt, otherDeviationId, otherDeviationMonth } from "@/core/deviations";
import { otherObstacleOf } from "@/core/labels";
import { looksLikePnr } from "@/core/validation";
// Frågorna för coachens skärmar (vy-modellerna).
import "./query-handlers";
// Röstinspelning: inspelad avstämning och AI-utkast till månadsbedömningen.
import "./voice-handlers";
// SMS att skicka på Min vecka (Karims beslut 2026-11-11).
import "./sms-handlers";

// ---- Delade kommandon (portade från prototypens 03-domain.js)

const NOT_FOUND = "Ärendet finns inte, eller så har du inte behörighet att se det.";
const NO_EDIT = "Du har inte behörighet att ändra i ärendet.";
const AI_BLOCKED = "AI används inte i det här ärendet: samtycke saknas eller deltagaren har skyddade personuppgifter. Dokumentera manuellt.";
/** Samordnare, avtalsansvarig och coach ändrar i ärendet (canEditCase – alla coacher i avtalets ärenden sedan 2026-10-09). */
const CASE_EDITORS: readonly Role[] = ["samordnare", "avtalsansvarig", "coach"];
/**
 * Registrerar närvaro: de som arbetar i ärendena (policyns CASE_WORKERS). Samordnare och avtalsansvarig sedan gruppaktiviteterna
 * (beslut 2026-10-09 – alla på Miljonbemanning arbetar i alla gruppaktiviteter och tar närvaro i aktivitetsvyn).
 */
const ATTENDANCE_ROLES: readonly Role[] = ["samordnare", "avtalsansvarig", "coach", "handledare"];
/** AI-körningar som ger förslag till en veckoavstämning. */
const CHECK_IN_AI_KINDS: readonly AiRunKind[] = ["transcribe_extract", "extract_teams", "extract_notes"];

/** Det som sparas i ai_runs.output för en avstämning. Råtranskriptet töms när avstämningen godkänts. */
type CheckInAiOutput = { source: AiSource; suggestions: CheckInSuggestions; transcript: TranscriptLine[] };

const AUTOSAVE_APPROVE = "Automatisk sparning kan inte godkänna. Godkänn med knappen.";
const CHECK_IN_GONE = "Utkastet är borttaget. Ladda om sidan – inget har sparats.";
const CONFLICT = "Utkastet har ändrats i en annan flik eller på en annan enhet. Ladda om sidan för att se den senaste versionen – inget har skrivits över.";
const CHECK_IN_APPROVED = "Mötesrapporten är redan godkänd och ändras inte. Gör ett nytt möte om något behöver rättas.";
const ASSESSMENT_APPROVED = "Bedömningen är redan godkänd och ändras inte. En godkänd bedömning ändras genom en rättad rapportversion.";
type AutosaveParams = { autosave?: boolean; editSession?: string };
/**
 * Versionskontrollen (0022, två flikar): expectedVersion är versionen skärmen senast såg eller sparade. Stämmer den inte
 * med radens har någon annan sparat sedan dess – "conflict", inget skrivs över. 0 = skärmen visade en sida utan rad (t.ex. den
 * förifyllda månadsbedömningen): finns raden nu har jobbet eller en annan flik skapat den – också "conflict". Utan
 * expectedVersion ingen kontroll.
 */
const versionMismatch = (existing: { version: number } | null, expected: number | undefined): boolean => !!existing && expected != null && existing.version !== expected;
/**
 * Loggraden för en sparning. Manuell sparning och godkännande loggas alltid (som förut). Automatisk utkastsparning
 * (autosave + editSession) loggas en gång per besök på sidan: har samma besök redan loggat en automatisk sparning av raden
 * loggas ingen ny – annars en rad med details.autosave och editSession (ett slumpat id utan personuppgift).
 * ctx.system: uppslaget i loggen är ett systemsteg – loggen (append-only) läses annars bara av chef och systemadministratör,
 * och den som sparar ska inte kunna se andras rader genom att spara. Indexet audit_log_entity_idx gör uppslaget billigt.
 */
async function auditSave(ctx: Ctx, e: { action: string; entity: string; entityId: string; contractId: string; details: Record<string, unknown> }, p: AutosaveParams): Promise<void> {
  if (!p.autosave) return ctx.audit(e);
  const editSession = p.editSession ?? null;
  if (editSession) {
    const earlier = await ctx.system.table("audit_log").list({ entity: e.entity, entityId: e.entityId, action: e.action, actorId: ctx.actor.userId });
    if (earlier.some((x) => x.details?.autosave === true && x.details?.editSession === editSession)) return;
  }
  await ctx.audit({ ...e, details: { ...e.details, autosave: true, editSession } });
}

/** Ta bort nycklar utan värde, så att en ändring bara rör de fält som skickades. */
function defined<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

// ---------------------------------------------------------------- attendance.set (+ coach.attendanceSet)
const ACTIVITY_NOT_FOUND = "Tillfället finns inte, eller så har du inte behörighet till det.";
const NOT_STARTED = "Ett tillfälle som inte har startat kan inte registreras ännu.";
type AttendanceReg = Pick<Attendance, "status" | "reason" | "registeredBy" | "registeredAt">;
/**
 * Närvaroraden för ett tillfälle: uppdaterar den som finns, annars skapas den. Samma rad från enskild registrering och
 * "Markera alla som närvarande", så att fakturaunderlaget och veckorapporten blir identiska oavsett väg. En människa
 * registrerar alltid manuellt: en automatiskt registrerad rad (jobbet auto_attendance, 0030) som ändras blir manuell.
 */
async function writeAttendance(ctx: Ctx, act: Activity, existing: Attendance | null, reg: AttendanceReg): Promise<string> {
  const table = ctx.repo.table("attendance");
  const row = { ...reg, source: "manual" as const };
  if (existing) {
    await table.update(existing.id, row);
    return existing.id;
  }
  const id = ctx.newId("at");
  try {
    await table.insert({ id, activityId: act.id, caseId: act.caseId, customerNotifiedAt: null, ...row });
    return id;
  } catch (e) {
    // Ett annat kommando hann skriva raden (dubbelklick, eller "Markera alla" samtidigt med en radknapp): den unika nyckeln
    // (0022, UNIQUE_KEYS i minnet) stoppar en andra rad – uppdatera den som finns i stället. Aldrig två rader per tillfälle.
    if (!(e instanceof UniqueError)) throw e;
    const again = await table.first({ activityId: act.id });
    if (!again) throw e;
    await table.update(again.id, row);
    return again.id;
  }
}

handleCommand(attendanceSet, { roles: ATTENDANCE_ROLES }, async (ctx, p) => {
  const act = await ctx.repo.table("activities").get(p.activityId);
  if (!act) return fail("not_found", ACTIVITY_NOT_FOUND);
  const c = await ctx.repo.table("cases").get(act.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  const now = ctx.now();
  // Samma vakt som "Markera alla som närvarande": ett tillfälle som inte har startat registreras inte (Karims beslut 2026-11-25 –
  // andelen ogiltig frånvaro räknas bara på tillfällen som har startat).
  if (act.startsAt >= now) return fail("not_started", NOT_STARTED);
  const existing = await ctx.repo.table("attendance").first({ activityId: act.id });
  const attendanceId = await writeAttendance(ctx, act, existing, { status: p.status, reason: p.reason || "", registeredBy: ctx.actor.userId, registeredAt: now });
  // wasAuto: en automatiskt registrerad rad som ändrades (blir manuell) – bara id:n och källan i loggen.
  await ctx.audit({
    action: "attendance.registered", entity: "attendance", entityId: attendanceId, contractId: c.contractId,
    details: { caseId: act.caseId, status: p.status, ...(existing?.source === "auto" ? { wasAuto: true } : {}), ...(act.groupActivityId ? { groupActivityId: act.groupActivityId } : {}) },
  });
  // Veckorapporten publiceras automatiskt när alla handläggarens deltagare är registrerade.
  const published = await publishWeeklyIfComplete(ctx, c.contractId, c.referrerId, isoWeek(act.startsAt).key);
  // Månadsbedömningens förifyllda sammanfattning (närvarosiffrorna) följer en rättad närvaro i en avslutad månad – bästa försök,
  // efter veckorapporten: närvaron är sparad och ett fel här ger aldrig coachen ett fel.
  await refreshPrefillAfterAttendance(ctx, [{ caseId: c.id, contractId: c.contractId, startsAt: act.startsAt }]);
  // Delmålen (Karims beslut 2026-11-11): närvaro på ett tillfälle som tränar delmål ger Tränar automatiskt – bästa försök, systemsteg.
  if (p.status === "present" || p.status === "late") await trainFromAttendance(ctx, [act.id]);
  // Ogiltig frånvaro över avtalets gräns i tillfällets månad ger en avvikelse (Karims beslut 2026-11-25) – bästa försök, systemsteg.
  await checkAbsenceDeviations(ctx, [{ caseId: act.caseId, startsAt: act.startsAt }]);
  return ok({ attendanceId, published });
});

// ---------------------------------------------------------------- coach.attendanceSetAll ("Markera alla som närvarande")
handleCommand(attendanceSetAll, { roles: ATTENDANCE_ROLES }, async (ctx, p) => {
  const ids = uniq(p.activityIds);
  // Alla tillfällen läses via ctx.repo (policyn/RLS: alla ärenden i avtalet sedan 2026-10-09, skyddade bara för namngiven coach).
  // Saknas något skrivs ingenting – listan i bekräftelsen ska stämma med det som registreras.
  const acts = (await ctx.repo.table("activities").list({ id: { in: ids } })).sort(by<Activity>("startsAt"));
  if (acts.length !== ids.length) return fail("not_found", "Något tillfälle finns inte längre eller får inte registreras av dig. Ladda om sidan.");
  const now = ctx.now();
  if (acts.some((a) => dayOf(a.startsAt) !== p.day)) return fail("wrong_day", "Alla tillfällen måste ligga på samma dag. Ladda om sidan.");
  if (acts.some((a) => a.startsAt >= now)) return fail("not_started", NOT_STARTED);
  const caseIds = uniq(acts.map((a) => a.caseId));
  const cases = await ctx.repo.table("cases").list({ id: { in: caseIds } });
  if (cases.length !== caseIds.length) return fail("not_found", NOT_FOUND);
  const caseById = new Map(cases.map((c) => [c.id, c]));
  const existing = await ctx.repo.table("attendance").list({ activityId: { in: ids } });
  const existingByAct = new Map(existing.map((a) => [a.activityId, a]));

  // Bara tillfällen utan registrering – en rad som redan finns (närvaro eller frånvaro) ändras aldrig.
  const marked: string[] = [];
  const skipped: string[] = [];
  const attendanceIdOf = new Map<string, string>();
  const reg: AttendanceReg = { status: "present", reason: "", registeredBy: ctx.actor.userId, registeredAt: now };
  for (const act of acts) {
    if (existingByAct.has(act.id)) {
      skipped.push(act.id);
      continue;
    }
    attendanceIdOf.set(act.id, await writeAttendance(ctx, act, null, reg));
    marked.push(act.id);
  }
  // En loggrad för dagen per avtal (vanligen ett): revisionsloggen läses per avtal (RLS) och kortets Historik läser
  // ärendets avtal – en rad med bara det första avtalet syntes inte i det andra avtalets ärenden. Antal och id:n, aldrig
  // namn. Kortets Historik hittar raden via details.caseIds.
  const contractOfAct = (a: Activity) => (caseById.get(a.caseId) as Case).contractId;
  for (const contractId of uniq(acts.map(contractOfAct)).sort()) {
    const mine = acts.filter((a) => contractOfAct(a) === contractId);
    const m = mine.filter((a) => marked.includes(a.id));
    await ctx.audit({
      action: "attendance.registered_all", entity: "attendance", entityId: null, contractId,
      details: {
        day: p.day, status: "present", count: m.length, activityIds: m.map((a) => a.id), attendanceIds: m.map((a) => attendanceIdOf.get(a.id) as string),
        caseIds: uniq(m.map((a) => a.caseId)), skippedActivityIds: mine.filter((a) => skipped.includes(a.id)).map((a) => a.id),
      },
    });
  }
  // Veckorapporterna: en kontroll per handläggare, avtal och vecka bland de markerade – i fast ordning.
  const published: WeeklyPublished[] = [];
  const keys = uniq(acts.filter((a) => marked.includes(a.id)).map((a) => {
    const c = caseById.get(a.caseId) as Case;
    return `${c.contractId}|${c.referrerId ?? ""}|${isoWeek(a.startsAt).key}`;
  })).sort();
  for (const k of keys) {
    const [contractId, referrerId, weekKey] = k.split("|");
    const pub = await publishWeeklyIfComplete(ctx, contractId, referrerId || null, weekKey);
    if (pub) published.push(pub);
  }
  // Månadsbedömningens förifyllda sammanfattning följer närvaron i en avslutad månad – bästa försök, efter veckorapporterna.
  await refreshPrefillAfterAttendance(ctx, acts.filter((a) => marked.includes(a.id)).map((a) => ({ caseId: a.caseId, contractId: contractOfAct(a), startsAt: a.startsAt })));
  // Delmålen: de markerade tillfällena som tränar delmål ger Tränar automatiskt (bästa försök, systemsteg).
  await trainFromAttendance(ctx, marked);
  // Fler registrerade tillfällen kan ge avtalets minsta antal – kontrollen av ogiltig frånvaro (bästa försök, systemsteg).
  await checkAbsenceDeviations(ctx, acts.filter((a) => marked.includes(a.id)).map((a) => ({ caseId: a.caseId, startsAt: a.startsAt })));
  return ok({ marked, skipped, published, registeredAt: now });
});

// ---------------------------------------------------------------- checkin.save
/**
 * Mötets tidpunkt när formuläret bara har dagen (coachmötet 2026-10-09 – ingen starttid att fylla i): samma som det sparade
 * utkastet om dagen är densamma (autosparningen flyttar aldrig tiden), annars det planerade mötets klockslag den dagen
 * (coachträffen i kalendern), annars klockslaget när rapporten sparas.
 */
async function heldAtFor(ctx: Ctx, caseId: string, day: LocalDate, existing: CheckIn | null): Promise<LocalDateTime> {
  if (existing && dayOf(existing.heldAt) === day) return existing.heldAt;
  const planned = await ctx.repo.table("activities").first({ caseId, kind: "möte", startsAt: { gte: `${day}T00:00`, lte: `${day}T23:59` } }, { orderBy: "startsAt" });
  if (planned) return planned.startsAt;
  return `${day}T${timeOf(ctx.now())}`;
}

handleCommand(checkinSave, { roles: ["coach"] }, async (ctx, p) => {
  if (p.autosave && p.approve) return fail("invalid", AUTOSAVE_APPROVE);
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const d = p.data;
  // Röd samlad status kräver en avvikelse med beskrivning och åtgärd.
  if (d.overallStatus === "red" && (!p.deviation || !p.deviation.description.trim() || !p.deviation.action.trim())) {
    return fail("deviation_required", "Röd status kräver en avvikelse med åtgärd, ansvarig och uppföljningsdatum.");
  }
  // Samma personnummerkontroll som coach.deviationSave på avvikelsens alla textfält – innan något sparas.
  if (d.overallStatus === "red" && p.deviation && deviationHasPnr(p.deviation)) return fail("pnr", DEVIATION_PNR_TEXT);
  const person = await ctx.repo.table("persons").get(c.personId);
  if (d.inputMethod && d.inputMethod !== "manual" && !aiAllowed(c, person)) return fail("ai_not_allowed", AI_BLOCKED);

  const table = ctx.repo.table("check_ins");
  const existing = p.checkInId ? await table.get(p.checkInId) : null;
  if (existing && existing.caseId !== c.id) return fail("not_found", "Mötet finns inte.");
  // Utkastet har tagits bort (Avbryt → Ta bort utkastet, i en annan flik eller före en omladdning): skapas aldrig på nytt.
  if (p.checkInId && !existing) return fail("gone", CHECK_IN_GONE);
  // En godkänd avstämning ändras inte (SPEC §7.5) – inte heller av en autosparning från en flik som inte vet att den godkänts.
  if (existing && existing.status === "approved") return fail("approved", CHECK_IN_APPROVED);
  if (versionMismatch(existing, p.expectedVersion)) return fail("conflict", CONFLICT);
  const now = ctx.now();

  // AI-utkastet hämtas från AI-körningen (inte från anroparen), så att förslagen och beläggen är det AI faktiskt gav.
  let ai: CheckInAiDraft | null = existing?.ai ?? null;
  let aiRunId: string | null = existing?.aiRunId ?? null;
  let run: AiRun | null = null;
  if (d.aiRunId && d.aiRunId !== aiRunId) {
    run = await ctx.repo.table("ai_runs").get(d.aiRunId);
    if (!run || run.caseId !== c.id) return fail("not_found", "AI-körningen finns inte.");
    const out = run.output as CheckInAiOutput | null;
    if (out?.suggestions) {
      // Förslag utan belägg ("Framgår inte") har t = null – samma form som prototypens utkast.
      ai = { ...out.suggestions, transcript: out.transcript, audioDeletedAt: run.inputDeletedAt, rawTranscriptDeleteBy: addDays(run.createdAt, 30) } as unknown as CheckInAiDraft;
    }
    aiRunId = run.id;
  } else if (aiRunId) {
    run = await ctx.repo.table("ai_runs").get(aiRunId);
  }

  const { aiRunId: _ignored, heldOn, ...fields } = d;
  void _ignored;
  const heldAt = fields.heldAt ?? (heldOn ? await heldAtFor(ctx, c.id, heldOn, existing) : undefined);
  const ci: CheckIn = {
    ...(existing ?? newCheckIn({ id: ctx.newId("ci"), caseId: c.id, heldAt: heldAt || now })), ...defined({ ...fields, heldAt }), ai, aiRunId, version: existing ? existing.version + 1 : 1,
  };
  // Annat hinder (Karims beslut 2026-12-02): trimmat, null när texten är tom eller Annat inte är valt (också när bara hindren skickades).
  ci.otherObstacle = otherObstacleOf(ci.obstacles, ci.otherObstacle);
  if (looksLikePnr(ci.otherObstacle)) return fail("obstacle_pnr", DEVIATION_PNR_TEXT);
  if (p.approve) {
    ci.status = "approved";
    ci.approvedBy = ctx.actor.userId;
    ci.approvedAt = now;
  }
  const rawDelete = !!(p.approve && ci.ai);
  if (rawDelete && ci.ai) ci.ai = { ...ci.ai, rawTranscriptDeletedAt: now, transcript: [] };
  // Ny rad, eller villkorad uppdatering på versionen: hann någon annan skriva raden emellan sparas ingenting (conflict).
  if (existing) {
    if (!(await table.updateIf(ci.id, { version: existing.version }, ci))) return fail("conflict", CONFLICT);
  } else await table.insert(ci);
  if (p.approve && ci.phase) await ctx.repo.table("cases").update(c.id, { phase: Number(ci.phase) });

  for (const x of p.aiDecisions ?? []) {
    await ctx.repo.table("ai_field_decisions").insert({
      id: ctx.newId("afd"), aiRunId: ci.aiRunId, field: x.field, suggested: x.suggested ?? null, final: x.final ?? null, decision: x.decision,
      changed: x.changed ?? x.decision === "edited", decidedBy: ctx.actor.userId, decidedAt: now,
    });
  }
  if (rawDelete) {
    // Råtranskriptet raderas när avstämningen godkänts (CLAUDE.md punkt 7) – även i AI-körningens utdata.
    const out = run?.output as CheckInAiOutput | null | undefined;
    if (run && out?.transcript?.length) await ctx.repo.table("ai_runs").update(run.id, { output: { ...out, transcript: [] } });
    await ctx.audit({ action: "transcript.deleted", entity: "check_in", entityId: ci.id, contractId: c.contractId, details: { reason: "Avstämningen godkänd" } });
  }
  let deviationId: string | null = null;
  if (d.overallStatus === "red" && p.deviation) {
    // Avvikelsen hör till avstämningen (checkInId): en senare sparning av samma avstämning (autosparning, Spara utkast,
    // Godkänn) uppdaterar samma avvikelse – aldrig en ny per sparning.
    const devs = ctx.repo.table("deviations");
    const prev = await devs.first({ checkInId: ci.id });
    const values = {
      description: p.deviation.description.trim(), assessment: (p.deviation.assessment ?? "").trim(), action: p.deviation.action.trim(),
      ownerId: p.deviation.ownerId ?? null, followUpOn: p.deviation.followUpOn ?? null, needsCustomerDecision: !!p.deviation.needsCustomerDecision,
    };
    let dv: Deviation;
    if (prev) {
      dv = await devs.update(prev.id, values);
      // Manuell sparning och godkännande loggas; en autosparning av samma avvikelse loggas inte (check_in.saved täcker besöket).
      if (!p.autosave) await ctx.audit({ action: "deviation.saved", entity: "deviation", entityId: dv.id, contractId: c.contractId, details: { caseId: c.id, status: dv.status, fromCheckIn: ci.id } });
    } else {
      // Typen sätts av servern (0045): Röd samlad status.
      dv = { id: ctx.newId("dev"), caseId: c.id, createdAt: now, ...values, followUpMeetingAt: null, status: "open", checkInId: ci.id, kind: "red_status" };
      await devs.insert(dv);
      await ctx.audit({ action: "deviation.created", entity: "deviation", entityId: dv.id, contractId: c.contractId, details: { caseId: c.id, fromCheckIn: ci.id } });
    }
    deviationId = dv.id;
    // Uppgiften till kommunens handläggare och mejlet: bara när coachen själv sparar eller godkänner – aldrig av en automatisk
    // sparning medan texten skrivs. customerDecisionTask skapar bara en uppgift per avvikelse.
    if (dv.needsCustomerDecision && !p.autosave) await customerDecisionTask(ctx, c, dv);
  } else if (ci.overallStatus !== "red") {
    // Inte röd längre (granskningen 2026-12-02): avvikelsen som utkastet skapade (en autosparning eller Spara utkast) tas bort när
    // kommunen inte har fått någon uppgift om den – den hör bara till utkastet. Har kommunen fått en uppgift ligger den kvar.
    // Samma sparning, också en autosparning (den skapade avvikelsen) – loggas alltid med id:n.
    const prev = await ctx.repo.table("deviations").first({ checkInId: ci.id });
    if (prev && !(await customerTaskOf(ctx, prev.id))) await removeDraftDeviation(ctx, c, prev.id, ci.id);
  }
  // Avvikelsen har gett kommunen en uppgift: utkastet kan inte tas bort (Avbryt visar bara Behåll utkastet).
  const deviationLocked = !!(await ctx.repo.table("deviations").first({ checkInId: ci.id }).then((dv) => dv && customerTaskOf(ctx, dv.id)));
  await auditSave(ctx, { action: p.approve ? "check_in.approved" : "check_in.saved", entity: "check_in", entityId: ci.id, contractId: c.contractId, details: { caseId: c.id, aiUsed: !!ci.ai } }, p);
  // Månadsbedömningens förifyllnad hålls aktuell (Karims beslut 2026-10-22): godkänns en mötesrapport i en månad som redan har
  // ett förifyllt utkast får de automatiskt märkta fälten (samlad status, sammanfattningen, mål 1) den nya mötesrapporten.
  if (p.approve) {
    const { cfg } = await contractOf(ctx, c.contractId);
    await refreshMonthlyPrefill(ctx, c, monthKey(ci.heldAt), cfg, { checkInId: ci.id });
    // Aktiviteter före progressionsersättning (Karims beslut 2026-12-02): de ikryssade aktiviteterna kan uppfylla en punkt i steg 1–2 –
    // ärendet prövas direkt, med samma regel som jobbet (som delmal.uppnatt). Bara ett internt förslag (status suggested) som en
    // människa granskar och skickar – inget går till kommunen. Bästa försök: mötesrapporten är redan godkänd, och jobbet prövar igen.
    if (ci.activitiesDone.length) {
      try {
        await ensureBonusClaims(ctx, { floor: null, caseIds: [c.id] });
      } catch (e) {
        console.error("mötesrapporten: förslaget om progression och resultat kunde inte prövas", (e as { code?: unknown; name?: unknown } | null)?.code ?? (e as { name?: unknown } | null)?.name ?? "error");
      }
    }
  }
  return ok({ checkInId: ci.id, deviationId, deviationLocked, rawTranscriptDeletedAt: ci.ai?.rawTranscriptDeletedAt ?? null, savedAt: now, version: ci.version });
});

/** Uppgiften till kommunen om avvikelsen (customerDecisionTask), om den finns – coachen läser uppgifter i ärenden hen arbetar i. */
const customerTaskOf = (ctx: Ctx, deviationId: string) => ctx.repo.table("tasks").first({ deviationId });
/**
 * Avvikelsen som bara hör till ett utkast tas bort (policyn deviations_delete i 0055: inte en godkänd röd mötesrapports och ingen
 * uppgift till kommunen). Revisionsloggen: bara id:n.
 */
async function removeDraftDeviation(ctx: Ctx, c: Case, deviationId: string, checkInId: string): Promise<void> {
  await ctx.repo.table("deviations").remove(deviationId);
  await ctx.audit({ action: "deviation.removed", entity: "deviation", entityId: deviationId, contractId: c.contractId, details: { caseId: c.id, fromCheckIn: checkInId } });
}

// ---------------------------------------------------------------- Avbryt → Ta bort utkastet (Karims beslut 2026-12-02)
const DRAFT_APPROVED = "Mötesrapporten är godkänd och tas inte bort.";
const DRAFT_DEVIATION = "Kommunen har fått en uppgift om avvikelsen. Utkastet tas inte bort.";
const DISCARD_CONFLICT = "Utkastet har ändrats i en annan flik eller på en annan enhet. Ladda om sidan för att se den senaste versionen – inget har tagits bort.";
const INTAKE_APPROVED = "Kartläggningen är godkänd och tas inte bort.";
handleCommand(checkinDiscard, { roles: ["coach"] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const table = ctx.repo.table("check_ins");
  const ci = await table.get(p.checkInId);
  if (!ci || ci.caseId !== c.id) return fail("not_found", "Mötet finns inte.");
  if (ci.status !== "draft") return fail("approved", DRAFT_APPROVED);
  // En kollega har sparat utkastet efter versionen som skärmen såg: hens ändringar tas aldrig bort (granskningen 2026-12-02).
  if (ci.version !== p.expectedVersion) return fail("conflict", DISCARD_CONFLICT);
  // Röd samlad status: avvikelsen hör till utkastet. Har kommunen fått en uppgift om den ligger utkastet kvar; annars tas avvikelsen
  // bort med utkastet (granskningen 2026-12-02).
  const dv = await ctx.repo.table("deviations").first({ checkInId: ci.id });
  if (dv && (await customerTaskOf(ctx, dv.id))) return fail("deviation", DRAFT_DEVIATION);
  // Villkorat på läget och versionen: ett godkännande eller en sparning samtidigt (en annan flik, en kollega) vinner – då tas
  // ingenting bort.
  if (!(await table.removeIf(ci.id, { status: "draft", version: p.expectedVersion }))) {
    const cur = await table.get(ci.id);
    return cur && cur.status !== "draft" ? fail("approved", DRAFT_APPROVED) : cur ? fail("conflict", DISCARD_CONFLICT) : fail("not_found", "Mötet finns inte.");
  }
  // Efter utkastet (ett godkännande samtidigt vinner ovan, och då ligger avvikelsen kvar med den godkända mötesrapporten).
  if (dv) await removeDraftDeviation(ctx, c, dv.id, ci.id);
  // Råtranskriptet behövs inte längre – raderas som vid godkännandet (CLAUDE.md punkt 7).
  if (ci.aiRunId) {
    const run = await ctx.repo.table("ai_runs").get(ci.aiRunId);
    const out = run?.output as CheckInAiOutput | null | undefined;
    if (run && out?.transcript?.length) {
      await ctx.repo.table("ai_runs").update(run.id, { output: { ...out, transcript: [] } });
      await ctx.audit({ action: "transcript.deleted", entity: "check_in", entityId: ci.id, contractId: c.contractId, details: { reason: "Utkastet togs bort" } });
    }
  }
  await ctx.audit({ action: "check_in.discarded", entity: "check_in", entityId: ci.id, contractId: c.contractId, details: { caseId: c.id, aiRunId: ci.aiRunId } });
  return ok({ removed: true as const });
});

handleCommand(intakeDiscard, { roles: ["coach"] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const table = ctx.repo.table("intake_assessments");
  const ia = await table.get(p.intakeId);
  if (!ia || ia.caseId !== c.id) return fail("not_found", "Kartläggningen finns inte.");
  if (ia.status !== "draft") return fail("approved", INTAKE_APPROVED);
  // Samma som mötesrapporten: bara versionen som skärmen såg – en kollegas nyare ändringar tas aldrig bort.
  if (ia.version !== p.expectedVersion) return fail("conflict", DISCARD_CONFLICT);
  if (!(await table.removeIf(ia.id, { status: "draft", version: p.expectedVersion }))) {
    const cur = await table.get(ia.id);
    return cur && cur.status !== "draft" ? fail("approved", INTAKE_APPROVED) : cur ? fail("conflict", DISCARD_CONFLICT) : fail("not_found", "Kartläggningen finns inte.");
  }
  await ctx.audit({ action: "intake.discarded", entity: "intake_assessment", entityId: ia.id, contractId: c.contractId, details: { caseId: c.id } });
  return ok({ removed: true as const });
});

// ---------------------------------------------------------------- deviation.save
handleCommand(deviationSave, { roles: CASE_EDITORS }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const table = ctx.repo.table("deviations");
  // Övrig avvikelse i månadsbedömningen: det fasta id:t för ärendet och månaden (att spara igen ändrar samma avvikelse).
  const id = p.month ? otherDeviationId(c.id, p.month) : p.id;
  const existing = id ? await table.get(id) : null;
  if (p.id && !p.month && (!existing || existing.caseId !== c.id)) return fail("not_found", "Avvikelsen finns inte.");
  if (existing && existing.caseId !== c.id) return fail("not_found", "Avvikelsen finns inte.");
  const data = defined(p.data);
  // Den automatiska avvikelsens text är systemets (utan antal – kommunen läser den i avsnitt 6) och ändras inte.
  if (existing?.kind === "absence") delete data.description;
  for (const k of ["description", "assessment", "action"] as const) if (typeof data[k] === "string") data[k] = data[k].trim();
  // Samma personnummerkontroll på avvikelsens alla textfält som mötesrapportens avvikelse.
  if (deviationHasPnr(data)) return fail("pnr", DEVIATION_PNR_TEXT);
  // Övrig avvikelse: samma låsning som sidan – också när beskrivningen ändras från deltagarkortet.
  const otherMonth = p.month ?? (existing ? otherDeviationMonth(existing.id) : null);
  if (otherMonth && (p.month || (data.description !== undefined && data.description !== existing?.description))) {
    const lock = await otherDeviationLockFor(ctx, c, otherMonth);
    if (lock) return fail("locked", OTHER_DEVIATION_LOCK_TEXT[lock]);
  }
  if (p.month && !data.description) return fail("empty", "Skriv vad som har hänt.");
  let dv: Deviation;
  if (p.month && !existing) {
    // Daterad i månaden (nu om månaden pågår, annars månadens sista minut) – den hör till månadens rapport. Typen "other".
    const createdAt = otherDeviationCreatedAt(p.month, ctx.now());
    dv = {
      id: otherDeviationId(c.id, p.month), caseId: c.id, createdAt, description: data.description ?? "", assessment: "", action: "", ownerId: null, followUpOn: null,
      needsCustomerDecision: false, followUpMeetingAt: null, status: "open", checkInId: null, kind: "other",
    };
    await table.insert(dv);
  } else if (existing) {
    // När avvikelsen stängdes (resultatfilens avvikelser_oppna = öppna vid månadens slut). Öppnas den igen nollställs tiden.
    const closing = data.status === "closed" && existing.status !== "closed";
    const reopening = data.status === "open" && existing.status === "closed";
    dv = await table.update(existing.id, { ...data, ...(closing ? { closedAt: ctx.now() } : reopening ? { closedAt: null } : {}) });
  } else {
    dv = {
      id: ctx.newId("dev"), caseId: c.id, createdAt: ctx.now(), description: "", assessment: "", action: "", ownerId: null, followUpOn: null,
      needsCustomerDecision: false, followUpMeetingAt: null, status: "open", checkInId: null, ...data, kind: "other",
      ...(data.status === "closed" ? { closedAt: ctx.now() } : {}),
    };
    await table.insert(dv);
  }
  await ctx.audit({
    action: "deviation.saved", entity: "deviation", entityId: dv.id, contractId: c.contractId,
    details: { caseId: c.id, status: dv.status, kind: dv.kind, ...(p.month ? { month: p.month } : {}) },
  });
  // Uppgiften och mejlet till kommunen: bara när avvikelsen är ny eller Kräver beslut av kommunen just kryssats i. Varje Ändra eller
  // Fyll i åtgärd skickar annars mejlet igen i ett ärende utan handläggarkonto (då finns ingen uppgift som stoppar en andra).
  if (dv.needsCustomerDecision && existing?.needsCustomerDecision !== true) await customerDecisionTask(ctx, c, dv);
  return ok({ deviationId: dv.id });
});

// ---------------------------------------------------------------- deviation.callCustomer
handleCommand(deviationCallCustomer, { roles: CASE_EDITORS }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const body = p.body.trim();
  if (!body) return fail("empty", "Skriv ett meddelande till kommunen.");
  if (p.deviationId) {
    const dv = await ctx.repo.table("deviations").get(p.deviationId);
    if (dv && dv.caseId === c.id) await ctx.repo.table("deviations").update(dv.id, { followUpMeetingAt: p.proposedAt || null });
  }
  const messageId = ctx.newId("msg");
  await ctx.repo.table("messages").insert({ id: messageId, caseId: c.id, senderId: ctx.actor.userId, body, createdAt: ctx.now(), readBy: [], readAt: null, kind: "meeting_request" });
  await notifyReferrer(ctx, c, "nytt_meddelande", `Du har ett nytt meddelande om ärende ${c.caseNumber} – logga in för att läsa.`);
  await ctx.audit({ action: "deviation.customer_called", entity: "case", entityId: c.id, contractId: c.contractId, details: { deviationId: p.deviationId ?? null } });
  return ok({ messageId });
});

/** Godkännandet stoppas: det finns AI-ifyllda uppgifter kvar men inget samtycke till AI. */
const AI_FILLED_WITHOUT_CONSENT = "Bedömningen kan inte godkännas: deltagaren har inte samtycke till AI. Ändra det som är ifyllt från AI-utkastet.";

// ---------------------------------------------------------------- assessment.save
handleCommand(assessmentSave, { roles: ["coach"] }, async (ctx, p) => {
  if (p.autosave && p.approve) return fail("invalid", AUTOSAVE_APPROVE);
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const { cfg } = await contractOf(ctx, c.contractId);
  // Anteckningar som lagts in i sammanfattningen: läsbara via ctx.repo, samma ärende, från månaden och inte borttagna.
  // Motiveringen till ett byte av yrkesområde eller ett ändrat startdatum är intern och går aldrig in i sammanfattningen
  // (kommunens månadsrapport).
  const usedNotes = [...new Set(p.usedNoteIds ?? [])];
  const internal = usedNotes.length
    ? internalNoteIds(await ctx.repo.table("case_area_changes").pick(["noteId"], { caseId: c.id }), await ctx.repo.table("case_start_changes").pick(["noteId"], { caseId: c.id }))
    : new Set<string>();
  for (const id of usedNotes) {
    const n = await ctx.repo.table("case_notes").get(id);
    if (!n || n.caseId !== c.id || n.removedAt || monthKey(n.occurredOn) !== p.month || internal.has(n.id)) {
      return fail("bad_note", "En av anteckningarna hör inte till den här månaden eller finns inte längre. Ladda om sidan och försök igen.");
    }
  }
  const table = ctx.repo.table("monthly_assessments");
  const existing = await table.first({ caseId: c.id, month: p.month });
  // En godkänd bedömning ändras inte (rapporten byggs av den) – inte heller av en autosparning från en annan flik.
  if (existing && existing.status === "approved") return fail("approved", ASSESSMENT_APPROVED);
  if (versionMismatch(existing, p.expectedVersion)) return fail("conflict", CONFLICT);
  // Godkännandet gäller versionen som coachen gick igenom (granskningen efter Karims beslut 2026-12-02): utan den nekas det, så att något
  // som AI-utkastet skrivit in efter genomgången aldrig godkänns utan en ny genomgång (jobbet ger raden en ny version).
  if (p.approve && existing && p.expectedVersion == null) return fail("conflict", CONFLICT);
  if (!existing) {
    // En bedömning skapas bara för en månad som behöver den (samma regel som rapportjobbet, needsAssessment). Deltagarkortet och
    // sidan ber aldrig om en sådan bedömning ("Ingen månadsrapport") – här stoppas en flik som öppnades innan startdatumet
    // ändrades och månaden blev utan månadsrapport (Karims beslut 2026-10-29).
    if (!needsAssessment(c, p.month, cfg.reportSchedule?.monthly?.minEnrolledDays)) return fail("not_needed", await assessmentNotNeededText(ctx.repo, c.id, p.month, "save"));
    // Raden som skärmen såg (expectedVersion 1 eller mer) finns inte längre: skapas inte på nytt av en autosparning.
    if ((p.expectedVersion ?? 0) > 0) return fail("conflict", CONFLICT);
  }
  // Godkännandet kräver att coachen gått igenom den förifyllda bedömningen (Karims beslut 2026-10-22).
  if (p.approve && p.reviewed !== true) return fail("not_reviewed", NOT_REVIEWED_TEXT);
  // Raden ändras på plats nedan – versionen den hade när den lästes behövs för den villkorade skrivningen.
  const readVersion = existing?.version ?? null;
  const plans = ctx.repo.table("monthly_plans");
  const curPlan = await plans.first({ caseId: c.id, month: p.month });
  // Första sparningen från en sida som visade förifyllnaden: samma förifyllnad som jobbet (märkningen för de fält som sparas
  // oförändrade). Raden får det fasta id:t, så att jobbet och coachen aldrig skapar två.
  const pre = !existing ? await loadPrefill(ctx.repo, c, p.month, cfg, ctx.now()) : null;
  const ma: MonthlyAssessment = existing ?? { ...newAssessment({ id: prefillAssessmentId(c.id, p.month), caseId: c.id, month: p.month }), areas: pre?.areas ?? {} };
  const before = { summary: existing?.summary ?? pre?.summary ?? "", overallStatus: existing?.overallStatus ?? pre?.overallStatus ?? null, plan: curPlan ?? pre?.plan ?? null };
  const marks = existing ? (existing.prefill ?? {}) : (pre?.prefill ?? {});
  // Bara avtalets progressionsområden. Coachens sparning kan aldrig hitta på ett AI-förslag: ursprunget (auto/coach/ai) kontrolleras
  // (nextLevelSource). AI-utkastet fyller själv i kontrollerade förslag i jobbet (applyAiDraft, Karims beslut 2026-12-02).
  const known = new Set([...cfg.progression.areas, ...cfg.progression.optionalAreas]);
  const areas = withAutoAreas(ma.areas, cfg.progression.areas);
  const beforeAreas = { ...areas };
  const accepted: string[] = [];
  for (const [k, v] of Object.entries(p.areas ?? {})) {
    if (!known.has(k)) continue;
    const cur = areas[k] ?? blankArea();
    const { levelSource: claimed, ...rest } = v;
    const level = v.level !== undefined ? v.level : cur.level;
    const source = nextLevelSource(cur, level ?? null, claimed);
    if (source === "ai" && levelSourceOf(cur) !== "ai") accepted.push(k);
    const next: AreaAssessment = { ...cur, ...defined(rest), ...(source ? { levelSource: source } : {}) };
    // Källorna för observationen (Karims beslut 2026-12-02 d, internt): AI-utkastets när texten är exakt utkastets, annars inga. Servern
    // sätter dem – skärmen skickar dem aldrig.
    if ((next.observation ?? "").trim() !== (cur.observation ?? "").trim()) next.observationSources = observationSourcesFor(next);
    areas[k] = next;
  }
  ma.areas = areas;
  if (p.summary != null) ma.summary = p.summary;
  if (p.overallStatus != null) ma.overallStatus = p.overallStatus;
  const nextPlan = p.plan
    ? (() => {
        const base = curPlan ?? (pre ? prefilledPlan(prefillPlanId(c.id, p.month), c.id, p.month, pre) : newPlan({ id: ctx.newId("mp"), caseId: c.id, month: p.month }));
        // Planerad arbetsgivarkontakt, anpassning och nästa uppföljning med kommunen (borttagna, Karims beslut 2026-12-02) tas
        // emot från en flik som öppnades före beslutet men sparas inte – de vilande kolumnerna behåller sitt värde.
        const { nextCustomerMeeting, plannedEmployerContact, plannedAdaptation, ...rest } = p.plan;
        void nextCustomerMeeting;
        void plannedEmployerContact;
        void plannedAdaptation;
        return { ...base, ...defined(rest) };
      })()
    : null;
  // "Ifyllt automatiskt – kontrollera": ett fält som coachen ändrat är inte längre förifyllt.
  ma.prefill = keptPrefill(marks, { ...before, areas: beforeAreas }, { summary: ma.summary, overallStatus: ma.overallStatus, plan: nextPlan ?? curPlan ?? pre?.plan ?? null, areas });
  const counts = approvalCounts(areas, cfg.progression.areas, ma.prefill);
  // Utan samtycke till AI godkänns aldrig något som AI-utkastet fyllt i och som coachen inte rört – nivåer, observationer,
  // sammanfattningen eller planens planerade aktiviteter (granskningen av Karims beslut 2026-12-02). arenden.consentSet tar bort det när
  // samtycket återkallas – det här stoppar det som ändå står kvar, tills coachen ändrat det.
  if (p.approve && hasAiFilled(ma.prefill) && !aiAllowed(c, await ctx.repo.table("persons").get(c.personId))) {
    return fail("ai_without_consent", AI_FILLED_WITHOUT_CONSENT);
  }
  if (p.approve) {
    const missing = missingAreas(areas, cfg.progression.areas, cfg.progression.observationRequiredFromLevel);
    if (missing.length || !ma.overallStatus) {
      const text = `Bedömningen kan inte godkännas: ${plural(missing.length, "område saknar", "områden saknar")} uppgifter${!ma.overallStatus ? " och samlad status saknas" : ""}.`;
      return { ...fail("incomplete", text), missing };
    }
    ma.status = "approved";
    ma.decidedBy = ctx.actor.userId;
    ma.decidedAt = ctx.now();
  }
  ma.version = readVersion != null ? readVersion + 1 : 1;
  if (readVersion != null) {
    if (!(await table.updateIf(ma.id, { version: readVersion }, ma))) return fail("conflict", CONFLICT);
  } else {
    try {
      await table.insert(ma);
    } catch (e) {
      // Jobbet (eller en annan flik) hann skapa raden med det fasta id:t – inget skrivs över.
      if (e instanceof UniqueError) return fail("conflict", CONFLICT);
      throw e;
    }
  }
  if (p.approve) {
    const rep = await ctx.repo.table("reports").first({ kind: "monthly", caseId: c.id, month: p.month });
    if (rep && rep.status === "draft") await ctx.repo.table("reports").update(rep.id, { status: "reviewed" });
  }
  if (nextPlan) await upsert(plans, nextPlan);
  // Revisionsloggen: vid godkännandet antalen per ursprung och att coachen gått igenom bedömningen – bara antal.
  const details = p.approve ? { caseId: c.id, month: p.month, reviewed: true, ...counts } : { caseId: c.id, month: p.month };
  await auditSave(ctx, { action: p.approve ? "assessment.approved" : "assessment.saved", entity: "monthly_assessment", entityId: ma.id, contractId: c.contractId, details }, p);
  // Godtagna AI-förslag (coachens "Godta" eller "Godta alla"): antalet och områdenas nycklar – aldrig citaten.
  if (accepted.length) {
    await ctx.audit({ action: "assessment.ai_accepted", entity: "monthly_assessment", entityId: ma.id, contractId: c.contractId, details: { caseId: c.id, month: p.month, count: accepted.length, areas: accepted } });
  }
  // En loggrad per anteckning: bara id:n och månaden – aldrig texten.
  for (const id of usedNotes) {
    await ctx.audit({ action: "case_note.used_in_summary", entity: "case_note", entityId: id, contractId: c.contractId, details: { caseId: c.id, month: p.month } });
  }
  // Uppgiften "Månadsbedömningen … väntar på dig" (det automatiska godkännandet stoppades, Karims beslut 2026-12-03) är klar – sist och
  // utan att stoppa godkännandet: går den inte att stänga nu stänger rapportjobbet den (finishApproved i ./auto-approve.ts).
  if (p.approve) {
    try {
      await closeHeldTask(ctx, ma.id, "Godkänd av coachen.");
    } catch {
      /* rapportjobbet stänger uppgiften */
    }
  }
  return ok({ assessmentId: ma.id, savedAt: ctx.now(), version: ma.version });
});

// ---------------------------------------------------------------- intake.save
handleCommand(intakeSave, { roles: ["coach"] }, async (ctx, p) => {
  if (p.autosave && p.approve) return fail("invalid", AUTOSAVE_APPROVE);
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const table = ctx.repo.table("intake_assessments");
  const existing = await table.first({ caseId: c.id });
  if (versionMismatch(existing, p.expectedVersion)) return fail("conflict", CONFLICT);
  // Raden som skärmen såg (expectedVersion 1 eller mer) finns inte längre – utkastet togs bort (Avbryt → Ta bort utkastet) i en annan
  // flik: skapas inte på nytt av en autosparning eller ett utkastminne (som assessmentSave).
  if (!existing && (p.expectedVersion ?? 0) > 0) return fail("conflict", CONFLICT);
  // Nivån sätts i kartläggningen och krävs innan den godkänns (Karims beslut 2026-10-22: "Nivåerna bestäms efter kartläggningen").
  // En människa väljer nivån i kortet Nivå och yrkesområde – AI sätter den aldrig.
  if (p.approve && !(await ctx.repo.table("grouping_members").first({ caseId: c.id, kind: "level", removedAt: { isNull: true } }))) {
    return fail("level", LEVEL_REQUIRED_TEXT);
  }
  const ia: IntakeAssessment = { ...(existing ?? newIntake({ id: ctx.newId("ia"), caseId: c.id })), ...defined(p.data ?? {}), version: existing ? existing.version + 1 : 1 };
  if (p.approve) {
    ia.status = "approved";
    ia.approvedBy = ctx.actor.userId;
    ia.approvedAt = ctx.now();
  }
  // Det valda yrkesspåret blir ärendets när kartläggningen godkänns, och när coachen väljer om det i en redan godkänd
  // kartläggning (t.ex. efter Byt yrkesområde utan spår, som tömmer valet och ber kartläggningen välja igen) – aldrig vid en
  // sparning som inte väljer spåret: ett sparat spår som är äldre än ärendets (ett överhoppat steg i bytet) förs inte över.
  // Spåret hör till yrkesområdet: bara ett spår i ärendets yrkesområde eller alternativ förs över.
  const trackChosen = p.approve || (p.data?.chosenTrack !== undefined && p.data.chosenTrack !== (existing?.chosenTrack ?? ""));
  const copyTrack = ia.status === "approved" && trackChosen && !!ia.chosenTrack && ia.chosenTrack !== c.vocationalTrack;
  if (copyTrack && !trackInCaseAreas(ia.chosenTrack, c)) return fail("track", TRACK_OUTSIDE_AREA);
  if (existing) {
    if (!(await table.updateIf(ia.id, { version: existing.version }, ia))) return fail("conflict", CONFLICT);
  } else await table.insert(ia);
  if (copyTrack) {
    await ctx.repo.table("cases").update(c.id, { vocationalTrack: ia.chosenTrack });
    await ctx.audit({ action: "case.updated", entity: "case", entityId: c.id, contractId: c.contractId, details: { fields: ["vocationalTrack"], source: "intake", intakeId: ia.id } });
  }
  await auditSave(ctx, { action: p.approve ? "intake.approved" : "intake.saved", entity: "intake_assessment", entityId: ia.id, contractId: c.contractId, details: { caseId: c.id } }, p);
  return ok({ intakeId: ia.id, savedAt: ctx.now(), version: ia.version });
});

const TRACK_OUTSIDE_AREA = "Yrkesspåret hör inte till deltagarens yrkesområde. Välj ett spår i deltagarens yrkesområde – eller byt yrkesområde på deltagarkortet först.";
/** Spåret är ett av yrkesspåren i ärendets yrkesområde eller alternativa yrkesområde (ett ärende utan yrkesområde: alla). */
function trackInCaseAreas(track: string, c: Pick<Case, "primaryAreaCode" | "secondaryAreaCode">): boolean {
  if (!c.primaryAreaCode) return true;
  return [c.primaryAreaCode, c.secondaryAreaCode].some((code) => !!code && (TRACKS[code as keyof typeof TRACKS] ?? []).includes(track));
}

// ---------------------------------------------------------------- event.add
handleCommand(eventAdd, { roles: ["coach"] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const id = ctx.newId("oe");
  await ctx.repo.table("outcome_events").insert({
    id, caseId: c.id, kind: p.kind, occurredOn: p.occurredOn, actor: p.actor ?? "", verificationKind: p.verificationKind || null,
    verificationPath: p.verificationFile || null, note: p.note ?? "", possibleBonus: p.kind === "arbete_paborjat",
  });
  await ctx.audit({ action: "event.added", entity: "outcome_event", entityId: id, contractId: c.contractId, details: { caseId: c.id, kind: p.kind } });
  return ok({ eventId: id });
});

// ---------------------------------------------------------------- result.verify
handleCommand(resultVerify, { roles: CASE_EDITORS }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  await ctx.repo.table("cases").update(c.id, { resultVerifiedAt: ctx.now() });
  const e = await ctx.repo.table("outcome_events").first({ caseId: c.id, kind: { in: ["arbete_paborjat", "studier_paborjade"] } });
  if (e) await ctx.repo.table("outcome_events").update(e.id, { verificationKind: p.verificationKind, verificationPath: p.file || "verifiering.pdf" });
  await ctx.audit({ action: "result.verified", entity: "case", entityId: c.id, contractId: c.contractId, details: { kind: p.verificationKind } });
  // Är slutrapporten redan levererad? Då kommer verifieringen med i rapporten och i kommunens resultatfil först när
  // slutrapporten har rättats och den nya versionen levererats (beslut sätt a, rapporter steg 3).
  const finals = await ctx.repo.table("reports").list({ caseId: c.id, kind: "final" });
  const delivered = finals.find((r) => (r.status === "delivered" || r.status === "opened") && !r.superseded) ?? null;
  return ok({ finalDelivered: !!delivered, finalReportId: delivered?.id ?? null });
});

// ---------------------------------------------------------------- ai.run (simulerad)
handleCommand(aiRun, { roles: ["coach"] }, async (ctx, p) => {
  // AI av (produktion utan MM_AI_PROVIDER): ingen simulerad text – klartext och den manuella vägen (beslut 2026-10-08).
  if (aiOff(ctx)) return fail("ai_unavailable", AI_OFF_TEXT);
  const c = p.caseId ? await ctx.repo.table("cases").get(p.caseId) : null;
  if (p.caseId && !c) return fail("not_found", NOT_FOUND);
  if (c) {
    // AI bara med registrerat samtycke och aldrig vid skyddade personuppgifter (CLAUDE.md punkt 5 och 8).
    // Tolkning av ett inkommande mejl kräver inget samtycke – men aldrig AI för en skyddad person.
    const person = await ctx.repo.table("persons").get(c.personId);
    const blocked = p.kind === "parse_email" ? !person || person.protectedIdentity : !aiAllowed(c, person);
    if (blocked) {
      await ctx.audit({ action: "ai.blocked", entity: "case", entityId: c.id, contractId: c.contractId, details: { reason: "Samtycke saknas eller skyddade personuppgifter" } });
      return fail("ai_not_allowed", AI_BLOCKED);
    }
  }
  const now = ctx.now();
  let source: AiSource | null = null;
  let suggestions: CheckInSuggestions | null = null;
  let transcript: TranscriptLine[] = [];
  if (c && CHECK_IN_AI_KINDS.includes(p.kind)) {
    source = p.source ?? (p.kind === "extract_notes" ? "notes" : p.kind === "extract_teams" ? "teams" : "recording");
    const last = latestCheckIn({ check_ins: await ctx.repo.table("check_ins").list({ caseId: c.id }) }, c.id);
    suggestions = simulateCheckInSuggestions({ source, phase: c.phase, lastApproved: last, notesText: p.notesText });
    transcript = simulatedTranscript(suggestions, source);
  }
  const audio = (p.audioSeconds ?? 0) > 0;
  const output: CheckInAiOutput | null = source && suggestions ? { source, suggestions, transcript } : null;
  const run: AiRun = {
    id: ctx.newId("ai"), caseId: c?.id ?? null, kind: p.kind, provider: "Berget AI (test)", model: p.model || "KB-Whisper + öppen språkmodell", inputRef: null,
    status: "succeeded", createdAt: now, audioSeconds: p.audioSeconds || 0, tokensIn: null, tokensOut: null, costOre: p.costOre || 80, latencyMs: 64000,
    output, evidence: null, inputDeletedAt: audio ? now : null,
  };
  await ctx.repo.table("ai_runs").insert(run);
  await ctx.audit({ action: "ai.run", entity: "ai_run", entityId: run.id, contractId: c?.contractId ?? null, details: { kind: p.kind, caseId: c?.id ?? null } });
  // Ljudet raderas direkt efter lyckad transkribering (CLAUDE.md punkt 7).
  if (audio) await ctx.audit({ action: "audio.deleted", entity: "ai_run", entityId: run.id, contractId: c?.contractId ?? null, details: { reason: "Transkribering klar" } });
  return ok({ runId: run.id, source, suggestions, transcript, audioDeletedAt: audio ? now : null, rawTranscriptDeleteBy: output ? addDays(now, 30) : null });
});
