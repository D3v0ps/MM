// Den manuella filen supabase/manual/2026-12-kontaktlista-telavox-botkyrka.sql (Karims beslut 2026-12-09) på en databas med alla
// migrationer och testdatat – där Botkyrkaavtalet saknar nyckeln participantContacts, som i produktionen (testdatats
// BOTKYRKA_CONFIG har den aldrig, så att prototypen och testmiljön aldrig visar SMS via Telavox). Bevisar att filen bara sätter
// nyckeln, att konfigurationen då validerar med avtalets zod-schema och slår på SMS via Telavox, att revisionsloggen får en rad med
// bara avtalets id, nyckeln och beslutets dag, att en andra körning inte ändrar något – och att filen vägrar när avtalet inte finns
// exakt en gång och när nyckeln redan har ett annat värde. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-kontaktlista-telavox.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, OperationalConfigSchema, telavoxSmsOn } from "@/core/config";
import { createMigratedDatabase, loadSeed } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-kontaktlista-telavox-botkyrka.sql`;
const SQL = readFileSync(FILE, "utf8");

let db: PGlite;
type Log = { action: string; actor_id: string; entity: string; entity_id: string; contract_id: string; details: Record<string, unknown> };
const snapshot = async () => ({
  config: (await db.query<{ c: Record<string, unknown> }>("select config as c from public.contracts where contract_number = '332026110'")).rows[0]?.c,
  logs: (await db.query<Log>("select action, actor_id, entity, entity_id, contract_id, details from public.audit_log where id like 'log-kontaktlista-telavox-%' order by occurred_at, id")).rows,
  others: (await db.query<{ h: string }>("select md5(string_agg(id || config::text, ',' order by id)) as h from public.contracts where contract_number is distinct from '332026110'")).rows[0].h,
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
}, 120_000);

describe("supabase/manual/2026-12-kontaktlista-telavox-botkyrka.sql", () => {
  it("före filen: testdatat och produktionen saknar nyckeln – konfigurationen validerar och SMS via Telavox är avstängt", async () => {
    expect("participantContacts" in BOTKYRKA_CONFIG).toBe(false);
    const { config } = await snapshot();
    expect(config.participantContacts).toBeUndefined();
    expect(telavoxSmsOn(OperationalConfigSchema.parse(config))).toBe(false);
  });

  it("vägrar när avtalet inte finns exakt en gång – ingenting ändras", async () => {
    await db.exec("update public.contracts set contract_number = '332026110-x' where contract_number = '332026110'");
    expect(await run(SQL)).toMatch(/Hittar inte exakt ett avtal/);
    await db.exec("update public.contracts set contract_number = '332026110' where contract_number = '332026110-x'");
    const { config, logs } = await snapshot();
    expect(config.participantContacts).toBeUndefined();
    expect(logs).toEqual([]);
  });

  it("vägrar när avtalet redan har ett annat värde (avstängt eller ändrat) – ingenting ändras", async () => {
    for (const value of ['{"telavoxSms": false}', '{"telavoxSms": "ja"}', "{}"]) {
      await db.exec(`update public.contracts set config = jsonb_set(config, '{participantContacts}', '${value}'::jsonb) where contract_number = '332026110'`);
      const before = await snapshot();
      expect(await run(SQL), value).toMatch(/redan ett annat värde/);
      expect(await snapshot(), value).toEqual(before);
    }
    await db.exec("update public.contracts set config = config - 'participantContacts' where contract_number = '332026110'");
  });

  it("sätter bara nyckeln: konfigurationen validerar, SMS via Telavox är påslaget och revisionsloggen får en rad utan personuppgifter", async () => {
    const before = await snapshot();
    expect(await run(SQL)).toBeNull();
    const after = await snapshot();
    expect(after.config.participantContacts).toEqual({ telavoxSms: true });
    const { participantContacts: _p, ...rest } = after.config;
    void _p;
    expect(rest).toEqual(before.config);
    expect(after.others).toBe(before.others);
    // Validerar med avtalets zod-schema (strikt – den äldre koden utan nyckeln skulle neka här).
    expect(telavoxSmsOn(OperationalConfigSchema.parse(after.config))).toBe(true);
    expect(after.logs).toEqual([{
      action: "contract.config_updated", actor_id: "system", entity: "contract", entity_id: "c-bot", contract_id: "c-bot",
      details: { section: "participantContacts.telavoxSms", items: 1, decision: "2026-12-09" },
    }]);
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen", async () => {
    const once = await snapshot();
    expect(await run(SQL)).toBeNull();
    expect(await snapshot()).toEqual(once);
  });

  it("återställningen i filens kommentar tar bort nyckeln – konfigurationen validerar som före filen", async () => {
    await db.exec("update public.contracts set config = config - 'participantContacts' where contract_number = '332026110'");
    const { config } = await snapshot();
    expect(config.participantContacts).toBeUndefined();
    expect(telavoxSmsOn(OperationalConfigSchema.parse(config))).toBe(false);
  });
});
