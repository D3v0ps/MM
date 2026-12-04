// Jobbet redraft_monthly (Karims beslut 2026-12-02): månadens AI-utkast på nytt för de månadsbedömningar som inte är godkända.
// Köas för hand av samordnaren (supabase/manual/2026-12-ai-utkast-pa-nytt-november.sql, docs/DRIFT.md). Logiken är isomorf och
// finns i src/features/coach/redraft-assessments.ts – här kopplas den till jobbkörningen. Ctx:en lägger de nya utkasten i kön
// (draft_monthly, en minut isär) i stället för att köra dem direkt, så att jobbet ryms i jobbkörningens tidsgräns.
// Utfallet är antal – aldrig id:n eller text.
import type { Ctx } from "@/api/server";
import { REDRAFT_JOB, RedraftPayloadError, redraftMonthlyAssessments } from "@/features/coach/redraft-assessments";
import { JobError } from "./errors";
import type { JobHandler } from "./runner";

export { REDRAFT_JOB };

/** Det jobbet behöver: systemstegens Ctx med AI och kön för röstjobben. Byggs först när jobbet körs. */
export type RedraftDeps = { redraftCtx?: () => Ctx };

export function redraftHandler<D extends RedraftDeps>(): JobHandler<D> {
  return {
    async run(job, d) {
      if (!d.redraftCtx) throw new JobError("AI-utkasten kan inte köras om här", { retryable: false });
      try {
        const r = await redraftMonthlyAssessments(d.redraftCtx(), job.payload, { jobId: job.id });
        return `queued:${r.queued.length} already:${r.already.length} skipped:${r.skipped.approved + r.skipped.noConsent}`;
      } catch (e) {
        if (e instanceof RedraftPayloadError) throw new JobError(e.message, { retryable: false });
        throw e;
      }
    },
  };
}
