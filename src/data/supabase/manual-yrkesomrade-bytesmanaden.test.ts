// Den manuella filen supabase/manual/2026-12-yrkesomrade-bytesmanaden-botkyrka.sql (Karims beslut 2026-12-02) på en databas med
// alla migrationer och testdatat, men utan nyckeln billing.areaChangeFrom i Botkyrkaavtalet (läget i produktionen efter 0049 och
// koden, före filen). Bevisar att filen bara sätter nyckeln, att konfigurationen då är exakt BOTKYRKA_CONFIG:s faktureringsavsnitt
// och validerar, att bytena av yrkesområde inte räknas om (värdet är standarden), att revisionsloggen får en rad med bara id:n och
// nyckeln, att en andra körning inte ändrar något – och att filen vägrar utan 0049, när avtalet inte finns exakt en gång och när
// avtalet redan har en annan regel. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-yrkesomrade-bytesmanaden.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, OperationalConfigSchema } from "@/core/config";
import { createMigratedDatabase, loadSeed } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-yrkesomrade-bytesmanaden-botkyrka.sql`;
const SQL = readFileSync(FILE, "utf8");

let db: PGlite;
type Log = { action: string; actor_id: string; entity: string; entity_id: string; contract_id: string; details: Record<string, unknown> };
const snapshot = async () => ({
  config: (await db.query<{ c: Record<string, unknown> }>("select config as c from public.contracts where contract_number = '332026110'")).rows[0].c,
  logs: (await db.query<Log>("select action, actor_id, entity, entity_id, contract_id, details from public.audit_log where action in ('contract.config_updated', 'case.area_change_recomputed') order by occurred_at, id")).rows,
  changes: (await db.query("select id, case_id, seq, from_area, to_area, effective_month, changed_at from public.case_area_changes order by id")).rows,
  rule: (await db.query<{ m: string }>("select mm.area_change_effective_month('c-bot', '2026-12-01 00:30+01') as m")).rows[0].m,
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
  // Läget i produktionen före filen: avtalet har inte nyckeln (testdatat har BOTKYRKA_CONFIG med "change_month").
  await db.exec("update public.contracts set config = config #- '{billing,areaChangeFrom}' where contract_number = '332026110'");
}, 120_000);

describe("supabase/manual/2026-12-yrkesomrade-bytesmanaden-botkyrka.sql", () => {
  it("vägrar utan 0049 – ingenting ändras", async () => {
    const before = await snapshot();
    await db.exec("alter function mm.area_change_effective_month(text, timestamptz) rename to area_change_effective_month_x");
    expect(await run(SQL)).toMatch(/Migration 0049/);
    await db.exec("alter function mm.area_change_effective_month_x(text, timestamptz) rename to area_change_effective_month");
    expect(await snapshot()).toEqual(before);
    expect((before.config.billing as Record<string, unknown>).areaChangeFrom).toBeUndefined();
  });

  it("vägrar när avtalet inte finns exakt en gång – ingenting ändras", async () => {
    const before = await snapshot();
    await db.exec("update public.contracts set contract_number = '332026110-x' where contract_number = '332026110'");
    expect(await run(SQL)).toMatch(/Hittar inte exakt ett avtal/);
    await db.exec("update public.contracts set contract_number = '332026110' where contract_number = '332026110-x'");
    expect(await snapshot()).toEqual(before);
  });

  it("vägrar när avtalet redan har en annan regel – ingenting ändras", async () => {
    await db.exec(`update public.contracts set config = jsonb_set(config, '{billing,areaChangeFrom}', '"next_month"') where contract_number = '332026110'`);
    const before = await snapshot();
    expect(await run(SQL)).toMatch(/redan en annan regel/);
    expect(await snapshot()).toEqual(before);
    await db.exec("update public.contracts set config = config #- '{billing,areaChangeFrom}' where contract_number = '332026110'");
  });

  it("sätter bara nyckeln: faktureringsavsnittet blir exakt BOTKYRKA_CONFIG:s, konfigurationen validerar och bytena räknas inte om", async () => {
    const before = await snapshot();
    expect(before.rule).toBe("2026-12");
    expect(before.changes.length).toBeGreaterThan(0);
    expect(await run(SQL)).toBeNull();
    const after = await snapshot();
    expect(after.config.billing).toEqual(BOTKYRKA_CONFIG.billing);
    // Inget annat i konfigurationen ändras.
    const strip = (c: Record<string, unknown>) => ({ ...c, billing: { ...(c.billing as object), areaChangeFrom: null } });
    expect(strip(after.config)).toEqual(strip(before.config));
    // Validerar med avtalets zod-schema (strikt – den äldre koden utan nyckeln skulle neka här).
    expect(OperationalConfigSchema.parse(after.config).billing.areaChangeFrom).toBe("change_month");
    // Samma regel som standarden: bytena och databasens månad är som förut.
    expect(after.changes).toEqual(before.changes);
    expect(after.rule).toBe("2026-12");
    // Revisionsloggen: en rad med avtalets id, nyckeln och beslutets dag – inga namn, inga personuppgifter och ingen omräkning.
    const added = after.logs.slice(before.logs.length);
    expect(added).toEqual([{
      action: "contract.config_updated", actor_id: "system", entity: "contract", entity_id: "c-bot", contract_id: "c-bot",
      details: { section: "billing.areaChangeFrom", items: 1, decision: "2026-12-02" },
    }]);
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen", async () => {
    const once = await snapshot();
    expect(await run(SQL)).toBeNull();
    expect(await snapshot()).toEqual(once);
  });
});
