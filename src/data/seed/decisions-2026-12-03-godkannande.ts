// Steg efter mappningen: Karims beslut 2026-12-03 (månadsbedömningen godkänns automatiskt) i testdatat. Bara påhittade uppgifter.
//
//   En automatiskt godkänd bedömning   Decembers månadsbedömning för BOT-26-0145 (huvudcoach Amira) godkändes automatiskt den 3:e
//                                      arbetsdagen i januari 2027 (torsdag 7 januari – 1 januari och 6 januari är helgdagar) kl. 01.10,
//                                      som jobbet gör det: en timme efter körningen som först såg den klara kontrollen
//                                      (AUTO_APPROVE_STABLE_MINUTES), decided_by "system" och revisionsloggens rad
//                                      assessment.auto_approved med id:n och antal. Raden assessment.auto_approve_seen från den första
//                                      körningen finns inte i testdatat (revisionsloggens antal i testerna står kvar). Versionen står kvar på 1, som i hela testdatat (0022). Rapporten godkändes och
//                                      levererades av coachen samma dag som förut. Kommunens rapport visar huvudcoachen – aldrig hur
//                                      bedömningen godkändes.
// Inga slumpanrop: övriga testdata ändras inte. Januaris utkast godkänns inte här – demoklockan (1 februari 2027) är före februaris
// 3:e arbetsdag, och jobbet gör det när klockan passerar den (src/features/coach/auto-approve.ts).
import { AUTO_APPROVE_STABLE_MINUTES, AUTO_APPROVER, autoApproveStartsAt } from "@/core/auto-approve";
import { BOTKYRKA_CONFIG } from "@/core/config";
import { approvalCounts, withAutoAreas } from "@/core/monthly-prefill";
import { addMinutes } from "@/core/time";
import type { Db } from "../schema";

/** Ärendet och månaden med en automatiskt godkänd bedömning i testdatat. */
export const AUTO_APPROVED_SEED = { caseId: "case-260145", month: "2026-12" } as const;

export function applyDecisions20261203Godkannande(db: Db): void {
  const ma = db.monthly_assessments.find((m) => m.caseId === AUTO_APPROVED_SEED.caseId && m.month === AUTO_APPROVED_SEED.month);
  const c = db.cases.find((k) => k.id === AUTO_APPROVED_SEED.caseId);
  const rule = BOTKYRKA_CONFIG.progression.autoApprove;
  if (!ma || !c || ma.status !== "approved" || ma.decidedBy === AUTO_APPROVER || !rule) return;
  const at = addMinutes(autoApproveStartsAt(ma.month, rule.workingDay), 10 + AUTO_APPROVE_STABLE_MINUTES);
  const areas = withAutoAreas(ma.areas, BOTKYRKA_CONFIG.progression.areas);
  Object.assign(ma, { areas, decidedBy: AUTO_APPROVER, decidedAt: at });
  db.audit_log.push({
    id: `log-auto-approved-${ma.id}`, occurredAt: at, actorId: AUTO_APPROVER, action: "assessment.auto_approved", entity: "monthly_assessment", entityId: ma.id,
    contractId: c.contractId,
    details: { caseId: c.id, caseIds: [c.id], month: ma.month, version: ma.version, reportId: null, workingDay: rule.workingDay, automatic: true, ...approvalCounts(areas, BOTKYRKA_CONFIG.progression.areas, ma.prefill ?? {}) },
  });
}
