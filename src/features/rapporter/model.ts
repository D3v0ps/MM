// Rapportens innehåll som en modell (ren data) – port av prototypens MM.reports.modelFor (views/rapporter.js).
// Rena funktioner utan I/O: hanterarna läser data (load.ts) och anropar funktionerna här med ctx.now().
//
// Regler (CLAUDE.md punkt 6): rapporter byggs bara av godkända uppgifter – registrerad närvaro, godkända avstämningar och
// godkända månadsbedömningar. Utkast byggs ur dagens data. En levererad rapport är fryst: den visas från ögonblicksbilden
// (reports.snapshot) och annars av de uppgifter som fanns vid leveransen (närvaro registrerad senast vid leveransen,
// avstämningar godkända senast då osv.). Beställarrapporten innehåller aldrig det interna målet.
//
// Modellen innehåller inga namn på deltagare och inga personnummer – bara ärendenummer och id:n. Namnet läggs till per
// läsare i vy-modellen (behörigheten avgör om det är namnet eller "Skyddade personuppgifter").
import { levelIsClear, progressionFlags, pulseScale, reportFromLevel, type OperationalConfig } from "@/core/config";
import { activitiesOf, attendanceFor, byId, groupedBy } from "@/core/db-index";
import { deviationsByKind, invalidAbsenceRule } from "@/core/deviations";
import { pct, plural } from "@/core/format";
import { kpiValue, type KpiDb } from "@/core/kpi";
import { pulseAnswerView, satisfiedRangesText } from "@/core/pulse";
import { areaName, endReasonLabel, eventLabel, isAbortEndReason, personName } from "@/core/labels";
import { orderPeriodText } from "@/core/cases";
import { areaForMonth, secondaryAreaForMonth, trackForMonth } from "@/core/area-changes";
import { AUTO_APPROVER } from "@/core/auto-approve";
import { addDays, addMonths, dayOf, diffDays, isoWeek, MONTHS, monday, monthEnd, monthKey, monthName, weekMonday, type LocalDate, type LocalDateTime, type MonthKey } from "@/core/time";
import { by, groupBy, sum, uniq } from "@/core/util";
import type { AttendanceStatus, Case, Db, MonthlyAssessment, MonthlyPlan, Person, Report, ReportKind, TrafficLight } from "@/data/schema";
import { buildStatistics, type Statistics } from "@/core/statistics";
import { dayMonth, dFull, dtFull, goalSentence, isDelivered, joinSv, lcfirst, plain, smallN, ucfirst, wdFull } from "./report-helpers";
// Beställarrapportens förslag i utkastet (egen rad – importen ovan delas med månads- och slutrapporten).
import { isDraftDoc } from "./report-helpers";
import { FACTS_VERSION, parseFacts, type FinalFacts, type MonthlyFacts, type ReportFacts } from "./facts";
export { smallN };

// ================================================================ Indata
/** Tabellerna som modellerna byggs av. Tabeller som inte behövs för rapporttypen kan vara tomma. */
export type ReportDb = Pick<
  Db,
  | "cases" | "activities" | "attendance" | "check_ins" | "monthly_assessments" | "monthly_plans" | "outcome_events" | "deviations" | "tasks"
  | "audit_log" | "contract_deviations" | "pulse_responses" | "contract_areas" | "profiles" | "price_items" | "reports" | "case_area_changes"
> & {
  /**
   * Beställarrapportens nyckeltal Första möte inom en vecka (seesSlaStats, Karims beslut 2026-11-09): det första bokade mötet. Bara
   * ärendet och mötets tid – aldrig slaget eller orsaken. Kommunen ser att mötet bokades om (orderbekräftelsen), aldrig varför.
   */
  first_meeting_no_shows: KpiDb["first_meeting_no_shows"];
  /**
   * Statistiken i beställarrapporten (Karims beslut 2026-11-25): bara de fyra sista siffrorna (kön) och födelseåret (ålder) – aldrig
   * det krypterade numret eller namnet. Tom för andra rapporter.
   */
  persons: readonly Pick<Person, "id" | "personnummerLast4" | "birthYear">[];
};

export type ReportEnv = {
  cfg: OperationalConfig;
  contract: { id: string; startsOn: LocalDate; supplierName: string };
  /** ctx.now() */
  now: LocalDateTime;
  /** Aktivitetstyperna i checklistan (exempel som stäms av mot mall 02). */
  activityTypes: readonly string[];
};

// ================================================================ Modellerna
export type AttStats = {
  planned: number; present: number; late: number; absentValid: number; absentInvalid: number; unregistered: number;
  reasons: Record<string, number>; rate: number | null;
};
export type Repeated = { hit: boolean; count: number; absentInvalid: number; withinDays: number };
export type AttRow = { key: string; label: string; sub?: string; st: AttStats; paused: boolean };
export type ActivityModel = { types: string[]; done: string[] };
export type EventRow = { id: string; date: string; label: string; actor: string; basis: string };
export type DeviationItem = { id: string; description: string; date: string; status: string; assessment: string; action: string; follow: string };
export type DeviationModel = { items: DeviationItem[]; repeated: Repeated; decision: string };
export type ProgressionRow = { key: string; label: string; level: string; observation: string; nextStep: string };
/**
 * Avsnitt 4 i månadsrapporten. rows har alla bedömda områden – fakta för resultatfilen och kontrollen av levererade rapporter läses
 * ur dem. shown = områdena som rapporten visar (Karims beslut 2026-12-02: "Bara nivå 3"): de med progressionsnivå från avtalets
 * progression.reportFromLevel (Botkyrka 3), i avtalets ordning. Saknas när avtalet saknar nyckeln och i ögonblicksbilder från före
 * beslutet – då visas alla rader (progressionRowsShown i report-helpers.ts). Gränsen läses aldrig ur avtalet när rapporten visas:
 * shown i modellen (och ögonblicksbilden) gäller.
 */
export type MonthlyProgression = { scale: string; rows: ProgressionRow[]; shown?: string[] };
export type AssessmentModel = { overallStatus: TrafficLight | null; summary: string; coach: string; date: string };
export type Kv = [string, string];

/**
 * Avsnitt 3 visar bara kryssen – inte dokumentationen (Karims beslut 2026-12-02: "Under genomförda aktiviteter ska vi inte ha med
 * dokumentation."). docText finns kvar i Miljonbemannings modell: fakta för kommunens resultatfil läses ur den när en äldre
 * ögonblicksbild saknar fakta (facts.ts), och kontrollen av levererade rapporter jämför den. docTextHidden saknas i ögonblicksbilder
 * från före beslutet – där visas dokumentationen som rapporten levererades.
 */
type DocTextHidden = { docTextHidden?: true };
export type MonthlyModel = DocTextHidden & {
  kind: "monthly"; caseId: string; caseNumber: string; month: MonthKey; approved: boolean; basics: Kv[];
  weeks: AttRow[]; total: AttStats; reasons: string; repeated: Repeated; activities: ActivityModel; docText: string;
  progression: MonthlyProgression | null; events: EventRow[]; deviations: DeviationModel;
  nextMonth: string; plan: Kv[] | null; assessment: AssessmentModel | null;
};
export type FinalModel = DocTextHidden & {
  kind: "final"; caseId: string; caseNumber: string; period: string; basics: Kv[];
  months: AttRow[]; total: AttStats; reasons: string; repeated: Repeated; activities: ActivityModel; docText: string;
  progression: { firstMonth: string; lastMonth: string; rows: { key: string; label: string; first: number | string; last: number | string; observation: string }[] } | null;
  resultText: string; events: EventRow[]; deviations: DeviationModel; obstacles: string; recommendation: string; assessment: AssessmentModel | null;
};
export type WeeklyRow = { id: string; startsAt: LocalDateTime; kind: string; status: AttendanceStatus | null; reason: string };
export type WeeklySection = { caseId: string; caseNumber: string; stats: AttStats; paused: boolean; rows: WeeklyRow[]; actions: string[]; risk: string };
export type WeeklyModel = { kind: "weekly_attendance"; week: string; recipientUserId: string; now: LocalDateTime; sections: WeeklySection[] };
export type OrderModel = {
  kind: "order_confirmation"; caseId: string; caseNumber: string; area: string; track: string; start: string; coach: string; firstMeeting: string;
  /** Omfattningen ("6 månader", "Annan tidsperiod", "8 veckor"). Inget pris och inget ordervärde (beslut 2026-10-07, synpunkt #10). */
  weeks: number | null; plannedEnd: string | null; period: string; buyerReference: string | null; purchaseOrderNumber: string | null;
  /**
   * Första mötet som datum och tid (det som firstMeeting visar). Kommunens portal visar mötet ur orderbekräftelsen tills insatsen
   * startar (Karims beslut 2026-11-27, confirmationMeetingAt) – också när mötet har bokats om efter att deltagaren inte kom.
   * Saknas i ögonblicksbilder som frystes före beslutet.
   */
  firstMeetingAt?: LocalDateTime | null;
};
export type RateModel = {
  value: number | null; num: number; den: number; prelim: number;
  /**
   * Avslut i perioden med en avslutsorsak som är avbrott (isAbortEndReason) – också de som inte räknas i nämnaren (Karims
   * beslut 2026-11-25). Saknas i ögonblicksbilder från före beslutet (visas då som "–").
   */
  avbrott?: number;
};
/**
 * Beställarrapportens innehåll. Karims beslut 2026-11-25: exakta antal (minN används bara för nöjdhetens andel), bara
 * yrkesområdet (byTrack finns kvar i modellen för paritet och frysta rapporter men visas inte), resultattabellen visar inte
 * avtalsmålet (contractTarget och resultMinN finns kvar i modellen men visas inte).
 */
export type SummaryModel = {
  kind: "customer_summary"; month: MonthKey; minN: number; resultMinN: number; active: number; started: number; closed: number;
  byArea: { code: string; name: string; active: number; started: number; closed: number }[];
  byTrack: { track: string; active: number }[];
  result: { month: RateModel; rolling: RateModel; sinceStart: RateModel; contractTarget: number };
  progression: { assessed: number; clear: number; areaDist: { key: string; label: string; clear: number; n: number }[] };
  attendance: AttStats; attendanceRate: number | null; deviations: number; contractDeviations: number;
  /**
   * Deltagare vars godkända månadsbedömning för månaden inte visar någon progression – inget obligatoriskt område på avtalets
   * nivå för någon progression (progressionFlags(...).any). Saknas i ögonblicksbilder från före Karims beslut 2026-11-25.
   */
  noProgression?: number;
  /** Ärenden avslutade under månaden med en avslutsorsak som är avbrott och utan resultat (resultClass inte 'result'). Som ovan. */
  avbrottNoResult?: number;
  /**
   * Avvikelserna på deltagarnivå per typ (Karims beslut 2026-11-25, migration 0045): absence = ogiltig frånvaro över avtalets gräns,
   * other = övriga (övriga och Röd samlad status). absencePercentAbove = avtalets gräns (null när regeln saknas – raden visas inte).
   * deviations (summan) står kvar. Saknas i ögonblicksbilder från före beslutet – då visas den gamla raden med summan.
   */
  deviationsByKind?: { absence: number; other: number; absencePercentAbove: number | null };
  /**
   * satisfiedRange: intervallet som andelen nöjda räknar ("4–6", Karims beslut 2026-11-25 – ur avtalets skala, eller "4–5 och 4–6"
   * när svar på den äldre enkäten ingår). Saknas i ögonblicksbilder från före beslutet – de visar "4–5" (den äldre enkätens skala).
   */
  pulse: { responses: number; satisfaction: number | null; enough: boolean; period: string; satisfiedRange?: string };
  contractorName: string; sla: Kv[] | null; summary: string | null;
  /**
   * Förslaget till sammanfattning ur rapportens siffror (summaryFromNumbers) – bara i ett utkast där avtalsansvarig inte har sparat
   * någon sammanfattning (Karims fråga 2026-12-02: sammanfattningen var tom i novembers utkast). Pappret och PDF:en visar det märkt
   * "Automatiskt förslag"; summary är fortfarande null. Aldrig i en godkänd, levererad eller fryst rapport – där gäller summary, som
   * förut (godkännandet kräver en sparad sammanfattning, reportApprove).
   */
  autoSummary?: string;
  /**
   * Avsnitt 2 Statistik (Karims beslut 2026-11-25): kön, ålder och anvisande enhet för deltagarna som var aktiva under månaden –
   * exakta antal. Kommundelen är borttagen ur beställarrapporten (Karims beslut 2026-12-02); en ögonblicksbild med tabellen
   * Kommundel visas som den levererades. Saknas i ögonblicksbilder från före 2026-11-25: då visas rapporten utan avsnittet och med
   * den gamla numreringen (summarySections i report-helpers.ts). Räknas inte i kontrollen av levererade rapporter
   * (driftedSinceDelivery) – födelseåret har ingen historik.
   */
  statistics?: Statistics;
};
export type ReportModel = MonthlyModel | FinalModel | WeeklyModel | OrderModel | SummaryModel;

// ================================================================ Kommunens vy av månads- och slutrapporten
/**
 * Närvaron i kommunens månads- och slutrapport (Karims beslut 2026-11-25): bara närvarograden, som är det enda avsnitt 2 visar.
 * Veckorna eller månaderna, antalen, orsakerna och upprepad frånvaro lämnas inte ut till kommunen.
 */
type CustomerAttendance = { total: Pick<AttStats, "rate"> };
type AttendanceDetail = "total" | "reasons" | "repeated" | "deviations";
/**
 * Dokumentationen i avsnitt 3 (Karims beslut 2026-12-02): kommunen får texten bara när rapporten visar den – i en ögonblicksbild
 * från före beslutet (utan docTextHidden). Annars finns fältet inte i svaret.
 */
type CustomerDocText = { docText?: string };
/**
 * Månadsrapporten som kommunens roller får den (rapporter.dokument): utan veckorna, antalen, orsakerna och upprepad frånvaro, och
 * utan det som avsnitt 3 och 4 inte visar (Karims beslut 2026-12-02).
 */
export type CustomerMonthlyModel = Omit<MonthlyModel, AttendanceDetail | "weeks" | "docText"> & CustomerAttendance & CustomerDocText & { deviations: DeviationModel };
/** Slutrapporten som kommunens roller får den: utan månaderna, antalen, orsakerna och upprepad frånvaro, och utan dokumentationen när avsnitt 3 inte visar den. */
export type CustomerFinalModel = Omit<FinalModel, AttendanceDetail | "months" | "docText"> & CustomerAttendance & CustomerDocText & { deviations: DeviationModel };

/**
 * Avsnitt 6: risken "Upprepad ogiltig frånvaro" står i rapporten när regeln slår till (antal och regel visas då) – annars visas
 * ingenting, och antalet ogiltiga frånvarotillfällen lämnas inte ut.
 */
const customerDeviations = (d: DeviationModel): DeviationModel => ({
  ...d,
  repeated: d.repeated.hit ? { ...d.repeated } : { hit: false, count: 0, absentInvalid: d.repeated.absentInvalid, withinDays: d.repeated.withinDays },
});

/**
 * Kommunens vy av månadsrapporten (Karims beslut 2026-11-25): samma dokument – rapporten ser likadan ut – men utan närvarons
 * detaljer, som dokumentet aldrig visar (beslut 2026-10-07). Den frysta ögonblicksbilden (reports.snapshot) ändras inte;
 * Miljonbemanning får hela modellen. Används av rapporter.dokument för kommunens roller.
 */
export function customerMonthlyModel(m: MonthlyModel): CustomerMonthlyModel {
  const { weeks, total, reasons, repeated, deviations, docText, progression, ...rest } = m;
  void weeks;
  void reasons;
  void repeated;
  return {
    ...rest, ...customerDocText(m.docTextHidden, docText), total: { rate: total.rate }, deviations: customerDeviations(deviations),
    progression: progression && customerProgression(progression),
  };
}

/** Kommunens vy av slutrapporten (Karims beslut 2026-11-25) – som customerMonthlyModel. Avsnitt 4 (jämförelsen) är oförändrat. */
export function customerFinalModel(m: FinalModel): CustomerFinalModel {
  const { months, total, reasons, repeated, deviations, docText, ...rest } = m;
  void months;
  void reasons;
  void repeated;
  return { ...rest, ...customerDocText(m.docTextHidden, docText), total: { rate: total.rate }, deviations: customerDeviations(deviations) };
}

/**
 * Avsnitt 3 (Karims beslut 2026-12-02): dokumentationen lämnas inte ut när rapporten inte visar den. En ögonblicksbild från före
 * beslutet (utan docTextHidden) visar den – där får kommunen texten som den levererades.
 */
const customerDocText = (hidden: true | undefined, docText: string): CustomerDocText => (hidden ? {} : { docText });

/**
 * Avsnitt 4 (Karims beslut 2026-12-02): kommunen får bara raderna som rapporten visar – de i shown (modellens egen gräns, aldrig
 * avtalets gräns i dag). Utan shown (avtal utan progression.reportFromLevel, ögonblicksbilder från före beslutet) visas och lämnas
 * alla rader ut, som förut. shown följer med så att pappret och PDF:en ritar med samma regel som för Miljonbemanning.
 */
function customerProgression(p: MonthlyProgression): MonthlyProgression {
  if (!p.shown) return p;
  const shown = new Set(p.shown);
  return { scale: p.scale, rows: p.rows.filter((r) => shown.has(r.key)), shown: [...p.shown] };
}

// ================================================================ Kommunens vy av veckorapporten om närvaro
/**
 * En deltagare i veckorapporten som kommunens roller får den (Karims beslut 2026-12-02): ärendet och veckans närvarograd. Inga
 * tillfällen, tider, orsaker, sena ankomster, antal, åtgärder, risk eller uppehåll. rate är null när inget tillfälle i veckan är
 * registrerat – dokumentet visar då "–".
 */
export type CustomerWeeklySection = { caseId: string; caseNumber: string; rate: number | null };
/** Veckorapporten som kommunens roller får den (rapporter.dokument): per deltagare bara närvarograden. */
export type CustomerWeeklyModel = Pick<WeeklyModel, "kind" | "week" | "recipientUserId" | "now"> & { sections: CustomerWeeklySection[] };

/** En deltagare i kommunens veckorapport – fälten väljs ut ett och ett, så att inget annat ur en äldre ögonblicksbild följer med. */
export const customerWeeklySection = (s: WeeklySection): CustomerWeeklySection => ({ caseId: s.caseId, caseNumber: s.caseNumber, rate: s.stats.rate ?? null });

/**
 * Kommunens vy av veckorapporten om närvaro (Karims beslut 2026-12-02): samma rapport, men per deltagare och vecka bara
 * närvarograden. Görs när rapporten läses – också för veckorapporter som levererades och frystes före beslutet. Den frysta
 * ögonblicksbilden (reports.snapshot) ändras inte; Miljonbemanning får hela modellen. Används av rapporter.dokument för
 * kommunens roller.
 */
export function customerWeeklyModel(m: WeeklyModel): CustomerWeeklyModel {
  return { kind: m.kind, week: m.week, recipientUserId: m.recipientUserId, now: m.now, sections: m.sections.map(customerWeeklySection) };
}

/** Rapporttyper som har ett dokument. */
export const DOC_KINDS = ["monthly", "final", "weekly_attendance", "order_confirmation", "customer_summary"] as const satisfies readonly ReportKind[];
export const hasDocument = (kind: ReportKind): boolean => (DOC_KINDS as readonly string[]).includes(kind);

// ================================================================ Datakälla: dagens data eller data som vid leveransen
type Src = {
  db: ReportDb;
  asOf: LocalDateTime | null;
  now: LocalDateTime;
  /** Dagens datum enligt klockan (orderbekräftelsens pris). */
  today: LocalDate;
  ok(t: string | null | undefined): boolean;
  caseById(id: string | null): Case | null;
  endOf(c: Case): LocalDate | null;
  closed(c: Case): boolean;
  att(activityId: string): ReportDb["attendance"][number] | null;
  checkIns(caseId: string, from: LocalDate, to: LocalDate): ReportDb["check_ins"];
  assessment(caseId: string, mk: MonthKey): MonthlyAssessment | null;
  approved(m: MonthlyAssessment | null): m is MonthlyAssessment;
  assessments(caseId: string): MonthlyAssessment[];
  plan(caseId: string, mk: MonthKey): MonthlyPlan | null;
  events(caseId: string, from: LocalDate, to: LocalDate): ReportDb["outcome_events"];
  deviations(caseId: string): ReportDb["deviations"];
  taskFor(deviationId: string): ReportDb["tasks"][number] | null;
};

/**
 * Datakällan. asOf = leveranstidpunkten (bara uppgifter som fanns då räknas). since = räkna också med uppgifter som
 * ändrats efter den tidpunkten (för att upptäcka att underlaget ändrats efter att rapporten frystes).
 */
function makeSrc(all: ReportDb, env: ReportEnv, asOf: LocalDateTime | null, since: LocalDateTime | null = null): Src {
  const ok = (t: string | null | undefined) => !asOf || !t || t <= asOf || (since != null && t >= since);
  // Rapporter byggs bara av godkända uppgifter (CLAUDE.md punkt 6, granskningen 2026-12-02): en avvikelse som hör till en mötesrapport
  // (röd samlad status) räknas först när mötesrapporten är godkänd (vid leveranstidpunkten) – aldrig från ett utkast eller en
  // autosparning. Avvikelser utan mötesrapport (frånvaron, coachens egna) som förut. Gäller alla avsnitt och antal (db.deviations).
  const checkInById = byId(all.check_ins);
  const fromApproved = (x: ReportDb["deviations"][number]) => {
    if (!x.checkInId) return true;
    const c = checkInById.get(x.checkInId);
    return !!c && c.status === "approved" && ok(c.approvedAt);
  };
  const db: ReportDb = { ...all, deviations: all.deviations.filter(fromApproved) };
  const cases = byId(db.cases);
  const ci = groupedBy(db.check_ins, "caseId", (x) => x.caseId);
  const ma = groupedBy(db.monthly_assessments, "caseId", (x) => x.caseId);
  const ev = groupedBy(db.outcome_events, "caseId", (x) => x.caseId);
  const dev = groupedBy(db.deviations, "caseId", (x) => x.caseId);
  // Sista raden vinner, som prototypens index.
  const added = new Map<string, string>();
  for (const l of db.audit_log) if (l.action === "event.added" && l.entityId) added.set(l.entityId, l.occurredAt);
  const plans = new Map<string, MonthlyPlan>();
  for (const p of db.monthly_plans) plans.set(`${p.caseId}:${p.month}`, p);
  const tasks = new Map<string, ReportDb["tasks"][number]>();
  for (const t of db.tasks) if (t.deviationId) tasks.set(t.deviationId, t);
  const src: Src = {
    db, asOf, now: asOf || env.now, today: dayOf(env.now), ok,
    caseById: (id) => (id ? cases.get(id) ?? null : null),
    endOf: (c) => (c.endDate && (!asOf || !c.closedAt || c.closedAt <= asOf) ? c.endDate : null),
    closed: (c) => c.status === "closed" && ok(c.closedAt),
    att: (aid) => {
      const x = attendanceFor(db, aid);
      return x && ok(x.registeredAt) ? x : null;
    },
    checkIns: (cid, from, to) =>
      (ci.get(cid) ?? []).filter((x) => x.status === "approved" && ok(x.approvedAt) && dayOf(x.heldAt) >= from && dayOf(x.heldAt) <= to).sort(by("heldAt")),
    assessment: (cid, mk) => (ma.get(cid) ?? []).find((x) => x.month === mk) ?? null,
    approved: (m): m is MonthlyAssessment => !!m && m.status === "approved" && ok(m.decidedAt),
    assessments: (cid) => (ma.get(cid) ?? []).filter((m) => m.status === "approved" && ok(m.decidedAt)).sort(by("month")),
    plan: (cid, mk) => plans.get(`${cid}:${mk}`) ?? null,
    events: (cid, from, to) =>
      (ev.get(cid) ?? []).filter((e) => e.occurredOn >= from && e.occurredOn <= to && ok(e.occurredOn) && ok(added.get(e.id))).sort(by("occurredOn")),
    deviations: (cid) => (dev.get(cid) ?? []).filter((x) => ok(x.createdAt)).sort(by("createdAt", -1)),
    taskFor: (id) => {
      const t = tasks.get(id);
      return t && ok(t.createdAt) ? t : null;
    },
  };
  return src;
}

// ================================================================ Byggstenar
const maxS = (a: string, b: string) => (a > b ? a : b);
const minS = (a: string, b: string) => (a < b ? a : b);
const profileName = (db: ReportDb, id: string | null | undefined) => personName(db.profiles, id);
/** "Maria Ekdahl, Arbetsmarknadsenheten Alby" */
export const personWithUnit = (db: Pick<ReportDb, "profiles">, id: string | null | undefined): string => {
  const unit = id ? byId(db.profiles).get(id)?.customerUnit ?? "" : "";
  return `${personName(db.profiles, id)}${unit ? `, ${unit}` : ""}`;
};
const phaseText = (cfg: OperationalConfig, n: number) => plain(`Fas ${n} · ${cfg.phases.find((p) => p.no === n)?.name ?? "–"}`);

/** Närvarostatistik (samma regler som attendanceStats i src/core, men mot vald datakälla). caseId null = alla aktiviteter. */
function attStats(src: Src, caseId: string | null, from: LocalDate, to: LocalDate): AttStats {
  const acts = (caseId ? activitiesOf(src.db, caseId) : src.db.activities).filter((a) => dayOf(a.startsAt) >= from && dayOf(a.startsAt) <= to && a.startsAt < src.now);
  const r: AttStats = { planned: acts.length, present: 0, late: 0, absentValid: 0, absentInvalid: 0, unregistered: 0, reasons: {}, rate: null };
  for (const a of acts) {
    const at = src.att(a.id);
    if (!at) {
      r.unregistered++;
      continue;
    }
    if (at.status === "present") r.present++;
    else if (at.status === "late") r.late++;
    else if (at.status === "absent_valid") {
      r.absentValid++;
      r.reasons[at.reason] = (r.reasons[at.reason] || 0) + 1;
    } else r.absentInvalid++;
  }
  const registered = r.planned - r.unregistered;
  r.rate = registered ? (r.present + r.late) / registered : null;
  return r;
}

/** Två eller fler ogiltiga frånvarotillfällen inom avtalets fönster (Botkyrka: 14 dagar) under perioden. */
function repeatedIn(src: Src, cfg: OperationalConfig, caseId: string, from: LocalDate, to: LocalDate): Repeated {
  const rule = cfg.attendance.repeatedAbsenceRule;
  const dates = activitiesOf(src.db, caseId)
    .filter((a) => dayOf(a.startsAt) >= from && dayOf(a.startsAt) <= to && a.startsAt < src.now)
    .filter((a) => src.att(a.id)?.status === "absent_invalid")
    .map((a) => dayOf(a.startsAt));
  const n = rule.absentInvalid;
  const hit = dates.some((x, i) => i + n - 1 < dates.length && diffDays(x, dates[i + n - 1]) <= rule.withinDays);
  return { hit, count: dates.length, absentInvalid: rule.absentInvalid, withinDays: rule.withinDays };
}

/** Textbeskrivning av aktiviteterna från godkända avstämningar (i fas 2 ett AI-utkast som coachen godkänner). */
function docText(cis: ReportDb["check_ins"], label: string): string {
  if (!cis.length) return `Inga godkända veckoavstämningar finns för ${label}.`;
  const acts = uniq(cis.flatMap((x) => (Array.isArray(x.activitiesDone) ? x.activitiesDone : [])));
  const contacts = sum(cis, (x) => parseInt(String(x.employerContacts?.count ?? ""), 10) || 0);
  const types = uniq(cis.flatMap((x) => x.employerContacts?.types ?? []));
  const g = { yes: 0, partly: 0, no: 0 };
  for (const x of cis) if (typeof x.goalStatus === "string" && x.goalStatus in g) g[x.goalStatus as keyof typeof g]++;
  return [
    `Under ${label} genomfördes ${cis.length} godkända veckoavstämningar.`,
    acts.length ? `Deltagaren har arbetat med ${joinSv(acts.map((a) => plain(lcfirst(a))))}.` : "",
    `Arbetsgivarkontakter: ${contacts}${types.length ? ` (${types.join(", ")})` : ""}.`,
    goalSentence(g),
  ].filter(Boolean).join(" ");
}
const reasonsText = (reasons: Record<string, number>) => {
  const xs = Object.entries(reasons || {}).map(([k, v]) => `${lcfirst(k)} ${v}`);
  return xs.length ? xs.join(", ") : "inga";
};
const activityModel = (env: ReportEnv, cis: ReportDb["check_ins"]): ActivityModel => {
  const done = uniq(cis.flatMap((x) => (Array.isArray(x.activitiesDone) ? x.activitiesDone : [])));
  return { types: [...(env.activityTypes.length ? env.activityTypes : done)], done };
};
const eventRows = (evs: ReportDb["outcome_events"]): EventRow[] =>
  evs.map((e) => ({ id: e.id, date: dFull(e.occurredOn), label: eventLabel(e.kind), actor: e.actor || "–", basis: e.verificationKind ? ucfirst(e.verificationKind) : e.note || "Inte verifierat" }));
function deviationModel(src: Src, devs: ReportDb["deviations"], rep: Repeated): DeviationModel {
  const needs = devs.filter((x) => x.needsCustomerDecision);
  const decision =
    needs.length === 0
      ? "Nej."
      : needs.every((x) => src.taskFor(x.id))
        ? "Ja – handläggaren har fått en uppgift i portalen och ett mejl utan personuppgifter om att logga in."
        : "Ja – Miljonbemanning kontaktar handläggaren.";
  return {
    items: devs.map((x) => ({
      id: x.id, description: x.description, date: dFull(x.createdAt), status: x.status === "open" ? "Pågår" : "Avslutad", assessment: x.assessment || "", action: x.action || "Framgår inte",
      follow: `Ansvarig: ${profileName(src.db, x.ownerId)}${x.followUpOn ? ` · Uppföljning ${dFull(x.followUpOn)}` : ""}${x.followUpMeetingAt ? ` · Möte med kommunen ${dtFull(x.followUpMeetingAt)}` : ""}`,
    })),
    repeated: rep,
    decision,
  };
}
function progressionModel(cfg: OperationalConfig, ma: MonthlyAssessment): MonthlyProgression {
  const p = cfg.progression;
  const scale = p.scale as Record<string, string>;
  const keys = [...p.areas, ...(p.optionalAreas || []).filter((k) => ma.areas[k] && ma.areas[k].level != null)];
  const from = reportFromLevel(cfg);
  return {
    scale: Object.entries(scale).map(([k, v]) => `${k} = ${lcfirst(v)}`).join(" · "),
    rows: keys.map((k) => {
      const a = ma.areas[k];
      return {
        key: k, label: p.areaLabels[k] || k, level: a && a.level != null ? `${a.level} – ${lcfirst(scale[String(a.level)])}` : "Ej bedömd",
        observation: a?.observation || "–", nextStep: a?.nextStep || "–",
      };
    }),
    // Bara det som är uppnått visas (Karims beslut 2026-12-02, "Bara nivå 3"): nivå från avtalets gräns. Utan gräns: alla områden.
    ...(from == null
      ? {}
      : {
          shown: keys.filter((k) => {
            const level = ma.areas[k]?.level;
            return level != null && level >= from;
          }),
        }),
  };
}
/**
 * Avsnitt 7 Plan för nästa månad: mål 1, mål 2 och planerade aktiviteter. Planerad arbetsgivarkontakt, anpassning och nästa
 * uppföljning med kommunen är borttagna (Karims beslut 2026-12-02). En levererad rapport som frystes före beslutet har kvar
 * raderna i sin ögonblicksbild och visas som den levererades (PLAN_LABELS_BEFORE_2026_12_02).
 */
/**
 * Vem som står under bedömningen i månadsrapporten: coachen som godkände den, och huvudcoachen när den godkändes automatiskt (Karims
 * beslut 2026-12-03, decided_by "system") – kommunen ser aldrig hur bedömningen godkändes.
 */
const approverOf = (ma: Pick<MonthlyAssessment, "decidedBy">, c: Pick<Case, "leadCoachId">): string | null =>
  ma.decidedBy && ma.decidedBy !== AUTO_APPROVER ? ma.decidedBy : c.leadCoachId;
const planModel = (plan: MonthlyPlan | null): Kv[] | null =>
  plan ? [["Mål 1", plan.goal1 || "Framgår inte"], ["Mål 2", plan.goal2 || "Framgår inte"], ["Planerade aktiviteter", plan.plannedActivities || "Framgår inte"]] : null;
/** Planens rader som togs bort ur månadsrapporten (Karims beslut 2026-12-02) – finns bara i ögonblicksbilder från före beslutet. */
export const PLAN_LABELS_BEFORE_2026_12_02: readonly string[] = ["Planerad arbetsgivarkontakt", "Anpassning", "Nästa uppföljning med kommunen"];

// ================================================================ Månadsrapport individ (mall 02, avsnitt 1–8)
/**
 * Veckoraderna i avsnitt 2: ISO-veckor som helt eller delvis ligger i månaden och under insatsen (uppehållsveckorna
 * inräknade). Samma rader i modellen, i fakta (weeks, pausedWeeks) och i månadsunderlaget (monthlyGaps).
 */
function monthWeeks(src: Src, c: Case, mk: MonthKey, end: LocalDate | null): AttRow[] {
  const from = `${mk}-01`;
  const to = monthEnd(mk);
  const weeks: AttRow[] = [];
  for (let mon = monday(from); mon <= to; mon = addDays(mon, 7)) {
    const wFrom = maxS(mon, from);
    const wTo = minS(addDays(mon, 6), to);
    if (c.startDate && wTo < c.startDate) continue;
    if (end && wFrom > end) continue;
    const wk = isoWeek(mon);
    weeks.push({ key: wk.key, label: `Vecka ${wk.week}`, sub: wFrom === wTo ? dayMonth(wFrom) : `${dayMonth(wFrom)} – ${dayMonth(wTo)}`, st: attStats(src, c.id, wFrom, wTo), paused: c.pausedWeeks.includes(wk.key) });
  }
  return weeks;
}

/** Avvikelserna i avsnitt 6: skapade senast vid månadens slut och antingen skapade i månaden eller fortfarande öppna. */
const monthDeviations = (src: Src, caseId: string, from: LocalDate, to: LocalDate) =>
  src.deviations(caseId).filter((x) => dayOf(x.createdAt) <= to && (dayOf(x.createdAt) >= from || x.status === "open"));

function buildMonthly(src: Src, env: ReportEnv, r: Report): MonthlyModel | null {
  const c = src.caseById(r.caseId);
  if (!c || !r.month) return null;
  const { cfg } = env;
  const mk = r.month;
  const from = `${mk}-01`;
  const to = monthEnd(mk);
  const end = src.endOf(c);
  const maRaw = src.assessment(c.id, mk);
  const ok = src.approved(maRaw);
  const cis = src.checkIns(c.id, from, to);
  const weeks = monthWeeks(src, c, mk, end);
  const total = attStats(src, c.id, from, to);
  const rep = repeatedIn(src, cfg, c.id, from, to);
  const lastCi = cis[cis.length - 1];
  const phase = lastCi && lastCi.phase ? Number(lastCi.phase) : c.phase;
  const devs = monthDeviations(src, c.id, from, to);
  const monthArea = areaForMonth(c, src.db.case_area_changes, mk);
  return {
    kind: "monthly", caseId: c.id, caseNumber: c.caseNumber, month: mk, approved: ok,
    basics: [
      // Avtalsområdet och yrkesspåret som gällde månaden (samma regel som fakturan, areaForMonth och trackForMonth – ett byte
      // gäller från bytets månad, bytesmånaden enligt Karims beslut 2026-12-02; före den visas spåret som ärendet hade då).
      ["Ärendenummer", c.caseNumber], ["Avtalsområde", areaName(src.db.contract_areas, monthArea)], ["Yrkesspår", trackForMonth(c, src.db.case_area_changes, mk) || "Framgår inte"],
      ["Insatsen startade", dFull(c.startDate)],
      [end ? "Insatsen avslutades" : "Planerat slut", dFull(end || c.plannedEnd)], ["Fas vid månadens slut", phaseText(cfg, phase)], ["Huvudcoach", profileName(src.db, c.leadCoachId)],
      ["Beställare", personWithUnit(src.db, c.referrerId)],
    ],
    weeks, total, reasons: reasonsText(total.reasons), repeated: rep,
    activities: activityModel(env, cis), docText: docText(cis, monthName(mk)), docTextHidden: true,
    progression: ok ? progressionModel(cfg, maRaw) : null,
    events: eventRows(src.events(c.id, from, to)),
    deviations: deviationModel(src, devs, rep),
    nextMonth: monthName(addMonths(mk, 1)), plan: ok ? planModel(src.plan(c.id, mk)) : null,
    assessment: ok ? { overallStatus: maRaw.overallStatus, summary: maRaw.summary || "Framgår inte.", coach: profileName(src.db, approverOf(maRaw, c)), date: dFull(maRaw.decidedAt) } : null,
  };
}

// ================================================================ Slutrapport (hela perioden)
function defaultRecommendation(c: Case, plan: MonthlyPlan | null): string {
  if (c.endReason === "arbete") return "Deltagaren har påbörjat arbete. Ingen fortsatt insats rekommenderas.";
  if (c.endReason === "studier") return "Deltagaren har påbörjat studier. Ingen fortsatt insats rekommenderas.";
  if (plan && (plan.goal1 || plan.goal2)) return `Fortsatt arbete mot målen i den senaste planen: ${joinSv([plan.goal1, plan.goal2].filter(Boolean).map(lcfirst))}. Kommunen avgör om en ny insats ska beställas.`;
  return "Framgår inte.";
}
/** Förslag till kvarstående hinder: hindren i den senaste godkända avstämningen. */
export const obstaclesText = (obstacles: readonly string[] | null | undefined): string => (obstacles && obstacles.length ? `${ucfirst(joinSv(obstacles.map(lcfirst)))}.` : "");

function buildFinal(src: Src, env: ReportEnv, r: Report, frozen: boolean): FinalModel | null {
  const c = src.caseById(r.caseId);
  if (!c) return null;
  const end = src.endOf(c);
  // Perioden: rapportens, annars startdatumet till avslutet. Ett ärende som avslutats innan det startade (status "Start bokad",
  // inget startdatum) har ingen början – då är perioden avslutsdagen (fynd 5, 2026-10-08: ett tomt från-datum gav en loop som
  // aldrig tog slut). Perioden slutar aldrig före sin början.
  const to = r.periodEnd || end || dayOf(src.now);
  const fromRaw = r.periodStart || c.startDate || to;
  const from = fromRaw > to ? to : fromRaw;
  const months: AttRow[] = [];
  for (let mk = monthKey(from); mk <= monthKey(to); mk = addMonths(mk, 1)) {
    const mFrom = maxS(`${mk}-01`, from);
    const mTo = minS(monthEnd(mk), to);
    months.push({ key: mk, label: ucfirst(monthName(mk)), st: attStats(src, c.id, mFrom, mTo), paused: false });
  }
  const total = attStats(src, c.id, from, to);
  const rep = repeatedIn(src, env.cfg, c.id, from, to);
  const cis = src.checkIns(c.id, from, to);
  const mas = src.assessments(c.id).filter((m) => m.month >= monthKey(from) && m.month <= monthKey(to));
  const first = mas[0];
  const last = mas[mas.length - 1];
  const lastCi = cis[cis.length - 1];
  const plan = last ? src.plan(c.id, last.month) : null;
  const ft = r.finalText;
  const obstacles = ft && ft.obstacles != null && ft.obstacles !== "" ? ft.obstacles : obstaclesText(lastCi?.obstacles) || "Inga hinder noterade i den senaste godkända avstämningen.";
  // Rekommendationen är coachens text. En levererad rapport utan sparad text (seedade) får texten fryst vid leveransen.
  const recommendation = String(ft?.recommendation || "").trim() || (frozen ? defaultRecommendation(c, plan) : "");
  const verified = !!c.resultVerifiedAt && src.ok(c.resultVerifiedAt);
  const resultText =
    c.resultClass === "result"
      ? verified
        ? `Arbete eller studier – verifierat ${dFull(c.resultVerifiedAt)}.`
        : "Arbete eller studier – väntar på verifiering. Räknas inte som resultat förrän underlaget är verifierat."
      : c.resultClass === "excluded"
        ? "Avslutet räknas inte i resultatgraden (avbrott som inte beror på insatsen)."
        : c.resultClass === "no_result"
          ? "Inget resultat enligt resultatdefinitionen."
          : "Framgår inte.";
  const p = env.cfg.progression;
  // Avtalsområdet och yrkesspåret som gällde insatsens sista månad – samma som den sista månadsrapporten och fakturan
  // (areaForMonth, trackForMonth): ett byte som inte hann gälla innan insatsen avslutades syns inte.
  const endMonth = monthKey(to);
  return {
    kind: "final", caseId: c.id, caseNumber: c.caseNumber, period: `${dFull(from)} – ${dFull(to)}`,
    basics: [
      ["Ärendenummer", c.caseNumber], ["Avtalsområde", areaName(src.db.contract_areas, areaForMonth(c, src.db.case_area_changes, endMonth))],
      ["Yrkesspår", trackForMonth(c, src.db.case_area_changes, endMonth) || "Framgår inte"], ["Insatsen startade", dFull(c.startDate)],
      ["Insatsen avslutades", dFull(end)], ["Avslutsorsak", endReasonLabel(c.endReason)], ["Huvudcoach", profileName(src.db, c.leadCoachId)], ["Beställare", personWithUnit(src.db, c.referrerId)],
    ],
    months, total, reasons: reasonsText(total.reasons), repeated: rep,
    activities: activityModel(env, cis), docText: docText(cis, "insatsen"), docTextHidden: true,
    progression: last
      ? {
          firstMonth: monthName(first.month), lastMonth: monthName(last.month),
          rows: p.areas.map((k) => {
            const a0 = first.areas[k];
            const a1 = last.areas[k];
            return { key: k, label: p.areaLabels[k], first: a0?.level ?? "–", last: a1?.level ?? "–", observation: a1?.observation || "–" };
          }),
        }
      : null,
    resultText, events: eventRows(src.events(c.id, from, to)),
    deviations: deviationModel(src, src.deviations(c.id).filter((x) => dayOf(x.createdAt) <= to), rep),
    obstacles, recommendation,
    assessment: last ? { overallStatus: last.overallStatus, summary: last.summary || "Framgår inte.", coach: profileName(src.db, c.leadCoachId), date: dFull(r.approvedAt || last.decidedAt) } : null,
  };
}

// ================================================================ Frysta fakta för kommunens resultatfil (rapporter steg 3)
// Samma datakälla och samma regler som modellerna ovan (bara godkända uppgifter, asOf = leveransen), men bara koder, tal,
// sanningsvärden och ISO-datum – inga namn och ingen fritext (facts.ts).

/** Beställarens enhet: profilens enhet, annars ärendets (samma uppslag som behörigheten i src/core/access.ts). */
const referrerUnitOf = (src: Src, c: Case): string | null => (c.referrerId ? byId(src.db.profiles).get(c.referrerId)?.customerUnit : null) ?? c.referrerUnit ?? null;

function buildMonthlyFacts(src: Src, env: ReportEnv, r: Report): MonthlyFacts | null {
  const c = src.caseById(r.caseId);
  if (!c || !r.month) return null;
  const { cfg } = env;
  const mk = r.month;
  const from = `${mk}-01`;
  const to = monthEnd(mk);
  const end = src.endOf(c);
  const ma = src.assessment(c.id, mk);
  const ok = src.approved(ma);
  const cis = src.checkIns(c.id, from, to);
  const weeks = monthWeeks(src, c, mk, end);
  const t = attStats(src, c.id, from, to);
  const lastCi = cis[cis.length - 1];
  const phase = lastCi && lastCi.phase ? Number(lastCi.phase) : c.phase;
  const goals = { yes: 0, partly: 0, no: 0 };
  for (const x of cis) if (typeof x.goalStatus === "string" && x.goalStatus in goals) goals[x.goalStatus as keyof typeof goals]++;
  // Tydlig/någon progression bara på de obligatoriska områdena (progressionFlags filtrerar själv, beslut 2026-10-01).
  const flags = ok ? progressionFlags(cfg, ma.areas) : null;
  const allDevs = src.deviations(c.id);
  const monthArea = areaForMonth(c, src.db.case_area_changes, mk);
  return {
    factsVersion: FACTS_VERSION, kind: "monthly", caseNumber: c.caseNumber, month: mk,
    // Avtalsområdena och yrkesspåret som gällde månaden – samma som rapportens grunduppgifter (monthlyModel).
    referrerUnit: referrerUnitOf(src, c), primaryAreaCode: monthArea || null, secondaryAreaCode: secondaryAreaForMonth(c, src.db.case_area_changes, mk) || null,
    vocationalTrack: trackForMonth(c, src.db.case_area_changes, mk) || null, startDate: c.startDate || null, plannedEnd: c.plannedEnd || null, endDate: end || null,
    phase: Number.isInteger(phase) && phase >= 1 ? phase : null,
    weeks: weeks.length, pausedWeeks: weeks.filter((w) => w.paused).length,
    attendance: { planned: t.planned, present: t.present, late: t.late, absentValid: t.absentValid, absentInvalid: t.absentInvalid, unregistered: t.unregistered, rate: t.rate },
    repeatedAbsence: repeatedIn(src, cfg, c.id, from, to).hit,
    checkInsApproved: cis.length,
    employerContacts: sum(cis, (x) => parseInt(String(x.employerContacts?.count ?? ""), 10) || 0),
    goals,
    assessmentApproved: ok,
    levels: ok ? Object.fromEntries(cfg.progression.areas.map((k) => [k, ma.areas[k]?.level ?? null])) : {},
    areasAssessed: flags ? flags.assessed : null,
    progressionClear: flags ? flags.clear : null,
    progressionAny: flags ? flags.any : null,
    overallStatus: ok ? ma.overallStatus : null,
    assessmentDate: ok && ma.decidedAt ? dayOf(ma.decidedAt) : null,
    events: src.events(c.id, from, to).map((e) => ({ kind: e.kind, date: e.occurredOn, verified: !!e.verificationKind })),
    deviationsNew: allDevs.filter((x) => dayOf(x.createdAt) >= from && dayOf(x.createdAt) <= to).length,
    // Öppen vid månadens slut: skapad senast då och inte stängd då (utan stängningstid: statusen, som avsnitt 6).
    deviationsOpen: allDevs.filter((x) => dayOf(x.createdAt) <= to && (x.closedAt ? dayOf(x.closedAt) > to : x.status === "open")).length,
    needsCustomerDecision: monthDeviations(src, c.id, from, to).some((x) => x.needsCustomerDecision),
  };
}

function buildFinalFacts(src: Src, r: Report): FinalFacts | null {
  const c = src.caseById(r.caseId);
  if (!c) return null;
  // Samma regler som slutrapportens resultattext (buildFinal): verifierad bara om verifieringen fanns vid leveransen.
  const verified = !!c.resultVerifiedAt && src.ok(c.resultVerifiedAt);
  return {
    factsVersion: FACTS_VERSION, kind: "final", caseNumber: c.caseNumber, endDate: src.endOf(c), endReason: c.endReason ?? null, resultClass: c.resultClass ?? null,
    resultVerified: verified, resultVerifiedAt: verified ? dayOf(c.resultVerifiedAt as string) : null,
  };
}

function buildFacts(src: Src, env: ReportEnv, r: Report): ReportFacts | null {
  if (r.kind === "monthly") return buildMonthlyFacts(src, env, r);
  if (r.kind === "final") return buildFinalFacts(src, r);
  return null;
}

/** Rapporttyper som har fakta i resultatfilen. */
export const hasFacts = (kind: ReportKind): boolean => kind === "monthly" || kind === "final";

/**
 * Rapportens fakta. Utkast: dagens data. Levererad: ögonblicksbildens fakta om de finns och är giltiga, annars de uppgifter
 * som fanns vid leveransen (ärendefälten är då dagens värden – se ensureFacts i freeze.ts).
 */
export function reportFacts(db: ReportDb, r: Report, env: ReportEnv): ReportFacts | null {
  if (!hasFacts(r.kind)) return null;
  if (!isDelivered(r)) return buildFacts(makeSrc(db, env, null), env, r);
  const frozen = r.snapshot && r.snapshot.reportId === r.id ? parseFacts(r.snapshot.facts) : null;
  if (frozen && frozen.kind === r.kind) return frozen;
  return buildFacts(makeSrc(db, env, r.deliveredAt), env, r);
}

/** Fakta som fryses i ögonblicksbilden: det som gällde vid leveransen. */
export function frozenFacts(db: ReportDb, r: Report, env: ReportEnv): ReportFacts | null {
  if (!hasFacts(r.kind) || !isDelivered(r)) return null;
  return buildFacts(makeSrc(db, env, r.deliveredAt), env, r);
}

/** Modellen och fakta i samma pass och med samma datakälla (frysningen vid leveransen). */
export function frozenModelAndFacts(db: ReportDb, r: Report, env: ReportEnv): { model: ReportModel | null; facts: ReportFacts | null } {
  if (!hasDocument(r.kind) || !isDelivered(r)) return { model: null, facts: null };
  const src = makeSrc(db, env, r.deliveredAt);
  return { model: build(src, env, r, true), facts: hasFacts(r.kind) ? buildFacts(src, env, r) : null };
}

// ================================================================ Veckorapport närvaro (en per handläggare och vecka)
function buildWeekly(src: Src, r: Report): WeeklyModel | null {
  if (!r.week || !r.recipientUserId) return null;
  const mon = weekMonday(r.week);
  const sun = addDays(mon, 6);
  const week = r.week;
  const cases = src.db.cases.filter((c) => {
    const end = src.endOf(c);
    return c.referrerId === r.recipientUserId && c.startDate && c.startDate <= sun && (!end || end >= mon);
  });
  return {
    kind: "weekly_attendance", week, recipientUserId: r.recipientUserId, now: src.now,
    sections: cases.map((c) => {
      const acts = activitiesOf(src.db, c.id).filter((a) => a.startsAt >= mon && a.startsAt <= `${sun}T23:59`);
      const stats = attStats(src, c.id, mon, sun);
      const devs = src.deviations(c.id).filter((x) => dayOf(x.createdAt) >= mon && dayOf(x.createdAt) <= sun);
      return {
        caseId: c.id, caseNumber: c.caseNumber, stats, paused: c.pausedWeeks.includes(week),
        rows: acts.map((a) => {
          const at = src.att(a.id);
          return { id: a.id, startsAt: a.startsAt, kind: a.kind, status: at ? at.status : null, reason: at ? at.reason || "" : "" };
        }),
        actions: devs.map((x) => x.action).filter(Boolean),
        risk: stats.absentInvalid >= 2 ? "Risk för avbrott – uppföljningsmöte föreslås" : stats.absentInvalid === 1 ? "Bevakas" : "Ingen risk noterad",
      };
    }),
  };
}

// ================================================================ Orderbekräftelse
function buildOrder(src: Src, r: Report): OrderModel | null {
  const c = src.caseById(r.caseId);
  if (!c) return null;
  const start = c.startDate || c.plannedStart || c.desiredStart;
  const weeks = c.orderValueWeeks || c.plannedWeeks || null;
  const coach = c.leadCoachId ? byId(src.db.profiles).get(c.leadCoachId) : null;
  return {
    kind: "order_confirmation", caseId: c.id, caseNumber: c.caseNumber, area: areaName(src.db.contract_areas, c.primaryAreaCode), track: c.vocationalTrack || "Bestäms vid kartläggningen",
    start: start ? dFull(start) : "Inte bestämt", coach: coach ? `${coach.fullName}${coach.phone ? `, telefon ${coach.phone}` : ""}` : "Inte utsedd",
    firstMeeting: c.firstMeetingAt ? `${ucfirst(wdFull(c.firstMeetingAt))}, ${c.location || "Alby"}` : "Bokas inom en vecka", firstMeetingAt: c.firstMeetingAt,
    weeks, plannedEnd: c.plannedEnd ? dFull(c.plannedEnd) : null, period: orderPeriodText(c),
    buyerReference: c.buyerReference || null, purchaseOrderNumber: c.purchaseOrderNumber || null,
  };
}

// ================================================================ Beställarrapport (lämnas till kommunen av avtalsansvarig)

/**
 * Förslag till sammanfattning ur rapportens siffror (avsnitt 1–6). Exakta antal (Karims beslut 2026-11-25). Nämner aldrig det interna
 * målet. Avvikelserna: bara att de registrerades – den automatiska vid ogiltig frånvaro och Övrig avvikelse skapas utan åtgärd
 * (Karims beslut 2026-11-25), så meningen säger inte att de har hanterats med åtgärd.
 */
export function summaryFromNumbers(m: SummaryModel): string {
  return `Under ${monthName(m.month)} var ${m.active} deltagare aktiva och ${m.started} nya insatser startade. ${m.closed} insatser avslutades, varav ${m.result.month.num} till arbete eller studier. Närvarograden var ${pct(m.attendanceRate)}. ${m.deviations > 0 ? `${plural(m.deviations, "avvikelse", "avvikelser")} på deltagarnivå registrerades.` : "Inga avvikelser på deltagarnivå registrerades."}`;
}

/** SLA-nyckeltal som kommunen ser om avtalet säger det (customerVisibility.seesSlaStats). */
const SLA_KPIS = ["avrop_besvarade_i_tid", "forsta_mote_inom_en_vecka", "veckorapporter_i_tid"] as const;

function buildSummary(src: Src, env: ReportEnv, r: Report, frozen: boolean): SummaryModel {
  const { cfg } = env;
  const mk = r.month || (r.periodStart ? monthKey(r.periodStart) : monthKey(dayOf(src.now)));
  const minN = cfg.pulse.minNForAggregate;
  const start = `${mk}-01`;
  const end = monthEnd(mk);
  const all = src.db.cases.filter((c) => c.startDate);
  const active = all.filter((c) => {
    const e = src.endOf(c);
    return (c.startDate as string) <= end && (!e || e >= start);
  });
  const started = new Set(all.filter((c) => (c.startDate as string) >= start && (c.startDate as string) <= end));
  const closed = new Set(all.filter((c) => src.closed(c) && c.endDate != null && c.endDate >= start && c.endDate <= end));
  // Yrkesområdet och yrkesspåret som gällde månaden (areaForMonth, trackForMonth – samma regel som månadsrapporten och fakturan).
  const byArea = Object.entries(groupBy(active, (c) => String(areaForMonth(c, src.db.case_area_changes, mk))))
    .map(([code, cs]) => ({ code, name: areaName(src.db.contract_areas, code), active: cs.length, started: cs.filter((c) => started.has(c)).length, closed: cs.filter((c) => closed.has(c)).length }))
    .sort(by("code"));
  const byTrack = Object.entries(groupBy(active, (c) => String(trackForMonth(c, src.db.case_area_changes, mk) ?? "")))
    .map(([t, cs]) => ({ track: t === "undefined" || t === "null" ? "" : t, active: cs.length }))
    .sort(by("active", -1));
  const mas = src.db.monthly_assessments.filter((m) => m.month === mk && src.approved(m));
  // Tydlig progression enligt avtalets gräns, bara på de obligatoriska områdena (beslut 2026-10-01).
  const clear = mas.filter((m) => progressionFlags(cfg, m.areas).clear).length;
  const areaDist = cfg.progression.areas.map((key) => ({
    key, label: cfg.progression.areaLabels[key], clear: mas.filter((m) => levelIsClear(cfg, m.areas[key]?.level)).length, n: mas.length,
  }));
  const att = attStats(src, null, start, end);
  const pFrom = maxS(`${addMonths(mk, -2)}-01`, `${monthKey(env.contract.startsOn)}-01`);
  const rs = src.db.pulse_responses.filter((x) => x.submittedAt >= pFrom && x.submittedAt <= `${end}T23:59` && src.ok(x.submittedAt));
  const pulseViews = rs.map((x) => pulseAnswerView(x.answers));
  const k = cfg.kpis.find((x) => x.key === "resultatgrad");
  const rate = (from: LocalDate, to: LocalDate): RateModel => {
    const cs = src.db.cases.filter((c) => src.closed(c) && c.endDate != null && c.endDate >= from && c.endDate <= to);
    const counted = cs.filter((c) => c.resultClass !== "excluded");
    const isVer = (c: Case) => c.resultClass === "result" && !!c.resultVerifiedAt && src.ok(c.resultVerifiedAt);
    const num = counted.filter(isVer).length;
    return {
      value: counted.length ? num / counted.length : null, num, den: counted.length, prelim: counted.filter((c) => c.resultClass === "result" && !isVer(c)).length,
      avbrott: cs.filter((c) => isAbortEndReason(c.endReason)).length,
    };
  };
  const closedInMonth = src.db.cases.filter((c) => src.closed(c) && c.endDate != null && c.endDate >= start && c.endDate <= end);
  const pm = monthKey(pFrom);
  const kpiDb: KpiDb = {
    cases: src.db.cases, reports: src.db.reports, activities: src.db.activities, attendance: src.db.attendance, pulse_responses: src.db.pulse_responses,
    first_meeting_no_shows: src.db.first_meeting_no_shows,
  };
  const kpiEnv = { cfg, now: env.now, contractStart: env.contract.startsOn };
  const devsInMonth = src.db.deviations.filter((x) => dayOf(x.createdAt) >= start && dayOf(x.createdAt) <= end && src.ok(x.createdAt));
  const m: SummaryModel = {
    kind: "customer_summary", month: mk, minN, resultMinN: k?.minN ?? 0, active: active.length, started: started.size, closed: closed.size, byArea, byTrack,
    result: { month: rate(start, end), rolling: rate(`${addMonths(mk, -5)}-01`, end), sinceStart: rate(env.contract.startsOn, end), contractTarget: k?.contractTarget ?? 0 },
    progression: { assessed: mas.length, clear, areaDist }, attendance: att, attendanceRate: att.rate,
    deviations: devsInMonth.length,
    // Karims beslut 2026-11-25: ogiltig frånvaro över avtalets gräns för sig, övriga för sig (gränsen ur konfigurationen).
    deviationsByKind: { ...deviationsByKind(devsInMonth), absencePercentAbove: invalidAbsenceRule(cfg)?.percentAbove ?? null },
    contractDeviations: src.db.contract_deviations.filter((x) => dayOf(x.raisedAt) >= start && dayOf(x.raisedAt) <= end && src.ok(x.raisedAt)).length,
    // Karims beslut 2026-11-25: bara godkända bedömningar (en per ärende och månad); de valfria områdena räknas aldrig.
    noProgression: new Set(mas.filter((m) => !progressionFlags(cfg, m.areas).any).map((m) => m.caseId)).size,
    avbrottNoResult: closedInMonth.filter((c) => isAbortEndReason(c.endReason) && c.resultClass !== "result").length,
    pulse: {
      // Varje svar på sin egen skala (pulseAnswerView, Karims beslut 2026-11-25).
      responses: rs.length, satisfaction: rs.length ? pulseViews.filter((v) => v.satisfied).length / rs.length : null, enough: rs.length >= minN,
      period: pm === mk ? monthName(mk) : pm.slice(0, 4) === mk.slice(0, 4) ? `${MONTHS[Number(pm.slice(5)) - 1]}–${monthName(mk)}` : `${monthName(pm)} – ${monthName(mk)}`,
      satisfiedRange: satisfiedRangesText(pulseViews, pulseScale(cfg)),
    },
    contractorName: env.contract.supplierName,
    // Statistiken för deltagarna som var aktiva under månaden (samma urval som "Aktiva under månaden"): kön, ålder och anvisande
    // enhet. Avtalets kommundelar skickas inte med – kommundelen står inte i beställarrapporten (Karims beslut 2026-12-02). Den
    // finns kvar i ärendet och i den interna månadsrapporten.
    statistics: buildStatistics({ cases: active, persons: src.db.persons, profiles: src.db.profiles, month: mk }, { statistics: cfg.statistics }),
    sla: cfg.customerVisibility.seesSlaStats
      ? SLA_KPIS.map((key): Kv | null => {
          const v = kpiValue(kpiDb, key, { month: mk }, kpiEnv);
          return v ? [v.label, v.den ? `${pct(v.value, 0)} (${v.num} av ${v.den})` : "–"] : null;
        }).filter((x): x is Kv => x != null)
      : null,
    summary: null,
  };
  // Sammanfattningen är avtalsansvarigs godkända text. En levererad rapport utan sparad text (seedade) får texten fryst vid leveransen.
  m.summary = r.summary || (frozen ? summaryFromNumbers(m) : null);
  // Utkastet utan sparad text visar förslaget ur siffrorna, märkt som automatiskt – bara i utkast (inte i en godkänd rapport) och
  // aldrig i en fryst rapport.
  if (!frozen && !r.summary && isDraftDoc(r.status)) m.autoSummary = summaryFromNumbers(m);
  return m;
}

// ================================================================ Modellen för en rapport
function build(src: Src, env: ReportEnv, r: Report, frozen: boolean): ReportModel | null {
  switch (r.kind) {
    case "monthly":
      return buildMonthly(src, env, r);
    case "final":
      return buildFinal(src, env, r, frozen);
    case "weekly_attendance":
      return buildWeekly(src, r);
    case "order_confirmation":
      return buildOrder(src, r);
    case "customer_summary":
      return buildSummary(src, env, r, frozen);
    default:
      return null;
  }
}

// ================================================================ Månadsunderlaget i deltagarkortet (rapporter steg 2)
/** En rapportrad som inte finns än – bara det buildMonthly läser (ärende och månad). */
function stubReport(caseId: string, month: MonthKey): Report {
  return {
    id: `preview:${caseId}:${month}`, contractId: "", caseId, recipientUserId: null, kind: "monthly", week: null, month, periodStart: `${month}-01`, periodEnd: monthEnd(month),
    status: "draft", version: 1, dueAt: null, approvedBy: null, approvedAt: null, deliveredAt: null, deliveredTo: [], openedAt: null, openedBy: null, provisionalDue: false,
    pdfPath: null, aiSummaryDraft: null, summary: null, summaryAiUsed: false, finalText: null, previousId: null, correctionPending: null, superseded: false,
    supersededAt: null, supersededBy: null, correctionReason: null, correctedBy: null, correctedAt: null, qualityReviewedBy: null, qualityReviewedAt: null, snapshot: null,
  };
}

/**
 * Det som kommer i månadsrapporten för ärendet och månaden – samma funktion som rapporten (buildMonthly via build) med
 * dagens data och bara godkända uppgifter. Behöver ingen rapportrad: fliken Månadsunderlag visar den före månadsskiftet.
 */
export function monthlyPreview(db: ReportDb, caseId: string, month: MonthKey, env: ReportEnv): MonthlyModel | null {
  return build(makeSrc(db, env, null), env, stubReport(caseId, month), false) as MonthlyModel | null;
}

export type MonthlyGaps = {
  /** Veckorader i rapportens avsnitt 2 (ISO-veckor helt eller delvis i månaden och under insatsen, uppehållsveckor inräknade). */
  weeks: number;
  /** De av veckorna som är uppehåll. Veckor att stämma av = weeks − pausedWeeks. */
  pausedWeeks: number;
  checkInsApproved: number;
  checkInsDraft: number;
  /** Samma tal som rapportens total.unregistered. */
  unregistered: number;
  assessment: "approved" | "draft" | "missing";
  /** Anteckningar från månaden (inte borttagna) som läsaren ser. */
  notes: number;
};

/**
 * Vad saknas innan månadsrapporten kan godkännas? Bara antal – aldrig text. Samma definitioner som rapporten (veckorna och
 * oregistrerade tillfällen kommer från monthlyPreview) och som dataexporten i steg 3 (facts.weeks/facts.pausedWeeks).
 */
export function monthlyGaps(db: ReportDb & Pick<Db, "case_notes">, caseId: string, month: MonthKey, env: ReportEnv): MonthlyGaps | null {
  const m = monthlyPreview(db, caseId, month, env);
  if (!m) return null;
  const from = `${month}-01`;
  const to = monthEnd(month);
  const inMonth = (t: string) => dayOf(t) >= from && dayOf(t) <= to;
  const cis = db.check_ins.filter((x) => x.caseId === caseId && inMonth(x.heldAt) && x.heldAt <= env.now);
  const ma = db.monthly_assessments.find((x) => x.caseId === caseId && x.month === month) ?? null;
  return {
    weeks: m.weeks.length,
    pausedWeeks: m.weeks.filter((w) => w.paused).length,
    checkInsApproved: cis.filter((x) => x.status === "approved").length,
    checkInsDraft: cis.filter((x) => x.status !== "approved").length,
    unregistered: m.total.unregistered,
    assessment: !ma ? "missing" : ma.status === "approved" ? "approved" : "draft",
    notes: db.case_notes.filter((x) => x.caseId === caseId && !x.removedAt && x.occurredOn >= from && x.occurredOn <= to).length,
  };
}

/** Har rapporten en ögonblicksbild av sitt levererade innehåll? */
export const hasSnapshot = (r: Pick<Report, "id" | "snapshot">): boolean => !!(r.snapshot && r.snapshot.reportId === r.id && r.snapshot.model);

/**
 * Rapportens innehåll (prototypens modelFor). Utkast: dagens data. Levererad: ögonblicksbilden, annars de uppgifter som
 * fanns vid leveransen. opts.live = bygg en levererad rapport ur dagens data.
 */
export function reportModel(db: ReportDb, r: Report, env: ReportEnv, opts: { live?: boolean } = {}): ReportModel | null {
  if (!hasDocument(r.kind)) return null;
  if (!isDelivered(r)) return build(makeSrc(db, env, null), env, r, false);
  if (opts.live) return build(makeSrc(db, env, null), env, r, true);
  if (hasSnapshot(r)) return r.snapshot!.model as ReportModel;
  return build(makeSrc(db, env, r.deliveredAt), env, r, true);
}

/** Innehållet som fryses i ögonblicksbilden: det som gällde vid leveransen. */
export function frozenModel(db: ReportDb, r: Report, env: ReportEnv): ReportModel | null {
  if (!hasDocument(r.kind) || !isDelivered(r)) return null;
  return build(makeSrc(db, env, r.deliveredAt), env, r, true);
}

/** JSON med sorterade nycklar – jämförelsen får inte bero på nycklarnas ordning (jsonb sorterar om dem). */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v === undefined ? null : v);
}

/**
 * Beställarrapportens fält från Karims beslut 2026-11-25 (avbrott, noProgression, avbrottNoResult, deviationsByKind och nöjdhetens
 * intervall pulse.satisfiedRange) finns inte i ögonblicksbilder från före besluten. Den ombyggda modellen jämförs då utan dem – annars
 * ser varje sådan rapport ut att ha ändrats ("Underlaget har ändrats efter leveransen").
 */
function likeSnapshot(built: ReportModel, frozen: ReportModel): ReportModel {
  if (built.kind !== "customer_summary" || frozen.kind !== "customer_summary") return built;
  const f = frozen as SummaryModel;
  const rate = (b: RateModel, old: RateModel | undefined): RateModel => {
    if (old && old.avbrott !== undefined) return b;
    const { avbrott, ...rest } = b;
    void avbrott;
    return rest;
  };
  const m: SummaryModel = {
    ...built,
    result: { ...built.result, month: rate(built.result.month, f.result?.month), rolling: rate(built.result.rolling, f.result?.rolling), sinceStart: rate(built.result.sinceStart, f.result?.sinceStart) },
  };
  if (f.noProgression === undefined) delete m.noProgression;
  if (f.avbrottNoResult === undefined) delete m.avbrottNoResult;
  // Typerna (Karims beslut 2026-11-25) finns inte i ögonblicksbilder från före beslutet – en verklig ändring syns ändå i summan.
  if (f.deviationsByKind === undefined) delete m.deviationsByKind;
  // Gränsen är avtalets konfiguration vid leveransen, inte underlag: att regeln slås på eller av (den manuella filen, eller
  // återställningen i docs/DRIFT.md) är ingen ändring av rapporten. Antalen per typ jämförs fortfarande.
  else if (m.deviationsByKind) m.deviationsByKind = { ...m.deviationsByKind, absencePercentAbove: f.deviationsByKind.absencePercentAbove };
  if (f.pulse && f.pulse.satisfiedRange === undefined && m.pulse) {
    const { satisfiedRange, ...pulse } = m.pulse;
    void satisfiedRange;
    m.pulse = pulse;
  }
  return m;
}

/**
 * Månads- och slutrapporten jämförda med den ombyggda modellen efter Karims beslut 2026-12-02 – annars ser varje rapport som
 * frystes före beslutet ut att ha ändrats ("Underlaget har ändrats efter leveransen"):
 *   planens borttagna rader  finns bara i en fryst rapport från före beslutet – jämförs inte. Planen ändras inte efter att
 *                            bedömningen godkänts (coach.assessmentSave nekar), så inget verkligt underlag tappas.
 *   docTextHidden            visningen, inte underlag – jämförs aldrig. Texten (docText) jämförs som förut.
 *   progression.shown        visningen – räknas ur raderna och avtalets gräns. Jämförs aldrig: raderna och nivåerna jämförs som
 *                            förut, och en ändrad eller borttagen gräns i avtalet (progression.reportFromLevel) är ingen ändring
 *                            av underlaget.
 *   activities.types         visningen – mötesrapportens aktivitetstyper som rapporten listar. Jämförs aldrig: en rapport som frystes
 *                            före Branschkännedom och Teknisk kompetensutveckling (Karims beslut 2026-12-02, aktiviteterna speglar
 *                            progressionen) har nio typer. De ikryssade (activities.done) jämförs som förut.
 */
function likeFrozenDocument(built: ReportModel, frozen: ReportModel): { built: ReportModel; frozen: ReportModel } {
  if ((built.kind !== "monthly" && built.kind !== "final") || built.kind !== frozen.kind) return { built, frozen };
  const display = <M extends MonthlyModel | FinalModel>(m: M): M => {
    const out = { ...m };
    delete out.docTextHidden;
    out.activities = { ...out.activities, types: [] };
    if (out.kind === "monthly" && out.progression) {
      const { shown, ...rows } = out.progression;
      void shown;
      out.progression = rows;
    }
    return out;
  };
  const b = display(built as MonthlyModel | FinalModel);
  const f = display(frozen as MonthlyModel | FinalModel);
  return { built: b, frozen: f.kind === "monthly" && f.plan ? { ...f, plan: f.plan.filter(([label]) => !PLAN_LABELS_BEFORE_2026_12_02.includes(label)) } : f };
}

/**
 * Har underlaget för den rapporterade perioden ändrats efter att rapporten frystes? Jämför det frysta innehållet med
 * samma uppgifter plus allt som ändrats efter ögonblicksbilden. Uppgifter som tillkom mellan leveransen och
 * ögonblicksbilden (testdatats historik) räknas inte. Utan ögonblicksbild finns inget att jämföra med.
 */
export function driftedSinceDelivery(db: ReportDb, r: Report, env: ReportEnv): boolean {
  if (!isDelivered(r) || r.superseded || !hasDocument(r.kind) || !hasSnapshot(r)) return false;
  const a = reportModel(db, r, env);
  const built = build(makeSrc(db, env, r.deliveredAt, r.snapshot!.takenAt), env, r, true);
  if (!a || !built) return false;
  const { built: b, frozen } = likeFrozenDocument(likeSnapshot(built, a), a);
  // Statistiken (Karims beslut 2026-11-25) räknas inte: kommundelen och födelseåret har ingen historik, och en rättelse av dem ska
  // inte se ut som ett ändrat underlag.
  // Orderbekräftelsens första möte jämförs inte: efter att deltagaren inte kom flyttas bara mötet och kommunen behåller
  // orderbekräftelsen med det ursprungliga mötet (Karims beslut 2026-11-27) – varje annan flytt av mötet ersätter versionen.
  const meeting = (m: ReportModel) => (m.kind === "order_confirmation" ? { firstMeeting: null, firstMeetingAt: null } : {});
  const norm = (m: ReportModel) => canonicalJson({ ...m, now: null, summary: null, recommendation: null, sla: null, basics: null, statistics: null, ...meeting(m) });
  return norm(frozen) !== norm(b);
}

/**
 * Första mötet i en orderbekräftelse som kommunen har fått: mötet ur ögonblicksbilden (det rapporten visar), null om den säger
 * att mötet inte är bokat – eller undefined när rapporten inte är fryst eller frystes före Karims beslut 2026-11-27 (då visar den
 * ärendets möte, som portalen).
 */
export function confirmationMeetingAt(r: Pick<Report, "id" | "kind" | "snapshot">): LocalDateTime | null | undefined {
  if (r.kind !== "order_confirmation" || !hasSnapshot(r)) return undefined;
  const m = r.snapshot!.model as Partial<OrderModel>;
  return "firstMeetingAt" in m ? (m.firstMeetingAt ?? null) : undefined;
}

/** Senaste godkända avstämningen i perioden (förslaget till kvarstående hinder i slutrapporten). */
export function lastApprovedCheckIn(db: Pick<ReportDb, "check_ins">, caseId: string, from: LocalDate, to: LocalDate): ReportDb["check_ins"][number] | null {
  const cis = db.check_ins.filter((x) => x.caseId === caseId && x.status === "approved" && dayOf(x.heldAt) >= from && dayOf(x.heldAt) <= to).sort(by("heldAt"));
  return cis[cis.length - 1] ?? null;
}
