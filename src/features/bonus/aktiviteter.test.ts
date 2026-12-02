// Aktiviteter före progressionsersättning (Karims beslut 2026-12-02) mot testdatat i minnet (MemoryRuntime, samma hanterare som appen):
// "aktiviteter måste vara ikryssat innan det ens är möjligt att begära progressionsersättning". Ett uppnått delmål ger inget förslag
// förrän aktiviteten är ikryssad i en godkänd mötesrapport; godkänns mötesrapporten prövas ärendet direkt. Ett förslag som inte
// uppfyller regeln står kvar, visar felet och kan inte skickas. Kortet visar aktiviteten som saknas – samma för chefen. Bara påhittade
// uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import type { Actor, Role } from "@/api/roles";
import { defaultGoalId } from "@/core/progress-goals";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { goalAchieve } from "@/features/delmal/api";
import { checkinSave, type CheckInData } from "@/features/coach/api";
import { STEP2_NO_ITEM_TEXT } from "@/core/bonus";
import { bonusCard, bonusCreate, bonusReview, bonusSubmit, type BonusCardView } from "./api";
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
const karin = () => as("u-karin", "chef");

/** BOT-26-0130 (Amira, start 11 dec 2026): ingen händelse för steg 2 och inga mötesrapporter med Praktik/APL ikryssad. */
const ONE = "case-260130";
/** BOT-26-0002 (Erik): förslaget till steg 1 i testdatat. */
const TWO = "case-260002";
const STEP1_CLAIM = "bonus-case-260002-1-1";
const PRAKTIK = defaultGoalId("c-bot", 22);
const MISSING_PRAKTIK = "Aktiviteten Praktik/APL är inte ikryssad i någon godkänd mötesrapport.";
const step = (v: BonusCardView, n: number) => (v.on ? v.steps.find((s) => s.step === n)! : null);
const meeting = (activitiesDone: string[]): CheckInData => ({
  heldOn: "2027-02-01", durationMin: 45, mode: "fysiskt", goalStatus: "yes", nextGoal: "Två dagar praktik i veckan", phase: 3, activitiesDone,
  employerContacts: { count: "1", types: ["praktikkontakt"] }, overallStatus: "green", obstacles: [], note: "Praktiken på lagret har börjat.",
});

describe("förslaget kommer först när aktiviteten är ikryssad i en godkänd mötesrapport", () => {
  it("ett uppnått delmål ger inget förslag – kortet visar aktiviteten som saknas; en godkänd mötesrapport med aktiviteten ger förslaget direkt", async () => {
    expect(rows("check_ins").some((c) => c.caseId === ONE && c.status === "approved" && c.activitiesDone.includes("Praktik/APL"))).toBe(false);
    expect(await run(goalAchieve, { caseId: ONE, goalId: PRAKTIK, achievedOn: "2027-01-26", evidence: null }, amira())).toMatchObject({ ok: true, suggested: 0 });
    expect(rows("bonus_claims").filter((k) => k.caseId === ONE && k.step === 2)).toEqual([]);
    const card = step(await q(bonusCard, { caseId: ONE }, amira()), 2)!;
    expect(card).toMatchObject({ status: "none", canCreate: false });
    expect(card.items.find((x) => x.key === "praktik")).toMatchObject({ fulfilled: false, goals: ["Påbörjat praktik eller arbetsträning"], missingActivity: MISSING_PRAKTIK });
    // Chefen läser samma punkter (läsläge) – mötesrapporterna läses med samma behörighet.
    expect(step(await q(bonusCard, { caseId: ONE }, karin()), 2)!.items).toEqual(card.items.map((x) => ({ ...x, options: x.options })));

    // Ett utkast räknas inte.
    const draft = await run(checkinSave, { caseId: ONE, data: meeting(["Praktik/APL"]) }, amira());
    expect(draft).toMatchObject({ ok: true });
    expect(rows("bonus_claims").filter((k) => k.caseId === ONE && k.step === 2)).toEqual([]);
    // Godkänd: ärendet prövas direkt – förslaget får dagen då aktiviteten kryssades i (mötet), inte delmålets dag.
    if (!draft.ok) throw new Error("utkastet");
    expect(await run(checkinSave, { caseId: ONE, checkInId: draft.checkInId, expectedVersion: draft.version, data: meeting(["Praktik/APL"]), approve: true }, amira())).toMatchObject({ ok: true });
    const claim = rows("bonus_claims").find((k) => k.caseId === ONE && k.step === 2)!;
    expect(claim).toMatchObject({ status: "suggested", source: "auto", outcomeEventId: null, reachedOn: "2027-02-01", createdBy: "system" });
    // Ett förslag från regeln har inga aktivitetsfel i granskningen (samma regel och samma datum).
    const review = await q(bonusReview, { claimId: claim.id }, amira());
    expect(review?.problems.filter((p) => p.startsWith("Aktiviteten") || p.startsWith("Ingen punkt"))).toEqual([]);
    expect(step(await q(bonusCard, { caseId: ONE }, amira()), 2)!.items.find((x) => x.key === "praktik")).toMatchObject({ fulfilled: true, missingActivity: null });
  });

  it("en godkänd mötesrapport utan aktiviteten ger inget förslag", async () => {
    expect(await run(goalAchieve, { caseId: ONE, goalId: PRAKTIK, achievedOn: "2027-01-26", evidence: null }, amira())).toMatchObject({ ok: true, suggested: 0 });
    expect(await run(checkinSave, { caseId: ONE, data: meeting(["CV och ansökningar"]), approve: true }, amira())).toMatchObject({ ok: true });
    expect(rows("bonus_claims").filter((k) => k.caseId === ONE && k.step === 2)).toEqual([]);
  });
});

describe("ett förslag som inte uppfyller regeln står kvar, visar felet och kan inte skickas", () => {
  it("steg 2 som coachen skapar själv (Skapa underlag – utan händelse) prövas som steg 2 från punkterna: utan uppfylld punkt kan det inte skickas", async () => {
    // Också ett anspråk som skapas på nytt efter ett avslaget eller återtaget anspråk från en händelse har ingen händelse
    // (bonus.skapa) – det kräver då en punkt i steg 2 med sin aktivitet (SPEC §13 fråga 42).
    const res = await run(bonusCreate, { caseId: ONE, step: 2 }, amira());
    if (!res.ok) throw new Error(res.error);
    expect(rows("bonus_claims").find((k) => k.id === res.claimId)).toMatchObject({ outcomeEventId: null, source: "manual" });
    expect((await q(bonusReview, { claimId: res.claimId }, amira()))?.problems).toContain(STEP2_NO_ITEM_TEXT);
  });

  it("steg 1 i BOT-26-0002: utan ikryssade aktiviteter – fyra felrader, Skicka nekas, anspråket ligger kvar som förslag", async () => {
    const ok = await q(bonusReview, { claimId: STEP1_CLAIM }, erik());
    expect(ok?.problems).toEqual([]);
    // Samma ärende utan ikryssade aktiviteter (som ett förslag från före beslutet).
    for (const c of rows("check_ins").filter((x) => x.caseId === TWO)) rt.store.updateRow("check_ins", c.id, { activitiesDone: [] });
    const review = await q(bonusReview, { claimId: STEP1_CLAIM }, erik());
    expect(review?.problems).toEqual([
      "Aktiviteten Kartläggning och individuell planering är inte ikryssad i någon godkänd mötesrapport.",
      "Aktiviteten CV och ansökningar är inte ikryssad i någon godkänd mötesrapport.",
      "Aktiviteten Yrkesförberedande träning är inte ikryssad i någon godkänd mötesrapport.",
      "Aktiviteten Studiebesök och arbetsplatsbesök eller Matchning mot arbetsgivare är inte ikryssad i någon godkänd mötesrapport.",
    ]);
    expect(review?.facts.stepItems.every((x) => !x.fulfilled && !!x.missingActivity)).toBe(true);
    const k = rows("bonus_claims").find((x) => x.id === STEP1_CLAIM)!;
    const res = await run(bonusSubmit, { claimId: k.id, basis: "", reachedOn: k.reachedOn, verificationKind: null, verificationOn: null, checklist: {} }, erik());
    expect(res).toMatchObject({ ok: false, error: "problems" });
    expect(!res.ok && res.message).toContain("Aktiviteten CV och ansökningar är inte ikryssad i någon godkänd mötesrapport.");
    expect(rows("bonus_claims").find((x) => x.id === STEP1_CLAIM)).toMatchObject({ status: "suggested", submittedAt: null, snapshot: null });
    // Inget mejl till kommunen.
    expect(rows("outbound_messages").filter((m) => m.caseId === TWO && m.template === "bonusansprak")).toEqual([]);
  });
});
