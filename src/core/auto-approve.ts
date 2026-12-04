// Automatiskt godkännande av månadsbedömningen (Karims beslut 2026-12-03). Rena funktioner utan I/O – jobbet
// (src/features/coach/auto-approve.ts), kontrollen (src/features/_shared/auto-approve-holds.ts), sidorna och testerna använder samma.
//
// Karim fick frågan "ska månadsbedömningen godkännas automatiskt varje månad, utan att coachen går igenom den?" och svarade "Ja,
// godkänn automatiskt varje månad". På frågan när valde han "3:e arbetsdagen": AI-utkastet fylls i vid månadsskiftet, och den 3:e
// arbetsdagen godkänns bedömningen automatiskt. Fram till dess kan coachen ändra den. Det är en regel i appen, inte ett AI-beslut.
//
// Dagen: den workingDay:e arbetsdagen (progression.autoApprove i avtalet, Botkyrka 3) i månaden efter den bedömda månaden –
// Stockholmstid, svenska helgdagar (de uträknade och tabellen holidays). Från kl. 00.00 den dagen – och bara en version som stått orörd
// i AUTO_APPROVE_STABLE_MINUTES sedan en körning såg den klara kontrollen (granskningen 2026-12-03, se nedan).
// Godkänd automatiskt: status approved och decided_by = AUTO_APPROVER ("system", samma id som systemets andra steg). Ingen ny kolumn.
// Kommunen ser aldrig hur bedömningen godkändes – månadsrapporten visar huvudcoachen (approverName i src/features/rapporter/model.ts).
import { addMinutes, addMonths, dayOf, fmtDateFull, monthName, nthWorkingDay, type LocalDate, type LocalDateTime, type MonthKey } from "./time";

/** decided_by för en automatiskt godkänd månadsbedömning – systemets id (SYSTEM_ACTOR.userId i src/api/roles.ts). */
export const AUTO_APPROVER = "system";

/**
 * Så länge ska bedömningen ha stått oförändrad innan den godkänns automatiskt (granskningen 2026-12-03, samordnarens standard – öppen
 * för Karim). En körning som finner att bedömningen klarar kontrollen godkänner den inte direkt: den skriver revisionsloggens rad
 * assessment.auto_approve_seen med versionen. Först en senare körning, minst så här många minuter efter den första som såg samma
 * version, godkänner – och bara om versionen fortfarande är densamma. Varje sparning (också coachens autosparning) ger en ny version,
 * så en text som coachen håller på att skriva godkänns aldrig mitt i – coachen ska ha lämnat den orörd i minst en timme.
 */
export const AUTO_APPROVE_STABLE_MINUTES = 60;

/** Revisionsloggens rad när en körning har sett att bedömningen klarar kontrollen (id:n och versionen – aldrig text). */
export const AUTO_APPROVE_SEEN_ACTION = "assessment.auto_approve_seen";

/**
 * Första gången en körning såg just den här versionen klara kontrollen (revisionsloggens rader assessment.auto_approve_seen för
 * bedömningen). null = ingen körning har sett den. Versionen ökar vid varje sparning, så samma version betyder samma innehåll.
 */
export function firstSeenAt(rows: readonly { entityId: string | null; occurredAt: LocalDateTime; details: Record<string, unknown> }[], assessmentId: string, version: number): LocalDateTime | null {
  let first: LocalDateTime | null = null;
  for (const r of rows) {
    if (r.entityId !== assessmentId || Number(r.details?.version) !== version) continue;
    if (first == null || r.occurredAt < first) first = r.occurredAt;
  }
  return first;
}

/** Har bedömningen stått oförändrad länge nog (firstSeenAt minst AUTO_APPROVE_STABLE_MINUTES före now)? */
export const stableSince = (seenAt: LocalDateTime | null, now: LocalDateTime): boolean =>
  seenAt != null && addMinutes(seenAt, AUTO_APPROVE_STABLE_MINUTES) <= now;

/** Godkänd automatiskt (av regeln, inte av en människa)? */
export const isAutoApproved = (ma: { status: string; decidedBy: string | null } | null | undefined): boolean =>
  !!ma && ma.status === "approved" && ma.decidedBy === AUTO_APPROVER;

/**
 * Dagen då månadsbedömningen för month godkänns automatiskt: den workingDay:e arbetsdagen i månaden efter. offDays = raderna i
 * tabellen holidays (läggs till de uträknade helgdagarna – en rad som saknas kan bara göra dagen senare).
 */
export const autoApproveDay = (month: MonthKey, workingDay: number, offDays?: ReadonlySet<LocalDate>): LocalDate =>
  nthWorkingDay(addMonths(month, 1), workingDay, offDays);

/** Tiden då det automatiska godkännandet börjar: kl. 00.00 den dagen. */
export const autoApproveStartsAt = (month: MonthKey, workingDay: number, offDays?: ReadonlySet<LocalDate>): LocalDateTime =>
  `${autoApproveDay(month, workingDay, offDays)}T00:00`;

/** Har dagen kommit? */
export const autoApproveDue = (now: LocalDateTime, month: MonthKey, workingDay: number, offDays?: ReadonlySet<LocalDate>): boolean =>
  dayOf(now) >= autoApproveDay(month, workingDay, offDays);

/**
 * Varför en bedömning inte godkänns automatiskt (koderna i revisionsloggen assessment.auto_approve_held – aldrig text):
 *   overall_status       samlad status saknas (AI sätter den aldrig)
 *   incomplete           ett område saknar observation från avtalets nivå (samma kontroll som coachens godkännande)
 *   ai_without_consent   AI-ifylld text står kvar men deltagaren har inte samtycke till AI (återställningen väntar)
 *   source_refs          text som kommunen ser hänvisar till underlaget (hasSourceRefs)
 *   needs_review         AI-text som är märkt "kontrollera" står kvar i text som kommunen ser
 *   evidence             en nivå som AI fyllt i (1–3) har inte längre sitt citat ordagrant i månadens godkända mötesrapporter eller
 *                        anteckningar – anteckningen har ändrats eller tagits bort (granskningen 2026-12-03)
 *   pnr                  text som kommunen ser innehåller ett personnummer
 *   sensitive            text som kommunen ser nämner hälsa, diagnos, medicin, sjukskrivning, läkare eller vård, belastningsregister
 *                        eller brott (samordnarens standard, öppen för Karim – src/core/sensitive-words.ts)
 */
export const HOLD_REASONS = ["overall_status", "incomplete", "ai_without_consent", "source_refs", "needs_review", "evidence", "pnr", "sensitive"] as const;
export type HoldReason = (typeof HOLD_REASONS)[number];

/** Orsakerna i klarspråk (uppgiften på Min vecka). Inga personuppgifter och aldrig ordet som kontrollen hittade. */
export const HOLD_REASON_TEXT: Readonly<Record<HoldReason, string>> = {
  overall_status: "Samlad status saknas.",
  incomplete: "Ett område saknar observation.",
  ai_without_consent: "Deltagaren har inte samtycke till AI, men text från AI står kvar.",
  source_refs: "Texten hänvisar till anteckningar eller mötesrapporter.",
  needs_review: "Text från AI är märkt kontrollera.",
  evidence: "En nivå från AI saknar sitt citat i månadens mötesrapporter och anteckningar.",
  pnr: "Texten innehåller ett personnummer.",
  sensitive: "Texten nämner hälsa, vård, medicin eller brott.",
};

/** Uppgiftens rubrik: "Månadsbedömningen för november väntar på dig". */
export const heldTaskTitle = (month: MonthKey): string => `Månadsbedömningen för ${monthName(month)} väntar på dig`;

/** Uppgiftens text: rubriken och orsakerna, i den fasta ordningen. Bara månaden och orsakerna – inga personuppgifter. */
export const heldTaskText = (month: MonthKey, reasons: readonly HoldReason[]): string =>
  [`${heldTaskTitle(month)}.`, ...HOLD_REASONS.filter((r) => reasons.includes(r)).map((r) => HOLD_REASON_TEXT[r])].join(" ");

/** Orsakerna i uppgiftens text (allt efter rubriken) – Min vecka visar dem under rubriken. */
export const heldTaskReasons = (text: string, month: MonthKey): string => {
  const head = `${heldTaskTitle(month)}.`;
  return text.startsWith(head) ? text.slice(head.length).trim() : text;
};

/** Uppgiftens fasta id – en uppgift per månadsbedömning. */
export const heldTaskId = (assessmentId: string): string => `task-ma-held-${assessmentId}`;

/** "Godkänd automatiskt 7 januari 2027" – samma ord på kortet, sidan och i tidslinjen. */
export const autoApprovedText = (decidedAt: LocalDateTime | null): string => `Godkänd automatiskt${decidedAt ? ` ${fmtDateFull(decidedAt)}` : ""}`;
