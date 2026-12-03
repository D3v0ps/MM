// Karims beslut 2026-12-02 i AI-adaptern:
//   (d) texten som går in i månadsrapporten hänvisar aldrig till underlaget – inga datum för anteckningar eller mötesrapporter,
//       inga "enligt anteckningen", inga citat ur anteckningarna. Källorna står kvar internt (sources). Samordnarens beslut 2026-12-03
//       (efter granskningen): koden skriver aldrig om en mening – när utkastet skrivs tas bara rena hänvisningar bort (parenteser med
//       datum, meningar som bara är en källuppgift), och en text med en hänvisning kvar märks needsReview och fylls inte i
//       (cleanDraftText, på servern oavsett leverantör).
//   (e) den godkända kartläggningen är underlag för text och plan – bara textfälten, bara med samtycke, personnummer tvättade –
//       men aldrig belägg för en progressionsnivå (verifyLevelSuggestion).
import { describe, expect, it, vi } from "vitest";
import { PNR_SCRUBBED } from "@/core/validation";
import type { CheckIn, IntakeAssessment } from "@/data/schema";
import { CASE_NOTE_MAX } from "@/data/schema";
import { DRAFT_RESPONSE_SCHEMA, draftInputForPrompt, draftInstructions } from "@/server/ai/prompts";
import {
  approvedCheckIns, assertApprovedInput, ATTENDANCE_SOURCE_LABEL, cleanDraftText, DRAFT_INPUT_KEYS, draftInputFor, draftIntake, requireMonthSource, DraftTextSchema, hasSourceRefs, INTAKE_DRAFT_FIELDS, INTAKE_SOURCE_ID,
  INTAKE_SOURCE_LABEL, stripSafeSourceRefs, verifyLevelSuggestion, type DraftInput, type DraftIntake,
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

describe("(d) inga källhänvisningar i texten – bara rena hänvisningar tas bort, resten märks och skrivs aldrig om (samordnarens beslut 2026-12-03)", () => {
  // Underlaget i november: mötesrapporter 3, 10, 17 och 24 november och anteckningar 9 och 11 november.
  const nov: DraftInput = {
    ...input, month: "2026-11",
    checkIns: approvedCheckIns(["2026-11-03T10:00", "2026-11-10T10:00", "2026-11-17T10:00", "2026-11-24T10:00"].map((h, i) => ci(`ci-n${i}`, h))),
    notes: [{ id: "note-n1", date: "2026-11-09", kind: "practical", text: "Ringde om CV." }, { id: "note-n2", date: "2026-11-11", kind: "practical", text: "Sökte jobb." }],
  };
  const draft = (text: string, p: Partial<Parameters<typeof cleanDraftText>[0]> = {}) => ({ text, sources: ["Anteckning 9 nov"], sourceIds: ["note-n1"], noEvidence: false, ...p });

  // Det som bevisligen går att ta bort: en parentes som bara är datum eller en källa, och en hel mening som bara är en källuppgift.
  const SAFE: [string, string][] = [
    ["Under månaden har deltagaren fått stöd (9 nov, 11 nov).", "Under månaden har deltagaren fått stöd."],
    ["Deltagaren har sökt flera tjänster (18 nov: \"Vi har idag sökt tre tjänster inom lager\").", "Deltagaren har sökt flera tjänster."],
    ["Deltagaren har uppdaterat sitt CV (9 nov).", "Deltagaren har uppdaterat sitt CV."],
    ["Deltagaren har uppdaterat sitt CV [9 nov].", "Deltagaren har uppdaterat sitt CV."],
    ["(9 nov) Deltagaren har uppdaterat sitt CV.", "Deltagaren har uppdaterat sitt CV."],
    ["Deltagaren har sökt tre jobb (mötesrapport v. 47).", "Deltagaren har sökt tre jobb."],
    ["Deltagaren har sökt jobb (enligt anteckningen).", "Deltagaren har sökt jobb."],
    ["Inga arbetsgivarkontakter framgår. (Källa: 2 godkända mötesrapporter, 8 nov, 22 nov.)", "Inga arbetsgivarkontakter framgår."],
    ["Deltagaren kom i tid. Källa: mötesrapport 24 nov och anteckning 9 nov.", "Deltagaren kom i tid."],
    ["Enligt anteckningen den 9 november. Deltagaren kom i tid.", "Deltagaren kom i tid."],
    ["Deltagaren kom i tid. Källor: Mötesrapport 24 nov.", "Deltagaren kom i tid."],
    // Granskningen 2026-12-03: ingen rest blir kvar efter en förkortning ("v. 47", "9 nov. 2026") – meningen tas bort hel.
    ["Deltagaren har sökt jobb. Källa: mötesrapport v. 47.", "Deltagaren har sökt jobb."],
    ["Deltagaren har sökt jobb. Enligt anteckningen den 9 nov. 2026.", "Deltagaren har sökt jobb."],
    ["Deltagaren har sökt jobb (mötesrapport 24 nov).", "Deltagaren har sökt jobb."],
    // Datum i månaden före räknas också bakåt.
    ["Deltagaren har sökt jobb (28 okt).", "Deltagaren har sökt jobb."],
  ];
  // Ser ut som en källuppgift men är inte bevisligen en hänvisning bakåt (granskningen 2026-12-03): ett senare datum kan vara planens
  // nästa möte, kartläggning och avstämning kan vara aktiviteter, och "Källa: …" följt av annat än källans namn. Ingenting tas bort –
  // utkastet märks needsReview och coachen avgör.
  const NOT_PROVABLE: string[] = [
    "Fortsatt CV-arbete. Avstämning den 9 december.",
    "Fortsatt CV-arbete. Avstämningar 3 och 10 dec.",
    "Intervjuträning med coachen (avstämning 9 dec).",
    "Intervjuträning med coachen (9 dec).",
    "Fortsatt CV-arbete (mötesrapport v. 50).",
    "Deltagaren har sökt flera tjänster (9 dec: intervju hos Coop).",
    "Deltagaren har deltagit i en workshop (kartläggning).",
    "Deltagaren kom i tid. Avstämning.",
    "Deltagaren kom i tid. Källa: mötesrapport 24 nov. Bra jobbat.",
    // En källuppgift som börjar med en siffra eller kommer efter en förkortning delas inte av städningen – men märks.
    "Deltagaren kom i tid. 2 godkända mötesrapporter.",
    "Deltagaren sökte jobb i nov. Se mötesrapporten.",
  ];
  // Hänvisningar som står kvar: texten rörs inte alls – utkastet märks och fylls inte i. Granskningens två exempel först (den förra
  // koden gjorde om dem till "Det är nya CV:t klart." och "Hon hade och deltagaren ett möte.").
  const FLAGGED: string[] = [
    "Enligt anteckningen är det nya CV:t klart.",
    "Enligt anteckningen hade hon och deltagaren ett möte.",
    "Enligt anteckning den 10 november behöver deltagaren stöd med sitt CV.",
    "Kontakt har tagits med två arbetsgivare, enligt avstämning den 24 november.",
    "Av anteckningen framgår att deltagaren behöver mer stöd.",
    "Deltagaren har, enligt anteckningen, sökt tre jobb. Hen kom i tid.",
    "Enligt kartläggningen har deltagaren erfarenhet från lager.",
    "I mötesrapporten 24 nov framgår att hen vill jobba i lager. Deltagaren kom i tid.",
    "Deltagaren sa \"jag vill jobba i lager nu\" vid mötet. Fortsätter med CV.",
    "Deltagaren sa ’jag vill jobba på lager nu’ vid mötet. Fortsätter med CV.",
    "Enligt avstämningarna 3, 10 och 17 november har deltagaren kommit i tid.",
    "Mötesrapporten från 24/11 visar att deltagaren har sökt tre jobb.",
    "Vid mötet den 24 november berättade deltagaren om en intervju.",
    "Coachen noterade den 9 nov att deltagaren har sökt två jobb.",
    "Coachen noterade att deltagaren kom i tid.",
    "Coachen har antecknat att hen behöver stöd med CV:t.",
    "Under månaden noterade coachen att deltagaren kom i tid.",
    "Mötesrapporten nämner en intervju. Deltagaren kom i tid.",
    "Anteckningen beskriver ett samtal om CV. Deltagaren kom i tid.",
    "Coachens anteckningar visar framsteg. Deltagaren kom i tid.",
    "I anteckningen från förra veckan står att deltagaren har sökt jobb.",
    "Det framgår av mötesrapporten att deltagaren har ringt tre arbetsgivare.",
    "Vid avstämningen berättade deltagaren om en intervju.",
    "Vid avstämningen den 3 december diskuterades CV:t.",
    "Enligt coachen har deltagaren sökt tre jobb.",
    "18 nov: Ringde arbetsgivaren om praktik.",
    "Deltagaren har uppdaterat sitt CV – 9 nov.",
    "Deltagaren har en intervju (9 nov hos Coop).",
    // Granskningen 2026-12-03: kartläggningen och närvaron som källa, "framkom", och mötet med coachen i dåtid utan datum – också med
    // verbet före ("berättade vid avstämningen"). "Under mötet berättade …" stod förut bland de vanliga meningarna; nu märks mötet
    // ensamt i dåtid (hellre en text för mycket till coachen än en hänvisning i kommunens rapport).
    "Kartläggningen visar att deltagaren vill arbeta inom lager.",
    "Kartläggningen från oktober pekar på ett intresse för lager.",
    "Enligt närvaron har deltagaren deltagit i nästan alla tillfällen.",
    "Enligt närvarolistan har deltagaren kommit i tid.",
    "Av närvarolistan framgår att deltagaren har kommit i tid.",
    "Det framgår av närvaron att deltagaren har kommit i tid.",
    "Närvaron under november visar att deltagaren kommer i tid.",
    "I kartläggningen framkom att deltagaren vill arbeta inom lager.",
    "Det framkom i kartläggningen att deltagaren vill arbeta inom lager.",
    "Deltagaren berättade vid avstämningen att hen har sökt två jobb.",
    "Deltagaren berättade på den senaste avstämningen om en intervju.",
    "Vid mötet berättade deltagaren om en intervju.",
    "På samtalet framkom att deltagaren har sökt jobb.",
    "Det framkom på mötet att deltagaren har sökt jobb.",
    "Under mötet berättade deltagaren om sin praktik.",
  ];
  // Vanliga meningar – också planens kommande möten och det deltagaren själv gjort – är inga hänvisningar: de fylls i som de är.
  const PLAIN: string[] = [
    "Intervju är bokad den 9 december.",
    "Praktiken startar 15 dec – 9 jan.",
    "Deltagaren har sökt 3, 4 och 5 jobb per vecka.",
    "Närvarande vid 9 av 9 registrerade tillfällen. Ingen ogiltig frånvaro.",
    "Arbetsgivarkontakt registrerad två veckor (intervju, studiebesök).",
    "Deltagaren har deltagit i kartläggning och individuell planering.",
    "Deltagaren har deltagit i alla avstämningar under november.",
    "Mål: Söka två jobb i lager. Fortsatta aktiviteter: cv och ansökningar.",
    "I kartläggning och individuell planering har deltagaren deltagit aktivt.",
    "Vid kartläggningen framkom behov av skriftliga instruktioner.",
    "Deltagaren har arbetat med flera delar (kartläggning, CV och ansökningar).",
    "Deltagaren har deltagit i avstämningar (varje vecka).",
    "Vid mötet med arbetsgivaren den 9 december ska deltagaren visa sitt CV.",
    "Vid mötet den 9 december ska deltagaren visa sitt CV.",
    "Deltagaren ska visa sitt CV vid mötet den 9 december.",
    "Vid mötet den 3 november hos Arbetsförmedlingen fick deltagaren information om praktik.",
    // Granskningen 2026-12-03: närvaron och kartläggningen som det de är – inte som källa som visar något – och ett annat möte.
    "Närvaron har varit god under månaden.",
    "Närvaron har varit hög och deltagaren kommer i tid.",
    "Deltagaren har god närvaro och visar engagemang.",
    "Kartläggningen genomfördes i oktober.",
    "Vid mötet har deltagaren med sig sitt CV.",
    "Vid mötet med arbetsgivaren fick deltagaren ett erbjudande.",
    "Deltagaren deltog på mötet hos Coop.",
    "Ta med CV:t till mötet.",
    "Coachen och deltagaren har gått igenom CV:t.",
    "Tillsammans skrev coachen och deltagaren ett nytt CV.",
    "Under månaden registrerade coachen tre arbetsgivarkontakter.",
    "Coachen skrev ett CV tillsammans med deltagaren.",
    "Deltagaren noterade att hen behöver körkort.",
    "Deltagaren ska skriva en mötesrapport.",
    "Hen var på intervju den 24 november.",
    "Deltagaren har en intervju (intervju hos Coop 3 dec).",
  ];

  it("de rena hänvisningarna tas bort: parenteser med datum eller en källa, och meningar som bara är en källuppgift – inget annat ändras", () => {
    for (const [from, to] of SAFE) {
      expect(stripSafeSourceRefs(from, nov), from).toBe(to);
      expect(stripSafeSourceRefs(to, nov), to).toBe(to);
      expect(hasSourceRefs(to, nov), to).toBe(false);
      expect(cleanDraftText(draft(from), nov), from).toEqual(draft(to));
    }
    // Bara en källuppgift: inget kvar.
    expect(stripSafeSourceRefs("(18 nov: \"Vi har idag sökt …\")", nov)).toBe("");
  });

  it("bara det som bevisligen pekar bakåt tas bort: ett senare datum, en aktivitet eller annan text efter \"Källa:\" står kvar och märks", () => {
    for (const t of NOT_PROVABLE) {
      expect(stripSafeSourceRefs(t, nov), t).toBe(t);
      expect(hasSourceRefs(t, nov), t).toBe(true);
      expect(cleanDraftText(draft(t), nov), t).toEqual({ ...draft(t), needsReview: true });
    }
    // Utan månad pekar inget datum bevisligen bakåt: parentesen står kvar och märks.
    expect(stripSafeSourceRefs("Deltagaren har sökt jobb (9 nov).")).toBe("Deltagaren har sökt jobb (9 nov).");
    expect(cleanDraftText(draft("Deltagaren har sökt jobb (9 nov)."))).toEqual({ ...draft("Deltagaren har sökt jobb (9 nov)."), needsReview: true });
    // Utan datum behövs ingen månad: en ren källa tas bort.
    expect(stripSafeSourceRefs("Deltagaren har sökt jobb (enligt anteckningen).")).toBe("Deltagaren har sökt jobb.");
  });

  it("granskningens exempel och andra hänvisningar: texten är exakt som den skrevs – utkastet märks needsReview och fylls inte i", () => {
    for (const t of FLAGGED) {
      expect(stripSafeSourceRefs(t, nov), t).toBe(t);
      expect(hasSourceRefs(t, nov), t).toBe(true);
      expect(cleanDraftText(draft(t), nov), t).toEqual({ ...draft(t), needsReview: true });
    }
    // Aldrig trasig svenska: ingen del av texten skrivs om.
    for (const t of FLAGGED) expect(cleanDraftText(draft(t), nov).text).not.toMatch(/^Det är nya CV|^Hon hade och/);
    // En parentes med datum tas bort, men resten hänvisar fortfarande: bara parentesen bort, och märkt.
    expect(cleanDraftText(draft("Enligt anteckningen har deltagaren sökt jobb (9 nov)."), nov)).toEqual({ ...draft("Enligt anteckningen har deltagaren sökt jobb."), needsReview: true });
  });

  it("vanliga meningar är inga hänvisningar – också planens kommande möte i månaden efter och ett datum som inte är en källas dag", () => {
    for (const t of PLAIN) {
      expect(stripSafeSourceRefs(t, nov), t).toBe(t);
      expect(hasSourceRefs(t, nov), t).toBe(false);
      expect(cleanDraftText(draft(t), nov), t).toEqual(draft(t));
    }
    // Ett möte i månaden som bedöms (eller månaden före) är mötet med coachen; utan månad räknas varje datum.
    expect(hasSourceRefs("Vid mötet den 9 december ska deltagaren visa sitt CV.")).toBe(true);
    expect(hasSourceRefs("Vid mötet den 24 oktober berättade deltagaren om en intervju.", nov)).toBe(true);
    // Ett datum sist efter tankstreck är en hänvisning bara när det är en källas dag.
    expect(hasSourceRefs("Praktiken startar 15 dec – 9 jan.", nov)).toBe(false);
  });

  it("idempotent: en märkt text förblir märkt, en städad text städas inte om, och ett utkast utan belägg lämnas som det är", () => {
    const flagged = cleanDraftText(draft(FLAGGED[0]), nov);
    expect(cleanDraftText(flagged, nov)).toEqual(flagged);
    expect(cleanDraftText({ ...draft("Deltagaren kom i tid."), needsReview: true }, nov)).toMatchObject({ needsReview: true });
    const clean = cleanDraftText(draft(SAFE[0][0]), nov);
    expect(cleanDraftText(clean, nov)).toEqual(clean);
    const none = { text: "Framgår inte av månadens godkända mötesrapporter.", sources: [], sourceIds: [], noEvidence: true };
    expect(cleanDraftText(none)).toBe(none);
  });

  it("cleanDraftText: bara texten – källorna, id:na och nivåförslagets citat står kvar; bara källuppgifter = Framgår inte, utom med ett kontrollerat nivåförslag", () => {
    const d = { ...draft("Deltagaren har fått egna skyddsskor (26 jan)."), sources: ["Anteckning 26 jan"], sourceIds: ["note-1"],
      levelSuggestion: { level: 1 as const, quote: "Har fått egna skyddsskor och arbetskläder till yrkesmomenten.", sourceId: "note-1" } };
    const c = cleanDraftText(d, input);
    expect(c).toEqual({ ...d, text: "Deltagaren har fått egna skyddsskor." });
    expect(DraftTextSchema.parse(c)).toEqual(c);
    expect(cleanDraftText(draft("(9 nov, 11 nov)"), nov)).toEqual({ text: "Framgår inte", sources: [], sourceIds: [], noEvidence: true });
    // Nivåns belägg försvinner aldrig tyst: texten står kvar som den var, märkt (fylls inte i).
    const onlyRef = { ...d, text: "Källa: anteckning 26 jan." };
    expect(cleanDraftText(onlyRef, input, (s) => !!verifyLevelSuggestion(s, input))).toEqual({ ...onlyRef, needsReview: true });
    expect(DraftTextSchema.parse({ ...onlyRef, needsReview: true })).toMatchObject({ needsReview: true });
  });

  it("Vertex: efter zod-valideringen bara de rena hänvisningarna bort, en hänvisning kvar märks – källorna sätts av appen", () => {
    const d = validateDraft({
      text: "Deltagaren har tagit egna initiativ (8 jan, 15 jan).", sourceIds: ["ci-1", "ci-2"], usedAttendance: false, usedIntake: false, noEvidence: false, levelSuggestion: null,
    }, input, "monthly_area:sjalvstandighet");
    expect(d).toEqual({ text: "Deltagaren har tagit egna initiativ.", sources: ["Mötesrapport 8 jan", "Mötesrapport 15 jan"], sourceIds: ["ci-1", "ci-2"], noEvidence: false });
    const f = validateDraft({
      text: "Enligt avstämningen den 15 januari har deltagaren tagit egna initiativ.", sourceIds: ["ci-2"], usedAttendance: false, noEvidence: false, levelSuggestion: null,
    }, input, "monthly_summary");
    expect(f).toMatchObject({ text: "Enligt avstämningen den 15 januari har deltagaren tagit egna initiativ.", needsReview: true });
    // Bara hänvisningar: "Framgår inte".
    expect(validateDraft({ text: "(8 jan, 15 jan)", sourceIds: ["ci-1"], usedAttendance: false, noEvidence: false, levelSuggestion: null }, input, "monthly_summary"))
      .toMatchObject({ noEvidence: true });
  });

  it("den simulerade AI:n: samma städning och märkning – en anteckning som själv hänvisar märker sammanfattningen", () => {
    const withRef: DraftInput = { ...input, notes: [{ id: "note-r", date: "2027-01-26", kind: "practical", text: "Enligt avstämningen den 15 januari har hen sökt jobb." }] };
    expect(simulatedDraft(withRef, "monthly_summary")).toMatchObject({ needsReview: true });
    expect(simulatedDraft(withRef, "monthly_summary").text).toContain("Enligt avstämningen den 15 januari har hen sökt jobb.");
    expect(simulatedDraft(input, "monthly_summary").needsReview).toBeUndefined();
  });

  it("instruktionerna i varje månadsmall (område, sammanfattning, plan): ingen hänvisning till underlaget, appen skriver aldrig om, Framgår inte, inga diagnoser", () => {
    for (const key of ["monthly_area:yrkesfardigheter", "monthly_summary", "monthly_plan"] as const) {
      const text = draftInstructions(key);
      expect(text, key).toContain("Texten går ordagrant in i kommunens månadsrapport");
      expect(text, key).toContain("inga datum för anteckningar eller mötesrapporter");
      expect(text, key).toContain("\"enligt anteckningen\"");
      expect(text, key).toContain("citera aldrig coachernas anteckningar ordagrant");
      expect(text, key).toContain("aldrig \"Coachen noterade …\", \"Vid mötet den 24 november …\"");
      expect(text, key).toContain("Appen skriver aldrig om din text");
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
