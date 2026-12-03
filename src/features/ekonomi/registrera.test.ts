// Fakturor som skapats för hand i Fortnox och registreras i efterhand (Karims beslut 2026-12-03, I – oktober och november 2026;
// samordnarens standard H3 för Er referens). Mot testdatat i minnet (samma execute() och policy.ts som appen). Bara påhittade uppgifter.
//   - det som registreras räknas som fakturerat för alltid: veckorna faktureras aldrig igen, och ett anspråk som registrerats faktureras
//     aldrig igen – inte heller när det skickas automatiskt senare
//   - Er referens får vara en text; ekonomen ser "Beställarreferens saknas". Loggen har aldrig referensen.
//   - veckor som inte är debiterbara enligt appen, som redan står på en skapad faktura, och anspråk som redan är fakturerade nekas
//   - ett registrerat anspråk som återtas krediteras på nästa faktura
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import "@/api/handlers";
import { SYSTEM_ACTOR, type Actor, type Role } from "@/api/roles";
import { ApiError } from "@/api/server";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { bonusWithdraw } from "@/features/bonus/api";
import { ensureBonusClaims } from "@/features/bonus/ensure";
import { billingRegisterExternal, ekoRun, ekoStart } from "./api";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});
const as = (userId: string, role: Role): Actor => listPersonas(rt.raw()).find((x) => x.actor.userId === userId && x.actor.role === role)!.actor;
const lars = () => as("u-lars", "ekonom");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cmd = <D extends CommandDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor = lars()) => rt.run("command", def.key, input, actor) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const qry = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor = lars()) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
const rows = <N extends TableName>(name: N): Tables[N][] => rt.store.rows(name);
/** Påhittad kontaktperson som Er referens (aldrig ett riktigt namn i repot). */
const REF = "Testa Kontaktsson";
/** Förslaget till steg 3 i BOT-26-0043 och steg 1 i BOT-26-0002. */
const S3 = "bonus-case-260043-3-1";
const STEP1 = "bonus-case-260002-1-1";

/** Januari 2027 i testdatat: två ärendens veckor (som Karims lista) och två anspråk som ännu är förslag. */
async function registerJanuary(no = "90001") {
  const run = await qry(ekoRun, { month: "2027-01" });
  const weekLines = run.invoices[0].lines.filter((l) => l.bonusStep == null).slice(0, 2);
  const cases = weekLines.map((l) => ({ caseId: l.caseId, weeks: l.weeks.map((w) => w.key) }));
  const res = await cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: no, reference: REF, cases, claimIds: [S3, STEP1] });
  return { res, weekLines, cases };
}

describe("registrera en faktura från Fortnox", () => {
  it("fakturan sparas som manuellt fakturerad med raderna – veckorna och förslagen – och referensen som text; ekonomen ser Beställarreferens saknas", async () => {
    const { res, weekLines } = await registerJanuary();
    if (!res.ok) throw new Error(res.message);
    expect(res).toMatchObject({ weeks: weekLines.reduce((n, l) => n + l.quantity, 0), steps: 2, buyerReference: false });
    const d = rt.raw().get("invoice_drafts", res.invoiceId)!;
    expect(d).toMatchObject({ kind: "periodic", status: "manual", manualInvoiceNo: "90001", buyerReference: REF, registeredExternally: true });
    const lines = rows("invoice_lines").filter((l) => l.invoiceDraftId === res.invoiceId);
    expect(lines.filter((l) => !l.bonusClaimId).map((l) => [l.caseId, l.isoWeeks])).toEqual(weekLines.map((l) => [l.caseId, l.weeks.map((w) => w.key)]));
    expect(lines.filter((l) => l.bonusClaimId).map((l) => [l.bonusClaimId, l.quantity, l.unitPriceOre])).toEqual([[S3, 1, 600000], [STEP1, 1, 150000]]);
    // Fakturan i körningen: skapad, och "Beställarreferens saknas" utan att något stoppas.
    const inv = (await qry(ekoRun, { month: "2027-01" })).invoices.find((x) => x.id === res.invoiceId)!;
    expect(inv.created).toBe(true);
    expect(inv.checks.map((c) => [c.label, c.severity])).toEqual([["Beställarreferens saknas", "info"]]);
    // Referensen står med läget Saknas (inte Fel format), och fakturan blir aldrig en uppgift att fylla i referensen – den är skapad.
    expect(inv.ref).toMatchObject({ ok: false, label: "Saknas" });
    const start = await qry(ekoStart, {});
    expect([...start.refInvoices, ...start.returned].map((r) => r.invoiceId), "Att åtgärda").not.toContain(res.invoiceId);
    expect(start.current?.invoiceRows.find((r) => r.invoiceId === res.invoiceId)?.bucket ?? "ready").toBe("ready");
    // Loggen: bara id:n och antal – aldrig referensen.
    const log = rows("audit_log").filter((l) => l.action === "billing.registered_external");
    expect(log.map((l) => l.details)).toEqual([{ month: "2027-01", invoiceNo: "90001", cases: 2, weeks: res.weeks, steps: 2, buyerReference: false }]);
    expect(JSON.stringify(rows("audit_log"))).not.toContain(REF);
  });

  it("det som registreras faktureras aldrig igen: veckorna lämnar månadens öppna faktura och förslagen – också när de skickas automatiskt senare", async () => {
    const { res, weekLines } = await registerJanuary();
    if (!res.ok) throw new Error(res.message);
    const run = await qry(ekoRun, { month: "2027-01" });
    const open = run.invoices.filter((x) => !x.created);
    for (const l of weekLines) expect(open.flatMap((x) => x.lines).some((y) => y.caseId === l.caseId && y.bonusStep == null), l.caseNumber).toBe(false);
    // Förslagen skickas automatiskt (Karims beslut 2026-12-03, G) – i februari – men står redan på januaris registrerade faktura.
    rt.clock.set("2027-02-02T06:00");
    await ensureBonusClaims(rt.ctxFor(SYSTEM_ACTOR), { floor: null, caseIds: ["case-260043", "case-260002"] });
    expect(rt.raw().get("bonus_claims", S3)?.status).toBe("submitted");
    const feb = await qry(ekoRun, { month: "2027-02" });
    const febLines = feb.invoices.flatMap((x) => x.lines);
    expect(febLines.some((l) => l.lineKey === S3)).toBe(false);
    expect(febLines.some((l) => l.lineKey === STEP1)).toBe(false);
    // Steg 5 i BOT-26-0043 (inte registrerat) faktureras som vanligt i februari.
    expect(febLines.some((l) => l.lineKey === "bonus-case-260043-5-1")).toBe(true);
    // Ett andra försök att registrera samma veckor eller anspråk nekas.
    const again = await cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: "90002", reference: REF, cases: [{ caseId: weekLines[0].caseId, weeks: weekLines[0].weeks.map((w) => w.key) }], claimIds: [] });
    expect(again).toMatchObject({ ok: false, error: "week" });
    const claimAgain = await cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: "90002", reference: REF, cases: [], claimIds: [S3] });
    expect(claimAgain).toMatchObject({ ok: false, error: "claim" });
  });

  it("bara några av ett ärendes veckor (granskningen 2026-12-03): resten står kvar på månadens öppna faktura och kan registreras senare", async () => {
    const run = await qry(ekoRun, { month: "2027-01" });
    const l = run.invoices.filter((x) => !x.created).flatMap((x) => x.lines).find((x) => x.bonusStep == null && x.weeks.length > 1)!;
    const [first, ...rest] = l.weeks.map((w) => w.key);
    const res = await cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: "90001", reference: REF, cases: [{ caseId: l.caseId, weeks: [first] }], claimIds: [] });
    if (!res.ok) throw new Error(res.message);
    expect(res).toMatchObject({ weeks: 1, steps: 0 });
    expect(rows("invoice_lines").filter((x) => x.invoiceDraftId === res.invoiceId).map((x) => [x.caseId, x.isoWeeks, x.quantity])).toEqual([[l.caseId, [first], 1]]);
    // Resten av ärendets veckor står kvar på månadens öppna faktura – den registrerade veckan inte.
    const open = (await qry(ekoRun, { month: "2027-01" })).invoices.filter((x) => !x.created).flatMap((x) => x.lines).filter((x) => x.caseId === l.caseId && x.bonusStep == null);
    expect(open.flatMap((x) => x.weeks.map((w) => w.key))).toEqual(rest);
    // Den registrerade veckan nekas en gång till; resten går att registrera med en annan faktura.
    expect(await cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: "90002", reference: REF, cases: [{ caseId: l.caseId, weeks: [first] }], claimIds: [] }))
      .toMatchObject({ ok: false, error: "week" });
    const later = await cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: "90002", reference: REF, cases: [{ caseId: l.caseId, weeks: rest }], claimIds: [] });
    expect(later).toMatchObject({ ok: true, weeks: rest.length });
    const after = (await qry(ekoRun, { month: "2027-01" })).invoices.filter((x) => !x.created).flatMap((x) => x.lines);
    expect(after.some((x) => x.caseId === l.caseId && x.bonusStep == null)).toBe(false);
  });

  it("ett registrerat anspråk som återtas krediteras på nästa faktura – en gång", async () => {
    const { res } = await registerJanuary();
    if (!res.ok) throw new Error(res.message);
    rt.clock.set("2027-02-02T06:00");
    expect(await cmd(bonusWithdraw, { claimId: S3 }, as("u-sara", "samordnare"))).toMatchObject({ ok: true });
    const feb = (await qry(ekoRun, { month: "2027-02" })).invoices.flatMap((x) => x.lines);
    expect(feb.filter((l) => l.lineKey === `${S3}:kredit`).map((l) => [l.quantity, l.amountOre])).toEqual([[-1, -600000]]);
  });

  it("nekas: samma fakturanummer, veckor som inte är debiterbara i månaden, en månad som inte är slut, personnummer i referensen, andra roller", async () => {
    const { res } = await registerJanuary();
    if (!res.ok) throw new Error(res.message);
    expect(await cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: "90001", reference: REF, cases: [], claimIds: ["bonus-case-260043-5-1"] })).toMatchObject({ ok: false, error: "exists" });
    const run = await qry(ekoRun, { month: "2027-01" });
    const l = run.invoices.find((x) => !x.created)!.lines.find((x) => x.bonusStep == null)!;
    expect(await cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: "90003", reference: REF, cases: [{ caseId: l.caseId, weeks: ["2027-W09"] }], claimIds: [] }))
      .toMatchObject({ ok: false, error: "week" });
    expect(await cmd(billingRegisterExternal, { month: "2027-02", invoiceNo: "90003", reference: REF, cases: [{ caseId: l.caseId, weeks: ["2027-W05"] }], claimIds: [] }))
      .toMatchObject({ ok: false, error: "month_open" });
    expect(await cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: "90003", reference: "19900101-1234", cases: [], claimIds: ["bonus-case-260043-5-1"] }))
      .toMatchObject({ ok: false, error: "reference" });
    for (const who of [as("u-sara", "samordnare"), as("u-johan", "avtalsansvarig"), as("u-erik", "coach"), as("k-maria", "kommun_handlaggare")]) {
      await expect(cmd(billingRegisterExternal, { month: "2027-01", invoiceNo: "90003", reference: REF, cases: [], claimIds: ["bonus-case-260043-5-1"] }, who), who.role)
        .rejects.toBeInstanceOf(ApiError);
    }
  });
});
