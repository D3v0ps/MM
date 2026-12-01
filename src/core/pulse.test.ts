// Puls & kvalitetsmätningen (Karims beslut 2026-11-25): varje svar tolkas på sin egen skala (v1 1–5, v2 den sparade skalan),
// utskick räknas bara med token och kanal, och fem-svarsregeln gäller varje fördelning för sig. Bara påhittade uppgifter.
import { describe, expect, it } from "vitest";
import { alerts } from "./alerts";
import { kpiValue } from "./kpi";
import { isPulseSend, mixedGroupTooSmall, mixedShareAllowed, pulseAnswerView, pulseStats, satisfiedRangesText, PULSE_SCALE_V1 } from "./pulse";
import { mkCase, mkPulseInvite, mkPulseResponse, testDb, testEnv } from "./test-data";
import type { PulseAnswers, PulseAnswersV2, PulseResponse } from "@/data/schema";

const env = testEnv();
const v2 = (q1: number, q2 = 5, q3 = 5, q4 = 5, q5: "ja" | "nej" = "nej"): PulseAnswersV2 => ({ v: 2, max: 6, satisfiedFrom: 4, q1, q2, q3, q4, q5 });

describe("pulseAnswerView – varje svar på sin egen skala", () => {
  it("v1: nöjd = 4–5 på fråga 1, lågt betyg om coachen = 1–2 på fråga 3", () => {
    for (const q1 of [1, 2, 3, 4, 5] as const) expect([q1, pulseAnswerView({ q1, q2: 3, q3: 3, q4: "jobb", q5: "nej" }).satisfied]).toEqual([q1, q1 >= 4]);
    for (const q3 of [1, 2, 3, 4, 5] as const) expect([q3, pulseAnswerView({ q1: 4, q2: 3, q3, q4: "jobb", q5: "nej" }).coachLow]).toEqual([q3, q3 <= 2]);
    const v = pulseAnswerView({ q1: 5, q2: 2, q3: 4, q4: "praktik", q5: "ja" });
    expect(v).toMatchObject({ version: 1, scale: PULSE_SCALE_V1, overall: 5, closer: 2, coach: 4, activities: null, priority: "praktik", contact: true });
  });

  it("v2: nöjd = från den sparade satisfiedFrom på fråga 1, lågt betyg = 1–3 på fråga 2 (kontakten med coachen)", () => {
    for (const q1 of [1, 2, 3, 4, 5, 6]) expect([q1, pulseAnswerView(v2(q1)).satisfied]).toEqual([q1, q1 >= 4]);
    for (const q2 of [1, 2, 3, 4, 5, 6]) expect([q2, pulseAnswerView(v2(6, q2)).coachLow]).toEqual([q2, q2 <= 3]);
    expect(pulseAnswerView(v2(4, 2, 6, 3, "ja"))).toMatchObject({ version: 2, overall: 4, coach: 2, activities: 6, closer: 3, priority: null, contact: true });
  });

  it("v2 läser skalan ur svaret – en senare ändring i avtalet tolkar aldrig om gamla svar", () => {
    const old = { v: 2 as const, max: 6, satisfiedFrom: 5, q1: 4, q2: 4, q3: 4, q4: 4, q5: "nej" as const };
    expect(pulseAnswerView(old)).toMatchObject({ satisfied: false, coachLow: true, scale: { max: 6, satisfiedFrom: 5 } });
    // Ett 6 på en skala 1–5 är inte "nöjd" (utanför skalan).
    expect(pulseAnswerView({ ...old, max: 5, satisfiedFrom: 4, q1: 6 }).satisfied).toBe(false);
  });

  it("intervallen: avtalets skala utan svar, och båda när svar på den äldre enkäten ingår", () => {
    expect(satisfiedRangesText([], { max: 6, satisfiedFrom: 4 })).toBe("4–6");
    const views = [pulseAnswerView(v2(5)), pulseAnswerView({ q1: 4, q2: 4, q3: 4, q4: "jobb", q5: "nej" })];
    expect(satisfiedRangesText(views, { max: 6, satisfiedFrom: 4 })).toBe("4–5 och 4–6");
  });
});

describe("isPulseSend – utskick räknas bara med token och kanal", () => {
  it("de äldre länkarna utan token och deltagare utan e-postadress räknas inte", () => {
    expect(isPulseSend({ tokenHash: "h", channel: "email" })).toBe(true);
    expect(isPulseSend({ tokenHash: null, channel: "sms" })).toBe(false);
    expect(isPulseSend({ tokenHash: null, channel: "none" })).toBe(false);
    expect(isPulseSend({ tokenHash: "h", channel: "none" })).toBe(false);
  });
});

describe("pulseStats", () => {
  const cases = [mkCase({ id: "c1" }), mkCase({ id: "c2", leadCoachId: "u-erik" }), mkCase({ id: "c3" })];
  const invites = [
    mkPulseInvite({ id: "i1", caseId: "c1", sentAt: "2027-01-10T10:00", tokenHash: "h1", channel: "email" }),
    mkPulseInvite({ id: "i2", caseId: "c2", sentAt: "2027-01-12T10:00", tokenHash: "h2", channel: "email" }),
    mkPulseInvite({ id: "i3", caseId: "c3", sentAt: "2027-01-12T10:00", tokenHash: null, channel: "none" }),
    // Den äldre länken vid avslut: skapad utan token och aldrig skickad.
    mkPulseInvite({ id: "i4", caseId: "c1", sentAt: "2027-01-05T10:00", occasion: "exit" }),
    mkPulseInvite({ id: "pi-demo", caseId: "c1", sentAt: "2027-02-01T08:00", tokenHash: "hd", channel: "email" }),
  ];
  const responses = [
    mkPulseResponse({ id: "r1", inviteId: "i1", caseId: "c1", submittedAt: "2027-01-10T12:00", answers: v2(5, 2, 4, 3) }),
    mkPulseResponse({ id: "r2", inviteId: "i2", caseId: "c2", submittedAt: "2027-01-12T12:00", answers: v2(3, 5, 6, 6), coachId: "u-erik" }),
    mkPulseResponse({ id: "r3", inviteId: "i4", caseId: "c1", submittedAt: "2027-01-06T12:00", answers: { q1: 4, q2: 4, q3: 5, q4: "jobb", q5: "nej" } }),
  ];
  const db = testDb({ cases, pulse_invites: invites, pulse_responses: responses, demo_tags: [{ id: "pi-demo", tag: "pi-demo", entity: "pulse_invites", entityIds: ["pi-demo"] }] });

  it("svarsfrekvens: bara utskick med token och kanal; pulslänken för genomgången räknas inte", () => {
    const s = pulseStats(db, {}, env);
    expect([s.invites, s.responses, s.responseRate]).toEqual([2, 3, 1]);
  });

  it("färre än fem svar: inga fördelningar och inga andelar – men antalen står", () => {
    const s = pulseStats(db, {}, env);
    expect([s.enough, s.satisfaction, s.satisfiedRange]).toEqual([false, null, "4–5 och 4–6"]);
    expect(s.current).toMatchObject({ n: 2, scale: { max: 6, satisfiedFrom: 4 }, overall: { n: 2, counts: null, share: null } });
    expect(s.old).toMatchObject({ n: 1, overall: { n: 1, counts: null, share: null }, priorities: null });
  });

  it("fem-svarsregeln gäller varje fördelning för sig, inte totalen", () => {
    // Fem svar på den nya enkäten och ett på den äldre: totalen 6, men den äldre enkätens fördelning har bara ett svar.
    const more = [4, 5, 6].map((q1, i) => mkPulseResponse({ id: `rx${i}`, inviteId: `i1`, caseId: "c1", submittedAt: "2027-01-15T12:00", answers: v2(q1, 1) }));
    const s = pulseStats(testDb({ cases, pulse_invites: invites, pulse_responses: [...responses, ...more] }), {}, env);
    expect([s.responses, s.enough, s.current.n, s.old.n]).toEqual([6, true, 5, 1]);
    expect(s.current.overall).toEqual({ n: 5, counts: [0, 0, 1, 1, 2, 1], share: 4 / 5 });
    expect(s.current.coach).toEqual({ n: 5, counts: [3, 1, 0, 0, 1, 0], share: 1 / 5 });
    expect(s.old.overall).toEqual({ n: 1, counts: null, share: null });
    // Andelen nöjda blandar enkäterna: den äldre har bara ett svar, så andelen visas inte (totalen × 6 − den nya enkätens andel × 5
    // skulle ge det enda svaret på den äldre).
    expect(s.satisfaction).toBeNull();
  });

  describe("andelen nöjda när svaren blandar enkäter eller skalor: minsta antal i varje (mixedShareAllowed)", () => {
    const at = (i: number) => `2027-01-${String(10 + i).padStart(2, "0")}T12:00`;
    const resp = (id: string, answers: PulseAnswers, i: number, coachId = "u-amira") => mkPulseResponse({ id, inviteId: id, caseId: "c1", submittedAt: at(i), answers, coachId });
    const v2s = (n: number, prefix = "n", coachId?: string) => Array.from({ length: n }, (_, i) => resp(`${prefix}${i}`, v2(i % 2 ? 5 : 3), i, coachId));
    const v1s = (n: number, q1: 1 | 2 | 3 | 4 | 5, coachId?: string) => Array.from({ length: n }, (_, i) => resp(`o${i}`, { q1, q2: 3, q3: 3, q4: "jobb", q5: "nej" }, i, coachId));
    const stats = (rs: PulseResponse[], coachId: string | null = null) => pulseStats(testDb({ cases, pulse_responses: rs }), { coachId }, env);

    it("5 svar på 1–6 och 1 svar på 1–5: ingen andel – det enda svaret på den äldre går inte att räkna fram, vad det än var", () => {
      for (const q1 of [2, 5] as const) {
        const s = stats([...v2s(5), ...v1s(1, q1)]);
        expect([s.responses, s.current.overall.share, s.old.n, s.satisfaction]).toEqual([6, 2 / 5, 1, null]);
      }
    });

    it("5 svar på varje enkät: andelen räknar alla svar, varje på sin skala", () => {
      const s = stats([...v2s(5), ...v1s(5, 4)]);
      // v2: 3,5,3,5,3 -> 2 nöjda; v1: 4 x 5 -> 5 nöjda.
      expect(s.satisfaction).toBeCloseTo(7 / 10);
      expect(s.satisfiedRange).toBe("4–5 och 4–6");
    });

    it("svar på en annan sparad skala (en senare ändring av skalan): samma regel, också utan svar på den äldre enkäten", () => {
      const other = resp("x", { ...v2(5), max: 7, satisfiedFrom: 5 }, 9);
      const s = stats([...v2s(5), other]);
      // Svaret på den andra skalan finns inte i någon fördelning, men räknas i totalen.
      expect([s.current.n, s.old.n, s.responses, s.satisfaction]).toEqual([5, 0, 6, null]);
      expect(stats([...v2s(5), ...Array.from({ length: 5 }, (_, i) => resp(`x${i}`, { ...v2(6), max: 7, satisfiedFrom: 5 }, i))]).satisfaction).toBeCloseTo(7 / 10);
    });

    it("per coach: samma regel för coachens andel", () => {
      const rs = [...v2s(5, "a", "u-amira"), ...v1s(1, 5, "u-amira"), ...v2s(5, "e", "u-erik")];
      expect(stats(rs, "u-amira").satisfaction).toBeNull();
      expect(stats(rs, "u-erik").satisfaction).toBeCloseTo(2 / 5);
    });

    it("mixedShareAllowed: minsta antal totalt och i varje enkät och skala", () => {
      const view = (a: PulseAnswers) => pulseAnswerView(a);
      const old = view({ q1: 4, q2: 4, q3: 4, q4: "jobb", q5: "nej" });
      expect(mixedShareAllowed([], 5)).toBe(false);
      expect(mixedShareAllowed(Array.from({ length: 4 }, () => view(v2(5))), 5)).toBe(false);
      expect(mixedShareAllowed(Array.from({ length: 5 }, () => view(v2(5))), 5)).toBe(true);
      expect(mixedShareAllowed([...Array.from({ length: 9 }, () => view(v2(5))), old], 5)).toBe(false);
      expect([mixedGroupTooSmall(Array.from({ length: 2 }, () => view(v2(5))), 5), mixedGroupTooSmall([view(v2(5)), old], 5)]).toEqual([false, true]);
    });
  });

  it("per coach och period", () => {
    expect(pulseStats(db, { coachId: "u-erik" }, env)).toMatchObject({ invites: 1, responses: 1 });
    expect(pulseStats(db, { from: "2026-09-10", to: "2026-12-31" }, env)).toMatchObject({ invites: 0, responses: 0, responseRate: null, satisfaction: null });
  });
});

describe("nöjdheten (KPI) och lågt betyg till chefen – v1 och v2", () => {
  it("nöjdhetens KPI räknar varje svar på sin egen skala", () => {
    // Den äldre enkäten 4,4,3,3,3 (2 nöjda på 1–5) och den nya 4,3,3,3,3 (1 nöjd på 1–6).
    const rs = [
      ...([4, 4, 3, 3, 3] as const).map((q1, i) => mkPulseResponse({ id: `a${i}`, inviteId: `x${i}`, caseId: "c1", submittedAt: `2027-01-1${i}T10:00`, answers: { q1, q2: 3, q3: 3, q4: "jobb", q5: "nej" } })),
      ...[4, 3, 3, 3, 3].map((q1, i) => mkPulseResponse({ id: `b${i}`, inviteId: `y${i}`, caseId: "c1", submittedAt: `2027-01-2${i}T10:00`, answers: v2(q1) })),
    ];
    expect(kpiValue(testDb({ pulse_responses: rs }), "nojdhet", {}, env)).toMatchObject({ num: 3, den: 10, value: 3 / 10, label: "Nöjdhet (andel 4–6)" });
    expect(kpiValue(testDb({ pulse_responses: rs }), "nojdhet", {}, env)?.suppressed).toBeUndefined();
  });

  it("nöjdhetens KPI med färre än minsta antal svar i en av enkäterna: varken andel eller antal nöjda", () => {
    const v1 = (i: number) => mkPulseResponse({ id: `a${i}`, inviteId: `x${i}`, caseId: "c1", submittedAt: `2027-01-1${i}T10:00`, answers: { q1: 5, q2: 3, q3: 3, q4: "jobb", q5: "nej" } });
    const v2r = (i: number) => mkPulseResponse({ id: `b${i}`, inviteId: `y${i}`, caseId: "c1", submittedAt: `2027-01-2${i}T10:00`, answers: v2(4) });
    // 5 + 1: det enda svaret på den äldre enkäten skulle gå att räkna fram ur antalet nöjda och fördelningen i fliken.
    for (const rs of [[...[0, 1, 2, 3, 4].map(v2r), v1(0)], [v2r(0), v2r(1), v1(0)]]) {
      expect(kpiValue(testDb({ pulse_responses: rs }), "nojdhet", {}, env)).toMatchObject({ value: null, num: 0, den: rs.length, status: "no_data", suppressed: true });
    }
    expect(kpiValue(testDb({ pulse_responses: [] }), "nojdhet", {}, env)).toMatchObject({ value: null, num: 0, den: 0, status: "no_data" });
    // En enda enkät: som förut (src/core/kpi.test.ts) – ledningsvyns tabell visar antalet.
    expect(kpiValue(testDb({ pulse_responses: [v2r(0), v2r(1)] }), "nojdhet", {}, env)).toMatchObject({ num: 2, den: 2, value: 1 });
  });

  it("chefen får lågt betyg: 2 av 6 på kontakten med coachen och 2 av 5 på stödet från coachen (den äldre enkäten)", () => {
    const rs = [
      mkPulseResponse({ id: "lo2", inviteId: "x", caseId: "c1", submittedAt: "2027-01-20T10:00", answers: v2(5, 2) }),
      mkPulseResponse({ id: "ok2", inviteId: "y", caseId: "c1", submittedAt: "2027-01-21T10:00", answers: v2(5, 4) }),
      mkPulseResponse({ id: "lo1", inviteId: "z", caseId: "c1", submittedAt: "2027-01-22T10:00", answers: { q1: 4, q2: 4, q3: 2, q4: "jobb", q5: "nej" } }),
      mkPulseResponse({ id: "ok1", inviteId: "w", caseId: "c1", submittedAt: "2027-01-23T10:00", answers: { q1: 4, q2: 4, q3: 3, q4: "jobb", q5: "nej" } }),
    ];
    const db = testDb({ cases: [mkCase({ id: "c1" })], pulse_responses: rs });
    const low = alerts(db, { role: "chef", personaId: "u-karin" }, env).filter((a) => a.kind === "pulse_low");
    expect(low.map((a) => [a.key, a.text])).toEqual(
      expect.arrayContaining([
        ["pulse_low:lo2", "Ett svar 20 jan 2027 gav 2 av 6 på frågan om kontakten med coachen. Går till chef, inte till coachen."],
        ["pulse_low:lo1", "Ett svar 22 jan 2027 gav 2 av 5 på frågan om stöd från coachen. Går till chef, inte till coachen."],
      ]),
    );
    expect(low).toHaveLength(2);
    // Coachen ser aldrig flaggan.
    expect(alerts(db, { role: "coach", personaId: "u-amira" }, env).filter((a) => a.kind === "pulse_low")).toEqual([]);
  });

  it("Önskar kontakt: Ja på fråga 5 ger samordnaren en flagga i båda enkäterna", () => {
    const rs = [
      mkPulseResponse({ id: "k2", inviteId: "x", caseId: "c1", submittedAt: "2027-01-20T10:00", answers: v2(5, 5, 5, 5, "ja"), contactRequested: true }),
      mkPulseResponse({ id: "k1", inviteId: "y", caseId: "c1", submittedAt: "2027-01-21T10:00", answers: { q1: 4, q2: 4, q3: 4, q4: "jobb", q5: "ja" }, contactRequested: true }),
    ];
    const db = testDb({ cases: [mkCase({ id: "c1" })], pulse_responses: rs });
    expect(alerts(db, { role: "samordnare", personaId: "u-sara" }, env).filter((a) => a.kind === "pulse_contact").map((a) => a.key).sort()).toEqual(["pulse_contact:k1", "pulse_contact:k2"]);
  });
});
