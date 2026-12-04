// Puls & kvalitetsmätningens texter (Karims beslut 2026-12-04: "Jag gillar alla frågor förutom 6, skriv inget med
// personnummer"): fråga 1–5 står som de godkändes, fråga 6 är bara "Vill du skriva något?" och ingen fråga, etikett eller
// hjälptext nämner personnummer – på något språk.
import { describe, expect, it } from "vitest";
import { PT, PULSE_LANGS, SURVEY, SURVEY_STEPS } from "./texts";

/** Ordet personnummer på svenska, engelska, arabiska och somaliska (som i de tidigare hjälptexterna). */
const PNR_WORDS = /personnummer|personal identity|identity number|رقم.{0,6}الشخصي|lambar.{0,12}shakhsi/i;

describe("Puls & kvalitetsmätningens texter", () => {
  it("fråga 6 är bara \"Vill du skriva något?\" – fråga 1–5 är oförändrade", () => {
    expect(SURVEY.q6).toBe("Vill du skriva något?");
    expect(SURVEY.scale.map((q) => q.text)).toEqual([
      "Hur nöjd är du med insatsen hos Miljonbemanning som helhet?",
      "Hur nöjd är du med kontakten med din coach?",
      "Har aktiviteterna varit till nytta för dig?",
      "Har insatsen hjälpt dig att komma närmare arbete eller studier?",
    ]);
    expect(SURVEY.q5).toBe("Vill du att någon kontaktar dig?");
    expect(SURVEY_STEPS).toBe(6);
  });

  it("den äldre enkätens fria text: bara frågan på varje språk, ingen hjälptext", () => {
    expect(Object.fromEntries(PULSE_LANGS.map((l) => [l, PT[l].textLabel]))).toEqual({
      sv: "Vill du skriva något?",
      en: "Would you like to write something?",
      ar: "هل تريد أن تكتب شيئًا؟",
      so: "Ma rabtaa inaad wax qorto?",
    });
    for (const l of PULSE_LANGS) expect(PT[l], l).not.toHaveProperty("textHelp");
  });

  it("inget om personnummer i någon text, på något språk", () => {
    expect(JSON.stringify(SURVEY)).not.toMatch(PNR_WORDS);
    for (const l of PULSE_LANGS) expect(JSON.stringify(PT[l]), l).not.toMatch(PNR_WORDS);
    // Kontrollen fångar de tidigare hjälptexterna.
    for (const old of ["Skriv inte ditt personnummer.", "Do not write your personal identity number.", "لا تكتب رقمك الشخصي.", "Ha qorin lambarkaaga shakhsiga."]) {
      expect(old).toMatch(PNR_WORDS);
    }
  });
});
