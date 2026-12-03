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
// för anteckningar eller mötesrapporter, inga "enligt anteckningen", inga citat ur anteckningarna. Instruktionerna förbjuder det;
// när utkastet skrivs tas bara rena hänvisningar bort (parenteser med datum, meningar som bara är en källuppgift), och ett utkast
// med en hänvisning kvar fylls aldrig i automatiskt (cleanDraftText – samordnarens beslut 2026-12-03). Ingen mening skrivs om, och
// lagrad text ändras aldrig av koden. Källorna står bara i sources/sourceIds – internt. Den godkända kartläggningen är underlag för text och plan
// (DraftInput.intake, bara med samtycke) men aldrig belägg för en nivå (verifyLevelSuggestion).
import { z } from "zod";
import { ApiError, type Ctx } from "@/api/server";
import { recordingEnabled, type ContractConfig, type RecordingKind } from "@/core/config";
import { addDays, addMonths, dayOf, fmtDateShort, isoWeek, monthEnd, monthKey, type LocalDate, type LocalDateTime, type MonthKey } from "@/core/time";
import { looksLikePnr, PNR_SCRUBBED, scrubPnr } from "@/core/validation";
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
export type DraftText = {
  text: string;
  sources: string[];
  sourceIds: string[];
  noEvidence: boolean;
  levelSuggestion?: DraftLevelSuggestion | null;
  /**
   * Texten har en hänvisning till underlaget kvar efter städningen (cleanDraftText – samordnarens beslut 2026-12-03): utkastet fylls
   * aldrig i automatiskt, står kvar som förslag och märks "kontrollera". Saknas: ingen hänvisning hittades.
   */
  needsReview?: boolean;
};
export const DraftTextSchema = z.strictObject({
  text: z.string().min(1),
  sources: z.array(z.string()),
  sourceIds: z.array(z.string()),
  noEvidence: z.boolean(),
  levelSuggestion: DraftLevelSuggestionSchema.nullable().optional(),
  needsReview: z.boolean().optional(),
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

/**
 * Står citatet – belägget för en nivå som AI fyllt i (aiLevelEvidence.quote) – fortfarande ordagrant i en godkänd mötesrapport eller en
 * anteckning i månadens underlag? Samma jämförelse som verifyLevelSuggestion (mellanslag hopslagna, citattecken runt bortplockade).
 * Kontrollen före det automatiska godkännandet (granskningen 2026-12-03): en anteckning som ändrats eller tagits bort efter utkastet
 * lämnar nivån utan belägg.
 */
export function quoteInSources(quote: string, sources: { checkIns: readonly Pick<ApprovedCheckIn, "note">[]; notes: readonly Pick<DraftNote, "text">[] }): boolean {
  const q = normQuote(unquote(quote));
  if (q.length < LEVEL_QUOTE_MIN) return false;
  return [...sources.checkIns.map((c) => c.note), ...sources.notes.map((n) => n.text)].some((t) => normQuote(t ?? "").includes(q));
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
// sources/sourceIds (internt: "Källor" i månadsbedömningen). Instruktionerna till modellen förbjuder hänvisningar till underlaget.
//
// Samordnarens beslut 2026-12-03 (efter granskningen – öppet för Karim): koden skriver aldrig om en mening. Texten städas bara när
// utkastet skrivs, här i adaptern efter zod-valideringen (Vertex, den simulerade AI:n och jobbet anropar cleanDraftText), och bara
// det som bevisligen går att ta bort utan att svenskan blir fel:
//   1. en parentes (eller hakparentes) som bara är en hänvisning: datum – "(9 nov)", "(9 nov, 11 nov)", "(18 nov: "…")" – eller en
//      källa – "(Källa: anteckning 9 nov)", "(mötesrapport 24 nov)", "(enligt anteckningen)". En parentes med annat innehåll står kvar.
//   2. en hel mening som bara är en källuppgift – "Källa: mötesrapport 24 nov.", "Enligt anteckningen den 9 november." Andra meningar
//      tas aldrig bort.
//   Bara när det bevisligen är en hänvisning bakåt (granskningen 2026-12-03): varje datum och veckonummer i parentesen eller meningen
//   ligger i månaden som bedöms eller månaden före, eller är en källas dag. Ett senare datum kan vara planens nästa möte ("Avstämning
//   den 9 december.", "Intervjuträning (9 dec)") – det tas aldrig bort, och utan månad tas inget datum bort. En meningsgräns räknas
//   aldrig efter en förkortning eller före en siffra ("v. 47", "9 nov. 2026"), så att ingen rest blir kvar ("47.", "2026."). En
//   "Källa: …"-mening tas bara bort när resten bara är källans namn och datum.
// Har texten fortfarande en hänvisning ("Enligt anteckningen …", "Vid mötet den 24 november …", "Coachen noterade …", eller en parentes
// eller mening ovan som inte bevisligen är bakåt) skrivs den inte om: utkastet märks needsReview och fylls aldrig i automatiskt – det
// står kvar som förslag som coachen ändrar eller tar själv (applyAiDraft i src/core/monthly-prefill.ts). Kontrollen (hasSourceRefs) bara
// läser texten. Lagrad text – i en månadsbedömning, en godkänd bedömning eller kommunens rapport – ändras aldrig av koden.
// Datumen kan stå i listor och med ordningstal: "3, 10 och 17 november", "9 och 11 nov", "24:e november".
const MONTH_WORD = "(?:januari|februari|mars|april|maj|juni|juli|augusti|september|oktober|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|okt|nov|dec)\\.?";
const DAY_NUM = "\\d{1,2}(?::[ae])?";
const DAY_LIST = `${DAY_NUM}(?:\\s*,\\s*${DAY_NUM})*(?:\\s+(?:och|&)\\s+${DAY_NUM})?`;
const DAY_MONTH = `${DAY_LIST}\\s+${MONTH_WORD}(?![\\p{L}])`;
const DATE_ANY = `(?:${DAY_MONTH}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2})`;
/** Sammansättningar med anteckning: "mötesanteckningarna", "samtalsanteckningen", "journalanteckning". */
const NOTE_WORD = "(?:mötes|samtals|coach|besöks|journal)?anteckning";
/** Källorden (alla böjningar). Kartläggningen räknas med – "enligt kartläggningen" är också en källhänvisning. */
const SRC_NOUN = `(?:${NOTE_WORD}(?:en|ar|arna)?|mötesrapport(?:en|er|erna)?|avstämning(?:en|ar|arna)?|kartläggning(?:en|ar|arna)?|närvaroregistrering(?:en|ar|arna)?|underlag(?:et)?|dokumentation(?:en)?|journal(?:en|er|erna)?)(?![\\p{L}])`;
const SRC_DET = "(?:(?:den|det|de|en|coachens|coachernas|senaste|månadens|godkända)\\s+)*";
/** Mötet med coachen (avstämningen) – inte ett möte med en arbetsgivare ("mötet med arbetsgivaren" är ingen hänvisning). */
const MEETING_NOUN = "(?:mötet|mötena|samtalet|samtalen|träffen|avstämningsmötet|uppföljningsmötet|uppföljningen|coachmötet|veckomötet)(?:\\s+med\\s+(?:coachen|deltagaren))?(?![\\p{L}])";
/** Mötet med coachen utan datum – bara orden som alltid är mötet med coachen, inte "mötet" ensamt. */
const CHECKIN_NOUN = "(?:avstämning(?:en|arna)|avstämningsmötet|avstämningsmötena|uppföljningsmötet|coachmötet|veckomötet|(?:mötet|samtalet|träffen)\\s+med\\s+coachen)(?![\\p{L}])";
/**
 * Ett verb i preteritum: "berättade", "ringde", "sökte", "var", "sa" … – inte ord som bara slutar likadant: "inte", "ute", "både",
 * modalverben för det som ska hända ("måste", "borde"), substantiv ("möte", "arbete"), presens particip ("kommande") eller ordningstal.
 */
const NOT_PRETERITE = "(?:inte|ute|både|måste|borde|möte|arbete|femte|sjätte|sjunde|elfte|tolfte|\\p{Ll}+(?:ande|ende|onde))(?![\\p{L}])";
const PRETERITE = `(?:hade|var|fick|kom|sa|sade|gick|tog|deltog|gav|såg|fanns|ville|kunde|blev|uppgav|framkom|framgick|förstod|stod|skrev|satt|låg|fann|(?!${NOT_PRETERITE})\\p{Ll}+(?:ade|dde|de|te))(?![\\p{L}])`;
/** Passiv i dåtid: "diskuterades", "planerades", "gjordes", "gicks", "togs". */
const PASSIVE = "(?:\\p{Ll}{2,}(?:ades|ddes|des|tes)|gicks|togs|gavs|sågs|hölls|skrevs|lästes|syntes)(?![\\p{L}])";
/** Ett verb i dåtid (det som hände – inte planen): preteritum, "har" eller passiv. */
const PAST_VERB = `(?:har(?![\\p{L}])|${PRETERITE}|${PASSIVE})`;
/** Coachen som källa. */
const COACH_NOUN = "(?:coachen|coacherna|huvudcoachen|jobbcoachen)(?![\\p{L}])";
/** Verben som alltid är en hänvisning till coachens dokumentation ("Coachen noterade …", "… noterade coachen …"). */
const NOTED_VERB =
  "(?:noterade|noterat|noterar|antecknade|antecknat|antecknar|dokumenterade|dokumenterat|dokumenterar|konstaterade|konstaterat|konstaterar|observerade|observerat|observerar)(?![\\p{L}])";
/** Verben som är en hänvisning bara med "att" ("Coachen beskrev att …") – "Tillsammans skrev coachen och deltagaren ett CV." är det inte. */
const TOLD_VERB = "(?:skrev|skrivit|skriver|beskrev|beskrivit|beskriver|registrerade|registrerat|registrerar)(?![\\p{L}])";
/** Verben som har källan som plats: "I anteckningen står …", "… framgår av mötesrapporten". */
const SOURCE_VERB = "(?:står|stod|framgår|framgick|framkommer|framkom|framkommit|noteras|noterades|nämns|nämndes|beskrivs|beskrevs|anges|angavs|antecknas|antecknades|dokumenteras|dokumenterades|redovisas|redovisades)(?![\\p{L}])";
/**
 * Närvaron som källa (granskningen 2026-12-03): "enligt närvaron", "framgår av närvarolistan". Bara i kontrollen (REF_PATTERNS) – inte i
 * städningen, som bara tar bort det som bevisligen är en hänvisning.
 */
const ATT_NOUN = "(?:närvaron|närvarolistan|närvarolistorna|närvarolistor|närvarostatistiken|närvarorapporten|närvarorapporterna|närvaroregistrering(?:en|ar|arna)?)(?![\\p{L}])";
/**
 * Verben när kartläggningen eller närvaron är den som visar något: "Kartläggningen visar att …", "Närvaron tyder på …". Utan ett sådant
 * verb är "Närvaron har varit god." och "Kartläggningen genomfördes i oktober." vanliga meningar om närvaron och aktiviteten – inga
 * hänvisningar.
 */
const SHOW_VERB =
  "(?:visar|visade|visat|pekar|pekade|tyder|tydde|anger|angav|beskriver|beskrev|nämner|nämnde|bekräftar|bekräftade|framhåller|framhöll|redovisar|redovisade|säger|sade|indikerar|indikerade|påvisar|påvisade|belyser|belyste|lyfter|lyfte)(?![\\p{L}])";
/** Mötet ensamt – "Vid mötet berättade …" (med "med" eller "hos" efter är det ett annat möte). */
const BARE_MEETING = "(?:mötet|samtalet|träffen)(?![\\p{L}])(?!\\s+(?:med|hos)(?![\\p{L}]))";
const WB = "(?<![\\p{L}\\p{N}])";

/** Ett ordagrant citat: citattecken runt minst tre ord – också enkla citattecken (’…’, ‘…’, '…'). */
const QUOTED = /["”“»„]([^"”“»«„]{1,400})["”“«]|(?<![\p{L}\p{N}])['‘’]([^'‘’]{1,400})['’](?![\p{L}\p{N}])/gu;
const MONTH_NUM: Readonly<Record<string, number>> = {
  januari: 1, jan: 1, februari: 2, feb: 2, mars: 3, mar: 3, april: 4, apr: 4, maj: 5, juni: 6, jun: 6, juli: 7, jul: 7, augusti: 8, aug: 8,
  september: 9, sept: 9, sep: 9, oktober: 10, okt: 10, november: 11, nov: 11, december: 12, dec: 12,
};
/** Datumen i en text som "månad-dag": "3, 10 och 17 november", "9 nov", "24:e november", "24/11", "2026-11-24". */
const DATE_TOKENS = new RegExp(`(${DAY_LIST})\\s+(${MONTH_WORD})(?![\\p{L}])|(?<![\\d/])(\\d{1,2})/(\\d{1,2})(?![\\d/])|\\d{4}-(\\d{2})-(\\d{2})`, "giu");
function datesIn(text: string): { month: number; day: number }[] {
  const out: { month: number; day: number }[] = [];
  for (const m of text.matchAll(DATE_TOKENS)) {
    if (m[1] && m[2]) {
      const month = MONTH_NUM[m[2].toLocaleLowerCase("sv").replace(/\.$/, "")];
      if (month) for (const d of m[1].split(/\s*(?:,|och|&)\s*/)) if (d) out.push({ month, day: parseInt(d, 10) });
    } else if (m[3] && m[4]) out.push({ month: Number(m[4]), day: Number(m[3]) });
    else if (m[5] && m[6]) out.push({ month: Number(m[5]), day: Number(m[6]) });
  }
  return out;
}

// ---- 1 och 2: det som bevisligen går att ta bort
/**
 * En parentes som börjar med datum: "(9 nov)", "(9 nov, 11 nov)" och "(18 nov: "Vi har idag sökt …")" – efter ett kolon bara ett citat
 * (citattecken först). "(9 dec: intervju hos Coop)" är ingen ren hänvisning: den tas inte bort (och märks av kontrollen).
 */
const PAREN_DATED = new RegExp(`^\\s*(?:den\\s+)?${DATE_ANY}(?:\\s*(?:,|och|&)\\s*(?:den\\s+)?${DATE_ANY})*\\s*(?::\\s*["”“»„'‘’][\\s\\S]*)?$`, "iu");
/** En källuppgift som börjar med "Källa:", "Källor:" eller "Underlag:". */
const SOURCE_LABEL = /^\s*(?:källa|källan|källor|källorna|underlag)\s*:/iu;
/** Orden i en ren källuppgift ("Enligt anteckningen den 9 november", "mötesrapport v. 47", "2 godkända mötesrapporter"). */
const SOURCE_ONLY_WORD = new RegExp(
  `^(?:${SRC_NOUN.replace("(?![\\p{L}])", "")}|${MONTH_WORD.replace("\\.?", "")}|${COACH_NOUN.replace("(?![\\p{L}])", "")}s?|enligt|ur|se|från|den|det|de|en|ett|coachens|coachernas|senaste|månadens|godkända|godkänd|och|v|vecka|veckorna|\\d{1,4}(?::[ae])?)$`,
  "iu",
);
/** Ett källord (inte bara datum och småord) – en ren källuppgift har minst ett. */
const SOURCE_WORD = new RegExp(`^${SRC_NOUN}$`, "iu");
const wordsOf = (text: string): string[] => text.split(/[^\p{L}\p{N}:]+/u).map((x) => x.replace(/:+$/, "")).filter(Boolean);

/**
 * Är texten (en parentes eller en mening) bara en källuppgift? Bara källord, datum och småord med minst ett källord – eller "Källa:"
 * följt av bara sådana ord ("Källa: mötesrapport 24 nov och anteckning 9 nov"). "Källa: mötesrapport 24 nov. Bra jobbat." är det inte.
 */
function sourceOnly(text: string): boolean {
  const label = SOURCE_LABEL.exec(text);
  const w = wordsOf(label ? text.slice(label[0].length) : text);
  if (!w.every((x) => SOURCE_ONLY_WORD.test(x))) return false;
  return label != null || (w.length > 0 && w.some((x) => SOURCE_WORD.test(x)));
}
/** Parentesen ser ut som en ren hänvisning: datum först (punkt 1) eller bara en källa. Om den får tas bort avgör removableRef. */
const parenIsRef = (inner: string): boolean => PAREN_DATED.test(inner) || sourceOnly(inner);
/** Ord som bara kan vara en källa – inte en aktivitet som kartläggning eller avstämning. */
const STRICT_SOURCE_WORD = new RegExp(
  `^(?:${NOTE_WORD}(?:en|ar|arna)?|mötesrapport(?:en|er|erna)?|dokumentation(?:en)?|journal(?:en|er|erna)?|underlag(?:et)?|närvaroregistrering(?:en|ar|arna)?)$`,
  "iu",
);
/**
 * Är källuppgiften bevisligen en hänvisning? "Källa:", "enligt"/"se"/"ur"/"från", ett datum eller en vecka, eller ett ord som bara kan
 * vara en källa (mötesrapport, anteckning, dokumentation …). "(kartläggning)" eller "Avstämning." ensamt kan vara en aktivitet i
 * planen – det tas inte bort (men märks av kontrollen).
 */
function definiteSource(unit: string): boolean {
  if (SOURCE_LABEL.test(unit) || PAREN_DATED.test(unit) || datesIn(unit).length || weeksIn(unit).length) return true;
  return wordsOf(unit).some((w) => /^(?:enligt|se|ur|från)$/iu.test(w) || STRICT_SOURCE_WORD.test(w));
}
/** Parenteser och hakparenteser, med mellanslaget före. */
const PARENS = /\s*(?:\(([^()]*)\)|\[([^[\]]*)\])/g;

/** Veckonumren i en text: "v. 47", "vecka 47 och 48", "veckorna 46–47". */
const WEEK_TOKENS = /(?<![\p{L}])(?:v\.?|vecka|veckorna)\s*(\d{1,2}(?:\s*(?:,|och|&|–|-)\s*\d{1,2})*)(?![\p{L}\p{N}])/giu;
function weeksIn(text: string): number[] {
  return [...text.matchAll(WEEK_TOKENS)].flatMap((m) => m[1].split(/\s*(?:,|och|&|–|-)\s*/).filter(Boolean).map(Number));
}
/** Veckonumren från månaden före till och med månaden som bedöms (ISO 8601). */
function pastWeeks(month: MonthKey): Set<number> {
  const out = new Set<number>();
  for (let d: LocalDate = `${addMonths(month, -1)}-01`, end = monthEnd(month); d <= end; d = addDays(d, 1)) out.add(isoWeek(d).week);
  return out;
}

/**
 * Pekar varje datum och veckonummer i texten bakåt – månaden som bedöms, månaden före eller en källas dag? Utan datum och veckor: ja.
 * Utan månad i ctx: bara när texten saknar datum och veckor. Ett senare datum kan vara planens nästa möte och tas aldrig bort.
 */
function pastOnly(text: string, ctx: SourceRefContext | undefined): boolean {
  const dates = datesIn(text);
  const weeks = weeksIn(text);
  if (!dates.length && !weeks.length) return true;
  if (!ctx?.month) return false;
  const month = Number(ctx.month.slice(5, 7));
  const prev = ((month + 10) % 12) + 1;
  const days = sourceDays(ctx);
  if (!dates.every((d) => d.month === month || d.month === prev || days.has(`${d.month}-${d.day}`))) return false;
  const pw = pastWeeks(ctx.month);
  return weeks.every((w) => pw.has(w));
}
/** Källornas dagar som "månad-dag" (avstämningarnas och anteckningarnas). */
function sourceDays(ctx: SourceRefContext): Set<string> {
  return new Set([...(ctx.checkIns ?? []).map((c) => c.heldAt.slice(5, 10)), ...(ctx.notes ?? []).map((n) => n.date.slice(5, 10))]
    .map((d) => `${Number(d.slice(0, 2))}-${Number(d.slice(3, 5))}`));
}

/**
 * Förkortningar som slutar med punkt utan att meningen slutar: "v. 47", "9 nov. 2026", "t.ex. CV", "kl. 9". Efter dem räknas ingen
 * meningsgräns – annars kunde en rest bli kvar när en källuppgift tas bort ("47.", "2026.").
 */
const ABBREVIATIONS = new Set(["jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "okt", "nov", "dec", "ca", "kl", "enl", "resp", "nr", "st", "tel", "jfr", "osv", "dvs", "mm", "etc"]);
const endsWithAbbreviation = (s: string): boolean => {
  const m = /([\p{L}\p{N}.:]+)\.$/u.exec(s.trimEnd());
  if (!m) return false;
  const tok = m[1].toLocaleLowerCase("sv");
  return tok.length === 1 || tok.includes(".") || ABBREVIATIONS.has(tok);
};
/** Möjliga meningsgränser: efter punkt, utropstecken, frågetecken eller … och före stor bokstav, citattecken eller parentes (inte en siffra). */
const SENTENCE_GAP = /(?<=[.!?…])\s+(?=[\p{Lu}"”“»(])/gu;
/** Texten som meningar och mellanrummen mellan dem: mening, mellanrum, mening, … Ingen gräns efter en förkortning. */
function sentenceParts(text: string): string[] {
  const parts: string[] = [];
  let last = 0;
  for (const m of text.matchAll(SENTENCE_GAP)) {
    const before = text.slice(last, m.index);
    if (endsWithAbbreviation(before)) continue;
    parts.push(before, m[0]);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return parts;
}
const withoutEnd = (s: string): string => s.replace(/[.!?…]+\s*$/u, "");

/**
 * Punkt 1 och 2: parenteser som bara är en hänvisning och hela meningar som bara är en källuppgift tas bort – inget annat, och bara när
 * de bevisligen är en hänvisning (definiteSource) och varje datum och veckonummer i dem pekar bakåt (pastOnly med ctx: månaden som
 * bedöms och källornas dagar). En mening skrivs aldrig om
 * och ingen annan text ändras: utan något att ta bort kommer texten tillbaka exakt som den var. Tom sträng när inget är kvar (texten
 * var bara källuppgifter).
 */
export function stripSafeSourceRefs(text: string, ctx?: SourceRefContext): string {
  const removable = (unit: string) => definiteSource(unit) && pastOnly(unit, ctx);
  let out = text.replace(PARENS, (m, a: string | undefined, b: string | undefined) => {
    const inner = a ?? b ?? "";
    return parenIsRef(inner) && removable(inner) ? "" : m;
  });
  // En parentes först i texten lämnar inget mellanslag före – mellanslaget efter den tas bort i stället.
  if (out !== text) out = out.replace(/^\s+/, "");
  const parts = sentenceParts(out);
  // En ren källuppgift tas bort med mellanrummet efter sig.
  const kept: string[] = [];
  let removed = false;
  for (let i = 0; i < parts.length; i += 2) {
    const s = parts[i];
    if (sourceOnly(withoutEnd(s)) && removable(s)) {
      removed = true;
      continue;
    }
    if (kept.length) kept.push(parts[i - 1] ?? " ");
    kept.push(s);
  }
  return removed ? kept.join("").trim() : out;
}

// ---- Kontrollen: hänvisningar som står kvar (bara läsning)
/** Underlaget för kontrollen: månaden som bedöms (planens kommande möten är inga hänvisningar) och källornas dagar. */
export type SourceRefContext = { month?: MonthKey; checkIns?: readonly Pick<ApprovedCheckIn, "heldAt">[]; notes?: readonly Pick<DraftNote, "date">[] };
/** Hänvisningar oavsett datum – varje mönster är en källa eller coachens dokumentation, aldrig en vanlig mening om aktiviteten. */
const REF_PATTERNS: readonly RegExp[] = [
  // "enligt anteckningen", "enligt mötesrapporten 24 nov", "enligt coachen"
  new RegExp(`${WB}enligt\\s+${SRC_DET}(?:${SRC_NOUN}|${COACH_NOUN}|${ATT_NOUN})`, "iu"),
  // "av anteckningen", "i mötesrapporten", "ur dokumentationen", "från anteckningarna"
  new RegExp(`${WB}(?:i|av|ur|från)\\s+${SRC_DET}(?:${NOTE_WORD}(?:en|ar|arna)?|mötesrapport(?:en|er|erna)?|dokumentation(?:en)?|journal(?:en|er|erna)?|underlaget)(?![\\p{L}])`, "iu"),
  // "framgår av kartläggningen", "står i avstämningen", "framkom i kartläggningen", "framgår av närvaron"
  new RegExp(`${WB}${SOURCE_VERB}\\s+(?:det\\s+)?(?:av|i|ur)\\s+${SRC_DET}(?:${SRC_NOUN}|${ATT_NOUN})`, "iu"),
  // "Av kartläggningen framgår", "I avstämningen den 3 november står", "I kartläggningen framkom att …"
  new RegExp(`${WB}(?:av|i|ur)\\s+${SRC_DET}(?:${SRC_NOUN}|${ATT_NOUN})[^.!?…]{0,60}?\\s${SOURCE_VERB}`, "iu"),
  // Kartläggningen eller närvaron som den som visar: "Kartläggningen visar att …", "Närvaron under november tyder på …"
  new RegExp(`${WB}${SRC_DET}(?:kartläggning(?:en|arna)|${ATT_NOUN})(?:\\s+[\\p{L}\\p{N}]+){0,3}?\\s+${SHOW_VERB}`, "iu"),
  // Källan först i meningen: "Mötesrapporten nämner …", "Anteckningarna visar …", "Dokumentationen beskriver …"
  new RegExp(`(?:^|[.!?…]\\s+)${SRC_DET}(?:mötesrapport(?:en|erna)|${NOTE_WORD}(?:en|arna)|dokumentationen|journalen|underlaget)(?![\\p{L}])`, "iu"),
  // "anteckningen från den 9 november", "mötesrapport 24 nov"
  new RegExp(`${WB}(?:${NOTE_WORD}|mötesrapport|avstämning)(?:en|ar|arna|er|erna)?\\s+(?:från\\s+)?(?:den\\s+)?${DAY_MONTH}`, "iu"),
  /(?<![\p{L}])käll(?:a|an|or|orna)\s*:/iu,
  // En parentes som börjar med ett datum men har mer innehåll: "(9 nov hos …)"
  new RegExp(`[([]\\s*(?:den\\s+)?${DATE_ANY}`, "iu"),
  new RegExp(`${WB}(?:coachens|coachernas)\\s+(?:anteckning|mötesrapport|avstämning|dokumentation)\\p{L}*`, "iu"),
  // Coachen som källa: "Coachen noterade …", "… konstaterar coachen", "Som coachen har antecknat …"
  new RegExp(`${WB}${COACH_NOUN}\\s+(?:har\\s+|hade\\s+)?${NOTED_VERB}`, "iu"),
  new RegExp(`${WB}${NOTED_VERB}\\s+${COACH_NOUN}`, "iu"),
  // "Coachen beskrev att …", "… skrev coachen att …"
  new RegExp(`${WB}${COACH_NOUN}\\s+(?:har\\s+|hade\\s+)?${TOLD_VERB}[^.!?…]{0,60}?\\satt(?![\\p{L}])`, "iu"),
  new RegExp(`${WB}${TOLD_VERB}\\s+${COACH_NOUN}\\s+att(?![\\p{L}])`, "iu"),
  // "Det noterades att …", "… dokumenterades …" – dokumentationen som händelse
  /(?<![\p{L}])(?:noterades|antecknades|dokumenterades|konstaterades)(?![\p{L}])/iu,
  // Mötet med coachen i dåtid: "Vid avstämningen berättade …", "Under coachmötet, diskuterades …", "vid den senaste avstämningen"
  new RegExp(`${WB}(?:vid|på|under|efter|i)\\s+(?:den\\s+|det\\s+)?(?:senaste\\s+)?${CHECKIN_NOUN}\\s*,?\\s+${PAST_VERB}`, "iu"),
  new RegExp(`${WB}(?:vid|på|under|efter|i)\\s+(?:den\\s+|det\\s+)?senaste\\s+(?:${CHECKIN_NOUN}|${MEETING_NOUN})`, "iu"),
  // Mötet ensamt i dåtid (granskningen 2026-12-03): "Vid mötet berättade deltagaren …", "Under samtalet framkom …" – inte planens "Vid
  // mötet har deltagaren med sig …" och inte ett möte med eller hos någon annan
  new RegExp(`${WB}(?:vid|på|under)\\s+(?:den\\s+|det\\s+)?${BARE_MEETING}\\s*,?\\s+(?:${PRETERITE}|${PASSIVE})`, "iu"),
  // Verbet före mötet: "Deltagaren berättade vid avstämningen att …", "Det framkom på mötet att …"
  new RegExp(`${WB}${PAST_VERB}\\s+(?:vid|på|under)\\s+(?:den\\s+|det\\s+)?(?:senaste\\s+)?(?:${CHECKIN_NOUN}|${BARE_MEETING})`, "iu"),
  // Ett datum som etikett först i meningen: "18 nov: Ringde …", "Den 9 november – …"
  new RegExp(`(?:^|[.!?…]\\s+)(?:den\\s+)?${DAY_MONTH}\\s*(?::|–|—)\\s*`, "iu"),
];
/** "Vid mötet den 24 november" – en hänvisning när datumet ligger i månaden som bedöms eller månaden före (inte planens kommande möte). */
const MEETING_DATED = new RegExp(`${WB}(?:vid|på|under|efter|i)\\s+(?:det\\s+)?(?:senaste\\s+)?${MEETING_NOUN}\\s+(?:den\\s+)?(${DATE_ANY})(?!\\s+(?:med|hos)(?![\\p{L}]))`, "giu");
/** Ett datum sist efter tankstreck eller kommatecken ("… CV – 9 nov.") – en hänvisning när det är en källas dag. */
const TRAIL_DATE = new RegExp(`(?:[–—-]|,)\\s*(?:den\\s+)?(${DATE_ANY})\\s*[.!?…]?\\s*(?=$|[.!?…]?\\s+[\\p{Lu}\\d])`, "gu");

/**
 * Har texten en hänvisning till underlaget kvar (Karims beslut 2026-12-02 d)? Bara läsning – texten ändras aldrig. Då fylls utkastet
 * inte i automatiskt (needsReview) och sidan märker det "kontrollera". Hellre en text för mycket till coachen än en hänvisning i
 * kommunens rapport: kontrollen tar också ordagranna citat (citattecken runt minst tre ord). ctx: månaden som bedöms och källornas
 * dagar – "Vid mötet den 24 november …" räknas när datumet är i månaden (eller månaden före) eller en källas dag, aldrig planens
 * kommande möte ("Vid mötet den 9 december ska …"). Utan månad räknas varje sådant datum.
 */
export function hasSourceRefs(text: string, ctx: SourceRefContext = {}): boolean {
  const t = text.trim();
  if (!t) return false;
  if (REF_PATTERNS.some((re) => re.test(t))) return true;
  for (const m of t.matchAll(QUOTED)) if ((m[1] ?? m[2]).split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length >= LEVEL_QUOTE_MIN_WORDS) return true;
  // En parentes eller mening som ser ut som en ren källuppgift men inte togs bort (datumet pekar framåt eller månaden saknas):
  // "(mötesrapport v. 50)", "Avstämning den 9 december." – märks, så att coachen avgör (stripSafeSourceRefs tar bara bort det bakåt).
  for (const m of t.matchAll(PARENS)) if (parenIsRef(m[1] ?? m[2] ?? "")) return true;
  // Här delas texten generöst (också före en siffra och efter en förkortning): kontrollen bara läser, så en delning för mycket kan bara
  // ge ett märke till – "2 godkända mötesrapporter." och "… i nov. Se mötesrapporten." märks fast städningen inte tar bort dem.
  for (const s of t.split(/(?<=[.!?…])\s+/u)) if (sourceOnly(withoutEnd(s))) return true;
  const month = ctx.month ? Number(ctx.month.slice(5, 7)) : null;
  const prev = month ? ((month + 10) % 12) + 1 : null;
  const days = sourceDays(ctx);
  const isSourceDay = (x: { month: number; day: number }) => days.has(`${x.month}-${x.day}`);
  for (const m of t.matchAll(MEETING_DATED)) {
    if (datesIn(m[1]).some((d) => month == null || d.month === month || d.month === prev || isSourceDay(d))) return true;
  }
  if (days.size) for (const m of t.matchAll(TRAIL_DATE)) if (datesIn(m[1]).some(isSourceDay)) return true;
  return false;
}

/** Texten när inget är kvar efter städningen. */
export const DRAFT_NOT_FOUND_TEXT = "Framgår inte";

/**
 * Utkastet efter städningen och kontrollen (samordnarens beslut 2026-12-03, se ovan) – när utkastet skrivs, efter zod-valideringen:
 * Vertex (validateDraft), den simulerade AI:n och jobbet. Bara texten: källorna (sources, sourceIds) och nivåförslagets citat rörs
 * inte – de är interna. Ett utkast utan belägg (noEvidence) lämnas som det är.
 *   städningen  stripSafeSourceRefs – parenteser som bara är hänvisningar och meningar som bara är källuppgifter, inget annat
 *   kontrollen  har texten en hänvisning kvar (hasSourceRefs med underlaget ctx) märks utkastet needsReview: det fylls aldrig i
 *               automatiskt och står kvar som förslag till coachen. En redan märkt text förblir märkt (idempotent).
 *   tomt        var texten bara källuppgifter blir utkastet "Framgår inte" – utom med ett kontrollerat nivåförslag (keepLevel): då står
 *               den ursprungliga texten kvar, märkt needsReview, så att nivåns belägg aldrig försvinner tyst.
 */
export function cleanDraftText(d: DraftText, ctx?: SourceRefContext, keepLevel?: (s: DraftLevelSuggestion) => boolean): DraftText {
  if (d.noEvidence) return d;
  const text = stripSafeSourceRefs(d.text, ctx);
  if (!text.trim()) {
    if (d.levelSuggestion && keepLevel?.(d.levelSuggestion)) return { ...d, needsReview: true };
    return { text: DRAFT_NOT_FOUND_TEXT, sources: [], sourceIds: [], noEvidence: true };
  }
  const review = d.needsReview === true || hasSourceRefs(text, ctx);
  const out: DraftText = text === d.text ? { ...d } : { ...d, text };
  if (review) out.needsReview = true;
  else delete out.needsReview;
  return out;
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
