import { describe, expect, it } from "vitest";
import { customerSummary, smallCount, stripInternal } from "./customer-summary";
import { resultRate } from "./kpi";
import { mkActivity, mkAttendance, mkCase, mkDeviation, testDb, testEnv } from "./test-data";
import { weeklyReport, weeklyRisk } from "./weekly-report";

const env = testEnv();

describe("veckorapport närvaro (per handläggare och vecka)", () => {
  const db = testDb({
    cases: [
      mkCase({ id: "c1", referrerId: "k-maria", startDate: "2027-01-11" }),
      mkCase({ id: "c2", referrerId: "k-maria", startDate: "2027-01-11", pausedWeeks: ["2027-W04"] }),
      mkCase({ id: "c3", referrerId: "k-maria", status: "closed", startDate: "2026-11-02", endDate: "2027-01-15" }),
      mkCase({ id: "c4", referrerId: "k-omar", startDate: "2027-01-11" }),
    ],
    activities: [
      mkActivity({ id: "a1", caseId: "c1", startsAt: "2027-01-25T10:00" }),
      mkActivity({ id: "a2", caseId: "c1", startsAt: "2027-01-27T10:00" }),
      mkActivity({ id: "a3", caseId: "c1", startsAt: "2027-01-29T10:00" }),
    ],
    attendance: [
      mkAttendance({ activityId: "a1", caseId: "c1", status: "absent_invalid" }),
      mkAttendance({ activityId: "a2", caseId: "c1", status: "absent_invalid" }),
    ],
    deviations: [mkDeviation({ id: "d1", caseId: "c1", createdAt: "2027-01-28T09:00" }), mkDeviation({ id: "d2", caseId: "c1", createdAt: "2027-01-20T09:00" })],
  });
  it("en sektion per deltagare som var inskriven under veckan", () => {
    const r = weeklyReport(db, "k-maria", "2027-W04", env);
    expect([r.monday, r.sunday]).toEqual(["2027-01-25", "2027-01-31"]);
    expect(r.sections.map((s) => s.case.id)).toEqual(["c1", "c2"]);
    expect(r.sections[1].paused).toBe(true);
  });
  it("rader, statistik, avvikelser och risk", () => {
    const s = weeklyReport(db, "k-maria", "2027-W04", env).sections[0];
    expect(s.rows.map((x) => [x.activity.id, x.att?.status ?? null])).toEqual([["a1", "absent_invalid"], ["a2", "absent_invalid"], ["a3", null]]);
    expect(s.stats).toMatchObject({ planned: 3, absentInvalid: 2, unregistered: 1 });
    expect(s.deviations.map((d) => d.id)).toEqual(["d1"]);
    expect(s.risk).toBe("Risk för avbrott – uppföljningsmöte föreslås");
  });
  it("komplett först när all närvaro är registrerad", () => {
    expect(weeklyReport(db, "k-maria", "2027-W04", env).complete).toBe(false);
    const done = testDb({ ...db, attendance: [...db.attendance, mkAttendance({ activityId: "a3", caseId: "c1", status: "present" })] });
    expect(weeklyReport(done, "k-maria", "2027-W04", env).complete).toBe(true);
  });
  it("risknivåer", () => {
    expect([weeklyRisk(0), weeklyRisk(1), weeklyRisk(2), weeklyRisk(3)]).toEqual([
      "Ingen risk noterad", "Bevakas", "Risk för avbrott – uppföljningsmöte föreslås", "Risk för avbrott – uppföljningsmöte föreslås",
    ]);
  });
});


describe("beställarrapport (kommunens chef)", () => {
  it("det interna målet tas bort och 'under internt mål' visas som ok", () => {
    const r = resultRate(testDb(), {}, env);
    const s = stripInternal({ ...r, status: "below_internal" });
    expect(s).not.toHaveProperty("internalTarget");
    expect(s.status).toBe("ok");
    expect(stripInternal({ ...r, status: "below_contract" }).status).toBe("below_contract");
  });
  it("små grupper redovisas som 'färre än 5'", () => {
    expect([0, 1, 4, 5, 12].map((n) => smallCount(n, 5))).toEqual(["0", "färre än 5", "färre än 5", "5", "12"]);
  });
  it("räknar aktiva, startade och avslutade per område och spår", () => {
    const db = testDb({
      contract_areas: [{ id: "ar-G", contractId: "c-bot", code: "G", name: "Lager och logistik", active: true }, { id: "ar-B", contractId: "c-bot", code: "B", name: "Hälsa och sjukvård", active: true }],
      cases: [
        mkCase({ id: "a", startDate: "2027-01-11", primaryAreaCode: "G", vocationalTrack: "Truckförare A+B" }),
        mkCase({ id: "b", startDate: "2026-12-01", primaryAreaCode: "G", vocationalTrack: "E-handelslager", status: "closed", endDate: "2027-01-20", resultClass: "result", resultVerifiedAt: "2027-01-21T10:00" }),
        mkCase({ id: "c", startDate: "2026-11-01", primaryAreaCode: "B", vocationalTrack: "Truckförare A+B", status: "closed", endDate: "2026-12-20", resultClass: "no_result" }),
      ],
      monthly_assessments: [{
        id: "ma1", caseId: "a", month: "2027-01", status: "approved", decidedBy: "u-amira", decidedAt: "2027-02-01T08:00", summary: "", aiSummaryDraft: null, overallStatus: "green", version: 1, prefill: {},
        areas: { narvaro_rutiner: { level: 2, observation: "x", nextStep: "", aiLevelSuggestion: null, aiObservationDraft: null } },
      }],
    });
    const s = customerSummary(db, "2027-01", env);
    expect([s.active, s.started, s.closed]).toEqual([2, 1, 1]);
    expect(s.byArea).toEqual([{ code: "G", name: "G Lager och logistik", active: 2, started: 1, closed: 1 }]);
    expect(s.byTrack).toEqual([{ track: "Truckförare A+B", active: 1 }, { track: "E-handelslager", active: 1 }]);
    expect(s.result.month).toEqual({ value: 1, num: 1, den: 1, prelim: 0, excluded: 0, closed: 1, status: "insufficient", minN: 10, contractTarget: 0.32 });
    expect(s.result.contractTarget).toBe(0.32);
    expect(s.progression).toMatchObject({ assessed: 1, clear: 1, any: 1 });
    expect(s.progression.areaDist[0]).toEqual({ key: "narvaro_rutiner", label: "Närvaro, punktlighet och rutiner", clear: 1, n: 1 });
    expect(s.seesSlaStats).toBe(false);
    expect(JSON.stringify(s)).not.toContain("internalTarget");
  });
});
