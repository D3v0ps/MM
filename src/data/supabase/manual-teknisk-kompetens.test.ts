// Den manuella filen supabase/manual/2026-12-teknisk-kompetens-botkyrka.sql (Karims beslut 2026-12-01) på en databas från före
// filen: alla migrationer och testdatat, med delmålet pg-c-bot-27 ("Genomfört teknisk kompetensutveckling", Digital
// självständighet) utan punkter – som produktionen. Bevisar att filen sätter punkten teknisk_kompetens bara när delmålet saknar
// punkter, att inget annat på delmålet ändras, att punkten sedan räknas mot steg 2 (samma regler som appen), att revisionsloggen
// bara får fälten, punkten och beslutets datum, att en andra körning inte ändrar något, och att filen vägrar (stoppar med ett fel,
// ingenting ändras) när delmålet redan räknas mot andra punkter, utan 0048, utan exakt ett avtal och utan delmålet. Bara påhittade
// uppgifter.
// Kör: npx vitest run src/data/supabase/manual-teknisk-kompetens.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, bonusModel } from "@/core/config";
import { caseGoalId, isStepItem, step2ReachedOn, stepItemStatuses } from "@/core/progress-goals";
import type { CaseProgressGoal, ProgressGoal } from "@/data/schema";
import { createMigratedDatabase, databaseFromSnapshot, loadSeed, migrationFiles, snapshotDatabase, SUPABASE_STUB_SQL, type DatabaseSnapshot } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-teknisk-kompetens-botkyrka.sql`;
const GOAL = "pg-c-bot-27";
const LABEL = "Genomfört teknisk kompetensutveckling";
const sql = () => readFileSync(FILE, "utf8");

type GoalRow = { id: string; contract_id: string; area_key: string; label: string; sort_order: number; active: boolean; step_items: string[]; created_by: string; updated_by: string | null };
type Snapshot = { goal: GoalRow | undefined; logs: { id: string; action: string; entity: string; entity_id: string; contract_id: string; actor_id: string; details: unknown }[] };
const snapshot = async (d: PGlite): Promise<Snapshot> => ({
  goal: (await d.query<GoalRow>("select id, contract_id, area_key, label, sort_order, active, step_items, created_by, updated_by from public.progress_goals where id = $1", [GOAL])).rows[0],
  logs: (await d.query<Snapshot["logs"][number]>("select id, action, entity, entity_id, contract_id, actor_id, details from public.audit_log where id like 'log-teknisk-kompetens-2026-12-01-%' order by id")).rows,
});
const others = async (d: PGlite) => (await d.query("select id, step_items, updated_at from public.progress_goals where id <> $1 order by id", [GOAL])).rows;

let before: DatabaseSnapshot;
let db: PGlite;
let first: Snapshot;
let othersBefore: unknown[];

beforeAll(async () => {
  const base = await createMigratedDatabase();
  await loadSeed(base);
  // Före filen: delmålet finns i avtalet utan punkter – som det lades till i produktionen 2026-12-01 (testdatat kan redan ha det).
  await base.exec(`
    insert into public.progress_goals (id, contract_id, area_key, label, sort_order, active, step_items, created_by, created_at, updated_by, updated_at)
      values ('${GOAL}', 'c-bot', 'digital_sjalvstandighet', '${LABEL}', 50, true, '{}', 'system', '2026-12-01T09:00', null, null)
      on conflict (id) do update set step_items = '{}', updated_by = null, updated_at = null;
  `);
  before = await snapshotDatabase(base);
  await base.close();
  db = await databaseFromSnapshot(before);
  othersBefore = await others(db);
  await db.exec(sql());
  first = await snapshot(db);
}, 120_000);

afterAll(async () => {
  await db?.close();
});

describe("supabase/manual/2026-12-teknisk-kompetens-botkyrka.sql", () => {
  it("sätter punkten teknisk_kompetens på delmålet – namnet, området, ordningen och aktiv är orörda, ändringen i systemets namn", () => {
    expect(first.goal).toEqual({
      id: GOAL, contract_id: "c-bot", area_key: "digital_sjalvstandighet", label: LABEL, sort_order: 50, active: true, step_items: ["teknisk_kompetens"], created_by: "system",
      updated_by: "system",
    });
  });

  it("inga andra delmål ändras", async () => {
    expect(await others(db)).toEqual(othersBefore);
  });

  it("punkten är känd i appen och räknas mot steg 2: ett uppnått delmål uppfyller Genomförd teknisk kompetensutveckling", () => {
    const g = first.goal!;
    expect(g.step_items.every(isStepItem)).toBe(true);
    const goal: Pick<ProgressGoal, "id" | "label" | "stepItems" | "contractId"> = { id: g.id, label: g.label, stepItems: g.step_items.filter(isStepItem), contractId: g.contract_id };
    const row: Pick<CaseProgressGoal, "goalId" | "status" | "achievedOn" | "contractId"> = { goalId: g.id, status: "achieved", achievedOn: "2027-01-20", contractId: "c-bot" };
    const items = stepItemStatuses(2, [goal], [row], bonusModel(BOTKYRKA_CONFIG));
    expect(items.filter((x) => x.fulfilled).map((x) => [x.item, x.label, x.goals.map((y) => y.id)])).toEqual([["teknisk_kompetens", "Genomförd teknisk kompetensutveckling", [GOAL]]]);
    expect(step2ReachedOn(items)).toBe("2027-01-20");
    // Steg 1 rörs inte.
    expect(stepItemStatuses(1, [goal], [row], bonusModel(BOTKYRKA_CONFIG)).some((x) => x.fulfilled)).toBe(false);
    expect(caseGoalId("case-x", g.id)).toBe(`cpg-case-x-${GOAL}`);
  });

  it("revisionsloggen får en rad (progress_goal.updated) – bara fälten, punkten och beslutets datum, aldrig delmålets namn", () => {
    expect(first.logs).toHaveLength(1);
    expect(first.logs[0]).toMatchObject({ action: "progress_goal.updated", entity: "progress_goal", entity_id: GOAL, contract_id: "c-bot", actor_id: "system" });
    expect(first.logs[0].details).toEqual({ fields: ["stepItems"], stepItems: ["teknisk_kompetens"], decision: "2026-12-01" });
    expect(JSON.stringify(first.logs)).not.toContain("kompetensutveckling");
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen", async () => {
    await db.exec(sql());
    expect(await snapshot(db)).toEqual(first);
  });

  it("vägrar när delmålet redan räknas mot andra punkter – en punkt i steg 1 eller 2, också tillsammans med punkten – ingenting ändras, ingen rad i revisionsloggen", async () => {
    for (const items of [["individuell_plan"], ["utbildning"], ["teknisk_kompetens", "utbildning"]]) {
      const how = items.join(",");
      const other = await databaseFromSnapshot(before);
      await other.exec(`update public.progress_goals set step_items = array[${items.map((x) => `'${x}'`).join(", ")}]::text[], updated_by = 'u-johan', updated_at = '2026-12-01T10:00' where id = '${GOAL}'`);
      const was = await snapshot(other);
      await expect(other.exec(sql()), how).rejects.toThrow(/räknas redan mot andra punkter/);
      await other.exec("rollback");
      expect(await snapshot(other), how).toEqual(was);
      expect(was.goal?.step_items, how).toEqual(items);
      expect(was.logs, how).toEqual([]);
      await other.close();
    }
  }, 120_000);

  it("vägrar utan delmålet i avtalet – också när delmålet hör till ett annat avtal – ingenting ändras", async () => {
    for (const how of ["saknas", "annat avtal"] as const) {
      const other = await databaseFromSnapshot(before);
      if (how === "saknas") await other.exec(`delete from public.progress_goals where id = '${GOAL}'`);
      else {
        await other.exec(`
          insert into public.contracts (id, supplier_id, customer_id, name, contract_number, dnr, starts_on, ends_on, case_prefix, data_role, config, status)
            select 'c-ny', supplier_id, customer_id, 'Nytt kommunavtal (påhittat)', '000000000', null, starts_on, ends_on, 'NYK', data_role, config, 'draft' from public.contracts where id = 'c-bot';
          update public.progress_goals set contract_id = 'c-ny' where id = '${GOAL}';
        `);
      }
      const was = await snapshot(other);
      await expect(other.exec(sql()), how).rejects.toThrow(/Hittar inte delmålet pg-c-bot-27/);
      await other.exec("rollback");
      expect(await snapshot(other), how).toEqual(was);
      await other.close();
    }
  }, 120_000);

  it("vägrar utan migration 0048 – ingenting ändras", async () => {
    const fresh = new PGlite();
    await fresh.waitReady;
    await fresh.exec(SUPABASE_STUB_SQL);
    for (const f of migrationFiles().filter((x) => !x.endsWith("0048_teknisk_kompetens.sql"))) await fresh.exec(readFileSync(f, "utf8"));
    await expect(fresh.exec(sql())).rejects.toThrow(/0048/);
    await fresh.exec("rollback");
    await fresh.close();
  }, 120_000);

  it("vägrar utan exakt ett avtal med avtalsnumret – ingenting ändras", async () => {
    const other = await createMigratedDatabase();
    await expect(other.exec(sql())).rejects.toThrow(/exakt ett avtal/);
    await other.exec("rollback");
    expect((await other.query("select id from public.audit_log where id like 'log-teknisk-kompetens-2026-12-01-%'")).rows).toEqual([]);
    await other.close();
  }, 120_000);
});
