// Migrationen 0056 (incitamentsmodellen i faktureringen, Karims beslut 2026-12-03) på data från före migrationen. Kör migrationerna före
// 0056, läser in testdatat och kör sedan 0056 – samma ordning som i driften. Bevisar att en bonusrad före 0056 bara stod på en
// bonusfaktura för ett godkänt anspråk, och efter 0056 också på månadens faktura: debitering för ett skickat eller godkänt anspråk,
// kreditering för ett avslaget eller återtaget anspråk med en debitering på en skapad faktura, aldrig antal 0 – för alla roller, också
// servern. En befintlig rad som görs om (returnerad faktura) prövas inte mot anspråkets läge. En faktura som registrerats från Fortnox
// (registered_externally) får debitera ett förslag; märkningen ändras aldrig och gäller bara periodiska fakturor. Testdatats rader står kvar och en andra
// körning ändrar ingenting. Bara påhittade uppgifter. Kör: npx vitest run src/data/supabase/migration-0056.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { authUserIdFor } from "../../../scripts/db/seed-sql";
import { allowed, asUser, attempt, loadSeedForExistingTables, migrationFiles, SUPABASE_STUB_SQL, type Tx } from "./pglite";

const MIGRATION = "0056_incitamentsmodellen_faktura.sql";
/** Testdatats anspråk: skickat (BOT-26-0027 steg 3), godkänt (BOT-26-0008 steg 3), förslag (BOT-26-0043 steg 3), avslaget (BOT-26-0064 steg 3). */
const SUBMITTED = "bonus-case-260027-3-1";
const APPROVED = "bonus-case-260008-3-1";
const SUGGESTED = "bonus-case-260043-3-1";
const REJECTED = "bonus-case-260064-3-1";
const OPEN = "inv-x-2027-01-avtal";
const OPEN_BONUS = "inv-x-2027-01-bonus";
const PAID = "inv-c-bot-2026-11-avtal";

let db: PGlite;
let failure: string | null = null;
/** Anspråkens ärenden – läses en gång före transaktionerna (PGlite har en anslutning: en fråga utanför en öppen transaktion väntar). */
const CASE_OF = new Map<string, string>();
const caseOf = (claimId: string): string => CASE_OF.get(claimId)!;
/** Fakturorna som testerna skriver rader på: januaris underlag (periodisk) och en bonusfaktura (underlag). */
const drafts = async (tx: Tx) => {
  for (const [id, kind, grouping] of [[OPEN, "periodic", "x-avtal"], [OPEN_BONUS, "bonus", "x-bonus"]]) {
    await tx.query(
      `insert into public.invoice_drafts (id, billing_run_id, contract_id, month, kind, case_id, grouping_key, buyer_reference, purchase_order_number, invoiced_object, status)
       values ($1, null, 'c-bot', '2027-01', $2, null, $3, null, '', '332026110', 'draft') on conflict (id) do nothing`,
      [id, kind, grouping],
    );
  }
};
const line = (id: string, draftId: string, claimId: string, quantity: number) =>
  `insert into public.invoice_lines (id, invoice_draft_id, case_id, price_item_id, quantity, unit_price_ore, vat_rate, description, iso_weeks, zero_attendance_weeks, note, bonus_claim_id)
   values ('${id}', '${draftId}', '${caseOf(claimId)}', 'pi-bonus-3', ${quantity}, 600000, 25, 'BOT · Bonussteg 3', '{}', '{}', '', '${claimId}')`;
/** Som ekonomen Lars (rollen authenticated, rullas tillbaka). before körs som postgres. */
const asLars = <T>(fn: (tx: Tx) => Promise<T>, before?: (tx: Tx) => Promise<void>) =>
  asUser(db, authUserIdFor("u-lars"), fn, { before: async (tx) => { await drafts(tx); if (before) await before(tx); } });
/** En debitering som redan står på en skapad faktura – skriven förbi triggern (som när den frystes, innan anspråket avslogs). */
const frozenCharge = (claimId: string, draftId = PAID) => async (tx: Tx) => {
  await tx.exec("set local session_replication_role = replica");
  await tx.exec(line(`frozen-${claimId}`, draftId, claimId, 1));
  await tx.exec("set local session_replication_role = origin");
};
let before0056: Record<string, boolean> = {};
let rowsBefore: unknown[] = [];
const bonusRows = async () => (await db.query("select id, invoice_draft_id, quantity, bonus_claim_id from public.invoice_lines where bonus_claim_id is not null order by id")).rows;

beforeAll(async () => {
  const files = migrationFiles();
  const at = files.findIndex((f) => f.endsWith(MIGRATION));
  expect(at).toBeGreaterThan(0);
  db = new PGlite();
  await db.waitReady;
  await db.exec(SUPABASE_STUB_SQL);
  for (const f of files.slice(0, at)) await db.exec(readFileSync(f, "utf8"));
  await loadSeedForExistingTables(db);
  for (const r of (await db.query<{ id: string; case_id: string }>("select id, case_id from public.bonus_claims")).rows) CASE_OF.set(r.id, r.case_id);
  rowsBefore = await bonusRows();
  before0056 = await asLars(async (tx) => ({
    periodicSubmitted: allowed(await attempt(tx, line("a", OPEN, SUBMITTED, 1))),
    bonusSubmitted: allowed(await attempt(tx, line("b", OPEN_BONUS, SUBMITTED, 1))),
    bonusApproved: allowed(await attempt(tx, line("c", OPEN_BONUS, APPROVED, 1))),
  }));
  try {
    for (const f of files.slice(at)) await db.exec(readFileSync(f, "utf8"));
  } catch (e) {
    failure = (e as Error).message;
  }
}, 120_000);

describe(`migrationen ${MIGRATION}`, () => {
  it("går igenom – och före migrationen stod en bonusrad bara på en bonusfaktura för ett godkänt anspråk", () => {
    expect(failure).toBeNull();
    expect(before0056).toEqual({ periodicSubmitted: false, bonusSubmitted: false, bonusApproved: true });
  });

  it("debitering på månadens faktura: ett skickat eller godkänt anspråk – aldrig ett förslag eller ett avslaget; antal 0 nekas", async () => {
    const got = await asLars(async (tx) => ({
      submitted: allowed(await attempt(tx, line("d1", OPEN, SUBMITTED, 1))),
      approved: allowed(await attempt(tx, line("d2", OPEN, APPROVED, 1))),
      suggested: allowed(await attempt(tx, line("d3", OPEN, SUGGESTED, 1))),
      rejected: allowed(await attempt(tx, line("d4", OPEN, REJECTED, 1))),
      zero: allowed(await attempt(tx, line("d5", OPEN, SUBMITTED, 0))),
      onBonusInvoice: allowed(await attempt(tx, line("d6", OPEN_BONUS, SUBMITTED, 1))),
    }));
    expect(got).toEqual({ submitted: true, approved: true, suggested: false, rejected: false, zero: false, onBonusInvoice: true });
    // Felet är kontrollen (23514), också för servern (service role).
    const serviceRole = await asUser(db, null, async (tx) => attempt(tx, line("d7", OPEN, SUGGESTED, 1)), { role: "service_role", before: drafts });
    expect(serviceRole).toMatchObject({ ok: false, code: "23514" });
  });

  it("kreditering: bara ett avslaget anspråk med en debitering på en skapad faktura – aldrig ett skickat anspråk eller utan debitering", async () => {
    expect(await asLars(async (tx) => allowed(await attempt(tx, line("k1", OPEN, REJECTED, -1))))).toBe(false);
    expect(await asLars(async (tx) => allowed(await attempt(tx, line("k2", OPEN, REJECTED, -1))), frozenCharge(REJECTED))).toBe(true);
    expect(await asLars(async (tx) => allowed(await attempt(tx, line("k3", OPEN, SUBMITTED, -1))), frozenCharge(SUBMITTED))).toBe(false);
    // En debitering på en faktura som inte är skapad (underlag) räcker inte.
    expect(await asLars(async (tx) => allowed(await attempt(tx, line("k4", OPEN, REJECTED, -1))), frozenCharge(REJECTED, OPEN_BONUS))).toBe(false);
  });

  it("en returnerad faktura görs om med samma bonusrad – läget prövas inte igen; ett nytt tecken prövas", async () => {
    const returned = (await db.query<{ id: string }>("select id from public.invoice_drafts where status = 'returned' limit 1")).rows[0].id;
    const got = await asLars(async (tx) => ({
      same: allowed(await attempt(tx, `update public.invoice_lines set note = 'Görs om', quantity = 1 where id = 'frozen-${REJECTED}'`)),
      flipped: allowed(await attempt(tx, `update public.invoice_lines set quantity = -1 where id = 'frozen-${REJECTED}'`)),
    }), frozenCharge(REJECTED, returned));
    expect(got).toEqual({ same: true, flipped: false });
  });

  it("en faktura som registrerats från Fortnox (registered_externally, Karims beslut 2026-12-03 I): ett förslag får debiteras – märkningen ändras aldrig och bara på en periodisk faktura", async () => {
    const EXT = "inv-x-2027-01-extern";
    const ext = async (tx: Tx) => {
      await tx.query(
        `insert into public.invoice_drafts (id, billing_run_id, contract_id, month, kind, case_id, grouping_key, buyer_reference, purchase_order_number, invoiced_object, status, registered_externally)
         values ($1, null, 'c-bot', '2027-01', 'periodic', null, 'x-extern', null, '', '332026110', 'draft', true)`,
        [EXT],
      );
    };
    const got = await asLars(async (tx) => ({
      suggested: allowed(await attempt(tx, line("e1", EXT, SUGGESTED, 1))),
      rejected: allowed(await attempt(tx, line("e2", EXT, REJECTED, 1))),
      // En vanlig faktura kan inte bli en registrerad – och tvärtom.
      flagOn: allowed(await attempt(tx, `update public.invoice_drafts set registered_externally = true where id = '${OPEN}'`)),
      flagOff: allowed(await attempt(tx, `update public.invoice_drafts set registered_externally = false where id = '${EXT}'`)),
    }), ext);
    expect(got).toEqual({ suggested: true, rejected: false, flagOn: false, flagOff: false });
    // Bara en periodisk faktura kan vara registrerad (kontrollen gäller alla, också servern); standard är false.
    const bonusExt = await asUser(db, null, async (tx) => attempt(tx, `insert into public.invoice_drafts (id, contract_id, month, kind, grouping_key, invoiced_object, status, registered_externally)
      values ('inv-x-bonus-extern', 'c-bot', '2027-01', 'bonus', 'x-b', '332026110', 'draft', true)`), { role: "service_role" });
    expect(bonusExt).toMatchObject({ ok: false, code: "23514" });
    const flags = (await db.query<{ n: number }>("select count(*)::int as n from public.invoice_drafts where registered_externally")).rows[0].n;
    expect(flags).toBe(0);
  });

  it("testdatats bonusrader står kvar, och en andra körning ändrar ingenting", async () => {
    expect(await bonusRows()).toEqual(rowsBefore);
    const def = async () => (await db.query<{ d: string }>("select pg_get_triggerdef(t.oid) as d from pg_trigger t where t.tgname = 'invoice_lines_bonus_check'")).rows[0].d;
    const first = await def();
    expect(first).toContain("quantity");
    await db.exec(readFileSync(migrationFiles().find((f) => f.endsWith(MIGRATION))!, "utf8"));
    expect(await def()).toBe(first);
    expect(await bonusRows()).toEqual(rowsBefore);
    const settings = await db.query<{ l: string; s: string }>("select current_setting('lock_timeout') as l, current_setting('statement_timeout') as s");
    expect(settings.rows[0]).toEqual({ l: "0", s: "0" });
  });
});
