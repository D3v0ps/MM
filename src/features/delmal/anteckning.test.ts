// Uppnådda delmål i anteckningen (Karims beslut 2026-12-09, steg 0 – coachen väljer, ingen AI): "AI borde kunna läsa av anteckningar
// och koppla aktiviteter till progression annars blir det dubbel registrering." Anteckningen och delmålen sparas i samma kommando
// (arenden.noteSave) med samma kärna och behörighet som Markera uppnått (delmal.uppnatt). Genom samma execute() som appen och
// prototypen, mot testdatat i minnet (demoklockan 1 februari 2027 kl. 09.12). Bara påhittade uppgifter.
//   BOT-26-0143 (huvudcoach Amira, start 14 dec 2026)  två uppnådda delmål (20, 11) och två som tränas automatiskt (5, 3)
//   BOT-26-0130 (huvudcoach Amira, start 11 dec 2026)  inget anspråk för steg 2
//   BOT-27-0039 (Sofia)                                 bekräftad – insatsen har inte startat
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import "@/api/handlers";
import { ApiError } from "@/api/server";
import { SYSTEM_ACTOR, type Actor, type Role } from "@/api/roles";
import { GOAL_VERIFICATION } from "@/core/bonus";
import { defaultGoalId, DEFAULT_PROGRESS_GOALS } from "@/core/progress-goals";
import { listPersonas } from "@/data/actors";
import { dormantSupervisor } from "@/data/dormant-role.test-helper";
import { MemoryRepo, type MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { caseNoteRemove, caseNoteSave } from "@/features/arenden/api";
import { achievableGoals, noteGoalsDateProblem, noteSavedText } from "@/features/arenden/screens/kort-tidslinje";
import { coachSubmits } from "@/features/bonus/coach-submits.test-helper";
import { ensureBonusClaims } from "@/features/bonus/ensure";
import { caseGoals, goalAchieve, goalSetActive, type CaseGoalsView } from "./api";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
/** Revisionsloggen före testet – testdatat har egna rader om delmål. */
let logStart = 0;
const fresh = () => createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
beforeEach(() => {
  rt = fresh();
  logStart = rows("audit_log").length;
});
const as = (userId: string, role: Role, r = rt): Actor => {
  const p = listPersonas(r.raw()).find((x) => x.actor.userId === userId && x.actor.role === role);
  if (!p) throw new Error(`Ingen testperson ${userId}`);
  return p.actor;
};
const amira = (r = rt) => as("u-amira", "coach", r);
const johan = () => as("u-johan", "avtalsansvarig");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = <D extends CommandDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor, r = rt) => r.run("command", def.key, input, actor) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const q = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
const rows = <N extends TableName>(name: N, r = rt): Tables[N][] => r.store.rows(name);

const NADIA = "case-260143";
const ONE = "case-260130";
const NOT_STARTED = "case-270039";
const G = (n: number) => defaultGoalId("c-bot", n);
const LABEL = (n: number) => DEFAULT_PROGRESS_GOALS.find((g) => g.n === n)!.label;
const caseRow = (caseId: string, n: number, r = rt) => rows("case_progress_goals", r).find((x) => x.caseId === caseId && x.goalId === G(n)) ?? null;
const note = (p: { caseId?: string; noteId?: string; occurredOn?: string; achievedGoalIds?: string[]; audience?: "full" | "team" } = {}) => ({
  caseId: NADIA, occurredOn: "2027-01-29", kind: "conversation" as const, audience: "full" as const, body: "Samtal om veckan. Har varit på intervju.", ...p,
});
const goalLogs = () => rows("audit_log").slice(logStart).filter((l) => l.action === "case_progress_goal.achieved");
const step2 = (caseId: string, r = rt) => rows("bonus_claims", r).filter((k) => k.caseId === caseId && k.step === 2);
const mails = (caseId: string, r = rt) => rows("outbound_messages", r).filter((m) => m.caseId === caseId && m.template === "bonusansprak");

describe("anteckning och delmål i samma kommando", () => {
  it("anteckningen sparas och delmålet blir Uppnått: källan manual, coachen, anteckningen som underlag och anteckningens dag – loggat med id:n", async () => {
    const before = rows("audit_log").length;
    const res = await run(caseNoteSave, note({ achievedGoalIds: [G(7)] }), amira());
    if (!res.ok) throw new Error(res.message);
    expect(res.goals).toEqual({ achieved: [G(7)], failed: [], suggested: 0, sent: [] });
    expect(rows("case_notes").find((n) => n.id === res.noteId)).toMatchObject({ caseId: NADIA, authorId: "u-amira", occurredOn: "2027-01-29" });
    expect(caseRow(NADIA, 7)).toMatchObject({ status: "achieved", source: "manual", achievedOn: "2027-01-29", setBy: "u-amira", evidenceKind: "case_note", evidenceId: res.noteId });
    // Samma loggrad som Markera uppnått, efter anteckningens – bara id:n, datum och läget.
    const logs = rows("audit_log").slice(before);
    expect(logs.map((l) => l.action)).toEqual(["case_note.created", "case_progress_goal.achieved"]);
    expect(logs[1]).toMatchObject({
      entity: "case_progress_goal", entityId: `cpg-${NADIA}-${G(7)}`, contractId: "c-bot", actorId: "u-amira",
      details: { caseId: NADIA, goalId: G(7), achievedOn: "2027-01-29", from: "none", evidenceKind: "case_note", evidenceId: res.noteId },
    });
    expect(JSON.stringify(logs)).not.toContain(LABEL(7));
    expect(JSON.stringify(logs)).not.toMatch(/Samtal om|intervju/);
    // Fliken Delmål visar anteckningen som underlag.
    const v = await q(caseGoals, { caseId: NADIA }, amira());
    const g7 = v.on ? v.areas.flatMap((a) => a.goals).find((g) => g.goalId === G(7)) : null;
    expect(g7).toMatchObject({ state: "achieved", source: "manual", achievedOn: "2027-01-29", evidenceLabel: "Anteckning 29 jan 2027" });
  });

  it("flera delmål – ett som tränas automatiskt blir Uppnått (loggen säger det); utan delmål är goals null och inget delmål ändras", async () => {
    const res = await run(caseNoteSave, note({ achievedGoalIds: [G(5), G(12), G(5)] }), amira());
    expect(res).toMatchObject({ ok: true, goals: { achieved: [G(5), G(12)], failed: [] } });
    expect(caseRow(NADIA, 5)).toMatchObject({ status: "achieved", source: "manual", setBy: "u-amira" });
    expect(goalLogs().find((l) => l.details.goalId === G(5))?.details).toMatchObject({ from: "training", wasAuto: true });
    const before = structuredClone(rows("case_progress_goals"));
    expect(await run(caseNoteSave, note(), amira())).toMatchObject({ ok: true, goals: null });
    expect(await run(caseNoteSave, note({ achievedGoalIds: [] }), amira())).toMatchObject({ ok: true, goals: null });
    expect(rows("case_progress_goals")).toEqual(before);
  });

  it("alla delmål i katalogen på en gång (fler än 20, några redan uppnådda): anteckningen sparas och resten blir uppnådda", async () => {
    const all = rows("progress_goals").filter((g) => g.contractId === "c-bot").map((g) => g.id);
    expect(all.length).toBeGreaterThan(20);
    const res = await run(caseNoteSave, note({ achievedGoalIds: all }), amira());
    if (!res.ok) throw new Error(res.message);
    expect(rows("case_notes").some((n) => n.id === res.noteId)).toBe(true);
    expect(res.goals?.failed.map((f) => f.goalId).sort()).toEqual([G(11), G(20)].sort());
    expect(res.goals?.achieved).toHaveLength(all.length - 2);
  });

  it("en egen anteckning som ändras kan också markera delmål – underlaget är samma anteckning", async () => {
    const res = await run(caseNoteSave, note({ noteId: "note-nadia-samtal", occurredOn: "2027-01-20", achievedGoalIds: [G(9)] }), amira());
    expect(res).toMatchObject({ ok: true, noteId: "note-nadia-samtal", goals: { achieved: [G(9)], failed: [] } });
    expect(caseRow(NADIA, 9)).toMatchObject({ status: "achieved", achievedOn: "2027-01-20", evidenceKind: "case_note", evidenceId: "note-nadia-samtal" });
  });
});

describe("ett delmål som inte kan markeras stoppar aldrig anteckningen", () => {
  it("redan uppnått: anteckningen och de andra delmålen sparas – beskedet säger varför, det uppnådda ändras inte", async () => {
    const was = structuredClone(caseRow(NADIA, 20));
    const res = await run(caseNoteSave, note({ achievedGoalIds: [G(20), G(7)] }), amira());
    if (!res.ok) throw new Error(res.message);
    expect(res.goals).toEqual({ achieved: [G(7)], failed: [{ goalId: G(20), label: LABEL(20), text: "Delmålet är redan uppnått." }], suggested: 0, sent: [] });
    expect(rows("case_notes").some((n) => n.id === res.noteId)).toBe(true);
    expect(caseRow(NADIA, 20)).toEqual(was);
    expect(goalLogs().map((l) => l.details.goalId)).toEqual([G(7)]);
  });

  it("inaktiverat delmål, delmål utanför avtalet och en dag före insatsens start: inget läge – anteckningen sparas", async () => {
    expect(await run(goalSetActive, { id: G(13), active: false }, johan())).toMatchObject({ ok: true });
    const res = await run(caseNoteSave, note({ achievedGoalIds: [G(13), "pg-annat-99"] }), amira());
    expect(res).toMatchObject({
      ok: true,
      goals: { achieved: [], failed: [{ goalId: G(13), label: LABEL(13), text: "Delmålet är inaktiverat." }, { goalId: "pg-annat-99", label: null, text: "Delmålet finns inte i ärendets avtal." }] },
    });
    expect(caseRow(NADIA, 13)).toBeNull();
    // Anteckningen får vara från beställningen (8 dec), delmålet först från startdatumet (14 dec).
    const early = await run(caseNoteSave, note({ occurredOn: "2026-12-10", achievedGoalIds: [G(7)] }), amira());
    if (!early.ok) throw new Error(early.message);
    expect(early.goals?.failed).toEqual([{ goalId: G(7), label: LABEL(7), text: "Datumet kan inte vara före startdatumet 14 dec 2026." }]);
    expect(rows("case_notes").find((n) => n.id === early.noteId)?.occurredOn).toBe("2026-12-10");
    expect(caseRow(NADIA, 7)).toBeNull();
    expect(goalLogs()).toEqual([]);
  });

  it("insatsen har inte startat: anteckningen sparas, delmålet markeras inte", async () => {
    const sofia = as("u-sofia", "coach");
    const res = await run(caseNoteSave, note({ caseId: NOT_STARTED, occurredOn: "2027-01-30", achievedGoalIds: [G(7)] }), sofia);
    expect(res).toMatchObject({ ok: true, goals: { achieved: [], failed: [{ goalId: G(7), text: "Delmål kan markeras när insatsen har startat." }] } });
    expect(rows("case_progress_goals").some((r) => r.caseId === NOT_STARTED)).toBe(false);
  });
});

describe("samma behörighet som Markera uppnått", () => {
  it("den vilande rollen handledare skriver anteckningar men markerar inga delmål – beskedet säger det", async () => {
    const res = await run(caseNoteSave, note({ achievedGoalIds: [G(7), G(12)] }), dormantSupervisor());
    if (!res.ok) throw new Error(res.message);
    expect(rows("case_notes").some((n) => n.id === res.noteId)).toBe(true);
    expect(res.goals?.achieved).toEqual([]);
    expect(res.goals?.failed.map((f) => [f.goalId, f.text])).toEqual([[G(7), "Du kan inte ändra delmålen i det här ärendet."], [G(12), "Du kan inte ändra delmålen i det här ärendet."]]);
    expect(caseRow(NADIA, 7)).toBeNull();
    expect(goalLogs()).toEqual([]);
  });

  it("kommunen, ekonomen, chefen och systemadministratören når inte kommandot – inget sparas", async () => {
    const notes = rows("case_notes").length;
    for (const a of [as("k-maria", "kommun_handlaggare"), as("u-lars", "ekonom"), as("u-karin", "chef"), as("u-robin", "admin")]) {
      await expect(run(caseNoteSave, note({ achievedGoalIds: [G(7)] }), a), a.userId).rejects.toBeInstanceOf(ApiError);
    }
    expect(rows("case_notes")).toHaveLength(notes);
    expect(caseRow(NADIA, 7)).toBeNull();
  });

  it("samordnaren och en coach som inte är huvudcoach markerar som på fliken Delmål", async () => {
    expect(await run(caseNoteSave, note({ achievedGoalIds: [G(7)] }), as("u-sara", "samordnare"))).toMatchObject({ ok: true, goals: { achieved: [G(7)] } });
    expect(await run(caseNoteSave, note({ achievedGoalIds: [G(12)] }), as("u-leila", "coach"))).toMatchObject({ ok: true, goals: { achieved: [G(12)] } });
    expect([caseRow(NADIA, 7)?.setBy, caseRow(NADIA, 12)?.setBy]).toEqual(["u-sara", "u-leila"]);
  });
});

describe("Progression och resultat som när delmålet markeras på fliken Delmål", () => {
  /** Samma delmål på samma dag via Markera uppnått i ett eget testdata – det som anteckningen ska ge. */
  async function viaTab(goalId: string, achievedOn: string, submits: "coach" | "auto") {
    const other = fresh();
    if (submits === "coach") coachSubmits(other);
    const res = await run(goalAchieve, { caseId: ONE, goalId, achievedOn, evidence: null }, amira(other), other);
    const pick = (r: MemoryRuntime) => step2(ONE, r).map((k) => ({
      id: k.id, status: k.status, source: k.source, reachedOn: k.reachedOn, verificationKind: k.verificationKind, verificationOn: k.verificationOn, submittedBy: k.submittedBy,
      createdBy: k.createdBy, outcomeEventId: k.outcomeEventId,
    }));
    return { res, claims: pick(other), mails: mails(ONE, other).map((m) => m.body), pick };
  }

  it("coachen skickar (avtalet utan autoSubmit): steg 2 föreslås – samma förslag som från fliken", async () => {
    coachSubmits(rt);
    const tab = await viaTab(G(19), "2027-01-26", "coach");
    expect(tab.res).toMatchObject({ ok: true, suggested: 1, sent: [] });
    const res = await run(caseNoteSave, note({ caseId: ONE, occurredOn: "2027-01-26", achievedGoalIds: [G(19)] }), amira());
    expect(res).toMatchObject({ ok: true, goals: { achieved: [G(19)], failed: [], suggested: 1, sent: [] } });
    expect(tab.pick(rt)).toEqual(tab.claims);
    expect(step2(ONE)[0]).toMatchObject({ status: "suggested", source: "auto", reachedOn: "2027-01-26", createdBy: "system" });
    expect(mails(ONE)).toEqual([]);
  });

  it("autoSubmit: steg 2 skickas direkt med \"Delmål registrerat av coachen\" – samma anspråk, mejl och logg som från fliken", async () => {
    const tab = await viaTab(G(22), "2027-01-26", "auto");
    expect(tab.res).toMatchObject({ ok: true, suggested: 0, sent: [2] });
    const res = await run(caseNoteSave, note({ caseId: ONE, occurredOn: "2027-01-26", achievedGoalIds: [G(22)] }), amira());
    expect(res).toMatchObject({ ok: true, goals: { achieved: [G(22)], failed: [], suggested: 0, sent: [2] } });
    expect(tab.pick(rt)).toEqual(tab.claims);
    expect(step2(ONE)[0]).toMatchObject({ status: "submitted", verificationKind: GOAL_VERIFICATION, verificationOn: "2027-01-26", submittedBy: SYSTEM_ACTOR.userId });
    expect(mails(ONE).map((m) => m.body)).toEqual(tab.mails);
    expect(rows("audit_log").filter((l) => l.action === "bonus_claim.submitted" && l.entityId === step2(ONE)[0].id).map((l) => l.details)).toEqual([{ caseId: ONE, step: 2, auto: true }]);
    expect(noteSavedText(res.ok ? res.goals : null)).toEqual({ text: "Anteckningen är sparad. 1 delmål är uppnått. Steg 2 är skickat till kommunen.", tone: "ok" });
  });

  it("inget dubbelt anspråk: två delmål för steg 2 i samma anteckning, en anteckning till och jobbet ger ett anspråk och ett mejl", async () => {
    const res = await run(caseNoteSave, note({ caseId: ONE, occurredOn: "2027-01-26", achievedGoalIds: [G(19), G(22)] }), amira());
    expect(res).toMatchObject({ ok: true, goals: { achieved: [G(19), G(22)], failed: [], sent: [2] } });
    expect(step2(ONE)).toHaveLength(1);
    expect(mails(ONE)).toHaveLength(1);
    expect(await run(caseNoteSave, note({ caseId: ONE, occurredOn: "2027-01-28", achievedGoalIds: [G(6)] }), amira())).toMatchObject({ ok: true, goals: { achieved: [G(6)], sent: [] } });
    await ensureBonusClaims(rt.ctxFor(SYSTEM_ACTOR), { floor: null });
    expect(step2(ONE)).toHaveLength(1);
    expect(mails(ONE)).toHaveLength(1);
    expect(rows("audit_log").filter((l) => l.action === "bonus_claim.submitted" && l.entityId === step2(ONE)[0].id)).toHaveLength(1);
  });
});

describe("dialogen Skriv anteckning", () => {
  it("valet Uppnådda delmål: bara när den som skriver får markera, delmål som inte redan är uppnådda – ett inaktiverat bara när det redan tränas", async () => {
    expect(await run(goalSetActive, { id: G(13), active: false }, johan())).toMatchObject({ ok: true });
    const v = await q(caseGoals, { caseId: NADIA }, amira());
    const ids = achievableGoals(v).flatMap((a) => a.goals.map((g) => g.id));
    expect(ids).not.toContain(G(20)); // uppnått
    expect(ids).not.toContain(G(11)); // uppnått
    expect(ids).not.toContain(G(13)); // inaktiverat, inte påbörjat
    expect(ids).toContain(G(5)); // tränas – kan bli uppnått
    // Samma urval som Markera uppnått på fliken Delmål: aktiva och inaktiverade som tränas, utom de uppnådda.
    const state = new Map(rows("case_progress_goals").filter((r) => r.caseId === NADIA).map((r) => [r.goalId, r.status]));
    const expected = rows("progress_goals").filter((g) => g.contractId === "c-bot" && state.get(g.id) !== "achieved" && (g.active || state.get(g.id) === "training")).map((g) => g.id);
    expect([...ids].sort()).toEqual(expected.sort());
    expect(achievableGoals(await q(caseGoals, { caseId: NADIA }, dormantSupervisor()))).toEqual([]);
    expect(achievableGoals(await q(caseGoals, { caseId: NOT_STARTED }, as("u-sofia", "coach")))).toEqual([]);
    expect(achievableGoals({ on: false } satisfies CaseGoalsView)).toEqual([]);
    expect(achievableGoals(undefined)).toEqual([]);
  });

  it("ett delmål som tränas och sedan inaktiveras står kvar i valet – och blir Uppnått från anteckningen, som från fliken Delmål", async () => {
    expect(caseRow(NADIA, 5)).toMatchObject({ status: "training", source: "auto" });
    expect(await run(goalSetActive, { id: G(5), active: false }, johan())).toMatchObject({ ok: true });
    const v = await q(caseGoals, { caseId: NADIA }, amira());
    const area = achievableGoals(v).find((a) => a.goals.some((g) => g.id === G(5)));
    // active: true – valet (GoalPicker) visar annars inte ett inaktiverat delmål som inte redan är valt.
    expect(area?.goals.find((g) => g.id === G(5))).toEqual({ id: G(5), label: LABEL(5), active: true });
    const res = await run(caseNoteSave, note({ achievedGoalIds: [G(5)] }), amira());
    expect(res).toMatchObject({ ok: true, goals: { achieved: [G(5)], failed: [] } });
    expect(caseRow(NADIA, 5)).toMatchObject({ status: "achieved", source: "manual", evidenceKind: "case_note" });
  });

  it("startdatumet efter i dag: inget val av delmål (anteckningen kan inte ha ett senare datum)", async () => {
    const v = await q(caseGoals, { caseId: NADIA }, amira());
    if (!v.on) throw new Error("delmålen saknas");
    expect(achievableGoals(v).length).toBeGreaterThan(0);
    expect(achievableGoals({ ...v, minDate: v.today })).not.toEqual([]);
    expect(achievableGoals({ ...v, minDate: "2027-02-02" })).toEqual([]);
  });

  it("datumet med valda delmål prövas innan något sparas: inte före insatsens start – utan delmål gäller bara anteckningens regler", async () => {
    const v = await q(caseGoals, { caseId: NADIA }, amira());
    expect(noteGoalsDateProblem("2026-12-10", [G(7)], v)).toBe("Datumet kan inte vara före startdatumet 14 dec 2026.");
    expect(noteGoalsDateProblem("2026-12-14", [G(7)], v)).toBeNull();
    expect(noteGoalsDateProblem("2027-02-01", [G(7)], v)).toBeNull();
    expect(noteGoalsDateProblem("2026-12-10", [], v)).toBeNull();
    expect(noteGoalsDateProblem("2026-12-10", [G(7)], undefined)).toBeNull();
    expect(noteGoalsDateProblem("2026-12-10", [G(7)], { on: false })).toBeNull();
  });

  it("kvittensen: sparad, uppnådda, förslaget – och varför ett delmål inte markerades", () => {
    expect(noteSavedText(null)).toEqual({ text: "Anteckningen är sparad.", tone: "ok" });
    expect(noteSavedText({ achieved: ["a", "b"], failed: [], suggested: 1, sent: [] })).toEqual({
      text: "Anteckningen är sparad. 2 delmål är uppnådda. Ett nytt förslag finns under Progression och resultat.", tone: "ok",
    });
    expect(noteSavedText({ achieved: [], failed: [{ goalId: "x", label: "Har ett uppdaterat CV", text: "Delmålet är redan uppnått." }, { goalId: "y", label: null, text: "Delmålet finns inte i ärendets avtal." }], suggested: 0, sent: [] })).toEqual({
      text: "Anteckningen är sparad. Har ett uppdaterat CV: Delmålet är redan uppnått. Ett delmål: Delmålet finns inte i ärendets avtal.", tone: "error",
    });
  });
});

describe("en anteckning som är underlag tas bort", () => {
  it("fliken Delmål räknas om (DELMAL) och visar inte längre anteckningen som underlag – delmålet står kvar som Uppnått", async () => {
    expect(caseNoteRemove.invalidates).toContain("delmal.");
    const res = await run(caseNoteSave, note({ achievedGoalIds: [G(7)] }), amira());
    if (!res.ok) throw new Error(res.message);
    const goal7 = async () => {
      const v = await q(caseGoals, { caseId: NADIA }, amira());
      return v.on ? v.areas.flatMap((a) => a.goals).find((g) => g.goalId === G(7)) : null;
    };
    expect(await goal7()).toMatchObject({ state: "achieved", evidenceLabel: "Anteckning 29 jan 2027" });
    expect(await run(caseNoteRemove, { caseId: NADIA, noteId: res.noteId }, amira())).toMatchObject({ ok: true });
    expect(await goal7()).toMatchObject({ state: "achieved", achievedOn: "2027-01-29", evidenceLabel: null });
    expect(caseRow(NADIA, 7)).toMatchObject({ status: "achieved", evidenceKind: "case_note", evidenceId: res.noteId });
  });
});

describe("ett fel efter att delmålet sparats", () => {
  it("loggraden misslyckas: delmålet är Uppnått – kvittensen säger det och Progression och resultat prövas med det", async () => {
    const orig = MemoryRepo.prototype.table;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Bara loggraden för Uppnått nekas – raden i case_progress_goals är redan skriven (ingen transaktion runt kommandot).
    MemoryRepo.prototype.table = function (this: MemoryRepo<never>, name: string) {
      const t = orig.call(this, name as never) as unknown as { insert: (r: { action?: string }) => Promise<unknown> };
      if (name !== "audit_log") return t as never;
      return { ...t, insert: async (r: { action?: string }) => {
        if (r.action === "case_progress_goal.achieved") throw new Error("audit");
        return t.insert(r);
      } } as never;
    } as typeof orig;
    try {
      const res = await run(caseNoteSave, note({ caseId: ONE, occurredOn: "2027-01-26", achievedGoalIds: [G(22)] }), amira());
      expect(res).toMatchObject({ ok: true, goals: { achieved: [G(22)], failed: [], sent: [2] } });
      expect(caseRow(ONE, 22)).toMatchObject({ status: "achieved", evidenceKind: "case_note", evidenceId: res.ok ? res.noteId : "" });
      expect(step2(ONE)).toHaveLength(1);
      expect(errors).toHaveBeenCalled();
    } finally {
      MemoryRepo.prototype.table = orig;
      errors.mockRestore();
    }
  });

  it("raden skrevs inte: kvittensen säger att delmålet inte kunde sparas", async () => {
    const orig = MemoryRepo.prototype.table;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    MemoryRepo.prototype.table = function (this: MemoryRepo<never>, name: string) {
      const t = orig.call(this, name as never) as unknown as { insert: (r: unknown) => Promise<unknown> };
      if (name !== "case_progress_goals") return t as never;
      return { ...t, insert: async () => {
        throw new Error("nekad");
      } } as never;
    } as typeof orig;
    try {
      const res = await run(caseNoteSave, note({ caseId: ONE, occurredOn: "2027-01-26", achievedGoalIds: [G(22)] }), amira());
      expect(res).toMatchObject({ ok: true, goals: { achieved: [], failed: [{ goalId: G(22), text: "Delmålet kunde inte sparas. Markera det på fliken Delmål." }], sent: [] } });
      expect(caseRow(ONE, 22)).toBeNull();
      expect(step2(ONE)).toEqual([]);
    } finally {
      MemoryRepo.prototype.table = orig;
      errors.mockRestore();
    }
  });
});
