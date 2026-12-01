// Den manuella filen supabase/manual/2026-11-kommundelar-botkyrka.sql (Karims beslut 2026-11-25) på en databas från före beslutet:
// alla migrationer och testdatat, men utan avsnittet districts och utan statistics.ageGroups i avtalet. Bevisar att filen sätter
// samma kommundelar och åldersgrupper som BOTKYRKA_CONFIG, behåller statistics.onRequestMaxPerYear och free, att revisionsloggen
// bara får avsnitten och antal, att en andra körning inte ändrar något, att en ändring för hand återställs med en ny loggrad och att
// filen stoppar utan migration 0046. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-kommundelar.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, parseContractConfig } from "@/core/config";
import { createMigratedDatabase, loadSeed } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-11-kommundelar-botkyrka.sql`;
const sql = () => readFileSync(FILE, "utf8");

let db: PGlite;
type Snapshot = { districts: unknown; statistics: unknown; config: unknown; logs: { id: string; action: string; entity: string; entity_id: string; details: Record<string, unknown> }[] };
const snapshot = async (): Promise<Snapshot> => {
  const c = (await db.query<{ districts: unknown; statistics: unknown; config: unknown }>("select config->'districts' as districts, config->'statistics' as statistics, config from public.contracts where contract_number = '332026110'")).rows[0];
  return { ...c, logs: (await db.query<Snapshot["logs"][number]>("select id, action, entity, entity_id, details from public.audit_log where id like 'log-kommundelar-2026-11-25-%' order by id")).rows };
};
let first: Snapshot;

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  // Före beslutet: inga kommundelar och inga åldersgrupper (testdatat har dem redan – BOTKYRKA_CONFIG).
  await db.exec(`update public.contracts set config = (config - 'districts') #- '{statistics,ageGroups}' where contract_number = '332026110'`);
  await db.exec(sql());
  first = await snapshot();
}, 120_000);

describe("supabase/manual/2026-11-kommundelar-botkyrka.sql", () => {
  it("sätter kommundelarna och åldersgrupperna till samma som BOTKYRKA_CONFIG – onRequestMaxPerYear och free står kvar", () => {
    expect(first.districts).toEqual(JSON.parse(JSON.stringify(BOTKYRKA_CONFIG.districts)));
    expect(first.statistics).toEqual(JSON.parse(JSON.stringify(BOTKYRKA_CONFIG.statistics)));
    expect(first.statistics).toMatchObject({ onRequestMaxPerYear: 2, free: true });
    // Avtalet validerar med appens schema (zod) efter filen.
    expect(() => parseContractConfig(first.config)).not.toThrow();
  });

  it("revisionsloggen: en rad med avsnitten och antal – inga namn", () => {
    expect(first.logs).toHaveLength(1);
    expect(first.logs[0]).toMatchObject({ action: "contract.config_updated", entity: "contract", entity_id: "c-bot" });
    expect(first.logs[0].details).toEqual({ section: "districts, statistics.ageGroups", regions: 3, items: 10, ageGroups: 6, decision: "2026-11-25" });
    expect(JSON.stringify(first.logs)).not.toMatch(/Alby|Fittja|Botkyrka|18–24/);
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen", async () => {
    await db.exec(sql());
    expect(await snapshot()).toEqual(first);
  });

  it("en ändring för hand återställs – med en ny rad i loggen", async () => {
    await db.exec(`update public.contracts set config = jsonb_set(config, '{districts,regions,0,label}', '"Norr"') where contract_number = '332026110'`);
    await db.exec(sql());
    const after = await snapshot();
    expect(after.districts).toEqual(first.districts);
    expect(after.logs).toHaveLength(2);
  });

  it("stoppar om migration 0046 saknas – ingenting ändras", async () => {
    const before = await snapshot();
    await db.exec("begin; alter table public.cases drop column home_district cascade;");
    let message = "";
    try {
      await db.exec(sql().replace(/^begin;$/m, "").replace(/^commit;$/m, ""));
    } catch (e) {
      message = (e as Error).message;
    }
    await db.exec("rollback");
    expect(message).toMatch(/Migration 0046/);
    expect(await snapshot()).toEqual(before);
  });
});
