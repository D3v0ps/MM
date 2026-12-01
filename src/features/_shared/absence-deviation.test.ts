// Automatisk avvikelse vid ogiltig frånvaro över 20 % (Karims beslut 2026-11-25) mot testdatat i minnet (MemoryRuntime, samma
// hanterare som appen): alla vägar som registrerar eller tar bort närvaro (en registrering, "Markera alla som närvarande", jobbet
// 18:00 med omkontrollen och golvet, "Kör nu", Ändra startdatum), samtidighet, en andra månad, regeln avstängd, avslutade ärenden,
// vakten not_started och beställarrapportens antal per typ. Bara påhittade uppgifter.
import { beforeEach, describe, expect, it } from "vitest";
import { SYSTEM_ACTOR, type Actor, type Role } from "@/api/roles";
import type { Ctx } from "@/api/server";
import { requireOperational } from "@/core/config";
import { absenceCount, absenceDeviationId } from "@/core/deviations";
import { listPersonas } from "@/data/actors";
import { MemoryRepo, type MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { POLICIES } from "@/data/policy";
import { createSeed, DEMO_START } from "@/data/seed";
import { TEST_PNR_CRYPTO } from "@/data/seed/pnr";
import { SEED_ABSENCE_DEVIATIONS } from "@/data/seed/decisions-2026-11-25";
import type { Activity, AttendanceStatus, Tables } from "@/data/schema";
import { adminRunJob } from "@/features/admin/api";
import { caseChangeStart } from "@/features/arenden/api";
import { attendanceSet, attendanceSetAll, deviationSave } from "@/features/coach/api";
import { reportModel, type ReportDb, type ReportEnv, type SummaryModel } from "@/features/rapporter/model";
import { newReport } from "./rows";
import "@/api/handlers";
import { checkAbsenceDeviations, recheckAbsenceDeviations } from "./absence-deviation";
import { runAutoAttendance } from "./auto-attendance";

/** BOT-26-0148 och BOT-26-0159: 3 av 11 i januari 2027 (27 %). */
const OVER = ["case-260148", "case-260159"];
const JAN = "2027-01";
/** Testdatats avvikelser för OVER i januari – tas bort före varje test, som om kontrollen inte hade körts (testerna skapar dem). */
const OVER_SEEDED = OVER.map((c) => absenceDeviationId(c, JAN));

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
  for (const id of OVER_SEEDED) rt.store.removeRow("deviations", id);
});

const as = (userId: string, role: Role): Actor => listPersonas(rt.raw()).find((p) => p.actor.userId === userId && p.actor.role === role)!.actor;
const erik = () => as("u-erik", "coach");
const sara = () => as("u-sara", "samordnare");
const rows = <N extends keyof Tables & string>(n: N) => rt.raw().all(n) as Tables[N][];
const cmd = (key: string, input: unknown, actor: Actor) => rt.run("command", key, input, actor) as Promise<{ ok: boolean; error?: string; message?: string } & Record<string, unknown>>;
const set = (activityId: string, status: AttendanceStatus, actor = erik()) => cmd(attendanceSet.key, { activityId, status, reason: status === "absent_valid" ? "Sjukdom" : "" }, actor);

/** Systemsteget (som jobbet): repo utan behörighetsfilter, egen löpnummerserie. */
function systemCtx(tag = "t"): Ctx {
  const system = new MemoryRepo<Tables>(rt.store, SYSTEM_ACTOR, POLICIES, { bypass: true }) as unknown as Ctx["system"];
  let seq = 0;
  const newId = (p: string) => `${p}-${tag}${++seq}`;
  return {
    actor: SYSTEM_ACTOR, now: rt.clock.now, repo: system, system, newId, crypto: TEST_PNR_CRYPTO,
    audit: async (e) => {
      await system.table("audit_log").insert({ id: newId("log"), occurredAt: rt.clock.now(), actorId: "system", action: e.action, entity: e.entity, entityId: e.entityId, contractId: e.contractId ?? null, details: e.details ?? {} });
    },
    notify: async () => undefined,
  };
}

/** BOT-26-0120 (huvudcoach Erik, handläggare Omar): 2 av 11 registrerade tillfällen i januari 2027 är ogiltig frånvaro (18 %). */
const CASE = "case-260120";
/** Testdatats övriga automatiska avvikelser (BOT-26-0030 i november 2026 och BOT-26-0107 i december 2026) – ligger kvar. */
const SEEDED_KEPT = new Set(SEED_ABSENCE_DEVIATIONS.filter((id) => !OVER_SEEDED.includes(id)));
/** De automatiska avvikelser som testet skapar (testdatats kvarvarande räknas inte). */
const devs = () => rows("deviations").filter((d) => d.kind === "absence" && !SEEDED_KEPT.has(d.id));
const autoLogs = () => rows("audit_log").filter((l) => l.action === "deviation.auto_created");
const monthActs = (caseId: string, month: string): Activity[] =>
  rows("activities").filter((a) => a.caseId === caseId && a.startsAt.startsWith(month) && a.startsAt < DEMO_START).sort((a, b) => (a.startsAt < b.startsAt ? -1 : 1));
const attOf = (activityId: string) => rows("attendance").find((a) => a.activityId === activityId);
const countOf = (caseId: string, month: string) => absenceCount(monthActs(caseId, month), rows("attendance"), month, rt.clock.now());
/** Närvaron i månaden direkt i minnet (utan kommandot – ingen kontroll körs): statusarna i tidsordning, null = ingen rad. */
function setMonth(caseId: string, month: string, statuses: (AttendanceStatus | null)[]) {
  monthActs(caseId, month).forEach((a, i) => {
    const s = i < statuses.length ? statuses[i] : null;
    const cur = attOf(a.id);
    if (!s) {
      if (cur) rt.store.removeRow("attendance", cur.id);
    } else if (cur) rt.store.updateRow("attendance", cur.id, { status: s, source: "manual" });
    else rt.store.insertRow("attendance", { id: `at-x-${a.id}`, activityId: a.id, caseId, status: s, reason: "", registeredBy: "u-erik", registeredAt: "2027-01-31T12:00", customerNotifiedAt: null, source: "manual" });
  });
}
const P = "present" as const;
const I = "absent_invalid" as const;
/** Det som når kommunen: uppgifter, notiser, utskick och meddelanden. */
const kommunSide = () => [rows("tasks").length, rows("user_notifications").length, rows("outbound_messages").length, rows("messages").length];
const reportDb = (): ReportDb =>
  Object.fromEntries(["cases", "activities", "attendance", "check_ins", "monthly_assessments", "monthly_plans", "outcome_events", "deviations", "tasks", "audit_log",
    "contract_deviations", "pulse_responses", "contract_areas", "profiles", "price_items", "reports", "case_area_changes", "first_meeting_no_shows", "persons"].map((n) => [n, [...rt.raw().all(n as keyof Tables & string)]])) as unknown as ReportDb;
const reportEnv = (): ReportEnv => {
  const contract = rt.raw().get("contracts", "c-bot")!;
  return { cfg: requireOperational(contract.config), contract: { id: contract.id, startsOn: contract.startsOn, supplierName: "" }, now: rt.clock.now(), activityTypes: [] };
};
const withoutRule = () => {
  const c = rt.raw().get("contracts", "c-bot")!;
  const cfg = c.config as unknown as { attendance: Record<string, unknown> };
  const { invalidAbsenceDeviation: _r, ...attendance } = cfg.attendance;
  void _r;
  rt.store.updateRow("contracts", c.id, { config: { ...c.config, attendance } as unknown as typeof c.config });
};

describe("coach.attendanceSet", () => {
  it("den tredje ogiltiga frånvaron (3 av 11, 27 %) ger avvikelsen: systemets rad, loggad med id:n och antal, inget till kommunen", async () => {
    expect(countOf(CASE, JAN)).toEqual({ registered: 11, absentInvalid: 2 });
    const before = kommunSide();
    const target = monthActs(CASE, JAN).find((a) => attOf(a.id)?.status === P)!;
    expect(await set(target.id, I)).toMatchObject({ ok: true });
    const at = rt.clock.now();
    expect(devs()).toEqual([{
      id: absenceDeviationId(CASE, JAN), caseId: CASE, createdAt: expect.any(String), description: "Ogiltig frånvaro över 20 % i januari 2027.", assessment: "", action: "",
      ownerId: null, followUpOn: null, needsCustomerDecision: false, followUpMeetingAt: null, status: "open", checkInId: null, kind: "absence",
    }]);
    expect(devs()[0].createdAt <= at).toBe(true);
    expect(autoLogs()).toHaveLength(1);
    expect(autoLogs()[0]).toMatchObject({ entity: "deviation", entityId: "dev-franvaro-case-260120-2027-01", contractId: "c-bot" });
    expect(autoLogs()[0].details).toEqual({ caseId: CASE, month: JAN, absentInvalid: 3, registered: 11, percentAbove: 20, minSessions: 5, automatic: true });
    // Revisionsloggen har inga namn.
    const person = rows("persons").find((p) => p.id === rows("cases").find((c) => c.id === CASE)!.personId)!;
    expect(JSON.stringify(autoLogs()[0])).not.toContain(person.firstName);
    // Kommunen får ingen uppgift, ingen notis, inget utskick och inget meddelande.
    expect(kommunSide()).toEqual(before);
  });

  it("exakt 20 % ger ingen avvikelse, och inte heller färre registrerade tillfällen än avtalets minsta antal", async () => {
    // 2 av 10 = 20 %.
    setMonth(CASE, JAN, [I, I, P, P, P, P, P, P, P, P]);
    const tenth = monthActs(CASE, JAN)[9];
    expect(await set(tenth.id, P)).toMatchObject({ ok: true });
    expect(devs()).toEqual([]);
    // 3 av 4: över 20 % men bara fyra registrerade.
    setMonth(CASE, JAN, [I, I, I, P]);
    expect(await set(monthActs(CASE, JAN)[3].id, P)).toMatchObject({ ok: true });
    expect(devs()).toEqual([]);
    // Det femte registrerade tillfället (närvarande) ger avtalets minsta antal: 3 av 5.
    expect(await set(monthActs(CASE, JAN)[4].id, P)).toMatchObject({ ok: true });
    expect(devs().map((d) => d.id)).toEqual([absenceDeviationId(CASE, JAN)]);
    expect(autoLogs()[0].details).toMatchObject({ absentInvalid: 3, registered: 5 });
  });

  it("not_started: ett tillfälle som inte har startat registreras inte (samma vakt som Markera alla)", async () => {
    const future = rows("activities").find((a) => a.caseId === CASE && a.startsAt > DEMO_START)!;
    const n = rows("attendance").length;
    expect(await set(future.id, I)).toMatchObject({ ok: false, error: "not_started" });
    expect(rows("attendance")).toHaveLength(n);
    expect(attOf(future.id)).toBeUndefined();
  });

  it("högst en per ärende och månad: tas inte bort när andelen sjunker, en stängd öppnas inte igen – en annan månad får en egen", async () => {
    const present = monthActs(CASE, JAN).filter((a) => attOf(a.id)?.status === P);
    expect(await set(present[0].id, I)).toMatchObject({ ok: true });
    expect(await set(present[1].id, I)).toMatchObject({ ok: true });
    expect(devs()).toHaveLength(1);
    expect(autoLogs()).toHaveLength(1);
    // Andelen sjunker under gränsen: avvikelsen ligger kvar.
    for (const a of monthActs(CASE, JAN)) if (attOf(a.id)?.status === I) expect(await set(a.id, P)).toMatchObject({ ok: true });
    expect(countOf(CASE, JAN).absentInvalid).toBe(0);
    expect(devs()).toHaveLength(1);
    // Coachen stänger den med en åtgärd. Ny ogiltig frånvaro över gränsen öppnar den inte igen och skapar ingen ny.
    // Systemets text ändras inte – också om en beskrivning skickas med.
    expect(await cmd(deviationSave.key, { id: absenceDeviationId(CASE, JAN), caseId: CASE, data: { description: "Ändrad text", action: "Samtal om närvaron.", status: "closed" } }, erik())).toMatchObject({ ok: true });
    expect(devs()[0].description).toBe("Ogiltig frånvaro över 20 % i januari 2027.");
    for (const a of monthActs(CASE, JAN).slice(0, 3)) expect(await set(a.id, I)).toMatchObject({ ok: true });
    expect(devs()).toHaveLength(1);
    expect(devs()[0]).toMatchObject({ status: "closed", action: "Samtal om närvaron.", kind: "absence" });
    expect(autoLogs()).toHaveLength(1);
    // December (1 av 13): två till ger 3 av 13 (23 %) – en egen avvikelse, daterad när den skapas (en rättelse efter månadens slut
    // hör till månaden den görs).
    const dec = monthActs(CASE, "2026-12").filter((a) => attOf(a.id)?.status === P);
    expect(await set(dec[0].id, I)).toMatchObject({ ok: true });
    expect(devs()).toHaveLength(1);
    expect(await set(dec[1].id, I)).toMatchObject({ ok: true });
    const d = devs().find((x) => x.id === absenceDeviationId(CASE, "2026-12"))!;
    expect(d).toMatchObject({ description: "Ogiltig frånvaro över 20 % i december 2026.", status: "open" });
    expect(d.createdAt.startsWith("2027-02-01")).toBe(true);
    expect(autoLogs().map((l) => l.details.month)).toEqual([JAN, "2026-12"]);
  });

  it("regeln avstängd (nyckeln saknas i avtalets konfiguration): ingen avvikelse", async () => {
    withoutRule();
    const target = monthActs(CASE, JAN).find((a) => attOf(a.id)?.status === P)!;
    expect(await set(target.id, I)).toMatchObject({ ok: true });
    expect(devs()).toEqual([]);
    expect(await runAutoAttendance(systemCtx())).toMatchObject({ deviations: 0 });
    expect(devs()).toEqual([]);
  });
});

describe("coach.attendanceSetAll (Markera alla som närvarande)", () => {
  it("fler registrerade tillfällen ger avtalets minsta antal: 2 av 5 (40 %)", async () => {
    // Fyra registrerade (två ogiltiga) – resten utan närvaro.
    setMonth(CASE, JAN, [I, I, P, P]);
    const fifth = monthActs(CASE, JAN)[4];
    const res = await cmd(attendanceSetAll.key, { day: fifth.startsAt.slice(0, 10), activityIds: [fifth.id] }, erik());
    expect(res).toMatchObject({ ok: true, marked: [fifth.id] });
    expect(devs().map((d) => d.id)).toEqual([absenceDeviationId(CASE, JAN)]);
    expect(autoLogs()[0].details).toMatchObject({ absentInvalid: 2, registered: 5 });
  });
});

describe("jobbet auto_attendance (18:00) och omkontrollen", () => {
  it("den automatiska närvaron räknas som registrerad: tillfällena förra veckan ger avtalets minsta antal", async () => {
    // Januari före vecka 4 (25 januari): två ogiltiga av fyra registrerade. Vecka 4 utan närvaro – jobbet registrerar den.
    const acts = monthActs(CASE, JAN);
    const w4 = acts.filter((a) => a.startsAt >= "2027-01-25");
    expect(w4.length).toBeGreaterThan(0);
    setMonth(CASE, JAN, [I, I, P, P]);
    // Veckorapporten för vecka 4 till handläggaren är redan lämnad i testdatat – jobbet registrerar inte i en lämnad vecka. Här är den inte lämnad.
    for (const r of rows("reports").filter((x) => x.kind === "weekly_attendance" && x.week === "2027-W04")) rt.store.removeRow("reports", r.id);
    expect(countOf(CASE, JAN).registered).toBe(4);
    rt.clock.set("2027-02-01T18:05");
    // Utan golv (produktionen): dagarna i vecka 4 slutade före golvet.
    const res = await runAutoAttendance(systemCtx());
    expect(res.registered).toBeGreaterThan(0);
    const n = countOf(CASE, JAN);
    expect(n.registered).toBeGreaterThanOrEqual(5);
    expect(rows("attendance").filter((a) => a.caseId === CASE && a.source === "auto").length).toBeGreaterThan(0);
    expect(devs().map((d) => d.id)).toContain(absenceDeviationId(CASE, JAN));
    expect(autoLogs().find((l) => l.details.caseId === CASE)?.details).toMatchObject({ month: JAN, absentInvalid: 2, registered: n.registered, automatic: true });
  });

  it("omkontrollen lagar en missad kontroll – utan golv (produktionen, Kör nu); med golvet rörs testdatat inte", async () => {
    rt.clock.set("2027-02-01T18:05");
    // Minnesläget och testmiljön: golvet = när testdatat lästes in. Ingen närvaro i januari är registrerad efter golvet.
    await runAutoAttendance(systemCtx("a"), { floor: DEMO_START });
    expect(devs().filter((d) => OVER.includes(d.caseId))).toEqual([]);
    // En registrering efter golvet räcker (den andra månaden står kvar).
    const row = attOf(monthActs(OVER[0], JAN)[0].id)!;
    rt.store.updateRow("attendance", row.id, { registeredAt: "2027-02-01T10:00" });
    expect((await recheckAbsenceDeviations(systemCtx("b"), { floor: DEMO_START })).map((x) => x.caseId)).toEqual([OVER[0]]);
    // Utan golv (produktionen): båda.
    const res = await runAutoAttendance(systemCtx("c"));
    expect(res.deviations).toBe(1);
    expect(devs().filter((d) => OVER.includes(d.caseId)).map((d) => d.id).sort()).toEqual(OVER.map((c) => absenceDeviationId(c, JAN)).sort());
    expect(autoLogs().filter((l) => OVER.includes(l.details.caseId as string)).map((l) => l.details)).toEqual(
      OVER.map((caseId) => ({ caseId, month: JAN, absentInvalid: 3, registered: 11, percentAbove: 20, minSessions: 5, automatic: true })),
    );
  });

  it("Kör nu (admin.runJob): ingen golv – som produktionen", async () => {
    const robin = as("u-robin", "admin");
    expect(await cmd(adminRunJob.key, { key: "auto_attendance" }, robin)).toMatchObject({ ok: true });
    expect(devs().filter((d) => OVER.includes(d.caseId))).toHaveLength(2);
  });

  it("avslutade ärenden hoppas över", async () => {
    rt.store.updateRow("cases", OVER[0], { status: "closed", endDate: "2027-01-31" });
    const created = await checkAbsenceDeviations(systemCtx(), OVER.map((caseId) => ({ caseId, startsAt: monthActs(caseId, JAN)[0].startsAt })));
    expect(created.map((x) => x.caseId)).toEqual([OVER[1]]);
    expect(await recheckAbsenceDeviations(systemCtx("r"))).toEqual([]);
    expect(devs().map((d) => d.caseId)).toEqual([OVER[1]]);
  });
});

describe("samtidighet och fel", () => {
  it("två samtidiga kontroller ger en avvikelse och en loggrad", async () => {
    const touch = [{ caseId: OVER[0], startsAt: monthActs(OVER[0], JAN)[0].startsAt }];
    const [a, b] = await Promise.all([checkAbsenceDeviations(systemCtx("a"), touch), checkAbsenceDeviations(systemCtx("b"), touch)]);
    expect(a.length + b.length).toBe(1);
    expect(devs().filter((d) => d.caseId === OVER[0])).toHaveLength(1);
    expect(autoLogs()).toHaveLength(1);
  });

  it("primärnyckeln stoppar en andra: hann någon annan skapa avvikelsen efter läsningen skrivs ingenting och ingen loggrad", async () => {
    const ctx = systemCtx();
    // Den andra kontrollen hann före: raden finns, men den här läste innan den fanns.
    rt.store.insertRow("deviations", { id: absenceDeviationId(OVER[0], JAN), caseId: OVER[0], createdAt: DEMO_START, description: "x", assessment: "", action: "", ownerId: null,
      followUpOn: null, needsCustomerDecision: false, followUpMeetingAt: null, status: "open", checkInId: null, kind: "absence" });
    const table = ctx.system.table.bind(ctx.system);
    const racing = {
      ...ctx,
      system: {
        ...ctx.system,
        table: ((n: string) => {
          const t = table(n as never) as unknown as Record<string, unknown>;
          if (n !== "deviations") return t;
          return { ...t, pick: async () => [], insert: (t.insert as (...x: unknown[]) => unknown).bind(t) };
        }) as unknown as Ctx["system"]["table"],
      },
    } as Ctx;
    expect(await checkAbsenceDeviations(racing, [{ caseId: OVER[0], startsAt: monthActs(OVER[0], JAN)[0].startsAt }])).toEqual([]);
    expect(devs().filter((d) => d.caseId === OVER[0])).toHaveLength(1);
    expect(devs().find((d) => d.caseId === OVER[0])?.description).toBe("x");
    expect(autoLogs()).toEqual([]);
  });

  it("bästa försök: ett fel i kontrollen kastar aldrig – närvaron är redan sparad", async () => {
    const ctx = systemCtx();
    const broken = { ...ctx, system: { ...ctx.system, table: () => { throw Object.assign(new Error("nere"), { code: "57P01" }); } } } as unknown as Ctx;
    expect(await checkAbsenceDeviations(broken, [{ caseId: OVER[0], startsAt: `${JAN}-12T09:00` }])).toEqual([]);
    expect(await recheckAbsenceDeviations(broken)).toEqual([]);
  });
});

describe("Ändra startdatum", () => {
  it("borttagen automatisk närvaro före det nya startdatumet ger en högre andel – kontrollen körs", async () => {
    // BOT-27-0002 startade 7 januari, 11 registrerade tillfällen i januari. 2 av 11 ogiltiga (18 %); de två första tillfällena har
    // bara automatisk närvaro. Startdatumet flyttas till 13 januari: 2 av 9 (22 %).
    const id = "case-270002";
    const acts = monthActs(id, JAN);
    expect(acts).toHaveLength(11);
    setMonth(id, JAN, [P, P, P, P, P, P, I, I, P, P, P]);
    for (const a of acts.slice(0, 2)) rt.store.updateRow("attendance", attOf(a.id)!.id, { source: "auto", registeredBy: "system" });
    // Första mötets godkända mötesrapport (7 januari) stoppar annars ändringen – den hör inte till det här testet.
    for (const ci of rows("check_ins").filter((x) => x.caseId === id && x.heldAt < "2027-01-13")) rt.store.removeRow("check_ins", ci.id);
    // Ingen kontroll ännu (raderna sattes direkt i minnet), och 18 % är under gränsen.
    expect(await checkAbsenceDeviations(systemCtx(), [{ caseId: id, startsAt: acts[0].startsAt }])).toEqual([]);
    const res = await cmd(caseChangeStart.key, { caseId: id, startDate: "2027-01-13", expectedStartDate: "2027-01-07", motivation: "Deltagaren började den 13 januari." }, sara());
    expect(res, String(res.message)).toMatchObject({ ok: true, removed: 2, autoAttendanceRemoved: 2 });
    expect(countOf(id, JAN)).toEqual({ registered: 9, absentInvalid: 2 });
    expect(devs().map((d) => d.id)).toEqual([absenceDeviationId(id, JAN)]);
    expect(autoLogs()[0].details).toMatchObject({ caseId: id, absentInvalid: 2, registered: 9 });
  });
});

describe("beställarrapporten", () => {
  it("räknar ogiltig frånvaro över 20 % för sig och övriga avvikelser för sig – summan står kvar", async () => {
    const summary = () => reportModel(reportDb(), newReport({
      id: "rep-t-sum", contractId: "c-bot", kind: "customer_summary", status: "draft", periodStart: "2027-02-01", periodEnd: "2027-02-28", dueAt: "2027-03-10T12:00", month: "2027-02",
    }), reportEnv()) as SummaryModel;
    const before = summary();
    expect(before.deviationsByKind).toEqual({ absence: 0, other: before.deviations, absencePercentAbove: 20 });
    // Avvikelserna skapas i februari (när kontrollen körs) – också den för januari.
    await runAutoAttendance(systemCtx());
    const after = summary();
    expect(after.deviationsByKind).toEqual({ absence: 2, other: before.deviations, absencePercentAbove: 20 });
    expect(after.deviations).toBe(before.deviations + 2);
    // Regeln avstängd: gränsen saknas (raden visas inte), antalen står kvar.
    withoutRule();
    expect(summary().deviationsByKind).toMatchObject({ absence: 2, absencePercentAbove: null });
  });
});
