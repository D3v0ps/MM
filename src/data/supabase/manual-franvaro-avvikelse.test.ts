// Den manuella filen supabase/manual/2026-11-franvaro-avvikelse-botkyrka.sql (Karims beslut 2026-11-25) på en databas från före
// filen: alla migrationer och testdatat, men utan regeln i avtalskonfigurationen. Bevisar att filen sätter regeln (samma som
// BOTKYRKA_CONFIG), att konfigurationen fortfarande går igenom avtalets zod-schema, att revisionsloggen bara får nyckeln och
// beslutets datum, att en andra körning inte ändrar något, att filen vägrar utan 0045 och utan exakt ett avtal, och att
// återställningen i DRIFT.md tar bort nyckeln. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-franvaro-avvikelse.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, parseContractConfig } from "@/core/config";
import { invalidAbsenceRule } from "@/core/deviations";
import { createMigratedDatabase, loadSeed, migrationFiles, SUPABASE_STUB_SQL } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-11-franvaro-avvikelse-botkyrka.sql`;
const ROLLBACK = "update public.contracts set config = config #- '{attendance,invalidAbsenceDeviation}' where contract_number = '332026110'";

let db: PGlite;
type Snapshot = { config: unknown; logs: unknown[] };
const snapshot = async (d: PGlite = db): Promise<Snapshot> => ({
  config: (await d.query<{ v: unknown }>("select config as v from public.contracts where contract_number = '332026110'")).rows[0].v,
  logs: (await d.query("select id, action, entity, entity_id, contract_id, actor_id, details from public.audit_log where id like 'log-franvaro-2026-11-25-%' order by id")).rows,
});
let first: Snapshot;

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  // Före filen: avtalet utan regeln (som produktionen efter 0045 och koden).
  await db.exec(ROLLBACK);
  expect(invalidAbsenceRule((await snapshot()).config as never)).toBeNull();
  await db.exec(readFileSync(FILE, "utf8"));
  first = await snapshot();
}, 120_000);

describe("supabase/manual/2026-11-franvaro-avvikelse-botkyrka.sql", () => {
  it("sätter regeln till samma som BOTKYRKA_CONFIG – och konfigurationen går igenom avtalets schema", () => {
    const cfg = parseContractConfig(first.config);
    expect(invalidAbsenceRule(cfg)).toEqual(BOTKYRKA_CONFIG.attendance.invalidAbsenceDeviation);
    expect(invalidAbsenceRule(cfg)).toEqual({ percentAbove: 20, minSessions: 5 });
    // Resten av avsnittet är orört.
    expect((first.config as { attendance: { repeatedAbsenceRule: unknown } }).attendance.repeatedAbsenceRule).toEqual(BOTKYRKA_CONFIG.attendance.repeatedAbsenceRule);
  });

  it("revisionsloggen får en rad – bara nyckeln och beslutets datum", () => {
    expect(first.logs).toHaveLength(1);
    expect(first.logs[0]).toMatchObject({ action: "contract.config_updated", entity: "contract", entity_id: "c-bot", contract_id: "c-bot", actor_id: "system" });
    expect((first.logs[0] as { details: unknown }).details).toEqual({ section: "attendance.invalidAbsenceDeviation", decision: "2026-11-25" });
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen", async () => {
    await db.exec(readFileSync(FILE, "utf8"));
    expect(await snapshot()).toEqual(first);
  });

  it("återställningen i DRIFT.md tar bort nyckeln – regeln är avstängd och konfigurationen går igenom schemat", async () => {
    const other = await createMigratedDatabase();
    await loadSeed(other);
    await other.exec(readFileSync(FILE, "utf8"));
    await other.exec(ROLLBACK);
    const cfg = parseContractConfig((await snapshot(other)).config);
    expect(invalidAbsenceRule(cfg)).toBeNull();
    await other.close();
  }, 120_000);

  it("vägrar utan migration 0045 – ingenting ändras", async () => {
    const fresh = new PGlite();
    await fresh.waitReady;
    await fresh.exec(SUPABASE_STUB_SQL);
    for (const f of migrationFiles().filter((x) => !x.endsWith("0045_avvikelsetyp.sql"))) await fresh.exec(readFileSync(f, "utf8"));
    await expect(fresh.exec(readFileSync(FILE, "utf8"))).rejects.toThrow(/0045/);
    await fresh.close();
  }, 120_000);

  it("vägrar utan exakt ett avtal med avtalsnumret – ingenting ändras", async () => {
    const other = await createMigratedDatabase();
    await expect(other.exec(readFileSync(FILE, "utf8"))).rejects.toThrow(/exakt ett avtal/);
    await other.exec("rollback");
    expect((await other.query("select id from public.audit_log where id like 'log-franvaro-2026-11-25-%'")).rows).toEqual([]);
    await other.close();
  }, 120_000);
});
