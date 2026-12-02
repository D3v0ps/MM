// Den manuella filen supabase/manual/2026-12-delmal-vid-start-botkyrka.sql (Karims beslut 2026-12-02, delmålen vid start) på en
// databas från före filen: alla migrationer och testdatat, utan progression.goalsAchievedAtStart och med delmålet pg-c-bot-26
// ("Genomförd individuell plan", individuell_plan) – som produktionen. Startdatumen räknas från databasens dag (Stockholmstid), så att
// testet är detsamma vilken dag det körs. Bevisar att filen sätter avtalets delmål vid start, fyller i de startade ärendena som
// regeln gör det (ett delmål utan läge får en rad, Tränar blir Uppnått, Uppnått – av en människa – rörs aldrig, ett ångrat delmål
// fylls aldrig i, ett ärende där steget redan är gjort rörs inte), skriver start_done per ifyllt ärende och start_deferred för
// ärenden vars startdatum inte har kommit, att revisionsloggen bara får id:n och datum, att en andra körning inte ändrar något, att
// koden (ensureStartGoals och syncStartGoals mot databasen) förstår raderna: de uppskjutna får delmålen på startdatumet och ett
// ångrat delmål kommer aldrig tillbaka när startdatumet ändras, och att filen vägrar (ingenting ändras) utan 0050, utan exakt ett
// avtal, utan delmålen, med inaktiverade delmål, med andra punkter och med en annan lista i avtalet. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-delmal-vid-start.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SYSTEM_ACTOR } from "@/api/roles";
import type { Ctx } from "@/api/server";
import { caseGoalId, DEFAULT_PROGRESS_GOALS } from "@/core/progress-goals";
import { addDays, type LocalDate, type LocalDateTime } from "@/core/time";
import type { AppRepo } from "@/data/schema";
import { TEST_PNR_CRYPTO } from "@/data/seed/pnr";
import { appRepo } from "@/data/supabase";
import { ensureStartGoals, syncStartGoals } from "@/features/_shared/progress-goals";
import { asUser, createMigratedDatabase, databaseFromSnapshot, loadSeed, migrationFiles, postgrestClient, snapshotDatabase, SUPABASE_STUB_SQL, type DatabaseSnapshot, type Tx } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-delmal-vid-start-botkyrka.sql`;
const sql = () => readFileSync(FILE, "utf8");
const AT_START = ["pg-c-bot-20", "pg-c-bot-21", "pg-c-bot-26"];
const LIST = ["pg-c-bot-26", "pg-c-bot-20", "pg-c-bot-21"];
const LABEL_26 = "Genomförd individuell plan";
const PREFIX = "log-delmal-vid-start-2026-12-02-";

// Ärendena i testdatat (avtalet c-bot) som får egna lägen före filen.
const CLEAN = "case-260117"; // inga lägen för de tre delmålen
const MIXED = "case-260119"; // Tränar på CV (automatiskt), personligt brev Uppnått av coachen
const UNDONE = "case-260120"; // individuell plan ångrad av coachen (ingen rad)
const DONE = "case-260121"; // steget redan gjort av koden (start_done) – rörs inte
const PAUSED = "case-260129"; // pausad insats – fylls i som en pågående
const FUTURE = "case-260126"; // startdatum om sju dagar – start_deferred
const FUTURE_MARKED = "case-260128"; // startdatum om sju dagar, koden har redan skjutit upp steget
const MANUAL_ON_21 = (today: LocalDate) => addDays(today, -15);

type GoalRow = { id: string; case_id: string; goal_id: string; status: string; source: string; achieved_on: string | null; evidence_kind: string | null; evidence_id: string | null; set_by: string };
type LogRow = { id: string; actor_id: string; action: string; entity: string; entity_id: string; contract_id: string; details: Record<string, unknown> };
type Snapshot = { config: unknown; rows: GoalRow[]; logs: LogRow[]; auditCount: number };
const snapshot = async (d: PGlite): Promise<Snapshot> => ({
  config: (await d.query<{ v: unknown }>("select config as v from public.contracts where id = 'c-bot'")).rows[0].v,
  rows: (await d.query<GoalRow>(
    "select id, case_id, goal_id, status, source, achieved_on::text as achieved_on, evidence_kind, evidence_id, set_by from public.case_progress_goals order by case_id, goal_id",
  )).rows,
  logs: (await d.query<LogRow>("select id, actor_id, action, entity, entity_id, contract_id, details from public.audit_log where id like $1 order by id", [`${PREFIX}%`])).rows,
  auditCount: (await d.query<{ n: number }>("select count(*)::int as n from public.audit_log")).rows[0].n,
});
const keyOf = (r: Pick<GoalRow, "case_id" | "goal_id">) => `${r.case_id}|${r.goal_id}`;

let today: LocalDate;
let before: DatabaseSnapshot;
let db: PGlite;
let was: Snapshot;
let first: Snapshot;
let started: { id: string; start_date: string; status: string }[];

beforeAll(async () => {
  const base = await createMigratedDatabase();
  await loadSeed(base);
  today = (await base.query<{ d: string }>("select to_char((now() at time zone 'Europe/Stockholm')::date, 'YYYY-MM-DD') as d")).rows[0].d as LocalDate;
  const ago = addDays(today, -20);
  const ahead = addDays(today, 7);
  // Som produktionen före filen: nyckeln saknas och delmålet pg-c-bot-26 finns. Startdatumen räknas från i dag (spärrarna på
  // ärendet stängs av bara för att sätta upp testet).
  await base.exec(`
    update public.contracts set config = config #- '{progression,goalsAchievedAtStart}' where id = 'c-bot';
    insert into public.progress_goals (id, contract_id, area_key, label, sort_order, active, step_items, created_by, created_at)
      values ('pg-c-bot-26', 'c-bot', 'sjalvstandighet', '${LABEL_26}', 60, true, '{individuell_plan}', 'system', '2026-11-11T18:00')
      on conflict (id) do nothing;
    set session_replication_role = replica;
    update public.cases set start_date = '${ago}' where contract_id = 'c-bot' and status = 'active';
    update public.cases set status = 'paused' where id = '${PAUSED}';
    update public.cases set start_date = '${ahead}' where id in ('${FUTURE}', '${FUTURE_MARKED}');
    reset session_replication_role;
    delete from public.case_progress_goals where case_id in ('${CLEAN}', '${MIXED}', '${UNDONE}', '${DONE}', '${PAUSED}', '${FUTURE}', '${FUTURE_MARKED}');
    insert into public.case_progress_goals (id, case_id, contract_id, goal_id, status, source, achieved_on, evidence_kind, evidence_id, set_by, set_at) values
      ('cpg-${MIXED}-pg-c-bot-20', '${MIXED}', 'c-bot', 'pg-c-bot-20', 'training', 'auto', null, null, null, 'system', now()),
      ('cpg-${MIXED}-pg-c-bot-21', '${MIXED}', 'c-bot', 'pg-c-bot-21', 'achieved', 'manual', '${MANUAL_ON_21(today)}', null, null, 'u-amira', now());
    insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details) values
      ('log-t-undone', now(), 'u-amira', 'case_progress_goal.undone', 'case_progress_goal', 'cpg-${UNDONE}-pg-c-bot-26', 'c-bot',
       '{"caseId": "${UNDONE}", "goalId": "pg-c-bot-26", "from": "achieved", "to": "none", "achievedOn": "${ago}", "wasAuto": false}'),
      ('log-t-done', now(), 'u-amira', 'case_progress_goal.start_done', 'case', '${DONE}', 'c-bot',
       '{"caseId": "${DONE}", "startDate": "${ago}", "goalIds": [], "automatic": true}'),
      ('log-t-deferred', now(), 'u-amira', 'case_progress_goal.start_deferred', 'case', '${FUTURE_MARKED}', 'c-bot',
       '{"caseId": "${FUTURE_MARKED}", "startDate": "${ahead}"}');
  `);
  before = await snapshotDatabase(base);
  await base.close();
  db = await databaseFromSnapshot(before);
  was = await snapshot(db);
  started = (await db.query<{ id: string; start_date: string; status: string }>(
    "select id, start_date::text as start_date, status from public.cases where contract_id = 'c-bot' and status in ('active', 'paused') and start_date <= $1::date order by id", [today],
  )).rows;
  await db.exec(sql());
  first = await snapshot(db);
}, 180_000);

afterAll(async () => {
  await db?.close();
});

const rowsOf = (s: Snapshot, caseId: string) => s.rows.filter((r) => r.case_id === caseId && AT_START.includes(r.goal_id));
const logsOf = (s: Snapshot, caseId: string, action: string) => s.logs.filter((l) => l.action === action && (l.entity_id === caseId || l.details.caseId === caseId));

describe("supabase/manual/2026-12-delmal-vid-start-botkyrka.sql", () => {
  it("sätter avtalets delmål vid start – en rad contract.config_updated med avsnittet, antalet och beslutets datum", () => {
    expect((first.config as { progression: Record<string, unknown> }).progression.goalsAchievedAtStart).toEqual(LIST);
    const cfg = first.logs.filter((l) => l.action === "contract.config_updated");
    expect(cfg).toHaveLength(1);
    expect(cfg[0]).toMatchObject({ entity: "contract", entity_id: "c-bot", contract_id: "c-bot", actor_id: "system" });
    expect(cfg[0].details).toEqual({ section: "progression.goalsAchievedAtStart", items: 3, decision: "2026-12-02" });
    // Bara nyckeln läggs till – resten av avtalet är som förut.
    const { progression: p, ...rest } = first.config as { progression: Record<string, unknown> };
    const { progression: bp, ...beforeRest } = was.config as { progression: Record<string, unknown> };
    expect(rest).toEqual(beforeRest);
    const { goalsAchievedAtStart: _g, ...pRest } = p;
    void _g;
    expect(pRest).toEqual(bp);
  });

  it("ett ärende utan lägen: de tre delmålen blir Uppnått som regeln gör det – källan auto, systemet, startdatumet, appens id", () => {
    const start = started.find((c) => c.id === CLEAN)!.start_date;
    expect(rowsOf(first, CLEAN)).toEqual(AT_START.map((g) => ({
      id: caseGoalId(CLEAN, g), case_id: CLEAN, goal_id: g, status: "achieved", source: "auto", achieved_on: start, evidence_kind: null, evidence_id: null, set_by: "system",
    })));
    expect(logsOf(first, CLEAN, "case_progress_goal.achieved").map((l) => [l.id, l.entity, l.entity_id, l.actor_id, l.details])).toEqual(AT_START.map((g) => [
      `${PREFIX}${caseGoalId(CLEAN, g)}`, "case_progress_goal", caseGoalId(CLEAN, g), "system",
      { caseId: CLEAN, goalId: g, achievedOn: start, source: "auto", reason: "start", from: "none", decision: "2026-12-02", backfill: true },
    ]));
    expect(logsOf(first, CLEAN, "case_progress_goal.start_done").map((l) => [l.entity, l.entity_id, l.details])).toEqual([
      ["case", CLEAN, { caseId: CLEAN, startDate: start, goalIds: AT_START, automatic: true, decision: "2026-12-02", backfill: true }],
    ]);
  });

  it("Tränar blir Uppnått, Uppnått som coachen satte rörs aldrig – start_done har det som redan var uppnått", () => {
    const start = started.find((c) => c.id === MIXED)!.start_date;
    const manual = was.rows.find((r) => r.case_id === MIXED && r.goal_id === "pg-c-bot-21");
    expect(manual).toMatchObject({ status: "achieved", source: "manual", set_by: "u-amira" });
    expect(rowsOf(first, MIXED).map((r) => [r.goal_id, r.status, r.source, r.achieved_on, r.set_by])).toEqual([
      ["pg-c-bot-20", "achieved", "auto", start, "system"], ["pg-c-bot-21", "achieved", "manual", MANUAL_ON_21(today), "u-amira"], ["pg-c-bot-26", "achieved", "auto", start, "system"],
    ]);
    expect(first.rows.find((r) => r.case_id === MIXED && r.goal_id === "pg-c-bot-21")).toEqual(manual);
    expect(logsOf(first, MIXED, "case_progress_goal.achieved").map((l) => [l.details.goalId, l.details.from])).toEqual([["pg-c-bot-20", "training"], ["pg-c-bot-26", "none"]]);
    expect(logsOf(first, MIXED, "case_progress_goal.start_done").map((l) => l.details)).toEqual([
      { caseId: MIXED, startDate: start, goalIds: ["pg-c-bot-20", "pg-c-bot-26"], keptGoalIds: ["pg-c-bot-21"], automatic: true, decision: "2026-12-02", backfill: true },
    ]);
  });

  it("ett delmål som coachen ångrat fylls aldrig i, och ett ärende där steget redan är gjort rörs inte", () => {
    expect(rowsOf(first, UNDONE).map((r) => r.goal_id)).toEqual(["pg-c-bot-20", "pg-c-bot-21"]);
    expect(logsOf(first, UNDONE, "case_progress_goal.start_done")[0].details).toMatchObject({ goalIds: ["pg-c-bot-20", "pg-c-bot-21"] });
    expect(logsOf(first, UNDONE, "case_progress_goal.start_done")[0].details).not.toHaveProperty("keptGoalIds");
    expect(rowsOf(first, DONE)).toEqual([]);
    expect(first.logs.filter((l) => l.entity_id === DONE || l.details.caseId === DONE)).toEqual([]);
  });

  it("alla startade insatser (pågående och pausade): varje delmål vid start är uppnått – det som redan var uppnått är orört – och steget markeras gjort en gång", () => {
    expect(started.some((c) => c.id === PAUSED && c.status === "paused")).toBe(true);
    const done = new Set([DONE]);
    const beforeRows = new Map(was.rows.map((r) => [keyOf(r), r]));
    const afterRows = new Map(first.rows.map((r) => [keyOf(r), r]));
    let filled = 0;
    for (const c of started.filter((x) => !done.has(x.id))) {
      for (const g of AT_START) {
        const k = `${c.id}|${g}`;
        const b = beforeRows.get(k);
        const a = afterRows.get(k);
        if (c.id === UNDONE && g === "pg-c-bot-26") {
          expect(a, k).toBeUndefined();
        } else if (b?.status === "achieved") {
          expect(a, k).toEqual(b);
        } else {
          filled++;
          expect(a, k).toMatchObject({ status: "achieved", source: "auto", achieved_on: c.start_date, set_by: "system", evidence_kind: null, evidence_id: null });
        }
      }
      expect(logsOf(first, c.id, "case_progress_goal.start_done"), c.id).toHaveLength(1);
    }
    expect(first.logs.filter((l) => l.action === "case_progress_goal.achieved")).toHaveLength(filled);
    expect(first.logs.filter((l) => l.action === "case_progress_goal.start_done")).toHaveLength(started.length - done.size);
    // Inga andra rader ändras: andra delmål, avslutade ärenden och ärenden som inte har startat.
    const touched = new Set(started.flatMap((c) => AT_START.map((g) => `${c.id}|${g}`)));
    expect(first.rows.filter((r) => !touched.has(keyOf(r)))).toEqual(was.rows.filter((r) => !touched.has(keyOf(r))));
  });

  it("startdatum efter i dag: en rad start_deferred (som koden) – inga delmål och ingen start_done; finns en markering skrivs ingen ny", () => {
    expect(rowsOf(first, FUTURE)).toEqual([]);
    expect(logsOf(first, FUTURE, "case_progress_goal.start_deferred").map((l) => [l.entity, l.entity_id, l.actor_id, l.details])).toEqual([
      ["case", FUTURE, "system", { caseId: FUTURE, startDate: addDays(today, 7) }],
    ]);
    expect(logsOf(first, FUTURE, "case_progress_goal.start_done")).toEqual([]);
    expect(first.logs.filter((l) => l.entity_id === FUTURE_MARKED || l.details.caseId === FUTURE_MARKED)).toEqual([]);
    expect(rowsOf(first, FUTURE_MARKED)).toEqual([]);
  });

  it("revisionsloggen: bara id:n, datum och beslutets datum – aldrig delmålens namn – och allt i systemets namn", () => {
    const text = JSON.stringify(first.logs);
    expect(text).not.toContain(LABEL_26);
    for (const g of DEFAULT_PROGRESS_GOALS) expect(text).not.toContain(g.label);
    expect(new Set(first.logs.map((l) => l.actor_id))).toEqual(new Set(["system"]));
    const keys = new Set(first.logs.flatMap((l) => Object.keys(l.details)));
    expect([...keys].sort()).toEqual(
      ["achievedOn", "automatic", "backfill", "caseId", "decision", "from", "goalId", "goalIds", "items", "keptGoalIds", "reason", "section", "source", "startDate"].sort(),
    );
    expect(first.auditCount - was.auditCount).toBe(first.logs.length);
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen", async () => {
    await db.exec(sql());
    expect(await snapshot(db)).toEqual(first);
  });
});

describe("koden förstår filens rader (ensureStartGoals och syncStartGoals mot databasen som service role)", () => {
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
  const goalRows = async (tx: Tx, caseId: string) =>
    (await tx.query<{ goal_id: string; source: string; achieved_on: string }>(
      "select goal_id, source, achieved_on::text as achieved_on from public.case_progress_goals where case_id = $1 and goal_id = any ($2::text[]) order by goal_id", [caseId, AT_START],
    )).rows;

  it("i dag gör jobbet ingenting med de ifyllda ärendena; på startdatumet sätter det delmålen i de uppskjutna – en gång", async () => {
    const got = await asService(async (tx) => {
      const repo = appRepo(postgrestClient(tx));
      const now = await ensureStartGoals(ctxFor(repo, `${today}T12:00` as LocalDateTime));
      const day = addDays(today, 7);
      const onDay = await ensureStartGoals(ctxFor(repo, `${day}T08:00` as LocalDateTime));
      const again = await ensureStartGoals(ctxFor(repo, `${day}T08:10` as LocalDateTime));
      return { now, onDay, again, future: await goalRows(tx, FUTURE), marked: await goalRows(tx, FUTURE_MARKED) };
    });
    expect([got.now, got.onDay, got.again]).toEqual([0, 2, 0]);
    for (const rows of [got.future, got.marked]) expect(rows).toEqual(AT_START.map((g) => ({ goal_id: g, source: "auto", achieved_on: addDays(today, 7) })));
  });

  it("ett ifyllt ärende vars startdatum flyttas till en dag efter i dag: raderna flyttas på dagen – ett delmål som coachen ångrat kommer inte tillbaka", async () => {
    const moved = addDays(today, 3);
    const got = await asService(async (tx) => {
      const repo = appRepo(postgrestClient(tx));
      // Coachen ångrar personligt brev till Inte påbörjat (raden tas bort) och startdatumet ändras (som mm.apply_case_start_change).
      await tx.query("delete from public.case_progress_goals where case_id = $1 and goal_id = 'pg-c-bot-21'", [CLEAN]);
      await tx.query("update public.cases set start_date = $2::date where id = $1", [CLEAN, moved]);
      const waiting = await syncStartGoals(ctxFor(repo, `${today}T12:00` as LocalDateTime), CLEAN);
      const swept = await ensureStartGoals(ctxFor(repo, `${moved}T08:00` as LocalDateTime));
      return { waiting, swept, rows: await goalRows(tx, CLEAN) };
    });
    expect(got.waiting.state).toBe("deferred");
    expect(got.swept).toBeGreaterThanOrEqual(1);
    expect(got.rows).toEqual([{ goal_id: "pg-c-bot-20", source: "auto", achieved_on: moved }, { goal_id: "pg-c-bot-26", source: "auto", achieved_on: moved }]);
  });
});

describe("filen vägrar – ingenting ändras och inget skrivs i revisionsloggen", () => {
  const refuses = async (setup: string, message: RegExp) => {
    const other = await databaseFromSnapshot(before);
    if (setup) await other.exec(setup);
    const prior = await snapshot(other);
    await expect(other.exec(sql()), setup).rejects.toThrow(message);
    await other.exec("rollback");
    expect(await snapshot(other), setup).toEqual(prior);
    await other.close();
  };

  it("utan delmålen eller med ett inaktiverat delmål", async () => {
    await refuses("delete from public.progress_goals where id = 'pg-c-bot-26'", /ska finnas och vara aktiva/);
    await refuses("update public.progress_goals set active = false where id = 'pg-c-bot-20'", /ska finnas och vara aktiva/);
  }, 120_000);

  it("när delmålen inte räknas mot punkterna individuell plan och förbättrade ansökningshandlingar", async () => {
    await refuses("update public.progress_goals set step_items = '{}' where id = 'pg-c-bot-26'", /räknas inte mot punkterna/);
    await refuses("update public.progress_goals set step_items = '{praktik}' where id = 'pg-c-bot-21'", /räknas inte mot punkterna/);
  }, 120_000);

  it("när avtalet redan har andra delmål vid start (fråga Karim)", async () => {
    await refuses(`update public.contracts set config = jsonb_set(config, '{progression,goalsAchievedAtStart}', '["pg-c-bot-10"]') where id = 'c-bot'`, /andra delmål vid start/);
  }, 120_000);

  it("utan migration 0050 (kommunen skulle se delmålens id:n i avtalet)", async () => {
    const fresh = new PGlite();
    await fresh.waitReady;
    await fresh.exec(SUPABASE_STUB_SQL);
    for (const f of migrationFiles().filter((x) => !x.endsWith("0050_delmal_vid_start.sql"))) await fresh.exec(readFileSync(f, "utf8"));
    await expect(fresh.exec(sql())).rejects.toThrow(/0050/);
    await fresh.exec("rollback");
    await fresh.close();
  }, 120_000);

  it("utan exakt ett avtal med avtalsnumret", async () => {
    const other = await createMigratedDatabase();
    await expect(other.exec(sql())).rejects.toThrow(/exakt ett avtal/);
    await other.exec("rollback");
    expect((await other.query("select id from public.audit_log where id like $1", [`${PREFIX}%`])).rows).toEqual([]);
    await other.close();
  }, 120_000);
});
