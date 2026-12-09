// Veckomålet i mötesrapporten (Karims beslut 2026-12-09: "Veckomål - vi behöver inte svara på det varje gång vi har möte. En
// gång i veckan max. Och den är obligatorisk just nu, den ska inte vara det."). Båda frågorna – uppföljningen ("Nådde deltagaren
// målet …?") och Nytt veckomål – är valfria och ställs högst en gång per ISO-vecka, var fråga för sig. Veckan räknas ur mötets
// dag, inte ur dagens datum. Bara godkända mötesrapporter räknas – aldrig den öppna rapporten och aldrig ett utkast.
import type { CheckIn, GoalStatus } from "@/data/schema";
import { dayOf, isoWeek, type LocalDate, type WeekKey } from "./time";

export type WeekGoalRow = Pick<CheckIn, "id" | "heldAt" | "status" | "goalStatus" | "nextGoal">;

export type WeekGoalState = {
  week: WeekKey;
  /**
   * Uppföljningen. ask = frågan ställs om målet goal: det senaste godkända nya målet före mötets dag som ingen senare godkänd
   * mötesrapport har följt upp, när ingen godkänd mötesrapport i veckan redan har en uppföljning. answered = veckans svar
   * (visas skrivskyddat). Inget mål att följa upp och inget svar i veckan: ingen fråga och ingen rad.
   */
  followUp: { ask: true; goal: string; answered: null } | { ask: false; goal: null; answered: GoalStatus | null };
  /** Nytt veckomål. ask = ingen godkänd mötesrapport i veckan har ett nytt mål; annars answered = veckans mål (skrivskyddat). */
  newGoal: { ask: true; answered: null } | { ask: false; answered: string };
};

const byHeld = (a: WeekGoalRow, b: WeekGoalRow) => (a.heldAt < b.heldAt ? -1 : a.heldAt > b.heldAt ? 1 : 0);
const hasGoal = (x: WeekGoalRow) => !!x.nextGoal.trim();
const lastOf = <T,>(xs: readonly T[]): T | null => (xs.length ? xs[xs.length - 1] : null);

/**
 * Vilka frågor om veckomålet som ställs i mötesrapporten för mötet på dagen day. openId = rapporten som är öppen (räknas aldrig,
 * inte heller om den skulle vara godkänd). En uppföljning hör till det senaste nya mål som sattes före dess dag.
 */
export function weekGoalState(rows: readonly WeekGoalRow[], day: LocalDate, openId: string | null = null): WeekGoalState {
  const approved = rows.filter((x) => x.status === "approved" && x.id !== openId).sort(byHeld);
  const week = isoWeek(day).key;
  const inWeek = approved.filter((x) => isoWeek(x.heldAt).key === week);
  const weekFollowUp = lastOf(inWeek.filter((x) => x.goalStatus != null));
  const weekGoal = lastOf(inWeek.filter(hasGoal));
  const newGoal: WeekGoalState["newGoal"] = weekGoal ? { ask: false, answered: weekGoal.nextGoal.trim() } : { ask: true, answered: null };
  if (weekFollowUp) return { week, followUp: { ask: false, goal: null, answered: weekFollowUp.goalStatus }, newGoal };
  // Målet som frågan gäller en viss dag: det senaste godkända nya målet före dagen (en rapport i efterhand får den veckans mål,
  // inte ett senare). Samma regel avgör vilket mål en tidigare uppföljning gällde – också med två rapporter samma dag.
  const goalBefore = (d: LocalDate) => lastOf(approved.filter((x) => dayOf(x.heldAt) < d && hasGoal(x)));
  const goalRow = goalBefore(day);
  if (!goalRow) return { week, followUp: { ask: false, goal: null, answered: null }, newGoal };
  // Redan uppföljt: en godkänd rapport med uppföljning som enligt samma regel gällde det här målet.
  const followed = approved.some((x) => x.goalStatus != null && goalBefore(dayOf(x.heldAt))?.id === goalRow.id);
  if (followed) return { week, followUp: { ask: false, goal: null, answered: null }, newGoal };
  return { week, followUp: { ask: true, goal: goalRow.nextGoal.trim(), answered: null }, newGoal };
}
