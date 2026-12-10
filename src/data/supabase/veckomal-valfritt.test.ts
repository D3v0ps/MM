// Veckomålet i mötesrapporten är valfritt (Karims beslut 2026-12-09) – ingen migration behövs. Mot alla migrationer och testdatat i
// PGlite: coachen kan godkänna en mötesrapport utan uppföljning och utan nytt veckomål (goal_status null, next_goal tom text), både när
// ett utkast godkänns och när en ny rad skrivs. Ingen kontroll, trigger eller policy kräver veckomålet. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/veckomal-valfritt.test.ts
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { authUserIdFor } from "../../../scripts/db/seed-sql";
import { allowed, asUser, attempt, createMigratedDatabase, loadSeed } from "./pglite";

const DRAFT = "ci-11916";
let db: PGlite;

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
}, 120_000);

/** Som coachen Amira (rollen authenticated, rullas tillbaka): satsen och sedan raden som den ser ut efteråt. */
const asCoach = (sql: string, id: string) =>
  asUser(db, authUserIdFor("u-amira"), async (tx) => {
    const res = await attempt(tx, sql, [], { keep: true });
    const row = (await tx.query<{ status: string; goal_status: string | null; next_goal: string }>("select status, goal_status, next_goal from public.check_ins where id = $1", [id])).rows[0];
    return { res, row };
  });

describe("mötesrapport utan veckomål i databasen", () => {
  it("coachen godkänner ett utkast utan uppföljning och utan nytt veckomål", async () => {
    const { res, row } = await asCoach(
      `update public.check_ins set goal_status = null, next_goal = '', status = 'approved', approved_by = '${authUserIdFor("u-amira")}', approved_at = '2027-02-01T09:30', version = version + 1 where id = '${DRAFT}'`,
      DRAFT,
    );
    expect(res).toMatchObject({ ok: true });
    expect(allowed(res)).toBe(true);
    expect(row).toEqual({ status: "approved", goal_status: null, next_goal: "" });
  });

  it("coachen skriver en ny godkänd mötesrapport utan veckomål", async () => {
    const id = "ci-x-utan-veckomal";
    const { res, row } = await asCoach(
      `insert into public.check_ins select (json_populate_record(null::public.check_ins, (to_jsonb(c) || jsonb_build_object('id', '${id}', 'goal_status', null, 'next_goal', '', 'status', 'approved', 'ai', null, 'ai_run_id', null, 'version', 1))::json)).* from public.check_ins c where c.id = '${DRAFT}'`,
      id,
    );
    expect(res).toMatchObject({ ok: true });
    expect(allowed(res)).toBe(true);
    expect(row).toEqual({ status: "approved", goal_status: null, next_goal: "" });
  });
});
