// Hanterare för området ärenden (frågor och kommandon). Registreras via src/api/handlers.ts – importeras aldrig av skärmar.
import { fail, ok } from "@/api/contract";
import { loadDb } from "@/api/load";
import { CUSTOMER_ROLES, isCustomerRole, type Role } from "@/api/roles";
import { handleCommand, handleQuery, type Ctx, type PnrCrypto } from "@/api/server";
import { hidesCommercial } from "@/api/tester-access";
import { caseAccessIn, canSeePerson, displayName, type AccessSource } from "@/core/access";
import { alerts, type AlertDb, type AlertItem } from "@/core/alerts";
import { attendanceStats, repeatedAbsence, type AttendanceStats } from "@/core/attendance";
import { isAutoApproved } from "@/core/auto-approve";
import { PARTICIPANT_FILE_ROLES } from "@/core/attachments";
import { buyerRefProblem } from "@/core/billing";
import { hasContactDetails } from "@/core/contact";
import { coaches, phaseSince, stuck } from "@/core/cases";
import { GROUPING_KIND_LABEL, groupingFilterOptions, groupingIdsByCase } from "@/core/groupings";
import {
  DISTRICT_NOT_GIVEN, districtLabel, districtOptionGroups, districtsOf, isOperational, isUnset, phaseName, requireOperational, slaRule, telavoxSmsOn, WEEK_PLAN_KINDS, type OperationalConfig,
} from "@/core/config";
import {
  activitiesOf, assessmentFor, assessmentsOf, attendanceFor, byId, checkInsOf, consentOf, deviationsOf, eventsOf, groupedBy, historyOf, intakeOf, latestCheckIn,
  messagesOf, placementsOf, reportsOf,
} from "@/core/db-index";
import { earlyStartMonths, earlyStartProblem, movedMeetingAt, orderPeriodBasis } from "@/core/early-start";
import { domainEnv, type DomainEnv } from "@/core/env";
import { overlaps } from "@/core/group-activities";
import { plural } from "@/core/format";
import {
  areaName, attLabel, contactLabel, END_REASONS, participantContactLabel, endReasonLabel, eventLabel, personName, reportKindLabel, reportStatusLabel, statusLabel, teamLabel,
} from "@/core/labels";
import { monthReportNeed } from "@/core/report-schedule";
import { revertAiFill } from "@/core/monthly-prefill";
import { loadPrefill, planFieldsOf } from "../_shared/monthly-prefill";
import {
  activityPlanKey, defaultWeekPlan, hiddenPlanRows, isOwnPlanRow, isPlanRow, isPracticeDay, normalizePlan, planActivities, planFromActivities,
  type PlanContext, type PlannedActivity, type WeekPlanRow,
} from "@/core/schedule";
import { scopeToContract } from "@/core/scope";
import { avropDue, finalReportDueAt, firstMeetingDays, firstMeetingDue, isProvisionalDue, slaStatus, type SlaTone } from "@/core/sla";
import {
  addDays, addMonths, addWorkingDays, billableWeekCount, dayOf, fmtDate, fmtDateShort, fmtDateTime, fmtDateTimeLong, isoWeek, monday, monthKey, monthName,
  WEEKDAYS, type LocalDate, type LocalDateTime,
} from "@/core/time";
import { by, groupBy, uniq } from "@/core/util";
import { currentGoal, intakeGoalOf } from "@/core/weekly-goal";
import { absenceCount, absenceCountText, absenceDeviationMonth, otherDeviationMonth } from "@/core/deviations";
import { otherDeviationLockFor } from "../_shared/other-deviation";
import { START_CHANGERS, startChangeBlockedText } from "@/core/start-date";
import {
  canRegisterNoShow, currentNoShow, firstMeetingBookingProblem, NO_SHOW_KIND_LABEL, NO_SHOW_REGISTRARS, noShowKinds, noShowOpen, noShowSentence, noShowStartText,
  rebookAfterNoShow, rebookBillingMonths, rebookBillingProblem, registeredMeetings,
} from "@/core/first-meeting";
import { buyerRefError, buyerRefValid, hasValidPnr, looksLikePnr, poNumberError } from "@/core/validation";
import { PROTOTYPE_ROLES } from "@/data/actors";
import { ACTIVITY_TYPES } from "@/data/seed/constants";
import type {
  Activity, AlertKind, AlertSeverity, Case, CaseNote, Contract, Db, FirstMeetingNoShow, FirstMeetingNoShowKind, GroupingKind, Message, OutcomeEventKind, Person, Placement, Report,
  ResultClass, TeamRole,
} from "@/data/schema";
import {
  canEditCase, contractOf, hasRoleIn, notifyAssignment, notifyReferrer, orgSettingsFor, sendMeetingInvitation,
} from "../_shared/context";
import { hasPendingSupplement, isIntakeCoach, isOpenOrder, notifyCaseReceived, PENDING_SUPPLEMENT_TEXT, settleNewOrderNotices } from "../_shared/intake";
import { noteProblem } from "../_shared/notes";
import { revealPnr } from "../_shared/pnr";
import { fieldWord, reasonWord } from "../admin/audit-text";
import { templateLabel } from "../admin/templates";
import { canHaveTeamRole, teamCandidates } from "../_shared/team";
import { newReport } from "../_shared/rows";
import { buildDecisionForm, buildIntakeForm } from "../inkorg/views";
import { docBase, monthlyDocView } from "../rapporter/doc-view";
import { freezeReport } from "../rapporter/freeze";
import { confirmationMeetingAt, hasSnapshot, monthlyGaps, monthlyPreview, type ReportDb, type ReportEnv } from "../rapporter/model";
import { deliveredOk } from "../rapporter/report-helpers";
import { buildNotes, buildTimeline, monthReportState, type NoteContexts } from "./timeline";
import { syncAudienceInvites } from "../aktiviteter/audience-sync";
import "./area-handlers";
import { billingForMonths } from "./start-handlers";
import "./no-show-handlers";
import { PLACE_PNR } from "./activity-move";
import { ACTIVITY_REMOVED, logActivityRemoved } from "../_shared/activity-log";
import { closeActivityTasks } from "../_shared/participant-notify";
import "./attachment-handlers";
import "./contact-handlers";
// Kontaktlistan (Karims beslut 2026-12-09).
import "./kontaktlista-handlers";
// Ändra kommundel på deltagarkortet (Karims beslut 2026-11-25).
import "./district-handlers";
import { participantFilesFor } from "./participant-file-handlers";
import { caseBackground } from "./background";
import { caseHasGoals, goalTagsCheck, markStartGoalsPending, ownGoalTags, setOwnGoalTags, START_GOALS_DEFERRED, START_GOALS_DONE, START_GOALS_PENDING, startStartGoals } from "../_shared/progress-goals";
import { GOAL_READERS, type NoteGoalsOutcome } from "../delmal/api";
import { achieveGoalsFromNote } from "../_shared/goal-achieve";
import { addCaseHistory, createOrder, homeDistrictFrom, orderPeriodFrom, SOURCE_TEXT, UNIT_PNR } from "./order";
import {
  activityAdd, activityRemove, caseAccept, caseAcceptForm, caseBookFirstMeeting, caseChangeCoach, caseClose, caseCreate, caseDecline, caseScheduleChange, caseSetBuyerRef, caseSetTeam, caseStart,
  caseUpdate, consentSet, messageRead, messageSend,
  CUSTOMER_PATCH_FIELDS, type CasePatch,
  caseAttendance, caseCard, caseCheckIns, caseDeviations, caseEvents, caseHistory, caseIntake, caseList, caseMessages, caseMonthBasis, caseNoteRemove, caseNoteSave, caseNotes,
  caseOverview, casePlacements, caseReports, caseRevealPnr, caseTimeline, caseTimelineText, CONTACT_EDITORS, CONTACT_LIST_ROLES, DISTRICT_EDITOR_ROLES, TEAM_TABS,
  type AttendanceSummary, type CaseAttendance, type CaseMonthBasis, type CaseMonthOption, type CaseTimeline, type CaseAttendanceWeek, type CaseCard, type CaseCardResult, type CaseDeviations, type CaseEvents,
  type CaseFlag, type CaseHistory, type CaseHistoryItem, type CaseIntake, type CaseListModel, type CaseListRow, type CaseMessageRow, type CaseOverview, type CasePlacements, type CaseReportRow,
  type CaseNotes, type CaseTab, type TimelineText,
} from "./api";

// ---- Delade kommandon (portade från prototypens 03-domain.js)

const NOT_FOUND = "Ärendet finns inte, eller så har du inte behörighet att se det.";
const NO_EDIT = "Du har inte behörighet att ändra i ärendet.";
/** Samordnare och avtalsansvarig: avropsinkorgen, tilldelning och bokning (prototypens isManager). */
const MANAGERS: readonly Role[] = ["samordnare", "avtalsansvarig"];
/** Arbetar i ärendet (policyns CASE_WORKERS). */
const CASE_WORKERS: readonly Role[] = ["samordnare", "avtalsansvarig", "coach", "handledare"];
/** Ärenden som väntar på svar eller pågår – en person kan bara ha ett sådant (dubblettkontroll). */
/** Textversionen av samtyckesinformationen (sparas med samtycket). */
const CONSENT_TEXT_VERSION = "v1.0 (2026-10-01)";

/** Statushistorik för ärendet (en rad per status- eller coachbyte) – gemensam med beställningens skapande (./order.ts). */
const addHistory = addCaseHistory;

/** Avtalet en beställning görs i: det angivna, annars användarens första aktiva avtal som har driftkonfiguration. */
async function orderContract(ctx: Ctx, requested: string | undefined): Promise<Contract | null> {
  const ok = (c: Contract | null | undefined): c is Contract => !!c && c.status === "active" && isOperational(c.config) && (ctx.actor.contractIds.includes(c.id));
  if (requested) {
    const c = await ctx.repo.table("contracts").get(requested);
    return ok(c) ? c : null;
  }
  const all = await ctx.repo.table("contracts").list({ status: "active" });
  for (const id of ctx.actor.contractIds) {
    const c = all.find((x) => x.id === id);
    if (ok(c)) return c;
  }
  return null;
}

// ---------------------------------------------------------------- case.create
// Själva skapandet (person, löpnummer, ärende, statushistorik, bilagor och ordererkännande) ligger i ./order.ts
// (createOrder) och delas med inkorg.register (telefon/mejl registrerat av Miljonbemanning) och mejlinläsningen.
handleCommand(caseCreate, { roles: ["samordnare", "avtalsansvarig", ...CUSTOMER_ROLES] }, async (ctx, p) => {
  const customer = isCustomerRole(ctx.actor.role);
  const contract = await orderContract(ctx, p.contractId);
  if (!contract) return fail("no_contract", "Det finns inget aktivt avtal att beställa i.");
  const cfg = requireOperational(contract.config);

  // Beställarreferensen fylls i av Miljonbemanning (beslut 2026-10-07) – kommunens formulär skickar ingen.
  const buyerReference = customer ? "" : (p.buyerReference ?? "").trim();
  if (buyerReference && !buyerRefValid(buyerReference, cfg)) return fail("buyer_ref", buyerRefError(buyerReference, cfg) ?? "Beställarreferensen har fel format.");
  const po = customer ? "" : (p.purchaseOrderNumber ?? "").trim();
  const poErr = poNumberError(po, cfg);
  if (poErr) return fail("po_number", poErr);

  // Omfattningen: kommunen måste välja (6/12 månader eller annan tidsperiod med motivering).
  const period = orderPeriodFrom(cfg, p.desiredStart, p);
  if (!period.ok) return fail("order_period", period.message);
  if (customer && !period.value) return fail("order_period", "Välj hur länge insatsen ska pågå.");
  const unit = (p.referrerUnit ?? "").trim();
  if (customer && !unit) return fail("unit", "Skriv vilken enhet du arbetar på.");
  // Yrkesområdet (beslut 2026-10-09): kommunen väljer ett av avtalets aktiva avtalsområden (samma lista som acceptdialogen).
  const primaryArea = customer ? (p.primaryArea ?? "").trim() : p.primaryArea;
  if (customer) {
    const areas = await ctx.repo.table("contract_areas").list({ contractId: contract.id, active: true });
    if (!primaryArea || !areas.some((a) => a.code === primaryArea)) return fail("area", "Välj det yrkesområde som deltagaren ska arbeta mot.");
  }
  // Enheten räknas i statistiken (anvisande enhet) – aldrig något som ser ut som ett personnummer (CLAUDE.md punkt 2).
  if (unit && looksLikePnr(unit)) return fail("unit", UNIT_PNR);
  // Kommundelen (Karims beslut 2026-11-25): kommunen väljer en av avtalets kommundelar när avtalet har dem; Miljonbemanning får
  // lämna den tom. Ett avtal utan kommundelar tar inte emot någon.
  const district = homeDistrictFrom(cfg, p.homeDistrict, { required: customer });
  if (!district.ok) return fail("district", district.message);
  // Kartläggningen: kommunen svarar ja eller nej ("vet inte" togs bort ur portalen 2026-10-09).
  if (customer && p.priorAssessment !== "yes" && p.priorAssessment !== "no") return fail("prior_assessment", "Svara ja eller nej på om en kartläggning har genomförts.");

  // Kommunens handläggare beställer alltid i eget namn. MB (telefon/mejl) anger vilken handläggare som beställde.
  const referrerId = customer ? ctx.actor.userId : p.referrerId ?? null;
  if (!customer && referrerId && !(await hasRoleIn(ctx, referrerId, contract.id, CUSTOMER_ROLES))) {
    return fail("referrer", "Välj en handläggare hos beställaren.");
  }

  // Bilagorna: bara egna uppladdningar i avtalet som inte är kopplade till en beställning (läses via behörigheten).
  const attachmentIds = [...new Set(p.attachmentIds ?? [])];
  if (attachmentIds.length) {
    const rows = await ctx.repo.table("case_attachments").list({ id: { in: attachmentIds } });
    const ok = attachmentIds.every((id) => {
      const a = rows.find((x) => x.id === id);
      return !!a && a.kind === "order" && a.uploadedBy === ctx.actor.userId && !a.caseId && a.contractId === contract.id && a.status === "uploaded";
    });
    if (!ok) return fail("attachments", "En bilaga kunde inte kopplas till beställningen. Ta bort den och bifoga den igen.");
  }

  const res = await createOrder(ctx, {
    contract, source: p.source ?? "portal", referrerId, referrerUnit: unit || null,
    firstName: p.firstName, lastName: p.lastName, pnr: p.pnr, phone: p.phone, email: p.email, city: p.city, address: p.address,
    preferredContact: p.preferredContact, language: p.language, needsInterpreter: p.needsInterpreter,
    buyerReference, purchaseOrderNumber: po, primaryArea, secondaryArea: customer ? null : p.secondaryArea, homeDistrict: district.value,
    vocationalTrack: customer ? "" : p.vocationalTrack, desiredStart: p.desiredStart, orderPeriodMonths: p.orderPeriodMonths, plannedEnd: p.plannedEnd,
    orderPeriodReason: p.orderPeriodReason, priorAssessment: p.priorAssessment, background: p.background, attachmentIds,
  });
  if (!res.ok) return fail(res.error, res.message);

  // Enheten (fritext) sparas i handläggarens profil om den saknas där – förifylls nästa gång (egen profil, via behörigheten).
  if (customer && unit) {
    const me = await ctx.repo.table("profiles").get(ctx.actor.userId);
    if (me && !me.customerUnit) {
      await ctx.repo.table("profiles").update(me.id, { customerUnit: unit });
      await ctx.audit({ action: "profile.updated", entity: "profile", entityId: me.id, contractId: contract.id, details: { fields: ["customerUnit"] } });
    }
  }
  return ok({ caseId: res.caseId, caseNumber: res.caseNumber });
});

// ---------------------------------------------------------------- case.accept
// Tar emot en beställning: samordnaren och avtalsansvarig som förut – och avtalets intagsansvarige (Karims beslut 2026-11-09,
// 0041): en coach tar emot bara i avtal där hen är intagsansvarig (contracts.intake_coach_id), aldrig andra coacher. Samma regel i
// databasen (triggern cases_accept_guard) och policy.ts (caseAcceptGuard).
const ACCEPT_ROLES: readonly Role[] = [...MANAGERS, "coach"];
const NOT_INTAKE = "Nya beställningar tas emot av samordnaren eller av avtalets intagsansvarige.";

/** Underlaget till dialogen (Acceptera i inkorgen, Ta emot för den intagsansvarige) – samma dialog för båda. */
handleQuery(caseAcceptForm, { roles: ACCEPT_ROLES }, async (ctx, p) => {
  if (isManager(ctx.actor.role)) {
    const f = await buildDecisionForm(ctx, p.caseId);
    return f ? { ...f, intake: false, defaultCoachId: null, supplementPending: false } : null;
  }
  // Den intagsansvarige: ärendet, personen och avtalet läses via behörigheten – aldrig avropsinkorgen eller dess mejl.
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c || !isOpenOrder(c) || !(await ctx.repo.table("persons").get(c.personId))) return null;
  const contract = await ctx.repo.table("contracts").get(c.contractId);
  if (!contract || !isOperational(contract.config) || !isIntakeCoach(ctx.actor, contract)) return null;
  return { ...(await buildIntakeForm(ctx, c, contract)), intake: true, defaultCoachId: ctx.actor.userId, supplementPending: await hasPendingSupplement(ctx, c.id) };
});

handleCommand(caseAccept, { roles: ACCEPT_ROLES }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  // Personen läses via behörigheten (vilande spärr för skyddade personuppgifter: samordnaren ser då ingen person).
  const person = await ctx.repo.table("persons").get(c.personId);
  if (!person) return fail("forbidden", NO_EDIT);
  const { contract, cfg } = await contractOf(ctx, c.contractId);
  // En coach tar emot bara som avtalets intagsansvarige – före allt annat, så att svaret är detsamma oavsett ärendets läge.
  const intake = ctx.actor.role === "coach";
  if (intake && !isIntakeCoach(ctx.actor, contract)) return fail("forbidden", NOT_INTAKE);
  if (!isOpenOrder(c)) return fail("wrong_status", `${c.caseNumber} är redan besvarat.`);
  // Den intagsansvarige tar inte emot medan en komplettering från kommunen väntar i avropsinkorgen (hen läser aldrig mejlen):
  // samordnaren för in den först – annars bokades mötet och orderbekräftelsen på uppgifter som kommunen redan har rättat.
  if (intake && (await hasPendingSupplement(ctx, c.id))) return fail("pending_supplement", PENDING_SUPPLEMENT_TEXT);
  // Beställarreferensen är valfri vid accept (beslut 2026-10-07) – formatet kontrolleras om något skrivits.
  const ref = p.buyerReference != null ? p.buyerReference.trim() || null : c.buyerReference;
  if (p.buyerReference != null && ref && !buyerRefValid(ref, cfg)) {
    return fail("buyer_ref", buyerRefError(ref, cfg) ?? "Beställarreferensen har fel format.");
  }
  // Avtalsområdet sätts av Miljonbemanning (synpunkt #8) – krävs om ärendet saknar det. Yrkesspåret är frivilligt
  // (beslut Karim 2026-10-09: inget yrkesspår vid accept) och kan fyllas i på deltagarkortet efter kartläggningen.
  const primary = p.primaryArea !== undefined ? p.primaryArea || null : c.primaryAreaCode;
  const secondary = p.secondaryArea !== undefined ? p.secondaryArea || null : c.secondaryAreaCode;
  const areas = await ctx.repo.table("contract_areas").list({ contractId: c.contractId, active: true });
  if (!primary || !areas.some((a) => a.code === primary)) return fail("area", "Välj ett avtalsområde.");
  if (secondary && (secondary === primary || !areas.some((a) => a.code === secondary))) return fail("area", "Välj ett annat alternativt område än det första, eller inget.");
  const track = p.vocationalTrack !== undefined ? p.vocationalTrack.trim() : c.vocationalTrack;
  if (!(await hasRoleIn(ctx, p.leadCoachId, c.contractId, ["coach"]))) return fail("coach", "Välj huvudcoach.");
  const team: { userId: string; role: TeamRole }[] = [{ userId: p.leadCoachId, role: "lead_coach" }];
  for (const t of p.team ?? []) {
    if (team.some((x) => x.userId === t.userId)) continue;
    // Teamrollerna bygger på medlemskapens roller (beslut 2026-10-08): all MB-personal utom ekonom och admin. Yrkesspecifik
    // handledare kan ingen få (rollen handledare borttagen, beslut 2026-10-09).
    if (t.role === "lead_coach" || !(await canHaveTeamRole(ctx, t.userId, c.contractId, t.role))) return fail("team", "Välj teammedlemmar bland Miljonbemannings personal i avtalet.");
    team.push({ userId: t.userId, role: t.role });
  }

  const now = ctx.now();
  // Första mötet (alla roller, före allt som skrivs – samma regel som dialogen och arenden.caseBookFirstMeeting, utan samma tid):
  // en tid som inte har passerat, inte före beställningens dag och en arbetsdag. Annars kunde planerat slut och faktureringen
  // räknas från ett möte före beställningen.
  const booking = firstMeetingBookingProblem({ referredAt: c.referredAt, firstMeetingAt: null }, p.firstMeetingAt, now);
  // Varken samma tid eller en registrerad tid: inget möte är bokat och inget är registrerat före accept.
  if (booking && booking.code !== "same_time" && booking.code !== "registered") return fail(booking.code, booking.text);
  // Slutdatumet räknas från första mötets dag (beslut 7, 2026-10-08) – mötet är obligatoriskt vid accept.
  const plannedStart = dayOf(p.firstMeetingAt);
  // Omfattningen: ny i dialogen, annars beställningens (planerat slut räknas om från mötesdagen). Äldre beställningar i
  // veckor räknas som förut (fredagen i sista veckan).
  const given = orderPeriodFrom(cfg, plannedStart, p);
  if (!given.ok) return fail("order_period", given.message);
  let period = given.value;
  if (!period && c.orderPeriodMonths != null) {
    const kept = orderPeriodFrom(cfg, plannedStart, { orderPeriodMonths: c.orderPeriodMonths });
    if (!kept.ok) return fail("order_period", kept.message);
    period = kept.value;
  } else if (!period && c.orderPeriodReason && c.plannedEnd && c.plannedEnd > plannedStart) {
    // Annan tidsperiod: kommunens slutdatum behålls, veckorna räknas om från mötesdagen.
    period = { orderPeriodMonths: null, orderPeriodReason: c.orderPeriodReason, plannedEnd: c.plannedEnd, plannedWeeks: billableWeekCount(plannedStart, c.plannedEnd) };
  }
  const patch: Partial<Case> = {
    buyerReference: ref, leadCoachId: p.leadCoachId, status: "confirmed", confirmedAt: now, plannedStart, firstMeetingAt: p.firstMeetingAt,
    primaryAreaCode: primary, secondaryAreaCode: secondary, vocationalTrack: track,
  };
  if (period) {
    Object.assign(patch, { orderPeriodMonths: period.orderPeriodMonths, orderPeriodReason: period.orderPeriodReason, plannedEnd: period.plannedEnd, plannedWeeks: period.plannedWeeks, orderValueWeeks: period.plannedWeeks });
  } else if (c.plannedWeeks) {
    patch.plannedEnd = addDays(monday(plannedStart), (c.plannedWeeks - 1) * 7 + 4);
  } else {
    return fail("order_period", "Välj hur länge insatsen ska pågå.");
  }
  // Bara om beställningen fortfarande väntar på svar (kontroll och skrivning i ett steg): tar samordnaren och den
  // intagsansvarige emot samtidigt går bara den första igenom – ingen andra orderbekräftelse, kallelse eller notis.
  const updated = await ctx.repo.table("cases").updateIf(c.id, { status: { in: ["received", "acknowledged"] } }, patch);
  if (!updated) return fail("wrong_status", `${c.caseNumber} är redan besvarat.`);

  const teamTable = ctx.repo.table("case_team");
  for (const t of await teamTable.list({ caseId: c.id })) await teamTable.remove(t.id);
  for (const t of team) await teamTable.insert({ id: `${c.id}:${t.userId}`, caseId: c.id, userId: t.userId, role: t.role });
  await addHistory(ctx, { caseId: c.id, fromStatus: c.status, toStatus: "confirmed", toCoach: p.leadCoachId, reason: "Avrop accepterat" });

  const due = avropDue(c, cfg);
  const today = dayOf(now);
  const rep = newReport({
    id: ctx.newId("rep"), contractId: c.contractId, caseId: c.id, kind: "order_confirmation", periodStart: today, periodEnd: today, status: "delivered", dueAt: due,
    approvedBy: ctx.actor.userId, approvedAt: now, deliveredAt: now, deliveredTo: c.referrerId ? [c.referrerId] : [],
  });
  await ctx.repo.table("reports").insert(rep);
  // Avropsmejlet bokförs som accepterat. ctx.system för den intagsansvarige: coachen läser och ändrar aldrig avropsinkorgens
  // mejl (policyn och RLS för inbound_emails) – bokföringen är ett systemsteg, som notiserna. Samordnaren skriver som förut.
  const emails = (intake ? ctx.system : ctx.repo).table("inbound_emails");
  const email = await emails.first({ caseId: c.id, status: { in: ["acknowledged", "received"] } });
  if (email) await emails.update(email.id, { status: "accepted", handledBy: ctx.actor.userId, handledAt: now });
  await ctx.audit({
    action: "case.accepted", entity: "case", entityId: c.id, contractId: c.contractId,
    details: { leadCoachId: p.leadCoachId, firstMeetingAt: p.firstMeetingAt, withinSla: due ? now <= due : null, ...(intake ? { via: "intake_coach" } : {}) },
  });

  const settings = await orgSettingsFor(ctx, contract);
  for (const t of team) await notifyAssignment(ctx, updated, t.userId, t.role, settings);
  await notifyReferrer(ctx, c, "orderbekraftelse", `Orderbekräftelse för ärende ${c.caseNumber} finns i portalen – logga in för att läsa. Startdatum och ansvarig coach framgår där.`);
  let invitation: string;
  if (person.protectedIdentity) {
    // VILANDE spärr (skyddade personuppgifter borttaget ur appen 2026-10-07, protectedIdentity är alltid false): ingen kallelse.
    await ctx.audit({ action: "notify.suppressed", entity: "case", entityId: c.id, contractId: c.contractId, details: { reason: "Skyddade personuppgifter – ingen kallelse via SMS eller e-post till deltagaren" } });
    invitation = "Ingen kallelse skickades.";
  } else {
    invitation = (await sendMeetingInvitation(ctx, updated, p.firstMeetingAt)).summary;
  }
  // Samordnarna får en notis i appen om att en deltagare är mottagen (utom den som själv tog emot), och den intagsansvariges
  // notis om beställningen är inte längre aktuell (Karims beslut 2026-11-09).
  await notifyCaseReceived(ctx, updated, { firstMeetingAt: p.firstMeetingAt, leadCoachId: p.leadCoachId });
  await settleNewOrderNotices(ctx, c.id);
  return ok({ reportId: rep.id, caseNumber: c.caseNumber, invitation });
});

// ---------------------------------------------------------------- case.decline
handleCommand(caseDecline, { roles: MANAGERS }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  const reason = p.reason.trim();
  if (!reason) return fail("reason", "Välj en orsak.");
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  if (c.status !== "received" && c.status !== "acknowledged") return fail("wrong_status", `${c.caseNumber} är redan besvarat.`);
  const now = ctx.now();
  await ctx.repo.table("cases").update(c.id, { status: "declined", declineReason: reason, declinedAt: now });
  const email = await ctx.repo.table("inbound_emails").first({ caseId: c.id });
  if (email) await ctx.repo.table("inbound_emails").update(email.id, { status: "declined", handledBy: ctx.actor.userId, handledAt: now });
  await addHistory(ctx, { caseId: c.id, fromStatus: c.status, toStatus: "declined", reason });
  await ctx.audit({ action: "case.declined", entity: "case", entityId: c.id, contractId: c.contractId, details: { reason } });
  await notifyReferrer(ctx, c, "avbojt", `Vi kan tyvärr inte ta emot beställning ${c.caseNumber}. Logga in i portalen för att läsa orsaken.`);
  // Den intagsansvariges notis om beställningen är inte längre aktuell (0041).
  await settleNewOrderNotices(ctx, c.id);
  return ok({});
});

// ---------------------------------------------------------------- case.update
handleCommand(caseUpdate, { roles: ["samordnare", "avtalsansvarig", "coach", ...CUSTOMER_ROLES] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  const keys = Object.keys(p.patch) as (keyof CasePatch)[];
  if (isCustomerRole(ctx.actor.role) && keys.some((k) => !(CUSTOMER_PATCH_FIELDS as readonly string[]).includes(k))) {
    return fail("forbidden", "Du kan bara ändra dina kontaktuppgifter i beställningen.");
  }
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  // Beställarens enhet räknas i statistiken (anvisande enhet) – aldrig något som ser ut som ett personnummer.
  if (p.patch.referrerUnit && looksLikePnr(p.patch.referrerUnit)) return fail("unit", UNIT_PNR);
  if (p.patch.purchaseOrderNumber) {
    const { cfg } = await contractOf(ctx, c.contractId);
    const err = poNumberError(p.patch.purchaseOrderNumber, cfg);
    if (err) return fail("po_number", err);
  }
  const changed: Partial<Case> = {};
  for (const k of keys) {
    const v = p.patch[k];
    if (JSON.stringify(c[k]) !== JSON.stringify(v)) (changed as Record<string, unknown>)[k] = v;
  }
  const fields = Object.keys(changed);
  if (fields.length) await ctx.repo.table("cases").update(c.id, changed);
  await ctx.audit({ action: "case.updated", entity: "case", entityId: c.id, contractId: c.contractId, details: { fields } });
  return ok({ changed: fields });
});

// ---------------------------------------------------------------- case.setBuyerRef
handleCommand(caseSetBuyerRef, { roles: ["ekonom", "samordnare", "avtalsansvarig"] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const ref = p.reference.trim();
  const { cfg } = await contractOf(ctx, c.contractId);
  const err = buyerRefError(ref, cfg);
  if (err) return fail("buyer_ref", err);
  await ctx.repo.table("cases").update(c.id, { buyerReference: ref });
  await ctx.audit({ action: "case.buyer_reference_changed", entity: "case", entityId: c.id, contractId: c.contractId, details: { from: c.buyerReference, to: ref, source: p.source ?? "" } });
  return ok({});
});

// ---------------------------------------------------------------- case.bookFirstMeeting
/**
 * Omfattningen räknad från en startdag (beslut 7, 2026-10-08 – slutdatumet räknas från första mötet): 6 eller 12 månader ur
 * avtalet via orderPeriodFrom; "annan tidsperiod" behåller kommunens slutdatum men räknar om veckorna; en äldre beställning i
 * veckor slutar fredagen i sista veckan. Tomt när beställningen saknar omfattning (den väljs vid accept).
 */
function periodFromStart(cfg: OperationalConfig, c: Case, start: string): { ok: true; patch: Partial<Case> } | { ok: false; message: string } {
  if (c.orderPeriodMonths != null) {
    const r = orderPeriodFrom(cfg, start, { orderPeriodMonths: c.orderPeriodMonths });
    if (!r.ok) return r;
    const v = r.value;
    return v ? { ok: true, patch: { plannedEnd: v.plannedEnd, plannedWeeks: v.plannedWeeks, orderValueWeeks: v.plannedWeeks } } : { ok: true, patch: {} };
  }
  if (c.orderPeriodReason && c.plannedEnd) {
    if (c.plannedEnd <= start) return { ok: false, message: "Mötet ligger efter beställningens slutdatum. Ändra omfattningen i ärendet först." };
    const weeks = billableWeekCount(start, c.plannedEnd);
    return { ok: true, patch: { plannedWeeks: weeks, orderValueWeeks: weeks } };
  }
  if (c.plannedWeeks) return { ok: true, patch: { plannedEnd: addDays(monday(start), (c.plannedWeeks - 1) * 7 + 4) } };
  return { ok: true, patch: {} };
}

/**
 * Den senaste levererade orderbekräftelsen i ärendet – den som en flytt av första mötet ersätter – eller null. Den fryses FÖRE
 * ändringen av ärendet (bästa försök, som vid leverans), så att den behåller det slutdatum och det möte den lovade. Delas av
 * ombokningen (arenden.caseBookFirstMeeting) och starten före det bokade mötet (arenden.caseStart, Karims beslut 2026-11-09).
 */
async function freezeCurrentConfirmation(ctx: Ctx, caseId: string): Promise<Report | null> {
  const previous = (await ctx.repo.table("reports").list({ caseId, kind: "order_confirmation" })).filter(deliveredOk).sort(by("version", -1))[0] ?? null;
  if (previous) {
    try {
      await freezeReport(ctx, previous.id);
    } catch (e) {
      console.error("orderbekräftelse: frysningen av den ersatta versionen misslyckades", previous.id, e instanceof Error ? e.name : typeof e);
    }
  }
  return previous;
}

/**
 * Orderbekräftelsen som kommunen har står kvar när bara mötet flyttas efter att deltagaren inte kom (Karims beslut 2026-11-27):
 * den senaste levererade versionen fryses FÖRE ändringen av ärendet – utan att skickas – så att den visar det ursprungliga mötet,
 * och portalen visar mötet ur den tills insatsen startar (confirmationMeetingAt). Till skillnad från freezeCurrentConfirmation är
 * frysningen ett villkor: går den inte returneras false och ingenting ändras (annars skulle orderbekräftelsen, som byggs ur
 * ärendet tills den är fryst, visa det flyttade mötet). En ögonblicksbild från före beslutet saknar mötets datum och tid: den får
 * ärendets möte nu, som den visar (varje tidigare flytt av mötet gav en ny version). ctx.system: frysningen är ett systemsteg.
 */
async function keepConfirmation(ctx: Ctx, c: Case): Promise<boolean> {
  const previous = (await ctx.repo.table("reports").list({ caseId: c.id, kind: "order_confirmation" })).filter(deliveredOk).sort(by("version", -1))[0] ?? null;
  if (!previous) return true;
  try {
    if (!hasSnapshot(previous)) await freezeReport(ctx, previous.id);
    const r = await ctx.system.table("reports").get(previous.id);
    if (!r || !hasSnapshot(r)) return false;
    if (confirmationMeetingAt(r) === undefined) {
      await ctx.system.table("reports").update(r.id, { snapshot: { ...r.snapshot!, model: { ...(r.snapshot!.model as object), firstMeetingAt: c.firstMeetingAt } } });
    }
    return true;
  } catch (e) {
    console.error("orderbekräftelse: frysningen före ombokningen misslyckades", previous.id, e instanceof Error ? e.name : typeof e);
    return false;
  }
}
const KEEP_CONFIRMATION_FAILED = "Orderbekräftelsen kunde inte sparas. Försök igen – inget har ändrats.";

/**
 * Planerat startdatum när bara mötet flyttas efter en registrering (Karims beslut 2026-11-27): saknas det i ärendet sätts det till
 * dagen för det nuvarande mötet – samma dag som orderbekräftelsen (ombokningen innan dess gav en ny version) – så att faktureringen
 * från planerat startdatum (plannedStartOf i src/core/billing.ts, annars första mötets dag) inte följer med det flyttade mötet.
 */
const keptPlannedStart = (c: Case): Partial<Case> => (c.plannedStart == null && c.firstMeetingAt ? { plannedStart: dayOf(c.firstMeetingAt) } : {});

/**
 * Kommunen får en ny version av orderbekräftelsen när första mötet har flyttats (ärendet är redan ändrat): den nya versionen
 * levereras i portalen, den gamla märks ersatt, loggen får report.delivered och handläggaren ett mejl med bara ärendenummer och
 * länk – orderbekräftelsen visar alltid det möte och det slutdatum som gäller.
 */
async function deliverUpdatedConfirmation(ctx: Ctx, c: Case, previous: Report, now: LocalDateTime): Promise<Report> {
  const today = dayOf(now);
  const nr = newReport({
    id: ctx.newId("rep"), contractId: c.contractId, caseId: c.id, kind: "order_confirmation", periodStart: today, periodEnd: today, status: "delivered",
    dueAt: previous.dueAt, version: previous.version + 1, previousId: previous.id, approvedBy: ctx.actor.userId, approvedAt: now, deliveredAt: now,
    deliveredTo: c.referrerId ? [c.referrerId] : previous.deliveredTo,
  });
  await ctx.repo.table("reports").insert(nr);
  await ctx.repo.table("reports").update(previous.id, { superseded: true, supersededAt: now, supersededBy: nr.id });
  await ctx.audit({
    action: "report.delivered", entity: "report", entityId: nr.id, contractId: c.contractId,
    details: { kind: "order_confirmation", channel: "portal", version: nr.version, reason: "first_meeting_rebooked", previous: previous.id },
  });
  await notifyReferrer(ctx, c, "orderbekraftelse", `Orderbekräftelsen för ärende ${c.caseNumber} är uppdaterad – logga in i portalen för att läsa. Första mötet och planerat slut framgår där.`);
  return nr;
}

// Bokning och ombokning av första mötet. Slutdatumet räknas om från mötesdagen (beslut 7, 2026-10-08). Bokas mötet om efter
// att orderbekräftelsen levererats får kommunen en ny version av orderbekräftelsen (den gamla märks ersatt) och ett mejl med
// bara ärendenummer och länk – orderbekräftelsen visar alltid det slutdatum som gäller.
// Coachen bokar ett nytt första möte bara när deltagaren inte kom till det bokade (Karims beslut 2026-11-09): ett bekräftat ärende
// utan startdatum där det är registrerat för ärendets nuvarande första möte – efter varje registrering. Annars bokar samordnaren och
// avtalsansvarig, som förut.
// Efter en registrering i ärendet (Karims beslut 2026-11-27, rebookAfterNoShow – för alla roller): bara mötet flyttas. Planerat
// startdatum, planerat slut och omfattningen står kvar som i orderbekräftelsen, och kommunen får ingenting – ingen ny version, inget
// mejl, inget i portalen. Orderbekräftelsen fryses först (keepConfirmation), och mötet får inte ligga efter planerat slut.
// För alla roller (firstMeetingBookingProblem – samma regel som dialogen): en tid som inte har passerat, inte före beställningens dag,
// en annan tid än det bokade mötet, inte en tid som redan är registrerad i ärendet (starten nekas på ett registrerat möte och samma
// möte registreras en gång – annars gick insatsen varken att starta eller registrera) och en arbetsdag. Annars skulle en ombokning till samma tid skicka orderbekräftelse och kallelse
// igen, och ett möte före beställningen flytta planerat slut och faktureringen bakåt.
handleCommand(caseBookFirstMeeting, { roles: [...MANAGERS, "coach"] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  const person = await ctx.repo.table("persons").get(c.personId);
  if (!person) return fail("forbidden", NO_EDIT);
  const noShows = await ctx.repo.table("first_meeting_no_shows").pick(["caseId", "meetingAt"], { caseId: c.id });
  if (ctx.actor.role === "coach" && !(noShowOpen(c) && currentNoShow(c, noShows))) {
    return fail("forbidden", "Första mötet bokas av samordnaren. Kom deltagaren inte till mötet? Registrera det först med Deltagaren kom inte – sedan kan du boka ett nytt första möte.");
  }
  const now = ctx.now();
  const booking = firstMeetingBookingProblem(c, p.at, now, registeredMeetings(c, noShows));
  if (booking) return fail(booking.code, booking.text);
  if (rebookAfterNoShow(c, noShows)) {
    if (c.plannedEnd && dayOf(p.at) > c.plannedEnd) return fail("after_end", "Mötet ligger efter planerat slut.");
    if (!(await keepConfirmation(ctx, c))) return fail("confirmation", KEEP_CONFIRMATION_FAILED);
    const moved = await ctx.repo.table("cases").update(c.id, { firstMeetingAt: p.at, ...keptPlannedStart(c) });
    await ctx.audit({ action: "case.first_meeting_booked", entity: "case", entityId: c.id, contractId: c.contractId, details: { at: p.at, rebooked: true, reason: "after_no_show" } });
    const invitation = await sendMeetingInvitation(ctx, moved, p.at);
    return ok({ invitation: invitation.summary });
  }
  const { cfg } = await contractOf(ctx, c.contractId);
  const day = dayOf(p.at);
  const period = periodFromStart(cfg, c, day);
  if (!period.ok) return fail("order_period", period.message);
  // Planerat startdatum flyttas till det nya mötets dag. Med fakturering från planerat startdatum (Karims beslut 2026-11-25) nekas
  // ombokningen när en månad som den rör är fakturerad eller godkänd – samma spärr som Ändra startdatum och tidig start.
  const months = rebookBillingMonths(c, day, { now, cfg });
  const billingLock = rebookBillingProblem(c, day, months, await billingForMonths(ctx, c, months));
  if (billingLock) return fail(billingLock.code, billingLock.text);
  const rebooked = !!c.firstMeetingAt;
  // Den senaste levererade orderbekräftelsen ersätts av en ny version. Den gamla fryses FÖRE ändringen av ärendet.
  const previous = await freezeCurrentConfirmation(ctx, c.id);
  const updated = await ctx.repo.table("cases").update(c.id, { firstMeetingAt: p.at, plannedStart: day, ...period.patch });
  await ctx.audit({
    action: "case.first_meeting_booked", entity: "case", entityId: c.id, contractId: c.contractId,
    details: { at: p.at, rebooked, plannedEnd: updated.plannedEnd, plannedWeeks: updated.plannedWeeks },
  });
  if (previous) await deliverUpdatedConfirmation(ctx, c, previous, now);
  const invitation = await sendMeetingInvitation(ctx, updated, p.at);
  return ok({ invitation: invitation.summary });
});

// ---------------------------------------------------------------- case.changeCoach
handleCommand(caseChangeCoach, { roles: MANAGERS }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  const reason = p.reason.trim();
  if (!reason) return fail("reason", "Skriv orsaken till bytet. Den sparas i historiken.");
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  if (!(await hasRoleIn(ctx, p.toCoachId, c.contractId, ["coach"]))) return fail("coach", "Välj ny huvudcoach.");
  const from = c.leadCoachId;
  const now = ctx.now();
  const updated = await ctx.repo.table("cases").update(c.id, { leadCoachId: p.toCoachId });
  // Teamet: ny huvudcoach först; den tidigare huvudcoachen lämnar teamet (som i prototypen).
  const teamTable = ctx.repo.table("case_team");
  for (const t of await teamTable.list({ caseId: c.id })) if (t.role === "lead_coach" || t.userId === p.toCoachId) await teamTable.remove(t.id);
  await teamTable.insert({ id: `${c.id}:${p.toCoachId}`, caseId: c.id, userId: p.toCoachId, role: "lead_coach" });
  await addHistory(ctx, { caseId: c.id, fromStatus: c.status, toStatus: c.status, fromCoach: from, toCoach: p.toCoachId, reason, customerNotifiedAt: now });
  await ctx.audit({ action: "case.coach_changed", entity: "case", entityId: c.id, contractId: c.contractId, details: { from, to: p.toCoachId, reason } });
  const { contract } = await contractOf(ctx, c.contractId);
  await notifyAssignment(ctx, updated, p.toCoachId, "lead_coach", await orgSettingsFor(ctx, contract));
  await notifyReferrer(ctx, c, "coachbyte", `Ärende ${c.caseNumber} har fått ny huvudcoach. Logga in i portalen för att se vem.`);
  return ok({});
});

// ---------------------------------------------------------------- case.start, veckoplan, tillfällen och team (beslut 2026-10-08, skarp drift)
// I skarp drift blev ett ärende aldrig "Pågår": ingen hanterare satte status active eller startdatum och inga tillfällen
// skapades – bara testdatat gjorde det. Här startar huvudcoachen, samordnaren eller avtalsansvarig insatsen efter första
// mötet: startdatum, status, tillfällen enligt veckoplanen, statushistorik och logg.
const START_ROLES: readonly Role[] = ["coach", "samordnare", "avtalsansvarig"];
const NO_START = "Insatsen kan startas när avropet är accepterat.";
const toActivity = (ctx: Ctx, caseId: string, r: PlannedActivity): Activity => ({ id: ctx.newId("a"), caseId, kind: r.kind, startsAt: r.startsAt, durationMin: r.durationMin, location: r.location, note: "", groupActivityId: null, inviteSource: "manual" });
/** Planen i loggen: bara dag, tid och typ – inga personuppgifter. */
const planKeys = (plan: readonly WeekPlanRow[]) => plan.map((r) => `${WEEKDAYS[r.weekday]} ${r.time} ${r.kind}`);
const isPlanKind = (k: string) => (WEEK_PLAN_KINDS as readonly string[]).includes(k);

handleCommand(caseStart, { roles: START_ROLES }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  if (c.status === "active" || c.status === "paused") return fail("wrong_status", "Insatsen har redan startat.");
  if (c.status !== "confirmed") return fail("wrong_status", NO_START);
  if (!c.firstMeetingAt) return fail("no_meeting", "Boka första mötet innan insatsen startar.");
  // Deltagaren kom inte till första mötet (Karims beslut 2026-11-09): insatsen startas inte på det mötet – först när ett nytt
  // första möte är bokat (samma regel som triggern cases_start_date_no_show_guard, 0040). Sedan gäller den vanliga regeln nedan.
  const noShows = await ctx.repo.table("first_meeting_no_shows").pick(["caseId", "meetingAt", "registeredAt"], { caseId: c.id });
  const cur = currentNoShow(c, noShows);
  if (cur) return fail("no_show", noShowStartText(cur));
  // Efter en registrering (Karims beslut 2026-11-27): kommunen behåller orderbekräftelsen – en tidig start flyttar bara mötet.
  const afterNoShow = rebookAfterNoShow(c, noShows);
  const now = ctx.now();
  // Deltagaren kom före det bokade första mötet (Karims beslut 2026-11-09): startdatumet får ligga före mötets dag när dagen har
  // varit (eller är i dag), inte ligger före beställningen, är en arbetsdag och inte hör till en fakturerad månad
  // (earlyStartProblem i src/core/early-start.ts). Första mötet flyttas då till startdagen med klockslaget ur dialogen, och
  // planerat slut räknas om från den dagen (periodFromStart – samma som vid en ombokning). Allt prövas innan något skrivs.
  const early = p.startDate < dayOf(c.firstMeetingAt);
  let move: { at: LocalDateTime; patch: Partial<Case> } | null = null;
  if (early) {
    const at = movedMeetingAt(c, p.startDate, p.meetingTime);
    const problem = earlyStartProblem({
      c, startDate: p.startDate, meetingAt: at, today: dayOf(now), noShows, billing: await billingForMonths(ctx, c, earlyStartMonths(c, p.startDate)),
    });
    if (problem) return fail(problem.code, problem.text);
    if (afterNoShow) {
      // Bara mötet flyttas till startdagen: planerat startdatum och planerat slut står kvar som i orderbekräftelsen.
      move = { at, patch: { firstMeetingAt: at, ...keptPlannedStart(c) } };
    } else {
      const { cfg } = await contractOf(ctx, c.contractId);
      const period = periodFromStart(cfg, c, p.startDate);
      if (!period.ok) return fail("order_period", period.message);
      move = { at, patch: { firstMeetingAt: at, plannedStart: p.startDate, ...period.patch } };
    }
  }
  const end = move?.patch.plannedEnd ?? c.plannedEnd;
  if (!end || end < p.startDate) return fail("no_end", "Ärendet saknar ett planerat slut efter startdatumet. Rätta omfattningen i beställningen först.");
  const plan = normalizePlan(p.plan);
  if (!plan.length) return fail("plan", "Välj minst en dag i veckoplanen.");
  const rows = planActivities(plan, p.startDate, end, { pausedWeeks: c.pausedWeeks });
  const acts = ctx.repo.table("activities");
  // Flyttas första mötet ersätts den senaste levererade orderbekräftelsen av en ny version – den gamla fryses före ändringen. Efter
  // en registrering står orderbekräftelsen kvar: den fryses (ett villkor – annars ändras ingenting) och ersätts inte.
  if (move && afterNoShow && !(await keepConfirmation(ctx, c))) return fail("confirmation", KEEP_CONFIRMATION_FAILED);
  const previous = move && !afterNoShow ? await freezeCurrentConfirmation(ctx, c.id) : null;
  // Tillfällena skrivs före ärendet (ingen transaktion). Kan ärendet inte startas (t.ex. behörigheten eller triggern
  // cases_start_date_guard nekar) tas de som hann skrivas bort igen – annars blir de kvar och dubbleras vid nästa försök.
  // Starten och det flyttade mötet skrivs i en och samma ändring av ärendet: antingen båda eller ingen av dem.
  const inserted: string[] = [];
  const undo = async () => {
    for (const id of inserted) await acts.remove(id).catch(() => undefined);
  };
  const meet = plan.find((r) => r.kind === "möte");
  // Delmålen vid start (Karims beslut 2026-12-02): markeras som skyldiga ärendet innan det startas – avbryts något efter starten
  // gör jobbet steget klart (markStartGoalsPending). Bästa försök; en markering på ett ärende som inte startar gör ingenting.
  await markStartGoalsPending(ctx, c, p.startDate);
  let updated: Case | null;
  try {
    for (const r of rows) {
      const a = toActivity(ctx, c.id, r);
      await acts.insert(a);
      inserted.push(a.id);
    }
    // Bara om ärendet fortfarande är bekräftat (kontroll och skrivning i ett steg): startar två samtidigt går bara den första
    // igenom – annars blev tillfällena dubbla och kommunen fick två nya orderbekräftelser när mötet flyttas.
    updated = await ctx.repo.table("cases").updateIf(c.id, { status: "confirmed" }, {
      status: "active", startDate: p.startDate, meetingDay: meet?.weekday ?? c.meetingDay, meetingTime: meet?.time ?? c.meetingTime,
      phase: c.phase || 1, phaseSince: c.phaseSince ?? p.startDate, ...(move?.patch ?? {}),
    });
  } catch (e) {
    await undo();
    throw e;
  }
  if (!updated) {
    await undo();
    return fail("wrong_status", "Insatsen har redan startats eller ärendet har ändrats under tiden, kanske av en kollega. Ladda om sidan – inget har sparats.");
  }
  if (move) {
    // Samma logg som en ombokning, med orsaken – och ingen kallelse: deltagaren har redan kommit.
    await ctx.audit({
      action: "case.first_meeting_booked", entity: "case", entityId: c.id, contractId: c.contractId,
      details: { at: move.at, rebooked: true, reason: "came_earlier", plannedEnd: updated.plannedEnd, plannedWeeks: updated.plannedWeeks, ...(afterNoShow ? { afterNoShow: true } : {}) },
    });
    if (previous) await deliverUpdatedConfirmation(ctx, c, previous, now);
  }
  await addHistory(ctx, { caseId: c.id, fromStatus: c.status, toStatus: "active", toCoach: c.leadCoachId, reason: "Insatsen startad" });
  await ctx.audit({ action: "case.started", entity: "case", entityId: c.id, contractId: c.contractId, details: { startDate: p.startDate, plannedEnd: end, activities: rows.length, plan: planKeys(plan) } });
  // Avtalets delmål vid start blir Uppnått automatiskt (Karims beslut 2026-12-02: det som gås igenom på första mötet) – systemsteget,
  // bästa försök; ett startdatum efter i dag skjuts upp till dagen (startStartGoals i src/features/_shared/progress-goals.ts).
  await startStartGoals(ctx, c.id);
  // Insatsen pågår: deltagaren bjuds in till kommande aktiviteter för sin nivå och sitt yrkesområde (Karims beslut 2026-10-22).
  await syncAudienceInvites(ctx, { contractId: c.contractId, caseIds: [c.id] });
  return ok({ activities: rows.length, firstActivityAt: rows[0]?.startsAt ?? null, movedMeetingAt: move?.at ?? null, plannedEnd: end, confirmationUpdated: !!previous });
});

handleCommand(caseScheduleChange, { roles: START_ROLES }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  if (c.status !== "active" && c.status !== "paused") return fail("wrong_status", "Veckoplanen kan ändras när insatsen pågår.");
  const now = ctx.now();
  const today = dayOf(now);
  const end = c.endDate ?? c.plannedEnd;
  if (!end || end < today) return fail("no_end", "Insatsens planerade slut har passerat – inga nya tillfällen kan planeras.");
  const plan = normalizePlan(p.plan);
  if (!plan.length) return fail("plan", "Välj minst en dag i veckoplanen.");
  const acts = ctx.repo.table("activities");
  const existing = await acts.list({ caseId: c.id });
  // Platsen står i meddelandet till deltagaren (SMS att skicka) – aldrig ett personnummer (samma kontroll som Ändra tid). Bara en
  // plats som inte redan finns på ärendets tillfällen kontrolleras (granskningen 2026-11-11).
  const places = new Set(existing.map((a) => a.location.trim()));
  if (plan.some((r) => !places.has(r.location) && hasValidPnr(r.location))) return fail("location", PLACE_PNR);
  const registered = new Set((await ctx.repo.table("attendance").list({ caseId: c.id })).map((a) => a.activityId));
  const placements = await ctx.repo.table("placements").list({ caseId: c.id });
  // Framtida tillfällen utan närvaro ersätts. Praktikdagar hör till praktiken och rörs bara om planen själv har praktikdagar.
  // Gruppaktiviteter (group_activity_id) hör till aktiviteten och rörs aldrig här – en deltagare tas bort ur en gruppaktivitet
  // bara i aktivitetsvyn (aktiviteter.taBort, loggad på aktiviteten). Planens tillfällen som krockar med en gruppaktivitet hoppas
  // över, så att deltagaren inte räknas två gånger samma tid.
  // Tillfällen som redan stämmer med den nya planen (dag, tid, typ, längd och plats) ligger kvar som de är – en plan som sparas
  // oförändrad ändrar ingenting (Karims beslut 2026-11-11). Ett tillfälle som fått ny tid med Ändra tid ligger också kvar, och
  // planen lägger inget nytt tillfälle på tiden det flyttades från – annars ångrade Ändra veckoplan flytten.
  // Bara planens rader ersätts (granskningen 2026-11-11, isPlanRow): ett enstaka tillfälle (Lägg till tillfälle) och praktikens
  // dagar ligger kvar, och en andra rad samma veckodag – som redigeraren inte visar – ligger också kvar (hiddenPlanRows).
  const from = c.startDate && c.startDate > today ? c.startDate : today;
  const planned = planActivities(plan, from, end, { pausedWeeks: c.pausedWeeks, notBefore: now });
  const same = (a: { startsAt: string; kind: string; durationMin: number; location: string }) => `${a.startsAt}|${a.kind}|${a.durationMin}|${a.location}`;
  const plannedKeys = new Set(planned.map(same));
  const moved = await movedOrigins(ctx, existing);
  const read = await planContextFor(ctx, c, existing, placements);
  const hidden = hiddenPlanRows(planFromActivities(existing.map((a) => ({ ...a, ...(moved.get(a.id) ?? {}) })), today, read));
  const removable = existing.filter(
    (a) => a.startsAt >= now && !registered.has(a.id) && isPlanRow(a, read) && !plannedKeys.has(same(a)) && !moved.has(a.id) && !hidden.has(activityPlanKey(a)),
  );
  for (const a of removable) await acts.remove(a.id);
  // Öppna uppgifter att ringa deltagaren om ett borttaget tillfälle gäller inte längre (granskningen 2026-11-11).
  if (removable.length) await closeActivityTasks(ctx, c, removable.map((a) => ({ when: a.startsAt, place: a.location })), "Tillfället är borttaget.");
  const kept = new Set(existing.filter((a) => !removable.includes(a)).map((a) => `${a.startsAt}|${a.kind}`));
  const movedFrom = new Set(existing.filter((a) => moved.has(a.id)).map((a) => `${moved.get(a.id)!.startsAt}|${a.kind}`));
  const groupRows = existing.filter((a) => a.groupActivityId);
  // Ett tillfälle som tagits bort för hand (Ta bort) läggs inte tillbaka. Praktikens dagar (praktik.placementCreate ersatte dagens
  // yrkesmoment): planen lägger inget nytt där utom ett möte som inte krockar med praktiken. Praktikdagar aldrig efter praktikens
  // slut (den sista praktikperioden).
  const practice = existing.filter((a) => isPracticeDay(a, read.practice ?? []));
  const practiceDays = new Set(practice.map((a) => dayOf(a.startsAt)));
  const practiceEnd = placements.length ? placements.map((pl) => pl.endsOn ?? end).sort().at(-1)! : null;
  const rows = planned.filter(
    (r) => !kept.has(`${r.startsAt}|${r.kind}`) && !movedFrom.has(`${r.startsAt}|${r.kind}`) && !read.removedSlots.has(`${r.startsAt}|${r.kind}`)
      && !groupRows.some((g) => overlaps(g, r))
      && !(practiceDays.has(dayOf(r.startsAt)) && (r.kind !== "möte" || practice.some((pr) => overlaps(pr, r))))
      && !(r.kind === "praktikdag" && practiceEnd !== null && dayOf(r.startsAt) > practiceEnd),
  );
  for (const r of rows) await acts.insert(toActivity(ctx, c.id, r));
  const meet = plan.find((r) => r.kind === "möte");
  if (meet) await ctx.repo.table("cases").update(c.id, { meetingDay: meet.weekday, meetingTime: meet.time });
  await ctx.audit({ action: "case.schedule_changed", entity: "case", entityId: c.id, contractId: c.contractId, details: { removed: removable.length, added: rows.length, plan: planKeys(plan) } });
  return ok({ removed: removable.length, added: rows.length });
});

handleCommand(activityAdd, { roles: CASE_WORKERS }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (c.status !== "active" && c.status !== "paused") return fail("wrong_status", "Tillfällen kan läggas till när insatsen pågår.");
  if (c.startDate && dayOf(p.startsAt) < c.startDate) return fail("date", `Tillfället kan inte ligga före startdatumet ${fmtDate(c.startDate)}.`);
  // Platsen står i meddelandet till deltagaren (SMS att skicka) – aldrig ett personnummer (samma kontroll som Ändra tid).
  if (hasValidPnr(p.location)) return fail("location", PLACE_PNR);
  if (await ctx.repo.table("activities").first({ caseId: c.id, startsAt: p.startsAt, kind: p.kind })) return fail("duplicate", "Det finns redan ett sådant tillfälle vid den tiden.");
  const id = ctx.newId("a");
  // Skrivningen går via behörigheten (policyn/RLS för activities): alla som arbetar i avtalets ärenden, aldrig skyddade utan namngiven coach.
  // Delmålen som tillfället tränar (Karims beslut 2026-11-11): aktiva delmål i ärendets avtal.
  const progressGoalIds = [...(p.progressGoalIds ?? [])];
  const goalsProblem = await goalTagsCheck(ctx, c.contractId, progressGoalIds);
  if (goalsProblem) return fail("goals", goalsProblem);
  await ctx.repo.table("activities").insert({
    id, caseId: c.id, kind: p.kind, startsAt: p.startsAt, durationMin: p.durationMin, location: p.location.trim(), note: "", groupActivityId: null, inviteSource: "manual",
  });
  // Delmålen står i en egen tabell (activity_progress_goals) – ekonomen läser tillfällena, aldrig delmålen. En andra
  // skrivning: nekas den (ett delmål inaktiverades under tiden, 23514) är tillfället ändå tillagt och loggas – utan delmålen.
  let goalsSaved = true;
  if (progressGoalIds.length) {
    try {
      await setOwnGoalTags(ctx, { id, caseId: c.id }, progressGoalIds);
    } catch (e) {
      goalsSaved = false;
      console.error("lägg till tillfälle: delmålen kunde inte sparas", (e as { code?: unknown; name?: unknown } | null)?.code ?? (e as { name?: unknown } | null)?.name ?? "error", id);
    }
  }
  await ctx.audit({
    action: "activity.added", entity: "activity", entityId: id, contractId: c.contractId,
    details: { caseId: c.id, kind: p.kind, startsAt: p.startsAt, ...(progressGoalIds.length && goalsSaved ? { progressGoalIds } : {}) },
  });
  if (!goalsSaved) return fail("goals", "Tillfället är tillagt, men utan delmål: ett av dem kan inte väljas längre. Välj delmålen med Ändra tid.");
  return ok({ activityId: id });
});

handleCommand(activityRemove, { roles: CASE_WORKERS }, async (ctx, p) => {
  const a = await ctx.repo.table("activities").get(p.activityId);
  if (!a) return fail("not_found", "Tillfället finns inte, eller så har du inte behörighet att se det.");
  const c = await ctx.repo.table("cases").get(a.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (await ctx.repo.table("attendance").first({ activityId: a.id })) return fail("has_attendance", "Tillfället har registrerad närvaro och kan inte tas bort.");
  // Ett tillfälle i en gruppaktivitet tas bort i aktivitetsvyn (aktiviteter.taBort), så att det loggas på aktiviteten.
  if (a.groupActivityId) return fail("group_activity", "Tillfället hör till en gruppaktivitet. Öppna aktiviteten och ta bort deltagaren där.");
  await ctx.repo.table("activities").remove(a.id);
  // Öppna uppgifter att ringa deltagaren om tillfället gäller inte längre (granskningen 2026-11-11).
  await closeActivityTasks(ctx, c, { when: a.startsAt, place: a.location }, "Tillfället är borttaget.");
  await logActivityRemoved(ctx, { contractId: c.contractId, caseId: c.id, activityId: a.id, kind: a.kind, startsAt: a.startsAt });
  return ok({});
});

handleCommand(caseSetTeam, { roles: MANAGERS }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  if (c.status === "closed" || c.status === "declined") return fail("wrong_status", "Teamet kan inte ändras i ett avslutat ärende.");
  const wanted = new Map<string, TeamRole>();
  for (const t of p.team) {
    // Huvudcoachen byts bara med Byt huvudcoach (orsak, historik och notis till kommunen).
    if (t.role === "lead_coach" || t.userId === c.leadCoachId) continue;
    if (wanted.has(t.userId)) return fail("team", "Samma person kan bara ha en roll i teamet.");
    if (!(await canHaveTeamRole(ctx, t.userId, c.contractId, t.role))) return fail("team", "Välj teammedlemmar bland Miljonbemannings personal i avtalet.");
    wanted.set(t.userId, t.role);
  }
  const teamTable = ctx.repo.table("case_team");
  const current = await teamTable.list({ caseId: c.id });
  const currentRole = new Map(current.map((t) => [t.userId, t.role]));
  const removed: string[] = [];
  const added: { userId: string; role: TeamRole }[] = [];
  for (const t of current) {
    if (t.role === "lead_coach" || wanted.get(t.userId) === t.role) continue;
    await teamTable.remove(t.id);
    if (!wanted.has(t.userId)) removed.push(t.userId);
  }
  for (const [userId, role] of wanted) {
    if (currentRole.get(userId) === role) continue;
    await teamTable.insert({ id: `${c.id}:${userId}`, caseId: c.id, userId, role });
    added.push({ userId, role });
  }
  await ctx.audit({ action: "case.team_changed", entity: "case", entityId: c.id, contractId: c.contractId, details: { added: added.map((a) => `${a.userId}:${a.role}`), removed } });
  // Nya medlemmar får samma notis som vid accept (bara ärendenummer). Den som bara bytt roll får ingen ny notis.
  const newUsers = added.filter((a) => !currentRole.has(a.userId));
  if (newUsers.length) {
    const { contract } = await contractOf(ctx, c.contractId);
    const settings = await orgSettingsFor(ctx, contract);
    for (const a of newUsers) await notifyAssignment(ctx, c, a.userId, a.role, settings);
  }
  return ok({ added: added.length, removed: removed.length });
});

// ---------------------------------------------------------------- case.close
handleCommand(caseClose, { roles: ["coach"] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  if (!p.endDate || !p.endReason) return fail("missing", "Välj datum och orsak för avslutet.");
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  if (c.status === "closed" || c.status === "declined") return fail("wrong_status", "Insatsen är redan avslutad.");
  const { cfg } = await contractOf(ctx, c.contractId);
  // Resultatklass enligt avtalets resultatdefinition. Tills nämnarens undantag är fastställda gäller det preliminära.
  const excluded = isUnset(cfg.result.excludedFromDenominator) ? cfg.result.prototypeExcluded ?? [] : cfg.result.excludedFromDenominator;
  const resultClass: ResultClass = cfg.result.countsAsResult.includes(p.endReason) ? "result" : excluded.includes(p.endReason) ? "excluded" : "no_result";
  const now = ctx.now();
  await ctx.repo.table("cases").update(c.id, {
    status: "closed", endDate: p.endDate, endReason: p.endReason, closedAt: now, resultClass, resultVerifiedAt: resultClass === "result" && p.verified ? now : null,
  });
  await addHistory(ctx, { caseId: c.id, fromStatus: c.status, toStatus: "closed", reason: p.endReason });
  // Utkast till slutrapport (SPEC §7.8). Förfallotiden är preliminär så länge avtalets regel är ATT_FASTSTÄLLA. Ett ärende som
  // avslutas innan det startade (deltagaren kom aldrig) har inget startdatum – perioden är då avslutsdagen (fynd 5, 2026-10-08).
  const rep = newReport({
    id: ctx.newId("rep"), contractId: c.contractId, caseId: c.id, kind: "final", periodStart: c.startDate ?? p.endDate, periodEnd: p.endDate, status: "draft",
    dueAt: finalReportDueAt(cfg, p.endDate), provisionalDue: isProvisionalDue(cfg, "final"),
  });
  await ctx.repo.table("reports").insert(rep);
  // Exit-pulsmätning – aldrig vid skyddade personuppgifter (vilande spärr sedan 2026-10-07, inga SMS eller mejl till deltagaren).
  const person = await ctx.repo.table("persons").get(c.personId);
  if (person && !person.protectedIdentity && cfg.pulse.occasions.includes("exit")) {
    await ctx.repo.table("pulse_invites").insert({
      id: ctx.newId("pi"), caseId: c.id, tokenHash: null, channel: person.preferredContact === "email" ? "email" : "sms", language: "sv", occasion: "exit",
      sentAt: now, expiresAt: addDays(now, 7), usedAt: null,
    });
  }
  await ctx.audit({ action: "case.closed", entity: "case", entityId: c.id, contractId: c.contractId, details: { endReason: p.endReason, resultClass } });
  // En beställning som avslutas utan att ha tagits emot väntar inte längre på svar: den intagsansvariges notis om den är inte
  // längre aktuell (0041) – som när beställningen tas emot eller avböjs.
  if (isOpenOrder(c)) await settleNewOrderNotices(ctx, c.id);
  // Avslutad: kommande aktiviteter som målgruppen (nivån eller yrkesområdet) bjöd in till tas bort – utan registrerad närvaro.
  await syncAudienceInvites(ctx, { contractId: c.contractId, caseIds: [c.id] });
  return ok({ reportId: rep.id, resultClass });
});

// ---------------------------------------------------------------- message.send
handleCommand(messageSend, { roles: [...CASE_WORKERS, ...CUSTOMER_ROLES] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  const fromCustomer = isCustomerRole(ctx.actor.role);
  // Från kommunen skriver bara handläggaren som beställde insatsen (prototypens canWrite).
  if (fromCustomer && c.referrerId !== ctx.actor.userId) return fail("forbidden", "Meddelanden om deltagaren skickas av handläggaren som beställde insatsen.");
  const body = p.body.trim();
  if (!body) return fail("empty", "Skriv ett meddelande först.");
  const now = ctx.now();
  const id = ctx.newId("msg");
  await ctx.repo.table("messages").insert({ id, caseId: c.id, senderId: ctx.actor.userId, body, createdAt: now, readBy: [], readAt: null, kind: null });
  const mailText = `Du har ett nytt meddelande om ärende ${c.caseNumber} – logga in för att läsa.`;
  if (!fromCustomer) {
    await notifyReferrer(ctx, c, "nytt_meddelande", mailText);
  } else if (c.leadCoachId) {
    // ctx.system: notisen går till huvudcoachen (en annan användare) – user_notifications skrivs bara av systemet.
    const coach = await ctx.system.table("profiles").get(c.leadCoachId);
    if (coach) {
      await ctx.system.table("user_notifications").insert({
        id: ctx.newId("un"), recipientId: coach.id, kind: "message", caseId: c.id, createdAt: now, channels: ["app", "email"],
        title: "Nytt meddelande från kommunen", body: `Nytt säkert meddelande om ${c.caseNumber}. Läs och svara i ärendets flik Meddelanden.`, emailBody: mailText,
      });
      await ctx.notify({ channel: "email", to: coach.email, template: "nytt_meddelande", body: mailText, caseId: c.id });
    }
  }
  await ctx.audit({ action: "message.sent", entity: "case", entityId: c.id, contractId: c.contractId, details: {} });
  return ok({ messageId: id });
});

// ---------------------------------------------------------------- message.read (tyst)
handleCommand(
  messageRead,
  { roles: ["samordnare", "avtalsansvarig", "coach", "handledare", "chef", "admin", ...CUSTOMER_ROLES], silent: true },
  async (ctx, p) => {
    const c = await ctx.repo.table("cases").get(p.caseId);
    if (!c) return fail("not_found", NOT_FOUND);
    const me = ctx.actor.userId;
    // Läskvitto bara från den som arbetar i ärendet eller beställande handläggare (också enhetschefen i sina egna beställningar,
    // Karims beslut 2026-12-02). Chef och admin – och enhetschefen i andras beställningar – läser utan kvitto.
    const marks = CASE_WORKERS.includes(ctx.actor.role) || (isCustomerRole(ctx.actor.role) && c.referrerId === me);
    if (!marks) return ok({ marked: 0 });
    const now = ctx.now();
    let marked = 0;
    // Ett meddelande (texten fälldes ut i tidslinjen) eller alla i ärendet (fliken Meddelanden).
    for (const m of await ctx.repo.table("messages").list({ caseId: c.id, ...(p.messageId ? { id: p.messageId } : {}) })) {
      if (m.senderId === me || m.readBy.includes(me)) continue;
      await ctx.repo.table("messages").update(m.id, { readBy: [...m.readBy, me], readAt: m.readAt ?? now });
      marked++;
    }
    return ok({ marked });
  },
);

// ---------------------------------------------------------------- consent.set
handleCommand(consentSet, { roles: ["samordnare", "avtalsansvarig", "coach"] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  const person = await ctx.repo.table("persons").get(c.personId);
  // Skyddade personuppgifter (vilande spärr sedan 2026-10-07): ingen inspelning och ingen AI – samtycke kan inte registreras.
  if (!person || person.protectedIdentity) return fail("protected", "Samtycke kan inte registreras för skyddade personuppgifter.");
  if (!(await canEditCase(ctx, c))) return fail("forbidden", NO_EDIT);
  const now = ctx.now();
  const consents = ctx.repo.table("consents");
  if (p.value === "given") {
    await consents.insert({
      id: ctx.newId("cons"), personId: c.personId, caseId: c.id, kind: "recording_and_ai", textVersion: CONSENT_TEXT_VERSION, givenAt: now, declinedAt: null,
      informedBy: ctx.actor.userId, language: p.language || "lättläst svenska", revokedAt: null,
    });
  } else if (p.value === "declined") {
    await consents.insert({
      id: ctx.newId("cons"), personId: c.personId, caseId: c.id, kind: "recording_and_ai", textVersion: CONSENT_TEXT_VERSION, givenAt: null, declinedAt: now,
      informedBy: ctx.actor.userId, language: null, revokedAt: null,
    });
  } else {
    const cur = consentOf({ consents: await consents.list({ caseId: c.id }) }, c.id);
    if (cur) await consents.update(cur.id, { revokedAt: now });
  }
  await ctx.repo.table("cases").update(c.id, { aiConsentStatus: p.value });
  await ctx.audit({ action: `consent.${p.value}`, entity: "consent", entityId: c.id, contractId: c.contractId, details: { caseId: c.id } });
  // Utan samtycke till AI (återkallat eller avböjt) står inget kvar som AI-utkastet fyllt i och som coachen inte rört: nivåer och
  // observationer blir automatiska igen, och sammanfattningen och planens planerade aktiviteter förifyllnaden utan AI (texten ur
  // godkända uppgifter och förra månadens plan), i månadsbedömningar som inte är godkända (revertAiFill – granskningen av Karims beslut
  // 2026-12-02). Villkorat på version och status: en samtidig sparning vinner, och godkännandet stoppar då det som står kvar
  // (ai_without_consent i coach.assessmentSave) tills coachen ändrat det.
  // Planen skrivs först, villkorad på AI:s text (granskningen 2026-12-03): märkningen "ai" på planerade aktiviteter tas bara bort när
  // texten faktiskt är återställd. Går planen inte att skriva står märkningen kvar – godkännandet stoppas (aldrig AI-text utan märkning).
  if (p.value !== "given") {
    const table = ctx.repo.table("monthly_assessments");
    const plans = ctx.repo.table("monthly_plans");
    const open = await table.list({ caseId: c.id, status: { neq: "approved" } });
    const cfg = open.length ? (await contractOf(ctx, c.contractId)).cfg : null;
    for (const ma of open) {
      const planRow = await plans.first({ caseId: c.id, month: ma.month });
      const plan = planRow && planRow.status !== "approved" ? planFieldsOf(planRow) : null;
      const fallback = cfg ? await loadPrefill(ctx.repo, c, ma.month, cfg, now) : null;
      let r = revertAiFill(ma, plan, fallback);
      if (!r.changed) continue;
      let planDone = false;
      if (planRow && r.planReverted && r.plan) {
        planDone = !!(await plans.updateIf(planRow.id, { plannedActivities: planRow.plannedActivities }, { plannedActivities: r.plan.plannedActivities }).catch(() => null));
        // Planen ändrades samtidigt eller fick inte skrivas: utan planen – dess märkning står kvar.
        if (!planDone) r = revertAiFill(ma, null, fallback);
      }
      const patch = { areas: r.ma.areas, summary: r.ma.summary, prefill: r.ma.prefill, version: ma.version + 1 };
      // Missar bedömningen villkoret (en samtidig sparning) står dess märkningar kvar och stoppar godkännandet; en återställd plan loggas ändå.
      const written = r.changed && !!(await table.updateIf(ma.id, { version: ma.version, status: ma.status }, patch));
      if (!written && !planDone) continue;
      const done = written ? r : { levels: [], observations: [], summaryReverted: false };
      const count = done.levels.length + done.observations.length + (done.summaryReverted ? 1 : 0) + (planDone ? 1 : 0);
      await ctx.audit({
        action: "assessment.ai_reverted", entity: "monthly_assessment", entityId: ma.id, contractId: c.contractId,
        details: {
          caseId: c.id, month: ma.month, levels: done.levels, observations: done.observations, summary: done.summaryReverted ? 1 : 0, plan: planDone ? 1 : 0, count,
          consent: p.value,
        },
      });
    }
  }
  return ok({});
});

// ================================================================ Skärmarna (prototypens views/arenden.js)
// Frågorna läser via ctx.repo (policyn/RLS avgör vad rollen ser). ctx.system används bara för uppslag som behörigheten
// bygger på (samma som policyns security definer-uppslag: skyddad person, team, handläggarens enhet, avtalets synlighet)
// och för att se om ett ärende finns när rollen saknar åtkomst (så att nekade försök kan loggas). Inga personuppgifter
// lämnas ut via ctx.system.

/** Rollerna som når ärendelistan och deltagarkortet (prototypens CASE_ROLES). */
const CASE_ROLES: readonly Role[] = ["samordnare", "avtalsansvarig", "coach", "handledare", "chef", "admin"];
/** Chef och systemadmin läser bara. */
const READ_ONLY: readonly Role[] = ["chef", "admin"];
/** Flaggor som coach och handledare aldrig ser (eskaleringar till chef, lågt pulsbetyg). */
const HIDE_FOR_TEAM: readonly AlertKind[] = ["no_progress_escalated", "pulse_low"];
const SEV_RANK: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };
/** Händelser som räknas som arbetsgivarkontakter (prototypens CONTACT_KINDS). */
const CONTACT_KINDS: readonly OutcomeEventKind[] = ["intervju_arbetsgivarkontakt", "arbetserbjudande", "praktik_startad", "arbete_paborjat"];
/** Revisionsloggens rena visningar – egna visningar är brus i coachens logg. */
const VIEW_ACTIONS = ["case.view", "case.view_denied", "report.view", "transcript.view", "voice_note.view", "group_activity.view", "monthly_overview.viewed", "monthly_overview.downloaded"];

const isManager = (role: Role) => role === "samordnare" || role === "avtalsansvarig";
const cap = (s: string | null | undefined) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");
const clip = (s: string | null | undefined, n = 90) => (!s ? "" : s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Datum utan år om det är innevarande år (prototypens fd). */
const fd = (s: string | null | undefined, today: string) => (!s ? "–" : String(s).slice(0, 4) === today.slice(0, 4) ? fmtDateShort(s) : fmtDate(s));
const summary = (s: AttendanceStats): AttendanceSummary => ({
  planned: s.planned, present: s.present, late: s.late, absentValid: s.absentValid, absentInvalid: s.absentInvalid, unregistered: s.unregistered, rate: s.rate,
});
const activityView = (a: Activity) => ({ id: a.id, kind: a.kind, startsAt: a.startsAt, location: a.location });
/** De fyra senaste hela ISO-veckorna (prototypens last4Weeks). */
function last4Weeks(today: string) {
  const from = addDays(monday(today), -28);
  const to = addDays(monday(today), -1);
  return { from, to, label: `v. ${isoWeek(from).week}–${isoWeek(to).week}` };
}

/** Avtalets driftkonfiguration och domänmiljön (klocka, interna regler). */
async function envFor(ctx: Ctx, contractId: string): Promise<{ contract: Contract; cfg: OperationalConfig; env: DomainEnv }> {
  const { contract, cfg } = await contractOf(ctx, contractId);
  return { contract, cfg, env: domainEnv(contract, await orgSettingsFor(ctx, contract), ctx.now()) };
}

/**
 * Uppslagen som behörigheten bygger på för ärendena (skyddad person, team, handläggarens enhet, avtalets synlighet).
 * ctx.system: samma uppslag som policyn gör utan filter (security definer i Postgres). Bara flaggor och id:n används.
 */
async function accessSourceFor(ctx: Ctx, cases: readonly Pick<Case, "id" | "personId" | "referrerId" | "contractId">[]): Promise<AccessSource> {
  const personIds = [...new Set(cases.map((c) => c.personId))];
  const caseIds = cases.map((c) => c.id);
  const referrerIds = [...new Set(cases.map((c) => c.referrerId).filter((x): x is string => !!x))];
  const contractIds = [...new Set(cases.map((c) => c.contractId))];
  const [persons, team, profiles, contracts] = await Promise.all([
    personIds.length ? ctx.system.table("persons").list({ id: { in: personIds } }) : [],
    caseIds.length ? ctx.system.table("case_team").list({ caseId: { in: caseIds } }) : [],
    referrerIds.length ? ctx.system.table("profiles").list({ id: { in: referrerIds } }) : [],
    contractIds.length ? ctx.system.table("contracts").list({ id: { in: contractIds } }) : [],
  ]);
  // Bara flaggan för skyddade personuppgifter, teamets id:n, handläggarens enhet och avtalets konfiguration används.
  const prot = new Map(persons.map((p) => [p.id, p.protectedIdentity]));
  const teamIds = groupedBy(team, "caseId", (t) => t.caseId);
  const profs = byId(profiles);
  const ks = byId(contracts);
  return {
    person: (id) => (prot.has(id) ? { protectedIdentity: !!prot.get(id) } : undefined),
    teamUserIds: (caseId) => (teamIds.get(caseId) ?? []).map((t) => t.userId),
    profile: (id) => profs.get(id),
    contract: (id) => ks.get(id),
  };
}

/** Flaggor för rollen (prototypens alertsFor): coach och handledare ser aldrig eskaleringar till chef. */
function flagsFor(db: AlertDb, ctx: Ctx, env: DomainEnv): AlertItem[] {
  const role = ctx.actor.role;
  // Begränsade testare: inga flaggor om ofakturerat (belopp) eller interna mål (src/api/tester-access.ts).
  const xs = alerts(db, { role, personaId: ctx.actor.userId, hideCommercial: hidesCommercial(ctx.actor) }, env);
  return role === "coach" || role === "handledare" ? xs.filter((a) => !HIDE_FOR_TEAM.includes(a.kind)) : xs;
}
/**
 * "Fastnat i fas n" i kortets huvud, med kvitteringen från Min vecka eller listan (alert_acks, samma nyckel som flaggan:
 * stuck:<ärende>:<fas>). Utan kvitteringen såg det ut som att kvitteringen inte tog: flaggraden försvann men taggen stod kvar.
 */
function stuckWithAck(c: Case, db: Pick<Db, "check_ins" | "placements" | "alert_acks" | "profiles">, env: DomainEnv): CaseCard["stuck"] {
  const s = stuck(c, db, env);
  if (!s) return null;
  const ack = db.alert_acks.find((a) => a.alertKey === `stuck:${c.id}:${c.phase}`) ?? null;
  return { ...s, acked: ack ? { byName: personName(db.profiles, ack.acknowledgedBy), at: ack.acknowledgedAt } : null };
}
function flagView(a: AlertItem, caseId: string | null): CaseFlag {
  const same = caseId && a.link.view === "arende.kort" && a.link.params.caseId === caseId ? { tab: a.link.params.tab ?? null } : null;
  return { key: a.key, kind: a.kind, severity: a.severity, title: a.title, text: a.text, href: a.href, sameCase: same, view: a.link.view };
}

/** Kunder (kommunens användare) – meddelanden från dem räknas som "från kommunen". */
async function customerUserIds(ctx: Ctx): Promise<Set<string>> {
  const [orgs, profiles] = await Promise.all([ctx.repo.table("organizations").list({ kind: "customer" }), ctx.repo.table("profiles").list()]);
  const ids = new Set(orgs.map((o) => o.id));
  return new Set(profiles.filter((p) => ids.has(p.organizationId)).map((p) => p.id));
}

/** Olästa meddelanden från kommunen till den inloggade (chef och systemadmin markerar inget som läst). */
function unreadCount(msgs: readonly Message[], role: Role, me: string, fromCustomer: Set<string>): number {
  if (READ_ONLY.includes(role)) return 0;
  return msgs.filter((m) => fromCustomer.has(m.senderId) && !m.readBy.includes(me)).length;
}

/** Deltagarens personnummer som det skrevs, via ctx.crypto (minnesläget: testdatats ersättning, servern: AES-256-GCM). */
function decodePnr(crypto: PnrCrypto, p: Pick<Person, "personnummerEnc">): string {
  return revealPnr(crypto, p);
}
/** Maskerat personnummer som prototypens MaskedPnr: "••••••••-9545" (bara de fyra sista siffrorna syns). */
function maskedPnr(crypto: PnrCrypto, p: Pick<Person, "personnummerEnc" | "personnummerLast4">): string | null {
  if (!p.personnummerEnc && !p.personnummerLast4) return null;
  const pnr = decodePnr(crypto, p);
  if (!pnr) return `••••••••-${p.personnummerLast4}`;
  return `${pnr.slice(0, pnr.length - 4).replace(/\d/g, "•")}${p.personnummerLast4}`;
}

/** "inom en vecka från beställningen" (avtalets tidsgräns för första mötet). */
function firstMeetingText(cfg: OperationalConfig): string {
  const days = firstMeetingDays(cfg);
  if (!days) return "så snart som möjligt efter beställningen";
  const t = days % 7 === 0 ? (days === 7 ? "en vecka" : `${days / 7} veckor`) : `${days} dagar`;
  return `inom ${t} från beställningen`;
}

type Loaded = {
  c: Case;
  access: "full" | "team";
  cfg: OperationalConfig;
  env: DomainEnv;
  contract: Contract;
  today: string;
  role: Role;
  me: string;
  team: boolean;
  edit: boolean;
};

/** Ärendet med rollens åtkomst. null = finns inte, rollen saknar åtkomst eller fliken visas inte för rollen. */
async function loadCase(ctx: Ctx, caseId: string, tab?: CaseTab): Promise<Loaded | null> {
  const c = await ctx.repo.table("cases").get(caseId);
  if (!c) return null;
  const access = caseAccessIn(c, ctx.actor, await accessSourceFor(ctx, [c]));
  if (access !== "full" && access !== "team") return null;
  const team = access === "team";
  if (tab && team && !(TEAM_TABS as readonly string[]).includes(tab)) return null;
  const { contract, cfg, env } = await envFor(ctx, c.contractId);
  const role = ctx.actor.role;
  const me = ctx.actor.userId;
  // Coachen arbetar i alla ärenden i avtalet (beslut 2026-10-09) – inte bara där hen är huvudcoach.
  const edit = access === "full" && (isManager(role) || role === "coach");
  return { c, access, cfg, env, contract, today: dayOf(env.now), role, me, team, edit };
}

/** Tabeller för flaggorna (prototypens sel.alerts). */
const ALERT_TABLES = [
  "cases", "activities", "attendance", "check_ins", "placements", "reports", "price_items", "buyer_references", "invoice_drafts", "invoice_lines", "billing_runs",
  "billing_week_approvals", "pulse_responses", "inbound_emails", "alert_acks", "profiles", "case_area_changes", "first_meeting_no_shows",
] as const;

// ---------------------------------------------------------------- arenden.lista
handleQuery(caseList, { roles: CASE_ROLES }, async (ctx): Promise<CaseListModel> => {
  const role = ctx.actor.role;
  const me = ctx.actor.userId;
  const db = await loadDb(ctx.repo, [...ALERT_TABLES, "memberships", "contract_areas", "messages", "persons"]);
  const src = await accessSourceFor(ctx, db.cases);
  const fromCustomer = await customerUserIds(ctx);
  // Fast ordning (id): samma "main" i båda körlägena, oavsett i vilken ordning databasen lämnar raderna.
  const contracts = (await ctx.repo.table("contracts").list()).filter((x) => x.status === "active" && isOperational(x.config)).sort((a, b) => a.id.localeCompare(b.id));
  const main = contracts.find((x) => ctx.actor.contractIds.includes(x.id)) ?? contracts[0];
  const today = dayOf(ctx.now());
  const w4 = last4Weeks(today);

  // Flaggor per avtal (varje avtal har sin konfiguration).
  const flagsByCase = new Map<string, AlertItem[]>();
  const envs = new Map<string, DomainEnv>();
  for (const k of contracts) {
    if (!db.cases.some((c) => c.contractId === k.id)) continue;
    const { env } = await envFor(ctx, k.id);
    envs.set(k.id, env);
    for (const a of flagsFor(scopeToContract(db, k.id), ctx, env)) {
      if (!a.caseId) continue;
      const l = flagsByCase.get(a.caseId);
      if (l) l.push(a);
      else flagsByCase.set(a.caseId, [a]);
    }
  }
  const persons = byId(db.persons);
  const msgsByCase = groupedBy(db.messages, "caseId", (m) => m.caseId);
  // Nivå, grupper och taggar (internt, coachmötet 2026-10-09) – via ctx.repo: bara Miljonbemanning läser dem (0031).
  const [groupings, members] = await Promise.all([
    ctx.repo.table("groupings").list({ archivedAt: { isNull: true } }),
    ctx.repo.table("grouping_members").list({ removedAt: { isNull: true } }),
  ]);
  const groupingById = byId(groupings);
  const groupingIdsOf = groupingIdsByCase(members);
  const levelNameOf = (caseId: string) => {
    for (const id of groupingIdsOf.get(caseId) ?? []) {
      const g = groupingById.get(id);
      if (g?.kind === "level") return g.name;
    }
    return null;
  };

  // Vilande spärr (skyddade personuppgifter, beslut 2026-10-07): ett ärende med nivån restricted visas inte alls (fail-closed).
  const listed = db.cases.filter((c) => caseAccessIn(c, ctx.actor, src) !== "restricted");
  const rows: CaseListRow[] = listed.map((c) => {
    const access = caseAccessIn(c, ctx.actor, src);
    const person = persons.get(c.personId) ?? null;
    const flags = flagsByCase.get(c.id) ?? [];
    const closed = c.status === "closed" || c.status === "declined";
    const base = {
      id: c.id, caseNumber: c.caseNumber, status: c.status, referredAt: c.referredAt, endSortKey: closed ? "z" : c.plannedEnd || "y",
      displayName: displayName(c, person, access), flagged: flags.length > 0,
      flagRank: Math.min(9, ...flags.map((a) => SEV_RANK[a.severity] ?? 9)),
      mine: c.leadCoachId === me || src.teamUserIds(c.id).includes(me),
    };
    const env = envs.get(c.contractId);
    const cfg = env?.cfg;
    const latest = latestCheckIn(db, c.id);
    return {
      ...base,
      detail: {
        areaCode: c.primaryAreaCode, areaName: areaName(db.contract_areas.filter((a) => a.contractId === c.contractId), c.primaryAreaCode), vocationalTrack: c.vocationalTrack,
        phase: c.phase, phaseName: cfg ? phaseName(cfg, c.phase) : "", leadCoachId: c.leadCoachId, leadCoachName: c.leadCoachId ? personName(db.profiles, c.leadCoachId) : null,
        start: c.startDate || c.firstMeetingAt || c.desiredStart, startNote: c.startDate ? null : c.firstMeetingAt ? "planerad start" : "önskad start",
        end: c.endDate || c.plannedEnd,
        latest: latest ? { overallStatus: latest.overallStatus, heldAt: latest.heldAt } : null,
        attendance: summary(attendanceStats(db, c.id, w4.from, w4.to, { now: ctx.now() })),
        flags: flags.map((a) => flagView(a, c.id)),
        unread: access === "full" ? unreadCount(msgsByCase.get(c.id) ?? [], role, me, fromCustomer) : 0,
        levelName: levelNameOf(c.id),
        groupingIds: [...(groupingIdsOf.get(c.id) ?? [])],
      },
    };
  });

  const cfg = main && isOperational(main.config) ? main.config : null;
  const customer = main ? await ctx.repo.table("organizations").get(main.customerId) : null;
  return {
    customerName: customer?.name ?? "",
    today,
    weeks: w4,
    coaches: main ? coaches(db, main.id).map((u) => ({ id: u.id, name: u.fullName })) : [],
    areas: db.contract_areas.filter((a) => a.contractId === main?.id).map((a) => ({ code: a.code, name: a.name })),
    phases: cfg ? cfg.phases.map((p) => ({ no: p.no, name: p.name })) : [],
    // Alla avtal i listan – varje ärende filtreras på sitt eget avtals grupperingar (med fler än ett avtal: prefixet efter namnet).
    groupings: groupingFilterOptions(groupings.filter((g) => contracts.some((k) => k.id === g.contractId)), contracts),
    rows,
    // Kontaktlistan (Karims beslut 2026-12-09): bara samordnare, avtalsansvarig och coach i avtalet – samma regel som kommandona.
    contactList: main && cfg && (CONTACT_LIST_ROLES as readonly Role[]).includes(role) && ctx.actor.contractIds.includes(main.id) ? { contractId: main.id, telavox: telavoxSmsOn(cfg) } : null,
  };
});

// ---------------------------------------------------------------- arenden.kort (huvudet och det som delas av flikarna)
handleQuery(caseCard, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseCardResult> => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) {
    // ctx.system: finns ärendet? Bara ja eller nej – så att "Du saknar åtkomst" kan visas och försöket loggas.
    const exists = await ctx.system.table("cases").get(p.caseId);
    return exists ? { kind: "denied" } : { kind: "not_found" };
  }
  const src = await accessSourceFor(ctx, [c]);
  const access = caseAccessIn(c, ctx.actor, src);
  // restricted (vilande spärr för skyddade personuppgifter) behandlas som ingen åtkomst.
  if (access !== "full" && access !== "team") return { kind: "denied" };
  const L = (await loadCase(ctx, c.id))!;
  const { cfg, env, role, me, team, edit, contract } = L;
  const now = env.now;
  const byCase = { caseId: c.id };
  const db = await loadDb(ctx.repo, [...ALERT_TABLES, "case_team", "messages", "deviations", "consents", "contract_areas", "memberships"], {
    // Fakturorna gäller hela avtalet och månaden (beslut 2026-10-07) – ärendets rader finns i invoice_lines.
    activities: byCase, attendance: byCase, check_ins: byCase, placements: byCase, reports: byCase, invoice_drafts: { contractId: c.contractId }, invoice_lines: byCase,
    billing_week_approvals: byCase,
    pulse_responses: byCase, inbound_emails: byCase, case_team: byCase, messages: byCase, deviations: byCase, consents: byCase, first_meeting_no_shows: byCase,
  });
  // Flaggor för ärendet: bara ärendets rader behövs (flaggorna per ärende räknas på ärendets egna data).
  const caseDb = { ...db, cases: db.cases.filter((x) => x.id === c.id) };
  const flags = flagsFor(caseDb, ctx, env).filter((a) => a.caseId === c.id).map((a) => flagView(a, c.id));
  const person = await ctx.repo.table("persons").get(c.personId);
  const areas = db.contract_areas.filter((a) => a.contractId === c.contractId);
  const referrerProfile = c.referrerId ? db.profiles.find((x) => x.id === c.referrerId) ?? null : null;
  const teamRows = db.case_team.filter((t) => t.caseId === c.id);
  const fromCustomer = await customerUserIds(ctx);
  const cons = consentOf(db, c.id);
  const due = firstMeetingDue(c, cfg);
  const active = c.status !== "closed" && c.status !== "declined";
  const manage = isManager(role) && access === "full";

  // Kommunens roll för perspektivbytet (bara prototypen): beställande handläggare om hon är prototypens handläggare.
  // ctx.system: bara medlemskap och enhet för prototypens testpersoner.
  let customerRole: CaseCard["customerRole"] = null;
  for (const def of PROTOTYPE_ROLES.filter((r) => r.key === "kommun_handlaggare")) {
    if (!def.personaId) continue;
    const ms = await ctx.system.table("memberships").list({ userId: def.personaId, role: def.key });
    if (!ms.length) continue;
    // Enheten bara från medlemskapet (som actorFor i src/data/actors.ts) – profilens enhet skriver handläggaren själv.
    const actor = { userId: def.personaId, role: def.key, contractIds: ms.map((m) => m.contractId), customerUnit: ms[0].customerUnit ?? null };
    if (caseAccessIn(c, actor, src) === "customer") {
      customerRole = "kommun_handlaggare";
      break;
    }
  }

  const lead = teamRows.find((t) => t.role === "lead_coach");
  const myTeam = teamRows.find((t) => t.userId === me);
  // Deltagaren kom inte till första mötet (Karims beslut 2026-11-09): bara i ett bekräftat ärende – via behörigheten (loadDb ovan).
  const noShows = c.status === "confirmed" ? db.first_meeting_no_shows : [];
  return {
    kind: "ok",
    now,
    caseId: c.id,
    caseNumber: c.caseNumber,
    displayName: displayName(c, person, access),
    access,
    edit,
    manage,
    readOnly: READ_ONLY.includes(role),
    // Filer på deltagarkortet (0037): samma läsrätt som RLS – samordnare, avtalsansvarig och coach med full åtkomst.
    files: access === "full" && PARTICIPANT_FILE_ROLES.includes(role),
    // Fliken Delmål (Karims beslut 2026-11-25): samma läsare och samma urval som kortet Delmål – via behörigheten.
    progressGoals: GOAL_READERS.includes(role) && (await caseHasGoals(ctx.repo, c, cfg)),
    status: c.status,
    phase: c.phase,
    phaseName: phaseName(cfg, c.phase),
    phaseCount: cfg.phases.length,
    phaseSince: c.startDate && c.status === "active" ? phaseSince(c, db) : null,
    stuck: stuckWithAck(c, db, env),
    areaName: areaName(areas, c.primaryAreaCode),
    secondaryAreaName: c.secondaryAreaCode ? areaName(areas, c.secondaryAreaCode) : null,
    vocationalTrack: c.vocationalTrack,
    referredAt: c.referredAt,
    sourceText: SOURCE_TEXT[c.source] ?? c.source,
    startDate: c.startDate,
    firstMeetingAt: c.firstMeetingAt,
    plannedEnd: c.plannedEnd,
    endDate: c.endDate,
    endReasonLabel: c.endReason ? endReasonLabel(c.endReason) : null,
    resultPrelim: c.resultClass === "result" && !c.resultVerifiedAt,
    // Omfattningen i veckor – inget pris och inget ordervärde (synpunkt #10/#11 och beslut 5, 2026-10-07).
    order: team ? null : { weeks: c.orderValueWeeks || c.plannedWeeks },
    pnr: person ? { masked: maskedPnr(ctx.crypto, person), canReveal: access === "full", hidden: false } : { masked: null, canReveal: false, hidden: true },
    // Utan telefonnummer och e-postadress är kontaktvägen bara förvalet telefon – inget val (beslut 2026-10-09).
    contactText: person ? participantContactLabel(person) : contactLabel(""),
    contactLabel: !person ? null : contactLabel(person.preferredContact),
    contactMissing: !!person && !hasContactDetails(person),
    // Ändra kontaktväg (coachmötet 2026-10-09): samordnare, avtalsansvarig, coach och admin med full åtkomst.
    contact: person && access === "full" && (CONTACT_EDITORS as readonly string[]).includes(role)
      ? { preferredContact: person.preferredContact, phone: person.phone, email: person.email }
      : null,
    languageText: `${cap(person?.language) || "Framgår inte"}${person?.needsInterpreter ? " · behöver tolk" : ""}`,
    language: person?.language ?? "",
    accessibilityNeeds: person?.accessibilityNeeds || "Inga behov angivna",
    // Kommundelen (Karims beslut 2026-11-25): bara när avtalet har kommundelar och läsaren får se personen. Ändra för samordnare,
    // avtalsansvarig och coach (arenden.kommundel).
    homeDistrict: districtsOf(cfg) && canSeePerson(access)
      ? {
          key: c.homeDistrict, label: districtLabel(cfg, c.homeDistrict) ?? DISTRICT_NOT_GIVEN,
          options: (DISTRICT_EDITOR_ROLES as readonly string[]).includes(role) && !!person ? districtOptionGroups(cfg) : null,
        }
      : null,
    referrer: referrerProfile
      ? { name: referrerProfile.fullName, title: referrerProfile.title, unit: referrerProfile.customerUnit ?? "", email: referrerProfile.email }
      : c.referrerName ? { name: c.referrerName, title: "", unit: c.referrerUnit ?? "", email: c.referrerEmail ?? "" } : null,
    buyer: team ? null : {
      reference: c.buyerReference,
      problem: c.buyerReference ? buyerRefProblem(c, db, cfg) : null,
      purchaseOrderNumber: c.purchaseOrderNumber,
    },
    leadCoach: c.leadCoachId ? { id: c.leadCoachId, name: personName(db.profiles, c.leadCoachId) } : null,
    team: teamRows.filter((t) => t.role !== "lead_coach").map((t) => ({ userId: t.userId, name: personName(db.profiles, t.userId), role: t.role, roleLabel: teamLabel(t.role) })),
    hasLeadInTeam: !!lead,
    // Tilldelningen styr notiser och påminnelser, inte åtkomsten (beslut 2026-10-09) – visas för den som ingår i teamet utan att vara huvudcoach.
    myTeamRoleLabel: myTeam && myTeam.role !== "lead_coach" ? teamLabel(myTeam.role) : null,
    location: c.location,
    flags,
    unread: READ_ONLY.includes(role) || team ? 0 : unreadCount(db.messages, role, me, fromCustomer),
    openDeviations: db.deviations.filter((x) => x.status === "open").length,
    consent: team ? null : {
      value: c.aiConsentStatus === "not_applicable" ? "not_asked" : c.aiConsentStatus || "not_asked",
      givenAt: cons?.givenAt ?? null,
      informedByName: cons ? personName(db.profiles, cons.informedBy) : null,
      textVersion: cons?.textVersion ?? null,
      language: cons?.language ?? null,
      revokedAt: cons?.revokedAt ?? null,
    },
    firstMeeting: { dueAt: due, sla: due ? pickSla(slaStatus(due, null, env)) : null, withinText: firstMeetingText(cfg) },
    keyPersonnelChangeRequiresApproval: !!cfg.keyPersonnelChangeRequiresApproval,
    customerRole,
    // Bakgrunden från beställningen och bilagorna: bara med full åtkomst (bilagorna läses via behörigheten – chef och admin ser inga).
    background: access === "full" ? await caseBackground(ctx, c) : null,
    coachOptions: manage && active && c.leadCoachId
      ? await coachOptionsFor(ctx, c)
      : [],
    // Starta insatsen (beslut 2026-10-08): bekräftat ärende med bokat första möte – standardplanen ur avtalet. Inte när deltagaren
    // inte kom till det bokade mötet: då bokas ett nytt eller avslutas insatsen (Karims beslut 2026-11-09).
    start: edit && c.status === "confirmed" && c.firstMeetingAt && !currentNoShow(c, noShows)
      ? {
        firstMeetingAt: c.firstMeetingAt, startDate: dayOf(c.firstMeetingAt), plan: defaultWeekPlan(cfg, c.firstMeetingAt),
        // Deltagaren kom före det bokade mötet (Karims beslut 2026-11-09): tidigaste startdatum, omfattningen som planerat slut
        // räknas om från och avtalets standardveckoplan (dialogen föreslår planen för det flyttade mötet).
        earliest: dayOf(c.referredAt), period: orderPeriodBasis(c), planRows: cfg.activities?.defaultWeekPlan ?? null,
      }
      : null,
    // Ta emot (Karims beslut 2026-11-09): bara avtalets intagsansvarige, i en beställning som väntar på svar.
    canReceive: access === "full" && isOpenOrder(c) && isIntakeCoach(ctx.actor, contract),
    weekPlan: edit && (c.status === "active" || c.status === "paused")
      ? currentWeekPlan(db.activities, dayOf(now), cfg, c, await movedOrigins(ctx, db.activities), await planContextFor(ctx, c, db.activities, placementsOf(db, c.id)))
      : null,
    teamOptions: manage && active ? await teamOptionsFor(ctx, c) : null,
    // Ändra startdatum (Karims beslut 2026-10-29): knappen och om raden med ändringarna ska hämtas (arenden.startdatum) – så att
    // kortet inte gör en egen fråga för startdatumet när ärendet aldrig har ändrat det.
    startChange: {
      canChange: START_CHANGERS.includes(ctx.actor.role) && access === "full" && !startChangeBlockedText(c),
      changes: await ctx.repo.table("case_start_changes").count({ caseId: c.id }),
    },
    noShow: noShowFor(ctx, c, noShows, { edit, manage, now }),
  };
});

/**
 * Deltagaren kom inte till första mötet (Karims beslut 2026-11-09) – bara i ett bekräftat ärende. Registreringarna läses via
 * behörigheten (policyn/RLS: Miljonbemanning med full- eller teamåtkomst). Orsaken bara för den som får ändra i ärendet.
 */
function noShowFor(ctx: Ctx, c: Case, rows: readonly FirstMeetingNoShow[], o: { edit: boolean; manage: boolean; now: string }): CaseCard["noShow"] {
  if (c.status !== "confirmed") return null;
  const cur = noShowOpen(c) ? currentNoShow(c, rows) : null;
  const registrar = o.edit && NO_SHOW_REGISTRARS.includes(ctx.actor.role);
  return {
    canRegister: registrar && canRegisterNoShow(c, o.now, rows),
    // Giltig frånvaro när som helst efter bokningen, uteblev när mötets tid har varit (Karims beslut 2026-11-27).
    kinds: noShowKinds(c, o.now),
    missedBefore: rows.some((x) => x.caseId === c.id),
    registeredMeetings: registeredMeetings(c, rows),
    current: cur ? { id: cur.id, meetingAt: cur.meetingAt, kind: cur.kind, text: noShowSentence(cur), reason: o.edit ? cur.reason : null } : null,
    // Samordnare och avtalsansvarig bokar som förut; coachen när mötet är registrerat (arenden.caseBookFirstMeeting).
    canRebook: o.manage || (!!cur && registrar && ctx.actor.role === "coach"),
    // Avsluta insatsen (arenden.caseClose och sidan /handelse) är coachens.
    canClose: o.edit && ctx.actor.role === "coach",
  };
}

/**
 * Den gällande veckoplanen: ur deltagarens egna tillfällen från måndagen i veckan (planFromActivities – aldrig gruppaktiviteternas
 * rader, enstaka tillfällen eller praktikens dagar), annars avtalets standard. Ett tillfälle som fått ny tid med Ändra tid räknas
 * på tiden det hade i planen.
 */
function currentWeekPlan(acts: readonly Activity[], today: string, cfg: OperationalConfig, c: Case, moved: MovedOrigins, read: PlanContext): WeekPlanRow[] {
  const fromActs = planFromActivities(acts.map((a) => ({ ...a, ...(moved.get(a.id) ?? {}) })), today, read);
  return fromActs.length ? fromActs : defaultWeekPlan(cfg, c.firstMeetingAt);
}

/**
 * Underlaget för att läsa veckoplanen (PlanContext i src/core/schedule.ts): enstaka tillfällen (activity.added), dagar där ett
 * tillfälle tagits bort – för hand eller ersatt av en gruppaktivitet (activity.removed på ärendet) –, senaste Ändra veckoplan
 * (case.schedule_changed), praktikperioderna, pauser, start och slut. Två billiga frågor: ärendets egna tillfällen (entity_id) och
 * ärendets rader (entity case) – aldrig hela avtalets logg (granskningen 2026-11-11). ctx.system: bara id:n, tider och dagar ur
 * loggen för ärendets egna tillfällen och ärendet, som läsaren redan ser (loggen läses annars bara av chef och admin).
 */
async function planContextFor(ctx: Ctx, c: Case, acts: readonly Activity[], placements: readonly Placement[]): Promise<PlanContext & { removedSlots: ReadonlySet<string> }> {
  const log = ctx.system.table("audit_log");
  const ids = acts.filter((a) => a.caseId === c.id && isOwnPlanRow(a)).map((a) => a.id);
  const [added, onCase] = await Promise.all([
    ids.length ? log.list({ entity: "activity", entityId: { in: ids }, action: "activity.added" }) : Promise.resolve([]),
    log.list({ entity: "case", entityId: c.id, action: { in: ["case.schedule_changed", ACTIVITY_REMOVED] } }),
  ]);
  const changed = onCase.filter((l) => l.action === "case.schedule_changed");
  const removedRows = onCase.filter((l) => l.action === ACTIVITY_REMOVED && typeof l.details?.startsAt === "string" && typeof l.details?.kind === "string");
  return {
    oneOff: new Set(added.flatMap((l) => (l.entityId ? [l.entityId] : []))),
    practice: placements.filter((pl) => pl.caseId === c.id).map((pl) => ({ startsOn: pl.startsOn, endsOn: pl.endsOn })),
    removedDays: new Set(removedRows.map((l) => dayOf(l.details!.startsAt as string))),
    // Tiderna (tid och typ) – planen lägger inget nytt tillfälle där ett tagits bort för hand.
    removedSlots: new Set(removedRows.map((l) => `${l.details!.startsAt as string}|${l.details!.kind as string}`)),
    pausedWeeks: c.pausedWeeks, startDate: c.startDate, end: c.endDate ?? c.plannedEnd,
    changedAt: changed.reduce<string | null>((m, l) => (!m || l.occurredAt > m ? l.occurredAt : m), null),
  };
}

/** Tillfällen som fått ny tid med Ändra tid: tiden och längden de hade före den första flytten (aktivitetens id → tiden). */
type MovedOrigins = ReadonlyMap<string, { startsAt: string; durationMin: number }>;

/**
 * Tillfällena som fått ny tid med Ändra tid (activity.moved, Karims beslut 2026-11-11) och tiden de hade i veckoplanen – den
 * första flyttens from. ctx.system: bara id:n och tider ur loggen för ärendets egna kommande tillfällen, som läsaren redan ser
 * (loggen läses annars bara av chef och admin).
 */
async function movedOrigins(ctx: Ctx, acts: readonly Activity[]): Promise<MovedOrigins> {
  // Från måndagen i veckan – planen läses också av veckans dagar som har varit (planFromActivities).
  const since = `${monday(dayOf(ctx.now()))}T00:00`;
  const ids = acts.filter((a) => !a.groupActivityId && a.startsAt >= since && isPlanKind(a.kind)).map((a) => a.id);
  const out = new Map<string, { startsAt: string; durationMin: number }>();
  if (!ids.length) return out;
  const log = (await ctx.system.table("audit_log").list({ entity: "activity", entityId: { in: ids }, action: "activity.moved" }))
    .sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : a.id < b.id ? -1 : 1));
  for (const l of log) {
    const from = l.details?.from;
    const dur = l.details?.fromDurationMin;
    if (!l.entityId || out.has(l.entityId) || typeof from !== "string" || typeof dur !== "number") continue;
    out.set(l.entityId, { startsAt: from, durationMin: dur });
  }
  return out;
}

/** Kandidater till teamet ur medlemskapens roller (beslut 2026-10-08) – huvudcoachen själv visas inte. */
async function teamOptionsFor(ctx: Ctx, c: Case): Promise<CaseCard["teamOptions"]> {
  const cand = await teamCandidates(ctx, c.contractId);
  const notLead = (u: { id: string }) => u.id !== c.leadCoachId;
  return { staff: cand.staff.filter(notLead) };
}

const pickSla = (s: { label: string; tone: SlaTone }) => ({ label: s.label, tone: s.tone });

/** Coacher att byta till med antal aktiva ärenden (prototypens CoachModal). */
async function coachOptionsFor(ctx: Ctx, c: Case): Promise<CaseCard["coachOptions"]> {
  const [profiles, memberships, cases] = await Promise.all([
    ctx.repo.table("profiles").list(), ctx.repo.table("memberships").list({ contractId: c.contractId }), ctx.repo.table("cases").list({ status: "active" }),
  ]);
  return coaches({ profiles, memberships }, c.contractId)
    .filter((u) => u.id !== c.leadCoachId)
    .map((u) => ({ id: u.id, name: u.fullName, active: cases.filter((x) => x.leadCoachId === u.id).length }));
}

// ---------------------------------------------------------------- Flik: Översikt
handleQuery(caseOverview, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseOverview | null> => {
  const L = await loadCase(ctx, p.caseId, "oversikt");
  if (!L) return null;
  const { c, team, today, env } = L;
  const now = env.now;
  const q = { caseId: c.id };
  // Kortet Filer följer med Översikt (inget eget anrop) – bara för samordnare, avtalsansvarig och coach med full åtkomst. Kortet
  // Senaste anteckningar likaså (de tre senaste, samma läsning som fliken Anteckningar – TEAM_TABS har fliken).
  const [db, files, notes] = await Promise.all([
    loadDb(ctx.repo, ["activities", "attendance", "check_ins", "intake_assessments", "placements", "employers"], { activities: q, attendance: q, check_ins: q, intake_assessments: q, placements: q }),
    participantFilesFor(ctx, c, L.access),
    notesView(ctx, L, 3),
  ]);
  const acts = activitiesOf(db, c.id);
  const nm = acts.find((a) => a.kind === "möte" && a.startsAt >= now);
  const nextMeeting = nm
    ? { startsAt: nm.startsAt, first: false, location: nm.location }
    : c.firstMeetingAt && c.firstMeetingAt >= now ? { startsAt: c.firstMeetingAt, first: true, location: `Miljonbemanning ${c.location || ""}`.trim() } : null;
  const lc = team ? null : latestCheckIn(db, c.id);
  const drafts = team ? [] : checkInsOf(db, c.id).filter((x) => x.status === "draft");
  const w4 = last4Weeks(today);
  const limit = `${addDays(today, 14)}T23:59`;
  const pl = placementsOf(db, c.id).find((x) => x.status === "ongoing");
  const emp = pl ? db.employers.find((e) => e.id === pl.employerId) : null;
  return {
    nextMeeting,
    closed: c.status === "closed" || c.status === "declined",
    // Nästa mål: det senaste veckomålet (finns inget i en mötesrapport, kartläggningens Första veckomål) som ingen godkänd
    // mötesrapport på en senare dag har följt upp – samma regel som mötets uppföljningsfråga (currentGoal,
    // src/core/weekly-goal.ts; veckomålet är valfritt sedan Karims beslut 2026-12-09).
    latest: lc
      ? {
        overallStatus: lc.overallStatus, heldAt: lc.heldAt, mode: lc.mode, goalStatus: lc.goalStatus,
        nextGoal: currentGoal(checkInsOf(db, c.id), intakeGoalOf(intakeOf(db, c.id))), note: lc.note,
      }
      : null,
    drafts: { count: drafts.length, ai: drafts.some((x) => !!x.ai) },
    weeksLabel: w4.label,
    attendance: summary(attendanceStats(db, c.id, w4.from, w4.to, env)),
    upcoming: acts.filter((a) => a.startsAt >= now && a.startsAt <= limit && (!team || a.kind !== "möte")).map(activityView),
    placement: pl ? { employerName: emp?.name ?? null, startsOn: pl.startsOn, endsOn: pl.endsOn, supervisorName: pl.supervisorName, fourRights: pl.fourRights ?? null } : null,
    files,
    notes,
    // "Skriv anteckning" på Översikt: samma roller som kommandot (NOTE_WRITERS).
    canWriteNotes: NOTE_WRITERS.includes(L.role),
  };
});

// ---------------------------------------------------------------- Flik: Kartläggning
handleQuery(caseIntake, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseIntake | null> => {
  const L = await loadCase(ctx, p.caseId, "kartlaggning");
  if (!L) return null;
  const { c, env } = L;
  const q = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["intake_assessments", "check_ins", "placements", "profiles"], { intake_assessments: q, check_ins: q, placements: q });
  const ia = intakeOf(db, c.id);
  return {
    intake: ia ? {
      workExperience: ia.workExperience, education: ia.education, languageNotes: ia.languageNotes, digitalSkills: ia.digitalSkills, drivingLicence: ia.drivingLicence,
      workGoals: ia.workGoals, chosenTrack: ia.chosenTrack, adaptations: ia.adaptations, firstWeekGoal: ia.firstWeekGoal, approved: ia.status === "approved",
      approvedAt: ia.approvedAt, approvedByName: ia.approvedBy ? personName(db.profiles, ia.approvedBy) : null,
    } : null,
    stuck: stuck(c, db, env),
  };
});

// ---------------------------------------------------------------- Flik: Avstämningar
handleQuery(caseCheckIns, { roles: CASE_ROLES }, async (ctx, p) => {
  const L = await loadCase(ctx, p.caseId, "avstamningar");
  if (!L) return null;
  const db = await loadDb(ctx.repo, ["check_ins"], { check_ins: { caseId: L.c.id } });
  return {
    checkIns: checkInsOf(db, L.c.id).map((x) => ({
      id: x.id, heldAt: x.heldAt, mode: x.mode, goalStatus: x.goalStatus, phase: x.phase, overallStatus: x.overallStatus, obstacles: x.obstacles,
      otherObstacle: x.status === "approved" ? (x.otherObstacle ?? "") : "", note: x.note, approved: x.status === "approved", ai: !!x.ai,
    })),
  };
});

// ---------------------------------------------------------------- Flik: Närvaro
handleQuery(caseAttendance, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseAttendance | null> => {
  const L = await loadCase(ctx, p.caseId, "narvaro");
  if (!L) return null;
  const { c, today, env, cfg } = L;
  const now = env.now;
  const w4 = last4Weeks(today);
  const reg = slaRule(cfg, "veckorapport_registrering");
  const registerBy = reg?.time ? `${WEEKDAYS[reg.weekday ?? 0]} ${reg.time.replace(":", ".")}` : null;
  if (!c.startDate) {
    const empty = summary(attendanceStats({ activities: [], attendance: [] }, c.id, today, today, env));
    return { started: false, weeks: [], total: { ...empty, reasons: [] }, last4: empty, weeksLabel: w4.label, repeated: null, past: [], upcoming: [], registerBy };
  }
  const q = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["activities", "attendance"], { activities: q, attendance: q });
  const acts = activitiesOf(db, c.id);
  const endDay = c.endDate && c.endDate < today ? c.endDate : today;
  const weeks: CaseAttendanceWeek[] = [];
  for (let mon = monday(c.startDate); mon <= endDay; mon = addDays(mon, 7)) {
    const w = isoWeek(mon);
    const sun = addDays(mon, 6);
    weeks.push({
      key: w.key, paused: c.pausedWeeks.includes(w.key), stats: summary(attendanceStats(db, c.id, mon, sun, env)),
      future: acts.filter((a) => a.startsAt >= now && a.startsAt <= `${sun}T23:59` && a.startsAt >= mon).length,
    });
  }
  weeks.reverse();
  const total = attendanceStats(db, c.id, c.startDate, endDay, env);
  const rep = repeatedAbsence(db, c.id, env);
  const rule = cfg.attendance.repeatedAbsenceRule;
  // Delmålen på de kommande egna tillfällena (Ändra tid) – via behörigheten: bara med full- eller teamåtkomst, annars inga.
  const upcoming = acts.filter((a) => a.startsAt >= now).slice(0, 10);
  const ownTags = await ownGoalTags(ctx.repo, upcoming.filter((a) => !a.groupActivityId).map((a) => a.id));
  return {
    started: true,
    weeks,
    total: { ...summary(total), reasons: Object.entries(total.reasons) },
    last4: summary(attendanceStats(db, c.id, w4.from, w4.to, env)),
    weeksLabel: w4.label,
    repeated: rep ? { dates: rep.map((x) => x.registeredAt), absentInvalid: rule.absentInvalid, withinDays: rule.withinDays } : null,
    past: acts.filter((a) => a.startsAt < now).slice(-10).reverse().map((a) => {
      const at = attendanceFor(db, a.id);
      return { ...activityView(a), attendance: at ? { status: at.status, reason: at.reason } : null };
    }),
    upcoming: upcoming.map((a) => ({
      ...activityView(a), durationMin: a.durationMin, groupActivityId: a.groupActivityId, progressGoalIds: [...(ownTags.get(a.id) ?? [])],
    })),
    registerBy,
  };
});

// ---------------------------------------------------------------- Flik: Tidslinje (rapporter steg 2)
// Läser bara via ctx.repo och bara de tabeller som rollens åtkomst ska visa: teamet läser inte avstämningar, bedömningar,
// avvikelser, rapporter, samtycken eller meddelanden alls. Ingen ctx.system. Domänfunktionen: timeline.ts.
handleQuery(caseTimeline, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseTimeline | null> => {
  const L = await loadCase(ctx, p.caseId, "tidslinje");
  if (!L) return null;
  const { c, cfg, env, team, role, me, access } = L;
  const q = { caseId: c.id };
  const base = await loadDb(ctx.repo, ["persons", "activities", "attendance", "outcome_events", "placements", "employers", "case_status_history", "case_notes", "profiles", "case_area_changes", "case_start_changes", "first_meeting_no_shows"], {
    persons: { id: c.personId }, activities: q, attendance: q, outcome_events: q, placements: q, case_status_history: q, case_notes: q, case_area_changes: q, case_start_changes: q,
    first_meeting_no_shows: q,
  });
  const fullDb = team
    ? { check_ins: [], intake_assessments: [], monthly_assessments: [], deviations: [], consents: [], reports: [], messages: [], organizations: [] }
    : await loadDb(ctx.repo, ["check_ins", "intake_assessments", "monthly_assessments", "deviations", "consents", "reports", "messages", "organizations"], {
        check_ins: q, intake_assessments: q, monthly_assessments: q, deviations: q, consents: q, reports: q, messages: q, organizations: { kind: "customer" },
      });
  const noteContexts = await noteContextsFor(ctx, base.case_notes);
  return buildTimeline({ cases: [c], ...base, ...fullDb }, { caseId: c.id, viewer: { access, role, userId: me }, cfg, now: env.now, visa: p.visa, fore: p.fore, noteContexts });
});

/**
 * Aktiviteten som en anteckning skrevs i (aktivitetsvyns anteckningsrader – Karims beslut 2026-11-11: "Anteckningar borde hamna
 * under deltagarkortet"). case_notes har ingen kolumn för det och de sparade raderna ändras inte: länken står i revisionsloggen
 * (case_note.created med details.groupActivityId, aktiviteter/handlers.ts). ctx.system: bara loggradernas id:n för anteckningar
 * som läsaren redan ser – loggen läses annars bara av chef och admin. Aktiviteten (namn och tid) läses med läsarens behörighet
 * (group_activities, 0030): den som inte får läsa aktiviteten får ingen kontext.
 */
async function noteContextsFor(ctx: Ctx, notes: readonly CaseNote[]): Promise<NoteContexts> {
  const ids = notes.filter((n) => n.kind === "other").map((n) => n.id);
  const out = new Map<string, { name: string; startsAt: string }>();
  if (!ids.length) return out;
  const logged = await ctx.system.table("audit_log").list({ entity: "case_note", entityId: { in: ids }, action: "case_note.created" });
  const groupOf = new Map<string, string>();
  for (const l of logged) {
    const g = l.details?.groupActivityId;
    if (l.entityId && typeof g === "string") groupOf.set(l.entityId, g);
  }
  if (!groupOf.size) return out;
  const groups = await ctx.repo.table("group_activities").list({ id: { in: [...new Set(groupOf.values())] } });
  const byId = new Map(groups.map((g) => [g.id, g]));
  for (const [noteId, gid] of groupOf) {
    const g = byId.get(gid);
    if (g) out.set(noteId, { name: g.name, startsAt: g.startsAt });
  }
  return out;
}

// ---------------------------------------------------------------- Flik: Anteckningar (Karims beslut 2026-11-11)
// Samma läsning som tidslinjens anteckningar: ctx.repo efter loadCase (kommunen och ekonomen får null), teamet bara audience
// team och inga avstämningar. Mötesrapporternas korta anteckning bara när rapporten är godkänd (buildNotes).
handleQuery(caseNotes, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseNotes | null> => {
  const L = await loadCase(ctx, p.caseId, "anteckningar");
  return L ? notesView(ctx, L, p.limit) : null;
});

/** Anteckningarna för fliken och Översiktens kort Senaste anteckningar (limit). L = loadCase – åtkomsten är redan prövad. */
async function notesView(ctx: Ctx, L: Loaded, limit?: number): Promise<CaseNotes> {
  const { c, env, team, role, me, access } = L;
  const q = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["persons", "case_notes", "profiles", "case_area_changes", "case_start_changes"], {
    persons: { id: c.personId }, case_notes: q, case_area_changes: q, case_start_changes: q,
  });
  const check_ins = team ? [] : await ctx.repo.table("check_ins").list({ caseId: c.id, status: "approved" });
  const noteContexts = await noteContextsFor(ctx, db.case_notes);
  return buildNotes({ cases: [c], ...db, check_ins }, { caseId: c.id, viewer: { access, role, userId: me }, now: env.now, noteContexts, limit });
}

// ---------------------------------------------------------------- Fria anteckningar (case_notes)
const NOTE_NOT_FOUND = "Anteckningen finns inte, eller så har du inte behörighet att se den.";
/** Skriver anteckningar: den som arbetar i ärendet. Chef och systemadministratör läser bara. */
const NOTE_WRITERS: readonly Role[] = ["samordnare", "avtalsansvarig", "coach", "handledare"];
const AREA_NOTE_LOCKED = "Anteckningen är motiveringen till ett byte av yrkesområde och kan inte ändras eller tas bort.";
const START_NOTE_LOCKED = "Anteckningen är motiveringen till ett ändrat startdatum och kan inte ändras eller tas bort.";
/**
 * Motiveringen till ett byte av yrkesområde (case_area_changes.noteId, 0036) eller ett ändrat startdatum (case_start_changes.noteId,
 * 0038) är låst (policy.ts caseNoteWrite). ctx.system: bara ja/nej – ändringen läses av alla som skriver anteckningar, men svaret
 * ska inte bero på rollens läsrätt. Texten säger vilken motivering det är, eller null när anteckningen inte är låst.
 */
const lockedNoteText = async (ctx: Ctx, noteId: string): Promise<string | null> => {
  if (await ctx.system.table("case_area_changes").first({ noteId })) return AREA_NOTE_LOCKED;
  if (await ctx.system.table("case_start_changes").first({ noteId })) return START_NOTE_LOCKED;
  return null;
};

handleCommand(caseNoteSave, { roles: NOTE_WRITERS }, async (ctx, p) => {
  const L = await loadCase(ctx, p.caseId, "tidslinje");
  if (!L) return fail("not_found", NOT_FOUND);
  const { c, team, today, me } = L;
  // Skyddade personuppgifter: teamet har ingen åtkomst – anteckningen sparas alltid för full åtkomst
  // (bara namngiven huvudcoach och avtalsansvarig).
  const person = await ctx.repo.table("persons").get(c.personId);
  const audience = person?.protectedIdentity ? "full" : p.audience;
  if (team && audience === "full") return fail("forbidden", "Du kan bara skriva anteckningar som hela teamet ser.");
  // Samma kontroll som aktivitetsvyns anteckningsrader (src/features/_shared/notes.ts).
  const problem = noteProblem(c, p.occurredOn, p.body, today);
  if (problem) return fail(problem.code, problem.text);
  const table = ctx.repo.table("case_notes");
  if (p.noteId) {
    const cur = await table.get(p.noteId);
    if (!cur || cur.caseId !== c.id || cur.removedAt) return fail("not_found", NOTE_NOT_FOUND);
    const locked = await lockedNoteText(ctx, cur.id);
    if (locked) return fail("locked", locked);
    if (cur.authorId !== me) return fail("not_author", "Bara den som skrev anteckningen kan ändra den.");
    await table.update(cur.id, { occurredOn: p.occurredOn, kind: p.kind, audience, body: p.body, updatedAt: ctx.now() });
    // Revisionsloggen: bara id:n – aldrig texten eller typen.
    await ctx.audit({ action: "case_note.updated", entity: "case_note", entityId: cur.id, contractId: c.contractId, details: { caseId: c.id } });
    return ok({ noteId: cur.id, goals: await noteGoals(ctx, c, cur.id, p) });
  }
  const id = ctx.newId("note");
  await table.insert({
    id, contractId: c.contractId, caseId: c.id, authorId: me, occurredOn: p.occurredOn, kind: p.kind, audience, body: p.body, createdAt: ctx.now(),
    updatedAt: null, removedAt: null, removedBy: null,
  });
  await ctx.audit({ action: "case_note.created", entity: "case_note", entityId: id, contractId: c.contractId, details: { caseId: c.id } });
  return ok({ noteId: id, goals: await noteGoals(ctx, c, id, p) });
});

/**
 * Uppnådda delmål i anteckningen (Karims beslut 2026-12-09, utan AI) – efter att anteckningen sparats och loggats: samma kärna och
 * behörighet som Markera uppnått (src/features/_shared/goal-achieve.ts). Kastar aldrig – anteckningen står kvar. null = inga delmål.
 */
const noteGoals = (ctx: Ctx, c: Case, noteId: string, p: { occurredOn: LocalDate; achievedGoalIds?: string[] }): Promise<NoteGoalsOutcome | null> =>
  p.achievedGoalIds?.length ? achieveGoalsFromNote(ctx, c, { id: noteId, occurredOn: p.occurredOn }, p.achievedGoalIds) : Promise.resolve(null);

handleCommand(caseNoteRemove, { roles: NOTE_WRITERS }, async (ctx, p) => {
  const L = await loadCase(ctx, p.caseId, "tidslinje");
  if (!L) return fail("not_found", NOT_FOUND);
  const { c, me, role, access } = L;
  const table = ctx.repo.table("case_notes");
  const cur = await table.get(p.noteId);
  if (!cur || cur.caseId !== c.id || cur.removedAt) return fail("not_found", NOTE_NOT_FOUND);
  const locked = await lockedNoteText(ctx, cur.id);
  if (locked) return fail("locked", locked);
  // Författaren, och samordnare och avtalsansvarig med full åtkomst i ärendet (beslut 2026-10-01). Inget raderas på riktigt.
  if (cur.authorId !== me && !(isManager(role) && access === "full")) {
    return fail("not_author", "Bara den som skrev anteckningen, samordnaren och avtalsansvarig kan ta bort den.");
  }
  await table.update(cur.id, { removedAt: ctx.now(), removedBy: me });
  // Vem som dolde är loggens aktör. Bara id:n – aldrig texten.
  await ctx.audit({ action: "case_note.removed", entity: "case_note", entityId: cur.id, contractId: c.contractId, details: { caseId: c.id, authorId: cur.authorId } });
  return ok({});
});

// ---------------------------------------------------------------- Flik: Månadsunderlag (rapporter steg 2)
// Samma innehåll som månadsrapporten, byggt med samma funktion (monthlyPreview → buildMonthly) och samma dokument
// (ReportDocView). Underlaget läses via ctx.repo efter loadCase – fliken är bara för full åtkomst, och med dagens data
// (asOf = null) behövs inte revisionsloggen. Ingen ctx.system.
handleQuery(caseMonthBasis, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseMonthBasis | null> => {
  const L = await loadCase(ctx, p.caseId, "manad");
  if (!L) return null;
  const { c, cfg, contract, today, role } = L;
  const now = ctx.now();
  const current = monthKey(today);
  const q = { caseId: c.id };
  const db = await loadDb(ctx.repo, [
    "activities", "attendance", "check_ins", "monthly_assessments", "monthly_plans", "outcome_events", "deviations", "tasks", "reports", "case_notes", "contract_areas",
    "profiles", "persons", "organizations", "case_area_changes",
  ], {
    activities: q, attendance: q, check_ins: q, monthly_assessments: q, monthly_plans: q, outcome_events: q, deviations: q, reports: q, case_notes: q, case_area_changes: q,
    contract_areas: { contractId: c.contractId }, persons: { id: c.personId }, organizations: { id: { in: [contract.customerId, contract.supplierId] } },
  });
  const prog = cfg.progression;
  // Månaderna: från startmånaden till innevarande månad (eller slutmånaden), senaste först.
  const startM = c.startDate ? monthKey(c.startDate) : null;
  const topM = c.endDate && monthKey(c.endDate) < current ? monthKey(c.endDate) : current;
  const monthly = db.reports.filter((r) => r.kind === "monthly" && r.caseId === c.id);
  // Samma läge som tidslinjens månadsrubrik (monthReportState): under en rättelse är den levererade versionen kvar.
  const deliveredOf = (mk: string) => monthReportState(monthly, c.id, mk).delivered;
  const months: CaseMonthOption[] = [];
  if (startM) for (let mk = topM; mk >= startM; mk = addMonths(mk, -1)) months.push({ month: mk, current: mk === current && c.status !== "closed", delivered: !!deliveredOf(mk) });
  const lastMonth = addMonths(current, -1);
  // Samma regel som rapportjobbet, coachens sparning och AI-utkastet (needsAssessment): en månad med färre inskrivna dagar än
  // avtalets gräns (reportSchedule.monthly.minEnrolledDays, Botkyrka 11) får ingen månadsrapport och ingen månadsbedömning –
  // fliken ber aldrig om en sådan bedömning och väljer inte en sådan förra månad som standard.
  const minDays = cfg.reportSchedule?.monthly?.minEnrolledDays;
  const lastNeeded = monthReportNeed(c, lastMonth, minDays).needed;
  const fallback = lastNeeded ? lastMonth : startM && current > topM ? topM : current;
  const month = p.manad && (months.some((m) => m.month === p.manad) || (startM != null && p.manad < startM) || !startM) ? p.manad : fallback;
  const beforeStart = !startM || month < startM;

  // Progression över tid: bara godkända bedömningar. Rader = de obligatoriska områdena och de valfria som någon gång bedömts.
  const approved = db.monthly_assessments.filter((m) => m.status === "approved").sort(by("month"));
  const optional = prog.optionalAreas.filter((k) => approved.some((m) => m.areas[k]?.level != null));
  const matrix = {
    months: approved.map((m) => m.month),
    rows: [...prog.areas.map((key) => ({ key, optional: false })), ...optional.map((key) => ({ key, optional: true }))].map((r) => ({
      ...r, label: prog.areaLabels[r.key] ?? r.key, levels: approved.map((m) => m.areas[r.key]?.level ?? null),
    })),
    scale: { ...prog.scale } as Record<string, string>,
  };

  const st = monthReportState(monthly, c.id, month);
  const del = beforeStart ? null : st.delivered;
  const pending = del ? st.correction : null;
  const row = st.latest;
  // Ingen månadsrapport för månaden (och ingen rapportrad): i stället för underlaget och "Gör månadsbedömningen" visas talen.
  const need = monthReportNeed(c, month, minDays);
  const noReport: CaseMonthBasis["noReport"] = !beforeStart && !del && !row && !need.needed
    ? { enrolledDays: need.enrolledDays, minDays: need.minDays, assessment: !!assessmentFor(db, c.id, month) }
    : null;
  let gaps: CaseMonthBasis["gaps"] = null;
  let doc: CaseMonthBasis["doc"] = null;
  if (!beforeStart && !del && !noReport) {
    const [customer, supplier] = [db.organizations.find((o) => o.id === contract.customerId), db.organizations.find((o) => o.id === contract.supplierId)];
    const renv: ReportEnv = { cfg, contract: { id: contract.id, startsOn: contract.startsOn, supplierName: supplier?.name ?? "" }, now, activityTypes: ACTIVITY_TYPES };
    const rdb: ReportDb & Pick<Db, "case_notes"> = {
      cases: [c], activities: db.activities, attendance: db.attendance, check_ins: db.check_ins, monthly_assessments: db.monthly_assessments, monthly_plans: db.monthly_plans,
      outcome_events: db.outcome_events, deviations: db.deviations, tasks: db.tasks, audit_log: [], contract_deviations: [], pulse_responses: [], contract_areas: db.contract_areas,
      profiles: db.profiles, price_items: [], reports: [], case_notes: db.case_notes, case_area_changes: db.case_area_changes, first_meeting_no_shows: [], persons: [],
    };
    const m = monthlyPreview(rdb, c.id, month, renv);
    gaps = monthlyGaps(rdb, c.id, month, renv);
    if (m) {
      const stub = { id: row?.id ?? `preview:${c.id}:${month}`, status: row?.status ?? "draft", version: row?.version ?? 1, approvedAt: row?.approvedAt ?? null, deliveredAt: null, superseded: false } as const;
      const participant = displayName(c, db.persons[0] ?? null, "full");
      doc = monthlyDocView(docBase(stub, { customerName: customer?.name ?? "", contract }, db.profiles, row?.recipientUserId ?? c.referrerId), participant, m);
    }
  }
  return {
    months, month, beforeStart, matrix,
    missingMonth: c.status === "active" && lastNeeded && !assessmentFor(db, c.id, lastMonth) ? lastMonth : null,
    noReport, gaps, doc,
    delivered: del ? { reportId: del.id, deliveredAt: del.deliveredAt as string, version: del.version || 1, correctionDraft: pending ? pending.version : null } : null,
    reportId: row?.id ?? null,
    canAssess: role === "coach",
    autoApprovedAt: (() => {
      const ma = assessmentFor(db, c.id, month);
      return ma && isAutoApproved(ma) ? ma.decidedAt : null;
    })(),
  };
});

// ---------------------------------------------------------------- Flik: Progression och resultat (nyckeln handelser, hette Händelser och utfall)
handleQuery(caseEvents, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseEvents | null> => {
  const L = await loadCase(ctx, p.caseId, "handelser");
  if (!L) return null;
  const { c, cfg, team } = L;
  const q = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["outcome_events", "check_ins"], { outcome_events: q, check_ins: q });
  const ev = eventsOf(db, c.id);
  const shown = team ? ev.filter((e) => CONTACT_KINDS.includes(e.kind) || e.kind === "praktik_startad") : ev;
  // Bonusunderlaget är ett ekonomiskt villkor: inte för teamet och inte för begränsade testare (src/api/tester-access.ts).
  const bonus = !team && !hidesCommercial(ctx.actor);
  return {
    events: shown.map((e) => ({
      id: e.id, kind: e.kind, label: eventLabel(e.kind), occurredOn: e.occurredOn, actor: e.actor, note: e.note, verificationKind: e.verificationKind,
      needsVerification: (e.kind === "arbete_paborjat" || e.kind === "studier_paborjade") && !e.verificationKind, possibleBonus: bonus && e.possibleBonus,
    })),
    checkInContacts: checkInContacts(db, c.id),
    result: team ? null : c.status === "closed" ? { endDate: c.endDate, endReasonLabel: endReasonLabel(c.endReason), resultClass: c.resultClass, verifiedAt: c.resultVerifiedAt } : null,
    resultDefinitionUnset: isUnset(cfg.result.definition),
    prototypeDefinition: cfg.result.prototypeDefinition ?? null,
    bonusEnabled: !!cfg.bonus.enabled,
  };
});

/** Arbetsgivarkontakter i godkända avstämningar ("2+" räknas som 2). */
function checkInContacts(db: Pick<Db, "check_ins">, caseId: string): number {
  return checkInsOf(db, caseId).filter((x) => x.status === "approved").reduce((s, x) => {
    const n = x.employerContacts?.count;
    return s + (n === "2+" ? 2 : Number(n) || 0);
  }, 0);
}

// ---------------------------------------------------------------- Flik: Avvikelser
handleQuery(caseDeviations, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseDeviations | null> => {
  const L = await loadCase(ctx, p.caseId, "avvikelser");
  if (!L) return null;
  const { c, env, cfg, today, me } = L;
  const q = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["deviations", "activities", "attendance", "profiles", "memberships"], { deviations: q, activities: q, attendance: q, memberships: { contractId: c.contractId } });
  const rep = repeatedAbsence(db, c.id, env);
  const ownerRoles: readonly Role[] = ["coach", "samordnare", "avtalsansvarig", "handledare"];
  const ownerIds = new Set(db.memberships.filter((m) => ownerRoles.includes(m.role)).map((m) => m.userId));
  const list = deviationsOf(db, c.id);
  // Övriga avvikelser från månadsbedömningen: beskrivningen följer månadens låsning (samma regler som coach.deviationSave).
  const lockedMonths = new Set<string>();
  for (const m of uniq(list.map((dv) => otherDeviationMonth(dv.id)).filter((x): x is string => !!x))) if (await otherDeviationLockFor(ctx, c, m)) lockedMonths.add(m);
  return {
    deviations: list.map((dv) => {
      const open = dv.status === "open";
      const dueAt = dv.followUpOn ? `${dv.followUpOn}T${env.org.alerts.followUpDueTime}` : null;
      const absenceMonth = dv.kind === "absence" ? absenceDeviationMonth(dv.id) : null;
      const otherMonth = otherDeviationMonth(dv.id);
      return {
        id: dv.id, createdAt: dv.createdAt, description: dv.description, assessment: dv.assessment, action: dv.action, ownerId: dv.ownerId,
        ownerName: dv.ownerId ? personName(db.profiles, dv.ownerId) : null, followUpOn: dv.followUpOn, needsCustomerDecision: dv.needsCustomerDecision,
        followUpMeetingAt: dv.followUpMeetingAt, open, fromCheckIn: !!dv.checkInId,
        due: open && dueAt ? { dueAt, sla: pickSla(slaStatus(dueAt, null, env)) } : null,
        automatic: dv.kind === "absence",
        // Antalen räknas om vid varje visning (Karims beslut 2026-11-25) – bara här, aldrig i texten till kommunen.
        counts: absenceMonth ? absenceCountText(absenceCount(db.activities, db.attendance, absenceMonth, env.now)) : null,
        descriptionLocked: dv.kind === "absence" || (!!otherMonth && lockedMonths.has(otherMonth)),
      };
    }),
    repeated: rep ? { count: rep.length, withinDays: cfg.attendance.repeatedAbsenceRule.withinDays } : null,
    owners: db.profiles.filter((u) => ownerIds.has(u.id) && u.active !== false).map((u) => ({ id: u.id, label: `${u.fullName} – ${u.title}` })),
    defaultOwnerId: c.leadCoachId || me,
    defaultFollowUpOn: addWorkingDays(today, 5),
    defaultCallAt: `${addWorkingDays(today, 2)}T10:00`,
    today,
    now: env.now,
  };
});

// ---------------------------------------------------------------- Flik: Praktik
handleQuery(casePlacements, { roles: CASE_ROLES }, async (ctx, p): Promise<CasePlacements | null> => {
  const L = await loadCase(ctx, p.caseId, "praktik");
  if (!L) return null;
  const { c, today } = L;
  const q = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["placements", "employers", "outcome_events", "check_ins"], { placements: q, outcome_events: q, check_ins: q });
  const emp = byId(db.employers);
  return {
    placements: placementsOf(db, c.id).slice().sort(by("startsOn", -1)).map((pl) => {
      const e = emp.get(pl.employerId);
      return {
        id: pl.id, employerName: e?.name ?? null, contactName: e?.contactName ?? null, phone: e?.phone ?? null, status: pl.status, startsOn: pl.startsOn, endsOn: pl.endsOn,
        tasks: pl.tasks, goals: pl.goals, supervisorName: pl.supervisorName, followUpDates: pl.followUpDates ?? [],
        fourRights: pl.fourRights ?? { uppgift: false, handledning: false, timing: false, uppfoljning: false },
      };
    }),
    contacts: eventsOf(db, c.id).filter((e) => CONTACT_KINDS.includes(e.kind)).map((e) => ({ id: e.id, actor: e.actor, label: eventLabel(e.kind), occurredOn: e.occurredOn })),
    checkInContacts: checkInContacts(db, c.id),
    phase: c.phase,
    today,
  };
});

// ---------------------------------------------------------------- Flik: Rapporter
handleQuery(caseReports, { roles: CASE_ROLES }, async (ctx, p) => {
  const L = await loadCase(ctx, p.caseId, "rapporter");
  if (!L) return null;
  const { c, env, today } = L;
  const db = await loadDb(ctx.repo, ["reports"], { reports: { caseId: c.id } });
  const all = byId(db.reports);
  return {
    reports: reportsOf(db, c.id).filter((r) => !r.superseded).map((r): CaseReportRow => {
      const nv = r.correctionPending ? all.get(r.correctionPending) : null;
      return {
        id: r.id, kind: r.kind, kindLabel: reportKindLabel(r.kind),
        periodText: r.month ? cap(monthName(r.month)) : r.kind === "order_confirmation" ? fd(r.periodStart, today) : `${fd(r.periodStart, today)} – ${fd(r.periodEnd, today)}`,
        version: r.version, status: r.status, statusLabel: reportStatusLabel(r.status), correctionVersion: nv && !nv.deliveredAt ? nv.version : null,
        dueAt: r.dueAt, sla: r.dueAt ? pickSla(slaStatus(r.dueAt, r.deliveredAt, env)) : null, provisionalDue: r.provisionalDue, deliveredAt: r.deliveredAt, openedAt: r.openedAt,
      };
    }),
  };
});

// ---------------------------------------------------------------- Flik: Meddelanden
/** Uppslagen som meddelanderaderna behöver – fliken och tidslinjens utfällda text bygger raden med samma funktion. */
async function messageContext(ctx: Ctx, L: Loaded) {
  const [profiles, fromCustomer, supplier, customer] = await Promise.all([
    ctx.repo.table("profiles").list(), customerUserIds(ctx), ctx.repo.table("organizations").get(L.contract.supplierId), ctx.repo.table("organizations").get(L.contract.customerId),
  ]);
  return { profiles, fromCustomer, supplier, customer };
}
type MessageContext = Awaited<ReturnType<typeof messageContext>>;
function messageRowOf(m: Message, x: MessageContext): CaseMessageRow {
  const mine = !x.fromCustomer.has(m.senderId);
  const by = m.readBy.filter((id) => (mine ? x.fromCustomer.has(id) : !x.fromCustomer.has(id)));
  const readText = mine
    ? by.length ? `Läst av kommunen ${m.readAt ? fmtDateTime(m.readAt) : ""}`.trim() : "Inte läst av kommunen än"
    : by.length ? `Läst av ${by.map((id) => personName(x.profiles, id)).join(", ")}` : "Oläst";
  return {
    id: m.id, senderName: personName(x.profiles, m.senderId), mine, orgName: (mine ? x.supplier?.name : x.customer?.name) ?? "", createdAt: m.createdAt,
    meetingRequest: m.kind === "meeting_request", body: m.body, readText,
  };
}

handleQuery(caseMessages, { roles: CASE_ROLES }, async (ctx, p) => {
  const L = await loadCase(ctx, p.caseId, "meddelanden");
  if (!L) return null;
  const [msgs, x] = await Promise.all([ctx.repo.table("messages").list({ caseId: L.c.id }), messageContext(ctx, L)]);
  return { messages: messagesOf({ messages: msgs }, L.c.id).map((m) => messageRowOf(m, x)) };
});

// ---------------------------------------------------------------- Tidslinjens utfällda text (beslut 2026-10-02)
// Meddelandets text eller avstämningens anteckning, hinder och närvarokommentar – hämtas först när posten fälls ut i
// tidslinjen. Samma spärr som fliken (loadCase med flikens namn: teamet får null, kommunen har inte rutten) och samma
// rader som fliken visar (messageRowOf; utkastets anteckning visas inte förrän avstämningen är godkänd). Ingen ctx.audit:
// flikarna loggar inte heller visning av texten – kortets öppning loggas en gång (case.view).
handleQuery(caseTimelineText, { roles: CASE_ROLES }, async (ctx, p): Promise<TimelineText | null> => {
  const [kind, rawId] = p.id.split(":") as ["msg" | "ci", string];
  const L = await loadCase(ctx, p.caseId, kind === "msg" ? "meddelanden" : "avstamningar");
  if (!L) return null;
  if (kind === "msg") {
    const m = await ctx.repo.table("messages").get(rawId);
    if (!m || m.caseId !== L.c.id) return null;
    const x = await messageContext(ctx, L);
    const row = messageRowOf(m, x);
    // Oläst av den som tittar: bara kommunens meddelanden och bara för den som arbetar i ärendet (chef och admin läser utan kvitto).
    const unreadByMe = !row.mine && CASE_WORKERS.includes(L.role) && !m.readBy.includes(L.me);
    return { kind: "message", senderName: row.senderName, orgName: row.orgName, createdAt: row.createdAt, meetingRequest: row.meetingRequest, body: row.body, readText: row.readText, unreadByMe };
  }
  const ci = await ctx.repo.table("check_ins").get(rawId);
  if (!ci || ci.caseId !== L.c.id) return null;
  const approved = ci.status === "approved";
  return {
    kind: "check_in", heldAt: ci.heldAt, approved, note: approved ? ci.note : "", obstacles: ci.obstacles, otherObstacle: approved ? (ci.otherObstacle ?? "") : "",
    attendanceComment: approved ? (ci.attendanceComment ?? "") : "",
  };
});

// ---------------------------------------------------------------- Flik: Historik
/** Händelser i revisionsloggen som text (prototypens AUDIT). */
const AUDIT_TEXT: Record<string, string> = {
  "case.view": "Öppnade deltagarkortet", "case.view_denied": "Försökte öppna deltagarkortet utan behörighet", "pnr.revealed": "Visade personnumret",
  "case.created": "Ärendet skapades", "case.accepted": "Avropet accepterades", "case.declined": "Avropet avböjdes", "case.updated": "Uppgifter ändrades",
  "case.buyer_reference_changed": "Beställarreferensen ändrades", "case.first_meeting_booked": "Första mötet bokades", "case.coach_changed": "Huvudcoach byttes", "case.closed": "Insatsen avslutades",
  "case.started": "Insatsen startades",
  "person.contact_changed": "Kontaktvägen ändrades", "case.area_changed": "Yrkesområdet byttes", "case.start_date_changed": "Startdatumet ändrades",
  // Karims beslut 2026-12-02 (migration 0049): bytets månad räknades om efter avtalets regel.
  "case.area_change_recomputed": "Månaden för bytet av yrkesområde räknades om",
  "case.first_meeting_no_show": "Deltagaren kom inte till första mötet",
  "message.sent": "Säkert meddelande skickades", "deviation.customer_called": "Kommunen kallades till uppföljning", "deviation.saved": "Avvikelse sparades", "deviation.created": "Avvikelse skapades",
  "deviation.auto_created": "Avvikelse skapades automatiskt: ogiltig frånvaro över avtalets gräns",
  "consent.given": "Samtycke registrerades", "consent.declined": "Deltagaren avböjde samtycke", "consent.revoked": "Samtycket återkallades",
  "check_in.saved": "Avstämning sparades som utkast", "check_in.approved": "Avstämning godkändes", "assessment.saved": "Månadsbedömning sparades", "assessment.approved": "Månadsbedömning godkändes",
  "assessment.prefilled": "Månadsbedömningen fylldes i automatiskt", "assessment.ai_accepted": "AI-förslag till nivå godtogs",
  "assessment.ai_applied": "AI-utkastet fylldes i i månadsbedömningen", "assessment.ai_apply_conflict": "AI-utkastet fylldes inte i – bedömningen sparades samtidigt",
  "assessment.ai_redraft": "AI-utkasten gjordes om för månaden", "assessment.ai_needs_review": "AI-utkast som hänvisar till underlaget fylldes inte i", "assessment.ai_reverted": "AI-utkastets ifyllda uppgifter togs bort – samtycket till AI saknas",
  "intake.saved": "Kartläggning sparades", "intake.approved": "Kartläggning godkändes", "event.added": "Händelse registrerades", "result.verified": "Resultat verifierades",
  "check_in.discarded": "Utkast till mötesrapport togs bort", "intake.discarded": "Utkast till kartläggning togs bort",
  "attendance.registered": "Närvaro registrerades", "attendance.registered_all": "Närvaro registrerades för flera tillfällen samma dag", "report.approved": "Rapport godkändes", "report.delivered": "Rapport levererades", "report.corrected": "Rapport rättades", "report.view": "Rapport öppnades", "report.published": "Rapport publicerades",
  "transcript.deleted": "Råtranskript raderades", "ai.run": "AI-körning", "audio.deleted": "Ljudfil raderades", "notify.email": "E-post skickades",
  "voice_note.view": "Visade röstmeddelanden",
  "case_note.created": "Skrev anteckning", "case_note.updated": "Ändrade anteckning", "case_note.removed": "Tog bort anteckning",
  "case_note.used_in_summary": "Använde anteckning i sammanfattningen", "report.downloaded": "Rapport laddades ner som PDF", "report.created": "Rapportutkast skapades",
  // Coachmötet 2026-10-09: automatisk närvaro och gruppaktiviteter (raderna hör till ärendet via details.caseIds).
  "attendance.auto_registered": "Närvaro registrerades automatiskt", "group_activity.created": "Bjöds in till en ny gruppaktivitet",
  "group_activity.updated": "Gruppaktiviteten ändrades", "group_activity.invited": "Bjöds in till gruppaktivitet", "group_activity.removed_participant": "Togs bort från gruppaktivitet",
  "group_activity.cancelled": "Gruppaktiviteten ställdes in", "group_activity.view": "Öppnade aktivitetsvyn",
  // Den interna månadsrapporten (Karims beslut 2026-11-18): raden hör till ärendet via details.caseIds – bara chef och admin läser loggen.
  "monthly_overview.viewed": "Visades i den interna månadsrapporten", "monthly_overview.downloaded": "Kom med i den interna månadsrapporten som PDF",
  // Spår G: meddelandet till deltagaren och gruppmålet (internt – bara Miljonbemanning ser Historik).
  "group_activity.notified": "Fick meddelande om gruppaktivitet", "group_goal.marked": "Gruppmål markerades",
  // Karims beslut 2026-10-22: målgruppen (nivå eller yrkesområde) bjuder in och tar bort automatiskt; återkommande aktiviteter.
  "group_activity.audience_synced": "Inbjudan ändrades automatiskt (nivå eller yrkesområde)", "group_activity_series.updated": "Den återkommande aktiviteten ändrades",
  // Bilagorna till beställningen (beslut 2026-10-07) – aldrig filnamnet.
  "attachment.upload_started": "Började ladda upp en bilaga", "attachment.uploaded": "Laddade upp en bilaga", "attachment.rejected": "En bilaga togs inte emot",
  "attachment.linked": "Bilagor kopplades till beställningen", "attachment.removed": "Tog bort en bilaga", "attachment.viewed": "Hämtade en bilaga",
  "attachment.deleted": "En bilaga raderades",
  // Karims beslut 2026-11-11: Ändra tid och SMS att skicka.
  "activity.moved": "Tillfället fick ny tid", "group_activity_series.occurrence_moved": "Ett tillfälle i den återkommande aktiviteten fick ny tid",
  "outbound_message.sent_manually": "SMS till deltagaren skickades för hand",
  // Delmålen (Karims beslut 2026-11-11 och 2026-12-02): bara läget och datum – aldrig delmålets namn.
  "case_progress_goal.training_auto": "Delmål tränas – registrerat automatiskt vid närvaro", "case_progress_goal.achieved": "Delmål markerades som uppnått",
  "case_progress_goal.undone": "Uppnått delmål ångrades", "case_progress_goal.moved": "Delmål vid start fick det nya startdatumet",
  "case_progress_goal.start_pending": "Delmålen vid start ska sättas automatiskt", "case_progress_goal.start_deferred": "Delmålen vid start väntar på startdatumet",
  "case_progress_goal.start_done": "Delmålen vid start sattes automatiskt",
};
/** Filerna på deltagarkortet (details.fileKind participant, Karims beslut 2026-10-29) – egna texter, aldrig filnamnet. */
const PARTICIPANT_FILE_AUDIT_TEXT: Record<string, string> = {
  "attachment.upload_started": "Började ladda upp en fil på deltagarkortet", "attachment.uploaded": "Laddade upp en fil på deltagarkortet",
  "attachment.rejected": "En fil på deltagarkortet togs inte emot", "attachment.removed": "Tog bort en fil från deltagarkortet",
  "attachment.viewed": "Hämtade en fil från deltagarkortet", "attachment.deleted": "En fil på deltagarkortet raderades automatiskt",
};
/** Fälten i en ändrad gruppaktivitet som ord (Historik). */
const GROUP_FIELD_WORD: Record<string, string> = {
  name: "namn", kind: "typ", startsAt: "tid", durationMin: "längd", location: "plats", responsibleId: "ansvarig", goal: "gruppmål",
};

type LogEntry = { id: string; occurredAt: string; actorId: string | null; action: string; entity: string; entityId: string | null; details: Record<string, unknown>; text?: string };

handleQuery(caseHistory, { roles: CASE_ROLES }, async (ctx, p): Promise<CaseHistory | null> => {
  const L = await loadCase(ctx, p.caseId, "historik");
  if (!L) return null;
  const { c, role, me, today } = L;
  const q = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["case_status_history", "profiles", "reports", "check_ins", "monthly_assessments", "intake_assessments", "messages", "attendance", "case_area_changes"], {
    case_status_history: q, reports: q, check_ins: q, monthly_assessments: q, intake_assessments: q, messages: q, attendance: q, case_area_changes: q,
  });
  // Bytenas månad som den står nu (Karims beslut 2026-12-02 räknade om byten som redan var gjorda – loggraden har månaden då).
  const areaChangeMonth = new Map(db.case_area_changes.map((x) => [x.id, x.effectiveMonth]));
  const name = (id: string | null | undefined) => personName(db.profiles, id);
  // Coach och handledare ser bara statushistoriken och sina egna åtgärder – aldrig andras poster (t.ex. vem som öppnat kortet).
  const ownOnly = role === "coach" || role === "handledare";
  const repIds = new Set(db.reports.map((r) => r.id));
  // Revisionsloggen läses via ctx.repo: behörigheten (policyn/RLS) avgör vilka poster rollen ser.
  const caseAudit = (await ctx.repo.table("audit_log").list({ contractId: c.contractId })).filter(
    (x) =>
      x.entityId === c.id || x.details?.caseId === c.id || (Array.isArray(x.details?.caseIds) && x.details.caseIds.includes(c.id)) ||
      (x.entity === "report" && !!x.entityId && repIds.has(x.entityId)) || (x.entity === "person" && x.entityId === c.personId),
  );
  // Delmålen vid start (Karims beslut 2026-12-02): markeringen att steget ska göras står bara kvar så länge steget varken är gjort
  // eller uppskjutet – annars säger de raderna samma sak.
  const startGoalsSettled = caseAudit.some((x) => x.entityId === c.id && (x.action === START_GOALS_DONE || x.action === START_GOALS_DEFERRED));
  const audit = startGoalsSettled ? caseAudit.filter((x) => x.action !== START_GOALS_PENDING) : caseAudit;
  const auditOwn: LogEntry[] = ownOnly ? audit.filter((x) => x.actorId === me && !VIEW_ACTIONS.includes(x.action)) : audit;
  const log = (ownOnly ? [...auditOwn, ...ownActions(db, c, me, auditOwn, today)] : auditOwn).slice().sort(by<LogEntry>("occurredAt", -1));

  // Revisionsloggens poster ser bara chef och admin (policy.ts audit_log) – för en deltagarfil står bara att något hände, aldrig
  // filens typ eller namn (de ser inte filerna, Karims beslut 2026-10-29).
  const actionText = (x: LogEntry): string =>
    (x.details?.fileKind === "participant" ? PARTICIPANT_FILE_AUDIT_TEXT[x.action] : undefined) ?? AUDIT_TEXT[x.action] ?? x.action;
  const detailText = (x: LogEntry): string => {
    const dt = x.details ?? {};
    const s = (v: unknown) => (typeof v === "string" ? v : "");
    // Bilagor och deltagarfiler: bara orsaken i klarspråk (städningen) – aldrig filnamnet eller deltagarfilens typ.
    if (x.action.startsWith("attachment.")) return s(dt.reason) ? reasonWord(s(dt.reason)) : "";
    if (x.action === "case.coach_changed") return `${name(s(dt.from))} → ${name(s(dt.to))}. Orsak: ${s(dt.reason) || "–"}`;
    // Byt yrkesområde: koderna och från vilken månad fakturan räknas på det nya (bytets månad som den står nu) – motiveringen står
    // i anteckningen.
    if (x.action === "case.area_changed") {
      const month = areaChangeMonth.get(s(dt.changeId)) ?? s(dt.effectiveMonth);
      return `${s(dt.fromArea)} → ${s(dt.toArea)}${month ? `, fakturan från ${monthName(month)}` : ""}`;
    }
    if (x.action === "case.area_change_recomputed") return `Fakturan från ${monthName(s(dt.effectiveMonth))} i stället för ${monthName(s(dt.previousEffectiveMonth))}`;
    // Ändra startdatum: datumen och hur många tillfällen före det nya datumet som togs bort – motiveringen står i anteckningen.
    // En ändring som avbröts har en rad med failed och en rad när den gjordes klar (finishedBy, av en kollega eller systemet).
    if (x.action === "case.start_date_changed") {
      const removed = Array.isArray(dt.removedActivityIds) ? dt.removedActivityIds.length : 0;
      const months = Array.isArray(dt.droppedMonths) ? (dt.droppedMonths as string[]).map((m) => monthName(m)) : [];
      const dates = `${dt.finishedBy ? "Gjordes klar: " : ""}${fmtDate(s(dt.from))} → ${fmtDate(s(dt.to))}`;
      if (dt.failed === true) return `${dates}, avbröts – görs klart automatiskt`;
      return [dates, removed ? `${plural(removed, "tillfälle", "tillfällen")} före det nya datumet togs bort` : "", months.length ? `utan månadsrapport: ${months.join(", ")}` : ""]
        .filter(Boolean).join(", ");
    }
    // Första mötet bokat, ombokat eller flyttat till startdagen när deltagaren kom före det bokade mötet (Karims beslut 2026-11-09).
    if (x.action === "case.first_meeting_booked") {
      return [
        s(dt.at) ? fmtDateTimeLong(s(dt.at)) : "", dt.reason === "came_earlier" ? "flyttat – deltagaren kom före det bokade mötet" : "",
        dt.reason === "after_no_show" || dt.afterNoShow === true ? "efter att deltagaren inte kom – orderbekräftelsen står kvar" : "",
      ].filter(Boolean).join(", ");
    }
    // Deltagaren kom inte till första mötet (Karims beslut 2026-11-09): bara slaget – aldrig orsaken (den står inte i loggen).
    if (x.action === "case.first_meeting_no_show") return NO_SHOW_KIND_LABEL[s(dt.kind) as FirstMeetingNoShowKind] ?? "";
    // Anteckningar: aldrig texten – bara vems anteckning som togs bort och vilken månads sammanfattning den användes i.
    if (x.action === "case_note.removed") return s(dt.authorId) && s(dt.authorId) !== x.actorId ? `Anteckning skriven av ${name(s(dt.authorId))}` : "";
    if (x.action === "case_note.used_in_summary") return s(dt.month) ? `Månadsbedömning ${monthName(s(dt.month))}` : "";
    // Automatisk månadsbedömning (Karims beslut 2026-10-22): månaden – och vid godkännandet antalen per ursprung.
    if (x.action === "assessment.prefilled") return s(dt.month) ? `Månadsbedömning ${monthName(s(dt.month))}` : "";
    if (x.action === "assessment.ai_accepted") return plural(Number(dt.count ?? 0), "område", "områden");
    if (x.action === "assessment.approved" && dt.reviewed === true) {
      return `Genomgången · ${plural(Number(dt.coachAreas ?? 0) + Number(dt.aiAccepted ?? 0), "område", "områden")} valda, ${plural(Number(dt.autoAreas ?? 0), "automatiskt", "automatiska")}`;
    }
    // Delmålen (Karims beslut 2026-11-11 och 2026-12-02): datum och läge – aldrig delmålets namn (raden har bara id:n).
    if (x.action === "case_progress_goal.achieved") return [fmtDate(s(dt.achievedOn)), dt.reason === "start" ? "automatiskt när insatsen startade" : ""].filter(Boolean).join(", ");
    if (x.action === "case_progress_goal.undone") return dt.to === "training" ? "Ändrat till Tränar" : "Ändrat till Inte påbörjat";
    if (x.action === "case_progress_goal.moved") return `${fmtDate(s(dt.previousOn))} → ${fmtDate(s(dt.achievedOn))}`;
    if (x.action === "case_progress_goal.start_deferred" || x.action === "case_progress_goal.start_pending") return `Startdatum ${fmtDate(s(dt.startDate))}`;
    if (x.action === "case_progress_goal.start_done") return plural(Array.isArray(dt.goalIds) ? dt.goalIds.length : 0, "delmål", "delmål");
    if (x.action === "case_progress_goal.training_auto") return plural(Number(dt.count ?? 0), "delmål", "delmål");
    // Nivå, grupp och tagg (internt): bara typen – namnen står i deltagarkortets huvud.
    if (x.action === "grouping_member.added" || x.action === "grouping_member.removed") return GROUPING_KIND_LABEL[s(dt.kind) as GroupingKind] ?? "";
    // "Markera alla som närvarande": antalet tillfällen den dagen (alla deltagare) – raden hör till flera ärenden.
    if (x.action === "attendance.registered_all") return plural(Number(dt.count ?? 0), "tillfälle", "tillfällen");
    // Automatisk närvaro: antalet tillfällen i körningen (alla deltagare i avtalet) – frånvaro registrerar coachen.
    if (x.action === "attendance.auto_registered") return `${plural(Number(dt.count ?? 0), "tillfälle", "tillfällen")} – ändra till frånvaro under Närvaro om deltagaren inte var där`;
    // Gruppaktiviteter: tiden och vad som ändrades – aldrig namnet eller platsen.
    // Gruppmålet: bara valet – aldrig målets text.
    if (x.action === "group_goal.marked") return dt.achieved === false ? "Klarade inte" : "Klarade";
    // Meddelandet till deltagaren: mallens namn och aktivitetens tid.
    if (x.action === "group_activity.notified") return [templateLabel(s(dt.template)), s(dt.startsAt) ? fmtDateTimeLong(s(dt.startsAt)) : ""].filter(Boolean).join(", ");
    // Tillfället i gruppaktiviteten låg före ett nytt startdatum och togs bort med ändringen.
    if (x.action === "group_activity.removed_participant" && dt.via === "start_date_changed") return "Låg före det nya startdatumet";
    if (x.action.startsWith("group_activity.")) {
      if (Array.isArray(dt.fields)) return `Ändrat: ${(dt.fields as string[]).map((f) => GROUP_FIELD_WORD[f] ?? f).join(", ")}`;
      if (s(dt.startsAt)) return fmtDateTimeLong(s(dt.startsAt));
      return "";
    }
    // Automatisk utkastsparning loggas en gång per besök på sidan.
    if (dt.autosave === true) return "Sparades automatiskt";
    if (dt.reason) return String(dt.reason);
    if (dt.status && x.entity === "attendance") return attLabel(s(dt.status));
    if (dt.at) return fmtDateTimeLong(s(dt.at));
    if (dt.kind) return reportKindLabel(s(dt.kind)) !== dt.kind ? reportKindLabel(s(dt.kind)) : eventLabel(s(dt.kind));
    // Fältnamnen på svenska med revisionsloggens ordlista (t.ex. person.contact_changed: "Fält: kontaktväg, e-post").
    if (Array.isArray(dt.fields)) return `Fält: ${dt.fields.map((f) => fieldWord(String(f))).join(", ")}`;
    return "";
  };
  return {
    ownOnly,
    items: historyOf(db, c.id).map((h): CaseHistoryItem => {
      const coachChange = !!h.fromCoach && !!h.toCoach && h.fromCoach !== h.toCoach;
      const reason = (END_REASONS as readonly string[]).includes(h.reason) ? endReasonLabel(h.reason) : h.reason;
      return {
        id: h.id,
        icon: coachChange ? "users" : h.toStatus === "closed" ? "check-square" : h.toStatus === "declined" ? "x-circle" : h.toStatus === "confirmed" ? "check" : "inbox",
        filled: h.toStatus === "closed", red: h.toStatus === "declined",
        title: coachChange ? `Huvudcoach bytt: ${name(h.fromCoach)} → ${name(h.toCoach)}` : `${h.fromStatus && h.fromStatus !== h.toStatus ? `${statusLabel(h.fromStatus)} → ` : ""}${statusLabel(h.toStatus)}`,
        sub: `${fmtDateTime(h.changedAt)} · ${name(h.changedBy)}`,
        reason: reason || null,
        customerNotifiedAt: h.customerNotifiedAt,
        leadCoachName: !coachChange && h.toCoach && h.toStatus === "confirmed" ? name(h.toCoach) : null,
      };
    }),
    log: log.map((x) => ({ id: x.id, occurredAt: x.occurredAt, actorName: name(x.actorId), text: actionText(x), sub: clip(x.text || detailText(x), 90) })),
  };
});

/**
 * Coachens och handledarens egna åtgärder: det personen själv har godkänt, skickat eller registrerat (testdatat har ingen
 * revisionslogg för äldre händelser). Dubbletter mot revisionsloggen tas bort (prototypens ownActions).
 */
function ownActions(db: Pick<Db, "check_ins" | "monthly_assessments" | "intake_assessments" | "messages" | "attendance">, c: Case, me: string, auditOwn: LogEntry[], today: string): LogEntry[] {
  const have = new Set(auditOwn.map((x) => `${x.action}:${x.entityId}`));
  const haveAt = new Set(auditOwn.map((x) => `${x.action}@${x.occurredAt}`));
  const out: LogEntry[] = [];
  const push = (action: string, entityId: string, at: string | null, text: string) => {
    if (!at || have.has(`${action}:${entityId}`) || haveAt.has(`${action}@${at}`)) return;
    out.push({ id: `own-${action}-${entityId}`, occurredAt: at, actorId: me, action, entity: "case", entityId, details: {}, text });
  };
  for (const x of checkInsOf(db, c.id)) if (x.status === "approved" && x.approvedBy === me) push("check_in.approved", x.id, x.approvedAt, `Avstämningen ${fd(x.heldAt, today)}`);
  for (const x of assessmentsOf(db, c.id)) if (x.status === "approved" && x.decidedBy === me) push("assessment.approved", x.id, x.decidedAt, cap(monthName(x.month)));
  const ia = intakeOf(db, c.id);
  if (ia && ia.status === "approved" && ia.approvedBy === me) push("intake.approved", ia.id, ia.approvedAt, "");
  for (const m of messagesOf(db, c.id)) if (m.senderId === me) push("message.sent", m.id, m.createdAt, m.kind === "meeting_request" ? "Kallelse till uppföljning" : clip(m.body, 60));
  const att = groupBy(db.attendance.filter((a) => a.caseId === c.id && a.registeredBy === me && a.registeredAt && !have.has(`attendance.registered:${a.id}`)), (a) => a.registeredAt.slice(0, 10));
  for (const [day, xs] of Object.entries(att)) {
    const at = xs.map((a) => a.registeredAt).sort().pop() as string;
    out.push({ id: `own-att-${day}`, occurredAt: at, actorId: me, action: "attendance.registered", entity: "attendance", entityId: null, details: {}, text: plural(xs.length, "tillfälle", "tillfällen") });
  }
  return out;
}

// ---------------------------------------------------------------- arenden.visaPersonnummer
handleCommand(caseRevealPnr, { roles: CASE_ROLES, silent: true }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  const access = caseAccessIn(c, ctx.actor, await accessSourceFor(ctx, [c]));
  if (access !== "full") return fail("forbidden", "Din roll kan inte visa personnumret.");
  const person = await ctx.repo.table("persons").get(c.personId);
  const pnr = person ? decodePnr(ctx.crypto, person) : "";
  if (!person || !pnr) return fail("missing", "Personnummer saknas.");
  await ctx.audit({ action: "pnr.revealed", entity: "person", entityId: person.id, contractId: c.contractId, details: { caseId: c.id } });
  return ok({ pnr });
});

