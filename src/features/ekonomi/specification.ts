// Fakturans rader per artikel och specifikationen per ärende (Karims beslut 2026-12-03, H och H2, SPEC §7.15) – ren och isomorf.
//
// "vi vill inte ha 200 rader där varje ärende är specat för sig": i appen sparas raderna per ärende (invoice_lines – fryses, görs om och
// krediteras som förut), men allt som lämnar appen – Fortnox, Excel-underlaget och PDF:en – har en rad per artikel, och detaljerna per
// ärende står i specifikationen som följer med fakturan som bilaga.
//
// Raderna per artikel (articleRows): deltagarveckorna per avtalsområde ("Deltagarveckor nov 2026 – avtalsområde B", antal = summan av
// veckorna, enhet vecka) och progressionen per bonussteg ("Progression", antal = antalet steg, enhet st). Raderna läggs ihop per
// artikel, à-pris och momssats (och kreditering för sig) – så att antal × à-pris = belopp på varje rad, också när priset ändrats i
// månaden eller taket sänkt ett steg. Summan av raderna är exakt summan av fakturans rader per ärende (öre).
//
// Specifikationen (invoiceSpecification) har bara det Karim bad om (H2):
//   Deltagarveckor  ärendenummer, avtalsområde, veckor, antal veckor, à-pris och belopp, med en summarad
//   Progression     ärendenummer, steg ("Steg 2"), antal och belopp, med en summarad – inget datum för när steget nåddes
//   Fakturans rader raderna per artikel, summa exkl. moms, moms och summa inkl. moms
// Inget om tidigare fakturerat, upparbetat eller återstående, ingen förklarande text och aldrig ordet bonus (kommunen får bilagan).
// Inga namn eller personnummer – ärendenumret är faktureringsobjekt.
import type { MonthInvoice } from "@/core/billing";
import { monthName, MONTHS_SHORT, type MonthKey } from "@/core/time";
import { weekText } from "./model";

/** Benämningen på progressionens rader (H2: "Progression enligt incitamentsmodellen blir bara progression."). */
export const PROGRESSION_TEXT = "Progression";
/** Krediteringen av ett fakturerat steg som kommunen avslog eller Miljonbemanning återtog. */
export const PROGRESSION_CREDIT_TEXT = "Kreditering progression";
/** Enheterna på raderna. */
export const WEEK_UNIT = "vecka";
export const STEP_UNIT = "st";

/** "nov 2026" */
export const monthShort = (mk: MonthKey): string => `${MONTHS_SHORT[Number(mk.slice(5, 7)) - 1]} ${mk.slice(0, 4)}`;
/** "Deltagarveckor nov 2026 – avtalsområde B" */
export const weekRowText = (mk: MonthKey, areaCode: string | null): string => `Deltagarveckor ${monthShort(mk)}${areaCode ? ` – avtalsområde ${areaCode}` : ""}`;

export type ArticleRow = {
  /** Artikelnumret i Fortnox (prislistans), annars koden. */
  articleNo: string;
  text: string;
  quantity: number;
  unit: typeof WEEK_UNIT | typeof STEP_UNIT;
  unitPriceOre: number;
  amountOre: number;
  vatRate: number;
  kind: "weeks" | "progression";
  areaCode: string | null;
  credit: boolean;
};

type Line = MonthInvoice["lines"][number];
const isProgression = (l: Pick<Line, "bonusClaimId">) => !!l.bonusClaimId;

/** Fakturans rader per artikel (se överst). Ordningen: deltagarveckorna per avtalsområde, sedan progressionen per steg. */
export function articleRows(inv: Pick<MonthInvoice, "month" | "lines">): ArticleRow[] {
  const groups = new Map<string, ArticleRow>();
  for (const l of inv.lines) {
    const kind = isProgression(l) ? "progression" : "weeks";
    const credit = kind === "progression" && (!!l.bonusCredit || l.quantity < 0);
    const article = l.articleNo || l.priceItemId;
    const key = [kind, article, kind === "weeks" ? (l.areaCode ?? "") : String(l.bonusStep ?? ""), l.unitPriceOre, l.vatRate, credit ? "kredit" : ""].join("|");
    const cur = groups.get(key);
    if (cur) {
      cur.quantity += l.quantity;
      cur.amountOre += l.amountOre;
      continue;
    }
    groups.set(key, {
      articleNo: l.articleNo, kind, areaCode: kind === "weeks" ? l.areaCode : null, credit, quantity: l.quantity, unitPriceOre: l.unitPriceOre, amountOre: l.amountOre, vatRate: l.vatRate,
      unit: kind === "weeks" ? WEEK_UNIT : STEP_UNIT,
      text: kind === "weeks" ? weekRowText(inv.month, l.areaCode) : credit ? PROGRESSION_CREDIT_TEXT : PROGRESSION_TEXT,
    });
  }
  const order = (r: ArticleRow) => [r.kind === "weeks" ? 0 : 1, r.kind === "weeks" ? (r.areaCode ?? "~") : r.articleNo, r.credit ? 1 : 0, r.unitPriceOre] as const;
  return [...groups.values()].sort((a, b) => {
    const x = order(a);
    const y = order(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return 0;
  });
}

export type SpecWeekRow = { caseNumber: string; areaCode: string | null; weeks: string; quantity: number; unitPriceOre: number; amountOre: number };
export type SpecProgressionRow = { caseNumber: string; step: string; quantity: number; amountOre: number };
export type InvoiceSpecification = {
  weeks: SpecWeekRow[];
  weeksTotal: { quantity: number; amountOre: number };
  progression: SpecProgressionRow[];
  progressionTotal: { quantity: number; amountOre: number };
  rows: ArticleRow[];
  totalExVatOre: number;
  vat: { rate: number; vatOre: number }[];
  vatOre: number;
  totalIncVatOre: number;
};

const byCase = <T extends { caseNumber: string }>(a: T, b: T) => (a.caseNumber < b.caseNumber ? -1 : a.caseNumber > b.caseNumber ? 1 : 0);

/** Specifikationen per ärende för fakturan (H2 – se överst). Summorna är fakturans (öre). */
export function invoiceSpecification(inv: Pick<MonthInvoice, "month" | "lines" | "amountOre" | "vat" | "vatOre">): InvoiceSpecification {
  const weekLines = inv.lines.filter((l) => !isProgression(l));
  const steps = inv.lines.filter(isProgression);
  const weeks: SpecWeekRow[] = weekLines
    .map((l) => ({ caseNumber: l.caseNumber, areaCode: l.areaCode, weeks: weekText(l.weeks), quantity: l.quantity, unitPriceOre: l.unitPriceOre, amountOre: l.amountOre }))
    .sort(byCase);
  const progression: SpecProgressionRow[] = steps
    .map((l) => ({ caseNumber: l.caseNumber, step: l.bonusStep != null ? `Steg ${l.bonusStep}` : "", quantity: l.quantity, amountOre: l.amountOre }))
    // Debiteringen före krediteringen av samma steg.
    .sort((a, b) => byCase(a, b) || (a.step < b.step ? -1 : a.step > b.step ? 1 : b.quantity - a.quantity));
  const total = (xs: readonly { quantity: number; amountOre: number }[]) => ({ quantity: xs.reduce((n, x) => n + x.quantity, 0), amountOre: xs.reduce((n, x) => n + x.amountOre, 0) });
  return {
    weeks, weeksTotal: total(weeks), progression, progressionTotal: total(progression), rows: articleRows(inv),
    totalExVatOre: inv.amountOre, vat: inv.vat.map((v) => ({ rate: v.rate, vatOre: v.vatOre })), vatOre: inv.vatOre, totalIncVatOre: inv.amountOre + inv.vatOre,
  };
}

/**
 * Fakturatexten (Peppol BT-22, Karims beslut 2026-12-03): "Avtal <nr> (<dnr>). Deltagarveckor <månad> <år> (v. x–y): N ärenden, M
 * deltagarveckor. Progression: P ärenden. Specifikation per ärendenummer i bilagan." Delar som är tomma lämnas bort.
 */
export function specInvoiceText(o: { contractNumber: string; dnr: string | null; month: MonthKey; inv: Pick<MonthInvoice, "lines"> }): string {
  const weekLines = o.inv.lines.filter((l) => !isProgression(l));
  const allWeeks = [...new Map(weekLines.flatMap((l) => l.weeks).map((w) => [w.key, w])).values()].sort((a, b) => (a.monday < b.monday ? -1 : a.monday > b.monday ? 1 : 0));
  const cases = new Set(weekLines.map((l) => l.caseId)).size;
  const participantWeeks = weekLines.reduce((n, l) => n + l.quantity, 0);
  const progressionCases = new Set(o.inv.lines.filter(isProgression).map((l) => l.caseId)).size;
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const monthText = monthName(o.month);
  const parts = [
    `Avtal ${o.contractNumber}${o.dnr ? ` (${o.dnr})` : ""}.`,
    weekLines.length ? `Deltagarveckor ${monthText}${allWeeks.length ? ` (${weekText(allWeeks, true)})` : ""}: ${n(cases, "ärende", "ärenden")}, ${n(participantWeeks, "deltagarvecka", "deltagarveckor")}.` : null,
    progressionCases ? `Progression: ${n(progressionCases, "ärende", "ärenden")}.` : null,
    "Specifikation per ärendenummer i bilagan.",
  ];
  return parts.filter(Boolean).join(" ");
}

/** Specifikationens filnamn: "specifikation-faktura-2026-11.pdf" (tilläggsfakturan "-tillagg-2"). Inga namn. */
export const specFilename = (inv: Pick<MonthInvoice, "month" | "number">): string => `specifikation-faktura-${inv.month}${inv.number > 1 ? `-tillagg-${inv.number}` : ""}.pdf`;
