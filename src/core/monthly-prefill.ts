// Automatisk månadsbedömning (Karims beslut 2026-10-22). Ren domänlogik utan I/O: vad som fylls i automatiskt innan
// huvudcoachen går igenom bedömningen, och hur coachens sparning förhåller sig till det.
//
// "Allt ska vara ifyllt, våra huvudcoacher ska bara 'gå igenom' och kontrollera att vi inte missat något."
// "Nivå 0-3 ska ligga på default på 0 om vi inte har någon anteckning som tydligt visar bedömning på nivån."
//
// Reglerna (ersätter "bedömningsfälten är tomma tills coachen valt" – bara för månadsbedömningen):
//   Områdena     varje progressionsområde har progressionsnivå 0 och observationen "Ingen förändring noterad denna månad.",
//                märkt Automatiskt – inget belägg (levelSource "auto"), tills AI-utkastet fyller i det eller coachen väljer.
//                AI föreslår nivå 1–3 bara med ett ordagrant citat ur underlaget (aiLevelSuggestion, aiLevelEvidence,
//                kontrollerat på servern) – sedan Karims beslut 2026-12-02 skrivs ett sådant förslag in i nivån automatiskt
//                (levelSource "ai", märkt) där nivån fortfarande är AI:s (applyAiDraft).
//   Samlad status  från coachens senaste godkända mötesrapport i månaden (coachens eget val, inte AI). Ingen godkänd
//                mötesrapport: tom – coachen väljer.
//   Sammanfattning AI:s utkast när det finns, annars en saklig text ur godkända uppgifter (närvaroregistreringar, antal
//                godkända mötesrapporter, senaste veckomålet) – inga bedömningar, inga gissningar, "framgår inte".
//   Planen       AI:s utkast när det finns (planerade aktiviteter), mål 1 = senaste godkända veckomålet, mål 2 (och planerade
//                aktiviteter utan AI-utkast) från förra månadens plan. Planerad arbetsgivarkontakt, anpassning och nästa
//                uppföljning med kommunen finns inte längre i planen (Karims beslut 2026-12-02) – kolumnerna ligger kvar vilande.
//   Märkningen   allt förifyllt märks "Ifyllt automatiskt – kontrollera" (MonthlyPrefill) tills coachen ändrar det.
// Godkännandet kräver att coachen kryssat "Jag har gått igenom bedömningen" (reviewed) – approvalMissing nedan.
//
// Karims beslut 2026-12-02 (a): "Månadsbedömningen ska göras automatiskt utifrån AI utkasten." När AI-utkastet är klart skrivs AI:s
// observation in i varje område där observationen fortfarande är den automatiska texten, tom eller exakt förra AI-utkastets text
// (applyAiDraft), med källorna (observationSources, internt) och märkningen "Ifyllt automatiskt från AI-utkastet – kontrollera"
// (MonthlyPrefill.areas). Nivåförslaget 1–3 med kontrollerat citat skrivs in i nivån (levelSource "ai", märkt) där nivån fortfarande
// är automatisk eller ett tidigare ifyllt AI-förslag. Coachens egen text och coachens val skrivs aldrig över. Coachen går igenom,
// ändrar och godkänner – AI godkänner aldrig och sätter aldrig samlad status, avslutsorsak eller resultat.
import type {
  AiLevelEvidence, AiObservationDraft, AreaAssessment, AreaPrefill, CheckIn, LevelSource, MonthlyAssessment, MonthlyPlan, MonthlyPrefill, TrafficLight,
} from "@/data/schema";
import type { AttendanceStats } from "./attendance";
import type { ProgressLevel } from "./config";
import { addMonths, MONTHS, type MonthKey } from "./time";

/**
 * Observationen i ett område utan belägg för en förändring (Karims beslut). Neutral: den påstår aldrig att underlaget saknas
 * (närvaron kan vara registrerad hela månaden) – bara att ingen förändring är noterad. Ett område på nivå 0 visas inte i
 * månadsrapporten när avtalet har progression.reportFromLevel (Karims beslut 2026-12-02, Botkyrka: bara nivå 3); i ett avtal utan
 * gränsen står meningen i kommunens månadsrapport om coachen inte ändrar den.
 */
export const AUTO_OBSERVATION = "Ingen förändring noterad denna månad.";
/**
 * Den automatiska texten, också i tidigare lydelser som kan finnas i sparade utkast (testdatat och rader som jobbet skapade före
 * bytet av text). Ingen av dem räknas som en konkret observation (missingAreas och månadsbedömningen) – så att en äldre rad
 * aldrig kan godkännas på progressionsnivå 1–3 med den automatiska texten som observation.
 */
export const AUTO_OBSERVATIONS: readonly string[] = [AUTO_OBSERVATION, "Ingen bedömning av förändring denna månad.", "Framgår inte av underlaget denna månad."];
/** Är observationen den automatiska texten (någon av lydelserna)? */
export const isAutoObservation = (text: string | null | undefined): boolean => AUTO_OBSERVATIONS.includes((text ?? "").trim());

/** Varifrån nivån kommer. Äldre rader utan fältet: en satt nivå är coachens val, ingen nivå = inget val. */
export function levelSourceOf(a: Pick<AreaAssessment, "level" | "levelSource"> | null | undefined): LevelSource | null {
  if (!a) return null;
  if (a.levelSource) return a.levelSource;
  return a.level != null ? "coach" : null;
}

/** Ett område som fyllts i automatiskt: nivå 0, "Ingen förändring noterad denna månad.", inget belägg. AI:s utkast behålls om de finns. */
export function autoArea(ai?: Pick<AreaAssessment, "aiLevelSuggestion" | "aiObservationDraft" | "aiLevelEvidence"> | null): AreaAssessment {
  return {
    level: 0, observation: AUTO_OBSERVATION, nextStep: "", aiLevelSuggestion: ai?.aiLevelSuggestion ?? null, aiObservationDraft: ai?.aiObservationDraft ?? null,
    levelSource: "auto", aiLevelEvidence: ai?.aiLevelEvidence ?? null,
  };
}

/**
 * Områdena med automatisk ifyllnad där inget val finns: ett område som saknas, eller som saknar både nivå och ursprung (äldre
 * utkast), blir progressionsnivå 0 "Automatiskt – inget belägg". Coachens val och redan förifyllda områden ändras inte.
 */
export function withAutoAreas(areas: Readonly<Record<string, AreaAssessment>>, keys: readonly string[]): Record<string, AreaAssessment> {
  const out: Record<string, AreaAssessment> = { ...areas };
  for (const k of keys) {
    const a = areas[k];
    if (!a || (a.level == null && !a.levelSource)) out[k] = { ...autoArea(a), nextStep: a?.nextStep ?? "" };
  }
  return out;
}

// ---------------------------------------------------------------- Förifyllnaden
export type PrefillCheckIn = Pick<CheckIn, "id" | "heldAt" | "status" | "overallStatus" | "nextGoal">;
/**
 * Planens fält i formuläret och förifyllnaden: mål 1, mål 2 och planerade aktiviteter. Planerad arbetsgivarkontakt, planerad
 * anpassning och nästa uppföljning med kommunen är borttagna (Karims beslut 2026-12-02) – kolumnerna i monthly_plans ligger kvar
 * vilande och fylls aldrig i automatiskt.
 */
export type PrefillPlan = Pick<MonthlyPlan, "goal1" | "goal2" | "plannedActivities">;
export type PlanFields = PrefillPlan;

export type PrefillInput = {
  month: MonthKey;
  /** Avtalets obligatoriska progressionsområden (cfg.progression.areas). */
  areaKeys: readonly string[];
  /** Ärendets mötesrapporter (alla – bara godkända i månaden räknas). */
  checkIns: readonly PrefillCheckIn[];
  /** Närvaron i månaden (attendanceStats för månadens dagar). */
  attendance: Pick<AttendanceStats, "planned" | "unregistered" | "present" | "late" | "absentValid" | "absentInvalid">;
  /** Förra månadens plan (monthly_plans för månaden före), om den finns. */
  previousPlan: PrefillPlan | null;
  /** AI:s utkast till sammanfattning och plan (med belägg), om de finns. */
  ai?: { summary: string | null; plan: string | null } | null;
};

export type Prefill = {
  areas: Record<string, AreaAssessment>;
  overallStatus: TrafficLight | null;
  summary: string;
  plan: PlanFields;
  prefill: MonthlyPrefill;
};

const inMonth = (heldAt: string, month: MonthKey) => heldAt.slice(0, 7) === month;
const byHeld = (a: PrefillCheckIn, b: PrefillCheckIn) => (a.heldAt < b.heldAt ? -1 : a.heldAt > b.heldAt ? 1 : a.id < b.id ? -1 : 1);
const sentence = (s: string) => {
  const t = s.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

/** Månadens godkända mötesrapporter, äldst först. */
export function approvedInMonth<T extends PrefillCheckIn>(checkIns: readonly T[], month: MonthKey): T[] {
  return checkIns.filter((x) => x.status === "approved" && inMonth(x.heldAt, month)).sort(byHeld);
}

/** Det senaste godkända veckomålet i månaden (nästa veckas mål i den senaste mötesrapporten som har ett). */
export function latestGoal(checkIns: readonly PrefillCheckIn[], month: MonthKey): string | null {
  const withGoal = approvedInMonth(checkIns, month).filter((x) => x.nextGoal.trim());
  return withGoal.length ? withGoal[withGoal.length - 1].nextGoal.trim() : null;
}

/**
 * Sammanfattningen ur godkända uppgifter när AI-utkast saknas: närvaron, antalet godkända mötesrapporter och det senaste
 * veckomålet. Inga bedömningar och inga gissningar – det som saknas står som "framgår inte".
 */
export function rulesSummary(month: MonthKey, cis: readonly PrefillCheckIn[], att: PrefillInput["attendance"]): string {
  const m = MONTHS[Number(month.slice(5, 7)) - 1];
  const registered = att.planned - att.unregistered;
  const parts: string[] = [];
  if (registered > 0) {
    const extra = [
      att.late ? `varav ${att.late} med sen ankomst` : "",
    ].filter(Boolean);
    const absent = [att.absentValid ? `giltig frånvaro ${att.absentValid}` : "", att.absentInvalid ? `ogiltig frånvaro ${att.absentInvalid}` : ""].filter(Boolean);
    parts.push(
      `Närvaro i ${m}: närvarande vid ${att.present + att.late} av ${registered} registrerade tillfällen${extra.length ? `, ${extra.join(", ")}` : ""}.${absent.length ? ` ${absent.join(", ").replace(/^./, (c) => c.toUpperCase())}.` : ""}`,
    );
  } else parts.push(`Närvaro i ${m}: framgår inte – ingen närvaro är registrerad.`);
  const approved = approvedInMonth(cis, month);
  parts.push(approved.length ? `Godkända mötesrapporter: ${approved.length}.` : "Godkända mötesrapporter: inga.");
  const goal = latestGoal(cis, month);
  parts.push(goal ? `Senaste veckomålet: ${sentence(goal)}` : "Veckomål: framgår inte.");
  return parts.join(" ");
}

/**
 * Det som fylls i automatiskt för ett ärende och en månad (se överst i filen). prefill = märkningen ("Ifyllt automatiskt –
 * kontrollera") för de fält som fick ett värde.
 */
export function prefillAssessment(input: PrefillInput): Prefill {
  const { month } = input;
  const marks: MonthlyPrefill = {};
  const areas: Record<string, AreaAssessment> = {};
  for (const k of input.areaKeys) areas[k] = autoArea();

  // Samlad status: coachens senaste godkända mötesrapport i månaden som har en status.
  const withStatus = approvedInMonth(input.checkIns, month).filter((x) => x.overallStatus != null);
  const last = withStatus[withStatus.length - 1] ?? null;
  const overallStatus = last ? (last.overallStatus as TrafficLight) : null;
  if (last) marks.overallStatus = { checkInId: last.id, heldAt: last.heldAt };

  // Sammanfattningen: AI-utkastet, annars texten ur godkända uppgifter.
  const aiSummary = input.ai?.summary?.trim() || null;
  const summary = aiSummary ?? rulesSummary(month, input.checkIns, input.attendance);
  marks.summary = aiSummary ? "ai" : "rules";

  // Planen för nästa månad.
  const prev = input.previousPlan;
  const goal = latestGoal(input.checkIns, month);
  const aiPlan = input.ai?.plan?.trim() || null;
  const plan: PlanFields = { goal1: "", goal2: "", plannedActivities: "" };
  const planMarks: NonNullable<MonthlyPrefill["plan"]> = {};
  if (goal) {
    plan.goal1 = goal;
    planMarks.goal1 = "check_in";
  }
  if (aiPlan) {
    plan.plannedActivities = aiPlan;
    planMarks.plannedActivities = "ai";
  }
  for (const k of ["goal2", "plannedActivities"] as const) {
    const v = prev?.[k]?.trim();
    if (!plan[k] && v) {
      plan[k] = v;
      planMarks[k] = "previous";
    }
  }
  if (Object.keys(planMarks).length) marks.plan = planMarks;
  return { areas, overallStatus, summary, plan, prefill: marks };
}

/** Månaden före (förra månadens plan). */
export const previousMonth = (month: MonthKey): MonthKey => addMonths(month, -1);

/**
 * Förifyllnaden hålls aktuell när en mötesrapport i månaden godkänns efter att utkastet skapades (jobbet skapar det natten efter
 * månadsskiftet – coachen godkänner ofta den sista mötesrapporten några dagar senare). Bara fält som fortfarande är märkta som
 * automatiska, eller som inte har något värde, får den nya förifyllnadens värde:
 *   samlad status   märkt (eller inte vald) -> den senaste godkända mötesrapportens status
 *   sammanfattning  märkt "rules" (eller tom) -> den nya texten ur godkända uppgifter; AI:s utkast och coachens text rörs aldrig
 *   mål 1           märkt "check_in" (eller tomt) -> det senaste godkända veckomålet
 * changed = något ändrades. Ren funktion: samma regel i hanteraren och testerna.
 */
export function refreshPrefill(
  ma: Pick<MonthlyAssessment, "summary" | "overallStatus" | "prefill">,
  plan: Pick<PrefillPlan, "goal1"> | null,
  fresh: Prefill,
): { assessment: Pick<MonthlyAssessment, "summary" | "overallStatus" | "prefill">; plan: Pick<PrefillPlan, "goal1"> | null; changed: boolean } {
  const marks: MonthlyPrefill = { ...ma.prefill, ...(ma.prefill.plan ? { plan: { ...ma.prefill.plan } } : {}) };
  let { summary, overallStatus } = ma;
  let changed = false;
  const freshStatus = fresh.prefill.overallStatus;
  if ((marks.overallStatus || overallStatus == null) && freshStatus && fresh.overallStatus != null
    && (overallStatus !== fresh.overallStatus || marks.overallStatus?.checkInId !== freshStatus.checkInId)) {
    overallStatus = fresh.overallStatus;
    marks.overallStatus = freshStatus;
    changed = true;
  }
  if ((marks.summary === "rules" || (!marks.summary && !summary.trim())) && fresh.prefill.summary === "rules" && summary !== fresh.summary) {
    summary = fresh.summary;
    marks.summary = "rules";
    changed = true;
  }
  let planPatch: Pick<PrefillPlan, "goal1"> | null = null;
  if (plan && fresh.prefill.plan?.goal1 === "check_in" && (marks.plan?.goal1 === "check_in" || (!marks.plan?.goal1 && !plan.goal1.trim()))
    && plan.goal1 !== fresh.plan.goal1) {
    planPatch = { goal1: fresh.plan.goal1 };
    marks.plan = { ...marks.plan, goal1: "check_in" };
    changed = true;
  }
  return { assessment: { summary, overallStatus, prefill: marks }, plan: planPatch, changed };
}

// ---------------------------------------------------------------- Coachens sparning
/**
 * Nivåns ursprung efter en sparning av ett område (assessment.save). Coachen skickar ursprunget hon ser på skärmen:
 *   auto  bara med nivå 0 – annars är det coachens val
 *   ai    bara när nivån är AI-förslagets (förslaget finns i raden) – annars coachens val
 *   saknas  en ändrad nivå är coachens val, annars behålls ursprunget
 * Coachens sparning kan aldrig hitta på ett AI-förslag: "ai" gäller bara förslagets nivå. AI-utkastet fyller själv i förslaget
 * (applyAiDraft, Karims beslut 2026-12-02) – märkt tills coachen ändrar det.
 */
export function nextLevelSource(
  cur: Pick<AreaAssessment, "level" | "levelSource" | "aiLevelSuggestion"> | null | undefined,
  level: ProgressLevel | null,
  claimed: LevelSource | undefined,
): LevelSource | undefined {
  if (claimed === "auto") return level === 0 ? "auto" : "coach";
  if (claimed === "ai") return cur?.aiLevelSuggestion != null && level === cur.aiLevelSuggestion ? "ai" : "coach";
  if (claimed === "coach") return "coach";
  if (cur && level !== cur.level) return "coach";
  return levelSourceOf(cur ? { level, levelSource: cur.levelSource } : { level, levelSource: undefined }) ?? undefined;
}

/**
 * Fälten i planen som kan vara förifyllda. Äldre rader kan ha märkningen för planerad arbetsgivarkontakt och anpassning (före
 * Karims beslut 2026-12-02) – den följer inte med vid nästa sparning.
 */
export const PREFILL_PLAN_FIELDS = ["goal1", "goal2", "plannedActivities"] as const;

/**
 * Märkningen efter en sparning: ett förifyllt fält vars värde coachen ändrat är inte längre förifyllt. before/after är radens
 * och planens värden före och efter sparningen.
 */
/** Områdenas fält som märkningen jämför (keptPrefill). */
type AreaFields = Readonly<Record<string, Pick<AreaAssessment, "observation"> & Partial<Pick<AreaAssessment, "level" | "levelSource">>>>;

export function keptPrefill(
  marks: MonthlyPrefill,
  before: { summary: string; overallStatus: TrafficLight | null; plan: PrefillPlan | null; areas?: AreaFields },
  after: { summary: string; overallStatus: TrafficLight | null; plan: PrefillPlan | null; areas?: AreaFields },
): MonthlyPrefill {
  const out: MonthlyPrefill = {};
  if (marks.overallStatus && after.overallStatus === before.overallStatus) out.overallStatus = marks.overallStatus;
  if (marks.summary && after.summary === before.summary) out.summary = marks.summary;
  if (marks.plan) {
    const plan: NonNullable<MonthlyPrefill["plan"]> = {};
    for (const k of PREFILL_PLAN_FIELDS) {
      const m = marks.plan[k];
      if (m && (after.plan?.[k] ?? "") === (before.plan?.[k] ?? "")) plan[k] = m;
    }
    if (Object.keys(plan).length) out.plan = plan;
  }
  // Områdena (Karims beslut 2026-12-02): AI:s ifyllda observation är märkt tills coachen ändrar texten.
  if (marks.areas) {
    const areas: Record<string, AreaPrefill> = {};
    for (const [k, m] of Object.entries(marks.areas)) {
      const kept: AreaPrefill = {};
      if (m.observation && (after.areas?.[k]?.observation ?? "").trim() === (before.areas?.[k]?.observation ?? "").trim()) kept.observation = m.observation;
      // Nivån: märkt så länge den är AI:s och coachen inte valt något annat (också samma nivå vald av coachen är coachens val).
      const a = after.areas?.[k];
      if (m.level && a && a.levelSource === "ai" && a.level === before.areas?.[k]?.level) kept.level = m.level;
      if (Object.keys(kept).length) areas[k] = kept;
    }
    if (Object.keys(areas).length) out.areas = areas;
  }
  return out;
}

/**
 * Märkningen för en ny rad som coachen sparar från en sida som visade förifyllnaden (raden fanns inte): de fält där coachen
 * sparar det förifyllda värdet är fortfarande förifyllda.
 */
export function prefillMarksFor(p: Prefill, saved: { summary: string; overallStatus: TrafficLight | null; plan: PrefillPlan | null }): MonthlyPrefill {
  return keptPrefill(p.prefill, { summary: p.summary, overallStatus: p.overallStatus, plan: p.plan }, saved);
}

// ---------------------------------------------------------------- Godkännandet
/**
 * Antalen vid godkännandet: områdena per nivåns ursprung (auto, coachens val, godtaget AI-förslag) och – Karims beslut 2026-12-02 –
 * områdena där AI:s ifyllda observation står kvar oförändrad (aiObservations, räknas som AI).
 */
export type ApprovalCounts = { autoAreas: number; coachAreas: number; aiAccepted: number; aiLevels: number; aiObservations: number };

/**
 * Områdena per ursprung (revisionsloggen vid godkännandet – bara antal). marks: MonthlyPrefill (AI:s ifyllda fält). aiLevels: nivån
 * ifylld av AI-utkastet och inte ändrad av coachen; aiAccepted: AI-förslag som coachen godtog själv ("Godta").
 */
export function approvalCounts(areas: Readonly<Record<string, AreaAssessment>>, keys: readonly string[], marks: MonthlyPrefill = {}): ApprovalCounts {
  const out: ApprovalCounts = { autoAreas: 0, coachAreas: 0, aiAccepted: 0, aiLevels: 0, aiObservations: 0 };
  for (const k of keys) {
    const s = levelSourceOf(areas[k]);
    if (s === "auto") out.autoAreas++;
    else if (s === "ai" && marks.areas?.[k]?.level === "ai") out.aiLevels++;
    else if (s === "ai") out.aiAccepted++;
    else if (s === "coach") out.coachAreas++;
    if (marks.areas?.[k]?.observation === "ai") out.aiObservations++;
  }
  return out;
}

/**
 * Det som saknas för att godkänna: områden utan nivå, och områden från avtalets nivå (observationRequiredFromLevel) utan
 * konkret observation – den automatiska texten (AUTO_OBSERVATION) räknas inte som belägg för en nivå över 0.
 */
export function missingAreas(areas: Readonly<Record<string, AreaAssessment>>, keys: readonly string[], requiredFrom: number): string[] {
  return keys.filter((k) => {
    const a = areas[k];
    if (!a || a.level == null) return true;
    const obs = String(a.observation ?? "").trim();
    return a.level >= requiredFrom && (!obs || isAutoObservation(obs));
  });
}

/** Har raden något som coachen inte har sett över – för listor ("Ifyllt automatiskt")? */
export function hasPrefill(ma: Pick<MonthlyAssessment, "prefill" | "areas">): boolean {
  return Object.keys(ma.prefill ?? {}).length > 0 || Object.values(ma.areas).some((a) => a?.levelSource === "auto");
}

// ---------------------------------------------------------------- AI-utkastet (jobbet draft_monthly)
export type AiAreaDraft = { observation: AiObservationDraft; suggestion: { level: ProgressLevel; evidence: AiLevelEvidence } | null };
/**
 * Utkastet som jobbet skriver in. summaryNeedsReview / planNeedsReview: texten har en hänvisning till underlaget kvar (cleanDraftText i
 * AI-porten, samordnarens beslut 2026-12-03) – den fylls inte i automatiskt utan står kvar som förslag. Samma sak för ett område med
 * observation.needsReview.
 */
export type AiMonthlyDraft = {
  areas: Record<string, AiAreaDraft>;
  summary: string | null;
  plan: string | null;
  summaryNeedsReview?: boolean;
  planNeedsReview?: boolean;
};
/**
 * Det som står när AI:s ifyllda sammanfattning eller planerade aktiviteter tas bort (ett nytt utkast som inte fylls i, eller samtycket
 * återkallas): förifyllnaden utan AI (loadPrefill – texten ur godkända uppgifter och förra månadens plan) med dess märkning.
 */
export type AiFallback = Pick<Prefill, "summary" | "plan" | "prefill">;
/** Det som AI-utkastet skrev in (revisionsloggen assessment.ai_applied – bara områdenas nycklar och antal). */
export type AiApplied = { observations: string[]; levels: string[]; summary: boolean; plan: boolean };
export const aiAppliedCount = (a: AiApplied): number => a.observations.length + a.levels.length + (a.summary ? 1 : 0) + (a.plan ? 1 : 0);
/** Utkasten som inte fylldes i för att texten har en hänvisning kvar (revisionsloggen assessment.ai_needs_review – bara nycklar). */
export type AiNeedsReview = { areas: string[]; summary: boolean; plan: boolean };
export const aiNeedsReviewCount = (r: AiNeedsReview): number => r.areas.length + (r.summary ? 1 : 0) + (r.plan ? 1 : 0);

/**
 * Är nivån coachens (granskningen efter Karims beslut 2026-12-02)? Coachens eget val på vilken nivå som helst – också ett uttryckligt
 * 0 – och ett AI-förslag som coachen godtog själv ("Godta": levelSource "ai" utan märkning). En nivå som AI-utkastet fyllt i (märkt
 * "ai") och den automatiska nivån 0 är inte coachens. Under coachens nivå skriver, byter och återställer AI aldrig observationen –
 * oavsett om texten är märkt. Samma regel i applyAiDraft, revertAiFill och supabase/manual/2026-12-ai-ifyllt-aterstall.sql.
 */
export function coachOwnsLevel(a: Pick<AreaAssessment, "level" | "levelSource"> | null | undefined, mark: AreaPrefill | undefined): boolean {
  const s = levelSourceOf(a);
  return s === "coach" || (s === "ai" && mark?.level !== "ai");
}

/**
 * Sammanfattningen och planens planerade aktiviteter tillbaka till förifyllnaden utan AI (fallback) där de är AI:s (märkta "ai"). which:
 * vilka av dem som får återställas.
 */
function revertAiText(
  summary: string, plan: PlanFields | null, marks: MonthlyPrefill, fallback: AiFallback, which: { summary: boolean; plan: boolean } = { summary: true, plan: true },
): { summary: string; plan: PlanFields | null; marks: MonthlyPrefill; summaryReverted: boolean; planReverted: boolean } {
  const out: MonthlyPrefill = { ...marks, ...(marks.plan ? { plan: { ...marks.plan } } : {}) };
  let s = summary;
  let summaryReverted = false;
  if (which.summary && out.summary === "ai") {
    s = fallback.summary;
    if (fallback.prefill.summary) out.summary = fallback.prefill.summary;
    else delete out.summary;
    summaryReverted = true;
  }
  let p = plan;
  let planReverted = false;
  if (which.plan && p && out.plan?.plannedActivities === "ai") {
    p = { ...p, plannedActivities: fallback.plan.plannedActivities };
    const m = fallback.prefill.plan?.plannedActivities;
    if (m && fallback.plan.plannedActivities) out.plan.plannedActivities = m;
    else delete out.plan.plannedActivities;
    if (!Object.keys(out.plan).length) delete out.plan;
    planReverted = true;
  }
  return { summary: s, plan: p, marks: out, summaryReverted, planReverted };
}

/**
 * AI-utkastet in i en månadsbedömning som inte är godkänd (Karims beslut 2026-10-22 och 2026-12-02 a). Ren funktion – samma regel i
 * jobbet, testdatat och testerna. Idempotent: samma utkast en gång till ändrar ingenting. Ingen text skrivs om – AI:s text skrivs in
 * som den är, eller inte alls (samordnarens beslut 2026-12-03).
 *   utkasten       aiObservationDraft, aiLevelSuggestion och aiLevelEvidence ersätts alltid med det nya utkastets (förslagen som
 *                  coachen ser och kan ta själv)
 *   ifyllbart      ett områdesutkast fylls i bara med belägg (inte noEvidence) och utan hänvisning kvar (inte needsReview) – ett
 *                  märkt utkast står kvar som förslag, både texten och nivåförslaget
 *   coachens nivå  under en nivå som coachen valt (också 0) eller godtagit (coachOwnsLevel) skriver, byter och återställer AI aldrig
 *                  observationen och aldrig nivån – oavsett märkning
 *   observationen  AI:s text skrivs in, med källorna (observationSources) och märkningen MonthlyPrefill.areas[k].observation "ai", där
 *                  observationen fortfarande är AI:s att skriva: tom, den automatiska texten eller exakt förra AI-utkastets text.
 *                  Coachens egen text rörs aldrig. Är det nya utkastet inte ifyllbart och står förra utkastets ifyllda text kvar
 *                  oförändrad och märkt blir observationen den automatiska igen.
 *   nivån          AI:s kontrollerade förslag (1–3 med citat) skrivs in (levelSource "ai", märkningen MonthlyPrefill.areas[k].level "ai")
 *                  där både nivån och observationen fortfarande är AI:s: nivån automatisk (0) eller ett tidigare ifyllt AI-förslag
 *                  (märkt). Är det nya utkastet inte ifyllbart eller saknar förslag blir en sådan nivå automatisk 0 igen. En AI-nivå som
 *                  står kvar (godtagen, eller ifylld med coachens text bredvid) behåller sitt förslag och citat: en nivå från AI har
 *                  alltid aiLevelSuggestion = nivån och ett citat. Samlad status, avslutsorsak och resultat finns inte här.
 *   sammanfattningen och planens planerade aktiviteter: AI:s text där de fortfarande är förifyllda eller tomma (märkta "ai"), utom
 *                  när texten har en hänvisning kvar. Står förra utkastets ifyllda text kvar (märkt "ai") och det nya utkastet fylls
 *                  inte i blir den förifyllnaden utan AI igen (fallback) – annars står den kvar.
 * changed = något i raden ändrades, också bara utkasten: raden får en ny version, så att ett öppet formulär inte skriver över utkastet
 * och en genomgång som gjordes före det nya utkastet inte räcker för att godkänna (versionen i godkännandet). applied = det som skrevs
 * in (revisionsloggen), review = utkasten som inte fylldes i för att de har en hänvisning kvar.
 */
export function applyAiDraft(
  ma: MonthlyAssessment,
  plan: PlanFields | null,
  d: AiMonthlyDraft,
  opts: { fallback?: AiFallback | null } = {},
): { ma: MonthlyAssessment; plan: PlanFields | null; changed: boolean; applied: AiApplied; review: AiNeedsReview } {
  const areas: Record<string, AreaAssessment> = { ...ma.areas };
  let marks: MonthlyPrefill = { ...ma.prefill, ...(ma.prefill.plan ? { plan: { ...ma.prefill.plan } } : {}) };
  const areaMarks: Record<string, AreaPrefill> = Object.fromEntries(Object.entries(ma.prefill.areas ?? {}).map(([k, m]) => [k, { ...m }]));
  const applied: AiApplied = { observations: [], levels: [], summary: false, plan: false };
  const review: AiNeedsReview = { areas: [], summary: false, plan: false };
  for (const [k, a] of Object.entries(d.areas)) {
    const cur = areas[k] ?? autoArea();
    const prev = cur.aiObservationDraft && !cur.aiObservationDraft.noEvidence ? cur.aiObservationDraft.text.trim() : null;
    const suggestion = a.observation.noEvidence ? null : a.suggestion;
    const next: AreaAssessment = { ...cur, aiObservationDraft: { ...a.observation }, aiLevelSuggestion: suggestion?.level ?? null, aiLevelEvidence: suggestion?.evidence ?? null };
    const mark: AreaPrefill = { ...(areaMarks[k] ?? {}) };
    const coachLevel = coachOwnsLevel(cur, mark);
    const obs = (cur.observation ?? "").trim();
    const obsAuto = !obs || isAutoObservation(obs);
    // Observationen är AI:s att skriva: tom, den automatiska texten, eller exakt förra AI-utkastets text (coachen har inte ändrat den)
    // – och aldrig under en nivå som är coachens (också 0).
    const aiOwnsObservation = !coachLevel && (obsAuto || (prev != null && obs === prev));
    const text = a.observation.text.trim();
    const needsReview = !a.observation.noEvidence && !!text && a.observation.needsReview === true;
    if (needsReview) review.areas.push(k);
    const fillable = !a.observation.noEvidence && !!text && !needsReview;
    if (fillable && aiOwnsObservation) {
      if (obs !== text) {
        next.observation = text;
        mark.observation = "ai";
        applied.observations.push(k);
      }
      next.observationSources = [...a.observation.sources];
    } else if (!fillable && mark.observation === "ai" && aiOwnsObservation && !obsAuto) {
      // Förra utkastets ifyllda text står kvar oförändrad men det nya utkastet fylls inte i: den automatiska texten igen.
      next.observation = AUTO_OBSERVATION;
      next.observationSources = null;
      delete mark.observation;
    }
    // Nivån (Karims beslut 2026-12-02): AI:s kontrollerade förslag där nivån fortfarande är AI:s – automatisk (0) eller ett tidigare
    // ifyllt förslag (märkt) – och bara så länge observationen också är AI:s: har coachen skrivit egen text i området fyller AI aldrig
    // i nivån bredvid den.
    const src = levelSourceOf(cur);
    const aiOwnsLevel = aiOwnsObservation && (src == null || src === "auto" || (src === "ai" && mark.level === "ai"));
    if (aiOwnsLevel) {
      if (fillable && suggestion && suggestion.level >= 1) {
        if (cur.level !== suggestion.level || src !== "ai") {
          next.level = suggestion.level;
          next.levelSource = "ai";
          applied.levels.push(k);
        }
        mark.level = "ai";
      } else if (mark.level === "ai") {
        // Det nya utkastet fylls inte i eller har inget förslag: den automatiska nivån igen.
        next.level = 0;
        next.levelSource = "auto";
        delete mark.level;
      }
    } else if (src === "ai" && (cur.level ?? 0) >= 1 && suggestion?.level !== cur.level && cur.aiLevelSuggestion === cur.level && cur.aiLevelEvidence) {
      // En AI-nivå som står kvar (ifylld och coachen har ändrat observationen, eller godtagen med Godta): förslaget och citatet bakom
      // nivån står kvar – en nivå märkt som AI:s har alltid sitt kontrollerade citat. Det nya utkastets förslag visas inte. (En äldre
      // rad där förslaget redan inte är nivån får det nya förslaget.)
      next.aiLevelSuggestion = cur.aiLevelSuggestion;
      next.aiLevelEvidence = cur.aiLevelEvidence;
    }
    if (Object.keys(mark).length) areaMarks[k] = mark;
    else delete areaMarks[k];
    areas[k] = next;
  }
  if (Object.keys(areaMarks).length) marks.areas = areaMarks;
  else delete marks.areas;
  let summary = ma.summary;
  let nextPlan = plan;
  const aiSummary = d.summary?.trim() || null;
  const aiPlan = d.plan?.trim() || null;
  if (aiSummary && d.summaryNeedsReview) review.summary = true;
  if (aiPlan && d.planNeedsReview) review.plan = true;
  const summaryFillable = !!aiSummary && !d.summaryNeedsReview;
  const planFillable = !!aiPlan && !d.planNeedsReview;
  if (summaryFillable && (marks.summary || !summary.trim()) && summary !== aiSummary) {
    summary = aiSummary!;
    marks.summary = "ai";
    applied.summary = true;
  }
  if (plan && planFillable && (marks.plan?.plannedActivities || !plan.plannedActivities.trim()) && plan.plannedActivities !== aiPlan) {
    nextPlan = { ...plan, plannedActivities: aiPlan! };
    marks.plan = { ...marks.plan, plannedActivities: "ai" };
    applied.plan = true;
  }
  // Förra utkastets ifyllda sammanfattning eller plan står kvar (märkt "ai") men det nya utkastet fylls inte i: förifyllnaden utan AI.
  if (opts.fallback) {
    const r = revertAiText(summary, nextPlan, marks, opts.fallback, { summary: !summaryFillable, plan: !planFillable });
    summary = r.summary;
    nextPlan = r.plan;
    marks = r.marks;
  }
  const out: MonthlyAssessment = { ...ma, areas, summary, prefill: marks };
  const changed = JSON.stringify([ma.areas, ma.summary, ma.prefill]) !== JSON.stringify([out.areas, out.summary, out.prefill])
    || JSON.stringify(plan) !== JSON.stringify(nextPlan);
  return { ma: out, plan: nextPlan, changed, applied, review };
}

/**
 * Samtycket till AI återkallat eller avböjt (granskningen av Karims beslut 2026-12-02): det som AI-utkastet fyllde i och som coachen inte
 * rört (märkt "ai") blir automatiskt igen – nivån 0 "auto", observationen "Ingen förändring noterad denna månad." utan källor, och
 * sammanfattningen och planens planerade aktiviteter förifyllnaden utan AI (fallback – texten ur godkända uppgifter och förra månadens
 * plan). Under en nivå som är coachens (coachOwnsLevel – coachens val, också 0, eller ett godtaget förslag) skrivs observationen aldrig
 * om: den står kvar med sin märkning, och godkännandet stoppas utan samtycke (ai_without_consent) tills coachen ändrat den. Coachens val,
 * coachens text och en godkänd bedömning rörs aldrig. Utan fallback rörs inte sammanfattningen och
 * planen (godkännandet stoppar dem då, ai_without_consent). Ren funktion: samma regel i arenden.consentSet och testerna. levels och
 * observations = områdenas nycklar; summaryReverted och planReverted = om de återställdes (revisionsloggen assessment.ai_reverted).
 */
export function revertAiFill(
  ma: MonthlyAssessment,
  plan: PlanFields | null = null,
  fallback: AiFallback | null = null,
): { ma: MonthlyAssessment; plan: PlanFields | null; changed: boolean; levels: string[]; observations: string[]; summaryReverted: boolean; planReverted: boolean } {
  const levels: string[] = [];
  const observations: string[] = [];
  const none = { ma, plan, changed: false, levels, observations, summaryReverted: false, planReverted: false };
  if (ma.status === "approved") return none;
  const areas: Record<string, AreaAssessment> = { ...ma.areas };
  const marks: Record<string, AreaPrefill> = {};
  for (const [k, m] of Object.entries(ma.prefill.areas ?? {})) {
    const a = areas[k];
    const kept: AreaPrefill = { ...m };
    if (a && m.level === "ai") {
      if (levelSourceOf(a) === "ai") {
        areas[k] = { ...areas[k], level: 0, levelSource: "auto" };
        levels.push(k);
      }
      delete kept.level;
    }
    if (a && m.observation === "ai" && !coachOwnsLevel(areas[k], kept)) {
      // Efter steget ovan är nivån coachens bara om coachen valt den eller godtagit förslaget själv. Under coachens nivå skrivs texten
      // aldrig om: den står kvar märkt, och godkännandet stoppas (ai_without_consent) tills coachen ändrat den.
      areas[k] = { ...areas[k], observation: AUTO_OBSERVATION, observationSources: null };
      observations.push(k);
      delete kept.observation;
    }
    if (Object.keys(kept).length) marks[k] = kept;
  }
  let prefill: MonthlyPrefill = { ...ma.prefill };
  if (Object.keys(marks).length) prefill.areas = marks;
  else delete prefill.areas;
  let summary = ma.summary;
  let nextPlan = plan;
  let summaryReverted = false;
  let planReverted = false;
  if (fallback) {
    const r = revertAiText(summary, plan, prefill, fallback);
    summary = r.summary;
    nextPlan = r.plan;
    prefill = r.marks;
    summaryReverted = r.summaryReverted;
    planReverted = r.planReverted;
  }
  const changed = levels.length > 0 || observations.length > 0 || summaryReverted || planReverted || JSON.stringify(prefill) !== JSON.stringify(ma.prefill);
  if (!changed) return none;
  return { ma: { ...ma, areas, summary, prefill }, plan: nextPlan, changed, levels, observations, summaryReverted, planReverted };
}

/**
 * Finns det kvar något som AI-utkastet fyllt i och som coachen inte rört (märkt "ai") – i områdena, sammanfattningen eller planens
 * planerade aktiviteter? Godkännandet stoppas då utan samtycke till AI (ai_without_consent).
 */
export const hasAiFilled = (marks: MonthlyPrefill): boolean =>
  marks.summary === "ai" || marks.plan?.plannedActivities === "ai" || Object.values(marks.areas ?? {}).some((m) => m.level === "ai" || m.observation === "ai");

/**
 * Källorna för en observation som coachen sparar (coach.assessmentSave): är texten exakt AI-utkastets (coachen tog utkastet eller lät
 * det ifyllda stå kvar) gäller utkastets källor – annars är texten coachens egen och har inga källor.
 */
export function observationSourcesFor(a: Pick<AreaAssessment, "observation" | "aiObservationDraft">): string[] | null {
  const d = a.aiObservationDraft;
  if (!d || d.noEvidence) return null;
  const obs = (a.observation ?? "").trim();
  if (!obs) return null;
  return obs === d.text.trim() ? [...d.sources] : null;
}
