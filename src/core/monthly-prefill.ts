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
export type AiMonthlyDraft = { areas: Record<string, AiAreaDraft>; summary: string | null; plan: string | null };
/** Det som AI-utkastet skrev in (revisionsloggen assessment.ai_applied – bara områdenas nycklar och antal). */
export type AiApplied = { observations: string[]; levels: string[]; summary: boolean; plan: boolean };
export const aiAppliedCount = (a: AiApplied): number => a.observations.length + a.levels.length + (a.summary ? 1 : 0) + (a.plan ? 1 : 0);

/**
 * Är nivån coachens val (eget val eller godtaget AI-förslag – inte en nivå som AI-utkastet fyllt i) på en nivå där observationen
 * behövs som belägg?
 */
const coachChoseLevel = (a: Pick<AreaAssessment, "level" | "levelSource">, mark: AreaPrefill): boolean => {
  const s = levelSourceOf(a);
  return (s === "coach" || (s === "ai" && mark.level !== "ai")) && (a.level ?? 0) >= 1;
};

/** Har området ett kontrollerat nivåförslag (förslaget och citatet)? Då försvinner utkastets text aldrig i städningen (servedDraftText). */
export const hasVerifiedSuggestion = (a: Partial<Pick<AreaAssessment, "aiLevelSuggestion" | "aiLevelEvidence">> | null | undefined): boolean =>
  a?.aiLevelSuggestion != null && a.aiLevelSuggestion >= 1 && !!a.aiLevelEvidence;

/**
 * Städningen som sidan gör när den visar ett lagrat utkast (servedDraftText i AI-porten): dagarna ur utkastets egna källor, och
 * keepForLevel när området har ett kontrollerat nivåförslag. Samma funktion i sidan, coachens sparning, jobbet och rapporterna, så att
 * AI:s text alltid känns igen.
 */
export type ServedText = (text: string, sources?: readonly string[] | null, keepForLevel?: boolean) => string;

/**
 * AI-utkastet in i en månadsbedömning som inte är godkänd (Karims beslut 2026-10-22 och 2026-12-02 a). Ren funktion – samma regel i
 * jobbet, testdatat och testerna. Idempotent: samma utkast en gång till ändrar ingenting.
 *   utkasten       aiObservationDraft, aiLevelSuggestion och aiLevelEvidence ersätts alltid med det nya utkastets
 *   observationen  AI:s text skrivs in, med källorna (observationSources) och märkningen MonthlyPrefill.areas[k].observation "ai",
 *                  där observationen fortfarande är AI:s att skriva: tom, den automatiska texten eller exakt förra AI-utkastets
 *                  text (coachen har inte ändrat den). Coachens egen text rörs aldrig. Ett område utan belägg (noEvidence) får
 *                  ingen text; stod förra utkastets ifyllda text kvar oförändrad och märkt blir observationen den automatiska
 *                  igen – utom när coachen själv valt en nivå från 1 (observationen är då coachens belägg och står kvar).
 *                  Under en nivå som coachen valt eller godtagit själv (från 1) står förra utkastets text kvar – den är coachens
 *                  belägg för nivån och får bara den lätta städningen (light: parenteser och "enligt <källa>", aldrig en mening –
 *                  granskningen efter Karims beslut 2026-12-02, fynd 7).
 *   nivån          AI:s kontrollerade förslag (1–3 med citat) skrivs in (levelSource "ai", märkningen
 *                  MonthlyPrefill.areas[k].level "ai") där både nivån och observationen fortfarande är AI:s: nivån automatisk (0,
 *                  "auto") eller ett tidigare ifyllt AI-förslag (märkt), och observationen inte coachens egen text. Har det nya
 *                  utkastet inget förslag blir en sådan nivå automatisk 0 igen. Coachens val och ett förslag som coachen godtog själv
 *                  ("Godta", ingen märkning) rörs aldrig. En AI-nivå som står kvar (godtagen, eller ifylld med coachens text bredvid)
 *                  behåller sitt förslag och citat när det nya utkastet föreslår något annat eller inget: en nivå från AI har alltid
 *                  aiLevelSuggestion = nivån och ett citat. Samlad status, avslutsorsak och resultat finns inte här.
 *   sammanfattningen och planens planerade aktiviteter: bara där de fortfarande är förifyllda eller tomma (märkta "ai"); ett
 *                  äldre AI-utkast som står kvar oförändrat (märkt "ai") städas från källhänvisningar
 * visible = något som coachen ser i formuläret ändrades: raden får en ny version, så att ett öppet formulär inte skriver över
 * utkastet utan att veta om det. applied = det som skrevs in (revisionsloggen).
 */
export function applyAiDraft(
  ma: MonthlyAssessment,
  plan: PlanFields | null,
  d: AiMonthlyDraft,
  /**
   * clean: städningen av källhänvisningar (stripSourceRefs i AI-porten, Karims beslut 2026-12-02 d). Används på AI-text som står kvar
   * oförändrad från ett äldre utkast (observationen som fortfarande är förra utkastets text, sammanfattningen märkt "ai") när det nya
   * utkastet inte ersätter den – så att en ny körning aldrig lämnar kvar "(9 nov)" eller "enligt anteckningen". Coachens text rörs aldrig.
   */
  /**
   * light: den lätta städningen (stripSourceRefsLight) – för text under en nivå som coachen valt eller godtagit.
   * served: städningen som sidan gör när den visar ett lagrat utkast (servedDraftText med utkastets källor) – en observation som coachen
   * tog med Godta eller Använd är då utkastets städade text och räknas fortfarande som förra utkastets text.
   */
  opts: { clean?: (text: string) => string; light?: (text: string) => string; served?: ServedText } = {},
): { ma: MonthlyAssessment; plan: PlanFields | null; visible: boolean; applied: AiApplied } {
  const kept = (fn: ((text: string) => string) | undefined, t: string): string | null => {
    if (!fn) return null;
    const c = fn(t).trim();
    return c && c !== t.trim() ? c : null;
  };
  const cleanKept = (t: string) => kept(opts.clean, t);
  const areas: Record<string, AreaAssessment> = { ...ma.areas };
  const marks: MonthlyPrefill = { ...ma.prefill, ...(ma.prefill.plan ? { plan: { ...ma.prefill.plan } } : {}) };
  const areaMarks: Record<string, AreaPrefill> = Object.fromEntries(Object.entries(ma.prefill.areas ?? {}).map(([k, m]) => [k, { ...m }]));
  const applied: AiApplied = { observations: [], levels: [], summary: false, plan: false };
  let visible = false;
  for (const [k, a] of Object.entries(d.areas)) {
    const cur = areas[k] ?? autoArea();
    const prev = cur.aiObservationDraft && !cur.aiObservationDraft.noEvidence ? cur.aiObservationDraft.text.trim() : null;
    const suggestion = a.observation.noEvidence ? null : a.suggestion;
    const next: AreaAssessment = { ...cur, aiObservationDraft: a.observation, aiLevelSuggestion: suggestion?.level ?? null, aiLevelEvidence: suggestion?.evidence ?? null };
    const mark: AreaPrefill = { ...(areaMarks[k] ?? {}) };
    const obs = (cur.observation ?? "").trim();
    const obsAuto = !obs || isAutoObservation(obs);
    // Förra AI-utkastets text, som den lagrades eller som sidan visade den (städad – coachen kan ha tagit den med Godta eller Använd).
    const obsIsPrev = prev != null && (obs === prev || (!!opts.served && obs === opts.served(prev, cur.aiObservationDraft?.sources, hasVerifiedSuggestion(cur)).trim()));
    // Observationen är AI:s att skriva: tom, den automatiska texten, eller exakt förra AI-utkastets text (coachen har inte ändrat den)
    // – men aldrig texten under en nivå som coachen valt eller godtagit själv (från 1): den är då coachens belägg för nivån.
    const aiOwnsObservation = obsAuto || (obsIsPrev && !coachChoseLevel(cur, mark));
    const text = a.observation.text.trim();
    const hasText = !a.observation.noEvidence && !!text;
    if (hasText && aiOwnsObservation) {
      if (obs !== text) {
        next.observation = text;
        mark.observation = "ai";
        applied.observations.push(k);
        visible = true;
      }
      next.observationSources = [...a.observation.sources];
    } else if (!hasText && mark.observation === "ai" && aiOwnsObservation && !obsAuto) {
      // Förra utkastets ifyllda text står kvar oförändrad men det nya utkastet saknar belägg: den automatiska texten igen.
      next.observation = AUTO_OBSERVATION;
      next.observationSources = null;
      delete mark.observation;
      visible = true;
    } else if (obsIsPrev) {
      // Förra utkastets text står kvar (coachen har valt eller godtagit nivån själv, eller det nya utkastet ersätter den inte):
      // städad från källhänvisningar. Under coachens nivå är texten coachens belägg: bara den lätta städningen – aldrig en mening
      // (fynd 7), så att det coachen gått igenom inte ändras tyst.
      const c = coachChoseLevel(cur, mark) ? kept(opts.light, obs) : cleanKept(obs);
      if (c) {
        next.observation = c;
        visible = true;
      }
    }
    // Nivån (Karims beslut 2026-12-02): AI:s kontrollerade förslag där nivån fortfarande är AI:s – automatisk (0) eller ett tidigare
    // ifyllt förslag (märkt) – och bara så länge observationen också är AI:s: har coachen skrivit egen text i området fyller AI aldrig
    // i nivån bredvid den.
    const src = levelSourceOf(cur);
    const aiOwnsLevel = aiOwnsObservation && (src == null || src === "auto" || (src === "ai" && mark.level === "ai"));
    if (aiOwnsLevel) {
      if (suggestion && suggestion.level >= 1) {
        if (cur.level !== suggestion.level || src !== "ai") {
          next.level = suggestion.level;
          next.levelSource = "ai";
          applied.levels.push(k);
          visible = true;
        }
        mark.level = "ai";
      } else if (mark.level === "ai") {
        // Det nya utkastet har inget förslag: den automatiska nivån igen.
        next.level = 0;
        next.levelSource = "auto";
        delete mark.level;
        visible = true;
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
  const aiSummary = d.summary?.trim();
  if (aiSummary && (marks.summary || !summary.trim()) && summary !== aiSummary) {
    summary = aiSummary;
    marks.summary = "ai";
    applied.summary = true;
    visible = true;
  } else if (marks.summary === "ai") {
    // Ett äldre AI-utkast till sammanfattningen står kvar oförändrat: städat från källhänvisningar.
    const c = cleanKept(summary);
    if (c) {
      summary = c;
      visible = true;
    }
  }
  let nextPlan = plan;
  const aiPlan = d.plan?.trim();
  if (plan && aiPlan && (marks.plan?.plannedActivities || !plan.plannedActivities.trim()) && plan.plannedActivities !== aiPlan) {
    nextPlan = { ...plan, plannedActivities: aiPlan };
    marks.plan = { ...marks.plan, plannedActivities: "ai" };
    applied.plan = true;
    visible = true;
  } else if (plan && marks.plan?.plannedActivities === "ai") {
    // Ett äldre AI-utkast till planen står kvar oförändrat: städat från källhänvisningar (som sammanfattningen).
    const c = cleanKept(plan.plannedActivities);
    if (c) {
      nextPlan = { ...plan, plannedActivities: c };
      visible = true;
    }
  }
  return { ma: { ...ma, areas, summary, prefill: marks }, plan: nextPlan, visible, applied };
}

/**
 * Samtycket till AI återkallat eller avböjt (granskningen av Karims beslut 2026-12-02): det som AI-utkastet fyllde i i områdena och
 * som coachen inte rört (märkt "ai") blir automatiskt igen – nivån 0 "auto" och observationen "Ingen förändring noterad denna månad."
 * utan källor. Coachens val, coachens text och en godkänd bedömning rörs aldrig. Ren funktion: samma regel i coach.consentSet och
 * testerna. levels och observations = områdenas nycklar (revisionsloggen assessment.ai_reverted).
 */
export function revertAiFill(ma: MonthlyAssessment): { ma: MonthlyAssessment; levels: string[]; observations: string[] } {
  const levels: string[] = [];
  const observations: string[] = [];
  if (ma.status === "approved" || !ma.prefill.areas) return { ma, levels, observations };
  const areas: Record<string, AreaAssessment> = { ...ma.areas };
  const marks: Record<string, AreaPrefill> = {};
  for (const [k, m] of Object.entries(ma.prefill.areas)) {
    const a = areas[k];
    const kept: AreaPrefill = { ...m };
    if (a && m.level === "ai") {
      if (levelSourceOf(a) === "ai") {
        areas[k] = { ...areas[k], level: 0, levelSource: "auto" };
        levels.push(k);
      }
      delete kept.level;
    }
    if (a && m.observation === "ai") {
      areas[k] = { ...areas[k], observation: AUTO_OBSERVATION, observationSources: null };
      observations.push(k);
      delete kept.observation;
    }
    if (Object.keys(kept).length) marks[k] = kept;
  }
  const prefill: MonthlyPrefill = { ...ma.prefill };
  if (Object.keys(marks).length) prefill.areas = marks;
  else delete prefill.areas;
  return { ma: { ...ma, areas, prefill }, levels, observations };
}

/**
 * Är observationen AI-utkastets text? Märkt "ai" (ifylld av jobbet), med källor (coachen tog utkastet – observationSourcesFor) eller
 * exakt det lagrade utkastets text (den äldre koden: Godta eller Använd tog utkastet utan märkning och utan källor). Den automatiska
 * texten och coachens egen text är det aldrig.
 */
export function isAiObservation(a: Pick<AreaAssessment, "observation" | "observationSources" | "aiObservationDraft">, mark?: AreaPrefill): boolean {
  const obs = (a.observation ?? "").trim();
  if (!obs || isAutoObservation(obs)) return false;
  if (mark?.observation === "ai" || (a.observationSources?.length ?? 0) > 0) return true;
  const d = a.aiObservationDraft;
  return !!d && !d.noEvidence && obs === d.text.trim();
}

/**
 * Städningen av lagrad text (cleanStoredAiText). full: den hela (stripSourceRefs med dagarna i utkastets egna källor – sources). light:
 * den lätta (stripSourceRefsLight – bara parenteser och "enligt <källa>", tömmer aldrig något).
 */
export type StoredTextCleaners = { full: (text: string, sources?: readonly string[] | null) => string; light: (text: string) => string };

/** Källorna i alla utkast i bedömningen ("Mötesrapport 24 nov", "Anteckning 9 nov") – dagarna för sammanfattningen och planen. */
export function draftSourceLabels(ma: Pick<MonthlyAssessment, "areas">): string[] {
  const out = new Set<string>();
  for (const a of Object.values(ma.areas)) {
    for (const s of a?.aiObservationDraft?.sources ?? []) out.add(s);
    for (const s of a?.observationSources ?? []) out.add(s);
    if (a?.aiLevelEvidence?.source) out.add(a.aiLevelEvidence.source);
  }
  return [...out];
}

/**
 * Lagrad AI-text städad från källhänvisningar (granskningen efter Karims beslut 2026-12-02, fynd 1, 6 och 7). Utkast som skrevs före
 * städningen – eller före de senaste reglerna – kan ha tagits in i bedömningen med "(9 nov)" eller "Vid mötet den 24 november …" kvar:
 * med Godta eller Använd i den äldre koden, eller ifyllda och märkta. Den här funktionen städar det som är AI:s text:
 *   observationen   AI-utkastets text (isAiObservation)
 *   sammanfattningen märkt "ai" eller exakt det lagrade utkastet (aiSummaryDraft)
 *   planen          planerade aktiviteter märkta "ai" (en plan som togs med Använd i den äldre koden går inte att känna igen i raden)
 * Vilken städning:
 *   den lätta       i kommunens rapport (opts.report), i en godkänd bedömning och för en observation under en nivå (1–3 – coachens val,
 *                   ett godtaget eller ett ifyllt förslag): texten är nivåns belägg och det coachen gått igenom. Bara parenteser och
 *                   "enligt <källa>" – aldrig en mening, aldrig tom (fynd 1 och 7).
 *   den hela        annars (sidan och coachens sparning, en bedömning som inte är godkänd och en observation på nivå 0): det coachen
 *                   ser innan hen godkänner. Blir ingen observation kvar blir den den automatiska texten utan källor.
 * Coachens egen text, nivåerna, märkningen i övrigt och raden i databasen rörs inte – anroparen bestämmer vad som sparas. Samma
 * funktion i månadsbedömningen (sidan och coachens sparning) och i kommunens rapporter (rapporter/model.ts). changed = något städades.
 */
export function cleanStoredAiText<P extends Pick<MonthlyPlan, "plannedActivities">>(
  ma: MonthlyAssessment,
  plan: P | null,
  cleaners: StoredTextCleaners,
  opts: { report?: boolean } = {},
): { ma: MonthlyAssessment; plan: P | null; changed: boolean } {
  const lightOnly = !!opts.report || ma.status === "approved";
  const marks = ma.prefill ?? {};
  let changed = false;
  const areaMarks: Record<string, AreaPrefill> = Object.fromEntries(Object.entries(marks.areas ?? {}).map(([k, m]) => [k, { ...m }]));
  const areas: Record<string, AreaAssessment> = { ...ma.areas };
  for (const [k, a] of Object.entries(ma.areas)) {
    if (!a || !isAiObservation(a, areaMarks[k])) continue;
    const obs = (a.observation ?? "").trim();
    const light = lightOnly || (a.level ?? 0) >= 1;
    const c = (light ? cleaners.light(obs) : cleaners.full(obs, a.observationSources?.length ? a.observationSources : a.aiObservationDraft?.sources)).trim();
    if (c === obs) continue;
    changed = true;
    if (c) areas[k] = { ...a, observation: c };
    else {
      areas[k] = { ...a, observation: AUTO_OBSERVATION, observationSources: null };
      if (areaMarks[k]) {
        delete areaMarks[k].observation;
        if (!Object.keys(areaMarks[k]).length) delete areaMarks[k];
      }
    }
  }
  const out: MonthlyPrefill = { ...marks, ...(marks.plan ? { plan: { ...marks.plan } } : {}) };
  if (Object.keys(areaMarks).length) out.areas = areaMarks;
  else delete out.areas;
  const labels = lightOnly ? [] : draftSourceLabels(ma);
  const cleanText = (t: string) => (lightOnly ? cleaners.light(t) : cleaners.full(t, labels)).trim();
  let summary = ma.summary ?? "";
  const draft = ma.aiSummaryDraft?.trim();
  if (summary.trim() && (marks.summary === "ai" || (!!draft && summary.trim() === draft))) {
    const c = cleanText(summary.trim());
    if (c !== summary.trim()) {
      changed = true;
      summary = c;
      if (!c) delete out.summary;
    }
  }
  let nextPlan = plan;
  if (plan && marks.plan?.plannedActivities === "ai" && plan.plannedActivities.trim()) {
    const c = cleanText(plan.plannedActivities.trim());
    if (c !== plan.plannedActivities.trim()) {
      changed = true;
      nextPlan = { ...plan, plannedActivities: c };
      if (!c && out.plan) {
        delete out.plan.plannedActivities;
        if (!Object.keys(out.plan).length) delete out.plan;
      }
    }
  }
  if (!changed) return { ma, plan, changed };
  return { ma: { ...ma, areas, summary, prefill: out }, plan: nextPlan, changed };
}

/** Finns det kvar något i områdena som AI-utkastet fyllt i och som coachen inte rört (märkt "ai")? */
export const hasAiFilledAreas = (marks: MonthlyPrefill): boolean => Object.values(marks.areas ?? {}).some((m) => m.level === "ai" || m.observation === "ai");

/**
 * Källorna för en observation som coachen sparar (coach.assessmentSave): är texten AI-utkastets (coachen tog utkastet eller lät det
 * ifyllda stå kvar) gäller utkastets källor – annars är texten coachens egen och har inga källor.
 */
export function observationSourcesFor(
  a: Pick<AreaAssessment, "observation" | "aiObservationDraft"> & Partial<Pick<AreaAssessment, "aiLevelSuggestion" | "aiLevelEvidence">>,
  /** served: städningen som sidan gör när den visar utkastet (med utkastets källor) – coachen tog då den städade texten. */
  served?: ServedText,
): string[] | null {
  const d = a.aiObservationDraft;
  if (!d || d.noEvidence) return null;
  const obs = (a.observation ?? "").trim();
  if (!obs) return null;
  return obs === d.text.trim() || (!!served && obs === served(d.text, d.sources, hasVerifiedSuggestion(a)).trim()) ? [...d.sources] : null;
}
