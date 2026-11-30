// Övrig avvikelse i månadsbedömningen (Karims beslut 2026-11-25): "Övriga avvikelser, där kan coachen klicka i månadsrapporten …
// t.ex. att hon inte vill ta del av tjänsten." Bara för hanterare – importeras aldrig av skärmar. Reglerna (id, datum och låsningen)
// finns i src/core/deviations.ts; här läses det som låsningen bygger på, samma för månadsbedömningens sida (coach.assessmentPage),
// sparningen (coach.deviationSave med månad) och deltagarkortets Ändra (arenden.kortAvvikelser).
import type { Ctx } from "@/api/server";
import { otherDeviationLock, type OtherDeviationLock } from "@/core/deviations";
import type { MonthKey } from "@/core/time";
import type { Case } from "@/data/schema";

/**
 * Låsningen för ärendets övriga avvikelse i månaden (null = öppen). Bedömningen läses via behörigheten (coachen ser den);
 * rapporterna i ett systemsteg (ctx.system) – bara status och när de lämnades: beställarrapporten läses inte av coachen, och
 * kontrollen ska svara likadant för alla som får ändra. Ingenting av rapporterna lämnas ut – bara orsaken till låsningen.
 */
export async function otherDeviationLockFor(ctx: Ctx, c: Pick<Case, "id" | "contractId">, month: MonthKey): Promise<OtherDeviationLock | null> {
  const s = ctx.system;
  const [assessment, monthlyReports, customerSummaries] = await Promise.all([
    ctx.repo.table("monthly_assessments").first({ caseId: c.id, month }),
    s.table("reports").pick(["status", "deliveredAt"], { caseId: c.id, kind: "monthly", month }),
    s.table("reports").pick(["status", "deliveredAt"], { contractId: c.contractId, kind: "customer_summary", month }),
  ]);
  return otherDeviationLock({ month, now: ctx.now(), assessment, monthlyReports, customerSummaries });
}
