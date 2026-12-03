// AI-utkasten på nytt (Karims beslut 2026-12-02) mot riktiga migrationer och testdatat (PGlite, supabase/seed.sql) – som service role,
// precis som jobbkörningen i drift: den manuella filen supabase/manual/2026-12-ai-utkast-pa-nytt-november.sql lägger jobbet i kön en
// gång; den riktiga hanteraren (JOB_HANDLERS.redraft_monthly) lägger de nya utkasten i kön; ett utkast (JOB_HANDLERS.draft_monthly)
// skrivs in i månadsbedömningen via appRepo(postgrestClient(tx)) – samma SupabaseRepo som produktionen (jsonb, updateIf). Den
// simulerade AI:n. Bara påhittade uppgifter.
// Kör: npx vitest run src/server/jobs/redraft-db.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import type { Ctx } from "@/api/server";
import { appRepo } from "@/data/supabase";
import { asUser, createMigratedDatabase, loadSeed, postgrestClient, type Tx } from "@/data/supabase/pglite";
import { TEST_PNR_CRYPTO } from "@/data/seed/pnr";
import type { AreaAssessment, MonthlyPrefill } from "@/data/schema";
import { createSimulatedAi } from "@/features/_shared/ai-sim";
import { MESSAGING_OFF } from "@/features/_shared/messaging-port";
import { redraftIds, REDRAFT_JOB, RedraftPayloadSchema } from "@/features/coach/redraft-assessments";
import type { JobRow } from "../notify/types";
import { JOB_HANDLERS, type JobDeps } from "./registry";
import { jobCtx } from "./system-ctx";

const FILE = `${process.cwd()}/supabase/manual/2026-12-ai-utkast-pa-nytt-november.sql`;
const NOW = "2027-02-01T09:12";
const MEHMET = "case-260130";
let db: PGlite;

const asService = <T,>(fn: (tx: Tx) => Promise<T>) => asUser(db, null, fn, { role: "service_role" });
const ctxOf = (tx: Tx, queue: boolean): Ctx =>
  jobCtx({ system: appRepo(postgrestClient(tx)), enqueue: async () => undefined, crypto: TEST_PNR_CRYPTO, messaging: MESSAGING_OFF }, {
    now: NOW, ai: createSimulatedAi(), ...(queue ? { scheduleJobs: () => undefined } : {}),
  });
const job = (id: string, kind: string, payload: unknown): JobRow =>
  ({ id, kind, payload, status: "running", attempts: 1, runAfter: NOW, lastError: null, createdAt: NOW, createdBy: null, finishedAt: null }) as unknown as JobRow;

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
}, 120_000);

describe("den manuella filen", () => {
  it("lägger jobbet redraft_monthly för november en gång, med en payload som jobbet godtar, och loggar bara id:t", async () => {
    const sql = readFileSync(FILE, "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const r = await db.query<{ id: string; kind: string; payload: unknown; status: string }>("select id, kind, payload, status from public.jobs where kind = $1", [REDRAFT_JOB]);
    expect(r.rows).toEqual([{ id: "job-redraft_monthly-2026-11-r1", kind: REDRAFT_JOB, payload: { month: "2026-11", run: "r1" }, status: "queued" }]);
    expect(RedraftPayloadSchema.safeParse(r.rows[0].payload).success).toBe(true);
    const logs = await db.query<{ details: Record<string, unknown> }>("select details from public.audit_log where action = 'job.run_manual' and entity_id = 'job-redraft_monthly-2026-11-r1'");
    expect(logs.rows).toHaveLength(1);
    expect(logs.rows[0].details).toMatchObject({ queued: ["job-redraft_monthly-2026-11-r1"], count: 1, decision: "2026-12-02" });
    // Ett misslyckat jobb läggs tillbaka i kön.
    await db.query("update public.jobs set status = 'failed', attempts = 5, last_error = 'x' where id = 'job-redraft_monthly-2026-11-r1'");
    await db.exec(sql);
    expect((await db.query<{ status: string; attempts: number }>("select status, attempts from public.jobs where id = 'job-redraft_monthly-2026-11-r1'")).rows[0]).toEqual({ status: "queued", attempts: 0 });
  });
});

describe("jobbet mot databasen", () => {
  it("lägger de nya utkasten i kön; ett utkast skrivs in i bedömningen med källorna och märkningen (jsonb) – coachens text rörs inte", async () => {
    await asService(async (tx) => {
      // Ett område med coachens egen text (ska stå kvar) – resten är automatiska.
      const ma = (await tx.query<{ id: string; areas: Record<string, AreaAssessment> }>("select id, areas from public.monthly_assessments where case_id = $1 and month = '2027-01'", [MEHMET])).rows[0];
      const keys = Object.keys(ma.areas);
      const coachKey = keys[0];
      const areas = Object.fromEntries(keys.map((k) => [k, { ...ma.areas[k], level: 0, levelSource: "auto", observation: k === coachKey ? "Coachens egen text." : "Ingen förändring noterad denna månad.", aiObservationDraft: null }]));
      await tx.query("update public.monthly_assessments set areas = $2::jsonb, prefill = '{}'::jsonb where id = $1", [ma.id, JSON.stringify(areas)]);

      const out = await JOB_HANDLERS[REDRAFT_JOB].run(job("job-redraft-test", REDRAFT_JOB, { month: "2027-01", run: "t1", caseIds: [MEHMET] }), { redraftCtx: () => ctxOf(tx, true) } as unknown as JobDeps);
      expect(out).toBe("queued:1 already:0 skipped:0");
      const ids = redraftIds(MEHMET, "2027-01", "t1");
      const queued = (await tx.query<{ id: string; kind: string; status: string; payload: unknown }>("select id, kind, status, payload from public.jobs where id = $1", [ids.jobId])).rows[0];
      expect(queued).toMatchObject({ kind: "draft_monthly", status: "queued", payload: { aiRunId: ids.aiRunId, caseId: MEHMET, month: "2027-01" } });
      // Jobbet körs om (nytt försök efter ett avbrott): samma etikett lägger inget nytt utkast – dubbletten känns igen (23505).
      const again = await JOB_HANDLERS[REDRAFT_JOB].run(job("job-redraft-test", REDRAFT_JOB, { month: "2027-01", run: "t1", caseIds: [MEHMET] }), { redraftCtx: () => ctxOf(tx, true) } as unknown as JobDeps);
      expect(again).toBe("queued:0 already:1 skipped:0");
      expect((await tx.query<{ n: number }>("select count(*)::int as n from public.jobs where id = $1", [ids.jobId])).rows[0].n).toBe(1);

      // Cron tar utkastet.
      expect(await JOB_HANDLERS.draft_monthly.run(job(ids.jobId, "draft_monthly", queued.payload), { voice: () => ctxOf(tx, false) } as unknown as JobDeps)).toBe("succeeded");
      const after = (await tx.query<{ areas: Record<string, AreaAssessment>; prefill: MonthlyPrefill; version: number }>("select areas, prefill, version from public.monthly_assessments where id = $1", [ma.id])).rows[0];
      expect(after.areas[coachKey].observation).toBe("Coachens egen text.");
      const filled = keys.filter((k) => after.prefill.areas?.[k]?.observation === "ai");
      expect(filled.length).toBeGreaterThan(0);
      for (const k of filled) {
        expect(after.areas[k].observation).toBe(after.areas[k].aiObservationDraft?.text);
        expect(after.areas[k].observationSources?.length).toBeGreaterThan(0);
      }
      const applied = (await tx.query<{ actor_id: string; details: Record<string, unknown> }>("select actor_id, details from public.audit_log where action = 'assessment.ai_applied' and entity_id = $1", [ma.id])).rows;
      expect(applied).toHaveLength(1);
      expect(applied[0]).toMatchObject({ actor_id: "system", details: { caseId: MEHMET, month: "2027-01", aiRunId: ids.aiRunId, automatic: true } });
      // jsonb ordnar nycklarna – jämför som mängd.
      expect([...(applied[0].details.observations as string[])].sort()).toEqual([...filled].sort());
      expect((await tx.query<{ status: string }>("select status from public.ai_runs where id = $1", [ids.aiRunId])).rows[0].status).toBe("succeeded");
    });
  });
});
