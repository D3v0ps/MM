// Fakturaunderlaget som Excel-fil (reservvägen, SPEC §7.15): samma fält som fakturan i Fortnox, så att ekonomen kan skriva in
// fakturan för hand eller läsa in filen med en importapp för Fortnox. Ren och isomorf (samma kod i appen, prototypen och
// testerna) – hanteraren ekonomi.billingExportXlsx samlar månadens fakturor och loggar exporten.
//
// Bladen (Karims beslut 2026-12-03, H och H2 – "vi vill inte ha 200 rader där varje ärende är specat för sig"):
//   Faktura         ett block per faktura i månaden (månadens faktura och eventuella tilläggsfakturor): status, Er referens,
//                   Ert ordernummer, betalningsvillkor, antal rader och veckor, summa exkl. moms, moms per sats och att betala.
//   Fakturarader    en rad per artikel och faktura (./specification.ts articleRows): artikel, benämning ("Deltagarveckor nov 2026 –
//                   avtalsområde B", "Progression"), antal, enhet, à-pris, moms och belopp – raderna som skrivs in i Fortnox. Låst
//                   rubrikrad och autofilter.
//   Specifikation   bilagan per faktura, exakt som PDF:en (invoiceSpecification): deltagarveckorna per ärendenummer (avtalsområde,
//                   veckor, antal veckor, à-pris, belopp), progressionen per ärendenummer och steg (antal, belopp) och fakturans
//                   rader med summa exkl. moms, moms och summa inkl. moms. Ingen förklarande text, inget upparbetat eller
//                   återstående och aldrig ordet bonus.
//   Om underlaget   avtalet, månaden, när filen exporterades, reglerna och hur filen används i Fortnox (bara för ekonomen).
//
// Beloppen räknas i öre (heltal) och delas med 100 en gång per cell – summorna är exakt fakturakörningens. Text skrivs alltid
// som text (aldrig formel, src/core/export/xlsx.ts). Inga namn eller personnummer: ärendenumret är faktureringsobjekt.
import { monthEnded, type MonthInvoice } from "@/core/billing";
import { buildXlsx, type XlsxCell, type XlsxSheet } from "@/core/export/xlsx";
import { areaName, invoiceStatusLabel } from "@/core/labels";
import { addMonths, dayOf, fmtDate, fmtDateFull, weekMonday, weeksOfMonth, type LocalDateTime, type MonthKey } from "@/core/time";
import type { ContractArea } from "@/data/schema";
import { invoiceText, invoiceTotals, monthLabel, monthRules, periodOf, plural, weekText } from "./model";
import { articleRows, invoiceSpecification, specInvoiceText } from "./specification";

export const BILLING_XLSX_SHEETS = ["Faktura", "Fakturarader", "Specifikation", "Om underlaget"] as const;

/** Rubrikerna på bladet Fakturarader (samma namn som fälten i Fortnox där de finns) – en rad per artikel. */
export const LINE_COLUMNS = ["Faktura", "Artikelnummer", "Benämning", "Antal", "Enhet", "À-pris exkl. moms", "Moms %", "Belopp exkl. moms"] as const;
/** Specifikationens tabeller (H2): deltagarveckorna och progressionen per ärendenummer. */
export const SPEC_WEEK_COLUMNS = ["Ärendenummer", "Avtalsområde", "Veckor", "Antal veckor", "À-pris", "Belopp"] as const;
export const SPEC_PROGRESSION_COLUMNS = ["Ärendenummer", "Steg", "Antal", "Belopp"] as const;
export const SPEC_ROW_COLUMNS = ["Benämning", "Antal", "Enhet", "À-pris", "Belopp"] as const;
const COL = Object.fromEntries(LINE_COLUMNS.map((c, i) => [c, i])) as Record<(typeof LINE_COLUMNS)[number], number>;

/** Enheten på raden: priset gäller per deltagare och vecka. */
export const LINE_UNIT = "vecka";
/** Enheten på bonusfakturans rad: ett bonussteg (beslut 2026-11-04). */
export const BONUS_LINE_UNIT = "st";

export type BillingXlsxInvoice = {
  inv: MonthInvoice;
  /** "Faktura januari 2027", "Tilläggsfaktura 2 · december 2026". */
  title: string;
};

export type BillingXlsxInput = {
  month: MonthKey;
  /** När filen exporterades (Stockholmstid). Styr också "månaden är inte slut". */
  now: LocalDateTime;
  contract: { contractNumber: string; dnr: string | null };
  customer: { name: string; orgNr: string };
  /** Kundnumret i Fortnox ur avtalskonfigurationen. null = avtalet har inget kundnummer – cellen lämnas tom. */
  customerNumber: string | null;
  paymentTermsDays: number;
  /** En faktura per avtal och månad (true) eller per ärende och månad (false). */
  perContract: boolean;
  areas: readonly Pick<ContractArea, "code" | "name">[];
  invoices: readonly BillingXlsxInvoice[];
};

/** Öre → kronor som tal (två decimaler i filen). Heltal i öre delas en gång – ingen avrundningsglidning. */
export const oreToKr = (ore: number): number => ore / 100;

// ---------------------------------------------------------------- Fakturans status i klartext
/** Områdena i klartext: "G", "A och C", "A, C och K". */
const areaList = (codes: readonly string[]): string => (codes.length <= 1 ? (codes[0] ?? "") : `${codes.slice(0, -1).join(", ")} och ${codes[codes.length - 1]}`);

const PRICE_STOP: Record<string, string> = {
  example: "exempelpris i prislistan", missing: "pris saknas i prislistan", zero: "priset är 0 kr i prislistan", earlier: "ett tidigare bonussteg i ärendet saknar pris (taket)",
};

/** Varför fakturan är stoppad, i den ordning ekonomen rättar: beställarreferensen, inköpsordernumret och priserna. */
export function stopReasons(inv: Pick<MonthInvoice, "checks" | "lines" | "buyerReference">): string[] {
  const kinds = new Set(inv.checks.filter((c) => c.severity === "blocking").map((c) => c.kind));
  const out: string[] = [];
  if (kinds.has("buyer_ref")) out.push(String(inv.buyerReference ?? "").trim() ? "beställarreferensen är fel eller spärrad" : "beställarreferens saknas");
  if (kinds.has("po")) out.push("inköpsordernumret har fel format");
  if (kinds.has("po_mixed")) out.push("ärendena har olika inköpsordernummer");
  if (kinds.has("price")) {
    for (const problem of ["example", "missing", "zero", "earlier"] as const) {
      const codes = [...new Set(inv.lines.filter((l) => !l.frozen && l.priceProblem === problem).map((l) => l.areaCode ?? "").filter(Boolean))].sort();
      if (inv.lines.some((l) => !l.frozen && l.priceProblem === problem)) out.push(`${PRICE_STOP[problem]}${codes.length ? ` (avtalsområde ${areaList(codes)})` : ""}`);
    }
  }
  return out;
}

/**
 * Fakturans status i filen: vad som gäller för att skapa den. Skapad (i Fortnox eller manuellt) med fakturanumret; annars
 * "Stoppad – …" med orsaken, "Väntar – …" (veckor utan närvaro att godkänna, månaden är inte slut) eller "Klar att skapa".
 */
export function exportStatus(inv: MonthInvoice, now: LocalDateTime): string {
  const stops = stopReasons(inv);
  if (inv.created) {
    const no = inv.fortnoxNo || inv.manualInvoiceNo;
    const base = `${invoiceStatusLabel(inv.storedStatus)}${no ? `, fakturanummer ${no}` : ""}`;
    if (inv.storedStatus === "returned") return `${base} – krediteras och görs om${stops.length ? ` (${stops.join(", ")})` : ""}`;
    return base;
  }
  const waits = [
    inv.needsApproval && "veckor utan närvaro ska godkännas i Miljonmatch",
    !monthEnded(inv.month, now) && `månaden är inte slut, fakturan kan skapas från ${fmtDateFull(`${addMonths(inv.month, 1)}-01`)}`,
  ].filter((x): x is string => !!x);
  if (stops.length) return `Stoppad – ${stops.join(", ")}${waits.length ? `. Dessutom: ${waits.join(", ")}` : ""}`;
  // En ny stoppande kontroll som inte har någon text här ska aldrig bli "Klar att skapa".
  if (inv.blocked) return "Stoppad – se fakturakörningen i Miljonmatch";
  if (waits.length) return `Väntar – ${waits.join(", ")}`;
  return inv.storedStatus === "approved" ? "Godkänd – klar att skapa" : "Klar att skapa";
}

/** Radens kontroller för ekonomen (inte till kommunen): "Närvaro saknas v. 3 2027; Exempelpris". */
export function lineRemarks(l: MonthInvoice["lines"][number]): string {
  return l.checks.map((c) => (c.severity === "approved" ? `${c.label} (godkänd)` : c.label)).join("; ");
}

/** Benämningen på raden: radtexten (ärendenummer och veckor) och avtalsområdet – "BOT-26-0143 · v. 1–4 2027 · G Lager och logistik". */
export function rowDescription(l: Pick<MonthInvoice["lines"][number], "lineText" | "areaCode">, areas: BillingXlsxInput["areas"]): string {
  return l.areaCode ? `${l.lineText} · ${areaName(areas, l.areaCode)}` : l.lineText;
}

/** Fakturans period: månaden, veckorna och datumen ("Januari 2027 · v. 1–4 2027 (4 jan 2027 – 31 jan 2027)"). */
export function invoicePeriod(inv: Pick<MonthInvoice, "month" | "lines">): string {
  const byKey = new Map(inv.lines.flatMap((l) => l.weeks).map((w) => [w.key, w]));
  const weeks = [...byKey.values()].sort((a, x) => (a.monday < x.monday ? -1 : a.monday > x.monday ? 1 : 0));
  const [from, to] = periodOf(weeks);
  return weeks.length ? `${monthLabel(inv.month)} · ${weekText(weeks)} (${fmtDate(from)} – ${fmtDate(to)})` : monthLabel(inv.month);
}

// ---------------------------------------------------------------- Bladen
function invoiceSheet(input: BillingXlsxInput): XlsxSheet {
  const rows: XlsxCell[][] = [];
  const boldRows: number[] = [];
  const moneyCells: [number, number][] = [];
  const money = (label: string, ore: number) => {
    moneyCells.push([rows.length, 1]);
    rows.push([label, oreToKr(ore)]);
  };
  for (const { inv, title } of input.invoices) {
    if (rows.length) rows.push([]);
    boldRows.push(rows.length);
    rows.push(["Faktura", title]);
    rows.push(["Avtal", `${input.contract.contractNumber}${input.contract.dnr ? ` (dnr ${input.contract.dnr})` : ""}`]);
    rows.push(["Period", invoicePeriod(inv)]);
    rows.push(["Status", exportStatus(inv, input.now)]);
    rows.push(["Er referens", inv.buyerReference || null]);
    rows.push(["Ert ordernummer", inv.purchaseOrderNumber || null]);
    rows.push(["Kund", `${input.customer.name}${input.customer.orgNr ? ` (org.nr ${input.customer.orgNr})` : ""}`]);
    rows.push(["Kundnummer i Fortnox", input.customerNumber || null]);
    rows.push(["Betalningsvillkor", `${input.paymentTermsDays} dagar`]);
    rows.push(["Antal rader", inv.kind === "bonus" ? inv.lines.length : articleRows(inv).length]);
    // Bonusstegen står på månadens faktura med veckorna sedan Karims beslut 2026-12-03 (bonus.separateInvoice false).
    if (inv.kind !== "bonus") rows.push(["Veckor", inv.quantity]);
    if (inv.kind === "bonus" || inv.lines.some((l) => l.bonusClaimId)) rows.push(["Bonussteg", inv.bonusSteps]);
    money("Summa exkl. moms", inv.amountOre);
    for (const v of inv.vat) money(`Moms ${v.rate} %`, v.vatOre);
    const t = invoiceTotals(inv);
    money("Öresavrundning", t.roundingOre);
    money("Att betala", t.grossRoundedOre);
    rows.push([
      "Fakturatext",
      inv.kind === "bonus"
        ? invoiceText({
          contractNumber: input.contract.contractNumber, month: inv.month, lines: inv.lines.length, weeks: 0, number: inv.number, perContract: input.perContract,
          bonus: { cases: new Set(inv.lines.map((l) => l.caseId)).size },
        })
        : specInvoiceText({ contractNumber: input.contract.contractNumber, dnr: input.contract.dnr, month: inv.month, inv }),
    ]);
  }
  if (!rows.length) rows.push([`Inga fakturor för ${monthLabel(input.month).toLowerCase()}.`]);
  return { name: "Faktura", rows, boldRows, moneyCells, widths: [24, 90], wrapFromRow: 0 };
}

function linesSheet(input: BillingXlsxInput): XlsxSheet {
  const rows: XlsxCell[][] = [[...LINE_COLUMNS]];
  for (const { inv, title } of input.invoices) {
    // Den äldre bonusfakturan (beslutet 2026-11-04) har en rad per bonussteg som förut; månadens faktura en rad per artikel.
    const lines = inv.kind === "bonus"
      ? inv.lines.map((l) => ({ articleNo: l.articleNo, text: rowDescription(l, input.areas), quantity: l.quantity, unit: BONUS_LINE_UNIT, unitPriceOre: l.unitPriceOre, vatRate: l.vatRate, amountOre: l.amountOre }))
      : articleRows(inv);
    for (const l of lines) {
      const r: XlsxCell[] = new Array(LINE_COLUMNS.length).fill(null);
      r[COL.Faktura] = title;
      r[COL.Artikelnummer] = l.articleNo || null;
      r[COL.Benämning] = l.text;
      r[COL.Antal] = l.quantity;
      r[COL.Enhet] = l.unit;
      r[COL["À-pris exkl. moms"]] = oreToKr(l.unitPriceOre);
      r[COL["Moms %"]] = l.vatRate;
      r[COL["Belopp exkl. moms"]] = oreToKr(l.amountOre);
      rows.push(r);
    }
  }
  return {
    name: "Fakturarader", header: true, rows, wrapFromRow: 1, moneyColumns: [COL["À-pris exkl. moms"], COL["Belopp exkl. moms"]],
    widths: [26, 15, 46, 8, 8, 15, 8, 16],
  };
}

/**
 * Specifikationen per faktura (bilagan, H2) – samma innehåll som PDF:en. Bara månadens fakturor (inte den äldre bonusfakturan).
 */
function specificationSheet(input: BillingXlsxInput): XlsxSheet {
  const rows: XlsxCell[][] = [];
  const boldRows: number[] = [];
  const moneyCells: [number, number][] = [];
  const bold = (r: XlsxCell[]) => {
    boldRows.push(rows.length);
    rows.push(r);
  };
  const money = (r: XlsxCell[], cols: number[]) => {
    for (const c of cols) moneyCells.push([rows.length, c]);
    rows.push(r);
  };
  for (const { inv, title } of input.invoices.filter((x) => x.inv.kind !== "bonus")) {
    const spec = invoiceSpecification(inv);
    if (rows.length) rows.push([]);
    bold([`Specifikation – ${title}`]);
    rows.push([`Avtal ${input.contract.contractNumber}${input.contract.dnr ? ` (${input.contract.dnr})` : ""}`]);
    if (spec.weeks.length) {
      rows.push([]);
      bold(["Deltagarveckor"]);
      bold([...SPEC_WEEK_COLUMNS]);
      for (const w of spec.weeks) money([w.caseNumber, w.areaCode, w.weeks, w.quantity, oreToKr(w.unitPriceOre), oreToKr(w.amountOre)], [4, 5]);
      boldRows.push(rows.length);
      money(["Summa", null, null, spec.weeksTotal.quantity, null, oreToKr(spec.weeksTotal.amountOre)], [5]);
    }
    if (spec.progression.length) {
      rows.push([]);
      bold(["Progression"]);
      bold([...SPEC_PROGRESSION_COLUMNS]);
      for (const x of spec.progression) money([x.caseNumber, x.step, x.quantity, oreToKr(x.amountOre)], [3]);
      boldRows.push(rows.length);
      money(["Summa", null, spec.progressionTotal.quantity, oreToKr(spec.progressionTotal.amountOre)], [3]);
    }
    rows.push([]);
    bold(["Fakturans rader"]);
    bold([...SPEC_ROW_COLUMNS]);
    for (const r of spec.rows) money([r.text, r.quantity, r.unit, oreToKr(r.unitPriceOre), oreToKr(r.amountOre)], [3, 4]);
    money(["Summa exkl. moms", null, null, null, oreToKr(spec.totalExVatOre)], [4]);
    for (const v of spec.vat) money([`Moms ${v.rate} %`, null, null, null, oreToKr(v.vatOre)], [4]);
    boldRows.push(rows.length);
    money(["Summa inkl. moms", null, null, null, oreToKr(spec.totalIncVatOre)], [4]);
  }
  if (!rows.length) rows.push([`Inga fakturor för ${monthLabel(input.month).toLowerCase()}.`]);
  return { name: "Specifikation", rows, boldRows, moneyCells, widths: [34, 14, 22, 13, 13, 16] };
}

function aboutSheet(input: BillingXlsxInput): XlsxSheet {
  const { month } = input;
  const rules = monthRules(month);
  const invs = input.invoices.map((x) => x.inv);
  const lines = invs.reduce((n, x) => n + (x.kind === "bonus" ? x.lines.length : articleRows(x).length), 0);
  // Veckorna bara på veckoraderna – bonusstegen har ett steg per rad (månadens faktura eller bonusfakturan).
  const weeks = invs.reduce((n, x) => n + (x.kind === "bonus" ? 0 : x.quantity), 0);
  const bonusInvs = invs.filter((x) => x.kind === "bonus");
  const bonusOnMonth = invs.some((x) => x.kind !== "bonus" && x.lines.some((l) => l.bonusClaimId));
  const created = invs.filter((x) => x.created).length;
  const rows: XlsxCell[][] = [];
  const boldRows: number[] = [];
  const heading = (text: string) => {
    if (rows.length) rows.push([]);
    boldRows.push(rows.length);
    rows.push([text]);
  };
  heading(`Fakturaunderlag ${monthLabel(month).toLowerCase()}`);
  rows.push(["Avtal", `${input.contract.contractNumber}${input.contract.dnr ? ` (dnr ${input.contract.dnr})` : ""}, ${input.customer.name}`]);
  const monthWeeks = weeksOfMonth(month).map((w) => ({ ...w, monday: weekMonday(w.key) }));
  rows.push(["Månad", `${monthLabel(month)}: ${weekText(monthWeeks)} (veckorna vars torsdag infaller i månaden)`]);
  rows.push(["Exporterad", `${fmtDate(dayOf(input.now))} kl. ${input.now.slice(11, 16)} ur fakturakörningen i Miljonmatch`]);
  rows.push([
    "Innehåll",
    `${plural(invs.length, "faktura", "fakturor")}, ${plural(lines, "rad", "rader")} och ${plural(weeks, "vecka", "veckor")}.${created ? ` ${plural(created, "faktura är", "fakturor är")} redan ${created === 1 ? "skapad" : "skapade"} – se Status.` : ""}`,
  ]);

  heading("Regler");
  rows.push(["Debiterbar vecka", "Varje ISO-vecka med minst en inskriven dag mellan ärendets start och avslut. Veckor med uppehåll (pausade veckor) räknas inte. En delvis vecka räknas som en hel."]);
  rows.push(["Torsdagsregeln", ["En vecka faktureras i den månad där veckans torsdag infaller. Varje vecka faktureras en gång.", ...rules.notes].join(" ")]);
  rows.push([
    input.perContract ? "En faktura per avtal och månad" : "En faktura per ärende och månad",
    input.perContract
      ? "Månadens faktura har en rad per artikel – deltagarveckorna per avtalsområde och progressionen per steg – och specifikationen per ärendenummer som bilaga (fliken Specifikation). Veckor som registreras efter att fakturan skapats kommer på en tilläggsfaktura för samma månad."
      : "Varje ärende har en egen faktura för månaden. Ärendenumret är faktureringsobjekt. Veckor som registreras efter att fakturan skapats kommer på en tilläggsfaktura.",
  ]);
  if (bonusOnMonth) {
    rows.push([
      "Progression på fakturan",
      "Progressionen enligt incitamentsmodellen står på månadens faktura med deltagarveckorna (Karims beslut 2026-12-03) – en rad per steg (artikel) med antalet steg som skickats till kommunen under månaden (Enhet = st, À-pris = stegets pris i prislistan). Stegen läggs ihop utan avräkning upp till taket per deltagare. Ett fakturerat steg som kommunen avslår eller Miljonbemanning återtar krediteras på nästa faktura (Antal under 0).",
    ]);
  }
  if (bonusInvs.length) {
    rows.push([
      "Bonusfaktura",
      "Bonus enligt incitamentsmodellen faktureras på en egen faktura, skild från månadens faktura för deltagarveckorna. En rad per bonussteg som kommunen godkänt under månaden (Antal = 1, Enhet = st, À-pris = bonusstegets pris i prislistan). Stegen läggs ihop utan avräkning upp till taket per deltagare.",
    ]);
  }
  rows.push(["Belopp", "Kronor exklusive moms, med två decimaler. Antal = veckor (eller steg) och À-pris = pris per deltagare och vecka (eller steg) enligt prislistan. Momsen räknas per momssats på fakturans summa. Summorna är desamma som i fakturakörningen."]);
  rows.push(["Personuppgifter", "Filen har bara ärendenummer – inga namn och inga personnummer. Spara den inte utanför ekonomins mappar."]);

  heading("Så här gör du i Fortnox");
  const steps = [
    "Skapa bara fakturor med status Klar att skapa (eller Godkänd – klar att skapa). En stoppad faktura rättas först i fakturakörningen i Miljonmatch. Exportera sedan filen på nytt.",
    `Skapa en kundfaktura till ${input.customer.name} med uppgifterna på fliken Faktura.`,
    "Er referens = beställarreferensen från fliken Faktura. Den krävs – fakturan får inte skapas utan den.",
    "Ert ordernummer lämnas tomt när cellen är tom. Skriv aldrig ärendenumret där – fältet är bara för kommunens eget inköpsordernummer.",
    "Lägg in en rad per rad på fliken Fakturarader: Artikelnummer, Benämning, Antal, Enhet, À-pris och Moms. Fakturatexten står på fliken Faktura.",
    "Bifoga specifikationen per ärendenummer som PDF (Specifikation (PDF) på fakturan i fakturakörningen – samma innehåll som fliken Specifikation).",
    "Kontrollera att summan exklusive moms och att betala stämmer med fliken Faktura.",
    "Skicka fakturan som e-faktura (Peppol) – inte som e-post eller papper.",
    "Gå tillbaka till fakturakörningen i Miljonmatch och välj Markera som manuellt fakturerad med fakturanumret från Fortnox. Då skapas fakturan inte igen.",
  ];
  steps.forEach((s, i) => rows.push([`Steg ${i + 1}`, s]));

  heading("Kolumnerna på fliken Fakturarader");
  const desc: Record<(typeof LINE_COLUMNS)[number], string> = {
    Faktura: "Fakturan som raden hör till (fliken Faktura).",
    Artikelnummer: "Artikeln i Fortnox: avtalsområdets deltagarvecka eller progressionens steg.",
    Benämning: "\"Deltagarveckor nov 2026 – avtalsområde B\" eller \"Progression\". Ärendena står i specifikationen. Inga namn.",
    Antal: "Summan av debiterbara veckor (eller antalet steg) på raden.",
    Enhet: "Vecka (pris per deltagare och vecka) eller st (ett steg).",
    "À-pris exkl. moms": "Pris i kronor enligt prislistan.",
    "Moms %": "Momssatsen för artikeln.",
    "Belopp exkl. moms": "Antal × à-pris i kronor.",
  };
  for (const c of LINE_COLUMNS) rows.push([c, desc[c]]);
  return { name: "Om underlaget", rows, boldRows, widths: [30, 100], wrapFromRow: 1 };
}

/** Bladen i filen (exporteras för testerna). */
export function billingWorkbook(input: BillingXlsxInput): XlsxSheet[] {
  return [invoiceSheet(input), linesSheet(input), specificationSheet(input), aboutSheet(input)];
}

/** Excel-filen med månadens fakturaunderlag. */
export async function billingXlsx(input: BillingXlsxInput): Promise<Uint8Array> {
  return buildXlsx(billingWorkbook(input), { date: input.now });
}

/** Filnamnet: fakturaunderlag-2027-01.xlsx (samma som CSV-filen, bara ändelsen skiljer). */
export const billingXlsxFilename = (month: MonthKey): string => `fakturaunderlag-${month}.xlsx`;
