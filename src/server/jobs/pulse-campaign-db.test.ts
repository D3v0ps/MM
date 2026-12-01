// Puls & kvalitetsmätningens utskick mot riktiga migrationer (PGlite, supabase/migrations) med den riktiga SupabaseRepo som service
// role (appRepo + postgrestClient, som produktionen via PostgREST): jobbet läggs (count med in), länkarna och mejlen skrivs (insert,
// 23505 som UniqueError), spärrlistans mejl läggs i kön igen (updateIf på status och status_reason) och ett mejl utan jobb får ett nytt
// (pickJson på jobs.payload). Testdatat (seed.sql) med ett utskick i mars 2027 i avtalet. Bara påhittade uppgifter.
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_ACTOR } from "@/api/roles";
import type { Ctx } from "@/api/server";
import type { LocalDateTime } from "@/core/time";
import type { AppRepo } from "@/data/schema";
import { TEST_PNR_CRYPTO } from "@/data/seed/pnr";
import { appRepo } from "@/data/supabase";
import { asUser, createMigratedDatabase, loadSeed, postgrestClient, type Tx } from "@/data/supabase/pglite";
import { EMAIL_NOT_ALLOWED_REASON } from "@/features/_shared/messaging-port";
import { runPulseCampaigns } from "@/features/puls/campaign";
import { campaignMailer } from "../notify/queue";
import type { NotifyRepo } from "../notify/types";
import { ensurePulseCampaignJob, PULSE_CAMPAIGN_JOB } from "./pulse-campaign";

const APP = "https://app.example";
const MARCH = { key: "2027-03", sendOn: "2027-03-01", sendAt: "09:00", remindOn: "2027-03-08", validThrough: "2027-03-14" };

let db: PGlite;
beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  await db.query("update public.contracts set config = jsonb_set(config, '{pulse,campaigns}', (config->'pulse'->'campaigns') || $1::jsonb) where id = 'c-bot'", [JSON.stringify([MARCH])]);
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const asService = <T,>(fn: (tx: Tx) => Promise<T>) => asUser(db, null, fn, { role: "service_role" });
function ctxFor(repo: AppRepo, now: LocalDateTime): Ctx {
  let seq = 0;
  return {
    actor: SYSTEM_ACTOR, now: () => now, repo, system: repo, newId: (p) => `${p}-db${++seq}`, crypto: TEST_PNR_CRYPTO,
    audit: async (e) => {
      await repo.table("audit_log").insert({ id: `log-db-${now}-${++seq}`, occurredAt: now, actorId: "system", action: e.action, entity: e.entity, entityId: e.entityId, contractId: e.contractId ?? null, details: e.details ?? {} });
    },
    notify: async () => {
      throw new Error("Utskicket går bara via utskickskön");
    },
  };
}
const run = (tx: Tx, now: LocalDateTime) => {
  const repo = appRepo(postgrestClient(tx));
  return runPulseCampaigns(ctxFor(repo, now), { mailer: campaignMailer(repo as unknown as NotifyRepo, now, APP), floor: null });
};
const count = async (tx: Tx, sql: string, params: unknown[] = []) => (await tx.query<{ n: number }>(sql, params)).rows[0].n;

describe("utskicket mot databasen (SupabaseRepo som service role)", () => {
  it("jobbet läggs, länkarna och mejlen skrivs, en ny körning lägger inget nytt", async () => {
    const got = await asService(async (tx) => {
      const repo = appRepo(postgrestClient(tx));
      const before = await ensurePulseCampaignJob(repo, "2027-03-01T08:59", null);
      const added = await ensurePulseCampaignJob(repo, "2027-03-01T09:00", null);
      const again = await ensurePulseCampaignJob(repo, "2027-03-01T09:00", null);
      const first = await run(tx, "2027-03-01T09:00");
      const second = await run(tx, "2027-03-01T09:10");
      return {
        before, added, again, first, second,
        jobs: await count(tx, "select count(*)::int as n from public.jobs where kind = $1", [PULSE_CAMPAIGN_JOB]),
        invites: await count(tx, "select count(*)::int as n from public.pulse_invites where occasion = 'campaign:2027-03'"),
        none: await count(tx, "select count(*)::int as n from public.pulse_invites where occasion = 'campaign:2027-03' and channel = 'none' and token_hash is null"),
        mails2: await count(tx, "select count(*)::int as n from public.outbound_messages where id like 'out-pi-2027-03-%' and status = 'queued' and body like '%/puls/•••••%'"),
        sendJobs: await count(tx, "select count(*)::int as n from public.jobs where kind = 'send_message' and payload->>'messageId' like 'out-pi-2027-03-%'"),
      };
    });
    expect([got.before, got.added, got.again]).toEqual([false, true, false]);
    expect(got.jobs).toBe(1);
    expect(got.first.invites).toBeGreaterThan(10);
    expect(got.first.mails).toBe(got.first.invites - got.none);
    expect(got.invites).toBe(got.first.invites);
    expect(got.mails2).toBe(got.first.mails);
    expect(got.sendJobs).toBe(got.first.mails);
    expect(got.second).toMatchObject({ invites: 0, mails: 0, requeued: 0 });
  });

  it("spärrlistans mejl läggs i kön igen och ett mejl utan jobb får ett nytt", async () => {
    const got = await asService(async (tx) => {
      await run(tx, "2027-03-01T09:00");
      const ids = (await tx.query<{ id: string }>("select id from public.outbound_messages where id like 'out-pi-2027-03-%' order by id limit 3")).rows.map((r) => r.id);
      // Två stoppade av spärrlistan, ett vars jobb försvann.
      await tx.query("update public.outbound_messages set status = 'suppressed', status_reason = $2 where id = any($1)", [ids.slice(0, 2), EMAIL_NOT_ALLOWED_REASON]);
      await tx.query("delete from public.jobs where kind = 'send_message' and payload->>'messageId' = $1", [ids[2]]);
      const r = await run(tx, "2027-03-01T09:10");
      return {
        r,
        statuses: (await tx.query<{ id: string; status: string; status_reason: string | null }>("select id, status, status_reason from public.outbound_messages where id = any($1) order by id", [ids])).rows,
        jobs: await count(tx, "select count(*)::int as n from public.jobs where kind = 'send_message' and payload->>'messageId' = any($1) and status = 'queued' and payload ? 'body'", [ids]),
      };
    });
    expect(got.r).toMatchObject({ requeued: 2, mails: 3 });
    expect(got.statuses.map((s) => [s.status, s.status_reason])).toEqual([["queued", null], ["queued", null], ["queued", null]]);
    // Varje mejl har ett köat jobb med hela texten: de stoppade ett nytt (och det gamla från 09.00), det försvunna ett nytt.
    expect(got.jobs).toBeGreaterThanOrEqual(3);
  });
});
