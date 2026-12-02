// Avbryt → Ta bort utkastet i mötesrapporten och kartläggningen (Karims beslut 2026-12-02, migration 0055), mot testdatat i minnet
// (MemoryRuntime, samma hanterare som appen). Bara ett utkast som aldrig har godkänts tas bort, villkorat (ett godkännande vinner),
// aldrig ett utkast med en avvikelse; råtranskriptet raderas; revisionsloggen har bara id:n; ett borttaget utkast skapas aldrig på nytt
// av en annan flik eller ett utkastminne. Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import type { Actor, Role } from "@/api/roles";
import { ApiError } from "@/api/server";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { caseCheckIns } from "@/features/arenden/api";
import { checkinDiscard, checkinSave, intakeDiscard, intakeSave, type CheckInData } from "./api";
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
const erik = () => as("u-erik", "coach");

/** AI-utkastet i BOT-26-0130 (testdatat) – med råtranskript i AI-körningen. */
const AI_DRAFT = "ci-11916";
const ONE = "case-260130";
const NADIA = "case-260143";
/** Utkastets version som skärmen såg (skärmen skickar den som expectedVersion). */
const ver = (id: string): number => rows("check_ins").find((x) => x.id === id)?.version ?? 1;
const data = (p: Partial<CheckInData> = {}): CheckInData => ({
  heldOn: "2027-02-01", durationMin: 45, mode: "fysiskt", goalStatus: "yes", nextGoal: "Två ansökningar", phase: 2, activitiesDone: [], employerContacts: { count: "0", types: [] },
  overallStatus: "green", obstacles: [], note: "Utkast som ska tas bort.", ...p,
});

describe("coach.checkinDiscard (Avbryt → Ta bort utkastet)", () => {
  it("tar bort ett utkast, raderar råtranskriptet och loggar bara id:n – fliken Möten visar det inte längre", async () => {
    const ci = rows("check_ins").find((x) => x.id === AI_DRAFT)!;
    expect(ci).toMatchObject({ caseId: ONE, status: "draft" });
    // Råtranskriptet ligger i utkastet (check_ins.ai – försvinner med raden) och i AI-körningens utdata (en riktig körning).
    expect(ci.ai?.transcript?.length).toBeGreaterThan(0);
    rt.store.updateRow("ai_runs", ci.aiRunId!, { output: { source: "recording", suggestions: {}, transcript: ci.ai!.transcript } });
    expect(await run(checkinDiscard, { caseId: ONE, checkInId: AI_DRAFT, expectedVersion: ver(AI_DRAFT) }, erik())).toEqual({ ok: true, removed: true });
    expect(rows("check_ins").some((x) => x.id === AI_DRAFT)).toBe(false);
    expect((rows("ai_runs").find((r) => r.id === ci.aiRunId)?.output as { transcript?: unknown[] }).transcript).toEqual([]);
    const logs = rows("audit_log").filter((l) => l.entityId === AI_DRAFT && ["check_in.discarded", "transcript.deleted"].includes(l.action));
    expect(logs.map((l) => [l.action, l.details])).toEqual([
      ["transcript.deleted", { reason: "Utkastet togs bort" }],
      ["check_in.discarded", { caseId: ONE, aiRunId: ci.aiRunId }],
    ]);
    expect((await q(caseCheckIns, { caseId: ONE }, erik()))!.checkIns.some((x) => x.id === AI_DRAFT)).toBe(false);
  });

  it("ett borttaget utkast skapas aldrig på nytt (en annan flik, utkastminnet) – gone, ingenting sparas", async () => {
    const r = await run(checkinSave, { caseId: NADIA, data: data() }, amira());
    if (!r.ok) throw new Error(r.error);
    expect(await run(checkinDiscard, { caseId: NADIA, checkInId: r.checkInId, expectedVersion: r.version }, amira())).toMatchObject({ ok: true });
    const n = rows("check_ins").length;
    expect(await run(checkinSave, { caseId: NADIA, checkInId: r.checkInId, expectedVersion: r.version, data: data(), autosave: true, editSession: "abcdefabcdef12" }, amira())).toMatchObject({ ok: false, error: "gone" });
    expect(await run(checkinSave, { caseId: NADIA, checkInId: r.checkInId, data: data(), approve: true }, amira())).toMatchObject({ ok: false, error: "gone" });
    expect(rows("check_ins")).toHaveLength(n);
  });

  it("aldrig en godkänd mötesrapport, aldrig ett utkast med avvikelse, aldrig i ett annat ärende – och ett godkännande först vinner", async () => {
    const approved = rows("check_ins").find((x) => x.caseId === NADIA && x.status === "approved")!;
    expect(await run(checkinDiscard, { caseId: NADIA, checkInId: approved.id, expectedVersion: approved.version }, amira())).toMatchObject({ ok: false, error: "approved" });
    expect(await run(checkinDiscard, { caseId: NADIA, checkInId: AI_DRAFT, expectedVersion: ver(AI_DRAFT) }, amira())).toMatchObject({ ok: false, error: "not_found" });
    // Röd samlad status med avvikelse som kommunen har fått en uppgift om: utkastet ligger kvar (utan uppgift tas avvikelsen bort med
    // utkastet – utkast-avvikelse.test.ts).
    const red = await run(checkinSave, {
      caseId: NADIA, data: data({ overallStatus: "red" }),
      deviation: { description: "Uteblir från praktiken.", action: "Samtal och ny plan.", ownerId: "u-amira", followUpOn: "2027-02-08", needsCustomerDecision: true },
    }, amira());
    if (!red.ok) throw new Error(red.error);
    expect(await run(checkinDiscard, { caseId: NADIA, checkInId: red.checkInId, expectedVersion: red.version }, amira())).toMatchObject({ ok: false, error: "deviation" });
    expect(rows("check_ins").some((x) => x.id === red.checkInId)).toBe(true);
    // Godkänd i en annan flik innan Ta bort: ingenting tas bort.
    const d = await run(checkinSave, { caseId: NADIA, data: data() }, amira());
    if (!d.ok) throw new Error(d.error);
    expect(await run(checkinSave, { caseId: NADIA, checkInId: d.checkInId, expectedVersion: d.version, data: data(), approve: true }, amira())).toMatchObject({ ok: true });
    expect(await run(checkinDiscard, { caseId: NADIA, checkInId: d.checkInId, expectedVersion: d.version }, amira())).toMatchObject({ ok: false, error: "approved" });
    expect(rows("check_ins").find((x) => x.id === d.checkInId)?.status).toBe("approved");
  });

  it("två coacher: Amiras Ta bort med en gammal version tar aldrig bort Eriks nyare ändringar (conflict) – Erik kan ta bort sin version", async () => {
    // Granskningen 2026-12-02: Amira sparar (version 1), Erik ändrar samma utkast (version 2), Amira – fortfarande på version 1 – trycker
    // Avbryt och Ta bort utkastet.
    const a = await run(checkinSave, { caseId: NADIA, data: data({ note: "Amiras text." }) }, amira());
    if (!a.ok) throw new Error(a.error);
    expect(a.version).toBe(1);
    const e = await run(checkinSave, { caseId: NADIA, checkInId: a.checkInId, expectedVersion: a.version, data: data({ note: "Eriks nyare text." }) }, erik());
    if (!e.ok) throw new Error(e.error);
    expect(e.version).toBe(2);
    const res = await run(checkinDiscard, { caseId: NADIA, checkInId: a.checkInId, expectedVersion: a.version }, amira());
    expect(res).toMatchObject({ ok: false, error: "conflict" });
    expect(!res.ok && res.message).toContain("inget har tagits bort");
    expect(rows("check_ins").find((x) => x.id === a.checkInId)).toMatchObject({ status: "draft", version: 2, note: "Eriks nyare text." });
    expect(rows("audit_log").some((l) => l.action === "check_in.discarded" && l.entityId === a.checkInId)).toBe(false);
    // Med versionen som Erik ser går det.
    expect(await run(checkinDiscard, { caseId: NADIA, checkInId: a.checkInId, expectedVersion: e.version }, erik())).toEqual({ ok: true, removed: true });
    expect(rows("check_ins").some((x) => x.id === a.checkInId)).toBe(false);
  });

  it("bara coachen (som coach.checkinSave) – ekonomen, kommunen och chefen nekas av rollkontrollen", async () => {
    for (const a of [as("u-lars", "ekonom"), as("k-maria", "kommun_handlaggare"), as("u-karin", "chef")]) {
      await expect(run(checkinDiscard, { caseId: ONE, checkInId: AI_DRAFT, expectedVersion: ver(AI_DRAFT) }, a)).rejects.toBeInstanceOf(ApiError);
    }
    expect(rows("check_ins").some((x) => x.id === AI_DRAFT)).toBe(true);
  });
});

describe("coach.intakeDiscard (Avbryt → Ta bort utkastet i kartläggningen)", () => {
  const IA_CASE = "case-270012";
  it("tar bort utkastet (bara id:n i loggen) – ett utkastminne eller en annan flik skapar det inte på nytt; en ny kartläggning går att börja", async () => {
    const ia = rows("intake_assessments").find((x) => x.caseId === IA_CASE)!;
    expect(ia.status).toBe("draft");
    expect(await run(intakeDiscard, { caseId: IA_CASE, intakeId: ia.id, expectedVersion: ia.version }, amira())).toEqual({ ok: true, removed: true });
    expect(rows("intake_assessments").some((x) => x.caseId === IA_CASE)).toBe(false);
    expect(rows("audit_log").filter((l) => l.action === "intake.discarded").map((l) => [l.entityId, l.details])).toEqual([[ia.id, { caseId: IA_CASE }]]);
    expect(await run(intakeSave, { caseId: IA_CASE, data: { workGoals: "Lager" }, expectedVersion: ia.version, autosave: true, editSession: "abcdefabcdef12" }, amira())).toMatchObject({ ok: false, error: "conflict" });
    expect(rows("intake_assessments").some((x) => x.caseId === IA_CASE)).toBe(false);
    // Redan borttagen: inget att ta bort.
    expect(await run(intakeDiscard, { caseId: IA_CASE, intakeId: ia.id, expectedVersion: ia.version }, amira())).toMatchObject({ ok: false, error: "not_found" });
    // En ny kartläggning från början (sidan utan rad – ingen version).
    expect(await run(intakeSave, { caseId: IA_CASE, data: { workGoals: "Lager" } }, amira())).toMatchObject({ ok: true });
  });
  it("två coacher: Amiras Ta bort med en gammal version tar aldrig bort Eriks nyare ändringar – och aldrig en annan kartläggning", async () => {
    const ia = structuredClone(rows("intake_assessments").find((x) => x.caseId === IA_CASE)!);
    const e = await run(intakeSave, { caseId: IA_CASE, data: { workGoals: "Eriks nyare mål" }, expectedVersion: ia.version }, erik());
    if (!e.ok) throw new Error(e.error);
    expect(e.version).toBe(ia.version + 1);
    // Amira ser fortfarande versionen före Eriks sparning.
    const res = await run(intakeDiscard, { caseId: IA_CASE, intakeId: ia.id, expectedVersion: ia.version }, amira());
    expect(res).toMatchObject({ ok: false, error: "conflict" });
    expect(rows("intake_assessments").find((x) => x.id === ia.id)).toMatchObject({ status: "draft", version: e.version, workGoals: "Eriks nyare mål" });
    // Ett id från ett annat ärende tas aldrig bort.
    const other = rows("intake_assessments").find((x) => x.caseId !== IA_CASE && x.status === "draft");
    if (other) expect(await run(intakeDiscard, { caseId: IA_CASE, intakeId: other.id, expectedVersion: other.version }, amira())).toMatchObject({ ok: false, error: "not_found" });
    expect(await run(intakeDiscard, { caseId: IA_CASE, intakeId: ia.id, expectedVersion: e.version }, erik())).toEqual({ ok: true, removed: true });
  });
  it("en godkänd kartläggning tas aldrig bort", async () => {
    const ia = rows("intake_assessments").find((x) => x.status === "approved")!;
    expect(await run(intakeDiscard, { caseId: ia.caseId, intakeId: ia.id, expectedVersion: ia.version }, amira())).toMatchObject({ ok: false, error: "approved" });
    expect(rows("intake_assessments").some((x) => x.id === ia.id)).toBe(true);
  });
});
