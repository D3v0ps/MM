// Den manuella filen supabase/manual/2026-12-puls-kvalitet-botkyrka.sql (Karims beslut 2026-11-25) på en databas med alla
// migrationer och testdatat, men utan Puls & kvalitetsmätningens nycklar i avtalet (läget i produktionen före filen). Bevisar att
// filen sätter skalan, utskicket 2026-12 och etiketten – samma värden som BOTKYRKA_CONFIG –, lämnar andra utskick orörda, vägrar
// ett överlappande utskick, skriver en rad i revisionsloggen med bara nycklar och id:n, och att en andra körning inte ändrar något.
// Bara påhittade uppgifter. Kör: npx vitest run src/data/supabase/manual-puls-kvalitet.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, parseContractConfig } from "@/core/config";
import { createMigratedDatabase, loadSeed } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-puls-kvalitet-botkyrka.sql`;
const SQL = readFileSync(FILE, "utf8");

let db: PGlite;
type Snapshot = { config: Record<string, unknown> & { pulse: Record<string, unknown>; kpis: { key: string; label?: string }[] }; logs: { action: string; actor_id: string; entity: string; entity_id: string; contract_id: string; details: unknown }[] };
const snapshot = async (): Promise<Snapshot> => ({
  config: (await db.query<{ c: Snapshot["config"] }>("select config as c from public.contracts where contract_number = '332026110'")).rows[0].c,
  logs: (await db.query<Snapshot["logs"][number]>(
    "select action, actor_id, entity, entity_id, contract_id, details from public.audit_log where id like 'log-puls-kvalitet-%' order by occurred_at, id",
  )).rows,
});
/** Kör filen; ett fel lämnar transaktionen öppen (begin … commit i filen) – den rullas tillbaka, som SQL Editor gör. */
async function run(sql = SQL): Promise<string | null> {
  try {
    await db.exec(sql);
    return null;
  } catch (e) {
    await db.exec("rollback");
    return (e as Error).message;
  }
}
const BEFORE = `update public.contracts
  set config = jsonb_set(config #- '{pulse,scaleMax}' #- '{pulse,satisfiedFrom}' #- '{pulse,campaigns}', '{kpis}',
    (select jsonb_agg(case when k->>'key' = 'nojdhet' then k || '{"label": "Nöjdhet (andel 4–5)"}'::jsonb else k end order by n) from jsonb_array_elements(config->'kpis') with ordinality t(k, n)))
  where contract_number = '332026110'`;

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  // Läget i produktionen före filen: inga nya nycklar i pulse och den äldre etiketten.
  await db.exec(BEFORE);
}, 120_000);

describe("supabase/manual/2026-12-puls-kvalitet-botkyrka.sql", () => {
  it("före filen: inga nya nycklar", async () => {
    const s = await snapshot();
    expect(Object.keys(s.config.pulse).sort()).toEqual(["languages", "minNForAggregate", "occasions", "periodicEveryDays"]);
    expect(s.config.kpis.find((k) => k.key === "nojdhet")?.label).toBe("Nöjdhet (andel 4–5)");
  });

  it("sätter skalan, utskicket 2026-12 och etiketten – samma som BOTKYRKA_CONFIG – och skriver en rad i revisionsloggen", async () => {
    expect(await run()).toBeNull();
    const s = await snapshot();
    expect(s.config.pulse).toEqual(BOTKYRKA_CONFIG.pulse);
    expect(s.config.kpis).toEqual(BOTKYRKA_CONFIG.kpis);
    // Hela avtalet är giltigt för den nya koden.
    expect(() => parseContractConfig(s.config)).not.toThrow();
    expect(s.logs).toEqual([{ action: "contract.config_updated", actor_id: "system", entity: "contract", entity_id: "c-bot", contract_id: "c-bot", details: { section: "pulse", key: "2026-12", decision: "2026-11-25" } }]);
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen", async () => {
    const first = await snapshot();
    expect(await run()).toBeNull();
    expect(await snapshot()).toEqual(first);
    // Inställningarna för lås och tid gäller bara körningen (set local).
    expect((await db.query<{ a: string; b: string }>("select current_setting('lock_timeout') as a, current_setting('statement_timeout') as b")).rows[0]).toEqual({ a: "0", b: "0" });
  });

  it("ersätter ett ändrat utskick 2026-12 och lämnar andra utskick orörda", async () => {
    await db.exec(`update public.contracts set config = jsonb_set(config, '{pulse,campaigns}',
      '[{"key": "2026-12", "sendOn": "2026-12-15", "validThrough": "2027-01-10"}, {"key": "2027-03", "sendOn": "2027-03-01", "validThrough": "2027-03-14"}]'::jsonb)
      where contract_number = '332026110'`);
    expect(await run()).toBeNull();
    const s = await snapshot();
    expect(s.config.pulse.campaigns).toEqual([...BOTKYRKA_CONFIG.pulse.campaigns!, { key: "2027-03", sendOn: "2027-03-01", validThrough: "2027-03-14" }]);
    expect(s.logs).toHaveLength(2);
    expect(JSON.stringify(s.logs)).not.toMatch(/@|BOT-|case-/);
  });

  it("vägrar ett annat utskick som överlappar 14 december – 3 januari – ingenting ändras", async () => {
    await db.exec(`update public.contracts set config = jsonb_set(config, '{pulse,campaigns}',
      (config->'pulse'->'campaigns') || '[{"key": "2027-01", "sendOn": "2027-01-02", "validThrough": "2027-01-20"}]'::jsonb)
      where contract_number = '332026110'`);
    const before = await snapshot();
    expect(await run()).toMatch(/överlappar 14 december – 3 januari/);
    expect(await snapshot()).toEqual(before);
    await db.exec(`update public.contracts set config = jsonb_set(config, '{pulse,campaigns}',
      (select jsonb_agg(c) from jsonb_array_elements(config->'pulse'->'campaigns') c where c->>'key' <> '2027-01'))
      where contract_number = '332026110'`);
  });

  it("vägrar när avtalet inte finns exakt en gång", async () => {
    await db.exec("update public.contracts set contract_number = '332026110-x' where contract_number = '332026110'");
    expect(await run()).toMatch(/Hittar inte exakt ett avtal med avtalsnummer 332026110/);
    await db.exec("update public.contracts set contract_number = '332026110' where contract_number = '332026110-x'");
  });
});
