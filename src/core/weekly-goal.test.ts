// Veckomålet i mötesrapporten (Karims beslut 2026-12-09): valfritt och högst en gång per ISO-vecka, var fråga för sig.
import { describe, expect, it } from "vitest";
import { mkCheckIn } from "./test-data";
import { currentGoal, intakeGoalOf, weekGoalState, type IntakeGoal } from "./weekly-goal";

const ci = (id: string, heldAt: string, goalStatus: "yes" | "partly" | "no" | null, nextGoal: string, status: "approved" | "draft" = "approved") =>
  mkCheckIn({ id, caseId: "c1", heldAt, goalStatus, nextGoal, status });

describe("veckomålet i mötesrapporten", () => {
  it("ingen godkänd mötesrapport och ingen godkänd kartläggning: ingen uppföljning (inget mål att följa upp) och Nytt veckomål ställs", () => {
    expect(weekGoalState([], "2027-02-01")).toEqual({ week: "2027-W05", followUp: { ask: false, goal: null, answered: null }, newGoal: { ask: true, answered: null } });
  });

  it("förra veckans mål följs upp, och ett nytt mål kan sättas", () => {
    const rows = [ci("a", "2027-01-25T10:00", "yes", "Skicka tre ansökningar")];
    expect(weekGoalState(rows, "2027-02-01")).toEqual({
      week: "2027-W05", followUp: { ask: true, goal: "Skicka tre ansökningar", answered: null }, newGoal: { ask: true, answered: null },
    });
  });

  it("båda svarade i veckan: frågorna ställs inte, veckans svar visas", () => {
    const rows = [ci("a", "2027-01-25T10:00", "yes", "Skicka tre ansökningar"), ci("b", "2027-02-01T10:00", "partly", "Ringa två arbetsgivare")];
    expect(weekGoalState(rows, "2027-02-04")).toEqual({
      week: "2027-W05", followUp: { ask: false, goal: null, answered: "partly" }, newGoal: { ask: false, answered: "Ringa två arbetsgivare" },
    });
  });

  it("var fråga för sig: en uppföljning på måndagen stoppar inte ett nytt mål på torsdagen", () => {
    const rows = [ci("a", "2027-01-25T10:00", "yes", "Skicka tre ansökningar"), ci("b", "2027-02-01T10:00", "no", "")];
    const s = weekGoalState(rows, "2027-02-04");
    expect(s.followUp).toEqual({ ask: false, goal: null, answered: "no" });
    expect(s.newGoal).toEqual({ ask: true, answered: null });
  });

  it("var fråga för sig: ett nytt mål på måndagen stoppar inte uppföljningen på torsdagen – den gäller det senaste målet före mötets dag", () => {
    const rows = [ci("a", "2027-01-25T10:00", "yes", "Skicka tre ansökningar"), ci("b", "2027-02-01T10:00", null, "Ringa två arbetsgivare")];
    const s = weekGoalState(rows, "2027-02-04");
    expect(s.newGoal).toEqual({ ask: false, answered: "Ringa två arbetsgivare" });
    // Uppföljningen hör till det senaste målet före mötets dag – måndagens mål.
    expect(s.followUp).toEqual({ ask: true, goal: "Ringa två arbetsgivare", answered: null });
  });

  it("ett mål som redan följts upp frågas inte igen nästa vecka", () => {
    const rows = [ci("a", "2027-01-18T10:00", null, "Skicka tre ansökningar"), ci("b", "2027-01-25T10:00", "yes", "")];
    expect(weekGoalState(rows, "2027-02-01").followUp).toEqual({ ask: false, goal: null, answered: null });
    // Med ett nytt mål efter uppföljningen frågas det nya målet.
    const more = [...rows, ci("c", "2027-01-28T10:00", null, "Gå på en rekryteringsträff")];
    expect(weekGoalState(more, "2027-02-01").followUp).toEqual({ ask: true, goal: "Gå på en rekryteringsträff", answered: null });
  });

  it("bara godkända mötesrapporter räknas – inte utkast och inte den öppna rapporten", () => {
    const rows = [ci("a", "2027-01-25T10:00", "yes", "Skicka tre ansökningar"), ci("d", "2027-02-01T10:00", "yes", "Utkastets mål", "draft")];
    expect(weekGoalState(rows, "2027-02-02")).toMatchObject({ followUp: { ask: true, goal: "Skicka tre ansökningar" }, newGoal: { ask: true } });
    const approvedOpen = [rows[0], ci("e", "2027-02-01T10:00", "no", "Öppna rapportens mål")];
    expect(weekGoalState(approvedOpen, "2027-02-01", "e")).toMatchObject({ followUp: { ask: true, goal: "Skicka tre ansökningar" }, newGoal: { ask: true } });
  });

  it("veckan räknas ur mötets dag: söndag 23.59 och måndag 00.00 är olika veckor", () => {
    const rows = [ci("a", "2027-01-24T23:59", "yes", "Skicka tre ansökningar")];
    expect(weekGoalState(rows, "2027-01-24")).toMatchObject({ week: "2027-W03", followUp: { ask: false, answered: "yes" }, newGoal: { ask: false, answered: "Skicka tre ansökningar" } });
    expect(weekGoalState(rows, "2027-01-25")).toMatchObject({ week: "2027-W04", followUp: { ask: true, goal: "Skicka tre ansökningar" }, newGoal: { ask: true } });
    const monday = [ci("b", "2027-01-25T00:00", "no", "Ringa två arbetsgivare")];
    expect(weekGoalState(monday, "2027-01-24")).toMatchObject({ week: "2027-W03", followUp: { ask: false, answered: null }, newGoal: { ask: true } });
  });

  it("vecka 53 över årsskiftet: 30 december 2026 och 2 januari 2027 är samma vecka, 4 januari en ny", () => {
    const rows = [ci("a", "2026-12-21T10:00", null, "Skicka tre ansökningar"), ci("b", "2026-12-30T10:00", "yes", "Ringa två arbetsgivare")];
    expect(weekGoalState(rows, "2027-01-02")).toMatchObject({ week: "2026-W53", followUp: { ask: false, answered: "yes" }, newGoal: { ask: false, answered: "Ringa två arbetsgivare" } });
    expect(weekGoalState(rows, "2027-01-04")).toMatchObject({ week: "2027-W01", followUp: { ask: true, goal: "Ringa två arbetsgivare" }, newGoal: { ask: true } });
  });

  it("en mötesrapport i efterhand får den veckans mål, inte ett senare", () => {
    const rows = [
      ci("a", "2027-01-11T10:00", "yes", "Skicka tre ansökningar"),
      ci("c", "2027-01-25T10:00", null, "Gå på en rekryteringsträff"),
    ];
    // Mötet den 19 januari dokumenteras efter mötet den 25 januari: frågan gäller målet från den 11 januari.
    expect(weekGoalState(rows, "2027-01-19")).toMatchObject({ week: "2027-W03", followUp: { ask: true, goal: "Skicka tre ansökningar" }, newGoal: { ask: true } });
    // Har målet redan följts upp senare (den 25 januari, innan nästa mål sattes) frågas det inte igen.
    const followed = [rows[0], ci("c", "2027-01-25T10:00", "partly", "Gå på en rekryteringsträff")];
    expect(weekGoalState(followed, "2027-01-19").followUp).toEqual({ ask: false, goal: null, answered: null });
  });

  it("två mötesrapporter samma dag: uppföljningen på eftermiddagen hör till målet före dagen – morgonens mål frågas nästa gång", () => {
    const rows = [
      ci("a", "2027-01-18T10:00", null, "Skicka tre ansökningar"),
      ci("b", "2027-01-25T08:00", null, "Ringa två arbetsgivare"),
    ];
    // Andra mötet samma dag frågar om målet före dagen (den 18 januari), inte om morgonens mål.
    expect(weekGoalState(rows, "2027-01-25").followUp).toEqual({ ask: true, goal: "Skicka tre ansökningar", answered: null });
    const answered = [...rows, ci("c", "2027-01-25T14:00", "yes", "")];
    // Uppföljningen den 25 januari gällde målet från den 18 januari – morgonens mål är inte uppföljt och frågas nästa vecka.
    expect(weekGoalState(answered, "2027-02-01").followUp).toEqual({ ask: true, goal: "Ringa två arbetsgivare", answered: null });
  });

  it("tomt eller blankt mål räknas inte som ett mål", () => {
    const rows = [ci("a", "2027-01-25T10:00", "yes", "   ")];
    expect(weekGoalState(rows, "2027-02-01").followUp).toEqual({ ask: false, goal: null, answered: null });
    expect(weekGoalState(rows, "2027-01-28").newGoal).toEqual({ ask: true, answered: null });
  });
});

describe("en mötesrapport i efterhand med ett nytt mål mellan ett mål och dess uppföljning (granskningen 2026-12-09)", () => {
  it("tar över uppföljningen: det tidigare målet räknas som uppföljt och målet i efterhand frågas inte", () => {
    // R1 sätter G1 den 4 januari. R3 den 18 januari svarar Ja – skärmen frågade då om G1. Mötet den 11 januari skrivs i efterhand
    // med målet G2. En uppföljning hör till det senaste målet före dess dag, så R3:s svar gäller nu G2 – ingen fråga den 25 januari.
    const rows = [
      ci("r1", "2027-01-04T10:00", null, "Skicka tre ansökningar"),
      ci("r3", "2027-01-18T10:00", "yes", ""),
      ci("r2", "2027-01-11T10:00", null, "Ringa två arbetsgivare"),
    ];
    expect(weekGoalState(rows, "2027-01-25").followUp).toEqual({ ask: false, goal: null, answered: null });
    expect(currentGoal(rows)).toBe("");
  });
});

describe("kartläggningens Första veckomål följs upp bara när ingen mötesrapport har satt ett mål (en reserv)", () => {
  const INTAKE: IntakeGoal = { goal: "Slutföra kartläggningen och välja yrkesspår", approvedAt: "2027-01-26T15:30" };

  it("första mötet efter kartläggningens dag frågar om Första veckomål – också utan godkänd mötesrapport", () => {
    expect(weekGoalState([], "2027-02-01", null, INTAKE)).toEqual({
      week: "2027-W05", followUp: { ask: true, goal: "Slutföra kartläggningen och välja yrkesspår", answered: null }, newGoal: { ask: true, answered: null },
    });
  });

  it("inte på kartläggningens egen dag (samma dagregel som för mötesrapporterna)", () => {
    expect(weekGoalState([], "2027-01-26", null, INTAKE).followUp).toEqual({ ask: false, goal: null, answered: null });
    expect(weekGoalState([], "2027-01-27", null, INTAKE).followUp).toEqual({ ask: true, goal: "Slutföra kartläggningen och välja yrkesspår", answered: null });
  });

  it("räknas inte som veckans nya mål: Nytt veckomål ställs i kartläggningens vecka", () => {
    expect(weekGoalState([], "2027-01-28", null, INTAKE)).toMatchObject({ week: "2027-W04", newGoal: { ask: true, answered: null } });
    expect(weekGoalState([], "2027-01-26", null, INTAKE).newGoal).toEqual({ ask: true, answered: null });
  });

  it("frågas inte igen när en mötesrapport har svarat – men står kvar efter ett möte utan svar", () => {
    const answered = [ci("a", "2027-02-01T10:00", "partly", "")];
    expect(weekGoalState(answered, "2027-02-08", null, INTAKE).followUp).toEqual({ ask: false, goal: null, answered: null });
    expect(currentGoal(answered, INTAKE)).toBe("");
    const unanswered = [ci("a", "2027-02-01T10:00", null, "")];
    expect(weekGoalState(unanswered, "2027-02-08", null, INTAKE).followUp).toEqual({ ask: true, goal: "Slutföra kartläggningen och välja yrkesspår", answered: null });
    expect(currentGoal(unanswered, INTAKE)).toBe("Slutföra kartläggningen och välja yrkesspår");
  });

  it("ett senare mål i en mötesrapport tar över", () => {
    const rows = [ci("a", "2027-02-01T10:00", null, "Ringa två arbetsgivare")];
    expect(weekGoalState(rows, "2027-02-08", null, INTAKE).followUp).toEqual({ ask: true, goal: "Ringa två arbetsgivare", answered: null });
    expect(currentGoal(rows, INTAKE)).toBe("Ringa två arbetsgivare");
  });

  it("ett mål i en mötesrapport före kartläggningens godkännande står kvar – Första veckomål tar aldrig över", () => {
    // Första mötet den 25 januari satte ett mål, kartläggningen godkändes dagen efter – mötesrapportens mål följs upp.
    const rows = [ci("a", "2027-01-25T10:00", "yes", "Skapa konto på Platsbanken")];
    expect(weekGoalState(rows, "2027-02-01", null, INTAKE).followUp).toEqual({ ask: true, goal: "Skapa konto på Platsbanken", answered: null });
    expect(currentGoal(rows, INTAKE)).toBe("Skapa konto på Platsbanken");
  });

  it("en kartläggning som godkänns sent ändrar inte frågan: mötet den 8 februari frågar om målet från den 25 januari", () => {
    // Mötesrapporter den 18 och 25 januari satte mål; utkastet till kartläggning godkänns den 1 februari.
    const late: IntakeGoal = { goal: "Slutföra kartläggningen och välja yrkesspår", approvedAt: "2027-02-01T09:00" };
    const rows = [ci("a", "2027-01-18T10:00", null, "Skicka tre ansökningar"), ci("b", "2027-01-25T10:00", "yes", "Ta fram underlag till CV")];
    expect(weekGoalState(rows, "2027-02-08", null, late).followUp).toEqual({ ask: true, goal: "Ta fram underlag till CV", answered: null });
    expect(currentGoal(rows, late)).toBe("Ta fram underlag till CV");
    // Följs målet upp utan nytt mål kommer Första veckomål inte tillbaka – varken som fråga eller som Nästa mål.
    const followed = [...rows, ci("c", "2027-02-08T10:00", "partly", "")];
    expect(weekGoalState(followed, "2027-02-15", null, late).followUp).toEqual({ ask: false, goal: null, answered: null });
    expect(currentGoal(followed, late)).toBe("");
  });

  it("samma dag som en mötesrapport med mål: klockslagen avgör inte – mötesrapportens mål följs upp", () => {
    const rows = [ci("a", "2027-01-26T10:00", null, "Skapa konto på Platsbanken")];
    for (const approvedAt of ["2027-01-26T08:00", "2027-01-26T15:30"]) {
      const intake: IntakeGoal = { goal: "Slutföra kartläggningen och välja yrkesspår", approvedAt };
      expect(weekGoalState(rows, "2027-02-01", null, intake).followUp).toEqual({ ask: true, goal: "Skapa konto på Platsbanken", answered: null });
      expect(currentGoal(rows, intake)).toBe("Skapa konto på Platsbanken");
    }
  });

  it("en mötesrapport före kartläggningen utan mål: Första veckomål följs upp på första mötet efter kartläggningens dag", () => {
    const rows = [ci("a", "2027-01-25T10:00", "no", "")];
    expect(weekGoalState(rows, "2027-02-01", null, INTAKE).followUp).toEqual({ ask: true, goal: "Slutföra kartläggningen och välja yrkesspår", answered: null });
    expect(currentGoal(rows, INTAKE)).toBe("Slutföra kartläggningen och välja yrkesspår");
  });

  it("bara en godkänd kartläggning med godkännandetid och ett mål räknas", () => {
    const ia = { status: "approved" as const, approvedAt: "2027-01-26T15:30", firstWeekGoal: "  Slutföra kartläggningen och välja yrkesspår " };
    expect(intakeGoalOf(ia)).toEqual(INTAKE);
    expect(intakeGoalOf({ ...ia, status: "draft" })).toBeNull();
    expect(intakeGoalOf({ ...ia, approvedAt: null })).toBeNull();
    expect(intakeGoalOf({ ...ia, firstWeekGoal: "   " })).toBeNull();
    expect(intakeGoalOf(null)).toBeNull();
    expect(weekGoalState([], "2027-02-01", null, { ...INTAKE, goal: "  " }).followUp).toEqual({ ask: false, goal: null, answered: null });
  });
});

describe("deltagarkortets Nästa mål (currentGoal)", () => {
  it("ett mål som följts upp på en senare dag visas inte – inte heller när uppföljningen saknar nytt mål", () => {
    const rows = [ci("a", "2027-01-25T10:00", null, "Skicka tre ansökningar"), ci("b", "2027-02-01T10:00", "yes", "")];
    expect(currentGoal(rows)).toBe("");
  });

  it("en andra rapport utan mål och utan uppföljning: veckans mål står kvar", () => {
    const rows = [ci("a", "2027-02-01T10:00", null, "Skicka tre ansökningar"), ci("b", "2027-02-04T10:00", null, "")];
    expect(currentGoal(rows)).toBe("Skicka tre ansökningar");
  });

  it("en uppföljning samma dag som målet gäller målet före dagen – målet står kvar", () => {
    const rows = [ci("a", "2027-01-18T10:00", null, "Skicka tre ansökningar"), ci("b", "2027-01-25T08:00", null, "Ringa två arbetsgivare"), ci("c", "2027-01-25T14:00", "yes", "")];
    expect(currentGoal(rows)).toBe("Ringa två arbetsgivare");
  });

  it("bara godkända mötesrapporter räknas", () => {
    expect(currentGoal([ci("a", "2027-02-01T10:00", null, "Utkastets mål", "draft")])).toBe("");
    expect(currentGoal([])).toBe("");
  });

  it("samma mål som nästa mötes uppföljningsfråga i en ny vecka", () => {
    const I: IntakeGoal = { goal: "Slutföra kartläggningen och välja yrkesspår", approvedAt: "2027-01-12T15:30" };
    const scenarios: (readonly ReturnType<typeof ci>[])[] = [
      [],
      [ci("a", "2027-01-25T10:00", "yes", "Skicka tre ansökningar")],
      [ci("a", "2027-01-18T10:00", null, "Skicka tre ansökningar"), ci("b", "2027-01-25T10:00", "yes", "")],
      [ci("a", "2027-01-18T10:00", null, "Skicka tre ansökningar"), ci("b", "2027-01-25T08:00", null, "Ringa två arbetsgivare"), ci("c", "2027-01-25T14:00", "yes", "")],
      [ci("a", "2027-01-04T10:00", null, "G1"), ci("c", "2027-01-18T10:00", "yes", ""), ci("b", "2027-01-11T10:00", null, "G2")],
      [ci("a", "2027-01-11T10:00", null, ""), ci("b", "2027-01-14T10:00", "no", "")],
      [ci("a", "2027-01-11T10:00", null, "G1", "draft")],
      [ci("a", "2027-01-08T10:00", null, "Före kartläggningen")],
    ];
    for (const rows of scenarios) {
      for (const intake of [null, I]) {
        const ask = weekGoalState(rows, "2027-02-08", null, intake).followUp;
        expect(currentGoal(rows, intake)).toBe(ask.ask ? ask.goal : "");
      }
    }
  });
});
