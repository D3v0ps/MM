import { describe, expect, it } from "vitest";
import type { AreaAssessment, MonthlyAssessment } from "@/data/schema";
import {
  aiAppliedCount, applyAiDraft, approvalCounts, AUTO_OBSERVATION, autoArea, cleanStoredAiText, isAutoObservation, keptPrefill, latestGoal, levelSourceOf, missingAreas, nextLevelSource, PREFILL_PLAN_FIELDS, prefillAssessment, refreshPrefill, rulesSummary,
  observationSourcesFor, revertAiFill, withAutoAreas, type PrefillCheckIn, type PrefillInput,
} from "./monthly-prefill";
import { servedDraftCompare, STORED_TEXT_CLEANERS, stripSourceRefs, stripSourceRefsLight } from "@/features/_shared/ai-port";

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
    const plan = { goal1: "", goal2: "", plannedActivities: "Gammalt", plannedEmployerContact: "", plannedAdaptation: "", nextCustomerMeeting: null };
    const a = applyAiDraft(base({ prefill: { summary: "rules", plan: { plannedActivities: "previous" } } }), plan, drafts);
    expect([a.ma.summary, a.ma.prefill.summary, a.plan?.plannedActivities, a.ma.prefill.plan?.plannedActivities, a.visible]).toEqual(["AI-sammanfattning.", "ai", "Mål: söka två jobb.", "ai", true]);
    const b = applyAiDraft(base({ prefill: {} }), plan, drafts);
    expect([b.ma.summary, b.plan?.plannedActivities, b.applied.summary, b.applied.plan]).toEqual(["Regeltext.", "Gammalt", false, false]);
  });
});

describe("applyAiDraft: observationen fylls i automatiskt från AI-utkastet (Karims beslut 2026-12-02 a)", () => {
  const ev = { quote: "Klarade momentet utan stöd.", source: "Mötesrapport 15 jan", date: "2027-01-15" };
  const obs = (text: string, sources = ["Mötesrapport 15 jan", "Anteckning 9 jan"]) => ({ text, sources, noEvidence: false });
  const none = { text: "Framgår inte.", sources: [], noEvidence: true };
  const base = (areas: Record<string, AreaAssessment>, p: Partial<MonthlyAssessment> = {}): MonthlyAssessment => ({
    id: "ma-1", caseId: "case-1", month: "2027-01", areas, status: "draft", decidedBy: null, decidedAt: null, summary: "", aiSummaryDraft: null, overallStatus: null, version: 3,
    prefill: {}, ...p,
  });
  const draft = (areas: Record<string, { observation: { text: string; sources: string[]; noEvidence: boolean }; suggestion: typeof sug | null }>) => ({ areas, summary: null, plan: null });
  const sug = { level: 2 as 1 | 2 | 3, evidence: ev };

  it("den automatiska texten och en tom observation får AI:s text, källorna och märkningen; nivån bara med ett kontrollerat förslag", () => {
    const out = applyAiDraft(base({ a: autoArea(), b: { ...autoArea(), observation: "" } }), null, draft({ a: { observation: obs("Klarar momenten själv."), suggestion: sug }, b: { observation: obs("Kom i tid."), suggestion: null } }));
    expect(out.ma.areas.a).toMatchObject({ observation: "Klarar momenten själv.", observationSources: ["Mötesrapport 15 jan", "Anteckning 9 jan"], level: 2, levelSource: "ai", aiLevelSuggestion: 2 });
    expect(out.ma.areas.b).toMatchObject({ observation: "Kom i tid.", level: 0, levelSource: "auto" });
    expect(out.ma.prefill.areas).toEqual({ a: { observation: "ai", level: "ai" }, b: { observation: "ai" } });
    expect(out.applied).toMatchObject({ observations: ["a", "b"], levels: ["a"] });
    expect(out.visible).toBe(true);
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
    const d = draft({ a: { observation: obs("Klarar momenten själv."), suggestion: sug } });
    const first = applyAiDraft(base({ a: autoArea() }), null, d);
    const again = applyAiDraft(first.ma, null, d);
    expect(again.ma).toEqual(first.ma);
    expect(again.visible).toBe(false);
    expect(aiAppliedCount(again.applied)).toBe(0);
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
    const first = applyAiDraft(base({ a: autoArea(), b: autoArea() }), null, draft({ a: { observation: obs("Gammal text (9 nov)."), suggestion: null }, b: { observation: obs("Gammal b."), suggestion: null } }));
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

  it("ny körning utan belägg: förra utkastets ifyllda, oförändrade text blir den automatiska igen – utom när coachen valt en nivå från 1", () => {
    const first = applyAiDraft(base({ a: autoArea(), b: autoArea() }), null, draft({ a: { observation: obs("Gammal a."), suggestion: null }, b: { observation: obs("Gammal b."), suggestion: null } }));
    const chosen = { ...first.ma, areas: { ...first.ma.areas, b: { ...first.ma.areas.b, level: 2 as const, levelSource: "coach" as const } } };
    const out = applyAiDraft(chosen, null, draft({ a: { observation: none, suggestion: null }, b: { observation: none, suggestion: null } }));
    expect(out.ma.areas.a).toMatchObject({ observation: AUTO_OBSERVATION, observationSources: null });
    expect(out.ma.prefill.areas?.a).toBeUndefined();
    expect(out.ma.areas.b).toMatchObject({ observation: "Gammal b.", level: 2, levelSource: "coach" });
  });

  it("ny körning: äldre AI-text som står kvar (coachens nivå, sammanfattningen märkt ai) städas från källhänvisningar – coachens text aldrig", () => {
    const clean = (t: string) => t.replace(/\s*\(\d+ nov\)/g, "");
    const old: AreaAssessment = { ...autoArea(), observation: "Gammal text (9 nov).", level: 2, levelSource: "coach", aiObservationDraft: obs("Gammal text (9 nov).") };
    const coach: AreaAssessment = { ...autoArea(), observation: "Coachens text (9 nov).", level: 2, levelSource: "coach", aiObservationDraft: obs("Gammal b.") };
    const out = applyAiDraft(base({ a: old, b: coach }, { summary: "Sammanfattning (9 nov).", prefill: { summary: "ai" } }), null, draft({
      a: { observation: none, suggestion: null }, b: { observation: none, suggestion: null },
    }), { clean, light: clean });
    expect(out.ma.areas.a).toMatchObject({ observation: "Gammal text.", level: 2, levelSource: "coach" });
    expect(out.ma.areas.b.observation).toBe("Coachens text (9 nov).");
    expect(out.ma.summary).toBe("Sammanfattning.");
    // Utan städning (testdatat och äldre anrop) som förut.
    expect(applyAiDraft(base({ a: old }), null, draft({ a: { observation: none, suggestion: null } })).ma.areas.a.observation).toBe("Gammal text (9 nov).");
  });

  it("keptPrefill: märkningen försvinner när coachen ändrar observationen – och står kvar när hen inte gör det", () => {
    const marks = { areas: { a: { observation: "ai" as const }, b: { observation: "ai" as const } } };
    const before = { summary: "", overallStatus: null, plan: null, areas: { a: { observation: "AI a." }, b: { observation: "AI b." } } };
    const after = { ...before, areas: { a: { observation: "AI a." }, b: { observation: "Coachens b." } } };
    expect(keptPrefill(marks, before, after)).toEqual({ areas: { a: { observation: "ai" } } });
  });

  it("observationSourcesFor: utkastets källor bara när texten är utkastets", () => {
    const d = obs("AI:s text.");
    expect(observationSourcesFor({ observation: "AI:s text.", aiObservationDraft: d })).toEqual(d.sources);
    expect(observationSourcesFor({ observation: "Egen text.", aiObservationDraft: d })).toBeNull();
    expect(observationSourcesFor({ observation: "Framgår inte.", aiObservationDraft: none })).toBeNull();
  });

  // ---------------------------------------------------------------- Granskningen av grenen (2026-12-02)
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

  it("en ny körning byter aldrig observationen under en nivå som coachen valt eller godtagit själv – texten städas och förslaget bakom den godtagna nivån står kvar", () => {
    const clean = (t: string) => t.replace(/\s*\(\d+ nov\)/g, "");
    const chosen: AreaAssessment = { ...autoArea(), observation: "AI-text (9 nov).", level: 2, levelSource: "coach", aiObservationDraft: obs("AI-text (9 nov).") };
    const accepted: AreaAssessment = {
      ...autoArea(), observation: "AI-text b.", level: 1, levelSource: "ai", aiObservationDraft: obs("AI-text b."), aiLevelSuggestion: 1, aiLevelEvidence: ev,
    };
    const out = applyAiDraft(base({ a: chosen, b: accepted }), null, draft({
      a: { observation: obs("Helt annan ny text."), suggestion: null }, b: { observation: obs("Helt annan ny text."), suggestion: null },
    }), { clean, light: clean });
    expect(out.ma.areas.a).toMatchObject({ observation: "AI-text.", level: 2, levelSource: "coach", aiObservationDraft: obs("Helt annan ny text.") });
    expect(out.ma.areas.b).toMatchObject({ observation: "AI-text b.", level: 1, levelSource: "ai", aiLevelSuggestion: 1, aiLevelEvidence: ev });
    expect(out.applied).toMatchObject({ observations: [], levels: [] });
    // Fynd 7: under coachens nivå bara den lätta städningen – den hela (som tar bort meningar) används aldrig där.
    const fullOnly = applyAiDraft(base({ a: chosen }), null, draft({ a: { observation: obs("Helt annan ny text."), suggestion: null } }), { clean: () => "Bara kvar." });
    expect(fullOnly.ma.areas.a.observation).toBe("AI-text (9 nov).");
    expect(fullOnly.visible).toBe(false);
    // Nivå 0 vald av coachen: texten är inget belägg för en nivå och byts som förut.
    const zero = { ...chosen, level: 0 as const };
    expect(applyAiDraft(base({ a: zero }), null, draft({ a: { observation: obs("Helt annan ny text."), suggestion: null } })).ma.areas.a.observation).toBe("Helt annan ny text.");
  });

  it("utkastet som sidan visade städat (Godta eller Använd) räknas som förra utkastets text – källorna och nästa körning hittar det", () => {
    const served = (t: string) => t.replace(/\s*\(\d+ nov\)/g, "");
    const taken: AreaAssessment = { ...autoArea(), observation: "Gammal text.", aiObservationDraft: obs("Gammal text (9 nov).") };
    expect(observationSourcesFor(taken)).toBeNull();
    expect(observationSourcesFor(taken, served)).toEqual(obs("x").sources);
    const out = applyAiDraft(base({ a: taken }), null, draft({ a: { observation: obs("Ny text."), suggestion: sug } }), { served });
    expect(out.ma.areas.a).toMatchObject({ observation: "Ny text.", level: 2, levelSource: "ai" });
    // Utan served: texten räknas som coachens egen och rörs inte.
    expect(applyAiDraft(base({ a: taken }), null, draft({ a: { observation: obs("Ny text."), suggestion: sug } })).ma.areas.a).toMatchObject({ observation: "Gammal text.", level: 0 });
  });

  it("planens äldre AI-utkast som står kvar oförändrat städas när det nya utkastet inte ersätter det – coachens plan rörs inte", () => {
    const clean = (t: string) => t.replace(/,?\s*enligt avstämningen den \d+ november/g, "");
    const plan = { goal1: "", goal2: "", plannedActivities: "Fortsatt CV-arbete, enligt avstämningen den 24 november.", plannedEmployerContact: "", plannedAdaptation: "", nextCustomerMeeting: null };
    const out = applyAiDraft(base({}, { prefill: { plan: { plannedActivities: "ai" } } }), plan, { areas: {}, summary: null, plan: null }, { clean });
    expect(out.plan?.plannedActivities).toBe("Fortsatt CV-arbete.");
    expect(out.visible).toBe(true);
    const own = applyAiDraft(base({}, { prefill: {} }), plan, { areas: {}, summary: null, plan: null }, { clean });
    expect(own.plan?.plannedActivities).toBe(plan.plannedActivities);
  });

  it("invariant: efter varje körning har en nivå från AI (ifylld eller godtagen) förslaget = nivån och ett citat; samma körning två gånger ändrar ingenting", () => {
    const ev1 = { ...ev, quote: "Sökte tre jobb på egen hand." };
    const ev3 = { ...ev, quote: "Har fått en provanställning på lagret." };
    const obsOpts = [
      () => AUTO_OBSERVATION, () => "", () => "Coachens egen text.", (prevText: string) => prevText,
    ];
    const levelOpts: ((s: AreaAssessment) => Partial<AreaAssessment>)[] = [
      () => ({ level: 0, levelSource: "auto" }),
      () => ({ level: 2, levelSource: "coach" }),
      () => ({ level: 2, levelSource: "ai", aiLevelSuggestion: 2, aiLevelEvidence: ev }), // godtagen (Godta) eller ifylld (märkt nedan)
    ];
    const drafts = [
      { observation: none, suggestion: null },
      { observation: obs("Ny text."), suggestion: null },
      { observation: obs("Ny text."), suggestion: { level: 1 as const, evidence: ev1 } },
      { observation: obs("Ny text."), suggestion: { level: 2 as const, evidence: ev } },
      { observation: obs("Ny text."), suggestion: { level: 3 as const, evidence: ev3 } },
    ];
    let n = 0;
    for (const o of obsOpts) for (const l of levelOpts) for (const markLevel of [false, true]) for (const markObs of [false, true]) for (const d of drafts) {
      const prevDraft = obs("Förra texten.");
      const area: AreaAssessment = { ...autoArea(), aiObservationDraft: prevDraft, observation: o(prevDraft.text), ...l(autoArea()) };
      if (markLevel && area.levelSource !== "ai") continue;
      const prefill = { areas: { a: { ...(markLevel ? { level: "ai" as const } : {}), ...(markObs ? { observation: "ai" as const } : {}) } } };
      const out = applyAiDraft(base({ a: area }, { prefill }), null, draft({ a: d }));
      const a = out.ma.areas.a;
      if (a.levelSource === "ai") {
        expect(a.aiLevelSuggestion, JSON.stringify({ area, prefill, d })).toBe(a.level);
        expect(a.aiLevelEvidence, JSON.stringify({ area, prefill, d })).not.toBeNull();
      }
      // Coachens val och coachens text rörs aldrig.
      if (area.levelSource === "coach") expect(a).toMatchObject({ level: 2, levelSource: "coach" });
      if (area.observation === "Coachens egen text.") expect(a.observation).toBe("Coachens egen text.");
      // Idempotent.
      const again = applyAiDraft(out.ma, null, draft({ a: d }));
      expect(again.ma, JSON.stringify({ area, prefill, d })).toEqual(out.ma);
      expect(again.visible).toBe(false);
      n++;
    }
    expect(n).toBeGreaterThan(100);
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
    id: "ma-1", caseId: "case-1", month: "2027-01", status: "draft", decidedBy: null, decidedAt: null, summary: "", aiSummaryDraft: null, overallStatus: null, version: 3,
    areas: {
      a: { ...autoArea(), level: 2, levelSource: "ai", observation: "AI a.", observationSources: ["Mötesrapport 15 jan"], aiLevelSuggestion: 2, aiLevelEvidence: ev },
      b: { ...autoArea(), level: 1, levelSource: "ai", observation: "Coachens b.", aiLevelSuggestion: 1, aiLevelEvidence: ev },
      c: { ...autoArea(), level: 2, levelSource: "coach", observation: "AI c.", observationSources: ["Anteckning 9 jan"] },
      d: { ...autoArea(), level: 1, levelSource: "ai", observation: "Godtagen.", aiLevelSuggestion: 1, aiLevelEvidence: ev },
    },
    prefill: { summary: "ai", areas: { a: { level: "ai", observation: "ai" }, b: { level: "ai" }, c: { observation: "ai" } } },
    ...p,
  });

  it("bara det som är märkt AI blir automatiskt: nivån 0 och den automatiska observationen utan källor – godtagna förslag och coachens text rörs inte", () => {
    const r = revertAiFill(ma());
    expect(r.levels).toEqual(["a", "b"]);
    expect(r.observations).toEqual(["a", "c"]);
    expect(r.ma.areas.a).toMatchObject({ level: 0, levelSource: "auto", observation: AUTO_OBSERVATION, observationSources: null });
    expect(r.ma.areas.b).toMatchObject({ level: 0, levelSource: "auto", observation: "Coachens b." });
    expect(r.ma.areas.c).toMatchObject({ level: 2, levelSource: "coach", observation: AUTO_OBSERVATION });
    expect(r.ma.areas.d).toMatchObject({ level: 1, levelSource: "ai", observation: "Godtagen." });
    expect(r.ma.prefill).toEqual({ summary: "ai" });
    expect(revertAiFill(r.ma)).toMatchObject({ levels: [], observations: [] });
  });

  it("en godkänd bedömning rörs aldrig", () => {
    const approved = ma({ status: "approved" });
    expect(revertAiFill(approved)).toEqual({ ma: approved, levels: [], observations: [] });
  });
});

describe("cleanStoredAiText: lagrad AI-text städas, coachens text aldrig (granskningen efter Karims beslut 2026-12-02, fynd 1, 6 och 7)", () => {
  // Städningen som sidan gör (STORED_TEXT_CLEANERS) – här enkla ersättare. Den hela: "(9 nov)" och "Enligt anteckningen " bort, och en
  // mening som bara är en hänvisning blir tom. Den lätta: bara "(9 nov)" – aldrig en mening.
  const full = (t: string) => t.replace(/\s*\(9 nov\)/g, "").replace(/^Enligt anteckningen (\p{Ll})/u, (_, c: string) => c.toUpperCase()).replace(/^Bara hänvisning\.$/, "");
  const light = (t: string) => t.replace(/\s*\(9 nov\)/g, "");
  const clean = { full, light };
  const draft = (text: string) => ({ text, sources: ["Anteckning 9 nov"], noEvidence: false });
  const ma = (p: Partial<MonthlyAssessment> = {}): MonthlyAssessment => ({
    id: "ma-1", caseId: "case-1", month: "2027-01", status: "draft", decidedBy: null, decidedAt: null, overallStatus: "green", version: 3,
    summary: "Enligt anteckningen kom deltagaren i tid.", aiSummaryDraft: "Enligt anteckningen kom deltagaren i tid.",
    areas: {
      marked: { ...autoArea(), observation: "Sökte jobb (9 nov).", observationSources: ["Anteckning 9 nov"], aiObservationDraft: draft("Sökte jobb (9 nov).") },
      taken: { ...autoArea(), level: 2, levelSource: "coach", observation: "Kom i tid (9 nov).", aiObservationDraft: draft("Kom i tid (9 nov).") },
      // Godtagen med Godta (nivå 2 "ai", ingen märkning): texten är nivåns belägg – den lätta städningen, aldrig tom.
      godta: { ...autoArea(), level: 2, levelSource: "ai", observation: "Bara hänvisning.", aiObservationDraft: draft("Bara hänvisning.") },
      coach: { ...autoArea(), level: 1, levelSource: "coach", observation: "Egen text (9 nov).", aiObservationDraft: draft("Annat utkast.") },
      empty: { ...autoArea(), level: 0, levelSource: "auto", observation: "Bara hänvisning.", observationSources: ["Anteckning 9 nov"], aiObservationDraft: draft("Bara hänvisning.") },
      auto: autoArea({ aiObservationDraft: draft("Utkast (9 nov)."), aiLevelSuggestion: null, aiLevelEvidence: null }),
    },
    prefill: { areas: { marked: { observation: "ai" }, empty: { observation: "ai", level: "ai" } }, plan: { plannedActivities: "ai" } },
    ...p,
  });
  const plan = { plannedActivities: "Söka jobb (9 nov)." };

  it("märkt, med källor eller exakt det lagrade utkastet städas; coachens egen text och den automatiska rörs inte; inget kvar blir den automatiska texten", () => {
    const r = cleanStoredAiText(ma(), plan, clean);
    expect(r.changed).toBe(true);
    expect(r.ma.areas.marked.observation).toBe("Sökte jobb.");
    expect(r.ma.areas.taken).toMatchObject({ observation: "Kom i tid.", level: 2, levelSource: "coach" });
    expect(r.ma.areas.coach.observation).toBe("Egen text (9 nov).");
    expect(r.ma.areas.godta).toMatchObject({ observation: "Bara hänvisning.", level: 2, levelSource: "ai" });
    expect(r.ma.areas.empty).toMatchObject({ observation: AUTO_OBSERVATION, observationSources: null });
    expect(r.ma.areas.auto.observation).toBe(AUTO_OBSERVATION);
    expect(r.ma.prefill.areas).toEqual({ marked: { observation: "ai" }, empty: { level: "ai" } });
    expect(r.ma.summary).toBe("Kom deltagaren i tid.");
    expect(r.plan?.plannedActivities).toBe("Söka jobb.");
    // Nivåerna, statusen och versionen rörs aldrig; samma städning en gång till ändrar ingenting.
    expect(Object.fromEntries(Object.entries(r.ma.areas).map(([k, a]) => [k, [a.level, a.levelSource]]))).toEqual(Object.fromEntries(Object.entries(ma().areas).map(([k, a]) => [k, [a.level, a.levelSource]])));
    expect([r.ma.status, r.ma.version, r.ma.overallStatus]).toEqual(["draft", 3, "green"]);
    const again = cleanStoredAiText(r.ma, r.plan, clean);
    expect(again.changed).toBe(false);
    expect(again.ma).toBe(r.ma);
  });

  it("fynd 1: i kommunens rapport och i en godkänd bedömning bara den lätta städningen – ingen text blir den automatiska, ingen mening försvinner", () => {
    for (const r of [cleanStoredAiText(ma(), plan, clean, { report: true }), cleanStoredAiText(ma({ status: "approved" }), plan, clean)]) {
      expect(r.ma.areas.marked.observation).toBe("Sökte jobb.");
      expect(r.ma.areas.taken.observation).toBe("Kom i tid.");
      // Den hela städningen hade tömt de här – i rapporten står det godkända kvar.
      expect(r.ma.areas.empty).toMatchObject({ observation: "Bara hänvisning.", observationSources: ["Anteckning 9 nov"] });
      expect(r.ma.areas.godta.observation).toBe("Bara hänvisning.");
      expect(r.ma.summary).toBe("Enligt anteckningen kom deltagaren i tid.");
      expect(r.plan?.plannedActivities).toBe("Söka jobb.");
      expect(r.ma.prefill.areas).toEqual({ marked: { observation: "ai" }, empty: { observation: "ai", level: "ai" } });
    }
  });

  it("en observation under en ifylld AI-nivå (1–3) får bara den lätta städningen – nivåns belägg töms aldrig", () => {
    const filled = ma({ areas: { x: { ...autoArea(), level: 2, levelSource: "ai", observation: "Bara hänvisning.", observationSources: ["Anteckning 9 nov"], aiObservationDraft: draft("Bara hänvisning.") } }, prefill: { areas: { x: { observation: "ai", level: "ai" } } } });
    expect(cleanStoredAiText(filled, null, clean).ma.areas.x.observation).toBe("Bara hänvisning.");
  });

  it("coachens egen sammanfattning och en plan som inte är märkt AI rörs inte; utan något att städa är raden samma objekt", () => {
    const own = ma({ summary: "Egen sammanfattning (9 nov).", prefill: {} });
    const r = cleanStoredAiText(own, plan, clean);
    expect(r.ma.summary).toBe("Egen sammanfattning (9 nov).");
    expect(r.plan).toBe(plan);
    const nothing = ma({ areas: { coach: { ...autoArea(), level: 1, levelSource: "coach", observation: "Egen." } }, summary: "Egen.", aiSummaryDraft: null, prefill: {} });
    expect(cleanStoredAiText(nothing, plan, clean)).toEqual({ ma: nothing, plan, changed: false });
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
});

describe("granskningen efter Karims beslut 2026-12-02 (fynd 1 och 7) med den riktiga städningen", () => {
  const ev = { quote: "Har ringt tre arbetsgivare och fått en intervju.", source: "Mötesrapport 24 nov", date: "2026-11-24" };
  const draftOf = (text: string) => ({ text, sources: ["Mötesrapport 24 nov", "Anteckning 9 nov"], noEvidence: false });
  const row = (areas: Record<string, AreaAssessment>, p: Partial<MonthlyAssessment> = {}): MonthlyAssessment => ({
    id: "ma-1", caseId: "case-1", month: "2026-11", status: "draft", decidedBy: null, decidedAt: null, overallStatus: "green", version: 2, summary: "", aiSummaryDraft: null,
    areas, prefill: {}, ...p,
  });
  const src = { checkIns: [{ heldAt: "2026-11-24T10:00" }], notes: [{ date: "2026-11-09" }] };

  it("fynd 7: en ny körning ändrar aldrig meningar i texten under en nivå som coachen godtagit (Godta) – bara parenteser och \"enligt\"", () => {
    const text = "Deltagaren har sökt tre jobb (9 nov). Hen var på intervju den 24 november.";
    const godta: AreaAssessment = { ...autoArea(), level: 2, levelSource: "ai", observation: text, aiObservationDraft: draftOf(text), aiLevelSuggestion: 2, aiLevelEvidence: ev };
    const out = applyAiDraft(row({ a: godta }), null, { areas: { a: { observation: { text: "Framgår inte.", sources: [], noEvidence: true }, suggestion: null } }, summary: null, plan: null }, {
      clean: (t) => stripSourceRefs(t, src), light: stripSourceRefsLight, served: servedDraftCompare,
    });
    // Intervjun – coachens belägg för nivån – står kvar; bara parentesen är borta. Nivån och förslaget bakom den står kvar.
    expect(out.ma.areas.a).toMatchObject({ observation: "Deltagaren har sökt tre jobb. Hen var på intervju den 24 november.", level: 2, levelSource: "ai", aiLevelSuggestion: 2, aiLevelEvidence: ev });
    expect(out.ma.prefill.areas).toBeUndefined();
    // Den hela städningen hade tagit bort datumet ur meningen – den används aldrig under coachens nivå.
    expect(stripSourceRefs(text, src)).toBe("Deltagaren har sökt tre jobb. Hen var på intervju.");
  });

  it("fynd 1: en godkänd bedömning med AI-text under en godtagen nivå når kommunen som den godkändes – aldrig den automatiska texten under nivå 2", () => {
    const text = "Det framgår av mötesrapporten att deltagaren har ringt tre arbetsgivare och fått en intervju.";
    const approved = row(
      { a: { ...autoArea(), level: 2, levelSource: "ai", observation: text, aiObservationDraft: draftOf(text), aiLevelSuggestion: 2, aiLevelEvidence: ev } },
      { status: "approved", decidedAt: "2026-12-01T10:00", decidedBy: "u-amira" },
    );
    for (const r of [cleanStoredAiText(approved, null, STORED_TEXT_CLEANERS, { report: true }), cleanStoredAiText(approved, null, STORED_TEXT_CLEANERS)]) {
      expect(r.changed).toBe(false);
      expect(r.ma.areas.a.observation).toBe(text);
    }
    // Parenteser och "enligt <källa>" tas bort också i en godkänd bedömning – ingen mening försvinner eller skrivs om.
    const withRefs = "Deltagaren har sökt tre jobb (9 nov). Enligt anteckningen behöver hen stöd med CV:t. Vid mötet den 24 november berättade hen om en intervju.";
    const old = row({ a: { ...autoArea(), level: 2, levelSource: "ai", observation: withRefs, aiObservationDraft: draftOf(withRefs) } }, { status: "approved" });
    expect(cleanStoredAiText(old, null, STORED_TEXT_CLEANERS, { report: true }).ma.areas.a.observation).toBe(
      "Deltagaren har sökt tre jobb. Hen behöver stöd med CV:t. Vid mötet den 24 november berättade hen om en intervju.",
    );
    // Sidan för en bedömning som inte är godkänd (nivå 0): den hela städningen med dagarna i utkastets källor – det coachen ser innan
    // hen godkänner.
    const open = row({ a: { ...autoArea(), observation: withRefs, aiObservationDraft: draftOf(withRefs) } });
    expect(cleanStoredAiText(open, null, STORED_TEXT_CLEANERS).ma.areas.a.observation).toBe("Deltagaren har sökt tre jobb. Hen behöver stöd med CV:t. Hen berättade om en intervju.");
  });
});
