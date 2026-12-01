// Avvikelser på deltagarnivå (Karims beslut 2026-11-25). Ren domänlogik utan I/O:
//
//   * Automatisk avvikelse vid ogiltig frånvaro: "Om man har över 20% ogiltig frånvaro så ska man dyka upp i avvikelser." Per
//     kalendermånad (tillfällets dag i Europe/Stockholm): andelen = ogiltig frånvaro / deltagarens registrerade tillfällen i
//     månaden som redan har startat. Samma räkning som närvarograden (attendanceStats): sen ankomst räknas som närvaro och
//     automatiskt registrerad närvaro räknas som registrerad. Första mötet som deltagaren inte kom till är inget tillfälle (det
//     skapar varken tillfälle eller närvaro – first_meeting_no_shows). Jämförelsen görs i heltal: ogiltig·100 > gräns·registrerade
//     – exakt gränsen räcker inte. Minst avtalets antal registrerade tillfällen. Gränsen och antalet läses ur avtalets
//     konfiguration (attendance.invalidAbsenceDeviation) – saknas nyckeln är regeln avstängd. Högst en avvikelse per deltagare och
//     månad: id:t är fast (absenceDeviationId), så primärnyckeln stoppar en andra – också när två registreringar sker samtidigt.
//     Hanteraren: src/features/_shared/absence-deviation.ts.
//   * Avvikelsens text till kommunen har inga antal (kommunen ser bara närvarograden – Karims beslut 2026-11-25, PR #44):
//     "Ogiltig frånvaro över 20 % i november 2026." Antalen finns bara i revisionsloggen och på Miljonbemannings deltagarkort
//     (absenceCountText – räknas om vid varje visning).
//   * Övrig avvikelse i månadsbedömningen ("Övriga avvikelser, där kan coachen klicka i månadsrapporten"): en per ärende och
//     månad (otherDeviationId), daterad i månaden, låst med samma regler på skärmen och i servern (otherDeviationLock).
//   * Personnummer: samma kontroll på alla avvikelsens textfält (beskrivning, bedömning och åtgärd) – deviationHasPnr.
import type { Activity, Attendance, Deviation, DeviationKind, MonthlyAssessment, Report } from "@/data/schema";
import type { InvalidAbsenceDeviationRule } from "./config";
import { dayOf, monthEnd, monthKey, monthName, isMonthKey, type LocalDateTime, type MonthKey } from "./time";
import { looksLikePnr } from "./validation";

// ---------------------------------------------------------------- Automatisk avvikelse vid ogiltig frånvaro

/** Prefix för den automatiska avvikelsens fasta id. */
export const ABSENCE_DEVIATION_PREFIX = "dev-franvaro-";
/** Den automatiska avvikelsens fasta id: en per ärende och månad (primärnyckeln stoppar en andra). */
export const absenceDeviationId = (caseId: string, month: MonthKey): string => `${ABSENCE_DEVIATION_PREFIX}${caseId}-${month}`;
/** Månaden ur den automatiska avvikelsens id – null om id:t inte är ett sådant. */
export function absenceDeviationMonth(id: string): MonthKey | null {
  if (!id.startsWith(ABSENCE_DEVIATION_PREFIX)) return null;
  const m = id.slice(-7);
  return isMonthKey(m) ? m : null;
}

/** Avtalets regel – null när nyckeln saknas (regeln är avstängd). */
export function invalidAbsenceRule(cfg: { attendance?: { invalidAbsenceDeviation?: InvalidAbsenceDeviationRule } } | null | undefined): InvalidAbsenceDeviationRule | null {
  return cfg?.attendance?.invalidAbsenceDeviation ?? null;
}

export type AbsenceCount = { registered: number; absentInvalid: number };

/**
 * Ärendets registrerade tillfällen och ogiltiga frånvaro i månaden: tillfällen vars dag ligger i månaden och som har startat
 * (startsAt < now) och har en närvarorad. Sen ankomst och automatisk närvaro räknas som registrerade (som närvarograden).
 */
export function absenceCount(
  activities: readonly Pick<Activity, "id" | "startsAt">[], attendance: readonly Pick<Attendance, "activityId" | "status">[], month: MonthKey, now: LocalDateTime,
): AbsenceCount {
  const statusOf = new Map(attendance.map((a) => [a.activityId, a.status]));
  const out: AbsenceCount = { registered: 0, absentInvalid: 0 };
  for (const a of activities) {
    if (monthKey(dayOf(a.startsAt)) !== month || a.startsAt >= now) continue;
    const st = statusOf.get(a.id);
    if (!st) continue;
    out.registered++;
    if (st === "absent_invalid") out.absentInvalid++;
  }
  return out;
}

/** Över gränsen: minst minSessions registrerade och ogiltig·100 > gräns·registrerade (heltal – exakt gränsen räcker inte). */
export const overAbsenceThreshold = (n: AbsenceCount, rule: InvalidAbsenceDeviationRule): boolean =>
  n.registered >= rule.minSessions && n.absentInvalid * 100 > rule.percentAbove * n.registered;

/**
 * Förhandskontrollen: kan en månad med så här många ogiltiga frånvarotillfällen alls komma över gränsen? Registrerade är minst
 * antalet ogiltiga och minst minSessions – med färre ogiltiga än så behöver månaden aldrig läsas i sin helhet.
 * (Botkyrka: 20 % och 5 tillfällen – minst 2 ogiltiga.)
 */
export const canPassAbsenceThreshold = (absentInvalid: number, rule: InvalidAbsenceDeviationRule): boolean =>
  absentInvalid > 0 && absentInvalid * 100 > rule.percentAbove * Math.max(rule.minSessions, absentInvalid);

/** Rubriken med avtalets gräns: "Ogiltig frånvaro över 20 %". */
export const absenceThresholdLabel = (rule: Pick<InvalidAbsenceDeviationRule, "percentAbove">): string => `Ogiltig frånvaro över ${rule.percentAbove} %`;
/** Avvikelsens text (också till kommunen – inga antal): "Ogiltig frånvaro över 20 % i november 2026." */
export const absenceDeviationText = (month: MonthKey, rule: Pick<InvalidAbsenceDeviationRule, "percentAbove">): string =>
  `${absenceThresholdLabel(rule)} i ${monthName(month)}.`;
/** Raden på Miljonbemannings deltagarkort (aldrig till kommunen): "Ogiltig frånvaro: 2 av 8 registrerade tillfällen". */
export const absenceCountText = (n: AbsenceCount): string =>
  `Ogiltig frånvaro: ${n.absentInvalid} av ${n.registered} registrerade ${n.registered === 1 ? "tillfälle" : "tillfällen"}`;

/** Den automatiska avvikelsens rad (systemsteget – åtgärd, ansvarig och uppföljning tomma tills en människa fyller i dem). */
export function newAbsenceDeviation(caseId: string, month: MonthKey, rule: InvalidAbsenceDeviationRule, now: LocalDateTime): Deviation {
  return {
    id: absenceDeviationId(caseId, month), caseId, createdAt: now, description: absenceDeviationText(month, rule), assessment: "", action: "", ownerId: null,
    followUpOn: null, needsCustomerDecision: false, followUpMeetingAt: null, status: "open", checkInId: null, kind: "absence",
  };
}

// ---------------------------------------------------------------- Typerna i beställarrapporten

export type DeviationsByKind = { absence: number; other: number };
/** Avvikelserna per typ: ogiltig frånvaro över gränsen för sig, övriga (övriga och Röd samlad status) för sig. */
export function deviationsByKind(devs: readonly Pick<Deviation, "kind">[]): DeviationsByKind {
  const out: DeviationsByKind = { absence: 0, other: 0 };
  for (const d of devs) {
    if (d.kind === "absence") out.absence++;
    else out.other++;
  }
  return out;
}
/** Typerna som räknas som övriga avvikelser i beställarrapporten. */
export const OTHER_DEVIATION_KINDS: readonly DeviationKind[] = ["other", "red_status"];

export type DeviationKindRows = { absence: { label: string; count: number } | null; other: number };
/**
 * Raderna per typ i beställarrapporten och i APT-sammanställningen: med regeln "Ogiltig frånvaro över 20 %" (gränsen ur
 * konfigurationen) för sig och Övriga avvikelser för sig. Utan regeln (nyckeln saknas) visas bara Övriga avvikelser – automatiska
 * avvikelser från när regeln fanns räknas då där, så att raderna alltid blir summan.
 */
export function deviationKindRows(k: DeviationsByKind & { absencePercentAbove: number | null }): DeviationKindRows {
  if (k.absencePercentAbove == null) return { absence: null, other: k.absence + k.other };
  return { absence: { label: absenceThresholdLabel({ percentAbove: k.absencePercentAbove }), count: k.absence }, other: k.other };
}

// ---------------------------------------------------------------- Övrig avvikelse i månadsbedömningen

/** Prefix för övrig avvikelses fasta id. */
export const OTHER_DEVIATION_PREFIX = "dev-ovrig-";
/** Övrig avvikelse i månadsbedömningen: en per ärende och månad – att spara igen ändrar samma avvikelse. */
export const otherDeviationId = (caseId: string, month: MonthKey): string => `${OTHER_DEVIATION_PREFIX}${caseId}-${month}`;
/** Månaden ur övrig avvikelses id – null om id:t inte är ett sådant. */
export function otherDeviationMonth(id: string): MonthKey | null {
  if (!id.startsWith(OTHER_DEVIATION_PREFIX)) return null;
  const m = id.slice(-7);
  return isMonthKey(m) ? m : null;
}

/** Datum i månaden: nu om månaden pågår, annars månadens sista minut (avvikelsen hör till månadens rapport). */
export const otherDeviationCreatedAt = (month: MonthKey, now: LocalDateTime): LocalDateTime => (monthKey(now) === month ? now : `${monthEnd(month)}T23:59`);

export type OtherDeviationLock = "not_begun" | "no_assessment" | "approved" | "report_delivered" | "summary_delivered";
/** Felet när övrig avvikelse är låst – en kort mening. */
export const OTHER_DEVIATION_LOCK_TEXT: Record<OtherDeviationLock, string> = {
  not_begun: "Månaden har inte börjat.",
  no_assessment: "Månaden har ingen månadsbedömning.",
  approved: "Månadsbedömningen är godkänd.",
  report_delivered: "Månadsrapporten är lämnad till kommunen.",
  summary_delivered: "Beställarrapporten för månaden är lämnad till kommunen.",
};
type ReportState = Pick<Report, "status" | "deliveredAt">;
const delivered = (r: ReportState): boolean => !!r.deliveredAt || r.status === "delivered" || r.status === "opened";

/**
 * Är övrig avvikelse för månaden låst? Samma regler på skärmen (månadsbedömningen) och i servern (coach.deviationSave):
 * månaden har inte börjat, månaden har ingen månadsbedömning, bedömningen är godkänd, månadsrapporten är lämnad eller öppnad
 * (också en version som senare rättats) eller avtalets beställarrapport för månaden är lämnad. null = öppen.
 */
export function otherDeviationLock(i: {
  month: MonthKey;
  now: LocalDateTime;
  assessment: Pick<MonthlyAssessment, "status"> | null;
  monthlyReports: readonly ReportState[];
  customerSummaries: readonly ReportState[];
}): OtherDeviationLock | null {
  if (i.month > monthKey(i.now)) return "not_begun";
  if (!i.assessment) return "no_assessment";
  if (i.assessment.status === "approved") return "approved";
  if (i.monthlyReports.some(delivered)) return "report_delivered";
  if (i.customerSummaries.some(delivered)) return "summary_delivered";
  return null;
}

// ---------------------------------------------------------------- Personnummer

/** Felet när en avvikelse ser ut att innehålla ett personnummer. */
export const DEVIATION_PNR_TEXT = "Det ser ut som ett personnummer i texten. Ta bort det – ärendenumret räcker.";
/** Samma kontroll på avvikelsens alla textfält: beskrivning, bedömning och åtgärd. */
export const deviationHasPnr = (d: { description?: string | null; assessment?: string | null; action?: string | null }): boolean =>
  looksLikePnr(d.description) || looksLikePnr(d.assessment) || looksLikePnr(d.action);
