// Den manuella filen supabase/manual/2026-12-aktiviteter-progression-botkyrka.sql (Karims beslut 2026-12-02) på en databas från före
// filen: alla migrationer och testdatat, men utan kopplingen i avtalskonfigurationen. Bevisar att filen sätter samma koppling som
// BOTKYRKA_CONFIG (och att den klarar avtalskonfigurationens zod-schema), att revisionsloggen bara får avsnittet och antalet, att en
// andra körning inte ändrar något och att filen vägrar när kopplingen redan finns med andra värden. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-aktiviteter-progression.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, ContractConfigSchema } from "@/core/config";
import { createMigratedDatabase, loadSeed } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-aktiviteter-progression-botkyrka.sql`;

let db: PGlite;
type Snapshot = { config: unknown; logs: unknown[] };
const snapshot = async (): Promise<Snapshot> => ({
  config: (await db.query<{ v: unknown }>("select config as v from public.contracts where contract_number = '332026110'")).rows[0].v,
  logs: (await db.query("select action, entity, entity_id, contract_id, details from public.audit_log where id like 'log-aktiviteter-2026-12-02-%' order by id")).rows,
});
let first: Snapshot;

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  // Före filen: produktionen före beslutet – ingen koppling.
  await db.exec("update public.contracts set config = config #- '{bonus,stepItemActivities}' where id = 'c-bot'");
  await db.exec(readFileSync(FILE, "utf8"));
  first = await snapshot();
}, 120_000);

describe("supabase/manual/2026-12-aktiviteter-progression-botkyrka.sql", () => {
  it("sätter samma koppling som BOTKYRKA_CONFIG – och avtalskonfigurationen klarar zod-schemat", () => {
    const cfg = first.config as { bonus: { stepItemActivities: unknown } };
    expect(cfg.bonus.stepItemActivities).toEqual(BOTKYRKA_CONFIG.bonus?.stepItemActivities);
    expect(ContractConfigSchema.safeParse(first.config).success).toBe(true);
  });

  it("revisionsloggen får en rad – bara avsnittet, antalet punkter och beslutets datum", () => {
    expect(first.logs).toEqual([
      { action: "contract.config_updated", entity: "contract", entity_id: "c-bot", contract_id: "c-bot", details: { section: "bonus.stepItemActivities", items: 11, decision: "2026-12-02" } },
    ]);
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen", async () => {
    await db.exec(readFileSync(FILE, "utf8"));
    expect(await snapshot()).toEqual(first);
  });

  it("kopplingen från före Branschkännedom (2026-12-02) står kvar utan fel – incitamentsfilen (2026-12-03) uppdaterar den", async () => {
    const earlier = { ...(BOTKYRKA_CONFIG.bonus?.stepItemActivities ?? {}), branschintroduktion: ["Yrkesförberedande träning"], teknisk_kompetens: ["Yrkesförberedande träning"] };
    await db.query("update public.contracts set config = jsonb_set(config, '{bonus,stepItemActivities}', $1::jsonb) where id = 'c-bot'", [JSON.stringify(earlier)]);
    const was = await snapshot();
    await db.exec(readFileSync(FILE, "utf8"));
    expect(await snapshot()).toEqual(was);
    await db.query("update public.contracts set config = jsonb_set(config, '{bonus,stepItemActivities}', $1::jsonb) where id = 'c-bot'", [JSON.stringify(BOTKYRKA_CONFIG.bonus?.stepItemActivities)]);
  });

  it("vägrar när kopplingen redan finns med andra värden – ingenting ändras", async () => {
    await db.exec(`update public.contracts set config = jsonb_set(config, '{bonus,stepItemActivities}', '{"praktik": ["Praktik/APL"]}'::jsonb) where id = 'c-bot'`);
    const changed = await snapshot();
    await expect(db.exec(readFileSync(FILE, "utf8"))).rejects.toThrow(/Fråga Karim/);
    await db.exec("rollback");
    expect(await snapshot()).toEqual(changed);
  });
});
