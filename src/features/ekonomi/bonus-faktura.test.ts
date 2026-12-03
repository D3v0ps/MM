// Incitamentsmodellen i faktureringen (Karims beslut 2026-12-03) mot hela testdatat i minnet (samma hanterare och policy.ts som appen och
// prototypen): bonusstegen står på månadens faktura med veckorna och faktureras när anspråket skickas; en skapad faktura fryser dem med
// fasta id:n; kommunens avslag och Miljonbemannings återtagande av ett fakturerat steg krediteras på nästa faktura; ekonomen ser
// beloppen – aldrig coachen eller kommunen. Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import "@/api/handlers";
import { coachSubmits } from "@/features/bonus/coach-submits.test-helper";
import type { Actor, Role } from "@/api/roles";
import { ApiError } from "@/api/server";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type DemoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { bonusDecide, bonusPortal, bonusReview, bonusSubmit, bonusWithdraw } from "@/features/bonus/api";
import { billingApproveZeroWeek, billingMarkManual, ekoBonus, ekoCase, ekoPreview, ekoRun, ekoStart, invoiceSetBuyerRef } from "./api";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
let clock: DemoClock;
beforeEach(() => {
  clock = demoClock(DEMO_START);
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock });
  // Coachen skickar (bonus.autoSubmit av) – faktureringen är densamma vem som skickar; det automatiska skickandet prövas i
  // src/features/bonus/auto-skicka.test.ts.
  coachSubmits(rt);
});
const as = (userId: string, role: Role): Actor => listPersonas(rt.raw()).find((x) => x.actor.userId === userId && x.actor.role === role)!.actor;
const lars = () => as("u-lars", "ekonom");
const maria = () => as("k-maria", "kommun_handlaggare");
const erik = () => as("u-erik", "coach");
const rows = <N extends TableName>(name: N): Tables[N][] => rt.store.rows(name);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const q = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor = lars()) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cmd = (def: { key: string }, input: unknown, actor: Actor = lars()): Promise<any> => rt.run("command", def.key, input, actor);

const JAN = "inv-c-bot-2027-01-avtal";
const FEB = "inv-c-bot-2027-02-avtal";
/** BOT-26-0027: steg 3 och 5 skickade 28 januari, väntar på kommunens beslut. */
const SENT3 = "bonus-case-260027-3-1";
const SENT5 = "bonus-case-260027-5-1";
/** BOT-26-0043: förslag till steg 3 och 5 (granskas av Erik). */
const S3 = "bonus-case-260043-3-1";
const bonusOf = (lines: { bonusStep?: number; caseNumber: string; amountOre: number; quantity: number; bonusCredit?: boolean; lineKey: string }[]) =>
  lines.filter((l) => l.bonusStep != null).map((l) => [l.caseNumber, l.bonusStep, l.quantity, l.amountOre, !!l.bonusCredit]);

/** Skapa månadens faktura manuellt (reservvägen): veckor utan närvaro godkända, beställarreferensen och fakturanumret. */
async function markManual(month: string, invoiceId: string, invoiceNo: string) {
  const v = await q(ekoRun, { month });
  for (const l of v.invoices.flatMap((x) => x.lines).filter((x) => x.needsApproval)) {
    for (const ch of l.checks.filter((c) => c.kind === "zero_week" && c.severity === "needs_approval")) {
      await cmd(billingApproveZeroWeek, { month, caseId: l.caseId, weekKey: ch.weekKey!, note: "Kontrollerat med samordnaren." });
    }
  }
  await cmd(invoiceSetBuyerRef, { month, invoiceId, reference: "55102938" });
  return cmd(billingMarkManual, { month, invoiceId, invoiceNo });
}

describe("bonusstegen på månadens faktura – fakturerade när anspråket skickas (Karims beslut 2026-12-03)", () => {
  it("januari: en faktura med veckorna och de fyra skickade stegen – ingen egen bonusfaktura, fakturatexten räknar stegen", async () => {
    const run = await q(ekoRun, { month: "2027-01" });
    expect(run.invoices.map((x) => x.id)).toEqual([JAN]);
    const inv = run.invoices[0];
    expect(bonusOf(inv.lines)).toEqual([
      ["BOT-26-0008", 3, 1, 600000, false], ["BOT-26-0008", 5, 1, 200000, false], ["BOT-26-0027", 3, 1, 600000, false], ["BOT-26-0027", 5, 1, 200000, false],
    ]);
    expect([inv.quantity, inv.bonusSteps, inv.lines.length]).toEqual([357, 4, 129]);
    // Raderna har egna nycklar – veckorna per ärende och stegen per anspråk.
    expect(new Set(inv.lines.map((l) => l.lineKey)).size).toBe(inv.lines.length);
    const step3 = inv.lines.find((l) => l.lineKey === SENT3)!;
    expect([step3.lineText, step3.articleNo, step3.bonusLabel]).toEqual(["BOT-26-0027 · Bonussteg 3 · Arbete eller studier", "BOT-BONUS-3", "Arbete eller studier"]);
    const p = (await q(ekoPreview, { month: "2027-01", invoiceId: JAN })).preview!;
    // Karims beslut 2026-12-03 (H): fakturatexten räknar ärendena med progression och hänvisar till bilagan.
    expect(p.invoiceText).toContain("Progression: 2 ärenden. Specifikation per ärendenummer i bilagan.");
    expect(p.spec?.rows.filter((r) => r.kind === "progression").map((r) => [r.articleNo, r.text, r.quantity])).toEqual([["BOT-BONUS-3", "Progression", 2], ["BOT-BONUS-5", "Progression", 2]]);
    expect(p.notes[SENT3]).toMatch(/^Bonussteg 3 \(Arbete eller studier\) enligt incitamentsmodellen, skickat till kommunen 28 jan 2027\.$/);
    expect((await q(ekoBonus, {})).invoices.filter((x) => x.month === "2027-01")).toEqual([]);
  });

  it("ett steg som skickas i februari står på februaris faktura – kommunens beslut flyttar det inte", async () => {
    const review = (await q(bonusReview, { claimId: S3 }, erik()))!;
    expect(review.invoicedWhenSent).toBe(true);
    expect(await cmd(bonusSubmit, { claimId: S3, basis: "", reachedOn: "2026-12-19", verificationKind: "anställningsbevis", verificationOn: "2026-12-17", checklist: {} }, erik()))
      .toMatchObject({ ok: true });
    expect(bonusOf((await q(ekoRun, { month: "2027-02" })).invoices.flatMap((x) => x.lines))).toEqual([["BOT-26-0043", 3, 1, 600000, false]]);
    // Kommunen godkänner januaris skickade steg i februari: de står kvar i januari.
    expect(await cmd(bonusDecide, { claimId: SENT3, decision: "approved" }, maria())).toMatchObject({ ok: true });
    expect(bonusOf((await q(ekoRun, { month: "2027-01" })).invoices.flatMap((x) => x.lines)).map((r) => r.slice(0, 2))).toContainEqual(["BOT-26-0027", 3]);
    expect(bonusOf((await q(ekoRun, { month: "2027-02" })).invoices.flatMap((x) => x.lines)).map((r) => r.slice(0, 2))).toEqual([["BOT-26-0043", 3]]);
  });

  it("manuellt fakturerad: stegen fryses med fasta id:n – och faktureras aldrig igen", async () => {
    expect(await markManual("2027-01", JAN, "20270131")).toEqual({ ok: true });
    const frozen = rows("invoice_lines").filter((l) => l.invoiceDraftId === JAN && l.bonusClaimId);
    expect(frozen.map((l) => [l.id, l.quantity, l.unitPriceOre, l.bonusClaimId]).sort()).toEqual([
      [`${JAN}:case-260008:steg3`, 1, 600000, "bonus-case-260008-3-1"], [`${JAN}:case-260008:steg5`, 1, 200000, "bonus-case-260008-5-1"],
      [`${JAN}:case-260027:steg3`, 1, 600000, SENT3], [`${JAN}:case-260027:steg5`, 1, 200000, SENT5],
    ]);
    // Inga veckor täcks av bonusraderna: alla ärendens veckor står på samma skapade faktura.
    const run = await q(ekoRun, { month: "2027-01" });
    expect(run.invoices.map((x) => [x.id, x.created])).toEqual([[JAN, true]]);
    expect(bonusOf((await q(ekoRun, { month: "2027-02" })).invoices.flatMap((x) => x.lines))).toEqual([]);
  });

  it("kommunen avslår ett fakturerat steg i februari: krediteringen står på februaris faktura och fryses när den skapas", async () => {
    expect(await markManual("2027-01", JAN, "20270131")).toEqual({ ok: true });
    expect(await cmd(bonusDecide, { claimId: SENT3, decision: "rejected", note: "För få timmar i veckan." }, maria())).toMatchObject({ ok: true });
    // Steg 5 som bygger på steg 3 återtas med avslaget – också det krediteras.
    expect(rt.raw().get("bonus_claims", SENT5)?.status).toBe("withdrawn");
    const feb = (await q(ekoRun, { month: "2027-02" })).invoices.flatMap((x) => x.lines);
    expect(bonusOf(feb)).toEqual([["BOT-26-0027", 3, -1, -600000, true], ["BOT-26-0027", 5, -1, -200000, true]]);
    const credit = feb.find((l) => l.lineKey === `${SENT3}:kredit`)!;
    expect(credit.lineText).toBe("BOT-26-0027 · Kreditering bonussteg 3 · Arbete eller studier");
    const p = (await q(ekoPreview, { month: "2027-02", invoiceId: FEB })).preview!;
    expect(p.notes[`${SENT3}:kredit`]).toMatch(/^Kreditering av bonussteg 3 \(Arbete eller studier\) på fakturan för januari 2027 \(fakturanummer 20270131\): kommunen avslog anspråket /);
    // Februari slutar: fakturan skapas med krediteringarna (fasta id:n), och de kommer inte igen.
    clock.set("2027-03-01T09:00");
    expect(await markManual("2027-02", FEB, "20270228")).toEqual({ ok: true });
    expect(rows("invoice_lines").filter((l) => l.invoiceDraftId === FEB && l.bonusClaimId).map((l) => [l.id, l.quantity]).sort()).toEqual([
      [`${FEB}:case-260027:steg3:kredit`, -1], [`${FEB}:case-260027:steg5:kredit`, -1],
    ]);
    expect(bonusOf((await q(ekoRun, { month: "2027-03" })).invoices.flatMap((x) => x.lines))).toEqual([]);
  });

  it("Miljonbemanning återtar ett fakturerat steg: krediteras i månaden det återtogs; ett steg som återtas före faktureringen faktureras aldrig", async () => {
    expect(await markManual("2027-01", JAN, "20270131")).toEqual({ ok: true });
    expect(await cmd(bonusWithdraw, { claimId: SENT5 }, erik())).toMatchObject({ ok: true });
    expect(bonusOf((await q(ekoRun, { month: "2027-02" })).invoices.flatMap((x) => x.lines))).toEqual([["BOT-26-0027", 5, -1, -200000, true]]);
  });

  it("ärendets fakturaunderlag: bonusstegen per månad med fakturan – debiteringen och krediteringen", async () => {
    const steps = async () => (await q(ekoCase, { caseId: "case-260027" }))!.bonus.map((x) => [x.mk, x.step, x.label, x.credit, x.quantity, x.amountOre, x.invoiceId]);
    expect(await steps()).toEqual([["2027-01", 3, "Arbete eller studier", false, 1, 600000, JAN], ["2027-01", 5, "Snabbhetspremie", false, 1, 200000, JAN]]);
    expect(await markManual("2027-01", JAN, "20270131")).toEqual({ ok: true });
    expect(await cmd(bonusDecide, { claimId: SENT3, decision: "rejected" }, maria())).toMatchObject({ ok: true });
    const rows = (await q(ekoCase, { caseId: "case-260027" }))!.bonus;
    expect(rows.map((x) => [x.mk, x.step, x.credit, x.amountOre, x.status, x.invoiceNo])).toEqual([
      ["2027-01", 3, false, 600000, "manual", "20270131"], ["2027-01", 5, false, 200000, "manual", "20270131"],
      ["2027-02", 3, true, -600000, "open", null], ["2027-02", 5, true, -200000, "open", null],
    ]);
    // Ett ärende utan bonussteg har inga rader.
    expect((await q(ekoCase, { caseId: "case-260043" }))!.bonus).toEqual([]);
  });

  it("en månad som registrerades med bara veckorna före avtalsändringen (DRIFT): stegen hamnar på en tilläggsfaktura för månaden", async () => {
    // Före den manuella filen: egen bonusfaktura när kommunen godkänt (beslutet 2026-11-04).
    const k = rt.raw().get("contracts", "c-bot")!;
    const now = structuredClone(k.config);
    const before = structuredClone(k.config);
    before.bonus = { ...before.bonus!, separateInvoice: true, invoiceOn: "approved" };
    rt.store.updateRow("contracts", k.id, { config: before });
    // Karims faktura för januari hade bara veckorna: ekonomen registrerar den.
    expect(await markManual("2027-01", JAN, "20270131")).toEqual({ ok: true });
    expect(rows("invoice_lines").filter((l) => l.invoiceDraftId === JAN && l.bonusClaimId)).toEqual([]);
    // Den manuella filen körs: de skickade stegen står på Tilläggsfaktura 2 för januari – de har aldrig fakturerats.
    rt.store.updateRow("contracts", k.id, { config: now });
    const run = await q(ekoRun, { month: "2027-01" });
    expect(run.invoices.map((x) => [x.groupingKey, x.created])).toEqual([["avtal", true], ["avtal-tillagg-2", false]]);
    const extra = run.invoices[1];
    expect(bonusOf(extra.lines).map((r) => r.slice(0, 2))).toEqual([["BOT-26-0008", 3], ["BOT-26-0008", 5], ["BOT-26-0027", 3], ["BOT-26-0027", 5]]);
    expect(extra.lines.every((l) => l.bonusStep != null)).toBe(true);
    // Fakturering: tilläggsfakturan saknar beställarreferens och står under Att åtgärda.
    expect((await q(ekoStart, {})).refInvoices.map((x) => x.invoiceId)).toContain(extra.id);
    // Förhandsvisningen av en faktura med bara bonussteg: perioden är månaden och texten räknar inga veckor.
    const p = (await q(ekoPreview, { month: "2027-01", invoiceId: extra.id })).preview!;
    expect(p.period).toEqual(["2027-01-01", "2027-01-31"]);
    expect(p.invoiceText).toBe("Avtal 332026110 (AVN/2026:00048). Progression: 2 ärenden. Specifikation per ärendenummer i bilagan.");
    // Och den registreras som en vanlig faktura: referensen och Markera som manuellt fakturerad.
    expect(await cmd(invoiceSetBuyerRef, { month: "2027-01", invoiceId: extra.id, reference: "55102938" })).toMatchObject({ ok: true });
    expect(await cmd(billingMarkManual, { month: "2027-01", invoiceId: extra.id, invoiceNo: "20270132" })).toEqual({ ok: true });
    expect((await q(ekoRun, { month: "2027-01" })).invoices.map((x) => [x.groupingKey, x.created])).toEqual([["avtal", true], ["avtal-tillagg-2", true]]);
  });

  it("ett steg som återtas innan fakturan skapas: ingen rad och ingen kreditering", async () => {
    expect(await cmd(bonusWithdraw, { claimId: SENT5 }, erik())).toMatchObject({ ok: true });
    expect(bonusOf((await q(ekoRun, { month: "2027-01" })).invoices.flatMap((x) => x.lines)).map((r) => r.slice(0, 2))).not.toContainEqual(["BOT-26-0027", 5]);
    expect(bonusOf((await q(ekoRun, { month: "2027-02" })).invoices.flatMap((x) => x.lines))).toEqual([]);
  });
});

describe("beloppen bara för ekonomen – aldrig coachen eller kommunen", () => {
  /** Belopp, priser och artiklar för bonusstegen. */
  const MONEY = /\d[  ]kr(?![a-zåäö])|"(price|priceOre|amountOre|totalOre|capOre|unitPriceOre)"|BOT-BONUS-/i;
  it("ekonomen ser stegens belopp; coachens granskning och kommunens beslut har inga belopp – och inga andra läser fakturan", async () => {
    expect(JSON.stringify(await q(ekoRun, { month: "2027-01" }))).toMatch(/"amountOre":600000/);
    expect(JSON.stringify(await q(bonusReview, { claimId: SENT3 }, erik()))).not.toMatch(MONEY);
    expect(JSON.stringify(await q(bonusPortal, { claimId: SENT3 }, maria()))).not.toMatch(MONEY);
    for (const who of [erik(), maria(), as("u-sara", "samordnare"), as("u-karin", "chef")]) {
      await expect(q(ekoRun, { month: "2027-01" }, who), who.role).rejects.toBeInstanceOf(ApiError);
      await expect(q(ekoStart, {}, who), who.role).rejects.toBeInstanceOf(ApiError);
    }
  });
});
