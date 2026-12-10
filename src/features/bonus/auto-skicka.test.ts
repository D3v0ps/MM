// Progressionen skickas automatiskt (Karims beslut 2026-12-03, G och G2) mot testdatat i minnet (MemoryRuntime, samma hanterare och
// samma jobb som appen): "Coacher ska inte skicka anspråk. Vi ska skicka progression utan att dem godkänner dessa. Om coacherna har
// sagt att det är gjort så är det gjort." och "Nej, delmålet räcker". Bara påhittade uppgifter.
//   - ett uppnått delmål för steg 2 ger ett anspråk som skickas direkt – ingen mötesrapport, ingen aktivitet, ingen knapp
//   - jobbet skickar förslag som redan finns (steg 3 och 5 i BOT-26-0043, steg 1 i BOT-26-0002), steg 3 före steg 5
//   - idempotent och säkert mot samtidiga körningar: aldrig två inskickningar eller två mejl
//   - steg 4 och ett steg 2 från en händelse utan verifiering väntar på coachen – Spara skickar när inget saknas
//   - revisionsloggen har bara id:n, steget och auto; mejlet bara ärendenumret
//   - Skicka nekas med autoSubmit; utan nyckeln skickar coachen som förut
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import { SYSTEM_ACTOR, type Actor, type Role } from "@/api/roles";
import { AUTO_SUBMITTED_TEXT, GOAL_VERIFICATION } from "@/core/bonus";
import { goalsAchievedAtStart } from "@/core/config";
import { defaultGoalId } from "@/core/progress-goals";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { goalAchieve } from "@/features/delmal/api";
import { eventAdd } from "@/features/coach/api";
import { ekoRun } from "@/features/ekonomi/api";
import { bonusCard, bonusReview, bonusSave, bonusSubmit, bonusWithdraw } from "./api";
import { bonusSubmittedText, ensureBonusClaims } from "./ensure";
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
const claim = (id: string) => rows("bonus_claims").find((k) => k.id === id)!;
const amira = () => as("u-amira", "coach");
const erik = () => as("u-erik", "coach");
const sara = () => as("u-sara", "samordnare");
/** Jobbet (samma steg som src/server/jobs/reports.ts) – utan golv, som efter testdatats första dag. */
const job = () => ensureBonusClaims(rt.ctxFor(SYSTEM_ACTOR), { floor: null });
const mails = (caseId: string) => rows("outbound_messages").filter((m) => m.caseId === caseId && m.template === "bonusansprak");
const submittedLogs = (id: string) => rows("audit_log").filter((l) => l.action === "bonus_claim.submitted" && l.entityId === id);

/** BOT-26-0130 (Amira, start 11 dec 2026): inget anspråk för steg 2 och ingen mötesrapport med Praktik/APL. */
const ONE = "case-260130";
const PRAKTIK = defaultGoalId("c-bot", 22);
/** BOT-26-0043 (Erik): förslag till steg 3 (händelsens verifiering, datumet saknas) och steg 5. */
const S3 = "bonus-case-260043-3-1";
const S5 = "bonus-case-260043-5-1";
/** BOT-26-0002 (Erik): förslaget till steg 1. */
const STEP1 = "bonus-case-260002-1-1";
/** BOT-26-0008 (Amira): steg 4 som förslag – hållbart resultat kräver en ny verifiering. */
const S4 = "bonus-case-260008-4-1";

describe("ingen aktivitet krävs – delmålet räcker (G2)", () => {
  it("ett uppnått delmål för steg 2 ger ett anspråk som skickas direkt: verifieringen \"Delmål registrerat av coachen\", systemet skickar, kommunen får ett mejl med bara ärendenumret", async () => {
    // Inga ikryssade aktiviteter alls i ärendets mötesrapporter.
    for (const c of rows("check_ins").filter((x) => x.caseId === ONE)) rt.store.updateRow("check_ins", c.id, { activitiesDone: [] });
    expect(await run(goalAchieve, { caseId: ONE, goalId: PRAKTIK, achievedOn: "2027-01-26", evidence: null }, amira())).toMatchObject({ ok: true });
    const k = rows("bonus_claims").find((x) => x.caseId === ONE && x.step === 2)!;
    expect(k).toMatchObject({
      status: "submitted", source: "auto", outcomeEventId: null, reachedOn: "2027-01-26", verificationKind: GOAL_VERIFICATION, verificationOn: "2027-01-26",
      submittedBy: SYSTEM_ACTOR.userId, createdBy: SYSTEM_ACTOR.userId,
    });
    expect(k.submittedAt).toBe(rt.clock.now());
    // Underlaget är fryst av samma byggare som när coachen skickade: anspråkets id och steg, skickat av "Miljonmatch (automatiskt)".
    expect(k.snapshot).toMatchObject({ v: 1, claimId: k.id, step: 2, draft: false, sentByName: "Miljonmatch (automatiskt)", verification: { kind: GOAL_VERIFICATION, on: "2027-01-26" } });
    // Loggen: bara id:n, steget och auto.
    expect(submittedLogs(k.id).map((l) => l.details)).toEqual([{ caseId: ONE, step: 2, auto: true }]);
    // Mejlet: bara ärendenumret och en länk till portalen (CLAUDE.md punkt 9).
    const c = rows("cases").find((x) => x.id === ONE)!;
    expect(mails(ONE).map((m) => m.body)).toEqual([bonusSubmittedText(c.caseNumber)]);
    // Kortet: "Skickad till kommunen automatiskt" med ikonen och datumet.
    const v = await q(bonusCard, { caseId: ONE }, amira());
    if (!v.on) throw new Error("ingen Progression och resultat");
    expect(v.autoSubmit).toBe(true);
    expect(v.steps.find((s) => s.step === 2)).toMatchObject({ status: "submitted", statusText: AUTO_SUBMITTED_TEXT, icon: "send", submittedAt: k.submittedAt });
    const review = await q(bonusReview, { claimId: k.id }, amira());
    expect(review).toMatchObject({ autoSubmit: true, canAct: false, statusText: AUTO_SUBMITTED_TEXT, submitted: { auto: true } });
  });
});

describe("uppdelningen av delmålen (Karims beslut 2026-12-09): \"Räknas, ett kryss räcker\"", () => {
  const AI = (n: number) => defaultGoalId("c-bot", n);
  const POINT = "Genomförd teknisk kompetensutveckling";
  const steps = (caseId: string, step: number) => rows("bonus_claims").filter((x) => x.caseId === caseId && x.step === step);
  it("ett uppnått AI-delmål skickar steg 2 till kommunen en gång – fler delmål under punkten och jobbet ger aldrig ett andra anspråk eller mejl", async () => {
    expect(steps(ONE, 2)).toEqual([]);
    expect(await run(goalAchieve, { caseId: ONE, goalId: AI(36), achievedOn: "2027-01-20", evidence: null }, amira())).toMatchObject({ ok: true, suggested: 0, sent: [2] });
    const [k] = steps(ONE, 2);
    expect(k).toMatchObject({ status: "submitted", source: "auto", outcomeEventId: null, reachedOn: "2027-01-20", verificationKind: GOAL_VERIFICATION, submittedBy: SYSTEM_ACTOR.userId });
    // Kommunen får punkten – aldrig delmålet.
    expect(k.snapshot).toMatchObject({ items: [{ label: POINT, fulfilled: true }] });
    expect(JSON.stringify(k.snapshot)).not.toMatch(/AI: |CV med hjälp av AI|pg-c-bot-36/);
    // Fler delmål under punkten (också ett tidigare datum) och jobbet: samma anspråk, ett mejl, en inskickning.
    for (const [n, on] of [[37, "2027-01-22"], [41, "2027-01-18"], [27, "2027-01-25"]] as const) {
      expect(await run(goalAchieve, { caseId: ONE, goalId: AI(n), achievedOn: on, evidence: null }, amira()), String(n)).toMatchObject({ ok: true, suggested: 0, sent: [] });
    }
    await job();
    await job();
    expect(steps(ONE, 2).map((x) => [x.id, x.status, x.reachedOn])).toEqual([[k.id, "submitted", "2027-01-20"]]);
    expect(mails(ONE)).toHaveLength(1);
    expect(submittedLogs(k.id)).toHaveLength(1);
    expect(claim(k.id).snapshot).toEqual(k.snapshot);
    // Månadens faktura (bara ekonomen): steg 2 en gång, i månaden då det skickades – fler kryss ger ingen ny rad.
    const billing = await q(ekoRun, { month: k.submittedAt!.slice(0, 7) }, as("u-lars", "ekonom"));
    const caseNumber = rows("cases").find((x) => x.id === ONE)!.caseNumber;
    expect(billing.invoices.flatMap((x) => x.lines).filter((l) => l.caseNumber === caseNumber && l.bonusStep != null).map((l) => [l.lineKey, l.bonusStep, l.quantity])).toEqual([[k.id, 2, 1]]);
  });
  it("Uppnått på startdagen (Karims beslut 2026-12-09, \"Ja, det är OK\"): 36 med startdatumet skickar och fakturerar steg 2 med startdatumet – också när delmålen vid start räknar samma CV-arbete till steg 1", async () => {
    const start = rows("cases").find((x) => x.id === ONE)!.startDate!;
    expect(start).toBe("2026-12-11");
    // Delmålen vid start (Uppnått med startdatumet, som när insatsen startar) – bland dem CV:t, som räknas mot ansökningshandlingarna i steg 1.
    const atStart = goalsAchievedAtStart(rows("contracts").find((x) => x.id === "c-bot")!.config);
    expect(atStart).toContain(defaultGoalId("c-bot", 20));
    for (const goalId of atStart) expect(await run(goalAchieve, { caseId: ONE, goalId, achievedOn: start, evidence: null }, amira()), goalId).toMatchObject({ ok: true });
    expect(steps(ONE, 2)).toEqual([]);
    // CV med AI samma dag: steg 2 skickas direkt med startdatumet.
    expect(await run(goalAchieve, { caseId: ONE, goalId: AI(36), achievedOn: start, evidence: null }, amira())).toMatchObject({ ok: true, suggested: 0, sent: [2] });
    const [k] = steps(ONE, 2);
    expect(k).toMatchObject({ status: "submitted", source: "auto", reachedOn: start, verificationKind: GOAL_VERIFICATION, verificationOn: start, submittedBy: SYSTEM_ACTOR.userId });
    // Delmålen vid start räknas fortfarande mot ansökningshandlingarna i steg 1.
    const v = await q(bonusCard, { caseId: ONE }, amira());
    if (!v.on) throw new Error("ingen Progression och resultat");
    expect(v.steps.find((s) => s.step === 1)!.items.find((x) => x.key === "ansokningshandlingar")).toMatchObject({ fulfilled: true });
    // Fakturan (bara ekonomen): steg 2 en gång, i månaden då det skickades.
    const billing = await q(ekoRun, { month: k.submittedAt!.slice(0, 7) }, as("u-lars", "ekonom"));
    const caseNumber = rows("cases").find((x) => x.id === ONE)!.caseNumber;
    expect(billing.invoices.flatMap((x) => x.lines).filter((l) => l.caseNumber === caseNumber && l.bonusStep != null).map((l) => [l.lineKey, l.bonusStep, l.quantity])).toEqual([[k.id, 2, 1]]);
  });
  it("35 och 42 (AI-delmål utan punkt) och de andra nya delmålen utan punkt ger inget anspråk", async () => {
    for (const n of [29, 35, 42, 43, 64, 72]) {
      expect(await run(goalAchieve, { caseId: ONE, goalId: AI(n), achievedOn: "2027-01-20", evidence: null }, amira()), String(n)).toMatchObject({ ok: true, suggested: 0, sent: [] });
    }
    await job();
    expect(steps(ONE, 2)).toEqual([]);
    expect(mails(ONE)).toEqual([]);
  });
  it("50 och 63 räknas mot sina punkter i steg 1 men ger inget steg 1 ensamma – närvaron, bedömningarna och de andra punkterna krävs fortfarande", async () => {
    const before = steps(ONE, 1).length;
    for (const n of [50, 63]) expect(await run(goalAchieve, { caseId: ONE, goalId: AI(n), achievedOn: "2027-01-20", evidence: null }, amira()), String(n)).toMatchObject({ ok: true });
    await job();
    expect(steps(ONE, 1)).toHaveLength(before);
    expect(steps(ONE, 2)).toEqual([]);
    const v = await q(bonusCard, { caseId: ONE }, amira());
    if (!v.on) throw new Error("ingen Progression och resultat");
    const s1 = v.steps.find((s) => s.step === 1)!;
    expect(s1.items.filter((x) => x.fulfilled).map((x) => x.key)).toEqual(expect.arrayContaining(["branschintroduktion", "arbetsgivarnara"]));
    expect(s1.items.every((x) => x.fulfilled)).toBe(false);
  });
});

describe("jobbet skickar förslagen som reglerna tillåter, steg 1–5", () => {
  it("steg 3 före steg 5 i samma körning, steg 1 med närvaron och bedömningarna – steg 4 väntar på en ny verifiering", async () => {
    expect([claim(S3).status, claim(S5).status, claim(STEP1).status, claim(S4).status]).toEqual(["suggested", "suggested", "suggested", "suggested"]);
    const res = await job();
    expect(res.submitted.map((x) => x.id)).toEqual(expect.arrayContaining([S3, S5, STEP1]));
    expect(res.submitted.map((x) => x.id)).not.toContain(S4);
    // Steg 3: händelsens verifiering och dag. Steg 5: steg 3:s.
    const ev = rows("outcome_events").find((e) => e.id === claim(S3).outcomeEventId)!;
    expect(claim(S3)).toMatchObject({ status: "submitted", verificationKind: ev.verificationKind, verificationOn: ev.occurredOn, submittedBy: SYSTEM_ACTOR.userId });
    expect(claim(S5)).toMatchObject({ status: "submitted", verificationKind: ev.verificationKind, verificationOn: ev.occurredOn, submittedBy: SYSTEM_ACTOR.userId });
    expect(res.submitted.findIndex((x) => x.id === S3)).toBeLessThan(res.submitted.findIndex((x) => x.id === S5));
    expect(claim(STEP1)).toMatchObject({ status: "submitted", verificationKind: null, verificationOn: null });
    // Steg 4: ingenting hittas på – förslaget står kvar och granskningen säger vad som saknas.
    expect(claim(S4)).toMatchObject({ status: "suggested", verificationKind: null, submittedAt: null });
    const review = await q(bonusReview, { claimId: S4 }, amira());
    expect(review?.problems).toContain("Fyll i vilken verifiering som finns (till exempel anställningsavtal eller antagningsbesked).");
  });

  it("idempotent och säkert mot samtidiga körningar: aldrig två inskickningar, två loggrader eller två mejl", async () => {
    // Två körningar samtidigt (testdatat utan golv ger många förslag – händelserna i ärendena).
    const [a, b] = await Promise.all([job(), job()]);
    const ids = [...a.submitted, ...b.submitted].map((x) => x.id);
    expect(ids.filter((id) => id === S3)).toHaveLength(1);
    expect(new Set(ids).size).toBe(ids.length);
    // Ett steg 4 kan bli aktuellt först när steg 3 är skickat – nästa körning. Sedan ändrar en körning ingenting.
    for (let i = 0; i < 5; i++) {
      const more = await job();
      if (!more.created.length && !more.submitted.length) break;
    }
    expect(await job()).toMatchObject({ created: [], submitted: [] });
    const auto = rows("bonus_claims").filter((k) => k.submittedBy === SYSTEM_ACTOR.userId);
    expect(auto.length).toBeGreaterThan(3);
    for (const k of auto) expect(submittedLogs(k.id), k.id).toHaveLength(1);
    // Ett mejl per skickat anspråk – aldrig två.
    for (const caseId of new Set(auto.map((k) => k.caseId))) expect(mails(caseId), caseId).toHaveLength(auto.filter((k) => k.caseId === caseId).length);
  });

  it("steg 4: coachen fyller i den nya verifieringen och sparar – då skickar systemet direkt", async () => {
    const k = claim(S4);
    const save = (verificationOn: string) =>
      run(bonusSave, { claimId: S4, basis: "", reachedOn: k.reachedOn, verificationKind: "Arbetsgivarintyg", verificationOn, checklist: {} }, amira());
    // För tidigt daterad: sparas men skickas inte.
    expect(await save("2027-01-10")).toMatchObject({ ok: true, submitted: false });
    expect(claim(S4).status).toBe("suggested");
    expect(await save("2027-01-20")).toMatchObject({ ok: true, submitted: true, problems: [] });
    expect(claim(S4)).toMatchObject({ status: "submitted", verificationKind: "Arbetsgivarintyg", verificationOn: "2027-01-20", submittedBy: SYSTEM_ACTOR.userId });
    expect(submittedLogs(S4).map((l) => l.details)).toEqual([{ caseId: "case-260008", step: 4, auto: true }]);
  });

  it("steg 2 från en händelse utan verifiering: inget hittas på – coachen fyller i verifieringen, sedan skickas det", async () => {
    const ev = await run(eventAdd, { caseId: ONE, kind: "praktik_startad", occurredOn: "2027-01-20", actor: "Lagret i Tumba", verificationKind: null }, amira());
    if (!ev.ok) throw new Error(ev.error);
    await job();
    const k = rows("bonus_claims").find((x) => x.caseId === ONE && x.step === 2)!;
    expect(k).toMatchObject({ status: "suggested", outcomeEventId: ev.eventId, verificationKind: null });
    expect(mails(ONE)).toEqual([]);
    expect(await run(bonusSave, { claimId: k.id, basis: "", reachedOn: k.reachedOn, verificationKind: "Praktikavtal", verificationOn: "2027-01-19", checklist: {} }, amira()))
      .toMatchObject({ ok: true, submitted: true });
    expect(mails(ONE)).toHaveLength(1);
  });
});

describe("coachen skickar inte – Återta finns kvar", () => {
  it("Skicka nekas med autoSubmit; ett automatiskt skickat anspråk kan återtas av den som arbetar i ärendet", async () => {
    const k = claim(S3);
    const res = await run(bonusSubmit, { claimId: S3, basis: "", reachedOn: k.reachedOn, verificationKind: k.verificationKind, verificationOn: "2026-12-19", checklist: {} }, erik());
    expect(res).toMatchObject({ ok: false, error: "auto" });
    expect(claim(S3).status).toBe("suggested");
    await job();
    expect(claim(S3).status).toBe("submitted");
    // Återta: steg 5 som bygger på steg 3 följer med.
    expect(await run(bonusWithdraw, { claimId: S3 }, sara())).toMatchObject({ ok: true, withdrawn: 2 });
    expect([claim(S3).status, claim(S5).status]).toEqual(["withdrawn", "withdrawn"]);
    // Ett återtaget anspråk skickas aldrig igen av jobbet, och inget nytt förslag skapas för samma händelse.
    expect(await job()).toMatchObject({ submitted: [] });
  });

  it("utan autoSubmit i avtalet: som förut – inget skickas automatiskt och coachen skickar", async () => {
    const contract = rows("contracts").find((c) => c.id === "c-bot")!;
    const cfg = structuredClone(contract.config) as typeof contract.config & { bonus: Record<string, unknown> };
    delete cfg.bonus.autoSubmit;
    rt.store.updateRow("contracts", "c-bot", { config: cfg });
    expect(await job()).toMatchObject({ submitted: [] });
    expect(claim(S3).status).toBe("suggested");
    const k = claim(S3);
    expect(await run(bonusSubmit, { claimId: S3, basis: "", reachedOn: k.reachedOn, verificationKind: k.verificationKind, verificationOn: "2026-12-19", checklist: {} }, erik()))
      .toMatchObject({ ok: true });
    expect(claim(S3)).toMatchObject({ status: "submitted", submittedBy: "u-erik" });
  });
});
