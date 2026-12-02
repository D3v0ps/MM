// Porten till AI-stödet (SPEC §8.3, docs/PLAN-ROST.md). Hanterare och jobb når AI bara via ctx.ai – aldrig en leverantör
// direkt (CLAUDE.md: AI bara via adaptern). Isomorf: typer, zod-scheman och hjälpare används av båda körlägena.
//   Minnesläget (prototypen, utveckling, e2e): simulerad AI (createSimulatedAi i ai-sim.ts) – deterministisk.
//   Supabase-läget: leverantören i MM_AI_PROVIDER – vertex (Gemini via Vertex AI EU, src/server/ai) eller simulated.
//
// Stegen: transcribe (ljud -> transkript med tidpunkter) -> extract (transkript -> formulärets fält med belägg) och
// draft (bara GODKÄNDA uppgifter och coachernas anteckningar -> utkast med källor), translate (deltagarens språk -> svenska).
// Varje anrop returnerar { value, run }: run är det som sparas i ai_runs (leverantör, modell, tid, token, kostnad).
// Varje körning sparas i ai_runs (aiRunRow nedan) och varje beslut i ai_field_decisions – av hanteraren eller jobbet.
//
// Regler (CLAUDE.md punkt 5–8): AI fyller i – människan godkänner. AI sätter aldrig samlad status, avslutsorsak eller resultat,
// placerar aldrig någon i en nivå och godkänner aldrig – därför finns inga sådana fält i schemana (strictObject: ett svar med t.ex.
// overallStatus underkänns).
// Undantag (Karims beslut 2026-10-22, automatisk månadsbedömning): utkastet per progressionsområde (monthly_area) får FÖRESLÅ
// progressionsnivå 1–3 – bara med ett ordagrant citat ur en källa i underlaget (levelSuggestion). Citatet kontrolleras på
// servern mot underlaget (verifyLevelSuggestion) och förslaget slängs om citatet inte finns där. Sedan Karims beslut 2026-12-02
// fyller jobbet i ett kontrollerat förslag i nivån automatiskt, märkt och loggat (applyAiDraft i src/core/monthly-prefill.ts) –
// coachen går igenom, ändrar och godkänner. Modellen sätter själv aldrig något: den svarar bara med förslag i schemat.
// Belägg = kort citat + tidpunkt i sekunder; saknas belägg: "Framgår inte" (noEvidence). Aldrig AI för skyddade
// personuppgifter, aldrig coachens inspelning utan samtycke (recordingBlock). Rapporter byggs bara av godkända uppgifter
// (DraftInput tar bara godkända avstämningar – assertApprovedInput).
// Karims beslut 2026-12-02: utkastens text går till kommunens månadsrapport och får aldrig visa varifrån den kommer – inga datum
// för anteckningar eller mötesrapporter, inga "enligt anteckningen", inga citat ur anteckningarna (stripSourceRefs, på servern
// oavsett leverantör). Källorna står bara i sources/sourceIds – internt. Den godkända kartläggningen är underlag för text och plan
// (DraftInput.intake, bara med samtycke) men aldrig belägg för en nivå (verifyLevelSuggestion).
import { z } from "zod";
import { ApiError, type Ctx } from "@/api/server";
import { recordingEnabled, type ContractConfig, type RecordingKind } from "@/core/config";
import { dayOf, fmtDateShort, monthKey, type LocalDate, type LocalDateTime, type MonthKey } from "@/core/time";
import { looksLikePnr, PNR_SCRUBBED, scrubPnr } from "@/core/validation";
import type { StoredTextCleaners } from "@/core/monthly-prefill";
import {
  CASE_NOTE_KINDS, CASE_NOTE_MAX, EMPLOYER_CONTACT_COUNTS, GOAL_STATUSES,
  type AiConsentStatus, type AiLevelEvidence, type AiRun, type AiRunKind, type AiRunStatus, type AttendanceStatus, type CaseNote, type CaseNoteKind, type CheckIn,
  type EmployerContacts, type GoalStatus, type IntakeAssessment, type Person, type ProgressLevel, type TranscriptLine,
} from "@/data/schema";
import type { AiFieldSuggestion, CheckInSuggestions } from "./ai-types";
import type { AudioRef } from "./audio-port";

export type { AiFieldSuggestion, CheckInSuggestions };

// ---------------------------------------------------------------- Körningens mätvärden (ai_runs)
/** Det som sparas i ai_runs för ett anrop (SPEC §8.5: tid, token, kostnad). */
export type AiRunMeta = {
  /** T.ex. "vertex_eu" eller "simulated". */
  provider: string;
  /** Modellen (MM_AI_MODEL), t.ex. "gemini-…-flash", eller "simulerad". */
  model: string;
  latencyMs: number;
  tokensIn: number | null;
  tokensOut: number | null;
  /** Ljudets längd i sekunder (transcribe), annars null. */
  audioSeconds: number | null;
  /** Kostnad i öre (uppskattad från leverantörens prislista). */
  costOre: number;
};
/** Svaret från ett anrop: värdet och körningens mätvärden. */
export type AiResult<T> = { value: T; run: AiRunMeta };

// ---------------------------------------------------------------- transcribe
export type TranscriptSegment = {
  /** Sekunder från inspelningens början. */
  start: number;
  end: number;
  text: string;
  /** Talare om den går att avgöra ("Coach", "Deltagare"), annars null. */
  speaker?: string | null;
};
/** Transkriptet. language = språket som talades (ISO 639-1). Råtranskript raderas när avstämningen godkänts, senast efter 30 dagar. */
export type Transcript = { text: string; segments: TranscriptSegment[]; language: string };
/** Ljudet till transcribe: referensen från ctx.audio (read ger även bytes). */
export type AudioInput = AudioRef & { bytes?: Uint8Array | null };

export const TranscriptSchema = z.strictObject({
  text: z.string(),
  segments: z.array(
    z.strictObject({ start: z.number().min(0), end: z.number().min(0), text: z.string(), speaker: z.string().nullable().optional() })
      .refine((s) => s.end >= s.start, "Segmentet slutar före det börjar"),
  ),
  language: z.string().regex(/^[a-z]{2}$/),
}) satisfies z.ZodType<Transcript>;

// ---------------------------------------------------------------- extract
/** Varje fält som förslag med belägg (citat + tidpunkt), eller "Framgår inte" (noEvidence, value null). */
export type WithEvidence<T> = { [K in keyof T]: AiFieldSuggestion<T[K]> };
/** Fälten AI får föreslå i veckoavstämningen. Samlad status finns inte (CLAUDE.md punkt 5). */
export type CheckInExtract = {
  /** Kort kommentar om närvaron ur samtalet (dagar, frånvaro och skäl, anmäld i förväg, vad som bestämts). Aldrig närvarostatus. */
  attendanceComment: string;
  goalStatus: GoalStatus;
  nextGoal: string;
  phase: number;
  activitiesDone: string[];
  employerContacts: EmployerContacts;
  obstacles: string[];
  note: string;
};
/** Formulären som extract fyller i: nyckel -> värdena med belägg. */
export type ExtractSchemas = { check_in: WithEvidence<CheckInExtract> };
export type ExtractSchemaKey = keyof ExtractSchemas;

/** Belägget: med belägg ett citat, utan belägg "Framgår inte" (noEvidence) och inget värde. */
const evidenceRule = (x: { value?: unknown; quote: string; noEvidence?: boolean }) => (x.noEvidence ? x.value === null : x.quote.trim().length > 0);
const evidence = <S extends z.ZodType>(value: S) =>
  z.strictObject({ value: z.nullable(value), quote: z.string(), t: z.number().min(0).nullable(), noEvidence: z.boolean().optional() })
    .refine(evidenceRule, "Förslag utan belägg ska vara \"Framgår inte\" (noEvidence, inget värde)");

/** Veckoavstämningens förslag (samma form som CheckInSuggestions i ai-types.ts). Strikt: inga andra fält, t.ex. samlad status. */
export const CheckInExtractSchema = z.strictObject({
  attendanceComment: evidence(z.string()),
  goalStatus: evidence(z.enum(GOAL_STATUSES)),
  nextGoal: evidence(z.string()),
  phase: evidence(z.int().min(1)),
  activitiesDone: evidence(z.array(z.string())),
  employerContacts: evidence(z.strictObject({ count: z.enum(EMPLOYER_CONTACT_COUNTS).nullable(), types: z.array(z.string()) })),
  obstacles: evidence(z.array(z.string())),
  note: evidence(z.string()),
});
/** zod-schemat per formulär: validera ALLA svar från leverantören – ogiltiga svar sparas som fel och visas aldrig (SPEC §8.3). */
export const EXTRACT_SCHEMAS: { [K in ExtractSchemaKey]: z.ZodType<ExtractSchemas[K]> } = { check_in: CheckInExtractSchema };

// Kompileringskontroll: extract-svaret för avstämningen är exakt förslagen som veckoavstämningen redan visar.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const checkInShapeMatches: Same<ExtractSchemas["check_in"], CheckInSuggestions> = true;
void checkInShapeMatches;

/** Kärnan i instruktionerna till modellen (SPEC §8.3), på svenska. */
export const AI_CORE_INSTRUCTIONS = [
  "Du är ett dokumentationsstöd åt en jobbcoach. Du fattar inga beslut och bedömer inte personen.",
  "Skriv sakligt, respektfullt och funktionellt. Inga diagnoser, inga gissningar, inga värderande ord om personlighet.",
  "Varje uppgift ska ha ett belägg: kort citat och tidpunkt. Finns inget belägg skriver du \"Framgår inte\".",
  "Hälsa och liknande återges bara funktionellt och bara när det behövs för uppdraget (\"behöver instruktioner i skrift\", inte diagnosen).",
  "Svara endast med JSON enligt schemat.",
].join("\n");
/** Instruktionerna per formulär (standard i extract). */
export const EXTRACT_INSTRUCTIONS: Record<ExtractSchemaKey, string> = {
  check_in: [
    AI_CORE_INSTRUCTIONS,
    "Fyll i veckoavstämningen från samtalet mellan coach och deltagare: en kort kommentar om närvaron, veckomålet (yes, partly eller no), nästa veckas mål,",
    "fas (bara om den nämns), genomförda aktiviteter, arbetsgivarkontakter (antal 0, 1 eller 2+ och typ), hinder och en kort anteckning.",
    "Närvarostatus (närvarande/frånvarande) registreras av coachen i Närvaro – föreslå bara kommentarstexten.",
    "Föreslå aldrig samlad status (Grön/Gul/Röd) – den sätter coachen.",
  ].join("\n"),
};

// ---------------------------------------------------------------- draft (bara godkända uppgifter och anteckningar)
/** En godkänd avstämning – underlaget för utkast. status "approved" krävs (rapporter byggs aldrig av råtranskript). */
export type ApprovedCheckIn = Pick<CheckIn, "id" | "heldAt" | "goalStatus" | "nextGoal" | "phase" | "activitiesDone" | "employerContacts" | "obstacles" | "note"> & {
  status: "approved";
};
/**
 * En anteckning i deltagarkortet som underlag (Karims beslut 4, 2026-10-09): bara id, dag, typ och text – personnummer
 * tvättade (scrubPnr), aldrig författarens namn, aldrig nivå, grupper eller taggar. Källan visas som "Anteckning 26 jan".
 */
export type DraftNote = { id: string; date: LocalDate; kind: CaseNoteKind; text: string };
/**
 * Kartläggningens textfält som underlag (Karims beslut 2026-12-02 e: "det är där det viktigaste infon kommer ifrån"). Bara den
 * godkända kartläggningen, bara textfälten – aldrig id, status, nivå, grupper, taggar eller namn – med personnummer tvättade och
 * klippta som anteckningarna (draftIntake). Bakgrund för text och plan, aldrig belägg för en progressionsnivå. Källan heter
 * "Kartläggning".
 */
export const INTAKE_DRAFT_FIELDS = [
  "workExperience", "education", "languageNotes", "digitalSkills", "drivingLicence", "workGoals", "chosenTrack", "adaptations", "firstWeekGoal",
] as const satisfies readonly (keyof IntakeAssessment)[];
export type DraftIntake = Record<(typeof INTAKE_DRAFT_FIELDS)[number], string>;
/** Källans namn för kartläggningen (DraftText.sources) – samma i den simulerade och den riktiga leverantören. */
export const INTAKE_SOURCE_LABEL = "Kartläggning";
/** Källans namn för närvaron (DraftText.sources) – samma i den simulerade och den riktiga leverantören. */
export const ATTENDANCE_SOURCE_LABEL = "Närvaroregistrering";
/** Id som kartläggningen aldrig får ha som källa för ett nivåförslag (den har inget id i underlaget – verifyLevelSuggestion). */
export const INTAKE_SOURCE_ID = "kartlaggning";
export type DraftInput = {
  caseId: string;
  month: MonthKey;
  /** Månadens godkända avstämningar. */
  checkIns: ApprovedCheckIn[];
  /** Månadens registrerade närvaro (ett tillfälle per rad). */
  attendance: { status: AttendanceStatus }[];
  /** Månadens anteckningar i deltagarkortet – bara när deltagaren har registrerat samtycke till AI (annars tom). */
  notes: DraftNote[];
  /**
   * Den godkända kartläggningens textfält (draftIntake) – bara när deltagaren har registrerat samtycke till AI. null eller saknas:
   * ingen godkänd kartläggning, eller inget samtycke.
   */
  intake?: DraftIntake | null;
};
/** Fälten i underlaget – inget annat får skickas (t.ex. aldrig grupper, nivåer, taggar eller namn). */
export const DRAFT_INPUT_KEYS = ["caseId", "month", "checkIns", "attendance", "notes", "intake"] as const;
const DraftNoteSchema = z.strictObject({
  id: z.string().min(1),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  kind: z.enum(CASE_NOTE_KINDS),
  text: z.string().min(1).max(CASE_NOTE_MAX).refine((t) => !looksLikePnr(t), "Personnummer i en anteckning"),
});
/** Kartläggningen i underlaget: exakt textfälten (strikt – t.ex. level, status eller namn underkänns), utan personnummer. */
const intakeText = () => z.string().max(CASE_NOTE_MAX).refine((t) => !looksLikePnr(t), "Personnummer i kartläggningen");
const DraftIntakeSchema = z.strictObject({
  workExperience: intakeText(), education: intakeText(), languageNotes: intakeText(), digitalSkills: intakeText(), drivingLicence: intakeText(),
  workGoals: intakeText(), chosenTrack: intakeText(), adaptations: intakeText(), firstWeekGoal: intakeText(),
}) satisfies z.ZodType<DraftIntake>;
/**
 * Mallar: monthly_area:<områdesnyckel> (observation per progressionsområde, t.ex. "monthly_area:narvaro_rutiner"),
 * monthly_summary (sammanfattning) och monthly_plan (plan för nästa månad).
 */
export type DraftTemplateKey = "monthly_summary" | "monthly_plan" | `monthly_area:${string}`;
/**
 * AI:s förslag till progressionsnivå i ett område (bara monthly_area, Karims beslut 2026-10-22): nivå 1–3, ett ordagrant citat
 * ur källan och källans id (en godkänd avstämning eller en anteckning i underlaget). Nivå 0 föreslås aldrig – den är standard.
 */
export type DraftLevelSuggestion = { level: 1 | 2 | 3; quote: string; sourceId: string };
/** Citatets längd i tecken (efter att mellanslag slagits ihop). */
export const LEVEL_QUOTE_MIN = 15;
export const LEVEL_QUOTE_MAX = 300;
export const DraftLevelSuggestionSchema = z.strictObject({
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  quote: z.string().min(1).max(1000),
  sourceId: z.string().min(1),
}) satisfies z.ZodType<DraftLevelSuggestion>;
/**
 * Utkastet med källor ("Mötesrapport 15 jan") och källornas id. noEvidence: "Framgår inte" – inget underlag. Märks "AI-utkast"
 * tills det godkänts. levelSuggestion bara för monthly_area och bara med belägg (verifyLevelSuggestion).
 */
export type DraftText = { text: string; sources: string[]; sourceIds: string[]; noEvidence: boolean; levelSuggestion?: DraftLevelSuggestion | null };
export const DraftTextSchema = z.strictObject({
  text: z.string().min(1),
  sources: z.array(z.string()),
  sourceIds: z.array(z.string()),
  noEvidence: z.boolean(),
  levelSuggestion: DraftLevelSuggestionSchema.nullable().optional(),
}) satisfies z.ZodType<DraftText>;
/** Valfritt till draft: skalans texter för nivå 1–3 ur avtalskonfigurationen (cfg.progression.scale) till instruktionerna. */
export type DraftOptions = { levelScale?: Readonly<Partial<Record<"1" | "2" | "3", string>>> };

/** Ett förslag som klarat kontrollen: nivån och belägget (citatet, källans namn och dag). */
export type VerifiedLevelSuggestion = { level: ProgressLevel; evidence: AiLevelEvidence };
const normQuote = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();
/** Citattecken runt citatet räknas inte ("…", ”…”, »…«, '…'). */
const unquote = (s: string) => s.replace(/^[\s"'”“»«„]+|[\s"'”“»«„]+$/g, "");

/**
 * Källans fria texter i underlaget, dess namn och dag – null om id:t inte finns i underlaget. Bara iakttagelser kan citeras:
 * mötesrapportens anteckning och anteckningens text. Nästa veckas mål är en plan, ingen iakttagelse ("Be handledaren om
 * återkoppling …" visar ingen förändring) – den citeras aldrig. Kryssrutornas fasta värden (genomförda aktiviteter, hinder som
 * "Motivation", arbetsgivarkontakternas typ) är inget belägg – lika lite som närvarosiffrorna – och ett citat som bara är ett sådant
 * värde godtas inte (canned). Närvaron har ingen text att citera.
 */
function quoteSource(input: DraftInput, sourceId: string): { label: string; date: LocalDate; texts: string[]; canned: string[] } | null {
  const ci = input.checkIns.find((c) => c.id === sourceId);
  const canned = input.checkIns.flatMap((c) => [...c.activitiesDone, ...c.obstacles, ...c.employerContacts.types]);
  if (ci) return { label: `Mötesrapport ${fmtDateShort(ci.heldAt)}`, date: dayOf(ci.heldAt), texts: [ci.note], canned };
  const n = input.notes.find((x) => x.id === sourceId);
  return n ? { label: noteSourceLabel(n), date: n.date, texts: [n.text], canned } : null;
}

/** Ett citat är minst så många ord – ett par ord ("att jobba") är inget belägg. */
export const LEVEL_QUOTE_MIN_WORDS = 3;

/**
 * Kontrollen av AI:s nivåförslag (Karims beslut 2026-10-22), gjord på servern oavsett leverantör: förslaget gäller bara om
 * citatet (15–300 tecken och minst tre ord, mellanslag hopslagna, citattecken runt bortplockade) finns ordagrant i en fri text
 * i källan med det id:t i underlaget, inte bara är ett av kryssrutornas fasta värden och inte ser ut som ett personnummer.
 * Annars null – förslaget slängs. Källans namn ("Mötesrapport 15 jan", "Anteckning 26 jan") och dag tas ur underlaget, aldrig
 * från modellen.
 */
export function verifyLevelSuggestion(raw: unknown, input: DraftInput): VerifiedLevelSuggestion | null {
  const p = DraftLevelSuggestionSchema.safeParse(raw);
  if (!p.success) return null;
  // Kartläggningen är underlag för text och plan – aldrig belägg för en nivå (Karims beslut 2026-12-02 e). Den har inget id i
  // underlaget, så quoteSource hittar den aldrig; spärren här gör regeln uttrycklig.
  if (p.data.sourceId === INTAKE_SOURCE_ID) return null;
  const quote = normQuote(unquote(p.data.quote));
  if (quote.length < LEVEL_QUOTE_MIN || quote.length > LEVEL_QUOTE_MAX || looksLikePnr(quote)) return null;
  if (quote.split(" ").filter((w) => /[\p{L}\p{N}]/u.test(w)).length < LEVEL_QUOTE_MIN_WORDS) return null;
  const src = quoteSource(input, p.data.sourceId);
  if (!src) return null;
  const bare = (t: string) => normQuote(t).replace(/[.!?]+$/, "").toLocaleLowerCase("sv");
  if (src.canned.some((c) => bare(c) === bare(quote))) return null;
  if (!src.texts.some((t) => normQuote(t ?? "").includes(quote))) return null;
  return { level: p.data.level, evidence: { quote, source: src.label, date: src.date } };
}

/** Bara godkända avstämningar som underlag (sorterade på tid). */
export function approvedCheckIns(checkIns: readonly CheckIn[]): ApprovedCheckIn[] {
  return checkIns
    .filter((c) => c.status === "approved")
    .sort((a, b) => (a.heldAt < b.heldAt ? -1 : a.heldAt > b.heldAt ? 1 : 0))
    .map((c) => ({
      id: c.id, heldAt: c.heldAt, goalStatus: c.goalStatus, nextGoal: c.nextGoal, phase: c.phase, activitiesDone: [...c.activitiesDone],
      employerContacts: { count: c.employerContacts.count, types: [...c.employerContacts.types] }, obstacles: [...c.obstacles], note: c.note, status: "approved",
    }));
}
/**
 * Högst CASE_NOTE_MAX tecken per anteckning i underlaget. Tvätten byter bara personnummer (resten av texten är orörd), så
 * en anteckning blir bara längre om den hade personnummer – då klipps slutet med "…". Klippet görs aldrig mitt i ett tecken
 * eller direkt efter en siffra (så att klippet inte kan bilda ett nytt personnummer).
 */
function clipNote(text: string): string {
  if (text.length <= CASE_NOTE_MAX) return text;
  const kept: string[] = [];
  let n = 0;
  for (const ch of text) {
    if (n + ch.length > CASE_NOTE_MAX - 1) break;
    kept.push(ch);
    n += ch.length;
  }
  while (kept.length && /\d$/.test(kept[kept.length - 1].normalize("NFKC"))) kept.pop();
  const out = `${kept.join("")}…`;
  return looksLikePnr(out) ? PNR_SCRUBBED : out;
}

/**
 * Månadens anteckningar som underlag: inte borttagna, dagen i månaden, i tidsordning. Personnummer tvättas bort; bara id,
 * dag, typ och text följer med – aldrig författaren. Anroparen tar bara med dem när deltagaren har samtycke till AI.
 * exclude: anteckningar som aldrig skickas till AI – motiveringen till ett byte av yrkesområde (case_area_changes.noteId,
 * Karims beslut 2026-10-22) och till ett ändrat startdatum (case_start_changes.noteId, Karims beslut 2026-10-29):
 * Miljonbemannings interna skäl, inget underlag för bedömningen. Se internalNoteIds.
 */
export function draftNotes(notes: readonly CaseNote[], month: MonthKey, opts: { exclude?: ReadonlySet<string> } = {}): DraftNote[] {
  return notes
    .filter((n) => n.removedAt == null && monthKey(n.occurredOn) === month && !opts.exclude?.has(n.id))
    .sort((a, b) => (a.occurredOn < b.occurredOn ? -1 : a.occurredOn > b.occurredOn ? 1 : a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))
    .map((n) => ({ id: n.id, date: n.occurredOn, kind: n.kind, text: clipNote(scrubPnr(n.body)) }));
}

/**
 * Den godkända kartläggningen som underlag (Karims beslut 2026-12-02 e): bara textfälten, personnummer tvättade (scrubPnr) och
 * klippta som anteckningarna (högst CASE_NOTE_MAX tecken per fält). null om kartläggningen saknas, inte är godkänd eller är tom.
 * Anroparen tar bara med den när deltagaren har samtycke till AI (samma regel som anteckningarna).
 */
export function draftIntake(ia: (Pick<IntakeAssessment, (typeof INTAKE_DRAFT_FIELDS)[number]> & { status: IntakeAssessment["status"] }) | null | undefined): DraftIntake | null {
  if (!ia || ia.status !== "approved") return null;
  const out = Object.fromEntries(INTAKE_DRAFT_FIELDS.map((k) => {
    const t = String(ia[k] ?? "").trim();
    return [k, t ? clipNote(scrubPnr(t)) : ""];
  })) as DraftIntake;
  return Object.values(out).some((v) => v) ? out : null;
}

/**
 * Underlaget för en mall (granskningen av Karims beslut 2026-12-02 e och f): planen för nästa månad (monthly_plan) får aldrig
 * kartläggningens anpassningar – planen har inget fält för anpassning, och anpassningar och hälsa ska inte stå i planens text i
 * kommunens månadsrapport. Fältet töms deterministiskt innan något skickas, oavsett leverantör (jobbet, Vertex och den simulerade
 * AI:n anropar den här). Övriga mallar får underlaget oförändrat.
 */
export function draftInputFor(input: DraftInput, templateKey: DraftTemplateKey): DraftInput {
  if (templateKey !== "monthly_plan" || !input.intake?.adaptations) return input;
  const intake: DraftIntake = { ...input.intake, adaptations: "" };
  return { ...input, intake: Object.values(intake).some((v) => v) ? intake : null };
}

/**
 * Anteckningarna med motiveringen till ett byte av yrkesområde eller ett ändrat startdatum – interna för Miljonbemanning: aldrig
 * underlag till AI (draftNotes exclude) och aldrig i månadsbedömningens anteckningar eller sammanfattning.
 */
export const internalNoteIds = (...changes: readonly (readonly { noteId: string }[])[]): ReadonlySet<string> => new Set(changes.flat().map((x) => x.noteId));
/** Bara bytena av yrkesområde (internalNoteIds med en lista). */
export const areaChangeNoteIds = (changes: readonly { noteId: string }[]): ReadonlySet<string> => internalNoteIds(changes);

/**
 * Källfiltret (CLAUDE.md punkt 6, Karims beslut 4, 2026-10-09, och 2026-12-02 e). Stoppar ett utkast som bygger på något annat än
 * godkända avstämningar, registrerad närvaro, anteckningar utan personnummer och den godkända kartläggningens textfält utan
 * personnummer – och ett underlag med andra fält (t.ex. grupper, nivåer, taggar eller namn). Anropas av varje leverantör innan
 * något skickas.
 */
export function assertApprovedInput(input: DraftInput): void {
  if (input.checkIns.some((c) => (c as { status?: unknown }).status !== "approved")) {
    throw new Error("AI-utkast får bara byggas av godkända avstämningar");
  }
  const extra = Object.keys(input).filter((k) => !(DRAFT_INPUT_KEYS as readonly string[]).includes(k));
  if (extra.length) throw new Error("Underlaget till AI-utkast får bara innehålla avstämningar, närvaro, anteckningar och kartläggningen");
  if (!Array.isArray(input.notes) || input.notes.some((n) => !DraftNoteSchema.safeParse(n).success)) {
    throw new Error("AI-utkast får bara byggas av anteckningar utan personnummer");
  }
  if (input.intake != null && !DraftIntakeSchema.safeParse(input.intake).success) {
    throw new Error("AI-utkast får bara byggas av kartläggningens textfält utan personnummer");
  }
}
/** Källans namn för en anteckning ("Anteckning 26 jan") – samma i den simulerade och den riktiga leverantören. */
export const noteSourceLabel = (n: Pick<DraftNote, "date">): string => `Anteckning ${fmtDateShort(n.date)}`;

// ---------------------------------------------------------------- Inga källhänvisningar i texten (Karims beslut 2026-12-02 d)
// "AI utkasten, själva texten som vi skriver in i månadsraporten ska inte framgå av månadsrapporten att det kommer från deltagarens
// anteckningar utåt i månadsrapporten, men i vår interna anteckningar ska det vara tydligt att källan är anteckningar eller närvaro."
// Texten (DraftText.text) blir observationen, sammanfattningen och planen i kommunens månadsrapport. Källorna står bara i
// sources/sourceIds (internt: "Källor" i månadsbedömningen). Modellen instrueras att inte hänvisa till underlaget; kontrollen här
// görs på servern oavsett leverantör, efter zod-valideringen – bara på texten, aldrig på nivåförslagets citat eller källorna.
// Två städningar:
//   Hela (stripSourceRefs) – AI-utkasten i jobbet, Vertex och den simulerade AI:n, och lagrade utkast och AI-text som sidan visar och
//   coachens sparning sparar (det coachen ser innan hen godkänner):
//   1. parenteser med datum eller källord tas bort: "(9 nov, 11 nov)", "(18 nov: "Vi har idag sökt …")", "(Källa: …)"
//   2. en inledande hänvisning tas bort och ordföljden rättas: "Enligt anteckning den 10 november behöver deltagaren …" ->
//      "Deltagaren behöver …"; "Av anteckningen framgår att deltagaren …" -> "Deltagaren …"; "18 nov: Ringde …" -> "Ringde …".
//      Efter en hänvisning som slutar med "att" står en bisats: satsadverbet flyttas efter verbet och "har" sätts in före ett
//      supinum ("Coachen noterade att deltagaren inte kom i tid." -> "Deltagaren kom inte i tid.", "… står att deltagaren sökt jobb." ->
//      "Deltagaren har sökt jobb."). Ett verb först utan känt subjekt byter plats med ett kort subjekt ("Vid mötet den 24 november
//      diskuterades CV:t." -> "CV:t diskuterades."). Går ordföljden inte att rätta säkert tas meningen bort – den lämnas aldrig trasig.
//   3. "enligt <källa> [datum]" mitt i eller sist i en mening tas bort: "…, enligt avstämning den 24 november." -> "…."
//   4. en mening som ändå hänvisar till underlaget (t.ex. "I mötesrapporten 24 nov framgår …", "Källa: …", "Mötesrapporten nämner …",
//      "… noterade coachen att …") eller citerar ordagrant (citattecken runt minst tre ord, också ’…’) tas bort. Blir ingen mening kvar
//      är utkastet "Framgår inte" – utom när utkastet har ett kontrollerat nivåförslag: då står texten kvar med den lätta städningen
//      (cleanDraftText, servedDraftText – nivåns belägg försvinner aldrig).
//   5. med dagarna (underlaget i jobbet, Vertex och den simulerade AI:n; för lagrad text dagarna i utkastets egna källor,
//      "Mötesrapport 24 nov", "Anteckning 9 nov"): ett datum som är en mötesrapports eller en antecknings dag är en källhänvisning.
//      "Vid mötet den 24 november berättade deltagaren …" -> "Deltagaren berättade …", "Coachen noterade den 9 nov att …" -> "…",
//      "… CV – 9 nov." -> "… CV.", "Hen var på intervju den 24 november." -> "Hen var på intervju." (datumet tas bort, meningen står
//      kvar); en mening som ändå har ett sådant datum tas bort. Andra datum (t.ex. planens kommande intervju) rörs inte.
//   6. också utan dagarna: "Vid mötet den 24 november berättade deltagaren …" -> "Deltagaren berättade …" (bara i dåtid – "Vid mötet
//      den 9 december ska deltagaren …" är planen och står kvar), "Vid avstämningen berättade …", "Coachen noterade/noterar att …",
//      "Som coachen noterade …", "Enligt coachen …", "Det framgår av mötesrapporten att …", "I anteckningen från förra veckan står att
//      …", "Mötesanteckningarna visar att …", "Enligt dokumentationen …". Ett möte med någon annan ("mötet den 3 november hos
//      Arbetsförmedlingen") är ingen hänvisning.
//   Den lätta (stripSourceRefsLight – granskningen efter Karims beslut 2026-12-02, fynd 1 och 7) – godkänd text i kommunens
//   rapport och text under en nivå (coachens val, ett godtaget eller ett ifyllt förslag, som är nivåns belägg): bara parenteser som
//   är hänvisningar och "enligt <källa>" eller "enligt coachen" (inledande med ordföljden rättad, mitt i eller sist). Den tar aldrig
//   bort en mening och tömmer aldrig texten – går en mening inte att rätta säkert står den kvar som den var.
// Datumen kan stå i listor och med ordningstal: "3, 10 och 17 november", "9 och 11 nov", "24:e november".
const MONTH_WORD = "(?:januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|okt|nov|dec)\\.?";
const DAY_NUM = "\\d{1,2}(?::[ae])?";
const DAY_LIST = `${DAY_NUM}(?:\\s*,\\s*${DAY_NUM})*(?:\\s+(?:och|&)\\s+${DAY_NUM})?`;
const DAY_MONTH = `${DAY_LIST}\\s+${MONTH_WORD}(?![\\p{L}])`;
const DATE_ANY = `(?:${DAY_MONTH}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2})`;
const DATES = `(?:\\s+(?:från\\s+)?(?:den\\s+)?${DATE_ANY}(?:\\s*(?:,|och)\\s*(?:den\\s+)?${DATE_ANY})*)?`;
/** Sammansättningar med anteckning: "mötesanteckningarna", "samtalsanteckningen", "journalanteckning". */
const NOTE_WORD = "(?:mötes|samtals|coach|besöks|journal)?anteckning";
/** Källorden (alla böjningar). Kartläggningen räknas med – "enligt kartläggningen" är också en källhänvisning. */
const SRC_NOUN = `(?:${NOTE_WORD}(?:en|ar|arna)?|mötesrapport(?:en|er|erna)?|avstämning(?:en|ar|arna)?|kartläggning(?:en|ar|arna)?|närvaroregistrering(?:en|ar|arna)?|underlag(?:et)?|dokumentation(?:en)?|journal(?:en|er|erna)?)(?![\\p{L}])`;
/** Källorna som är dokument (inte möten): efter en sådan hänvisning är "beskrivs en intervju" inte möjlig att rädda. */
const DOC_NOUN = new RegExp(`(?<![\\p{L}])(?:${NOTE_WORD}|mötesrapport|underlag|dokumentation|journal)`, "iu");
const SRC_DET = "(?:(?:den|det|de|en|coachens|coachernas|senaste|månadens|godkända)\\s+)*";
const PARENS = /\s*(?:\(([^()]*)\)|\[([^[\]]*)\])/g;
/**
 * En parentes (eller hakparentes) är en hänvisning om den har ett datum, "Källa", "enligt <källa>", bara ett källord eller börjar med
 * "mötesrapport" eller "anteckning" ("(mötesrapport v. 47)") – inte "(kartläggning, CV …)".
 */
const PARENS_REF = new RegExp(
  `${DATE_ANY}|\\bkäll|(?:enligt|ur|se)\\s+${SRC_DET}${SRC_NOUN}|^\\s*${SRC_DET}${SRC_NOUN}\\s*$|^\\s*${SRC_DET}(?:mötesrapport|${NOTE_WORD})`,
  "iu",
);
/** Inledande hänvisning i en mening: "Enligt anteckning den 10 november", "Av anteckningarna", "Vid avstämningen 3 dec". */
const LEAD_SEP = "\\s*(?:,\\s*|[–-]\\s*|:\\s*|\\s+)";
const LEAD_REF = new RegExp(`^(?:enligt|ur)\\s+${SRC_DET}${SRC_NOUN}${DATES}${LEAD_SEP}`, "iu");
/**
 * "I/Vid/Under/Av/Från <källa>" är bara en hänvisning med ett datum ("Vid avstämningen den 3 december …") eller följt av "framgår
 * att" ("Av anteckningen framgår att …") – "I kartläggning och individuell planering …" och "Vid kartläggningen framkom …" är
 * vanliga meningar om aktiviteten och rörs inte.
 */
const DATES_REQUIRED = `\\s+(?:från\\s+)?(?:den\\s+)?${DATE_ANY}(?:\\s*(?:,|och)\\s*(?:den\\s+)?${DATE_ANY})*`;
const LEAD_REF_DATED = new RegExp(`^(?:av|i|vid|under|från)\\s+${SRC_DET}${SRC_NOUN}${DATES_REQUIRED}${LEAD_SEP}`, "iu");
const LEAD_REF_FRAMGAR = new RegExp(`^(?:av|i|från)\\s+${SRC_DET}${SRC_NOUN}${DATES}\\s*,?\\s*(?=framgår\\s)`, "iu");
/** Ett datum först i meningen som etikett: "18 nov: …", "Den 9 november – …". */
const LEAD_DATE = new RegExp(`^(?:den\\s+)?${DAY_MONTH}\\s*(?::|–|-)\\s*`, "iu");
/** "<källan> [datum] visar att …": "Mötesrapporten från 24/11 visar att deltagaren …", "Mötesanteckningarna visar att …". */
const LEAD_REF_SHOWS = new RegExp(`^${SRC_DET}${SRC_NOUN}${DATES}\\s+(?:visar|visade|anger|angav|beskriver|beskrev)\\s+(?:också\\s+)?att\\s+`, "iu");
/** Med dagarna (punkt 5): "Vid mötet den 24 november …", "Den 24 november …" – bara när datumet är en källas dag. */
const LEAD_DATED = new RegExp(`^(?:(?:vid|på|under|efter|i)\\s+(?:\\p{L}+\\s+){0,2}?)?(?:den\\s+)?${DATE_ANY}\\s*(?:,|:|–|-)?\\s+`, "iu");
/** Med dagarna (punkt 5): "Coachen noterade den 9 nov att …" – bara när datumet är en källas dag. */
const LEAD_NOTED = new RegExp(`^\\p{L}+\\s+(?:noterade|antecknade|skrev|dokumenterade|konstaterade|beskrev)\\s+(?:den\\s+)?${DATE_ANY}\\s+(?:att\\s+)?`, "iu");
/** Mötet med coachen (avstämningen) – inte ett möte med en arbetsgivare ("mötet med arbetsgivaren" är ingen hänvisning). */
const MEETING_NOUN = "(?:mötet|mötena|samtalet|samtalen|träffen|avstämningsmötet|uppföljningsmötet|uppföljningen|coachmötet|veckomötet)(?:\\s+med\\s+(?:coachen|deltagaren))?(?![\\p{L}])";
/** Mötet med coachen utan datum (punkt 6) – bara orden som alltid är mötet med coachen, inte "mötet" ensamt. */
const CHECKIN_NOUN = "(?:avstämning(?:en|arna)|avstämningsmötet|avstämningsmötena|uppföljningsmötet|coachmötet|veckomötet|(?:mötet|samtalet|träffen)\\s+med\\s+coachen)(?![\\p{L}])";
/**
 * Ett verb i preteritum: "berättade", "ringde", "sökte", "bodde", "var", "sa" … – inte ord som bara slutar likadant: "inte", "ute",
 * "både", modalverben för det som ska hända ("måste", "borde"), substantiv ("möte", "arbete"), presens particip ("kommande",
 * "pågående") eller ordningstal ("femte", "sjunde").
 */
const NOT_PRETERITE = "(?:inte|ute|både|måste|borde|möte|arbete|femte|sjätte|sjunde|elfte|tolfte|\\p{Ll}+(?:ande|ende|onde))(?![\\p{L}])";
const PRETERITE = `(?:hade|var|fick|kom|sa|sade|gick|tog|deltog|gav|såg|fanns|ville|kunde|blev|uppgav|framkom|framgick|förstod|stod|skrev|satt|låg|fann|(?!${NOT_PRETERITE})\\p{Ll}+(?:ade|dde|de|te))(?![\\p{L}])`;
/** Passiv i dåtid: "diskuterades", "planerades", "gjordes", "gicks", "togs". */
const PASSIVE = "(?:\\p{Ll}{2,}(?:ades|ddes|des|tes)|gicks|togs|gavs|sågs|hölls|skrevs|lästes|syntes)(?![\\p{L}])";
/** Ett verb i dåtid direkt efter hänvisningen (det som hände – inte planen): preteritum, "har" eller passiv. */
const PAST_VERB = `(?:har(?![\\p{L}])|${PRETERITE}|${PASSIVE})`;
/** Punkt 6: "Vid mötet den 24 november berättade …", "Vid mötet den 24:e november diskuterades …" – i dåtid, också utan dagarna. */
const LEAD_MEETING_DATED = new RegExp(`^(?:vid|på|under|efter|i)\\s+(?:det\\s+)?(?:senaste\\s+)?${MEETING_NOUN}\\s+(?:den\\s+)?${DATE_ANY}\\s*,?\\s+(?=${PAST_VERB})`, "iu");
/** Punkt 6: "Vid avstämningen berättade deltagaren …" – mötet med coachen utan datum, i dåtid. */
const LEAD_CHECKIN = new RegExp(`^(?:vid|på|under|efter|i)\\s+(?:den\\s+|det\\s+)?(?:senaste\\s+)?${CHECKIN_NOUN}\\s*,?\\s+(?=${PAST_VERB})`, "iu");
/** Coachen som källa (punkt 6). */
const COACH_NOUN = "(?:coachen|coacherna|huvudcoachen|jobbcoachen)(?![\\p{L}])";
const NOTE_VERB =
  "(?:noterade|noterat|noterar|antecknade|antecknat|antecknar|dokumenterade|dokumenterat|dokumenterar|skrev|skrivit|skriver|konstaterade|konstaterat|konstaterar|observerade|observerat|observerar|registrerade|registrerat|registrerar|beskrev|beskrivit|beskriver)(?![\\p{L}])";
/** Punkt 6: "Coachen noterade att …", "Coachen konstaterar att …", "Coachen har antecknat den 9 nov att …", "Coachen noterade vid mötet att …". */
const LEAD_COACH_NOTED = new RegExp(
  `^${COACH_NOUN}\\s+(?:har\\s+|hade\\s+)?${NOTE_VERB}(?:\\s+(?:den\\s+)?${DATE_ANY})?(?:\\s+(?:vid|på|under|i)\\s+(?:det\\s+)?${MEETING_NOUN}(?:\\s+(?:den\\s+)?${DATE_ANY})?)?\\s+att\\s+`,
  "iu",
);
/** Punkt 6: "Enligt coachen …". */
const LEAD_COACH = new RegExp(`^enligt\\s+${COACH_NOUN}\\s*,?\\s+`, "iu");
/** Verben som har källan som plats: "I anteckningen … står att …", "… beskrivs en intervju". */
const SOURCE_VERB = "(?:står|stod|framgår|framgick|noteras|noterades|nämns|nämndes|beskrivs|beskrevs|anges|angavs|antecknas|antecknades|dokumenteras|dokumenterades|skrivs|skrevs|redovisas|redovisades)(?![\\p{L}])";
/** Punkt 6: "Det framgår av mötesrapporten att …", "Det står i anteckningen att …". */
const LEAD_DET_SOURCE = new RegExp(`^det\\s+${SOURCE_VERB}\\s+(?:av|i|ur)\\s+${SRC_DET}${SRC_NOUN}${DATES}\\s+att\\s+`, "iu");
/** Punkt 6: "Som coachen noterade, …", "Som framgår av anteckningen, …". */
const LEAD_AS = new RegExp(
  `^som\\s+(?:${COACH_NOUN}\\s+(?:har\\s+|hade\\s+)?${NOTE_VERB}(?:\\s+(?:den\\s+)?${DATE_ANY})?(?:\\s+(?:vid|på|under|i)\\s+(?:det\\s+)?${MEETING_NOUN}(?:\\s+(?:den\\s+)?${DATE_ANY})?)?|(?:det\\s+)?${SOURCE_VERB}\\s+(?:av|i|ur)\\s+${SRC_DET}${SRC_NOUN}${DATES})\\s*,?\\s+`,
  "iu",
);
/** Punkt 6: "I anteckningen från förra veckan står att …" – källan "från" något annat än ett datum. */
const LEAD_REF_FROM = new RegExp(
  `^(?:i|av|ur)\\s+${SRC_DET}(?:${NOTE_WORD}(?:en|arna)?|mötesrapport(?:en|erna)?|avstämning(?:en|arna)?)\\s+från\\s+[^,.;:!?]{1,40}?\\s*,?\\s+(?=${SOURCE_VERB})`,
  "iu",
);
/** Resten efter en borttagen hänvisning: "står att …", "noteras att …" – "att" och det före tas bort. */
const SOURCE_VERB_ATT = new RegExp(`^${SOURCE_VERB}\\s+(?:det\\s+)?att\\s+`, "iu");
const SOURCE_VERB_FIRST = new RegExp(`^${SOURCE_VERB}`, "iu");
/**
 * Punkt 6: "vid mötet den 24 november" mitt i en mening i dåtid ("Deltagaren berättade vid mötet den 24 november om …"). Bara när
 * meningen inte handlar om det som ska hända (FUTURE), ett verb i dåtid står före och mötet inte är med någon annan ("mötet den 3
 * november hos Arbetsförmedlingen", "… med arbetsgivaren").
 */
const MID_MEETING_DATED = new RegExp(
  `\\s+(?:vid|på|under|i)\\s+(?:det\\s+)?(?:senaste\\s+)?${MEETING_NOUN}\\s+(?:den\\s+)?${DATE_ANY}(?!\\s+(?:med|hos)(?![\\p{L}]))(?=[\\s,.!?;:…]|$)`,
  "iu",
);
const FUTURE = /(?<![\p{L}])(?:ska|skall|kommer att|planeras|planerar|planerat|bokad|bokat|bokas|inbokad|inbokat|blir|nästa|framöver|måste|bör|borde)(?![\p{L}])/iu;
const HAS_PRETERITE = new RegExp(`(?<![\\p{L}])${PRETERITE}`, "iu");
/** "enligt coachen" mitt i eller sist i en mening (punkt 6). */
const MID_COACH_COMMAS = new RegExp(`\\s*,\\s*enligt\\s+${COACH_NOUN}\\s*,\\s*`, "giu");
const MID_COACH_END = new RegExp(`\\s*,?\\s*(?<![\\p{L}])enligt\\s+${COACH_NOUN}(?=\\s*[.!?;:…]|\\s*$)`, "giu");
const MID_COACH = new RegExp(`\\s+enligt\\s+${COACH_NOUN}(?=\\s)`, "giu");
/** Med dagarna (punkt 5): ett datum sist i meningen efter tankstreck eller kommatecken ("… CV – 9 nov.") – bara en källas dag. */
const TRAIL_DATE = new RegExp(`\\s*(?:[–—-]|,)\\s*(?:den\\s+)?${DATE_ANY}\\s*(?=[.!?…]?\\s*$)`, "iu");
/** Med dagarna (punkt 5): "den <datum>" var som helst och ett datum sist i meningen – tas bort när det är en källas dag. */
const DEN_DATE = new RegExp(`\\s+den\\s+${DATE_ANY}`, "giu");
const END_DATE = new RegExp(`\\s+${DATE_ANY}(?=\\s*[.!?…]?\\s*$)`, "iu");
/** "enligt <källa> [datum]" mitt i en mening: med kommatecken runt, sist i meningen eller mellan två ord. */
const MID_REF_COMMAS = new RegExp(`\\s*,\\s*enligt\\s+${SRC_DET}${SRC_NOUN}${DATES}\\s*,\\s*`, "giu");
const MID_REF_END = new RegExp(`\\s*,?\\s*(?<![\\p{L}])enligt\\s+${SRC_DET}${SRC_NOUN}${DATES}(?=\\s*[.!?;:…]|\\s*$)`, "giu");
const MID_REF = new RegExp(`\\s+enligt\\s+${SRC_DET}${SRC_NOUN}${DATES}(?=\\s)`, "giu");
/** Det som är kvar efter städningen och fortfarande hänvisar till underlaget – meningen tas bort. */
const RESIDUAL_REF: readonly RegExp[] = [
  new RegExp(`(?<![\\p{L}])enligt\\s+${SRC_DET}${SRC_NOUN}`, "iu"),
  new RegExp(`(?<![\\p{L}])(?:i|av|ur|från)\\s+${SRC_DET}(?:${NOTE_WORD}(?:en|ar|arna)?|mötesrapport(?:en|er|erna)?)(?![\\p{L}])`, "iu"),
  new RegExp(`(?<![\\p{L}])(?:${NOTE_WORD}|mötesrapport|avstämning)(?:en|ar|arna|er|erna)?\\s+(?:från\\s+)?(?:den\\s+)?${DAY_MONTH}`, "iu"),
  /(?<![\p{L}])käll(?:a|an|or|orna)\s*:/iu,
  new RegExp(`\\(\\s*${DAY_MONTH}`, "iu"),
  // Källan som subjekt först i meningen: "Mötesrapporten nämner …", "Anteckningen beskriver …" – inte "… skriva en mötesrapport" och
  // inte "anteckningar" (deltagaren kan föra egna).
  new RegExp(`^${SRC_DET}(?:mötesrapport(?:en|erna)|${NOTE_WORD}(?:en|arna))(?![\\p{L}])`, "iu"),
  /(?<![\p{L}])(?:coachens|coachernas)\s+(?:anteckning|mötesrapport|avstämning)\p{L}*/iu,
  // Punkt 6: coachen som källa mitt i meningen – "Under månaden noterade coachen att …", "Hen och coachen har noterat att …". Bara med
  // "att": "Tillsammans skrev coachen och deltagaren ett nytt CV." och "… registrerade coachen tre arbetsgivarkontakter." står kvar.
  new RegExp(`(?<![\\p{L}])${NOTE_VERB}\\s+${COACH_NOUN}\\s+att(?![\\p{L}])`, "iu"),
  new RegExp(`(?<![\\p{L}])${COACH_NOUN}\\s+(?:har\\s+|hade\\s+)?${NOTE_VERB}(?:\\s+(?:den\\s+)?${DATE_ANY})?\\s+att(?![\\p{L}])`, "iu"),
  new RegExp(`(?<![\\p{L}])enligt\\s+${COACH_NOUN}`, "iu"),
];
/** Ett ordagrant citat: citattecken runt minst tre ord – också enkla citattecken (’…’, ‘…’, '…'). */
const QUOTED = /["”“»„]([^"”“»«„]{1,400})["”“«]|(?<![\p{L}\p{N}])['‘’]([^'‘’]{1,400})['’](?![\p{L}\p{N}])/gu;
const MONTH_NUM: Readonly<Record<string, number>> = {
  januari: 1, jan: 1, februari: 2, feb: 2, mars: 3, mar: 3, april: 4, apr: 4, maj: 5, juni: 6, jun: 6, juli: 7, jul: 7, augusti: 8, aug: 8,
  september: 9, sept: 9, sep: 9, oktober: 10, okt: 10, november: 11, nov: 11, december: 12, dec: 12,
};
/** Datumen i en text som "månad-dag": "3, 10 och 17 november", "9 nov", "24:e november", "24/11", "2026-11-24". */
const DATE_TOKENS = new RegExp(`(${DAY_LIST})\\s+(${MONTH_WORD})(?![\\p{L}])|(?<![\\d/])(\\d{1,2})/(\\d{1,2})(?![\\d/])|\\d{4}-(\\d{2})-(\\d{2})`, "giu");
function datesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(DATE_TOKENS)) {
    if (m[1] && m[2]) {
      const month = MONTH_NUM[m[2].toLocaleLowerCase("sv").replace(/\.$/, "")];
      if (month) for (const d of m[1].split(/\s*(?:,|och|&)\s*/)) if (d) out.push(`${month}-${parseInt(d, 10)}`);
    } else if (m[3] && m[4]) out.push(`${Number(m[4])}-${Number(m[3])}`);
    else if (m[5] && m[6]) out.push(`${Number(m[5])}-${Number(m[6])}`);
  }
  return out;
}
/**
 * Källornas dagar (punkt 5): mötesrapporternas och anteckningarnas. Bara dagarna används – aldrig texten. Vertex, den simulerade AI:n
 * och jobbet skickar sitt DraftInput. För ett lagrat utkast: utkastets egna källor (labels – "Mötesrapport 24 nov", "Anteckning 9 nov";
 * sourceDatesOf).
 */
export type SourceDates = { checkIns?: readonly Pick<ApprovedCheckIn, "heldAt">[]; notes?: readonly Pick<DraftNote, "date">[]; labels?: readonly string[] };
function sourceDayKeys(src: SourceDates | undefined): ReadonlySet<string> | null {
  if (!src) return null;
  const days = [...(src.checkIns ?? []).map((c) => c.heldAt.slice(0, 10)), ...(src.notes ?? []).map((n) => n.date.slice(0, 10))];
  const keys = new Set(days.map((d) => `${Number(d.slice(5, 7))}-${Number(d.slice(8, 10))}`));
  for (const l of src.labels ?? []) for (const k of datesIn(l)) keys.add(k);
  return keys.size || src.checkIns || src.notes ? keys : null;
}
/** Dagarna i ett lagrat utkasts egna källor ("Mötesrapport 24 nov", "Anteckning 9 nov") – punkt 5 också för lagrad text. */
export const sourceDatesOf = (labels: readonly string[] | null | undefined): SourceDates | undefined => (labels?.length ? { labels } : undefined);
const SENTENCES = /(?<=[.!?…])\s+(?=[\p{Lu}\d"”“»(])/u;
const capFirst = (t: string) => t.replace(/^(\s*)(\p{Ll})/u, (_, sp: string, c: string) => sp + c.toLocaleUpperCase("sv"));
const lc = (w: string | undefined) => (w ?? "").toLocaleLowerCase("sv").replace(/[.,!?;:…]+$/u, "");
/** Subjekt efter verbet när en inledande hänvisning tagits bort (svensk ordföljd: "behöver deltagaren" -> "Deltagaren behöver"). */
const V2_SUBJECT = /^(\p{Ll}+)\s+(deltagaren|hen|han|hon|vi|de|det|man|coachen|personen)(?![\p{L}])/u;
/** Ett känt subjekt först ("deltagaren har …" efter "Enligt anteckningen, "). */
const SUBJECT_FIRST = /^(?:deltagaren|hen|han|hon|vi|de|coachen|personen)\s+\p{Ll}/iu;
/** Ord som aldrig är verbet i en sådan ordföljd (konjunktioner, prepositioner, frågeord). */
const NOT_VERB = new Set([
  "att", "som", "och", "men", "eller", "när", "om", "då", "så", "i", "på", "med", "för", "till", "av", "från", "under", "efter", "vid", "hos", "mot",
  "inför", "utan", "över", "här", "där", "hur", "vad", "vilka", "vilken", "eftersom",
]);
/** Ett ord som kan vara ett finit verb: preteritum, presens (-ar, -er, -ir, -ör, -är …), passiv eller ett vanligt kort verb. */
const VERB_RE = new RegExp(
  `^(?:${PRETERITE}|${PASSIVE}|\\p{Ll}*(?:ar|er|ir|ör|år|är|yr|ns)|kan|ska|skall|vill|bör|får|går|gör|ser|tar|vet|fick|måste|skulle|borde|bor|tror|trivs|hoppas|lyckas|behövs|tycks|verkar)$`,
  "u",
);
const verbLike = (w: string): boolean => {
  const x = lc(w);
  return !!x && !NOT_VERB.has(x) && VERB_RE.test(x);
};
/** Supinum ("sökt", "ringt", "skickat", "varit", "förbättrats") – inte de vanliga orden som bara slutar likadant. */
const NOT_SUPINE = new Set([
  "satt", "lät", "åt", "vet", "sköt", "bröt", "flöt", "njöt", "mot", "sent", "tidigt", "allt", "mest", "minst", "först", "bäst", "helt", "direkt", "snabbt", "långt", "gott",
  "rätt", "ett", "nytt", "lätt", "svårt", "stort", "kort", "trött", "glatt", "fritt", "tätt", "brett", "start", "test", "text", "kontakt", "just",
]);
const isSupine = (w: string): boolean => {
  const x = lc(w);
  return /^\p{Ll}+(?:at|it|tt|[bcdfghjklmnpqrsvwxz]t)s?$/u.test(x) && !NOT_SUPINE.has(x);
};
/** Satsadverb som i en bisats står före verbet ("att deltagaren inte kom") och i en huvudsats efter ("Deltagaren kom inte"). */
const ADVERBS = new Set(["inte", "aldrig", "ofta", "alltid", "redan", "också", "även", "fortfarande", "fortsatt", "ännu", "bara", "sällan", "gärna", "nog", "ändå", "dock", "snart", "numera", "nu", "tidigare", "ibland", "längre"]);
/** Bestämningsord före ett substantiv i subjektet eller objektet. */
const DETERMINERS = new Set(["en", "ett", "den", "det", "de", "inga", "inget", "några", "något", "flera", "alla", "två", "tre", "fyra", "fem", "hennes", "hans", "hens", "deras", "deltagarens", "coachens", "sitt", "sin", "sina", "nästa", "första", "andra"]);
/** Ord där ett subjekt eller objekt tar slut (prepositioner och verbpartiklar). */
const NP_END = new Set(["i", "på", "med", "för", "till", "av", "om", "från", "under", "efter", "vid", "hos", "mot", "inför", "utan", "igenom", "upp", "ut", "in", "fram", "bort", "ner", "ned", "över", "tillbaka", "samt"]);
/** Ord som aldrig börjar ett subjekt eller objekt. */
const NOT_NP = new Set([...NOT_VERB, ...NP_END, ...ADVERBS]);
const words = (t: string) => t.split(/\s+/).filter(Boolean);

/**
 * En bisats efter en borttagen "… att" som huvudsats (punkt 2): "deltagaren inte kom i tid" -> "Deltagaren kom inte i tid",
 * "deltagaren redan har skickat" -> "Deltagaren har redan skickat", "deltagaren sökt jobb" -> "Deltagaren har sökt jobb". null när
 * ordföljden inte går att rätta säkert.
 */
function mainClause(rest: string): string | null {
  const w = words(rest);
  if (!w.length || NOT_NP.has(lc(w[0])) || verbLike(w[0])) return null;
  // Subjektet: ett ord, eller ett bestämningsord och upp till två ord till ("hennes nya CV").
  let i = 1;
  if (DETERMINERS.has(lc(w[0]))) while (i < 3 && i < w.length && !NOT_NP.has(lc(w[i])) && !verbLike(w[i]) && !isSupine(w[i])) i++;
  let j = i;
  while (j < w.length && ADVERBS.has(lc(w[j]))) j++;
  const subj = w.slice(0, i);
  const advs = w.slice(i, j);
  const v = w[j];
  if (!v) return null;
  // "har" bara före ett supinum som inte följs av ett verb ("deltagaren fortsatt behöver" är inget supinum).
  if (isSupine(v)) return w[j + 1] && verbLike(w[j + 1]) ? null : capFirst([...subj, "har", ...advs, ...w.slice(j)].join(" "));
  if (!verbLike(v)) {
    // Subjektet är längre ("mötet med arbetsgivaren …"): bara om inget satsadverb står i början står ordföljden redan rätt.
    return advs.length || w.slice(0, 6).some((x) => ADVERBS.has(lc(x))) ? null : capFirst(rest);
  }
  if (!advs.length) return capFirst(rest);
  return capFirst([...subj, v, ...advs, ...w.slice(j + 1)].join(" "));
}

/**
 * Ett verb först utan känt subjekt efter en borttagen hänvisning (punkt 2): verbet och ett kort subjekt byter plats – "fanns inga
 * hinder" -> "Inga hinder fanns", "diskuterades CV:t" -> "CV:t diskuterades", "gicks ansökningarna igenom" -> "Ansökningarna gicks
 * igenom", "har hennes CV förbättrats" -> "Hennes CV har förbättrats". null när subjektet inte går att avgränsa säkert.
 */
function swapVerbFirst(rest: string): string | null {
  const w = words(rest);
  if (w.length < 2) return null;
  const [v, ...tail] = w;
  if (NOT_NP.has(lc(tail[0])) || verbLike(tail[0])) return null;
  const endsNp = (k: number) => k >= tail.length || NP_END.has(lc(tail[k])) || verbLike(tail[k]) || isSupine(tail[k]) || /[.!?…]$/.test(tail[k - 1]);
  let n = 0;
  if (DETERMINERS.has(lc(tail[0]))) {
    if (tail.length >= 2 && !NOT_NP.has(lc(tail[1])) && endsNp(2)) n = 2;
    else if (tail.length >= 3 && !NOT_NP.has(lc(tail[1])) && !NOT_NP.has(lc(tail[2])) && endsNp(3)) n = 3;
    else return null;
  } else n = 1;
  const np = tail.slice(0, n);
  const last = np[n - 1];
  const punct = last.match(/[.!?…]+$/)?.[0] ?? "";
  if (punct) np[n - 1] = last.slice(0, -punct.length);
  const out = [...np, punct ? `${v}${punct}` : v, ...tail.slice(n)];
  return capFirst(out.join(" "));
}

/** En parentes eller hakparentes som är en hänvisning tas bort (PARENS_REF), andra står kvar. */
const parensOut = (m: string, a: string | undefined, b: string | undefined): string => (PARENS_REF.test(a ?? b ?? "") ? "" : m);

type LeadInfo = { att: boolean; doc: boolean; label: boolean };
/**
 * Resten av meningen efter en inledande hänvisning: "framgår att" och "står att" bort, ordföljden rättad (bisatsen efter "att",
 * verbet och subjektet), stor bokstav först. null när resten inte går att rädda – meningen tas då bort.
 */
function afterLead(rest0: string, o: LeadInfo): string | null {
  let rest = rest0;
  let att = o.att;
  const sv = rest.match(SOURCE_VERB_ATT);
  if (sv) {
    rest = rest.slice(sv[0].length);
    att = true;
  }
  if (!/[\p{L}\p{N}]/u.test(rest)) return null;
  // En etikett ("18 nov: Ringde …") eller en mening som börjar med versal efter hänvisningen står som den är.
  if (att) return mainClause(rest);
  if (o.label || /^\p{Lu}/u.test(rest)) return capFirst(rest);
  // "I anteckningen … beskrivs en intervju": källan är platsen – inget att rädda.
  if (o.doc && SOURCE_VERB_FIRST.test(rest)) return null;
  // Ett känt subjekt efter första ordet: ordet är verbet (alla verb – "trivs", "måste", "hoppas" – inte bara de som känns igen).
  const v2 = rest.match(V2_SUBJECT);
  if (v2 && !NOT_VERB.has(v2[1])) return capFirst(`${v2[2]} ${v2[1]}${rest.slice(v2[0].length)}`);
  const first = words(rest)[0] ?? "";
  if (verbLike(first)) return swapVerbFirst(rest);
  if (isSupine(first)) return null;
  return capFirst(rest);
}

/** Inledningarna som är hänvisningar också utan dagarna (punkt 2 och 6), i den ordning de prövas. */
const LEADS: readonly RegExp[] = [
  LEAD_REF, LEAD_REF_FRAMGAR, LEAD_REF_FROM, LEAD_REF_DATED, LEAD_REF_SHOWS, LEAD_DET_SOURCE, LEAD_AS, LEAD_MEETING_DATED, LEAD_CHECKIN, LEAD_COACH_NOTED,
  LEAD_COACH, LEAD_DATE,
];
const leadInfo = (lead: string, re: RegExp | null): LeadInfo => ({ att: /(?<![\p{L}])att\s*$/iu.test(lead), doc: DOC_NOUN.test(lead), label: re === LEAD_DATE });
const tidy = (t: string) => t.replace(/\s{2,}/g, " ").replace(/\s+([,.!?;:…])/g, "$1").replace(/,(?=[.!?])/g, "").replace(/[,;:]$/, "").trim();

/** En mening utan källhänvisningar, eller null om den inte går att rädda (se ovan). days: källornas dagar (punkt 5). */
function cleanSentence(sentence: string, days: ReadonlySet<string> | null): string | null {
  const end = sentence.trim().match(/[.!?…]$/)?.[0] ?? "";
  const isSourceDay = (x: string) => !!days && datesIn(x).some((d) => days.has(d));
  let t = sentence.replace(PARENS, parensOut).trim();
  // "Ur anteckningarna – 12 jan: Ringde …": först källan, sedan datumet. Med dagarna också en inledning med en källas dag (punkt 5).
  // Tills ingen inledning är kvar (högst tre) – samma resultat med och utan dagarna för det som punkt 2 och 6 tar.
  for (let i = 0; i < 3; i++) {
    let lead: RegExpMatchArray | null = null;
    let re: RegExp | null = null;
    for (const r of LEADS) if ((lead = t.match(r))) {
      re = r;
      break;
    }
    if (!lead && days) {
      const l = t.match(LEAD_NOTED) ?? t.match(LEAD_DATED);
      if (l && isSourceDay(l[0])) lead = l;
    }
    if (!lead) break;
    const rest = afterLead(t.slice(lead[0].length), leadInfo(lead[0], re));
    if (rest == null) return null;
    t = rest;
  }
  // Med dagarna: ett slut med en källas dag.
  if (days) t = t.replace(TRAIL_DATE, (m) => (isSourceDay(m) ? "" : m));
  t = t.replace(MID_REF_COMMAS, " ").replace(MID_REF_END, "").replace(MID_REF, "");
  t = t.replace(MID_COACH_COMMAS, " ").replace(MID_COACH_END, "").replace(MID_COACH, "");
  // Punkt 6: "vid mötet den 24 november" mitt i en mening om det som hände (dåtid före, inget om det som ska hända).
  const mid = t.match(MID_MEETING_DATED);
  if (mid && mid.index != null && !FUTURE.test(t) && HAS_PRETERITE.test(t.slice(0, mid.index))) t = t.slice(0, mid.index) + t.slice(mid.index + mid[0].length);
  // Med dagarna: "den 24 november" och ett datum sist som är en källas dag tas bort – meningen står kvar ("Hen var på intervju.").
  if (days && isSourceDay(t)) t = t.replace(DEN_DATE, (m) => (isSourceDay(m) ? "" : m)).replace(END_DATE, (m) => (isSourceDay(m) ? "" : m));
  t = tidy(t);
  // Meningens slut ligger kvar (en borttagen hänvisning sist i meningen tar inte punkten med sig).
  if (end && t && !/[.!?…]$/.test(t)) t += end;
  if (!/[\p{L}\p{N}]/u.test(t)) return null;
  if (RESIDUAL_REF.some((re) => re.test(t))) return null;
  for (const m of t.matchAll(QUOTED)) if ((m[1] ?? m[2]).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length >= LEVEL_QUOTE_MIN_WORDS) return null;
  // Med dagarna: ett datum som fortfarande är en källas dag – meningen tas bort.
  if (isSourceDay(t)) return null;
  return t;
}

/**
 * Texten utan hänvisningar till underlaget (Karims beslut 2026-12-02 d) – den hela städningen, se reglerna ovan. Tom sträng när ingen
 * mening är kvar. Deterministisk: samma text och samma dagar ger alltid samma resultat. Bara för utkastens text – aldrig citat eller
 * källor. src: underlaget (DraftInput) eller ett lagrat utkasts källor (sourceDatesOf) – då gäller också punkt 5. Utan src punkt 1–4 och 6.
 */
export function stripSourceRefs(text: string, src?: SourceDates): string {
  const days = sourceDayKeys(src);
  const out: string[] = [];
  // Parenteserna först i hela texten: en parentes kan ha en punkt inuti ("(mötesrapport v. 47)") som annars delar meningen.
  for (const s of text.trim().replace(PARENS, parensOut).split(SENTENCES)) {
    const c = cleanSentence(s, days);
    if (c) out.push(c);
  }
  return out.join(" ").trim();
}

/** En mening med den lätta städningen – null när meningen bara var en hänvisning ("(Källa: anteckning 9 nov)"). */
function lightSentence(sentence: string): string | null {
  const orig = sentence.trim();
  const end = orig.match(/[.!?…]$/)?.[0] ?? "";
  let t = orig.replace(PARENS, parensOut).trim();
  // En inledande "Enligt <källa>" tas bort bara när ordföljden säkert blir rätt: verbet och ett känt subjekt byter plats, eller resten
  // börjar med ett känt subjekt. Annars står inledningen kvar – den lätta städningen skriver aldrig om en mening på chans.
  const lead = t.match(LEAD_REF) ?? t.match(LEAD_COACH);
  if (lead) {
    const rest = t.slice(lead[0].length);
    const v2 = rest.match(V2_SUBJECT);
    if (v2 && !NOT_VERB.has(v2[1])) t = capFirst(`${v2[2]} ${v2[1]}${rest.slice(v2[0].length)}`);
    else if (SUBJECT_FIRST.test(rest)) t = capFirst(rest);
  }
  t = t.replace(MID_REF_COMMAS, " ").replace(MID_REF_END, "").replace(MID_REF, "");
  t = t.replace(MID_COACH_COMMAS, " ").replace(MID_COACH_END, "").replace(MID_COACH, "");
  t = tidy(t);
  if (end && t && !/[.!?…]$/.test(t)) t += end;
  return /[\p{L}\p{N}]/u.test(t) ? t : null;
}

/**
 * Den lätta städningen (granskningen efter Karims beslut 2026-12-02, fynd 1 och 7): bara parenteser som är hänvisningar och "enligt
 * <källa>" eller "enligt coachen". Tar aldrig bort en mening med innehåll och tömmer aldrig texten (blir inget kvar är svaret texten
 * som den var). Text utan något att städa kommer tillbaka exakt som den var. För godkänd text i kommunens rapport (rapporter/model.ts)
 * och text under en nivå i månadsbedömningen (cleanStoredAiText, applyAiDraft) – där är texten nivåns belägg.
 */
export function stripSourceRefsLight(text: string): string {
  const src = text.trim();
  if (!src) return text;
  let changed = false;
  const out: string[] = [];
  for (const s of src.split(SENTENCES)) {
    const c = lightSentence(s);
    if (c !== s.trim()) changed = true;
    if (c) out.push(c);
  }
  if (!changed) return text;
  return out.join(" ").trim() || text;
}

/**
 * Ett lagrat AI-utkast som sidan visar (granskningen av Karims beslut 2026-12-02 d): utkast som skrevs före städningen kan ha
 * källhänvisningar kvar. Sidan visar dem städade (stripSourceRefs med dagarna i utkastets egna källor), så att Godta, Använd och
 * kopieringen aldrig tar in "(9 nov)" i kommunens månadsrapport. Samma funktion när servern jämför coachens text med utkastet
 * (observationSourcesFor, applyAiDraft served). keepForLevel: utkastet har ett kontrollerat nivåförslag – blir ingen text kvar står
 * den kvar med den lätta städningen (nivåns belägg försvinner aldrig, fynd 4). null när ingen text är kvar.
 */
export function servedDraftText(text: string | null | undefined, sources?: readonly string[] | null, keepForLevel = false): string | null {
  if (!text?.trim()) return null;
  const full = stripSourceRefs(text, sourceDatesOf(sources));
  if (full) return full;
  return keepForLevel ? stripSourceRefsLight(text).trim() || null : null;
}
/** servedDraftText som (text) => text för jämförelserna (tom sträng när ingen text är kvar). */
export const servedDraftCompare = (text: string, sources?: readonly string[] | null, keepForLevel = false): string => servedDraftText(text, sources, keepForLevel) ?? "";

/**
 * Städningen av lagrad text i månadsbedömningen och rapporterna (cleanStoredAiText i src/core/monthly-prefill.ts): den hela med dagarna
 * i utkastets egna källor och den lätta. Samma i sidan, coachens sparning och kommunens rapporter.
 */
export const STORED_TEXT_CLEANERS: StoredTextCleaners = { full: (text, sources) => servedDraftCompare(text, sources), light: stripSourceRefsLight };

/** Hänvisar texten till underlaget (datum för anteckningar eller mötesrapporter, "enligt anteckningen", citat)? */
export const hasSourceRefs = (text: string): boolean => stripSourceRefs(text) !== text.trim().replace(/\s{2,}/g, " ");

/** Texten när inget är kvar efter städningen. */
export const DRAFT_NOT_FOUND_TEXT = "Framgår inte";

/**
 * Utkastet med texten städad från källhänvisningar (stripSourceRefs, med underlaget src när det finns). Källorna (sources, sourceIds)
 * och nivåförslagets citat rörs inte – de är interna. Ett utkast utan belägg (noEvidence) skrivs aldrig in i bedömningen och lämnas
 * som det är. Blir ingen text kvar blir utkastet "Framgår inte" (noEvidence, inget nivåförslag) – utom när nivåförslaget är
 * kontrollerat (keepLevel, verifyLevelSuggestion mot underlaget): då står texten kvar med den lätta städningen och förslaget följer med
 * (granskningen efter Karims beslut 2026-12-02, fynd 4 – nivåns belägg försvinner aldrig tyst).
 */
export function cleanDraftText(d: DraftText, src?: SourceDates, keepLevel?: (s: DraftLevelSuggestion) => boolean): DraftText {
  if (d.noEvidence) return d;
  const text = stripSourceRefs(d.text, src);
  if (text === d.text) return d;
  if (text) return { ...d, text };
  if (d.levelSuggestion && keepLevel?.(d.levelSuggestion)) {
    const light = stripSourceRefsLight(d.text).trim();
    return light === d.text ? d : { ...d, text: light };
  }
  return { text: DRAFT_NOT_FOUND_TEXT, sources: [], sourceIds: [], noEvidence: true };
}

/**
 * Observationen per område bygger på månaden (granskningen av Karims beslut 2026-12-02 e): en text som bara bygger på kartläggningen
 * (inga mötesrapporter, inga anteckningar, ingen närvaro) är bakgrund, inte en iakttagelse i månaden – den skulle annars fyllas i
 * automatiskt i stället för "Ingen förändring noterad denna månad." och stå i kommunens rapport varje månad. Ett sådant utkast blir
 * "Framgår inte" (noEvidence, inget nivåförslag). Sammanfattningen och planen får bygga på kartläggningen. Oavsett leverantör:
 * Vertex (validateDraft), den simulerade AI:n och jobbet anropar den här.
 */
export function requireMonthSource(d: DraftText, templateKey: DraftTemplateKey): DraftText {
  if (d.noEvidence || !templateKey.startsWith("monthly_area:")) return d;
  if (d.sourceIds.length || d.sources.includes(ATTENDANCE_SOURCE_LABEL)) return d;
  return { text: DRAFT_NOT_FOUND_TEXT, sources: [], sourceIds: [], noEvidence: true };
}

// ---------------------------------------------------------------- translate
export type Translation = { text: string; from: string; to: string };
export const TranslationSchema = z.strictObject({
  text: z.string(),
  from: z.string().regex(/^[a-z]{2}$/),
  to: z.string().regex(/^[a-z]{2}$/),
}) satisfies z.ZodType<Translation>;

// ---------------------------------------------------------------- Porten
export interface AiPort {
  /** Leverantörens namn och modell (samma som i AiRunMeta). */
  readonly provider: string;
  readonly model: string;
  /** Ljud -> transkript med tidpunkter. language = språket som talas (coachens avstämning "sv", deltagaren sitt val). */
  transcribe(audio: AudioInput, opts: { language: string }): Promise<AiResult<Transcript>>;
  /** Transkript -> formulärets fält med belägg. instructions: standard EXTRACT_INSTRUCTIONS[schemaKey]. */
  extract<K extends ExtractSchemaKey>(transcript: Transcript, schemaKey: K, instructions?: string): Promise<AiResult<ExtractSchemas[K]>>;
  /** Bara godkända uppgifter -> utkast med källor (monthly_area: ev. nivåförslag 1–3 med citat – kontrolleras av anroparen). */
  draft(input: DraftInput, templateKey: DraftTemplateKey, opts?: DraftOptions): Promise<AiResult<DraftText>>;
  /** Text från ett språk till ett annat (deltagarens röstmeddelande -> svenska). Märks "AI-översättning". */
  translate(text: string, from: string, to: string): Promise<AiResult<Translation>>;
}

/** ctx.ai, eller ApiError 500 om AI inte är inkopplad i körläget (den manuella vägen fungerar alltid). */
export function requireAi(ctx: Pick<Ctx, "ai">): AiPort {
  if (!ctx.ai) throw new ApiError(500, "ai_unavailable", AI_OFF_TEXT);
  return ctx.ai;
}

// ---------------------------------------------------------------- AI av (beslut 2026-10-08, skarp drift)
/**
 * Texten när AI-stödet inte är kopplat (produktion utan MM_AI_PROVIDER – ctx.ai saknas). Klarspråk i stället för krasch:
 * inspelning, diktering, AI-förslag och AI-utkast visar den här texten och den manuella vägen gäller. Ingen simulerad text
 * får visas i produktion – den simulerade leverantören finns bara i minnesläget, prototypen och testmiljön.
 */
export const AI_OFF_TEXT = "Tal till text är inte kopplat ännu – skriv själv så länge.";
/** Samma sak för deltagarens inspelningslänk (coachen kan inte skicka den när inget kan transkriberas). */
export const AI_OFF_LINK_TEXT = "Tal till text är inte kopplat ännu – inspelningslänkar kan skickas när AI-stödet är kopplat.";
/** true = AI-stödet är av i körläget (ctx.ai saknas). */
export const aiOff = (ctx: Pick<Ctx, "ai">): boolean => !ctx.ai;

// ---------------------------------------------------------------- Får inspelning och AI användas?
export type RecordingBlock = "ai_off" | "disabled" | "protected" | "no_consent";
export const RECORDING_BLOCK_TEXT: Record<RecordingBlock, string> = {
  ai_off: AI_OFF_TEXT,
  disabled: "Inspelning är inte påslagen i avtalet.",
  protected: "Inspelning och AI används aldrig för personer med skyddade personuppgifter.",
  no_consent: "Deltagaren har inte gett sitt samtycke till inspelning. Fyll i formuläret själv.",
};
/**
 * Varför inspelning (och AI) inte får användas – null om den får. Samma regler i alla flöden:
 *   avtalet (recordingEnabled: påslaget, kommunens godkännande, fastställd leverantör) · aldrig skyddade personuppgifter
 *   (person saknas räknas som skyddad; kommunens "Tala in" i en ny beställning utan person: person undefined) ·
 *   coachens inspelning kräver registrerat samtycke (cases.aiConsentStatus = given, consents). Deltagarens samtycke ges i länken.
 */
export function recordingBlock(o: {
  cfg: Pick<ContractConfig, "ai"> | null | undefined;
  kind: RecordingKind;
  /** Personen i ärendet. null = ärendet finns men personen syns inte (räknas som skyddad). undefined = ingen person (ny beställning). */
  person?: Pick<Person, "protectedIdentity"> | null;
  /** Ärendets samtycke (coachens inspelning). */
  consent?: AiConsentStatus | null;
  /** Den nya beställningen gäller skyddade personuppgifter (kommunens "Tala in" innan ärendet finns). */
  protectedOrder?: boolean;
}): RecordingBlock | null {
  if (!recordingEnabled(o.cfg, o.kind)) return "disabled";
  if (o.protectedOrder || o.person === null || o.person?.protectedIdentity) return "protected";
  // Coachens och deltagarens inspelning gäller alltid en känd person; bara kommunens "Tala in" kan sakna person (ny beställning).
  if (o.person === undefined && o.kind !== "customer") return "protected";
  if (o.kind === "coach" && o.consent !== "given") return "no_consent";
  return null;
}

// ---------------------------------------------------------------- Hjälpare
/** Raden i ai_runs för en körning. Inga personuppgifter i output utöver det som körningen gällde (raderas enligt reglerna). */
export function aiRunRow(o: {
  id: string;
  now: LocalDateTime;
  caseId: string | null;
  kind: AiRunKind;
  /** audio_uploads.id eller annan referens till underlaget. */
  inputRef: string | null;
  status: AiRunStatus;
  run: AiRunMeta | null;
  output?: unknown;
  evidence?: unknown;
  inputDeletedAt?: LocalDateTime | null;
}): AiRun {
  const r = o.run;
  return {
    id: o.id, caseId: o.caseId, kind: o.kind, provider: r?.provider ?? "okänd", model: r?.model ?? "okänd", inputRef: o.inputRef, status: o.status, createdAt: o.now,
    audioSeconds: r?.audioSeconds ?? null, tokensIn: r?.tokensIn ?? null, tokensOut: r?.tokensOut ?? null, costOre: r?.costOre ?? 0, latencyMs: r?.latencyMs ?? null,
    output: o.output ?? null, evidence: o.evidence ?? null, inputDeletedAt: o.inputDeletedAt ?? null,
  };
}
/** Summera flera anrop (t.ex. transcribe + translate) till en körning. */
export function sumRuns(runs: readonly AiRunMeta[]): AiRunMeta {
  const sumOrNull = (xs: (number | null)[]) => (xs.every((x) => x == null) ? null : xs.reduce<number>((a, b) => a + (b ?? 0), 0));
  return {
    provider: runs[0]?.provider ?? "okänd",
    model: runs[0]?.model ?? "okänd",
    latencyMs: runs.reduce((a, r) => a + r.latencyMs, 0),
    tokensIn: sumOrNull(runs.map((r) => r.tokensIn)),
    tokensOut: sumOrNull(runs.map((r) => r.tokensOut)),
    audioSeconds: sumOrNull(runs.map((r) => r.audioSeconds)),
    costOre: runs.reduce((a, r) => a + r.costOre, 0),
  };
}
/** Transkriptet som rader för avstämningens visning (CheckInAiDraft.transcript): t = sekunder, who = talaren. */
export function transcriptLines(t: Transcript): TranscriptLine[] {
  return t.segments.map((s) => ({ t: Math.round(s.start), who: s.speaker ?? "Samtal", text: s.text }));
}
/** Sekunder som "mm:ss" (belägg och transkript). */
export function mmss(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}
