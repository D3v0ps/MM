// Den manuella filen supabase/manual/2026-12-automatiskt-godkannande-botkyrka.sql (Karims beslut 2026-12-03, "Ja, godkänn automatiskt
// varje månad", "3:e arbetsdagen") på en databas med alla migrationer och testdatat, men utan nyckeln progression.autoApprove i
// Botkyrkaavtalet (läget i produktionen efter koden, före filen). Bevisar att filen bara sätter nyckeln, att progressionsavsnittet då
// är exakt BOTKYRKA_CONFIG:s och validerar, att inga bedömningar eller rapporter ändras av filen själv, att revisionsloggen får en rad
// med bara id:n och nyckeln, att en andra körning inte ändrar något – och att filen vägrar när avtalet inte finns exakt en gång,
// saknar progressionsavsnittet, redan har en annan dag och när AI-utkast fortfarande ligger i kön. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-automatiskt-godkannande.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { autoApproveOf, BOTKYRKA_CONFIG, OperationalConfigSchema } from "@/core/config";
import { createMigratedDatabase, loadSeed } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-automatiskt-godkannande-botkyrka.sql`;
const SQL = readFileSync(FILE, "utf8");

let db: PGlite;
type Log = { action: string; actor_id: string; entity: string; entity_id: string; contract_id: string; details: Record<string, unknown> };
const snapshot = async () => ({
  config: (await db.query<{ c: Record<string, unknown> }>("select config as c from public.contracts where contract_number = '332026110'")).rows[0].c,
  logs: (await db.query<Log>("select action, actor_id, entity, entity_id, contract_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at, id")).rows,
  reports: (await db.query<{ n: number; h: string }>("select count(*)::int as n, md5(string_agg(id || coalesce(snapshot::text, '') || status, ',' order by id)) as h from public.reports")).rows[0],
  assessments: (await db.query<{ h: string }>("select md5(string_agg(id || status || coalesce(decided_by, '') || version::text, ',' order by id)) as h from public.monthly_assessments")).rows[0].h,
});
/** Kör filen; ett fel lämnar transaktionen öppen (begin … commit i filen) – den rullas tillbaka, som SQL Editor gör. */
async function run(sql: string): Promise<string | null> {
  try {
    await db.exec(sql);
    return null;
  } catch (e) {
    await db.exec("rollback");
    return (e as Error).message;
  }
}

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  // Läget i produktionen före filen: avtalet har inte nyckeln (testdatat har BOTKYRKA_CONFIG med dag 3).
  await db.exec("update public.contracts set config = config #- '{progression,autoApprove}' where contract_number = '332026110'");
}, 120_000);

describe("supabase/manual/2026-12-automatiskt-godkannande-botkyrka.sql", () => {
  it("utan nyckeln är regeln avstängd – konfigurationen validerar", async () => {
    const { config } = await snapshot();
    expect((config.progression as Record<string, unknown>).autoApprove).toBeUndefined();
    expect(autoApproveOf(OperationalConfigSchema.parse(config))).toBeNull();
  });

  it("vägrar när avtalet inte finns exakt en gång – ingenting ändras", async () => {
    const before = await snapshot();
    await db.exec("update public.contracts set contract_number = '332026110-x' where contract_number = '332026110'");
    expect(await run(SQL)).toMatch(/Hittar inte exakt ett avtal/);
    await db.exec("update public.contracts set contract_number = '332026110' where contract_number = '332026110-x'");
    expect(await snapshot()).toEqual(before);
  });

  it("vägrar när avtalet saknar progressionsavsnittet – ingenting ändras", async () => {
    const before = await snapshot();
    await db.exec("update public.contracts set config = config - 'progression' where contract_number = '332026110'");
    expect(await run(SQL)).toMatch(/inget progressionsavsnitt/);
    await db.exec(`update public.contracts set config = jsonb_set(config, '{progression}', '${JSON.stringify(before.config.progression).replaceAll("'", "''")}'::jsonb) where contract_number = '332026110'`);
    expect(await snapshot()).toEqual(before);
  });

  it("vägrar när avtalet redan har en annan dag – ingenting ändras", async () => {
    await db.exec(`update public.contracts set config = jsonb_set(config, '{progression,autoApprove}', '{"workingDay": 5}') where contract_number = '332026110'`);
    const before = await snapshot();
    expect(await run(SQL)).toMatch(/redan en annan dag/);
    expect(await snapshot()).toEqual(before);
    await db.exec("update public.contracts set config = config #- '{progression,autoApprove}' where contract_number = '332026110'");
  });

  it("vägrar medan ett AI-utkast ligger i kön eller pågår (draft_monthly, redraft_monthly) – ingenting ändras", async () => {
    for (const [kind, status] of [["draft_monthly", "queued"], ["redraft_monthly", "running"]]) {
      await db.query(
        "insert into public.jobs (id, kind, payload, status, attempts, run_after, last_error, created_at, created_by, finished_at) values ($1, $2, '{}'::jsonb, $3, 0, now(), null, now(), null, null)",
        [`job-test-${kind}`, kind, status],
      );
      const before = await snapshot();
      expect(await run(SQL)).toMatch(/AI-utkast ligger fortfarande i kön/);
      expect(await snapshot()).toEqual(before);
      await db.query("delete from public.jobs where id = $1", [`job-test-${kind}`]);
    }
    // Ett klart eller misslyckat jobb stoppar inte.
    await db.query("insert into public.jobs (id, kind, payload, status, attempts, run_after, last_error, created_at, created_by, finished_at) values ('job-test-klar', 'draft_monthly', '{}'::jsonb, 'done', 1, now(), null, now(), null, now())");
  });

  it("sätter bara nyckeln: progressionsavsnittet blir exakt BOTKYRKA_CONFIG:s, konfigurationen validerar och inga bedömningar eller rapporter ändras", async () => {
    const before = await snapshot();
    expect(await run(SQL)).toBeNull();
    const after = await snapshot();
    expect(after.config.progression).toEqual(BOTKYRKA_CONFIG.progression);
    const strip = (c: Record<string, unknown>) => ({ ...c, progression: { ...(c.progression as object), autoApprove: null } });
    expect(strip(after.config)).toEqual(strip(before.config));
    // Validerar med avtalets zod-schema (strikt – den äldre koden utan nyckeln skulle neka här).
    expect(autoApproveOf(OperationalConfigSchema.parse(after.config))).toEqual({ workingDay: 3 });
    // Filen godkänner ingenting själv – det gör rapportjobbet.
    expect(after.reports).toEqual(before.reports);
    expect(after.assessments).toBe(before.assessments);
    // Revisionsloggen: en rad med avtalets id, nyckeln, dagen och beslutets dag – inga namn och inga personuppgifter.
    const added = after.logs.slice(before.logs.length);
    expect(added).toEqual([{
      action: "contract.config_updated", actor_id: "system", entity: "contract", entity_id: "c-bot", contract_id: "c-bot",
      details: { section: "progression.autoApprove", items: 1, workingDay: 3, decision: "2026-12-03" },
    }]);
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen – också med ett AI-utkast i kön", async () => {
    const once = await snapshot();
    expect(await run(SQL)).toBeNull();
    await db.query("insert into public.jobs (id, kind, payload, status, attempts, run_after, last_error, created_at, created_by, finished_at) values ('job-test-ko', 'draft_monthly', '{}'::jsonb, 'queued', 0, now(), null, now(), null, null)");
    expect(await run(SQL)).toBeNull();
    expect(await snapshot()).toEqual(once);
  });
});
