// Övrig avvikelse i månadsbedömningen (Karims beslut 2026-11-25) och personnummerkontrollen på avvikelsens textfält, mot testdatat i
// minnet (MemoryRuntime, samma hanterare som appen): en per ärende och månad, daterad i månaden, med i månadsrapportens avsnitt 6,
// låst med samma regler på sidan och i servern – också när beställarrapporten för månaden är lämnad. Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import type { Actor, Role } from "@/api/roles";
import { requireOperational } from "@/core/config";
import { DEVIATION_PNR_TEXT, OTHER_DEVIATION_LOCK_TEXT, otherDeviationId } from "@/core/deviations";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { monthlyPreview, type ReportDb, type ReportEnv } from "@/features/rapporter/model";
import { assessmentPage, checkinSave, deviationSave } from "./api";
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
const sara = () => as("u-sara", "samordnare");

/** Nadia (BOT-26-0143, Amiras deltagare): januaris månadsbedömning är ett utkast, månadsrapporten och beställarrapporten likaså. */
const NADIA = "case-260143";
const JAN = "2027-01";
const ID = otherDeviationId(NADIA, JAN);
const save = (description: string, month = JAN, actor = amira()) => run(deviationSave, { caseId: NADIA, month, data: { description } }, actor);
const lockOf = async (month: string) => {
  const v = await q(assessmentPage, { caseId: NADIA, month }, amira());
  if (v.kind !== "ok") throw new Error("sidan");
  return v.otherDeviation;
};
const reportDb = (): ReportDb =>
  Object.fromEntries(["cases", "activities", "attendance", "check_ins", "monthly_assessments", "monthly_plans", "outcome_events", "deviations", "tasks", "audit_log",
    "contract_deviations", "pulse_responses", "contract_areas", "profiles", "price_items", "reports", "case_area_changes", "first_meeting_no_shows", "persons"].map((n) => [n, [...rt.raw().all(n as TableName)]])) as unknown as ReportDb;
const reportEnv = (): ReportEnv => {
  const contract = rt.raw().get("contracts", "c-bot")!;
  return { cfg: requireOperational(contract.config), contract: { id: contract.id, startsOn: contract.startsOn, supplierName: "" }, now: rt.clock.now(), activityTypes: [] };
};
const janReport = () => rows("reports").find((r) => r.kind === "monthly" && r.caseId === NADIA && r.month === JAN)!;
const janSummary = () => rows("reports").find((r) => r.kind === "customer_summary" && r.month === JAN)!;

describe("Övrig avvikelse (coach.deviationSave med månad)", () => {
  it("en per ärende och månad, daterad månadens sista minut när månaden är slut – att spara igen ändrar samma", async () => {
    expect(await lockOf(JAN)).toEqual({ description: null, lock: null });
    expect(await save("Deltagaren vill inte ta del av tjänsten.")).toEqual({ ok: true, deviationId: ID });
    expect(rows("deviations").find((d) => d.id === ID)).toEqual({
      id: ID, caseId: NADIA, createdAt: "2027-01-31T23:59", description: "Deltagaren vill inte ta del av tjänsten.", assessment: "", action: "", ownerId: null, followUpOn: null,
      needsCustomerDecision: false, followUpMeetingAt: null, status: "open", checkInId: null, kind: "other",
    });
    expect(await save("  Deltagaren vill inte delta längre.  ")).toEqual({ ok: true, deviationId: ID });
    expect(rows("deviations").filter((d) => d.id.startsWith("dev-ovrig-"))).toHaveLength(1);
    expect(rows("deviations").find((d) => d.id === ID)).toMatchObject({ description: "Deltagaren vill inte delta längre.", createdAt: "2027-01-31T23:59" });
    expect(await lockOf(JAN)).toEqual({ description: "Deltagaren vill inte delta längre.", lock: null });
    // Revisionsloggen: id:n, typen och månaden – aldrig texten.
    const logs = rows("audit_log").filter((l) => l.action === "deviation.saved" && l.entityId === ID);
    expect(logs.map((l) => l.details)).toEqual([0, 1].map(() => ({ caseId: NADIA, status: "open", kind: "other", month: JAN })));
    expect(JSON.stringify(logs)).not.toContain("delta");
    // Den kommer med i månadsrapportens avsnitt 6.
    const m = monthlyPreview(reportDb(), NADIA, JAN, reportEnv())!;
    expect(m.deviations.items.map((x) => x.description)).toContain("Deltagaren vill inte delta längre.");
  });

  it("i en pågående månad: daterad nu", async () => {
    // Februaris bedömning finns (utkast) – annars är månaden låst.
    rt.store.insertRow("monthly_assessments", { ...rows("monthly_assessments").find((x) => x.caseId === NADIA && x.month === JAN)!, id: "ma-t-feb", month: "2027-02", status: "draft", decidedAt: null, decidedBy: null });
    expect(await save("Deltagaren har flyttat.", "2027-02")).toMatchObject({ ok: true });
    // Kommandots tid (demoklockan går en minut per kommando) – samma som revisionsloggens.
    const id = otherDeviationId(NADIA, "2027-02");
    const log = rows("audit_log").find((l) => l.action === "deviation.saved" && l.entityId === id)!;
    expect(rows("deviations").find((d) => d.id === id)?.createdAt).toBe(log.occurredAt);
    expect(log.occurredAt.startsWith("2027-02-01T")).toBe(true);
  });

  it("beskrivningen krävs och får inte innehålla personnummer", async () => {
    expect(await save("   ")).toMatchObject({ ok: false, error: "empty" });
    expect(await save("Gäller 850101-1234")).toEqual({ ok: false, error: "pnr", message: DEVIATION_PNR_TEXT });
    expect(rows("deviations").some((d) => d.id === ID)).toBe(false);
  });

  it("låst: månaden har inte börjat, ingen månadsbedömning, godkänd bedömning – samma regler på sidan och i servern", async () => {
    const cases: [string, keyof typeof OTHER_DEVIATION_LOCK_TEXT][] = [["2027-03", "not_begun"], ["2027-02", "no_assessment"], ["2026-12", "approved"]];
    for (const [month, lock] of cases) {
      expect(await save("Text", month), month).toEqual({ ok: false, error: "locked", message: OTHER_DEVIATION_LOCK_TEXT[lock] });
      expect((await lockOf(month)).lock, month).toBe(lock);
    }
    expect(rows("deviations").some((d) => d.id.startsWith("dev-ovrig-"))).toBe(false);
  });

  it("låst: månadsrapporten lämnad, månadsbedömningen godkänd eller beställarrapporten för månaden lämnad", async () => {
    expect(await save("Deltagaren vill inte ta del av tjänsten.")).toMatchObject({ ok: true });
    // Beställarrapporten för januari lämnas till kommunen.
    const sum = janSummary();
    rt.store.updateRow("reports", sum.id, { status: "delivered", deliveredAt: "2027-02-01T09:00" });
    expect(await lockOf(JAN)).toEqual({ description: "Deltagaren vill inte ta del av tjänsten.", lock: "summary_delivered" });
    expect(await save("Annan text")).toEqual({ ok: false, error: "locked", message: OTHER_DEVIATION_LOCK_TEXT.summary_delivered });
    rt.store.updateRow("reports", sum.id, { status: "draft", deliveredAt: null });
    // Månadsrapporten lämnas.
    const rep = janReport();
    rt.store.updateRow("reports", rep.id, { status: "delivered", deliveredAt: "2027-02-01T09:00" });
    expect((await lockOf(JAN)).lock).toBe("report_delivered");
    expect(await save("Annan text")).toMatchObject({ ok: false, error: "locked" });
    rt.store.updateRow("reports", rep.id, { status: "opened", deliveredAt: "2027-02-01T09:00" });
    expect((await lockOf(JAN)).lock).toBe("report_delivered");
    rt.store.updateRow("reports", rep.id, { status: "draft", deliveredAt: null });
    // Bedömningen godkänns.
    const ma = rows("monthly_assessments").find((x) => x.caseId === NADIA && x.month === JAN)!;
    rt.store.updateRow("monthly_assessments", ma.id, { status: "approved" });
    expect((await lockOf(JAN)).lock).toBe("approved");
    expect(rows("deviations").find((d) => d.id === ID)?.description).toBe("Deltagaren vill inte ta del av tjänsten.");
  });

  it("deltagarkortets Ändra: beskrivningen följer samma låsning – åtgärden och stängningen gör det inte", async () => {
    expect(await save("Deltagaren vill inte ta del av tjänsten.")).toMatchObject({ ok: true });
    rt.store.updateRow("reports", janSummary().id, { status: "delivered", deliveredAt: "2027-02-01T09:00" });
    expect(await run(deviationSave, { id: ID, caseId: NADIA, data: { description: "Ändrad" } }, sara())).toMatchObject({ ok: false, error: "locked" });
    expect(await run(deviationSave, { id: ID, caseId: NADIA, data: { description: "Deltagaren vill inte ta del av tjänsten.", action: "Möte med handläggaren.", status: "closed" } }, sara()))
      .toMatchObject({ ok: true });
    expect(rows("deviations").find((d) => d.id === ID)).toMatchObject({ description: "Deltagaren vill inte ta del av tjänsten.", action: "Möte med handläggaren.", status: "closed", kind: "other" });
  });
});

describe("coach.deviationSave från deltagarkortet", () => {
  it("typen sätts av servern: en ny avvikelse är other – ett fält kind från klienten tas bort", async () => {
    const input = { caseId: NADIA, data: { description: "Praktiska hinder.", action: "Ny plan.", ownerId: "u-amira", followUpOn: "2027-02-08", kind: "absence" } } as unknown as ParamsOf<typeof deviationSave>;
    const res = await run(deviationSave, input, amira());
    expect(res).toMatchObject({ ok: true });
    if (!res.ok) return;
    expect(rows("deviations").find((d) => d.id === res.deviationId)?.kind).toBe("other");
  });

  it("personnummer stoppas i beskrivning, bedömning och åtgärd – inget sparas", async () => {
    const n = rows("deviations").length;
    for (const data of [{ description: "Gäller 850101-1234", action: "Ny plan." }, { description: "Hinder", assessment: "198501011234", action: "Ny plan." }, { description: "Hinder", action: "Ring 850101 – 1234" }]) {
      expect(await run(deviationSave, { caseId: NADIA, data }, amira())).toEqual({ ok: false, error: "pnr", message: DEVIATION_PNR_TEXT });
    }
    expect(rows("deviations")).toHaveLength(n);
  });

  it("Kräver beslut av kommunen: mejlet går en gång – inte vid varje Ändra eller Fyll i åtgärd, också utan handläggarkonto", async () => {
    // Beställt med mejl av en handläggare utan konto (CLAUDE.md punkt 10): ingen uppgift som stoppar ett andra mejl.
    rt.store.updateRow("cases", NADIA, { referrerId: null, referrerEmail: "handlaggare@botkyrka.se" });
    const mails = () => rows("outbound_messages").filter((m) => m.template === "beslut_behovs" && m.caseId === NADIA).length;
    const data = { description: "Praktiska hinder.", action: "", ownerId: "u-amira", followUpOn: "2027-02-08", needsCustomerDecision: true };
    const res = await run(deviationSave, { caseId: NADIA, data }, amira());
    expect(res).toMatchObject({ ok: true });
    if (!res.ok) return;
    expect(mails()).toBe(1);
    // Ändra och Fyll i åtgärd skickar alltid med kryssrutan.
    expect(await run(deviationSave, { caseId: NADIA, id: res.deviationId, data: { ...data, action: "Ny plan." } }, amira())).toMatchObject({ ok: true });
    expect(await run(deviationSave, { caseId: NADIA, id: res.deviationId, data: { ...data, action: "Ny plan med fasta tider." } }, amira())).toMatchObject({ ok: true });
    expect(mails()).toBe(1);
    expect(rows("tasks").filter((t) => t.deviationId === res.deviationId)).toEqual([]);
    // Kryssas den i igen efter att ha varit ur är det en ny begäran.
    expect(await run(deviationSave, { caseId: NADIA, id: res.deviationId, data: { ...data, needsCustomerDecision: false } }, amira())).toMatchObject({ ok: true });
    expect(mails()).toBe(1);
    expect(await run(deviationSave, { caseId: NADIA, id: res.deviationId, data }, amira())).toMatchObject({ ok: true });
    expect(mails()).toBe(2);
  });

  it("Kräver beslut av kommunen med handläggarkonto: en uppgift och ett mejl – en senare ändring kryssad i från början skickar inget", async () => {
    const mails = () => rows("outbound_messages").filter((m) => m.template === "beslut_behovs" && m.caseId === NADIA).length;
    const data = { description: "Praktiska hinder.", action: "", ownerId: "u-amira", followUpOn: "2027-02-08", needsCustomerDecision: false };
    const res = await run(deviationSave, { caseId: NADIA, data }, amira());
    if (!res.ok) throw new Error("sparades inte");
    expect(mails()).toBe(0);
    expect(await run(deviationSave, { caseId: NADIA, id: res.deviationId, data: { ...data, needsCustomerDecision: true } }, amira())).toMatchObject({ ok: true });
    expect(await run(deviationSave, { caseId: NADIA, id: res.deviationId, data: { ...data, needsCustomerDecision: true, action: "Ny plan." } }, amira())).toMatchObject({ ok: true });
    expect(mails()).toBe(1);
    expect(rows("tasks").filter((t) => t.deviationId === res.deviationId)).toHaveLength(1);
  });
});

describe("coach.checkinSave: Röd samlad status", () => {
  const data = { heldAt: "2027-02-01T09:00", durationMin: 45, mode: "fysiskt" as const, inputMethod: "manual" as const, nextGoal: "Ringa två arbetsgivare", note: "Möte.", overallStatus: "red" as const };
  const deviation = { description: "Uteblev två gånger.", assessment: "Risk för avbrott.", action: "Samtal och ny plan.", ownerId: "u-amira", followUpOn: "2027-02-08", needsCustomerDecision: false };

  it("personnummer i avvikelsens text stoppas med samma kontroll och samma text – ingen mötesrapport och ingen avvikelse sparas", async () => {
    const [ci, dv] = [rows("check_ins").length, rows("deviations").length];
    for (const field of ["description", "assessment", "action"] as const) {
      expect(await run(checkinSave, { caseId: NADIA, data, deviation: { ...deviation, [field]: `${deviation[field]} 850101-1234` }, approve: false }, amira()), field)
        .toEqual({ ok: false, error: "pnr", message: DEVIATION_PNR_TEXT });
    }
    expect([rows("check_ins").length, rows("deviations").length]).toEqual([ci, dv]);
  });

  it("utan personnummer: avvikelsen får typen red_status", async () => {
    const res = await run(checkinSave, { caseId: NADIA, data, deviation, approve: false }, amira());
    expect(res).toMatchObject({ ok: true });
    if (!res.ok) return;
    expect(rows("deviations").find((d) => d.id === res.deviationId)).toMatchObject({ kind: "red_status", checkInId: res.checkInId });
  });
});
