import { describe, expect, it } from "vitest";
import type { AreaAssessment, MonthlyAssessment } from "@/data/schema";
import {
  aiAppliedCount, applyAiDraft, approvalCounts, AUTO_OBSERVATION, autoArea, hasAiFilled, isAutoObservation, keptPrefill, latestGoal, levelSourceOf, missingAreas, nextLevelSource, PREFILL_PLAN_FIELDS,
  prefillAssessment, refreshPrefill, rulesSummary, observationSourcesFor, revertAiFill, withAutoAreas, type PrefillCheckIn, type PrefillInput,
} from "./monthly-prefill";
import { cleanDraftText } from "@/features/_shared/ai-port";

const KEYS = ["narvaro_rutiner", "yrkesfardigheter", "sjalvstandighet"];
const ci = (id: string, heldAt: string, p: Partial<PrefillCheckIn> = {}): PrefillCheckIn => ({ id, heldAt, status: "approved", overallStatus: "green", nextGoal: "", ...p });
const att = (p: Partial<PrefillInput["attendance"]> = {}): PrefillInput["attendance"] => ({ planned: 0, unregistered: 0, present: 0, late: 0, absentValid: 0, absentInvalid: 0, ...p });
const input = (p: Partial<PrefillInput> = {}): PrefillInput => ({ month: "2027-01", areaKeys: KEYS, checkIns: [], attendance: att(), previousPlan: null, ...p });
const prevPlan = { goal1: "Gammalt mål", goal2: "Söka två jobb", plannedActivities: "Yrkesmoment två dagar i veckan" };
/** Förra månadens plan som den kan se ut i en äldre rad – med de borttagna fälten (Karims beslut 2026-12-02) ifyllda. */
const oldPlanRow = { ...prevPlan, plannedEmployerContact: "Studiebesök", plannedAdaptation: "Instruktioner på papper", nextCustomerMeeting: "2027-02-15" };

describe("prefillAssessment: allt ifyllt innan coachen går igenom (Karims beslut 2026-10-22)", () => {
  it("varje område: progressionsnivå 0, observationen 'Framgår inte …', Automatiskt – inget belägg", () => {
    const p = prefillAssessment(input());
    expect(Object.keys(p.areas)).toEqual(KEYS);
    for (const a of Object.values(p.areas)) {
      expect(a).toMatchObject({ level: 0, observation: AUTO_OBSERVATION, levelSource: "auto", aiLevelSuggestion: null, aiLevelEvidence: null });
    }
    expect(AUTO_OBSERVATION).toBe("Ingen förändring noterad denna månad.");
  });

  it("samlad status: coachens senaste godkända mötesrapport i månaden med status – märkt med rapporten", () => {
    const p = prefillAssessment(input({
      checkIns: [
        ci("ci-1", "2027-01-08T10:00", { overallStatus: "green" }),
        ci("ci-2", "2027-01-22T10:00", { overallStatus: "yellow" }),
        ci("ci-3", "2027-01-29T10:00", { overallStatus: "red", status: "draft" }), // utkast räknas inte
        ci("ci-4", "2027-01-30T10:00", { overallStatus: null }), // ingen status
        ci("ci-5", "2027-02-02T10:00", { overallStatus: "red" }), // nästa månad
      ],
    }));
    expect(p.overallStatus).toBe("yellow");
    expect(p.prefill.overallStatus).toEqual({ checkInId: "ci-2", heldAt: "2027-01-22T10:00" });
  });

  it("samlad status: ingen godkänd mötesrapport – tom och utan märkning (coachen väljer)", () => {
    const p = prefillAssessment(input({ checkIns: [ci("ci-1", "2027-01-08T10:00", { status: "draft" })] }));
    expect(p.overallStatus).toBeNull();
    expect(p.prefill.overallStatus).toBeUndefined();
  });

  it("sammanfattningen: AI-utkastet när det finns", () => {
    const p = prefillAssessment(input({ ai: { summary: "  Under januari deltog deltagaren i 8 av 9 tillfällen.  ", plan: null } }));
    expect(p.summary).toBe("Under januari deltog deltagaren i 8 av 9 tillfällen.");
    expect(p.prefill.summary).toBe("ai");
  });

  it("sammanfattningen utan AI: närvaron, antalet godkända mötesrapporter och senaste veckomålet – inga bedömningar", () => {
    const p = prefillAssessment(input({
      checkIns: [ci("ci-1", "2027-01-08T10:00", { nextGoal: "Skriva CV" }), ci("ci-2", "2027-01-22T10:00", { nextGoal: "Söka två jobb" })],
      attendance: att({ planned: 10, unregistered: 1, present: 6, late: 1, absentValid: 1, absentInvalid: 1 }),
    }));
    expect(p.prefill.summary).toBe("rules");
    expect(p.summary).toBe(
      "Närvaro i januari: närvarande vid 7 av 9 registrerade tillfällen, varav 1 med sen ankomst. Giltig frånvaro 1, ogiltig frånvaro 1. Godkända mötesrapporter: 2. Senaste veckomålet: Söka två jobb.",
    );
  });

  it("sammanfattningen utan underlag: framgår inte", () => {
    expect(rulesSummary("2027-01", [], att())).toBe("Närvaro i januari: framgår inte – ingen närvaro är registrerad. Godkända mötesrapporter: inga. Veckomål: framgår inte.");
  });

  it("planen: AI-utkastet i planerade aktiviteter, mål 1 = senaste godkända veckomålet, mål 2 från förra månadens plan", () => {
    const p = prefillAssessment(input({ checkIns: [ci("ci-1", "2027-01-22T10:00", { nextGoal: "Söka två jobb." })], previousPlan: prevPlan, ai: { summary: null, plan: "Mål: söka två jobb." } }));
    expect(p.plan).toEqual({ goal1: "Söka två jobb.", goal2: "Söka två jobb", plannedActivities: "Mål: söka två jobb." });
    expect(p.prefill.plan).toEqual({ goal1: "check_in", goal2: "previous", plannedActivities: "ai" });
  });

  it("planen utan AI och utan veckomål: mål 2 och planerade aktiviteter från förra månadens plan – mål 1 bara ur ett godkänt veckomål", () => {
    const p = prefillAssessment(input({ previousPlan: prevPlan }));
    expect(p.plan.goal1).toBe("");
    expect(p.plan.plannedActivities).toBe("Yrkesmoment två dagar i veckan");
    expect(p.prefill.plan).toEqual({ goal2: "previous", plannedActivities: "previous" });
  });

  it("planen har bara mål 1, mål 2 och planerade aktiviteter – arbetsgivarkontakt, anpassning och uppföljning med kommunen fylls aldrig i (Karims beslut 2026-12-02)", () => {
    const p = prefillAssessment(input({ previousPlan: oldPlanRow }));
    expect(Object.keys(p.plan).sort()).toEqual(["goal1", "goal2", "plannedActivities"]);
    expect(Object.keys(p.prefill.plan ?? {}).sort()).toEqual(["goal2", "plannedActivities"]);
    expect(PREFILL_PLAN_FIELDS).toEqual(["goal1", "goal2", "plannedActivities"]);
  });

  it("planen utan underlag: tom och utan märkning", () => {
    const p = prefillAssessment(input());
    expect(p.plan).toMatchObject({ goal1: "", goal2: "", plannedActivities: "" });
    expect(p.prefill.plan).toBeUndefined();
  });

  it("latestGoal: senaste godkända mötesrapporten i månaden som har ett veckomål", () => {
    expect(latestGoal([ci("a", "2027-01-08T10:00", { nextGoal: "A" }), ci("b", "2027-01-22T10:00", { nextGoal: " " })], "2027-01")).toBe("A");
    expect(latestGoal([], "2027-01")).toBeNull();
  });
});

describe("nivåns ursprung och coachens sparning", () => {
  const auto = autoArea({ aiLevelSuggestion: 2, aiObservationDraft: { text: "x", sources: [] }, aiLevelEvidence: { quote: "Klarade momentet utan stöd.", source: "Avstämning 15 jan", date: "2027-01-15" } });

  it("levelSourceOf: äldre rader med nivå är coachens val, utan nivå inget", () => {
    expect(levelSourceOf({ level: 2 })).toBe("coach");
    expect(levelSourceOf({ level: null })).toBeNull();
    expect(levelSourceOf({ level: 0, levelSource: "auto" })).toBe("auto");
    expect(levelSourceOf(null)).toBeNull();
  });

  it("nextLevelSource: auto bara med nivå 0, ai bara med förslagets nivå – annars coachens val", () => {
    expect(nextLevelSource(auto, 0, "auto")).toBe("auto");
    expect(nextLevelSource(auto, 1, "auto")).toBe("coach");
    expect(nextLevelSource(auto, 2, "ai")).toBe("ai");
    expect(nextLevelSource(auto, 3, "ai")).toBe("coach");
    expect(nextLevelSource({ ...auto, aiLevelSuggestion: null }, 2, "ai")).toBe("coach");
    expect(nextLevelSource(auto, 0, "coach")).toBe("coach");
    // Utan uppgift: en ändrad nivå är coachens val, en oförändrad behåller ursprunget.
    expect(nextLevelSource(auto, 1, undefined)).toBe("coach");
    expect(nextLevelSource(auto, 0, undefined)).toBe("auto");
    expect(nextLevelSource(null, 2, undefined)).toBe("coach");
  });

  it("withAutoAreas: områden som saknas eller saknar val blir automatiska – coachens val och AI-utkast ligger kvar", () => {
    const coach: AreaAssessment = { level: 2, observation: "Klarar plock.", nextStep: "", aiLevelSuggestion: null, aiObservationDraft: null };
    const legacy: AreaAssessment = { level: null, observation: "", nextStep: "Öva tempo", aiLevelSuggestion: 3, aiObservationDraft: { text: "AI", sources: ["Avstämning 15 jan"] } };
    const out = withAutoAreas({ yrkesfardigheter: coach, sjalvstandighet: legacy }, KEYS);
    expect(out.yrkesfardigheter).toBe(coach);
    expect(out.sjalvstandighet).toMatchObject({ level: 0, levelSource: "auto", observation: AUTO_OBSERVATION, nextStep: "Öva tempo", aiObservationDraft: legacy.aiObservationDraft });
    expect(out.narvaro_rutiner).toMatchObject({ level: 0, levelSource: "auto" });
  });

  it("keptPrefill: ett fält som coachen ändrat är inte längre förifyllt", () => {
    const marks = { overallStatus: { checkInId: "ci-1", heldAt: "2027-01-22T10:00" }, summary: "rules" as const, plan: { goal1: "check_in" as const, goal2: "previous" as const } };
    const before = { summary: "S", overallStatus: "green" as const, plan: { ...prevPlan, goal1: "Söka jobb" } };
    expect(keptPrefill(marks, before, before)).toEqual(marks);
    const after = { summary: "Ändrad", overallStatus: "yellow" as const, plan: { ...prevPlan, goal1: "Nytt mål" } };
    expect(keptPrefill(marks, before, after)).toEqual({ plan: { goal2: "previous" } });
  });

  it("keptPrefill: märkningen för arbetsgivarkontakt och anpassning i en äldre rad följer inte med vid nästa sparning (Karims beslut 2026-12-02)", () => {
    const marks = { plan: { goal2: "previous" as const, plannedEmployerContact: "previous" as const, plannedAdaptation: "previous" as const } };
    const before = { summary: "S", overallStatus: null, plan: oldPlanRow };
    expect(keptPrefill(marks, before, before)).toEqual({ plan: { goal2: "previous" } });
  });
});

describe("godkännandet", () => {
  const areas: Record<string, AreaAssessment> = {
    narvaro_rutiner: autoArea(),
    yrkesfardigheter: { level: 2, observation: AUTO_OBSERVATION, nextStep: "", aiLevelSuggestion: 2, aiObservationDraft: null, levelSource: "ai" },
    sjalvstandighet: { level: 1, observation: "Planerar själv sin vecka.", nextStep: "", aiLevelSuggestion: null, aiObservationDraft: null },
  };

  it("missingAreas: nivå saknas, eller nivå från avtalets gräns med den automatiska texten som observation", () => {
    expect(missingAreas(areas, KEYS, 1)).toEqual(["yrkesfardigheter"]);
    expect(missingAreas({ ...areas, narvaro_rutiner: { ...autoArea(), level: null } }, KEYS, 1)).toEqual(["narvaro_rutiner", "yrkesfardigheter"]);
    expect(missingAreas(areas, KEYS, 3)).toEqual([]);
  });

  it("missingAreas: också tidigare lydelser av den automatiska texten (sparade utkast) räknas aldrig som en konkret observation", () => {
    for (const old of ["Ingen bedömning av förändring denna månad.", "Framgår inte av underlaget denna månad.", ` ${AUTO_OBSERVATION} `]) {
      const legacy = { ...areas, yrkesfardigheter: { ...areas.yrkesfardigheter, observation: old } };
      expect(missingAreas(legacy, KEYS, 1), old).toEqual(["yrkesfardigheter"]);
      expect(isAutoObservation(old), old).toBe(true);
    }
    expect(isAutoObservation("Planerar själv sin vecka.")).toBe(false);
  });

  it("approvalCounts: automatiska, coachens val och godtagna AI-förslag", () => {
    expect(approvalCounts(areas, KEYS)).toEqual({ autoAreas: 1, coachAreas: 1, aiAccepted: 1, aiLevels: 0, aiObservations: 0 });
    // AI:s ifyllda observation och nivå som står kvar oförändrade räknas som AI (Karims beslut 2026-12-02) – inte som godtagna.
    const aiKey = KEYS.find((k) => areas[k].levelSource === "ai")!;
    expect(approvalCounts(areas, KEYS, { areas: { [aiKey]: { observation: "ai", level: "ai" } } })).toEqual({ autoAreas: 1, coachAreas: 1, aiAccepted: 0, aiLevels: 1, aiObservations: 1 });
  });
});

describe("applyAiDraft: förslag och belägg, sammanfattning och plan", () => {
  const base = (p: Partial<MonthlyAssessment> = {}): MonthlyAssessment => ({
    id: "ma-1", caseId: "case-1", month: "2027-01", areas: { yrkesfardigheter: autoArea(), sjalvstandighet: { ...autoArea(), level: 1, levelSource: "coach" } },
    status: "draft", decidedBy: null, decidedAt: null, summary: "Regeltext.", aiSummaryDraft: null, overallStatus: "green", version: 3, prefill: { summary: "rules" }, ...p,
  });
  const ev = { quote: "Klarade momentet utan stöd.", source: "Avstämning 15 jan", date: "2027-01-15" };
  const drafts = {
    areas: {
      yrkesfardigheter: { observation: { text: "Yrkesmoment 3 av 4 veckor.", sources: ["Avstämning 15 jan"], noEvidence: false }, suggestion: { level: 2 as const, evidence: ev } },
      sjalvstandighet: { observation: { text: "Framgår inte.", sources: [], noEvidence: true }, suggestion: { level: 3 as const, evidence: ev } },
    },
    summary: "AI-sammanfattning.",
    plan: "Mål: söka två jobb.",
  };

  it("förslaget med belägg sparas och fylls i där nivån är automatisk (Karims beslut 2026-12-02) – coachens val rörs inte; utan belägg inget förslag", () => {
    const out = applyAiDraft(base(), null, drafts);
    expect(out.ma.areas.yrkesfardigheter).toMatchObject({ level: 2, levelSource: "ai", aiLevelSuggestion: 2, aiLevelEvidence: ev, aiObservationDraft: drafts.areas.yrkesfardigheter.observation });
    expect(out.ma.prefill.areas?.yrkesfardigheter).toEqual({ observation: "ai", level: "ai" });
    expect(out.ma.areas.sjalvstandighet).toMatchObject({ level: 1, levelSource: "coach", aiLevelSuggestion: null, aiLevelEvidence: null });
    expect(out.applied.levels).toEqual(["yrkesfardigheter"]);
  });

  it("förifylld sammanfattning och plan byts mot AI-utkastet (märkt ai) – coachens egen text rörs inte", () => {
    const plan = { goal1: "", goal2: "", plannedActivities: "Gammalt" };
    const a = applyAiDraft(base({ prefill: { summary: "rules", plan: { plannedActivities: "previous" } } }), plan, drafts);
    expect([a.ma.summary, a.ma.prefill.summary, a.plan?.plannedActivities, a.ma.prefill.plan?.plannedActivities, a.changed]).toEqual(["AI-sammanfattning.", "ai", "Mål: söka två jobb.", "ai", true]);
    const b = applyAiDraft(base({ prefill: {} }), plan, drafts);
    expect([b.ma.summary, b.plan?.plannedActivities, b.applied.summary, b.applied.plan]).toEqual(["Regeltext.", "Gammalt", false, false]);
  });
});

describe("applyAiDraft: observationen fylls i automatiskt från AI-utkastet (Karims beslut 2026-12-02 a)", () => {
  const ev = { quote: "Klarade momentet utan stöd.", source: "Mötesrapport 15 jan", date: "2027-01-15" };
  const obs = (text: string, sources = ["Mötesrapport 15 jan", "Anteckning 9 jan"]) => ({ text, sources, noEvidence: false });
  const flagged = (text: string) => ({ ...obs(text), needsReview: true });
  const none = { text: "Framgår inte.", sources: [], noEvidence: true };
  const base = (areas: Record<string, AreaAssessment>, p: Partial<MonthlyAssessment> = {}): MonthlyAssessment => ({
    id: "ma-1", caseId: "case-1", month: "2027-01", areas, status: "draft", decidedBy: null, decidedAt: null, summary: "", aiSummaryDraft: null, overallStatus: null, version: 3,
    prefill: {}, ...p,
  });
  type Obs = { text: string; sources: string[]; noEvidence: boolean; needsReview?: boolean };
  const draft = (areas: Record<string, { observation: Obs; suggestion: typeof sug | null }>) => ({ areas, summary: null, plan: null });
  const sug = { level: 2 as 1 | 2 | 3, evidence: ev };

  it("den automatiska texten och en tom observation får AI:s text, källorna och märkningen; nivån bara med ett kontrollerat förslag", () => {
    const out = applyAiDraft(base({ a: autoArea(), b: { ...autoArea(), observation: "" } }), null, draft({ a: { observation: obs("Klarar momenten själv."), suggestion: sug }, b: { observation: obs("Kom i tid."), suggestion: null } }));
    expect(out.ma.areas.a).toMatchObject({ observation: "Klarar momenten själv.", observationSources: ["Mötesrapport 15 jan", "Anteckning 9 jan"], level: 2, levelSource: "ai", aiLevelSuggestion: 2 });
    expect(out.ma.areas.b).toMatchObject({ observation: "Kom i tid.", level: 0, levelSource: "auto" });
    expect(out.ma.prefill.areas).toEqual({ a: { observation: "ai", level: "ai" }, b: { observation: "ai" } });
    expect(out.applied).toMatchObject({ observations: ["a", "b"], levels: ["a"] });
    expect(out.changed).toBe(true);
  });

  it("ett utkast som hänvisar till underlaget (needsReview) fylls aldrig i – varken text eller nivå – men står kvar som förslag, exakt som det skrevs", () => {
    const text = "Enligt anteckningen är det nya CV:t klart.";
    const out = applyAiDraft(base({ a: autoArea() }), null, draft({ a: { observation: flagged(text), suggestion: sug } }));
    expect(out.ma.areas.a).toMatchObject({ observation: AUTO_OBSERVATION, level: 0, levelSource: "auto", aiObservationDraft: flagged(text), aiLevelSuggestion: 2, aiLevelEvidence: ev });
    expect(out.ma.prefill.areas).toBeUndefined();
    expect(out.applied).toMatchObject({ observations: [], levels: [] });
    expect(out.review).toEqual({ areas: ["a"], summary: false, plan: false });
    // Förslaget ändrades – raden får en ny version (en genomgång före utkastet räcker inte för att godkänna).
    expect(out.changed).toBe(true);
    // Förra utkastets ifyllda text och nivå (orörda, märkta) blir automatiska igen när det nya utkastet inte fylls i.
    const first = applyAiDraft(base({ a: autoArea() }), null, draft({ a: { observation: obs("Gammal text."), suggestion: sug } }));
    const again = applyAiDraft(first.ma, null, draft({ a: { observation: flagged(text), suggestion: sug } }));
    expect(again.ma.areas.a).toMatchObject({ observation: AUTO_OBSERVATION, observationSources: null, level: 0, levelSource: "auto", aiObservationDraft: flagged(text) });
    expect(again.ma.prefill.areas).toBeUndefined();
  });

  it("nivån: coachens val och ett förslag som coachen godtog själv rörs aldrig; aldrig samlad status", () => {
    const coach: AreaAssessment = { ...autoArea(), level: 1, levelSource: "coach" };
    const accepted: AreaAssessment = { ...autoArea(), level: 1, levelSource: "ai", aiLevelSuggestion: 1, aiLevelEvidence: ev };
    const ma = base({ a: coach, b: accepted }, { overallStatus: null });
    const out = applyAiDraft(ma, null, draft({ a: { observation: obs("AI a."), suggestion: { ...sug, level: 3 } }, b: { observation: obs("AI b."), suggestion: { ...sug, level: 3 } } }));
    expect(out.ma.areas.a).toMatchObject({ level: 1, levelSource: "coach", aiLevelSuggestion: 3 });
    // Den godtagna nivån behåller sitt förslag (granskningen): en nivå från AI har alltid förslaget bakom sig.
    expect(out.ma.areas.b).toMatchObject({ level: 1, levelSource: "ai", aiLevelSuggestion: 1, aiLevelEvidence: ev });
    expect(out.ma.prefill.areas?.a?.level).toBeUndefined();
    expect(out.ma.prefill.areas?.b?.level).toBeUndefined();
    expect(out.applied.levels).toEqual([]);
    expect(out.ma.overallStatus).toBeNull();
  });

  it("AI skriver aldrig observationen under en nivå som coachen valt – också ett uttryckligt 0 – eller godtagit, märkt eller inte", () => {
    const zero: AreaAssessment = { ...autoArea(), level: 0, levelSource: "coach" };
    const two: AreaAssessment = { ...autoArea(), level: 2, levelSource: "coach", observation: "" };
    const accepted: AreaAssessment = { ...autoArea(), level: 1, levelSource: "ai", aiLevelSuggestion: 1, aiLevelEvidence: ev };
    const out = applyAiDraft(base({ a: zero, b: two, c: accepted }), null, draft({
      a: { observation: obs("AI a."), suggestion: sug }, b: { observation: obs("AI b."), suggestion: sug }, c: { observation: obs("AI c."), suggestion: sug },
    }));
    expect(out.ma.areas.a).toMatchObject({ level: 0, levelSource: "coach", observation: AUTO_OBSERVATION, aiObservationDraft: obs("AI a.") });
    expect(out.ma.areas.b).toMatchObject({ level: 2, levelSource: "coach", observation: "" });
    expect(out.ma.areas.c).toMatchObject({ level: 1, levelSource: "ai", observation: AUTO_OBSERVATION });
    expect(out.ma.prefill.areas).toBeUndefined();
    expect(out.applied).toMatchObject({ observations: [], levels: [] });
    // Förra utkastets text, märkt, under en nivå som coachen sedan valt (0 eller 2) eller godtagit: varken byts, återställs eller städas.
    const prev = obs("Förra texten (9 nov).");
    const marked = (a: AreaAssessment): AreaAssessment => ({ ...a, observation: prev.text, observationSources: prev.sources, aiObservationDraft: prev });
    const ma = base({ a: marked(zero), b: marked(two), c: marked(accepted) }, { prefill: { areas: { a: { observation: "ai" }, b: { observation: "ai" }, c: { observation: "ai" } } } });
    for (const d of [obs("Helt ny text."), none, flagged("Enligt anteckningen är det nya CV:t klart.")]) {
      const r = applyAiDraft(ma, null, draft({ a: { observation: d, suggestion: null }, b: { observation: d, suggestion: null }, c: { observation: d, suggestion: null } }));
      for (const k of ["a", "b", "c"]) expect([k, r.ma.areas[k].observation, r.ma.areas[k].observationSources]).toEqual([k, prev.text, prev.sources]);
      expect(r.ma.prefill.areas).toEqual(ma.prefill.areas);
    }
  });

  it("ny körning (beslutat): en ifylld nivå som coachen inte rört byts mot det nya förslaget, eller blir 0 utan förslag; har coachen ändrat observationen står nivån kvar", () => {
    const first = applyAiDraft(base({ a: autoArea(), b: autoArea(), c: autoArea() }), null, draft({
      a: { observation: obs("A."), suggestion: sug }, b: { observation: obs("B."), suggestion: sug }, c: { observation: obs("C."), suggestion: sug },
    }));
    // Coachen skriver om observationen i c (nivån orörd).
    const touched = { ...first.ma, areas: { ...first.ma.areas, c: { ...first.ma.areas.c, observation: "Coachens text." } }, prefill: { areas: { a: { observation: "ai" as const, level: "ai" as const }, b: { observation: "ai" as const, level: "ai" as const }, c: { level: "ai" as const } } } };
    const out = applyAiDraft(touched, null, draft({
      a: { observation: obs("A2."), suggestion: { ...sug, level: 1 } }, b: { observation: obs("B2."), suggestion: null }, c: { observation: obs("C2."), suggestion: { ...sug, level: 3 } },
    }));
    expect(out.ma.areas.a).toMatchObject({ level: 1, levelSource: "ai", observation: "A2." });
    expect(out.ma.areas.b).toMatchObject({ level: 0, levelSource: "auto", observation: "B2." });
    expect(out.ma.prefill.areas?.b).toEqual({ observation: "ai" });
    expect(out.ma.areas.c).toMatchObject({ level: 2, levelSource: "ai", observation: "Coachens text.", aiLevelSuggestion: 2, aiLevelEvidence: ev });
    expect(out.ma.prefill.areas?.c).toEqual({ level: "ai" });
    expect(out.applied.levels).toEqual(["a"]);
  });

  it("keptPrefill: nivåns märkning står kvar bara när nivån är AI:s och oförändrad – samma nivå vald av coachen är coachens val", () => {
    const marks = { areas: { a: { level: "ai" as const }, b: { level: "ai" as const }, c: { level: "ai" as const } } };
    const before = { summary: "", overallStatus: null, plan: null, areas: { a: { observation: "", level: 2 as const, levelSource: "ai" as const }, b: { observation: "", level: 2 as const, levelSource: "ai" as const }, c: { observation: "", level: 2 as const, levelSource: "ai" as const } } };
    const after = { ...before, areas: { a: before.areas.a, b: { ...before.areas.b, level: 1 as const, levelSource: "coach" as const }, c: { ...before.areas.c, levelSource: "coach" as const } } };
    expect(keptPrefill(marks, before, after)).toEqual({ areas: { a: { level: "ai" } } });
  });

  it("idempotent: samma utkast en gång till ändrar ingenting (ingen ny version, inget att logga)", () => {
    for (const o of [obs("Klarar momenten själv."), flagged("Enligt anteckningen klarar hen momenten.")]) {
      const d = draft({ a: { observation: o, suggestion: sug } });
      const first = applyAiDraft(base({ a: autoArea() }), null, d);
      const again = applyAiDraft(first.ma, null, d);
      expect(again.ma).toEqual(first.ma);
      expect(again.changed).toBe(false);
      expect(aiAppliedCount(again.applied)).toBe(0);
    }
  });

  it("aldrig över coachens text eller coachens val; aldrig utan belägg", () => {
    const coach: AreaAssessment = { ...autoArea(), observation: "Coachens egen observation.", level: 2, levelSource: "coach" };
    const out = applyAiDraft(base({ a: coach, b: autoArea() }), null, draft({ a: { observation: obs("AI:s text."), suggestion: sug }, b: { observation: none, suggestion: null } }));
    expect(out.ma.areas.a).toMatchObject({ observation: "Coachens egen observation.", level: 2, levelSource: "coach", aiObservationDraft: obs("AI:s text.") });
    expect(out.ma.areas.a.observationSources ?? null).toBeNull();
    expect(out.ma.areas.b).toMatchObject({ observation: AUTO_OBSERVATION, level: 0, levelSource: "auto" });
    expect(out.ma.prefill.areas).toBeUndefined();
    expect(out.applied.observations).toEqual([]);
  });

  it("ny körning: en observation som fortfarande är exakt förra utkastets text byts – en ändrad gör det inte", () => {
    const first = applyAiDraft(base({ a: autoArea(), b: autoArea() }), null, draft({ a: { observation: obs("Gammal text."), suggestion: null }, b: { observation: obs("Gammal b."), suggestion: null } }));
    // Coachen ändrar b men inte a.
    const edited = { ...first.ma, areas: { ...first.ma.areas, b: { ...first.ma.areas.b, observation: "Coachen skrev om b." } }, prefill: { areas: { a: { observation: "ai" as const } } } };
    const out = applyAiDraft(edited, null, draft({ a: { observation: obs("Ny text."), suggestion: null }, b: { observation: obs("Ny b."), suggestion: null } }));
    expect(out.ma.areas.a.observation).toBe("Ny text.");
    expect(out.ma.areas.b.observation).toBe("Coachen skrev om b.");
    expect(out.applied.observations).toEqual(["a"]);
    // Coachen tog utkastet med "Använd utkastet" (ingen märkning): texten är fortfarande utkastets och byts också.
    const used = { ...first.ma, prefill: {} };
    expect(applyAiDraft(used, null, draft({ a: { observation: obs("Ny text."), suggestion: null } })).ma.areas.a.observation).toBe("Ny text.");
  });

  it("ny körning utan belägg: förra utkastets ifyllda, oförändrade text blir den automatiska igen – utom under en nivå som coachen valt", () => {
    const first = applyAiDraft(base({ a: autoArea(), b: autoArea() }), null, draft({ a: { observation: obs("Gammal a."), suggestion: null }, b: { observation: obs("Gammal b."), suggestion: null } }));
    const chosen = { ...first.ma, areas: { ...first.ma.areas, b: { ...first.ma.areas.b, level: 2 as const, levelSource: "coach" as const } } };
    const out = applyAiDraft(chosen, null, draft({ a: { observation: none, suggestion: null }, b: { observation: none, suggestion: null } }));
    expect(out.ma.areas.a).toMatchObject({ observation: AUTO_OBSERVATION, observationSources: null });
    expect(out.ma.prefill.areas?.a).toBeUndefined();
    expect(out.ma.areas.b).toMatchObject({ observation: "Gammal b.", level: 2, levelSource: "coach" });
  });

  it("lagrad text skrivs aldrig om: äldre AI-text med hänvisningar står kvar exakt – under coachens nivå, i sammanfattningen och i planen", () => {
    const old: AreaAssessment = { ...autoArea(), observation: "Gammal text (9 nov).", level: 2, levelSource: "coach", aiObservationDraft: obs("Gammal text (9 nov).") };
    const plan = { goal1: "", goal2: "", plannedActivities: "Fortsatt CV-arbete, enligt avstämningen den 24 november." };
    const out = applyAiDraft(base({ a: old }, { summary: "Sammanfattning (9 nov).", prefill: { summary: "ai", plan: { plannedActivities: "ai" } } }), plan, draft({
      a: { observation: none, suggestion: null },
    }));
    expect(out.ma.areas.a.observation).toBe("Gammal text (9 nov).");
    expect(out.ma.summary).toBe("Sammanfattning (9 nov).");
    expect(out.plan?.plannedActivities).toBe(plan.plannedActivities);
  });

  it("sammanfattningen och planen: ett utkast med en hänvisning fylls inte i; förra utkastets ifyllda text blir förifyllnaden utan AI (fallback)", () => {
    const fallback = { summary: "Regeltext.", plan: { goal1: "", goal2: "", plannedActivities: "Förra månadens plan." }, prefill: { summary: "rules" as const, plan: { plannedActivities: "previous" as const } } };
    const plan = { goal1: "Mål", goal2: "", plannedActivities: "Gammal AI-plan." };
    const ma = base({}, { summary: "Gammal AI-sammanfattning.", prefill: { summary: "ai", plan: { goal1: "check_in", plannedActivities: "ai" } } });
    const d = { areas: {}, summary: "Enligt anteckningen har hen sökt jobb.", plan: "Vid mötet den 24 november bestämdes att hen ska söka jobb.", summaryNeedsReview: true, planNeedsReview: true };
    const out = applyAiDraft(ma, plan, d, { fallback });
    expect([out.ma.summary, out.ma.prefill.summary, out.plan?.plannedActivities, out.ma.prefill.plan]).toEqual([
      "Regeltext.", "rules", "Förra månadens plan.", { goal1: "check_in", plannedActivities: "previous" },
    ]);
    expect(out.review).toEqual({ areas: [], summary: true, plan: true });
    expect(out.applied).toMatchObject({ summary: false, plan: false });
    // Coachens egen text rörs aldrig, och utan fallback står den ifyllda texten kvar.
    const own = applyAiDraft(base({}, { summary: "Min text.", prefill: {} }), { ...plan, plannedActivities: "Min plan." }, d, { fallback });
    expect([own.ma.summary, own.plan?.plannedActivities]).toEqual(["Min text.", "Min plan."]);
    expect(applyAiDraft(ma, plan, d).ma.summary).toBe("Gammal AI-sammanfattning.");
    // Ett utkast utan hänvisning fylls i som förut.
    const ok = applyAiDraft(ma, plan, { ...d, summary: "Ny sammanfattning.", summaryNeedsReview: false }, { fallback });
    expect([ok.ma.summary, ok.ma.prefill.summary]).toEqual(["Ny sammanfattning.", "ai"]);
  });

  it("keptPrefill: märkningen försvinner när coachen ändrar observationen – och står kvar när hen inte gör det", () => {
    const marks = { areas: { a: { observation: "ai" as const }, b: { observation: "ai" as const } } };
    const before = { summary: "", overallStatus: null, plan: null, areas: { a: { observation: "AI a." }, b: { observation: "AI b." } } };
    const after = { ...before, areas: { a: { observation: "AI a." }, b: { observation: "Coachens b." } } };
    expect(keptPrefill(marks, before, after)).toEqual({ areas: { a: { observation: "ai" } } });
  });

  it("observationSourcesFor: utkastets källor bara när texten är exakt utkastets", () => {
    const d = obs("AI:s text.");
    expect(observationSourcesFor({ observation: "AI:s text.", aiObservationDraft: d })).toEqual(d.sources);
    expect(observationSourcesFor({ observation: "Egen text.", aiObservationDraft: d })).toBeNull();
    expect(observationSourcesFor({ observation: "Framgår inte.", aiObservationDraft: none })).toBeNull();
  });

  it("coachens egen text bredvid en automatisk nivå: AI fyller aldrig i nivån (förslaget står kvar att godta)", () => {
    const typed: AreaAssessment = { ...autoArea(), observation: "Ingen förändring – deltagaren har varit sjuk hela månaden." };
    const out = applyAiDraft(base({ a: typed }), null, draft({ a: { observation: obs("Klarar momenten själv."), suggestion: sug } }));
    expect(out.ma.areas.a).toMatchObject({
      observation: "Ingen förändring – deltagaren har varit sjuk hela månaden.", level: 0, levelSource: "auto", aiLevelSuggestion: 2, aiLevelEvidence: ev,
    });
    expect(out.ma.prefill.areas).toBeUndefined();
    expect(out.applied).toMatchObject({ observations: [], levels: [] });
  });

  it("en ifylld AI-nivå där coachen skrev om observationen: förslaget och citatet bakom nivån står kvar vid en ny körning utan förslag eller med ett annat", () => {
    const first = applyAiDraft(base({ a: autoArea(), b: autoArea() }), null, draft({ a: { observation: obs("A."), suggestion: sug }, b: { observation: obs("B."), suggestion: sug } }));
    const touched = {
      ...first.ma,
      areas: { a: { ...first.ma.areas.a, observation: "Coachens a." }, b: { ...first.ma.areas.b, observation: "Coachens b." } },
      prefill: { areas: { a: { level: "ai" as const }, b: { level: "ai" as const } } },
    };
    const ev3 = { ...ev, quote: "Har fått en provanställning på lagret." };
    const out = applyAiDraft(touched, null, draft({ a: { observation: none, suggestion: null }, b: { observation: obs("B2."), suggestion: { level: 3, evidence: ev3 } } }));
    expect(out.ma.areas.a).toMatchObject({ level: 2, levelSource: "ai", observation: "Coachens a.", aiLevelSuggestion: 2, aiLevelEvidence: ev });
    expect(out.ma.areas.b).toMatchObject({ level: 2, levelSource: "ai", observation: "Coachens b.", aiLevelSuggestion: 2, aiLevelEvidence: ev });
    // Samma nivå i det nya förslaget: det nya citatet gäller.
    const same = applyAiDraft(touched, null, draft({ a: { observation: obs("A2."), suggestion: { level: 2, evidence: ev3 } }, b: { observation: none, suggestion: null } }));
    expect(same.ma.areas.a).toMatchObject({ level: 2, aiLevelSuggestion: 2, aiLevelEvidence: ev3 });
  });

  it("changed: också när bara utkasten eller förslagen ändras får raden en ny version – samma utkast igen ger ingen", () => {
    const first = applyAiDraft(base({ a: { ...autoArea(), level: 1, levelSource: "coach" } }), null, draft({ a: { observation: obs("Text."), suggestion: sug } }));
    expect(first.changed).toBe(true);
    expect(aiAppliedCount(first.applied)).toBe(0);
    expect(applyAiDraft(first.ma, null, draft({ a: { observation: obs("Text."), suggestion: sug } })).changed).toBe(false);
    expect(applyAiDraft(first.ma, null, draft({ a: { observation: obs("Annan text."), suggestion: sug } })).changed).toBe(true);
  });

  it("invariant: efter varje körning har en nivå från AI (ifylld eller godtagen) förslaget = nivån och ett citat; coachens nivå och text rörs aldrig; samma körning två gånger ändrar ingenting", () => {
    const ev1 = { ...ev, quote: "Sökte tre jobb på egen hand." };
    const ev3 = { ...ev, quote: "Har fått en provanställning på lagret." };
    const obsOpts = [
      () => AUTO_OBSERVATION, () => "", () => "Coachens egen text.", (prevText: string) => prevText,
    ];
    const levelOpts: ((s: AreaAssessment) => Partial<AreaAssessment>)[] = [
      () => ({ level: 0, levelSource: "auto" }),
      () => ({ level: 0, levelSource: "coach" }),
      () => ({ level: 2, levelSource: "coach" }),
      () => ({ level: 2, levelSource: "ai", aiLevelSuggestion: 2, aiLevelEvidence: ev }), // godtagen (Godta) eller ifylld (märkt nedan)
    ];
    const drafts: { observation: Obs; suggestion: typeof sug | null }[] = [
      { observation: none, suggestion: null },
      { observation: obs("Ny text."), suggestion: null },
      { observation: obs("Ny text."), suggestion: { level: 1 as const, evidence: ev1 } },
      { observation: obs("Ny text."), suggestion: { level: 2 as const, evidence: ev } },
      { observation: obs("Ny text."), suggestion: { level: 3 as const, evidence: ev3 } },
      { observation: flagged("Enligt anteckningen ny text."), suggestion: { level: 3 as const, evidence: ev3 } },
    ];
    let n = 0;
    for (const o of obsOpts) for (const l of levelOpts) for (const markLevel of [false, true]) for (const markObs of [false, true]) for (const d of drafts) {
      const prevDraft = obs("Förra texten.");
      const area: AreaAssessment = { ...autoArea(), aiObservationDraft: prevDraft, observation: o(prevDraft.text), ...l(autoArea()) };
      if (markLevel && area.levelSource !== "ai") continue;
      const prefill = { areas: { a: { ...(markLevel ? { level: "ai" as const } : {}), ...(markObs ? { observation: "ai" as const } : {}) } } };
      const out = applyAiDraft(base({ a: area }, { prefill }), null, draft({ a: d }));
      const a = out.ma.areas.a;
      const ctx = JSON.stringify({ area, prefill, d });
      if (a.levelSource === "ai") {
        expect(a.aiLevelSuggestion, ctx).toBe(a.level);
        expect(a.aiLevelEvidence, ctx).not.toBeNull();
      }
      // Coachens val och coachens text rörs aldrig – och under coachens nivå (eller en godtagen) inte heller AI:s text.
      if (area.levelSource === "coach") expect(a, ctx).toMatchObject({ level: area.level, levelSource: "coach", observation: area.observation });
      if (area.levelSource === "ai" && !markLevel) expect(a.observation, ctx).toBe(area.observation);
      if (area.observation === "Coachens egen text.") expect(a.observation, ctx).toBe("Coachens egen text.");
      // Ett märkt utkast fylls aldrig i.
      if (d.observation.needsReview) expect(a.observation, ctx).not.toBe(d.observation.text);
      // Idempotent.
      const again = applyAiDraft(out.ma, null, draft({ a: d }));
      expect(again.ma, ctx).toEqual(out.ma);
      expect(again.changed).toBe(false);
      n++;
    }
    expect(n).toBeGreaterThan(150);
  });

  it("en äldre rad där förslaget bakom en godtagen nivå redan är ett annat (före granskningen): det nya förslaget gäller, inget gammalt hålls kvar", () => {
    const stale: AreaAssessment = { ...autoArea(), level: 1, levelSource: "ai", observation: "Godtagen.", aiLevelSuggestion: 3, aiLevelEvidence: ev };
    const ev2 = { ...ev, quote: "Har sökt två jobb på egen hand." };
    const out = applyAiDraft(base({ a: stale }), null, draft({ a: { observation: obs("Ny text."), suggestion: { level: 2, evidence: ev2 } } }));
    expect(out.ma.areas.a).toMatchObject({ level: 1, levelSource: "ai", aiLevelSuggestion: 2, aiLevelEvidence: ev2, observation: "Godtagen." });
  });
});

describe("revertAiFill: samtycket till AI återkallat (granskningen)", () => {
  const ev = { quote: "Klarade momentet utan stöd.", source: "Mötesrapport 15 jan", date: "2027-01-15" };
  const ma = (p: Partial<MonthlyAssessment> = {}): MonthlyAssessment => ({
    id: "ma-1", caseId: "case-1", month: "2027-01", status: "draft", decidedBy: null, decidedAt: null, summary: "AI-sammanfattning.", aiSummaryDraft: null, overallStatus: null, version: 3,
    areas: {
      a: { ...autoArea(), level: 2, levelSource: "ai", observation: "AI a.", observationSources: ["Mötesrapport 15 jan"], aiLevelSuggestion: 2, aiLevelEvidence: ev },
      b: { ...autoArea(), level: 1, levelSource: "ai", observation: "Coachens b.", aiLevelSuggestion: 1, aiLevelEvidence: ev },
      c: { ...autoArea(), level: 2, levelSource: "coach", observation: "AI c.", observationSources: ["Anteckning 9 jan"] },
      d: { ...autoArea(), level: 1, levelSource: "ai", observation: "Godtagen.", aiLevelSuggestion: 1, aiLevelEvidence: ev },
      e: { ...autoArea(), level: 0, levelSource: "auto", observation: "AI e.", observationSources: ["Anteckning 9 jan"] },
    },
    prefill: { summary: "ai", plan: { goal1: "check_in", plannedActivities: "ai" }, areas: { a: { level: "ai", observation: "ai" }, b: { level: "ai" }, c: { observation: "ai" }, e: { observation: "ai" } } },
    ...p,
  });
  const plan = { goal1: "Mål", goal2: "", plannedActivities: "AI-plan." };
  const fallback = { summary: "Regeltext.", plan: { goal1: "", goal2: "", plannedActivities: "" }, prefill: { summary: "rules" as const } };

  it("det som är märkt AI blir automatiskt – nivån 0, observationen utan källor, sammanfattningen och planen förifyllnaden utan AI; godtagna förslag och coachens text rörs inte", () => {
    const r = revertAiFill(ma(), plan, fallback);
    expect(r.levels).toEqual(["a", "b"]);
    expect(r.observations).toEqual(["a", "e"]);
    expect([r.summaryReverted, r.planReverted, r.changed]).toEqual([true, true, true]);
    expect(r.ma.areas.a).toMatchObject({ level: 0, levelSource: "auto", observation: AUTO_OBSERVATION, observationSources: null });
    expect(r.ma.areas.b).toMatchObject({ level: 0, levelSource: "auto", observation: "Coachens b." });
    expect(r.ma.areas.d).toMatchObject({ level: 1, levelSource: "ai", observation: "Godtagen." });
    expect(r.ma.areas.e).toMatchObject({ level: 0, levelSource: "auto", observation: AUTO_OBSERVATION, observationSources: null });
    expect([r.ma.summary, r.plan?.plannedActivities]).toEqual(["Regeltext.", ""]);
    // Under coachens nivå skrivs texten aldrig om: den står kvar, märkt – godkännandet stoppas tills coachen ändrat den.
    expect(r.ma.areas.c).toMatchObject({ level: 2, levelSource: "coach", observation: "AI c." });
    expect(r.ma.prefill).toEqual({ summary: "rules", plan: { goal1: "check_in" }, areas: { c: { observation: "ai" } } });
    expect(hasAiFilled(r.ma.prefill)).toBe(true);
    const again = revertAiFill(r.ma, r.plan, fallback);
    expect(again).toMatchObject({ changed: false, levels: [], observations: [], summaryReverted: false, planReverted: false });
  });

  it("utan fallback rörs sammanfattningen och planen inte – märkningen står kvar och stoppar godkännandet", () => {
    const r = revertAiFill(ma());
    expect([r.ma.summary, r.ma.prefill.summary, r.ma.prefill.plan?.plannedActivities, r.summaryReverted]).toEqual(["AI-sammanfattning.", "ai", "ai", false]);
    expect(hasAiFilled(r.ma.prefill)).toBe(true);
    expect(hasAiFilled({ summary: "rules", plan: { plannedActivities: "previous" } })).toBe(false);
    expect(hasAiFilled({ plan: { plannedActivities: "ai" } })).toBe(true);
  });

  it("en godkänd bedömning rörs aldrig", () => {
    const approved = ma({ status: "approved" });
    expect(revertAiFill(approved, plan, fallback)).toMatchObject({ ma: approved, plan, changed: false, levels: [], observations: [] });
  });
});

describe("refreshPrefill: en mötesrapport godkänd efter att utkastet skapades", () => {
  const oct = (p: Partial<PrefillInput> = {}) => input({ month: "2026-10", ...p });
  const before = prefillAssessment(oct({ checkIns: [ci("ci-1", "2026-10-22T10:00", { overallStatus: "green", nextGoal: "Söka två jobb" })] }));
  const fresh = prefillAssessment(oct({
    checkIns: [ci("ci-1", "2026-10-22T10:00", { overallStatus: "green", nextGoal: "Söka två jobb" }), ci("ci-2", "2026-10-30T10:00", { overallStatus: "yellow", nextGoal: "Gå på intervjun" })],
  }));
  const ma = { summary: before.summary, overallStatus: before.overallStatus, prefill: before.prefill };

  it("automatiskt märkta fält får den nya mötesrapporten: samlad status, sammanfattningen och mål 1", () => {
    const r = refreshPrefill(ma, { goal1: before.plan.goal1 }, fresh);
    expect(r.changed).toBe(true);
    expect(r.assessment.overallStatus).toBe("yellow");
    expect(r.assessment.prefill.overallStatus).toEqual({ checkInId: "ci-2", heldAt: "2026-10-30T10:00" });
    expect(r.assessment.summary).toBe(fresh.summary);
    expect(r.assessment.summary).toMatch(/Godkända mötesrapporter: 2\./);
    expect(r.plan).toEqual({ goal1: "Gå på intervjun" });
  });

  it("coachens ändringar och AI:s sammanfattning rörs aldrig; inget nytt – ingen ändring", () => {
    const own = refreshPrefill({ summary: "Min text.", overallStatus: "red", prefill: {} }, { goal1: "Mitt mål" }, fresh);
    expect(own).toEqual({ assessment: { summary: "Min text.", overallStatus: "red", prefill: {} }, plan: null, changed: false });
    const ai = refreshPrefill({ ...ma, summary: "AI:s text.", prefill: { ...ma.prefill, summary: "ai" } }, null, fresh);
    expect(ai.assessment.summary).toBe("AI:s text.");
    expect(refreshPrefill({ summary: fresh.summary, overallStatus: fresh.overallStatus, prefill: fresh.prefill }, { goal1: fresh.plan.goal1 }, fresh).changed).toBe(false);
  });

  it("veckomålet är valfritt (Karims beslut 2026-12-09): en ny godkänd mötesrapport utan mål tömmer aldrig mål 1", () => {
    const noGoal = prefillAssessment(oct({
      checkIns: [ci("ci-1", "2026-10-22T10:00", { overallStatus: "green", nextGoal: "Söka två jobb" }), ci("ci-2", "2026-10-30T10:00", { overallStatus: "yellow", nextGoal: "" })],
    }));
    expect(noGoal.plan.goal1).toBe("Söka två jobb");
    expect(noGoal.summary).toMatch(/Godkända mötesrapporter: 2\. Senaste veckomålet: Söka två jobb\.$/);
    const r = refreshPrefill(ma, { goal1: before.plan.goal1 }, noGoal);
    expect(r.assessment.overallStatus).toBe("yellow");
    expect(r.plan).toBeNull();
    // Ingen mötesrapport i månaden har ett mål: mål 1 står tomt och sammanfattningen säger "framgår inte".
    const none = prefillAssessment(oct({ checkIns: [ci("ci-3", "2026-10-30T10:00", { nextGoal: "" })] }));
    expect(none.plan.goal1).toBe("");
    expect(none.summary).toMatch(/Veckomål: framgår inte\.$/);
  });
});

describe("samordnarens beslut 2026-12-03 med den riktiga adaptern: ingen text skrivs om – ett utkast med en hänvisning fylls inte i", () => {
  const ev = { quote: "Har ringt tre arbetsgivare och fått en intervju.", source: "Mötesrapport 24 nov", date: "2026-11-24" };
  const row = (areas: Record<string, AreaAssessment>, p: Partial<MonthlyAssessment> = {}): MonthlyAssessment => ({
    id: "ma-1", caseId: "case-1", month: "2026-11", status: "draft", decidedBy: null, decidedAt: null, overallStatus: "green", version: 2, summary: "", aiSummaryDraft: null,
    areas, prefill: {}, ...p,
  });
  const ctx = { month: "2026-11", checkIns: [{ heldAt: "2026-11-24T10:00" }], notes: [{ date: "2026-11-09" }] } as const;
  const viaAdapter = (text: string) => cleanDraftText({ text, sources: ["Mötesrapport 24 nov", "Anteckning 9 nov"], sourceIds: ["ci-1"], noEvidence: false }, ctx);

  it("granskningens exempel: utkasten är exakt som de skrevs, fylls inte i och står kvar som förslag; nivåförslaget fylls inte heller i", () => {
    for (const text of ["Enligt anteckningen är det nya CV:t klart.", "Enligt anteckningen hade hon och deltagaren ett möte."]) {
      const d = viaAdapter(text);
      expect(d).toMatchObject({ text, needsReview: true });
      const out = applyAiDraft(row({ a: autoArea() }), null, {
        areas: { a: { observation: { text: d.text, sources: d.sources, noEvidence: d.noEvidence, needsReview: d.needsReview }, suggestion: { level: 2, evidence: ev } } }, summary: null, plan: null,
      });
      expect(out.ma.areas.a).toMatchObject({ observation: AUTO_OBSERVATION, level: 0, levelSource: "auto", aiObservationDraft: { text, needsReview: true }, aiLevelSuggestion: 2 });
      expect(out.review.areas).toEqual(["a"]);
    }
  });

  it("ett utkast utan hänvisning (bara en parentes med datum borttagen) fylls i som förut", () => {
    const d = viaAdapter("Deltagaren har sökt tre jobb (9 nov).");
    expect(d).toEqual({ text: "Deltagaren har sökt tre jobb.", sources: ["Mötesrapport 24 nov", "Anteckning 9 nov"], sourceIds: ["ci-1"], noEvidence: false });
    const out = applyAiDraft(row({ a: autoArea() }), null, { areas: { a: { observation: { text: d.text, sources: d.sources, noEvidence: false }, suggestion: { level: 2, evidence: ev } } }, summary: null, plan: null });
    expect(out.ma.areas.a).toMatchObject({ observation: "Deltagaren har sökt tre jobb.", level: 2, levelSource: "ai" });
  });

  it("en godtagen nivå med AI-text som hänvisar till underlaget: en ny körning rör aldrig texten – den når kommunen som coachen godkänner den", () => {
    const text = "Det framgår av mötesrapporten att deltagaren har ringt tre arbetsgivare och fått en intervju.";
    const godta: AreaAssessment = { ...autoArea(), level: 2, levelSource: "ai", observation: text, aiObservationDraft: { text, sources: ["Mötesrapport 24 nov"], noEvidence: false }, aiLevelSuggestion: 2, aiLevelEvidence: ev };
    for (const d of [{ text: "Framgår inte.", sources: [], noEvidence: true }, { text: "Helt ny text.", sources: ["Mötesrapport 24 nov"], noEvidence: false }]) {
      const out = applyAiDraft(row({ a: godta }), null, { areas: { a: { observation: d, suggestion: null } }, summary: null, plan: null });
      expect(out.ma.areas.a).toMatchObject({ observation: text, level: 2, levelSource: "ai", aiLevelSuggestion: 2, aiLevelEvidence: ev });
    }
  });
});
