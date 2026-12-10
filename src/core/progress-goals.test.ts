// Delmål för progressionerna (Karims beslut 2026-11-11): Tränar automatiskt vid närvaro (idempotent, aldrig över Uppnått), punkterna
// i steg 1–2 med trösklar ur avtalet, taggarnas kontroll och startlistan. Ren logik – påhittade ärenden och Botkyrkas konfiguration.
import { describe, expect, it } from "vitest";
import type { CaseProgressGoal, GroupActivity } from "@/data/schema";
import { STEP1_ITEMS, STEP2_ITEMS, STEP_ITEMS } from "@/data/schema";
import { BOTKYRKA_CONFIG, bonusModel, ContractConfigSchema, customerSafeConfig, goalsAchievedAtStart, OperationalConfigSchema, requireOperational } from "./config";
import {
  achievedOnProblem, caseGoalId, DEFAULT_PROGRESS_GOALS, defaultGoalId, defaultProgressGoals, goalLabelProblem, goalStateText, goalTagsProblem, isStepItem, sameGoalLabel, sortGoals,
  SPLIT_PROGRESS_GOALS_2026_12_09, splitProgressGoals, startGoalPlan, step1ItemsMet, step2ReachedOn, STEP_ITEM_LABEL, stepItemMin, stepItemsOf, stepItemStatuses, stepOfItem,
  trainingRowsToAdd,
} from "./progress-goals";
import { mkActivity, mkAttendance } from "./test-data";

const M = bonusModel(BOTKYRKA_CONFIG)!;
const GOALS = defaultProgressGoals("c-bot", "2026-11-11T18:00");
const G = (n: number) => defaultGoalId("c-bot", n);
const row = (caseId: string, n: number, status: CaseProgressGoal["status"], on: string | null = null, source: CaseProgressGoal["source"] = "manual"): CaseProgressGoal => ({
  id: caseGoalId(caseId, G(n)), caseId, contractId: "c-bot", goalId: G(n), status, source, achievedOn: status === "achieved" ? on : null, evidenceKind: null, evidenceId: null,
  setBy: source === "auto" ? "system" : "u-amira", setAt: "2027-01-10T10:00",
});

describe("startlistan (Karims godkännande 2026-11-11)", () => {
  it("25 delmål i nio områden – Övrig relevant progression har inga än; alla områden finns i avtalet och alla punkter är kända", () => {
    expect(DEFAULT_PROGRESS_GOALS).toHaveLength(25);
    const areas = new Set(DEFAULT_PROGRESS_GOALS.map((g) => g.areaKey));
    expect(areas.size).toBe(9);
    expect(areas.has("ovrigt")).toBe(false);
    for (const g of DEFAULT_PROGRESS_GOALS) {
      expect(BOTKYRKA_CONFIG.progression!.areas).toContain(g.areaKey);
      for (const it of g.stepItems) expect(STEP_ITEMS).toContain(it);
    }
    // Id:t säger aldrig något om delmålet – bara avtalet och numret.
    expect(GOALS.map((g) => g.id)).toEqual(DEFAULT_PROGRESS_GOALS.map((g) => `pg-c-bot-${String(g.n).padStart(2, "0")}`));
    expect(GOALS.filter((g) => g.areaKey === "digital_sjalvstandighet").map((g) => [g.label, g.sortOrder])).toEqual([
      ["Kan starta och logga in på en dator", 10], ["Loggar in på sin e-post via dator", 20], ["Söker jobb via datorn (Platsbanken eller annan sajt)", 30],
      ["Skickar en ansökan med bifogat CV", 40],
    ]);
  });
  it("punkterna enligt listan: individuell plan två delmål, ansökningshandlingar fyra, steg 2 alla sex punkter", () => {
    const by = (item: string) => DEFAULT_PROGRESS_GOALS.filter((g) => (g.stepItems as string[]).includes(item)).map((g) => g.n);
    expect(by("individuell_plan")).toEqual([3, 10]);
    expect(by("ansokningshandlingar")).toEqual([13, 14, 20, 21]);
    expect(by("branschintroduktion")).toEqual([4]);
    expect(by("arbetsgivarnara")).toEqual([17]);
    expect(["praktik", "validering", "branschintyg", "arbetsintervju", "jobbspar", "utbildning"].map(by)).toEqual([[22], [6], [6], [19], [23], [23]]);
  });
});

describe("uppdelningen (Karims beslut 2026-12-09)", () => {
  const TECH = { ...GOALS[0], id: "pg-c-bot-27", areaKey: "digital_sjalvstandighet", label: "Genomfört teknisk kompetensutveckling", sortOrder: 50, stepItems: ["teknisk_kompetens" as const] };
  const BEFORE = [...GOALS, TECH];
  const SPLIT = splitProgressGoals("c-bot", BEFORE, "2026-12-09T18:00");
  const ALL = [...BEFORE, ...SPLIT];
  /** Produktionens delmål utanför testdatat (kontrollerat i produktionen 2026-12-09): 26 och 28, inlagda för hand. */
  const PROD_ONLY = [
    { ...GOALS[0], id: "pg-c-bot-26", areaKey: "sjalvstandighet", label: "Genomförd individuell plan", sortOrder: 30, stepItems: ["individuell_plan" as const] },
    { ...GOALS[0], id: "pg-c-bot-28", areaKey: "beredskap", label: "Sökt en utbildning", sortOrder: 50, stepItems: [] },
  ];
  it("44 nya delmål, nummer 29–72 i följd (28 är upptaget i produktionen), i de nio områdena med delmål – namnen godkända av appens regler och unika i området", () => {
    expect(SPLIT_PROGRESS_GOALS_2026_12_09.map((g) => g.n)).toEqual(Array.from({ length: 44 }, (_, i) => 29 + i));
    // Produktionens pg-c-bot-28 ("Sökt en utbildning") finns inte i testdatat – inget nytt delmål får det numret.
    expect(SPLIT.map((g) => g.id)).not.toContain("pg-c-bot-28");
    expect(SPLIT.map((g) => g.id)).toEqual(SPLIT_PROGRESS_GOALS_2026_12_09.map((g) => `pg-c-bot-${g.n}`));
    expect(new Set(SPLIT_PROGRESS_GOALS_2026_12_09.map((g) => g.areaKey))).toEqual(new Set(DEFAULT_PROGRESS_GOALS.map((g) => g.areaKey)));
    for (const g of SPLIT_PROGRESS_GOALS_2026_12_09) {
      expect(BOTKYRKA_CONFIG.progression!.areas, g.label).toContain(g.areaKey);
      expect(goalLabelProblem(g.label), g.label).toBeNull();
      expect(g.label, g.label).toBe(g.label.trim().replace(/\s+/g, " "));
      // Inga hjälptexter i parentes (CLAUDE.md, designregeln).
      expect(g.label, g.label).not.toMatch(/[()]/);
      for (const it of g.stepItems) expect(STEP_ITEMS).toContain(it);
    }
    // Inget namn finns två gånger i ett område – varken bland de nya eller mot startlistan, delmålet för teknisk kompetens och
    // produktionens 26 och 28.
    const all = [...ALL, ...PROD_ONLY];
    for (const a of all) for (const b of all) if (a.id < b.id && a.areaKey === b.areaKey) expect(sameGoalLabel(a.label, b.label), `${a.id} ${b.id}`).toBe(false);
  });
  it("AI-användningen är delkompetenser i Digital självständighet: namnen börjar med \"AI:\" och står efter varandra", () => {
    const ai = SPLIT_PROGRESS_GOALS_2026_12_09.filter((g) => g.label.startsWith("AI: "));
    expect(ai.map((g) => g.n)).toEqual([35, 36, 37, 38, 39, 40, 41, 42]);
    expect(new Set(ai.map((g) => g.areaKey))).toEqual(new Set(["digital_sjalvstandighet"]));
    const digital = sortGoals(ALL.filter((g) => g.areaKey === "digital_sjalvstandighet"), BOTKYRKA_CONFIG.progression!.areas).map((g) => g.label);
    const first = digital.findIndex((l) => l.startsWith("AI: "));
    expect(digital.slice(first, first + 8).every((l) => l.startsWith("AI: "))).toBe(true);
    expect(digital.filter((l) => l.startsWith("AI: "))).toHaveLength(8);
  });
  it("räknas mot punkterna (Karims beslut 2026-12-09, \"Ja, namn och punkter\" och \"Nej, bara 36–41\"): 36–41 teknisk kompetens, 50 branschintroduktion, 63 arbetsgivarnära – övriga ingen punkt; tröskeln ändras inte", () => {
    const by = (item: string) => SPLIT_PROGRESS_GOALS_2026_12_09.filter((g) => (g.stepItems as string[]).includes(item)).map((g) => g.n);
    expect(by("teknisk_kompetens")).toEqual([36, 37, 38, 39, 40, 41]);
    expect(by("branschintroduktion")).toEqual([50]);
    expect(by("arbetsgivarnara")).toEqual([63]);
    expect(SPLIT_PROGRESS_GOALS_2026_12_09.filter((g) => g.stepItems.length > 0).map((g) => g.n)).toEqual([36, 37, 38, 39, 40, 41, 50, 63]);
    expect(SPLIT_PROGRESS_GOALS_2026_12_09.every((g) => g.stepItems.length <= 1)).toBe(true);
    // "Räknas, ett kryss räcker": Botkyrkas tröskel är oförändrad – bara ansökningshandlingarna kräver två.
    expect(BOTKYRKA_CONFIG.bonus?.stepItemMin).toEqual({ ansokningshandlingar: 2 });
    for (const item of ["teknisk_kompetens", "branschintroduktion", "arbetsgivarnara"] as const) expect(stepItemMin(M, item), item).toBe(1);
  });
  it("ett kryss räcker: ett uppnått AI-delmål (36–41) ger steg 2 – också utan delmålet för teknisk kompetens; 35 och 42 ger ingenting", () => {
    const achieved = (n: number, on = "2027-01-14") => ({ ...row("c1", 0, "achieved", on), id: caseGoalId("c1", G(n)), goalId: G(n) });
    for (const n of [36, 37, 38, 39, 40, 41]) {
      const s2 = stepItemStatuses(2, ALL, [achieved(n)], M);
      expect(s2.filter((x) => x.fulfilled).map((x) => [x.item, x.need, x.goals.map((g) => g.id)]), String(n)).toEqual([["teknisk_kompetens", 1, [G(n)]]]);
      expect(step2ReachedOn(s2), String(n)).toBe("2027-01-14");
      expect(stepItemStatuses(1, ALL, [achieved(n)], M).some((x) => x.fulfilled), String(n)).toBe(false);
    }
    // Två AI-delmål: punkten blev uppfylld den första dagen – samma steg, ingen ny punkt.
    const two = stepItemStatuses(2, ALL, [achieved(37, "2027-01-20"), achieved(36, "2027-01-12")], M);
    expect(two.find((x) => x.item === "teknisk_kompetens")).toMatchObject({ fulfilled: true, fulfilledOn: "2027-01-12", goals: [{ id: G(36) }, { id: G(37) }] });
    for (const n of [29, 35, 42, 64]) expect(step2ReachedOn(stepItemStatuses(2, ALL, [achieved(n)], M)), String(n)).toBeNull();
  });
  it("50 och 63 räcker för sina punkter i steg 1 – steg 1 kräver fortfarande alla fyra punkterna", () => {
    const achieved = (n: number) => ({ ...row("c1", 0, "achieved", "2027-01-14"), id: caseGoalId("c1", G(n)), goalId: G(n) });
    const s1 = stepItemStatuses(1, ALL, [achieved(50), achieved(63)], M);
    expect(s1.filter((x) => x.fulfilled).map((x) => x.item)).toEqual(["branschintroduktion", "arbetsgivarnara"]);
    expect(step1ItemsMet(s1)).toBe(false);
    const all = stepItemStatuses(1, ALL, [achieved(50), achieved(63), achieved(3), achieved(20), achieved(21)], M);
    expect(step1ItemsMet(all)).toBe(true);
    expect(step2ReachedOn(stepItemStatuses(2, ALL, [achieved(50), achieved(63)], M))).toBeNull();
  });
  it("sist i sitt område i listans ordning, efter avtalets högsta ordning (också ett inaktiverat delmål och andra avtal rörs inte)", () => {
    expect(SPLIT.filter((g) => g.areaKey === "digital_sjalvstandighet").map((g) => g.sortOrder)).toEqual([60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190]);
    expect(SPLIT.filter((g) => g.areaKey === "narvaro_rutiner").map((g) => g.sortOrder)).toEqual([40, 50, 60, 70]);
    const extra = [{ contractId: "c-bot", areaKey: "beredskap", sortOrder: 95 }, { contractId: "c-annat", areaKey: "arbetskapacitet", sortOrder: 500 }];
    const rows = splitProgressGoals("c-bot", [...BEFORE.map((g) => ({ ...g, active: g.id !== G(23) })), ...extra], "2026-12-09T18:00");
    expect(rows.filter((g) => g.areaKey === "beredskap").map((g) => g.sortOrder)).toEqual([105, 115, 125, 135]);
    expect(rows.filter((g) => g.areaKey === "arbetskapacitet").map((g) => g.sortOrder)).toEqual([30, 40, 50]);
    // Produktionens katalog (kontrollerat 2026-12-09): Beredskap 10–50 med pg-c-bot-28 sist, Självständighet med pg-c-bot-26 (30).
    const prod = splitProgressGoals("c-bot", [...BEFORE, ...PROD_ONLY], "2026-12-09T18:00");
    expect(prod.filter((g) => g.areaKey === "beredskap").map((g) => [g.id, g.sortOrder])).toEqual([[G(65), 60], [G(66), 70], [G(67), 80], [G(68), 90]]);
    expect(prod.filter((g) => g.areaKey === "sjalvstandighet").map((g) => g.sortOrder)).toEqual([40, 50, 60]);
    expect(SPLIT.every((g) => g.active && g.createdBy === "system" && g.updatedBy === null && g.updatedAt === null)).toBe(true);
    const sorted = sortGoals(ALL, BOTKYRKA_CONFIG.progression!.areas);
    for (const area of new Set(SPLIT.map((g) => g.areaKey))) {
      const inArea = sorted.filter((g) => g.areaKey === area).map((g) => g.id);
      const mine = SPLIT.filter((g) => g.areaKey === area).map((g) => g.id);
      expect(inArea.slice(-mine.length), area).toEqual(mine);
    }
  });
  it("Tränar sätts automatiskt också för de nya delmålen; startlistan och delmålen vid start är oförändrade", () => {
    const a = mkActivity({ id: "a9", caseId: "c1", startsAt: "2027-01-20T09:00" });
    const out = trainingRowsToAdd({
      activities: [a], ownTags: new Map([["a9", [G(36), G(63)]]]), groupActivities: [], attendance: [mkAttendance({ activityId: "a9", caseId: "c1", status: "present" })], goals: ALL, existing: [],
      contractOfCase: new Map([["c1", "c-bot"]]),
    });
    expect(out.map((r) => r.goalId)).toEqual([G(36), G(63)]);
    expect(DEFAULT_PROGRESS_GOALS).toHaveLength(25);
    expect(goalsAchievedAtStart(BOTKYRKA_CONFIG)).toEqual(["pg-c-bot-10", "pg-c-bot-20", "pg-c-bot-21"]);
  });
});

describe("Tränar automatiskt vid närvaro", () => {
  const own = mkActivity({ id: "a1", caseId: "c1", startsAt: "2027-01-20T09:00" });
  // Delmålen på det egna tillfället står i activity_progress_goals (tillfällets id → delmålen).
  const ownTags = new Map([["a1", [G(5)]]]);
  const grp = mkActivity({ id: "a2", caseId: "c1", startsAt: "2027-01-21T13:00", groupActivityId: "ga1" });
  const ga = { id: "ga1", progressGoalIds: [G(20), G(13)], cancelledAt: null } as Pick<GroupActivity, "id" | "progressGoalIds" | "cancelledAt">;
  const contractOfCase = new Map([["c1", "c-bot"]]);
  const run = (status: "present" | "late" | "absent_invalid", existing: CaseProgressGoal[] = [], goals = GOALS, groups = [ga]) =>
    trainingRowsToAdd({
      activities: [own, grp], ownTags, groupActivities: groups, attendance: [mkAttendance({ activityId: "a1", caseId: "c1", status }), mkAttendance({ activityId: "a2", caseId: "c1", status })],
      goals, existing, contractOfCase,
    });
  it("närvarande och sen ger Tränar för tillfällets och gruppaktivitetens delmål – frånvaro aldrig", () => {
    expect(run("present").map((r) => [r.goalId, r.activityId])).toEqual([[G(5), "a1"], [G(20), "a2"], [G(13), "a2"]]);
    expect(run("late")).toHaveLength(3);
    expect(run("absent_invalid")).toEqual([]);
  });
  it("idempotent och aldrig över Uppnått: ett delmål som redan tränas eller är uppnått rörs inte", () => {
    const first = run("present");
    const again = run("present", first.map((r) => ({ ...row("c1", 0, "training"), goalId: r.goalId })));
    expect(again).toEqual([]);
    expect(run("present", [row("c1", 5, "achieved", "2027-01-15")]).map((r) => r.goalId)).toEqual([G(20), G(13)]);
  });
  it("en inställd gruppaktivitet ger inget Tränar – deltagarens egna tillfällen som förut", () => {
    expect(run("present", [], GOALS, [{ ...ga, cancelledAt: "2027-01-21T08:00" }]).map((r) => r.goalId)).toEqual([G(5)]);
  });
  it("bara aktiva delmål i ärendets avtal", () => {
    const goals = GOALS.map((g) => (g.id === G(5) ? { ...g, active: false } : g.id === G(20) ? { ...g, contractId: "c-annat" } : g));
    expect(run("present", [], goals).map((r) => r.goalId)).toEqual([G(13)]);
  });
  it("ett delmål på två tillfällen ger en rad – det tidigaste tillfället blir underlaget", () => {
    const later = mkActivity({ id: "a3", caseId: "c1", startsAt: "2027-01-27T09:00" });
    const rows = trainingRowsToAdd({
      activities: [later, own], ownTags: new Map([["a1", [G(5)]], ["a3", [G(5)]]]), groupActivities: [], attendance: [mkAttendance({ activityId: "a3", caseId: "c1", status: "present" }), mkAttendance({ activityId: "a1", caseId: "c1", status: "present" })],
      goals: GOALS, existing: [], contractOfCase,
    });
    expect(rows.map((r) => [r.goalId, r.activityId, r.day])).toEqual([[G(5), "a1", "2027-01-20"]]);
  });
});

describe("punkterna i steg 1–2 ur de uppnådda delmålen", () => {
  it("tröskeln ur avtalet: ansökningshandlingar kräver två i Botkyrka, övriga ett", () => {
    expect(stepItemMin(M, "ansokningshandlingar")).toBe(2);
    expect(stepItemMin(M, "individuell_plan")).toBe(1);
    expect(stepItemMin(null, "ansokningshandlingar")).toBe(1);
  });
  it("en punkt är uppfylld när minst N av dess delmål är uppnådda – dagen det N:te uppnåddes; tränar räknas inte", () => {
    const rows = [row("c1", 20, "achieved", "2027-01-12"), row("c1", 13, "training"), row("c1", 3, "achieved", "2027-01-05")];
    const s1 = stepItemStatuses(1, GOALS, rows, M);
    expect(s1.map((x) => [x.item, x.fulfilled, x.goals.length, x.need, x.fulfilledOn])).toEqual([
      ["individuell_plan", true, 1, 1, "2027-01-05"], ["ansokningshandlingar", false, 1, 2, null], ["branschintroduktion", false, 0, 1, null], ["arbetsgivarnara", false, 0, 1, null],
    ]);
    expect(step1ItemsMet(s1)).toBe(false);
    const more = [...rows, row("c1", 14, "achieved", "2027-01-20"), row("c1", 4, "achieved", "2027-01-08"), row("c1", 17, "achieved", "2027-01-09")];
    const s1b = stepItemStatuses(1, GOALS, more, M);
    expect(s1b.find((x) => x.item === "ansokningshandlingar")).toMatchObject({ fulfilled: true, fulfilledOn: "2027-01-20", goals: [{ id: G(20) }, { id: G(14) }] });
    expect(step1ItemsMet(s1b)).toBe(true);
  });
  it("steg 2: den tidigaste dagen då någon punkt blev uppfylld; ett delmål kan uppfylla två punkter", () => {
    const s2 = stepItemStatuses(2, GOALS, [row("c1", 6, "achieved", "2027-01-15"), row("c1", 19, "achieved", "2027-01-11")], M);
    expect(s2.filter((x) => x.fulfilled).map((x) => x.item)).toEqual(["validering", "branschintyg", "arbetsintervju"]);
    expect(step2ReachedOn(s2)).toBe("2027-01-11");
    expect(step2ReachedOn(stepItemStatuses(2, GOALS, [], M))).toBeNull();
  });
  it("teknisk kompetens är en punkt i steg 2 – inte i steg 1 (Karims beslut 2026-12-01): sist i steg 2, med sin text", () => {
    expect(STEP_ITEM_LABEL.teknisk_kompetens).toBe("Genomförd teknisk kompetensutveckling");
    expect(stepItemsOf(2)).toEqual(["praktik", "validering", "branschintyg", "arbetsintervju", "jobbspar", "utbildning", "teknisk_kompetens"]);
    expect(stepItemsOf(1)).toEqual(["individuell_plan", "ansokningshandlingar", "branschintroduktion", "arbetsgivarnara"]);
    expect(stepOfItem("teknisk_kompetens")).toBe(2);
    expect(isStepItem("teknisk_kompetens")).toBe(true);
    expect(isStepItem("teknisk")).toBe(false);
    // Varje punkt har en text, och ingen text finns två gånger.
    expect(Object.keys(STEP_ITEM_LABEL).sort()).toEqual([...STEP_ITEMS].sort());
    expect(new Set(Object.values(STEP_ITEM_LABEL)).size).toBe(STEP_ITEMS.length);
    expect(STEP_ITEMS).toEqual([...STEP1_ITEMS, ...STEP2_ITEMS]);
  });
  it("steg 2 med teknisk kompetens: ett uppnått delmål som räknas mot punkten uppfyller steg 2 – som de andra punkterna", () => {
    const tech = { ...GOALS[0], id: "pg-c-bot-27", areaKey: "digital_sjalvstandighet", label: "Genomfört teknisk kompetensutveckling", stepItems: ["teknisk_kompetens" as const] };
    const goals = [...GOALS, tech];
    const techRow = { ...row("c1", 0, "achieved", "2027-01-14"), id: caseGoalId("c1", tech.id), goalId: tech.id };
    const s2 = stepItemStatuses(2, goals, [techRow], M);
    expect(s2.map((x) => x.item)).toEqual([...STEP2_ITEMS]);
    expect(s2.filter((x) => x.fulfilled).map((x) => [x.item, x.label, x.step, x.goals.map((g) => g.label), x.fulfilledOn])).toEqual([
      ["teknisk_kompetens", "Genomförd teknisk kompetensutveckling", 2, ["Genomfört teknisk kompetensutveckling"], "2027-01-14"],
    ]);
    expect(step2ReachedOn(s2)).toBe("2027-01-14");
    // Den tidigaste punkten avgör, som förut: en arbetsintervju före ger arbetsintervjuns dag.
    expect(step2ReachedOn(stepItemStatuses(2, goals, [techRow, row("c1", 19, "achieved", "2027-01-11")], M))).toBe("2027-01-11");
    // Bara uppnått räknas – Tränar uppfyller ingenting.
    expect(step2ReachedOn(stepItemStatuses(2, goals, [{ ...techRow, status: "training", achievedOn: null }], M))).toBeNull();
    // Punkten hör inte till steg 1: steg 1 är oförändrat.
    expect(stepItemStatuses(1, goals, [techRow], M).some((x) => x.fulfilled)).toBe(false);
    // Tröskeln ur avtalet gäller också den nya punkten (bonus.stepItemMin tar emot nyckeln genom samma lista).
    expect(stepItemStatuses(2, goals, [techRow], { stepItemMin: { teknisk_kompetens: 2 } }).find((x) => x.item === "teknisk_kompetens")).toMatchObject({ fulfilled: false, need: 2 });
    const cfg = (stepItemMin: Record<string, number>) => ContractConfigSchema.safeParse({ ...BOTKYRKA_CONFIG, bonus: { ...BOTKYRKA_CONFIG.bonus, stepItemMin } }).success;
    expect(cfg({ ansokningshandlingar: 2, teknisk_kompetens: 2 })).toBe(true);
    expect(cfg({ teknisk: 2 })).toBe(false);
  });
  it("bara dagar inom perioden räknas (insatsen till och med i dag): punktens dag är alltid en dag i perioden", () => {
    const inPeriod = (d: string) => d >= "2027-01-10" && d <= "2027-02-01";
    // Praktik före perioden, arbetsintervju i perioden: steg 2 har arbetsintervjuns dag – praktiken räknas inte.
    const s2 = stepItemStatuses(2, GOALS, [row("c1", 22, "achieved", "2027-01-05"), row("c1", 19, "achieved", "2027-01-20")], M, inPeriod);
    expect(s2.filter((x) => x.fulfilled).map((x) => [x.item, x.fulfilledOn])).toEqual([["arbetsintervju", "2027-01-20"]]);
    expect(step2ReachedOn(s2)).toBe("2027-01-20");
    // Utan perioden räknas båda (och praktikens dag är den tidigaste).
    expect(step2ReachedOn(stepItemStatuses(2, GOALS, [row("c1", 22, "achieved", "2027-01-05"), row("c1", 19, "achieved", "2027-01-20")], M))).toBe("2027-01-05");
    // Ett delmål efter perioden (framtiden) räknas inte heller.
    expect(stepItemStatuses(1, GOALS, [row("c1", 4, "achieved", "2027-02-02")], M, inPeriod)[2].fulfilled).toBe(false);
  });
  it("ett uppnått delmål i ett annat avtal räknas inte; ett inaktiverat som uppnåddes räknas", () => {
    const goals = GOALS.map((g) => (g.id === G(3) ? { ...g, active: false } : g));
    expect(stepItemStatuses(1, goals, [row("c1", 3, "achieved", "2027-01-05")], M)[0].fulfilled).toBe(true);
    expect(stepItemStatuses(1, GOALS, [{ ...row("c1", 3, "achieved", "2027-01-05"), contractId: "c-annat" }], M)[0].fulfilled).toBe(false);
  });
});

describe("läget, namnen och taggarna", () => {
  it("dagen för Uppnått: i dag eller tidigare, inte före startdatumet (Markera uppnått och punkternas dialog)", () => {
    expect(achievedOnProblem("2027-02-01", "2026-12-11", "2027-02-01")).toBeNull();
    expect(achievedOnProblem("2026-12-11", "2026-12-11", "2027-02-01")).toBeNull();
    expect(achievedOnProblem("2026-12-10", "2026-12-11", "2027-02-01")).toBe("Datumet kan inte vara före startdatumet 11 dec 2026.");
    expect(achievedOnProblem("2027-02-02", "2026-12-11", "2027-02-01")).toBe("Datumet kan inte vara i framtiden.");
    expect(achievedOnProblem("", "2026-12-11", "2027-02-01")).toBe("Välj datum.");
  });
  it("läget som text: Inte påbörjat, Tränar (automatiskt), Tränar, Uppnått med datum", () => {
    expect(goalStateText(null)).toBe("Inte påbörjat");
    expect(goalStateText(row("c1", 1, "training", null, "auto"))).toBe("Tränar (automatiskt)");
    expect(goalStateText(row("c1", 1, "training"))).toBe("Tränar");
    expect(goalStateText(row("c1", 1, "achieved", "2027-01-12"))).toMatch(/^Uppnått 12 jan/);
    // Uppnått när insatsen startade (Karims beslut 2026-12-02): märkt automatiskt, som Tränar (automatiskt).
    expect(goalStateText(row("c1", 1, "achieved", "2027-02-01", "auto"))).toBe("Uppnått 1 feb 2027 (automatiskt)");
    expect(goalStateText(row("c1", 1, "achieved", "2027-02-01"))).toBe("Uppnått 1 feb 2027");
  });
  it("namnet: 1–120 tecken", () => {
    expect(goalLabelProblem("  ")).toBe("Skriv delmålet.");
    expect(goalLabelProblem("x".repeat(121))).toMatch(/högst 120/);
    expect(goalLabelProblem("Har ett körkort")).toBeNull();
  });
  it("taggarna: i avtalet, inga dubbletter, de som läggs till är aktiva – ett inaktiverat som redan stod får ligga kvar", () => {
    const goals = GOALS.map((g) => (g.id === G(2) ? { ...g, active: false } : g));
    expect(goalTagsProblem([G(1), G(3)], [], goals, "c-bot", 20)).toBeNull();
    expect(goalTagsProblem([G(1), G(1)], [], goals, "c-bot", 20)).toMatch(/två gånger/);
    expect(goalTagsProblem([G(1)], [], goals, "c-annat", 20)).toMatch(/finns inte i avtalet/);
    expect(goalTagsProblem(["pg-okand"], [], goals, "c-bot", 20)).toMatch(/finns inte i avtalet/);
    expect(goalTagsProblem([G(2)], [], goals, "c-bot", 20)).toMatch(/inaktiverat/);
    expect(goalTagsProblem([G(2), G(1)], [G(2)], goals, "c-bot", 20)).toBeNull();
    expect(goalTagsProblem([G(1), G(3), G(4)], [], goals, "c-bot", 2)).toMatch(/högst 2/);
  });
  it("katalogen i ordning: områdets ordning, sedan sortOrder", () => {
    const sorted = sortGoals([...GOALS].reverse(), BOTKYRKA_CONFIG.progression!.areas);
    expect(sorted.map((g) => g.id)).toEqual(GOALS.map((g) => g.id));
  });
});

describe("delmålen vid start (Karims beslut 2026-12-02)", () => {
  const plan = (x: Partial<Parameters<typeof startGoalPlan>[0]> = {}) =>
    startGoalPlan({ configured: [G(10), G(20), G(21)], goals: GOALS, rows: [], contractId: "c-bot", startDate: "2027-02-01", apply: true, ...x });

  it("avtalets delmål utan läge får nya rader; Tränar blir Uppnått; Uppnått – manuellt eller automatiskt – rörs aldrig", () => {
    expect(plan()).toEqual({ insert: [G(10), G(20), G(21)], upgrade: [], kept: [], skipped: [], move: [] });
    const rows = [row("c1", 10, "training", null, "auto"), row("c1", 20, "achieved", "2027-02-01"), row("c1", 21, "training")];
    expect(plan({ rows })).toEqual({ insert: [], upgrade: [{ id: caseGoalId("c1", G(10)), goalId: G(10) }, { id: caseGoalId("c1", G(21)), goalId: G(21) }], kept: [G(20)], skipped: [], move: [] });
    // Ett manuellt Uppnått med ett annat datum än startdatumet flyttas aldrig.
    expect(plan({ rows: [row("c1", 20, "achieved", "2027-01-15")] })).toMatchObject({ kept: [G(20)], move: [] });
  });

  it("okända id:n, id:n i ett annat avtal och inaktiverade delmål hoppas över; dubbletter räknas en gång", () => {
    const goals = [...GOALS.map((g) => (g.id === G(21) ? { ...g, active: false } : g)), ...defaultProgressGoals("c-x", "2026-11-11T18:00")];
    expect(plan({ goals, configured: [G(10), "pg-okant", defaultGoalId("c-x", 20), G(21), G(10)] })).toEqual({
      insert: [G(10)], upgrade: [], kept: [], skipped: [{ goalId: "pg-okant", why: "unknown" }, { goalId: defaultGoalId("c-x", 20), why: "unknown" }, { goalId: G(21), why: "inactive" }], move: [],
    });
  });

  it("raderna som sattes vid start (Uppnått + auto) flyttas till startdatumet – också utan apply; Tränar och manuellt aldrig", () => {
    const rows = [row("c1", 10, "achieved", "2027-02-01", "auto"), row("c1", 20, "achieved", "2027-02-01", "auto"), row("c1", 21, "training"), row("c1", 4, "achieved", "2027-02-01")];
    expect(plan({ rows, startDate: "2027-02-03", apply: false })).toEqual({
      insert: [], upgrade: [], kept: [], skipped: [], move: [{ id: caseGoalId("c1", G(10)), goalId: G(10), from: "2027-02-01" }, { id: caseGoalId("c1", G(20)), goalId: G(20), from: "2027-02-01" }],
    });
    // Samma datum: ingenting att flytta (idempotent).
    expect(plan({ rows, apply: false }).move).toEqual([]);
    // Utan apply sätts inget nytt – ett ångrat delmål (ingen rad, eller Tränar av coachen) kommer aldrig tillbaka.
    expect(plan({ rows: [], apply: false })).toEqual({ insert: [], upgrade: [], kept: [], skipped: [], move: [] });
  });

  it("avtalskonfigurationen: progression.goalsAchievedAtStart är valfri, unik och högst 20 – Botkyrkas testdata har individuell plan, CV och brev", () => {
    expect(goalsAchievedAtStart(BOTKYRKA_CONFIG)).toEqual([G(10), G(20), G(21)]);
    expect(BOTKYRKA_CONFIG.progression.goalsAchievedAtStart!.map((id) => GOALS.find((g) => g.id === id)?.stepItems)).toEqual([["individuell_plan"], ["ansokningshandlingar"], ["ansokningshandlingar"]]);
    const { goalsAchievedAtStart: _drop, ...without } = BOTKYRKA_CONFIG.progression;
    void _drop;
    const cfg = (progression: object) => ({ ...BOTKYRKA_CONFIG, progression });
    // Utan nyckeln: inga delmål vid start, och avtalet är driftklart som förut.
    expect(OperationalConfigSchema.safeParse(cfg(without)).success).toBe(true);
    expect(goalsAchievedAtStart(cfg(without) as typeof BOTKYRKA_CONFIG)).toEqual([]);
    expect(goalsAchievedAtStart({})).toEqual([]);
    expect(OperationalConfigSchema.safeParse(cfg({ ...without, goalsAchievedAtStart: [] })).success).toBe(true);
    expect(OperationalConfigSchema.safeParse(cfg({ ...without, goalsAchievedAtStart: [G(1), G(1)] })).success).toBe(false);
    expect(OperationalConfigSchema.safeParse(cfg({ ...without, goalsAchievedAtStart: [""] })).success).toBe(false);
    expect(OperationalConfigSchema.safeParse(cfg({ ...without, goalsAchievedAtStart: Array.from({ length: 21 }, (_, i) => `pg-${i}`) })).success).toBe(false);
    expect(OperationalConfigSchema.safeParse(cfg({ ...without, goalsAchievedAtStart: G(1) })).success).toBe(false);
    expect(ContractConfigSchema.safeParse(BOTKYRKA_CONFIG).success).toBe(true);
  });

  it("kommunens version av avtalet saknar delmålen vid start (customerSafeConfig, mm.customer_safe_config i 0050) – resten av progressionen står kvar", () => {
    const safe = customerSafeConfig(BOTKYRKA_CONFIG);
    expect(safe.progression).not.toHaveProperty("goalsAchievedAtStart");
    expect(JSON.stringify(safe)).not.toMatch(/pg-c-bot|goalsAchievedAtStart/);
    expect(safe.progression.areas).toEqual(BOTKYRKA_CONFIG.progression.areas);
    expect(() => requireOperational(safe)).not.toThrow();
    // Originalet är orört.
    expect(BOTKYRKA_CONFIG.progression.goalsAchievedAtStart).toHaveLength(3);
  });
});
