// Avvikelsen i ett utkast till mötesrapport (granskningen 2026-12-02), mot testdatat i minnet (MemoryRuntime, samma hanterare som
// appen). Röd samlad status skapar en avvikelse redan när utkastet sparas (också av en autosparning – SPEC §7.5, tillägg 2026-10-03).
// Rapporterna byggs bara av godkända uppgifter (CLAUDE.md punkt 6): avvikelsen kommer med i månadsrapporten först när mötesrapporten
// är godkänd. Blir utkastet grönt eller gult tas avvikelsen bort när kommunen inte har fått någon uppgift om den, och Avbryt → Ta
// bort utkastet tar bort den med utkastet – samma regel på sidan och i servern. Revisionsloggen har bara id:n. Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import type { Actor, Role } from "@/api/roles";
import { requireOperational } from "@/core/config";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { monthlyPreview, type ReportDb, type ReportEnv } from "@/features/rapporter/model";
import { checkinDiscard, checkInPage, checkinSave, type CheckInData } from "./api";
import "@/api/handlers";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});
const as = (userId: string, role: Role): Actor => listPersonas(rt.raw()).find((x) => x.actor.userId === userId && x.actor.role === role)!.actor;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = <D extends CommandDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor) => rt.run("command", def.key, input, actor) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const q = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
const rows = <N extends TableName>(name: N): Tables[N][] => rt.store.rows(name);
const amira = () => as("u-amira", "coach");

const NADIA = "case-260143";
const FEB = "2027-02";
const DESC = "Uteblir från praktiken Qx91.";
const RED = { description: DESC, action: "Samtal och ny plan.", ownerId: "u-amira", followUpOn: "2027-02-08" };
const meeting = (p: Partial<CheckInData> = {}): CheckInData => ({
  heldOn: "2027-02-01", durationMin: 45, mode: "fysiskt", goalStatus: "yes", nextGoal: "Två ansökningar", phase: rt.raw().get("cases", NADIA)!.phase, activitiesDone: [],
  employerContacts: { count: "0", types: [] }, overallStatus: "red", obstacles: [], note: "Utkast.", ...p,
});
const EDIT = { autosave: true as const, editSession: "abcdefabcdef12" };
const reportDb = (): ReportDb =>
  Object.fromEntries(["cases", "activities", "attendance", "check_ins", "monthly_assessments", "monthly_plans", "outcome_events", "deviations", "tasks", "audit_log",
    "contract_deviations", "pulse_responses", "contract_areas", "profiles", "price_items", "reports", "case_area_changes", "first_meeting_no_shows", "persons"].map((n) => [n, [...rt.raw().all(n as TableName)]])) as unknown as ReportDb;
const reportEnv = (): ReportEnv => {
  const contract = rt.raw().get("contracts", "c-bot")!;
  return { cfg: requireOperational(contract.config), contract: { id: contract.id, startsOn: contract.startsOn, supplierName: "" }, now: rt.clock.now(), activityTypes: [] };
};
/** Avsnitt 6 i februarirapporten (samma funktion som rapporten, bara godkända uppgifter). */
const section6 = () => monthlyPreview(reportDb(), NADIA, FEB, reportEnv())!.deviations.items.map((x) => x.description);
const devOf = (checkInId: string) => rows("deviations").find((d) => d.checkInId === checkInId) ?? null;
const lockedOnPage = async (checkInId: string) => {
  const v = await q(checkInPage, { caseId: NADIA, checkInId }, amira());
  if (v.kind !== "ok" || !v.checkIn) throw new Error("sidan");
  return v.checkIn.deviationLocked;
};

describe("rapporterna: en avvikelse från en mötesrapport kommer med först när mötesrapporten är godkänd", () => {
  it("en autosparad röd mötesrapport: avvikelsen finns (öppen) men står inte i månadsrapportens avsnitt 6 – efter Godkänn gör den det", async () => {
    const auto = await run(checkinSave, { caseId: NADIA, data: meeting(), deviation: { ...RED, needsCustomerDecision: false }, ...EDIT }, amira());
    if (!auto.ok) throw new Error(auto.error);
    expect(devOf(auto.checkInId)).toMatchObject({ status: "open", description: DESC, kind: "red_status" });
    expect(section6()).not.toContain(DESC);
    // Spara utkast: fortfarande ett utkast – inte med.
    const draft = await run(checkinSave, { caseId: NADIA, checkInId: auto.checkInId, expectedVersion: auto.version, data: meeting(), deviation: { ...RED, needsCustomerDecision: false } }, amira());
    if (!draft.ok) throw new Error(draft.error);
    expect(section6()).not.toContain(DESC);
    expect(
      await run(checkinSave, { caseId: NADIA, checkInId: draft.checkInId, expectedVersion: draft.version, data: meeting(), deviation: { ...RED, needsCustomerDecision: false }, approve: true }, amira()),
    ).toMatchObject({ ok: true });
    expect(section6()).toContain(DESC);
  });
});

describe("utkastet blir grönt eller gult: avvikelsen tas bort när kommunen inte har fått någon uppgift", () => {
  it("röd → grön i en autosparning: avvikelsen tas bort och loggas med id:n – och godkänns mötesrapporten grön står ingen avvikelse i rapporten", async () => {
    const auto = await run(checkinSave, { caseId: NADIA, data: meeting(), deviation: { ...RED, needsCustomerDecision: false }, ...EDIT }, amira());
    if (!auto.ok) throw new Error(auto.error);
    const dv = devOf(auto.checkInId)!;
    const green = await run(checkinSave, { caseId: NADIA, checkInId: auto.checkInId, expectedVersion: auto.version, data: meeting({ overallStatus: "green" }), ...EDIT }, amira());
    expect(green).toMatchObject({ ok: true, deviationId: null, deviationLocked: false });
    expect(devOf(auto.checkInId)).toBeNull();
    const logs = rows("audit_log").filter((l) => l.action === "deviation.removed");
    expect(logs.map((l) => [l.entityId, l.details])).toEqual([[dv.id, { caseId: NADIA, fromCheckIn: auto.checkInId }]]);
    expect(JSON.stringify(logs)).not.toContain("Qx91");
    if (!green.ok) throw new Error(green.error);
    expect(await run(checkinSave, { caseId: NADIA, checkInId: auto.checkInId, expectedVersion: green.version, data: meeting({ overallStatus: "yellow" }), approve: true }, amira())).toMatchObject({ ok: true });
    expect(section6()).not.toContain(DESC);
  });

  it("röd med Ja (Spara utkast – kommunen fick en uppgift): grön tar inte bort avvikelsen, och Avbryt kan inte ta bort utkastet – sidan och servern är överens", async () => {
    const draft = await run(checkinSave, { caseId: NADIA, data: meeting(), deviation: { ...RED, needsCustomerDecision: true } }, amira());
    expect(draft).toMatchObject({ ok: true, deviationLocked: true });
    if (!draft.ok) throw new Error(draft.error);
    expect(rows("tasks").filter((t) => t.deviationId === draft.deviationId)).toHaveLength(1);
    expect(await lockedOnPage(draft.checkInId)).toBe(true);
    const green = await run(checkinSave, { caseId: NADIA, checkInId: draft.checkInId, expectedVersion: draft.version, data: meeting({ overallStatus: "green" }), ...EDIT }, amira());
    expect(green).toMatchObject({ ok: true, deviationLocked: true });
    if (!green.ok) throw new Error(green.error);
    expect(devOf(draft.checkInId)).toMatchObject({ id: draft.deviationId, status: "open" });
    expect(await run(checkinDiscard, { caseId: NADIA, checkInId: draft.checkInId, expectedVersion: green.version }, amira())).toMatchObject({ ok: false, error: "deviation" });
    expect(rows("check_ins").some((x) => x.id === draft.checkInId)).toBe(true);
    expect(rows("audit_log").some((l) => l.action === "deviation.removed")).toBe(false);
  });
});

describe("Avbryt → Ta bort utkastet med en avvikelse utan uppgift: båda tas bort", () => {
  it("utkastet och avvikelsen tas bort, loggas med id:n – sidan erbjöd Ta bort utkastet", async () => {
    const auto = await run(checkinSave, { caseId: NADIA, data: meeting(), deviation: { ...RED, needsCustomerDecision: false }, ...EDIT }, amira());
    expect(auto).toMatchObject({ ok: true, deviationLocked: false });
    if (!auto.ok) throw new Error(auto.error);
    expect(await lockedOnPage(auto.checkInId)).toBe(false);
    const dv = devOf(auto.checkInId)!;
    expect(await run(checkinDiscard, { caseId: NADIA, checkInId: auto.checkInId, expectedVersion: auto.version }, amira())).toEqual({ ok: true, removed: true });
    expect(rows("check_ins").some((x) => x.id === auto.checkInId)).toBe(false);
    expect(rows("deviations").some((d) => d.id === dv.id)).toBe(false);
    const logs = rows("audit_log").filter((l) => ["check_in.discarded", "deviation.removed"].includes(l.action));
    expect(logs.map((l) => [l.action, l.entityId, l.details])).toEqual([
      ["deviation.removed", dv.id, { caseId: NADIA, fromCheckIn: auto.checkInId }],
      ["check_in.discarded", auto.checkInId, { caseId: NADIA, aiRunId: null }],
    ]);
    expect(section6()).not.toContain(DESC);
  });
});
