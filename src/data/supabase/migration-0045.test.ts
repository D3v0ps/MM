// Migrationen 0045 (avvikelsens typ, Karims beslut 2026-11-25) på data från före migrationen: avvikelser med och utan avstämning.
// Kör migrationerna före 0045, läser in testdatat, lägger till rader och kör sedan 0045 (och eventuella senare migrationer) – samma
// ordning som i driften. Bevisar att rader med en avstämning får red_status och övriga other, att kod från före migrationen (som
// inte skickar kind) fortfarande kan skriva, att kontrollen stoppar okända typer, att inget raderas, att policyerna är oförändrade
// och att en andra körning inte ändrar något. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/migration-0045.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { loadSeedForExistingTables, migrationFiles, seedBefore0048, SUPABASE_STUB_SQL } from "./pglite";

const MIGRATION = "0045_avvikelsetyp.sql";
const AT = "2027-01-20T10:00";

let db: PGlite;
let failure: string | null = null;
type Row = { id: string; kind: string };
const kinds = async (): Promise<Row[]> => (await db.query<Row>("select id, kind from public.deviations order by id")).rows;
// Select, insert och update – deviations_delete kommer i 0055 (en avvikelse som bara hör till ett utkast, granskningen 2026-12-02).
const policies = async () =>
  (await db.query("select policyname, cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'deviations' and cmd <> 'DELETE' order by policyname")).rows;
let beforeCount = 0;
let beforePolicies: unknown[] = [];
let checkInId = "";
let caseId = "";

beforeAll(async () => {
  const files = migrationFiles();
  const at = files.findIndex((f) => f.endsWith(MIGRATION));
  expect(at).toBeGreaterThan(0);
  db = new PGlite();
  await db.waitReady;
  await db.exec(SUPABASE_STUB_SQL);
  for (const f of files.slice(0, at)) await db.exec(readFileSync(f, "utf8"));
  // Testdatat som före 0048 (Karims beslut 2026-12-01): kontrollen från 0043 tar inte emot punkten teknisk_kompetens.
  await loadSeedForExistingTables(db, seedBefore0048());
  const ci = (await db.query<{ id: string; case_id: string }>("select id, case_id from public.check_ins order by id limit 1")).rows[0];
  checkInId = ci.id;
  caseId = ci.case_id;
  // Före migrationen: en avvikelse från en mötesrapport med Röd status (check_in_id) och en från deltagarkortet.
  await db.exec(`
    insert into public.deviations (id, case_id, created_at, description, assessment, action, owner_id, follow_up_on, needs_customer_decision, follow_up_meeting_at, status, check_in_id, closed_at) values
      ('dev-x-rod', '${caseId}', '${AT}', 'Röd status', '', 'Ny plan', null, null, false, null, 'open', '${checkInId}', null),
      ('dev-x-kort', '${caseId}', '${AT}', 'Från kortet', '', 'Ny plan', null, null, false, null, 'open', null, null);
  `);
  beforeCount = (await db.query<{ n: number }>("select count(*)::int as n from public.deviations")).rows[0].n;
  beforePolicies = await policies();
  try {
    for (const f of files.slice(at)) await db.exec(readFileSync(f, "utf8"));
  } catch (e) {
    failure = (e as Error).message;
  }
}, 120_000);

describe(`migrationen ${MIGRATION}`, () => {
  it("går igenom", () => {
    expect(failure).toBeNull();
  });

  it("rader med en avstämning får red_status, övriga other – inget raderas", async () => {
    const rows = await kinds();
    expect(rows).toHaveLength(beforeCount);
    expect(rows.find((r) => r.id === "dev-x-rod")?.kind).toBe("red_status");
    expect(rows.find((r) => r.id === "dev-x-kort")?.kind).toBe("other");
    const withCheckIn = (await db.query<{ n: number }>("select count(*)::int as n from public.deviations where check_in_id is not null and kind <> 'red_status'")).rows[0].n;
    expect(withCheckIn).toBe(0);
  });

  it("kod från före migrationen kan skriva utan kind (standard other) – kontrollen stoppar en okänd typ", async () => {
    await db.exec(`insert into public.deviations (id, case_id, created_at, description, assessment, action, owner_id, follow_up_on, needs_customer_decision, follow_up_meeting_at, status, check_in_id, closed_at)
      values ('dev-x-gammal', '${caseId}', '${AT}', 'Gammal kod', '', 'Ny plan', null, null, false, null, 'open', null, null)`);
    expect((await kinds()).find((r) => r.id === "dev-x-gammal")?.kind).toBe("other");
    const err = await db.exec(`update public.deviations set kind = 'okand' where id = 'dev-x-gammal'`).then(() => null, (e: { code?: string }) => e.code);
    expect(err).toBe("23514");
    for (const k of ["absence", "red_status", "other"]) await db.exec(`update public.deviations set kind = '${k}' where id = 'dev-x-gammal'`);
    await db.exec(`delete from public.deviations where id = 'dev-x-gammal'`);
  });

  it("policyerna (RLS) för avvikelserna är oförändrade", async () => {
    expect(await policies()).toEqual(beforePolicies);
    const rls = (await db.query<{ r: boolean }>("select relrowsecurity as r from pg_class where oid = 'public.deviations'::regclass")).rows[0].r;
    expect(rls).toBe(true);
  });

  it("en andra körning ändrar ingenting", async () => {
    const before = await kinds();
    const file = migrationFiles().find((f) => f.endsWith(MIGRATION))!;
    await db.exec(readFileSync(file, "utf8"));
    expect(await kinds()).toEqual(before);
    const constraints = (await db.query<{ conname: string }>("select conname from pg_constraint where conrelid = 'public.deviations'::regclass and conname = 'deviations_kind_check'")).rows;
    expect(constraints).toHaveLength(1);
  });
});
