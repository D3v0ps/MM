// Jobbet birth_year_backfill (Karims beslut 2026-11-25): födelseåret för personer från före beslutet. Kör runBirthYearBackfill
// (src/features/_shared/birth-year-backfill.ts) med systemstegens Ctx (service role, servernyckeln för personnummer).
//
// Köas en gång för hand med supabase/manual/2026-11-fodelsear.sql (id job-birth_year_backfill-2026-11, payload {}) efter att koden
// är driftsatt; cron tar det inom en minut. Varje körning tar högst BIRTH_YEAR_BATCH personer. Finns fler kvar läggs ett
// fortsättningsjobb med samma slag, ett id som bestäms av markören (job-birth_year_backfill-efter-<id>) och payload { after: <id> }
// – bara personens id, aldrig personnummer eller år. Två samtidiga försök att lägga samma fortsättning ger ett dubblettfel (23505)
// som ignoreras. Den manuella filen lägger också tillbaka misslyckade jobb av slaget (också fortsättningarna) i kön.
// Saknas nyckeln för personnummer, eller är den fel, misslyckas jobbet direkt utan nya försök (last_error säger det) – inget
// räknas då som överhoppat.
// Jobbets utfall är antal – aldrig id:n, personnummer eller år.
import type { Ctx } from "@/api/server";
import type { LocalDateTime } from "@/core/time";
import { BirthYearKeyError, runBirthYearBackfill, type BirthYearRun } from "@/features/_shared/birth-year-backfill";
import { JobError } from "./errors";
import type { JobHandler } from "./runner";

export const BIRTH_YEAR_JOB = "birth_year_backfill";
/** Den första körningens id (supabase/manual/2026-11-fodelsear.sql). */
export const BIRTH_YEAR_FIRST_JOB_ID = `job-${BIRTH_YEAR_JOB}-2026-11`;
/** Fortsättningens id: bestäms av markören, så att samma fortsättning aldrig läggs två gånger. */
export const birthYearContinuationId = (after: string): string => `job-${BIRTH_YEAR_JOB}-efter-${after}`;

const isDuplicate = (e: unknown): boolean => !!e && typeof e === "object" && (e as { code?: unknown }).code === "23505";

/** Det jobbet behöver: systemstegens Ctx. Byggs först när jobbet körs. */
export type BirthYearDeps = { birthYearCtx?: () => Ctx };

/** Markören i jobbets payload ("" för den första körningen). */
export function birthYearCursor(payload: unknown): string {
  const after = (payload as { after?: unknown } | null)?.after;
  return typeof after === "string" ? after : "";
}

/** Lägg fortsättningen efter markören. Returnerar false om den redan finns. */
export async function queueBirthYearContinuation(ctx: Ctx, after: string, now: LocalDateTime): Promise<boolean> {
  // ctx.system: jobbkön skrivs bara av servern.
  const jobs = ctx.system.table("jobs");
  const id = birthYearContinuationId(after);
  if (await jobs.get(id)) return false;
  try {
    await jobs.insert({ id, kind: BIRTH_YEAR_JOB, payload: { after }, status: "queued", attempts: 0, runAfter: now, lastError: null, createdAt: now, createdBy: null, finishedAt: null });
    return true;
  } catch (e) {
    if (isDuplicate(e)) return false;
    throw e;
  }
}

export function birthYearHandler<D extends BirthYearDeps>(): JobHandler<D> {
  return {
    async run(job, d) {
      if (!d.birthYearCtx) throw new JobError("Födelseåren kan inte fyllas i här", { retryable: false });
      const ctx = d.birthYearCtx();
      let res: BirthYearRun;
      try {
        res = await runBirthYearBackfill(ctx, birthYearCursor(job.payload));
      } catch (e) {
        // Nyckeln saknas eller är fel: inga nya försök – jobbet slutar som misslyckat och den manuella filen lägger tillbaka det
        // när nyckeln är rättad. Fast text, aldrig nyckelns eller numrets värde.
        if (e instanceof BirthYearKeyError) throw new JobError(e.message, { retryable: false });
        throw e;
      }
      if (res.next) await queueBirthYearContinuation(ctx, res.next, ctx.now());
      return `updated:${res.updated} skipped:${res.skipped}${res.next ? " more" : ""}`;
    },
  };
}
