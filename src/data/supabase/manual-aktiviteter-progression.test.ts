// Den manuella filen supabase/manual/2026-12-aktiviteter-progression-botkyrka.sql är ersatt (Karims beslut 2026-12-03, G2 – svaret på
// SPEC §13 fråga 43: "Nej, delmålet räcker"). Bevisar att den alltid vägrar och att ingenting ändras – avtalskonfigurationen och
// revisionsloggen är som före körningen. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-aktiviteter-progression.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, loadSeed } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-aktiviteter-progression-botkyrka.sql`;

let db: PGlite;
const snapshot = async () => ({
  config: (await db.query<{ v: unknown }>("select config as v from public.contracts where contract_number = '332026110'")).rows[0].v,
  logs: (await db.query<{ n: number }>("select count(*)::int as n from public.audit_log")).rows[0].n,
});

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
}, 120_000);

describe("supabase/manual/2026-12-aktiviteter-progression-botkyrka.sql (ersatt)", () => {
  it("vägrar alltid – med eller utan koppling i avtalet – och ingenting ändras", async () => {
    for (const setup of [
      "update public.contracts set config = config #- '{bonus,stepItemActivities}' where id = 'c-bot'",
      `update public.contracts set config = jsonb_set(config, '{bonus,stepItemActivities}', '{"praktik": ["Praktik/APL"]}'::jsonb) where id = 'c-bot'`,
    ]) {
      await db.exec(setup);
      const was = await snapshot();
      await expect(db.exec(readFileSync(FILE, "utf8"))).rejects.toThrow(/ersatt av Karims beslut 2026-12-03/);
      expect(await snapshot()).toEqual(was);
    }
  });
});
