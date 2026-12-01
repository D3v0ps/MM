// Steg efter mappningen: Karims beslut 2026-11-25 i testdatat (påhittade uppgifter) – avvikelse vid ogiltig frånvaro över 20 %.
// Prototypens tillstånd (createProtoState) och generatorerna ändras inte, så slumpen och ordningen ligger kvar.
//
// Testdatat följer regeln: varje månad där en deltagares andel ogiltig frånvaro gick över 20 % (minst 5 registrerade tillfällen)
// medan insatsen pågick har exakt en avvikelse (typen absence, det fasta id:t, texten utan antal), daterad när registreringen
// som tog andelen över gränsen gjordes (src/data/seed.test.ts kontrollerar det). Fyra ärenden och månader:
//
//   BOT-26-0030  november 2026  3 av 12 (25 %). Över gränsen onsdag 18 november kl. 15.44, när den andra ogiltiga frånvaron
//   (Mats)                      registrerades (2 av 8). Mats fyllde i åtgärden och stängde den 25 november. Den står i avsnitt 6 i
//                               novembers månadsrapport (lämnad till kommunen 4 december) och i slutrapporten (lämnad 29 november).
//   BOT-26-0107  december 2026  3 av 11. Över gränsen torsdag 10 december kl. 12.07 (2 av 5). Erik fyllde i åtgärden och stängde
//   (Erik)                      den 18 december. Den står i decembers månadsrapport och räknas i decembers beställarrapport.
//   BOT-26-0148  januari 2027   3 av 11. Över gränsen onsdag 20 januari kl. 12.16 (2 av 7). Amira fyllde i åtgärden och stängde
//   (Amira, Yusuf)              den 22 januari – den tredje ogiltiga frånvaron 27 januari ger flaggan Upprepad ogiltig frånvaro
//                               (scenariot där coachen registrerar en ny avvikelse ligger kvar).
//   BOT-26-0159  januari 2027   3 av 11. Över gränsen torsdag 14 januari kl. 12.19 (3 av 5). Öppen utan åtgärd: Min vecka →
//   (Mats)                      Följ upp har flaggan Avvikelse att åtgärda.
//
// Likadant för kommunen och Miljonbemanning, utan antal. Antalen visas bara på Miljonbemannings deltagarkort (Mer → Avvikelser),
// räknade vid varje visning. Ingen revisionslogg (testdatat har ingen för avvikelserna). Paritetstesten mot den gamla prototypen
// jämför testdatat utan dem (withoutAbsenceDeviationDemo nedan).
import { absenceDeviationId, absenceDeviationText, invalidAbsenceRule } from "@/core/deviations";
import type { InvalidAbsenceDeviationRule } from "@/core/config";
import type { MonthKey } from "@/core/time";
import type { Db, Deviation } from "../schema";

/** Ärendet och månaden med den första avvikelsen (BOT-26-0030, november 2026). */
export const SEED_ABSENCE_CASE = "case-260030";
export const SEED_ABSENCE_MONTH = "2026-11";
export const SEED_ABSENCE_DEVIATION = absenceDeviationId(SEED_ABSENCE_CASE, SEED_ABSENCE_MONTH);

type SeedAbsence = {
  caseId: string; month: MonthKey; createdAt: string; assessment: string; action: string; followUpOn: string | null; closedAt: string | null;
};
/** Testdatats automatiska avvikelser (påhittade): skapade när andelen gick över gränsen, åtgärdade av huvudcoachen utom den sista. */
const SEED_ABSENCES: readonly SeedAbsence[] = [
  {
    caseId: SEED_ABSENCE_CASE, month: SEED_ABSENCE_MONTH, createdAt: "2026-11-18T15:44", assessment: "Risk att insatsen avbryts om frånvaron fortsätter.",
    action: "Samtal om frånvaron och en ny veckoplan med fasta tider.", followUpOn: "2026-11-25", closedAt: "2026-11-25T14:10",
  },
  {
    caseId: "case-260107", month: "2026-12", createdAt: "2026-12-10T12:07", assessment: "Frånvaron gäller morgontillfällena.",
    action: "Samtal om frånvaron och senare starttid två dagar i veckan.", followUpOn: "2026-12-18", closedAt: "2026-12-18T14:40",
  },
  {
    caseId: "case-260148", month: "2027-01", createdAt: "2027-01-20T12:16", assessment: "",
    action: "Samtal om frånvaron och påminnelse dagen före varje tillfälle.", followUpOn: "2027-01-22", closedAt: "2027-01-22T15:05",
  },
  { caseId: "case-260159", month: "2027-01", createdAt: "2027-01-14T12:19", assessment: "", action: "", followUpOn: null, closedAt: null },
];
/** Id:na för testdatats automatiska avvikelser (paritetstesten och radantalen räknar bort dem). */
export const SEED_ABSENCE_DEVIATIONS: readonly string[] = SEED_ABSENCES.map((x) => absenceDeviationId(x.caseId, x.month));

function seedDeviation(x: SeedAbsence, rule: InvalidAbsenceDeviationRule, leadCoachId: string | null): Deviation {
  const closed = x.closedAt != null;
  return {
    id: absenceDeviationId(x.caseId, x.month), caseId: x.caseId, createdAt: x.createdAt, description: absenceDeviationText(x.month, rule), assessment: x.assessment,
    action: x.action, ownerId: closed ? leadCoachId : null, followUpOn: x.followUpOn, needsCustomerDecision: false, followUpMeetingAt: null,
    status: closed ? "closed" : "open", checkInId: null, ...(closed ? { closedAt: x.closedAt } : {}), kind: "absence",
  };
}

/** Karims beslut 2026-11-25: testdatats avvikelser vid ogiltig frånvaro – bara om avtalet har regeln och ärendet finns. */
export function applyDecisions20261125(db: Db): void {
  for (const x of SEED_ABSENCES) {
    const c = db.cases.find((k) => k.id === x.caseId);
    const contract = c ? db.contracts.find((k) => k.id === c.contractId) : undefined;
    const rule = invalidAbsenceRule(contract?.config as { attendance?: { invalidAbsenceDeviation?: InvalidAbsenceDeviationRule } } | undefined);
    const id = absenceDeviationId(x.caseId, x.month);
    if (!c || !rule || db.deviations.some((d) => d.id === id)) continue;
    db.deviations.push(seedDeviation(x, rule, c.leadCoachId));
  }
}

/** Testdatat utan avvikelserna ovan (paritetstesten mot den gamla prototypen, som inte har dem). */
export function withoutAbsenceDeviationDemo<T extends Pick<Db, "deviations">>(db: T): T {
  const ids = new Set(SEED_ABSENCE_DEVIATIONS);
  return db.deviations.some((d) => ids.has(d.id)) ? { ...db, deviations: db.deviations.filter((d) => !ids.has(d.id)) } : db;
}
