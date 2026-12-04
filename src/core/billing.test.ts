import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSeed } from "@/data/seed";
import { withoutAreaChanges } from "@/data/seed/decisions-2026-10-22";
import { withoutFirstMeetingDemo } from "@/data/seed/decisions-2026-11-09";
import { withoutBonusBilling } from "@/data/seed/decisions-2026-12-03";
import type { Case, Db, InvoiceDraft, InvoiceLine } from "@/data/schema";
import {
  billableWeeks, billingLines, billingRunIdOf, buyerRefProblem, CONTRACT_GROUP, groupingKeyOf, invoiceIdOf, invoiceLookup, invoiceRefProblem, invoiceStatus, missingBillingRuns,
  monthEnded, monthInvoices, notStartedSpan, parseGroupingKey, planCouldMeet, plannedStartOf, priceProblemOf, priceStopCheck, unbilledOld, vatBreakdown, weekText,
} from "./billing";
import { effectiveMonthOf } from "./area-changes";
import { areaChangeFrom, DEFAULT_ORG_SETTINGS, type AreaChangeFrom } from "./config";
import { domainEnv } from "./env";
import { planActivities } from "./schedule";
import { startChangeLock, startChangeMonths } from "./start-date";
import { cfgWith, mkActivity, mkAttendance, mkBillingRun, mkCase, mkInvoiceDraft, mkPriceItem, testDb, testEnv } from "./test-data";

const env = testEnv();
const price = [mkPriceItem({ areaCode: "G", priceOre: 139800 }), mkPriceItem({ areaCode: "E", priceOre: 156200 })];

// c1: start onsdag 30 dec, slut tisdag 19 jan, v. 2 pausad. Närvaro v. 1, ogiltig frånvaro v. 3, oregistrerat v. 2.
const c1 = mkCase({ id: "c1", caseNumber: "BOT-27-0001", status: "closed", startDate: "2026-12-30", endDate: "2027-01-19", pausedWeeks: ["2027-W02"], orderValueWeeks: 4 });
const c1Acts = [
  mkActivity({ id: "a1", caseId: "c1", startsAt: "2027-01-05T10:00" }),
  mkActivity({ id: "a2", caseId: "c1", startsAt: "2027-01-07T10:00" }),
  mkActivity({ id: "a3", caseId: "c1", startsAt: "2027-01-12T10:00" }),
  mkActivity({ id: "a4", caseId: "c1", startsAt: "2027-01-18T10:00" }),
];
const c1Att = [
  mkAttendance({ activityId: "a1", caseId: "c1", status: "present" }),
  mkAttendance({ activityId: "a2", caseId: "c1", status: "late" }),
  mkAttendance({ activityId: "a4", caseId: "c1", status: "absent_invalid" }),
];
const base = testDb({ cases: [c1], activities: c1Acts, attendance: c1Att, price_items: price });

/** En sparad faktura för månaden (avtalets grupp) med status och referens. */
const draft = (month: string, p: Partial<InvoiceDraft> = {}): InvoiceDraft =>
  mkInvoiceDraft({ month, id: invoiceIdOf("c-bot", month, p.groupingKey ?? CONTRACT_GROUP), ...p });
/** En fryst rad på en skapad faktura. */
const frozen = (invoiceDraftId: string, caseId: string, weeks: string[], unitPriceOre = 139800): InvoiceLine => ({
  id: `${invoiceDraftId}:${caseId}`, invoiceDraftId, caseId, priceItemId: "pi-G", quantity: weeks.length, unitPriceOre, vatRate: 25, description: `rad ${caseId}`,
  isoWeeks: weeks, zeroAttendanceWeeks: [], note: "", bonusClaimId: null,
});

describe("debiterbara veckor", () => {
  it("alla ISO-veckor med minst en inskriven dag; pausade markeras; torsdagen avgör månaden", () => {
    const w = billableWeeks(c1, base, env);
    expect(w.map((x) => x.key)).toEqual(["2026-W53", "2027-W01", "2027-W02", "2027-W03"]);
    expect(w.map((x) => x.monthKey)).toEqual(["2026-12", "2027-01", "2027-01", "2027-01"]);
    expect(w.map((x) => x.paused)).toEqual([false, false, true, false]);
    expect(w.map((x) => x.partial)).toEqual([true, false, false, true]);
    expect(w.map((x) => x.enrolledDays)).toEqual([5, 7, 7, 2]);
  });
  it("flaggar vecka utan närvaro och saknad registrering", () => {
    const w = billableWeeks(c1, base, env);
    expect(w[1]).toMatchObject({ planned: 2, attended: 2, registered: 2, zeroAttendance: false, missingRegistration: false });
    expect(w[2]).toMatchObject({ planned: 1, registered: 0, zeroAttendance: false, missingRegistration: true });
    expect(w[3]).toMatchObject({ planned: 1, attended: 0, registered: 1, zeroAttendance: true });
  });
  it("en hel vecka som är slut utan ett enda tillfälle flaggas som vecka utan närvaro (startdatum som flyttats bakåt)", () => {
    // Start onsdag 6 jan (v. 1 delvis), tillfällen bara i v. 4 (25 jan), v. 3 pausad. Klockan måndag 1 feb 09.12 – v. 5 pågår.
    const c = mkCase({ id: "c5", caseNumber: "BOT-27-0005", startDate: "2027-01-06", pausedWeeks: ["2027-W03"], orderValueWeeks: 8 });
    const db = testDb({ cases: [c], activities: [mkActivity({ id: "a5", caseId: "c5", startsAt: "2027-01-25T10:00" })], attendance: [], price_items: price });
    const w = billableWeeks(c, db, env);
    expect(w.map((x) => [x.key, x.planned, x.partial, x.paused, x.zeroAttendance, x.missingRegistration])).toEqual([
      ["2027-W01", 0, true, false, false, false], // delvis startvecka utan tillfällen: ingen kontroll
      ["2027-W02", 0, false, false, true, false], // hel vecka, slut, inga tillfällen: Ingen närvaro
      ["2027-W03", 0, false, true, false, false], // pausad: debiteras inte
      ["2027-W04", 1, false, false, false, true], // ett tillfälle utan registrering: Närvaro saknas
      ["2027-W05", 0, false, false, false, false], // innevarande vecka: tillfällena har inte varit än
    ]);
    const [l] = billingLines(db, "2027-01", env);
    expect(l.needsApproval).toBe(true);
    expect(l.checks.filter((x) => x.kind === "zero_week").map((x) => [x.label, x.severity, x.text])).toEqual([
      ["Ingen närvaro v. 2 2027", "needs_approval", "Veckan är debiterbar men har inga tillfällen, till exempel efter ett startdatum som flyttats bakåt. Kontrollera med coachen och godkänn innan fakturering."],
    ]);
  });
  it("en helgvecka där alla veckoplanens dagar är helgdagar flaggas inte – julveckan och nyårsveckan med bara torsdag", () => {
    // Veckoplanen har bara torsdag (möte) – tillfällena skapade som Starta insatsen gör (planActivities hoppar över helgdagar),
    // all närvaro registrerad. Julafton (tors 24/12, v. 52) och nyårsafton (tors 31/12, v. 53) ger inga tillfällen.
    const env11 = testEnv({ now: "2027-01-11T09:00" });
    const c = mkCase({ id: "c7", caseNumber: "BOT-26-0077", startDate: "2026-11-02", plannedEnd: "2027-04-30", plannedWeeks: 26, orderValueWeeks: 26 });
    const plan = [{ weekday: 3, kind: "möte" as const, time: "10:00", durationMin: 60, location: "Miljonbemanning" }];
    const acts = planActivities(plan, c.startDate!, c.plannedEnd!, { pausedWeeks: [] }).map((r, i) => mkActivity({ id: `a7-${i}`, caseId: c.id, startsAt: r.startsAt, kind: r.kind }));
    const att = acts.filter((x) => x.startsAt < env11.now).map((x) => mkAttendance({ activityId: x.id, caseId: c.id, status: "present" }));
    const db = testDb({ cases: [c], activities: acts, attendance: att, price_items: price });
    const [l] = billingLines(db, "2026-12", env11);
    expect(l.weeks.map((w) => [w.key, w.planned, w.zeroAttendance])).toEqual([
      ["2026-W49", 1, false], ["2026-W50", 1, false], ["2026-W51", 1, false], ["2026-W52", 0, false], ["2026-W53", 0, false],
    ]);
    expect(l.checks.filter((x) => x.kind === "zero_week")).toEqual([]);
    expect(l.needsApproval).toBe(false);
    // Samma plan, men torsdagens tillfälle i en vanlig vecka saknas (v. 50, 10 december): veckan flaggas som förut.
    const gap = testDb({ cases: [c], activities: acts.filter((x) => !x.startsAt.startsWith("2026-12-10")), attendance: att, price_items: price });
    const [g] = billingLines(gap, "2026-12", env11);
    expect(g.checks.filter((x) => x.kind === "zero_week").map((x) => [x.label, x.severity])).toEqual([["Ingen närvaro v. 50 2026", "needs_approval"]]);
  });
  it("planCouldMeet: veckoplanens dagar från närmaste vecka efter (annars före) med egna tillfällen – gruppaktiviteter räknas inte", () => {
    const thu = [mkActivity({ id: "t1", caseId: "c", startsAt: "2027-01-07T10:00" }), mkActivity({ id: "t2", caseId: "c", startsAt: "2027-01-14T10:00" })];
    expect(planCouldMeet(thu, "2026-12-21")).toBe(false); // julafton torsdag
    expect(planCouldMeet(thu, "2026-12-14")).toBe(true);
    // Ingen vecka efter: veckan före (torsdag 14 januari) – Kristi himmelsfärd torsdag 6 maj 2027.
    expect(planCouldMeet(thu, "2027-05-03")).toBe(false);
    expect(planCouldMeet(thu, "2027-05-10")).toBe(true);
    // En gruppaktivitet på tisdag gör inte tisdag till en plandag.
    const withGroup = [...thu, mkActivity({ id: "g1", caseId: "c", startsAt: "2027-01-05T13:00", kind: "yrkesmoment", groupActivityId: "ga-1" })];
    expect(planCouldMeet(withGroup, "2026-12-21")).toBe(false);
    // Inga egna tillfällen alls: ingen plan att gå efter – veckan räknas.
    expect(planCouldMeet([], "2026-12-21")).toBe(true);
  });
  it("pågående ärende: till och med innevarande vecka", () => {
    const c = mkCase({ id: "c9", startDate: "2027-01-20" });
    expect(billableWeeks(c, base, env).map((x) => x.key)).toEqual(["2027-W03", "2027-W04", "2027-W05"]);
  });
  it("inga veckor före start", () => {
    expect(billableWeeks(mkCase({ id: "c9", startDate: "2027-02-08" }), base, env)).toEqual([]);
    expect(billableWeeks(mkCase({ id: "c9", startDate: null }), base, env)).toEqual([]);
  });
  it("torsdagsregeln: veckan faktureras i månaden där torsdagen infaller", () => {
    // v. 40 2026: måndag 28 september, torsdag 1 oktober -> oktober
    const sept = mkCase({ id: "c8", caseNumber: "BOT-26-0008", status: "closed", startDate: "2026-09-28", endDate: "2026-10-02" });
    const db = testDb({ cases: [sept], price_items: price });
    expect(billableWeeks(sept, db, env).map((x) => [x.key, x.monthKey])).toEqual([["2026-W40", "2026-10"]]);
    expect(monthInvoices(db, "2026-09", env).invoices).toEqual([]);
    expect(monthInvoices(db, "2026-10", env).lines.map((x) => x.quantity)).toEqual([1]);
    // v. 13 2027: måndag 29 mars, torsdag 1 april -> april
    const mars = mkCase({ id: "c7", status: "closed", startDate: "2027-03-29", endDate: "2027-03-31" });
    expect(billableWeeks(mars, db, testEnv({ now: "2027-04-10T09:00" }))[0].monthKey).toBe("2027-04");
  });
});

describe("fakturarader per ärende och månad (räknas som förut)", () => {
  it("räknar veckor, belopp, upparbetat och återstående – en rad per ärende med ärendenumret som radtext", () => {
    const [l] = billingLines(base, "2027-01", env);
    expect(l).toMatchObject({
      month: "2027-01", caseId: "c1", caseNumber: "BOT-27-0001", areaCode: "G", quantity: 2, unitPriceOre: 139800, amountOre: 279600, vatRate: 25, articleNo: "BOT-G",
      priceItemId: "pi-G", caseBuyerReference: "55102938", casePurchaseOrderNumber: "", orderWeeks: 4, accruedWeeks: 3, remainingWeeks: 1, needsApproval: true,
      lineText: "BOT-27-0001 · v. 1, 3 2027",
    });
    expect(l.weeks.map((w) => w.key)).toEqual(["2027-W01", "2027-W03"]);
    expect(l.checks.map((c) => [c.kind, c.severity, c.label])).toEqual([
      ["zero_week", "needs_approval", "Ingen närvaro v. 3 2027"],
      ["paused", "info", "Pausad v. 2 2027"],
      ["partial", "info", "Delvis vecka"],
    ]);
    // Inga namn eller personnummer på raden – bara ärendenummer och veckor.
    expect(JSON.stringify(l)).not.toMatch(/Test|Testsson|personnummer/);
  });
  it("godkänd vecka utan närvaro kräver inte längre godkännande", () => {
    const db = { ...base, billing_week_approvals: [{ id: "c1:2027-W03", contractId: "c-bot", month: "2027-01", caseId: "c1", weekKey: "2027-W03", approvedBy: "u-lars", approvedAt: "2027-02-01T09:00", note: "Kontrollerad" }] };
    const [l] = billingLines(db, "2027-01", env);
    expect(l.needsApproval).toBe(false);
    expect(l.checks[0]).toMatchObject({ kind: "zero_week", severity: "approved", approval: { by: "u-lars", at: "2027-02-01T09:00", note: "Kontrollerad" } });
  });
  it("utan flaggning i avtalet blir veckan utan närvaro ingen kontroll", () => {
    const cfg = cfgWith((c) => { c.billing.flagZeroAttendanceWeeks = false; });
    expect(billingLines(base, "2027-01", { ...env, cfg })[0].checks.map((c) => c.kind)).toEqual(["paused", "partial"]);
  });
  it("överlapp: samma deltagare i två ärenden samma vecka", () => {
    const a = mkCase({ id: "c3", caseNumber: "BOT-26-0131", personId: "p-same", status: "closed", startDate: "2026-12-01", endDate: "2027-01-13" });
    const b = mkCase({ id: "c4", caseNumber: "BOT-27-0004", personId: "p-same", startDate: "2027-01-11" });
    const ov = billingLines(testDb({ cases: [a, b], price_items: price }), "2027-01", env).find((x) => x.caseId === "c3")?.checks.find((c) => c.kind === "overlap");
    expect(ov).toEqual({
      kind: "overlap", severity: "warning", label: "Överlappar BOT-27-0004",
      text: "Samma deltagare har ett annat ärende samma vecka (v. 2 2027). Samma vecka får bara faktureras en gång.",
    });
  });
  it("fler veckor än beställningen", () => {
    const c = mkCase({ id: "c5", caseNumber: "BOT-26-0005", startDate: "2026-12-01", orderValueWeeks: 2 });
    const [l] = billingLines(testDb({ cases: [c], price_items: price }), "2027-01", env);
    expect(l.accruedWeeks).toBe(9);
    expect(l.remainingWeeks).toBe(0);
    expect(l.checks.find((x) => x.kind === "over_order")?.text).toBe("Beställningen gäller 2 veckor men 9 veckor är upparbetade inklusive denna faktura.");
  });
  it("raderna sorteras på ärendenummer", () => {
    const cs = [mkCase({ id: "b", caseNumber: "BOT-27-0010", startDate: "2027-01-04" }), mkCase({ id: "a", caseNumber: "BOT-26-0100", startDate: "2027-01-04" })];
    expect(billingLines(testDb({ cases: cs, price_items: price }), "2027-01", env).map((x) => x.caseNumber)).toEqual(["BOT-26-0100", "BOT-27-0010"]);
  });
});

describe("byt yrkesområde (Karims beslut 2026-10-22 och 2026-12-02): fakturan följer yrkesområdet per månad", () => {
  // Bytt från G till E den 20 januari. Ärendet har E nu. Månaden bytet gäller från står på bytet (effectiveMonthOf med avtalets
  // billing.areaChangeFrom): bytesmånaden januari (Karims beslut 2026-12-02, Botkyrka) eller månaden efter, februari.
  const c = mkCase({ id: "c7", caseNumber: "BOT-26-0007", startDate: "2026-12-01", primaryAreaCode: "E", orderValueWeeks: 20 });
  const changeWith = (rule: AreaChangeFrom, changedAt = "2027-01-20T10:00") => ({
    id: "cac-1", contractId: "c-bot", caseId: "c7", fromArea: "G", toArea: "E", effectiveMonth: effectiveMonthOf(changedAt, rule), changedBy: "u-amira", changedAt, noteId: "note-1", seq: 1,
    fromTrack: "", toTrack: "", fromSecondaryArea: null,
  });
  const dbWith = (rule: AreaChangeFrom, changedAt?: string) => testDb({ cases: [c], price_items: price, case_area_changes: [changeWith(rule, changedAt)] });
  const lineOf = (db: ReturnType<typeof testDb>, month: string) => billingLines(db, month, env).map((l) => [l.areaCode, l.unitPriceOre])[0];

  it("bytesmånaden (Botkyrka): december på det gamla yrkesområdet, januari – bytesmånaden – och senare på det nya; pris och områdeskod", () => {
    expect(areaChangeFrom(env.cfg)).toBe("change_month");
    const db = dbWith(areaChangeFrom(env.cfg));
    expect(lineOf(db, "2026-12")).toEqual(["G", 139800]);
    expect(lineOf(db, "2027-01")).toEqual(["E", 156200]);
    expect(lineOf(db, "2027-02")).toEqual(["E", 156200]);
  });

  it("månaden efter (next_month): januari – bytesmånaden – på det gamla yrkesområdet, februari på det nya", () => {
    const db = dbWith("next_month");
    expect(lineOf(db, "2026-12")).toEqual(["G", 139800]);
    expect(lineOf(db, "2027-01")).toEqual(["G", 139800]);
    expect(lineOf(db, "2027-02")).toEqual(["E", 156200]);
  });

  it("månadsgränsen i Stockholmstid: ett byte 00.30 den 1 februari gäller februari, ett byte 23.59 den 31 januari gäller januari", () => {
    expect([lineOf(dbWith("change_month", "2027-02-01T00:30"), "2027-01"), lineOf(dbWith("change_month", "2027-02-01T00:30"), "2027-02")]).toEqual([["G", 139800], ["E", 156200]]);
    expect([lineOf(dbWith("change_month", "2027-01-31T23:59"), "2026-12"), lineOf(dbWith("change_month", "2027-01-31T23:59"), "2027-01")]).toEqual([["G", 139800], ["E", 156200]]);
  });

  it("utan byten: ärendets yrkesområde", () => {
    const [jan] = billingLines(testDb({ cases: [c], price_items: price }), "2027-01", env);
    expect([jan.areaCode, jan.unitPriceOre]).toEqual(["E", 156200]);
  });

  it("ofakturerade veckor räknas med priset för veckans månad", () => {
    const priceIn = (rule: AreaChangeFrom, month: string) =>
      new Set(unbilledOld(dbWith(rule), testEnv({ now: "2027-03-20T09:00" })).filter((x) => x.week.monthKey === month).map((x) => x.amountOre));
    expect(priceIn("change_month", "2026-12")).toEqual(new Set([139800]));
    expect(priceIn("change_month", "2027-01")).toEqual(new Set([156200]));
    expect(priceIn("next_month", "2027-01")).toEqual(new Set([139800]));
  });
});

describe("en faktura per avtal och månad med en rad per ärende (beslut 2026-10-07, synpunkt #13)", () => {
  const two = testDb({
    cases: [
      c1,
      mkCase({ id: "c2", caseNumber: "BOT-27-0002", startDate: "2027-01-04", primaryAreaCode: "E", buyerReference: "7730045120" }),
    ],
    activities: c1Acts, attendance: c1Att, price_items: price,
  });

  it("alla ärenden på samma faktura; summor och moms per momssats", () => {
    const bm = monthInvoices(two, "2027-01", env);
    expect(bm.invoices).toHaveLength(1);
    const [inv] = bm.invoices;
    expect(inv).toMatchObject({ id: "inv-c-bot-2027-01-avtal", groupingKey: "avtal", number: 1, stored: false, created: false, storedStatus: "draft" });
    expect(inv.lines.map((l) => [l.caseNumber, l.quantity, l.amountOre])).toEqual([["BOT-27-0001", 2, 279600], ["BOT-27-0002", 4, 4 * 156200]]);
    expect(inv.amountOre).toBe(279600 + 4 * 156200);
    expect(inv.vat).toEqual([{ rate: 25, baseOre: 279600 + 624800, vatOre: Math.round((904400 * 25) / 100) }]);
    expect(bm).toMatchObject({ count: 2, weeks: 6, totalOre: 904400, invoicePer: "contract_and_month" });
  });

  it("moms per momssats: två satser ger två momsrader", () => {
    expect(vatBreakdown([{ vatRate: 25, amountOre: 100000 }, { vatRate: 6, amountOre: 50000 }, { vatRate: 25, amountOre: 30000 }])).toEqual([
      { rate: 6, baseOre: 50000, vatOre: 3000 },
      { rate: 25, baseOre: 130000, vatOre: 32500 },
    ]);
  });

  it("beställarreferensen hör till fakturan: saknas, fel format eller spärrad stoppar – giltig stoppar inte (CLAUDE.md punkt 11)", () => {
    const refs = [{ id: "br1", customerId: "org-bot", reference: "55102983", unit: "Tumba", active: false, note: "Finns inte hos kommunen." }];
    const withRef = (buyerReference: string | null) =>
      monthInvoices({ ...two, buyer_references: refs, invoice_drafts: buyerReference === undefined ? [] : [draft("2027-01", { buyerReference })] }, "2027-01", env).invoices[0];
    // Ärendenas egna referenser (anteckningar från mottagandet) räcker inte – fakturan har ingen referens förrän MB fyller i den.
    const none = monthInvoices(two, "2027-01", env).invoices[0];
    expect(none.buyerReference).toBeNull();
    expect(none).toMatchObject({ blocked: true, status: "blocked" });
    expect(none.checks).toEqual([
      { kind: "buyer_ref", severity: "blocking", label: "Beställarreferens saknas eller är fel", text: "Beställarreferens saknas. Fyll i kommunens referens för fakturan – utan den kan fakturan inte skapas." },
    ]);
    expect(withRef("5510293")).toMatchObject({ blocked: true, checks: [{ kind: "buyer_ref", text: "Beställarreferensen ska vara 8–10 siffror. Du har skrivit 7." }] });
    expect(withRef("55102983")).toMatchObject({ blocked: true, checks: [{ kind: "buyer_ref", text: "Beställarreferensen 55102983 är spärrad. Finns inte hos kommunen." }] });
    const ok = withRef("55102938");
    expect(ok).toMatchObject({ blocked: false, status: "draft", buyerReference: "55102938", checks: [] });
    expect(invoiceRefProblem(" ", testDb(), env.cfg)).toMatch(/saknas/);
    expect(invoiceRefProblem("55102938", testDb(), env.cfg)).toBeNull();
  });

  it("inköpsordernumret: bara kommunens 99-nummer; olika nummer på raderna stoppar fakturan", () => {
    const po = (a: string | null, b: string | null, invoicePo?: string | null) => {
      const cs = [
        mkCase({ id: "p1", caseNumber: "BOT-27-0101", startDate: "2027-01-04", purchaseOrderNumber: a }),
        mkCase({ id: "p2", caseNumber: "BOT-27-0102", startDate: "2027-01-04", purchaseOrderNumber: b }),
      ];
      const d = draft("2027-01", { buyerReference: "55102938", ...(invoicePo !== undefined ? { purchaseOrderNumber: invoicePo } : {}) });
      return monthInvoices(testDb({ cases: cs, price_items: price, invoice_drafts: [d] }), "2027-01", env).invoices[0];
    };
    // Samma 99-nummer på alla rader blir fakturans.
    expect(po("991234567", "991234567")).toMatchObject({ purchaseOrderNumber: "991234567", blocked: false });
    // Inget nummer: tomt (OrderReference lämnas tomt).
    expect(po(null, null)).toMatchObject({ purchaseOrderNumber: "", blocked: false });
    // Fel format (inte 99…) stoppar.
    expect(po("12345", "12345").checks).toEqual([{ kind: "po", severity: "blocking", label: "Inköpsordernumret har fel format", text: "Inköpsordernummer ska vara nio siffror som börjar med 99." }]);
    // Olika nummer kan inte stå på en faktura – stoppar tills ekonomen väljer.
    expect(po("991234567", null).checks.map((c) => c.kind)).toEqual(["po_mixed"]);
    expect(po("991234567", null, "")).toMatchObject({ purchaseOrderNumber: "", blocked: false });
    expect(po("991234567", "997654321", "991234567")).toMatchObject({ purchaseOrderNumber: "991234567", blocked: false });
  });

  it("en skapad faktura har frysta rader; veckor som tillkommer efteråt hamnar på en tilläggsfaktura – varje vecka faktureras en gång", () => {
    const c = mkCase({ id: "s1", caseNumber: "BOT-27-0201", startDate: "2027-01-04", endDate: "2027-01-31", status: "closed" });
    const main = draft("2027-01", { status: "fortnox_created", buyerReference: "55102938", fortnoxIdempotencyKey: "c-bot:2027-01:avtal" });
    // Fakturan skapades med v. 1–3. Sedan registrerades v. 4 (slutdatumet ändrades) – den ska inte ändra den skapade fakturan.
    const db = testDb({ cases: [c], price_items: price, invoice_drafts: [main], invoice_lines: [frozen(main.id, "s1", ["2027-W01", "2027-W02", "2027-W03"])] });
    const bm = monthInvoices(db, "2027-01", env);
    expect(bm.invoices.map((x) => [x.groupingKey, x.status, x.lines.map((l) => l.weeks.map((w) => w.key).join(","))])).toEqual([
      ["avtal", "fortnox_created", ["2027-W01,2027-W02,2027-W03"]],
      ["avtal-tillagg-2", "blocked", ["2027-W04"]],
    ]);
    const supp = bm.invoices[1];
    expect(supp).toMatchObject({ id: "inv-c-bot-2027-01-avtal-tillagg-2", number: 2, stored: false, quantity: 1, amountOre: 139800 });
    expect(supp.lines[0].lineText).toBe("BOT-27-0201 · v. 4 2027");
    // Summan av båda fakturorna = hela månadens underlag (inga dubbletter, inget saknas).
    expect(bm.totalOre).toBe(billingLines(db, "2027-01", env)[0].amountOre);
    // Veckornas status: v. 1–3 skapade, v. 4 underlag.
    const look = invoiceLookup(db);
    expect(["2027-W01", "2027-W04"].map((k) => look.statusOf(c, "2027-01", k))).toEqual(["fortnox_created", "draft"]);
    expect(parseGroupingKey(groupingKeyOf("avtal", 2))).toEqual({ base: "avtal", n: 2 });
    expect(parseGroupingKey("case-260117")).toEqual({ base: "case-260117", n: 1 });
  });

  it("frysta rader behåller sitt sparade belopp och sin text, också om priset eller närvaron ändras efteråt", () => {
    const main = draft("2027-01", { status: "paid", buyerReference: "55102938" });
    const db = { ...base, invoice_drafts: [main], invoice_lines: [{ ...frozen(main.id, "c1", ["2027-W01", "2027-W03"], 120000), note: "Sparad text" }] };
    const [inv] = monthInvoices(db, "2027-01", env).invoices;
    expect(inv.lines[0]).toMatchObject({ frozen: true, unitPriceOre: 120000, amountOre: 240000, note: "Sparad text", needsApproval: false, lineText: "rad c1" });
    expect(inv).toMatchObject({ created: true, blocked: false, needsApproval: false, checks: [] });
  });

  it("äldre data: en skapad faktura utan rader täcker hela månaden", () => {
    const db = { ...base, invoice_drafts: [draft("2027-01", { status: "paid", buyerReference: "55102938" })] };
    const bm = monthInvoices(db, "2027-01", env);
    expect(bm.invoices).toHaveLength(1);
    expect(bm.invoices[0]).toMatchObject({ status: "paid", created: true, amountOre: 279600 });
    expect(invoiceStatus(db, "2027-01", c1)).toBe("paid");
  });

  it("en faktura per ärende och månad finns kvar som val (invoicePer case_and_month)", () => {
    const cfg = cfgWith((c) => { c.billing.invoicePer = "case_and_month"; c.billing.collectiveInvoiceAllowed = false; });
    const bm = monthInvoices(two, "2027-01", { ...env, cfg });
    expect(bm.invoices.map((x) => [x.groupingKey, x.lines.map((l) => l.caseId)])).toEqual([["c1", ["c1"]], ["c2", ["c2"]]]);
    expect(bm.totalOre).toBe(monthInvoices(two, "2027-01", env).totalOre);
  });

  it("kreditering: den returnerade fakturan har samma frysta rader när den görs om – veckorna räknas sedan som fakturerade", () => {
    const c = mkCase({ id: "r1", caseNumber: "BOT-26-0117", status: "closed", startDate: "2026-11-30", endDate: "2026-12-13" });
    const supp = draft("2026-12", { groupingKey: groupingKeyOf("avtal", 2), status: "returned", buyerReference: "55102983" });
    const lines = [frozen(supp.id, "r1", ["2026-W49", "2026-W50"])];
    const refs = [{ id: "br1", customerId: "org-bot", reference: "55102983", unit: "Tumba", active: false, note: "Finns inte hos kommunen." }];
    const returned = testDb({ cases: [c], price_items: price, buyer_references: refs, invoice_drafts: [supp], invoice_lines: lines });
    const inv = monthInvoices(returned, "2026-12", env).invoices[0];
    // Returnerad med spärrad referens: stoppad tills referensen rättas.
    expect(inv).toMatchObject({ status: "returned", created: true, blocked: true, quantity: 2 });
    expect(unbilledOld(returned, env).map((x) => [x.week.key, x.status])).toEqual([["2026-W49", "returned"], ["2026-W50", "returned"]]);
    // Rättad referens och gjord om (ekonomi.reissue): samma rader, ny status – inga gamla ofakturerade veckor.
    const reissued = testDb({ ...returned, invoice_drafts: [{ ...supp, status: "fortnox_created", buyerReference: "55102938", fortnoxIdempotencyKey: "c-bot:2026-12:avtal-tillagg-2:ny" }] });
    const again = monthInvoices(reissued, "2026-12", env).invoices[0];
    expect(again).toMatchObject({ status: "fortnox_created", blocked: false, quantity: 2, amountOre: inv.amountOre });
    expect(again.lines.map((l) => l.weeks.map((w) => w.key))).toEqual(inv.lines.map((l) => l.weeks.map((w) => w.key)));
    expect(unbilledOld(reissued, env)).toEqual([]);
  });
});

describe("fakturastatus och ofakturerade veckor", () => {
  const c = mkCase({ id: "c6", caseNumber: "BOT-26-0117", status: "closed", startDate: "2026-11-30", endDate: "2026-12-13" });
  it("status per ärende och månad: fakturan som har ärendets rad, annars månadens öppna eller huvudfaktura, annars underlag", () => {
    const db = testDb({ cases: [c], invoice_drafts: [draft("2026-12", { status: "sent" })], billing_runs: [mkBillingRun({ month: "2026-12" })] });
    expect(invoiceStatus(db, "2026-12", c)).toBe("sent");
    expect(invoiceStatus(db, "2027-01", c)).toBe("draft");
    const approved = testDb({ cases: [c], invoice_drafts: [draft("2027-01", { status: "approved" })] });
    expect(invoiceStatus(approved, "2027-01", c)).toBe("approved");
  });
  it("ofakturerade veckor äldre än 45 dagar (åldern räknas från veckans söndag)", () => {
    const returned = testDb({ cases: [c], price_items: price, invoice_drafts: [draft("2026-12", { status: "returned" })] });
    expect(unbilledOld(returned, env).map((x) => [x.week.key, x.age, x.status, x.amountOre])).toEqual([
      ["2026-W49", 57, "returned", 139800],
      ["2026-W50", 50, "returned", 139800],
    ]);
    const paid = testDb({ cases: [c], price_items: price, invoice_drafts: [draft("2026-12", { status: "paid" })] });
    expect(unbilledOld(paid, env)).toEqual([]);
    expect(unbilledOld(returned, testEnv({ now: "2027-01-20T09:00" })).map((x) => x.week.key)).toEqual([]);
  });
  it("spärrad beställarreferens (ärendets referens vid mottagandet)", () => {
    const db = testDb({ buyer_references: [{ id: "br1", customerId: "org-bot", reference: "55102983", unit: "Alby", active: false, note: "Rätt är 55102938." }] });
    expect(buyerRefProblem({ buyerReference: "55102983" }, db, env.cfg)).toBe("Beställarreferensen 55102983 är spärrad. Rätt är 55102938.");
    expect(buyerRefProblem({ buyerReference: "55102938" }, db, env.cfg)).toBeNull();
  });
});

// ================================================================ Testdatat: summorna är desamma som med den gamla modellen
// Den gamla modellen (en faktura per ärende och månad) finns i facit från den gamla prototypen (src/core/parity/facit.json,
// fakturaunderlaget per månad och ärende). Den nya modellen grupperar samma rader i en faktura per avtal och månad (plus
// decembers tilläggsfaktura). För testdatats alla månader: summan av radernas belopp, antalet veckor och raderna per ärende
// är exakt desamma.
describe("testdatat: fakturornas rader per månad = den gamla modellens fakturor per ärende", () => {
  const facit = JSON.parse(readFileSync(new URL("./parity/facit.json", import.meta.url), "utf8")) as {
    meta: { now: string };
    billing: Record<string, { totalOre: number; count: number; weeks: number; invoices: { caseId: string; quantity: number; amountOre: number; unitPriceOre: number }[] }>;
  };
  // Byt yrkesområde (Karims beslut 2026-10-22) och BOT-27-0043:s första möte före starten (Karims beslut 2026-11-09 och
  // 2026-11-25: faktureras från planerat startdatum) finns inte i den gamla modellen: jämförelsen görs utan dem
  // (withoutAreaChanges, withoutFirstMeetingDemo) – de prövas för sig nedan. Bonusstegen på månadens faktura (Karims beslut
  // 2026-12-03) fanns inte heller – de prövas i src/core/bonus-billing.test.ts (withoutBonusBilling).
  const seeded = createSeed() as unknown as Db;
  const db = withoutBonusBilling(withoutFirstMeetingDemo(withoutAreaChanges(seeded)));
  const contract = db.contracts.find((c) => c.id === "c-bot")!;
  const seedEnv = domainEnv(contract, db.org_settings[0]?.settings ?? DEFAULT_ORG_SETTINGS, facit.meta.now);
  const months = Object.keys(facit.billing);

  it("testdatats byte av yrkesområde (G → D den 27 januari): december på G (fakturerad), januari – bytesmånaden – och februari på D", () => {
    const line = (mk: string) => monthInvoices(seeded, mk, seedEnv).lines.find((l) => l.caseId === "case-260163")!;
    const price = (code: string) => seeded.price_items.find((p) => p.areaCode === code)!.priceOre;
    expect([line("2026-12").unitPriceOre]).toEqual([price("G")]);
    expect([line("2027-01").areaCode, line("2027-01").unitPriceOre]).toEqual(["D", price("D")]);
    expect([line("2027-02").areaCode, line("2027-02").unitPriceOre]).toEqual(["D", price("D")]);
    expect(seeded.cases.find((c) => c.id === "case-260163")?.primaryAreaCode).toBe("D");
  });

  it("alla sex månader i testdatat (september 2026 – februari 2027) finns i facit", () => {
    expect(months).toEqual(["2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02"]);
  });

  for (const mk of months) {
    it(`${mk}: summan, veckorna och raderna per ärende är exakt desamma`, () => {
      const old = facit.billing[mk];
      const bm = monthInvoices(db, mk, seedEnv);
      expect(bm.totalOre).toBe(old.totalOre);
      expect(bm.invoices.reduce((s, x) => s + x.amountOre, 0)).toBe(old.totalOre);
      expect(bm.lines.reduce((s, l) => s + l.amountOre, 0)).toBe(old.totalOre);
      expect(bm.weeks).toBe(old.weeks);
      expect(bm.count).toBe(old.count);
      const byCase = (rows: { caseId: string; quantity: number; amountOre: number; unitPriceOre: number }[]) =>
        Object.fromEntries(rows.map((x) => [x.caseId, [x.quantity, x.unitPriceOre, x.amountOre]]));
      expect(byCase(bm.lines)).toEqual(byCase(old.invoices));
      // Varje ärende står på exakt en faktura i månaden.
      expect(new Set(bm.lines.map((l) => l.caseId)).size).toBe(bm.lines.length);
    });
  }

  it("grupperingen: en faktura per månad, december också med tilläggsfakturan för de två returnerade ärendena", () => {
    const shape = Object.fromEntries(months.map((mk) => [mk, monthInvoices(db, mk, seedEnv).invoices.map((x) => `${x.groupingKey}:${x.storedStatus}:${x.lines.length}`)]));
    expect(shape).toEqual({
      "2026-09": ["avtal:paid:11"], "2026-10": ["avtal:paid:69"], "2026-11": ["avtal:paid:108"],
      "2026-12": ["avtal:sent:129", "avtal-tillagg-2:returned:2"], "2027-01": ["avtal:draft:124"], "2027-02": ["avtal:draft:91"],
    });
    // Januari saknar beställarreferens tills ekonomen fyller i den (en per faktura).
    expect(monthInvoices(db, "2027-01", seedEnv).invoices[0]).toMatchObject({ buyerReference: null, blocked: true, status: "blocked" });
  });
});

describe("veckotext", () => {
  it("luckor för pausade veckor", () => {
    const w = (week: number, monday: string) => ({ key: `2027-W0${week}`, week, year: 2027, monday });
    expect(weekText([w(1, "2027-01-04"), w(3, "2027-01-18"), w(4, "2027-01-25")])).toBe("v. 1, 3–4 2027");
    expect(weekText([w(1, "2027-01-04")])).toBe("v. 1 2027");
    expect(weekText([])).toBe("");
  });
});

// ================================================================ Priset stoppar fakturan (exempelpris, 0 kr, inget pris)
describe("priset på raden stoppar fakturan", () => {
  // c2: pågående i januari (v. 1–4), med referens – bara priset kan stoppa fakturan.
  const c2 = mkCase({ id: "c2", caseNumber: "BOT-27-0002", status: "closed", startDate: "2027-01-04", endDate: "2027-01-29", primaryAreaCode: "G" });
  const c3 = mkCase({ id: "c3", caseNumber: "BOT-27-0003", status: "closed", startDate: "2027-01-04", endDate: "2027-01-29", primaryAreaCode: "E" });
  const ref = (month: string) => draft(month, { buyerReference: "55102938" });
  const db = (items: ReturnType<typeof mkPriceItem>[], drafts: InvoiceDraft[] = [ref("2027-01")]) => testDb({ cases: [c2, c3], price_items: items, invoice_drafts: drafts });

  it("priceProblemOf: inget pris, exempelpris och 0 kr – annars inget problem", () => {
    expect(priceProblemOf(null)).toBe("missing");
    expect(priceProblemOf({ exampleOnly: true, priceOre: 139800 })).toBe("example");
    expect(priceProblemOf({ exampleOnly: false, priceOre: 0 })).toBe("zero");
    expect(priceProblemOf({ exampleOnly: false, priceOre: 139800 })).toBeNull();
  });

  it("inlagda priser: fakturan är inte stoppad och raderna har ingen priskontroll", () => {
    const bm = monthInvoices(db(price), "2027-01", env);
    expect(bm.invoices).toHaveLength(1);
    expect(bm.invoices[0].blocked).toBe(false);
    expect(bm.lines.every((l) => l.priceProblem === null && !l.checks.some((c) => c.kind === "price"))).toBe(true);
  });

  it("exempelpris: raden får Exempelpris och fakturan stoppas med en text till ekonomen (som när referensen saknas)", () => {
    const items = [mkPriceItem({ areaCode: "G", priceOre: 139800, exampleOnly: true }), mkPriceItem({ areaCode: "E", priceOre: 156200 })];
    const bm = monthInvoices(db(items), "2027-01", env);
    const inv = bm.invoices[0];
    expect(inv.blocked).toBe(true);
    expect(inv.status).toBe("blocked");
    expect(bm.blocked).toBe(1);
    const stop = inv.checks.find((c) => c.kind === "price")!;
    expect(stop).toMatchObject({ severity: "blocking", label: "Priserna är inte klara" });
    expect(stop.text).toContain("1 rad har exempelpris (avtalsområde G).");
    expect(stop.text).toContain("Kontrollera Prislistan och be systemadministratören lägga in avtalets riktiga priser.");
    const g = inv.lines.find((l) => l.caseId === "c2")!;
    expect(g.priceProblem).toBe("example");
    expect(g.checks[0]).toMatchObject({ kind: "price", severity: "warning", label: "Exempelpris" });
    expect(inv.lines.find((l) => l.caseId === "c3")!.checks.some((c) => c.kind === "price")).toBe(false);
  });

  it("pris 0 kr och inget pris för området stoppar också – texten säger vad som gäller för varje rad", () => {
    const bm = monthInvoices(db([mkPriceItem({ areaCode: "G", priceOre: 0 })]), "2027-01", env);
    const stop = bm.invoices[0].checks.find((c) => c.kind === "price")!;
    expect(stop.text).toContain("1 rad saknar pris (avtalsområde E).");
    expect(stop.text).toContain("1 rad har priset 0 kr (avtalsområde G).");
    expect(bm.lines.map((l) => [l.caseId, l.priceProblem, l.checks[0]?.label])).toEqual([
      ["c2", "zero", "Pris 0 kr"],
      ["c3", "missing", "Pris saknas"],
    ]);
    // Ett pris som har slutat gälla räknas som inget pris.
    const expired = monthInvoices(db([mkPriceItem({ areaCode: "G", priceOre: 139800, validTo: "2026-12-31" }), mkPriceItem({ areaCode: "E", priceOre: 156200 })]), "2027-01", env);
    expect(expired.invoices[0].blocked).toBe(true);
  });

  it("båda stoppen samtidigt: utan referens och med exempelpris", () => {
    const items = [mkPriceItem({ areaCode: "G", priceOre: 139800, exampleOnly: true }), mkPriceItem({ areaCode: "E", priceOre: 156200, exampleOnly: true })];
    const inv = monthInvoices(db(items, []), "2027-01", env).invoices[0];
    expect(inv.checks.map((c) => [c.kind, c.severity])).toEqual([["buyer_ref", "blocking"], ["price", "blocking"]]);
    expect(inv.checks[1].text).toContain("2 rader har exempelpris (avtalsområde E och G).");
  });

  it("en skapad faktura stoppas aldrig av priset – raderna är frysta med priset som fakturerades", () => {
    const items = [mkPriceItem({ areaCode: "G", priceOre: 139800, exampleOnly: true }), mkPriceItem({ areaCode: "E", priceOre: 156200, exampleOnly: true })];
    const created = draft("2027-01", { buyerReference: "55102938", status: "manual", manualInvoiceNo: "20417" });
    const weeks = ["2027-W01", "2027-W02", "2027-W03", "2027-W04"];
    const lines = [frozen(created.id, "c2", weeks), frozen(created.id, "c3", weeks, 156200)];
    const inv = monthInvoices(testDb({ cases: [c2, c3], price_items: items, invoice_drafts: [created], invoice_lines: lines }), "2027-01", env).invoices[0];
    expect(inv.created).toBe(true);
    expect(inv.blocked).toBe(false);
    expect(inv.checks).toEqual([]);
    expect(inv.lines.every((l) => l.frozen && !l.checks.some((c) => c.kind === "price"))).toBe(true);
  });

  it("priceStopCheck: inga problem ger ingen kontroll", () => {
    expect(priceStopCheck([{ priceProblem: null, areaCode: "G" }])).toBeNull();
  });
});

// ================================================================ Månadsskiftet och fakturakörningen
describe("månaden är slut (Stockholmstid)", () => {
  it("först när sista dagen har passerat", () => {
    expect(monthEnded("2026-10", "2026-10-22T07:35")).toBe(false);
    expect(monthEnded("2026-10", "2026-10-31T23:59")).toBe(false);
    expect(monthEnded("2026-10", "2026-11-01T00:00")).toBe(true);
    expect(monthEnded("2026-12", "2027-01-01T00:00")).toBe(true);
    expect(monthEnded("2027-01", "2026-12-31T12:00")).toBe(false);
  });
});

describe("månader som saknar fakturakörning", () => {
  const contract = { id: "c-bot", startsOn: "2026-09-10" };
  // Startade 9 oktober 2026 (som de första ärendena i piloten) och pågår.
  const oct = mkCase({ id: "c5", startDate: "2026-10-09" });
  const dbOf = (runs: ReturnType<typeof mkBillingRun>[] = [], cases = [oct], drafts: InvoiceDraft[] = []) => ({ cases, invoice_drafts: drafts, billing_runs: runs });

  it("ingen körning innan månaden är slut; oktober från 1 november kl. 00.00; september saknar debiterbara veckor och får ingen", () => {
    expect(missingBillingRuns(contract, dbOf(), "2026-10-31T23:59", null, env.cfg)).toEqual([]);
    expect(missingBillingRuns(contract, dbOf(), "2026-11-01T00:00", null, env.cfg)).toEqual(["2026-10"]);
    expect(missingBillingRuns(contract, dbOf(), "2027-01-15T10:00", null, env.cfg)).toEqual(["2026-10", "2026-11", "2026-12"]);
  });

  it("idempotent: en månad som redan har en körning (oavsett id och status) får ingen ny", () => {
    const runs = [mkBillingRun({ month: "2026-10", id: "br-2026-10", status: "closed" }), mkBillingRun({ month: "2026-11", id: billingRunIdOf("c-bot", "2026-11"), status: "draft" })];
    expect(missingBillingRuns(contract, dbOf(runs), "2027-01-15T10:00", null, env.cfg)).toEqual(["2026-12"]);
    // Ett annat avtals körning räknas inte.
    expect(missingBillingRuns(contract, dbOf([mkBillingRun({ month: "2026-12", contractId: "c-x" }), ...runs]), "2027-01-15T10:00", null, env.cfg)).toEqual(["2026-12"]);
  });

  it("golvet: månader som slutade senast vid testklockans start får ingen körning (testdatat har sina)", () => {
    expect(missingBillingRuns(contract, dbOf(), "2027-02-01T09:12", "2027-02-01T09:12", env.cfg)).toEqual([]);
    expect(missingBillingRuns(contract, dbOf(), "2027-03-01T00:05", "2027-02-01T09:12", env.cfg)).toEqual(["2027-02"]);
  });

  it("pausade veckor och ärenden utan startdatum ger ingen körning; en sparad faktura gör det", () => {
    const paused = mkCase({ id: "c6", startDate: "2026-11-02", endDate: "2026-11-27", pausedWeeks: ["2026-W45", "2026-W46", "2026-W47", "2026-W48"] });
    const notStarted = mkCase({ id: "c7", startDate: null });
    expect(missingBillingRuns(contract, dbOf([], [paused, notStarted]), "2027-01-15T10:00", null, env.cfg)).toEqual([]);
    expect(missingBillingRuns(contract, dbOf([], [paused], [draft("2026-11", { buyerReference: "55102938" })]), "2027-01-15T10:00", null, env.cfg)).toEqual(["2026-11"]);
  });

  it("körningens id är fast för avtalet och månaden", () => {
    expect(billingRunIdOf("c-bot", "2026-10")).toBe("br-c-bot-2026-10");
  });
});

// ================================================================ Fakturera från planerat startdatum (Karims beslut 2026-11-25)
// "vi kan fakturera för deltagare som är inskrivna hos oss även fast de inte har startats – vi har fått beställning så vi har rätt
// till det": en bekräftad beställning faktureras med veckomodellen från planerat startdatum i orderbekräftelsen till starten eller
// avslutet (billing.billFromPlannedStart). Klockan: måndag 1 februari 2027 kl. 09.12 (v. 5 pågår, torsdagen 4 februari).
describe("fakturera från planerat startdatum (Karims beslut 2026-11-25)", () => {
  const confirmed = (p: Partial<Case> & { id: string }) =>
    mkCase({ status: "confirmed", confirmedAt: "2027-01-08T10:00", firstMeetingAt: "2027-01-13T10:00", plannedStart: "2027-01-13", orderValueWeeks: 26, ...p });
  const keys = (c: Case, e = env) => billableWeeks(c, testDb(), e).map((w) => [w.key, w.monthKey, !!w.notStarted, w.paused, w.partial, w.enrolledDays]);
  const off = cfgWith((c) => { c.billing.billFromPlannedStart = false; });
  const missing = cfgWith((c) => { delete c.billing.billFromPlannedStart; });

  it("inte startad: varje vecka från planerat startdatum till och med i dag, märkt Ej startad – utan närvaro", () => {
    const c = confirmed({ id: "n1" });
    expect(keys(c)).toEqual([
      ["2027-W02", "2027-01", true, false, true, 5], // onsdag 13 januari: delvis vecka
      ["2027-W03", "2027-01", true, false, false, 7],
      ["2027-W04", "2027-01", true, false, false, 7],
      ["2027-W05", "2027-02", true, false, false, 7], // innevarande vecka, torsdagen i februari
    ]);
    expect(billableWeeks(c, testDb(), env).every((w) => w.zeroAttendance && w.planned === 0)).toBe(true);
    // Planerat startdatum, annars första mötets dag – aldrig önskad start.
    expect(keys({ ...c, plannedStart: null, firstMeetingAt: "2027-01-20T10:00" })[0][0]).toBe("2027-W03");
    expect(keys({ ...c, plannedStart: null, firstMeetingAt: null, desiredStart: "2027-01-04" })).toEqual([]);
    // Planerat startdatum efter i dag: inget ännu.
    expect(keys({ ...c, plannedStart: "2027-02-03" })).toEqual([]);
  });

  it("bara bekräftade beställningar: confirmedAt och status bekräftad, pågår, pausad eller avslutad", () => {
    for (const status of ["received", "acknowledged", "declined"] as const) expect(keys(confirmed({ id: "n2", status })), status).toEqual([]);
    expect(keys(confirmed({ id: "n2", confirmedAt: null }))).toEqual([]);
    expect(keys(confirmed({ id: "n2", status: "paused" }))).toHaveLength(4);
  });

  it("avslutad utan start: till och med slutdagen", () => {
    const c = confirmed({ id: "n3", status: "closed", endDate: "2027-01-20", closedAt: "2027-01-20T15:00" });
    expect(keys(c)).toEqual([["2027-W02", "2027-01", true, false, true, 5], ["2027-W03", "2027-01", true, false, true, 3]]);
    // Utan slutdatum: avslutsdagen.
    expect(keys({ ...c, endDate: null }).map((x) => x[0])).toEqual(["2027-W02", "2027-W03"]);
    const [l] = billingLines(testDb({ cases: [c], price_items: price }), "2027-01", env);
    expect(l.checks.find((x) => x.kind === "not_started")).toEqual({
      kind: "not_started", severity: "info", label: "Ej startad – från planerat startdatum", text: "Planerat startdatum 13 jan 2027. Deltagaren startade aldrig.",
    });
  });

  it("sen start: veckorna mellan planerat startdatum och starten blir debiterbara – startveckan räknas en gång, som förut", () => {
    const c = confirmed({ id: "n4", status: "active", plannedStart: "2027-01-11", firstMeetingAt: "2027-01-27T10:00", startDate: "2027-01-27" });
    expect(keys(c)).toEqual([
      ["2027-W02", "2027-01", true, false, false, 7],
      ["2027-W03", "2027-01", true, false, false, 7],
      ["2027-W04", "2027-01", false, false, true, 5], // startveckan (onsdag 27 januari) efter den vanliga regeln
      ["2027-W05", "2027-02", false, false, false, 7],
    ]);
    const [l] = billingLines(testDb({ cases: [c], price_items: price }), "2027-01", env);
    expect([l.quantity, l.lineText]).toEqual([3, "BOT-27-0004 · v. 2–4 2027"]);
    expect(l.checks.filter((x) => x.kind === "zero_week").map((x) => [x.label, x.text])).toEqual([
      ["Ingen närvaro v. 2 2027", "Deltagaren hade inte startat. Veckan faktureras från planerat startdatum enligt orderbekräftelsen. Kontrollera med coachen och godkänn innan fakturering."],
      ["Ingen närvaro v. 3 2027", "Deltagaren hade inte startat. Veckan faktureras från planerat startdatum enligt orderbekräftelsen. Kontrollera med coachen och godkänn innan fakturering."],
    ]);
    expect(l.checks.find((x) => x.kind === "not_started")?.text).toBe("Planerat startdatum 11 jan 2027. Deltagaren startade 27 jan 2027.");
    // Utan nyckeln: från startdatumet, som förut.
    expect(keys(c, { ...env, cfg: off }).map((x) => x[0])).toEqual(["2027-W04", "2027-W05"]);
  });

  it("start samma vecka som det planerade startdatumet: inga veckor före starten", () => {
    const c = confirmed({ id: "n5", status: "active", plannedStart: "2027-01-11", startDate: "2027-01-13" });
    expect(keys(c)).toEqual(keys(c, { ...env, cfg: off }));
    expect(keys(c)[0]).toEqual(["2027-W02", "2027-01", false, false, true, 5]);
  });

  it("tidig start: ingenting ändras", () => {
    const c = confirmed({ id: "n6", status: "active", plannedStart: "2027-01-20", startDate: "2027-01-13" });
    expect(keys(c)).toEqual(keys(c, { ...env, cfg: off }));
    expect(billableWeeks(c, testDb(), env).some((w) => w.notStarted)).toBe(false);
  });

  it("pausade veckor före starten debiteras inte", () => {
    const c = confirmed({ id: "n7", plannedStart: "2027-01-04", pausedWeeks: ["2027-W02"] });
    expect(keys(c).map((x) => [x[0], x[3]])).toEqual([["2027-W01", false], ["2027-W02", true], ["2027-W03", false], ["2027-W04", false], ["2027-W05", false]]);
    const [l] = billingLines(testDb({ cases: [c], price_items: price }), "2027-01", env);
    expect(l.weeks.map((w) => w.key)).toEqual(["2027-W01", "2027-W03", "2027-W04"]);
    expect(l.checks.filter((x) => x.kind === "zero_week").map((x) => x.weekKey)).toEqual(["2027-W01", "2027-W03", "2027-W04"]);
    expect(l.checks.find((x) => x.kind === "paused")?.label).toBe("Pausad v. 2 2027");
  });

  it("nyckeln av eller saknas: som förut – inga veckor före startdatumet", () => {
    const c = confirmed({ id: "n8" });
    expect(keys(c, { ...env, cfg: off })).toEqual([]);
    expect(keys(c, { ...env, cfg: missing })).toEqual([]);
    expect(billingLines(testDb({ cases: [c], price_items: price }), "2027-01", { ...env, cfg: missing })).toEqual([]);
  });

  it("torsdagsregeln gäller också före starten: v. 40 2026 i oktober och v. 53 2026 i december", () => {
    const w40 = confirmed({ id: "n9", status: "closed", confirmedAt: "2026-09-20T10:00", plannedStart: "2026-09-28", endDate: "2026-10-02" });
    expect(keys(w40)).toEqual([["2026-W40", "2026-10", true, false, true, 5]]);
    const db = testDb({ cases: [w40], price_items: price });
    expect(billingLines(db, "2026-09", env)).toEqual([]);
    expect(billingLines(db, "2026-10", env).map((l) => l.lineText)).toEqual(["BOT-27-0009 · v. 40 2026"]);
    const w53 = confirmed({ id: "n10", status: "active", confirmedAt: "2026-12-20T10:00", plannedStart: "2026-12-28", startDate: "2027-01-04" });
    expect(keys(w53)[0]).toEqual(["2026-W53", "2026-12", true, false, false, 7]);
    expect(billingLines(testDb({ cases: [w53], price_items: price }), "2026-12", env).map((l) => l.quantity)).toEqual([1]);
  });

  it("byte av yrkesområde: veckorna före starten faktureras på yrkesområdet för veckans månad", () => {
    const c = confirmed({ id: "n11", primaryAreaCode: "E" });
    const change = {
      id: "cac-n11", contractId: "c-bot", caseId: "n11", fromArea: "G", toArea: "E", effectiveMonth: effectiveMonthOf("2027-02-01T08:00", "change_month"), changedBy: "u-amira", changedAt: "2027-02-01T08:00", noteId: "note-n11", seq: 1,
      fromTrack: "", toTrack: "", fromSecondaryArea: null,
    };
    const db = testDb({ cases: [c], price_items: price, case_area_changes: [change] });
    expect(billingLines(db, "2027-01", env).map((l) => [l.areaCode, l.unitPriceOre, l.quantity])).toEqual([["G", 139800, 3]]);
    expect(billingLines(db, "2027-02", env).map((l) => [l.areaCode, l.unitPriceOre, l.quantity])).toEqual([["E", 156200, 1]]);
  });

  it("kontrollerna: Ingen närvaro för varje vecka före starten (också innevarande och delvis vecka) – godkänns som andra veckor", () => {
    const c = confirmed({ id: "n12" });
    const feb = billingLines(testDb({ cases: [c], price_items: price }), "2027-02", env)[0];
    // Innevarande vecka (v. 5) får också kontrollen.
    expect(feb.checks.map((x) => [x.kind, x.severity, x.label])).toEqual([
      ["zero_week", "needs_approval", "Ingen närvaro v. 5 2027"],
      ["not_started", "info", "Ej startad – från planerat startdatum"],
    ]);
    const jan = (approvals: Db["billing_week_approvals"]) => billingLines(testDb({ cases: [c], price_items: price, billing_week_approvals: approvals }), "2027-01", env)[0];
    const l = jan([]);
    expect(l.needsApproval).toBe(true);
    expect(l.checks.map((x) => [x.kind, x.weekKey ?? null])).toEqual([
      ["zero_week", "2027-W02"], ["zero_week", "2027-W03"], ["zero_week", "2027-W04"], ["partial", null], ["not_started", null],
    ]);
    const ok = (weekKey: string) => ({ id: `n12:${weekKey}`, contractId: "c-bot", month: "2027-01", caseId: "n12", weekKey, approvedBy: "u-lars", approvedAt: "2027-02-01T09:00", note: "Beställd" });
    expect(jan([ok("2027-W02"), ok("2027-W03")]).needsApproval).toBe(true);
    const all = jan([ok("2027-W02"), ok("2027-W03"), ok("2027-W04")]);
    expect(all.needsApproval).toBe(false);
    expect(all.checks.filter((x) => x.kind === "zero_week").every((x) => x.severity === "approved")).toBe(true);
    // Radtexten är oförändrad: ärendenummer och veckor, inga namn.
    expect(all.lineText).toBe("BOT-27-0012 · v. 2–4 2027");
  });

  it("utan flaggning i avtalet krävs ändå godkännande för veckorna före starten", () => {
    const cfg = cfgWith((x) => { x.billing.flagZeroAttendanceWeeks = false; });
    const [l] = billingLines(testDb({ cases: [confirmed({ id: "n13" })], price_items: price }), "2027-01", { ...env, cfg });
    expect(l.needsApproval).toBe(true);
    expect(l.checks.filter((x) => x.kind === "zero_week")).toHaveLength(3);
    // En startad vecka utan närvaro flaggas inte (som förut).
    expect(billingLines(base, "2027-01", { ...env, cfg })[0].checks.some((x) => x.kind === "zero_week")).toBe(false);
  });

  it("en månad som redan är fakturerad: veckorna före starten hamnar på en tilläggsfaktura (nyckeln gäller bakåt)", () => {
    const started = mkCase({ id: "n14", caseNumber: "BOT-27-0014", status: "active", confirmedAt: "2026-12-20T10:00", startDate: "2027-01-04" });
    const notYet = confirmed({ id: "n15" });
    const main = draft("2027-01", { status: "fortnox_created", buyerReference: "55102938" });
    const db = testDb({
      cases: [started, notYet], price_items: price, invoice_drafts: [main],
      invoice_lines: [frozen(main.id, "n14", ["2027-W01", "2027-W02", "2027-W03", "2027-W04"])],
    });
    const bm = monthInvoices(db, "2027-01", env);
    expect(bm.invoices.map((x) => [x.groupingKey, x.status, x.lines.map((l) => `${l.caseNumber}:${l.weeks.map((w) => w.week).join(",")}`)])).toEqual([
      ["avtal", "fortnox_created", ["BOT-27-0014:1,2,3,4"]],
      ["avtal-tillagg-2", "blocked", ["BOT-27-0015:2,3,4"]],
    ]);
    expect(bm.invoices[1].needsApproval).toBe(true);
  });

  it("delad rad: upplysningen Ej startad följer bara med veckorna före starten", () => {
    // Fakturan skapades med v. 3–4 (startad 18 januari) innan nyckeln slogs på; v. 1–2 före starten står på tilläggsfakturan.
    const c = confirmed({ id: "n16", status: "active", plannedStart: "2027-01-04", startDate: "2027-01-18" });
    const main = draft("2027-01", { status: "sent", buyerReference: "55102938" });
    const db = testDb({ cases: [c], price_items: price, invoice_drafts: [main], invoice_lines: [frozen(main.id, "n16", ["2027-W03", "2027-W04"])] });
    const [created, supp] = monthInvoices(db, "2027-01", env).invoices;
    expect(created.lines[0].checks.some((x) => x.kind === "not_started")).toBe(false);
    expect(supp.lines[0].weeks.map((w) => w.key)).toEqual(["2027-W01", "2027-W02"]);
    expect(supp.lines[0].checks.map((x) => x.kind)).toEqual(["zero_week", "zero_week", "not_started"]);
    // Omvänt: veckorna före starten på den skapade fakturan, startveckorna på tilläggsfakturan.
    const early = testDb({ cases: [c], price_items: price, invoice_drafts: [main], invoice_lines: [frozen(main.id, "n16", ["2027-W01", "2027-W02"])] });
    const [a, b] = monthInvoices(early, "2027-01", env).invoices;
    expect(a.lines[0].checks.some((x) => x.kind === "not_started")).toBe(true);
    expect(b.lines[0].checks.some((x) => x.kind === "not_started")).toBe(false);
  });

  it("varningen för ofakturerade veckor äldre än 45 dagar gäller också veckorna före starten", () => {
    const c = confirmed({ id: "n17", plannedStart: "2027-01-04" });
    const old = unbilledOld(testDb({ cases: [c], price_items: price }), testEnv({ now: "2027-03-01T09:00" }));
    expect(old.map((x) => [x.week.key, x.week.notStarted, x.age])).toEqual([["2027-W01", true, 50]]);
    expect(unbilledOld(testDb({ cases: [c], price_items: price }), { ...testEnv({ now: "2027-03-01T09:00" }), cfg: off })).toEqual([]);
  });

  it("överlapp: samma deltagare i ett startat ärende och ett ärende som inte har startat", () => {
    const a = mkCase({ id: "n18", caseNumber: "BOT-26-0180", personId: "p-same", status: "closed", startDate: "2026-12-01", endDate: "2027-01-22" });
    const b = confirmed({ id: "n19", caseNumber: "BOT-27-0019", personId: "p-same", plannedStart: "2027-01-18" });
    const lines = billingLines(testDb({ cases: [a, b], price_items: price }), "2027-01", env);
    expect(lines.map((l) => [l.caseNumber, l.checks.find((x) => x.kind === "overlap")?.label])).toEqual([
      ["BOT-26-0180", "Överlappar BOT-27-0019"],
      ["BOT-27-0019", "Överlappar BOT-26-0180"],
    ]);
  });

  it("Ändra startdatum till en senare dag tar inte bort veckor från underlaget – de står kvar som Ej startad; spärren är oförändrad", () => {
    const c = confirmed({ id: "n20", status: "active", plannedStart: "2027-01-04", startDate: "2027-01-04" });
    const moved = { ...c, startDate: "2027-01-18" };
    expect(keys(moved).map((x) => x[0])).toEqual(keys(c).map((x) => x[0]));
    expect(keys(moved).map((x) => x[2])).toEqual([true, true, false, false, false]);
    // Spärren för Ändra startdatum (startChangeLock) läser fakturorna som förut: en skapad januarifaktura spärrar.
    const created = draft("2027-01", { status: "sent", buyerReference: "55102938" });
    expect(startChangeLock(c, startChangeMonths("2027-01-04", "2027-01-18", []), { drafts: [created], lines: [], runs: [] })).toEqual({ month: "2027-01", kind: "invoiced" });
  });

  it("månader som saknar fakturakörning: veckorna före starten räknas – utan nyckeln inte", () => {
    const contract = { id: "c-bot", startsOn: "2026-09-10" };
    const c = confirmed({ id: "n21", confirmedAt: "2026-11-20T10:00", plannedStart: "2026-11-23" });
    const dbOf = { cases: [c], invoice_drafts: [], billing_runs: [] };
    expect(missingBillingRuns(contract, dbOf, "2027-01-15T10:00", null, env.cfg)).toEqual(["2026-11", "2026-12"]);
    expect(missingBillingRuns(contract, dbOf, "2027-01-15T10:00", null, off)).toEqual([]);
  });

  it("notStartedSpan och plannedStartOf", () => {
    expect(plannedStartOf({ plannedStart: null, firstMeetingAt: "2027-01-29T14:00" })).toBe("2027-01-29");
    expect(notStartedSpan(confirmed({ id: "x", startDate: "2027-01-20", status: "active" }), env)).toEqual({ from: "2027-01-13", last: "2027-01-19" });
    expect(notStartedSpan(confirmed({ id: "x" }), env)).toEqual({ from: "2027-01-13", last: null });
    expect(notStartedSpan(confirmed({ id: "x", startDate: "2027-01-13", status: "active" }), env)).toBeNull();
  });
});

describe("testdatat: BOT-27-0043 faktureras från planerat startdatum (Karims beslut 2026-11-25)", () => {
  const seeded = createSeed() as unknown as Db;
  const contract = seeded.contracts.find((c) => c.id === "c-bot")!;
  const seedEnv = domainEnv(contract, seeded.org_settings[0]?.settings ?? DEFAULT_ORG_SETTINGS, "2027-02-01T09:12");
  it("januari: v. 4 (delvis, fredag 29 januari) och februari: v. 5 – båda Ej startad och väntar på godkännande", () => {
    const line = (mk: string) => monthInvoices(seeded, mk, seedEnv).lines.find((l) => l.caseId === "case-270043")!;
    expect(seeded.cases.find((c) => c.id === "case-270043")).toMatchObject({ status: "confirmed", startDate: null, plannedStart: "2027-01-29" });
    expect([line("2027-01").lineText, line("2027-01").needsApproval, line("2027-01").weeks[0].partial]).toEqual(["BOT-27-0043 · v. 4 2027", true, true]);
    expect([line("2027-02").lineText, line("2027-02").needsApproval]).toEqual(["BOT-27-0043 · v. 5 2027", true]);
    expect(line("2027-02").checks.map((x) => x.kind)).toEqual(["zero_week", "not_started"]);
    // Exakt en rad mer i januari och februari än i den gamla modellen.
    expect(monthInvoices(seeded, "2027-01", seedEnv).count).toBe(125);
    expect(monthInvoices(seeded, "2027-02", seedEnv).count).toBe(92);
  });
});
