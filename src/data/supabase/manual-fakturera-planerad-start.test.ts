// Den manuella filen supabase/manual/2026-11-fakturera-fran-planerad-start-botkyrka.sql (Karims beslut 2026-11-25) på en databas
// med alla migrationer och testdatat, men utan nyckeln billing.billFromPlannedStart i Botkyrkaavtalet (läget i produktionen före
// filen). Bevisar att filen bara sätter nyckeln, att konfigurationen då är exakt BOTKYRKA_CONFIG:s faktureringsavsnitt och
// validerar, att revisionsloggen får en rad med bara id:n och nyckeln, att en andra körning inte ändrar något – och att filen
// vägrar när avtalet inte finns exakt en gång. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-fakturera-planerad-start.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, OperationalConfigSchema } from "@/core/config";
import { createMigratedDatabase, loadSeed } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-11-fakturera-fran-planerad-start-botkyrka.sql`;
const SQL = readFileSync(FILE, "utf8");

let db: PGlite;
type Log = { action: string; actor_id: string; entity: string; entity_id: string; contract_id: string; details: Record<string, unknown> };
const snapshot = async () => ({
  config: (await db.query<{ c: Record<string, unknown> }>("select config as c from public.contracts where contract_number = '332026110'")).rows[0].c,
  logs: (await db.query<Log>("select action, actor_id, entity, entity_id, contract_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at, id")).rows,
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
  // Läget i produktionen före filen: avtalet har inte nyckeln (testdatat har BOTKYRKA_CONFIG med nyckeln påslagen).
  await db.exec("update public.contracts set config = config #- '{billing,billFromPlannedStart}' where contract_number = '332026110'");
}, 120_000);

describe("supabase/manual/2026-11-fakturera-fran-planerad-start-botkyrka.sql", () => {
  it("vägrar när avtalet inte finns exakt en gång – ingenting ändras", async () => {
    const before = await snapshot();
    await db.exec("update public.contracts set contract_number = '332026110-x' where contract_number = '332026110'");
    expect(await run(SQL)).toMatch(/Hittar inte exakt ett avtal/);
    await db.exec("update public.contracts set contract_number = '332026110' where contract_number = '332026110-x'");
    expect(await snapshot()).toEqual(before);
    expect((before.config.billing as Record<string, unknown>).billFromPlannedStart).toBeUndefined();
  });

  it("sätter bara nyckeln: faktureringsavsnittet blir exakt BOTKYRKA_CONFIG:s och konfigurationen validerar", async () => {
    const before = await snapshot();
    expect(await run(SQL)).toBeNull();
    const after = await snapshot();
    expect(after.config.billing).toEqual(BOTKYRKA_CONFIG.billing);
    // Inget annat i konfigurationen ändras.
    const strip = (c: Record<string, unknown>) => ({ ...c, billing: { ...(c.billing as object), billFromPlannedStart: null } });
    expect(strip(after.config)).toEqual(strip(before.config));
    // Validerar med avtalets zod-schema (strikt – den äldre koden utan nyckeln skulle neka här).
    expect(OperationalConfigSchema.parse(after.config).billing.billFromPlannedStart).toBe(true);
    // Revisionsloggen: en rad med avtalets id, nyckeln och beslutets dag – inga namn och inga personuppgifter.
    const added = after.logs.slice(before.logs.length);
    expect(added).toEqual([{
      action: "contract.config_updated", actor_id: "system", entity: "contract", entity_id: "c-bot", contract_id: "c-bot",
      details: { section: "billing.billFromPlannedStart", items: 1, decision: "2026-11-25" },
    }]);
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen", async () => {
    const once = await snapshot();
    expect(await run(SQL)).toBeNull();
    expect(await snapshot()).toEqual(once);
  });
});
