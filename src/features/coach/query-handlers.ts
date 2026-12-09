// Frågor för coachens skärmar (Min vecka, närvaro, avstämning, månadsbedömning, kartläggning, händelser och avslut).
// Port av vyerna i prototyp/src/views/coach.js: samma urval, regler och siffror. Beräkningarna görs med funktionerna i
// src/core och datat läses via ctx.repo (behörigheten gäller). Registreras via handlers.ts – importeras aldrig av skärmar.
import { handleQuery, type Ctx } from "@/api/server";
import { hidesCommercial, visibleNotifications } from "@/api/tester-access";
import { loadDb } from "@/api/load";
import { alerts, type AlertItem } from "@/core/alerts";
import { heldTaskReasons, isAutoApproved } from "@/core/auto-approve";
import { progressStepLabel } from "@/core/bonus";
import { attendanceStats, repeatedAbsence, unregistered } from "@/core/attendance";
import { phaseSince, stuck } from "@/core/cases";
import { autoAttendanceOf, bonusModel, isOperational, isUnset, progressionRuleText, recordingMaxMinutes, reportDeliveryEmail, slaRule, type OperationalConfig, type ProgressLevel } from "@/core/config";
import { assessmentFor, attendanceFor, checkInsOf, consentOf, eventsOf, intakeOf, latestCheckIn, planOf } from "@/core/db-index";
import { deadlines, type DeadlineItem } from "@/core/deadlines";
import { domainEnv, type DomainEnv } from "@/core/env";
import { canRegisterNoShow, currentNoShow, firstMeetingPassed, noShowOpen, noShowSentence } from "@/core/first-meeting";
import {
  ABSENCE_REASONS, areaName, caseNoteKindLabel, END_REASONS, END_REASON_LABEL, EVENT_KINDS, EVENT_LABEL, eventLabel, personName, phaseLabel, phaseName, reportStatusLabel,
} from "@/core/labels";
import { hasPrefill, levelSourceOf, withAutoAreas } from "@/core/monthly-prefill";
import { notificationsFor, progressionWatch } from "@/core/progression";
import { monthReportNeed } from "@/core/report-schedule";
import { scopeToContract } from "@/core/scope";
import { avropDue, finalReportWorkingDays, monthlyReportDueAt, slaStatus } from "@/core/sla";
import { addDays, addMonths, addWorkingDays, dayOf, fmtDate, isoWeek, monday, monthEnd, monthKey, weekMonday, WEEKDAYS, type LocalDate, type LocalDateTime, type MonthKey } from "@/core/time";
import { coachCases, leadCoachFirstName } from "../_shared/coach-cases";
import { by, uniq } from "@/core/util";
import { weeklyReport } from "@/core/weekly-report";
import { intakeGoalOf } from "@/core/weekly-goal";
import type { Case, CheckIn, Contract, MonthlyPrefill, Person, Report } from "@/data/schema";
// Mall 02:s listor (aktivitetstyper, hinder, veckomål per fas) och yrkesspåren per avtalsområde. Samma listor som den
// simulerade AI:n använder (src/features/_shared/ai-sim.ts) – flyttas till avtalskonfigurationen när mallarna är fastställda.
import { ACTIVITY_TYPES, GOALS, OBSTACLES, TRACKS } from "@/data/seed/constants";
import { orgSettingsFor } from "../_shared/context";
import { ordersToReceive } from "../_shared/intake";
import { aiOff, internalNoteIds, RECORDING_BLOCK_TEXT, recordingBlock } from "../_shared/ai-port";
import { draftNeedsReview } from "../_shared/auto-approve-holds";
import { recordingOffered } from "../_shared/ai-types";
import { aiRunError, type MonthlyDraftOutput } from "../_shared/voice-jobs";
import { loadPrefill } from "../_shared/monthly-prefill";
import { otherDeviationLockFor } from "../_shared/other-deviation";
import { otherDeviationId } from "@/core/deviations";
import { todaysGroupActivities } from "../aktiviteter/today";
import {
  aiRunInfo, assessmentPage, casePicker, checkInAttendance, checkInPage, checkInReceipt, eventsPage, intakePage, minVecka, narvaroView,
  type CaseHead, type CasePickerRow, type CheckInView, type CoachGate, type CoachSla, type MinVeckaView, type NarvaroReport, type NarvaroRow,
  type NarvaroWeek, type ReferrerView,
} from "./api";

// ---------------------------------------------------------------- Gemensamt
const GATE_NOT_FOUND: CoachGate = { title: "Ärendet finns inte", text: "Välj ett av dina ärenden i listan." };
const GATE_NOT_MINE: CoachGate = { title: "Du saknar åtkomst till ärendet", text: "Kontakta samordnaren om du behöver åtkomst." };

const sla = (dueAt: LocalDateTime, env: Pick<DomainEnv, "now">): CoachSla => {
  const s = slaStatus(dueAt, null, env);
  return { label: s.label, tone: s.tone };
};
const nameOf = (p: Pick<Person, "firstName" | "lastName"> | null | undefined): string => (p ? `${p.firstName} ${p.lastName}` : "–");
/** "Nadia W." – kortnamn i kalendern. Skyddade personuppgifter visas med fullt namn (bara för namngiven coach), som i prototypen. */
const shortNameOf = (p: Pick<Person, "firstName" | "lastName" | "protectedIdentity"> | null | undefined): string =>
  !p ? "–" : p.protectedIdentity ? nameOf(p) : `${p.firstName} ${p.lastName.charAt(0)}.`;

/** Avtalens miljö (konfiguration, interna regler, klocka) – en gång per avtal och anrop. */
function envCache(ctx: Ctx) {
  const cache = new Map<string, Promise<DomainEnv | null>>();
  return (contractId: string): Promise<DomainEnv | null> => {
    let p = cache.get(contractId);
    if (!p) {
      p = (async () => {
        const contract: Contract | null = await ctx.repo.table("contracts").get(contractId);
        if (!contract || !isOperational(contract.config)) return null;
        return domainEnv(contract, await orgSettingsFor(ctx, contract), ctx.now());
      })();
      cache.set(contractId, p);
    }
    return p;
  };
}

/** Aktörens första avtal med driftkonfiguration (texter som "måndag 10.00" och interna regler). */
async function primaryEnv(ctx: Ctx, envOf: (id: string) => Promise<DomainEnv | null>, preferred: readonly string[] = []): Promise<DomainEnv | null> {
  for (const id of uniq([...preferred, ...ctx.actor.contractIds])) {
    const env = await envOf(id);
    if (env) return env;
  }
  return null;
}

// ---------------------------------------------------------------- Avtalets tidsgränser (prototypens slaCfg-hjälpare)
type SlaCfg = Pick<OperationalConfig, "sla">;
/** Registrering av förra veckans närvaro: måndag 10.00 veckan efter (Botkyrka). */
function regDueFor(cfg: SlaCfg, weekMonday: LocalDate): LocalDateTime | null {
  const r = slaRule(cfg, "veckorapport_registrering");
  return r?.time ? `${addDays(weekMonday, 7 + (r.weekday ?? 0))}T${r.time}` : null;
}
const weeklyRuleText = (cfg: SlaCfg, key: string): string => {
  const r = slaRule(cfg, key);
  return r?.time ? `${WEEKDAYS[r.weekday ?? 0]} ${r.time.replace(":", ".")}` : "Ej fastställt";
};
const monthDueFor = (cfg: SlaCfg, month: MonthKey): LocalDateTime | null => monthlyReportDueAt(cfg, month);
function monthDueNote(cfg: SlaCfg): string {
  const r = slaRule(cfg, "manadsrapport");
  if (r && !isUnset(r.due) && r.due != null) return "Sista dag enligt avtalet";
  const n = r?.proposal?.nthWorkingDay;
  return n != null ? `Sista dag ej fastställd – förslag ${n}:e arbetsdagen` : "Sista dag ej fastställd";
}

// ---------------------------------------------------------------- Ärendet
type CaseCtx = { c: Case; person: Person | null; env: DomainEnv; head: CaseHead; referrer: ReferrerView };

/**
 * Ärendet för en ärendevy (prototypens gate). Coachen arbetar i alla ärenden i avtalet (beslut 2026-10-09) – full åtkomst
 * = personen är läsbar via ctx.repo (vid den vilande spärren för skyddade personuppgifter bara för huvudcoachen).
 * Ett ärende som coachen inte får läsa ger "Du saknar åtkomst" om det finns – ctx.system används bara för att se att
 * ärendet finns (ja/nej), inga uppgifter om ärendet lämnas ut.
 */
async function caseFor(ctx: Ctx, caseId: string, envOf: (id: string) => Promise<DomainEnv | null>): Promise<CaseCtx | { gate: CoachGate }> {
  const c = await ctx.repo.table("cases").get(caseId);
  if (!c) return { gate: (await ctx.system.table("cases").get(caseId)) ? GATE_NOT_MINE : GATE_NOT_FOUND };
  const person = await ctx.repo.table("persons").get(c.personId);
  if (!person) return { gate: GATE_NOT_MINE };
  const env = await envOf(c.contractId);
  if (!env) return { gate: GATE_NOT_FOUND };
  const areas = await ctx.repo.table("contract_areas").list({ contractId: c.contractId });
  const head: CaseHead = {
    caseId: c.id, caseNumber: c.caseNumber, name: nameOf(person), protected: !!person?.protectedIdentity, phase: c.phase, phaseName: phaseName(env.cfg, c.phase),
    status: c.status, areaName: areaName(areas, c.primaryAreaCode), track: c.vocationalTrack || "Yrkesspår inte valt",
  };
  return { c, person, env, head, referrer: await referrerOf(ctx, c) };
}

/** Beställande handläggare (namn och enhet) – kontot om det finns, annars kontaktuppgifterna i beställningen. */
async function referrerOf(ctx: Ctx, c: Case): Promise<ReferrerView> {
  const p = c.referrerId ? await ctx.repo.table("profiles").get(c.referrerId) : null;
  return { id: p ? p.id : null, name: p?.fullName ?? c.referrerName ?? null, unit: p?.customerUnit ?? c.referrerUnit ?? null };
}

/**
 * Coachens ärenden med personerna: alla ärenden i avtalen där personen har rollen coach (Karims beslut 2026-11-11: "Alla ser
 * alla") – inte bara de där hen är huvudcoach. Huvudcoachen styr bara notiser, mejl, påminnelser och kommunens kontakt.
 */
async function myCases(ctx: Ctx) {
  const cases = await coachCases(ctx);
  const persons = cases.length ? await ctx.repo.table("persons").list({ id: { in: uniq(cases.map((c) => c.personId)) } }) : [];
  const personOf = new Map(persons.map((p) => [p.id, p]));
  return { cases, person: (c: Case) => personOf.get(c.personId) ?? null };
}

// ================================================================ Min vecka
/** Vyer som coachen kan öppna (länkar i flaggor och deadlines). Inkorgen, ledningen och ekonomin är inte coachens. */
const COACH_VIEWS = new Set(["arende.kort", "arenden.lista", "coach.minvecka", "coach.narvaro", "coach.avstamning", "coach.manad", "coach.kartlaggning", "coach.handelse", "rapporter.lista", "rapport.visa", "notiser"]);
const coachHref = (x: Pick<AlertItem | DeadlineItem, "link" | "href">): string | null => (COACH_VIEWS.has(x.link.view) ? x.href : null);

handleQuery(minVecka, { roles: ["coach"] }, async (ctx): Promise<MinVeckaView> => {
  const me = ctx.actor.userId;
  const now = ctx.now();
  const today = dayOf(now);
  const mon = monday(today);
  const lastMon = addDays(mon, -7);
  const envOf = envCache(ctx);
  const { cases, person } = await myCases(ctx);
  const ids = cases.map((c) => c.id);
  const byCase = { caseId: { in: ids } };
  const db = await loadDb(
    ctx.repo,
    ["activities", "attendance", "check_ins", "monthly_assessments", "reports", "placements", "alert_acks", "profiles", "memberships", "deviations",
      "user_notifications", "notification_reads", "messages", "contract_deviations", "billing_runs", "price_items", "buyer_references", "invoice_drafts",
      "invoice_lines", "billing_week_approvals", "pulse_responses", "inbound_emails", "case_area_changes", "first_meeting_no_shows"],
    {
      activities: byCase, attendance: byCase, check_ins: byCase, monthly_assessments: byCase, placements: byCase, deviations: byCase, messages: byCase, invoice_lines: byCase,
      case_area_changes: byCase, first_meeting_no_shows: byCase, user_notifications: { recipientId: me },
    },
  );
  // Bonusnotiserna visas inte för begränsade testare (ett ekonomiskt villkor).
  const all = { ...db, user_notifications: visibleNotifications(ctx.actor, db.user_notifications), cases };
  const main = await primaryEnv(ctx, envOf, cases.map((c) => c.contractId));
  if (!main) throw new Error("Inget avtal med driftkonfiguration");
  const envs = (await Promise.all(uniq([main.contractId, ...cases.map((c) => c.contractId)]).map(envOf))).filter((e): e is DomainEnv => !!e);
  const caseById = new Map(cases.map((c) => [c.id, c]));
  const active = cases.filter((c) => c.status === "active");
  const activeIds = new Set(active.map((c) => c.id));
  // Insatser att starta (beslut 2026-10-08): bekräftade ärenden vars första möte är i dag eller har passerat.
  const toStart = cases.filter((c) => c.status === "confirmed" && !!c.firstMeetingAt && dayOf(c.firstMeetingAt) <= today).sort(by<Case>("firstMeetingAt"));
  // Deltagaren kom inte till första mötet (Karims beslut 2026-11-09) – läst via ctx.repo ovan (policyn för first_meeting_no_shows).
  const noShows = db.first_meeting_no_shows;

  // Närvaro att registrera (förra veckan)
  // Alla deltagare i coachens avtal (Karims beslut 2026-11-11) – inte bara huvudcoachens.
  const unreg = unregistered(all, null, lastMon, addDays(lastMon, 6), main);
  const regDue = regDueFor(main.cfg, lastMon);
  const unregByCase = new Map<string, typeof unreg>();
  for (const x of unreg) unregByCase.set(x.case.id, [...(unregByCase.get(x.case.id) ?? []), x]);
  const referrers = new Set(cases.map((c) => c.referrerId).filter(Boolean));
  const waiting = db.reports.filter((r) => r.kind === "weekly_attendance" && r.week === isoWeek(lastMon).key && r.status === "waiting" && r.recipientUserId && referrers.has(r.recipientUserId));

  // I dag: enskilda tillfällen och gruppaktiviteter (en rad per aktivitet – deltagarnas tillfällen visas i aktivitetsvyn).
  const todaysAll = db.activities.filter((a) => dayOf(a.startsAt) === today && activeIds.has(a.caseId)).sort(by("startsAt"));
  const todays = todaysAll.filter((a) => !a.groupActivityId);
  const myGroupIds = new Set(todaysAll.map((a) => a.groupActivityId).filter((x): x is string => !!x));
  // Nästa (den svarta knappen): bara coachens egna möten – huvudcoach eller i teamet – och gruppaktiviteter där coachen är
  // ansvarig eller har egna deltagare. Alla coacher ser alla deltagare, men nästa möte är ens eget (granskningen 2026-11-11).
  const teamCaseIds = new Set((await ctx.repo.table("case_team").list({ userId: me })).map((t) => t.caseId));
  const own = (caseId: string) => caseById.get(caseId)?.leadCoachId === me || teamCaseIds.has(caseId);
  const ownGroupIds = new Set(todaysAll.filter((a) => own(a.caseId)).map((a) => a.groupActivityId).filter((x): x is string => !!x));
  const ownGroup = new Set<string>();
  const groups = await todaysGroupActivities(ctx, today, (g) => {
    if (g.responsibleId === me || ownGroupIds.has(g.id)) ownGroup.add(g.id);
    return g.responsibleId === me || myGroupIds.has(g.id);
  });
  const nextSingle = todays.find((a) => a.startsAt >= now && own(a.caseId)) ?? null;
  const nextGroup = groups.find((g) => g.startsAt >= now && ownGroup.has(g.id)) ?? null;
  const next = nextGroup && (!nextSingle || nextGroup.startsAt < nextSingle.startsAt) ? null : nextSingle;
  const ciToday = (caseId: string): CheckIn | null => checkInsOf(all, caseId).find((x) => dayOf(x.heldAt) === today) ?? null;

  // AI-utkast och månadsbedömningar (förra månaden)
  const drafts = db.check_ins.filter((x) => x.status === "draft" && x.ai && caseById.has(x.caseId)).sort(by("heldAt"));
  const pm = addMonths(monthKey(today), -1);
  const assessments = cases.map((c) => ({ c, ma: assessmentFor(all, c.id, pm) })).filter((x) => x.ma);
  const maOpen = assessments.filter((x) => x.ma?.status !== "approved");

  // Nya beställningar att ta emot (Karims beslut 2026-11-09): bara för avtalets intagsansvarige – tom lista för andra coacher.
  // Läst via behörigheten (ärendena, personerna och handläggarnas profiler); tidsgränsen är avropets svarstid i ärendets avtal.
  const receive = await ordersToReceive(ctx);
  const receivePersons = receive.length ? await ctx.repo.table("persons").list({ id: { in: uniq(receive.map((c) => c.personId)) } }) : [];
  const toReceive: MinVeckaView["toReceive"] = [];
  for (const c of receive) {
    const env = await envOf(c.contractId);
    const p = receivePersons.find((x) => x.id === c.personId);
    // Vilande spärr för skyddade personuppgifter: en person som inte får läsas visas inte (fail-closed).
    if (!env || !p) continue;
    const dueAt = avropDue(c, env.cfg);
    toReceive.push({
      caseId: c.id, caseNumber: c.caseNumber, name: nameOf(p), from: c.referrerId ? personName(db.profiles, c.referrerId) : c.referrerName ?? "–",
      dueAt, sla: dueAt ? sla(dueAt, env) : null,
    });
  }
  toReceive.sort((a, b) => (a.dueAt ?? "9999").localeCompare(b.dueAt ?? "9999") || a.caseNumber.localeCompare(b.caseNumber));
  const receiveIds = new Set(toReceive.map((x) => x.caseId));

  // Meddelanden, påminnelser, flaggor, notiser. Notisen om en ny beställning visas inte en gång till under Följ upp när
  // beställningen redan står i Att göra i dag med knappen Ta emot.
  const notifs = notificationsFor(all, me, "coach", main)
    .filter((n) => !n.readAt && n.kind !== "progress_escalation" && !(n.kind === "new_order" && !!n.caseId && receiveIds.has(n.caseId)));
  // Meddelanden från kommunen som coachen inte har läst – samma räkning som deltagarkortets olästa (kommunens användare =
  // profiler i kundorganisationer). Ett per ärende, det senaste överst. Bara läsning via ctx.repo.
  const customerOrgs = new Set((await ctx.repo.table("organizations").list({ kind: "customer" })).map((o) => o.id));
  const fromCustomer = new Set(db.profiles.filter((p) => customerOrgs.has(p.organizationId)).map((p) => p.id));
  const unreadByCase = new Map<string, typeof db.messages>();
  for (const m of db.messages) {
    if (!caseById.has(m.caseId) || !fromCustomer.has(m.senderId) || m.readBy.includes(me)) continue;
    unreadByCase.set(m.caseId, [...(unreadByCase.get(m.caseId) ?? []), m]);
  }
  // Påminnelserna på Min vecka gäller alla deltagare i avtalet; notiserna och mejlen går som förut till huvudcoachen.
  const reminders = progressionWatch(all, { coachId: null }, main);
  const flagList = envs
    .flatMap((env) => alerts(scopeToContract(all, env.contractId), { role: "coach", personaId: me, hideCommercial: hidesCommercial(ctx.actor), allCases: true }, env))
    .filter((a) => !["no_progress", "ai_draft"].includes(a.kind) && !/escalat/i.test(a.kind));
  const due = envs
    .flatMap((env) => deadlines(scopeToContract(all, env.contractId), { days: 7, coachId: me, allCases: true }, env))
    .filter((x) => x.kind !== "veckorapport_registrering");
  // Månadsrapporterna som coachen själv bedömer och levererar: bara där hen är huvudcoach (rapporter/handlers.ts isLeadCoach) – alla
  // coacher ser alla deltagare, men siffran gäller det coachen kan göra (granskningen 2026-11-11).
  const dueMonthly = due.filter((x) => x.kind === "manadsrapport" && !!x.caseId && caseById.get(x.caseId)?.leadCoachId === me);
  const byStatus: Partial<Record<Report["status"], number>> = {};
  for (const x of dueMonthly) {
    const st = db.reports.find((r) => r.id === x.reportId)?.status;
    if (st) byStatus[st] = (byStatus[st] ?? 0) + 1;
  }
  const monthDue = monthDueFor(main.cfg, pm);

  // Att kartlägga (paket 2): samma urval som Grupper och nivåer-sidans "Utan nivå – att kartlägga" (grupper.oversikt) – pågående
  // och bekräftade insatser utan nivå – för coachens egna ärenden. Bara läsning via ctx.repo (policyn för grouping_members).
  const mapCandidates = cases.filter((c) => c.status === "active" || c.status === "confirmed");
  const placed = mapCandidates.length
    ? new Set((await ctx.repo.table("grouping_members").list({ caseId: { in: mapCandidates.map((c) => c.id) }, kind: "level", removedAt: { isNull: true } })).map((m) => m.caseId))
    : new Set<string>();
  const toMap = mapCandidates.filter((c) => !placed.has(c.id) && !!person(c)).sort((a, b) => nameOf(person(a)).localeCompare(nameOf(person(b)), "sv") || a.caseNumber.localeCompare(b.caseNumber));
  const intakeOf = new Map(
    toMap.length ? (await ctx.repo.table("intake_assessments").pick(["caseId", "status"], { caseId: { in: toMap.map((c) => c.id) } })).map((x) => [x.caseId, x.status]) : [],
  );

  const row = (c: Case) => ({ caseId: c.id, caseNumber: c.caseNumber, name: nameOf(person(c)) });
  // Huvudcoachen på raderna där det skiljer dem åt (alla coacher ser alla deltagare, Karims beslut 2026-11-11).
  const withLead = (c: Case) => ({ ...row(c), leadCoach: leadCoachFirstName(db.profiles, c.leadCoachId) });
  const auto = autoAttendanceOf(main.org);
  // Bonus att granska (beslut 2026-11-04): förslagen i coachens egna ärenden. Bonus är ett ekonomiskt villkor – inte för begränsade
  // testare. Bara läsning via ctx.repo (policyn för bonus_claims).
  const bonusModelOf = (contractId: string) => bonusModel(envs.find((e) => e.contractId === contractId)?.cfg);
  const suggested = hidesCommercial(ctx.actor) || !ids.length ? [] : await ctx.repo.table("bonus_claims").list({ caseId: { in: ids }, status: "suggested" });
  // Månadsbedömningar som inte godkändes automatiskt (Karims beslut 2026-12-03): uppgifterna till mig – läst via ctx.repo (policyn för
  // tasks: mottagaren). Texten har bara månaden och orsakerna; namnet kommer från ärendet som coachen redan ser.
  const heldTasks = (await ctx.repo.table("tasks").list({ kind: "assessment_held", status: "open", toId: me })).sort(by("createdAt"));
  const held: MinVeckaView["held"] = [];
  for (const t of heldTasks) {
    const c = t.caseIds.length === 1 ? caseById.get(t.caseIds[0]) : undefined;
    if (!c || !t.month) continue;
    held.push({ taskId: t.id, ...row(c), month: t.month, reasons: heldTaskReasons(t.text, t.month) });
  }
  return {
    now,
    autoPresentAt: auto.autoPresent ? auto.autoPresentAt : null,
    lastWeek: { no: isoWeek(lastMon).week, mon: lastMon },
    reg: {
      dueAt: regDue ?? `${addDays(lastMon, 7)}T00:00`, sla: regDue ? sla(regDue, main) : { label: "Ej fastställt", tone: "ok" },
      dueText: weeklyRuleText(main.cfg, "veckorapport_registrering"), pubText: weeklyRuleText(main.cfg, "veckorapport_publicering"),
    },
    unregistered: {
      count: unreg.length,
      byCase: [...unregByCase.values()].map((rows) => ({ ...withLead(rows[0].case), items: rows.map((x) => ({ startsAt: x.activity.startsAt, kind: x.activity.kind })) })),
      waitingFor: waiting.map((r) => personName(db.profiles, r.recipientUserId)),
    },
    today: todays.map((a) => {
      const c = caseById.get(a.caseId) as Case;
      const at = attendanceFor(all, a.id);
      const ci = a.kind === "möte" ? ciToday(c.id) : null;
      return {
        id: a.id, ...withLead(c), kind: a.kind, startsAt: a.startsAt, durationMin: a.durationMin, location: a.location,
        attendance: at ? { status: at.status, reason: at.reason, source: at.source } : null, checkIn: ci ? { id: ci.id, approved: ci.status === "approved" } : null,
        recordable: recordingOffered(c.aiConsentStatus),
      };
    }),
    groups,
    next: next
      ? { id: next.id, shortName: shortNameOf(person(caseById.get(next.caseId) as Case)) }
      : nextGroup ? { id: nextGroup.id, shortName: nextGroup.name, group: true } : null,
    toStart: toStart.map((c) => {
      // Deltagaren kom inte till första mötet (Karims beslut 2026-11-09): registreringen för det nuvarande mötet, och om den kan göras nu.
      const cur = noShowOpen(c) ? currentNoShow(c, noShows) : null;
      return {
        ...withLead(c), firstMeetingAt: c.firstMeetingAt as string, noShow: cur ? { text: noShowSentence(cur) } : null, canRegisterNoShow: canRegisterNoShow(c, now, noShows),
        noShowBeforeMeeting: !firstMeetingPassed(c, now),
      };
    }),
    toReceive,
    drafts: drafts.map((ci) => ({
      checkInId: ci.id, ...row(caseById.get(ci.caseId) as Case), heldAt: ci.heldAt, inputMethod: ci.inputMethod,
      audioDeletedAt: ci.ai?.audioDeletedAt ?? null, rawTranscriptDeleteBy: ci.ai?.rawTranscriptDeleteBy ?? null,
    })),
    held,
    monthly: {
      month: pm, dueAt: monthDue ?? `${monthEnd(addMonths(pm, 1))}T23:59`, dueNote: monthDueNote(main.cfg),
      done: assessments.length - maOpen.length, total: assessments.length,
      open: maOpen.map(({ c, ma }) => ({
        ...withLead(c),
        hasAi: !!ma?.aiSummaryDraft || Object.values(ma?.areas ?? {}).some((x) => !!x?.aiObservationDraft && !x.aiObservationDraft.noEvidence),
        // Förifylld (Karims beslut 2026-10-22): något är fortfarande ifyllt automatiskt – eller raden finns inte än (sidan visar
        // samma förifyllnad).
        prefilled: !ma || hasPrefill(ma),
      })),
    },
    messages: [...unreadByCase.entries()]
      .map(([caseId, ms]) => {
        const m = [...ms].sort(by("createdAt")).pop() as (typeof ms)[number];
        const n = notifs.find((x) => x.kind === "message" && x.caseId === caseId);
        return {
          notificationId: n?.id ?? null, ...row(caseById.get(caseId) as Case), createdAt: m.createdAt, from: personName(db.profiles, m.senderId),
          excerpt: m.body.length > 90 ? `${m.body.slice(0, 90)} …` : m.body, count: ms.length,
        };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)),
    reminders: reminders.map((w) => ({ ...row(w.case), streak: w.streak, reason: w.weeks[w.weeks.length - 1].reason, weekKey: w.weeks[w.weeks.length - 1].key })),
    flags: flagList.map((a) => {
      const c = a.caseId ? caseById.get(a.caseId) : undefined;
      return {
        key: a.key, kind: a.kind, severity: a.severity, title: a.title, text: a.text, caseId: a.caseId ?? null, href: coachHref(a),
        caseNumber: c?.caseNumber ?? null, name: c ? nameOf(person(c)) : null,
      };
    }),
    unread: {
      count: notifs.length,
      items: notifs.slice(0, 20).map((n) => {
        const c = n.caseId ? caseById.get(n.caseId) : undefined;
        return { id: n.id, kind: n.kind, title: n.title, caseId: c?.id ?? null, caseNumber: c?.caseNumber ?? null, name: c ? nameOf(person(c)) : null };
      }),
    },
    toMap: toMap.map((c) => ({ ...row(c), intake: (intakeOf.get(c.id) as "draft" | "approved" | undefined) ?? "none" })),
    bonus: suggested
      .filter((k) => k.step != null && caseById.has(k.caseId) && !!bonusModelOf(caseById.get(k.caseId)!.contractId))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1))
      .map((k) => {
        const c = caseById.get(k.caseId) as Case;
        return { claimId: k.id, ...row(c), step: k.step as number, label: progressStepLabel(bonusModelOf(c.contractId), k.step as number), sustain: k.step === 4 };
      }),
    due: {
      monthly: dueMonthly.length ? { count: dueMonthly.length, byStatus, dueAt: dueMonthly[0].dueAt, sla: { label: dueMonthly[0].sla.label, tone: dueMonthly[0].sla.tone } } : null,
      other: due.filter((x) => x.kind !== "manadsrapport").map((x) => {
        const c = x.caseId ? caseById.get(x.caseId) : undefined;
        return {
          id: x.id, label: x.label, caseId: c?.id ?? null, caseNumber: c?.caseNumber ?? null, name: c ? nameOf(person(c)) : null, dueAt: x.dueAt, sla: { label: x.sla.label, tone: x.sla.tone },
          provisional: !!x.provisional, href: coachHref(x),
        };
      }),
    },
    calendar: {
      mon,
      activities: db.activities
        .filter((a) => activeIds.has(a.caseId) && a.startsAt >= mon && a.startsAt < addDays(mon, 5))
        .sort(by("startsAt"))
        .map((a) => ({
          id: a.id, caseId: a.caseId, kind: a.kind, startsAt: a.startsAt, location: a.location, shortName: shortNameOf(person(caseById.get(a.caseId) as Case)),
          attendance: attendanceFor(all, a.id)?.status ?? null,
        })),
    },
  };
});

// ================================================================ Närvaro
handleQuery(narvaroView, { roles: ["coach", "handledare"] }, async (ctx) => {
  const me = ctx.actor.userId;
  const now = ctx.now();
  const today = dayOf(now);
  const thisMon = monday(today);
  const lastMon = addDays(thisMon, -7);
  const envOf = envCache(ctx);
  // Coachen: alla ärenden i avtalen där hen är coach (Karims beslut 2026-11-11: "Alla ser alla" – inte bara där hen är huvudcoach).
  // Den vilande rollen handledare: ärenden där hen ingår i teamet, som förut.
  const cases = ctx.actor.role === "coach"
    ? (await coachCases(ctx)).filter((c) => c.startDate)
    : await (async () => {
      const myTeam = new Set((await ctx.repo.table("case_team").list({ userId: me })).map((t) => t.caseId));
      return (await ctx.repo.table("cases").list()).filter((c) => myTeam.has(c.id) && c.startDate);
    })();
  const ids = cases.map((c) => c.id);
  const main = await primaryEnv(ctx, envOf, cases.map((c) => c.contractId));
  if (!main) throw new Error("Inget avtal med driftkonfiguration");
  const db = await loadDb(ctx.repo, ["activities", "attendance", "persons", "reports", "profiles", "activity_progress_goals"], {
    activities: { caseId: { in: ids } }, attendance: { caseId: { in: ids } }, persons: { id: { in: uniq(cases.map((c) => c.personId)) } }, reports: { kind: "weekly_attendance" },
    activity_progress_goals: { caseId: { in: ids } },
  });
  const caseById = new Map(cases.map((c) => [c.id, c]));
  // Delmålen på de egna tillfällena (Ändra tid) – egen tabell, läst via behörigheten.
  const ownTags = new Map(db.activity_progress_goals.map((r) => [r.id, r.goalIds]));
  const personById = new Map(db.persons.map((p) => [p.id, p]));
  // Mina deltagare (valet på Närvaro): huvudcoach eller i teamet – tilldelningen visar vems deltagare det är, inte vem som får arbeta.
  const myTeam = new Set((await ctx.repo.table("case_team").list({ userId: me })).map((t) => t.caseId));
  const mineCase = (c: Case) => c.leadCoachId === me || myTeam.has(c.id);
  const repeated = new Map<string, boolean>();
  const isRepeated = async (c: Case) => {
    if (!repeated.has(c.id)) {
      const env = (await envOf(c.contractId)) ?? main;
      repeated.set(c.id, !!repeatedAbsence(db, c.id, env));
    }
    return repeated.get(c.id) as boolean;
  };

  const week = async (mon: LocalDate): Promise<NarvaroWeek> => {
    const wk = isoWeek(mon);
    const acts = db.activities.filter((a) => a.startsAt >= mon && a.startsAt < addDays(mon, 7)).sort(by("startsAt"));
    const rows: NarvaroRow[] = [];
    for (const a of acts) {
      const c = caseById.get(a.caseId) as Case;
      const at = attendanceFor(db, a.id);
      rows.push({
        activityId: a.id, caseId: c.id, caseNumber: c.caseNumber, name: nameOf(personById.get(c.personId)), kind: a.kind, startsAt: a.startsAt, durationMin: a.durationMin,
        location: a.location, attendance: at ? { status: at.status, reason: at.reason, source: at.source } : null, repeated: at?.status === "absent_invalid" ? await isRepeated(c) : false,
        referrerId: c.referrerId, groupActivityId: a.groupActivityId, progressGoalIds: [...(ownTags.get(a.id) ?? [])], leadCoach: leadCoachFirstName(db.profiles, c.leadCoachId),
        mine: mineCase(c),
      });
    }
    const open = rows.filter((r) => r.startsAt < now && !r.attendance);
    const recipients = uniq(cases.filter((c) => rows.some((r) => r.caseId === c.id)).map((c) => c.referrerId)).filter((x): x is string => !!x);
    const reports: NarvaroReport[] = [];
    for (const rid of recipients) {
      const rep = db.reports.find((r) => r.week === wk.key && r.recipientUserId === rid) ?? null;
      const user = await ctx.repo.table("profiles").get(rid);
      reports.push({
        recipientId: rid, name: user?.fullName ?? personName(db.profiles, rid), unit: user?.customerUnit ?? "", reportId: rep?.id ?? null,
        publishedAt: rep && (rep.status === "delivered" || rep.status === "opened") ? rep.deliveredAt : null,
        left: await weeklyLeft(ctx, rid, wk.key, now), mine: open.filter((r) => r.referrerId === rid).length,
      });
    }
    reports.sort((a, b) => b.mine - a.mine);
    const dueAt = regDueFor(main.cfg, mon) ?? `${addDays(mon, 7)}T00:00`;
    return { key: wk.key, no: wk.week, mon, dueAt, sla: sla(dueAt, main), rows, reports };
  };

  const same = main.cfg.attendance.sameDayNoticeOnInvalidAbsence;
  return {
    now,
    weeklyEmail: reportDeliveryEmail(main.cfg, "weekly_attendance"),
    dueText: weeklyRuleText(main.cfg, "veckorapport_registrering"),
    pubText: weeklyRuleText(main.cfg, "veckorapport_publicering"),
    sameDayText: `Frånvaronotis samma dag: ${isUnset(same) ? "tillval som inte är fastställt – ingen notis skickas." : same ? "skickas till handläggaren." : "används inte."}`,
    absenceReasons: [...ABSENCE_REASONS],
    repeatedRule: { ...main.cfg.attendance.repeatedAbsenceRule },
    // Samma källa som jobbet auto_attendance (organisationens inställningar, src/features/_shared/auto-attendance.ts).
    autoAttendance: (({ autoPresent, autoPresentAt }) => ({ on: autoPresent, at: autoPresentAt }))(autoAttendanceOf(main.org)),
    caseCount: cases.length,
    cases: cases.filter((c) => c.status === "active").map((c) => ({ caseId: c.id, caseNumber: c.caseNumber, name: nameOf(personById.get(c.personId)), location: c.location })),
    weeks: { last: await week(lastMon), this: await week(thisMon) },
  };
});

/**
 * Antal oregistrerade tillfällen i handläggarens hela veckorapport (alla hennes deltagare).
 * ctx.system: rapporten omfattar deltagare som coachen inte har åtkomst till – bara antalet lämnas ut.
 */
async function weeklyLeft(ctx: Ctx, recipientId: string, weekKey: string, now: LocalDateTime): Promise<number> {
  const mon = weekMonday(weekKey);
  const sun = addDays(mon, 6);
  const cases = await ctx.system.table("cases").list({ referrerId: recipientId });
  const ids = cases.map((c) => c.id);
  const activities = ids.length ? await ctx.system.table("activities").list({ caseId: { in: ids }, startsAt: { gte: mon, lte: `${sun}T23:59` } }) : [];
  const attendance = activities.length ? await ctx.system.table("attendance").list({ activityId: { in: activities.map((a) => a.id) } }) : [];
  const wr = weeklyReport({ cases, activities, attendance, deviations: [] }, recipientId, weekKey, { now });
  return wr.sections.reduce((s, x) => s + x.stats.unregistered, 0);
}

// ================================================================ Deltagarlistan (vyerna utan ärende)
handleQuery(casePicker, { roles: ["coach"] }, async (ctx, p) => {
  const now = ctx.now();
  const envOf = envCache(ctx);
  const { cases, person } = await myCases(ctx);
  const main = await primaryEnv(ctx, envOf, cases.map((c) => c.contractId));
  if (!main) throw new Error("Inget avtal med driftkonfiguration");
  const month = p.month ?? addMonths(monthKey(now), -1);
  const ids = { caseId: { in: cases.map((c) => c.id) } };
  const db = await loadDb(ctx.repo, ["check_ins", "monthly_assessments", "intake_assessments", "outcome_events"], {
    check_ins: ids, monthly_assessments: ids, intake_assessments: ids, outcome_events: ids,
  });
  // Månadsbedömningen: alla coachens ärenden som har en bedömning för månaden. Övriga vyer: pågående ärenden.
  const list = cases.filter((c) => (p.kind === "manad" ? !!assessmentFor(db, c.id, month) : c.status === "active"));
  const rows: CasePickerRow[] = [];
  for (const c of list) {
    const env = (await envOf(c.contractId)) ?? main;
    const base = { caseId: c.id, caseNumber: c.caseNumber, name: nameOf(person(c)), phaseLabel: phaseLabel(env.cfg, c.phase) };
    if (p.kind === "avstamning") {
      const last = latestCheckIn(db, c.id);
      const draft = checkInsOf(db, c.id).find((y) => y.status === "draft");
      rows.push({
        ...base, badge: draft ? { tone: "outline", icon: "edit", text: draft.ai ? "AI-utkast att granska" : "Utkast sparat" } : null,
        note: last ? `Senast godkänd ${fmtDate(last.heldAt)}` : "Ingen godkänd mötesrapport",
      });
    } else if (p.kind === "manad") {
      const ma = assessmentFor(db, c.id, month);
      rows.push({
        ...base,
        // Godkänd automatiskt den 3:e arbetsdagen (Karims beslut 2026-12-03) – text och ikon, bara internt.
        badge: ma?.status === "approved"
          ? { tone: "blue", icon: "check", text: isAutoApproved(ma) ? "Godkänd automatiskt" : "Godkänd" }
          : !ma || hasPrefill(ma) ? { tone: "outline", icon: "edit", text: "Ifylld automatiskt – gå igenom" } : { tone: "outline", icon: "edit", text: "Utkast" },
        note: null,
      });
    } else if (p.kind === "kartlaggning") {
      const ia = intakeOf(db, c.id);
      rows.push({
        ...base, note: null,
        badge: !ia ? { tone: "outline", icon: null, text: "Inte påbörjad" } : ia.status === "approved" ? { tone: "blue", icon: "check", text: "Godkänd" } : { tone: "outline", icon: "edit", text: "Utkast" },
      });
    } else {
      const n = eventsOf(db, c.id).length;
      rows.push({ ...base, badge: null, note: n === 0 ? "Inga händelser ännu" : `${n} ${n === 1 ? "händelse registrerad" : "händelser registrerade"}` });
    }
  }
  return { month, monthDueAt: monthDueFor(main.cfg, month) ?? `${monthEnd(addMonths(month, 1))}T23:59`, monthDueNote: monthDueNote(main.cfg), rows };
});

// ================================================================ Veckoavstämning
/** Språk som samtyckesinformationen finns översatt till (annars lättläst svenska). */
const CONSENT_LANGUAGES = ["arabiska", "somaliska", "tigrinja", "engelska", "turkiska"];

handleQuery(checkInPage, { roles: ["coach"] }, async (ctx, p) => {
  const r = await caseFor(ctx, p.caseId, envCache(ctx));
  if ("gate" in r) return { kind: "gate" as const, gate: r.gate };
  const { c, person, env, head, referrer } = r;
  const me = ctx.actor.userId;
  const today = dayOf(env.now);
  const byCase = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["check_ins", "intake_assessments", "activities", "attendance", "consents", "case_team", "memberships", "profiles"], {
    check_ins: byCase, intake_assessments: byCase, activities: byCase, attendance: byCase, consents: byCase, case_team: byCase, memberships: { contractId: c.contractId },
  });
  const ci0 = p.checkInId ? db.check_ins.find((x) => x.id === p.checkInId) ?? null : null;
  // Utkastets avvikelse har gett kommunen en uppgift: Avbryt visar bara Behåll utkastet (samma regel som coach.checkinDiscard).
  const dv0 = ci0 && ci0.status === "draft" ? await ctx.repo.table("deviations").first({ checkInId: ci0.id }) : null;
  const deviationLocked = !!(dv0 && (await ctx.repo.table("tasks").first({ deviationId: dv0.id })));
  const last = latestCheckIn(db, c.id);
  const meeting = db.activities.filter((a) => a.kind === "möte" && dayOf(a.startsAt) === today).sort(by("startsAt"))[0] ?? null;
  const watch = progressionWatch({ cases: [c], check_ins: db.check_ins }, { coachId: me }, env).find((w) => w.case.id === c.id) ?? null;
  const rep = repeatedAbsence(db, c.id, env);
  const consent = consentOf(db, c.id);
  // Ansvarig för en avvikelse: coachen själv, ärendets team och avtalets samordnare (prototypen: u-sara).
  const samordnare = db.memberships.filter((m) => m.role === "samordnare").map((m) => m.userId);
  const owners = uniq([me, ...db.case_team.map((t) => t.userId), ...samordnare]).map((id) => ({ id, name: `${personName(db.profiles, id)}${id === me ? " (du)" : ""}` }));
  const prot = !!person?.protectedIdentity;
  const view = (ci: CheckIn): CheckInView => ({
    id: ci.id, caseId: ci.caseId, status: ci.status, heldAt: ci.heldAt, durationMin: ci.durationMin, mode: ci.mode, inputMethod: ci.inputMethod, goalStatus: ci.goalStatus,
    nextGoal: ci.nextGoal, phase: ci.phase, activitiesDone: ci.activitiesDone, employerContacts: ci.employerContacts, overallStatus: ci.overallStatus, obstacles: ci.obstacles,
    otherObstacle: ci.otherObstacle ?? "", deviationLocked: ci.id === ci0?.id && deviationLocked, note: ci.note, attendanceComment: ci.attendanceComment ?? "", docMinutes: ci.docMinutes, approvedAt: ci.approvedAt,
    approvedByName: ci.approvedBy ? personName(db.profiles, ci.approvedBy) : null, aiRunId: ci.aiRunId, version: ci.version,
    // AI-utkastet visas aldrig för skyddade personuppgifter (CLAUDE.md punkt 8).
    ai: ci.ai && !prot ? ({ ...ci.ai, transcript: ci.ai.transcript ?? [], rawTranscriptDeletedAt: ci.ai.rawTranscriptDeletedAt ?? null } as CheckInView["ai"]) : null,
  });
  return {
    kind: "ok" as const,
    now: env.now,
    head,
    referrer,
    aiConsent: c.aiConsentStatus,
    consent: consent
      ? { givenAt: consent.givenAt, declinedAt: consent.declinedAt, textVersion: consent.textVersion, informedByName: personName(db.profiles, consent.informedBy), language: consent.language }
      : null,
    consentLanguage: person && CONSENT_LANGUAGES.includes(person.language) ? person.language : "lättläst svenska",
    checkIn: ci0 ? view(ci0) : null,
    drafts: checkInsOf(db, c.id).filter((x) => x.status === "draft").map((x) => ({ id: x.id, heldAt: x.heldAt, ai: !!x.ai })),
    lastApproved: last ? { durationMin: last.durationMin, mode: last.mode } : null,
    weekGoals: checkInsOf(db, c.id).filter((x) => x.status === "approved").map((x) => ({ id: x.id, heldAt: x.heldAt, status: "approved" as const, goalStatus: x.goalStatus, nextGoal: x.nextGoal })),
    // Kartläggningens Första veckomål följs upp när ingen mötesrapport har satt ett mål – bara en godkänd kartläggning (samma
    // läsregel som mötesrapporterna: intake_assessments_select = check_ins_select, notesRead i policy.ts).
    intakeGoal: intakeGoalOf(intakeOf(db, c.id)),
    todayMeetingAt: meeting?.startsAt ?? null,
    watch: watch ? { streak: watch.streak, reason: watch.weeks[watch.weeks.length - 1].reason, weekKey: watch.lastWeek } : null,
    repeatedAbsence: rep ? { count: rep.length, withinDays: env.cfg.attendance.repeatedAbsenceRule.withinDays } : null,
    owners,
    phases: env.cfg.phases.map((x) => ({ no: x.no, name: x.name })),
    phaseSince: phaseSince(c, db),
    options: { activityTypes: [...ACTIVITY_TYPES], obstacles: [...OBSTACLES], goalsByPhase: Object.fromEntries(Object.entries(GOALS).map(([k, v]) => [Number(k), [...v]])) },
    // Röstinspelning: avtalet (ai.recording.coach), skyddade personuppgifter och samtycket – samma regel som rost.uploadStart.
    // AI av (produktion utan leverantör, beslut 2026-10-08): klartext i stället för en inspelning som inte kan tolkas.
    recording: (() => {
      const block = aiOff(ctx) ? "ai_off" : recordingBlock({ cfg: env.cfg, kind: "coach", person, consent: c.aiConsentStatus });
      return { allowed: !block, block, blockText: block ? RECORDING_BLOCK_TEXT[block] : null, maxMinutes: recordingMaxMinutes(env.cfg, "coach") ?? 0 };
    })(),
  };
});

handleQuery(checkInAttendance, { roles: ["coach"] }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c || !(await ctx.repo.table("persons").get(c.personId))) return null;
  const db = await loadDb(ctx.repo, ["activities", "attendance"], { activities: { caseId: c.id }, attendance: { caseId: c.id } });
  const from = addDays(p.date, -6);
  const s = attendanceStats(db, c.id, from, p.date, { now: ctx.now() });
  return { from, to: p.date, present: s.present, late: s.late, absentValid: s.absentValid, absentInvalid: s.absentInvalid, unregistered: s.unregistered, planned: s.planned, rate: s.rate };
});

handleQuery(aiRunInfo, { roles: ["coach"] }, async (ctx, p) => {
  const run = await ctx.repo.table("ai_runs").get(p.runId);
  return run ? { provider: run.provider, model: run.model } : null;
});

handleQuery(checkInReceipt, { roles: ["coach"] }, async (ctx, p) => {
  const r = await caseFor(ctx, p.caseId, envCache(ctx));
  if ("gate" in r) return { kind: "gate" as const, gate: r.gate };
  const { c, env, head, referrer } = r;
  const ci = await ctx.repo.table("check_ins").get(p.checkInId);
  const dv = p.deviationId ? await ctx.repo.table("deviations").get(p.deviationId) : null;
  const profiles = await ctx.repo.table("profiles").list();
  const task = dv ? await ctx.repo.table("tasks").first({ deviationId: dv.id }) : null;
  return {
    kind: "ok" as const,
    now: env.now,
    caseNumber: c.caseNumber,
    name: head.name,
    location: c.location || "Alby",
    referrer,
    coachName: personName(profiles, ctx.actor.userId),
    proposedAt: `${addWorkingDays(dayOf(env.now), 2)}T10:00`,
    checkIn: ci && ci.caseId === c.id
      ? {
        overallStatus: ci.overallStatus, phase: ci.phase, phaseLabel: ci.phase ? phaseLabel(env.cfg, ci.phase) : null,
        ai: ci.ai ? { audioDeletedAt: ci.ai.audioDeletedAt ?? null, rawTranscriptDeletedAt: ci.ai.rawTranscriptDeletedAt ?? null } : null,
      }
      : null,
    deviation: dv && dv.caseId === c.id
      ? {
        id: dv.id, description: dv.description, action: dv.action, ownerName: personName(profiles, dv.ownerId), followUpOn: dv.followUpOn,
        needsCustomerDecision: dv.needsCustomerDecision, taskCreated: !!task,
      }
      : null,
  };
});

// ================================================================ Månadsbedömning
handleQuery(assessmentPage, { roles: ["coach"] }, async (ctx, p) => {
  const r = await caseFor(ctx, p.caseId, envCache(ctx));
  if ("gate" in r) return { kind: "gate" as const, gate: r.gate };
  const { c, env, head, referrer } = r;
  const month = p.month ?? addMonths(monthKey(env.now), -1);
  const prog = env.cfg.progression;
  // AI-stöd bara med samtycke och aldrig vid skyddade personuppgifter – annars skickas inga AI-utkast till skärmen.
  const aiOk = c.aiConsentStatus === "given" && !head.protected;
  const byCase = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["monthly_assessments", "monthly_plans", "check_ins", "activities", "attendance", "outcome_events", "reports"], {
    monthly_assessments: byCase, monthly_plans: byCase, check_ins: byCase, activities: byCase, attendance: byCase, outcome_events: byCase, reports: { caseId: c.id, kind: "monthly", month },
  });
  // Lagrad text visas som den är – koden skriver aldrig om den (samordnarens beslut 2026-12-03).
  const ma = assessmentFor(db, c.id, month);
  const plan = planOf(db, c.id, month);
  // Ett AI-utkast som hänvisar till underlaget märks "kontrollera": märkt när det skrevs (needsReview) eller – för utkast från före
  // märkningen – samma kontroll nu (hasSourceRefs, bara läsning).
  // Samma regel som kontrollen före det automatiska godkännandet (draftNeedsReview i src/features/_shared/auto-approve-holds.ts).
  // Med källornas dagar (månadens godkända mötesrapporter och anteckningar, reviewSources nedan) – som kontrollen i jobbet.
  const review = (text: string, flagged?: boolean) => draftNeedsReview({ text, needsReview: flagged }, month, reviewSources);
  // En månad som inte behöver någon månadsbedömning (för få inskrivna dagar – samma regel som rapportjobbet, coachens sparning
  // och AI-utkastet, needsAssessment) och inte har någon: sidan visar talen i stället för formuläret och AI-knappen.
  const need = monthReportNeed(c, month, env.cfg.reportSchedule?.monthly?.minEnrolledDays);
  const notNeeded = !ma && !need.needed ? { enrolledDays: need.enrolledDays, minDays: need.minDays } : null;
  // Automatisk månadsbedömning (Karims beslut 2026-10-22): finns ingen rad (eller ingen plan) visas samma förifyllnad som
  // jobbet skapar. Ett utkast utan nivå i ett område visas med progressionsnivå 0 "Automatiskt – inget belägg".
  const approvedMa = ma?.status === "approved";
  const pre = !approvedMa && (!ma || !plan) ? await loadPrefill(ctx.repo, c, month, env.cfg, env.now) : null;
  const areaRows = ma ? (approvedMa ? ma.areas : withAutoAreas(ma.areas, prog.areas)) : (pre?.areas ?? {});
  const marks: MonthlyPrefill = ma ? (ma.prefill ?? {}) : (pre?.prefill ?? {});
  const mStart = `${month}-01`;
  const mEnd = monthEnd(month);
  const cis = checkInsOf(db, c.id).filter((x) => x.status === "approved" && x.heldAt >= mStart && x.heldAt <= `${mEnd}T23:59`).sort(by("heldAt"));
  const monthNoteRows = await monthNotes(ctx, c.id, month);
  const reviewSources = { checkIns: cis, notes: monthNoteRows.map((n) => ({ date: n.occurredOn })) };
  const att = attendanceStats(db, c.id, mStart, mEnd, env);
  const events = eventsOf(db, c.id).filter((e) => e.occurredOn >= mStart && e.occurredOn <= mEnd);
  const rep = db.reports[0] ?? null;
  const due = rep?.dueAt ?? monthDueFor(env.cfg, month) ?? `${mEnd}T23:59`;
  // Delmål som uppnåddes under månaden (Karims beslut 2026-11-11), per område – bara som belägg; nivån väljer coachen.
  const goalRows = await ctx.repo.table("case_progress_goals").list({ caseId: c.id, status: "achieved", achievedOn: { gte: mStart, lte: mEnd } });
  const goalOf = new Map((goalRows.length ? await ctx.repo.table("progress_goals").list({ id: { in: goalRows.map((r) => r.goalId) } }) : []).map((g) => [g.id, g]));
  const achievedIn = (key: string) => goalRows
    .filter((r) => goalOf.get(r.goalId)?.areaKey === key && !!r.achievedOn)
    .sort((a, b) => ((a.achievedOn ?? "") < (b.achievedOn ?? "") ? -1 : 1))
    .map((r) => ({ label: goalOf.get(r.goalId)?.label ?? "", achievedOn: r.achievedOn as LocalDate, auto: r.source === "auto" }));
  const aiDraft = aiOk ? await latestMonthlyDraft(ctx, c.id, month, cis.map((x) => x.approvedAt ?? "").sort().pop() ?? null, reviewSources) : null;
  // Sammanfattningens utkast i raden har ingen egen märkning: märkt i körningen (needsReview) när texten är körningens, annars kontrollen.
  const summaryReview = (text: string) => review(text, aiDraft?.summary?.text.trim() === text.trim() && aiDraft.summary.needsReview);
  return {
    kind: "ok" as const,
    now: env.now,
    month,
    notNeeded,
    head,
    referrer,
    aiOk,
    scale: { 0: prog.scale["0"], 1: prog.scale["1"], 2: prog.scale["2"], 3: prog.scale["3"] },
    requiredFrom: prog.observationRequiredFromLevel,
    progressionRule: { clearFromLevel: prog.clearFromLevel, anyFromLevel: prog.anyFromLevel, ...progressionRuleText(env.cfg) },
    areas: prog.areas.map((key) => {
      const a = areaRows[key];
      // Utkastet som det skrevs – texten ändras aldrig. needsReview: texten hänvisar till underlaget (inte ifylld, "kontrollera").
      const d = a?.aiObservationDraft;
      const obs = aiOk && d
        ? { text: d.text, sources: [...(d.sources ?? [])], noEvidence: !!d.noEvidence, needsReview: !d.noEvidence && review(d.text, d.needsReview) }
        : null;
      // AI:s nivåförslag visas bara med belägg (citat, källa, dag) – ett förslag utan belägg (äldre utkast) visas inte. En nivå som
      // kommer från AI (ifylld eller godtagen) visar sitt citat också när det senaste utkastet till observationen saknar belägg.
      const levelIsAi = levelSourceOf(a) === "ai" && a?.level != null && a.level === a.aiLevelSuggestion;
      const ev = aiOk && (!obs?.noEvidence || levelIsAi) && a?.aiLevelSuggestion != null && a.aiLevelEvidence ? a.aiLevelEvidence : null;
      return {
        key, label: prog.areaLabels[key] ?? key, level: (a?.level ?? null) as ProgressLevel | null, observation: a?.observation ?? "", nextStep: a?.nextStep ?? "",
        levelSource: levelSourceOf(a),
        aiLevelSuggestion: ev ? ((a?.aiLevelSuggestion ?? null) as ProgressLevel | null) : null,
        aiLevelEvidence: ev ? { quote: ev.quote, source: ev.source, date: ev.date } : null,
        aiObservationDraft: obs,
        // Källorna för AI:s text i observationen (internt) – bara så länge texten står kvar.
        observationSources: a?.observationSources?.length && (a.observation ?? "").trim() ? [...a.observationSources] : null,
        achievedGoals: achievedIn(key),
      };
    }),
    assessment: ma
      ? {
          status: ma.status, decidedAt: ma.decidedAt, summary: ma.summary ?? "", aiSummaryDraft: aiOk ? ma.aiSummaryDraft : null, overallStatus: ma.overallStatus, version: ma.version,
          autoApproved: isAutoApproved(ma),
          aiSummaryDraftNeedsReview: aiOk && !!ma.aiSummaryDraft?.trim() && summaryReview(ma.aiSummaryDraft),
          saved: true, prefill: marks, overallFrom: marks.overallStatus?.heldAt ?? null,
        }
      : pre
        ? {
            status: "draft" as const, decidedAt: null, summary: pre.summary, aiSummaryDraft: null, aiSummaryDraftNeedsReview: false, overallStatus: pre.overallStatus, version: null, saved: false,
            autoApproved: false,
            prefill: marks, overallFrom: marks.overallStatus?.heldAt ?? null,
          }
        : null,
    plan: plan
      ? { goal1: plan.goal1, goal2: plan.goal2, plannedActivities: plan.plannedActivities }
      : pre && !approvedMa
        ? { ...pre.plan }
        : null,
    basis: {
      checkIns: cis.map((x) => x.heldAt),
      attendance: { rate: att.rate, present: att.present, late: att.late, planned: att.planned, unregistered: att.unregistered },
      events: events.map((e) => eventLabel(e.kind)),
    },
    report: rep ? { id: rep.id, statusLabel: reportStatusLabel(rep.status) } : null,
    dueAt: due,
    dueNote: monthDueNote(env.cfg),
    goals: [...(GOALS[Math.min(5, c.phase)] ?? [])],
    aiDraft,
    aiOff: aiOff(ctx),
    notes: monthNoteRows,
    // Övrig avvikelse (Karims beslut 2026-11-25): samma låsning som sparningen (coach.deviationSave med månad).
    otherDeviation: {
      description: (await ctx.repo.table("deviations").get(otherDeviationId(c.id, month)))?.description ?? null,
      lock: await otherDeviationLockFor(ctx, c, month),
    },
  };
});

/**
 * Fria anteckningar från månaden (inte borttagna), lästa via ctx.repo – coachen ser bara det RLS släpper igenom. Motiveringen
 * till ett byte av yrkesområde är intern för Miljonbemanning och visas inte här – sammanfattningen blir kommunens månadsrapport
 * (samma undantag som AI-underlaget, internalNoteIds). Detsamma gäller motiveringen till ett ändrat startdatum.
 */
async function monthNotes(ctx: Ctx, caseId: string, month: MonthKey): Promise<{ id: string; occurredOn: LocalDate; kindLabel: string; authorName: string; body: string }[]> {
  const internal = internalNoteIds(await ctx.repo.table("case_area_changes").pick(["noteId"], { caseId }), await ctx.repo.table("case_start_changes").pick(["noteId"], { caseId }));
  const notes = (await ctx.repo.table("case_notes").list({ caseId, occurredOn: { gte: `${month}-01`, lte: monthEnd(month) } })).filter((n) => !n.removedAt && !internal.has(n.id));
  if (!notes.length) return [];
  const profiles = await ctx.repo.table("profiles").list({ id: { in: uniq(notes.map((n) => n.authorId)) } });
  return notes
    .sort((a, b) => (a.occurredOn === b.occurredOn ? (a.createdAt < b.createdAt ? -1 : 1) : a.occurredOn < b.occurredOn ? -1 : 1))
    .map((n) => ({ id: n.id, occurredOn: n.occurredOn, kindLabel: caseNoteKindLabel(n.kind), authorName: personName(profiles, n.authorId), body: n.body }));
}

/**
 * Senaste AI-utkastet för månaden (coach.monthlyDraft) – körningen i ai_runs (inputRef = månaden). lastApprovedAt: när den senast
 * godkända mötesrapporten i månaden godkändes – är den senare än utkastet saknas den i utkastet (newerCheckIn).
 */
async function latestMonthlyDraft(ctx: Ctx, caseId: string, month: MonthKey, lastApprovedAt: LocalDateTime | null, sources: Parameters<typeof draftNeedsReview>[2]) {
  const runs = (await ctx.repo.table("ai_runs").list({ caseId, kind: "monthly_draft" })).filter((r) => r.inputRef === month);
  const run = runs.sort(by("createdAt")).pop();
  if (!run) return null;
  const out = run.status === "succeeded" ? (run.output as MonthlyDraftOutput | null) : null;
  // Utkastet som det skrevs – texten ändras aldrig. needsReview: märkt när det skrevs, eller samma kontroll nu för ett äldre utkast.
  const draft = (d: MonthlyDraftOutput["plan"] | undefined) =>
    d ? { text: d.text, sources: [...d.sources], noEvidence: d.noEvidence, needsReview: draftNeedsReview(d, month, sources) } : null;
  return {
    aiRunId: run.id, status: run.status, error: aiRunError(run)?.text ?? null, createdAt: run.createdAt, plan: draft(out?.plan), summary: draft(out?.summary),
    newerCheckIn: run.status === "succeeded" && !!lastApprovedAt && lastApprovedAt > run.createdAt,
  };
}

// ================================================================ Kartläggning
handleQuery(intakePage, { roles: ["coach"] }, async (ctx, p) => {
  const r = await caseFor(ctx, p.caseId, envCache(ctx));
  if ("gate" in r) return { kind: "gate" as const, gate: r.gate };
  const { c, person, env, head, referrer } = r;
  const byCase = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["intake_assessments", "check_ins", "placements", "contract_areas"], {
    intake_assessments: byCase, check_ins: byCase, placements: byCase, contract_areas: { contractId: c.contractId },
  });
  const ia = intakeOf(db, c.id);
  const s = stuck(c, db, env);
  const areaTracks = uniq([...(c.primaryAreaCode ? TRACKS[c.primaryAreaCode] ?? [] : []), ...(c.secondaryAreaCode ? TRACKS[c.secondaryAreaCode] ?? [] : [])]);
  return {
    kind: "ok" as const,
    head,
    referrer,
    intake: ia
      ? {
        id: ia.id, workExperience: ia.workExperience, education: ia.education, languageNotes: ia.languageNotes, digitalSkills: ia.digitalSkills, drivingLicence: ia.drivingLicence,
        workGoals: ia.workGoals, chosenTrack: ia.chosenTrack, adaptations: ia.adaptations, firstWeekGoal: ia.firstWeekGoal, status: ia.status, approvedAt: ia.approvedAt, version: ia.version,
      }
      : null,
    stuck: s ? { phase: s.phase, phaseName: phaseName(env.cfg, s.phase), days: s.days, maxDays: s.maxDays } : null,
    backgroundInfo: c.backgroundInfo,
    needsInterpreter: !!person?.needsInterpreter,
    areaNames: { primary: areaName(db.contract_areas, c.primaryAreaCode), secondary: c.secondaryAreaCode ? areaName(db.contract_areas, c.secondaryAreaCode) : null },
    tracks: {
      area: areaTracks,
      all: db.contract_areas.flatMap((a) => (TRACKS[a.code] ?? []).map((t) => ({ value: t, label: `${a.code} ${a.name} – ${t}` }))),
    },
    firstWeekGoals: [...(GOALS[1] ?? [])],
  };
});

// ================================================================ Händelser och avslut
handleQuery(eventsPage, { roles: ["coach"] }, async (ctx, p) => {
  const r = await caseFor(ctx, p.caseId, envCache(ctx));
  if ("gate" in r) return { kind: "gate" as const, gate: r.gate };
  const { c, env, head, referrer } = r;
  const byCase = { caseId: c.id };
  const db = await loadDb(ctx.repo, ["outcome_events", "employers", "reports"], {
    outcome_events: byCase, reports: { caseId: c.id, kind: "final" },
  });
  const res = env.cfg.result;
  const areas = [c.primaryAreaCode, c.secondaryAreaCode].filter(Boolean);
  const finalRep = db.reports.sort(by<Report>((x) => x.version, -1))[0] ?? null;
  const days = finalReportWorkingDays(env.cfg);
  // Begränsade testare (testmiljön): bonus är ett ekonomiskt villkor och visas inte (src/api/tester-access.ts).
  const hideBonus = hidesCommercial(ctx.actor);
  return {
    kind: "ok" as const,
    now: env.now,
    head,
    referrer,
    closed: c.status === "closed" ? { endReason: c.endReason, endDate: c.endDate, resultClass: c.resultClass, resultVerifiedAt: c.resultVerifiedAt } : null,
    events: eventsOf(db, c.id).map((e) => ({
      id: e.id, kind: e.kind, label: eventLabel(e.kind), occurredOn: e.occurredOn, actor: e.actor, verificationKind: e.verificationKind, note: e.note, possibleBonus: !hideBonus && e.possibleBonus,
    })),
    employers: db.employers.filter((e) => e.areas.some((a) => areas.includes(a))).map((e) => ({ id: e.id, name: e.name })),
    eventKinds: EVENT_KINDS.map((k) => ({ value: k, label: EVENT_LABEL[k] })),
    endReasons: END_REASONS.map((k) => ({ value: k, label: END_REASON_LABEL[k] })),
    result: {
      countsAsResult: [...res.countsAsResult],
      // Samma nämnarregel som avslutet (arenden.caseClose): tills undantagen är fastställda gäller den preliminära listan.
      excluded: [...(isUnset(res.excludedFromDenominator) ? res.prototypeExcluded ?? [] : res.excludedFromDenominator ?? [])],
      definitionText: isUnset(res.definition) ? `Resultatdefinitionen är inte fastställd i avtalet. ${res.prototypeDefinition ?? ""}`.trim() : String(res.definition),
    },
    finalReport: finalRep ? { id: finalRep.id, dueAt: finalRep.dueAt, sla: finalRep.dueAt ? sla(finalRep.dueAt, env) : null } : null,
    finalDays: days ?? 0,
    finalProvisional: isUnset(slaRule(env.cfg, "slutrapport")?.within) || slaRule(env.cfg, "slutrapport")?.within == null,
    ...(hideBonus ? {} : { bonusOn: env.cfg.bonus?.enabled === true }),
  };
});
