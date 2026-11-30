// Steg efter mappningen: Karims beslut 2026-11-25 i testdatat (påhittade uppgifter) – avvikelse vid ogiltig frånvaro över 20 %.
// Prototypens tillstånd (createProtoState) och generatorerna ändras inte, så slumpen och ordningen ligger kvar.
//
//   Ogiltig frånvaro  BOT-26-0030 (huvudcoach Mats, handläggare Ahmed, avslutad 27 november – studier) hade i november 2026 3
//   över 20 %         ogiltiga frånvarotillfällen av 12 registrerade (25 %). Andelen gick över 20 % onsdag 18 november kl. 15.44,
//                     när den andra ogiltiga frånvaron registrerades (2 av 8 – avtalets minsta antal är 5) – då skapade systemet
//                     avvikelsen (typen absence, det fasta id:t, texten utan antal). Mats fyllde i åtgärden och stängde den
//                     25 november. Den står i avsnitt 6 i novembers månadsrapport (lämnad till kommunen 4 december) och i
//                     slutrapporten (lämnad 29 november) – likadant för kommunen och Miljonbemanning, utan antal. Antalen visas bara
//                     på Miljonbemannings deltagarkort (Mer → Avvikelser), räknade vid varje visning. Paritetstesten mot den gamla
//                     prototypen jämför testdatat utan den (withoutAbsenceDeviationDemo nedan).
import { absenceDeviationId, absenceDeviationText, invalidAbsenceRule } from "@/core/deviations";
import type { InvalidAbsenceDeviationRule } from "@/core/config";
import type { Db, Deviation } from "../schema";

/** Ärendet och månaden med avvikelsen (BOT-26-0030, november 2026). */
export const SEED_ABSENCE_CASE = "case-260030";
export const SEED_ABSENCE_MONTH = "2026-11";
export const SEED_ABSENCE_DEVIATION = absenceDeviationId(SEED_ABSENCE_CASE, SEED_ABSENCE_MONTH);

/** Avvikelsen som systemet skapade och Mats åtgärdade (påhittad). */
function seedDeviation(rule: InvalidAbsenceDeviationRule, ownerId: string | null): Deviation {
  return {
    id: SEED_ABSENCE_DEVIATION, caseId: SEED_ABSENCE_CASE, createdAt: "2026-11-18T15:44", description: absenceDeviationText(SEED_ABSENCE_MONTH, rule),
    assessment: "Risk att insatsen avbryts om frånvaron fortsätter.", action: "Samtal om frånvaron och en ny veckoplan med fasta tider.", ownerId, followUpOn: "2026-11-25",
    needsCustomerDecision: false, followUpMeetingAt: null, status: "closed", checkInId: null, closedAt: "2026-11-25T14:10", kind: "absence",
  };
}

/** Karims beslut 2026-11-25: BOT-26-0030:s avvikelse för november – bara om avtalet har regeln och ärendet finns. */
export function applyDecisions20261125(db: Db): void {
  const c = db.cases.find((x) => x.id === SEED_ABSENCE_CASE);
  const contract = c ? db.contracts.find((k) => k.id === c.contractId) : undefined;
  const rule = invalidAbsenceRule(contract?.config as { attendance?: { invalidAbsenceDeviation?: InvalidAbsenceDeviationRule } } | undefined);
  if (!c || !rule || db.deviations.some((d) => d.id === SEED_ABSENCE_DEVIATION)) return;
  db.deviations.push(seedDeviation(rule, c.leadCoachId));
}

/** Testdatat utan avvikelsen ovan (paritetstesten mot den gamla prototypen, som inte har den). */
export function withoutAbsenceDeviationDemo<T extends Pick<Db, "deviations">>(db: T): T {
  return db.deviations.some((d) => d.id === SEED_ABSENCE_DEVIATION) ? { ...db, deviations: db.deviations.filter((d) => d.id !== SEED_ABSENCE_DEVIATION) } : db;
}
