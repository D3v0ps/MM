// Puls & kvalitetsmätningens utskick i jobbkörningen (Karims beslut 2026-11-25): jobbet pulse_campaign kör runPulseCampaigns
// (src/features/puls/campaign.ts) med ctx.system, appens klocka och utskickskön (src/server/notify/queue.ts, campaignMailer).
//
// Jobbet läggs före varje jobbkörning (cron varje minut och after()) bara när ett utskick får skicka nu – fönstret (vardag som inte
// är helgdag, 08.00–20.00) och utskickets dagar (från sendAt dag sendOn till och med validThrough) – och inget pulse_campaign-jobb
// redan står i kön eller körs. Id:t gäller tiominutersperioden ("job-pulse_campaign-2026-12-14T09:0"), så utskicket prövas högst var
// tionde minut. Två samtidiga körningar kan båda försöka lägga det – den andra får ett dubblettfel som ignoreras.
// Har körningen fler mejl kvar (högst PULSE_CAMPAIGN_BATCH per körning) lägger jobbet ett fortsättningsjobb direkt.
// Utan MM_APP_URL skickas ingenting: jobbet misslyckas med en tydlig orsak (länken kan inte bli en fullständig adress).
// Golvet: testmiljöns testklocka (clock_demo_epoch) – ett utskick som börjar före den skickas aldrig (testdatat har det).
// Produktionen: inget golv.
import type { Ctx } from "@/api/server";
import { appBaseUrl } from "@/core/link-tokens";
import { dayOf, type LocalDateTime } from "@/core/time";
import type { Repo } from "@/data/repo";
import type { Contract, Holiday, Job } from "@/data/schema";
import { campaignsMaySend, PULSE_CAMPAIGN_BATCH, runPulseCampaigns, type CampaignMailer } from "@/features/puls/campaign";
import { JobError } from "./errors";
import type { JobHandler } from "./runner";

export const PULSE_CAMPAIGN_JOB = "pulse_campaign";
/** Felorsaken utan MM_APP_URL (jobs.last_error). */
export const PULSE_CAMPAIGN_NO_APP_URL = "MM_APP_URL saknas – länken i Puls & kvalitetsmätningen kan inte skickas. Inget mejl har lagts i kön.";

/** Jobbets id för tiominutersperioden: "job-pulse_campaign-2026-12-14T09:0" (09.00–09.09). */
export const pulseCampaignJobId = (now: LocalDateTime): string => `job-${PULSE_CAMPAIGN_JOB}-${now.slice(0, 15)}`;

const isDuplicate = (e: unknown): boolean => !!e && typeof e === "object" && (e as { code?: unknown }).code === "23505";

/**
 * Lägg periodens jobb när ett utskick får skicka nu och inget pulse_campaign-jobb står i kön eller körs. Returnerar true om jobbet
 * lades nu. floor = testklockans start i testmiljön (null i produktionen).
 */
export async function ensurePulseCampaignJob(repo: Repo<{ jobs: Job; contracts: Contract; holidays: Holiday }>, now: LocalDateTime, floor: LocalDateTime | null): Promise<boolean> {
  const contracts = await repo.table("contracts").list({ status: "active" });
  const holidays = new Set((await repo.table("holidays").list({ date: dayOf(now) })).map((h) => h.date));
  if (!campaignsMaySend(contracts.map((c) => c.config), now, holidays, floor)) return false;
  const jobs = repo.table("jobs");
  if ((await jobs.count({ kind: PULSE_CAMPAIGN_JOB, status: { in: ["queued", "running"] } })) > 0) return false;
  const id = pulseCampaignJobId(now);
  if (await jobs.get(id)) return false;
  try {
    await jobs.insert({ id, kind: PULSE_CAMPAIGN_JOB, payload: {}, status: "queued", attempts: 0, runAfter: now, lastError: null, createdAt: now, createdBy: null, finishedAt: null });
    return true;
  } catch (e) {
    if (isDuplicate(e)) return false;
    throw e;
  }
}

/** Det jobbet behöver: en Ctx för systemsteg (service role, appens klocka), golvet, MM_APP_URL och utskickskön. */
export type PulseCampaignDeps = {
  pulseCampaign?: () => Promise<{ ctx: Ctx; floor: LocalDateTime | null; appUrl: string | null; mailer: CampaignMailer; jobs: Repo<{ jobs: Job }> }>;
};

/** Jobbet: kör utskicken och lägger ett fortsättningsjobb när fler mejl väntar. Utfallet är bara antal. */
export function pulseCampaignHandler<D extends PulseCampaignDeps>(): JobHandler<D> {
  return {
    async run(job, d) {
      if (!d.pulseCampaign) throw new JobError("Puls & kvalitetsmätningen kan inte skickas här", { retryable: false });
      const { ctx, floor, appUrl, mailer, jobs } = await d.pulseCampaign();
      if (!appBaseUrl(appUrl)) throw new JobError(PULSE_CAMPAIGN_NO_APP_URL, { retryable: false });
      const res = await runPulseCampaigns(ctx, { mailer, floor, limit: PULSE_CAMPAIGN_BATCH });
      if (res.more) {
        const part = Number((job.payload as { part?: unknown } | null)?.part ?? 0) + 1;
        const now = ctx.now();
        try {
          await jobs.table("jobs").insert({
            id: `${pulseCampaignJobId(now)}-${part}`, kind: PULSE_CAMPAIGN_JOB, payload: { part }, status: "queued", attempts: 0, runAfter: now, lastError: null,
            createdAt: now, createdBy: null, finishedAt: null,
          });
        } catch (e) {
          if (!isDuplicate(e)) throw e;
        }
      }
      return res.mails || res.invites ? `mails:${res.mails}${res.more ? ":more" : ""}` : "none";
    },
  };
}
