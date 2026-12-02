// Migrationen 0050 (delmålen vid start syns inte för kommunen, Karims beslut 2026-12-02). Kör migrationerna före 0050 och sedan
// 0050 (och eventuella senare) – samma ordning som i driften. Bevisar att kommunens version av avtalet (mm.customer_safe_config)
// före migrationen hade delmålen vid start och efter inte har dem, att allt annat i kommunens version är som förut (målen och
// mottagarna för KPI-varningarna, vitena och bonusens tak tas bort som i 0026 och 0039), att ett avtal utan nyckeln ger exakt samma
// svar som före, och att en andra körning inte ändrar något. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/migration-0050.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, customerSafeConfig } from "@/core/config";
import { migrationFiles, SUPABASE_STUB_SQL } from "./pglite";

const MIGRATION = "0050_delmal_vid_start.sql";

let db: PGlite;
let failure: string | null = null;
const safe = async (cfg: unknown): Promise<Record<string, unknown>> =>
  (await db.query<{ v: Record<string, unknown> }>("select mm.customer_safe_config($1::jsonb) as v", [JSON.stringify(cfg)])).rows[0].v;
/** Testdatats avtal utan delmålen vid start (som produktionen före avtalskonfigurationen). */
const { goalsAchievedAtStart: _drop, ...progressionWithout } = BOTKYRKA_CONFIG.progression;
void _drop;
const WITHOUT = { ...BOTKYRKA_CONFIG, progression: progressionWithout };
let before: { with: Record<string, unknown>; without: Record<string, unknown> } | null = null;

beforeAll(async () => {
  const files = migrationFiles();
  const at = files.findIndex((f) => f.endsWith(MIGRATION));
  expect(at).toBeGreaterThan(0);
  db = new PGlite();
  await db.waitReady;
  await db.exec(SUPABASE_STUB_SQL);
  for (const f of files.slice(0, at)) await db.exec(readFileSync(f, "utf8"));
  before = { with: await safe(BOTKYRKA_CONFIG), without: await safe(WITHOUT) };
  try {
    for (const f of files.slice(at)) await db.exec(readFileSync(f, "utf8"));
  } catch (e) {
    failure = (e as Error).message;
  }
}, 120_000);

describe(`migrationen ${MIGRATION}`, () => {
  it("går igenom – före migrationen såg kommunen delmålen vid start i avtalet", () => {
    expect(failure).toBeNull();
    expect((before!.with.progression as Record<string, unknown>).goalsAchievedAtStart).toEqual(["pg-c-bot-10", "pg-c-bot-20", "pg-c-bot-21"]);
  });

  it("kommunens version saknar delmålen vid start – och är exakt customerSafeConfig i koden", async () => {
    const got = await safe(BOTKYRKA_CONFIG);
    expect(got.progression).not.toHaveProperty("goalsAchievedAtStart");
    expect(JSON.stringify(got)).not.toMatch(/pg-c-bot|goalsAchievedAtStart|capOre|internalTarget|belowInternal/);
    expect(got).toEqual(JSON.parse(JSON.stringify(customerSafeConfig(BOTKYRKA_CONFIG))));
    // Allt annat som före: bara nyckeln är borta.
    const { progression: p, ...rest } = got;
    const { progression: bp, ...beforeRest } = before!.with;
    expect(rest).toEqual(beforeRest);
    const { goalsAchievedAtStart: _g, ...bpRest } = bp as Record<string, unknown>;
    void _g;
    expect(p).toEqual(bpRest);
  });

  it("ett avtal utan nyckeln och ett avtal i utkast utan progression ger samma svar som före", async () => {
    expect(await safe(WITHOUT)).toEqual(before!.without);
    expect(await safe({ casePrefix: "NY", dataRole: "processor" })).toEqual({ casePrefix: "NY", dataRole: "processor" });
    expect(await safe({ casePrefix: "NY", dataRole: "processor", progression: "x" })).toEqual({ casePrefix: "NY", dataRole: "processor", progression: "x" });
  });

  it("en andra körning ändrar ingenting – och lås- och tidsgränsen är återställda efteråt", async () => {
    const file = migrationFiles().find((f) => f.endsWith(MIGRATION))!;
    const first = await safe(BOTKYRKA_CONFIG);
    await db.exec(readFileSync(file, "utf8"));
    expect(await safe(BOTKYRKA_CONFIG)).toEqual(first);
    const setting = async (name: string) => (await db.query<{ v: string }>(`select current_setting('${name}') as v`)).rows[0].v;
    expect([await setting("lock_timeout"), await setting("statement_timeout")]).toEqual(["0", "0"]);
  });
});
