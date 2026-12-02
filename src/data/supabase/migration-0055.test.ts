// Migrationen 0055 (mötesrapporten: Annat hinder och Ta bort utkastet, Karims beslut 2026-12-02) på data från före migrationen. Kör
// migrationerna före 0055, läser in testdatat (kolumnen other_obstacle läggs till tillfälligt av inläsningen och tas bort igen – den
// är null i alla rader) och kör sedan 0055 och eventuella senare migrationer – samma ordning som i driften. Bevisar att ett utkast inte
// gick att ta bort före och går efter (bara ett utkast, bara den som arbetar i ärendet), att texten kräver Annat, att inga rader
// ändras, att de andra policyerna är oförändrade, att en andra körning inte ändrar något och att lås- och tidsgränsen återställs.
// Bara påhittade uppgifter. Kör: npx vitest run src/data/supabase/migration-0055.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { authUserIdFor } from "../../../scripts/db/seed-sql";
import { allowed, asUser, attempt, loadSeedForExistingTables, migrationFiles, SUPABASE_STUB_SQL } from "./pglite";

const MIGRATION = "0055_motet_annat_hinder_avbryt.sql";
const DRAFT = "ci-11916";
const IA_DRAFT = "ia-14626";

let db: PGlite;
let failure: string | null = null;
type Row = { id: string; status: string; obstacles: string[]; version: number };
const checkIns = async (): Promise<Row[]> => (await db.query<Row>("select id, status, obstacles, version from public.check_ins order by id")).rows;
const intakes = async () => (await db.query<{ id: string; status: string; version: number }>("select id, status, version from public.intake_assessments order by id")).rows;
const otherPolicies = async () =>
  (await db.query("select tablename, policyname, cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename in ('check_ins', 'intake_assessments') and cmd <> 'DELETE' order by tablename, policyname")).rows;
/** Som coachen Amira (rollen authenticated, rullas tillbaka): true = satsen gick och träffade en rad. */
const asCoach = (sql: string) => asUser(db, authUserIdFor("u-amira"), (tx) => attempt(tx, sql)).then(allowed);
let ciBefore: Row[] = [];
let iaBefore: { id: string; status: string; version: number }[] = [];
let policiesBefore: unknown[] = [];
let deleteBefore: boolean | null = null;

beforeAll(async () => {
  const files = migrationFiles();
  const at = files.findIndex((f) => f.endsWith(MIGRATION));
  expect(at).toBeGreaterThan(0);
  db = new PGlite();
  await db.waitReady;
  await db.exec(SUPABASE_STUB_SQL);
  for (const f of files.slice(0, at)) await db.exec(readFileSync(f, "utf8"));
  await loadSeedForExistingTables(db);
  ciBefore = await checkIns();
  iaBefore = await intakes();
  policiesBefore = await otherPolicies();
  deleteBefore = await asCoach(`delete from public.check_ins where id = '${DRAFT}'`);
  try {
    for (const f of files.slice(at)) await db.exec(readFileSync(f, "utf8"));
  } catch (e) {
    failure = (e as Error).message;
  }
}, 120_000);

describe(`migrationen ${MIGRATION}`, () => {
  it("går igenom – och före migrationen kunde ingen inloggad ta bort ett utkast", () => {
    expect(failure).toBeNull();
    expect(deleteBefore).toBe(false);
    expect(ciBefore.find((x) => x.id === DRAFT)).toMatchObject({ status: "draft" });
  });

  it("efter: coachen tar bort ett utkast till mötesrapport och kartläggning – aldrig en godkänd", async () => {
    const approved = ciBefore.find((x) => x.status === "approved")!.id;
    const iaApproved = iaBefore.find((x) => x.status === "approved")!.id;
    expect(await asCoach(`delete from public.check_ins where id = '${DRAFT}'`)).toBe(true);
    expect(await asCoach(`delete from public.check_ins where id = '${approved}'`)).toBe(false);
    expect(await asCoach(`delete from public.intake_assessments where id = '${IA_DRAFT}'`)).toBe(true);
    expect(await asCoach(`delete from public.intake_assessments where id = '${iaApproved}'`)).toBe(false);
  });

  it("efter: en avvikelse som bara hör till ett utkast går att ta bort – aldrig en utan mötesrapport (granskningen 2026-12-02)", async () => {
    const draftCase = (await db.query<{ case_id: string }>("select case_id from public.check_ins where id = $1", [DRAFT])).rows[0].case_id;
    const withDraftDeviation = (sql: string) =>
      asUser(db, authUserIdFor("u-amira"), (tx) => attempt(tx, sql), {
        before: async (tx) => {
          await tx.query(
            "insert into public.deviations (id, case_id, created_at, description, assessment, action, status, check_in_id, kind, needs_customer_decision) select 'dev-x-utkast', $1, '2027-02-01T09:00', 'x', '', 'y', 'open', $2, 'red_status', false",
            [draftCase, DRAFT],
          );
        },
      }).then(allowed);
    expect(await withDraftDeviation("delete from public.deviations where id = 'dev-x-utkast'")).toBe(true);
    const own = (await db.query<{ id: string }>("select id from public.deviations where check_in_id is null limit 1")).rows[0].id;
    expect(await asCoach(`delete from public.deviations where id = '${own}'`)).toBe(false);
  });

  it("kolumnen other_obstacle: null i alla rader, och en text kräver hindret Annat", async () => {
    const nulls = (await db.query<{ n: number }>("select count(*)::int as n from public.check_ins where other_obstacle is not null")).rows[0].n;
    expect(nulls).toBe(0);
    const set = (obstacles: string, other: string) =>
      db.transaction(async (tx) => {
        const code = await tx.query(`update public.check_ins set obstacles = '${obstacles}'::text[], other_obstacle = $1 where id = $2`, [other, DRAFT]).then(() => null, (e: { code?: string }) => e.code ?? "error");
        await tx.rollback();
        return code;
      });
    expect(await set("{Annat}", "Barnomsorg")).toBeNull();
    expect(await set("{Språk}", "Barnomsorg")).toBe("23514");
    expect(await set("{Annat}", "")).toBe("23514");
  });

  it("inga rader ändras och de andra policyerna (select, insert, update) är oförändrade", async () => {
    expect(await checkIns()).toEqual(ciBefore);
    expect(await intakes()).toEqual(iaBefore);
    expect(await otherPolicies()).toEqual(policiesBefore);
  });

  it("en andra körning ändrar ingenting – en kontroll, två delete-policyer, och lås- och tidsgränsen är återställda efteråt", async () => {
    const file = migrationFiles().find((f) => f.endsWith(MIGRATION))!;
    await db.exec(readFileSync(file, "utf8"));
    expect(await checkIns()).toEqual(ciBefore);
    const n = async (sql: string) => (await db.query<{ n: number }>(sql)).rows[0].n;
    expect(await n("select count(*)::int as n from pg_constraint where conname = 'check_ins_other_obstacle_check'")).toBe(1);
    expect(await n("select count(*)::int as n from pg_policies where policyname in ('check_ins_delete', 'intake_assessments_delete', 'deviations_delete')")).toBe(3);
    const setting = async (name: string) => (await db.query<{ v: string }>(`select current_setting('${name}') as v`)).rows[0].v;
    expect([await setting("lock_timeout"), await setting("statement_timeout")]).toEqual(["0", "0"]);
  });
});
