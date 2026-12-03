// Fakturering (SPEC §7.15): debiterbara veckor, fakturarader per ärende och månad, fakturor, kontroller, fakturastatus och
// ofakturerade veckor. Port av prototypens sel.billableWeeks, billingForMonth, invoiceStatus, buyerRefProblem och unbilledOld.
// Reglerna läses från avtalskonfigurationen (billing): torsdagsregeln, beställarreferens, inköpsordernummer, varningsgräns.
//
// Beslut 2026-10-07 (Karim, synpunkt #13): en faktura per avtal och månad med en rad per ärende. Raderna räknas exakt som
// förut (billingLines – veckor, torsdagsregeln, pris och momssats per artikel, kontroller per ärende); bara grupperingen är ny
// (monthInvoices). Beställarreferensen och inköpsordernumret hör till fakturan, inte till raden.
//   Fakturans grupp (invoice_drafts.grouping_key): "avtal" = månadens faktura (billing.invoicePer "contract_and_month"), eller
//   ärendets id (invoicePer "case_and_month" – en faktura per ärende, om ett avtal kräver det).
//   Frysta rader: när fakturan skapas (Fortnox eller manuellt) skrivs raderna till invoice_lines med veckorna (iso_weeks).
//   En skapad faktura ändras aldrig av ny närvaro eller ändrade datum – veckor som tillkommer efteråt hamnar på en
//   tilläggsfaktura för samma månad ("avtal-tillagg-2", "avtal-tillagg-3" …). Varje vecka faktureras exakt en gång.
//   Äldre data (före migration 0023): en skapad faktura utan rader täcker alla veckor i månaden som inte står på en annan
//   faktura, och en rad utan veckor täcker ärendets alla veckor i månaden.
//   Rättelser (granskningen 2026-10-07): en fryst vecka som inte längre är debiterbar (uppehåll eller ändrade datum i
//   efterhand) får kontrollen "not_billable". En returnerad faktura görs om med raderna frysta på nytt från dagens underlag –
//   bara de veckor som fortfarande är debiterbara (reissueLines). Återstår inga veckor krediteras fakturan utan ny faktura
//   (status credited – täcker inga veckor).
// Incitamentsmodellen (Karims beslut 2026-12-03, ./bonus-billing.ts): med bonus.separateInvoice false står bonusstegen på månadens
// faktura med veckorna – en rad per anspråk (bonusClaimId), antal 1 (kreditering −1), utan veckor. Bonusraderna täcker aldrig veckor
// (invoiceLookup, frysta rader), räknas inte som deltagarveckor (quantity, weeks) och görs om oförändrade när en returnerad faktura
// görs om (reissueLines).
// Byt yrkesområde (Karims beslut 2026-10-22, 0036): priset och områdeskoden på en rad är yrkesområdet som gäller för månaden
// (areaForMonth i ./area-changes.ts) – det nya från och med bytets månad (bytesmånaden enligt Karims beslut 2026-12-02, avtalets
// billing.areaChangeFrom), det gamla före den.
import type { Activity, BillingRun, BillingWeekApproval, Case, Contract, Db, InvoiceDisplayStatus, InvoiceDraft, InvoiceLine, InvoiceStatus, PriceItem, UserId } from "@/data/schema";
import { WEEK_PLAN_KINDS, type OperationalConfig } from "./config";
import { areaChangesByCase, areaForMonth } from "./area-changes";
import { bonusOnMonthInvoice, bonusOpenLines, frozenBonusLine } from "./bonus-billing";
import { priceFor, priceItem } from "./cases";
import { activitiesOf, attendanceFor, groupedBy } from "./db-index";
import type { DomainEnv } from "./env";
import { plural } from "./format";
import {
  addDays, addMonths, dayOf, diffDays, fmtDate, fmtWeekKey, isoWeek, isWorkingDay, monday, monthKey, weekday, weekMonday, weekMonthKey, type LocalDate, type LocalDateTime, type MonthKey,
  type WeekKey,
} from "./time";
import { by, sum } from "./util";
import { buyerRefError, poNumberError, poNumberValid } from "./validation";

export type BillableWeek = {
  key: WeekKey;
  week: number;
  year: number;
  monday: LocalDate;
  /** Månaden veckan faktureras i (där torsdagen infaller). */
  monthKey: MonthKey;
  paused: boolean;
  /** Start- eller slutveckan är bara delvis. */
  partial: boolean;
  enrolledDays: number;
  /** Passerade tillfällen i veckan. */
  planned: number;
  attended: number;
  registered: number;
  /** Debiterbar vecka där alla tillfällen är registrerade men deltagaren inte varit närvarande något tillfälle. */
  zeroAttendance: boolean;
  missingRegistration: boolean;
  /**
   * Veckan är före starten: faktureras från planerat startdatum (billing.billFromPlannedStart, Karims beslut 2026-11-25).
   * Saknas för veckor från startveckan.
   */
  notStarted?: true;
};

/** Miljön som faktureringen räknar med: klockan och avtalets konfiguration (billing.billFromPlannedStart). */
export type BillingEnv = Pick<DomainEnv, "now" | "cfg">;

/** Statusar där beställningen är bekräftad (orderbekräftelsen är lämnad) – före, under och efter insatsen. */
const CONFIRMED_STATUSES: readonly Case["status"][] = ["confirmed", "active", "paused", "closed"];

/** Planerat startdatum enligt orderbekräftelsen: cases.planned_start, annars första mötets dag – aldrig önskad start. */
export const plannedStartOf = (c: Pick<Case, "plannedStart" | "firstMeetingAt">): LocalDate | null => c.plannedStart ?? (c.firstMeetingAt ? dayOf(c.firstMeetingAt) : null);

/**
 * Ärendet faktureras från planerat startdatum före starten (Karims beslut 2026-11-25): avtalet har billing.billFromPlannedStart,
 * beställningen är bekräftad (confirmedAt och status bekräftad, pågår, pausad eller avslutad) och har ett planerat startdatum.
 * Ger dagen faktureringen börjar och sista inskrivna dagen före starten (dagen före startdatumet eller slut-/avslutsdagen,
 * null = pågår) – eller null när inga veckor före starten faktureras (också vid en tidig start: startdatumet före det planerade).
 */
export function notStartedSpan(
  c: Pick<Case, "status" | "confirmedAt" | "plannedStart" | "firstMeetingAt" | "startDate" | "endDate" | "closedAt">, env: BillingEnv,
): { from: LocalDate; last: LocalDate | null } | null {
  if (!env.cfg.billing.billFromPlannedStart || !c.confirmedAt || !CONFIRMED_STATUSES.includes(c.status)) return null;
  const from = plannedStartOf(c);
  if (!from) return null;
  const ends = [c.startDate ? addDays(c.startDate, -1) : null, c.endDate ?? (c.closedAt ? dayOf(c.closedAt) : null)].filter((d): d is LocalDate => !!d).sort();
  const last = ends[0] ?? null;
  if ((last && last < from) || from > dayOf(env.now)) return null;
  return { from, last };
}

/** Veckans räkning av tillfällen och närvaro (passerade tillfällen). */
function weekStats(db: Pick<Db, "activities" | "attendance">, acts: readonly Activity[], mon: LocalDate, now: LocalDateTime) {
  const next = addDays(mon, 7);
  const weekActs = acts.filter((a) => a.startsAt >= mon && a.startsAt < next && a.startsAt < now);
  const atts = weekActs.map((a) => attendanceFor(db, a.id));
  return { weekActs, attended: atts.filter((x) => x && (x.status === "present" || x.status === "late")).length, registered: atts.filter(Boolean).length };
}

/**
 * Veckorna före starten (billing.billFromPlannedStart, Karims beslut 2026-11-25): varje ISO-vecka från planerat startdatum till
 * och med den tidigaste av dagen före starten, slut-/avslutsdagen och i dag. Startveckan är aldrig en sådan vecka – den räknas
 * som förut från startdatumet, så att varje vecka faktureras en gång. Pausade veckor finns med men är markerade (debiteras inte).
 * Deltagaren har inte varit med: veckan har ingen närvaro (zeroAttendance) och får alltid kontrollen Ingen närvaro (billingLines).
 */
function notStartedWeeks(c: Case, db: Pick<Db, "activities" | "attendance">, env: BillingEnv, acts: readonly Activity[]): BillableWeek[] {
  const span = notStartedSpan(c, env);
  if (!span) return [];
  const today = dayOf(env.now);
  const startWeek = c.startDate ? monday(c.startDate) : null;
  const out: BillableWeek[] = [];
  for (let mon = monday(span.from); mon <= today && (!span.last || mon <= span.last); mon = addDays(mon, 7)) {
    if (startWeek && mon >= startWeek) break;
    const w = isoWeek(mon);
    const sun = addDays(mon, 6);
    const paused = c.pausedWeeks.includes(w.key);
    const firstDay = span.from > mon ? span.from : mon;
    const lastDay = span.last && span.last < sun ? span.last : sun;
    const s = weekStats(db, acts, mon, env.now);
    out.push({
      key: w.key, week: w.week, year: w.year, monday: mon, monthKey: weekMonthKey(mon), paused, partial: diffDays(firstDay, lastDay) < 6,
      enrolledDays: diffDays(firstDay, lastDay) + 1, planned: s.weekActs.length, attended: s.attended, registered: s.registered,
      zeroAttendance: !paused && s.attended === 0, missingRegistration: s.registered < s.weekActs.length, notStarted: true,
    });
  }
  return out;
}

/**
 * Alla debiterbara ISO-veckor för ärendet: varje vecka med minst en inskriven dag mellan start och avslut
 * (eller till och med innevarande vecka för pågående ärenden). Pausade veckor finns med men är markerade.
 * Med billing.billFromPlannedStart (Karims beslut 2026-11-25) först veckorna från planerat startdatum till starten (notStarted).
 */
export function billableWeeks(c: Case, db: Pick<Db, "activities" | "attendance">, env: BillingEnv): BillableWeek[] {
  const today = dayOf(env.now);
  const acts = activitiesOf(db, c.id);
  const before = notStartedWeeks(c, db, env, acts);
  if (!c.startDate || c.startDate > today) return before;
  const end = c.endDate || addDays(monday(today), 6);
  const out: BillableWeek[] = before;
  for (let mon = monday(c.startDate); mon <= end; mon = addDays(mon, 7)) {
    const w = isoWeek(mon);
    const paused = c.pausedWeeks.includes(w.key);
    const sun = addDays(mon, 6);
    const next = addDays(mon, 7);
    const firstDay = c.startDate > mon ? c.startDate : mon;
    const lastDay = c.endDate && c.endDate < sun ? c.endDate : sun;
    const { weekActs, attended, registered } = weekStats(db, acts, mon, env.now);
    const partial = diffDays(firstDay, lastDay) < 6;
    // En hel vecka som är slut utan ett enda tillfälle (t.ex. veckorna före ett startdatum som flyttats bakåt – inga tillfällen
    // skapas bakåt, Karims beslut 2026-10-29) är debiterbar utan närvaro: samma kontroll som när inget tillfälle hade närvaro.
    // Innevarande vecka (tillfällena har inte varit än) och en delvis start- eller slutvecka utan tillfällen räknas inte, och inte
    // heller en vecka där alla veckoplanens dagar är helgdagar (en plan med bara torsdag har inget tillfälle julveckan –
    // planActivities hoppar över helgdagar): den är debiterbar utan kontroll, som förut.
    const noSessions = weekActs.length === 0 && !partial && next <= today && planCouldMeet(acts, mon);
    out.push({
      key: w.key, week: w.week, year: w.year, monday: mon, monthKey: weekMonthKey(mon), paused, partial,
      enrolledDays: diffDays(firstDay, lastDay) + 1, planned: weekActs.length, attended, registered,
      zeroAttendance: !paused && (weekActs.length > 0 || noSessions) && registered === weekActs.length && attended === 0, missingRegistration: registered < weekActs.length,
    });
  }
  return out;
}

/**
 * Hade veckoplanen gett något tillfälle veckan som börjar `mon`? Planens veckodagar läses ur ärendets egna tillfällen av
 * veckoplanens typer (inte gruppaktiviteter): närmaste vecka efter som har några, annars närmaste vecka före. Sant när någon av
 * dagarna är en arbetsdag den veckan – och när ärendet inte har några sådana tillfällen alls (då finns ingen plan att gå efter).
 */
export function planCouldMeet(acts: readonly Pick<Activity, "kind" | "startsAt" | "groupActivityId">[], mon: LocalDate): boolean {
  const plan = acts.filter((a) => !a.groupActivityId && (WEEK_PLAN_KINDS as readonly string[]).includes(a.kind));
  const next = addDays(mon, 7);
  let after: LocalDate | null = null;
  let before: LocalDate | null = null;
  for (const a of plan) {
    const d = dayOf(a.startsAt);
    if (d >= next && (!after || d < after)) after = d;
    if (d < mon && (!before || d > before)) before = d;
  }
  const near = after ?? before;
  if (!near) return true;
  const ref = monday(near);
  const end = addDays(ref, 7);
  const days = new Set(plan.filter((a) => dayOf(a.startsAt) >= ref && dayOf(a.startsAt) < end).map((a) => weekday(a.startsAt)));
  return [...days].some((d) => isWorkingDay(addDays(mon, d)));
}

// ---------------------------------------------------------------- Fakturastatus
/** Statusar där fakturan redan är skapad (i Fortnox eller manuellt) – räknas som fakturerad. */
export const BILLED_STATUSES: readonly InvoiceStatus[] = ["fortnox_created", "booked", "sent", "paid", "manual"];
/** Statusar där fakturan är skapad och raderna frysta – också en returnerad faktura (den krediteras och görs om). */
export const CREATED_STATUSES: readonly InvoiceStatus[] = [...BILLED_STATUSES, "returned"];
export const isCreated = (s: InvoiceStatus): boolean => CREATED_STATUSES.includes(s);
/** Krediterad utan ny faktura: varken skapad eller öppen – fakturan räknas inte längre (täcker inga veckor). */
export const isCredited = (s: InvoiceStatus): boolean => s === "credited";
/** Öppen faktura: underlag eller godkänd (inte skapad och inte krediterad). */
const isOpen = (s: InvoiceStatus): boolean => !isCreated(s) && !isCredited(s);
const FORTNOX_STATUSES: readonly InvoiceStatus[] = ["fortnox_created", "booked", "sent", "paid", "returned"];

/** Fakturans grupp för hela avtalet och månaden (billing.invoicePer "contract_and_month"). */
export const CONTRACT_GROUP = "avtal";
const SUPPLEMENT = "-tillagg-";
/** Gruppen som ärendets rad hör till: hela avtalet, eller ärendet (invoicePer "case_and_month"). */
export const baseGroupOf = (cfg: Pick<OperationalConfig, "billing">, caseId: string): string =>
  cfg.billing.invoicePer === "case_and_month" ? caseId : CONTRACT_GROUP;
/** Grupp för fakturan nummer n i månaden (1 = huvudfakturan, 2… = tilläggsfakturor). */
export const groupingKeyOf = (base: string, n: number): string => (n <= 1 ? base : `${base}${SUPPLEMENT}${n}`);
export function parseGroupingKey(key: string): { base: string; n: number } {
  const i = key.lastIndexOf(SUPPLEMENT);
  const n = i >= 0 ? Number(key.slice(i + SUPPLEMENT.length)) : NaN;
  return i >= 0 && Number.isInteger(n) && n >= 2 ? { base: key.slice(0, i), n } : { base: key, n: 1 };
}
/** Fakturans id (samma för en faktura som ännu inte är sparad – den räknas fram ur underlaget). */
export const invoiceIdOf = (contractId: string, month: MonthKey, groupingKey: string): string => `inv-${contractId}-${month}-${groupingKey}`;
/** Idempotensnyckeln mot Fortnox: avtal, månad och grupp. En ny faktura efter kreditering får tillägget ":ny". */
export const fortnoxKeyOf = (contractId: string, month: MonthKey, groupingKey: string): string => `${contractId}:${month}:${groupingKey}`;

export type InvoiceDb = Pick<Db, "invoice_drafts" | "invoice_lines">;
type Cover = { draft: InvoiceDraft; weeks: ReadonlySet<WeekKey> | null };
type MonthIndex = {
  drafts: InvoiceDraft[];
  /** Skapade fakturors rader per ärende. weeks = null: raden täcker ärendets alla veckor i månaden (äldre data). */
  byCase: Map<string, Cover[]>;
  /** Skapad faktura utan rader (äldre data): täcker allt som inte står på en annan faktura. */
  legacy: InvoiceDraft | null;
};

const periodic = (d: InvoiceDraft) => d.kind === "periodic";
const bySupplement = (a: InvoiceDraft, b: InvoiceDraft) => parseGroupingKey(a.groupingKey).n - parseGroupingKey(b.groupingKey).n || (a.id < b.id ? -1 : 1);

/**
 * Uppslag av fakturorna (en gång per anrop – raderna läses inte om för varje vecka). Ger fakturan som håller en vecka och
 * veckans status: den skapade fakturan som har veckan på en rad, annars månadens öppna faktura för ärendets grupp.
 */
export function invoiceLookup(db: InvoiceDb) {
  const months = new Map<string, MonthIndex>();
  const linesOf = groupedBy(db.invoice_lines, "invoiceDraftId", (l) => l.invoiceDraftId);
  const draftsOf = groupedBy(db.invoice_drafts, "contract:month", (d) => (periodic(d) ? `${d.contractId}|${d.month}` : null));
  const index = (contractId: string, month: MonthKey): MonthIndex => {
    const key = `${contractId}|${month}`;
    let m = months.get(key);
    if (m) return m;
    const drafts = (draftsOf.get(key) ?? []).slice().sort(bySupplement);
    const byCase = new Map<string, Cover[]>();
    let legacy: InvoiceDraft | null = null;
    for (const d of drafts.filter((x) => isCreated(x.status))) {
      const rows = linesOf.get(d.id) ?? [];
      if (!rows.length) legacy ??= d;
      // Bonusraderna (Karims beslut 2026-12-03) har inga veckor och täcker aldrig ärendets veckor.
      for (const r of rows.filter((x) => !x.bonusClaimId)) {
        const list = byCase.get(r.caseId) ?? [];
        list.push({ draft: d, weeks: r.isoWeeks.length ? new Set(r.isoWeeks) : null });
        byCase.set(r.caseId, list);
      }
    }
    m = { drafts, byCase, legacy };
    months.set(key, m);
    return m;
  };
  /** Den skapade fakturan som har ärendets vecka på en rad (eller en äldre faktura som täcker den), annars null. */
  const createdHolder = (c: Pick<Case, "id" | "contractId">, month: MonthKey, weekKey: WeekKey | null): InvoiceDraft | null => {
    const m = index(c.contractId, month);
    const covers = m.byCase.get(c.id) ?? [];
    // Ett ärende med rader på en skapad faktura täcks bara av dem; den äldre fakturan utan rader täcker de andra ärendena.
    if (!covers.length) return m.legacy;
    const hit = covers.find((x) => !x.weeks || (weekKey != null && x.weeks.has(weekKey))) ?? (weekKey == null ? covers[0] : undefined);
    return hit?.draft ?? null;
  };
  /** Månadens öppna (inte skapade) faktura för ärendets grupp – huvudfakturan eller tilläggsfakturan som väntar. */
  const openDraft = (c: Pick<Case, "id" | "contractId">, month: MonthKey): InvoiceDraft | null =>
    index(c.contractId, month).drafts.find((d) => isOpen(d.status) && [CONTRACT_GROUP, c.id].includes(parseGroupingKey(d.groupingKey).base)) ?? null;
  return {
    index,
    createdHolder,
    openDraft,
    /** Fakturan som håller veckan: skapad, annars den öppna (kan saknas – då är veckan bara underlag). */
    holderOf: (c: Pick<Case, "id" | "contractId">, month: MonthKey, weekKey: WeekKey | null): InvoiceDraft | null => createdHolder(c, month, weekKey) ?? openDraft(c, month),
    /**
     * Veckans fakturastatus: den skapade fakturans status, annars den öppna fakturans (underlag eller godkänd). Utan vecka
     * (weekKey null) och utan rad i månaden gäller månadens huvudfaktura för ärendets grupp – som prototypens status per
     * ärende och månad.
     */
    statusOf: (c: Pick<Case, "id" | "contractId">, month: MonthKey, weekKey: WeekKey | null): InvoiceStatus => {
      const main = () => index(c.contractId, month).drafts.find((d) => !isCredited(d.status) && [CONTRACT_GROUP, c.id].includes(parseGroupingKey(d.groupingKey).base)) ?? null;
      const d = createdHolder(c, month, weekKey) ?? openDraft(c, month) ?? (weekKey == null ? main() : null);
      return d ? d.status : "draft";
    },
  };
}
export type InvoiceLookup = ReturnType<typeof invoiceLookup>;

/**
 * Fakturastatus för ärendet och månaden: fakturan som har ärendets rad (för en rad som delats på en tilläggsfaktura gäller
 * den skapade fakturan), annars månadens öppna faktura, annars "draft". Används där en status per ärende och månad behövs
 * (ärendets fakturaunderlag och jämförelsen med prototypen).
 */
export function invoiceStatus(db: InvoiceDb, month: MonthKey, c: Pick<Case, "id" | "contractId">): InvoiceStatus {
  return invoiceLookup(db).statusOf(c, month, null);
}

/** Problem med en beställarreferens (saknas, fel format eller spärrad), eller null. */
export function buyerRefProblem(c: Pick<Case, "buyerReference">, db: Pick<Db, "buyer_references">, cfg: Pick<OperationalConfig, "billing">): string | null {
  const ref = c.buyerReference;
  const err = buyerRefError(ref, cfg);
  if (err) return err;
  const known = db.buyer_references.find((b) => b.reference === ref);
  if (known && !known.active) return `Beställarreferensen ${ref} är spärrad. ${known.note || ""}`.trim();
  return null;
}

/**
 * Problem med fakturans beställarreferens, med en text skriven för ekonomen (CLAUDE.md punkt 11: referensen krävs och
 * kontrolleras innan en faktura får skapas). null = giltig.
 */
export function invoiceRefProblem(ref: string | null | undefined, db: Pick<Db, "buyer_references">, cfg: Pick<OperationalConfig, "billing">): string | null {
  if (!String(ref ?? "").trim()) return "Beställarreferens saknas. Fyll i kommunens referens för fakturan – utan den kan fakturan inte skapas.";
  return buyerRefProblem({ buyerReference: String(ref).trim() }, db, cfg);
}

// ---------------------------------------------------------------- Fakturarader (underlaget per ärende och månad)
export type BillingCheckKind =
  | "buyer_ref" | "po" | "po_mixed" | "price" | "zero_week" | "missing_reg" | "too_many" | "over_order" | "overlap" | "paused" | "partial" | "not_billable"
  // Bonusfakturan: beloppet är sänkt av taket per deltagare (src/core/bonus-billing.ts).
  | "bonus_cap"
  // Veckor före starten, fakturerade från planerat startdatum (billing.billFromPlannedStart, Karims beslut 2026-11-25).
  | "not_started";
export type BillingCheckSeverity = "blocking" | "needs_approval" | "approved" | "warning" | "info";
export type ZeroWeekApproval = { by: UserId; at: LocalDateTime; note: string };
export type BillingCheck = {
  kind: BillingCheckKind;
  severity: BillingCheckSeverity;
  label: string;
  text: string;
  weekKey?: WeekKey;
  approval?: ZeroWeekApproval | null;
};

/** En fakturarad: ett ärende och dess debiterbara veckor i månaden (pausade veckor räknas inte). */
export type BillingLine = {
  month: MonthKey;
  contractId: string;
  caseId: string;
  caseNumber: string;
  areaCode: string | null;
  weeks: BillableWeek[];
  quantity: number;
  /** Öre, exkl. moms – prislistans pris för området den första veckan. */
  unitPriceOre: number;
  amountOre: number;
  vatRate: number;
  articleNo: string;
  priceItemId: string;
  /** Priset går inte att fakturera: inget pris för området, ett exempelpris eller 0 kr (stoppar fakturan). null = priset är klart. */
  priceProblem: PriceProblem | null;
  /** Ärendets beställarreferens (Miljonbemannings anteckning från mottagandet) – bara ett förslag till fakturans referens. */
  caseBuyerReference: string | null;
  /** Ärendets inköpsordernummer (kommunens 99-nummer), tom sträng om det saknas. */
  casePurchaseOrderNumber: string;
  /** Beställda veckor (omfattningen) – för kontrollen "fler veckor än beställningen" och återstående veckor. */
  orderWeeks: number;
  accruedWeeks: number;
  remainingWeeks: number;
  /** Radens kontroller (veckor utan närvaro, saknad registrering, överlapp …). Referensen kontrolleras på fakturan. */
  checks: BillingCheck[];
  needsApproval: boolean;
  /** Radtext: "BOT-26-0072 · v. 1, 3–4 2027" (ärendenumret är faktureringsobjekt – inga namn). */
  lineText: string;
  /**
   * Bonusraden (src/core/bonus-billing.ts – månadens faktura sedan Karims beslut 2026-12-03, eller bonusfakturan): anspråket och
   * bonussteget. bonusCredit = krediteringen av ett fakturerat anspråk som kommunen avslog eller Miljonbemanning återtog (antal −1).
   * Saknas på veckoraderna.
   */
  bonusClaimId?: string;
  bonusStep?: number;
  bonusCredit?: boolean;
};

export type BillingDb = Pick<
  Db,
  | "cases" | "activities" | "attendance" | "price_items" | "buyer_references" | "invoice_drafts" | "invoice_lines" | "billing_runs" | "billing_week_approvals"
  | "case_area_changes"
>;

// ---------------------------------------------------------------- Priset på raden (stoppar fakturan)
/**
 * Varför radens pris inte går att fakturera: ingen prisrad för området den veckan (missing), ett exempelpris i prislistan
 * (example – price_items.example_only) eller priset 0 kr (zero). Fakturan stoppas tills priserna är rätt, som när
 * beställarreferensen saknas – ett fel pris fryses annars på fakturan när den skapas.
 */
/** earlier = bonusfakturan: ett tidigare godkänt bonussteg i ärendet saknar ett riktigt pris, så taket går inte att räkna. */
export type PriceProblem = "missing" | "example" | "zero" | "earlier";
export function priceProblemOf(item: Pick<PriceItem, "exampleOnly" | "priceOre"> | null): PriceProblem | null {
  if (!item) return "missing";
  if (item.exampleOnly) return "example";
  if (!(item.priceOre > 0)) return "zero";
  return null;
}
const PRICE_LINE: Record<PriceProblem, { label: string; text: string }> = {
  missing: { label: "Pris saknas", text: "Prislistan har inget pris för ärendets avtalsområde den här månaden." },
  example: { label: "Exempelpris", text: "Priset i prislistan är ett exempelpris, inte avtalets pris." },
  zero: { label: "Pris 0 kr", text: "Priset i prislistan är 0 kr." },
  earlier: { label: "Taket kan inte räknas", text: "Ett tidigare godkänt bonussteg i ärendet saknar ett riktigt pris i prislistan. Taket per deltagare räknas när det priset finns." },
};

/** Radens varning för ett pris som inte går att fakturera (samma text på månadens faktura och bonusfakturan). */
export const priceLineCheck = (p: PriceProblem): BillingCheck => ({ kind: "price", severity: "warning", ...PRICE_LINE[p] });

/** Områdena i klartext: "A", "A och C", "A, C och K". */
const areaList = (codes: readonly string[]): string => (codes.length <= 1 ? (codes[0] ?? "") : `${codes.slice(0, -1).join(", ")} och ${codes[codes.length - 1]}`);

/** Fakturans stoppande kontroll när minst en rad har ett pris som inte går att fakturera (null = alla priser är klara). */
export function priceStopCheck(lines: readonly Pick<BillingLine, "priceProblem" | "areaCode">[]): BillingCheck | null {
  const bad = lines.filter((l) => l.priceProblem);
  if (!bad.length) return null;
  const part = (p: PriceProblem, what: (rows: string, areas: string) => string): string | null => {
    const rows = bad.filter((l) => l.priceProblem === p);
    if (!rows.length) return null;
    const areas = [...new Set(rows.map((l) => l.areaCode ?? "").filter(Boolean))].sort();
    return what(plural(rows.length, "rad", "rader"), areas.length ? ` (avtalsområde ${areaList(areas)})` : "");
  };
  const parts = [
    part("example", (r, a) => `${r} har exempelpris${a}.`),
    part("missing", (r, a) => `${r} saknar pris${a}.`),
    part("zero", (r, a) => `${r} har priset 0 kr${a}.`),
    part("earlier", (r) => `${r} väntar på priset för ett tidigare bonussteg i ärendet (taket).`),
  ].filter(Boolean);
  return {
    kind: "price", severity: "blocking", label: "Priserna är inte klara",
    text: `${parts.join(" ")} Fakturan kan inte skapas eller markeras som fakturerad förrän priserna är rätt. Kontrollera Prislistan och be systemadministratören lägga in avtalets riktiga priser. Fakturan räknas om när priserna är ändrade.`,
  };
}

// ---------------------------------------------------------------- Före starten (billing.billFromPlannedStart, Karims beslut 2026-11-25)
/** Etiketten på raden, i körningens lista, i radens dialog, i CSV- och Excel-filen och på ekonomens startsida. */
export const NOT_STARTED_LABEL = "Ej startad – från planerat startdatum";
/** Kontrollen Ingen närvaro för en vecka före starten. */
export const NOT_STARTED_WEEK_TEXT =
  "Deltagaren hade inte startat. Veckan faktureras från planerat startdatum enligt orderbekräftelsen. Kontrollera med coachen och godkänn innan fakturering.";

/** Planerat startdatum och om deltagaren har startat – radens upplysning om veckorna före starten. */
export function notStartedText(c: Pick<Case, "plannedStart" | "firstMeetingAt" | "startDate" | "status">): string {
  const started = c.startDate ? `Deltagaren startade ${fmtDate(c.startDate)}.` : c.status === "closed" ? "Deltagaren startade aldrig." : "Deltagaren har inte startat.";
  return `Planerat startdatum ${fmtDate(plannedStartOf(c))}. ${started}`;
}

/**
 * Radens upplysning när den har veckor före starten. Följer bara med de veckorna när raden delas på två fakturor (restrictLine)
 * och när raden är fryst (frozenLine).
 */
export function notStartedCheck(c: Pick<Case, "plannedStart" | "firstMeetingAt" | "startDate" | "status">): BillingCheck {
  return { kind: "not_started", severity: "info", label: NOT_STARTED_LABEL, text: notStartedText(c) };
}
/** Kontrollerna för veckorna som står kvar: upplysningen om veckorna före starten bara om någon av dem står kvar. */
const keepNotStarted = (checks: readonly BillingCheck[], weeks: readonly Pick<BillableWeek, "notStarted">[]): BillingCheck[] =>
  weeks.some((w) => w.notStarted) ? [...checks] : checks.filter((x) => x.kind !== "not_started");

/** Veckotext med luckor för pausade veckor: "v. 1, 3–4 2027". */
export function weekText(weeks: readonly Pick<BillableWeek, "key" | "week" | "year" | "monday">[]): string {
  if (!weeks.length) return "";
  const runs: { first: (typeof weeks)[number]; last: (typeof weeks)[number] }[] = [];
  for (const w of weeks) {
    const prev = runs[runs.length - 1];
    if (prev && addDays(prev.last.monday, 7) === w.monday) prev.last = w;
    else runs.push({ first: w, last: w });
  }
  const last = weeks[weeks.length - 1];
  return `v. ${runs.map((x) => (x.first.key === x.last.key ? `${x.first.week}` : `${x.first.week}–${x.last.week}`)).join(", ")} ${last.year}`;
}

/**
 * Fakturaraderna för en månad: en rad per ärende med debiterbara veckor (samma räkning som prototypens billingForMonth –
 * veckor, pris och momssats per artikel, kontroller). Sorterade på ärendenummer.
 */
export function billingLines(db: Omit<BillingDb, "invoice_drafts" | "invoice_lines" | "billing_runs" | "buyer_references">, month: MonthKey, env: BillingEnv): BillingLine[] {
  const cfg = env.cfg.billing;
  const zeroApprovals = new Map<string, BillingWeekApproval>();
  for (const x of db.billing_week_approvals) if (x.month === month) zeroApprovals.set(`${x.caseId}:${x.weekKey}`, x);
  const weeksOf = new Map<string, BillableWeek[]>();
  const billable = (c: Case) => {
    let w = weeksOf.get(c.id);
    if (!w) weeksOf.set(c.id, (w = billableWeeks(c, db, env)));
    return w;
  };
  const byPerson = groupedBy(db.cases, "personId", (c) => c.personId);
  const changesOf = areaChangesByCase(db.case_area_changes);

  const lines: BillingLine[] = [];
  for (const c of db.cases) {
    // Utan startdatum: bara veckorna före starten när avtalet fakturerar från planerat startdatum (billableWeeks).
    const all = billable(c);
    const weeks = all.filter((w) => w.monthKey === month && !w.paused);
    const pausedInMonth = all.filter((w) => w.monthKey === month && w.paused);
    if (!weeks.length) continue;
    const first = weeks[0];
    // Yrkesområdet som gäller för månaden (ett byte gäller från bytets månad – bytesmånaden, Karims beslut 2026-12-02).
    const area = areaForMonth(c, changesOf.get(c.id) ?? [], month);
    const price = priceFor(db.price_items, area, first.monday, c.contractId);
    const orderWeeks = c.orderValueWeeks || c.plannedWeeks || 0;
    const accruedWeeks = all.filter((w) => !w.paused && w.monthKey <= month).length;

    const checks: BillingCheck[] = [];
    // Veckor före starten (Karims beslut 2026-11-25) får alltid kontrollen – också innevarande och delvisa veckor och när avtalet
    // inte flaggar veckor utan närvaro. Godkänns som andra veckor utan närvaro (billing.approveZeroWeek).
    for (const w of weeks.filter((x) => x.notStarted || (cfg.flagZeroAttendanceWeeks && x.zeroAttendance))) {
      const a = zeroApprovals.get(`${c.id}:${w.key}`);
      const approval = a ? { by: a.approvedBy, at: a.approvedAt, note: a.note } : null;
      checks.push({
        kind: "zero_week", severity: approval ? "approved" : "needs_approval", label: `Ingen närvaro ${fmtWeekKey(w.key)}`,
        text: w.notStarted
          ? NOT_STARTED_WEEK_TEXT
          : w.planned
            ? "Veckan är debiterbar men deltagaren har inte varit närvarande något tillfälle. Kontrollera och godkänn innan fakturering."
            : "Veckan är debiterbar men har inga tillfällen, till exempel efter ett startdatum som flyttats bakåt. Kontrollera med coachen och godkänn innan fakturering.",
        weekKey: w.key, approval,
      });
    }
    for (const w of weeks.filter((x) => x.missingRegistration)) {
      checks.push({ kind: "missing_reg", severity: "warning", label: `Närvaro saknas ${fmtWeekKey(w.key)}`, text: "Alla tillfällen är inte registrerade.", weekKey: w.key });
    }
    if (weeks.length > 5) checks.push({ kind: "too_many", severity: "warning", label: "Fler än 5 veckor i månaden", text: "Kontrollera veckornas månadstillhörighet." });
    if (accruedWeeks > orderWeeks) {
      checks.push({
        kind: "over_order", severity: "warning", label: "Fler veckor än beställningen",
        text: `Beställningen gäller ${plural(orderWeeks, "vecka", "veckor")} men ${plural(accruedWeeks, "vecka", "veckor")} är upparbetade inklusive denna faktura.`,
      });
    }
    for (const o of byPerson.get(c.personId) ?? []) {
      // Också ett ärende som inte har startat: dess veckor före starten kan faktureras (billFromPlannedStart).
      if (o.id === c.id) continue;
      const ow = new Set(billable(o).filter((w) => w.monthKey === month && !w.paused).map((w) => w.key));
      const overlap = weeks.filter((w) => ow.has(w.key));
      if (overlap.length) {
        checks.push({
          kind: "overlap", severity: "warning", label: `Överlappar ${o.caseNumber}`,
          text: `Samma deltagare har ett annat ärende samma vecka (${overlap.map((w) => fmtWeekKey(w.key)).join(", ")}). Samma vecka får bara faktureras en gång.`,
        });
      }
    }
    if (pausedInMonth.length) {
      checks.push({ kind: "paused", severity: "info", label: `Pausad ${pausedInMonth.map((w) => fmtWeekKey(w.key)).join(", ")}`, text: "Pausade veckor debiteras inte." });
    }
    if (weeks.some((w) => w.partial)) {
      checks.push({ kind: "partial", severity: "info", label: "Delvis vecka", text: "Start- eller slutveckan är bara delvis, men räknas som debiterbar vecka enligt Botkyrkas besked." });
    }
    if (weeks.some((w) => w.notStarted)) checks.push(notStartedCheck(c));

    const item = priceItem(db.price_items, area, first.monday, c.contractId);
    // Priset först: det stoppar hela fakturan (priceStopCheck) – raden visar varför.
    const priceProblem = priceProblemOf(item);
    if (priceProblem) checks.unshift({ kind: "price", severity: "warning", ...PRICE_LINE[priceProblem] });
    lines.push({
      month, contractId: c.contractId, caseId: c.id, caseNumber: c.caseNumber, areaCode: area, weeks, quantity: weeks.length, unitPriceOre: price,
      amountOre: weeks.length * price, vatRate: item ? item.vatRate : 25, articleNo: item?.fortnoxArticleNo ?? "", priceItemId: item?.id ?? "", priceProblem,
      caseBuyerReference: c.buyerReference, casePurchaseOrderNumber: c.purchaseOrderNumber || "", orderWeeks, accruedWeeks,
      remainingWeeks: Math.max(0, orderWeeks - accruedWeeks), checks, needsApproval: checks.some((x) => x.severity === "needs_approval"),
      lineText: `${c.caseNumber} · ${weekText(weeks)}`,
    });
  }
  return lines.sort(by<BillingLine>("caseNumber"));
}

// ---------------------------------------------------------------- Fakturor (en grupp rader)
/** En rad på en faktura. frozen = raden är sparad i invoice_lines (fakturan är skapad) och ändras inte längre. */
export type InvoiceLineView = BillingLine & { frozen: boolean; lineId: string | null; note: string };

export type MonthInvoice = {
  /** invoice_drafts.id – samma för en faktura som ännu inte är sparad. */
  id: string;
  contractId: string;
  month: MonthKey;
  groupingKey: string;
  /** 1 = huvudfakturan, 2… = tilläggsfaktura (veckor som tillkom efter att månadens faktura skapats). */
  number: number;
  /** Raden finns i invoice_drafts. */
  stored: boolean;
  /** periodic = månadens faktura (veckor), bonus = bonusfakturan (godkända bonusanspråk, src/core/bonus-billing.ts). */
  kind: InvoiceDraft["kind"];
  /**
   * Bonusfakturan: godkända anspråk i månaden som inte ger någon rad eftersom taket per deltagare redan är nått ("Taket är nått").
   * Tom för periodiska fakturor.
   */
  capped: { claimId: string; caseId: string; caseNumber: string; step: number; priceOre: number }[];
  /** Fakturans egen status (draft, approved, fortnox_created …). */
  storedStatus: InvoiceStatus;
  /** Som storedStatus, men "blocked" när en stoppande kontroll gäller en faktura som inte är skapad. */
  status: InvoiceDisplayStatus;
  /** Fakturan är skapad (Fortnox eller manuellt, också returnerad) – raderna är frysta. */
  created: boolean;
  lines: InvoiceLineView[];
  /** Deltagarveckor på fakturan (bara veckoraderna). */
  quantity: number;
  /** Bonussteg på fakturan: debiteringar minus krediteringar (Karims beslut 2026-12-03, bonusraderna). */
  bonusSteps: number;
  amountOre: number;
  /** Moms per momssats (Peppol BT-116–BT-119): underlag och moms i öre. */
  vat: { rate: number; baseOre: number; vatOre: number }[];
  vatOre: number;
  buyerReference: string | null;
  /** Kommunens inköpsordernummer (99…) eller tom sträng – aldrig ärendenummer eller andra egna nummer. */
  purchaseOrderNumber: string;
  /** Fakturans egna kontroller: beställarreferens och inköpsordernummer. Radernas kontroller finns på raderna. */
  checks: BillingCheck[];
  blocked: boolean;
  /** Minst en rad har en vecka utan närvaro som inte är godkänd. */
  needsApproval: boolean;
  approvedAt: LocalDateTime | null;
  approvedBy: UserId | null;
  fortnoxNo: string | null;
  manualInvoiceNo: string | null;
  fortnoxIdempotencyKey: string | null;
  fortnoxCreatedAt: LocalDateTime | null;
};

export type BillingMonth = {
  month: MonthKey;
  invoices: MonthInvoice[];
  /** Alla rader på månadens fakturor. */
  lines: InvoiceLineView[];
  totalOre: number;
  /** Antal veckorader (ärenden). */
  count: number;
  weeks: number;
  /** Antal bonusrader – debiteringar och krediteringar (Karims beslut 2026-12-03). */
  bonusLines: number;
  /** Fakturor som är stoppade respektive väntar på godkännande av en vecka utan närvaro. */
  blocked: number;
  needsApproval: number;
  invoicePer: OperationalConfig["billing"]["invoicePer"];
};

/** Veckor ur nycklar (för frysta rader vars ärende inte längre har veckan som debiterbar). */
const weekFromKey = (key: WeekKey): BillableWeek => {
  const mon = weekMonday(key);
  const w = isoWeek(mon);
  return {
    key, week: w.week, year: w.year, monday: mon, monthKey: weekMonthKey(mon), paused: false, partial: false, enrolledDays: 7, planned: 0, attended: 0, registered: 0,
    zeroAttendance: false, missingRegistration: false,
  };
};

/** Raden med bara vissa veckor (resten står på en annan, redan skapad faktura). */
function restrictLine(l: BillingLine, keep: ReadonlySet<WeekKey>): BillingLine {
  if (l.weeks.every((w) => keep.has(w.key))) return l;
  const weeks = l.weeks.filter((w) => keep.has(w.key));
  const checks = keepNotStarted(l.checks.filter((c) => !c.weekKey || keep.has(c.weekKey)), weeks);
  return {
    ...l, weeks, quantity: weeks.length, amountOre: weeks.length * l.unitPriceOre, checks, needsApproval: checks.some((x) => x.severity === "needs_approval"),
    lineText: `${l.caseNumber} · ${weekText(weeks)}`,
  };
}

/** Kontrollen på en fryst rad: veckor på fakturan som inte längre är debiterbara (uppehåll eller ändrade datum i efterhand). */
export function notBillableCheck(stale: readonly WeekKey[]): BillingCheck {
  const what = stale.map((k) => fmtWeekKey(k)).join(", ");
  return {
    kind: "not_billable", severity: "warning", label: `Inte längre debiterbar: ${what}`,
    text: `${stale.length === 1 ? "Veckan" : "Veckorna"} står på fakturan men är inte längre debiterbar (uppehåll eller ändrade datum efter att fakturan skapades). ${stale.length === 1 ? "Den" : "De"} behöver krediteras – en returnerad faktura görs om utan ${stale.length === 1 ? "veckan" : "veckorna"}.`,
  };
}

/** En sparad (fryst) rad som vy: de sparade siffrorna, veckorna och kontrollerna ur underlaget för samma veckor. */
function frozenLine(r: InvoiceLine, live: BillingLine | undefined, month: MonthKey, contractId: string, caseNumber: string, item: PriceItem | undefined): InvoiceLineView {
  const keys = new Set(r.isoWeeks);
  const liveWeeks = new Map((live?.weeks ?? []).map((w) => [w.key, w]));
  const weeks = r.isoWeeks.map((k) => liveWeeks.get(k) ?? weekFromKey(k));
  // Underlagets veckor är de debiterbara (pausade räknas inte): en fryst vecka som saknas där är inte längre debiterbar.
  const stale = r.isoWeeks.filter((k) => !liveWeeks.has(k));
  // Priset på en fryst rad är det som fakturerades – dagens priskontroll gäller inte raden.
  const checks = keepNotStarted((live?.checks ?? []).filter((c) => (!c.weekKey || keys.has(c.weekKey)) && !(stale.length && c.kind === "paused") && c.kind !== "price"), weeks);
  if (stale.length) checks.unshift(notBillableCheck(stale));
  return {
    // Avtalsområdet och artikeln ur den frysta radens prisrad när ärendet inte har veckorna i dagens underlag (raderna per artikel och
    // specifikationen, Karims beslut 2026-12-03 – också för en faktura som registrerats från Fortnox).
    month, contractId, caseId: r.caseId, caseNumber, areaCode: live?.areaCode ?? item?.areaCode ?? null, weeks, quantity: r.quantity, unitPriceOre: r.unitPriceOre,
    amountOre: Math.round(r.quantity * r.unitPriceOre), vatRate: r.vatRate, articleNo: live?.articleNo || item?.fortnoxArticleNo || item?.code || "", priceItemId: r.priceItemId, priceProblem: null,
    caseBuyerReference: live?.caseBuyerReference ?? null, casePurchaseOrderNumber: live?.casePurchaseOrderNumber ?? "", orderWeeks: live?.orderWeeks ?? 0,
    accruedWeeks: live?.accruedWeeks ?? 0, remainingWeeks: live?.remainingWeeks ?? 0, checks, needsApproval: false, lineText: r.description, frozen: true, lineId: r.id,
    note: r.note,
  };
}

const live = (l: BillingLine): InvoiceLineView => ({ ...l, frozen: false, lineId: null, note: "" });

/** Moms per momssats (avrundad per sats, som Peppol). */
export function vatBreakdown(lines: readonly Pick<BillingLine, "vatRate" | "amountOre">[]): { rate: number; baseOre: number; vatOre: number }[] {
  const rates = [...new Set(lines.map((l) => l.vatRate))].sort((a, b) => a - b);
  return rates.map((rate) => {
    const baseOre = sum(lines.filter((l) => l.vatRate === rate), (l) => l.amountOre);
    return { rate, baseOre, vatOre: Math.round((baseOre * rate) / 100) };
  });
}

/**
 * Fakturanummer i Fortnox för den SIMULERADE porten (minnesläget, ctx.fortnox.provider "simulated") och testdatat: sparat
 * nummer används om det finns; annars ett påhittat nummer för månaden och fakturan (samma nummer varje gång). Får aldrig
 * anropas utan port – hanterarna (ekonomi.billingSendFortnox, ekonomi.reissue) stoppar först med fortnox_off, och vyerna
 * (monthInvoices) visar bara det lagrade numret (fortnoxDocumentNumber), så inget påhittat nummer når skarp drift.
 */
export function fortnoxNumber(stored: string | null | undefined, month: MonthKey, groupingKey: string): string {
  if (stored) return stored;
  const { base, n } = parseGroupingKey(groupingKey);
  let h = 0;
  for (const ch of base) h = (h * 31 + ch.charCodeAt(0)) % 997;
  const months = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  return String(10000 + ((months * 101 + h * 13 + n * 7) % 89999));
}

/** Inköpsordernumret på fakturan: det som ekonomen satt, annars det gemensamma för radernas ärenden. */
function invoicePo(draft: InvoiceDraft | null, lines: readonly BillingLine[]): { po: string; mixed: boolean } {
  if (draft?.purchaseOrderNumber != null) return { po: draft.purchaseOrderNumber, mixed: false };
  const pos = new Set(lines.map((l) => l.casePurchaseOrderNumber));
  if (pos.size === 1) return { po: [...pos][0], mixed: false };
  return { po: "", mixed: true };
}

/**
 * Månadens fakturor: en per avtal och månad (eller per ärende med invoicePer "case_and_month"), med en rad per ärende.
 * Skapade fakturor visar sina frysta rader; veckor som inte står på någon skapad faktura samlas på den öppna fakturan
 * (huvudfakturan, eller en tilläggsfaktura om huvudfakturan redan är skapad). Med bonus.separateInvoice false (Karims beslut
 * 2026-12-03) står också bonusstegen på fakturan – en rad per anspråk (./bonus-billing.ts), frysta och öppna som veckorna. Utan
 * bonus_claims i db räknas inga bonusrader (bara veckorna).
 */
export function monthInvoices(db: BillingDb & Partial<Pick<Db, "bonus_claims">>, month: MonthKey, env: BillingEnv): BillingMonth {
  const cfg = env.cfg.billing;
  const lookup = invoiceLookup(db);
  const all = billingLines(db, month, env);
  const lineOf = new Map(all.map((l) => [l.caseId, l]));
  const caseNumberOf = new Map(db.cases.map((c) => [c.id, c.caseNumber]));
  // Bonusstegen på månadens faktura (Karims beslut 2026-12-03): de öppna raderna per avtal.
  const bonusDb = db.bonus_claims && bonusOnMonthInvoice(env.cfg) ? { ...db, bonus_claims: db.bonus_claims } : null;
  const bonusContracts = bonusDb ? [...new Set(bonusDb.bonus_claims.map((k) => k.contractId))] : [];
  const bonusOpen = new Map(bonusContracts.map((id) => [id, bonusOpenLines(bonusDb!, id, month, env)]));
  const contracts = [...new Set([
    ...all.map((l) => l.contractId), ...db.invoice_drafts.filter((d) => periodic(d) && d.month === month).map((d) => d.contractId),
    ...[...bonusOpen].filter(([, x]) => x.lines.length || x.capped.length).map(([id]) => id),
  ])].sort();
  const linesOf = groupedBy(db.invoice_lines, "invoiceDraftId", (l) => l.invoiceDraftId);
  const priceOf = new Map(db.price_items.map((p) => [p.id, p]));

  const invoices: MonthInvoice[] = [];
  for (const contractId of contracts) {
    const m = lookup.index(contractId, month);
    const created = m.drafts.filter((d) => isCreated(d.status));
    const covered = new Map<string, Set<WeekKey> | "all">();
    const cover = (caseId: string, weeks: readonly WeekKey[] | "all") => {
      const cur = covered.get(caseId);
      if (cur === "all") return;
      if (weeks === "all") covered.set(caseId, "all");
      else covered.set(caseId, new Set([...(cur ?? []), ...weeks]));
    };
    const createdLines = new Map<string, InvoiceLineView[]>();
    // Rader som står på en skapad faktura (frysta) och äldre rader utan veckor.
    for (const d of created) {
      const out: InvoiceLineView[] = [];
      for (const r of linesOf.get(d.id) ?? []) {
        // En fryst bonusrad (Karims beslut 2026-12-03) täcker inga veckor.
        if (r.bonusClaimId) {
          out.push(frozenBonusLine(r, { cases: db.cases, bonus_claims: db.bonus_claims ?? [], price_items: db.price_items }, month, contractId));
          continue;
        }
        const l = lineOf.get(r.caseId);
        if (r.isoWeeks.length) {
          out.push(frozenLine(r, l, month, contractId, caseNumberOf.get(r.caseId) ?? r.description.split(" · ")[0], priceOf.get(r.priceItemId)));
          cover(r.caseId, r.isoWeeks);
        } else {
          if (l) out.push(live(l));
          cover(r.caseId, "all");
        }
      }
      createdLines.set(d.id, out);
    }
    // En skapad faktura utan rader (äldre data) täcker allt som inte står på en annan faktura.
    if (m.legacy) {
      const rest = all.filter((l) => l.contractId === contractId && !covered.has(l.caseId));
      createdLines.get(m.legacy.id)?.push(...rest.map(live));
      for (const l of rest) cover(l.caseId, "all");
    }
    // Det som återstår hör till den öppna fakturan i ärendets grupp.
    const open = new Map<string, InvoiceLineView[]>();
    for (const l of all.filter((x) => x.contractId === contractId)) {
      const cov = covered.get(l.caseId);
      if (cov === "all") continue;
      const keep = new Set(l.weeks.map((w) => w.key).filter((k) => !cov?.has(k)));
      if (!keep.size) continue;
      const base = baseGroupOf(env.cfg, l.caseId);
      const list = open.get(base) ?? [];
      list.push(live(restrictLine(l, keep)));
      open.set(base, list);
    }
    // Bonusstegen som väntar på en faktura (debiteringar och krediteringar) – i ärendets grupp, som veckorna. Anspråk som taket
    // sänkt till 0 kr står utan rad på fakturan i sin grupp ("Taket är nått") – de öppnar aldrig en egen faktura (en faktura utan
    // rader kan varken godkännas eller skapas, och körningen kan då inte stängas).
    const bonus = bonusOpen.get(contractId);
    const cappedOf = new Map<string, MonthInvoice["capped"]>();
    for (const l of bonus?.lines ?? []) {
      const base = baseGroupOf(env.cfg, l.caseId);
      open.set(base, [...(open.get(base) ?? []), l]);
    }
    for (const x of bonus?.capped ?? []) {
      const base = baseGroupOf(env.cfg, x.caseId);
      cappedOf.set(base, [...(cappedOf.get(base) ?? []), x]);
    }
    const first = invoices.length;

    const build = (draft: InvoiceDraft | null, groupingKey: string, lines: InvoiceLineView[]): MonthInvoice =>
      buildMonthInvoice(db, env, { contractId, month, kind: "periodic" }, draft, groupingKey, lines);

    for (const d of created) invoices.push(build(d, d.groupingKey, createdLines.get(d.id) ?? []));
    for (const [base, lines] of open) {
      const drafts = m.drafts.filter((d) => parseGroupingKey(d.groupingKey).base === base);
      const waiting = drafts.find((d) => isOpen(d.status)) ?? null;
      const n = waiting ? parseGroupingKey(waiting.groupingKey).n : Math.max(0, ...drafts.map((d) => parseGroupingKey(d.groupingKey).n)) + 1;
      invoices.push({ ...build(waiting, waiting?.groupingKey ?? groupingKeyOf(base, n), lines), capped: cappedOf.get(base) ?? [] });
    }
    // Utan öppen faktura i gruppen står stegen som taket sänkt till 0 kr på gruppens senaste skapade faktura (bara att se).
    for (const [base, list] of cappedOf) {
      if (open.has(base)) continue;
      const last = invoices.slice(first).filter((x) => parseGroupingKey(x.groupingKey).base === base).sort((a, b) => compareGroup(a.groupingKey, b.groupingKey)).pop();
      if (last) last.capped = [...last.capped, ...list];
    }
  }
  invoices.sort((a, b) => (a.contractId < b.contractId ? -1 : a.contractId > b.contractId ? 1 : 0) || compareGroup(a.groupingKey, b.groupingKey));
  const lines = invoices.flatMap((x) => x.lines);
  const weekLines = lines.filter((l) => !l.bonusClaimId);
  return {
    month, invoices, lines, totalOre: sum(invoices, (x) => x.amountOre), count: weekLines.length, weeks: sum(weekLines, (l) => l.quantity), bonusLines: lines.length - weekLines.length,
    blocked: invoices.filter((x) => x.blocked).length, needsApproval: invoices.filter((x) => x.needsApproval).length, invoicePer: cfg.invoicePer,
  };
}

/**
 * En faktura av raderna (den periodiska och bonusfakturan, src/core/bonus-billing.ts): fakturans egna kontroller – beställar-
 * referensen, inköpsordernumret och priserna (stoppar fakturan) – summorna och momsen per sats. Raderna sorteras på
 * ärendenummer (och på bonussteget för bonusfakturan).
 */
export function buildMonthInvoice(
  db: Pick<Db, "buyer_references">, env: Pick<DomainEnv, "cfg">, at: { contractId: string; month: MonthKey; kind: InvoiceDraft["kind"] }, draft: InvoiceDraft | null, groupingKey: string,
  lines: readonly InvoiceLineView[],
): MonthInvoice {
  const cfg = env.cfg.billing;
  const { contractId, month } = at;
  const storedStatus: InvoiceStatus = draft?.status ?? "draft";
  const isCreatedInv = isCreated(storedStatus);
  // Veckoraden först i ärendet, sedan bonusstegen i ordning (debiteringen före krediteringen).
  const sorted = lines.slice().sort((a, b) =>
    a.caseNumber < b.caseNumber ? -1 : a.caseNumber > b.caseNumber ? 1 : (a.bonusStep ?? 0) - (b.bonusStep ?? 0) || Number(!!a.bonusCredit) - Number(!!b.bonusCredit));
  const checks: BillingCheck[] = [];
  // En faktura per ärende (invoicePer "case_and_month"): ärendets referens – den som Miljonbemanning fyllde i när
  // beställningen togs emot (beslut 3) – gäller tills ekonomen anger en annan. Kontrolleras som alla referenser nedan.
  const caseRefs = new Set(sorted.map((l) => (l.caseBuyerReference ?? "").trim()));
  const caseRef = cfg.invoicePer === "case_and_month" && caseRefs.size === 1 ? [...caseRefs][0] || null : null;
  const buyerReference = draft?.buyerReference ?? caseRef;
  const { po, mixed } = invoicePo(draft, sorted);
  // Referensen och inköpsordernumret kontrolleras innan fakturan skapas – och på en returnerad faktura innan den görs om.
  if (!isCreatedInv || storedStatus === "returned") {
    const refProblem = invoiceRefProblem(buyerReference, db, env.cfg);
    if (cfg.buyerReference.required && refProblem) checks.push({ kind: "buyer_ref", severity: "blocking", label: "Beställarreferens saknas eller är fel", text: refProblem });
    if (po && !poNumberValid(po, env.cfg)) checks.push({ kind: "po", severity: "blocking", label: "Inköpsordernumret har fel format", text: poNumberError(po, env.cfg) ?? "" });
    if (mixed && !isCreatedInv) {
      checks.push({
        kind: "po_mixed", severity: "blocking", label: "Olika inköpsordernummer",
        text: "Ärendena på fakturan har olika inköpsordernummer, men en faktura kan bara ha ett. Ange fakturans inköpsordernummer, eller lämna fältet tomt.",
      });
    }
    // Exempelpris, pris 0 kr eller inget pris på någon rad: fakturan stoppas (priset fryses annars när den skapas).
    const priceStop = isCreatedInv ? null : priceStopCheck(sorted.filter((l) => !l.frozen));
    if (priceStop) checks.push(priceStop);
  }
  // En faktura som registrerats från Fortnox med en text som Er referens (samordnarens standard H3, Karims beslut 2026-12-03 – t.ex.
  // kommunens kontaktperson): ekonomen ser att beställarreferensen saknas. Stoppar inget – fakturan är redan skickad.
  if (isCreatedInv && draft?.registeredExternally && invoiceRefProblem(buyerReference, db, env.cfg)) {
    checks.push({ kind: "buyer_ref", severity: "info", label: "Beställarreferens saknas", text: "Fakturan registrerades från Fortnox med Er referens utan beställarreferens." });
  }
  const blocked = checks.some((x) => x.severity === "blocking");
  const needsApproval = !isCreatedInv && sorted.some((l) => l.needsApproval);
  const amountOre = sum(sorted, (l) => l.amountOre);
  // Deltagarveckor och bonussteg räknas för sig (Karims beslut 2026-12-03: bonusstegen står på samma faktura som veckorna).
  const weekLines = sorted.filter((l) => !l.bonusClaimId);
  const bonusSteps = sum(sorted.filter((l) => l.bonusClaimId), (l) => l.quantity);
  const vat = vatBreakdown(sorted);
  const id = draft?.id ?? invoiceIdOf(contractId, month, groupingKey);
  return {
    id, contractId, month, groupingKey, number: parseGroupingKey(groupingKey).n, stored: !!draft, storedStatus, kind: at.kind,
    status: blocked && !isCreatedInv ? "blocked" : storedStatus, created: isCreatedInv, lines: sorted, quantity: sum(weekLines, (l) => l.quantity), bonusSteps, amountOre, vat,
    vatOre: sum(vat, (v) => v.vatOre), buyerReference, purchaseOrderNumber: po, checks, blocked, needsApproval, approvedAt: draft?.approvedAt ?? null,
    // Bara det lagrade numret (satt av porten när fakturan skapades) – aldrig ett framräknat i vyn.
    approvedBy: draft?.approvedBy ?? null, fortnoxNo: FORTNOX_STATUSES.includes(storedStatus) ? (draft?.fortnoxDocumentNumber ?? null) : null,
    manualInvoiceNo: draft?.manualInvoiceNo ?? null, fortnoxIdempotencyKey: draft?.fortnoxIdempotencyKey ?? null, fortnoxCreatedAt: draft?.fortnoxCreatedAt ?? null,
    capped: [],
  };
}

export function compareGroup(a: string, b: string): number {
  const x = parseGroupingKey(a);
  const y = parseGroupingKey(b);
  return x.base < y.base ? -1 : x.base > y.base ? 1 : x.n - y.n;
}

/**
 * Raderna när en returnerad faktura görs om (eko.reissue): varje fryst rad med bara de veckor som fortfarande är
 * debiterbara, räknad på nytt från dagens underlag (pris, momssats, radtext och kontroller). Rader utan kvarvarande veckor
 * tas bort. Veckor som tillkommit efter att fakturan skapades läggs inte till – de står på månadens öppna faktura. Bonusraderna
 * (Karims beslut 2026-12-03) följer med oförändrade: ett anspråk som har avslagits eller återtagits efteråt krediteras på nästa
 * faktura (./bonus-billing.ts), aldrig genom att raden tas bort här.
 */
export function reissueLines(inv: Pick<MonthInvoice, "lines">, current: readonly BillingLine[]): InvoiceLineView[] {
  const byCase = new Map(current.map((l) => [l.caseId, l]));
  const out: InvoiceLineView[] = inv.lines.filter((l) => l.bonusClaimId).map((l) => ({ ...l, frozen: false, lineId: null }));
  for (const l of inv.lines.filter((x) => !x.bonusClaimId)) {
    const cur = byCase.get(l.caseId);
    if (!cur) continue;
    const was = new Set(l.weeks.map((w) => w.key));
    const keep = new Set(cur.weeks.map((w) => w.key).filter((k) => was.has(k)));
    if (!keep.size) continue;
    out.push(live(restrictLine(cur, keep)));
  }
  return out.sort((a, b) => (a.caseNumber < b.caseNumber ? -1 : a.caseNumber > b.caseNumber ? 1 : (a.bonusStep ?? 0) - (b.bonusStep ?? 0)));
}

/**
 * Omgången när en returnerad faktura görs om, ur fakturans idempotensnyckel mot Fortnox: 1 för den ursprungliga nyckeln,
 * 2 efter ":ny", n + 1 efter ":ny<n>". Den nya fakturan får nyckeln "<nyckel>:ny" (omgång 1) eller "<nyckel>:ny<n>".
 */
export function reissueRound(key: string | null): number {
  const m = /:ny(\d*)$/.exec(key ?? "");
  return m ? (m[1] ? Number(m[1]) : 1) + 1 : 1;
}

/** Fakturan med id (också en faktura som ännu inte är sparad), eller null. */
export const findInvoice = (bm: BillingMonth, id: string): MonthInvoice | null => bm.invoices.find((x) => x.id === id) ?? null;
/** Fakturan som har ärendets rad (den öppna före en skapad om raden är delad), eller null. */
export const invoiceOfCase = (bm: BillingMonth, caseId: string): MonthInvoice | null => {
  // Veckoraden avgör (ärendets bonusrader kan stå på en annan faktura samma månad).
  const has = (x: MonthInvoice) => x.lines.some((l) => l.caseId === caseId && !l.bonusClaimId);
  return bm.invoices.find((x) => !x.created && has(x)) ?? bm.invoices.find(has) ?? bm.invoices.find((x) => x.lines.some((l) => l.caseId === caseId)) ?? null;
};

// ---------------------------------------------------------------- Månadsskiftet och fakturakörningen
/**
 * Månaden är slut: sista dagen har passerat (appens klocka är Stockholms lokala tid). Månadens faktura godkänns och
 * faktureras först då – annars hamnar resten av månadens veckor på en tilläggsfaktura.
 */
export const monthEnded = (month: MonthKey, now: LocalDateTime): boolean => monthKey(now) > month;

/** När månaden tar slut: första dagen i nästa månad kl. 00.00. */
export const monthEndAt = (month: MonthKey): LocalDateTime => `${addMonths(month, 1)}-01T00:00`;

/**
 * Månaderna som ska ha en fakturakörning men saknar en (ensureBillingRuns): varje månad från avtalets start som är slut
 * (monthEnded), har något att fakturera (debiterbara veckor eller en sparad faktura) och slutade efter golvet. En månad
 * utan något att fakturera får ingen körning – den kunde aldrig stängas. Golvet (testklockans start i testmiljön och
 * prototypen) gör att inget skapas på nyinläst testdata; null i produktionen.
 */
export function missingBillingRuns(
  contract: Pick<Contract, "id" | "startsOn">,
  db: Pick<Db, "cases" | "invoice_drafts"> & { billing_runs: readonly Pick<BillingRun, "contractId" | "month">[] },
  now: LocalDateTime,
  floor: LocalDateTime | null,
  /** Avtalets konfiguration: veckorna före starten räknas med billing.billFromPlannedStart (Karims beslut 2026-11-25). */
  cfg: OperationalConfig,
  /**
   * Månaderna med bonusrader på månadens faktura (Karims beslut 2026-12-03, bonusBillingMonths i ./bonus-billing.ts) – också en månad
   * med bara en debitering eller kreditering får en körning.
   */
  bonusMonths: readonly MonthKey[] = [],
): MonthKey[] {
  const has = new Set(db.billing_runs.filter((r) => r.contractId === contract.id).map((r) => r.month));
  const months = new Set<MonthKey>();
  // Bara månadens tillhörighet behövs (torsdagsregeln) – inte närvaron.
  const none = { activities: [], attendance: [] };
  for (const c of db.cases) {
    if (c.contractId !== contract.id) continue;
    for (const w of billableWeeks(c, none, { now, cfg })) if (!w.paused) months.add(w.monthKey);
  }
  for (const d of db.invoice_drafts) if (d.contractId === contract.id && periodic(d)) months.add(d.month);
  for (const mk of bonusMonths) months.add(mk);
  const first = monthKey(contract.startsOn);
  return [...months].filter((m) => m >= first && monthEnded(m, now) && !has.has(m) && (!floor || monthEndAt(m) > floor)).sort();
}

/** Fakturakörningens id för avtalet och månaden – samma id varje gång, så att två samtidiga körningar aldrig skapar två. */
export const billingRunIdOf = (contractId: string, month: MonthKey): string => `br-${contractId}-${month}`;

// ---------------------------------------------------------------- Ofakturerade veckor
export type UnbilledWeek = { case: Case; week: BillableWeek; age: number; status: InvoiceStatus; amountOre: number };

/**
 * Debiterbara veckor i tidigare månader som inte fakturerats och är äldre än avtalets varningsgräns
 * (Botkyrka: 45 dagar – preskription två månader efter utfört arbete). Åldern räknas från veckans söndag.
 */
export function unbilledOld(db: BillingDb, env: BillingEnv): UnbilledWeek[] {
  const limit = env.cfg.billing.unbilledWarningDays;
  const today = dayOf(env.now);
  const current = monthKey(today);
  const lookup = invoiceLookup(db);
  const changesOf = areaChangesByCase(db.case_area_changes);
  const out: UnbilledWeek[] = [];
  for (const c of db.cases) {
    for (const w of billableWeeks(c, db, env)) {
      if (w.paused || w.monthKey >= current) continue;
      const st = lookup.statusOf(c, w.monthKey, w.key);
      if (BILLED_STATUSES.includes(st)) continue;
      const age = diffDays(addDays(w.monday, 6), today);
      const area = areaForMonth(c, changesOf.get(c.id) ?? [], w.monthKey);
      if (age > limit) out.push({ case: c, week: w, age, status: st, amountOre: priceFor(db.price_items, area, w.monday, c.contractId) });
    }
  }
  return out;
}
