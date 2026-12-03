// Instruktioner och svarsscheman till Gemini (Vertex AI). Svaren valideras ALLTID efteråt mot appens zod-scheman
// (src/features/_shared/ai-port.ts) – schemat här styr bara modellens utdata (OpenAPI-delmängden i Vertex AI:s responseSchema).
// Kärnan i instruktionerna är SPEC §8.3 (AI_CORE_INSTRUCTIONS, EXTRACT_INSTRUCTIONS): dokumentationsstöd, inga beslut, inga
// diagnoser, belägg = citat + tidpunkt, "Framgår inte" när belägg saknas. AI föreslår aldrig samlad status, avslutsorsak eller
// resultat – de fälten finns inte i något schema. Progressionsnivån föreslås bara i utkastet per område (monthly_area, Karims
// beslut 2026-10-22): nivå 1–3 med ett ordagrant citat ur underlaget, kontrollerat av appen (verifyLevelSuggestion).
// Karims beslut 2026-12-02: texten går till kommunens månadsrapport och hänvisar aldrig till underlaget (inga datum för
// anteckningar eller mötesrapporter, inga "enligt anteckningen", inga ordagranna citat). Appen skriver aldrig om texten: den tar bara
// bort rena hänvisningar (parenteser med datum, meningar som bara är en källuppgift), och en text med en hänvisning kvar fylls inte i
// automatiskt (cleanDraftText – samordnarens beslut 2026-12-03). Därför ska modellen skriva rätt från början.
// Den godkända kartläggningen är bakgrund för text och plan (usedIntake) – aldrig belägg för en nivå.
import { ACTIVITY_TYPES, OBSTACLES } from "@/data/seed/constants";
import { EMPLOYER_CONTACT_COUNTS, GOAL_STATUSES } from "@/data/schema";
import {
  AI_CORE_INSTRUCTIONS, draftInputFor, EXTRACT_INSTRUCTIONS, LEVEL_QUOTE_MAX, LEVEL_QUOTE_MIN, LEVEL_QUOTE_MIN_WORDS, type DraftInput, type DraftIntake, type DraftOptions, type DraftTemplateKey,
  type Transcript,
} from "@/features/_shared/ai-port";
import type { AudioPurpose } from "@/features/_shared/audio-port";
import { caseNoteKindLabel } from "@/core/labels";
import { fmtDateShort } from "@/core/time";

/** Typer av arbetsgivarkontakt i veckoavstämningen (samma som formuläret, src/features/coach/screens/avstamning.tsx). */
export const EMPLOYER_CONTACT_TYPES = ["ansökan", "intervju", "praktikkontakt", "studiebesök"] as const;

/** Språknamn i instruktionerna (deltagarens språk). Okänt språk: koden. */
const LANGUAGE_NAMES: Record<string, string> = { sv: "svenska", en: "engelska", ar: "arabiska", so: "somaliska", fi: "finska", fa: "persiska", ti: "tigrinska", tr: "turkiska", uk: "ukrainska", pl: "polska" };
export const languageName = (code: string): string => LANGUAGE_NAMES[code] ?? code;

// ---------------------------------------------------------------- Svarsscheman (Vertex AI: OpenAPI-delmängd)
export type ResponseSchema = { type: "STRING" | "NUMBER" | "INTEGER" | "BOOLEAN" | "ARRAY" | "OBJECT"; [k: string]: unknown };
const str = (extra: Record<string, unknown> = {}): ResponseSchema => ({ type: "STRING", ...extra });
const num = (extra: Record<string, unknown> = {}): ResponseSchema => ({ type: "NUMBER", ...extra });
const bool = (): ResponseSchema => ({ type: "BOOLEAN" });
const arr = (items: ResponseSchema, extra: Record<string, unknown> = {}): ResponseSchema => ({ type: "ARRAY", items, ...extra });
const obj = (properties: Record<string, ResponseSchema>, extra: Record<string, unknown> = {}): ResponseSchema => ({
  type: "OBJECT",
  properties,
  required: Object.keys(properties),
  propertyOrdering: Object.keys(properties),
  ...extra,
});

/** Transkriptet: språket och segmenten. Hela texten byggs av segmenten (halverar antalet utdatatoken). */
export const TRANSCRIPT_RESPONSE_SCHEMA = obj({
  language: str({ description: "Språket som talades, ISO 639-1 (två små bokstäver)" }),
  segments: arr(
    obj({
      start: num({ description: "Start i sekunder från inspelningens början" }),
      end: num({ description: "Slut i sekunder" }),
      speaker: str({ nullable: true, description: "Talaren om den går att avgöra, annars null" }),
      text: str({ description: "Det som sades, ordagrant" }),
    }),
  ),
});

const evidence = (value: ResponseSchema): ResponseSchema =>
  obj({
    value: { ...value, nullable: true },
    quote: str({ description: "Kort ordagrant citat ur transkriptet, eller \"Framgår inte\"" }),
    t: num({ nullable: true, description: "Citatets starttid i sekunder, null om belägg saknas" }),
    noEvidence: bool(),
  });

/** Veckoavstämningen (samma fält som CheckInExtractSchema – ingen samlad status). */
export const CHECK_IN_RESPONSE_SCHEMA = obj({
  attendanceComment: evidence(str()),
  goalStatus: evidence(str({ enum: [...GOAL_STATUSES] })),
  nextGoal: evidence(str()),
  phase: evidence({ type: "INTEGER" }),
  activitiesDone: evidence(arr(str({ enum: [...ACTIVITY_TYPES] }))),
  employerContacts: evidence(obj({ count: str({ enum: [...EMPLOYER_CONTACT_COUNTS], nullable: true }), types: arr(str({ enum: [...EMPLOYER_CONTACT_TYPES] })) })),
  obstacles: evidence(arr(str({ enum: [...OBSTACLES] }))),
  note: evidence(str()),
});

/**
 * Utkastet: texten, vilka avstämningar och anteckningar den bygger på och om närvaron och kartläggningen användes. Källornas namn
 * sätter appen själv. levelSuggestion (bara för ett progressionsområde, annars null): nivå 1–3 med ett ordagrant citat och källans id.
 */
export const DRAFT_RESPONSE_SCHEMA = obj({
  text: str({ description: "Saklig svenska till kommunens månadsrapport – utan datum, källhänvisningar eller citat ur underlaget" }),
  sourceIds: arr(str(), { description: "Id för de godkända avstämningar och anteckningar som texten bygger på" }),
  usedAttendance: bool(),
  usedIntake: bool(),
  noEvidence: bool(),
  levelSuggestion: obj(
    {
      level: { type: "INTEGER", description: "Föreslagen progressionsnivå: 1, 2 eller 3" },
      quote: str({ description: "Ordagrant citat ur källan som tydligt visar nivån" }),
      sourceId: str({ description: "Id för avstämningen eller anteckningen som citatet kommer från" }),
    },
    { nullable: true, description: "Bara för ett progressionsområde och bara med belägg – annars null" },
  ),
});

export const TRANSLATION_RESPONSE_SCHEMA = obj({ text: str() });

// ---------------------------------------------------------------- Instruktioner
const SPEAKERS: Record<AudioPurpose, string> = {
  checkin: "Det är ett samtal mellan en jobbcoach och en deltagare. Ange talaren som \"Coach\" eller \"Deltagare\" när det går att avgöra, annars null.",
  dictation: "En handläggare talar in en text. Ange talaren som null.",
  participant: "Det är deltagaren som talar. Ange talaren som \"Deltagare\".",
};

export function transcribeInstructions(purpose: AudioPurpose, language: string): string {
  return [
    "Du transkriberar ljud åt ett dokumentationsstöd. Du fattar inga beslut och bedömer inte personen.",
    `Transkribera ljudet ordagrant på det språk som talas (förväntat språk: ${languageName(language)}). Översätt inte.`,
    "Dela upp i segment: ett segment per yttrande eller mening, med start och slut i sekunder från inspelningens början.",
    SPEAKERS[purpose],
    "Skriv bara det som faktiskt sägs. Lägg inte till, sammanfatta eller rätta något. Det som inte går att höra skrivs [ohörbart].",
    "Ange språket som talades som ISO 639-1-kod (två små bokstäver).",
    "Svara endast med JSON enligt schemat.",
  ].join("\n");
}

const list = (xs: readonly string[]) => xs.map((x) => `"${x}"`).join(", ");

/** Instruktionerna för veckoavstämningen: SPEC §8.3 (EXTRACT_INSTRUCTIONS) + fältens regler och tillåtna värden. */
export function checkInExtractInstructions(base: string = EXTRACT_INSTRUCTIONS.check_in): string {
  return [
    base,
    "",
    "Regler för svaret:",
    "- Varje fält har value, quote, t och noEvidence.",
    "- quote är ett kort ordagrant citat ur transkriptet (högst 200 tecken). t är citatets starttid i sekunder (talet inom hakparentes före raden).",
    "- Finns inget belägg i samtalet: value null, quote \"Framgår inte\", t null och noEvidence true. Gissa aldrig.",
    "- attendanceComment: ett kort förslag till kommentar om närvaron (högst 200 tecken): vilka dagar eller tillfällen deltagaren var med, frånvaro och skäl, om frånvaron var anmäld i förväg och vad som bestämts efter frånvaro. Sätt aldrig närvarostatus – den registreras av coachen i Närvaro. Säger samtalet inget om närvaron: noEvidence.",
    `- goalStatus: ${list(GOAL_STATUSES)} (veckomålet nåddes, nåddes delvis, nåddes inte).`,
    "- nextGoal: nästa veckas mål med deltagarens egna ord, kort.",
    "- phase: bara om en fas (siffra) nämns uttryckligen.",
    `- activitiesDone: bara värden ur listan ${list(ACTIVITY_TYPES)}.`,
    `- employerContacts: count ${list(EMPLOYER_CONTACT_COUNTS)} och types ur listan ${list(EMPLOYER_CONTACT_TYPES)}.`,
    `- obstacles: bara värden ur listan ${list(OBSTACLES)}. Hälsa beskrivs aldrig som diagnos.`,
    "- note: en kort saklig anteckning om veckan (högst tre meningar). quote är det citat anteckningen främst bygger på.",
  ].join("\n");
}

/** Transkriptet som text till extract: "[96] Deltagare: …" (sekunder, talare). */
export function transcriptForPrompt(t: Transcript): string {
  if (!t.segments.length) return t.text;
  return t.segments.map((s) => `[${Math.round(s.start)}] ${s.speaker ? `${s.speaker}: ` : ""}${s.text}`).join("\n");
}

/** "narvaro_rutiner" -> "narvaro rutiner" (områdets nyckel i avtalskonfigurationen). */
const areaName = (key: string) => key.replace(/_/g, " ");

export function draftInstructions(templateKey: DraftTemplateKey, opts: DraftOptions = {}): string {
  const area = templateKey.startsWith("monthly_area:");
  const task =
    templateKey === "monthly_summary"
      ? "Skriv en sammanfattning av månaden (två till fyra meningar): deltagande, genomförda aktiviteter, arbetsgivarkontakter och hur veckomålen gått."
      : templateKey === "monthly_plan"
        ? "Skriv en plan för nästa månad (en till tre meningar) utifrån den senaste godkända avstämningens mål, aktiviteter och hinder och kartläggningens mål och yrkesspår."
        : `Skriv en kort, konkret observation (en till tre meningar) för progressionsområdet "${areaName(templateKey.slice("monthly_area:".length))}". Beskriv bara det som framgår av underlaget.`;
  // Skalans texter ur avtalskonfigurationen (cfg.progression.scale) när anroparen skickar dem.
  const scale = (["1", "2", "3"] as const).filter((k) => opts.levelScale?.[k]).map((k) => `${k} = ${opts.levelScale?.[k]}`).join(", ");
  const levelRules = area
    ? [
        "Du får bara FÖRESLÅ progressionsnivå 1, 2 eller 3 i levelSuggestion – och bara när ett citat ur en godkänd avstämning eller en anteckning tydligt visar förändringen på den nivån jämfört med föregående månad. Appen kontrollerar citatet och fyller i förslaget märkt som AI; coachen går igenom, ändrar och godkänner.",
        ...(scale ? [`Skalan: ${scale}.`] : []),
        `levelSuggestion.quote: ordagrant citat ur en iakttagelse – mötesrapportens anteckning eller anteckningens text (${LEVEL_QUOTE_MIN}–${LEVEL_QUOTE_MAX} tecken, minst ${LEVEL_QUOTE_MIN_WORDS} ord), utan omskrivning, och citatet ska handla om just det här området. levelSuggestion.sourceId: källans id i underlaget. Nästa veckas mål är en plan och aldrig belägg. Närvarosiffror och kryssrutornas värden (aktiviteter, hinder, typ av arbetsgivarkontakt) räcker inte heller som belägg för en nivå. Kartläggningen är aldrig belägg för en nivå – citera den aldrig i levelSuggestion.`,
        "Finns inget sådant citat: levelSuggestion null. Nivå 0 föreslås aldrig – den är standard. Gissa aldrig och bedöm aldrig motivation eller personlighet.",
      ]
    : ["levelSuggestion: alltid null."];
  return [
    AI_CORE_INSTRUCTIONS,
    "",
    "Du skriver ett utkast till coachens månadsbedömning. Coachen läser, ändrar och godkänner. Underlaget är bara godkända avstämningar, registrerad närvaro, coachernas anteckningar i deltagarkortet och den godkända kartläggningen.",
    "Anteckningarna är korta arbetsanteckningar. Återge bara det som står i dem, sakligt och utan tolkning. Personnummer är redan borttagna – skriv aldrig personnummer.",
    ...(templateKey === "monthly_plan"
      ? [
          "Kartläggningen (erfarenhet, utbildning, språk, digital vana, körkort, mål, valt yrkesspår och mål för första veckan) är bakgrund för planen.",
          "Planen tar aldrig med anpassningar eller hälsa – bara mål och aktiviteter för nästa månad.",
        ]
      : ["Kartläggningen (erfarenhet, utbildning, språk, digital vana, körkort, mål, valt yrkesspår, anpassningar och mål för första veckan) är bakgrund för texten. Anpassningar och hälsa återges bara funktionellt."]),
    "Texten går ordagrant in i kommunens månadsrapport. Skriv saklig svenska utan hänvisningar till underlaget: inga datum för anteckningar eller mötesrapporter, inga parenteser med datum som \"(9 nov)\" eller \"(18 nov: …)\", inga fraser som \"enligt anteckningen\", \"enligt avstämningen den 24 november\" eller \"av kartläggningen framgår\", och citera aldrig coachernas anteckningar ordagrant. Källorna anger du bara i sourceIds, usedAttendance och usedIntake.",
    "Skriv om det som hänt, inte om dokumentationen: aldrig \"Coachen noterade …\", \"Vid mötet den 24 november …\", \"Vid avstämningen …\", \"Av mötesrapporten framgår …\", \"Mötesrapporten visar …\", \"I anteckningen står …\" eller \"enligt coachen\". Skriv i stället till exempel \"Deltagaren har uppdaterat sitt CV.\" eller \"Deltagaren har sökt tre tjänster inom lager.\".",
    "Appen skriver aldrig om din text. En text som ändå hänvisar till underlaget fylls inte i automatiskt – coachen måste skriva om den.",
    "Sätt aldrig samlad status, avslutsorsak eller resultat, placera aldrig deltagaren i en nivå och skriv inga omdömen om personen.",
    task,
    ...levelRules,
    "sourceIds: id för de avstämningar och anteckningar som texten bygger på (bara id som finns i underlaget). usedAttendance: true om texten bygger på närvaron. usedIntake: true om texten bygger på kartläggningen.",
    "Räcker underlaget inte: noEvidence true, text \"Framgår inte\", sourceIds tom lista, usedAttendance false, usedIntake false och levelSuggestion null.",
  ].join("\n");
}

/**
 * Kartläggningens fält i underlaget (svenska nycklar, bara textfälten – draftIntake). Planen (monthly_plan) får aldrig
 * anpassningarna – nyckeln finns inte i planens underlag (draftInputFor tömmer den redan; här en gång till).
 */
const intakeForPrompt = (x: DraftIntake, templateKey: DraftTemplateKey) => ({
  arbetslivserfarenhet: x.workExperience, utbildning: x.education, sprak: x.languageNotes, digitalVana: x.digitalSkills, korkort: x.drivingLicence,
  malForArbete: x.workGoals, valtYrkesspar: x.chosenTrack, ...(templateKey === "monthly_plan" ? {} : { anpassningar: x.adaptations }), malForForstaVeckan: x.firstWeekGoal,
});

/**
 * Underlaget till draft som JSON-text: bara godkända uppgifter, anteckningarna (id, dag, typ, text utan personnummer) och den
 * godkända kartläggningens textfält – aldrig författarens namn, nivå, grupper eller taggar. Planen utan anpassningarna.
 */
export function draftInputForPrompt(input0: DraftInput, templateKey: DraftTemplateKey = "monthly_summary"): string {
  const input = draftInputFor(input0, templateKey);
  const att = input.attendance;
  const count = (...s: string[]) => att.filter((x) => s.includes(x.status)).length;
  return JSON.stringify({
    manad: input.month,
    avstamningar: input.checkIns.map((c) => ({
      id: c.id,
      datum: fmtDateShort(c.heldAt),
      veckomal: c.goalStatus,
      nastaMal: c.nextGoal,
      fas: c.phase,
      aktiviteter: c.activitiesDone,
      arbetsgivarkontakter: c.employerContacts,
      hinder: c.obstacles,
      anteckning: c.note,
    })),
    narvaro: { registreradeTillfallen: att.length, narvarande: count("present", "late"), senAnkomst: count("late"), giltigFranvaro: count("absent_valid"), ogiltigFranvaro: count("absent_invalid") },
    anteckningar: input.notes.map((n) => ({ id: n.id, datum: fmtDateShort(n.date), typ: caseNoteKindLabel(n.kind), text: n.text })),
    kartlaggning: input.intake ? intakeForPrompt(input.intake, templateKey) : null,
  });
}

export function translateInstructions(from: string, to: string): string {
  return [
    `Du översätter en deltagares röstmeddelande från ${languageName(from)} till ${languageName(to)} åt en jobbcoach.`,
    "Översätt troget och fullständigt. Behåll betydelsen, lägg inte till, ta inte bort och tolka inte. Namn, siffror och datum oförändrade.",
    "Svara endast med JSON enligt schemat.",
  ].join("\n");
}
