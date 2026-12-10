// Den manuella filen supabase/manual/2026-12-delmal-uppdelning-botkyrka.sql (Karims beslut 2026-12-09) på en databas från före
// filen: alla migrationer och testdatat utan de nya delmålen – och, som produktionen kan se ut, med delmålet pg-c-bot-26 och ett
// delmål som lagts till i appen. Bevisar att filen lägger in exakt SPLIT_PROGRESS_GOALS_2026_12_09 (samma id, områden, namn och
// punkter) sist i sitt område i listans ordning, samma rader som testdatat, att inget annat ändras (befintliga delmål, lägen,
// tillfällenas delmål, serierna och avtalskonfigurationen), att punkterna räknas med ett kryss (samma regler som appen), att
// revisionsloggen bara får antalet, och att filen vägrar (stoppar med ett fel, ingenting ändras) en andra gång, när ett id redan
// finns, vid en namnkrock i området, utan 0048, utan exakt ett avtal, när avtalets id inte är c-bot och när ett område saknas.
// Också på en katalog som produktionens 2026-12-09 (pg-c-bot-01 … 28, med 28 "Sökt en utbildning" sist i Beredskap och 27 mot
// teknisk kompetens): filen går igenom med id:na 29 … 72, och återställningen och mönstren för id:na (filen och docs/DRIFT.md)
// rör aldrig pg-c-bot-28. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-delmal-uppdelning.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, bonusModel } from "@/core/config";
import { defaultGoalId, isStepItem, SPLIT_PROGRESS_GOALS_2026_12_09, splitProgressGoals, step1ItemsMet, step2ReachedOn, stepItemStatuses } from "@/core/progress-goals";
import type { CaseProgressGoal, ProgressGoal } from "@/data/schema";
import { createMigratedDatabase, databaseFromSnapshot, loadSeed, migrationFiles, snapshotDatabase, SUPABASE_STUB_SQL, type DatabaseSnapshot } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-delmal-uppdelning-botkyrka.sql`;
const sql = () => readFileSync(FILE, "utf8");
const IDS = SPLIT_PROGRESS_GOALS_2026_12_09.map((g) => defaultGoalId("c-bot", g.n));
const idList = IDS.map((x) => `'${x}'`).join(", ");
const LOGS = "select id, action, entity, entity_id, contract_id, actor_id, details from public.audit_log where id like 'log-delmal-2026-12-09-%' order by id";
/** Återställningen i filens kommentar (Återställning), utan kommentarstecknen – så som den körs i SQL Editor. */
function restoreSql(): string {
  const lines = sql().split("\n");
  const from = lines.findIndex((l) => l.startsWith("--   with upd as ("));
  const to = lines.findIndex((l, i) => i > from && l.endsWith("from upd;"));
  if (from < 0 || to < 0) throw new Error("hittar inte återställningen i filen");
  return lines.slice(from, to + 1).map((l) => l.replace(/^--   /, "")).join("\n");
}

type GoalRow = { id: string; contract_id: string; area_key: string; label: string; sort_order: number; active: boolean; step_items: string[]; created_by: string; updated_by: string | null; updated_at: string | null };
const GOAL_COLS = "id, contract_id, area_key, label, sort_order, active, step_items, created_by, updated_by, updated_at";
const newGoals = async (d: PGlite) => (await d.query<GoalRow>(`select ${GOAL_COLS} from public.progress_goals where id in (${idList}) order by id`)).rows;
/** Allt som filen inte får röra: befintliga delmål, lägen, tillfällenas delmål, serierna, gruppaktiviteterna och avtalen. */
const untouched = async (d: PGlite) => ({
  goals: (await d.query(`select ${GOAL_COLS}, created_at from public.progress_goals where id not in (${idList}) order by id`)).rows,
  caseGoals: (await d.query("select * from public.case_progress_goals order by id")).rows,
  activityGoals: (await d.query("select * from public.activity_progress_goals order by id")).rows,
  series: (await d.query("select id, progress_goal_ids from public.group_activity_series order by id")).rows,
  groupActivities: (await d.query("select id, progress_goal_ids from public.group_activities order by id")).rows,
  contracts: (await d.query("select id, contract_number, config from public.contracts order by id")).rows,
});
type State = { goals: GoalRow[]; logs: { id: string; action: string; entity: string; entity_id: string; contract_id: string; actor_id: string; details: unknown }[] };
const state = async (d: PGlite): Promise<State> => ({ goals: await newGoals(d), logs: (await d.query<State["logs"][number]>(LOGS)).rows });
const toGoal = (r: GoalRow): ProgressGoal => ({
  id: r.id, contractId: r.contract_id, areaKey: r.area_key, label: r.label, sortOrder: r.sort_order, active: r.active, stepItems: r.step_items.filter(isStepItem), createdBy: r.created_by,
  createdAt: "", updatedBy: r.updated_by, updatedAt: r.updated_at,
});
/** Raden som filen ska skriva (utan tiden). */
const asRow = (g: ProgressGoal): GoalRow => ({
  id: g.id, contract_id: g.contractId, area_key: g.areaKey, label: g.label, sort_order: g.sortOrder, active: g.active, step_items: g.stepItems, created_by: g.createdBy, updated_by: null, updated_at: null,
});

/** Testdatat utan de nya delmålen (samma som testdatat före steget decisions-2026-12-09-delmal.ts). */
let plain: DatabaseSnapshot;
/** Som produktionen kan se ut: också pg-c-bot-26 (lagt in för hand) och ett delmål som avtalsansvarig lagt till i appen. */
let before: DatabaseSnapshot;
let seedRows: GoalRow[];
let db: PGlite;
let untouchedBefore: Awaited<ReturnType<typeof untouched>>;
let existingBefore: GoalRow[];
let first: State;

beforeAll(async () => {
  const base = await createMigratedDatabase();
  await loadSeed(base);
  seedRows = await newGoals(base);
  await base.exec(`delete from public.progress_goals where id in (${idList})`);
  plain = await snapshotDatabase(base);
  await base.exec(`
    insert into public.progress_goals (id, contract_id, area_key, label, sort_order, active, step_items, created_by, created_at)
      values ('pg-c-bot-26', 'c-bot', 'sjalvstandighet', 'Genomförd individuell plan', 30, true, '{individuell_plan}', 'system', '2026-12-02T09:00'),
             ('pg-app-1', 'c-bot', 'beredskap', 'Har ett körkort', 70, false, '{}', 'u-johan', '2026-12-04T10:00');
  `);
  before = await snapshotDatabase(base);
  await base.close();
  db = await databaseFromSnapshot(before);
  untouchedBefore = await untouched(db);
  existingBefore = (await db.query<GoalRow>(`select ${GOAL_COLS} from public.progress_goals where contract_id = 'c-bot' order by id`)).rows;
  await db.exec(sql());
  first = await state(db);
}, 180_000);

afterAll(async () => {
  await db?.close();
});

/** Kör filen och förvänta ett fel – sedan rollback, och ingenting nytt får finnas. */
async function refused(d: PGlite, message: RegExp, how: string): Promise<void> {
  const was = await untouched(d);
  await expect(d.exec(sql()), how).rejects.toThrow(message);
  await d.exec("rollback");
  expect(await state(d), how).toEqual({ goals: [], logs: [] });
  expect(await untouched(d), how).toEqual(was);
}

describe("supabase/manual/2026-12-delmal-uppdelning-botkyrka.sql", () => {
  it("lägger in de 44 delmålen – samma id, områden, namn och punkter som SPLIT_PROGRESS_GOALS_2026_12_09, sist i sitt område i listans ordning", () => {
    expect(SPLIT_PROGRESS_GOALS_2026_12_09).toHaveLength(44);
    const expected = splitProgressGoals("c-bot", existingBefore.map(toGoal), "", "system").map(asRow).sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(first.goals).toEqual(expected);
    // Efter produktionens egna delmål: pg-c-bot-26 (30) i Självständighet och delmålet från appen (70, inaktiverat) i Beredskap.
    const sortOf = (n: number) => first.goals.find((g) => g.id === defaultGoalId("c-bot", n))!.sort_order;
    expect([54, 55, 56].map(sortOf)).toEqual([40, 50, 60]);
    expect([65, 66, 67, 68].map(sortOf)).toEqual([80, 90, 100, 110]);
    expect([29, 42].map(sortOf)).toEqual([60, 190]);
    for (const area of new Set(SPLIT_PROGRESS_GOALS_2026_12_09.map((g) => g.areaKey))) {
      const max = Math.max(0, ...existingBefore.filter((g) => g.area_key === area).map((g) => g.sort_order));
      const mine = SPLIT_PROGRESS_GOALS_2026_12_09.filter((g) => g.areaKey === area).map((g) => sortOf(g.n));
      expect(Math.min(...mine), area).toBeGreaterThan(max);
      expect(mine, area).toEqual([...mine].sort((a, b) => a - b));
    }
  });

  it("samma rader som testdatat (id, område, namn, ordning, aktiv och punkter) på testdatat före steget", async () => {
    const other = await databaseFromSnapshot(plain);
    await other.exec(sql());
    expect(seedRows).toHaveLength(44);
    expect(await newGoals(other)).toEqual(seedRows);
    await other.close();
  }, 120_000);

  it("ingenting annat ändras: befintliga delmål (också pg-c-bot-26 och delmålet från appen), lägen, tillfällenas delmål, serierna och avtalskonfigurationen", async () => {
    expect(await untouched(db)).toEqual(untouchedBefore);
  });

  it("punkterna räknas med ett kryss (Karims beslut 2026-12-09, \"Ja, namn och punkter\"): ett uppnått av 36–41 uppfyller teknisk kompetens (steg 2), 50 och 63 sina punkter i steg 1, de andra ingen punkt", () => {
    const goals = first.goals.map(toGoal);
    const model = bonusModel(BOTKYRKA_CONFIG);
    const row = (goalId: string): Pick<CaseProgressGoal, "goalId" | "status" | "achievedOn" | "contractId"> => ({ goalId, status: "achieved", achievedOn: "2027-01-20", contractId: "c-bot" });
    const fulfilled = (step: number, n: number) => stepItemStatuses(step, goals, [row(defaultGoalId("c-bot", n))], model).filter((x) => x.fulfilled).map((x) => x.item);
    for (const n of [36, 37, 38, 39, 40, 41]) {
      expect(fulfilled(2, n), String(n)).toEqual(["teknisk_kompetens"]);
      expect(step2ReachedOn(stepItemStatuses(2, goals, [row(defaultGoalId("c-bot", n))], model)), String(n)).toBe("2027-01-20");
    }
    expect(fulfilled(1, 50)).toEqual(["branschintroduktion"]);
    expect(fulfilled(1, 63)).toEqual(["arbetsgivarnara"]);
    // Steg 1 kräver fortfarande alla fyra punkterna.
    expect(step1ItemsMet(stepItemStatuses(1, goals, [row(defaultGoalId("c-bot", 50)), row(defaultGoalId("c-bot", 63))], model))).toBe(false);
    for (const g of SPLIT_PROGRESS_GOALS_2026_12_09.filter((x) => ![36, 37, 38, 39, 40, 41, 50, 63].includes(x.n))) {
      expect([...fulfilled(1, g.n), ...fulfilled(2, g.n)], String(g.n)).toEqual([]);
    }
  });

  it("revisionsloggen får en rad (progress_goal.catalog_extended) – bara antalet och beslutets datum, aldrig namnen", () => {
    expect(first.logs).toHaveLength(1);
    expect(first.logs[0]).toMatchObject({ action: "progress_goal.catalog_extended", entity: "contract", entity_id: "c-bot", contract_id: "c-bot", actor_id: "system" });
    expect(first.logs[0].details).toEqual({ count: 44, decision: "2026-12-09" });
    const text = JSON.stringify(first.logs);
    for (const g of SPLIT_PROGRESS_GOALS_2026_12_09) expect(text).not.toContain(g.label);
    expect(text).not.toMatch(/pg-c-bot-\d/);
  });

  it("en andra körning vägrar (id:na finns redan) och ändrar ingenting – inget nytt i revisionsloggen", async () => {
    const was = await untouched(db);
    await expect(db.exec(sql())).rejects.toThrow(/finns redan/);
    await db.exec("rollback");
    expect(await state(db)).toEqual(first);
    expect(await untouched(db)).toEqual(was);
  });

  it("som produktionen 2026-12-09: katalogen pg-c-bot-01 … 28 med 27 mot teknisk kompetens och 28 \"Sökt en utbildning\" sist i Beredskap – filen går igenom, de nya står efter 50 i Beredskap, 28 rörs inte och en andra körning vägrar", async () => {
    const prod = await databaseFromSnapshot(plain);
    // Produktionens delmål utanför testdatat (kontrollerat i produktionen 2026-12-09), inlagda för hand.
    await prod.exec(`
      insert into public.progress_goals (id, contract_id, area_key, label, sort_order, active, step_items, created_by, created_at)
        values ('pg-c-bot-26', 'c-bot', 'sjalvstandighet', 'Genomförd individuell plan', 30, true, '{individuell_plan}', 'system', '2026-12-02T09:00'),
               ('pg-c-bot-28', 'c-bot', 'beredskap', 'Sökt en utbildning', 50, true, '{}', 'system', '2026-12-01T10:00');
    `);
    const catalog = (await prod.query<GoalRow>(`select ${GOAL_COLS} from public.progress_goals where contract_id = 'c-bot' order by id`)).rows;
    expect(catalog.map((g) => g.id)).toEqual(Array.from({ length: 28 }, (_, i) => defaultGoalId("c-bot", i + 1)));
    expect(catalog.every((g) => g.active)).toBe(true);
    expect(catalog.find((g) => g.id === "pg-c-bot-27")).toMatchObject({ area_key: "digital_sjalvstandighet", sort_order: 50, step_items: ["teknisk_kompetens"] });
    expect(catalog.filter((g) => g.area_key === "beredskap").map((g) => g.sort_order)).toEqual([10, 20, 30, 40, 50]);
    const was = await untouched(prod);

    await prod.exec(sql());
    const after = await state(prod);
    expect(after.goals).toEqual(splitProgressGoals("c-bot", catalog.map(toGoal), "", "system").map(asRow).sort((a, b) => (a.id < b.id ? -1 : 1)));
    expect(after.goals.filter((g) => g.area_key === "beredskap").map((g) => [g.id, g.sort_order])).toEqual([
      ["pg-c-bot-65", 60], ["pg-c-bot-66", 70], ["pg-c-bot-67", 80], ["pg-c-bot-68", 90],
    ]);
    expect(after.logs.map((l) => l.details)).toEqual([{ count: 44, decision: "2026-12-09" }]);
    // pg-c-bot-26, 27 och 28 och allt annat är orört.
    expect(await untouched(prod)).toEqual(was);

    // En andra körning vägrar – id:na börjar på 29, aldrig produktionens 28.
    await expect(prod.exec(sql())).rejects.toThrow(/Delmålen pg-c-bot-29, pg-c-bot-30, .* finns redan/);
    await prod.exec("rollback");
    expect(await state(prod)).toEqual(after);
    expect(await untouched(prod)).toEqual(was);

    // Återställningen i filens kommentar inaktiverar bara 29 … 72 – aldrig pg-c-bot-28 eller något annat befintligt delmål.
    await prod.exec(restoreSql());
    const goals = (await prod.query<{ id: string; active: boolean }>("select id, active from public.progress_goals where contract_id = 'c-bot' order by id")).rows;
    expect(goals.filter((g) => !g.active).map((g) => g.id)).toEqual(IDS.slice().sort());
    expect(goals.find((g) => g.id === "pg-c-bot-28")).toEqual({ id: "pg-c-bot-28", active: true });
    await prod.close();
  }, 180_000);

  it("mönstren för id:na i filen och i docs/DRIFT.md träffar exakt de 44 nya – aldrig produktionens pg-c-bot-28", () => {
    const texts = [sql(), readFileSync(`${process.cwd()}/docs/DRIFT.md`, "utf8").split("### Delmålen delas upp")[1].split("\n### ")[0]];
    const patterns = texts.flatMap((t) => [...t.matchAll(/'(\^pg-c-bot-[^']*\$)'/g)].map((m) => m[1]));
    expect(patterns.length).toBeGreaterThanOrEqual(6);
    const candidates = Array.from({ length: 99 }, (_, i) => defaultGoalId("c-bot", i + 1));
    for (const p of patterns) expect(candidates.filter((id) => new RegExp(p).test(id)), p).toEqual(IDS.slice().sort());
  });

  it("vägrar när ett av id:na redan finns – i ett annat område, med ett annat namn eller i ett annat avtal – ingenting ändras", async () => {
    for (const how of ["annat område", "annat namn", "annat avtal"] as const) {
      const other = await databaseFromSnapshot(before);
      if (how === "annat avtal") {
        await other.exec(`
          insert into public.contracts (id, supplier_id, customer_id, name, contract_number, dnr, starts_on, ends_on, case_prefix, data_role, config, status)
            select 'c-ny', supplier_id, customer_id, 'Nytt kommunavtal (påhittat)', '000000000', null, starts_on, ends_on, 'NYK', data_role, config, 'draft' from public.contracts where id = 'c-bot';
          insert into public.progress_goals (id, contract_id, area_key, label, sort_order, active, step_items, created_by, created_at)
            values ('pg-c-bot-51', 'c-ny', 'arbetskapacitet', 'Klarar två tillfällen i veckan', 10, true, '{}', 'system', now());
        `);
      } else {
        const [area, label] = how === "annat område" ? ["ovrigt", "Klarar två tillfällen i veckan"] : ["arbetskapacitet", "Klarar en halv dag"];
        await other.exec(`insert into public.progress_goals (id, contract_id, area_key, label, sort_order, active, step_items, created_by, created_at)
          values ('pg-c-bot-51', 'c-bot', '${area}', '${label}', 99, true, '{}', 'u-johan', now())`);
      }
      const was = (await other.query(`select ${GOAL_COLS} from public.progress_goals order by id`)).rows;
      await expect(other.exec(sql()), how).rejects.toThrow(/Delmålen pg-c-bot-51 finns redan/);
      await other.exec("rollback");
      expect((await other.query(`select ${GOAL_COLS} from public.progress_goals order by id`)).rows, how).toEqual(was);
      expect((await other.query(LOGS)).rows, how).toEqual([]);
      await other.close();
    }
  }, 180_000);

  it("vägrar vid en namnkrock i området – också med andra stora bokstäver och blanksteg; samma namn i ett annat område stoppar inte", async () => {
    const other = await databaseFromSnapshot(before);
    await other.exec(`insert into public.progress_goals (id, contract_id, area_key, label, sort_order, active, step_items, created_by, created_at)
      values ('pg-app-krock', 'c-bot', 'arbetskapacitet', '  klarar  FYRA timmar i följd ', 99, false, '{}', 'u-johan', now())`);
    await refused(other, /pg-app-krock har samma namn/, "namnkrock");
    await other.close();

    const elsewhere = await databaseFromSnapshot(before);
    await elsewhere.exec(`insert into public.progress_goals (id, contract_id, area_key, label, sort_order, active, step_items, created_by, created_at)
      values ('pg-app-annat', 'c-bot', 'ovrigt', 'Klarar fyra timmar i följd', 10, true, '{}', 'u-johan', now())`);
    await elsewhere.exec(sql());
    expect(await newGoals(elsewhere)).toHaveLength(44);
    await elsewhere.close();
  }, 180_000);

  it("vägrar när avtalets id inte är c-bot, när ett område saknas bland avtalets progressionsområden och utan exakt ett avtal – ingenting ändras", async () => {
    const renamed = await databaseFromSnapshot(before);
    await renamed.exec(`
      update public.contracts set contract_number = '000000001' where id = 'c-bot';
      insert into public.contracts (id, supplier_id, customer_id, name, contract_number, dnr, starts_on, ends_on, case_prefix, data_role, config, status)
        select 'c-ny', supplier_id, customer_id, 'Nytt kommunavtal (påhittat)', '332026110', null, starts_on, ends_on, 'NYK', data_role, config, 'draft' from public.contracts where id = 'c-bot';
    `);
    await refused(renamed, /inte id c-bot/, "annat id");
    await renamed.close();

    const noArea = await databaseFromSnapshot(before);
    await noArea.exec(`update public.contracts set config = jsonb_set(config, '{progression,areas}', (config->'progression'->'areas') - 'instruktioner') where id = 'c-bot'`);
    await refused(noArea, /Områdena instruktioner finns inte/, "område saknas");
    await noArea.close();

    const empty = await createMigratedDatabase();
    await refused(empty, /exakt ett avtal/, "inget avtal");
    await empty.close();
  }, 180_000);

  it("vägrar utan migration 0048 – ingenting ändras", async () => {
    const fresh = new PGlite();
    await fresh.waitReady;
    await fresh.exec(SUPABASE_STUB_SQL);
    for (const f of migrationFiles().filter((x) => !x.endsWith("0048_teknisk_kompetens.sql"))) await fresh.exec(readFileSync(f, "utf8"));
    await expect(fresh.exec(sql())).rejects.toThrow(/0048/);
    await fresh.exec("rollback");
    expect((await fresh.query("select id from public.progress_goals")).rows).toEqual([]);
    expect((await fresh.query(LOGS)).rows).toEqual([]);
    await fresh.close();
  }, 120_000);
});
