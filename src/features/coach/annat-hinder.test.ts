// Annat hinder i mötesrapporten (Karims beslut 2026-12-02, migration 0055): "när vi klickar annat så ska det komma upp en ruta för att
// skriva annat eller övrigt". Mot testdatat i minnet (MemoryRuntime, samma hanterare som appen). Texten sparas bara när Annat är valt,
// töms när Annat väljs bort, stoppas med personnummer, visas för Miljonbemanning där hindren visas – och når aldrig AI (underlag eller
// belägg) eller slutrapporten till kommunen. Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import type { Actor, Role } from "@/api/roles";
import { DEVIATION_PNR_TEXT } from "@/core/deviations";
import { obstaclesLabel, otherObstacleOf } from "@/core/labels";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { CheckIn, TableName, Tables } from "@/data/schema";
import { approvedCheckIns, verifyLevelSuggestion, type DraftInput } from "@/features/_shared/ai-port";
import { caseCheckIns, caseTimelineText } from "@/features/arenden/api";
import { reportDocument } from "@/features/rapporter/api";
import { draftInputForPrompt } from "@/server/ai/prompts";
import { checkInPage, checkinSave, type CheckInData } from "./api";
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
const ciRow = (id: string) => rt.raw().get("check_ins", id) as CheckIn;
const amira = () => as("u-amira", "coach");

const NADIA = "case-260143";
/** Ett påhittat hinder som bara står i fältet – letas efter i allt som lämnar fältet. */
const SENTINEL = "Barnomsorgen saknas onsdagar Zq7";
const base: CheckInData = {
  heldOn: "2027-02-01", durationMin: 45, mode: "fysiskt", goalStatus: "yes", nextGoal: "Skicka två ansökningar", phase: 2, activitiesDone: ["CV och ansökningar"],
  employerContacts: { count: "0", types: [] }, overallStatus: "green", obstacles: ["Språk", "Annat"], otherObstacle: `  ${SENTINEL}  `, note: "Deltagaren skrev ett nytt CV på mötet.",
};
const saveDraft = async (data: Partial<CheckInData>, checkInId?: string) => {
  const res = await run(checkinSave, { caseId: NADIA, checkInId, data: { ...base, ...data } }, amira());
  if (!res.ok) throw new Error(`${res.error}: ${res.message}`);
  return res;
};

describe("Annat hinder (coach.checkinSave)", () => {
  it("sparas trimmat när Annat är valt och kommer tillbaka i formuläret – en sparning med bara hindren behåller texten", async () => {
    const r = await saveDraft({});
    expect(ciRow(r.checkInId)).toMatchObject({ obstacles: ["Språk", "Annat"], otherObstacle: SENTINEL });
    // Formuläret (sidan som öppnar utkastet) får texten – annars skulle nästa autosparning tömma den.
    const page = await q(checkInPage, { caseId: NADIA, checkInId: r.checkInId }, amira());
    expect(page.kind === "ok" && page.checkIn?.otherObstacle).toBe(SENTINEL);
    // En äldre anropare som bara skickar hindren: texten ligger kvar (servern tömmer den bara när Annat inte är valt).
    const { otherObstacle: _skip, ...rest } = base;
    void _skip;
    const again = await run(checkinSave, { caseId: NADIA, checkInId: r.checkInId, expectedVersion: r.version, data: rest }, amira());
    expect(again).toMatchObject({ ok: true });
    expect(ciRow(r.checkInId).otherObstacle).toBe(SENTINEL);
  });

  it("töms när Annat väljs bort, sparas aldrig utan Annat och blir null när rutan är tom", async () => {
    const r = await saveDraft({});
    const r2 = await saveDraft({ obstacles: ["Språk"], otherObstacle: SENTINEL }, r.checkInId);
    expect(ciRow(r2.checkInId)).toMatchObject({ obstacles: ["Språk"], otherObstacle: null });
    const fresh = await saveDraft({ obstacles: ["Motivation"], otherObstacle: SENTINEL });
    expect(ciRow(fresh.checkInId).otherObstacle).toBeNull();
    const blank = await saveDraft({ obstacles: ["Annat"], otherObstacle: "   " });
    expect(ciRow(blank.checkInId)).toMatchObject({ obstacles: ["Annat"], otherObstacle: null });
    // Samma regel som en ren funktion (formuläret och servern).
    expect(otherObstacleOf(["Annat"], " x ")).toBe("x");
    expect(otherObstacleOf(["Språk"], "x")).toBeNull();
    expect(obstaclesLabel(["Språk", "Annat"], "x")).toBe("Språk, Annat: x");
    expect(obstaclesLabel(["Språk", "Annat"], null)).toBe("Språk, Annat");
  });

  it("personnummer stoppas (obstacle_pnr) – ingenting sparas, ingenting i revisionsloggen", async () => {
    const before = rows("check_ins").length;
    const logs = rows("audit_log").length;
    const res = await run(checkinSave, { caseId: NADIA, data: { ...base, otherObstacle: "Ring 19900101-1239" } }, amira());
    expect(res).toMatchObject({ ok: false, error: "obstacle_pnr", message: DEVIATION_PNR_TEXT });
    expect(rows("check_ins")).toHaveLength(before);
    expect(rows("audit_log")).toHaveLength(logs);
  });

  it("revisionsloggen har aldrig texten", async () => {
    const r = await saveDraft({});
    await run(checkinSave, { caseId: NADIA, checkInId: r.checkInId, expectedVersion: r.version, data: base, approve: true }, amira());
    expect(JSON.stringify(rows("audit_log").filter((l) => l.entityId === r.checkInId))).not.toContain(SENTINEL);
  });
});

describe("Annat hinder syns för Miljonbemanning där hindren visas", () => {
  it("fliken Möten och tidslinjen: i en godkänd mötesrapport – inte i ett utkast (som anteckningen)", async () => {
    const draft = await saveDraft({});
    const tab = async () => (await q(caseCheckIns, { caseId: NADIA }, amira()))!.checkIns.find((x) => x.id === draft.checkInId)!;
    expect(await tab()).toMatchObject({ obstacles: ["Språk", "Annat"], otherObstacle: "", approved: false });
    expect(await q(caseTimelineText, { caseId: NADIA, id: `ci:${draft.checkInId}` }, amira())).toMatchObject({ approved: false, otherObstacle: "" });
    const ok = await run(checkinSave, { caseId: NADIA, checkInId: draft.checkInId, expectedVersion: draft.version, data: base, approve: true }, amira());
    expect(ok).toMatchObject({ ok: true });
    expect(await tab()).toMatchObject({ otherObstacle: SENTINEL, approved: true });
    expect(await q(caseTimelineText, { caseId: NADIA, id: `ci:${draft.checkInId}` }, amira())).toMatchObject({ approved: true, obstacles: ["Språk", "Annat"], otherObstacle: SENTINEL });
  });
});

describe("Annat hinder når aldrig AI eller kommunen", () => {
  it("inte underlag till AI och aldrig belägg för en nivå: underlaget och promptens JSON saknar texten, ett citat ur den godtas inte", async () => {
    const r = await saveDraft({});
    await run(checkinSave, { caseId: NADIA, checkInId: r.checkInId, expectedVersion: r.version, data: base, approve: true }, amira());
    const ci = ciRow(r.checkInId);
    expect(ci.otherObstacle).toBe(SENTINEL);
    const input: DraftInput = { caseId: NADIA, month: "2027-02", checkIns: approvedCheckIns([ci]), attendance: [], notes: [] };
    expect(JSON.stringify(input)).not.toContain(SENTINEL);
    expect(draftInputForPrompt(input)).not.toContain(SENTINEL);
    expect(verifyLevelSuggestion({ level: 2, quote: SENTINEL, sourceId: ci.id }, input)).toBeNull();
    // Kontrollen: ett citat ur anteckningen (fri text) godtas fortfarande.
    expect(verifyLevelSuggestion({ level: 2, quote: "Deltagaren skrev ett nytt CV på mötet", sourceId: ci.id }, input)).not.toBeNull();
  });

  it("slutrapporten (kommunen): Kvarstående hinder förifylls bara med kategorierna – aldrig texten", async () => {
    const r = rows("reports").find((x) => x.kind === "final" && x.status === "draft" && !x.finalText && !!x.caseId)!;
    expect(r, "ett utkast till slutrapport i testdatat").toBeTruthy();
    const c = rt.raw().get("cases", r.caseId!)!;
    const last = rows("check_ins")
      .filter((x) => x.caseId === c.id && x.status === "approved" && x.heldAt.slice(0, 10) >= (r.periodStart ?? "") && x.heldAt.slice(0, 10) <= (r.periodEnd ?? "9999"))
      .sort((a, b) => (a.heldAt < b.heldAt ? 1 : -1))[0]!;
    expect(last, "en godkänd mötesrapport i perioden").toBeTruthy();
    rt.store.updateRow("check_ins", last.id, { obstacles: ["Annat"], otherObstacle: SENTINEL });
    const lead = as(c.leadCoachId!, "coach");
    const d = await q(reportDocument, { reportId: r.id }, lead);
    expect(d.ok).toBe(true);
    const json = JSON.stringify(d);
    expect(json).not.toContain(SENTINEL);
    expect(d.ok && d.doc.kind === "final" && d.doc.m.obstacles).toBe("Annat.");
  });
});
