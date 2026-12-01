// Deltagaren kom inte till första mötet (Karims beslut 2026-11-09, migration 0040). Ren domänlogik utan I/O: vem som
// registrerar, när det går och vad som stoppar en registrering.
//
// Besluten:
//   * Det gäller bara första mötet: ett bekräftat ärende där insatsen inte har startat (status confirmed, inget startdatum) och
//     vars bokade första möte har varit (Stockholms tid – firstMeetingAt <= klockan).
//   * Det är internt: kommunen får inget besked och ser det aldrig. Inget mejl, inget meddelande i portalen, ingen notis.
//   * Det är ingen närvaro: inga tillfällen och ingen närvaro skapas, och inget som räknar närvaro, rapporter, resultat,
//     fakturor, bonus eller spärren för Ändra startdatum läser registreringen. Beställningen faktureras ändå från planerat
//     startdatum i orderbekräftelsen (Karims beslut 2026-11-25, billing.billFromPlannedStart i src/core/billing.ts).
//   * Uteblev utan att meddela eller giltig frånvaro – orsaken krävs vid giltig frånvaro (kort och saklig, inga personnummer).
//     Giltig frånvaro går när som helst efter bokningen, för varje bokat möte; uteblev först när mötets tid har varit (Karims
//     beslut 2026-11-27, 0047).
//   * Boka nytt första möte efter en registrering (Karims beslut 2026-11-27): bara mötet flyttas – planerat startdatum, planerat
//     slut och omfattningen står kvar som i orderbekräftelsen, och kommunen får ingenting (rebookAfterNoShow).
//   * Ett möte registreras en gång. Efter registreringen bokar man ett nytt första möte (arenden.caseBookFirstMeeting) eller
//     avslutar insatsen (deltagaren kom aldrig). Insatsen startas inte på ett möte som deltagaren inte kom till: startdatumet
//     sätts inte så länge ärendets nuvarande första möte är registrerat (samma regel som triggern cases_start_date_no_show_guard
//     i 0040). Efter ett nytt första möte gäller den vanliga regeln – tidigast det nya mötets dag, också samma dag.
//   * Nyckeltalet Första möte inom en vecka räknas på det första bokade mötet (firstBookedMeetingAt – Karims beslut 2026-11-09).
// Samma regler i databasen (triggrarna first_meeting_no_shows_check och cases_start_date_no_show_guard, 0040) och i policy.ts
// (first_meeting_no_shows, cases).
import type { Role } from "@/api/roles";
import type { Case, FirstMeetingNoShow, FirstMeetingNoShowKind } from "@/data/schema";
import { billableWeeks, type BillingEnv } from "./billing";
import { startChangeLock, type StartChangeBilling } from "./start-date";
import { addDays, addWorkingDays, dayOf, fmtDate, fmtDateTime, holidayName, isWorkingDay, monthName, type LocalDate, type LocalDateTime, type MonthKey } from "./time";
import { looksLikePnr } from "./validation";

/** Registrerar att deltagaren inte kom: de som kan starta insatsen (samma som Starta insatsen och Ändra startdatum). */
export const NO_SHOW_REGISTRARS: readonly Role[] = ["coach", "samordnare", "avtalsansvarig"];
/** Orsakens längd i tecken (samma som kontrollen i tabellen, 0040). */
export const NO_SHOW_REASON_MAX = 300;

/** Slagen som ord (dialogens val, kortet och tidslinjen). */
export const NO_SHOW_KIND_LABEL: Record<FirstMeetingNoShowKind, string> = {
  uteblev: "Uteblev utan att meddela",
  giltig: "Giltig frånvaro",
};
type CaseForNoShow = Pick<Case, "id" | "status" | "startDate" | "firstMeetingAt">;

/** Ärendet kan få en registrering: bekräftat och inte startat (inget startdatum). */
export const noShowOpen = (c: Pick<Case, "status" | "startDate">): boolean => c.status === "confirmed" && c.startDate == null;

/** Första mötet har varit: det är bokat och tiden har kommit (Stockholms tid – samma format som klockan). */
export const firstMeetingPassed = (c: Pick<Case, "firstMeetingAt">, now: LocalDateTime): boolean => !!c.firstMeetingAt && c.firstMeetingAt <= now;

/** Registreringen för ärendets nuvarande första möte, eller null (ett ombokat möte har ingen än). */
export function currentNoShow<T extends Pick<FirstMeetingNoShow, "caseId" | "meetingAt">>(c: Pick<Case, "id" | "firstMeetingAt">, rows: readonly T[]): T | null {
  if (!c.firstMeetingAt) return null;
  return rows.find((x) => x.caseId === c.id && x.meetingAt === c.firstMeetingAt) ?? null;
}

/**
 * Knappen "Deltagaren kom inte" (eller "Deltagaren kan inte komma" före mötet): ärendet är öppet för det, första mötet är bokat och
 * det är inte redan registrerat. Giltig frånvaro går när som helst efter bokningen (Karims beslut 2026-11-27) – vilka slag som
 * går just nu ger noShowKinds.
 */
export function canRegisterNoShow(c: CaseForNoShow, now: LocalDateTime, rows: readonly Pick<FirstMeetingNoShow, "caseId" | "meetingAt">[]): boolean {
  void now;
  return noShowOpen(c) && !!c.firstMeetingAt && !currentNoShow(c, rows);
}

/** Slagen som går att registrera nu: före mötets tid bara giltig frånvaro, efter mötets tid båda (Karims beslut 2026-11-27). */
export const noShowKinds = (c: Pick<Case, "firstMeetingAt">, now: LocalDateTime): FirstMeetingNoShowKind[] => (firstMeetingPassed(c, now) ? ["uteblev", "giltig"] : ["giltig"]);

/** Någon registrering finns i ärendet, för vilket första möte som helst (Boka nytt första möte efter en registrering). */
export const hasNoShow = (c: Pick<Case, "id">, rows: readonly Pick<FirstMeetingNoShow, "caseId">[]): boolean => rows.some((x) => x.caseId === c.id);

/**
 * Boka nytt första möte går efter en registrering (Karims beslut 2026-11-27): ärendet är bekräftat, har inget startdatum och har
 * en registrering för något av sina första möten. Då flyttas bara mötet – inget till kommunen.
 */
export const rebookAfterNoShow = (c: Pick<Case, "id" | "status" | "startDate">, rows: readonly Pick<FirstMeetingNoShow, "caseId">[]): boolean => noShowOpen(c) && hasNoShow(c, rows);

/** Registreringen gjordes före mötets tid: deltagaren hörde av sig i förväg (giltig frånvaro, Karims beslut 2026-11-27). */
export const registeredBeforeMeeting = (x: Pick<FirstMeetingNoShow, "meetingAt"> & { registeredAt?: LocalDateTime | null }): boolean => !!x.registeredAt && x.registeredAt < x.meetingAt;

type NoShowDate = Pick<FirstMeetingNoShow, "caseId" | "meetingAt">;

/**
 * Starta insatsen och Ändra startdatum nekas så länge ärendets nuvarande första möte är registrerat (currentNoShow – samma regel
 * som triggern cases_start_date_no_show_guard i 0040). Efter ett nytt första möte gäller den vanliga regeln: tidigast mötets dag.
 */
export const noShowStartText = (x: Pick<FirstMeetingNoShow, "meetingAt"> & { registeredAt?: LocalDateTime | null }): string =>
  registeredBeforeMeeting(x)
    ? `Deltagaren kan inte komma till första mötet ${fmtDateTime(x.meetingAt)}. Boka ett nytt första möte innan insatsen startar.`
    : `Deltagaren kom inte till första mötet ${fmtDateTime(x.meetingAt)}. Boka ett nytt första möte innan insatsen startar – eller avsluta insatsen om deltagaren aldrig kom.`;

/**
 * Det första bokade mötet (Karims beslut 2026-11-09): det tidigaste mötet som deltagaren inte kom till, annars ärendets första möte.
 * Nyckeltalet Första möte inom en vecka räknas på det – en ombokning efter att deltagaren uteblev gör inte ärendet sent. Bara
 * datumen läses – aldrig slaget eller orsaken.
 */
export function firstBookedMeetingAt(c: Pick<Case, "id" | "firstMeetingAt">, rows: readonly NoShowDate[]): LocalDateTime | null {
  const own = rows.filter((x) => x.caseId === c.id).map((x) => x.meetingAt).sort();
  return own[0] ?? c.firstMeetingAt ?? null;
}

export type BookingProblem = { code: "past" | "before_order" | "same_time" | "registered" | "not_working_day"; text: string };

/** En tid som redan är registrerad som ett första möte som deltagaren inte kom eller inte kan komma till. */
export const REGISTERED_TIME_TEXT = "Den tiden är redan registrerad som frånvaro. Välj en annan tid.";

/**
 * Vad som stoppar en bokning eller ombokning av första mötet (arenden.caseBookFirstMeeting och arenden.caseAccept – alla roller),
 * eller null: tiden har redan passerat, dagen är före beställningen, samma tid som det bokade mötet (bara när ett möte är bokat –
 * accept skickar firstMeetingAt null), en tid som redan är registrerad i ärendet (registered – mötestiderna i ärendets rader i
 * first_meeting_no_shows: starten nekas på ett registrerat möte, triggern cases_start_date_no_show_guard i 0040, och samma möte
 * registreras bara en gång), eller inte en arbetsdag (helg eller helgdag – samma regel som dialogerna).
 */
export function firstMeetingBookingProblem(
  c: Pick<Case, "referredAt" | "firstMeetingAt">, at: LocalDateTime, now: LocalDateTime, registered: readonly LocalDateTime[] = [],
): BookingProblem | null {
  if (at <= now) return { code: "past", text: "Tiden har redan passerat. Välj en senare tid." };
  if (dayOf(at) < dayOf(c.referredAt)) return { code: "before_order", text: `Första mötet kan inte vara före beställningen ${fmtDate(c.referredAt)}.` };
  if (c.firstMeetingAt && at === c.firstMeetingAt) return { code: "same_time", text: `Första mötet är redan bokat ${fmtDateTime(at)}. Välj en annan tid.` };
  if (registered.includes(at)) return { code: "registered", text: REGISTERED_TIME_TEXT };
  if (!isWorkingDay(at)) return { code: "not_working_day", text: `${holidayName(at) || "Dagen"} är inte en arbetsdag. Välj en vardag.` };
  return null;
}

/** Veckorna före starten som faktureras (nyckel och månad, pausade veckor räknas inte) – faktureringens egen regel (billableWeeks). */
const notStartedWeekMonths = (c: Case, env: BillingEnv): Map<string, MonthKey> =>
  new Map(billableWeeks(c, NO_ACTIVITIES, env).filter((w) => w.notStarted && !w.paused).map((w) => [w.key, w.monthKey]));
const NO_ACTIVITIES = { activities: [], attendance: [] };

/**
 * Månaderna som en vanlig ombokning (utan registrering) ändrar i faktureringen: med billing.billFromPlannedStart (Karims beslut
 * 2026-11-25) faktureras en bekräftad beställning från planerat startdatum, och ombokningen flyttar planerat startdatum till det nya
 * mötets dag (kommunen får en ny version av orderbekräftelsen). Månaderna för veckorna före starten som slutar eller börjar faktureras
 * när planerat startdatum flyttas – räknat med faktureringens egen regel, så en kommande dag, en insats som redan startat i tid och
 * avtal utan nyckeln ger inga månader.
 */
export function rebookBillingMonths(c: Case, day: LocalDate, env: BillingEnv): MonthKey[] {
  const before = notStartedWeekMonths(c, env);
  const after = notStartedWeekMonths({ ...c, plannedStart: day }, env);
  const out = new Set<MonthKey>();
  for (const [k, m] of before) if (!after.has(k)) out.add(m);
  for (const [k, m] of after) if (!before.has(k)) out.add(m);
  return [...out].sort();
}

/**
 * Vad som stoppar en vanlig ombokning i faktureringen, eller null: en av månaderna (rebookBillingMonths) är fakturerad eller godkänd
 * (startChangeLock – samma spärr som Ändra startdatum och tidig start). Annars skulle en fakturerad vecka bli "Inte längre debiterbar"
 * och behöva krediteras. Ett öppet underlag räknas om med det nya planerade startdatumet.
 */
export function rebookBillingProblem(c: Pick<Case, "id" | "contractId">, day: LocalDate, months: readonly MonthKey[], billing: StartChangeBilling): { code: "invoiced"; text: string; month: MonthKey } | null {
  const lock = startChangeLock(c, months, billing);
  if (!lock) return null;
  const name = monthName(lock.month);
  const text = lock.kind === "invoiced"
    ? `${name.charAt(0).toUpperCase()}${name.slice(1)} är redan fakturerad. Ekonomen behöver kreditera fakturan innan första mötet kan flyttas till ${fmtDate(day)}.`
    : `Fakturan för ${name} är redan godkänd av ekonomen. Första mötet kan inte flyttas till ${fmtDate(day)} när månadens faktura är godkänd – kontakta ekonomen.`;
  return { code: "invoiced", text, month: lock.month };
}

/** Mötestiderna som är registrerade i ärendet (alla dess rader i first_meeting_no_shows) – för firstMeetingBookingProblem. */
export const registeredMeetings = (c: Pick<Case, "id">, rows: readonly Pick<FirstMeetingNoShow, "caseId" | "meetingAt">[]): LocalDateTime[] =>
  rows.filter((x) => x.caseId === c.id).map((x) => x.meetingAt).sort();

/** Förvalt klockslag för första mötet i acceptdialogen (samordnarens Acceptera och den intagsansvariges Ta emot). */
export const FIRST_MEETING_DEFAULT_TIME = "10:00";

/**
 * Förvalt datum för första mötet i acceptdialogen (Karims beslut 2026-11-11: "behöver vi själva fylla i datumen fast kommunens
 * handläggare har skrivit in det"). Kommunens önskade start när den dagen går att boka – efter i dag, inte före
 * beställningens dag, en arbetsdag och med det förvalda klockslaget kvar (samma regel som servern, firstMeetingBookingProblem).
 * Annars den första dagen från och med den senaste av önskad start och beställningens dag som går att boka. Utan önskad
 * start, eller när den önskade starten har passerat eller är i dag (granskningen 2026-11-11): två arbetsdagar fram, som förut.
 */
export function acceptDefaultDate(o: { desiredStart: string | null | undefined; referredAt: LocalDateTime; now: LocalDateTime; time?: string }): string {
  const today = dayOf(o.now);
  const time = o.time ?? FIRST_MEETING_DEFAULT_TIME;
  if (!o.desiredStart || o.desiredStart <= today) return addWorkingDays(today, 2);
  const order = dayOf(o.referredAt);
  const bookable = (d: string) => d >= order && isWorkingDay(d) && `${d}T${time}` > o.now;
  let d = [o.desiredStart, today, order].sort().at(-1)!;
  // Högst ett par veckor framåt (helger, helgdagar) – loopen är begränsad för säkerhets skull.
  for (let i = 0; i < 31 && !bookable(d); i++) d = addDays(d, 1);
  return d;
}

/**
 * "Kom inte till första mötet 29 jan kl. 14.00" – eller "Kan inte komma till första mötet 3 feb kl. 10.00" när giltig frånvaro
 * registrerades före mötets tid (Karims beslut 2026-11-27).
 */
export const noShowTitle = (meetingAt: LocalDateTime, registeredAt?: LocalDateTime | null): string =>
  `${registeredBeforeMeeting({ meetingAt, registeredAt }) ? "Kan inte komma" : "Kom inte"} till första mötet ${fmtDateTime(meetingAt)}`;
/** "Kom inte till första mötet 29 jan kl. 14.00 – uteblev utan att meddela." (kortets ruta) */
export const noShowSentence = (x: Pick<FirstMeetingNoShow, "meetingAt" | "kind"> & { registeredAt?: LocalDateTime | null }): string =>
  `${noShowTitle(x.meetingAt, x.registeredAt)} – ${NO_SHOW_KIND_LABEL[x.kind].toLowerCase()}.`;

export type NoShowProblem = { code: "wrong_status" | "no_meeting" | "conflict" | "not_passed" | "already" | "reason" | "pnr"; text: string };

/**
 * Vad som stoppar registreringen, eller null. Kontrolleras av hanteraren (arenden.caseFirstMeetingNoShow).
 *   wrong_status  ärendet är inte bekräftat, eller har ett startdatum (insatsen har startat)
 *   no_meeting    första mötet är inte bokat
 *   conflict      dialogen visade ett annat möte än ärendet har nu (bokat om under tiden)
 *   not_passed    uteblev före mötets tid (giltig frånvaro går när som helst efter bokningen, Karims beslut 2026-11-27)
 *   already       mötet är redan registrerat
 *   reason        giltig frånvaro utan orsak, eller orsaken är för lång
 *   pnr           orsaken ser ut att innehålla ett personnummer
 */
export function noShowProblem(o: {
  c: CaseForNoShow;
  now: LocalDateTime;
  /** Mötet som dialogen visade. */
  meetingAt: LocalDateTime;
  kind: FirstMeetingNoShowKind;
  reason: string | null | undefined;
  rows: readonly Pick<FirstMeetingNoShow, "caseId" | "meetingAt">[];
}): NoShowProblem | null {
  const { c, now } = o;
  if (c.status === "active" || c.status === "paused") return { code: "wrong_status", text: "Insatsen har redan startat. Registrera frånvaron under Närvaro." };
  if (c.status === "closed" || c.status === "declined") return { code: "wrong_status", text: "Ärendet är avslutat." };
  if (c.status !== "confirmed") return { code: "wrong_status", text: "Det går när avropet är accepterat och första mötet har varit." };
  if (c.startDate != null) return { code: "wrong_status", text: "Ärendet har redan ett startdatum. Det går bara före start." };
  if (!c.firstMeetingAt) return { code: "no_meeting", text: "Första mötet är inte bokat." };
  if (o.meetingAt !== c.firstMeetingAt) return { code: "conflict", text: "Första mötet har bokats om under tiden. Ladda om sidan – inget har sparats." };
  if (o.kind === "uteblev" && !firstMeetingPassed(c, now)) return { code: "not_passed", text: `Första mötet har inte varit än. Det är bokat ${fmtDateTime(c.firstMeetingAt)}.` };
  if (currentNoShow(c, o.rows)) return { code: "already", text: `Det är redan registrerat att deltagaren inte kom till mötet ${fmtDateTime(c.firstMeetingAt)}.` };
  const reason = (o.reason ?? "").trim();
  if (o.kind === "giltig" && !reason) return { code: "reason", text: "Skriv orsaken till den giltiga frånvaron." };
  if ([...reason].length > NO_SHOW_REASON_MAX) return { code: "reason", text: `Orsaken får vara högst ${NO_SHOW_REASON_MAX} tecken.` };
  if (looksLikePnr(reason)) return { code: "pnr", text: "Det ser ut som ett personnummer i orsaken. Ta bort det – ärendenumret räcker." };
  return null;
}
