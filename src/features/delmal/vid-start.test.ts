// Delmålen vid start (Karims beslut 2026-12-02): "Så fort vi har startat en deltagare, bocka i individuell plan och förbättrade
// handlingar direkt automatiskt. Det är det vi går igenom på det mötet." Genom samma execute() som appen och prototypen, mot
// testdatat i minnet (demoklockan måndag 1 februari 2027 kl. 09.12). Bara påhittade uppgifter.
//   Marias avrop em-101 accepteras med första möte i dag 10.00 och startas av huvudcoachen Amira. Testdatats avtal har
//   progression.goalsAchievedAtStart = startlistans 10 (Följer sin individuella plan), 20 (Har ett uppdaterat CV) och 21 (Har ett
//   personligt brev) – produktionens pg-c-bot-26 "Genomförd individuell plan" finns inte i testdatat.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import "@/api/handlers";
import type { Actor, Role } from "@/api/roles";
import { SYSTEM_ACTOR } from "@/api/roles";
import { ApiError } from "@/api/server";
import { BOTKYRKA_CONFIG, requireOperational, type OperationalConfig } from "@/core/config";
import { defaultGoalId, DEFAULT_PROGRESS_GOALS } from "@/core/progress-goals";
import { defaultWeekPlan } from "@/core/schedule";
import { listPersonas } from "@/data/actors";
import { MemoryRepo, MemoryStore, type MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type DemoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { POLICIES } from "@/data/policy";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { detailText } from "@/features/admin/audit-text";
import { bonusCard } from "@/features/bonus/api";
import { assessmentPage, checkinSave, type CheckInData } from "@/features/coach/api";
import { missingActivityText } from "@/core/step-activities";
import { kommunCase, kommunCaseList, kommunStart } from "@/features/kommun/api";
import { caseChangeStart, caseHistory, caseStart } from "@/features/arenden/api";
import { ensureStartGoals, START_GOALS_DEFERRED, START_GOALS_DONE, START_GOALS_PENDING, syncStartGoals } from "@/features/_shared/progress-goals";
import { caseGoals, goalAchieve, goalUndo } from "./api";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
let clock: DemoClock;
beforeEach(() => {
  clock = demoClock(DEMO_START);
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock });
});
afterEach(() => {
  vi.restoreAllMocks();
});
const as = (userId: string, role: Role): Actor => {
  const p = listPersonas(rt.raw()).find((x) => x.actor.userId === userId && x.actor.role === role);
  if (!p) throw new Error(`Ingen testperson ${userId}`);
  return p.actor;
};
const amira = () => as("u-amira", "coach");
const sara = () => as("u-sara", "samordnare");
const maria = () => as("k-maria", "kommun_handlaggare");
const lars = () => as("u-lars", "ekonom");
const rows = <N extends TableName>(name: N): Tables[N][] => rt.store.rows(name);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const q = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cmd = (def: { key: string }, input: unknown, actor: Actor): Promise<any> => rt.run("command", def.key, input, actor);
const system = () => rt.ctxFor(SYSTEM_ACTOR);

const G = (n: number) => defaultGoalId("c-bot", n);
const AT_START = [G(10), G(20), G(21)];
const FIRST_MEETING = "2027-02-01T10:00";
const PLAN = defaultWeekPlan(BOTKYRKA_CONFIG, FIRST_MEETING);
const mariaCase = () => rt.raw().get("inbound_emails", "em-101")!.caseId as string;
const goalRows = (caseId: string) => rows("case_progress_goals").filter((r) => r.caseId === caseId).sort((a, b) => (a.goalId < b.goalId ? -1 : 1));
const logsOf = (caseId: string, action: string) => rows("audit_log").filter((l) => l.action === action && (l.entityId === caseId || l.details.caseId === caseId));
/** Avtalets lista över delmål vid start ändras (som avtalsansvarig gör i produktionen med en manuell fil). */
const setAtStart = (ids: string[]) => {
  const c = rt.raw().get("contracts", "c-bot")!;
  const cfg = requireOperational(c.config);
  rt.store.updateRow("contracts", "c-bot", { config: { ...cfg, progression: { ...cfg.progression, goalsAchievedAtStart: ids } } as OperationalConfig });
};

/** Accepterar em-101 (Amira huvudcoach, första möte i dag 10.00, sex månader) och startar insatsen med startdatumet. */
async function startMaria(startDate = "2027-02-01") {
  const caseId = mariaCase();
  const acc = await cmd({ key: "arenden.caseAccept" }, { caseId, leadCoachId: "u-amira", firstMeetingAt: FIRST_MEETING, primaryArea: "G", vocationalTrack: "Lagerarbete", orderPeriodMonths: 6, team: [] }, sara());
  expect(acc.ok, acc.message).toBe(true);
  const res = await cmd(caseStart, { caseId, startDate, plan: PLAN }, amira());
  expect(res.ok, res.message).toBe(true);
  return caseId;
}

describe("Starta insatsen sätter avtalets delmål vid start (Karims beslut 2026-12-02)", () => {
  it("individuell plan, CV och personligt brev blir Uppnått automatiskt med startdatumet – systemet, källan auto, loggat med id:n", async () => {
    const caseId = await startMaria();
    expect(goalRows(caseId).map((r) => [r.goalId, r.status, r.source, r.achievedOn, r.setBy, r.evidenceKind, r.id])).toEqual(
      AT_START.map((g) => [g, "achieved", "auto", "2027-02-01", "system", null, `cpg-${caseId}-${g}`]),
    );
    // En loggrad per delmål: caseId, goalId, achievedOn, source auto, reason start – aldrig delmålets namn.
    const achieved = logsOf(caseId, "case_progress_goal.achieved");
    expect(achieved.map((l) => [l.entity, l.entityId, l.details])).toEqual(
      AT_START.map((g) => ["case_progress_goal", `cpg-${caseId}-${g}`, { caseId, goalId: g, achievedOn: "2027-02-01", source: "auto", reason: "start", from: "none" }]),
    );
    expect(logsOf(caseId, START_GOALS_DONE).map((l) => l.details)).toEqual([{ caseId, startDate: "2027-02-01", goalIds: AT_START, automatic: true }]);
    expect(logsOf(caseId, START_GOALS_DEFERRED)).toEqual([]);
    // Markeringen från Starta insatsen (innan ärendet startades): en rad, bara id och startdatum.
    expect(logsOf(caseId, START_GOALS_PENDING).map((l) => [l.entity, l.entityId, l.details])).toEqual([["case", caseId, { caseId, startDate: "2027-02-01" }]]);
    const text = JSON.stringify(rows("audit_log").filter((l) => l.details.caseId === caseId || l.entityId === caseId));
    for (const g of DEFAULT_PROGRESS_GOALS) expect(text).not.toContain(g.label);
    // Revisionsloggen i klarspråk: källan och orsaken.
    const lookups = { userName: () => null, caseNumber: () => "BOT-27-0050", kpiLabel: () => null, templateLabel: (k: string) => k };
    expect(detailText(achieved[0], lookups)).toBe("Delmål: pg-c-bot-10 · Uppnått: 1 feb 2027 · Källa: automatiskt (regeln) · Orsak: insatsen startade · Från: inte påbörjat");
  });

  it("Historik (chefen): raderna i klarspråk – inga koder och inga namn på delmål", async () => {
    const caseId = await startMaria();
    const h = await q(caseHistory, { caseId }, as("u-karin", "chef"));
    const rows = h!.log.filter((r) => /delmål/i.test(r.text));
    expect(rows.map((r) => [r.text, r.sub])).toEqual(expect.arrayContaining([
      ["Delmålen vid start sattes automatiskt", "3 delmål"], ["Delmål markerades som uppnått", "1 feb 2027, automatiskt när insatsen startade"],
    ]));
    const text = JSON.stringify(h);
    expect(text).not.toMatch(/case_progress_goal|case\.started|"start(_date)?"/);
    expect(h!.log.find((r) => r.text === "Insatsen startades")).toBeTruthy();
    for (const g of DEFAULT_PROGRESS_GOALS) expect(text).not.toContain(g.label);
  });

  it("deltagarkortet: Uppnått <datum> (automatiskt) med ikon – och coachen kan ångra eller ändra med det vanliga flödet", async () => {
    const caseId = await startMaria();
    const v = await q(caseGoals, { caseId }, amira());
    if (!v.on) throw new Error("inga delmål");
    const shown = v.areas.flatMap((a) => a.goals).filter((g) => AT_START.includes(g.goalId));
    expect(shown.map((g) => [g.goalId, g.state, g.stateText, g.icon, g.source])).toEqual(
      AT_START.map((g) => [g, "achieved", "Uppnått 1 feb 2027 (automatiskt)", "check-circle", "auto"]),
    );
    expect(v.canEdit).toBe(true);
    // Markera uppnått igen: redan uppnått.
    expect(await cmd(goalAchieve, { caseId, goalId: G(20), achievedOn: "2027-02-01", evidence: null }, amira())).toMatchObject({ ok: false, error: "already" });
    // Ångra till Tränar: i coachens namn och med källan manual (samma regel som databasens trigger för inloggade).
    expect(await cmd(goalUndo, { caseId, goalId: G(21), to: "training" }, amira())).toMatchObject({ ok: true });
    expect(goalRows(caseId).find((r) => r.goalId === G(21))).toMatchObject({ status: "training", source: "manual", setBy: "u-amira", achievedOn: null });
    expect(logsOf(caseId, "case_progress_goal.undone").map((l) => l.details)).toEqual([{ caseId, goalId: G(21), from: "achieved", to: "training", achievedOn: "2027-02-01", wasAuto: true }]);
    // Ångra till Inte påbörjat: raden tas bort.
    expect(await cmd(goalUndo, { caseId, goalId: G(10), to: "none" }, amira())).toMatchObject({ ok: true });
    expect(goalRows(caseId).some((r) => r.goalId === G(10))).toBe(false);
    // … och sedan Markera uppnått för hand – nu av en människa.
    expect(await cmd(goalAchieve, { caseId, goalId: G(21), achievedOn: "2027-02-01", evidence: null }, amira())).toMatchObject({ ok: true });
    expect(goalRows(caseId).find((r) => r.goalId === G(21))).toMatchObject({ status: "achieved", source: "manual", setBy: "u-amira" });
    const after = await q(caseGoals, { caseId }, amira());
    if (!after.on) throw new Error("inga delmål");
    expect(after.areas.flatMap((a) => a.goals).filter((g) => AT_START.includes(g.goalId)).map((g) => [g.goalId, g.stateText])).toEqual([
      [G(10), "Inte påbörjat"], [G(20), "Uppnått 1 feb 2027 (automatiskt)"], [G(21), "Uppnått 1 feb 2027"],
    ]);
  });

  it("idempotent: steget igen ändrar ingenting – inga nya rader och inga nya loggrader, och ett ångrat delmål sätts aldrig igen", async () => {
    const caseId = await startMaria();
    expect(await cmd(goalUndo, { caseId, goalId: G(21), to: "none" }, amira())).toMatchObject({ ok: true });
    const before = [JSON.stringify(goalRows(caseId)), rows("audit_log").length];
    for (const start of [true, false]) {
      expect(await syncStartGoals(system(), caseId, { start })).toMatchObject({ achieved: [], moved: [] });
    }
    expect(await ensureStartGoals(system())).toBe(0);
    expect([JSON.stringify(goalRows(caseId)), rows("audit_log").length]).toEqual(before);
    expect(goalRows(caseId).some((r) => r.goalId === G(21))).toBe(false);
  });

  it("Uppnått som redan finns rörs aldrig, Tränar blir Uppnått, okända och inaktiverade id:n hoppas över – bara id:t loggas", async () => {
    // Insatsen startas utan delmål vid start, sedan får ärendet lägen och avtalet en lista – och steget körs som vid start.
    setAtStart([]);
    const caseId = await startMaria();
    expect(goalRows(caseId)).toEqual([]);
    expect(await cmd(goalAchieve, { caseId, goalId: G(20), achievedOn: "2027-02-01", evidence: null }, amira())).toMatchObject({ ok: true });
    rt.store.insertRow("case_progress_goals", {
      id: `cpg-${caseId}-${G(21)}`, caseId, contractId: "c-bot", goalId: G(21), status: "training", source: "auto", achievedOn: null, evidenceKind: null, evidenceId: null,
      setBy: "system", setAt: "2027-02-01T09:00",
    });
    rt.store.updateRow("progress_goals", G(4), { active: false });
    setAtStart([G(10), G(20), G(21), "pg-annat-avtal-01", G(4)]);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const run = await syncStartGoals(system(), caseId, { start: true });
    expect(run).toMatchObject({ state: "done", achieved: [G(21), G(10)], kept: [G(20)], skipped: [{ goalId: "pg-annat-avtal-01", why: "unknown" }, { goalId: G(4), why: "inactive" }] });
    expect(goalRows(caseId).map((r) => [r.goalId, r.status, r.source, r.achievedOn, r.setBy])).toEqual([
      [G(10), "achieved", "auto", "2027-02-01", "system"], [G(20), "achieved", "manual", "2027-02-01", "u-amira"], [G(21), "achieved", "auto", "2027-02-01", "system"],
    ]);
    expect(goalRows(caseId).some((r) => r.goalId === G(4))).toBe(false);
    expect(logsOf(caseId, "case_progress_goal.achieved").filter((l) => l.details.reason === "start").map((l) => [l.details.goalId, l.details.from])).toEqual([[G(21), "training"], [G(10), "none"]]);
    expect(logsOf(caseId, START_GOALS_DONE).at(-1)?.details).toMatchObject({ goalIds: [G(10), G(21)], keptGoalIds: [G(20)], skippedGoalIds: [G(4), "pg-annat-avtal-01"].sort() });
    // Konsolen: bara id:n – aldrig delmålens namn.
    const logged = JSON.stringify(err.mock.calls);
    expect(logged).toContain("pg-annat-avtal-01");
    for (const g of DEFAULT_PROGRESS_GOALS) expect(logged).not.toContain(g.label);
  });

  it("utan lista i avtalet sätts inget, och ett avtal i utkast utan avsnittet validerar som förut", async () => {
    setAtStart([]);
    const caseId = await startMaria();
    expect(goalRows(caseId)).toEqual([]);
    expect(logsOf(caseId, START_GOALS_DONE)).toEqual([]);
    expect(logsOf(caseId, START_GOALS_PENDING)).toEqual([]);
  });
});

describe("Ett avbrutet steg vid start görs klart av jobbet (granskningen 2026-12-02)", () => {
  /** Alla tre delmålen Uppnått automatiskt med startdatumet, en rad case_progress_goal.achieved per delmål och exakt en start_done. */
  const expectDone = (caseId: string) => {
    expect(goalRows(caseId).map((r) => [r.goalId, r.status, r.source, r.achievedOn, r.setBy])).toEqual(AT_START.map((g) => [g, "achieved", "auto", "2027-02-01", "system"]));
    expect(logsOf(caseId, "case_progress_goal.achieved").map((l) => l.details.goalId).sort()).toEqual(AT_START);
    expect(logsOf(caseId, START_GOALS_DONE)).toHaveLength(1);
  };

  it("ett fel på en av raderna: starten står kvar, bara ett delmål hann sättas – jobbet sätter resten samma dag och skriver start_done en gång", async () => {
    const orig = MemoryStore.prototype.insertRow;
    let failed = false;
    const spy = vi.spyOn(MemoryStore.prototype, "insertRow").mockImplementation(function (this: MemoryStore<Tables>, name, row) {
      if (name === "case_progress_goals" && (row as Tables["case_progress_goals"]).goalId === G(20) && !failed) {
        failed = true;
        throw Object.assign(new Error("tillfälligt fel"), { code: "08006" });
      }
      return orig.call(this, name, row);
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const caseId = await startMaria();
    spy.mockRestore();
    expect(failed).toBe(true);
    // Insatsen är startad; steget avbröts efter det första delmålet – bara felets kod och ärendets id i konsolen.
    expect(rt.raw().get("cases", caseId)).toMatchObject({ status: "active", startDate: "2027-02-01" });
    expect(goalRows(caseId).map((r) => r.goalId)).toEqual([G(10)]);
    expect(logsOf(caseId, START_GOALS_DONE)).toEqual([]);
    expect(logsOf(caseId, START_GOALS_PENDING)).toHaveLength(1);
    expect(JSON.stringify(err.mock.calls)).toContain("08006");
    // Jobbet (var tionde minut) gör klart det som fattas – samma dag.
    clock.set("2027-02-01T09:20");
    expect(await ensureStartGoals(system())).toBe(1);
    expectDone(caseId);
    expect(logsOf(caseId, START_GOALS_DONE)[0].details).toMatchObject({ goalIds: [G(20), G(21)], keptGoalIds: [G(10)] });
    // Sedan ändras ingenting mer – inte heller nästa dag.
    const before = [JSON.stringify(goalRows(caseId)), rows("audit_log").length];
    expect(await ensureStartGoals(system())).toBe(0);
    clock.set("2027-02-02T12:00");
    expect(await ensureStartGoals(system())).toBe(0);
    expect([JSON.stringify(goalRows(caseId)), rows("audit_log").length]).toEqual(before);
  });

  it("kunde markeringen före starten inte skrivas skriver steget den själv innan något sätts – jobbet gör ändå klart ett avbrutet steg", async () => {
    const orig = MemoryStore.prototype.insertRow;
    let markFailed = false;
    let rowFailed = false;
    const spy = vi.spyOn(MemoryStore.prototype, "insertRow").mockImplementation(function (this: MemoryStore<Tables>, name, row) {
      if (name === "audit_log" && (row as Tables["audit_log"]).action === START_GOALS_PENDING && !markFailed) {
        markFailed = true;
        throw new Error("tillfälligt fel");
      }
      if (name === "case_progress_goals" && (row as Tables["case_progress_goals"]).goalId === G(21) && !rowFailed) {
        rowFailed = true;
        throw new Error("tillfälligt fel");
      }
      return orig.call(this, name, row);
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const caseId = await startMaria();
    spy.mockRestore();
    expect([markFailed, rowFailed]).toEqual([true, true]);
    expect(goalRows(caseId).map((r) => r.goalId)).toEqual([G(10), G(20)]);
    expect(logsOf(caseId, START_GOALS_PENDING)).toHaveLength(1);
    clock.set("2027-02-01T09:20");
    expect(await ensureStartGoals(system())).toBe(1);
    expectDone(caseId);
  });

  it("ett avbrott mellan starten och steget (ärendet är startat, steget kördes aldrig): markeringen från före starten låter jobbet göra steget", async () => {
    const caseId = mariaCase();
    const acc = await cmd({ key: "arenden.caseAccept" }, { caseId, leadCoachId: "u-amira", firstMeetingAt: FIRST_MEETING, primaryArea: "G", vocationalTrack: "Lagerarbete", orderPeriodMonths: 6, team: [] }, sara());
    expect(acc.ok, acc.message).toBe(true);
    // Loggraden om starten kastar – efter att ärendet startats och innan steget hinner köras (som en process som avbryts).
    const orig = MemoryStore.prototype.insertRow;
    const spy = vi.spyOn(MemoryStore.prototype, "insertRow").mockImplementation(function (this: MemoryStore<Tables>, name, row) {
      if (name === "audit_log" && (row as Tables["audit_log"]).action === "case.started") throw new Error("avbrott");
      return orig.call(this, name, row);
    });
    await expect(cmd(caseStart, { caseId, startDate: "2027-02-01", plan: PLAN }, amira())).rejects.toThrow();
    spy.mockRestore();
    expect(rt.raw().get("cases", caseId)).toMatchObject({ status: "active", startDate: "2027-02-01" });
    expect(goalRows(caseId)).toEqual([]);
    expect(logsOf(caseId, START_GOALS_PENDING).map((l) => l.details)).toEqual([{ caseId, startDate: "2027-02-01" }]);
    clock.set("2027-02-01T09:20");
    expect(await ensureStartGoals(system())).toBe(1);
    expectDone(caseId);
    expect(await ensureStartGoals(system())).toBe(0);
    // Historik (chefen): markeringen syns inte när steget är gjort.
    const h = await q(caseHistory, { caseId }, as("u-karin", "chef"));
    expect(h!.log.some((r) => r.text === "Delmålen vid start ska sättas automatiskt")).toBe(false);
    expect(h!.log.some((r) => r.text === "Delmålen vid start sattes automatiskt")).toBe(true);
  });

  it("en markering på ett ärende som sedan inte startade gör ingenting", async () => {
    const caseId = mariaCase();
    const acc = await cmd({ key: "arenden.caseAccept" }, { caseId, leadCoachId: "u-amira", firstMeetingAt: FIRST_MEETING, primaryArea: "G", vocationalTrack: "Lagerarbete", orderPeriodMonths: 6, team: [] }, sara());
    expect(acc.ok, acc.message).toBe(true);
    // Ärendet kan inte startas (skrivningen av ärendet nekas) – tillfällena tas bort igen, markeringen står kvar.
    const orig = MemoryStore.prototype.updateRow;
    const spy = vi.spyOn(MemoryStore.prototype, "updateRow").mockImplementation(function (this: MemoryStore<Tables>, name, id, patch) {
      if (name === "cases" && id === caseId && (patch as Partial<Tables["cases"]>).status === "active") throw new Error("nekad");
      return orig.call(this, name, id, patch);
    });
    await expect(cmd(caseStart, { caseId, startDate: "2027-02-01", plan: PLAN }, amira())).rejects.toThrow();
    spy.mockRestore();
    expect(rt.raw().get("cases", caseId)).toMatchObject({ status: "confirmed" });
    expect(logsOf(caseId, START_GOALS_PENDING)).toHaveLength(1);
    expect(await ensureStartGoals(system())).toBe(0);
    expect(await syncStartGoals(system(), caseId)).toMatchObject({ state: "off" });
    expect(goalRows(caseId)).toEqual([]);
  });
});

describe("Ändra startdatum: raderna som sattes vid start följer det nya datumet", () => {
  it("en ändring flyttar bara raderna som sattes automatiskt – aldrig det som coachen ändrat, och ett ångrat delmål kommer inte tillbaka", async () => {
    const caseId = await startMaria();
    // Coachen ångrar personligt brev (Tränar, i eget namn) och markerar branschintroduktion uppnådd för hand.
    expect(await cmd(goalUndo, { caseId, goalId: G(21), to: "training" }, amira())).toMatchObject({ ok: true });
    expect(await cmd(goalAchieve, { caseId, goalId: G(4), achievedOn: "2027-02-01", evidence: null }, amira())).toMatchObject({ ok: true });
    clock.set("2027-02-05T10:00");
    const res = await cmd(caseChangeStart, { caseId, startDate: "2027-02-03", expectedStartDate: "2027-02-01", motivation: "Deltagaren kunde inte komma första dagarna." }, amira());
    expect(res.ok, res.message).toBe(true);
    expect(goalRows(caseId).map((r) => [r.goalId, r.status, r.source, r.achievedOn])).toEqual([
      [G(4), "achieved", "manual", "2027-02-01"], [G(10), "achieved", "auto", "2027-02-03"], [G(20), "achieved", "auto", "2027-02-03"], [G(21), "training", "manual", null],
    ]);
    expect(logsOf(caseId, "case_progress_goal.moved").map((l) => l.details)).toEqual([G(10), G(20)].map((goalId) => ({
      caseId, goalId, previousOn: "2027-02-01", achievedOn: "2027-02-03", source: "auto", reason: "start_date",
    })));
    expect(logsOf(caseId, "case.start_date_changed").at(-1)?.details).toMatchObject({ movedGoalIds: [G(10), G(20)] });
    expect(logsOf(caseId, "case.start_date_changed").at(-1)?.details).not.toHaveProperty("goalsDeferred");
  });

  it("ett nytt startdatum efter i dag: flytten väntar till dagen – aldrig ett datum i framtiden – och jobbet gör den när dagen kommer", async () => {
    const caseId = await startMaria();
    const res = await cmd(caseChangeStart, { caseId, startDate: "2027-02-03", expectedStartDate: "2027-02-01", motivation: "Deltagaren börjar på onsdag i stället." }, amira());
    expect(res.ok, res.message).toBe(true);
    // I dag är 1 februari: raderna står kvar på 1 februari (före det nya startdatumet räknas de inte mot punkterna än).
    expect(goalRows(caseId).map((r) => r.achievedOn)).toEqual(["2027-02-01", "2027-02-01", "2027-02-01"]);
    expect(logsOf(caseId, START_GOALS_DEFERRED).map((l) => l.details)).toEqual([{ caseId, startDate: "2027-02-03" }]);
    expect(logsOf(caseId, "case.start_date_changed").at(-1)?.details).toMatchObject({ goalsDeferred: true });
    clock.set("2027-02-02T23:00");
    expect(await ensureStartGoals(system())).toBe(0);
    clock.set("2027-02-03T00:05");
    expect(await ensureStartGoals(system())).toBe(1);
    expect(goalRows(caseId).map((r) => [r.goalId, r.achievedOn, r.source])).toEqual(AT_START.map((g) => [g, "2027-02-03", "auto"]));
    expect(await ensureStartGoals(system())).toBe(0);
    // Avtalets delmål sattes en gång – flytten satte inga nya.
    expect(logsOf(caseId, "case_progress_goal.achieved")).toHaveLength(3);
  });
});

describe("Startdatum efter i dag: steget väntar till startdatumet", () => {
  it("starta med ett startdatum i morgon: inget sätts i dag, jobbet sätter delmålen med startdatumet när dagen kommer – en gång", async () => {
    const caseId = await startMaria("2027-02-02");
    expect(rt.raw().get("cases", caseId)).toMatchObject({ status: "active", startDate: "2027-02-02" });
    expect(goalRows(caseId)).toEqual([]);
    expect(logsOf(caseId, START_GOALS_DEFERRED).map((l) => l.details)).toEqual([{ caseId, startDate: "2027-02-02" }]);
    expect(await ensureStartGoals(system())).toBe(0);
    clock.set("2027-02-02T08:30");
    expect(await ensureStartGoals(system())).toBe(1);
    expect(goalRows(caseId).map((r) => [r.goalId, r.status, r.source, r.achievedOn])).toEqual(AT_START.map((g) => [g, "achieved", "auto", "2027-02-02"]));
    expect(logsOf(caseId, START_GOALS_DONE)).toHaveLength(1);
    expect(await ensureStartGoals(system())).toBe(0);
    expect(logsOf(caseId, "case_progress_goal.achieved")).toHaveLength(3);
  });

  it("minnesläget kör steget en gång per dag (efter 08.00), som rapportjobbet var tionde minut", async () => {
    const caseId = await startMaria("2027-02-02");
    clock.set("2027-02-02T09:00");
    await rt.ensureScheduledReports();
    expect(goalRows(caseId).map((r) => r.achievedOn)).toEqual(["2027-02-02", "2027-02-02", "2027-02-02"]);
  });

  it("en uppskjuten start som flyttas till i dag sätter delmålen direkt med det nya startdatumet", async () => {
    const caseId = await startMaria("2027-02-03");
    expect(goalRows(caseId)).toEqual([]);
    const res = await cmd(caseChangeStart, { caseId, startDate: "2027-02-01", expectedStartDate: "2027-02-03", motivation: "Deltagaren kom redan på måndagen." }, amira());
    expect(res.ok, res.message).toBe(true);
    expect(goalRows(caseId).map((r) => [r.goalId, r.achievedOn, r.source])).toEqual(AT_START.map((g) => [g, "2027-02-01", "auto"]));
    expect(logsOf(caseId, "case.start_date_changed").at(-1)?.details).toMatchObject({ achievedGoalIds: AT_START });
    expect(logsOf(caseId, START_GOALS_DONE)).toHaveLength(1);
  });

  it("ärenden som startade före beslutet får aldrig delmålen i efterhand av jobbet", async () => {
    // Testdatat: pågående ärenden utan rad om uppskjuten start.
    const before = rows("case_progress_goals").length;
    for (const at of ["2027-02-01T12:00", "2027-02-02T12:00", "2027-02-15T12:00"]) {
      clock.set(at);
      expect(await ensureStartGoals(system())).toBe(0);
    }
    expect(rows("case_progress_goals")).toHaveLength(before);
  });
});

describe("Progression och resultat: delmålen vid start räknas när aktiviteten är ikryssad – bara ett förslag, aldrig skickat eller fakturerat", () => {
  /** Allt som rör fakturering och utskick – oförändrat av starten. */
  const billing = () => JSON.stringify([rows("invoice_drafts"), rows("invoice_lines"), rows("billing_runs"), rows("billing_week_approvals"), rows("invoice_credits")]);
  /**
   * Aktiviteter före progressionsersättning (Karims beslut 2026-12-02): en punkt räknas först när en av punktens aktiviteter är
   * ikryssad i en godkänd mötesrapport – också när delmålen sattes vid start.
   */
  const approveMeeting = async (caseId: string, activitiesDone: string[]) => {
    const data: CheckInData = {
      heldOn: "2027-02-01", durationMin: 45, mode: "fysiskt", goalStatus: "yes", nextGoal: "Skicka två ansökningar", phase: 1, activitiesDone,
      employerContacts: { count: "0", types: [] }, overallStatus: "green", obstacles: [], note: "Första mötet: planen och CV:t gicks igenom.",
    };
    const res = await cmd(checkinSave, { caseId, data, approve: true }, amira());
    expect(res.ok, res.message ?? res.error).toBe(true);
  };

  it("testdatats avtal: individuell plan och ansökningshandlingar (två delmål) är uppfyllda när aktiviteterna är ikryssade – inget förslag till steg 1 än", async () => {
    const before = billing();
    const caseId = await startMaria();
    const step1 = async () => {
      const v = await q(bonusCard, { caseId }, amira());
      if (!v.on) throw new Error("ingen Progression och resultat");
      return v.steps.find((s) => s.step === 1)!.items;
    };
    // Delmålen är uppnådda från start, men ingen godkänd mötesrapport har aktiviteterna: punkterna räknas inte än.
    expect((await step1()).map((x) => [x.label, x.fulfilled, x.missingActivity])).toEqual([
      ["Genomförd individuell plan", false, missingActivityText(["Kartläggning och individuell planering"])],
      ["Förbättrade ansökningshandlingar", false, missingActivityText(["CV och ansökningar"])],
      ["Genomförd branschintroduktion", false, null], ["Aktivt deltagande i arbetsgivarnära aktivitet", false, null],
    ]);
    await approveMeeting(caseId, ["Kartläggning och individuell planering", "CV och ansökningar"]);
    expect((await step1()).map((x) => [x.label, x.fulfilled])).toEqual([
      ["Genomförd individuell plan", true], ["Förbättrade ansökningshandlingar", true], ["Genomförd branschintroduktion", false], ["Aktivt deltagande i arbetsgivarnära aktivitet", false],
    ]);
    expect((await step1()).find((x) => x.label === "Förbättrade ansökningshandlingar")).toMatchObject({ need: 2, goals: ["Har ett uppdaterat CV", "Har ett personligt brev"] });
    // Steg 1 kräver också närvaron och två godkända månadsbedömningar: inget förslag, inget skickat, inget fakturerat.
    expect(rows("bonus_claims").filter((k) => k.caseId === caseId)).toEqual([]);
    expect(billing()).toBe(before);
  });

  it("ett delmål vid start som räknas mot steg 2 ger exakt ett förslag när aktiviteten är ikryssad – status suggested, aldrig skickat, inget belopp och ingen faktura", async () => {
    setAtStart([...AT_START, G(22)]); // Påbörjat praktik eller arbetsträning – punkten praktik i steg 2
    const before = billing();
    const caseId = await startMaria();
    // Utan Praktik/APL i en godkänd mötesrapport: inget förslag.
    expect(rows("bonus_claims").filter((k) => k.caseId === caseId)).toEqual([]);
    await approveMeeting(caseId, ["Praktik/APL"]);
    const claims = rows("bonus_claims").filter((k) => k.caseId === caseId);
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({
      step: 2, status: "suggested", source: "auto", reachedOn: "2027-02-01", submittedAt: null, submittedBy: null, customerDecision: null, decidedAt: null, amountOre: null,
      invoiceDraftId: null, snapshot: null, createdBy: "system",
    });
    expect(rows("bonus_claim_decisions").filter((d) => d.claimId === claims[0].id)).toEqual([]);
    // Inget till kommunen om förslaget: inget mejl om underlag att besluta om och ingen notis (skickas först när coachen skickar).
    expect(rows("outbound_messages").filter((m) => m.template === "bonusansprak" || /progression och resultat/i.test(`${m.subject ?? ""} ${m.body}`))).toEqual([]);
    expect(billing()).toBe(before);
    // Steget igen ger inget nytt förslag.
    await syncStartGoals(system(), caseId, { start: true });
    expect(rows("bonus_claims").filter((k) => k.caseId === caseId)).toHaveLength(1);
  });
});

describe("Månadsbedömningen och den interna månadsrapporten", () => {
  it("månadsbedömningen visar delmålen vid start som belägg märkta automatiskt – förifyllnaden är oförändrad (nivå 0)", async () => {
    const caseId = await startMaria();
    const page = await q(assessmentPage, { caseId, month: "2027-02" }, amira());
    if (page.kind !== "ok") throw new Error(`ingen sida: ${page.kind}`);
    const beredskap = page.areas.find((a) => a.key === "beredskap")!;
    expect(beredskap.achievedGoals).toEqual([
      { label: "Har ett uppdaterat CV", achievedOn: "2027-02-01", auto: true }, { label: "Har ett personligt brev", achievedOn: "2027-02-01", auto: true },
    ]);
    expect(page.areas.find((a) => a.key === "sjalvstandighet")!.achievedGoals).toEqual([{ label: "Följer sin individuella plan", achievedOn: "2027-02-01", auto: true }]);
    expect(page.areas.every((a) => a.level == null || a.level === 0)).toBe(true);
  });
});

describe("kommunen ser aldrig delmålen – inte heller de som sattes vid start", () => {
  it("portalens svar har inga delmål eller id:n, frågorna om delmål nekas och raderna läses inte (policyn – samma som RLS)", async () => {
    const caseId = await startMaria();
    const caseNumber = rt.raw().get("cases", caseId)!.caseNumber;
    const text = JSON.stringify([await q(kommunStart, {}, maria()), await q(kommunCaseList, {}, maria()), await q(kommunCase, { caseId }, maria())]);
    expect(text).toContain(caseNumber);
    for (const g of DEFAULT_PROGRESS_GOALS) expect(text).not.toContain(g.label);
    expect(text).not.toMatch(/pg-c-bot|progressGoal|goalsAchievedAtStart|delmål|automatiskt\)/i);
    await expect(q(caseGoals, { caseId }, maria())).rejects.toBeInstanceOf(ApiError);
    for (const a of [maria(), lars()]) {
      const repo = new MemoryRepo<Tables>(rt.store, a, POLICIES);
      expect(await repo.table("case_progress_goals").list({ caseId })).toEqual([]);
    }
  });
});
