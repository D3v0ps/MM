// Veckomålet i mötesrapporten är valfritt och ställs högst en gång per ISO-vecka (Karims beslut 2026-12-09: "Veckomål - vi behöver
// inte svara på det varje gång vi har möte. En gång i veckan max. Och den är obligatorisk just nu, den ska inte vara det.").
// Mot testdatat i minnet (MemoryRuntime, samma hanterare som appen): servern kräver inget veckomål, tomma fält skriver över
// utkastets gamla värden, mötessidan skickar ärendets godkända mötesrapporter med veckomålet, en godkänd mötesrapport utan
// uppföljning räcker som progression, och den simulerade AI:n räknar bara mötesrapporter med uppföljning. Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import type { Actor } from "@/api/roles";
import { weekProgress } from "@/core/progression";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { CheckIn, Tables } from "@/data/schema";
import { approvedCheckIns, type DraftInput } from "@/features/_shared/ai-port";
import { simulatedDraft } from "@/features/_shared/ai-sim";
import { caseOverview } from "@/features/arenden/api";
import { caseLevelSet } from "@/features/grupper/api";
import { weekGoalState } from "@/core/weekly-goal";
import { checkInPage, checkinSave, intakeSave, type CheckInData } from "./api";
import "@/api/handlers";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
let amira: Actor;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
  amira = listPersonas(rt.raw()).find((x) => x.actor.userId === "u-amira" && x.actor.role === "coach")!.actor;
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = <D extends CommandDef<any, any>>(def: D, input: ParamsOf<D>) => rt.run("command", def.key, input, amira) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const q = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>) => rt.run("query", def.key, input, amira) as Promise<ResultOf<D>>;
const checkIn = (id: string) => rt.store.rows("check_ins").find((x) => x.id === id)!;

const NADIA = "case-260143";
/** BOT-27-0031: kartläggningen godkänd 30 januari 2027, ingen godkänd mötesrapport i testdatat. */
const JAN = "case-270031";
/** BOT-27-0012: kartläggningen är ett utkast i testdatat; mötesrapporterna 18 och 25 januari satte båda målet "Ta fram underlag till CV". */
const AMAL = "case-270012";
const INTAKE_GOAL = "Slutföra kartläggningen och välja yrkesspår";
const meeting = (p: Partial<CheckInData> = {}): CheckInData => ({
  heldOn: "2027-02-01", durationMin: 45, mode: "fysiskt", goalStatus: null, nextGoal: "", phase: 3, activitiesDone: ["CV och ansökningar"],
  employerContacts: { count: "0", types: [] }, overallStatus: "green", obstacles: [], note: "", ...p,
});

describe("servern kräver inget veckomål", () => {
  it("Godkänn utan uppföljning och utan nytt veckomål går igenom och sparar null och tom text", async () => {
    const res = await run(checkinSave, { caseId: NADIA, data: meeting(), approve: true });
    if (!res.ok) throw new Error(res.error);
    expect(checkIn(res.checkInId)).toMatchObject({ status: "approved", goalStatus: null, nextGoal: "" });
    // Revisionsloggen har bara id:n – inget mål och ingen text.
    const log = rt.store.rows("audit_log").filter((x) => x.entityId === res.checkInId && x.action === "check_in.approved");
    expect(log).toHaveLength(1);
    expect(log[0].details).toEqual({ caseId: NADIA, aiUsed: false });
  });

  it("ett utkast med veckomål töms när fälten skickas tomma (en fråga som inte ställs sparas tom)", async () => {
    const draft = await run(checkinSave, { caseId: NADIA, data: meeting({ goalStatus: "yes", nextGoal: "Två ansökningar" }) });
    if (!draft.ok) throw new Error(draft.error);
    expect(checkIn(draft.checkInId)).toMatchObject({ goalStatus: "yes", nextGoal: "Två ansökningar" });
    const res = await run(checkinSave, { caseId: NADIA, checkInId: draft.checkInId, expectedVersion: draft.version, data: meeting(), approve: true });
    if (!res.ok) throw new Error(res.error);
    expect(checkIn(res.checkInId)).toMatchObject({ status: "approved", goalStatus: null, nextGoal: "" });
  });
});

describe("mötessidan", () => {
  it("skickar ärendets godkända mötesrapporter med veckomålet – inga utkast – och längd och sätt utan mål", async () => {
    const draft = await run(checkinSave, { caseId: NADIA, data: meeting({ goalStatus: "no", nextGoal: "Utkastets mål" }) });
    if (!draft.ok) throw new Error(draft.error);
    const page = await q(checkInPage, { caseId: NADIA });
    if (page.kind !== "ok") throw new Error("gate");
    const approved = rt.store.rows("check_ins").filter((x) => x.caseId === NADIA && x.status === "approved");
    expect(page.weekGoals.map((x) => x.id).sort()).toEqual(approved.map((x) => x.id).sort());
    expect(page.weekGoals.every((x) => x.status === "approved")).toBe(true);
    expect(page.weekGoals.some((x) => x.id === draft.checkInId)).toBe(false);
    expect(Object.keys(page.lastApproved ?? {}).sort()).toEqual(["durationMin", "mode"]);
  });

  it("skickar den godkända kartläggningens Första veckomål – inte ett utkast", async () => {
    const ia = rt.store.rows("intake_assessments").find((x) => x.caseId === JAN)!;
    expect(ia).toMatchObject({ status: "approved", firstWeekGoal: INTAKE_GOAL });
    const page = await q(checkInPage, { caseId: JAN });
    if (page.kind !== "ok") throw new Error("gate");
    expect(page.weekGoals).toEqual([]);
    expect(page.intakeGoal).toEqual({ goal: INTAKE_GOAL, approvedAt: ia.approvedAt });
    const draft = await q(checkInPage, { caseId: AMAL });
    if (draft.kind !== "ok") throw new Error("gate");
    expect(rt.store.rows("intake_assessments").find((x) => x.caseId === AMAL)?.status).toBe("draft");
    expect(draft.intakeGoal).toBeNull();
  });
});

describe("deltagarkortet: Senaste möte", () => {
  it("utan veckomål: dagen, statusen och anteckningen från den senaste rapporten, Nästa mål = det senaste målet som inte följts upp", async () => {
    const goalBefore = rt.store.rows("check_ins").filter((x) => x.caseId === NADIA && x.status === "approved" && x.nextGoal.trim()).sort((a, b) => (a.heldAt < b.heldAt ? 1 : -1))[0].nextGoal;
    const res = await run(checkinSave, { caseId: NADIA, data: meeting({ overallStatus: "yellow", note: "Kort anteckning." }), approve: true });
    if (!res.ok) throw new Error(res.error);
    const ov = await q(caseOverview, { caseId: NADIA });
    expect(ov?.latest).toMatchObject({ heldAt: checkIn(res.checkInId).heldAt, overallStatus: "yellow", goalStatus: null, nextGoal: goalBefore.trim(), note: "Kort anteckning." });
  });

  it("ett mål som följts upp utan nytt mål visas inte som Nästa mål", async () => {
    const res = await run(checkinSave, { caseId: NADIA, data: meeting({ goalStatus: "yes" }), approve: true });
    if (!res.ok) throw new Error(res.error);
    const ov = await q(caseOverview, { caseId: NADIA });
    expect(ov?.latest).toMatchObject({ heldAt: checkIn(res.checkInId).heldAt, goalStatus: "yes", nextGoal: "" });
  });

  it("kartläggningens Första veckomål är Nästa mål tills en mötesrapport har följt upp det", async () => {
    const first = await run(checkinSave, { caseId: JAN, data: meeting(), approve: true });
    if (!first.ok) throw new Error(first.error);
    expect((await q(caseOverview, { caseId: JAN }))?.latest).toMatchObject({ goalStatus: null, nextGoal: INTAKE_GOAL });
    const second = await run(checkinSave, { caseId: JAN, data: meeting({ goalStatus: "partly" }), approve: true });
    if (!second.ok) throw new Error(second.error);
    expect((await q(caseOverview, { caseId: JAN }))?.latest).toMatchObject({ goalStatus: "partly", nextGoal: "" });
  });

  it("en kartläggning som godkänns efter mötesrapporter med mål tar inte över – kortet och nästa vecka gäller mötesrapportens mål", async () => {
    const reportGoal = rt.store.rows("check_ins").filter((x) => x.caseId === AMAL && x.status === "approved" && x.nextGoal.trim()).sort((a, b) => (a.heldAt < b.heldAt ? 1 : -1))[0].nextGoal.trim();
    expect(reportGoal).toBe("Ta fram underlag till CV");
    if (!(await run(caseLevelSet, { caseId: AMAL, levelId: "grp-c-bot-niva-1", fromLevelId: null })).ok) throw new Error("nivå");
    const ia = await run(intakeSave, { caseId: AMAL, data: { chosenTrack: "Individuellt spår", firstWeekGoal: INTAKE_GOAL }, approve: true });
    if (!ia.ok) throw new Error(ia.error);
    const page = await q(checkInPage, { caseId: AMAL });
    if (page.kind !== "ok") throw new Error("gate");
    expect(page.intakeGoal).toMatchObject({ goal: INTAKE_GOAL });
    expect(weekGoalState(page.weekGoals, "2027-02-08", null, page.intakeGoal).followUp).toEqual({ ask: true, goal: reportGoal, answered: null });
    expect((await q(caseOverview, { caseId: AMAL }))?.latest).toMatchObject({ nextGoal: reportGoal });
  });
});

describe("progression: en godkänd mötesrapport utan uppföljning räcker", () => {
  it("veckan med en godkänd mötesrapport utan veckomål ger progression – aldrig orsaken 'Mötesrapporten är inte godkänd'", async () => {
    const res = await run(checkinSave, { caseId: NADIA, data: meeting(), approve: true });
    if (!res.ok) throw new Error(res.error);
    const raw = rt.raw();
    const c = raw.get("cases", NADIA)!;
    const wp = weekProgress(c, "2027-W05", { check_ins: [...raw.all("check_ins")] });
    expect(wp).toEqual({ key: "2027-W05", progress: true, reason: "Mötesrapporten är godkänd" });
  });
});

describe("den simulerade AI:n räknar bara mötesrapporter med uppföljning", () => {
  const ci = (id: string, heldAt: string, goalStatus: CheckIn["goalStatus"]): CheckIn => ({
    id, caseId: "case-1", heldAt, durationMin: 45, mode: "fysiskt", inputMethod: "manual", goalStatus, nextGoal: "", phase: 3, activitiesDone: [],
    employerContacts: { count: "0", types: [] }, overallStatus: "green", obstacles: [], note: "Tog egna initiativ till arbetsuppgifterna på praktiken i veckan.",
    status: "approved", approvedBy: "u-amira", approvedAt: heldAt, aiRunId: null, docMinutes: null, ai: null, version: 1,
  });
  const input = (cis: CheckIn[]): DraftInput => ({ caseId: "case-1", month: "2027-01", checkIns: approvedCheckIns(cis), attendance: [], notes: [] });

  it("X av Y veckor räknar bara rapporter med svar", () => {
    const d = simulatedDraft(input([ci("a", "2027-01-05T10:00", "yes"), ci("b", "2027-01-12T10:00", null), ci("c", "2027-01-19T10:00", "no")]), "monthly_area:sjalvstandighet");
    expect(d.text).toBe("Veckomålet uppnått helt eller delvis 1 av 2 veckor.");
    expect(d.sourceIds).toEqual(["a", "c"]);
  });

  it("ingen uppföljning i månaden: framgår inte – aldrig '0 av 0 veckor'", () => {
    const d = simulatedDraft(input([ci("a", "2027-01-05T10:00", null), ci("b", "2027-01-12T10:00", null)]), "monthly_area:sjalvstandighet");
    expect(d.text).not.toMatch(/av 0 veckor/);
    expect(d.noEvidence).toBe(true);
  });
});
