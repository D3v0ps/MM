// Ingenting går till kommunen när en mötesrapport lämnas in (Karims fråga 2026-12-02: "Kan du dubbelkolla att när vi lämnar in
// möten"). Mot testdatat i minnet (MemoryRuntime, samma hanterare som appen). coach.checkinSave – autosparning, Spara utkast och
// Godkänn – och allt det sätter i gång: ingen notis, inget mejl eller SMS (outbound_messages), ingen uppgift och inget meddelande till
// kommunen, inget jobb, ingen veckorapport eller annan rapport levereras. Kommunens frågor (startsidan, listan, deltagarens sida,
// kvittot, profilen, rapporterna och de levererade rapporternas dokument) svarar exakt som före – utan mötesrapportens anteckning, hinder,
// Annat hinder, aktiviteter eller AI-text.
// Det enda undantaget (avsiktligt, SPEC §7.5 och AFK 7.8): röd samlad status med "Behöver kommunen fatta ett beslut? – Ja,
// handläggaren får en uppgift" ger vid Spara utkast eller Godkänn en uppgift och ett mejl till beställande handläggare – aldrig av en
// autosparning. Och fasen som coachen väljer i mötesrapporten blir ärendets fas, som kommunens lista visar ("Fas 4 av 5").
// Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import type { Actor, Role } from "@/api/roles";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { kommunCase, kommunCaseList, kommunProfile, kommunReceipt, kommunReports, kommunStart } from "@/features/kommun/api";
import { reportDocument } from "@/features/rapporter/api";
import { aiRun, checkinSave, type CheckInData } from "./api";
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
const kommun = () => listPersonas(rt.raw()).filter((p) => p.actor.role === "kommun_handlaggare").map((p) => p.actor);

const NADIA = "case-260143"; // Maria Ekdahl är beställande handläggare
const NOTE = "Anteckning Qx81 om mötet med deltagaren.";
const OTHER = "Annat hinder Qx82 barnomsorg";
const AI_NOTES = "Deltagaren berättade Qx83 om praktiken på lagret. Hon vill fortsätta med truckkortet.";
const phaseOf = () => rt.raw().get("cases", NADIA)!.phase;
const meeting = (p: Partial<CheckInData> = {}): CheckInData => ({
  heldOn: "2027-02-01", durationMin: 45, mode: "fysiskt", goalStatus: "yes", nextGoal: "Två ansökningar", phase: phaseOf(), activitiesDone: ["CV och ansökningar", "Praktik/APL"],
  employerContacts: { count: "1", types: ["praktikkontakt"] }, overallStatus: "green", obstacles: ["Språk", "Annat"], otherObstacle: OTHER, note: NOTE, ...p,
});
const RED = { description: "Uteblir från praktiken.", action: "Samtal och ny plan.", ownerId: "u-amira", followUpOn: "2027-02-08" };

/** Allt som kan nå kommunen: notiser till kommunens användare, utskick, uppgifter till kommunen, meddelanden, jobb och levererade rapporter. */
function kommunSide() {
  const ids = new Set(kommun().map((a) => a.userId));
  return {
    notifications: rows("user_notifications").filter((n) => ids.has(n.recipientId)).map((n) => n.id).sort(),
    outbound: rows("outbound_messages").map((m) => m.id).sort(),
    tasks: rows("tasks").filter((t) => t.toRole === "kommun_handlaggare" || (t.toId && ids.has(t.toId))).map((t) => t.id).sort(),
    messages: rows("messages").map((m) => m.id).sort(),
    jobs: rows("jobs").map((j) => j.id).sort(),
    delivered: rows("reports").filter((r) => !!r.deliveredAt).map((r) => `${r.id}:${r.deliveredAt}`).sort(),
  };
}
/** Kommunens frågor för alla handläggare – och dokumenten i Nadias levererade rapporter för Maria. */
async function portal() {
  const out: Record<string, unknown> = {};
  for (const a of kommun()) {
    out[`${a.userId}:start`] = await q(kommunStart, {}, a);
    out[`${a.userId}:lista`] = await q(kommunCaseList, {}, a);
    out[`${a.userId}:rapporter`] = await q(kommunReports, {}, a);
    out[`${a.userId}:profil`] = await q(kommunProfile, {}, a);
    out[`${a.userId}:nadia`] = await q(kommunCase, { caseId: NADIA }, a);
    out[`${a.userId}:kvitto`] = await q(kommunReceipt, { caseId: NADIA }, a);
  }
  const maria = as("k-maria", "kommun_handlaggare");
  for (const r of rows("reports").filter((x) => x.caseId === NADIA && !!x.deliveredAt)) out[`doc:${r.id}`] = await q(reportDocument, { reportId: r.id }, maria);
  return out;
}

describe("Spara och godkänn en mötesrapport: ingenting nytt hos kommunen", () => {
  const scenarios: [string, Partial<CheckInData>, Partial<ParamsOf<typeof checkinSave>>][] = [
    ["Grön", {}, {}],
    ["Gul", { overallStatus: "yellow" }, {}],
    // Veckomålet är valfritt (Karims beslut 2026-12-09): en mötesrapport utan veckomål skickar inte heller något till kommunen.
    ["Utan veckomål", { goalStatus: null, nextGoal: "" }, {}],
    ["Röd – kommunen behöver inte fatta beslut", { overallStatus: "red" }, { deviation: { ...RED, needsCustomerDecision: false } }],
  ];
  for (const [name, data, extra] of scenarios) {
    it(`${name}: autosparning, Spara utkast och Godkänn`, async () => {
      const before = kommunSide();
      const auto = await run(checkinSave, { caseId: NADIA, data: meeting(data), ...extra, autosave: true, editSession: "abcdefabcdef12" }, amira());
      if (!auto.ok) throw new Error(auto.error);
      const draft = await run(checkinSave, { caseId: NADIA, checkInId: auto.checkInId, expectedVersion: auto.version, data: meeting(data), ...extra }, amira());
      if (!draft.ok) throw new Error(draft.error);
      expect(await run(checkinSave, { caseId: NADIA, checkInId: draft.checkInId, expectedVersion: draft.version, data: meeting(data), ...extra, approve: true }, amira())).toMatchObject({ ok: true });
      expect(rows("check_ins").find((x) => x.id === draft.checkInId)?.status).toBe("approved");
      expect(kommunSide()).toEqual(before);
    });
  }

  it("Röd med Ja – handläggaren får en uppgift: aldrig av en autosparning", async () => {
    const before = kommunSide();
    const res = await run(checkinSave, { caseId: NADIA, data: meeting({ overallStatus: "red" }), deviation: { ...RED, needsCustomerDecision: true }, autosave: true, editSession: "abcdefabcdef12" }, amira());
    expect(res).toMatchObject({ ok: true });
    expect(kommunSide()).toEqual(before);
  });

  it("det enda undantaget: Röd med Ja – vid Godkänn en uppgift och ett mejl till beställande handläggare, med avvikelsens beskrivning och utan mötesrapportens text", async () => {
    const before = kommunSide();
    const res = await run(checkinSave, { caseId: NADIA, data: meeting({ overallStatus: "red" }), deviation: { ...RED, needsCustomerDecision: true }, approve: true }, amira());
    expect(res).toMatchObject({ ok: true });
    const after = kommunSide();
    const newTasks = rows("tasks").filter((t) => !before.tasks.includes(t.id) && after.tasks.includes(t.id));
    expect(newTasks.map((t) => [t.kind, t.toId, t.caseIds])).toEqual([["customer_decision", "k-maria", [NADIA]]]);
    expect(newTasks[0].text).toContain("Uteblir från praktiken.");
    const fresh = [...rows("outbound_messages").filter((m) => !before.outbound.includes(m.id)), ...rows("user_notifications").filter((n) => !before.notifications.includes(n.id))];
    expect(fresh.length).toBeGreaterThan(0);
    // Varken uppgiften, mejlet eller notisen har mötesrapportens anteckning, Annat hinder eller hindren.
    const json = JSON.stringify([newTasks, fresh]);
    for (const s of [NOTE, OTHER, "Qx81", "Qx82", "Språk"]) expect(json).not.toContain(s);
    expect({ ...after, tasks: before.tasks, outbound: before.outbound, notifications: before.notifications }).toEqual(before);
  });
});

describe("kommunens frågor svarar som före – utan anteckningen, hindren, aktiviteterna eller AI-texten", () => {
  it("en godkänd mötesrapport med AI-stöd (samma fas): alla svar är oförändrade och har ingen av texterna", async () => {
    const before = await portal();
    const ai = await run(aiRun, { caseId: NADIA, kind: "extract_notes", source: "notes", notesText: AI_NOTES, audioSeconds: 0, costOre: 4 }, amira());
    if (!ai.ok) throw new Error(ai.error);
    const draft = await run(checkinSave, { caseId: NADIA, data: { ...meeting(), inputMethod: "notes", aiRunId: ai.runId } }, amira());
    if (!draft.ok) throw new Error(draft.error);
    expect(await run(checkinSave, { caseId: NADIA, checkInId: draft.checkInId, expectedVersion: draft.version, data: meeting(), approve: true }, amira())).toMatchObject({ ok: true });
    const ci = rows("check_ins").find((x) => x.id === draft.checkInId)!;
    expect(ci).toMatchObject({ status: "approved", note: NOTE, otherObstacle: OTHER });
    // AI-utkastet finns i mötesrapporten (förslagen med citat ur underlaget).
    expect(JSON.stringify(ci.ai)).toContain("Qx83");
    const after = await portal();
    expect(after).toEqual(before);
    const json = JSON.stringify(after);
    for (const s of ["Qx81", "Qx82", "Qx83", "Annat hinder", "Hinder"]) expect(json).not.toContain(s);
  });

  it("en mötesrapport i en månad vars rapporter redan är levererade (december): Marias levererade rapporter är oförändrade", async () => {
    const maria = as("k-maria", "kommun_handlaggare");
    const delivered = rows("reports").filter((r) => r.caseId === NADIA && !!r.deliveredAt && (r.periodStart ?? "") <= "2026-12-18" && (r.periodEnd ?? "") >= "2026-12-18");
    expect(delivered.map((r) => r.kind).sort(), "månadsrapporten och veckorapporten för december är levererade i testdatat").toEqual(expect.arrayContaining(["monthly"]));
    const docs = async () => Promise.all(rows("reports").filter((r) => r.caseId === NADIA && !!r.deliveredAt).map((r) => q(reportDocument, { reportId: r.id }, maria)));
    const before = await docs();
    const res = await run(checkinSave, {
      caseId: NADIA, data: meeting({ heldOn: "2026-12-18", overallStatus: "red", activitiesDone: ["Intervjuträning"] }), deviation: { ...RED, needsCustomerDecision: false }, approve: true,
    }, amira());
    expect(res).toMatchObject({ ok: true });
    expect(await docs()).toEqual(before);
    expect(JSON.stringify(await docs())).not.toMatch(/Qx81|Qx82|Uteblir från praktiken/);
  });

  it("fasen: när coachen väljer en ny fas i mötesrapporten är den det enda som ändras – raden i kommunens lista visar fasen (avsiktligt)", async () => {
    const maria = as("k-maria", "kommun_handlaggare");
    const before = await q(kommunCaseList, {}, maria);
    const next = phaseOf() + 1;
    expect(await run(checkinSave, { caseId: NADIA, data: meeting({ phase: next }), approve: true }, amira())).toMatchObject({ ok: true });
    const after = await q(kommunCaseList, {}, maria);
    const rowOf = (l: typeof before) => l.rows.find((r) => r.id === NADIA)!;
    expect(rowOf(after)).toEqual({ ...rowOf(before), phase: next, phaseName: rowOf(after).phaseName });
    expect({ ...after, rows: after.rows.filter((r) => r.id !== NADIA) }).toEqual({ ...before, rows: before.rows.filter((r) => r.id !== NADIA) });
  });
});
