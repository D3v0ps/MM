// Karims beslut 2026-12-02 i AI-adaptern:
//   (d) texten som går in i månadsrapporten hänvisar aldrig till underlaget – inga datum för anteckningar eller mötesrapporter,
//       inga "enligt anteckningen", inga citat ur anteckningarna (stripSourceRefs, på servern oavsett leverantör). Källorna står
//       kvar internt (sources).
//   (e) den godkända kartläggningen är underlag för text och plan – bara textfälten, bara med samtycke, personnummer tvättade –
//       men aldrig belägg för en progressionsnivå (verifyLevelSuggestion).
import { describe, expect, it, vi } from "vitest";
import { PNR_SCRUBBED } from "@/core/validation";
import type { CheckIn, IntakeAssessment } from "@/data/schema";
import { CASE_NOTE_MAX } from "@/data/schema";
import { DRAFT_RESPONSE_SCHEMA, draftInputForPrompt, draftInstructions } from "@/server/ai/prompts";
import {
  approvedCheckIns, assertApprovedInput, ATTENDANCE_SOURCE_LABEL, cleanDraftText, DRAFT_INPUT_KEYS, draftInputFor, draftIntake, requireMonthSource, DraftTextSchema, hasSourceRefs, INTAKE_DRAFT_FIELDS, INTAKE_SOURCE_ID,
  INTAKE_SOURCE_LABEL, stripSourceRefs, verifyLevelSuggestion, type DraftInput, type DraftIntake,
} from "./ai-port";
import { simulatedDraft } from "./ai-sim";

vi.mock("server-only", () => ({}));
const { validateDraft } = await import("@/server/ai/vertex");

const ci = (id: string, heldAt: string, p: Partial<CheckIn> = {}): CheckIn => ({
  id, caseId: "case-1", heldAt, durationMin: 45, mode: "fysiskt", inputMethod: "manual", goalStatus: "yes", nextGoal: "Söka två jobb i lager", phase: 3,
  activitiesDone: ["Yrkesspecifika moment"], employerContacts: { count: "1", types: ["intervju"] }, overallStatus: "green", obstacles: [],
  note: "Klarade veckans moment utan stöd. Tog egna initiativ.", status: "approved", approvedBy: "u-amira", approvedAt: heldAt, aiRunId: null, docMinutes: null, ai: null, version: 1, ...p,
});
const intakeRow = (p: Partial<IntakeAssessment> = {}): IntakeAssessment => ({
  id: "ia-1", caseId: "case-1", workExperience: "Har arbetat på lager i fem år med plock och pack.", education: "SFI kurs D", languageNotes: "Förstår vardagssvenska.",
  digitalSkills: "Använder e-post själv", drivingLicence: "B-körkort", workGoals: "Arbete inom lager och logistik", chosenTrack: "Truckförare A+B",
  adaptations: "Behöver skriftliga instruktioner", firstWeekGoal: "Slutföra kartläggningen", status: "approved", approvedBy: "u-amira", approvedAt: "2026-12-16T15:30", version: 1, ...p,
});
const intake = draftIntake(intakeRow()) as DraftIntake;
const input: DraftInput = {
  caseId: "case-1", month: "2027-01",
  checkIns: approvedCheckIns([ci("ci-1", "2027-01-08T10:00"), ci("ci-2", "2027-01-15T10:00", { note: "Kom i tid alla dagar. Arbetade med CV." })]),
  attendance: [{ status: "present" }, { status: "late" }],
  notes: [{ id: "note-1", date: "2027-01-26", kind: "practical", text: "Har fått egna skyddsskor och arbetskläder till yrkesmomenten." }],
  intake,
};

describe("(d) inga källhänvisningar i texten till månadsrapporten (stripSourceRefs)", () => {
  it("exemplen ur produktionen: datum i parentes, 'enligt anteckning', 'enligt avstämning', citat i parentes", () => {
    expect(stripSourceRefs("Under månaden har deltagaren fått stöd (9 nov, 11 nov).")).toBe("Under månaden har deltagaren fått stöd.");
    // Den inledande hänvisningen tas bort och ordföljden rättas (inte "behöver deltagaren …").
    expect(stripSourceRefs("Enligt anteckning den 10 november behöver deltagaren stöd med sitt CV.")).toBe("Deltagaren behöver stöd med sitt CV.");
    expect(stripSourceRefs("Kontakt har tagits med två arbetsgivare, enligt avstämning den 24 november.")).toBe("Kontakt har tagits med två arbetsgivare.");
    expect(stripSourceRefs("Deltagaren har sökt flera tjänster (18 nov: \"Vi har idag sökt tre tjänster inom lager\").")).toBe("Deltagaren har sökt flera tjänster.");
    expect(stripSourceRefs("(18 nov: \"Vi har idag sökt …\")")).toBe("");
  });

  it("fler former: 'Av anteckningen framgår att', 'enligt anteckningen' mitt i meningen, '(Källa: …)', 'Ur anteckningarna – 12 jan:'", () => {
    expect(stripSourceRefs("Av anteckningen framgår att deltagaren behöver mer stöd.")).toBe("Deltagaren behöver mer stöd.");
    expect(stripSourceRefs("Deltagaren har, enligt anteckningen, sökt tre jobb. Hen kom i tid.")).toBe("Deltagaren har sökt tre jobb. Hen kom i tid.");
    expect(stripSourceRefs("Deltagaren har enligt anteckningen sökt tre jobb.")).toBe("Deltagaren har sökt tre jobb.");
    expect(stripSourceRefs("Inga arbetsgivarkontakter framgår. (Källa: 2 godkända mötesrapporter, 8 jan, 22 jan.)")).toBe("Inga arbetsgivarkontakter framgår.");
    expect(stripSourceRefs("Ur anteckningarna – 12 jan: Ringde och sa att det gick bra. 29 jan: Var med på gruppträffen.")).toBe("Ringde och sa att det gick bra. Var med på gruppträffen.");
    expect(stripSourceRefs("Vid avstämningen den 3 december har deltagaren berättat om en intervju.")).toBe("Deltagaren har berättat om en intervju.");
    expect(stripSourceRefs("Från anteckningarna framgår att deltagaren vill jobba i lager.")).toBe("Deltagaren vill jobba i lager.");
    expect(stripSourceRefs("Deltagaren har sökt jobb (enligt anteckningen).")).toBe("Deltagaren har sökt jobb.");
    expect(stripSourceRefs("Enligt kartläggningen har deltagaren erfarenhet från lager.")).toBe("Deltagaren har erfarenhet från lager.");
    // En mening som inte går att rädda tas bort – resten står kvar.
    expect(stripSourceRefs("I mötesrapporten 24 nov framgår att hen vill jobba i lager. Deltagaren kom i tid.")).toBe("Hen vill jobba i lager. Deltagaren kom i tid.");
    expect(stripSourceRefs("Deltagaren sa \"jag vill jobba i lager nu\" vid mötet. Fortsätter med CV.")).toBe("Fortsätter med CV.");
  });

  // Granskningen 2026-12-02: varianter som slapp igenom. Underlaget har mötesrapporter 3, 10, 17 och 24 november och anteckningar
  // 9 och 11 november – datumen som är en källas dag är källhänvisningar (punkt 5 i ai-port.ts).
  const nov: DraftInput = {
    ...input, month: "2026-11",
    checkIns: approvedCheckIns(["2026-11-03T10:00", "2026-11-10T10:00", "2026-11-17T10:00", "2026-11-24T10:00"].map((h, i) => ci(`ci-n${i}`, h))),
    notes: [{ id: "note-n1", date: "2026-11-09", kind: "practical", text: "Ringde om CV." }, { id: "note-n2", date: "2026-11-11", kind: "practical", text: "Sökte jobb." }],
  };
  const CASES: [string, string][] = [
    ["Enligt avstämningarna 3, 10 och 17 november har deltagaren kommit i tid.", "Deltagaren har kommit i tid."],
    ["Deltagaren har, enligt anteckningar från 9 och 11 nov, sökt jobb.", "Deltagaren har sökt jobb."],
    ["Mötesrapporten från 24/11 visar att deltagaren har sökt tre jobb.", "Deltagaren har sökt tre jobb."],
    ["Deltagaren har sökt tre jobb (mötesrapport v. 47).", "Deltagaren har sökt tre jobb."],
    ["Deltagaren har uppdaterat sitt CV [9 nov].", "Deltagaren har uppdaterat sitt CV."],
    ["Deltagaren har uppdaterat sitt CV – 9 nov.", "Deltagaren har uppdaterat sitt CV."],
    ["Vid mötet den 24 november berättade deltagaren om en intervju.", "Deltagaren berättade om en intervju."],
    ["Coachen noterade den 9 nov att deltagaren har sökt två jobb.", "Deltagaren har sökt två jobb."],
    ["Deltagaren sa ’jag vill jobba på lager nu’ vid mötet. Fortsätter med CV.", "Fortsätter med CV."],
    ["Mötesrapporten nämner en intervju. Deltagaren kom i tid.", "Deltagaren kom i tid."],
    ["Anteckningen beskriver ett samtal om CV. Deltagaren kom i tid.", "Deltagaren kom i tid."],
    ["Coachens anteckningar visar framsteg. Deltagaren kom i tid.", "Deltagaren kom i tid."],
    // Ett datum som är en källas dag var som helst i meningen: meningen tas bort.
    ["Praktiken startade den 24 november. Deltagaren kom i tid.", "Deltagaren kom i tid."],
  ];

  it("granskningen: datumlistor, \"visar att\", hakparenteser, tankstreck, mötet den …, enkla citattecken och bara källordet – med underlaget", () => {
    for (const [from, to] of CASES) {
      expect(stripSourceRefs(from, nov), from).toBe(to);
      // Idempotent: städad text städas inte om.
      expect(stripSourceRefs(to, nov), to).toBe(to);
      expect(stripSourceRefs(stripSourceRefs(from, nov), nov), from).toBe(to);
    }
    // Validering (Vertex) och cleanDraftText (jobbet och den simulerade AI:n) använder underlaget.
    expect(cleanDraftText({ text: CASES[6][0], sources: ["Mötesrapport 24 nov"], sourceIds: ["ci-n3"], noEvidence: false }, nov).text).toBe(CASES[6][1]);
    const d = validateDraft({ text: CASES[7][0], sourceIds: ["note-n1"], usedAttendance: false, noEvidence: false, levelSuggestion: null }, nov, "monthly_summary");
    expect(d).toMatchObject({ text: CASES[7][1], sources: ["Anteckning 9 nov"] });
  });

  it("granskningen: utan underlag eller med ett annat datum rörs vanliga meningar med datum inte (planens kommande intervju)", () => {
    for (const t of [
      "Intervju är bokad den 9 december.",
      "Praktiken startar 15 dec – 9 jan.",
      "Deltagaren har sökt 3, 4 och 5 jobb per vecka.",
      "Närvarande vid 3 av 4 registrerade tillfällen.",
    ]) {
      expect(stripSourceRefs(t, nov), t).toBe(t);
      expect(stripSourceRefs(t), t).toBe(t);
    }
    // Utan underlag (sidan som visar ett lagrat utkast) gäller bara de allmänna reglerna: datumet står kvar, hänvisningarna försvinner.
    expect(stripSourceRefs("Praktiken startade den 24 november.")).toBe("Praktiken startade den 24 november.");
    expect(stripSourceRefs("Deltagaren har sökt tre jobb (mötesrapport v. 47).")).toBe("Deltagaren har sökt tre jobb.");
    expect(stripSourceRefs("Enligt avstämningarna 3, 10 och 17 november har deltagaren kommit i tid.")).toBe("Deltagaren har kommit i tid.");
  });

  // Granskningen efter Karims beslut 2026-12-02 (fynd 6 och 7): hänvisningar som städas också utan underlaget – sidan, coachens
  // sparning och rapporten städar lagrad AI-text utan mötesrapporternas och anteckningarnas dagar (servedDraftText). Punkt 6 i ai-port.ts.
  const REWRITE: [string, string][] = [
    ["Vid mötet den 24 november berättade deltagaren om en intervju.", "Deltagaren berättade om en intervju."],
    ["Vid mötet den 24 november var deltagaren positiv till praktiken.", "Deltagaren var positiv till praktiken."],
    ["Under samtalet den 3 dec har deltagaren berättat om en intervju.", "Deltagaren har berättat om en intervju."],
    ["Coachen noterade att deltagaren har sökt två jobb.", "Deltagaren har sökt två jobb."],
    ["Coachen har antecknat att hen behöver stöd med CV:t.", "Hen behöver stöd med CV:t."],
    ["Coachen noterade vid mötet den 24 november att deltagaren kom i tid.", "Deltagaren kom i tid."],
    ["Enligt anteckningen behöver deltagaren stöd med sitt CV.", "Deltagaren behöver stöd med sitt CV."],
    ["Av mötesrapporten framgår att deltagaren har sökt tre jobb.", "Deltagaren har sökt tre jobb."],
    ["I anteckningen från förra veckan står att deltagaren har sökt jobb.", "Deltagaren har sökt jobb."],
    ["I mötesrapporten från mötet med coachen framgår att hen vill jobba i lager.", "Hen vill jobba i lager."],
    ["Enligt coachen har deltagaren sökt tre jobb.", "Deltagaren har sökt tre jobb."],
    ["Deltagaren har, enligt coachen, sökt tre jobb.", "Deltagaren har sökt tre jobb."],
    ["Deltagaren berättade vid mötet den 24 november om en intervju.", "Deltagaren berättade om en intervju."],
    ["Vid mötet den 24 november deltog hen i en gruppövning.", "Hen deltog i en gruppövning."],
    ["Hen skrev vid mötet den 24 november ett personligt brev.", "Hen skrev ett personligt brev."],
    ["Vid mötet den 24 november berättade deltagaren om en intervju. Deltagaren kom i tid.", "Deltagaren berättade om en intervju. Deltagaren kom i tid."],
  ];
  // Hänvisningar där resten inte går att rädda: meningen tas bort i stället för att lämnas trasig ("Beskrivs en intervju.").
  const DROP: string[] = [
    "I anteckningen från 24 november beskrivs en intervju.",
    "I anteckningen från mötet beskrivs en intervju.",
    "Vid avstämningen den 3 december diskuterades CV:t.",
    "Under månaden noterade coachen att deltagaren kom i tid.",
    "Hen och coachen har noterat att CV:t är klart.",
  ];
  // Vanliga meningar – också planens kommande möten och det deltagaren själv noterade – rörs inte.
  const STAY: string[] = [
    "Vid mötet med arbetsgivaren den 9 december ska deltagaren visa sitt CV.",
    "Vid mötet den 9 december ska deltagaren visa sitt CV.",
    "Deltagaren ska visa sitt CV vid mötet den 9 december.",
    // Ord som slutar som ett verb i preteritum men handlar om det som ska hända (granskningen).
    "Vid mötet den 9 december måste deltagaren visa sitt CV.",
    "Deltagaren måste visa sitt CV vid mötet den 9 december.",
    "Vid mötet den 9 december borde deltagaren ta med sitt CV.",
    "Vid mötet den 9 december kommande vecka går vi igenom ansökningarna.",
    "Ett arbete diskuteras vid mötet den 9 december.",
    "Deltagaren har ett möte vid mötet den 9 december.",
    "Deltagaren är inte med vid mötet den 9 december.",
    "Under mötet berättade deltagaren om sin praktik.",
    "Coachen och deltagaren har gått igenom CV:t.",
    "Coachen skrev ett CV tillsammans med deltagaren.",
    "Deltagaren noterade att hen behöver körkort.",
    "Vid kartläggningen framkom behov av skriftliga instruktioner.",
    "Intervju är bokad den 9 december.",
    "Deltagaren har arbetat med flera delar (kartläggning, CV och ansökningar).",
  ];

  it("granskningen (fynd 6 och 7): hänvisningar utan dagarna – mötet den …, Coachen noterade att, Enligt anteckningen, framgår att, I anteckningen från – städas också utan underlaget", () => {
    for (const [from, to] of REWRITE) {
      expect(stripSourceRefs(from), from).toBe(to);
      expect(stripSourceRefs(from, nov), from).toBe(to);
      expect(stripSourceRefs(to), to).toBe(to);
      expect(hasSourceRefs(from), from).toBe(true);
    }
    for (const t of DROP) {
      expect(stripSourceRefs(t), t).toBe("");
      expect(stripSourceRefs(t, nov), t).toBe("");
      expect(stripSourceRefs(`${t} Deltagaren kom i tid.`), t).toBe("Deltagaren kom i tid.");
    }
    for (const t of STAY) {
      expect(stripSourceRefs(t), t).toBe(t);
      expect(hasSourceRefs(t), t).toBe(false);
    }
    // cleanDraftText utan underlag (lagrade utkast): texten städas, källorna står kvar; inget kvar = Framgår inte.
    const d = { text: REWRITE[0][0], sources: ["Mötesrapport 24 nov"], sourceIds: ["ci-n3"], noEvidence: false };
    expect(cleanDraftText(d)).toEqual({ ...d, text: REWRITE[0][1] });
    expect(cleanDraftText({ ...d, text: DROP[0] })).toEqual({ text: "Framgår inte", sources: [], sourceIds: [], noEvidence: true });
  });

  it("granskningen: städningen utan underlaget ändrar aldrig det som städats med underlaget (jobbets text känns igen på sidan och i sparningen)", () => {
    const texts = [...CASES.map(([from]) => from), ...REWRITE.map(([from]) => from), ...DROP, ...STAY, "Intervju är bokad den 9 december. Praktiken startade den 24 november."];
    for (const t of texts) {
      const withSrc = stripSourceRefs(t, nov);
      expect(stripSourceRefs(withSrc), t).toBe(withSrc);
      expect(stripSourceRefs(withSrc, nov), t).toBe(withSrc);
      const without = stripSourceRefs(t);
      expect(stripSourceRefs(without), t).toBe(without);
    }
  });

  it("vanlig text rörs inte: siffror, parenteser utan datum, aktiviteten Kartläggning, avstämningar som möten", () => {
    for (const t of [
      "Närvarande vid 9 av 9 registrerade tillfällen. Ingen ogiltig frånvaro.",
      "Arbetsgivarkontakt registrerad två veckor (intervju, studiebesök).",
      "Deltagaren har deltagit i kartläggning och individuell planering.",
      "Deltagaren har deltagit i alla avstämningar under november.",
      "Mål: Söka två jobb i lager. Fortsatta aktiviteter: cv och ansökningar.",
      // Kartläggning och avstämning är också aktiviteter och möten – utan datum eller "framgår att" är det ingen hänvisning.
      "I kartläggning och individuell planering har deltagaren deltagit aktivt.",
      "Vid kartläggningen framkom behov av skriftliga instruktioner.",
      "Deltagaren har arbetat med flera delar (kartläggning, CV och ansökningar).",
      "Deltagaren har deltagit i avstämningar (varje vecka).",
    ]) {
      expect(stripSourceRefs(t), t).toBe(t);
      expect(hasSourceRefs(t), t).toBe(false);
    }
    expect(hasSourceRefs("Deltagaren har fått stöd (9 nov).")).toBe(true);
  });

  it("cleanDraftText: bara texten städas – källorna, id:na och nivåförslagets citat står kvar; ingen text kvar = Framgår inte", () => {
    const d = { text: "Enligt anteckning den 26 januari har deltagaren fått egna skyddsskor.", sources: ["Anteckning 26 jan"], sourceIds: ["note-1"], noEvidence: false,
      levelSuggestion: { level: 1 as const, quote: "Har fått egna skyddsskor och arbetskläder till yrkesmomenten.", sourceId: "note-1" } };
    const c = cleanDraftText(d);
    expect(c).toEqual({ ...d, text: "Deltagaren har fått egna skyddsskor." });
    expect(DraftTextSchema.parse(c)).toEqual(c);
    expect(cleanDraftText({ text: "(9 nov, 11 nov)", sources: ["Mötesrapport 9 nov"], sourceIds: ["ci-1"], noEvidence: false })).toEqual({
      text: "Framgår inte", sources: [], sourceIds: [], noEvidence: true,
    });
    const none = { text: "Framgår inte av månadens godkända mötesrapporter.", sources: [], sourceIds: [], noEvidence: true };
    expect(cleanDraftText(none)).toBe(none);
  });

  it("Vertex: texten städas efter zod-valideringen och källorna sätts av appen", () => {
    const d = validateDraft({
      text: "Deltagaren har tagit egna initiativ (8 jan), enligt avstämningen den 15 januari.", sourceIds: ["ci-1", "ci-2"], usedAttendance: false, usedIntake: false, noEvidence: false,
      levelSuggestion: null,
    }, input, "monthly_area:sjalvstandighet");
    expect(d.text).toBe("Deltagaren har tagit egna initiativ.");
    expect(d.sources).toEqual(["Mötesrapport 8 jan", "Mötesrapport 15 jan"]);
    // Bara hänvisningar: "Framgår inte".
    expect(validateDraft({ text: "(8 jan, 15 jan)", sourceIds: ["ci-1"], usedAttendance: false, noEvidence: false, levelSuggestion: null }, input, "monthly_summary"))
      .toMatchObject({ noEvidence: true });
  });

  it("instruktionerna i varje månadsmall (område, sammanfattning, plan): ingen hänvisning till underlaget, Framgår inte, inga diagnoser", () => {
    for (const key of ["monthly_area:yrkesfardigheter", "monthly_summary", "monthly_plan"] as const) {
      const text = draftInstructions(key);
      expect(text, key).toContain("Texten går ordagrant in i kommunens månadsrapport");
      expect(text, key).toContain("inga datum för anteckningar eller mötesrapporter");
      expect(text, key).toContain("\"enligt anteckningen\"");
      expect(text, key).toContain("citera aldrig coachernas anteckningar ordagrant");
      expect(text, key).toContain("Framgår inte");
      expect(text, key).toContain("Inga diagnoser");
    }
    expect((DRAFT_RESPONSE_SCHEMA.properties as Record<string, unknown>).usedIntake).toEqual({ type: "BOOLEAN" });
  });
});

describe("(e) kartläggningen som underlag – bara textfälten, bara godkänd, aldrig belägg för en nivå", () => {
  it("draftIntake: bara en godkänd kartläggning, bara textfälten, personnummer tvättade och klippta som anteckningarna", () => {
    expect(Object.keys(intake).sort()).toEqual([...INTAKE_DRAFT_FIELDS].sort());
    expect(draftIntake(intakeRow({ status: "draft" }))).toBeNull();
    expect(draftIntake(null)).toBeNull();
    const empty = Object.fromEntries(INTAKE_DRAFT_FIELDS.map((k) => [k, " "]));
    expect(draftIntake(intakeRow(empty))).toBeNull();
    const withPnr = draftIntake(intakeRow({ workExperience: "Pnr 19850101-1234 står på intyget.", adaptations: "x".repeat(CASE_NOTE_MAX + 50) }))!;
    expect(withPnr.workExperience).toBe(`Pnr ${PNR_SCRUBBED} står på intyget.`);
    expect(withPnr.adaptations.length).toBe(CASE_NOTE_MAX);
    expect(withPnr.adaptations.endsWith("…")).toBe(true);
    // Aldrig id, status, vem som godkände eller när.
    expect(JSON.stringify(withPnr)).not.toMatch(/ia-1|u-amira|approved|2026-12-16/);
  });

  it("källfiltret: kartläggningen med andra fält (nivå, namn, status) eller personnummer stoppas – vakten för fälten är utökad, inte lösare", () => {
    expect([...DRAFT_INPUT_KEYS].sort()).toEqual(["attendance", "caseId", "checkIns", "intake", "month", "notes"]);
    expect(() => assertApprovedInput(input)).not.toThrow();
    expect(() => assertApprovedInput({ ...input, intake: null })).not.toThrow();
    for (const extra of [{ level: "Nivå 4" }, { name: "Nadia" }, { status: "approved" }, { id: "ia-1" }, { groupings: ["Måndagsgruppen"] }]) {
      expect(() => assertApprovedInput({ ...input, intake: { ...intake, ...extra } as DraftIntake }), JSON.stringify(extra)).toThrow(/kartläggningens textfält/);
    }
    expect(() => assertApprovedInput({ ...input, intake: { ...intake, workGoals: "Pnr 850101-1234" } })).toThrow(/personnummer/);
    expect(() => assertApprovedInput({ ...input, kartlaggning: intake } as DraftInput)).toThrow(/bara innehålla/);
  });

  it("verifyLevelSuggestion: ett citat ur kartläggningen är aldrig belägg för en nivå – oavsett källans id", () => {
    const quote = "Har arbetat på lager i fem år med plock och pack.";
    expect(intake.workExperience).toBe(quote);
    for (const sourceId of [INTAKE_SOURCE_ID, "ia-1", "ci-1", "note-1"]) expect(verifyLevelSuggestion({ level: 2, quote, sourceId }, input), sourceId).toBeNull();
    // Samma kontroll släpper fortfarande igenom ett citat ur en mötesrapport.
    expect(verifyLevelSuggestion({ level: 2, quote: "Klarade veckans moment utan stöd.", sourceId: "ci-1" }, input)).not.toBeNull();
  });

  it("Vertex: usedIntake ger källan Kartläggning; utan kartläggning i underlaget är svaret ogiltigt; ett nivåförslag ur kartläggningen slängs", () => {
    const d = validateDraft({
      text: "Planen bygger vidare på målet att arbeta inom lager.", sourceIds: ["ci-2"], usedAttendance: false, usedIntake: true, noEvidence: false,
      levelSuggestion: null,
    }, input, "monthly_plan");
    expect(d.sources).toEqual(["Mötesrapport 15 jan", INTAKE_SOURCE_LABEL]);
    expect(() => validateDraft({ text: "Text.", sourceIds: [], usedAttendance: false, usedIntake: true, noEvidence: false, levelSuggestion: null }, { ...input, intake: null }))
      .toThrow();
    // Samordnarens beslut efter granskningen: en observation per område som bara bygger på kartläggningen är ingen iakttagelse i
    // månaden – "Framgår inte" (noEvidence), så att den inte fylls i och upprepas i kommunens rapport varje månad. Med en källa i
    // månaden (mötesrapport, anteckning eller närvaro) får kartläggningen vara bakgrund.
    const area = validateDraft({
      text: "Har lång erfarenhet av lagerarbete.", sourceIds: [], usedAttendance: false, usedIntake: true, noEvidence: false,
      levelSuggestion: { level: 3, quote: "Har arbetat på lager i fem år med plock och pack.", sourceId: INTAKE_SOURCE_ID },
    }, input, "monthly_area:yrkesfardigheter");
    expect(area).toMatchObject({ noEvidence: true, sources: [], sourceIds: [] });
    expect(area.levelSuggestion ?? null).toBeNull();
    const withMonth = validateDraft({
      text: "Arbetar vidare med lagermomenten.", sourceIds: ["ci-1"], usedAttendance: false, usedIntake: true, noEvidence: false, levelSuggestion: null,
    }, input, "monthly_area:yrkesfardigheter");
    expect(withMonth).toMatchObject({ noEvidence: false, sources: ["Mötesrapport 8 jan", INTAKE_SOURCE_LABEL] });
    const attendanceOnly = validateDraft({ text: "Kom i tid.", sourceIds: [], usedAttendance: true, usedIntake: false, noEvidence: false, levelSuggestion: null }, input, "monthly_area:narvaro_rutiner");
    expect(attendanceOnly.noEvidence).toBe(false);
    // Sammanfattningen och planen får bygga på kartläggningen ensam.
    expect(validateDraft({ text: "Inriktningen är lager.", sourceIds: [], usedAttendance: false, usedIntake: true, noEvidence: false, levelSuggestion: null }, input, "monthly_plan").noEvidence)
      .toBe(false);
  });

  it("requireMonthSource: bara områdena, bara utan källa i månaden – samma regel för alla leverantörer", () => {
    const intakeOnly = { text: "Har lång erfarenhet av lagerarbete.", sources: [INTAKE_SOURCE_LABEL], sourceIds: [], noEvidence: false };
    expect(requireMonthSource(intakeOnly, "monthly_area:yrkesfardigheter")).toEqual({ text: "Framgår inte", sources: [], sourceIds: [], noEvidence: true });
    expect(requireMonthSource(intakeOnly, "monthly_summary")).toBe(intakeOnly);
    expect(requireMonthSource(intakeOnly, "monthly_plan")).toBe(intakeOnly);
    const att = { ...intakeOnly, sources: [ATTENDANCE_SOURCE_LABEL] };
    expect(requireMonthSource(att, "monthly_area:narvaro_rutiner")).toBe(att);
  });

  it("underlaget till modellen: kartläggningens textfält med svenska nycklar – aldrig id, status, nivå eller namn; instruktionerna säger att den aldrig är belägg", () => {
    const json = JSON.parse(draftInputForPrompt(input)) as { kartlaggning: Record<string, string> | null };
    expect(json.kartlaggning).toEqual({
      arbetslivserfarenhet: intake.workExperience, utbildning: intake.education, sprak: intake.languageNotes, digitalVana: intake.digitalSkills, korkort: intake.drivingLicence,
      malForArbete: intake.workGoals, valtYrkesspar: intake.chosenTrack, anpassningar: intake.adaptations, malForForstaVeckan: intake.firstWeekGoal,
    });
    expect(JSON.parse(draftInputForPrompt({ ...input, intake: null })).kartlaggning).toBeNull();
    expect(draftInstructions("monthly_area:yrkesfardigheter")).toContain("Kartläggningen är aldrig belägg för en nivå");
    expect(draftInstructions("monthly_plan")).toContain("kartläggningens mål och yrkesspår");
  });

  it("planen får aldrig kartläggningens anpassningar – deterministiskt i underlaget till Vertex och den simulerade AI:n; instruktionen säger det", () => {
    // Underlaget till Vertex för planen: ingen nyckel anpassningar och inte texten – de andra mallarna har den kvar.
    const planJson = draftInputForPrompt(input, "monthly_plan");
    expect(planJson).not.toContain("anpassningar");
    expect(planJson).not.toContain(intake.adaptations);
    expect((JSON.parse(planJson) as { kartlaggning: Record<string, string> }).kartlaggning.malForArbete).toBe(intake.workGoals);
    for (const key of ["monthly_summary", "monthly_area:yrkesfardigheter"] as const) expect(draftInputForPrompt(input, key), key).toContain(intake.adaptations);
    // draftInputFor: bara planen ändras; en kartläggning med bara anpassningar blir ingen kartläggning alls.
    expect(draftInputFor(input, "monthly_plan").intake).toEqual({ ...intake, adaptations: "" });
    expect(draftInputFor(input, "monthly_summary")).toBe(input);
    const only = draftIntake(intakeRow({ ...Object.fromEntries(INTAKE_DRAFT_FIELDS.map((k) => [k, ""])), adaptations: "Behöver skriftliga instruktioner" }));
    expect(draftInputFor({ ...input, intake: only }, "monthly_plan").intake).toBeNull();
    expect(() => assertApprovedInput(draftInputFor(input, "monthly_plan"))).not.toThrow();
    // Instruktionen: planen tar aldrig med anpassningar – och nämner dem inte som bakgrund.
    const instr = draftInstructions("monthly_plan");
    expect(instr).toContain("Planen tar aldrig med anpassningar eller hälsa");
    expect(instr).not.toMatch(/yrkesspår, anpassningar/);
    expect(draftInstructions("monthly_summary")).toContain("Anpassningar och hälsa återges bara funktionellt");
  });

  it("den simulerade AI:n: planen tar med kartläggningens mål (källan Kartläggning), aldrig anpassningarna; inga nivåförslag ur kartläggningen", () => {
    const plan = simulatedDraft(input, "monthly_plan");
    expect(plan.text).toContain("Inriktning: arbete inom lager och logistik.");
    expect(plan.text).not.toContain(intake.adaptations);
    // Den simulerade leverantören får planens underlag utan anpassningarna (draftInputFor), som Vertex.
    expect(plan.sources).toContain(INTAKE_SOURCE_LABEL);
    expect(simulatedDraft({ ...input, intake: null }, "monthly_plan").sources).not.toContain(INTAKE_SOURCE_LABEL);
    for (const key of ["monthly_area:yrkesfardigheter", "monthly_area:sjalvstandighet"] as const) {
      const s = simulatedDraft(input, key).levelSuggestion;
      if (s) expect(s.quote, key).not.toBe(intake.workExperience);
    }
  });
});
