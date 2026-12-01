// Avvikelser på deltagarnivå (Karims beslut 2026-11-25): ogiltig frånvaro över avtalets gräns, typerna i beställarrapporten,
// övrig avvikelse i månadsbedömningen och personnummerkontrollen. Bara påhittade uppgifter.
import { describe, expect, it } from "vitest";
import { attendanceStats } from "./attendance";
import { BOTKYRKA_CONFIG, ContractConfigSchema, parseContractConfig } from "./config";
import {
  absenceCount, absenceCountText, absenceDeviationId, absenceDeviationMonth, absenceDeviationText, absenceThresholdLabel, canPassAbsenceThreshold, deviationHasPnr,
  deviationKindRows, deviationsByKind, invalidAbsenceRule, newAbsenceDeviation, OTHER_DEVIATION_LOCK_TEXT, otherDeviationCreatedAt, otherDeviationId, otherDeviationLock, otherDeviationMonth,
  overAbsenceThreshold,
} from "./deviations";
import { mkActivity, mkAttendance, mkDeviation, testDb } from "./test-data";
import type { AttendanceStatus } from "@/data/schema";

const RULE = { percentAbove: 20, minSessions: 5 };

/** Tillfällen i november 2026 för ärendet c1 med närvarostatusarna i ordning (null = inte registrerat). */
function month(statuses: (AttendanceStatus | null)[], opts: { day0?: number; caseId?: string } = {}) {
  const caseId = opts.caseId ?? "c1";
  const activities = statuses.map((_, i) => mkActivity({ id: `a${i}`, caseId, startsAt: `2026-11-${String((opts.day0 ?? 2) + i).padStart(2, "0")}T09:00` }));
  const attendance = statuses.flatMap((s, i) => (s ? [mkAttendance({ id: `at${i}`, activityId: `a${i}`, caseId, status: s })] : []));
  return { activities, attendance };
}

describe("avtalets regel (attendance.invalidAbsenceDeviation)", () => {
  it("Botkyrka: över 20 % med minst 5 registrerade tillfällen – läses ur konfigurationen", () => {
    expect(invalidAbsenceRule(BOTKYRKA_CONFIG)).toEqual({ percentAbove: 20, minSessions: 5 });
  });
  it("saknas nyckeln är regeln avstängd", () => {
    const { invalidAbsenceDeviation: _x, ...attendance } = BOTKYRKA_CONFIG.attendance;
    void _x;
    const cfg = parseContractConfig({ ...BOTKYRKA_CONFIG, attendance });
    expect(invalidAbsenceRule(cfg)).toBeNull();
    expect(invalidAbsenceRule(null)).toBeNull();
    expect(invalidAbsenceRule({})).toBeNull();
  });
  it("gränsen är ett heltal 1–99, minst ett tillfälle och inga andra nycklar", () => {
    const withRule = (r: unknown) => ContractConfigSchema.safeParse({ ...BOTKYRKA_CONFIG, attendance: { ...BOTKYRKA_CONFIG.attendance, invalidAbsenceDeviation: r } }).success;
    expect(withRule({ percentAbove: 1, minSessions: 1 })).toBe(true);
    expect(withRule({ percentAbove: 99, minSessions: 30 })).toBe(true);
    expect(withRule({ percentAbove: 0, minSessions: 5 })).toBe(false);
    expect(withRule({ percentAbove: 100, minSessions: 5 })).toBe(false);
    expect(withRule({ percentAbove: 20.5, minSessions: 5 })).toBe(false);
    expect(withRule({ percentAbove: 20, minSessions: 0 })).toBe(false);
    expect(withRule({ percentAbove: 20 })).toBe(false);
    expect(withRule({ percentAbove: 20, minSessions: 5, notify: true })).toBe(false);
  });
});

describe("andelen ogiltig frånvaro i månaden", () => {
  it("räknar som närvarograden: sen ankomst och giltig frånvaro är registrerade, oregistrerade räknas inte", () => {
    const m = month(["present", "late", "absent_valid", "absent_invalid", null, "absent_invalid"]);
    const n = absenceCount(m.activities, m.attendance, "2026-11", "2026-11-30T12:00");
    expect(n).toEqual({ registered: 5, absentInvalid: 2 });
    // Samma nämnare som attendanceStats (planerade − oregistrerade).
    const st = attendanceStats(testDb({ activities: m.activities, attendance: m.attendance }), "c1", "2026-11-01", "2026-11-30", { now: "2026-11-30T12:00" });
    expect(st.planned - st.unregistered).toBe(n.registered);
    expect(st.absentInvalid).toBe(n.absentInvalid);
  });
  it("bara tillfällen som har startat och vars dag ligger i månaden (Stockholms tid)", () => {
    const activities = [
      mkActivity({ id: "x1", caseId: "c1", startsAt: "2026-10-31T23:30" }),
      mkActivity({ id: "x2", caseId: "c1", startsAt: "2026-11-01T00:00" }),
      mkActivity({ id: "x3", caseId: "c1", startsAt: "2026-11-30T23:59" }),
      mkActivity({ id: "x4", caseId: "c1", startsAt: "2026-12-01T00:00" }),
      mkActivity({ id: "x5", caseId: "c1", startsAt: "2026-11-20T10:00" }),
    ];
    const attendance = activities.map((a) => mkAttendance({ id: `t-${a.id}`, activityId: a.id, caseId: "c1", status: "absent_invalid" }));
    expect(absenceCount(activities, attendance, "2026-11", "2026-12-02T08:00")).toEqual({ registered: 3, absentInvalid: 3 });
    // Klockan 10.00 den 20 november har tillfället x5 just startat – inte ännu.
    expect(absenceCount(activities, attendance, "2026-11", "2026-11-20T10:00")).toEqual({ registered: 1, absentInvalid: 1 });
  });
  it("automatiskt registrerad närvaro räknas som registrerad", () => {
    const m = month(["absent_invalid", "absent_invalid", "present", "present", "present", "present", "present", "present", "present", "present"]);
    const auto = m.attendance.map((a, i) => (i >= 5 ? { ...a, source: "auto" as const } : a));
    expect(absenceCount(m.activities, auto, "2026-11", "2026-11-30T12:00")).toEqual({ registered: 10, absentInvalid: 2 });
  });
});

describe("gränsen", () => {
  it("över 20 % ger avvikelse – exakt 20 % gör det inte (heltal)", () => {
    expect(overAbsenceThreshold({ registered: 10, absentInvalid: 2 }, RULE)).toBe(false); // 20 %
    expect(overAbsenceThreshold({ registered: 9, absentInvalid: 2 }, RULE)).toBe(true); // 22 %
    expect(overAbsenceThreshold({ registered: 5, absentInvalid: 1 }, RULE)).toBe(false); // 20 %
    expect(overAbsenceThreshold({ registered: 15, absentInvalid: 3 }, RULE)).toBe(false); // 20 %
    expect(overAbsenceThreshold({ registered: 14, absentInvalid: 3 }, RULE)).toBe(true);
  });
  it("kräver minst avtalets antal registrerade tillfällen", () => {
    expect(overAbsenceThreshold({ registered: 4, absentInvalid: 4 }, RULE)).toBe(false);
    expect(overAbsenceThreshold({ registered: 5, absentInvalid: 2 }, RULE)).toBe(true);
    expect(overAbsenceThreshold({ registered: 0, absentInvalid: 0 }, RULE)).toBe(false);
  });
  it("en annan gräns och ett annat minsta antal ur konfigurationen", () => {
    const r = { percentAbove: 50, minSessions: 2 };
    expect(overAbsenceThreshold({ registered: 2, absentInvalid: 1 }, r)).toBe(false);
    expect(overAbsenceThreshold({ registered: 3, absentInvalid: 2 }, r)).toBe(true);
  });
  it("förhandskontrollen släpper aldrig förbi en månad som kan komma över gränsen", () => {
    // Botkyrka: minst 2 ogiltiga.
    expect(canPassAbsenceThreshold(0, RULE)).toBe(false);
    expect(canPassAbsenceThreshold(1, RULE)).toBe(false);
    expect(canPassAbsenceThreshold(2, RULE)).toBe(true);
    // Uttömmande: finns det ett antal registrerade som går över gränsen ska förhandskontrollen säga ja – och tvärtom.
    for (const r of [RULE, { percentAbove: 1, minSessions: 1 }, { percentAbove: 99, minSessions: 3 }, { percentAbove: 33, minSessions: 7 }]) {
      for (let inv = 0; inv <= 12; inv++) {
        let any = false;
        for (let reg = inv; reg <= 60; reg++) any ||= overAbsenceThreshold({ registered: reg, absentInvalid: inv }, r);
        expect(canPassAbsenceThreshold(inv, r), `${JSON.stringify(r)} ${inv}`).toBe(any);
      }
    }
  });
});

describe("avvikelsen", () => {
  it("fast id per ärende och månad, och månaden tillbaka ur id:t", () => {
    expect(absenceDeviationId("case-260030", "2026-11")).toBe("dev-franvaro-case-260030-2026-11");
    expect(absenceDeviationMonth("dev-franvaro-case-260030-2026-11")).toBe("2026-11");
    expect(absenceDeviationMonth("dev-123")).toBeNull();
    expect(absenceDeviationMonth("dev-ovrig-case-260030-2026-11")).toBeNull();
  });
  it("texten har gränsen ur konfigurationen och inga antal", () => {
    expect(absenceDeviationText("2026-11", RULE)).toBe("Ogiltig frånvaro över 20 % i november 2026.");
    expect(absenceDeviationText("2027-01", { percentAbove: 25 })).toBe("Ogiltig frånvaro över 25 % i januari 2027.");
    expect(absenceThresholdLabel(RULE)).toBe("Ogiltig frånvaro över 20 %");
    expect(absenceDeviationText("2026-11", RULE)).not.toMatch(/\d+ av \d+/);
  });
  it("antalen bara på Miljonbemannings deltagarkort", () => {
    expect(absenceCountText({ absentInvalid: 2, registered: 8 })).toBe("Ogiltig frånvaro: 2 av 8 registrerade tillfällen");
    expect(absenceCountText({ absentInvalid: 1, registered: 1 })).toBe("Ogiltig frånvaro: 1 av 1 registrerade tillfälle");
  });
  it("systemets rad: typen absence, öppen, utan åtgärd, ansvarig, uppföljning och beslut av kommunen", () => {
    expect(newAbsenceDeviation("c1", "2026-11", RULE, "2026-11-18T15:44")).toEqual({
      id: "dev-franvaro-c1-2026-11", caseId: "c1", createdAt: "2026-11-18T15:44", description: "Ogiltig frånvaro över 20 % i november 2026.", assessment: "", action: "",
      ownerId: null, followUpOn: null, needsCustomerDecision: false, followUpMeetingAt: null, status: "open", checkInId: null, kind: "absence",
    });
  });
});

describe("typerna i beställarrapporten", () => {
  it("ogiltig frånvaro för sig, övriga och Röd samlad status tillsammans", () => {
    const devs = [
      mkDeviation({ id: "d1", caseId: "c1", createdAt: "2026-11-02T10:00", kind: "absence" }),
      mkDeviation({ id: "d2", caseId: "c1", createdAt: "2026-11-02T10:00", kind: "red_status" }),
      mkDeviation({ id: "d3", caseId: "c2", createdAt: "2026-11-02T10:00", kind: "other" }),
      mkDeviation({ id: "d4", caseId: "c3", createdAt: "2026-11-02T10:00", kind: "absence" }),
    ];
    expect(deviationsByKind(devs)).toEqual({ absence: 2, other: 2 });
    expect(deviationsByKind([])).toEqual({ absence: 0, other: 0 });
  });
  it("raderna: med regeln ogiltig frånvaro för sig – utan regeln räknas de automatiska med i Övriga, raderna blir alltid summan", () => {
    expect(deviationKindRows({ absence: 1, other: 3, absencePercentAbove: 20 })).toEqual({ absence: { label: "Ogiltig frånvaro över 20 %", count: 1 }, other: 3 });
    expect(deviationKindRows({ absence: 0, other: 3, absencePercentAbove: 25 })).toEqual({ absence: { label: "Ogiltig frånvaro över 25 %", count: 0 }, other: 3 });
    expect(deviationKindRows({ absence: 1, other: 3, absencePercentAbove: null })).toEqual({ absence: null, other: 4 });
    expect(deviationKindRows({ absence: 0, other: 0, absencePercentAbove: null })).toEqual({ absence: null, other: 0 });
  });
});

describe("övrig avvikelse i månadsbedömningen", () => {
  const open = { month: "2026-11", now: "2026-11-20T10:00", assessment: { status: "draft" as const }, monthlyReports: [], customerSummaries: [] };
  it("fast id per ärende och månad", () => {
    expect(otherDeviationId("c1", "2026-11")).toBe("dev-ovrig-c1-2026-11");
    expect(otherDeviationMonth("dev-ovrig-c1-2026-11")).toBe("2026-11");
    expect(otherDeviationMonth("dev-franvaro-c1-2026-11")).toBeNull();
  });
  it("daterad i månaden: nu om månaden pågår, annars månadens sista minut", () => {
    expect(otherDeviationCreatedAt("2026-11", "2026-11-20T10:00")).toBe("2026-11-20T10:00");
    expect(otherDeviationCreatedAt("2026-11", "2026-12-03T08:15")).toBe("2026-11-30T23:59");
    expect(otherDeviationCreatedAt("2027-02", "2027-03-01T00:00")).toBe("2027-02-28T23:59");
  });
  it("öppen med ett utkast till bedömning och inga lämnade rapporter", () => {
    expect(otherDeviationLock(open)).toBeNull();
    expect(otherDeviationLock({ ...open, now: "2026-12-04T09:00" })).toBeNull();
    // Ett utkast till rapporten låser inte.
    expect(otherDeviationLock({ ...open, monthlyReports: [{ status: "approved", deliveredAt: null }], customerSummaries: [{ status: "draft", deliveredAt: null }] })).toBeNull();
  });
  it("låst: månaden har inte börjat, ingen bedömning, godkänd bedömning", () => {
    expect(otherDeviationLock({ ...open, month: "2026-12" })).toBe("not_begun");
    expect(otherDeviationLock({ ...open, assessment: null })).toBe("no_assessment");
    expect(otherDeviationLock({ ...open, assessment: { status: "approved" } })).toBe("approved");
  });
  it("låst: månadsrapporten lämnad eller öppnad, eller beställarrapporten lämnad", () => {
    expect(otherDeviationLock({ ...open, monthlyReports: [{ status: "delivered", deliveredAt: "2026-12-04T14:00" }] })).toBe("report_delivered");
    expect(otherDeviationLock({ ...open, monthlyReports: [{ status: "opened", deliveredAt: "2026-12-04T14:00" }] })).toBe("report_delivered");
    // En lämnad version som senare rättats låser fortfarande.
    expect(otherDeviationLock({ ...open, monthlyReports: [{ status: "draft", deliveredAt: null }, { status: "approved", deliveredAt: "2026-12-04T14:00" }] })).toBe("report_delivered");
    expect(otherDeviationLock({ ...open, customerSummaries: [{ status: "delivered", deliveredAt: "2026-12-08T10:05" }] })).toBe("summary_delivered");
    for (const t of Object.values(OTHER_DEVIATION_LOCK_TEXT)) expect(t).toMatch(/^[A-ZÅÄÖ][^.]*\.$/);
  });
});

describe("personnummer i avvikelsens text", () => {
  it("samma kontroll på beskrivning, bedömning och åtgärd", () => {
    expect(deviationHasPnr({ description: "Uteblev", assessment: "", action: "Samtal" })).toBe(false);
    expect(deviationHasPnr({ description: "Gäller 850101-1234" })).toBe(true);
    expect(deviationHasPnr({ description: "Uteblev", assessment: "198501011234" })).toBe(true);
    expect(deviationHasPnr({ description: "Uteblev", action: "Ring 850101 – 1234" })).toBe(true);
    expect(deviationHasPnr({})).toBe(false);
  });
});
