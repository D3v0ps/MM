// Deltagaren kom inte till första mötet (Karims beslut 2026-11-09, migration 0040). Mot testdatat i minnet med demoklockan
// (måndag 1 februari 2027 kl. 09.12): BOT-27-0043 (huvudcoach Erik, handläggare Omar) är bekräftat utan startdatum och första mötet
// var fredag 29 januari kl. 14.00. Besluten: bara första mötet, internt (kommunen får inget besked och ser det aldrig), ingen
// närvaro. Karims beslut 2026-11-25 och 2026-11-27: beställningen faktureras från planerat startdatum, giltig frånvaro går före
// mötets tid, och ett nytt första möte efter en registrering flyttar bara mötet – kommunen behåller orderbekräftelsen.
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor, Role } from "@/api/roles";
import { billableWeeks } from "@/core/billing";
import { BOTKYRKA_CONFIG } from "@/core/config";
import { defaultWeekPlan } from "@/core/schedule";
import { weeklyReport } from "@/core/weekly-report";
import { actorFor, listPersonas } from "@/data/actors";
import { MemoryRepo, type MemoryData } from "@/data/memory";
import { POLICIES } from "@/data/policy";
import { createMemoryRuntime, demoClock, type DemoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { Tables } from "@/data/schema";
import type { CaseCardResult, CaseTimeline } from "./api";

const SEED: MemoryData<Tables> = createSeed();
const CASE = "case-270043";
const MEETING = "2027-01-29T14:00";
let rt: MemoryRuntime;
/** Klockan står still (samma svar före och efter ett kommando) – eller går som demoklockan, en minut per kommando. */
const fixedClock = (t = DEMO_START): DemoClock => ({ now: () => t, tick: () => undefined, set: () => undefined });
const start = (clock: DemoClock = demoClock(DEMO_START)) => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock });
};
beforeEach(() => start());
const as = (userId: string, role?: Role): Actor => {
  const p = listPersonas(rt.raw()).find((x) => x.actor.userId === userId && (!role || x.actor.role === role));
  if (!p) throw new Error(`Ingen testperson ${userId}`);
  return p.actor;
};
type Res = { ok: boolean; error?: string; message?: string } & Record<string, unknown>;
const cmd = (key: string, input: unknown, actor: Actor) => rt.run("command", key, input, actor) as Promise<Res>;
const query = <T,>(key: string, input: unknown, actor: Actor) => rt.run("query", key, input, actor) as Promise<T>;
const erik = () => as("u-erik", "coach");
const amira = () => as("u-amira", "coach");
const sara = () => as("u-sara", "samordnare");
const register = (actor: Actor, patch: Record<string, unknown> = {}) =>
  cmd("arenden.caseFirstMeetingNoShow", { caseId: CASE, meetingAt: MEETING, kind: "uteblev", ...patch }, actor);
const rows = <N extends keyof Tables>(name: N) => rt.raw().all(name) as readonly Tables[N][];
const card = async (actor: Actor) => {
  const c = await query<CaseCardResult>("arenden.kort", { caseId: CASE }, actor);
  if (c.kind !== "ok") throw new Error(`kortet: ${c.kind}`);
  return c;
};
/** Svaret utan klockans fält (ett kommando flyttar inte den fasta klockan, men svaren innehåller "nu"). */
const stable = (v: unknown) => JSON.stringify(v);

describe("arenden.caseFirstMeetingNoShow – registrera att deltagaren inte kom", () => {
  it("coachen registrerar uteblev: en rad, loggen med id:n och slaget – inga tillfällen, ingen närvaro, inga utskick, inga notiser", async () => {
    const before = { act: rows("activities").length, att: rows("attendance").length, out: rows("outbound_messages").length, un: rows("user_notifications").length,
      tasks: rows("tasks").length, msg: rows("messages").length, hist: rows("case_status_history").length, rep: rows("reports").length };
    const res = await register(erik());
    expect(res).toMatchObject({ ok: true, kind: "uteblev" });
    expect(rows("first_meeting_no_shows")).toEqual([
      { id: res.noShowId, caseId: CASE, contractId: "c-bot", meetingAt: MEETING, kind: "uteblev", reason: null, registeredBy: "u-erik", registeredAt: expect.any(String) },
    ]);
    const log = rows("audit_log").filter((x) => x.action === "case.first_meeting_no_show");
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorId: "u-erik", entity: "case", entityId: CASE, contractId: "c-bot", details: { caseId: CASE, noShowId: res.noShowId, kind: "uteblev" } });
    expect(Object.keys(log[0].details).sort()).toEqual(["caseId", "kind", "noShowId"]);
    expect({ act: rows("activities").length, att: rows("attendance").length, out: rows("outbound_messages").length, un: rows("user_notifications").length,
      tasks: rows("tasks").length, msg: rows("messages").length, hist: rows("case_status_history").length, rep: rows("reports").length }).toEqual(before);
    expect(rt.raw().get("cases", CASE)).toMatchObject({ status: "confirmed", startDate: null, firstMeetingAt: MEETING });
  });

  it("giltig frånvaro kräver en orsak – personnummer stoppas, och orsaken står aldrig i loggen", async () => {
    expect(await register(amira(), { kind: "giltig" })).toMatchObject({ ok: false, error: "reason" });
    expect(await register(amira(), { kind: "giltig", reason: "   " })).toMatchObject({ ok: false, error: "reason" });
    expect(await register(amira(), { kind: "giltig", reason: "Ringde och var sjuk, 19900101-1234" })).toMatchObject({ ok: false, error: "pnr" });
    expect(await register(amira(), { kind: "giltig", reason: "x".repeat(301) })).toMatchObject({ ok: false, error: "reason" });
    expect(rows("first_meeting_no_shows")).toEqual([]);
    const res = await register(amira(), { kind: "giltig", reason: "  Ringde på morgonen och var sjuk.  " });
    expect(res).toMatchObject({ ok: true, kind: "giltig" });
    expect(rows("first_meeting_no_shows")[0]).toMatchObject({ kind: "giltig", reason: "Ringde på morgonen och var sjuk.", registeredBy: "u-amira" });
    const log = rows("audit_log").filter((x) => x.entityId === CASE);
    expect(JSON.stringify(log)).not.toContain("sjuk");
  });

  it("roller: coach, samordnare och avtalsansvarig – chef, admin, ekonom och kommunen nekas", async () => {
    for (const a of [as("u-karin"), as("u-robin"), as("u-lars"), as("k-omar")]) await expect(register(a), a.userId).rejects.toThrow();
    expect(rows("first_meeting_no_shows")).toEqual([]);
    expect(await register(sara())).toMatchObject({ ok: true });
    start();
    expect(await register(as("u-johan", "avtalsansvarig"))).toMatchObject({ ok: true });
  });

  it("kontrollerna: mötet har inte varit, ett ombokat möte, startad insats, inget möte – och samma möte en gång", async () => {
    rt.store.updateRow("cases", CASE, { firstMeetingAt: "2027-02-01T10:00" });
    expect(await register(erik(), { meetingAt: "2027-02-01T10:00" })).toMatchObject({ ok: false, error: "not_passed" });
    // Dialogen visade det gamla mötet: bokat om under tiden.
    expect(await register(erik())).toMatchObject({ ok: false, error: "conflict" });
    rt.store.updateRow("cases", CASE, { firstMeetingAt: null });
    expect(await register(erik())).toMatchObject({ ok: false, error: "no_meeting" });
    rt.store.updateRow("cases", CASE, { firstMeetingAt: MEETING, status: "active", startDate: "2027-01-29" });
    expect(await register(erik())).toMatchObject({ ok: false, error: "wrong_status" });
    rt.store.updateRow("cases", CASE, { status: "confirmed", startDate: "2027-02-01" });
    expect(await register(erik())).toMatchObject({ ok: false, error: "wrong_status" });
    rt.store.updateRow("cases", CASE, { startDate: null });
    expect(rows("first_meeting_no_shows")).toEqual([]);
    // Samma möte en gång: samma registrering igen svarar som första gången (ingen ny rad), en annan nekas.
    const first = await register(erik());
    expect(first.ok).toBe(true);
    expect(await register(erik())).toEqual(first);
    expect(await register(erik(), { kind: "giltig", reason: "Sjuk." })).toMatchObject({ ok: false, error: "already" });
    expect(await register(sara())).toMatchObject({ ok: false, error: "already" });
    expect(rows("first_meeting_no_shows")).toHaveLength(1);
    expect(rows("audit_log").filter((x) => x.action === "case.first_meeting_no_show")).toHaveLength(1);
  });

  it("precis när mötet börjar går det (Stockholms tid) – en minut före inte", async () => {
    start(fixedClock("2027-01-29T13:59"));
    expect(await register(erik())).toMatchObject({ ok: false, error: "not_passed" });
    start(fixedClock(MEETING));
    expect(await register(erik())).toMatchObject({ ok: true });
  });
});

describe("deltagarkortet, ombokningen och tidslinjen", () => {
  it("kortet: knappen före, rutan efter – med Boka nytt första möte (coachen) och Avsluta (coachen); samordnaren bokar men avslutar inte", async () => {
    const before = await card(erik());
    expect(before.noShow).toEqual({ canRegister: true, kinds: ["uteblev", "giltig"], missedBefore: false, registeredMeetings: [], current: null, canRebook: false, canClose: true });
    expect(before.start).toMatchObject({ firstMeetingAt: MEETING, startDate: "2027-01-29" });
    await register(erik());
    const after = await card(erik());
    expect(after.noShow).toMatchObject({
      canRegister: false, missedBefore: true, registeredMeetings: [MEETING], canRebook: true, canClose: true,
      current: { meetingAt: MEETING, kind: "uteblev", text: "Kom inte till första mötet 29 jan kl. 14.00 – uteblev utan att meddela.", reason: null },
    });
    // Starta insatsen finns inte längre: nästa steg är ett nytt första möte eller Avsluta.
    expect(after.start).toBeNull();
    const samordnare = await card(sara());
    expect(samordnare.noShow).toMatchObject({ canRegister: false, canRebook: true, canClose: false });
    expect(samordnare.start).toBeNull();
    // Chefen läser i läsläge: rutan utan knappar och utan orsak.
    expect((await card(as("u-karin"))).noShow).toMatchObject({ canRegister: false, canRebook: false, canClose: false, current: { kind: "uteblev", reason: null } });
  });

  it("orsaken syns bara för den som får ändra i ärendet", async () => {
    await register(erik(), { kind: "giltig", reason: "Sjuk enligt handläggaren." });
    expect((await card(sara())).noShow?.current?.reason).toBe("Sjuk enligt handläggaren.");
    expect((await card(as("u-karin"))).noShow?.current?.reason).toBeNull();
  });

  it("coachen bokar ett nytt första möte efter registreringen: bara mötet flyttas – kommunen får ingenting och orderbekräftelsen står kvar (Karims beslut 2026-11-27)", async () => {
    const at = "2027-02-03T10:00";
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at }, erik())).toMatchObject({ ok: false, error: "forbidden" });
    await register(erik());
    const before = rt.raw().get("cases", CASE)!;
    const out0 = rows("outbound_messages").length;
    const msg0 = rows("messages").length;
    const un0 = rows("user_notifications").length;
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at }, erik())).toMatchObject({ ok: true });
    // Bara mötet: planerat startdatum, planerat slut, planerade veckor och omfattningen står kvar som i orderbekräftelsen.
    expect(rt.raw().get("cases", CASE)).toEqual({ ...before, firstMeetingAt: at });
    expect(before).toMatchObject({ plannedStart: "2027-01-29", plannedEnd: "2027-04-02" });
    // Ingen ny version: den levererade orderbekräftelsen är fryst (utan att skickas) med det ursprungliga mötet.
    const confirmations = rows("reports").filter((r) => r.caseId === CASE && r.kind === "order_confirmation");
    expect(confirmations.map((r) => [r.version, r.superseded])).toEqual([[1, false]]);
    expect(confirmations[0].snapshot?.model).toMatchObject({ firstMeetingAt: MEETING, firstMeeting: expect.stringContaining("29 januari 2027") });
    // Inget mejl, inget meddelande och ingen notis till kommunen – bara kallelsen till deltagaren (tid och plats).
    const sent = rows("outbound_messages").slice(out0);
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((m) => m.template === "kallelse")).toBe(true);
    expect(JSON.stringify(sent)).not.toMatch(/kom inte|uteblev|giltig|frånvaro|orderbekräftelse/i);
    expect(rows("messages").length).toBe(msg0);
    expect(rows("user_notifications").slice(un0).filter((n) => n.recipientId === "k-omar")).toEqual([]);
    const log = rows("audit_log").filter((x) => x.action === "case.first_meeting_booked");
    expect(log.at(-1)?.details).toEqual({ at, rebooked: true, reason: "after_no_show" });
    expect(rows("audit_log").filter((x) => x.action === "report.delivered" && x.details.reason === "first_meeting_rebooked")).toEqual([]);
    // Det nya mötet har ingen registrering: kortet visar Starta insatsen från det nya mötets dag, och coachen kan inte boka om igen.
    // missedBefore: bokningsdialogen varnar inte för en sen tid (nyckeltalet räknar det första bokade mötet).
    const c = await card(erik());
    expect(c.noShow).toMatchObject({ canRegister: true, kinds: ["giltig"], missedBefore: true, current: null, canRebook: false });
    expect(c.start).toMatchObject({ firstMeetingAt: at, startDate: "2027-02-03" });
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: "2027-02-04T10:00" }, erik())).toMatchObject({ ok: false, error: "forbidden" });
    // Samordnaren bokar också om utan något till kommunen – ärendet har en registrering.
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: "2027-02-04T10:00" }, sara())).toMatchObject({ ok: true });
    expect(rows("reports").filter((r) => r.caseId === CASE && r.kind === "order_confirmation").map((r) => r.version)).toEqual([1]);
    expect(rt.raw().get("cases", CASE)).toMatchObject({ firstMeetingAt: "2027-02-04T10:00", plannedStart: "2027-01-29", plannedEnd: "2027-04-02" });
    // Registreringen står kvar i tidslinjen.
    const tl = await query<CaseTimeline>("arenden.kortTidslinje", { caseId: CASE, visa: "alla" }, erik());
    const entries = tl.months.flatMap((m) => m.entries).filter((e) => e.id.startsWith("fmns:"));
    expect(entries).toEqual([{ id: expect.stringMatching(/^fmns:/), at: MEETING, cat: "insatser", icon: "x-circle", title: "Kom inte till första mötet 29 jan kl. 14.00", sub: "Uteblev utan att meddela" }]);
  });

  it("samordnarens ombokning utan registrering är som förut: ny version av orderbekräftelsen, mejl och planerat slut räknas om", async () => {
    const at = "2027-02-03T10:00";
    const out0 = rows("outbound_messages").length;
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at }, sara())).toMatchObject({ ok: true });
    expect(rt.raw().get("cases", CASE)).toMatchObject({ firstMeetingAt: at, plannedStart: "2027-02-03", plannedEnd: "2027-04-09" });
    const confirmations = rows("reports").filter((r) => r.caseId === CASE && r.kind === "order_confirmation").sort((a, b) => a.version - b.version);
    expect(confirmations.map((r) => [r.version, r.superseded])).toEqual([[1, true], [2, false]]);
    expect(rows("outbound_messages").slice(out0).some((m) => m.template === "orderbekraftelse")).toBe(true);
    expect(rows("audit_log").filter((x) => x.action === "case.first_meeting_booked").at(-1)?.details).toMatchObject({ at, rebooked: true, plannedEnd: "2027-04-09" });
  });

  it("ett nytt möte efter planerat slut nekas: Mötet ligger efter planerat slut.", async () => {
    await register(erik());
    const res = await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: "2027-04-05T10:00" }, sara());
    expect(res).toMatchObject({ ok: false, error: "after_end", message: "Mötet ligger efter planerat slut." });
    expect(rt.raw().get("cases", CASE)).toMatchObject({ firstMeetingAt: MEETING });
  });

  it("andra och tredje gången deltagaren inte kommer: registrera och boka om efter varje gång – sedan en fjärde bokning", async () => {
    const meetings = [MEETING, "2027-02-01T10:00", "2027-02-02T10:00"];
    const after = ["2027-02-01T09:12", "2027-02-01T10:30", "2027-02-02T11:00"];
    for (let i = 0; i < meetings.length; i++) {
      rt.clock.set(after[i]);
      const r = await register(erik(), { meetingAt: meetings[i] });
      expect(r, `registrering ${i + 1}`).toMatchObject({ ok: true, kind: "uteblev" });
      const next = i + 1 < meetings.length ? meetings[i + 1] : "2027-02-03T10:00";
      expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: next }, erik()), `bokning ${i + 2}`).toMatchObject({ ok: true });
    }
    expect(rows("first_meeting_no_shows").map((x) => x.meetingAt)).toEqual(meetings);
    expect(rt.raw().get("cases", CASE)).toMatchObject({ firstMeetingAt: "2027-02-03T10:00", plannedStart: "2027-01-29", plannedEnd: "2027-04-02", startDate: null });
    expect(rows("reports").filter((r) => r.caseId === CASE && r.kind === "order_confirmation").map((r) => [r.version, r.superseded])).toEqual([[1, false]]);
    expect(rows("audit_log").filter((x) => x.action === "case.first_meeting_booked").map((x) => x.details.reason)).toEqual(["after_no_show", "after_no_show", "after_no_show"]);
    // Nyckeltalet räknar fortfarande det första bokade mötet.
    const c = await card(erik());
    expect(c.start).toMatchObject({ firstMeetingAt: "2027-02-03T10:00" });
  });

  it("giltig frånvaro före mötets tid – Deltagaren kan inte komma; uteblev först när mötet har varit (Karims beslut 2026-11-27)", async () => {
    // Mötet bokat om till onsdag 3 februari av samordnaren (ingen registrering än): ny version, som förut.
    const at = "2027-02-03T10:00";
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at }, sara())).toMatchObject({ ok: true });
    const before = await card(erik());
    expect(before.noShow).toMatchObject({ canRegister: true, kinds: ["giltig"] });
    expect(await register(erik(), { meetingAt: at })).toMatchObject({ ok: false, error: "not_passed" });
    const res = await register(erik(), { meetingAt: at, kind: "giltig", reason: "Ringde och kan inte komma." });
    expect(res).toMatchObject({ ok: true, kind: "giltig" });
    const c = await card(erik());
    expect(c.noShow?.current?.text).toBe("Kan inte komma till första mötet 3 feb kl. 10.00 – giltig frånvaro.");
    expect(c.start).toBeNull();
    // Tidslinjen: posten står när den registrerades (före mötet) och säger att deltagaren inte kan komma.
    const tl = await query<CaseTimeline>("arenden.kortTidslinje", { caseId: CASE, visa: "alla" }, erik());
    const entry = tl.months.flatMap((m) => m.entries).find((e) => e.id === `fmns:${res.noShowId}`);
    expect(entry).toMatchObject({ title: "Kan inte komma till första mötet 3 feb kl. 10.00", sub: "Giltig frånvaro" });
    expect(entry!.at < at).toBe(true);
    // Starta insatsen nekas tills ett nytt första möte är bokat.
    const start = await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-02-03", plan: defaultWeekPlan(BOTKYRKA_CONFIG, at) }, erik());
    expect(start).toMatchObject({ ok: false, error: "no_show", message: "Deltagaren kan inte komma till första mötet 3 feb kl. 10.00. Boka ett nytt första möte innan insatsen startar." });
    // Coachen bokar om – utan något till kommunen.
    const v = rows("reports").filter((r) => r.caseId === CASE && r.kind === "order_confirmation").length;
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: "2027-02-05T10:00" }, erik())).toMatchObject({ ok: true });
    expect(rows("reports").filter((r) => r.caseId === CASE && r.kind === "order_confirmation")).toHaveLength(v);
    // Kom deltagaren ändå tidigare, före det inställda mötet: starten går (registreringen gällde ett kommande möte).
    rt.clock.set("2027-02-02T15:00");
    const early = await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-02-02", meetingTime: "14:00", plan: defaultWeekPlan(BOTKYRKA_CONFIG, "2027-02-02T14:00") }, erik());
    expect(early).toMatchObject({ ok: true, movedMeetingAt: "2027-02-02T14:00", confirmationUpdated: false });
  });

  it("en ombokning tillbaka till en tid som redan är registrerad nekas – så att insatsen alltid går att starta eller registrera", async () => {
    const a = "2027-02-03T10:00";
    const b = "2027-02-04T10:00";
    expect((await register(erik())).ok).toBe(true);
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: a }, erik())).toMatchObject({ ok: true });
    // Deltagaren ringer före mötet: giltig frånvaro för A, sedan ett nytt möte B.
    expect(await register(erik(), { meetingAt: a, kind: "giltig", reason: "Ringde och kan inte komma." })).toMatchObject({ ok: true });
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: b }, erik())).toMatchObject({ ok: true });
    // Deltagaren kan komma vid A ändå – samordnaren försöker boka tillbaka: nekas, och ingen kallelse går ut.
    const out0 = rows("outbound_messages").length;
    const text = "Den tiden är redan registrerad som frånvaro. Välj en annan tid.";
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: a }, sara())).toMatchObject({ ok: false, error: "registered", message: text });
    expect(rt.raw().get("cases", CASE)).toMatchObject({ firstMeetingAt: b });
    expect(rows("outbound_messages")).toHaveLength(out0);
    // Kortet ger dialogen tiderna, så att den säger samma sak.
    expect((await card(sara())).noShow?.registeredMeetings).toEqual([MEETING, a]);
    // En annan tid samma dag går.
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: "2027-02-03T10:30" }, sara())).toMatchObject({ ok: true });
    // Tidig start på den registrerade tiden nekas också (samma regel som triggern cases_start_date_no_show_guard) – en annan tid går.
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: b }, sara())).toMatchObject({ ok: true });
    rt.clock.set("2027-02-03T10:45");
    const plan = defaultWeekPlan(BOTKYRKA_CONFIG, a);
    expect(await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-02-03", meetingTime: "10:00", plan }, erik())).toMatchObject({ ok: false, error: "registered", message: text });
    expect(rt.raw().get("cases", CASE)).toMatchObject({ status: "confirmed", startDate: null, firstMeetingAt: b });
    expect(await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-02-03", meetingTime: "10:30", plan }, erik())).toMatchObject({ ok: true, movedMeetingAt: "2027-02-03T10:30" });
  });

  it("tidig start efter en registrering: bara mötet flyttas till startdagen – planerat start och slut står kvar och kommunen får ingen ny version", async () => {
    await register(erik());
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: "2027-02-08T10:00" }, erik())).toMatchObject({ ok: true });
    const out0 = rows("outbound_messages").length;
    // Deltagaren kom i dag i stället (måndag 1 februari kl. 09.00).
    const res = await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-02-01", meetingTime: "09:00", plan: defaultWeekPlan(BOTKYRKA_CONFIG, "2027-02-01T09:00") }, erik());
    expect(res).toMatchObject({ ok: true, movedMeetingAt: "2027-02-01T09:00", plannedEnd: "2027-04-02", confirmationUpdated: false });
    expect(rt.raw().get("cases", CASE)).toMatchObject({ status: "active", startDate: "2027-02-01", firstMeetingAt: "2027-02-01T09:00", plannedStart: "2027-01-29", plannedEnd: "2027-04-02" });
    expect(rows("reports").filter((r) => r.caseId === CASE && r.kind === "order_confirmation").map((r) => [r.version, r.superseded])).toEqual([[1, false]]);
    expect(rows("outbound_messages").slice(out0).filter((m) => m.template === "orderbekraftelse")).toEqual([]);
    const log = rows("audit_log").filter((x) => x.action === "case.first_meeting_booked").at(-1)!;
    expect(log.details).toMatchObject({ at: "2027-02-01T09:00", reason: "came_earlier", afterNoShow: true });
    // Veckorna före starten faktureras från planerat startdatum: v. 4 (Ej startad) och v. 5 från starten.
    const weeks = billableWeeks(rt.raw().get("cases", CASE)!, { activities: [...rows("activities")], attendance: [...rows("attendance")] }, { now: "2027-02-01T09:30", cfg: BOTKYRKA_CONFIG });
    expect(weeks.map((w) => [w.key, !!w.notStarted])).toEqual([["2027-W04", true], ["2027-W05", false]]);
  });

  it("fakturering: utan planerat startdatum i ärendet räknas veckorna från orderbekräftelsens möte – inte från det flyttade mötet", async () => {
    // En äldre rad utan planned_start (accept sätter det sedan länge): planerat startdatum är då första mötets dag, 29 januari.
    rt.store.updateRow("cases", CASE, { plannedStart: null });
    const weeks = (now: string) => billableWeeks(rt.raw().get("cases", CASE)!, { activities: [...rows("activities")], attendance: [...rows("attendance")] }, { now, cfg: BOTKYRKA_CONFIG })
      .map((w) => [w.key, !!w.notStarted]);
    expect(weeks("2027-02-04T12:00")).toEqual([["2027-W04", true], ["2027-W05", true]]);
    // Ett nytt möte efter registreringen flyttar bara mötet – planerat startdatum sätts till orderbekräftelsens dag, så att vecka 4
    // fortfarande faktureras.
    expect((await register(erik())).ok).toBe(true);
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: "2027-02-03T10:00" }, erik())).toMatchObject({ ok: true });
    expect(rt.raw().get("cases", CASE)).toMatchObject({ plannedStart: "2027-01-29", firstMeetingAt: "2027-02-03T10:00" });
    expect(weeks("2027-02-04T12:00")).toEqual([["2027-W04", true], ["2027-W05", true]]);
    // En tidig start efter det flyttar mötet igen – planerat startdatum står kvar.
    rt.clock.set("2027-02-02T11:00");
    const res = await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-02-02", meetingTime: "10:00", plan: defaultWeekPlan(BOTKYRKA_CONFIG, "2027-02-02T10:00") }, erik());
    expect(res).toMatchObject({ ok: true, movedMeetingAt: "2027-02-02T10:00", confirmationUpdated: false });
    expect(rt.raw().get("cases", CASE)).toMatchObject({ startDate: "2027-02-02", plannedStart: "2027-01-29", firstMeetingAt: "2027-02-02T10:00" });
    expect(weeks("2027-02-04T12:00")).toEqual([["2027-W04", true], ["2027-W05", false]]);
  });

  it("insatsen startas inte på mötet som deltagaren inte kom till – först efter ett nytt första möte, från det mötets dag", async () => {
    await register(erik());
    const plan = defaultWeekPlan(BOTKYRKA_CONFIG, MEETING);
    const acts0 = rows("activities").length;
    for (const [actor, startDate] of [[erik(), "2027-01-29"], [erik(), "2027-02-01"], [sara(), "2027-02-02"]] as const) {
      const res = await cmd("arenden.caseStart", { caseId: CASE, startDate, plan }, actor);
      expect(res, startDate).toMatchObject({ ok: false, error: "no_show" });
      expect(res.message).toBe("Deltagaren kom inte till första mötet 29 jan kl. 14.00. Boka ett nytt första möte innan insatsen startar – eller avsluta insatsen om deltagaren aldrig kom.");
    }
    expect(rt.raw().get("cases", CASE)).toMatchObject({ status: "confirmed", startDate: null });
    expect(rows("activities")).toHaveLength(acts0);
    // Nytt första möte onsdag 3 februari: Starta insatsen från den dagen.
    const at = "2027-02-03T10:00";
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at }, erik())).toMatchObject({ ok: true });
    expect((await card(erik())).start).toMatchObject({ firstMeetingAt: at, startDate: "2027-02-03" });
    expect(await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-02-03", plan: defaultWeekPlan(BOTKYRKA_CONFIG, at) }, erik())).toMatchObject({ ok: true });
    expect(rt.raw().get("cases", CASE)).toMatchObject({ status: "active", startDate: "2027-02-03" });
    expect((await card(erik())).noShow).toBeNull();
    // Registreringen ligger kvar men skapade inga tillfällen eller närvaro – tillfällena kommer från veckoplanen, från 3 februari.
    expect(rows("first_meeting_no_shows")).toHaveLength(1);
    expect(rows("attendance").filter((x) => x.caseId === CASE)).toEqual([]);
    expect(rows("activities").filter((x) => x.caseId === CASE && x.startsAt < "2027-02-03")).toEqual([]);
  });

  it("ett nytt möte senare samma dag: insatsen startar den dagen och veckan är debiterbar", async () => {
    start(demoClock("2027-01-29T15:00"));
    expect((await register(erik())).ok).toBe(true);
    const at = "2027-01-29T16:00";
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at }, erik())).toMatchObject({ ok: true });
    // Deltagaren kom kl. 16.00: Starta insatsen från det nya mötets dag – samma dag som deltagaren inte kom till mötet kl. 14.00.
    expect((await card(erik())).start).toMatchObject({ firstMeetingAt: at, startDate: "2027-01-29" });
    const plan = defaultWeekPlan(BOTKYRKA_CONFIG, at);
    // Dagen före (deltagaren kom före det bokade mötet, Karims beslut 2026-11-09) går inte här: insatsen startar aldrig före ett
    // möte som deltagaren enligt registreringen inte kom till.
    const earlier = await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-01-28", plan }, erik());
    expect(earlier).toMatchObject({ ok: false, error: "no_show" });
    expect(earlier.message).toBe("Det är registrerat att deltagaren inte kom till första mötet 29 jan kl. 14.00. Insatsen kan inte starta före det – välj en senare dag eller ett senare klockslag för mötet.");
    expect(rt.raw().get("cases", CASE)).toMatchObject({ status: "confirmed", startDate: null, firstMeetingAt: at });
    expect(await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-01-29", plan }, erik())).toMatchObject({ ok: true });
    const c = rt.raw().get("cases", CASE)!;
    expect(c).toMatchObject({ status: "active", startDate: "2027-01-29" });
    // Veckan med mötet (v. 4) är debiterbar, som för vilken insats som helst som startar en fredag.
    const weeks = billableWeeks(c, { activities: [...rows("activities")], attendance: [...rows("attendance")] }, { now: "2027-02-05T12:00", cfg: BOTKYRKA_CONFIG });
    expect(weeks.map((w) => w.key)).toEqual(["2027-W04", "2027-W05"]);
  });

  it("bokningen prövas på servern för alla roller: inte passerad, en ny tid och en arbetsdag – inga utskick och ingen ny orderbekräftelse när den nekas", async () => {
    await register(erik());
    const snapshot = () => ({ out: rows("outbound_messages").length, reps: rows("reports").length, c: rt.raw().get("cases", CASE) });
    const before = snapshot();
    const bad: [string, string][] = [["2027-01-29T14:00", "past"], ["2027-02-01T08:00", "past"], ["2027-02-06T10:00", "not_working_day"], ["2027-01-22T10:00", "past"]];
    for (const actor of [erik(), sara()]) {
      for (const [at, error] of bad) expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at }, actor), `${actor.userId} ${at}`).toMatchObject({ ok: false, error });
    }
    expect(snapshot()).toEqual(before);
    // Samma tid som det bokade mötet igen (dubbelklick, två flikar): nekas – en orderbekräftelse och en kallelse, inte tre.
    const at = "2027-02-03T10:00";
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at }, sara())).toMatchObject({ ok: true });
    const once = snapshot();
    for (const actor of [sara(), as("u-johan", "avtalsansvarig")]) {
      expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at }, actor)).toMatchObject({ ok: false, error: "same_time", message: "Första mötet är redan bokat 3 feb kl. 10.00. Välj en annan tid." });
    }
    expect(snapshot()).toEqual(once);
    expect(rows("reports").filter((r) => r.caseId === CASE && r.kind === "order_confirmation" && !r.superseded)).toHaveLength(1);
  });

  it("Avsluta – deltagaren kom aldrig: coachen avslutar det bekräftade ärendet med en orsak som coachen väljer", async () => {
    await register(erik());
    const res = await cmd("arenden.caseClose", { caseId: CASE, endDate: "2027-02-01", endReason: "avbrott_deltagarens_val", verified: false }, erik());
    expect(res).toMatchObject({ ok: true });
    expect(rt.raw().get("cases", CASE)).toMatchObject({ status: "closed", endReason: "avbrott_deltagarens_val", startDate: null });
    expect((await card(erik())).noShow).toBeNull();
  });
});

describe("Min vecka", () => {
  it("coachen: raden för mötet som har varit får Deltagaren kom inte – efter registreringen blir den Boka nytt första möte", async () => {
    type Row = { caseId: string; noShow: { text: string } | null; canRegisterNoShow: boolean };
    const toStart = async () => (await query<{ toStart: Row[] }>("coach.minVecka", {}, erik())).toStart.find((x) => x.caseId === CASE);
    expect(await toStart()).toMatchObject({ noShow: null, canRegisterNoShow: true });
    await register(erik());
    expect(await toStart()).toMatchObject({ noShow: { text: "Kom inte till första mötet 29 jan kl. 14.00 – uteblev utan att meddela." }, canRegisterNoShow: false });
  });

  it("före mötets tid (mötesdagen): coachens och samordnarens rad erbjuder Deltagaren kan inte komma – giltig frånvaro", async () => {
    start(demoClock("2027-01-29T09:00"));
    type Row = { caseId: string; noShow: { text: string } | null; canRegisterNoShow: boolean; noShowBeforeMeeting: boolean };
    const coachRow = async () => (await query<{ toStart: Row[] }>("coach.minVecka", {}, erik())).toStart.find((x) => x.caseId === CASE);
    const coordRow = async () => (await query<{ toStart: Row[] }>("inkorg.start", {}, sara())).toStart.find((x) => x.caseId === CASE);
    expect(await coachRow()).toMatchObject({ noShow: null, canRegisterNoShow: true, noShowBeforeMeeting: true });
    expect(await coordRow()).toMatchObject({ noShow: null, canRegisterNoShow: true, noShowBeforeMeeting: true });
    // Kortet erbjuder bara giltig frånvaro – registreringen gör raden till Boka nytt första möte.
    expect((await card(erik())).noShow).toMatchObject({ canRegister: true, kinds: ["giltig"] });
    expect(await register(erik(), { kind: "giltig", reason: "Ringde och kan inte komma." })).toMatchObject({ ok: true });
    expect(await coachRow()).toMatchObject({ noShow: { text: "Kan inte komma till första mötet 29 jan kl. 14.00 – giltig frånvaro." }, canRegisterNoShow: false });
    expect(await coordRow()).toMatchObject({ noShow: { text: "Kan inte komma till första mötet 29 jan kl. 14.00 – giltig frånvaro." }, canRegisterNoShow: false });
  });

  it("efter mötets tid: raden säger Deltagaren kom inte (noShowBeforeMeeting false)", async () => {
    type Row = { caseId: string; noShowBeforeMeeting: boolean };
    expect((await query<{ toStart: Row[] }>("coach.minVecka", {}, erik())).toStart.find((x) => x.caseId === CASE)).toMatchObject({ noShowBeforeMeeting: false });
    expect((await query<{ toStart: Row[] }>("inkorg.start", {}, sara())).toStart.find((x) => x.caseId === CASE)).toMatchObject({ noShowBeforeMeeting: false });
  });

  it("samordnaren: samma rad med underlaget för bokningen", async () => {
    type Row = { caseId: string; noShow: { text: string } | null; canRegisterNoShow: boolean; rebook: { caseId: string; caseNumber: string } };
    const toStart = async () => (await query<{ toStart: Row[] }>("inkorg.start", {}, sara())).toStart.find((x) => x.caseId === CASE);
    expect(await toStart()).toMatchObject({ noShow: null, canRegisterNoShow: true, rebook: { caseId: CASE, caseNumber: "BOT-27-0043" } });
    await register(sara());
    expect(await toStart()).toMatchObject({ noShow: { text: expect.stringContaining("uteblev utan att meddela") }, canRegisterNoShow: false });
  });
});

describe("räknas aldrig – och kommunen ser ingenting", () => {
  it("fakturering, veckorapporter, KPI:er, rapporter och ekonomens ärende är oförändrade med en registrering", async () => {
    start(fixedClock());
    const lars = as("u-lars");
    const karin = as("u-karin");
    const snapshot = async () => stable({
      runJan: await query("ekonomi.run", { month: "2027-01" }, lars), runFeb: await query("ekonomi.run", { month: "2027-02" }, lars),
      ekoCase: await query("ekonomi.case", { caseId: CASE }, lars), overview: await query("ledning.overview", {}, karin), reports: await query("rapporter.lista", {}, sara()),
      weekly: weeklyReport({ cases: [...rows("cases")], activities: [...rows("activities")], attendance: [...rows("attendance")], deviations: [...rows("deviations")] }, "k-omar", "2027-W04", { now: DEMO_START }),
      billable: billableWeeks(rt.raw().get("cases", CASE)!, { activities: [...rows("activities")], attendance: [...rows("attendance")] }, { now: DEMO_START, cfg: BOTKYRKA_CONFIG }),
    });
    const before = await snapshot();
    expect((await register(erik(), { kind: "giltig", reason: "Sjuk enligt handläggaren." })).ok).toBe(true);
    expect(await snapshot()).toBe(before);
    // Beställningen faktureras från planerat startdatum (Karims beslut 2026-11-25) – registreringen ändrar ingenting.
    expect(JSON.parse(before).billable.map((w: { key: string; notStarted?: boolean }) => [w.key, w.notStarted])).toEqual([["2027-W04", true], ["2027-W05", true]]);
  });

  it("Första möte inom en vecka räknar det första bokade mötet: en sen ombokning efter registreringen gör inte ärendet sent (Karims beslut 2026-11-09)", async () => {
    start(fixedClock());
    type Kpi = { key: string; value: string; sub: string; late: { caseId: string }[] };
    const inbox = async () => (await query<{ kpis: Kpi[] }>("inkorg.start", {}, sara())).kpis.find((k) => k.key === "forsta_mote_inom_en_vecka");
    const mgmt = async () => stable((await query<{ sla: unknown }>("ledning.overview", {}, as("u-karin"))).sla);
    const before = { inbox: await inbox(), mgmt: await mgmt() };
    expect(before.inbox?.late.map((x) => x.caseId)).not.toContain(CASE);
    expect((await register(erik())).ok).toBe(true);
    // Det nya mötet ligger långt efter avtalets gräns (en vecka från beställningen).
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: "2027-02-15T10:00" }, sara())).toMatchObject({ ok: true });
    expect({ inbox: await inbox(), mgmt: await mgmt() }).toEqual(before);
  });

  it("kommunens svar (start, deltagarlistan, deltagarens sida och rapporterna) är desamma och har inget spår av registreringen", async () => {
    start(fixedClock());
    const omar = as("k-omar");
    const snapshot = async () => stable({
      start: await query("kommun.start", {}, omar), list: await query("kommun.deltagareLista", {}, omar), case: await query("kommun.deltagare", { caseId: CASE }, omar),
      reports: await query("kommun.rapporter", {}, omar),
    });
    const before = await snapshot();
    const res = await register(erik(), { kind: "giltig", reason: "Sjuk enligt handläggaren." });
    expect(res.ok).toBe(true);
    const after = await snapshot();
    expect(after).toBe(before);
    expect(after).not.toMatch(/kom inte|uteblev|giltig frånvaro|Sjuk enligt|fmns/i);
    // Kommunen läser inte raden – inte heller direkt i tabellen (policyn).
    expect(await new MemoryRepo<Tables>(rt.store, omar, POLICIES).table("first_meeting_no_shows").list()).toEqual([]);
    // Och inget mejl eller meddelande till kommunen eller deltagaren.
    expect(rows("outbound_messages").filter((m) => m.caseId === CASE && m.createdAt >= DEMO_START)).toEqual([]);
  });

  it("efter ett nytt första möte visar ingen av kommunens frågor den flyttade tiden – bara mötet ur orderbekräftelsen (Karims beslut 2026-11-27)", async () => {
    start(fixedClock());
    const omar = as("k-omar");
    const moved = "2027-02-03T10:00";
    const conf = rows("reports").find((r) => r.caseId === CASE && r.kind === "order_confirmation")!;
    const allQueries = async () => stable({
      start: await query("kommun.start", {}, omar), list: await query("kommun.deltagareLista", {}, omar), case: await query("kommun.deltagare", { caseId: CASE }, omar),
      reports: await query("kommun.rapporter", {}, omar),
      doc: await query("rapporter.dokument", { reportId: conf.id }, omar),
    });
    const noMovedTime = (json: string) => {
      expect(json).not.toContain(moved);
      expect(json).not.toMatch(/3 feb(ruari)?( 2027)? kl(ockan)?\.? 10\.00/i);
    };
    expect((await register(erik())).ok).toBe(true);
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: moved }, erik())).toMatchObject({ ok: true });
    const after = await allQueries();
    noMovedTime(after);
    const kc = await query<{ kind: string; case: { firstMeetingAt: string | null; plannedStart: string | null } }>("kommun.deltagare", { caseId: CASE }, omar);
    expect(kc.case).toMatchObject({ firstMeetingAt: MEETING, plannedStart: "2027-01-29" });
    const list = await query<{ rows: { id: string; firstMeetingAt: string | null }[] }>("kommun.deltagareLista", {}, omar);
    expect(list.rows.find((r) => r.id === CASE)?.firstMeetingAt).toBe(MEETING);
    // Efter starten visar portalen startdatumet som vanligt.
    expect(await cmd("arenden.caseStart", { caseId: CASE, startDate: "2027-02-03", plan: defaultWeekPlan(BOTKYRKA_CONFIG, moved) }, erik())).toMatchObject({ ok: true });
    expect((await query<{ case: { startDate: string | null } }>("kommun.deltagare", { caseId: CASE }, omar)).case.startDate).toBe("2027-02-03");
  });

  it("handläggaren utan konto (mejlavrop, orderbekräftelsen till ingen) som skapar ett konto själv: portalen visar mötet ur orderbekräftelsen", async () => {
    start(fixedClock());
    const email = "ny.handlaggare@botkyrka.se";
    const moved = "2027-02-03T10:00";
    // Läget efter ett mejlavrop från en handläggare utan konto: ingen beställare och orderbekräftelsen levererad till ingen.
    rt.store.updateRow("cases", CASE, { referrerId: null, referrerEmail: email });
    const conf = rows("reports").find((r) => r.caseId === CASE && r.kind === "order_confirmation")!;
    rt.store.updateRow("reports", conf.id, { deliveredTo: [] });
    const res = await rt.selfRegister(email);
    if (!res.ok) throw new Error(res.reason);
    expect(res.linkedCases).toBe(1);
    expect(rt.raw().get("cases", CASE)).toMatchObject({ referrerId: res.profileId });
    // Det nya kontot är mottagare av orderbekräftelsen – och kan läsa den.
    expect(rt.raw().get("reports", conf.id)!.deliveredTo).toEqual([res.profileId]);
    const me = actorFor(rt.raw(), res.profileId)!;
    expect(await new MemoryRepo<Tables>(rt.store, me, POLICIES).table("reports").get(conf.id)).toMatchObject({ id: conf.id });
    // Revisionsloggen har bara id:n – ingen adress.
    expect(JSON.stringify(rows("audit_log").at(-1))).not.toContain(email);
    expect((await register(erik())).ok).toBe(true);
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: moved }, erik())).toMatchObject({ ok: true });
    const kc = await query<{ case: { firstMeetingAt: string | null } }>("kommun.deltagare", { caseId: CASE }, me);
    expect(kc.case.firstMeetingAt).toBe(MEETING);
    const list = await query<{ rows: { id: string; firstMeetingAt: string | null }[] }>("kommun.deltagareLista", {}, me);
    expect(list.rows.find((r) => r.id === CASE)?.firstMeetingAt).toBe(MEETING);
    expect(stable({ list, case: await query("kommun.deltagare", { caseId: CASE }, me), start: await query("kommun.start", {}, me) })).not.toContain(moved);
  });

  it("också en orderbekräftelse som frystes före beslutet (utan mötets tid i ögonblicksbilden): portalen visar det ursprungliga mötet", async () => {
    start(fixedClock());
    const omar = as("k-omar");
    const moved = "2027-02-03T10:00";
    const conf = rows("reports").find((r) => r.caseId === CASE && r.kind === "order_confirmation")!;
    // Kommunen öppnade orderbekräftelsen före beslutet: den frystes då, utan mötets datum och tid.
    expect(await cmd("rapporter.snapshot", { reportIds: [conf.id] }, omar)).toMatchObject({ ok: true, reportIds: [conf.id] });
    const frozen = rt.raw().get("reports", conf.id)!;
    expect(frozen.snapshot?.model).toBeTruthy();
    const { firstMeetingAt, ...older } = frozen.snapshot!.model as Record<string, unknown>;
    void firstMeetingAt;
    rt.store.updateRow("reports", conf.id, { snapshot: { ...frozen.snapshot!, model: older } });
    expect((await query<{ case: { firstMeetingAt: string | null } }>("kommun.deltagare", { caseId: CASE }, omar)).case.firstMeetingAt).toBe(MEETING);
    expect((await register(erik())).ok).toBe(true);
    expect(await cmd("arenden.caseBookFirstMeeting", { caseId: CASE, at: moved }, erik())).toMatchObject({ ok: true });
    const json = stable({
      list: await query("kommun.deltagareLista", {}, omar), case: await query("kommun.deltagare", { caseId: CASE }, omar),
      doc: await query("rapporter.dokument", { reportId: conf.id }, omar),
    });
    expect(json).not.toContain(moved);
    expect((await query<{ case: { firstMeetingAt: string | null } }>("kommun.deltagare", { caseId: CASE }, omar)).case.firstMeetingAt).toBe(MEETING);
    expect((rt.raw().get("reports", conf.id)!.snapshot!.model as { firstMeetingAt?: string }).firstMeetingAt).toBe(MEETING);
  });
});
