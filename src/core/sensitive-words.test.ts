// Känsliga ord i text som kommunen ser (samordnarens standard 2026-12-03, öppen för Karim – SPEC §13 fråga 47): orden från
// novembers utkast träffar, hela ord, skiftlägesokänsligt – och arbete inom vård, avtalets etiketter och testdatats vanliga texter
// träffar aldrig (annars godkänns ingen i vårdspåret automatiskt).
import { describe, expect, it } from "vitest";
import { BOTKYRKA_CONFIG } from "@/core/config";
import { AUTO_OBSERVATIONS, rulesSummary } from "@/core/monthly-prefill";
import { ACTIVITY_TYPES, AREAS, GOALS, NEXT, OBS, OBSTACLES, TRACKS } from "@/data/seed/constants";
import { hasSensitiveWords, SENSITIVE_CATEGORIES, SENSITIVE_WORDS, sensitiveCategoriesIn } from "./sensitive-words";

describe("känsliga ord", () => {
  it("novembers utkast: hälsan, läkaren och belastningsregistret träffar", () => {
    expect(hasSensitiveWords("Har problem med hälsan och kan inte delta fullt ut.")).toBe(true);
    expect(hasSensitiveWords("Väntar på svar från läkaren.")).toBe(true);
    expect(hasSensitiveWords("Behöver ett utdrag ur belastningsregistret inför praktiken.")).toBe(true);
    expect(sensitiveCategoriesIn("Har problem med hälsan. Väntar på svar från läkaren.")).toEqual(["hälsa", "läkare och vård"]);
  });

  it("en träff per kategori: hälsa, diagnos, medicin, sjukskrivning, läkare och vård, belastningsregister och brott", () => {
    const examples: Record<(typeof SENSITIVE_CATEGORIES)[number], string> = {
      hälsa: "Var sjuk två veckor i januari.",
      diagnos: "Har fått en diagnos under hösten.",
      medicin: "Har bytt medicin och är trött på förmiddagarna.",
      sjukskrivning: "Är sjukskriven på halvtid.",
      "läkare och vård": "Har en tid på vårdcentralen.",
      "belastningsregister och brott": "Är dömd för ett brott.",
    };
    for (const [k, text] of Object.entries(examples)) expect([k, sensitiveCategoriesIn(text)]).toEqual([k, [k]]);
  });

  it("hela ord och skiftlägesokänsligt: avbrott är inget brott, men BROTT och Läkaren är det", () => {
    expect(hasSensitiveWords("Avbrott i insatsen efter kommunens beslut.")).toBe(false);
    expect(hasSensitiveWords("Ett uppehåll utan avbrott.")).toBe(false);
    expect(hasSensitiveWords("BROTT")).toBe(true);
    expect(hasSensitiveWords("Läkaren har skrivit ett intyg.")).toBe(true);
    expect(hasSensitiveWords("läkemedelsgenomgång")).toBe(true);
    expect(hasSensitiveWords("medicinsk sekreterare")).toBe(false);
    expect(hasSensitiveWords("")).toBe(false);
    expect(hasSensitiveWords(null)).toBe(false);
  });

  it("arbete inom vård och omsorg träffar inte: yrkesområdena, spåren och avtalets etiketter", () => {
    for (const [, name] of AREAS) expect([name, hasSensitiveWords(name)]).toEqual([name, false]);
    for (const t of Object.values(TRACKS).flat()) expect([t, hasSensitiveWords(t)]).toEqual([t, false]);
    for (const t of ["Praktik inom hälsa och sjukvård.", "Arbetar med service i vården.", "Vill arbeta inom vård och omsorg.", "Lokalvård tre dagar i veckan.", "Har sökt jobb som vårdbiträde."]) {
      expect([t, hasSensitiveWords(t)]).toEqual([t, false]);
    }
    for (const t of Object.values(BOTKYRKA_CONFIG.progression.areaLabels)) if (t !== "Hälsa (funktionellt beskrivet)") expect([t, hasSensitiveWords(t)]).toEqual([t, false]);
    for (const t of [...ACTIVITY_TYPES, ...OBSTACLES]) expect([t, hasSensitiveWords(t)]).toEqual([t, false]);
  });

  it("appens egna texter och testdatats vanliga texter träffar inte", () => {
    for (const t of AUTO_OBSERVATIONS) expect(hasSensitiveWords(t)).toBe(false);
    const cis = [{ id: "a", heldAt: "2026-11-10T10:00", status: "approved", overallStatus: "green", nextGoal: "Skicka två ansökningar" }] as Parameters<typeof rulesSummary>[1];
    expect(hasSensitiveWords(rulesSummary("2026-11", cis, { planned: 5, unregistered: 0, present: 4, late: 1, absentValid: 1, absentInvalid: 0 } as Parameters<typeof rulesSummary>[2]))).toBe(false);
    for (const t of [...Object.values(OBS).flat(), ...Object.values(NEXT), ...Object.values(GOALS).flat()]) expect([t, hasSensitiveWords(t)]).toEqual([t, false]);
  });

  it("listan är liten och dokumenterad: varje ord är gemener, utan mellanslag, och står bara en gång", () => {
    const all = Object.values(SENSITIVE_WORDS).flat();
    expect(all.length).toBeLessThan(80);
    expect(new Set(all).size).toBe(all.length);
    for (const w of all) expect(w).toMatch(/^[a-zåäö]+\*?$/);
    expect(Object.keys(SENSITIVE_WORDS)).toEqual([...SENSITIVE_CATEGORIES]);
  });
});
