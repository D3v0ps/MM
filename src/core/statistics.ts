// Statistiken i beställarrapporten och den interna månadsrapporten (Karims beslut 2026-11-25): kön, ålder, kommundel (delsummor
// per område, t.ex. norra och södra Botkyrka) och anvisande enhet. Ren funktion utan I/O – samma räkning i båda rapporterna.
// Beställarrapporten räknas utan avtalets kommundelar och får ingen tabell Kommundel (Karims beslut 2026-12-02).
//
// Regler:
//   - Exakta antal. Varje tabell har raden Totalt och går ihop med antalet deltagare: "Uppgift saknas" tar det som inte går att
//     läsa. Inga namn, inga personnummer och inga födelseår lämnar funktionen – bara antal per grupp.
//   - Kön: näst sista siffran i personnumret (persons.personnummer_last4 – den tredje av de fyra sista). Udda = man, jämn = kvinna.
//     Samordningsnummer på samma sätt.
//   - Ålder: rapportmånadens år minus födelseåret (persons.birth_year) – åldern är alltså året minus födelseåret, inte exakt ålder
//     på dagen. Under 18 år, utan födelseår eller utanför avtalets åldersgrupper: "Uppgift saknas". Grupperna står i avtalet
//     (statistics.ageGroups).
//   - Kommundel: delsummor per område i avtalets ordning (districts.regions) och kommundelarna under varje område, sedan "Uppgift
//     saknas" (ingen kommundel, eller en nyckel som inte längre finns i avtalet). Ett område utan kommundelar visas inte; ett
//     område med en enda kommundel visas bara som delsumma.
//   - Anvisande enhet: ärendets enhet (cases.referrer_unit), annars enheten i beställarens profil, annars "Uppgift saknas". En enhet
//     som ser ut att innehålla ett personnummer räknas som "Uppgift saknas" (CLAUDE.md punkt 2). Samma enhet med olika skiftläge
//     eller mellanslag räknas ihop.
//   - Ett avtal utan kommundelar eller åldersgrupper får ingen sådan tabell.
import { ageGroupsOf, districtGroups, districtsOf, type AgeGroup, type ContractConfig } from "./config";
import type { MonthKey } from "./time";
import { looksLikePnr } from "./validation";

export const STAT_MISSING = "Uppgift saknas";
export const STAT_TOTAL = "Totalt";
export const STAT_TABLE_KEYS = ["gender", "age", "district", "unit"] as const;
export type StatTableKey = (typeof STAT_TABLE_KEYS)[number];
export const STAT_TITLE: Record<StatTableKey, string> = { gender: "Kön", age: "Ålder", district: "Kommundel", unit: "Anvisande enhet" };

/** row = en grupp, region = delsumma för ett område, item = kommundel under ett område, missing = Uppgift saknas, total = Totalt. */
export type StatRowKind = "row" | "region" | "item" | "missing" | "total";
export type StatRow = { key: string; label: string; count: number; kind: StatRowKind };
export type StatTable = { key: StatTableKey; title: string; rows: StatRow[] };
/** Statistiken för en grupp deltagare: antalet och tabellerna (i ordningen kön, ålder, kommundel, anvisande enhet). */
export type Statistics = { participants: number; tables: StatTable[] };

export type StatCase = { id: string; personId: string; homeDistrict: string | null; referrerUnit: string | null; referrerId: string | null };
export type StatPerson = { id: string; personnummerLast4: string; birthYear: number | null };
export type StatProfile = { id: string; customerUnit: string | null };

export type Gender = "kvinna" | "man";
const GENDER_LABEL: Record<Gender, string> = { kvinna: "Kvinna", man: "Man" };

/** Kön ur de fyra sista siffrorna: den näst sista siffran i numret, udda = man, jämn = kvinna. null när den inte går att läsa. */
export function genderOf(last4: string | null | undefined): Gender | null {
  const s = String(last4 ?? "");
  if (!/^\d{4}$/.test(s)) return null;
  return Number(s[2]) % 2 === 1 ? "man" : "kvinna";
}

/** Åldern i statistiken: rapportmånadens år minus födelseåret (inte exakt ålder på dagen). null utan födelseår. */
export function statAge(birthYear: number | null | undefined, month: MonthKey): number | null {
  if (birthYear == null || !Number.isInteger(birthYear)) return null;
  const age = Number(month.slice(0, 4)) - birthYear;
  return age >= 0 ? age : null;
}

/** Åldersgruppen för åldern, eller null (under 18 år, ingen ålder, eller utanför grupperna). */
export function ageGroupOf(age: number | null, groups: readonly AgeGroup[]): AgeGroup | null {
  if (age == null || age < 18) return null;
  return groups.find((g) => age >= g.min && (g.max === undefined || age <= g.max)) ?? null;
}

const cleanUnit = (s: string | null | undefined): string => String(s ?? "").replace(/\s+/g, " ").trim();

/**
 * Anvisande enhet: ärendets enhet, annars enheten i beställarens profil. null när ingen finns eller när texten ser ut att
 * innehålla ett personnummer.
 */
export function unitOf(c: Pick<StatCase, "referrerUnit" | "referrerId">, profiles: ReadonlyMap<string, StatProfile>): string | null {
  const own = cleanUnit(c.referrerUnit);
  const unit = own || cleanUnit(c.referrerId ? profiles.get(c.referrerId)?.customerUnit : null);
  if (!unit || looksLikePnr(unit)) return null;
  return unit;
}

const row = (key: string, label: string, count: number, kind: StatRowKind): StatRow => ({ key, label, count, kind });

/** Statistiken för deltagarna (ärendena) i rapportmånaden. */
export function buildStatistics(
  input: { cases: readonly StatCase[]; persons: readonly StatPerson[]; profiles: readonly StatProfile[]; month: MonthKey },
  cfg: Pick<ContractConfig, "districts" | "statistics">,
): Statistics {
  const cases = input.cases;
  const n = cases.length;
  const personById = new Map(input.persons.map((p) => [p.id, p]));
  const profileById = new Map(input.profiles.map((p) => [p.id, p]));
  const tables: StatTable[] = [];

  // Kön
  const genders = cases.map((c) => genderOf(personById.get(c.personId)?.personnummerLast4));
  const gCount = (g: Gender | null) => genders.filter((x) => x === g).length;
  tables.push({
    key: "gender", title: STAT_TITLE.gender,
    rows: [row("kvinna", GENDER_LABEL.kvinna, gCount("kvinna"), "row"), row("man", GENDER_LABEL.man, gCount("man"), "row"), row("saknas", STAT_MISSING, gCount(null), "missing"), row("total", STAT_TOTAL, n, "total")],
  });

  // Ålder
  const groups = ageGroupsOf(cfg);
  if (groups) {
    const ofCase = cases.map((c) => ageGroupOf(statAge(personById.get(c.personId)?.birthYear, input.month), groups));
    tables.push({
      key: "age", title: STAT_TITLE.age,
      rows: [
        ...groups.map((g, i) => row(`alder-${i + 1}`, g.label, ofCase.filter((x) => x === g).length, "row")),
        row("saknas", STAT_MISSING, ofCase.filter((x) => x === null).length, "missing"),
        row("total", STAT_TOTAL, n, "total"),
      ],
    });
  }

  // Kommundel: delsumma per område, kommundelarna under (ett område med en enda kommundel bara som delsumma).
  if (districtsOf(cfg)) {
    const regionGroups = districtGroups(cfg);
    const known = new Map(regionGroups.flatMap((g) => g.items.map((x) => [x.key, x] as const)));
    const keyCount = (key: string) => cases.filter((c) => c.homeDistrict === key).length;
    const rows: StatRow[] = [];
    for (const g of regionGroups) {
      const counts = g.items.map((x) => keyCount(x.key));
      rows.push(row(`region:${g.region.key}`, g.region.label, counts.reduce((a, b) => a + b, 0), "region"));
      if (g.items.length > 1) g.items.forEach((x, i) => rows.push(row(x.key, x.label, counts[i], "item")));
    }
    rows.push(row("saknas", STAT_MISSING, cases.filter((c) => !c.homeDistrict || !known.has(c.homeDistrict)).length, "missing"));
    rows.push(row("total", STAT_TOTAL, n, "total"));
    tables.push({ key: "district", title: STAT_TITLE.district, rows });
  }

  // Anvisande enhet: flest först, sedan i bokstavsordning. Samma enhet med olika skiftläge räknas ihop.
  const byKey = new Map<string, { labels: Map<string, number>; count: number }>();
  let missing = 0;
  for (const c of cases) {
    const unit = unitOf(c, profileById);
    if (!unit) {
      missing++;
      continue;
    }
    const k = unit.toLocaleLowerCase("sv");
    const e = byKey.get(k) ?? { labels: new Map<string, number>(), count: 0 };
    e.count++;
    e.labels.set(unit, (e.labels.get(unit) ?? 0) + 1);
    byKey.set(k, e);
  }
  const units = [...byKey.entries()].map(([k, e]) => {
    // Den vanligaste stavningen, vid lika den första i bokstavsordning.
    const label = [...e.labels.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "sv"))[0][0];
    return { k, label, count: e.count };
  });
  units.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "sv"));
  tables.push({
    key: "unit", title: STAT_TITLE.unit,
    rows: [...units.map((u, i) => row(`enhet-${i + 1}`, u.label, u.count, "row")), row("saknas", STAT_MISSING, missing, "missing"), row("total", STAT_TOTAL, n, "total")],
  });

  return { participants: n, tables };
}

/** Raderna som summerar till Totalt (grupperna, områdenas delsummor och Uppgift saknas – inte kommundelarna under ett område). */
export const summingRows = (t: StatTable): StatRow[] => t.rows.filter((r) => r.kind === "row" || r.kind === "region" || r.kind === "missing");
