import { describe, expect, it } from "vitest";
import type { CaseAreaChange } from "@/data/schema";
import { areaChangeFrom, BOTKYRKA_CONFIG, ContractConfigSchema, DEFAULT_AREA_CHANGE_FROM, type AreaChangeFrom } from "./config";
import {
  areaChangeProblem, areaChangesByCase, areaForMonth, effectiveMonthOf, inOrder, nextAreaChangeSeq, secondaryAreaForMonth, trackForMonth,
} from "./area-changes";

const c = { id: "case-1", primaryAreaCode: "C" };
/** Ett byte med månaden enligt regeln – bytesmånaden (Karims beslut 2026-12-02) om inget annat sägs. */
const change = (
  id: string, fromArea: string, toArea: string, changedAt: string, caseId = "case-1", seq = Number(id.replace(/\D/g, "")) || 1, rule: AreaChangeFrom = "change_month",
): CaseAreaChange => ({
  id, contractId: "c-bot", caseId, fromArea, toArea, effectiveMonth: effectiveMonthOf(changedAt, rule), changedBy: "u-amira", changedAt, noteId: `note-${id}`, seq,
  fromTrack: `spår-${fromArea}`, toTrack: `spår-${toArea}`, fromSecondaryArea: null,
});

describe("effectiveMonthOf: avtalets regel (billing.areaChangeFrom)", () => {
  it("change_month (Karims beslut 2026-12-02): bytesmånaden – också 00.30 den 1:a och 23.59 den sista dagen, Stockholmstid", () => {
    expect(effectiveMonthOf("2026-12-02T10:15", "change_month")).toBe("2026-12");
    // 00.30 den 1 december i Stockholm är 23.30 den 30 november i UTC – månaden är december.
    expect(effectiveMonthOf("2026-12-01T00:30", "change_month")).toBe("2026-12");
    expect(effectiveMonthOf("2026-11-30T23:59", "change_month")).toBe("2026-11");
    expect(effectiveMonthOf("2026-12-31T23:59", "change_month")).toBe("2026-12");
    expect(effectiveMonthOf("2027-01-01T00:30", "change_month")).toBe("2027-01");
  });

  it("next_month (som före beslutet): månaden efter – också vid månadsskiftet och årsskiftet", () => {
    expect(effectiveMonthOf("2026-10-22T10:15", "next_month")).toBe("2026-11");
    expect(effectiveMonthOf("2026-12-01T00:30", "next_month")).toBe("2027-01");
    expect(effectiveMonthOf("2026-11-30T23:59", "next_month")).toBe("2026-12");
    expect(effectiveMonthOf("2026-12-31T23:59", "next_month")).toBe("2027-01");
  });
});

describe("areaChangeFrom: regeln ur avtalets konfiguration – bytesmånaden när nyckeln saknas, samma som databasen (0049)", () => {
  it("Botkyrka har bytesmånaden; utan nyckeln, utan faktureringsavsnitt och med ett okänt värde gäller bytesmånaden; bara next_month ger månaden efter", () => {
    expect(BOTKYRKA_CONFIG.billing.areaChangeFrom).toBe("change_month");
    expect(areaChangeFrom(BOTKYRKA_CONFIG)).toBe("change_month");
    expect(DEFAULT_AREA_CHANGE_FROM).toBe("change_month");
    const { areaChangeFrom: _drop, ...billing } = BOTKYRKA_CONFIG.billing;
    void _drop;
    expect(areaChangeFrom({ ...BOTKYRKA_CONFIG, billing })).toBe("change_month");
    expect(areaChangeFrom({ casePrefix: "BOT" })).toBe("change_month");
    expect(areaChangeFrom(null)).toBe("change_month");
    expect(areaChangeFrom(undefined)).toBe("change_month");
    expect(areaChangeFrom({ billing: { areaChangeFrom: "annat" } })).toBe("change_month");
    expect(areaChangeFrom({ billing: { areaChangeFrom: "next_month" } })).toBe("next_month");
  });

  it("zod tar emot change_month, next_month och ingen nyckel – inget annat värde", () => {
    const withValue = (v: unknown) => ContractConfigSchema.safeParse({ ...BOTKYRKA_CONFIG, billing: { ...BOTKYRKA_CONFIG.billing, areaChangeFrom: v } }).success;
    expect(withValue("change_month")).toBe(true);
    expect(withValue("next_month")).toBe(true);
    expect(withValue(undefined)).toBe(true);
    expect(withValue("month_after")).toBe(false);
    expect(withValue(true)).toBe(false);
  });
});

describe("areaForMonth: yrkesområdet som fakturan räknas på", () => {
  it("inga byten: ärendets yrkesområde", () => {
    expect(areaForMonth(c, [], "2026-10")).toBe("C");
    expect(areaForMonth({ id: "x", primaryAreaCode: null }, [], "2026-10")).toBeNull();
  });

  it("byte i december (bytesmånaden, Karims beslut 2026-12-02): november på det gamla yrkesområdet, december och senare på det nya", () => {
    const xs = [change("ch1", "A", "C", "2026-12-02T10:00")];
    expect(areaForMonth(c, xs, "2026-10")).toBe("A");
    expect(areaForMonth(c, xs, "2026-11")).toBe("A");
    expect(areaForMonth(c, xs, "2026-12")).toBe("C");
    expect(areaForMonth(c, xs, "2027-01")).toBe("C");
  });

  it("samma byte med next_month: december på det gamla yrkesområdet, januari och senare på det nya", () => {
    const xs = [change("ch1", "A", "C", "2026-12-02T10:00", "case-1", 1, "next_month")];
    expect(areaForMonth(c, xs, "2026-12")).toBe("A");
    expect(areaForMonth(c, xs, "2027-01")).toBe("C");
  });

  it("månadsgränsen i Stockholmstid: 00.30 den 1:a hör till den nya månaden, 23.59 den sista till den gamla", () => {
    const early = [change("ch1", "A", "C", "2026-12-01T00:30")];
    expect(areaForMonth(c, early, "2026-11")).toBe("A");
    expect(areaForMonth(c, early, "2026-12")).toBe("C");
    const late = [change("ch1", "A", "C", "2026-11-30T23:59")];
    expect(areaForMonth(c, late, "2026-10")).toBe("A");
    expect(areaForMonth(c, late, "2026-11")).toBe("C");
    const lateNext = [change("ch1", "A", "C", "2026-11-30T23:59", "case-1", 1, "next_month")];
    expect(areaForMonth(c, lateNext, "2026-11")).toBe("A");
    expect(areaForMonth(c, lateNext, "2026-12")).toBe("C");
  });

  it("yrkesspåret och alternativet följer samma månad som yrkesområdet", () => {
    const k = { id: "case-1", primaryAreaCode: "C", vocationalTrack: "spår-C", secondaryAreaCode: null };
    const xs = [{ ...change("ch1", "A", "C", "2026-12-02T10:00"), fromSecondaryArea: "C" }];
    expect([trackForMonth(k, xs, "2026-11"), secondaryAreaForMonth(k, xs, "2026-11")]).toEqual(["spår-A", "C"]);
    expect([trackForMonth(k, xs, "2026-12"), secondaryAreaForMonth(k, xs, "2026-12")]).toEqual(["spår-C", null]);
    const next = [{ ...change("ch1", "A", "C", "2026-12-02T10:00", "case-1", 1, "next_month"), fromSecondaryArea: "C" }];
    expect([trackForMonth(k, next, "2026-12"), secondaryAreaForMonth(k, next, "2026-12")]).toEqual(["spår-A", "C"]);
    expect([trackForMonth(k, next, "2027-01"), secondaryAreaForMonth(k, next, "2027-01")]).toEqual(["spår-C", null]);
  });

  it("två byten i olika månader: varje månad får det yrkesområde som gällde", () => {
    const xs = [change("ch2", "C", "G", "2026-12-03T09:00"), change("ch1", "A", "C", "2026-10-22T10:00")];
    expect(areaForMonth(c, xs, "2026-09")).toBe("A");
    expect(areaForMonth(c, xs, "2026-10")).toBe("C");
    expect(areaForMonth(c, xs, "2026-11")).toBe("C");
    expect(areaForMonth(c, xs, "2026-12")).toBe("G");
    expect(areaForMonth(c, xs, "2027-01")).toBe("G");
  });

  it("två byten samma månad: månaden före på det första gamla yrkesområdet, bytesmånaden på det sista nya", () => {
    const xs = [change("ch1", "A", "C", "2026-10-05T09:00"), change("ch2", "C", "G", "2026-10-20T09:00")];
    expect(areaForMonth(c, xs, "2026-09")).toBe("A");
    expect(areaForMonth(c, xs, "2026-10")).toBe("G");
    expect(areaForMonth(c, xs, "2026-11")).toBe("G");
  });

  it("två byten samma minut (G → D, sedan rättat D → H): ordningen är bytets nummer, aldrig id:t – fakturan på H", () => {
    // I produktionen är id:t slumpat (cac-<uuid>): det rättade bytet kan ha ett id som sorteras före det första.
    const at = "2026-10-22T10:15";
    const xs = [change("cac-ffff", "G", "D", at, "case-1", 1), change("cac-0000", "D", "H", at, "case-1", 2)];
    expect(inOrder(xs).map((x) => x.toArea)).toEqual(["D", "H"]);
    expect(areaForMonth({ id: "case-1", primaryAreaCode: "H" }, xs, "2026-10")).toBe("H");
    expect(areaForMonth({ id: "case-1", primaryAreaCode: "H" }, [...xs].reverse(), "2026-10")).toBe("H");
    expect(areaForMonth({ id: "case-1", primaryAreaCode: "H" }, xs, "2026-09")).toBe("G");
    expect(nextAreaChangeSeq(xs)).toBe(3);
    expect(nextAreaChangeSeq([])).toBe(1);
  });

  it("bara ärendets egna byten räknas", () => {
    const xs = [change("ch9", "C", "K", "2026-09-10T09:00", "case-2")];
    expect(areaForMonth(c, xs, "2026-12")).toBe("C");
    expect(areaChangesByCase(xs).get("case-2")?.map((x) => x.id)).toEqual(["ch9"]);
  });
});

describe("areaChangeProblem: kontrollen av ett byte", () => {
  const areas = [{ code: "A", active: true }, { code: "C", active: true }, { code: "K", active: false }];
  const active = { status: "active" as const, primaryAreaCode: "A" };
  const ok = "Kartläggningen visade att lager passar bättre.";

  it("ett giltigt byte", () => {
    expect(areaChangeProblem(active, areas, "C", ok)).toBeNull();
    expect(areaChangeProblem({ ...active, status: "paused" }, areas, "C", ok)).toBeNull();
    expect(areaChangeProblem({ ...active, status: "confirmed" }, areas, "C", ok)).toBeNull();
  });

  it("avslutat, nekat eller obesvarat ärende nekas", () => {
    for (const status of ["closed", "declined", "received", "acknowledged"] as const) {
      expect(areaChangeProblem({ ...active, status }, areas, "C", ok)?.code, status).toBe("closed");
    }
  });

  it("okänt eller inaktivt yrkesområde, samma yrkesområde och ärende utan yrkesområde nekas", () => {
    expect(areaChangeProblem(active, areas, "Z", ok)?.code).toBe("area");
    expect(areaChangeProblem(active, areas, "K", ok)?.code).toBe("area");
    expect(areaChangeProblem(active, areas, "A", ok)?.code).toBe("same");
    expect(areaChangeProblem({ ...active, primaryAreaCode: null }, areas, "C", ok)?.code).toBe("no_area");
  });

  it("motiveringen: 10–300 tecken efter trim, aldrig personnummer", () => {
    expect(areaChangeProblem(active, areas, "C", "  för kort ")?.code).toBe("motivation");
    expect(areaChangeProblem(active, areas, "C", `  ${"x".repeat(10)}  `)).toBeNull();
    expect(areaChangeProblem(active, areas, "C", "x".repeat(300))).toBeNull();
    expect(areaChangeProblem(active, areas, "C", "x".repeat(301))?.code).toBe("motivation");
    expect(areaChangeProblem(active, areas, "C", "Gäller 19730216-9545 enligt kommunen.")?.code).toBe("pnr");
  });
});
