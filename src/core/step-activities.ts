// Aktiviteter före progressionsersättning (Karims beslut 2026-12-02): "All progression ska speglas i aktiviteter, aktiviteter måste vara
// ikryssat innan det ens är möjligt att begära progressionsersättning." Ren logik utan React och utan I/O.
//
// En punkt i steg 1–2 (STEP_ITEMS) räknas bara när minst en av punktens aktivitetstyper (avtalets bonus.stepItemActivities) är
// ikryssad under Genomförda aktiviteter (check_ins.activities_done) i minst en GODKÄND mötesrapport för ärendet, med mötesdagen
// (held_at) senast "until": anspråkets datum när steget nåddes, annars i dag. Delmålen räknas som förut (stepItemStatuses i
// ./progress-goals.ts). Punkten blir uppfylld den dag båda gäller: den senare av dagen då delmålen räckte och den första mötesdagen
// med en av aktiviteterna – så att ett förslag till steg 2 aldrig får ett datum då aktiviteten ännu inte var ikryssad.
// En punkt utan aktiviteter i avtalet kräver ingen aktivitet; saknas stepItemActivities i avtalet gäller regeln inte alls.
// Gäller steg 1 och steg 2 – aldrig steg 3–5. Steg 2 kräver när anspråket skickas bara att minst en av aktiviteterna för punkterna i
// steg 2 är ikryssad (step2ActivityLine) – också ett anspråk som coachen skapat själv. Ett anspråk på en händelse prövas mot
// händelsens aktiviteter när avtalet kopplar dem (bonus.eventActivities – samordnarens standard för SPEC §13 fråga 43, Karims
// godkända koppling mellan punkterna och aktiviteterna använd på händelserna: praktik → Praktik/APL, validering → Vägledning om
// studier och validering, yrkesbevis → Yrkesspecifika moment, intervju → Intervjuträning eller Matchning mot arbetsgivare).
import type { CheckIn, OutcomeEventKind, StepItem } from "@/data/schema";
import type { StepItemStatus } from "./progress-goals";
import { dayOf, fmtDateFull, type LocalDate } from "./time";

/** Avtalets aktiviteter per punkt (bonus.stepItemActivities). */
export type StepItemActivities = Partial<Record<StepItem, readonly string[]>>;
/** Avtalets aktiviteter per händelsetyp (bonus.eventActivities). */
export type EventActivities = Partial<Record<OutcomeEventKind, readonly string[]>>;
/** Det regeln läser ur en mötesrapport. */
export type ActivityCheckIn = Pick<CheckIn, "caseId" | "status" | "heldAt" | "activitiesDone">;
/**
 * Aktivitetskravet för en punkt: typerna (minst en räcker), den första mötesdagen senast gränsen då någon var ikryssad (eller null)
 * och – när ingen var det – den första mötesdagen efter gränsen (eller null), så att felet kan säga när aktiviteten kryssades i.
 */
export type ActivityGate = { required: readonly string[]; tickedOn: LocalDate | null; laterOn: LocalDate | null };
/** En punkt efter regeln: goalsMet = delmålen räcker; fulfilled = delmålen räcker och aktiviteten är ikryssad. */
export type GatedStepItem = StepItemStatus & { goalsMet: boolean; activity: ActivityGate | null };

/** Den första mötesdagen (senast until) då en godkänd mötesrapport i ärendet har någon av typerna ikryssad, eller null. */
export function firstTickedOn(checkIns: readonly ActivityCheckIn[], caseId: string, types: readonly string[], until: LocalDate): LocalDate | null {
  let first: LocalDate | null = null;
  for (const ci of checkIns) {
    if (ci.caseId !== caseId || ci.status !== "approved") continue;
    const day = dayOf(ci.heldAt);
    if (day > until || !ci.activitiesDone.some((a) => types.includes(a))) continue;
    if (first === null || day < first) first = day;
  }
  return first;
}

/**
 * Den första mötesdagen efter "after" och senast "latest" (i dag) då en godkänd mötesrapport i ärendet har någon av typerna ikryssad,
 * eller null.
 */
export function firstTickedAfter(checkIns: readonly ActivityCheckIn[], caseId: string, types: readonly string[], after: LocalDate, latest: LocalDate): LocalDate | null {
  let first: LocalDate | null = null;
  for (const ci of checkIns) {
    if (ci.caseId !== caseId || ci.status !== "approved") continue;
    const day = dayOf(ci.heldAt);
    if (day <= after || day > latest || !ci.activitiesDone.some((a) => types.includes(a))) continue;
    if (first === null || day < first) first = day;
  }
  return first;
}

/**
 * Punkterna med aktivitetskravet (se överst). until = anspråkets datum, annars i dag. today = den sista mötesdagen som räknas när felet
 * säger att aktiviteten kryssades i först efter until (standard until – då finns inget "senare").
 */
export function gateStepItems(
  items: readonly StepItemStatus[], m: { stepItemActivities?: StepItemActivities } | null | undefined, checkIns: readonly ActivityCheckIn[], caseId: string, until: LocalDate,
  today: LocalDate = until,
): GatedStepItem[] {
  return items.map((it) => {
    const goalsMet = it.fulfilled;
    const required = m?.stepItemActivities?.[it.item];
    if (!required || !required.length) return { ...it, goalsMet, activity: null };
    const tickedOn = firstTickedOn(checkIns, caseId, required, until);
    const laterOn = tickedOn === null ? firstTickedAfter(checkIns, caseId, required, until, today) : null;
    const fulfilled = goalsMet && tickedOn !== null;
    const fulfilledOn = fulfilled && it.fulfilledOn && tickedOn ? (it.fulfilledOn > tickedOn ? it.fulfilledOn : tickedOn) : null;
    return { ...it, goalsMet, fulfilled, fulfilledOn, activity: { required, tickedOn, laterOn } };
  });
}

/** "a", "a eller b", "a, b eller c". */
const orList = (xs: readonly string[]): string => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} eller ${xs[xs.length - 1]}` : xs.join(""));
/**
 * Felet för en punkt utan ikryssad aktivitet: "Aktiviteten CV och ansökningar är inte ikryssad i någon godkänd mötesrapport." Är den
 * ikryssad först efter gränsen (en godkänd mötesrapport efter datumet när steget nåddes) säger felet det, med mötesdagen: "Aktiviteten
 * CV och ansökningar är ikryssad först i mötesrapporten från 1 februari 2027, efter datumet när steget nåddes."
 */
export const missingActivityText = (types: readonly string[], laterOn: LocalDate | null = null): string =>
  laterOn
    ? `Aktiviteten ${orList(types)} är ikryssad först i mötesrapporten från ${fmtDateFull(laterOn)}, efter datumet när steget nåddes.`
    : `Aktiviteten ${orList(types)} är inte ikryssad i någon godkänd mötesrapport.`;
/** Felet för punkten, eller null när aktiviteten är ikryssad (eller inte krävs). */
export const missingActivityOf = (it: Pick<GatedStepItem, "activity">): string | null =>
  it.activity && !it.activity.tickedOn ? missingActivityText(it.activity.required, it.activity.laterOn) : null;
/** En rad per saknad aktivitet, i punkternas ordning och utan dubbletter (flera punkter kan ha samma aktivitet). */
export function missingActivityLines(items: readonly Pick<GatedStepItem, "activity">[]): string[] {
  const out: string[] = [];
  for (const it of items) {
    const t = missingActivityOf(it);
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}
/**
 * Aktivitetskravet för en händelse (bonus.eventActivities, samordnarens standard för SPEC §13 fråga 43), prövat till until (i dag –
 * händelsens datum flyttas inte). null = avtalet kopplar inte händelsens typ till någon aktivitet.
 */
export function eventActivityGate(
  checkIns: readonly ActivityCheckIn[], caseId: string, kind: string, m: { eventActivities?: EventActivities } | null | undefined, until: LocalDate,
): ActivityGate | null {
  const required = m?.eventActivities?.[kind as OutcomeEventKind];
  if (!required || !required.length) return null;
  return { required, tickedOn: firstTickedOn(checkIns, caseId, required, until), laterOn: null };
}
/** Felet för ett anspråk på en händelse när händelsens aktivitet inte är ikryssad, annars null. */
export const eventActivityLine = (gate: ActivityGate): string | null => (gate.tickedOn ? null : missingActivityText(gate.required, gate.laterOn));
/**
 * Steg 2 när anspråket skickas (Karims beslut 2026-12-02): felet när ingen av aktiviteterna för punkterna i steg 2 är ikryssad i en
 * godkänd mötesrapport (senast gränsen som punkterna prövades till), annars null. Bara punkter med aktiviteter i avtalet räknas;
 * saknas kopplingen helt gäller regeln inte.
 */
export function step2ActivityLine(items: readonly Pick<GatedStepItem, "activity">[]): string | null {
  const gates = items.flatMap((it) => (it.activity ? [it.activity] : []));
  if (!gates.length || gates.some((g) => g.tickedOn)) return null;
  const types: string[] = [];
  for (const g of gates) for (const t of g.required) if (!types.includes(t)) types.push(t);
  const later = gates.map((g) => g.laterOn).filter((d): d is LocalDate => !!d).sort()[0] ?? null;
  return missingActivityText(types, later);
}
