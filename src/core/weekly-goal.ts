// Veckomålet i mötesrapporten (Karims beslut 2026-12-09: "Veckomål - vi behöver inte svara på det varje gång vi har möte. En
// gång i veckan max. Och den är obligatorisk just nu, den ska inte vara det."). Båda frågorna – uppföljningen ("Nådde deltagaren
// målet …?") och Nytt veckomål – är valfria och ställs högst en gång per ISO-vecka, var fråga för sig. Veckan räknas ur mötets
// dag, inte ur dagens datum. Bara godkända mötesrapporter räknas – aldrig den öppna rapporten och aldrig ett utkast. Den godkända
// kartläggningens Första veckomål är en reserv (Karims beslut 2026-12-09: "Mötesrapportens mål"): det följs upp bara när ingen
// godkänd mötesrapport före mötets dag har satt ett mål, och först dagen efter kartläggningens godkännande. Det är inget svar på
// veckans fråga Nytt veckomål. Deltagarkortets Nästa mål räknas med samma regler (currentGoal).
import type { CheckIn, GoalStatus, IntakeAssessment } from "@/data/schema";
import { dayOf, isoWeek, type LocalDate, type LocalDateTime, type WeekKey } from "./time";

export type WeekGoalRow = Pick<CheckIn, "id" | "heldAt" | "status" | "goalStatus" | "nextGoal">;

/** Den godkända kartläggningens Första veckomål och när kartläggningen godkändes (målet följs upp tidigast dagen efter). */
export type IntakeGoal = { goal: string; approvedAt: LocalDateTime };

export type WeekGoalState = {
  week: WeekKey;
  /**
   * Uppföljningen. ask = frågan ställs om målet goal: det senaste nya målet i en godkänd mötesrapport före mötets dag – finns
   * inget, den godkända kartläggningens Första veckomål – som ingen senare godkänd mötesrapport har följt upp, när ingen godkänd
   * mötesrapport i veckan redan har en uppföljning. answered = veckans svar (visas skrivskyddat). Inget mål att följa upp och
   * inget svar i veckan: ingen fråga och ingen rad.
   */
  followUp: { ask: true; goal: string; answered: null } | { ask: false; goal: null; answered: GoalStatus | null };
  /**
   * Nytt veckomål. ask = ingen godkänd mötesrapport i veckan har ett nytt mål; annars answered = veckans mål (skrivskyddat).
   * Kartläggningens Första veckomål räknas inte här.
   */
  newGoal: { ask: true; answered: null } | { ask: false; answered: string };
};

const byHeld = (a: WeekGoalRow, b: WeekGoalRow) => (a.heldAt < b.heldAt ? -1 : a.heldAt > b.heldAt ? 1 : 0);
const hasGoal = (x: WeekGoalRow) => !!x.nextGoal.trim();
const lastOf = <T,>(xs: readonly T[]): T | null => (xs.length ? xs[xs.length - 1] : null);
/** Kartläggningens rad bland målen (aldrig ett id för en mötesrapport). */
const INTAKE_ROW = "kartlaggning";

/** Första veckomål ur kartläggningen – bara en godkänd kartläggning med ett mål räknas (ett utkast aldrig). */
export function intakeGoalOf(ia: Pick<IntakeAssessment, "status" | "approvedAt" | "firstWeekGoal"> | null | undefined): IntakeGoal | null {
  if (!ia || ia.status !== "approved" || !ia.approvedAt || !ia.firstWeekGoal.trim()) return null;
  return { goal: ia.firstWeekGoal.trim(), approvedAt: ia.approvedAt };
}

/**
 * Målen och uppföljningarna. goalBefore(dag) = målet som en uppföljning den dagen gäller: det senaste nya målet i en godkänd
 * mötesrapport före dagen (en rapport i efterhand får den veckans mål, inte ett senare). Kartläggningens mål är bara en reserv:
 * det gäller när ingen godkänd mötesrapport före dagen har satt ett mål och kartläggningen godkändes före dagen – aldrig över ett
 * mål i en mötesrapport, hur sent kartläggningen än godkändes. latest = målet som nästa möte i en ny vecka gäller. followed(mål) =
 * en godkänd mötesrapport med uppföljning som enligt samma regel gällde målet – också med två rapporter samma dag.
 */
function goalsOf(rows: readonly WeekGoalRow[], openId: string | null, intake: IntakeGoal | null) {
  const approved = rows.filter((x) => x.status === "approved" && x.id !== openId).sort(byHeld);
  const reportGoals = approved.filter(hasGoal);
  const intakeRow: WeekGoalRow | null =
    intake && intake.goal.trim() ? { id: INTAKE_ROW, heldAt: intake.approvedAt, status: "approved", goalStatus: null, nextGoal: intake.goal } : null;
  const goalBefore = (d: LocalDate): WeekGoalRow | null =>
    lastOf(reportGoals.filter((x) => dayOf(x.heldAt) < d)) ?? (intakeRow && dayOf(intakeRow.heldAt) < d ? intakeRow : null);
  const latest = lastOf(reportGoals) ?? intakeRow;
  const followed = (g: WeekGoalRow) => approved.some((x) => x.goalStatus != null && goalBefore(dayOf(x.heldAt))?.id === g.id);
  return { approved, latest, goalBefore, followed };
}

/**
 * Vilka frågor om veckomålet som ställs i mötesrapporten för mötet på dagen day. openId = rapporten som är öppen (räknas aldrig,
 * inte heller om den skulle vara godkänd). intake = den godkända kartläggningens Första veckomål (intakeGoalOf).
 */
export function weekGoalState(rows: readonly WeekGoalRow[], day: LocalDate, openId: string | null = null, intake: IntakeGoal | null = null): WeekGoalState {
  const { approved, goalBefore, followed } = goalsOf(rows, openId, intake);
  const week = isoWeek(day).key;
  const inWeek = approved.filter((x) => isoWeek(x.heldAt).key === week);
  const weekFollowUp = lastOf(inWeek.filter((x) => x.goalStatus != null));
  const weekGoal = lastOf(inWeek.filter(hasGoal));
  const newGoal: WeekGoalState["newGoal"] = weekGoal ? { ask: false, answered: weekGoal.nextGoal.trim() } : { ask: true, answered: null };
  if (weekFollowUp) return { week, followUp: { ask: false, goal: null, answered: weekFollowUp.goalStatus }, newGoal };
  const goalRow = goalBefore(day);
  if (!goalRow || followed(goalRow)) return { week, followUp: { ask: false, goal: null, answered: null }, newGoal };
  return { week, followUp: { ask: true, goal: goalRow.nextGoal.trim(), answered: null }, newGoal };
}

/**
 * Deltagarkortets Nästa mål: det senaste målet i en godkänd mötesrapport – finns inget, kartläggningens Första veckomål – så länge
 * ingen godkänd mötesrapport på en senare dag har följt upp det, annars tomt. Samma regel som uppföljningsfrågan: det är målet som
 * nästa möte i en ny vecka frågar om.
 */
export function currentGoal(rows: readonly WeekGoalRow[], intake: IntakeGoal | null = null): string {
  const { latest, followed } = goalsOf(rows, null, intake);
  return latest && !followed(latest) ? latest.nextGoal.trim() : "";
}
