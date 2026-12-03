// Incitamentsmodellen i faktureringen (Karims beslut 2026-12-03, SPEC §7.15 och §7.17): bonusstegen på månadens faktura med
// deltagarveckorna, fakturerade när anspråket skickas – en rad per anspråk med artikeln och priset ur prislistan, taket i den ordning
// anspråken skickades, kreditering när kommunen avslår eller Miljonbemanning återtar ett fakturerat anspråk, frysta rader och
// tilläggsfakturor som för veckorna. Ren logik – påhittade ärenden, alla värden ur Botkyrkas konfiguration.
import { describe, expect, it } from "vitest";
import { createSeed } from "@/data/seed";
import type { BonusClaim, Db, InvoiceLine } from "@/data/schema";
import { invoiceLookup, missingBillingRuns, monthInvoices, reissueLines, type BillingMonth } from "./billing";
import {
  bonusAmounts, bonusBillableAt, bonusBillingMonths, bonusCreditAt, bonusLineIdOf, bonusMonthInvoices, bonusOpenLines, lineKeyOf,
} from "./bonus-billing";
import { stepKind } from "./bonus";
import { BOTKYRKA_CONFIG, bonusBillingModel, DEFAULT_ORG_SETTINGS } from "./config";
import { domainEnv } from "./env";
import { cfgWith, mkCase, mkInvoiceDraft, mkPriceItem, testDb, testEnv } from "./test-data";

const M = bonusBillingModel(BOTKYRKA_CONFIG)!;
/** Bonusstegens priser (öre exkl. moms) – samma som incitamentsmodellen. */
const PRICES: [number, number][] = [[1, 150000], [2, 300000], [3, 600000], [4, 400000], [5, 200000]];
const BONUS_ITEMS = PRICES.map(([step, priceOre]) =>
  mkPriceItem({ id: `pi-bonus-${step}`, areaCode: "", code: `BOT-BONUS-${step}`, unit: "bonus_step", priceOre, fortnoxArticleNo: `BOT-BONUS-${step}` }));
const ITEMS = [mkPriceItem({ areaCode: "G", priceOre: 166800 }), ...BONUS_ITEMS].map((p) => (p.unit === "bonus_step" ? { ...p, areaCode: null } : p));
const C = mkCase({ id: "case-1", caseNumber: "BOT-26-0001", startDate: "2026-11-02", confirmedAt: "2026-10-20T10:00", plannedStart: "2026-11-02" });

const mkClaim = (p: Partial<BonusClaim> & { id: string; step: number; status: BonusClaim["status"] }): BonusClaim => ({
  caseId: C.id, contractId: "c-bot", kind: stepKind(p.step), source: "auto", basis: "", evidencePaths: [], outcomeEventId: null, followsClaimId: null, reachedOn: "2027-01-05",
  verificationKind: null, verificationOn: null, checklist: {}, snapshot: {}, createdBy: "system", createdAt: "2027-01-02T06:00", submittedAt: null, submittedBy: "u-amira",
  withdrawnBy: null, withdrawnAt: null, customerDecision: null, decidedBy: null, decidedAt: null, decisionNote: null, amountOre: null, invoiceDraftId: null, ...p,
});
const sent = (id: string, step: number, at: string, more: Partial<BonusClaim> = {}) => mkClaim({ status: "submitted", ...more, id, step, submittedAt: at });
const db = (claims: BonusClaim[], more: Partial<Db> = {}): Db => testDb({ cases: [C], price_items: ITEMS, bonus_claims: claims, ...more });
/** En skapad faktura (manuellt fakturerad) med frysta rader. */
const created = (month: string, lines: Omit<InvoiceLine, "invoiceDraftId">[], grouping = "avtal", kind: "periodic" | "bonus" = "periodic") => {
  const d = mkInvoiceDraft({ month, groupingKey: grouping, kind, status: "manual", manualInvoiceNo: `F-${month}`, buyerReference: "55102938" });
  return { draft: d, lines: lines.map((l) => ({ ...l, invoiceDraftId: d.id })) };
};
const chargeRow = (invoiceId: string, k: BonusClaim, priceOre: number): Omit<InvoiceLine, "invoiceDraftId"> => ({
  id: bonusLineIdOf(invoiceId, k.caseId, k.step as number), caseId: k.caseId, priceItemId: `pi-bonus-${k.step}`, quantity: 1, unitPriceOre: priceOre, vatRate: 25,
  description: `BOT-26-0001 · Bonussteg ${k.step}`, isoWeeks: [], zeroAttendanceWeeks: [], note: "", bonusClaimId: k.id,
});
const env = (now = "2027-03-10T09:00", cfg = BOTKYRKA_CONFIG) => testEnv({ now, cfg });
const bonusRows = (bm: BillingMonth) => bm.lines.filter((l) => l.bonusClaimId).map((l) => [l.bonusStep, l.quantity, l.amountOre, l.bonusCredit ?? false]);

describe("bonus.invoiceOn: när ett anspråk blir fakturerbart", () => {
  it("submitted: när det skickades – medan det är skickat eller godkänt; approved: när kommunen godkände", () => {
    const k = sent("k3", 3, "2027-01-11T09:40");
    const approved = { ...k, status: "approved" as const, decidedAt: "2027-02-03T10:00" };
    expect(bonusBillableAt(k, M)).toBe("2027-01-11T09:40");
    expect(bonusBillableAt(approved, M)).toBe("2027-01-11T09:40");
    expect(bonusBillableAt({ ...k, status: "suggested", submittedAt: null }, M)).toBeNull();
    expect(bonusBillableAt({ ...k, status: "rejected", decidedAt: "2027-01-20T10:00" }, M)).toBeNull();
    const OLD = { ...M, invoiceOn: "approved" as const };
    expect(bonusBillableAt(k, OLD)).toBeNull();
    expect(bonusBillableAt(approved, OLD)).toBe("2027-02-03T10:00");
    expect(bonusCreditAt({ status: "rejected", decidedAt: "2027-02-10T10:00", withdrawnAt: null })).toBe("2027-02-10T10:00");
    expect(bonusCreditAt({ status: "withdrawn", decidedAt: null, withdrawnAt: "2027-02-12T10:00" })).toBe("2027-02-12T10:00");
    expect(bonusCreditAt({ status: "approved", decidedAt: "2027-02-10T10:00", withdrawnAt: null })).toBeNull();
  });
});

describe("veckorna och bonusstegen på samma faktura (Karims beslut 2026-12-03)", () => {
  it("januari: en faktura med ärendets veckor och en rad per skickat anspråk – artikel, pris och radtext ur prislistan och avtalet", () => {
    const bm = monthInvoices(db([sent("k3", 3, "2027-01-11T09:40"), sent("k5", 5, "2027-01-11T09:42")]), "2027-01", env());
    expect(bm.invoices).toHaveLength(1);
    const inv = bm.invoices[0];
    expect(inv.groupingKey).toBe("avtal");
    const week = inv.lines.find((l) => !l.bonusClaimId)!;
    expect(week.quantity).toBe(4);
    expect(inv.lines.filter((l) => l.bonusClaimId).map((l) => [l.lineText, l.articleNo, l.quantity, l.unitPriceOre, l.vatRate])).toEqual([
      ["BOT-26-0001 · Bonussteg 3 · Arbete eller studier", "BOT-BONUS-3", 1, 600000, 25],
      ["BOT-26-0001 · Bonussteg 5 · Snabbhetspremie", "BOT-BONUS-5", 1, 200000, 25],
    ]);
    expect(inv.lines[1].note).toMatch(/^Bonussteg 3 \(Arbete eller studier\) enligt incitamentsmodellen, skickat till kommunen /);
    // Deltagarveckor och bonussteg räknas för sig; summan är hela fakturans.
    expect([inv.quantity, inv.bonusSteps, inv.amountOre]).toEqual([4, 2, 4 * 166800 + 800000]);
    expect([bm.count, bm.weeks, bm.bonusLines, bm.totalOre]).toEqual([1, 4, 2, 4 * 166800 + 800000]);
    // Raderna har egna nycklar (veckorna per ärende, bonusstegen per anspråk).
    expect(inv.lines.map(lineKeyOf)).toEqual(["case-1", "k3", "k5"]);
  });
  it("kommunens beslut styr inte faktureringen: godkänt i februari står kvar i januari – ett förslag faktureras aldrig", () => {
    const k = sent("k3", 3, "2027-01-11T09:40", { status: "approved", decidedAt: "2027-02-03T10:00" });
    expect(bonusRows(monthInvoices(db([k, mkClaim({ id: "k1", step: 1, status: "suggested" })]), "2027-01", env()))).toEqual([[3, 1, 600000, false]]);
    expect(bonusRows(monthInvoices(db([k]), "2027-02", env()))).toEqual([]);
  });
  it("invoiceOn approved (beslutet 2026-11-04): faktureras i månaden kommunen godkände – ett skickat anspråk väntar", () => {
    const cfg = cfgWith((c) => {
      c.bonus = { ...c.bonus!, invoiceOn: "approved" };
    });
    const k = sent("k3", 3, "2027-01-11T09:40");
    expect(bonusRows(monthInvoices(db([k]), "2027-01", env(undefined, cfg)))).toEqual([]);
    const ok = { ...k, status: "approved" as const, decidedAt: "2027-02-03T10:00" };
    expect(bonusRows(monthInvoices(db([ok]), "2027-01", env(undefined, cfg)))).toEqual([]);
    expect(bonusRows(monthInvoices(db([ok]), "2027-02", env(undefined, cfg)))).toEqual([[3, 1, 600000, false]]);
  });
  it("utan anspråken i underlaget (bonus_claims saknas) och med en egen bonusfaktura (separateInvoice true): inga bonusrader på månadens faktura", () => {
    const d = db([sent("k3", 3, "2027-01-11T09:40")]);
    const { bonus_claims: _gone, ...rest } = d;
    void _gone;
    expect(bonusRows(monthInvoices(rest, "2027-01", env()))).toEqual([]);
    const separate = cfgWith((c) => {
      c.bonus = { ...c.bonus!, separateInvoice: true };
    });
    expect(bonusRows(monthInvoices(d, "2027-01", env(undefined, separate)))).toEqual([]);
    // … de står på bonusfakturan för månaden då de skickades.
    const bonus = bonusMonthInvoices(d, "c-bot", "2027-01", env(undefined, separate));
    expect(bonus.map((x) => [x.groupingKey, x.lines.map((l) => [l.bonusStep, l.amountOre])])).toEqual([["bonus", [[3, 600000]]]]);
  });
  it("ett pris som saknas för bonussteget stoppar hela fakturan – som veckornas priser", () => {
    const bm = monthInvoices(db([sent("k3", 3, "2027-01-11T09:40")], { price_items: ITEMS.filter((p) => p.code !== "BOT-BONUS-3") }), "2027-01", env());
    expect(bm.invoices[0].blocked).toBe(true);
    expect(bm.invoices[0].checks.find((c) => c.kind === "price")?.text).toMatch(/1 rad saknar pris\./);
  });
});

describe("taket 12 000 kr per deltagare – i den ordning anspråken skickades", () => {
  it("steg 3, 5 och 1 ryms; steg 2 sänks till taket och steg 4 blir 0 kr ('Taket är nått') – ett avslaget anspråk räknas inte", () => {
    const claims = [
      sent("k3", 3, "2027-01-05T09:00"), sent("k5", 5, "2027-01-05T09:01"), sent("k1", 1, "2027-01-10T09:00"), sent("k2", 2, "2027-01-20T09:00"), sent("k4", 4, "2027-01-25T09:00"),
      mkClaim({ id: "kx", step: 2, status: "rejected", submittedAt: "2027-01-03T09:00", decidedAt: "2027-01-04T10:00" }),
    ];
    const a = bonusAmounts(db(claims), "c-bot", M);
    expect(Object.fromEntries([...a].map(([id, x]) => [id, [x.amountOre, x.reduced]]))).toEqual({
      k3: [600000, false], k5: [200000, false], k1: [150000, false], k2: [250000, true], k4: [0, true],
    });
    const inv = monthInvoices(db(claims), "2027-01", env()).invoices[0];
    expect(inv.lines.filter((l) => l.bonusClaimId).reduce((n, l) => n + l.amountOre, 0)).toBe(1200000);
    expect(inv.lines.find((l) => l.bonusClaimId === "k2")?.checks.map((c) => c.kind)).toEqual(["bonus_cap"]);
    expect(inv.capped).toEqual([{ claimId: "k4", caseId: "case-1", caseNumber: "BOT-26-0001", step: 4, priceOre: 400000 }]);
  });
  it("ett steg som taket sänkt till 0 kr öppnar aldrig en egen faktura – efter att månadens faktura skapats står det på den, utan rad", () => {
    const claims = [sent("k3", 3, "2027-01-05T09:00"), sent("k5", 5, "2027-01-05T09:01"), sent("k1", 1, "2027-01-10T09:00"), sent("k2", 2, "2027-01-20T09:00")];
    const id = "inv-c-bot-2027-01-avtal";
    const jan = created("2027-01", [
      chargeRow(id, claims[0], 600000), chargeRow(id, claims[1], 200000), chargeRow(id, claims[2], 150000), chargeRow(id, claims[3], 250000),
      // Ärendets veckor står också på den skapade fakturan.
      ...(() => {
        const wk = monthInvoices(db(claims), "2027-01", env()).invoices[0].lines.find((l) => !l.bonusClaimId)!;
        return [{ id: `${id}:${C.id}`, caseId: C.id, priceItemId: wk.priceItemId, quantity: wk.quantity, unitPriceOre: wk.unitPriceOre, vatRate: 25, description: wk.lineText,
          isoWeeks: wk.weeks.map((w) => w.key), zeroAttendanceWeeks: [], note: "", bonusClaimId: null }];
      })(),
    ]);
    // Steg 4 skickas i januari efter att fakturan skapats – taket är nått.
    const all = [...claims, sent("k4", 4, "2027-01-28T09:00")];
    const bm = monthInvoices(db(all, { invoice_drafts: [jan.draft], invoice_lines: jan.lines }), "2027-01", env());
    expect(bm.invoices.map((x) => [x.groupingKey, x.created, x.lines.length])).toEqual([["avtal", true, 5]]);
    expect(bm.invoices[0].capped.map((x) => [x.claimId, x.step])).toEqual([["k4", 4]]);
    // En månad med bara ett steg som taket stoppar: ingen faktura.
    const feb = monthInvoices(db([...claims.map((k) => ({ ...k })), sent("k4", 4, "2027-02-03T09:00")], { invoice_drafts: [jan.draft], invoice_lines: jan.lines, cases: [{ ...C, status: "closed", endDate: "2027-01-29" }] }), "2027-02", env());
    expect(feb.invoices).toEqual([]);
  });
  it("ett fakturerat anspråk räknas med det fakturerade beloppet; ett krediterat (avslaget) frigör taket för senare anspråk", () => {
    const k3 = sent("k3", 3, "2026-12-05T09:00");
    const k5 = sent("k5", 5, "2026-12-05T09:01");
    const dec = created("2026-12", [chargeRow("inv-c-bot-2026-12-avtal", k3, 600000), chargeRow("inv-c-bot-2026-12-avtal", k5, 200000)]);
    const later = [sent("k1", 1, "2027-01-10T09:00"), sent("k4", 4, "2027-01-12T09:00")];
    const base = { invoice_drafts: [dec.draft], invoice_lines: dec.lines };
    expect(bonusRows(monthInvoices(db([k3, k5, ...later], base), "2027-01", env()))).toEqual([[1, 1, 150000, false], [4, 1, 250000, false]]);
    // Steg 3 avslaget i januari: krediteras i januari, och steg 4 får hela sitt pris.
    const rejected = { ...k3, status: "rejected" as const, decidedAt: "2027-01-08T10:00" };
    expect(bonusRows(monthInvoices(db([rejected, k5, ...later], base), "2027-01", env()))).toEqual([[1, 1, 150000, false], [3, -1, -600000, true], [4, 1, 400000, false]]);
  });
});

describe("kreditering när kommunen avslår eller Miljonbemanning återtar ett fakturerat anspråk", () => {
  const k = sent("k3", 3, "2027-01-11T09:40");
  const jan = created("2027-01", [chargeRow("inv-c-bot-2027-01-avtal", k, 600000)]);
  const base = { invoice_drafts: [jan.draft], invoice_lines: jan.lines };
  it("avslaget i februari: en kreditering på februaris faktura – antal −1, samma artikel och belopp, anmärkningen säger varför", () => {
    const rejected = { ...k, status: "rejected" as const, decidedAt: "2027-02-10T10:00", customerDecision: "rejected" as const };
    const feb = monthInvoices(db([rejected], base), "2027-02", env());
    const credit = feb.lines.find((l) => l.bonusCredit)!;
    expect([credit.quantity, credit.unitPriceOre, credit.amountOre, credit.articleNo, credit.priceItemId, credit.vatRate]).toEqual([-1, 600000, -600000, "BOT-BONUS-3", "pi-bonus-3", 25]);
    expect(credit.lineText).toBe("BOT-26-0001 · Kreditering bonussteg 3 · Arbete eller studier");
    expect(credit.note).toMatch(/^Kreditering av bonussteg 3 \(Arbete eller studier\) på fakturan för januari 2027 \(fakturanummer F-2027-01\): kommunen avslog anspråket /);
    expect(lineKeyOf(credit)).toBe("k3:kredit");
    // Januaris skapade faktura är oförändrad, och anspråket faktureras inte igen.
    expect(bonusRows(monthInvoices(db([rejected], base), "2027-01", env()))).toEqual([[3, 1, 600000, false]]);
    expect(monthInvoices(db([rejected], base), "2027-01", env()).invoices.filter((x) => x.lines.some((l) => l.bonusClaimId)).map((x) => [x.groupingKey, x.created])).toEqual([["avtal", true]]);
    // En gång: när krediteringen står på en skapad faktura kommer den inte igen.
    const febCreated = created("2027-02", [{ ...chargeRow("inv-c-bot-2027-02-avtal", rejected, 600000), id: "x:kredit", quantity: -1 }]);
    const after = { invoice_drafts: [jan.draft, febCreated.draft], invoice_lines: [...jan.lines, ...febCreated.lines] };
    expect(bonusRows(monthInvoices(db([rejected], after), "2027-02", env()))).toEqual([[3, -1, -600000, true]]);
    expect(monthInvoices(db([rejected], after), "2027-02", env()).invoices.filter((x) => x.lines.some((l) => l.bonusClaimId)).every((x) => x.created)).toBe(true);
    expect(bonusOpenLines(db([rejected], after), "c-bot", "2027-03", env()).lines).toEqual([]);
  });
  it("återtaget efter faktureringen: krediteras i månaden det återtogs; med reglerna i bonusBillingMonths", () => {
    const withdrawn = { ...k, status: "withdrawn" as const, withdrawnAt: "2027-03-02T10:00", withdrawnBy: "u-amira" };
    expect(bonusRows(monthInvoices(db([withdrawn], base), "2027-02", env()))).toEqual([]);
    const mar = monthInvoices(db([withdrawn], base), "2027-03", env("2027-03-10T09:00"));
    expect(bonusRows(mar)).toEqual([[3, -1, -600000, true]]);
    expect(mar.lines.find((l) => l.bonusCredit)?.note).toMatch(/Miljonbemanning återtog anspråket/);
    expect(bonusBillingMonths(db([withdrawn], base), "c-bot", BOTKYRKA_CONFIG)).toEqual(["2027-01", "2027-03"].slice(1));
  });
  it("en månad med bara en kreditering (insatsen avslutad): fakturan har en rad med negativt belopp och negativ moms – inga veckor", () => {
    const ended = { ...C, status: "closed" as const, endDate: "2027-01-29", plannedEnd: "2027-01-29" };
    const rejected = { ...k, status: "rejected" as const, decidedAt: "2027-03-04T10:00", customerDecision: "rejected" as const };
    const mar = monthInvoices(testDb({ cases: [ended], price_items: ITEMS, bonus_claims: [rejected], ...base }), "2027-03", env("2027-04-01T09:00"));
    expect(mar.invoices).toHaveLength(1);
    const inv = mar.invoices[0];
    expect(bonusRows(mar)).toEqual([[3, -1, -600000, true]]);
    expect([inv.lines.length, inv.quantity, inv.bonusSteps, inv.amountOre, inv.vatOre]).toEqual([1, 0, -1, -600000, -150000]);
    expect(inv.vat).toEqual([{ rate: 25, baseOre: -600000, vatOre: -150000 }]);
    expect([mar.count, mar.weeks, mar.bonusLines, mar.totalOre]).toEqual([0, 0, 1, -600000]);
    // Månaden får en fakturakörning fast den inte har några veckor.
    expect(bonusBillingMonths(testDb({ cases: [ended], bonus_claims: [rejected], ...base }), "c-bot", BOTKYRKA_CONFIG)).toContain("2027-03");
  });

  it("avslaget innan det fakturerades: ingen rad och ingen kreditering", () => {
    const early = { ...k, status: "rejected" as const, decidedAt: "2027-01-20T10:00" };
    for (const mk of ["2027-01", "2027-02"]) expect(bonusRows(monthInvoices(db([early]), mk, env()))).toEqual([]);
    expect(bonusBillingMonths(db([early]), "c-bot", BOTKYRKA_CONFIG)).toEqual([]);
  });
});

describe("frysta rader och tilläggsfaktura – som veckorna", () => {
  it("ett anspråk som skickades efter att månadens faktura skapades hamnar på en tilläggsfaktura för samma månad", () => {
    const k = sent("k3", 3, "2027-01-29T15:00");
    const jan = created("2027-01", [{
      id: "inv-c-bot-2027-01-avtal:case-1", caseId: "case-1", priceItemId: "pi-G", quantity: 4, unitPriceOre: 166800, vatRate: 25, description: "BOT-26-0001 · v. 1–4 2027",
      isoWeeks: ["2027-W01", "2027-W02", "2027-W03", "2027-W04"], zeroAttendanceWeeks: [], note: "", bonusClaimId: null,
    }]);
    const bm = monthInvoices(db([k], { invoice_drafts: [jan.draft], invoice_lines: jan.lines }), "2027-01", env());
    expect(bm.invoices.map((x) => [x.groupingKey, x.created, x.lines.map(lineKeyOf)])).toEqual([["avtal", true, ["case-1"]], ["avtal-tillagg-2", false, ["k3"]]]);
  });
  it("en fryst bonusrad täcker aldrig ärendets veckor – veckorna står kvar som underlag", () => {
    const k = sent("k3", 3, "2027-01-11T09:40");
    const jan = created("2027-01", [chargeRow("inv-c-bot-2027-01-avtal", k, 600000)]);
    const d = db([k], { invoice_drafts: [jan.draft], invoice_lines: jan.lines });
    expect(invoiceLookup(d).createdHolder(C, "2027-01", "2027-W02")).toBeNull();
    const bm = monthInvoices(d, "2027-01", env());
    expect(bm.invoices.map((x) => [x.groupingKey, x.lines.map(lineKeyOf)])).toEqual([["avtal", ["k3"]], ["avtal-tillagg-2", ["case-1"]]]);
  });
  it("ett anspråk på en skapad bonusfaktura från före beslutet faktureras aldrig igen", () => {
    const k = sent("k2", 2, "2026-12-10T10:15", { status: "approved", decidedAt: "2026-12-15T10:20" });
    const old = created("2026-12", [chargeRow("inv-c-bot-2026-12-bonus", k, 300000)], "bonus", "bonus");
    const d = db([k], { invoice_drafts: [old.draft], invoice_lines: old.lines });
    expect(bonusRows(monthInvoices(d, "2026-12", env()))).toEqual([]);
    // Bonusfakturan står kvar med sin frysta rad (separateInvoice false: inga öppna rader på bonusfakturor).
    expect(bonusMonthInvoices(d, "c-bot", "2026-12", env()).map((x) => [x.groupingKey, x.created, x.lines.map((l) => l.amountOre)])).toEqual([["bonus", true, [300000]]]);
    expect(bonusMonthInvoices(db([sent("k3", 3, "2027-01-11T09:40")]), "c-bot", "2027-01", env())).toEqual([]);
  });
  it("en returnerad faktura görs om med bonusraderna oförändrade (veckorna räknas om)", () => {
    const inv = monthInvoices(db([sent("k3", 3, "2027-01-11T09:40")]), "2027-01", env()).invoices[0];
    const again = reissueLines({ lines: inv.lines.map((l) => ({ ...l, frozen: true })) }, inv.lines.filter((l) => !l.bonusClaimId));
    expect(again.map((l) => [lineKeyOf(l), l.quantity, l.amountOre, l.frozen])).toEqual([["case-1", 4, 4 * 166800, false], ["k3", 1, 600000, false]]);
  });
  it("fakturakörningen: en månad med bara bonusrader får en körning", () => {
    const k = sent("k3", 3, "2027-04-11T09:40");
    const months = missingBillingRuns({ id: "c-bot", startsOn: "2026-09-10" }, { cases: [], invoice_drafts: [], billing_runs: [] }, "2027-05-02T09:00", null, BOTKYRKA_CONFIG, bonusBillingMonths(db([k]), "c-bot", BOTKYRKA_CONFIG));
    expect(months).toEqual(["2027-04"]);
  });
});

describe("testdatat (demoklockan 1 februari 2027)", () => {
  const seed = createSeed() as unknown as Db;
  const contract = seed.contracts.find((c) => c.id === "c-bot")!;
  const seedEnv = domainEnv(contract, seed.org_settings[0]?.settings ?? DEFAULT_ORG_SETTINGS, "2027-02-01T09:12");
  it("januaris faktura har de skickade stegen med veckorna – inte decembers bonusfaktura igen och inte det avslagna", () => {
    const jan = monthInvoices(seed, "2027-01", seedEnv);
    const rows = jan.lines.filter((l) => l.bonusClaimId).map((l) => [l.caseNumber, l.bonusStep, l.amountOre]);
    expect(rows).toEqual([["BOT-26-0008", 3, 600000], ["BOT-26-0008", 5, 200000], ["BOT-26-0027", 3, 600000], ["BOT-26-0027", 5, 200000]]);
    expect(jan.invoices).toHaveLength(1);
    expect(bonusRows(monthInvoices(seed, "2026-12", seedEnv))).toEqual([]);
    expect(bonusRows(monthInvoices(seed, "2027-02", seedEnv))).toEqual([]);
    // Decembers bonusfaktura (skapad före beslutet) står kvar.
    expect(bonusMonthInvoices(seed, "c-bot", "2026-12", seedEnv).map((x) => [x.created, x.lines.length])).toEqual([[true, 1]]);
  });
});
