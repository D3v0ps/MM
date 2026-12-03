// Faktureringen av incitamentsmodellen (SPEC §7.15, §7.17): bonusstegen 1–5 på fakturan till kommunen.
//
// Karims beslut 2026-12-03 – "Nej vi ska fakturera progressionen också. Precis som den är i incitamentsmodellen.", "När anspråket
// skickas" och "Dem ska gå iväg i samma faktura":
//   bonus.invoiceOn "submitted"  ett anspråk faktureras i månaden då det skickades till kommunen (Stockholmstid) – medan det är skickat
//                                eller godkänt. Kommunens beslut styr inte faktureringen. Avslår kommunen ett fakturerat anspråk,
//                                eller återtar Miljonbemanning det, krediteras det på nästa faktura: en rad med antal −1 och det
//                                fakturerade beloppet, i månaden för avslaget eller återtagandet.
//   bonus.invoiceOn "approved"   (beslutet 2026-11-04, standard) ett anspråk faktureras i månaden då kommunen godkände det.
//   bonus.separateInvoice false  raderna står på månadens faktura med deltagarveckorna (src/core/billing.ts monthInvoices) – en rad
//                                per anspråk, artikeln och priset ur prislistan för bonussteget.
//   bonus.separateInvoice true   egen bonusfaktura per avtal och månad (kind "bonus", grupp "bonus", tilläggsfakturor
//                                "bonus-tillagg-2" …) – beslutet 2026-11-04.
// En rad per anspråk: "BOT-26-0042 · Bonussteg 2 · Stark progression", artikeln och priset ur prislistan för bonussteget (price_items
// med koden i contracts.config.bonus.steps, unit bonus_step) som gällde den dag anspråket blev fakturerbart – aldrig ett hårdkodat
// belopp. Taket per deltagare (bonus.capOre) räknas på ärendets fakturerbara anspråk i den ordning de blev fakturerbara (capAmounts i
// ./bonus.ts): ett anspråk som sänks till 0 kr får ingen rad men visas för ekonomen som "Taket är nått". Ett anspråk som redan står på
// en skapad faktura räknas med det fakturerade beloppet. Ett anspråk utan riktigt pris (saknas, exempelpris eller 0 kr) är en prisrad
// som stoppar fakturan – och de senare anspråken i ärendet stoppas också (taket kan inte räknas). Ett avslaget eller återtaget anspråk
// räknas inte mot taket (det fakturerade beloppet krediteras); en kreditering räknar aldrig om rader som redan är frysta.
// Fryst som veckorna: en skapad faktura ändras aldrig (invoice_lines.bonus_claim_id), och anspråk som blir fakturerbara efteråt hamnar på
// en tilläggsfaktura för samma månad. Ett anspråk som står på en skapad faktura – månadens eller en äldre bonusfaktura – faktureras
// aldrig igen. Bonus står aldrig i resultatfilen, KPI:erna eller kommunens rapporter. Beloppen lämnas bara ut till ekonomen (hidesMoney).
import type { BonusClaim, Case, Db, InvoiceDraft, InvoiceLine, PriceItem } from "@/data/schema";
import {
  buildMonthInvoice, compareGroup, CREATED_STATUSES, groupingKeyOf, isCreated, isCredited, parseGroupingKey, priceLineCheck, priceProblemOf, type BillingCheck, type InvoiceLineView,
  type MonthInvoice,
} from "./billing";
import { capAmounts, type CappedAmount } from "./bonus";
import { bonusBillingModel, bonusInvoiceOn, type BonusBillingModel, type OperationalConfig } from "./config";
import type { DomainEnv } from "./env";
import { kr } from "./format";
import { dayOf, fmtDate, monthKey, monthName, type LocalDateTime, type MonthKey } from "./time";

/** Bonusfakturans grupp för hela avtalet (invoicePer "contract_and_month", bonus.separateInvoice true). */
export const BONUS_GROUP = "bonus";
/** Gruppen för ärendets bonusrad på en egen bonusfaktura: hela avtalet, eller ärendet (invoicePer "case_and_month"). */
export const bonusBaseOf = (cfg: Pick<OperationalConfig, "billing">, caseId: string): string => (cfg.billing.invoicePer === "case_and_month" ? `${BONUS_GROUP}-${caseId}` : BONUS_GROUP);
/** Radens id för ett anspråk på en faktura (`<faktura>:<ärende>:steg<n>`). */
export const bonusLineIdOf = (invoiceId: string, caseId: string, step: number): string => `${invoiceId}:${caseId}:steg${step}`;
/** Krediteringens id på en faktura (`<faktura>:<ärende>:steg<n>:kredit`). */
export const bonusCreditLineIdOf = (invoiceId: string, caseId: string, step: number): string => `${bonusLineIdOf(invoiceId, caseId, step)}:kredit`;
/** Radens nyckel i en faktura (skärmarnas rader och anmärkningar): veckorna per ärende, bonusraderna per anspråk och kreditering. */
export const lineKeyOf = (l: Pick<InvoiceLineView, "caseId" | "bonusClaimId" | "bonusCredit">): string =>
  l.bonusClaimId ? `${l.bonusClaimId}${l.bonusCredit ? ":kredit" : ""}` : l.caseId;

/**
 * När anspråket blir fakturerbart (bonus.invoiceOn, Karims beslut 2026-12-03): tiden det skickades till kommunen medan det är skickat
 * eller godkänt ("submitted"), eller tiden kommunen godkände det ("approved"). null = faktureras inte (förslag, avslaget, återtaget).
 */
export function bonusBillableAt(k: Pick<BonusClaim, "step" | "status" | "submittedAt" | "decidedAt">, m: Pick<BonusBillingModel, "invoiceOn">): LocalDateTime | null {
  if (k.step == null) return null;
  if (bonusInvoiceOn(m) === "submitted") return (k.status === "submitted" || k.status === "approved") && k.submittedAt ? k.submittedAt : null;
  return k.status === "approved" && k.decidedAt ? k.decidedAt : null;
}
/** När ett fakturerat anspråk krediteras: kommunens avslag eller Miljonbemannings återtagande. null = anspråket krediteras inte. */
export function bonusCreditAt(k: Pick<BonusClaim, "status" | "decidedAt" | "withdrawnAt">): LocalDateTime | null {
  if (k.status === "rejected") return k.decidedAt;
  if (k.status === "withdrawn") return k.withdrawnAt;
  return null;
}
/** Månaden som anspråket faktureras i (Stockholmstid), eller null. */
export const bonusMonthOf = (k: Pick<BonusClaim, "step" | "status" | "submittedAt" | "decidedAt">, m: Pick<BonusBillingModel, "invoiceOn">): MonthKey | null => {
  const at = bonusBillableAt(k, m);
  return at ? monthKey(at) : null;
};

/** Prisraden för bonussteget den dagen (koden ur konfigurationen, unit bonus_step), eller null. */
export function bonusPriceItem(items: readonly PriceItem[], m: Pick<BonusBillingModel, "steps">, step: number, day: string, contractId: string): PriceItem | null {
  const code = m.steps.find((s) => s.step === step)?.priceItemCode;
  if (!code) return null;
  return items.find((p) => p.unit === "bonus_step" && p.code === code && p.contractId === contractId && p.validFrom <= day && (!p.validTo || p.validTo >= day)) ?? null;
}

export type BonusBillingDb = Pick<Db, "cases" | "price_items" | "buyer_references" | "invoice_drafts" | "invoice_lines" | "bonus_claims">;

/** Det som är fakturerat för ett anspråk: debiteringen och krediteringen på skapade fakturor (inte krediterade fakturor). */
export type BonusInvoiced = {
  /** Den frysta debiteringen (antal 1) och fakturan den står på. */
  charge: { line: InvoiceLine; draft: InvoiceDraft } | null;
  /** Beloppet som debiterats, öre exkl. moms. */
  chargeOre: number;
  /** En frysta kreditering (antal −1) finns. */
  credited: boolean;
};
/** Frysta bonusrader per anspråk på avtalets skapade fakturor – månadens fakturor och bonusfakturor. */
export function bonusInvoiced(db: Pick<Db, "invoice_drafts" | "invoice_lines">, contractId: string): Map<string, BonusInvoiced> {
  const created = new Map(db.invoice_drafts.filter((d) => d.contractId === contractId && isCreated(d.status)).map((d) => [d.id, d]));
  const out = new Map<string, BonusInvoiced>();
  for (const l of db.invoice_lines) {
    const d = l.bonusClaimId ? created.get(l.invoiceDraftId) : undefined;
    if (!d || !l.bonusClaimId) continue;
    const cur = out.get(l.bonusClaimId) ?? { charge: null, chargeOre: 0, credited: false };
    if (l.quantity < 0) cur.credited = true;
    else {
      cur.charge ??= { line: l, draft: d };
      cur.chargeOre += Math.round(l.quantity * l.unitPriceOre);
    }
    out.set(l.bonusClaimId, cur);
  }
  return out;
}

/** Anspråken som faktureras i avtalet (fakturerbara enligt bonus.invoiceOn), med tiden de blev fakturerbara. */
const billableClaims = (db: Pick<Db, "bonus_claims">, contractId: string, m: BonusBillingModel): (BonusClaim & { billableAt: LocalDateTime })[] =>
  db.bonus_claims.flatMap((k) => {
    const at = k.contractId === contractId ? bonusBillableAt(k, m) : null;
    return at ? [{ ...k, billableAt: at }] : [];
  });

/**
 * Beloppen för ärendenas fakturerbara anspråk med taket (alla månader – taket gäller hela ärendet), i den ordning de blev fakturerbara.
 * Nyckel: anspråkets id. Ett anspråk på en skapad faktura räknas med det fakturerade beloppet. Ett anspråk utan riktigt pris räknas
 * aldrig som 0 kr: det stoppar sin egen faktura och de senare anspråken i ärendet (blocked).
 */
export function bonusAmounts(
  db: Pick<Db, "bonus_claims" | "price_items" | "invoice_drafts" | "invoice_lines">, contractId: string, m: BonusBillingModel,
): Map<string, CappedAmount & { item: PriceItem | null }> {
  const invoiced = bonusInvoiced(db, contractId);
  const billable = billableClaims(db, contractId, m);
  const seen = new Set(billable.map((k) => k.id));
  // Ett anspråk som står på en skapad faktura men ännu inte är skickat (en faktura som registrerats från Fortnox, Karims beslut
  // 2026-12-03, I) räknas mot taket med det fakturerade beloppet – från fakturans månad.
  const registered = db.bonus_claims.flatMap((k) => {
    const inv = k.contractId === contractId && !seen.has(k.id) && k.step != null && k.status === "suggested" ? invoiced.get(k.id) : undefined;
    return inv?.charge && !inv.credited ? [{ ...k, billableAt: `${inv.charge.draft.month}-01T00:00` as LocalDateTime }] : [];
  });
  const claims = [...billable, ...registered];
  const items = new Map(claims.map((k) => [k.id, bonusPriceItem(db.price_items, m, k.step as number, dayOf(k.billableAt), contractId)]));
  const capped = capAmounts(
    claims.map((k) => {
      const item = items.get(k.id) ?? null;
      const inv = invoiced.get(k.id);
      return { id: k.id, caseId: k.caseId, at: k.billableAt, priceOre: priceProblemOf(item) ? null : (item as PriceItem).priceOre, frozenOre: inv?.charge ? inv.chargeOre : null };
    }),
    m.capOre,
  );
  return new Map([...capped].map(([id, a]) => [id, { ...a, item: items.get(id) ?? null }]));
}

const capCheck = (a: CappedAmount, capOre: number): BillingCheck => ({
  kind: "bonus_cap", severity: "info", label: "Taket per deltagare",
  text: `Beloppet är sänkt från ${kr(a.priceOre)} till ${kr(a.amountOre)}: bonusstegen läggs ihop utan avräkning upp till taket ${kr(capOre)} per deltagare.`,
});

/** Bonusstegets namn ur konfigurationen. */
const stepLabel = (m: Pick<BonusBillingModel, "steps">, step: number): string | null => m.steps.find((s) => s.step === step)?.label ?? null;

/**
 * Radens anmärkning (Peppol BT-127): bonussteget enligt incitamentsmodellen och när det blev fakturerbart – skickat till kommunen
 * (invoiceOn "submitted") eller godkänt av kommunen ("approved") – och om taket sänkte beloppet. Inga namn.
 */
export function bonusLineNote(
  k: Pick<BonusClaim, "step" | "decidedAt" | "submittedAt">, m: Pick<BonusBillingModel, "steps" | "capOre" | "invoiceOn">, reduced: boolean,
): string {
  const step = k.step ?? 0;
  const label = stepLabel(m, step);
  const cap = reduced ? ` Bonusstegen läggs ihop upp till taket ${kr(m.capOre)} per deltagare – beloppet är sänkt till taket.` : "";
  const when = bonusInvoiceOn(m) === "submitted"
    ? `skickat till kommunen ${k.submittedAt ? fmtDate(k.submittedAt) : "–"}`
    : `godkänt av kommunen ${k.decidedAt ? fmtDate(k.decidedAt) : "–"}`;
  return `Bonussteg ${step}${label ? ` (${label})` : ""} enligt incitamentsmodellen, ${when}.${cap}`;
}

/** Krediteringens anmärkning: bonussteget, fakturan med debiteringen och varför (kommunens avslag eller återtaget). Inga namn. */
export function bonusCreditNote(k: Pick<BonusClaim, "step" | "status" | "decidedAt" | "withdrawnAt">, m: Pick<BonusBillingModel, "steps">, charged: InvoiceDraft | null): string {
  const step = k.step ?? 0;
  const label = stepLabel(m, step);
  const no = charged ? (charged.fortnoxDocumentNumber || charged.manualInvoiceNo) : null;
  const where = charged ? ` på fakturan för ${monthName(charged.month)}${no ? ` (fakturanummer ${no})` : ""}` : "";
  const why = k.status === "rejected"
    ? `kommunen avslog anspråket ${k.decidedAt ? fmtDate(k.decidedAt) : "–"}`
    : `Miljonbemanning återtog anspråket ${k.withdrawnAt ? fmtDate(k.withdrawnAt) : "–"}`;
  return `Kreditering av bonussteg ${step}${label ? ` (${label})` : ""}${where}: ${why}.`;
}

/** Radtexten: "BOT-26-0042 · Bonussteg 2 · Stark progression" (krediteringen: "… · Kreditering bonussteg 2 · …"). */
export const bonusLineText = (caseNumber: string, m: Pick<BonusBillingModel, "steps">, step: number, credit = false): string => {
  const label = stepLabel(m, step);
  return `${caseNumber} · ${credit ? "Kreditering bonussteg" : "Bonussteg"} ${step}${label ? ` · ${label}` : ""}`;
};

/** Ett anspråk som taket sänkt till 0 kr – ingen rad, men ekonomen ser det ("Taket är nått"). */
export type CappedClaim = MonthInvoice["capped"][number];

/** Debiteringens vy (live – inte fryst än). */
function chargeLine(c: Case, k: BonusClaim, a: CappedAmount & { item: PriceItem | null }, month: MonthKey, m: BonusBillingModel): InvoiceLineView {
  const step = k.step as number;
  const problem = priceProblemOf(a.item) ?? (a.blocked ? "earlier" : null);
  const checks: BillingCheck[] = [...(problem ? [priceLineCheck(problem)] : []), ...(a.reduced && a.amountOre > 0 ? [capCheck(a, m.capOre)] : [])];
  return {
    month, contractId: c.contractId, caseId: c.id, caseNumber: c.caseNumber, areaCode: null, weeks: [], quantity: 1, unitPriceOre: a.amountOre, amountOre: a.amountOre,
    vatRate: a.item?.vatRate ?? 25, articleNo: a.item?.fortnoxArticleNo ?? a.item?.code ?? "", priceItemId: a.item?.id ?? "",
    priceProblem: problem, caseBuyerReference: c.buyerReference,
    casePurchaseOrderNumber: c.purchaseOrderNumber || "", orderWeeks: 0, accruedWeeks: 0, remainingWeeks: 0, checks, needsApproval: false,
    lineText: bonusLineText(c.caseNumber, m, step), bonusClaimId: k.id, bonusStep: step, frozen: false, lineId: null, note: bonusLineNote(k, m, a.reduced),
  };
}

/** Krediteringens vy (live): antal −1, det debiterade beloppet, samma artikel och momssats som debiteringen. */
function creditLine(c: Case, k: BonusClaim, inv: BonusInvoiced, items: readonly PriceItem[], month: MonthKey, m: BonusBillingModel): InvoiceLineView {
  const step = k.step as number;
  const charge = inv.charge as NonNullable<BonusInvoiced["charge"]>;
  const item = items.find((p) => p.id === charge.line.priceItemId) ?? null;
  return {
    month, contractId: c.contractId, caseId: c.id, caseNumber: c.caseNumber, areaCode: null, weeks: [], quantity: -1, unitPriceOre: inv.chargeOre, amountOre: -inv.chargeOre,
    vatRate: charge.line.vatRate, articleNo: item?.fortnoxArticleNo ?? item?.code ?? "", priceItemId: charge.line.priceItemId, priceProblem: null, caseBuyerReference: c.buyerReference,
    casePurchaseOrderNumber: c.purchaseOrderNumber || "", orderWeeks: 0, accruedWeeks: 0, remainingWeeks: 0, checks: [], needsApproval: false,
    lineText: bonusLineText(c.caseNumber, m, step, true), bonusClaimId: k.id, bonusStep: step, bonusCredit: true, frozen: false, lineId: null,
    note: bonusCreditNote(k, m, charge.draft),
  };
}

/** En fryst bonusrad (debitering eller kreditering) på en skapad faktura. */
export function frozenBonusLine(r: InvoiceLine, db: Pick<Db, "cases" | "bonus_claims" | "price_items">, month: MonthKey, contractId: string): InvoiceLineView {
  const c = db.cases.find((x) => x.id === r.caseId);
  const k = db.bonus_claims.find((x) => x.id === r.bonusClaimId);
  return {
    month, contractId, caseId: r.caseId, caseNumber: c?.caseNumber ?? r.description.split(" · ")[0], areaCode: null, weeks: [], quantity: r.quantity, unitPriceOre: r.unitPriceOre,
    amountOre: Math.round(r.quantity * r.unitPriceOre), vatRate: r.vatRate, articleNo: db.price_items.find((p) => p.id === r.priceItemId)?.fortnoxArticleNo ?? "", priceItemId: r.priceItemId,
    priceProblem: null, caseBuyerReference: c?.buyerReference ?? null, casePurchaseOrderNumber: c?.purchaseOrderNumber || "", orderWeeks: 0, accruedWeeks: 0, remainingWeeks: 0,
    checks: [], needsApproval: false, lineText: r.description, bonusClaimId: r.bonusClaimId as string, bonusStep: k?.step ?? undefined, ...(r.quantity < 0 ? { bonusCredit: true } : {}),
    frozen: true, lineId: r.id, note: r.note,
  };
}

/**
 * Avtalets bonusrader som väntar på en faktura i månaden (inte frysta): debiteringar för anspråk som blev fakturerbara i månaden och
 * inte står på en skapad faktura, och krediteringar för fakturerade anspråk som kommunen avslog eller Miljonbemanning återtog i månaden
 * och som inte är krediterade. capped = fakturerbara anspråk som taket sänkt till 0 kr (ingen rad). Tomt när bonus inte är påslagen.
 */
export function bonusOpenLines(
  db: Pick<Db, "cases" | "bonus_claims" | "price_items" | "invoice_drafts" | "invoice_lines">, contractId: string, month: MonthKey, env: Pick<DomainEnv, "cfg">,
): { lines: InvoiceLineView[]; capped: CappedClaim[] } {
  const m = bonusBillingModel(env.cfg);
  if (!m) return { lines: [], capped: [] };
  const caseOf = new Map(db.cases.map((c) => [c.id, c]));
  const amounts = bonusAmounts(db, contractId, m);
  const invoiced = bonusInvoiced(db, contractId);
  const lines: InvoiceLineView[] = [];
  const capped: CappedClaim[] = [];
  for (const k of db.bonus_claims) {
    if (k.contractId !== contractId || k.step == null) continue;
    const c = caseOf.get(k.caseId);
    if (!c) continue;
    const inv = invoiced.get(k.id);
    const at = bonusBillableAt(k, m);
    if (at) {
      if (monthKey(at) !== month || inv?.charge) continue;
      const a = amounts.get(k.id);
      if (!a) continue;
      // En rad med belopp, eller en prisrad som stoppar fakturan (pris saknas, exempelpris, 0 kr, ett tidigare steg utan pris).
      // Bara ett anspråk som taket sänkt till 0 kr står utan rad ("Taket är nått").
      if (a.amountOre > 0 || priceProblemOf(a.item) || a.blocked) lines.push(chargeLine(c, k, a, month, m));
      else capped.push({ claimId: k.id, caseId: c.id, caseNumber: c.caseNumber, step: k.step, priceOre: a.priceOre });
      continue;
    }
    // Avslaget eller återtaget efter att det fakturerades: krediteras en gång, i månaden för avslaget eller återtagandet.
    const creditAt = bonusCreditAt(k);
    if (!creditAt || monthKey(creditAt) !== month || !inv?.charge || inv.credited || inv.chargeOre <= 0) continue;
    lines.push(creditLine(c, k, inv, db.price_items, month, m));
  }
  return { lines, capped: capped.sort((a, b) => (a.caseNumber < b.caseNumber ? -1 : a.caseNumber > b.caseNumber ? 1 : a.step - b.step)) };
}

/** Bonusraderna står på månadens faktura (bonus.separateInvoice false, Karims beslut 2026-12-03). */
export const bonusOnMonthInvoice = (cfg: Pick<OperationalConfig, "bonus">): boolean => {
  const m = bonusBillingModel(cfg);
  return !!m && !m.separateInvoice;
};

/** Månaderna med bonusrader i avtalet (debiteringar och krediteringar) – för fakturakörningarna. */
export function bonusBillingMonths(db: Pick<Db, "bonus_claims" | "invoice_drafts" | "invoice_lines">, contractId: string, cfg: Pick<OperationalConfig, "bonus">): MonthKey[] {
  const m = bonusBillingModel(cfg);
  if (!m) return [];
  const invoiced = bonusInvoiced(db, contractId);
  const out = new Set<MonthKey>();
  for (const k of db.bonus_claims) {
    if (k.contractId !== contractId) continue;
    const at = bonusBillableAt(k, m);
    if (at) out.add(monthKey(at));
    const creditAt = bonusCreditAt(k);
    if (creditAt && invoiced.get(k.id)?.charge) out.add(monthKey(creditAt));
  }
  return [...out].sort();
}

/**
 * Månadens bonusfakturor för avtalet (bonus.separateInvoice true): skapade fakturor med sina frysta rader, och de bonusrader i månaden
 * som inte står på någon skapad faktura på den öppna fakturan i sin grupp (huvudfakturan, eller en tilläggsfaktura om den redan är
 * skapad). Med bonusraderna på månadens faktura (separateInvoice false, Karims beslut 2026-12-03) bara de sparade bonusfakturorna –
 * skapade fakturor från före beslutet med sina frysta rader. Tom lista när bonus inte är påslagen i avtalet.
 */
export function bonusMonthInvoices(db: BonusBillingDb, contractId: string, month: MonthKey, env: Pick<DomainEnv, "cfg">): MonthInvoice[] {
  const m = bonusBillingModel(env.cfg);
  if (!m) return [];
  const drafts = db.invoice_drafts
    .filter((d) => d.kind === "bonus" && d.contractId === contractId && d.month === month && !isCredited(d.status))
    .sort((a, b) => compareGroup(a.groupingKey, b.groupingKey));
  const created = drafts.filter((d) => isCreated(d.status));
  const invoices: MonthInvoice[] = [];
  const at = { contractId, month, kind: "bonus" as const };

  // Skapade fakturor: de frysta raderna (beloppet som fakturerades).
  for (const d of created) {
    const lines = db.invoice_lines.filter((l) => l.invoiceDraftId === d.id && l.bonusClaimId).map((r) => frozenBonusLine(r, db, month, contractId));
    invoices.push(buildMonthInvoice(db, env, at, d, d.groupingKey, lines));
  }
  // Det som återstår: en rad per anspråk med belopp (och krediteringar); anspråk som taket sänkt till 0 kr visas utan rad.
  const open = new Map<string, { lines: InvoiceLineView[]; capped: CappedClaim[] }>();
  if (m.separateInvoice) {
    const rest = bonusOpenLines(db, contractId, month, env);
    for (const l of rest.lines) {
      const base = bonusBaseOf(env.cfg, l.caseId);
      const g = open.get(base) ?? { lines: [], capped: [] };
      g.lines.push(l);
      open.set(base, g);
    }
    // Steg som taket sänkt till 0 kr öppnar aldrig en egen bonusfaktura (en faktura utan rader kan inte skapas): på gruppens öppna
    // faktura, annars på den senaste skapade (nedan).
    for (const x of rest.capped) {
      const base = bonusBaseOf(env.cfg, x.caseId);
      const g = open.get(base);
      if (g) g.capped.push(x);
      else {
        const last = invoices.filter((i) => parseGroupingKey(i.groupingKey).base === base).sort((a, b) => compareGroup(a.groupingKey, b.groupingKey)).pop();
        if (last) last.capped = [...last.capped, x];
      }
    }
  }
  for (const [base, g] of open) {
    const same = drafts.filter((d) => parseGroupingKey(d.groupingKey).base === base);
    const waiting = same.find((d) => !CREATED_STATUSES.includes(d.status)) ?? null;
    const n = waiting ? parseGroupingKey(waiting.groupingKey).n : Math.max(0, ...same.map((d) => parseGroupingKey(d.groupingKey).n)) + 1;
    const inv = buildMonthInvoice(db, env, at, waiting, waiting?.groupingKey ?? groupingKeyOf(base, n), g.lines);
    invoices.push({ ...inv, capped: g.capped });
  }
  // En sparad bonusfaktura som väntar men inte har några rader (t.ex. referensen ifylld innan anspråket godkändes) visas också.
  for (const d of drafts) if (!invoices.some((x) => x.id === d.id)) invoices.push(buildMonthInvoice(db, env, at, d, d.groupingKey, []));
  return invoices.sort((a, b) => compareGroup(a.groupingKey, b.groupingKey));
}

/** Bonusfakturans rubrik: "Bonusfaktura november 2026" eller "Tilläggsfaktura 2 · bonus november 2026". */
export function bonusInvoiceTitle(inv: Pick<MonthInvoice, "number" | "month">, monthLabel: (m: MonthKey) => string, caseNumber: string | null = null): string {
  const mk = monthLabel(inv.month).toLowerCase();
  const who = caseNumber ? ` · ${caseNumber}` : "";
  return inv.number > 1 ? `Tilläggsfaktura ${inv.number} · bonus ${mk}${who}` : `Bonusfaktura ${mk}${who}`;
}

/** En ny bonusfakturas rad i invoice_drafts (kind bonus). */
export const isBonusDraft = (d: Pick<InvoiceDraft, "kind">): boolean => d.kind === "bonus";
