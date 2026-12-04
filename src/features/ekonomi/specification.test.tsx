// Fakturans rader per artikel och specifikationen per ärendenummer (Karims beslut 2026-12-03, H och H2): summan per artikel är exakt
// summan av raderna per ärende (öre), specifikationen har exakt det Karim bad om (inget upparbetat eller återstående, inga datum, raden
// heter Progression, ingen förklarande text, aldrig ordet bonus), Fortnox får raderna per artikel och bilagan, och bara ekonomen kan ta
// fram PDF:en – loggat som export.billing med bara id:n. Mot testdatat i minnet (samma execute() som appen). Bara påhittade uppgifter.
import { renderToBuffer } from "@react-pdf/renderer";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import "@/api/handlers";
import type { Actor, Role } from "@/api/roles";
import { ApiError } from "@/api/server";
import type { MonthInvoice } from "@/core/billing";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { Tables } from "@/data/schema";
import { pdfText } from "@/features/rapporter/pdf/pdf-text";
import { registerPdfFonts } from "@/features/rapporter/pdf/theme";
import { billingApproveInvoice, billingApproveZeroWeek, billingSendFortnox, ekoRun, ekoSpecification, invoiceSetBuyerRef } from "./api";
import { SpecificationPdf } from "./pdf";
import { articleRows, invoiceSpecification, specInvoiceText, weekRowText } from "./specification";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeAll(() => registerPdfFonts());
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});
const as = (userId: string, role: Role): Actor => listPersonas(rt.raw()).find((x) => x.actor.userId === userId && x.actor.role === role)!.actor;
const lars = () => as("u-lars", "ekonom");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cmd = <D extends CommandDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor = lars()) => rt.run("command", def.key, input, actor) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const qry = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor = lars()) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
const JAN = "inv-c-bot-2027-01-avtal";

/** En faktura med raderna per ärende – två avtalsområden, två priser i samma område, två steg och en kreditering. */
const line = (p: Partial<MonthInvoice["lines"][number]>): MonthInvoice["lines"][number] => ({
  month: "2026-11", contractId: "c-bot", caseId: "c", caseNumber: "BOT-26-0001", areaCode: "B", weeks: [], quantity: 4, unitPriceOre: 144500, amountOre: 578000, vatRate: 25,
  articleNo: "BOT-B", priceItemId: "pi-B", priceProblem: null, caseBuyerReference: null, casePurchaseOrderNumber: "", orderWeeks: 0, accruedWeeks: 0, remainingWeeks: 0, checks: [],
  needsApproval: false, lineText: "", frozen: true, lineId: "l", note: "Upparbetat inklusive denna faktura: 4 veckor.", ...p,
});
const wk = (week: number) => ({ key: `2026-W${week}`, week, year: 2026, monday: `2026-11-${String(2 + (week - 45) * 7).padStart(2, "0")}` });
const INV: Pick<MonthInvoice, "month" | "lines" | "amountOre" | "vat" | "vatOre"> = (() => {
  const lines = [
    line({ caseId: "c1", caseNumber: "BOT-26-0010", weeks: [45, 46, 47, 48].map(wk) as never, quantity: 4, amountOre: 578000 }),
    line({ caseId: "c2", caseNumber: "BOT-26-0018", weeks: [46, 47, 48].map(wk) as never, quantity: 3, amountOre: 433500 }),
    line({ caseId: "c3", caseNumber: "BOT-26-0007", areaCode: "F", articleNo: "BOT-F", priceItemId: "pi-F", weeks: [45, 46, 47, 48].map(wk) as never, quantity: 4, unitPriceOre: 132300, amountOre: 529200 }),
    // Ett nytt pris i samma avtalsområde: en egen rad per artikel och pris – antal × à-pris = belopp.
    line({ caseId: "c4", caseNumber: "BOT-26-0021", weeks: [47, 48].map(wk) as never, quantity: 2, unitPriceOre: 150000, amountOre: 300000, priceItemId: "pi-B2" }),
    line({ caseId: "c1", caseNumber: "BOT-26-0010", areaCode: null, weeks: [], quantity: 1, unitPriceOre: 300000, amountOre: 300000, articleNo: "BOT-BONUS-2", priceItemId: "pi-bonus-2", bonusClaimId: "k1", bonusStep: 2 }),
    line({ caseId: "c2", caseNumber: "BOT-26-0018", areaCode: null, weeks: [], quantity: 1, unitPriceOre: 300000, amountOre: 300000, articleNo: "BOT-BONUS-2", priceItemId: "pi-bonus-2", bonusClaimId: "k2", bonusStep: 2 }),
    line({ caseId: "c3", caseNumber: "BOT-26-0007", areaCode: null, weeks: [], quantity: -1, unitPriceOre: 150000, amountOre: -150000, articleNo: "BOT-BONUS-1", priceItemId: "pi-bonus-1", bonusClaimId: "k3", bonusStep: 1, bonusCredit: true }),
  ];
  const amountOre = lines.reduce((n, l) => n + l.amountOre, 0);
  return { month: "2026-11", lines, amountOre, vat: [{ rate: 25, baseOre: amountOre, vatOre: amountOre / 4 }], vatOre: amountOre / 4 };
})();

describe("raderna per artikel (H)", () => {
  it("deltagarveckorna per avtalsområde och pris, progressionen per steg – summan är exakt summan av raderna per ärende (öre)", () => {
    const rows = articleRows(INV);
    expect(rows.map((r) => [r.articleNo, r.text, r.quantity, r.unit, r.unitPriceOre, r.amountOre])).toEqual([
      ["BOT-B", "Deltagarveckor nov 2026 – avtalsområde B", 7, "vecka", 144500, 1011500],
      ["BOT-B", "Deltagarveckor nov 2026 – avtalsområde B", 2, "vecka", 150000, 300000],
      ["BOT-F", "Deltagarveckor nov 2026 – avtalsområde F", 4, "vecka", 132300, 529200],
      ["BOT-BONUS-1", "Kreditering progression", -1, "st", 150000, -150000],
      ["BOT-BONUS-2", "Progression", 2, "st", 300000, 600000],
    ]);
    for (const r of rows) expect(r.quantity * r.unitPriceOre).toBe(r.amountOre);
    expect(rows.reduce((n, r) => n + r.amountOre, 0)).toBe(INV.lines.reduce((n, l) => n + l.amountOre, 0));
    expect(rows.filter((r) => r.kind === "weeks").reduce((n, r) => n + r.quantity, 0)).toBe(13);
    expect(weekRowText("2026-10", "F")).toBe("Deltagarveckor okt 2026 – avtalsområde F");
  });
});

describe("specifikationen per ärendenummer (H2)", () => {
  it("exakt Karims kolumner: ärendenummer, avtalsområde, veckor, antal veckor, à-pris, belopp – och progressionen per ärende och steg utan datum", () => {
    const spec = invoiceSpecification(INV);
    expect(spec.weeks).toEqual([
      { caseNumber: "BOT-26-0007", areaCode: "F", weeks: "v. 45–48 2026", quantity: 4, unitPriceOre: 132300, amountOre: 529200 },
      { caseNumber: "BOT-26-0010", areaCode: "B", weeks: "v. 45–48 2026", quantity: 4, unitPriceOre: 144500, amountOre: 578000 },
      { caseNumber: "BOT-26-0018", areaCode: "B", weeks: "v. 46–48 2026", quantity: 3, unitPriceOre: 144500, amountOre: 433500 },
      { caseNumber: "BOT-26-0021", areaCode: "B", weeks: "v. 47–48 2026", quantity: 2, unitPriceOre: 150000, amountOre: 300000 },
    ]);
    expect(spec.weeksTotal).toEqual({ quantity: 13, amountOre: 1840700 });
    expect(spec.progression).toEqual([
      { caseNumber: "BOT-26-0007", step: "Steg 1", quantity: -1, amountOre: -150000 },
      { caseNumber: "BOT-26-0010", step: "Steg 2", quantity: 1, amountOre: 300000 },
      { caseNumber: "BOT-26-0018", step: "Steg 2", quantity: 1, amountOre: 300000 },
    ]);
    expect(spec.progressionTotal).toEqual({ quantity: 1, amountOre: 450000 });
    expect([spec.totalExVatOre, spec.vatOre, spec.totalIncVatOre]).toEqual([INV.amountOre, INV.vatOre, INV.amountOre + INV.vatOre]);
    // Inget upparbetat eller återstående (radernas anmärkning stannar i appen), inga datum och aldrig ordet bonus. Artikelnumret
    // (prislistans kod) används bara för raderna i Fortnox – specifikationen visar det inte.
    const text = JSON.stringify({ ...spec, rows: spec.rows.map(({ articleNo: _a, ...r }) => (void _a, r)) });
    expect(text).not.toMatch(/upparbetat|återstå|tidigare fakturerat|bonus/i);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}|\d{1,2} (jan|feb|mars|apr|maj|juni|juli|aug|sep|okt|nov|dec) \d{4}/);
  });

  it("fakturatexten: avtalet, deltagarveckorna, progressionen och bilagan – delar som är tomma lämnas bort", () => {
    expect(specInvoiceText({ contractNumber: "332026110", dnr: "AVN/2026:00048", month: "2026-11", inv: INV })).toBe(
      "Avtal 332026110 (AVN/2026:00048). Deltagarveckor november 2026 (v. 45–48): 4 ärenden, 13 deltagarveckor. Progression: 3 ärenden. Specifikation per ärendenummer i bilagan.",
    );
    const onlyWeeks = { lines: INV.lines.filter((l) => !l.bonusClaimId) };
    expect(specInvoiceText({ contractNumber: "332026110", dnr: null, month: "2026-11", inv: onlyWeeks })).toBe(
      "Avtal 332026110. Deltagarveckor november 2026 (v. 45–48): 4 ärenden, 13 deltagarveckor. Specifikation per ärendenummer i bilagan.",
    );
    const onlySteps = { lines: INV.lines.filter((l) => l.bonusClaimId) };
    expect(specInvoiceText({ contractNumber: "332026110", dnr: null, month: "2026-11", inv: onlySteps })).toBe("Avtal 332026110. Progression: 3 ärenden. Specifikation per ärendenummer i bilagan.");
  });

  it("PDF:en (MB:s profil): rubrikerna i versaler och samma innehåll – ingen förklarande text, inget upparbetat och aldrig ordet bonus", async () => {
    const v = {
      filename: "specifikation-faktura-2026-11.pdf", title: "Faktura november 2026", month: "2026-11", contractNumber: "332026110", dnr: "AVN/2026:00048", customerName: "Botkyrka kommun",
      invoiceNo: "1001", buyerReference: null, invoiceText: "", spec: invoiceSpecification(INV),
    };
    const text = pdfText(new Uint8Array(await renderToBuffer(<SpecificationPdf v={v} />)));
    for (const t of ["SPECIFIKATION", "DELTAGARVECKOR", "PROGRESSION", "FAKTURANS RADER", "BOT-26-0010", "Steg 2", "Deltagarveckor nov 2026 – avtalsområde B", "Summa inkl. moms"]) {
      expect(text, t).toContain(t);
    }
    expect(text).not.toMatch(/bonus|upparbetat|återstå|debiterbar vecka|inskriven dag/i);
  });
});

describe("Fortnox och PDF:en i appen", () => {
  it("Skapa i Fortnox: porten får raderna per artikel, fakturatexten och specifikationen som bilaga – raderna per ärende fryses i appen", async () => {
    const v = await qry(ekoRun, { month: "2027-01" });
    for (const l of v.invoices.flatMap((x) => x.lines).filter((x) => x.needsApproval)) {
      for (const ch of l.checks.filter((c) => c.kind === "zero_week" && c.severity === "needs_approval")) {
        await cmd(billingApproveZeroWeek, { month: "2027-01", caseId: l.caseId, weekKey: ch.weekKey!, note: "Kontrollerat med samordnaren." });
      }
    }
    expect(await cmd(invoiceSetBuyerRef, { month: "2027-01", invoiceId: JAN, reference: "55102938" })).toMatchObject({ ok: true });
    expect(await cmd(billingApproveInvoice, { month: "2027-01", invoiceId: JAN })).toMatchObject({ ok: true });
    rt.fortnox.calls.length = 0;
    expect(await cmd(billingSendFortnox, { month: "2027-01", invoiceIds: [JAN] })).toMatchObject({ ok: true, created: [JAN] });
    const [inv, att] = rt.fortnox.calls;
    if (inv?.kind !== "invoice" || att?.kind !== "attachment") throw new Error("porten fick inte fakturan och bilagan");
    expect(inv.invoice.rows.length).toBeLessThan(20);
    expect(inv.invoice.rows.every((r) => /^Deltagarveckor jan 2027 – avtalsområde [A-L]$|^Progression$/.test(r.description))).toBe(true);
    expect(inv.invoice.text).toMatch(/Specifikation per ärendenummer i bilagan\.$/);
    expect(inv.invoice.buyerReference).toBe("55102938");
    expect(att).toMatchObject({ documentNumber: inv.documentNumber, filename: "specifikation-faktura-2027-01.pdf" });
    // Appen: fakturan har numret från porten och raderna per ärende är frysta som förut.
    expect(rt.raw().get("invoice_drafts", JAN)).toMatchObject({ status: "fortnox_created", fortnoxDocumentNumber: inv.documentNumber });
    expect(rt.store.rows("invoice_lines").filter((l) => l.invoiceDraftId === JAN)).toHaveLength(129);
    const total = rt.store.rows("invoice_lines").filter((l) => l.invoiceDraftId === JAN).reduce((n, l) => n + Math.round(l.quantity * l.unitPriceOre), 0);
    expect(inv.invoice.rows.reduce((n, r) => n + r.quantity * r.unitPriceOre, 0)).toBe(total);
  });

  it("bara ekonomen tar fram specifikationen – loggas som export.billing med bara fakturans id och månaden", async () => {
    const before = rt.store.rows("audit_log").length;
    const res = await cmd(ekoSpecification, { month: "2027-01", invoiceId: JAN });
    if (!res.ok) throw new Error(res.message);
    expect(res.filename).toBe("specifikation-faktura-2027-01.pdf");
    expect(res.spec.weeks).toHaveLength(125);
    const log = rt.store.rows("audit_log").slice(before);
    expect(log.map((l) => [l.action, l.entityId, l.details])).toEqual([["export.billing", JAN, { format: "pdf", month: "2027-01" }]]);
    for (const who of [as("u-karin", "chef"), as("u-johan", "avtalsansvarig"), as("u-sara", "samordnare"), as("u-erik", "coach"), as("k-maria", "kommun_handlaggare")]) {
      await expect(cmd(ekoSpecification, { month: "2027-01", invoiceId: JAN }, who), who.role).rejects.toBeInstanceOf(ApiError);
    }
  });
});
