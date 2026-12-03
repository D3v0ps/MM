// Den manuella filen supabase/manual/2026-12-manuella-fakturor-okt-nov-botkyrka.sql (Karims beslut 2026-12-03, I och H3) på en databas
// med alla migrationer och testdatat, ställd som produktionen före filen: oktobers och novembers ärenden enligt Karims lista
// (avtalsområde, start), inga fakturor för månaderna i appen, ett förslag till steg 2 i sju ärenden och påhittade priser som ger Karims
// summor. Bevisar att filen vägrar utan ifyllda värden, registrerar fakturorna med appens id:n och format (invoiceIdOf, raderna som
// writeLines skriver dem), att summorna stämmer, att revisionsloggen aldrig får referensen, att en andra körning inte ändrar något och
// att den vägrar när appens regel säger något annat (avtalsområdet, en vecka som redan är fakturerad, ett steg som saknas). Bara påhittade
// uppgifter – också Er referens. Kör: npx vitest run src/data/supabase/manual-manuella-fakturor.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { invoiceIdOf } from "@/core/billing";
import { bonusLineIdOf } from "@/core/bonus-billing";
import { createMigratedDatabase, loadSeed } from "./pglite";

const FILE = `${process.cwd()}/supabase/manual/2026-12-manuella-fakturor-okt-nov-botkyrka.sql`;
const ORIGINAL = readFileSync(FILE, "utf8");
const REF = "Testa Kontaktsson";
const filled = (sql = ORIGINAL) =>
  sql.replace("ERSÄTT_MED_FAKTURANUMMER_OKTOBER", "91001").replace("ERSÄTT_MED_FAKTURANUMMER_NOVEMBER", "91002").replace("ERSÄTT_MED_ER_REFERENS", REF);

/** Karims lista: ärendenummer, avtalsområde och första veckan (måndagen) – oktober v. 44, november v. 45–48. */
const CASES: [string, string, string][] = [
  ["0007", "F", "2026-10-26"], ["0008", "A", "2026-10-26"], ["0009", "G", "2026-11-02"], ["0010", "B", "2026-11-02"], ["0011", "L", "2026-11-02"], ["0012", "L", "2026-11-02"],
  ["0013", "D", "2026-11-02"], ["0014", "L", "2026-11-02"], ["0015", "B", "2026-11-02"], ["0016", "B", "2026-11-02"], ["0017", "L", "2026-11-02"], ["0018", "B", "2026-11-09"],
  ["0019", "F", "2026-11-09"], ["0020", "C", "2026-11-09"], ["0021", "B", "2026-11-16"], ["0022", "B", "2026-11-16"], ["0023", "C", "2026-11-16"], ["0024", "D", "2026-11-23"],
  ["0025", "J", "2026-11-23"], ["0026", "A", "2026-11-23"], ["0027", "F", "2026-11-23"], ["0028", "L", "2026-11-23"], ["0029", "G", "2026-11-23"], ["0030", "A", "2026-11-23"],
  ["0031", "L", "2026-11-16"], ["0033", "H", "2026-11-23"],
];
const STEP2 = ["0008", "0010", "0014", "0016", "0018", "0022", "0024"];
/** Påhittade priser per avtalsområde (öre) som ger Karims summor: oktober 2 646 kr, november 95 358 kr för 66 veckor. */
const PRICES: Record<string, number> = { A: 132300, F: 132300, B: 150000, L: 150000, C: 141700, G: 141700, D: 141700, H: 141600, J: 141600 };
const caseId = (n: string) => `case-26${n}`;

let db: PGlite;
const run = (sql: string) => db.exec(sql);
/** Kör filen och väntar ett fel; transaktionen rullas tillbaka (PGlite lämnar den öppen efter felet). */
const refused = async (sql: string): Promise<string> => {
  let message = "";
  try {
    await run(sql);
  } catch (e) {
    message = (e as Error).message;
  }
  await db.exec("rollback");
  return message;
};
const drafts = async () => (await db.query<Record<string, unknown>>("select id, month, status, kind, grouping_key, manual_invoice_no, buyer_reference, registered_externally from public.invoice_drafts order by id")).rows;
const lines = async (id: string) => (await db.query<Record<string, unknown>>("select * from public.invoice_lines where invoice_draft_id = $1 order by id", [id])).rows;
const logs = async () => (await db.query<{ details: Record<string, unknown> }>("select details from public.audit_log where action = 'billing.registered_external' order by id")).rows;

/** Produktionen före filen: inga fakturor i appen för månaderna, ärendena som på Karims lista, priserna och ett förslag till steg 2. */
async function fixture(): Promise<PGlite> {
  const d = await createMigratedDatabase();
  await loadSeed(d);
  await d.exec(`
    begin;
    set local session_replication_role = replica;
    delete from public.invoice_credits;
    delete from public.invoice_lines;
    delete from public.invoice_drafts;
    delete from public.case_area_changes where case_id in (${CASES.map(([n]) => `'${caseId(n)}'`).join(", ")});
    ${CASES.map(([n, area, start]) => `update public.cases set primary_area_code = '${area}', status = 'active', start_date = '${start}', planned_start = '${start}', end_date = null, paused_weeks = '{}' where id = '${caseId(n)}';`).join("\n")}
    update public.cases set end_date = '2026-11-08' where id = '${caseId("0013")}';
    ${Object.entries(PRICES).map(([area, ore]) => `update public.price_items set price_ore = ${ore}, example_only = false where contract_id = 'c-bot' and unit = 'participant_week' and area_code = '${area}';`).join("\n")}
    update public.price_items set price_ore = 300000, example_only = false where contract_id = 'c-bot' and code = 'BOT-BONUS-2';
    delete from public.bonus_claim_decisions where claim_id in (select id from public.bonus_claims where step = 2 and case_id in (${STEP2.map((n) => `'${caseId(n)}'`).join(", ")}));
    delete from public.bonus_claims where step = 2 and case_id in (${STEP2.map((n) => `'${caseId(n)}'`).join(", ")});
    ${STEP2.map((n) => `insert into public.bonus_claims (id, case_id, contract_id, step, kind, status, source, basis, evidence_paths, checklist, created_by, created_at, reached_on)
      values ('bonus-${caseId(n)}-2-1', '${caseId(n)}', 'c-bot', 2, 'progression', 'suggested', 'auto', '', '{}', '{}', 'system', '2026-11-25T10:00:00Z', '2026-11-20');`).join("\n")}
    commit;
  `);
  return d;
}

beforeAll(async () => {
  db = await fixture();
}, 180_000);

describe("supabase/manual/2026-12-manuella-fakturor-okt-nov-botkyrka.sql", () => {
  it("vägrar så länge fakturanumren och Er referens inte är ifyllda – ingenting ändras", async () => {
    const before = await drafts();
    expect(await refused(ORIGINAL)).toMatch(/Fyll i fakturanumren/);
    expect(await refused(filled().replace("'91002'", "'91001'"))).toMatch(/samma fakturanummer/);
    expect(await refused(ORIGINAL.replace("ERSÄTT_MED_FAKTURANUMMER_OKTOBER", "91001").replace("ERSÄTT_MED_FAKTURANUMMER_NOVEMBER", "91002"))).toMatch(/Er referens/);
    expect(await drafts()).toEqual(before);
  });

  it("vägrar när appens regel säger något annat: avtalsområdet för månaden, en vecka som redan är fakturerad, ett steg som saknas", async () => {
    const id = caseId("0010");
    await db.exec(`set session_replication_role = replica; update public.cases set primary_area_code = 'C' where id = '${id}'; set session_replication_role = origin;`);
    expect(await refused(filled())).toMatch(/BOT-26-0010: avtalsområdet i 2026-11 är C i appen men B på fakturan/);
    await db.exec(`set session_replication_role = replica; update public.cases set primary_area_code = 'B' where id = '${id}'; set session_replication_role = origin;`);
    await db.exec(`set session_replication_role = replica; update public.bonus_claims set status = 'withdrawn', withdrawn_at = now(), withdrawn_by = 'system' where id = 'bonus-${caseId("0024")}-2-1'; set session_replication_role = origin;`);
    expect(await refused(filled())).toMatch(/BOT-26-0024: hittar inte exakt ett anspråk för steg 2/);
    await db.exec(`set session_replication_role = replica; update public.bonus_claims set status = 'suggested', withdrawn_at = null, withdrawn_by = null where id = 'bonus-${caseId("0024")}-2-1'; set session_replication_role = origin;`);
    // En vecka som redan står på en skapad faktura (här en påhittad faktura för september med v. 44 i BOT-26-0007).
    await db.exec(`set session_replication_role = replica;
      insert into public.invoice_drafts (id, contract_id, month, kind, grouping_key, invoiced_object, status, manual_invoice_no) values ('inv-test-sep', 'c-bot', '2026-09', 'periodic', 'avtal', '332026110', 'manual', '90999');
      insert into public.invoice_lines (id, invoice_draft_id, case_id, price_item_id, quantity, unit_price_ore, vat_rate, description, iso_weeks, zero_attendance_weeks, note)
        values ('inv-test-sep:${caseId("0007")}', 'inv-test-sep', '${caseId("0007")}', 'x', 1, 132300, 0.25, '', '{2026-W44}', '{}', '');
      set session_replication_role = origin;`);
    expect(await refused(filled())).toMatch(/BOT-26-0007: 2026-W44 står redan på en skapad faktura/);
    await db.exec(`set session_replication_role = replica; delete from public.invoice_lines where invoice_draft_id = 'inv-test-sep'; delete from public.invoice_drafts where id = 'inv-test-sep'; set session_replication_role = origin;`);
    expect(await drafts()).toEqual([]);
  });

  it("registrerar oktober och november med appens id:n och format, Karims summor och Er referens – loggen har bara id:n och antal", async () => {
    await run(filled());
    const oct = invoiceIdOf("c-bot", "2026-10", "avtal");
    const nov = invoiceIdOf("c-bot", "2026-11", "avtal");
    expect(await drafts()).toEqual([
      { id: oct, month: "2026-10", status: "manual", kind: "periodic", grouping_key: "avtal", manual_invoice_no: "91001", buyer_reference: REF, registered_externally: true },
      { id: nov, month: "2026-11", status: "manual", kind: "periodic", grouping_key: "avtal", manual_invoice_no: "91002", buyer_reference: REF, registered_externally: true },
    ]);
    const o = await lines(oct);
    expect(o.map((l) => [l.id, l.iso_weeks, l.description])).toEqual([
      [`${oct}:${caseId("0007")}`, ["2026-W44"], "BOT-26-0007 · v. 44 2026"], [`${oct}:${caseId("0008")}`, ["2026-W44"], "BOT-26-0008 · v. 44 2026"],
    ]);
    const sumOre = (ls: Record<string, unknown>[]) => ls.reduce((n, l) => n + Number(l.quantity) * Number(l.unit_price_ore), 0);
    expect(sumOre(o)).toBe(264600);
    const n = await lines(nov);
    const weeks = n.filter((l) => l.bonus_claim_id == null);
    const steps = n.filter((l) => l.bonus_claim_id != null);
    expect(weeks).toHaveLength(26);
    expect(weeks.reduce((s, l) => s + Number(l.quantity), 0)).toBe(66);
    expect(sumOre(weeks)).toBe(9535800);
    expect(weeks.find((l) => l.case_id === caseId("0018"))).toMatchObject({ id: `${nov}:${caseId("0018")}`, iso_weeks: ["2026-W46", "2026-W47", "2026-W48"], description: "BOT-26-0018 · v. 46–48 2026" });
    expect(steps.map((l) => l.id).sort()).toEqual(STEP2.map((x) => bonusLineIdOf(nov, caseId(x), 2)).sort());
    expect(steps.map((l) => l.bonus_claim_id).sort()).toEqual(STEP2.map((x) => `bonus-${caseId(x)}-2-1`).sort());
    expect(sumOre(steps)).toBe(7 * 300000);
    expect(steps[0].description).toMatch(/^BOT-26-00\d\d · Bonussteg 2 · Stark progression$/);
    expect((await logs()).map((l) => l.details)).toEqual([
      { month: "2026-10", invoiceNo: "91001", cases: 2, weeks: 2, steps: 0, buyerReference: false, source: "manual" },
      { month: "2026-11", invoiceNo: "91002", cases: 26, weeks: 66, steps: 7, buyerReference: false, source: "manual" },
    ]);
    const audit = (await db.query<{ t: string }>("select string_agg(details::text, ' ') as t from public.audit_log")).rows[0].t;
    expect(audit).not.toContain(REF);
  });

  it("tål att köras igen: ingenting ändras och ingen ny loggrad", async () => {
    const before = [await drafts(), await lines(invoiceIdOf("c-bot", "2026-11", "avtal")), await logs()];
    await run(filled());
    expect([await drafts(), await lines(invoiceIdOf("c-bot", "2026-11", "avtal")), await logs()]).toEqual(before);
  });

  it("med andra fakturanummer vägrar den – månaden har redan en registrerad faktura", async () => {
    expect(await refused(filled().replace("'91002'", "'91003'"))).toMatch(/Månaden 2026-11 har redan en skapad eller registrerad faktura i appen/);
  });
});

describe("när ekonomen redan har något för månaden i appen", () => {
  let other: PGlite;
  beforeAll(async () => {
    other = await fixture();
  }, 180_000);
  const draft = (status: string) =>
    other.exec(`insert into public.invoice_drafts (id, contract_id, month, kind, grouping_key, invoiced_object, status, buyer_reference)
      values ('inv-c-bot-2026-10-avtal', 'c-bot', '2026-10', 'periodic', 'avtal', '332026110', '${status}', '55102938')`);
  const supplement = invoiceIdOf("c-bot", "2026-10", "avtal-tillagg-2");

  it("ett underlag som inte är skapat står kvar – fakturan registreras som nästa tillägg (som i appen)", async () => {
    await draft("draft");
    await other.exec(filled());
    const rows = (await other.query("select id, grouping_key, status, registered_externally, manual_invoice_no from public.invoice_drafts where month = '2026-10' order by id")).rows;
    expect(rows).toEqual([
      { id: "inv-c-bot-2026-10-avtal", grouping_key: "avtal", status: "draft", registered_externally: false, manual_invoice_no: null },
      { id: supplement, grouping_key: "avtal-tillagg-2", status: "manual", registered_externally: true, manual_invoice_no: "91001" },
    ]);
    const ids = (await other.query<{ id: string }>("select id from public.invoice_lines where invoice_draft_id = $1 order by id", [supplement])).rows.map((r) => r.id);
    expect(ids).toEqual([`${supplement}:${caseId("0007")}`, `${supplement}:${caseId("0008")}`]);
    // En andra körning hittar den registrerade fakturan och ändrar ingenting.
    await other.exec(filled());
    expect((await other.query("select id from public.invoice_drafts where month = '2026-10'")).rows).toHaveLength(2);
  });

  it("en skapad faktura i månaden: vägrar – ingenting ändras", async () => {
    await other.exec(`set session_replication_role = replica; delete from public.invoice_lines; delete from public.invoice_drafts; set session_replication_role = origin;`);
    await draft("draft");
    await other.exec(`update public.invoice_drafts set status = 'manual', manual_invoice_no = '90998' where id = 'inv-c-bot-2026-10-avtal'`);
    const before = (await other.query("select * from public.invoice_drafts order by id")).rows;
    let message = "";
    try {
      await other.exec(filled());
    } catch (e) {
      message = (e as Error).message;
    }
    await other.exec("rollback");
    expect(message).toMatch(/Månaden 2026-10 har redan en skapad eller registrerad faktura i appen/);
    expect((await other.query("select * from public.invoice_drafts order by id")).rows).toEqual(before);
  });
});
