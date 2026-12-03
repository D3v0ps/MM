// Den manuella filen supabase/manual/2026-12-incitamentsmodellen-faktura-botkyrka.sql (Karims beslut 2026-12-03 och 2026-12-02,
// samordnarens standard för SPEC §13 fråga 43) på en databas från före filen: alla migrationer och testdatat, med avsnittet bonus som i
// produktionen före beslutet – egen bonusfaktura, ingen invoiceOn, step1Evidence eller eventActivities, och kopplingen från 2026-12-02
// (eller ingen koppling). Bevisar att filen sätter samma avsnitt som BOTKYRKA_CONFIG (och att avtalskonfigurationen klarar zod-schemat),
// att revisionsloggen bara får nycklarna och beslutets datum, att en andra körning inte ändrar något, att filen vägrar utan migration
// 0056, när en nyckel redan har andra värden och när en bonusfaktura är godkänd men inte skapad – och att bonusfilen
// (2026-11-bonus-botkyrka.sql) kan köras igen efteråt utan att ändra något. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/manual-incitamentsmodellen-faktura.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, ContractConfigSchema } from "@/core/config";
import { createMigratedDatabase, loadSeed, loadSeedForExistingTables, migrationFiles, SUPABASE_STUB_SQL } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-incitamentsmodellen-faktura-botkyrka.sql`;
const BONUS_FILE = `${process.cwd()}/supabase/manual/2026-11-bonus-botkyrka.sql`;
const ACTIVITIES_FILE = `${process.cwd()}/supabase/manual/2026-12-aktiviteter-progression-botkyrka.sql`;

/** Kopplingen från Karims beslut 2026-12-02 (aktivitetsfilen före 2026-12-03). */
const EARLIER_STEP_ITEMS = {
  individuell_plan: ["Kartläggning och individuell planering"], ansokningshandlingar: ["CV och ansökningar"], branschintroduktion: ["Yrkesförberedande träning"],
  arbetsgivarnara: ["Studiebesök och arbetsplatsbesök", "Matchning mot arbetsgivare"], praktik: ["Praktik/APL"], validering: ["Vägledning om studier och validering"],
  utbildning: ["Vägledning om studier och validering"], jobbspar: ["Vägledning om studier och validering"], branschintyg: ["Yrkesspecifika moment"],
  arbetsintervju: ["Intervjuträning", "Matchning mot arbetsgivare"], teknisk_kompetens: ["Yrkesförberedande träning"],
};
/** Avsnittet bonus som i produktionen före beslutet 2026-12-03 – BOTKYRKA_CONFIG utan de nya nycklarna. */
const before = (stepItems: unknown | null) => {
  const { invoiceOn: _a, step1Evidence: _b, eventActivities: _c, stepItemActivities: _d, ...rest } = JSON.parse(JSON.stringify(BOTKYRKA_CONFIG.bonus)) as Record<string, unknown>;
  void _a;
  void _b;
  void _c;
  void _d;
  return { ...rest, separateInvoice: true, ...(stepItems ? { stepItemActivities: stepItems } : {}) };
};
const setBonus = (db: PGlite, bonus: unknown) => db.query("update public.contracts set config = jsonb_set(config, '{bonus}', $1::jsonb) where id = 'c-bot'", [JSON.stringify(bonus)]);

type Snapshot = { config: Record<string, unknown>; logs: unknown[] };
const snapshot = async (db: PGlite): Promise<Snapshot> => ({
  config: (await db.query<{ v: Record<string, unknown> }>("select config as v from public.contracts where contract_number = '332026110'")).rows[0].v,
  logs: (await db.query("select action, entity, entity_id, contract_id, details from public.audit_log where id like 'log-incitament-2026-12-03-%' order by id")).rows,
});
const run = (db: PGlite) => db.exec(readFileSync(FILE, "utf8"));
/** Kör filen och väntar ett fel; transaktionen rullas tillbaka (PGlite lämnar den öppen efter felet). */
const refused = async (db: PGlite): Promise<string> => {
  let message = "";
  try {
    await run(db);
  } catch (e) {
    message = (e as Error).message;
  }
  await db.exec("rollback");
  return message;
};

let db: PGlite;
let first: Snapshot;
let invoicesBefore: unknown[];
const invoices = async () => (await db.query("select id, status, kind from public.invoice_drafts order by id")).rows.concat((await db.query("select count(*)::int as lines from public.invoice_lines")).rows);

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  // Produktionen före filen: kopplingen från 2026-12-02 och egen bonusfaktura.
  await setBonus(db, before(EARLIER_STEP_ITEMS));
  invoicesBefore = await invoices();
  await run(db);
  first = await snapshot(db);
}, 120_000);

describe("supabase/manual/2026-12-incitamentsmodellen-faktura-botkyrka.sql", () => {
  it("sätter avsnittet bonus som BOTKYRKA_CONFIG: faktureras när anspråket skickas, på månadens faktura, kartläggningen och en månadsbedömning, Branschkännedom och händelsernas aktiviteter", () => {
    const bonus = first.config.bonus as Record<string, unknown>;
    expect(bonus).toEqual(JSON.parse(JSON.stringify(BOTKYRKA_CONFIG.bonus)));
    expect([bonus.invoiceOn, bonus.separateInvoice, bonus.step1Evidence]).toEqual(["submitted", false, { intakeApproved: true, minApprovedMonthly: 1 }]);
    expect((bonus.stepItemActivities as Record<string, unknown>).branschintroduktion).toEqual(["Branschkännedom"]);
    expect((bonus.stepItemActivities as Record<string, unknown>).teknisk_kompetens).toEqual(["Teknisk kompetensutveckling", "Yrkesförberedande träning"]);
    expect(bonus.eventActivities).toEqual({
      praktik_startad: ["Praktik/APL"], validering_uppnadd: ["Vägledning om studier och validering"], yrkesbevis: ["Yrkesspecifika moment"],
      intervju_arbetsgivarkontakt: ["Intervjuträning", "Matchning mot arbetsgivare"],
    });
    expect(ContractConfigSchema.safeParse(first.config).success).toBe(true);
  });

  it("revisionsloggen får en rad – bara avsnittet, nycklarna och beslutets datum (inga belopp, inga personuppgifter)", () => {
    expect(first.logs).toEqual([
      {
        action: "contract.config_updated", entity: "contract", entity_id: "c-bot", contract_id: "c-bot",
        details: { section: "bonus", keys: ["invoiceOn", "separateInvoice", "step1Evidence", "stepItemActivities", "eventActivities"], decision: "2026-12-03" },
      },
    ]);
  });

  it("inga anspråk, fakturor eller fakturarader ändras", async () => {
    expect(await invoices()).toEqual(invoicesBefore);
  });

  it("en andra körning ändrar ingenting och skriver inget nytt i revisionsloggen – och bonusfilen kan köras igen efteråt", async () => {
    await run(db);
    expect(await snapshot(db)).toEqual(first);
    // Bonusfilen (2026-11-04) skriver om modellen men behåller faktureringens nycklar och kopplingen.
    await db.exec(readFileSync(BONUS_FILE, "utf8"));
    expect((await snapshot(db)).config).toEqual(first.config);
    // Aktivitetsfilen ändrar inte en koppling som redan finns.
    await db.exec(readFileSync(ACTIVITIES_FILE, "utf8"));
    expect((await snapshot(db)).config).toEqual(first.config);
  });

  it("vägrar när en nyckel redan har andra värden – ingenting ändras", async () => {
    const changes: [string, unknown][] = [
      ["invoiceOn", "approved"],
      ["step1Evidence", { intakeApproved: false, minApprovedMonthly: 2 }],
      ["stepItemActivities", { praktik: ["Praktik/APL"] }],
      ["eventActivities", { praktik_startad: ["Intervjuträning"] }],
    ];
    for (const [key, value] of changes) {
      await setBonus(db, { ...(first.config.bonus as object), [key]: value });
      const changed = await snapshot(db);
      expect(await refused(db), key).toMatch(/Fråga Karim/);
      expect(await snapshot(db), key).toEqual(changed);
    }
    await setBonus(db, first.config.bonus);
  });

  it("vägrar utan ett påslaget bonusavsnitt och när en bonusfaktura är godkänd men inte skapad", async () => {
    await setBonus(db, { ...before(EARLIER_STEP_ITEMS), enabled: false });
    expect(await refused(db)).toMatch(/2026-11-bonus-botkyrka\.sql först/);
    await setBonus(db, before(EARLIER_STEP_ITEMS));
    const bonusDraft = (await db.query<{ id: string; status: string }>("select id, status from public.invoice_drafts where kind = 'bonus' order by id limit 1")).rows[0];
    await db.exec(`set session_replication_role = replica; update public.invoice_drafts set status = 'approved' where id = '${bonusDraft.id}'; set session_replication_role = origin;`);
    expect(await refused(db)).toMatch(/bonusfaktura är godkänd men inte skapad/);
    expect(((await snapshot(db)).config.bonus as Record<string, unknown>).separateInvoice).toBe(true);
    await db.exec(`set session_replication_role = replica; update public.invoice_drafts set status = '${bonusDraft.status}' where id = '${bonusDraft.id}'; set session_replication_role = origin;`);
    await run(db);
    expect((await snapshot(db)).config).toEqual(first.config);
  });

  it("utan koppling före filen (aktivitetsfilen har inte körts): kopplingen sätts – en verklig ändring loggas med en ny rad", async () => {
    await setBonus(db, before(null));
    const logs = (await snapshot(db)).logs.length;
    await run(db);
    const after = await snapshot(db);
    expect(after.config).toEqual(first.config);
    // Loggradens id har körningens tid: en ny rad för den nya ändringen (två körningar i samma mikrosekund förekommer inte här).
    expect(after.logs.length).toBeGreaterThan(logs);
  });
});

describe("filen före migration 0056", () => {
  let old: PGlite;
  beforeAll(async () => {
    const files = migrationFiles();
    const at = files.findIndex((f) => f.endsWith("0056_incitamentsmodellen_faktura.sql"));
    expect(at).toBeGreaterThan(0);
    old = new PGlite();
    await old.waitReady;
    await old.exec(SUPABASE_STUB_SQL);
    for (const f of files.slice(0, at)) await old.exec(readFileSync(f, "utf8"));
    await loadSeedForExistingTables(old);
    await setBonus(old, before(EARLIER_STEP_ITEMS));
  }, 120_000);

  it("vägrar – ingenting ändras; efter 0056 går den igenom", async () => {
    const was = (await snapshot(old)).config;
    expect(await refused(old)).toMatch(/Migration 0056/);
    expect((await snapshot(old)).config).toEqual(was);
    const m0056 = migrationFiles().find((f) => f.endsWith("0056_incitamentsmodellen_faktura.sql"))!;
    await old.exec(readFileSync(m0056, "utf8"));
    await run(old);
    expect((await snapshot(old)).config.bonus).toEqual(JSON.parse(JSON.stringify(BOTKYRKA_CONFIG.bonus)));
  });
});
