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

  it("granskningen 2026-12-03: varje ord som granskningen hittade träffar, i sin kategori", () => {
    const found: [string, (typeof SENSITIVE_CATEGORIES)[number]][] = [
      // hälsa och vård
      ["Ligger på sjukhus sedan förra veckan.", "hälsa"],
      ["Var inlagd på sjukhuset i tre dagar.", "hälsa"],
      ["Var på akuten under helgen.", "hälsa"],
      ["Hen är sjukanmäld i dag.", "hälsa"],
      ["Har dålig hälsa just nu.", "hälsa"],
      ["Har  dålig\nhälsa.", "hälsa"],
      ["Väntar på operation i februari.", "hälsa"],
      ["Blev opererad i höstas.", "hälsa"],
      ["Behöver rehabilitering innan heltid.", "hälsa"],
      ["Var hos tandläkaren på morgonen.", "läkare och vård"],
      ["Ska träffa distriktsläkare nästa vecka.", "läkare och vård"],
      // diagnos
      ["Har diabetes.", "diagnos"],
      ["Har cancer.", "diagnos"],
      ["Utmattningssyndrom sedan i våras.", "diagnos"],
      ["Är utbränd.", "diagnos"],
      ["Har en funktionsnedsättning.", "diagnos"],
      ["Har ett funktionshinder som påverkar tempot.", "diagnos"],
      // medicin
      ["Tar antidepressiva.", "medicin"],
      // missbruk
      ["Har missbruksproblem.", "hälsa"],
      ["Alkoholproblem.", "hälsa"],
      ["Har ett beroende.", "hälsa"],
      ["Är beroende av alkohol.", "hälsa"],
      ["Var på sjukhuset i helgen.", "hälsa"],
      ["Går på rehabilitering två dagar i veckan.", "hälsa"],
      ["Har en fysisk funktionsnedsättning.", "diagnos"],
      ["Har gått i behandling för spelberoende.", "hälsa"],
      // brott
      ["Sitter i häkte.", "belastningsregister och brott"],
      ["Har kontakt med frivården.", "belastningsregister och brott"],
      ["Väntar på en dom från tingsrätten.", "belastningsregister och brott"],
      ["Är åtalad.", "belastningsregister och brott"],
      ["Har haft kontakt med polisen.", "belastningsregister och brott"],
    ];
    for (const [text, k] of found) {
      expect([text, hasSensitiveWords(text)]).toEqual([text, true]);
      expect([text, sensitiveCategoriesIn(text)]).toEqual([text, [k]]);
    }
  });

  it("granskningen 2026-12-03: vanlig svenska träffar inte – beroende på, beroende av körkort, oberoende, operatör", () => {
    for (const t of [
      "Schemat är beroende på praktikplatsen.",
      "Jobbet är beroende av körkort.",
      "Arbetar oberoende av handledaren.",
      "Har sökt jobb som industrioperatör.",
      "Kör med operationsplanering på lagret.",
      "Har varit hos frisören.",
    ]) {
      expect([t, hasSensitiveWords(t)]).toEqual([t, false]);
    }
  });

  it("granskningen 2026-12-03: granskningens stammar som de står – också arbete med orden stoppas, och coachen godkänner själv", () => {
    // En text som stoppas i onödan kostar ett klick; en som slinker igenom når kommunen oläst (samordnarens standard, §13 fråga 47).
    for (const t of [
      "Har praktik på sjukhuset i köket.",
      "Har gått kursen ansvarsfull alkoholservering.",
      "Praktik på ett boende för personer med funktionsnedsättning.",
      "Vill arbeta på en rehabiliteringsavdelning.",
    ]) {
      expect([t, hasSensitiveWords(t)]).toEqual([t, true]);
    }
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

  it("listan är liten och dokumenterad: gemener, ord eller korta fraser (\"*\" först eller sist), och varje post bara en gång", () => {
    const all = Object.values(SENSITIVE_WORDS).flat();
    // Utökad inom samma kategorier efter granskningen 2026-12-03 (förut under 80).
    expect(all.length).toBeLessThan(140);
    expect(new Set(all).size).toBe(all.length);
    for (const w of all) expect(w).toMatch(/^\*?[a-zåäö]+(?: [a-zåäö]+){0,3}\*?$/);
    expect(Object.keys(SENSITIVE_WORDS)).toEqual([...SENSITIVE_CATEGORIES]);
  });
});
