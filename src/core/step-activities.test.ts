// Aktiviteter före progressionsersättning (Karims beslut 2026-12-02): "All progression ska speglas i aktiviteter, aktiviteter måste
// vara ikryssat innan det ens är möjligt att begära progressionsersättning." Konfigurationen (zod), regeln med datumgränsen, att
// förslagen inte skapas, felraderna innan anspråket skickas och att ett förslag alltid går att skicka utan aktivitetsfel. Ren logik –
// påhittade ärenden, alla värden ur Botkyrkas konfiguration.
import { describe, expect, it } from "vitest";
import type { BonusClaim, CaseProgressGoal, MonthlyAssessment } from "@/data/schema";
import { ACTIVITY_TYPES } from "@/data/seed/constants";
import { bonusSuggestions, caseStepItems, claimEventActivity, stepItemsUntil, stepKind, submitProblems, type BonusRuleDb } from "./bonus";
import { BOTKYRKA_CONFIG, bonusBillingModel, ContractConfigSchema } from "./config";
import { caseGoalId, defaultGoalId, defaultProgressGoals, stepItemStatuses } from "./progress-goals";
import {
  eventActivityGate, eventActivityLine, firstTickedAfter, firstTickedOn, gateStepItems, missingActivityLines, missingActivityText, step2ActivityLine, type ActivityCheckIn,
} from "./step-activities";
import { mkActivity, mkAttendance, mkCase, mkEvent, testDb } from "./test-data";

const M = bonusBillingModel(BOTKYRKA_CONFIG)!;
const GOALS = defaultProgressGoals("c-bot", "2026-11-11T18:00");
const achieved = (caseId: string, n: number, on: string): CaseProgressGoal => ({
  id: caseGoalId(caseId, defaultGoalId("c-bot", n)), caseId, contractId: "c-bot", goalId: defaultGoalId("c-bot", n), status: "achieved", source: "manual", achievedOn: on,
  evidenceKind: null, evidenceId: null, setBy: "u-amira", setAt: `${on}T15:00`,
});
/** De fyra punkterna i steg 1: individuell plan (3), ansökningshandlingar två gånger (13, 20), branschintroduktion (4), arbetsgivarnära (17). */
const step1Goals = (caseId: string, on = "2026-12-01") => [3, 13, 20, 4, 17].map((n) => achieved(caseId, n, on));
const ci = (caseId: string, day: string, activitiesDone: string[], status: "approved" | "draft" = "approved"): ActivityCheckIn => ({ caseId, status, heldAt: `${day}T10:00`, activitiesDone });
// Branschintroduktion → Branschkännedom (Karims beslut 2026-12-02: aktiviteterna speglar progressionen).
const STEP1_ACTIVITIES = ["Kartläggning och individuell planering", "CV och ansökningar", "Branschkännedom", "Matchning mot arbetsgivare"];
/** Aktiviteterna för punkterna i steg 2, i punkternas ordning. */
const STEP2_ALL = [
  "Praktik/APL", "Vägledning om studier och validering", "Yrkesspecifika moment", "Intervjuträning", "Matchning mot arbetsgivare", "Teknisk kompetensutveckling", "Yrkesförberedande träning",
];
const mkAssessment = (caseId: string, month: string): MonthlyAssessment => ({
  id: `ma-${caseId}-${month}`, caseId, month, areas: {}, status: "approved", decidedBy: "u-amira", decidedAt: `${month}-28T10:00`, summary: "", aiSummaryDraft: null, overallStatus: null,
  version: 1, prefill: {},
});
const mkClaim = (p: Partial<BonusClaim> & { id: string; caseId: string; step: number }): BonusClaim => ({
  contractId: "c-bot", kind: stepKind(p.step), status: "suggested", source: "auto", basis: "", evidencePaths: [], outcomeEventId: null, followsClaimId: null, reachedOn: null,
  verificationKind: "praktikintyg", verificationOn: "2027-01-10", checklist: {}, snapshot: null, createdBy: "system", createdAt: "2027-01-02T06:00", submittedAt: null, submittedBy: null,
  withdrawnBy: null, withdrawnAt: null, customerDecision: null, decidedBy: null, decidedAt: null, decisionNote: null, amountOre: null, invoiceDraftId: null, ...p,
});

describe("konfigurationen (bonus.stepItemActivities, zod)", () => {
  const withMap = (stepItemActivities: unknown) => ContractConfigSchema.safeParse({ ...structuredClone(BOTKYRKA_CONFIG), bonus: { ...structuredClone(BOTKYRKA_CONFIG.bonus), stepItemActivities } });
  it("Botkyrka: Karims godkända koppling – varje punkt i steg 1–2, bara typer ur mötesrapportens lista", () => {
    expect(ContractConfigSchema.safeParse(structuredClone(BOTKYRKA_CONFIG)).success).toBe(true);
    expect(M.stepItemActivities).toEqual({
      individuell_plan: ["Kartläggning och individuell planering"],
      ansokningshandlingar: ["CV och ansökningar"],
      branschintroduktion: ["Branschkännedom"],
      arbetsgivarnara: ["Studiebesök och arbetsplatsbesök", "Matchning mot arbetsgivare"],
      praktik: ["Praktik/APL"],
      validering: ["Vägledning om studier och validering"],
      utbildning: ["Vägledning om studier och validering"],
      jobbspar: ["Vägledning om studier och validering"],
      branschintyg: ["Yrkesspecifika moment"],
      arbetsintervju: ["Intervjuträning", "Matchning mot arbetsgivare"],
      teknisk_kompetens: ["Teknisk kompetensutveckling", "Yrkesförberedande träning"],
    });
    for (const types of Object.values(M.stepItemActivities ?? {})) for (const t of types ?? []) expect((ACTIVITY_TYPES as readonly string[]).includes(t), t).toBe(true);
  });
  it("aktivitetstyperna speglar progressionen (Karims beslut 2026-12-02): Branschkännedom och Teknisk kompetensutveckling finns – sist i listan", () => {
    expect(ACTIVITY_TYPES.slice(-2)).toEqual(["Branschkännedom", "Teknisk kompetensutveckling"]);
    // Testdatat och AI-simuleringen väljer typer med index – de första nio står kvar på sina platser.
    expect(ACTIVITY_TYPES.slice(0, 9)).toEqual([
      "Kartläggning och individuell planering", "Yrkesförberedande träning", "Yrkesspecifika moment", "Studiebesök och arbetsplatsbesök", "Praktik/APL", "CV och ansökningar",
      "Intervjuträning", "Matchning mot arbetsgivare", "Vägledning om studier och validering",
    ]);
    // Varje punkt i steg 1–2 har en aktivitet, och varje händelse som ger steg 2 har en (samordnarens standard för SPEC §13 fråga 43).
    expect(Object.keys(M.eventActivities ?? {}).sort()).toEqual([...M.step2EventKinds].sort());
  });
  it("nekar en typ som inte finns, en okänd punkt, en tom lista och samma typ två gånger – utan avsnittet gäller regeln inte", () => {
    expect(withMap({ praktik: ["Praktik/APL"] }).success).toBe(true);
    expect(withMap(undefined).success).toBe(true);
    expect(withMap({ praktik: ["Praktik"] }).success).toBe(false);
    expect(withMap({ okand_punkt: ["Praktik/APL"] }).success).toBe(false);
    expect(withMap({ praktik: [] }).success).toBe(false);
    expect(withMap({ praktik: ["Praktik/APL", "Praktik/APL"] }).success).toBe(false);
  });
});

describe("regeln: en punkt räknas bara med en ikryssad aktivitet i en godkänd mötesrapport", () => {
  it("bara godkända mötesrapporter i ärendet, med mötesdagen senast gränsen – dagen själv räknas, dagen efter inte", () => {
    const types = ["CV och ansökningar"];
    const list = [ci("c1", "2027-01-12", types, "draft"), ci("c2", "2027-01-05", types), ci("c1", "2027-01-15", ["Intervjuträning"]), ci("c1", "2027-01-14", types)];
    expect(firstTickedOn(list, "c1", types, "2027-01-14")).toBe("2027-01-14");
    expect(firstTickedOn(list, "c1", types, "2027-01-13")).toBeNull();
    expect(firstTickedOn(list, "c1", ["Intervjuträning", "CV och ansökningar"], "2027-02-01")).toBe("2027-01-14");
    // Efter gränsen (felet säger när): bara godkända, dagen själv räknas inte.
    expect(firstTickedAfter(list, "c1", types, "2027-01-13", "2027-02-01")).toBe("2027-01-14");
    expect(firstTickedAfter(list, "c1", types, "2027-01-14", "2027-02-01")).toBeNull();
    expect(firstTickedAfter(list, "c1", types, "2027-01-10", "2027-02-01")).toBe("2027-01-14");
    // Senast i dag – en mötesdag efter i dag räknas inte.
    expect(firstTickedAfter(list, "c1", types, "2027-01-10", "2027-01-13")).toBeNull();
  });
  it("ikryssad först efter gränsen: ett eget fel med mötesdagen – aldrig att den inte är ikryssad", () => {
    expect(missingActivityText(["CV och ansökningar"], "2027-02-01")).toBe(
      "Aktiviteten CV och ansökningar är ikryssad först i mötesrapporten från 1 februari 2027, efter datumet när steget nåddes.",
    );
    const items = stepItemStatuses(1, GOALS, step1Goals("c1", "2026-12-01"), M);
    const gated = gateStepItems(items, M, [ci("c1", "2027-02-01", STEP1_ACTIVITIES), ci("c1", "2027-02-08", STEP1_ACTIVITIES)], "c1", "2027-01-30", "2027-02-10");
    expect(gated.map((x) => x.activity)).toEqual(gated.map((x) => ({ required: M.stepItemActivities![x.item], tickedOn: null, laterOn: "2027-02-01" })));
    expect(missingActivityLines(gated)[0]).toBe("Aktiviteten Kartläggning och individuell planering är ikryssad först i mötesrapporten från 1 februari 2027, efter datumet när steget nåddes.");
    // På gränsen: uppfylld.
    expect(gateStepItems(items, M, [ci("c1", "2027-01-30", STEP1_ACTIVITIES)], "c1", "2027-01-30").every((x) => x.fulfilled && x.activity?.laterOn === null)).toBe(true);
  });
  it("punkten blir uppfylld den senare dagen av delmålen och aktiviteten; utan aktivitet saknas den, med felet", () => {
    const items = stepItemStatuses(1, GOALS, step1Goals("c1", "2026-12-01"), M);
    const gated = gateStepItems(items, M, [ci("c1", "2026-12-10", ["Kartläggning och individuell planering", "CV och ansökningar"])], "c1", "2027-01-01");
    expect(gated.map((x) => [x.item, x.goalsMet, x.fulfilled, x.fulfilledOn])).toEqual([
      ["individuell_plan", true, true, "2026-12-10"], ["ansokningshandlingar", true, true, "2026-12-10"],
      ["branschintroduktion", true, false, null], ["arbetsgivarnara", true, false, null],
    ]);
    expect(missingActivityLines(gated)).toEqual([
      "Aktiviteten Branschkännedom är inte ikryssad i någon godkänd mötesrapport.",
      "Aktiviteten Studiebesök och arbetsplatsbesök eller Matchning mot arbetsgivare är inte ikryssad i någon godkänd mötesrapport.",
    ]);
    // En aktivitet före delmålet: delmålets dag.
    const early = gateStepItems(items, M, [ci("c1", "2026-11-20", STEP1_ACTIVITIES)], "c1", "2027-01-01");
    expect(early.map((x) => x.fulfilledOn)).toEqual(["2026-12-01", "2026-12-01", "2026-12-01", "2026-12-01"]);
    // Utan kopplingen i avtalet: som före beslutet.
    expect(gateStepItems(items, { stepItemActivities: undefined }, [], "c1", "2027-01-01").every((x) => x.fulfilled && x.activity === null)).toBe(true);
    // Samma aktivitet för flera punkter står en gång.
    const s2 = gateStepItems(stepItemStatuses(2, GOALS, [], M), M, [], "c1", "2027-01-01");
    expect(missingActivityLines(s2).filter((t) => t === missingActivityText(["Vägledning om studier och validering"]))).toHaveLength(1);
  });
});

describe("förslagen: inget förslag förrän aktiviteterna är ikryssade", () => {
  const c = mkCase({ id: "case-a", status: "active", startDate: "2026-11-02", endDate: null });
  const acts = [1, 2, 3, 4, 5].map((i) => mkActivity({ id: `a${i}`, caseId: c.id, startsAt: `2026-12-0${i}T09:00` }));
  const att = acts.map((a) => mkAttendance({ activityId: a.id, caseId: c.id, status: "present" }));
  const base = (checkIns: ActivityCheckIn[], rows: CaseProgressGoal[] = step1Goals(c.id)): BonusRuleDb => ({
    ...testDb(), cases: [c], activities: acts, attendance: att, monthly_assessments: [mkAssessment(c.id, "2026-11"), mkAssessment(c.id, "2026-12")],
    progress_goals: GOALS, case_progress_goals: rows, check_ins: checkIns, intake_assessments: [{ caseId: c.id, status: "approved" }],
  });
  const now = { now: "2027-01-10T09:00" };
  it("steg 1: delmålen, närvaron och bedömningarna räcker inte – först med de fyra aktiviteterna i godkända mötesrapporter", () => {
    expect(bonusSuggestions(base([]), M, now)).toEqual([]);
    expect(bonusSuggestions(base([ci(c.id, "2027-01-05", STEP1_ACTIVITIES, "draft")]), M, now)).toEqual([]);
    expect(bonusSuggestions(base([ci(c.id, "2027-01-05", STEP1_ACTIVITIES.slice(0, 3))]), M, now)).toEqual([]);
    expect(bonusSuggestions(base([ci(c.id, "2027-01-05", STEP1_ACTIVITIES)]), M, now).map((x) => [x.step, x.reachedOn])).toEqual([[1, "2027-01-10"]]);
    // En mötesrapport efter i dag räknas inte.
    expect(bonusSuggestions(base([ci(c.id, "2027-01-11", STEP1_ACTIVITIES)]), M, now)).toEqual([]);
  });
  it("steg 2: förslaget får dagen då aktiviteten kryssades i – inte delmålets dag – och kommer inte utan den", () => {
    const praktik = GOALS.find((g) => g.stepItems.includes("praktik"))!;
    const row = achieved(c.id, Number(praktik.id.slice(-2)), "2026-12-15");
    const s2 = (checkIns: ActivityCheckIn[]) => bonusSuggestions(base(checkIns, [row]), M, now).filter((x) => x.step === 2).map((x) => [x.outcomeEventId, x.reachedOn]);
    expect(s2([])).toEqual([]);
    expect(s2([ci(c.id, "2026-12-01", ["Praktik/APL"])])).toEqual([[null, "2026-12-15"]]);
    expect(s2([ci(c.id, "2026-12-20", ["Praktik/APL"])])).toEqual([[null, "2026-12-20"]]);
  });
  it("steg 3–5 skapas som förut; steg 2 från en händelse först med händelsens aktivitet (samordnarens standard för SPEC §13 fråga 43)", () => {
    const ev = mkEvent({ id: "e1", caseId: c.id, kind: "praktik_startad", occurredOn: "2026-12-15", verificationKind: "praktikavtal" });
    const work = mkEvent({ id: "e2", caseId: c.id, kind: "arbete_paborjat", occurredOn: "2027-01-05", verificationKind: "anställningsavtal" });
    expect(bonusSuggestions({ ...base([], []), outcome_events: [ev, work] }, M, now).map((x) => [x.step, x.outcomeEventId])).toEqual([[3, "e2"], [5, null]]);
    const s = bonusSuggestions({ ...base([ci(c.id, "2027-01-08", ["Praktik/APL"])], []), outcome_events: [ev, work] }, M, now);
    expect(s.map((x) => [x.step, x.outcomeEventId])).toEqual([[3, "e2"], [5, null], [2, "e1"]]);
    // Händelsens aktivitet räknas fram till i dag: händelsens datum flyttas inte.
    expect(eventActivityGate([ci(c.id, "2027-01-08", ["Praktik/APL"])], c.id, "praktik_startad", M, "2027-01-10")).toEqual({ required: ["Praktik/APL"], tickedOn: "2027-01-08", laterOn: null });
    expect(eventActivityGate([], c.id, "arbete_paborjat", M, "2027-01-10")).toBeNull();
    expect(eventActivityLine({ required: ["Praktik/APL"], tickedOn: null, laterOn: null })).toBe("Aktiviteten Praktik/APL är inte ikryssad i någon godkänd mötesrapport.");
  });
});

describe("innan anspråket skickas: felraderna och att ett förslag alltid kan skickas", () => {
  const c = mkCase({ id: "case-b", status: "active", startDate: "2026-11-02", endDate: null });
  const today = "2027-01-20";
  const db = (checkIns: ActivityCheckIn[], rows: CaseProgressGoal[]) => ({ progress_goals: GOALS, case_progress_goals: rows, check_ins: checkIns });
  // Händelserna i ärendet: e1 utan typ i avtalets koppling (prövas mot alla aktiviteter för steg 2), praktik med händelsens aktivitet.
  const EVENTS = [
    mkEvent({ id: "e1", caseId: c.id, kind: "arbetserbjudande", occurredOn: "2026-12-15" }),
    mkEvent({ id: "ep", caseId: c.id, kind: "praktik_startad", occurredOn: "2026-12-15" }),
  ];
  const problems = (k: BonusClaim, checkIns: ActivityCheckIn[], rows: CaseProgressGoal[]) =>
    submitProblems({
      claim: k, case: c, step3: null, attendance: { meets: true, percent: 90 }, approvedAssessments: 2, approvedIntake: true,
      eventActivity: claimEventActivity({ check_ins: checkIns, outcome_events: EVENTS }, k, M, today),
      stepItems: caseStepItems(db(checkIns, rows), c, k.step ?? 0, M, today, stepItemsUntil(k, today)), today,
    }, M);
  it("steg 1: en rad per aktivitet som saknas – texten är felet, inga delmålsrader när delmålen räcker", () => {
    const k = mkClaim({ id: "k1", caseId: c.id, step: 1, reachedOn: "2027-01-15", verificationKind: null, verificationOn: null });
    expect(problems(k, [ci(c.id, "2027-01-05", ["Kartläggning och individuell planering"])], step1Goals(c.id))).toEqual([
      "Aktiviteten CV och ansökningar är inte ikryssad i någon godkänd mötesrapport.",
      "Aktiviteten Branschkännedom är inte ikryssad i någon godkänd mötesrapport.",
      "Aktiviteten Studiebesök och arbetsplatsbesök eller Matchning mot arbetsgivare är inte ikryssad i någon godkänd mötesrapport.",
    ]);
    expect(problems(k, [ci(c.id, "2027-01-05", STEP1_ACTIVITIES)], step1Goals(c.id))).toEqual([]);
  });
  it("datumgränsen: en mötesrapport efter anspråkets datum räknas inte – ett äldre förslag kan få ett senare datum i granskningen", () => {
    const late = [ci(c.id, "2027-01-16", STEP1_ACTIVITIES)];
    const k = mkClaim({ id: "k1", caseId: c.id, step: 1, reachedOn: "2027-01-15", verificationKind: null, verificationOn: null });
    expect(problems(k, late, step1Goals(c.id))).toEqual([
      "Aktiviteten Kartläggning och individuell planering är ikryssad först i mötesrapporten från 16 januari 2027, efter datumet när steget nåddes.",
      "Aktiviteten CV och ansökningar är ikryssad först i mötesrapporten från 16 januari 2027, efter datumet när steget nåddes.",
      "Aktiviteten Branschkännedom är ikryssad först i mötesrapporten från 16 januari 2027, efter datumet när steget nåddes.",
      "Aktiviteten Studiebesök och arbetsplatsbesök eller Matchning mot arbetsgivare är ikryssad först i mötesrapporten från 16 januari 2027, efter datumet när steget nåddes.",
    ]);
    expect(problems({ ...k, reachedOn: "2027-01-16" }, late, step1Goals(c.id))).toEqual([]);
    // Utan datum: i dag.
    expect(problems({ ...k, reachedOn: null }, late, step1Goals(c.id))).toEqual([]);
  });
  it("steg 2 – från punkterna, en händelse eller Skapa underlag: minst en av aktiviteterna för steg 2, bara aktiviteten (inga delmål)", () => {
    const praktik = GOALS.find((g) => g.stepItems.includes("praktik"))!;
    const row = achieved(c.id, Number(praktik.id.slice(-2)), "2026-12-15");
    const k = mkClaim({ id: "k2", caseId: c.id, step: 2, reachedOn: "2026-12-15" });
    const NONE = missingActivityText(STEP2_ALL);
    // En rad – med eller utan delmål.
    expect(problems(k, [], [row])).toEqual([NONE]);
    expect(problems(k, [], [])).toEqual([NONE]);
    expect(problems(k, [ci(c.id, "2026-12-10", ["Praktik/APL"])], [row])).toEqual([]);
    // Bara aktiviteten: ett anspråk utan uppfylld punkt (Skapa underlag, t.ex. efter ett avslag) kan skickas med en av aktiviteterna –
    // som före beslutet prövas inga delmål när steg 2 skickas.
    expect(problems(k, [ci(c.id, "2026-12-10", ["Intervjuträning"])], [])).toEqual([]);
    expect(problems(k, [ci(c.id, "2026-12-10", ["CV och ansökningar"])], [])).toEqual([NONE]);
    expect(problems(k, [ci(c.id, "2026-12-10", ["Intervjuträning"], "draft")], [])).toEqual([NONE]);
    // Gränsen är datumet när steget nåddes – dagen själv räknas, dagen efter ger felet med mötesdagen.
    expect(problems(k, [ci(c.id, "2026-12-15", ["Intervjuträning"])], [])).toEqual([]);
    expect(problems(k, [ci(c.id, "2026-12-16", ["Intervjuträning"])], [])).toEqual([missingActivityText(STEP2_ALL, "2026-12-16")]);
    // Ett anspråk på en händelse prövas också – till i dag (händelsens datum flyttas inte). En händelse som avtalet inte kopplar till
    // aktiviteter prövas mot alla aktiviteter för steg 2.
    const ev = { ...k, outcomeEventId: "e1" };
    expect(problems(ev, [], [])).toEqual([NONE]);
    expect(problems(ev, [ci(c.id, "2026-12-16", ["Praktik/APL"])], [])).toEqual([]);
    expect(problems(ev, [ci(c.id, "2027-01-21", ["Praktik/APL"])], [])).toEqual([NONE]);
    // En praktik (samordnarens standard för SPEC §13 fråga 43): bara händelsens aktivitet Praktik/APL räknas – inte de andra för steg 2.
    const pr = { ...k, outcomeEventId: "ep" };
    expect(problems(pr, [ci(c.id, "2026-12-16", ["Intervjuträning"])], [])).toEqual([missingActivityText(["Praktik/APL"])]);
    expect(problems(pr, [ci(c.id, "2027-01-02", ["Praktik/APL"])], [])).toEqual([]);
    expect(stepItemsUntil(ev, today)).toBe(today);
    expect(stepItemsUntil(k, today)).toBe("2026-12-15");
    // Steg 3–5 är oförändrade.
    expect(problems(mkClaim({ id: "k3", caseId: c.id, step: 3, reachedOn: "2027-01-05" }), [], [])).toEqual([]);
    // Utan kopplingen i avtalet gäller regeln inte.
    expect(step2ActivityLine(gateStepItems(stepItemStatuses(2, GOALS, [], M), { stepItemActivities: undefined }, [], c.id, today))).toBeNull();
  });
  it("det som förslagen skapar går att skicka utan aktivitetsfel (samma regel och samma datum)", () => {
    const acts = [1, 2, 3, 4, 5].map((i) => mkActivity({ id: `b${i}`, caseId: c.id, startsAt: `2026-12-0${i}T09:00` }));
    const att = acts.map((a) => mkAttendance({ activityId: a.id, caseId: c.id, status: "present" }));
    const praktik = GOALS.find((g) => g.stepItems.includes("praktik"))!;
    const rows = [...step1Goals(c.id), achieved(c.id, Number(praktik.id.slice(-2)), "2026-12-15")];
    const checkIns = [ci(c.id, "2026-12-20", ["Praktik/APL"]), ci(c.id, "2027-01-18", STEP1_ACTIVITIES)];
    const all: BonusRuleDb = {
      ...testDb(), cases: [c], activities: acts, attendance: att, monthly_assessments: [mkAssessment(c.id, "2026-11"), mkAssessment(c.id, "2026-12")], progress_goals: GOALS,
      case_progress_goals: rows, check_ins: checkIns, intake_assessments: [{ caseId: c.id, status: "approved" }],
    };
    const s = bonusSuggestions(all, M, { now: `${today}T09:00` });
    expect(s.map((x) => [x.step, x.reachedOn])).toEqual([[2, "2026-12-20"], [1, today]]);
    for (const x of s) {
      const k = mkClaim({ id: `k-${x.step}`, caseId: c.id, step: x.step, reachedOn: x.reachedOn, verificationKind: x.step === 1 ? null : "praktikintyg", verificationOn: x.step === 1 ? null : "2026-12-20" });
      expect([x.step, problems(k, checkIns, rows)]).toEqual([x.step, []]);
    }
  });
});
