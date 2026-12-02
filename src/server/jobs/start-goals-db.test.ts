// Delmålen vid start (Karims beslut 2026-12-02) mot riktiga migrationer (PGlite, supabase/migrations) med den riktiga SupabaseRepo
// som service role (appRepo + postgrestClient, som produktionen via PostgREST) – samma väg som rapportjobbet (report_schedule)
// och Starta insatsen tar för systemsteget: nya rader och Tränar som blir Uppnått med källan auto (triggern 0043 tar emot dem från
// servern), loggraden om uppskjuten start (details.startDate läst tillbaka ur jsonb), flytten till ett nytt startdatum (updateIf
// villkorad på läget, källan och dagen) och jobbets genomgång. Testdatat (seed.sql): BOT-27-0041 startade 1 februari 2027.
// Bara påhittade uppgifter.
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_ACTOR } from "@/api/roles";
import type { Ctx } from "@/api/server";
import type { LocalDateTime } from "@/core/time";
import type { AppRepo } from "@/data/schema";
import { TEST_PNR_CRYPTO } from "@/data/seed/pnr";
import { appRepo } from "@/data/supabase";
import { asUser, createMigratedDatabase, loadSeed, postgrestClient, type Tx } from "@/data/supabase/pglite";
import { ensureStartGoals, START_GOALS_DEFERRED, START_GOALS_DONE, syncStartGoals } from "@/features/_shared/progress-goals";

const CASE = "case-270041";
const GOALS = ["pg-c-bot-10", "pg-c-bot-20", "pg-c-bot-21"];

let db: PGlite;
beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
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
      throw new Error("inga utskick här");
    },
  };
}
type Row = { goal_id: string; status: string; source: string; achieved_on: string | null; set_by: string };
const goalRows = async (tx: Tx): Promise<Row[]> =>
  (await tx.query<Row>("select goal_id, status, source, achieved_on::text as achieved_on, set_by from public.case_progress_goals where case_id = $1 and goal_id = any ($2::text[]) order by goal_id", [CASE, GOALS])).rows;
const logCount = async (tx: Tx, action: string): Promise<number> =>
  (await tx.query<{ n: number }>("select count(*)::int as n from public.audit_log where action = $1 and (entity_id = $2 or details->>'caseId' = $2)", [action, CASE])).rows[0].n;

describe("delmålen vid start mot databasen (SupabaseRepo som service role)", () => {
  it("start i dag: Tränar blir Uppnått och nya rader – källan auto, startdatumet, systemet; en andra körning ändrar ingenting", async () => {
    const got = await asService(async (tx) => {
      const repo = appRepo(postgrestClient(tx));
      // Personligt brev tränas redan (av coachen, i eget namn).
      await tx.query("insert into public.case_progress_goals (id, case_id, contract_id, goal_id, status, source, achieved_on, set_by, set_at) values ($1, $2, 'c-bot', 'pg-c-bot-21', 'training', 'manual', null, 'u-sofia', '2027-02-01T09:00')", [`cpg-${CASE}-pg-c-bot-21`, CASE]);
      const first = await syncStartGoals(ctxFor(repo, "2027-02-01T09:30"), CASE, { start: true });
      const rows = await goalRows(tx);
      const again = await syncStartGoals(ctxFor(repo, "2027-02-01T09:40"), CASE, { start: true });
      return { first, rows, again, achieved: await logCount(tx, "case_progress_goal.achieved"), done: await logCount(tx, START_GOALS_DONE), rowsAfter: await goalRows(tx) };
    });
    expect(got.first).toMatchObject({ state: "done", achieved: ["pg-c-bot-21", "pg-c-bot-10", "pg-c-bot-20"], kept: [], skipped: [] });
    expect(got.rows).toEqual(GOALS.map((g) => ({ goal_id: g, status: "achieved", source: "auto", achieved_on: "2027-02-01", set_by: "system" })));
    expect(got.again).toMatchObject({ state: "off", achieved: [], moved: [] });
    expect([got.achieved, got.done]).toEqual([3, 1]);
    expect(got.rowsAfter).toEqual(got.rows);
  });

  it("ändrat startdatum efter i dag: väntar (en loggrad per datum) – jobbet flyttar raderna när dagen kommer, en gång", async () => {
    const got = await asService(async (tx) => {
      const repo = appRepo(postgrestClient(tx));
      await syncStartGoals(ctxFor(repo, "2027-02-01T09:30"), CASE, { start: true });
      // Som mm.apply_case_start_change: ärendet får det nya startdatumet (servern – spärren gäller bara inloggade).
      await tx.query("update public.cases set start_date = '2027-02-03' where id = $1", [CASE]);
      const waiting = await syncStartGoals(ctxFor(repo, "2027-02-01T10:00"), CASE);
      const waitingAgain = await syncStartGoals(ctxFor(repo, "2027-02-01T10:10"), CASE);
      const before = await goalRows(tx);
      const early = await ensureStartGoals(ctxFor(repo, "2027-02-02T23:50"));
      const swept = await ensureStartGoals(ctxFor(repo, "2027-02-03T00:05"));
      const after = await goalRows(tx);
      const sweptAgain = await ensureStartGoals(ctxFor(repo, "2027-02-03T00:15"));
      return {
        waiting, waitingAgain, before, early, swept, after, sweptAgain, deferred: await logCount(tx, START_GOALS_DEFERRED), moved: await logCount(tx, "case_progress_goal.moved"),
        achieved: await logCount(tx, "case_progress_goal.achieved"),
      };
    });
    expect([got.waiting.state, got.waitingAgain.state]).toEqual(["deferred", "deferred"]);
    expect(got.deferred).toBe(1);
    expect(got.before.map((r) => r.achieved_on)).toEqual(["2027-02-01", "2027-02-01", "2027-02-01"]);
    expect([got.early, got.swept, got.sweptAgain]).toEqual([0, 1, 0]);
    expect(got.after).toEqual(GOALS.map((g) => ({ goal_id: g, status: "achieved", source: "auto", achieved_on: "2027-02-03", set_by: "system" })));
    expect([got.moved, got.achieved]).toEqual([3, 3]);
  });

  it("uppskjuten start: inget i dag, jobbet sätter delmålen med startdatumet när dagen kommer", async () => {
    const got = await asService(async (tx) => {
      const repo = appRepo(postgrestClient(tx));
      await tx.query("update public.cases set start_date = '2027-02-04' where id = $1", [CASE]);
      const deferred = await syncStartGoals(ctxFor(repo, "2027-02-01T09:30"), CASE, { start: true });
      const none = await goalRows(tx);
      const swept = await ensureStartGoals(ctxFor(repo, "2027-02-04T08:00"));
      return { deferred, none, swept, rows: await goalRows(tx), done: await logCount(tx, START_GOALS_DONE) };
    });
    expect(got.deferred.state).toBe("deferred");
    expect(got.none).toEqual([]);
    expect(got.swept).toBe(1);
    expect(got.rows.map((r) => [r.goal_id, r.source, r.achieved_on])).toEqual(GOALS.map((g) => [g, "auto", "2027-02-04"]));
    expect(got.done).toBe(1);
  });
});
