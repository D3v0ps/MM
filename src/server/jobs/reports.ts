// Rapportutkasten i jobbkörningen (testmiljön och produktionen): ett jobb per tiominutersperiod som kör ensureReports
// (src/features/rapporter/ensure.ts) med ctx.system och appens klocka (testtiden i testmiljön). Jobbet läggs före varje
// jobbkörning (cron varje minut och after()) om det saknas – samma id för hela tiominutersperioden gör att funktionen körs
// högst var tionde minut. Två samtidiga körningar kan båda försöka lägga jobbet – den andra får ett dubblettfel som ignoreras.
// Funktionen är idempotent, så ett nytt försök efter ett fel skapar bara det som fattas.
// Samma jobb skapar också månadens fakturakörning när månaden är slut (ensureBillingRuns, src/features/ekonomi/ensure-runs.ts)
// – med samma klocka och samma golv. Också den är idempotent. Dessutom (Karims beslut 2026-10-22) de återkommande
// nivåaktiviteternas tillfällen 14 dagar framåt och målgruppernas inbjudningar som skyddsnät (ensureGroupActivities,
// src/features/aktiviteter/audience-sync.ts – tillfällen som redan har börjat rörs aldrig) och de förifyllda
// månadsbedömningarna för månaden att bedöma nu med AI-utkasten till dem (ensureMonthlyAssessments,
// src/features/coach/ensure-assessments.ts – AI-jobben läggs i kön och körs av samma jobbkörning eller nästa) och, från avtalets
// arbetsdag i månaden efter, det automatiska godkännandet av månadsbedömningarna (Karims beslut 2026-12-03, ensureAutoApprovals i
// src/features/coach/auto-approve.ts – bara med progression.autoApprove i avtalet; det som kontrollen stoppar blir en uppgift till
// huvudcoachen).
// Efter tillfällena stänger jobbet samordnarens uppgifter att ringa deltagaren om en inbjudan, ändrad eller inställd aktivitet
// vars tid har passerat (granskningen 2026-11-11, closeExpiredContactTasks i src/features/_shared/participant-notify.ts).
// Sedan gör jobbet klart ändringar av startdatum som inte blev klara (Karims beslut 2026-10-29, finishStartChanges i
// src/features/arenden/start-finish.ts – städningen efter en ändring som avbröts), delmålen vid start vars startdatum har kommit
// (Karims beslut 2026-12-02, ensureStartGoals i src/features/_shared/progress-goals.ts – en uppskjuten start eller en flytt till
// ett nytt startdatum), och sist förslagen till bonusanspråk (beslut 2026-11-04, ensureBonusClaims i
// src/features/bonus/ensure.ts – bara när bonus är påslagen i avtalet).
// Ordningen: rapportutkasten, tillfällena och inbjudningarna, uppgifterna som har passerat, månadsbedömningarna, det automatiska
// godkännandet, fakturakörningen, ändringarna av startdatum, delmålen vid start, bonusförslagen.
// Ett fel i ett steg stoppar inte de andra (som i minnesläget, src/data/memory-runtime.ts) – det första felet kastas efteråt, så
// att jobbet sparar felorsaken och försöker igen. Alla steg är idempotenta, så ett nytt försök skapar bara det som fattas.
//
// Var körningarna har kommit sparas i app_settings och läses utan cache när jobbet körs (reportScheduleState):
//   report_schedule_checked:<avtal>  högvattenmärket – appens klocka vid den senaste körningen där hela avtalet gicks igenom
//   golvet                           testklockans start (clock_demo_epoch) i testmiljön: testdatat är komplett dit, så inget
//                                    skapas på nyinläst testdata – inte heller medan "Läs in testdata på nytt" pågår, eftersom
//                                    mm.reset_test_data() sätter om klockan i samma transaktion som tabellerna töms (klockan
//                                    står då på testklockans start, och ingen period slutar mellan golvet och klockan).
//                                    Produktionen: inget golv.
import type { Ctx } from "@/api/server";
import type { LocalDateTime } from "@/core/time";
import type { Repo } from "@/data/repo";
import type { Job } from "@/data/schema";
import { DataError, type PgError } from "@/data/supabase/repo";
import { ensureGroupActivities } from "@/features/aktiviteter/audience-sync";
import { ensureBonusClaims } from "@/features/bonus/ensure";
import { finishStartChanges } from "@/features/arenden/start-finish";
import { ensureAutoApprovals } from "@/features/coach/auto-approve";
import { ensureMonthlyAssessments } from "@/features/coach/ensure-assessments";
import { ensureBillingRuns } from "@/features/ekonomi/ensure-runs";
import { ensureReports, type ReportScheduleState } from "@/features/rapporter/ensure";
import { closeExpiredContactTasks } from "@/features/_shared/participant-notify";
import { ensureStartGoals } from "@/features/_shared/progress-goals";
import { parseDemoEpoch, type ClockSettings } from "../clock";
import { JobError } from "./errors";
import type { JobHandler } from "./runner";

export const REPORT_SCHEDULE_JOB = "report_schedule";

/** Jobbets id för tiominutersperioden: "job-report_schedule-2027-02-01T09:1" (09.10–09.19). */
export const reportScheduleJobId = (now: LocalDateTime): string => `job-${REPORT_SCHEDULE_JOB}-${now.slice(0, 15)}`;

const isDuplicate = (e: unknown): boolean => !!e && typeof e === "object" && (e as { code?: unknown }).code === "23505";

/** Lägg periodens jobb om det inte redan finns. Returnerar true om jobbet lades nu. */
export async function ensureReportScheduleJob(repo: Repo<{ jobs: Job }>, now: LocalDateTime): Promise<boolean> {
  const jobs = repo.table("jobs");
  const id = reportScheduleJobId(now);
  if (await jobs.get(id)) return false;
  try {
    await jobs.insert({ id, kind: REPORT_SCHEDULE_JOB, payload: {}, status: "queued", attempts: 0, runAfter: now, lastError: null, createdAt: now, createdBy: null, finishedAt: null });
    return true;
  } catch (e) {
    if (isDuplicate(e)) return false;
    throw e;
  }
}

// ---------------------------------------------------------------- Högvattenmärket och golvet (app_settings)
/** Nyckeln i app_settings för avtalets högvattenmärke. */
export const reportMarkKey = (contractId: string): string => `report_schedule_checked:${contractId}`;

/** Den del av supabase-js som används för app_settings (fejkas i testet). Bara service role läser och skriver tabellen. */
export interface AppSettingsClient {
  from(table: "app_settings"): {
    upsert(values: { key: string; value: string }, options: { onConflict: string }): PromiseLike<{ error: PgError | null }>;
  };
}

/**
 * Läget för en körning: golvet från testklockan (testmiljön) och högvattenmärkena från app_settings-raderna (lästa utan cache
 * när jobbet startar). markChecked skriver märket direkt, så att ett senare fel i ett annat avtal inte gör om det här.
 */
export function reportScheduleState(db: AppSettingsClient, rows: readonly { key: string; value: unknown }[], clock: ClockSettings): ReportScheduleState {
  const marks = new Map<string, LocalDateTime>();
  for (const r of rows) {
    const contractId = r.key.startsWith("report_schedule_checked:") ? r.key.slice("report_schedule_checked:".length) : null;
    const at = contractId ? parseDemoEpoch(r.value == null ? null : String(r.value)) : null;
    if (contractId && at) marks.set(contractId, at);
  }
  return {
    floor: clock.mode === "test" ? clock.demoEpoch : null,
    checkedThrough: async (contractId) => marks.get(contractId) ?? null,
    markChecked: async (contractId, at) => {
      const { error } = await db.from("app_settings").upsert({ key: reportMarkKey(contractId), value: at }, { onConflict: "key" });
      if (error) throw new DataError("app_settings", String(error.code ?? ""));
      marks.set(contractId, at);
    },
  };
}

// ---------------------------------------------------------------- Jobbet
/** Det jobbet behöver: en Ctx för systemsteg (service role, appens klocka) och läget. Byggs först när jobbet körs. */
export type ReportDeps = { reportSchedule?: () => Promise<{ ctx: Ctx; state: ReportScheduleState }> };

/**
 * Jobbet: kör ensureReports, ensureGroupActivities (nivåaktiviteternas tillfällen och målgruppernas inbjudningar),
 * closeExpiredContactTasks (uppgifterna att ringa om en aktivitet vars tid har passerat),
 * ensureMonthlyAssessments (förifyllda månadsbedömningar), ensureAutoApprovals (det automatiska godkännandet av månadsbedömningarna),
 * ensureBillingRuns (månadens fakturakörning), finishStartChanges
 * (ändringar av startdatum som inte blev klara), ensureStartGoals (delmålen vid start vars startdatum har kommit) och
 * ensureBonusClaims (förslagen till bonusanspråk) – i den ordningen,
 * alla steg också när ett tidigare steg kastar (det första felet kastas sist). Utfallet är "created" (något skapades eller
 * ändrades) eller "none" – inga id:n eller namn.
 */
export function reportScheduleHandler<D extends ReportDeps>(): JobHandler<D> {
  return {
    async run(_job, d) {
      if (!d.reportSchedule) throw new JobError("Rapportutkasten kan inte skapas här", { retryable: false });
      const { ctx, state } = await d.reportSchedule();
      let changed = false;
      const errors: unknown[] = [];
      const step = async (fn: () => Promise<boolean>): Promise<void> => {
        try {
          if (await fn()) changed = true;
        } catch (e) {
          errors.push(e);
        }
      };
      await step(async () => (await ensureReports(ctx, state)).created.length > 0);
      await step(async () => {
        const groups = await ensureGroupActivities(ctx);
        return groups.created > 0 || groups.changed > 0;
      });
      await step(async () => (await closeExpiredContactTasks(ctx)) > 0);
      await step(async () => {
        const assessments = await ensureMonthlyAssessments(ctx, { floor: state.floor });
        return assessments.created.length > 0 || assessments.aiQueued.length > 0;
      });
      // Efter förifyllnaden: godkänn det som klarar kontrollen från avtalets arbetsdag (Karims beslut 2026-12-03).
      await step(async () => (await ensureAutoApprovals(ctx, { floor: state.floor })).approved.length > 0);
      await step(async () => (await ensureBillingRuns(ctx, { floor: state.floor })).created.length > 0);
      await step(async () => (await finishStartChanges(ctx, { floor: state.floor })) > 0);
      await step(async () => (await ensureStartGoals(ctx)) > 0);
      await step(async () => {
        // Förslagen och – med bonus.autoSubmit (Karims beslut 2026-12-03) – de som skickas till kommunen.
        const bonus = await ensureBonusClaims(ctx, { floor: state.floor });
        return bonus.created.length > 0 || bonus.submitted.length > 0;
      });
      if (errors.length > 0) throw errors[0];
      return changed ? "created" : "none";
    },
  };
}
