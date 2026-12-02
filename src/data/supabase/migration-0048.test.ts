// Migrationen 0048 (teknisk kompetens i steg 2, Karims beslut 2026-12-01) på data från före migrationen. Kör migrationerna före
// 0048, läser in testdatat som det såg ut före (seedBefore0048: inga delmål med den nya punkten) och kör sedan 0048 (och eventuella
// senare migrationer) – samma ordning som i driften. Bevisar att punkten nekas före och tas emot efter, att de tio tidigare punkterna
// fortfarande går och en okänd punkt fortfarande nekas, att inga rader ändras, att policyerna är oförändrade, att en andra körning
// inte ändrar något och att lås- och tidsgränsen återställs. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/migration-0048.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { STEP1_ITEMS, STEP2_ITEMS, STEP_ITEMS } from "@/data/schema";
import { loadSeedForExistingTables, migrationFiles, seedBefore0048, SUPABASE_STUB_SQL } from "./pglite";

const MIGRATION = "0048_teknisk_kompetens.sql";
const GOAL = "pg-c-bot-01";

let db: PGlite;
let failure: string | null = null;
type Row = { id: string; step_items: string[]; updated_at: unknown };
const goals = async (): Promise<Row[]> => (await db.query<Row>("select id, step_items, updated_at from public.progress_goals order by id")).rows;
const policies = async () => (await db.query("select policyname, cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'progress_goals' order by policyname")).rows;
const constraints = async () => (await db.query<{ conname: string }>("select conname from pg_constraint where conrelid = 'public.progress_goals'::regclass and conname = 'progress_goals_step_items_check'")).rows;
/** Sätter punkterna på ett delmål som postgres (i en transaktion som rullas tillbaka): null = gick, annars felkoden. */
const setItems = async (items: readonly string[]): Promise<string | null> =>
  db.transaction(async (tx) => {
    const code = await tx.query("update public.progress_goals set step_items = $1::text[] where id = $2", [items, GOAL]).then((r) => (r.affectedRows === 1 ? null : "no_row"), (e: { code?: string }) => e.code ?? "error");
    await tx.rollback();
    return code;
  });
let beforeRows: Row[] = [];
let beforePolicies: unknown[] = [];
let refusedBefore: string | null = null;

beforeAll(async () => {
  const files = migrationFiles();
  const at = files.findIndex((f) => f.endsWith(MIGRATION));
  expect(at).toBeGreaterThan(0);
  db = new PGlite();
  await db.waitReady;
  await db.exec(SUPABASE_STUB_SQL);
  for (const f of files.slice(0, at)) await db.exec(readFileSync(f, "utf8"));
  await loadSeedForExistingTables(db, seedBefore0048());
  beforeRows = await goals();
  beforePolicies = await policies();
  refusedBefore = await setItems(["teknisk_kompetens"]);
  try {
    for (const f of files.slice(at)) await db.exec(readFileSync(f, "utf8"));
  } catch (e) {
    failure = (e as Error).message;
  }
}, 120_000);

describe(`migrationen ${MIGRATION}`, () => {
  it("går igenom – och före migrationen nekade databasen punkten", () => {
    expect(failure).toBeNull();
    expect(refusedBefore).toBe("23514");
    expect(beforeRows.length).toBeGreaterThan(0);
  });

  it("punkten teknisk_kompetens tas emot – ensam och tillsammans med andra punkter; samma lista som STEP_ITEMS", async () => {
    expect(STEP2_ITEMS.at(-1)).toBe("teknisk_kompetens");
    expect(await setItems(["teknisk_kompetens"])).toBeNull();
    expect(await setItems(["praktik", "teknisk_kompetens"])).toBeNull();
    // Kontrollen och koden har exakt samma punkter.
    const def = (await db.query<{ d: string }>("select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'progress_goals_step_items_check'")).rows[0].d;
    expect([...def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])).toEqual([...STEP_ITEMS]);
  });

  it("de tio tidigare punkterna går som förut – en okänd punkt nekas fortfarande, också tillsammans med den nya", async () => {
    for (const k of [...STEP1_ITEMS, ...STEP2_ITEMS.filter((x) => x !== "teknisk_kompetens")]) expect(await setItems([k]), k).toBeNull();
    expect(await setItems([])).toBeNull();
    expect(await setItems(["okand"])).toBe("23514");
    expect(await setItems(["teknisk_kompetens", "okand"])).toBe("23514");
    expect(await setItems(["Teknisk_kompetens"])).toBe("23514");
  });

  it("inga rader ändras och policyerna (RLS) för katalogen är oförändrade", async () => {
    expect(await goals()).toEqual(beforeRows);
    expect(await policies()).toEqual(beforePolicies);
    const rls = (await db.query<{ r: boolean }>("select relrowsecurity as r from pg_class where oid = 'public.progress_goals'::regclass")).rows[0].r;
    expect(rls).toBe(true);
  });

  it("en andra körning ändrar ingenting – en kontroll, och lås- och tidsgränsen är återställda efteråt", async () => {
    const before = await goals();
    const file = migrationFiles().find((f) => f.endsWith(MIGRATION))!;
    await db.exec(readFileSync(file, "utf8"));
    expect(await goals()).toEqual(before);
    expect(await constraints()).toHaveLength(1);
    const setting = async (name: string) => (await db.query<{ v: string }>(`select current_setting('${name}') as v`)).rows[0].v;
    expect([await setting("lock_timeout"), await setting("statement_timeout")]).toEqual(["0", "0"]);
  });
});
