// Tester för områdets hanterare: ledningsvyns vy-modeller (samma siffror som den gamla prototypen för testdatat
// 1 feb 2027 kl. 09.12), behörighet, pulsens minsta antal och registret över avtalsavvikelser (prototypens cdev.save/cdev.close).
// Beslut 2026-10-07: kommunens chef är borttagen – åtgärdsplanen lämnas till kommunen utanför Miljonmatch (inget mejl) och
// avtalsansvarig registrerar kommunens godkännande (ledning.cdevCustomerApproved).
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/api/server";
import { normalizePnr, decodeTestPnr } from "@/data/seed";
import "./handlers";
import {
  alertAck, cdevClose, cdevCustomerApproved, cdevDetail, cdevMonth, cdevRegister, cdevSave, ledningAreas, ledningCoaches, ledningHead, ledningOverview, ledningPulse,
} from "./api";
import { testRuntime } from "./test-runtime";

let rt: ReturnType<typeof testRuntime>;
beforeEach(() => {
  rt = testRuntime();
});
const karin = () => rt.as("u-karin", "chef");
const sara = () => rt.as("u-sara", "samordnare");
const johan = () => rt.as("u-johan", "avtalsansvarig");

/** Namn och personnummer på deltagare – får aldrig finnas i utskick. */
const pii = () =>
  rt.rows("persons").flatMap((p) => [p.firstName, p.lastName, normalizePnr(decodeTestPnr(p.personnummerEnc))]).filter((x) => x && x.length >= 4);

describe("ledningsvyn", () => {
  it("sidhuvudet: avtal och antal flaggor", async () => {
    expect(await rt.query(ledningHead, {}, karin())).toEqual({ customerName: "Botkyrka kommun", contractNumber: "332026110", alertCount: 11 });
  });

  it("resultat och KPI:er har den gamla prototypens siffror", async () => {
    const d = await rt.query(ledningOverview, {}, karin());
    expect(d.targets).toEqual({ contract: 0.32, internal: 0.35, minN: 10 });
    expect(d.rolling).toMatchObject({ num: 43, den: 127, prelim: 2, excluded: 7, status: "below_internal", minN: 10 });
    expect(d.sinceStart).toMatchObject({ num: 43, den: 127 });
    expect(d.forecast).toEqual({ value: 0.44966442953020136, candidates: 22, withOffer: 4, offerOnly: 0.37404580152671757, prelim: 2 });
    expect(d.trend.map((r) => [r.month, r.num, r.den])).toEqual([["2026-09", 0, 0], ["2026-10", 4, 6], ["2026-11", 7, 34], ["2026-12", 13, 37], ["2027-01", 19, 50]]);
    expect(d.resultDefinitionUnset).toBe(true);
    expect([d.alertCount, d.criticalCount, d.flagAlerts.length, d.escalatedCount]).toEqual([11, 3, 8, 3]);
    // Resultatflaggan först, eskaleringarna inte bland flaggorna (de visas under Tidig uppmärksamhet)
    expect(d.flagAlerts[0].key).toBe("kpi:resultatgrad:internal");
    expect(d.flagAlerts.some((a) => a.kind === "no_progress_escalated")).toBe(false);
    // Chefen ser ofakturerade veckor utan kronor och kan inte öppna Ekonomi (beslut 5) – länken går till ärendet.
    const unbilledAlert = d.flagAlerts.find((a) => a.kind === "unbilled");
    expect(unbilledAlert?.link).toEqual({ href: "/arenden/case-260121", label: "Öppna ärendet" });
    expect(unbilledAlert?.text).toBe("BOT-26-0121: 2 veckor. Preskription två månader efter utfört arbete.");
    expect(d.flagAlerts.find((a) => a.kind === "report_overdue")?.link?.label).toBe("Öppna rapporten");
    // Länkar till ledningsvyn själv visas inte
    expect(d.flagAlerts.find((a) => a.kind === "pulse_low")?.link).toBeNull();
    expect(d.early.map((g) => [g.coachName, g.reminders, g.cases.map((c) => [c.caseNumber, c.streak])])).toEqual([
      ["Amira Haddad", 4, [["BOT-26-0148", 3]]],
      ["Leila Nouri", 3, [["BOT-26-0178", 2]]],
      ["Mats Holm", 4, [["BOT-27-0016", 2]]],
    ]);
    expect(d.sla.rows.map((r) => [r.key, r.num, r.den, r.status])).toEqual([
      ["avrop_besvarade_i_tid", 45, 47, "below_internal"],
      ["forsta_mote_inom_en_vecka", 43, 46, "below_internal"],
      ["veckorapporter_i_tid", 16, 16, "ok"],
      ["manadsrapporter_i_tid", 107, 108, "below_internal"],
    ]);
    expect([d.sla.targetText, d.sla.overdueCount, d.sla.seesSlaStats]).toEqual(["internt mål 100\u00a0%", 1, false]);
    // Antal veckor och ärenden – inga kronor för chefen (beslut 5, 2026-10-07).
    expect(d.unbilled).toMatchObject({ weeks: 4, oldestDays: 57, warningDays: 45, canOpenBilling: false });
    expect(d.unbilled).not.toHaveProperty("totalOre");
    expect(d.unbilled?.cases.map((c) => c.caseNumber)).toEqual(["BOT-26-0117", "BOT-26-0121"]);
    expect(d.cds.open).toBe(2);
    expect(d.cds.warnings).toBe(0);
    expect(d.cds.warningsBeforeTermination).toBe(3);
    expect(d.cds.openPlans.map((x) => x.sla?.label)).toEqual(["Senast 5 feb kl. 16.00", "Senast 12 feb kl. 16.00"]);
    // Kommunens bild: senast levererade beställarrapporten (december) och utkastet för januari
    expect(d.customer.latest).toEqual({ id: "rep-16698", month: "2026-12", deliveredAt: "2027-01-12T10:05" });
    // Rapportens resultattabell som kommunen fick den (Karims beslut 2026-11-25): Resultat och Avbrott, exakta antal – ingen
    // resultatgrad och inget avtalsmål.
    expect(d.customer.results).toEqual({
      cols: ["Period", "Resultat (arbete eller studier)", "Avbrott"],
      rows: [
        { key: "December 2026", cells: ["December 2026", "13", "5"] },
        { key: "Rullande 6 månader", cells: ["Rullande 6 månader", "24", "15"] },
        { key: "Sedan avtalets start", cells: ["Sedan avtalets start", "24", "15"] },
      ],
    });
    expect(d.customer.next).toEqual({ id: "rep-16699", month: "2027-01" });
    expect(JSON.stringify(d.customer)).not.toMatch(/contractTarget|rolling|0\.32|färre än/);
    expect(d.kpis.map((k) => k.key)).toEqual(["resultatgrad", "avrop_besvarade_i_tid", "forsta_mote_inom_en_vecka", "veckorapporter_i_tid", "manadsrapporter_i_tid", "narvarograd", "nojdhet"]);
    // Vy-modellen innehåller inga hela ärenden (KpiValue.late tas bort)
    expect(JSON.stringify(d)).not.toMatch(/personId|personnummer/);
  });

  it("per coach, per avtalsområde och pulsmätningen", async () => {
    const c = await rt.query(ledningCoaches, {}, karin());
    expect(c.rows.map((r) => [r.name, r.active, r.rr.num, r.rr.den, r.att, r.reg, r.wkOk, r.wk, r.docMedian, r.reminders, r.escalated])).toEqual([
      ["Amira Haddad", 14, 4, 14, 124, 143, 39, 49, 9, 4, 1],
      ["Erik Sjöberg", 20, 14, 31, 176, 203, 55, 66, 8, 2, 0],
      ["Leila Nouri", 16, 9, 32, 187, 208, 53, 67, 8.5, 3, 1],
      ["Mats Holm", 21, 10, 29, 175, 207, 52, 68, 8, 4, 1],
      ["Sofia Grahn", 20, 6, 21, 177, 189, 53, 62, 9, 4, 0],
      // Rollen handledare bort (beslut 2026-10-09): de tre som var handledare är coacher utan egna ärenden.
      ["Petra Ek", 0, 0, 0, 0, 0, 0, 0, null, 0, 0],
      ["David Olsson", 0, 0, 0, 0, 0, 0, 0, null, 0, 0],
      ["Hanna Strand", 0, 0, 0, 0, 0, 0, 0, null, 0, 0],
    ]);
    expect(c.total).toEqual({ active: 91, reminders: 17, escalated: 3, att: 839, reg: 950, wk: 312, wkOk: 252 });
    expect(c.allDoc).toBe(8);
    const a = await rt.query(ledningAreas, {}, karin());
    expect(a.rows).toHaveLength(12);
    expect([a.total, a.monthActive, a.all.num]).toEqual([{ active: 91, closed: 134 }, 134, 43]);
    expect(a.rows.filter((r) => r.rr.den < a.minN).length).toBe(6);
    const p = await rt.query(ledningPulse, {}, karin());
    // De äldre länkarna (vecka 2 och avslut) skapades utan token och skickades aldrig – de räknas inte som utskick (isPulseSend).
    // Utskicken är decemberutskickets 81 mejl (Karims beslut 2026-11-25, seed/decisions-2026-11-25-puls.ts), med 49 svar; svaren
    // är 175 på den äldre enkäten och 49 på Puls & kvalitetsmätningen (rullande tre månader).
    expect(p).toMatchObject({ invites: 81, responses: 224, satisfiedRange: "4–5 och 4–6" });
    expect(p.responseRate).toBeCloseTo(49 / 81);
    expect(p.current).toMatchObject({ max: 6, satisfiedFrom: 4, n: 49, overall: { n: 49, counts: [0, 4, 5, 12, 15, 13] } });
    expect(p.old).toMatchObject({ n: 175, overall: { n: 175, counts: [3, 11, 26, 69, 66] } });
    expect(p.old.priorities?.[0]).toEqual(["praktik", 45]);
    expect([p.lowOpen, p.contactRequested, p.perCoach.length]).toEqual([1, 3, 8]); // åtta coacher sedan 2026-10-09 (tre utan ärenden)
  });

  it("pulsens aggregat lämnas bara ut från minsta antal svar", async () => {
    // Behåll bara fyra svar (avtalets minsta antal är 5)
    const rs = rt.rows("pulse_responses");
    const keep = rs.filter((x) => x.submittedAt >= "2026-11-01").slice(0, 4);
    rs.splice(0, rs.length, ...keep);
    const p = await rt.query(ledningPulse, {}, karin());
    expect(p.satisfaction).toBeNull();
    // Fem-svarsregeln gäller varje fördelning för sig.
    for (const d of [p.old.overall, p.old.closer, p.old.support, p.current.overall, p.current.coach, p.current.activities, p.current.closer]) {
      expect(d.counts).toBeNull();
      expect(d.share).toBeNull();
    }
    expect(p.old.priorities).toBeNull();
    expect(p.perCoach.every((x) => x.satisfaction === null && x.coach === null && x.responseRate === null)).toBe(true);
  });

  it("bara chef/controller får läsa ledningsvyn", async () => {
    for (const actor of [rt.as("u-amira", "coach"), sara(), johan(), rt.as("k-maria", "kommun_handlaggare"), rt.as("u-lars", "ekonom")]) {
      await expect(rt.query(ledningOverview, {}, actor)).rejects.toBeInstanceOf(ApiError);
    }
  });

  it("skyddade personuppgifter (vilande spärr påslagen) syns aldrig i ledningens vy-modeller", async () => {
    // Testdatat har inga skyddade personer sedan 2026-10-07 – spärren slås på för personen i case-260120.
    const c = rt.rows("cases").find((x) => x.id === "case-260120")!;
    Object.assign(rt.rows("persons").find((x) => x.id === c.personId)!, { protectedIdentity: true });
    const prot = rt.rows("persons").filter((x) => x.protectedIdentity);
    expect(prot.length).toBe(1);
    const all = JSON.stringify([
      await rt.query(ledningOverview, {}, karin()), await rt.query(ledningCoaches, {}, karin()), await rt.query(ledningAreas, {}, karin()), await rt.query(ledningPulse, {}, karin()),
    ]);
    for (const x of prot) {
      expect(all).not.toContain(x.lastName);
      expect(all).not.toContain(normalizePnr(decodeTestPnr(x.personnummerEnc)));
    }
  });

  it("kvittera resultatflaggan och en eskalering (alert.ack)", async () => {
    expect(await rt.command(alertAck, { key: "kpi:resultatgrad:internal", plan: "Genomgång torsdag." }, karin())).toEqual({ ok: true });
    expect(await rt.command(alertAck, { key: "noprog_esc:case-260148:2027-W04", plan: "Avstämning med coachen." }, karin())).toEqual({ ok: true });
    const d = await rt.query(ledningOverview, {}, karin());
    expect(d.rrAlert).toBeNull();
    expect(d.rrAckAt).toBe("2027-02-01T09:13");
    expect([d.alertCount, d.flagAlerts.length, d.acked.length]).toEqual([9, 7, 2]);
    expect(d.acked.find((a) => a.key === "kpi:resultatgrad:internal")?.ack).toEqual({ byName: "Karin Wallin", at: "2027-02-01T09:13", plan: "Genomgång torsdag." });
    expect(d.early[0].cases[0].ack).toEqual({ byName: "Karin Wallin", at: "2027-02-01T09:14", plan: "Avstämning med coachen." });
    expect(rt.rows("audit_log").filter((l) => l.action === "alert.acknowledged")).toHaveLength(2);
    expect((await rt.query(ledningHead, {}, karin())).alertCount).toBe(9);
  });
});

describe("avtalsavvikelser", () => {
  it("registret: rader, nyckeltal, trappan och formulärets val från avtalskonfigurationen", async () => {
    const r = await rt.query(cdevRegister, {}, karin());
    expect(r.rows.map((x) => [x.id, x.statusKey])).toEqual([["cd-3", "waiting"], ["cd-2", "in_progress"], ["cd-1", "closed"]]);
    // Antal viten, inga kronor (beslut 5, 2026-10-07: belopp syns bara för ekonomen).
    expect(r.counts).toEqual({ open: 2, openComplaints: 1, waiting: 1, warnings: 0, penalties: 0 });
    expect([r.stepCounts, r.maxStep]).toEqual([{ 0: 1, 1: 1 }, 1]);
    expect(r.aptMonths).toEqual(["2026-09", "2026-10", "2026-11", "2026-12", "2027-01", "2027-02"]);
    expect(r.form.ladder).toHaveLength(5);
    expect(r.form.penaltyChoice).toBe(true);
    expect(r.form).not.toHaveProperty("penalties");
    expect(JSON.stringify(r)).not.toMatch(/Ore"|\bkr\b/);
    expect(r.form.owners[0]).toEqual({ value: "u-sara", label: "Sara Lindqvist – Operativ samordnare" });
    expect([r.form.defaultOwnerId, r.form.canManage, r.form.caseNumberExample]).toEqual(["u-karin", true, "BOT-26-0042"]);
    expect((await rt.query(cdevRegister, {}, sara())).form.canManage).toBe(false);
    await expect(rt.query(cdevRegister, {}, rt.as("u-amira", "coach"))).rejects.toBeInstanceOf(ApiError);
  });

  it("registrera: obligatoriska fält, okänt ärende, vite från konfigurationen och notis utan personuppgifter", async () => {
    const before = rt.rows("contract_deviations").length;
    const missing = await rt.command(cdevSave, { data: { description: "" } }, karin());
    expect(missing).toMatchObject({ ok: false, error: "missing" });
    expect(Object.keys((missing as { fields: object }).fields)).toEqual(["type", "level", "source", "description"]);
    const base = { type: "klagomål" as const, source: "arbetsgivare" as const, level: "större" as const, escalationStep: 1, raisedOn: "2027-02-01", description: "Arbetsgivaren fick ingen information om ändrade praktiktider vecka 5." };
    expect(await rt.command(cdevSave, { data: { ...base, caseNumber: "BOT-99-9999" } }, karin())).toMatchObject({ ok: false, error: "case_not_found", message: "Hittar inget ärende med det numret. Skriv till exempel BOT-26-0042." });
    expect(await rt.command(cdevSave, { data: { ...base, escalationStep: 0, warningIssued: true } }, karin())).toMatchObject({ ok: false, error: "warning_step" });
    expect(rt.rows("contract_deviations")).toHaveLength(before);
    expect(rt.now()).toBe("2027-02-01T09:12");

    const out0 = rt.rows("outbound_messages").length;
    const res = await rt.command(
      cdevSave,
      { data: { ...base, caseNumber: "bot-26-0143", actionPlan: "Samordnaren informerar arbetsgivaren skriftligt.", actionPlanDue: "2027-02-19", ownerId: "u-sara", penaltyKind: "information", penaltyOffsetMonth: "2027-03" } },
      karin(),
    );
    expect(res).toMatchObject({ ok: true, sentToCustomer: true });
    const cd = rt.rows("contract_deviations").find((x) => x.id === (res as { id: string }).id);
    expect(cd).toMatchObject({
      contractId: "c-bot", type: "klagomål", source: "arbetsgivare", level: "större", escalationStep: 1, caseId: "case-260143", raisedAt: "2027-02-01T09:13", registeredBy: "u-karin",
      actionPlanDue: "2027-02-19", ownerId: "u-sara", status: "action_plan", planSubmittedAt: "2027-02-01T09:13", customerApprovedAt: null,
      penaltyKind: "information", penaltyOre: 2500000, penaltyOffsetMonth: "2027-03", warningIssued: false,
    });
    // Planen lämnas till kommunen utanför Miljonmatch – inget mejl och ingen notis till kommunen.
    expect(rt.rows("outbound_messages").slice(out0)).toEqual([]);
    expect(rt.rows("user_notifications").some((n) => n.recipientId.startsWith("k-"))).toBe(false);
    for (const x of pii()) expect(JSON.stringify(rt.rows("audit_log").at(-1))).not.toContain(x);
    expect(rt.rows("audit_log").at(-1)).toMatchObject({ action: "contract_deviation.created", entity: "contract_deviation", entityId: cd?.id, contractId: "c-bot" });
  });

  it("ändrad plan skickas för nytt godkännande; varning och markera klar", async () => {
    // cd-2 är godkänd av kommunen – en ändrad plan kräver nytt godkännande
    const out0 = rt.rows("outbound_messages").length;
    expect(await rt.command(cdevSave, { id: "cd-2", data: { actionPlan: "Ny plan: genomgång varje månad.", actionPlanDue: "2027-02-26" } }, johan())).toMatchObject({ ok: true, sentToCustomer: true });
    expect(rt.rows("contract_deviations").find((x) => x.id === "cd-2")).toMatchObject({ customerApprovedAt: null, customerApprovedBy: null, status: "action_plan", actionPlanDue: "2027-02-26" });
    expect(rt.rows("outbound_messages").length).toBe(out0);
    // Samma plan igen kräver inget nytt godkännande
    expect(await rt.command(cdevSave, { id: "cd-2", data: { actionPlan: "Ny plan: genomgång varje månad." } }, johan())).toMatchObject({ ok: true, sentToCustomer: false });

    expect(await rt.command(cdevSave, { id: "cd-2", data: { warningIssued: true, penaltyKind: "deviation" } }, sara())).toMatchObject({ ok: false, error: "forbidden" });
    expect(await rt.command(cdevSave, { id: "cd-2", data: { escalationStep: 1, warningIssued: true, penaltyKind: "deviation", orderStop: false } }, karin())).toMatchObject({ ok: true });
    const d = await rt.query(cdevDetail, { id: "cd-2" }, karin());
    // Vitet registreras med beloppet ur avtalet (för ekonomen), men detaljvyn visar bara valet – inget belopp (beslut 5).
    expect(rt.rows("contract_deviations").find((x) => x.id === "cd-2")).toMatchObject({ penaltyKind: "deviation", penaltyOre: 2500000 });
    expect(d.found && [d.cd.warningIssued, d.cd.warningIssuedAt, d.cd.hasPenalty, d.cd.penaltyKind, d.totalWarnings]).toEqual([true, "2027-02-01T09:15", true, "deviation", 1]);
    expect(d.found && "penaltyOre" in d.cd).toBe(false);

    expect(await rt.command(cdevClose, { id: "cd-2", lessons: "  " }, karin())).toMatchObject({ ok: false, error: "lessons" });
    expect(await rt.command(cdevClose, { id: "cd-2", lessons: "Observation krävs från nivå 1." }, karin())).toEqual({ ok: true, id: "cd-2" });
    expect(rt.rows("contract_deviations").find((x) => x.id === "cd-2")).toMatchObject({ status: "closed", closedAt: "2027-02-01T09:16", closedBy: "u-karin", lessons: "Observation krävs från nivå 1." });
    expect(rt.rows("audit_log").at(-1)).toMatchObject({ action: "contract_deviation.closed", details: { hadCustomerApproval: false } });
    expect(await rt.query(cdevDetail, { id: "finns-inte" }, karin())).toEqual({ found: false });
  });

  it("detaljvyn och månadssammanställningen för APT", async () => {
    const d = await rt.query(cdevDetail, { id: "cd-2" }, sara());
    // cd-2 godkändes av kommunen i testdatat utan uppgift om vem som registrerade det.
    expect(d.found && [d.cd.statusKey, d.cd.approvedByName, d.planDue?.sla.label, d.form.canManage, d.canRegisterApproval]).toEqual([
      "in_progress", null, "Senast 5 feb kl. 16.00", false, false,
    ]);
    expect(d).not.toHaveProperty("customerChefName");
    const m = await rt.query(cdevMonth, { month: "2027-01" }, karin());
    expect([m.createdCount, m.complaints, m.openAtEnd, m.closed, m.participantDeviations, m.warnings, m.penalties]).toEqual([2, 1, 2, 0, 4, 0, 0]);
    // Avvikelserna på deltagarnivå per typ (Karims beslut 2026-11-25): gränsen ur avtalet, summan står kvar. Januari har testdatats
    // två automatiska avvikelser (BOT-26-0148 och BOT-26-0159).
    expect(m.participantDeviationsByKind).toEqual({ absence: 2, other: 2, absencePercentAbove: 20 });
    expect(m.text).toMatch(/^Ogiltig frånvaro över 20 %: 2$/m);
    expect(m.text).toMatch(/^Övriga avvikelser på deltagarnivå: 2$/m);
    expect(m.text).not.toContain("från veckoavstämningar");
    expect(m.text).toContain("Viten hittills: 0");
    expect(m.text).not.toMatch(/\bkr\b/);
    expect(m.items.map((x) => [x.id, x.isNew])).toEqual([["cd-2", true], ["cd-3", true]]);
    expect(m.text.split("\n").slice(0, 4)).toEqual([
      "Månadssammanställning avtalsavvikelser och klagomål – januari 2027",
      "Avtal 332026110, Botkyrka kommun",
      "",
      "Nya under månaden: 2 (varav klagomål: 1)",
    ]);
    expect(m.text).toContain("Skriftliga varningar hittills: 0 av 3");
    expect(m.text).toMatch(/^Viten hittills: 0$/m);
    const nov = await rt.query(cdevMonth, { month: "2026-11" }, karin());
    expect([nov.createdCount, nov.closed, nov.lessons.map((x) => x.lessons)]).toEqual([1, 1, ["Automatisk eskalering infördes."]]);
  });

  it("APT: utan regeln räknas de automatiska avvikelserna med i Övriga – raderna blir summan (Karims beslut 2026-11-25)", async () => {
    // En av januaris övriga avvikelser blir automatisk (typen absence).
    const jan = rt.rows("deviations").find((x) => x.createdAt.startsWith("2027-01") && x.kind !== "absence")!;
    rt.store.updateRow("deviations", jan.id, { kind: "absence" });
    const before = await rt.query(cdevMonth, { month: "2027-01" }, karin());
    const { absence, other } = before.participantDeviationsByKind;
    expect(absence).toBeGreaterThan(0);
    expect(absence + other).toBe(before.participantDeviations);
    expect(before.text).toMatch(new RegExp(`^Ogiltig frånvaro över 20 %: ${absence}$`, "m"));
    const c = rt.store.raw().get("contracts", "c-bot")!;
    const cfg = c.config as unknown as { attendance: Record<string, unknown> };
    const { invalidAbsenceDeviation: _r, ...attendance } = cfg.attendance;
    void _r;
    rt.store.updateRow("contracts", c.id, { config: { ...c.config, attendance } as unknown as typeof c.config });
    const m = await rt.query(cdevMonth, { month: "2027-01" }, karin());
    expect(m.participantDeviationsByKind).toEqual({ absence, other, absencePercentAbove: null });
    expect(m.text).not.toMatch(/^Ogiltig frånvaro över/m);
    expect(m.text).toMatch(new RegExp(`^Övriga avvikelser på deltagarnivå: ${absence + other}$`, "m"));
  });

  it("kommunens godkännande registreras av avtalsansvarig: datum, hur och vem – loggas utan personuppgifter", async () => {
    // cd-3 har en åtgärdsplan som väntar på kommunens godkännande.
    expect((await rt.query(cdevDetail, { id: "cd-3" }, johan())).found).toBe(true);
    expect(await rt.query(cdevDetail, { id: "cd-3" }, johan())).toMatchObject({ canRegisterApproval: true });
    expect(await rt.query(cdevDetail, { id: "cd-3" }, karin())).toMatchObject({ canRegisterApproval: false });
    for (const actor of [sara(), karin(), rt.as("k-maria", "kommun_handlaggare")]) {
      await expect(rt.command(cdevCustomerApproved, { id: "cd-3", approvedOn: "2027-01-31", how: "möte" }, actor)).rejects.toBeInstanceOf(ApiError);
    }
    expect(await rt.command(cdevCustomerApproved, { id: "cd-3", approvedOn: "2027-02-02", how: "möte" }, johan())).toMatchObject({ ok: false, error: "date", message: "Datumet kan inte vara i framtiden." });
    expect(await rt.command(cdevCustomerApproved, { id: "cd-1", approvedOn: "2027-01-31", how: "möte" }, johan())).toMatchObject({ ok: false, error: "closed" });
    expect(await rt.command(cdevCustomerApproved, { id: "cd-2", approvedOn: "2027-01-31", how: "möte" }, johan())).toMatchObject({ ok: false, error: "approved" });
    expect(await rt.command(cdevCustomerApproved, { id: "cd-finns-inte", approvedOn: "2027-01-31", how: "möte" }, johan())).toMatchObject({ ok: false, error: "not_found" });
    expect(await rt.command(cdevCustomerApproved, { id: "cd-3", approvedOn: "2027-01-31", how: "brev" }, johan())).toEqual({ ok: true, id: "cd-3" });
    expect(rt.rows("contract_deviations").find((x) => x.id === "cd-3")).toMatchObject({ customerApprovedAt: "2027-01-31T12:00", customerApprovedBy: "u-johan" });
    expect(rt.rows("audit_log").at(-1)).toMatchObject({
      action: "contract_deviation.action_plan_approved", entity: "contract_deviation", entityId: "cd-3", actorId: "u-johan",
      details: { by: "registered_by_mb", how: "brev", approvedOn: "2027-01-31" },
    });
    const d = await rt.query(cdevDetail, { id: "cd-3" }, johan());
    expect(d.found && [d.cd.approvedByName, d.canRegisterApproval]).toEqual(["Johan Berg", false]);
    expect((await rt.query(cdevRegister, {}, karin())).counts.waiting).toBe(0);
    // En avvikelse utan åtgärdsplan har inget att godkänna.
    const n = await rt.command(cdevSave, { data: { type: "kvalitet", source: "intern", level: "mindre", escalationStep: 0, raisedOn: "2027-02-01", description: "Testavvikelse utan plan." } }, karin());
    expect(await rt.command(cdevCustomerApproved, { id: (n as { id: string }).id, approvedOn: "2027-02-01", how: "telefon" }, johan())).toMatchObject({ ok: false, error: "no_plan" });
  });
});
