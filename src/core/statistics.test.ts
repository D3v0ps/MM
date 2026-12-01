// Statistiken i rapporterna (Karims beslut 2026-11-25): kön, ålder, kommundel och anvisande enhet. Bara påhittade uppgifter.
import { describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG, type ContractConfig } from "./config";
import { ageGroupOf, buildStatistics, genderOf, statAge, summingRows, unitOf, type StatCase, type StatPerson, type StatProfile, type Statistics } from "./statistics";

const cfg = BOTKYRKA_CONFIG;
const groups = cfg.statistics.ageGroups!;
const person = (id: string, last4: string, birthYear: number | null): StatPerson => ({ id, personnummerLast4: last4, birthYear });
const kase = (id: string, patch: Partial<StatCase> = {}): StatCase => ({ id, personId: `p-${id}`, homeDistrict: null, referrerUnit: null, referrerId: null, ...patch });
const table = (s: Statistics, key: string) => s.tables.find((t) => t.key === key)!;
const rows = (s: Statistics, key: string) => table(s, key).rows.map((r) => [r.label, r.count]);

describe("kön ur personnumret", () => {
  it("näst sista siffran: udda = man, jämn = kvinna – samordningsnummer på samma sätt", () => {
    expect(genderOf("1234")).toBe("man");
    expect(genderOf("1254")).toBe("man");
    expect(genderOf("1224")).toBe("kvinna");
    expect(genderOf("0000")).toBe("kvinna");
    expect(genderOf("9999")).toBe("man");
    for (const v of ["", null, undefined, "123", "12a4", "12345"]) expect(genderOf(v), String(v)).toBeNull();
  });
});

describe("ålder och åldersgrupper", () => {
  it("åldern är rapportmånadens år minus födelseåret – årsskiftet räknas på månadens år", () => {
    expect(statAge(1990, "2027-01")).toBe(37);
    expect(statAge(1990, "2026-12")).toBe(36);
    expect(statAge(2009, "2027-01")).toBe(18);
    expect(statAge(null, "2027-01")).toBeNull();
    expect(statAge(2030, "2027-01")).toBeNull();
  });

  it("grupperna ur avtalet: gränserna med, under 18 och utan födelseår är Uppgift saknas", () => {
    const label = (age: number | null) => ageGroupOf(age, groups)?.label ?? null;
    expect([17, 18, 24, 25, 29, 30, 39, 40, 49, 50, 59, 60, 99].map(label)).toEqual([
      null, "18–24", "18–24", "25–29", "25–29", "30–39", "30–39", "40–49", "40–49", "50–59", "50–59", "60 år och äldre", "60 år och äldre",
    ]);
    expect(label(null)).toBeNull();
    // En lucka mellan grupperna i ett annat avtal: Uppgift saknas.
    expect(ageGroupOf(35, [{ label: "18–29", min: 18, max: 29 }, { label: "40+", min: 40 }])).toBeNull();
  });

  it("årsskiftet i tabellen: samma deltagare är 24 i december och 25 i januari", () => {
    const input = (month: "2026-12" | "2027-01") => ({ cases: [kase("a")], persons: [person("p-a", "1234", 2002)], profiles: [], month });
    expect(rows(buildStatistics(input("2026-12"), cfg), "age")[0]).toEqual(["18–24", 1]);
    expect(rows(buildStatistics(input("2027-01"), cfg), "age")[1]).toEqual(["25–29", 1]);
  });
});

describe("anvisande enhet", () => {
  const profiles = new Map<string, StatProfile>([["k-1", { id: "k-1", customerUnit: "Arbetsmarknadsenheten Alby" }], ["k-2", { id: "k-2", customerUnit: "19900101-1234" }]]);
  it("ärendets enhet, annars beställarens profil, annars ingen – och aldrig något som ser ut som ett personnummer", () => {
    expect(unitOf({ referrerUnit: " Jobbcenter  Tumba ", referrerId: "k-1" }, profiles)).toBe("Jobbcenter Tumba");
    expect(unitOf({ referrerUnit: null, referrerId: "k-1" }, profiles)).toBe("Arbetsmarknadsenheten Alby");
    expect(unitOf({ referrerUnit: "", referrerId: null }, profiles)).toBeNull();
    expect(unitOf({ referrerUnit: "Enhet 900101-1234", referrerId: "k-1" }, profiles)).toBeNull();
    expect(unitOf({ referrerUnit: null, referrerId: "k-2" }, profiles)).toBeNull();
  });
});

describe("buildStatistics", () => {
  const persons = [
    person("p-a", "1234", 1990), person("p-b", "1224", 2001), person("p-c", "1254", 1960), person("p-d", "", null), person("p-e", "1244", 2012), person("p-f", "1266", 1975),
  ];
  const profiles: StatProfile[] = [{ id: "k-maria", customerUnit: "Arbetsmarknadsenheten Alby" }];
  const cases = [
    kase("a", { homeDistrict: "fittja", referrerUnit: "Arbetsmarknadsenheten Alby" }),
    kase("b", { homeDistrict: "alby", referrerId: "k-maria" }),
    kase("c", { homeDistrict: "tumba", referrerUnit: "arbetsmarknadsenheten  alby" }),
    kase("d", { homeDistrict: "utanfor_botkyrka", referrerUnit: "Socialtjänsten Tumba" }),
    kase("e", { homeDistrict: "borttagen", referrerUnit: "Ring 900101-1234" }),
    kase("f", { homeDistrict: null }),
  ];
  const s = buildStatistics({ cases, persons, profiles, month: "2027-01" }, cfg);

  it("fyra tabeller i ordningen kön, ålder, kommundel, anvisande enhet – rubrikerna ur koden", () => {
    expect(s.participants).toBe(6);
    expect(s.tables.map((t) => [t.key, t.title])).toEqual([["gender", "Kön"], ["age", "Ålder"], ["district", "Kommundel"], ["unit", "Anvisande enhet"]]);
  });

  it("kön och ålder: exakta antal, Uppgift saknas och Totalt", () => {
    expect(rows(s, "gender")).toEqual([["Kvinna", 3], ["Man", 2], ["Uppgift saknas", 1], ["Totalt", 6]]);
    // 37 (a), 26 (b), 67 (c), saknas (d), 15 (e – under 18), 52 (f).
    expect(rows(s, "age")).toEqual([["18–24", 0], ["25–29", 1], ["30–39", 1], ["40–49", 0], ["50–59", 1], ["60 år och äldre", 1], ["Uppgift saknas", 2], ["Totalt", 6]]);
  });

  it("kommundel: delsumma per område i avtalets ordning med kommundelarna under – ett område med en enda kommundel bara som delsumma, okänd nyckel som Uppgift saknas", () => {
    expect(table(s, "district").rows.map((r) => [r.kind, r.label, r.count])).toEqual([
      ["region", "Norra Botkyrka", 2], ["item", "Alby", 1], ["item", "Fittja", 1], ["item", "Hallunda", 0], ["item", "Norsborg", 0],
      ["region", "Södra Botkyrka", 1], ["item", "Grödinge", 0], ["item", "Storvreten", 0], ["item", "Tullinge", 0], ["item", "Tumba", 1], ["item", "Vårsta", 0],
      ["region", "Utanför Botkyrka", 1],
      ["missing", "Uppgift saknas", 2], ["total", "Totalt", 6],
    ]);
  });

  it("anvisande enhet: samma enhet med olika skiftläge räknas ihop, profilens enhet när ärendet saknar, personnummer blir Uppgift saknas", () => {
    expect(rows(s, "unit")).toEqual([["Arbetsmarknadsenheten Alby", 3], ["Socialtjänsten Tumba", 1], ["Uppgift saknas", 2], ["Totalt", 6]]);
    expect(JSON.stringify(s)).not.toMatch(/900101|1234|1990|2001/);
  });

  it("varje tabell går ihop: raderna som summerar blir Totalt och antalet deltagare", () => {
    for (const t of s.tables) {
      const total = t.rows.find((r) => r.kind === "total")!.count;
      expect(total, t.key).toBe(6);
      expect(summingRows(t).reduce((a, r) => a + r.count, 0), t.key).toBe(6);
    }
    // Kommundelarna under ett område går ihop med områdets delsumma.
    const d = table(s, "district").rows;
    const norra = d.findIndex((r) => r.label === "Norra Botkyrka");
    expect(d.slice(norra + 1, norra + 5).reduce((a, r) => a + r.count, 0)).toBe(d[norra].count);
  });

  it("ett avtal utan kommundelar och åldersgrupper: bara kön och anvisande enhet; ett område utan kommundelar visas inte", () => {
    const { districts: _d, statistics, ...rest } = JSON.parse(JSON.stringify(BOTKYRKA_CONFIG)) as ContractConfig & { statistics: Record<string, unknown> };
    void _d;
    const bare = { ...rest, statistics: { onRequestMaxPerYear: 2, free: true } } as ContractConfig;
    void statistics;
    expect(buildStatistics({ cases, persons, profiles, month: "2027-01" }, bare).tables.map((t) => t.key)).toEqual(["gender", "unit"]);
    const withEmpty = { ...cfg, districts: { ...cfg.districts!, regions: [{ key: "tom", label: "Tomt område" }, ...cfg.districts!.regions] } };
    expect(table(buildStatistics({ cases, persons, profiles, month: "2027-01" }, withEmpty), "district").rows.some((r) => r.label === "Tomt område")).toBe(false);
  });

  it("inga deltagare: alla rader noll och Totalt 0", () => {
    const empty = buildStatistics({ cases: [], persons: [], profiles: [], month: "2027-01" }, cfg);
    expect(empty.participants).toBe(0);
    for (const t of empty.tables) expect(t.rows.every((r) => r.count === 0), t.key).toBe(true);
    expect(rows(empty, "unit")).toEqual([["Uppgift saknas", 0], ["Totalt", 0]]);
  });
});
