// Kontrollen före det automatiska godkännandet av månadsbedömningen (Karims beslut 2026-12-03). Ren funktion utan I/O – samma regel i
// jobbet (src/features/coach/auto-approve.ts), på sidan Månadsbedömning (märkningen "kontrollera", draftNeedsReview) och i testerna.
//
// Det automatiska godkännandet har exakt coachens godkännandes följder, så det stoppas av samma kontroller som coachens godkännande
// (assessmentSave i src/features/coach/handlers.ts) – och dessutom av kontrollerna av texten som kommunen ser, eftersom ingen
// människa läser den före kommunen:
//   overall_status       samlad status saknas – AI sätter den aldrig (CLAUDE.md punkt 5)
//   incomplete           ett område saknar observation från avtalets nivå (missingAreas, som coachens godkännande)
//   ai_without_consent   AI-ifylld text står kvar utan samtycke till AI – återställningen (revertAiFill) väntar (som coachens
//                        godkännande, ai_without_consent)
//   source_refs          en observation, sammanfattningen eller planens planerade aktiviteter hänvisar till underlaget (hasSourceRefs).
//                        Sammanfattningen ur godkända uppgifter (märkt "rules", appens egen text – närvaron, antalet godkända
//                        mötesrapporter och senaste veckomålet) prövas inte: den är regelns text och ingen hänvisning till innehållet
//   needs_review         AI-text som är märkt "kontrollera" (needsReview – texten är exakt utkastets) står kvar i en observation,
//                        sammanfattningen eller planens planerade aktiviteter
//   evidence             en nivå som AI fyllt i (prefill.areas[k].level "ai", nivå 1–3) har inte längre sitt citat ordagrant i en godkänd
//                        mötesrapport eller anteckning i månaden (quoteInSources – samma jämförelse som verifyLevelSuggestion). Anteckningen
//                        kan ha ändrats eller tagits bort efter utkastet (granskningen 2026-12-03); förut såg coachen Källor och citatet
//                        före godkännandet
// Hänvisningar prövas med månadens underlag (sources: de godkända mötesrapporternas och anteckningarnas dagar), som när AI-utkastet
// skrivs – "… CV – 9 nov." är en hänvisning när en anteckning är från 9 november (granskningen 2026-12-03).
//   pnr                  ett personnummer i text som kommunen ser (looksLikePnr)
//   sensitive            ett känsligt ord i text som kommunen ser (src/core/sensitive-words.ts – samordnarens standard, öppen för
//                        Karim)
// Texten som kommunen ser = månadsrapportens avsnitt 4, 7 och 8 (src/features/rapporter/model.ts): observationen och nästa steg i
// varje område (de valfria bara med nivå), sammanfattningen och planens mål 1, mål 2 och planerade aktiviteter. Ett AI-utkast som inte
// är ifyllt (förslaget i rutan) är inte text som kommunen ser och stoppar inget.
import { HOLD_REASONS, type HoldReason } from "@/core/auto-approve";
import type { OperationalConfig } from "@/core/config";
import { hasAiFilled, isAutoObservation, missingAreas, withAutoAreas, type PlanFields } from "@/core/monthly-prefill";
import { hasSensitiveWords } from "@/core/sensitive-words";
import type { MonthKey } from "@/core/time";
import { looksLikePnr } from "@/core/validation";
import type { MonthlyAssessment } from "@/data/schema";
import { hasSourceRefs, quoteInSources, type ApprovedCheckIn, type DraftNote, type SourceRefContext } from "./ai-port";

/** Ett AI-utkast som det skrevs (texten och märkningen). */
export type DraftMark = { text: string; noEvidence?: boolean; needsReview?: boolean };

/** Månadens underlag för kontrollen: de godkända mötesrapporterna och anteckningarna (dagarna och texten, som AI-utkastet fick dem). */
export type HoldSources = { checkIns: readonly Pick<ApprovedCheckIn, "heldAt" | "note">[]; notes: readonly Pick<DraftNote, "date" | "text">[] };

/**
 * Är utkastet märkt "kontrollera"? Märkt när det skrevs (needsReview) eller – för ett utkast från före märkningen – samma kontroll nu
 * (hasSourceRefs, bara läsning, med källornas dagar när de finns). Samma regel som sidan Månadsbedömning.
 */
export const draftNeedsReview = (d: DraftMark | null | undefined, month: MonthKey, sources?: Omit<SourceRefContext, "month">): boolean =>
  !!d && !d.noEvidence && (d.needsReview === true || hasSourceRefs(d.text, { ...sources, month }));

export type HoldInput = {
  ma: Pick<MonthlyAssessment, "month" | "areas" | "summary" | "overallStatus" | "prefill">;
  plan: PlanFields | null;
  progression: Pick<OperationalConfig["progression"], "areas" | "optionalAreas" | "observationRequiredFromLevel">;
  /** Registrerat samtycke till AI och inga skyddade personuppgifter (aiAllowed i src/core/cases.ts). */
  aiAllowed: boolean;
  /** Senaste AI-körningens utkast till sammanfattningen och planen (ai_runs.output) – för märkningen needsReview. */
  draft?: { summary?: DraftMark | null; plan?: DraftMark | null } | null;
  /**
   * Månadens godkända mötesrapporter och anteckningar (inte borttagna, inte de interna). Källornas dagar för hänvisningarna och
   * texten för nivåernas citat. Saknas de har en nivå som AI fyllt i inget belägg (evidence).
   */
  sources?: HoldSources | null;
};

const same = (a: string | null | undefined, b: string | null | undefined) => !!(a ?? "").trim() && (a ?? "").trim() === (b ?? "").trim();

/** Orsakerna att inte godkänna automatiskt, i den fasta ordningen (HOLD_REASONS). Tom lista = bedömningen godkänns. */
export function autoApproveHolds(i: HoldInput): HoldReason[] {
  const { ma, plan, progression: p } = i;
  const month = ma.month;
  const out = new Set<HoldReason>();
  const areas = withAutoAreas(ma.areas, p.areas);
  if (!ma.overallStatus) out.add("overall_status");
  if (missingAreas(areas, p.areas, p.observationRequiredFromLevel).length) out.add("incomplete");
  if (!i.aiAllowed && hasAiFilled(ma.prefill ?? {})) out.add("ai_without_consent");

  // Text som kommunen ser (månadsrapportens avsnitt 4, 7 och 8).
  const keys = [...p.areas, ...p.optionalAreas.filter((k) => areas[k]?.level != null)];
  const observations = keys.map((k) => areas[k]).filter((a) => !!a && !!(a.observation ?? "").trim() && !isAutoObservation(a.observation));
  const nextSteps = keys.map((k) => areas[k]?.nextStep ?? "").filter((x) => !!x.trim());
  const summary = ma.summary ?? "";
  const planned = plan?.plannedActivities ?? "";
  const all = [...observations.map((a) => a.observation), ...nextSteps, summary, plan?.goal1 ?? "", plan?.goal2 ?? "", planned].filter((x) => !!x.trim());

  // Hänvisningar till underlaget: AI-texten och den som coachen skrivit – inte regelns sammanfattning (märkt "rules"). Med källornas
  // dagar, som när AI-utkastet skrivs.
  const src = { checkIns: i.sources?.checkIns ?? [], notes: i.sources?.notes ?? [] };
  const refTexts = [...observations.map((a) => a.observation), ...(ma.prefill?.summary === "rules" ? [] : [summary]), planned];
  if (refTexts.some((t) => !!t.trim() && hasSourceRefs(t, { month, ...src }))) out.add("source_refs");

  // Märkt "kontrollera": texten är exakt ett utkast som hänvisar till underlaget.
  const review =
    observations.some((a) => !!a.aiObservationDraft && same(a.observation, a.aiObservationDraft.text) && draftNeedsReview(a.aiObservationDraft, month, src)) ||
    (!!i.draft?.summary && same(summary, i.draft.summary.text) && draftNeedsReview(i.draft.summary, month, src)) ||
    (!!i.draft?.plan && same(planned, i.draft.plan.text) && draftNeedsReview(i.draft.plan, month, src));
  if (review) out.add("needs_review");

  // En nivå som AI fyllt i (1–3) står bara med sitt citat ordagrant i månadens underlag – en ändrad eller borttagen anteckning lämnar den
  // utan belägg. Alla områden med en AI-nivå (också de valfria): nivån syns i kommunens progression.
  const aiLevels = Object.entries(ma.prefill?.areas ?? {}).filter(([k, m]) => m.level === "ai" && (areas[k]?.level ?? 0) >= 1).map(([k]) => areas[k]);
  if (aiLevels.some((a) => !a?.aiLevelEvidence || !quoteInSources(a.aiLevelEvidence.quote, src))) out.add("evidence");

  if (all.some((t) => looksLikePnr(t))) out.add("pnr");
  if (all.some((t) => hasSensitiveWords(t))) out.add("sensitive");
  return HOLD_REASONS.filter((r) => out.has(r));
}
