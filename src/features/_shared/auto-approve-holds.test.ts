// Kontrollen före det automatiska godkännandet (Karims beslut 2026-12-03) – den rena regeln. Jobbet och sidorna: auto-approve.test.ts.
import { describe, expect, it } from "vitest";
import { HOLD_REASONS, heldTaskReasons, heldTaskText, HOLD_REASON_TEXT } from "@/core/auto-approve";
import { BOTKYRKA_CONFIG } from "@/core/config";
import { AUTO_OBSERVATION, autoArea, rulesSummary } from "@/core/monthly-prefill";
import type { MonthlyAssessment } from "@/data/schema";
import { cleanDraftText } from "./ai-port";
import { autoApproveHolds, draftNeedsReview, type HoldInput } from "./auto-approve-holds";

const P = BOTKYRKA_CONFIG.progression;
const [A, B] = P.areas;
const base = (patch: Partial<MonthlyAssessment> = {}): HoldInput => ({
  ma: {
    month: "2026-11", overallStatus: "green", summary: "Deltagaren har följt planen och deltagit i yrkesmomenten.", prefill: {},
    areas: Object.fromEntries(P.areas.map((k) => [k, { ...autoArea(), nextStep: "" }])), ...patch,
  },
  plan: { goal1: "Skicka tre ansökningar.", goal2: "Öva inför intervju.", plannedActivities: "Yrkesmoment två dagar i veckan." },
  progression: P, aiAllowed: true, draft: null,
});

describe("autoApproveHolds", () => {
  it("en bedömning som klarar allt: inga orsaker", () => {
    expect(autoApproveHolds(base())).toEqual([]);
  });

  it("varje orsak för sig, i den fasta ordningen", () => {
    expect(autoApproveHolds(base({ overallStatus: null }))).toEqual(["overall_status"]);
    const lvl2 = base();
    lvl2.ma.areas[A] = { ...autoArea(), level: 2, levelSource: "coach", observation: AUTO_OBSERVATION };
    expect(autoApproveHolds(lvl2)).toEqual(["incomplete"]);
    const noConsent = { ...base({ prefill: { summary: "ai" } }), aiAllowed: false };
    expect(autoApproveHolds(noConsent)).toEqual(["ai_without_consent"]);
    // Utan något som AI fyllt i stoppar ett återkallat samtycke inget (coachens egen text).
    expect(autoApproveHolds({ ...base(), aiAllowed: false })).toEqual([]);
    expect(autoApproveHolds(base({ summary: "Enligt anteckningen har deltagaren skrivit ett CV." }))).toEqual(["source_refs"]);
    expect(autoApproveHolds(base({ summary: "Har problem med hälsan." }))).toEqual(["sensitive"]);
    expect(autoApproveHolds({ ...base(), plan: { goal1: "Ring 19850101-1234.", goal2: "", plannedActivities: "" } })).toEqual(["pnr"]);
    const all = base({ overallStatus: null, summary: "Enligt anteckningen väntar 19850101-1234 på svar från läkaren.", prefill: { summary: "ai" } });
    all.ma.areas[A] = { ...autoArea(), level: 1, levelSource: "coach", observation: "" };
    expect(autoApproveHolds({ ...all, aiAllowed: false })).toEqual(["overall_status", "incomplete", "ai_without_consent", "source_refs", "pnr", "sensitive"]);
  });

  it("märkt kontrollera: texten är exakt ett utkast med needsReview (observation, sammanfattning, planerade aktiviteter) – annars inte", () => {
    const text = "Har skrivit ett nytt CV och skickat två ansökningar.";
    const obs = base();
    obs.ma.areas[B] = { ...autoArea(), observation: text, aiObservationDraft: { text, sources: ["Anteckning 9 nov"], needsReview: true } };
    expect(autoApproveHolds(obs)).toEqual(["needs_review"]);
    // Coachen har skrivit om texten: inte längre utkastets.
    obs.ma.areas[B] = { ...obs.ma.areas[B], observation: "Har skrivit ett nytt CV." };
    expect(autoApproveHolds(obs)).toEqual([]);
    // Utkastet står bara som förslag i rutan – texten som kommunen ser är den automatiska.
    obs.ma.areas[B] = { ...autoArea(), aiObservationDraft: { text, sources: [], needsReview: true } };
    expect(autoApproveHolds(obs)).toEqual([]);
    const summary = { ...base({ summary: text }), draft: { summary: { text, needsReview: true }, plan: null } };
    expect(autoApproveHolds(summary)).toEqual(["needs_review"]);
    const plan = { ...base(), plan: { goal1: "", goal2: "", plannedActivities: text }, draft: { summary: null, plan: { text, needsReview: true } } };
    expect(autoApproveHolds(plan)).toEqual(["needs_review"]);
    expect(autoApproveHolds({ ...plan, draft: { summary: null, plan: { text, needsReview: false } } })).toEqual([]);
  });

  it("granskningen 2026-12-03: kartläggningen, närvaron och avstämningen som källa – AI-utkastet fylls inte i, och ifylld text stoppas", () => {
    const refs = [
      "Kartläggningen visar att deltagaren vill arbeta inom lager.",
      "Enligt närvaron har deltagaren deltagit i nästan alla tillfällen.",
      "I kartläggningen framkom att deltagaren vill arbeta inom lager.",
      "Deltagaren berättade vid avstämningen att hen har sökt två jobb.",
    ];
    for (const text of refs) {
      // AI-utkastet: märkt needsReview när det skrivs – det fylls aldrig i automatiskt.
      expect([text, cleanDraftText({ text, sources: ["Kartläggning"], sourceIds: ["intake"], noEvidence: false }, { month: "2026-11" }).needsReview]).toEqual([text, true]);
      // Ifylld (eller skriven av coachen) i en observation, sammanfattningen eller planen: stoppad.
      const obs = base({ prefill: { areas: { [B]: { observation: "ai" } } } });
      obs.ma.areas[B] = { ...autoArea(), observation: text };
      expect([text, autoApproveHolds(obs)]).toEqual([text, ["source_refs"]]);
      expect([text, autoApproveHolds(base({ summary: text, prefill: { summary: "ai" } }))]).toEqual([text, ["source_refs"]]);
      expect([text, autoApproveHolds({ ...base(), plan: { goal1: "", goal2: "", plannedActivities: text } })]).toEqual([text, ["source_refs"]]);
    }
    // Närvaron och kartläggningen som det de är – ingen källa som visar något – stoppar inget.
    expect(autoApproveHolds(base({ summary: "Närvaron har varit god under månaden. Kartläggningen genomfördes i oktober." }))).toEqual([]);
  });

  it("regelns sammanfattning (märkt rules, \"Godkända mötesrapporter: 1.\") prövas inte mot källhänvisningar – men mot personnummer och känsliga ord", () => {
    const rules = rulesSummary("2026-11", [{ id: "a", heldAt: "2026-11-10T10:00", status: "approved", overallStatus: "green", nextGoal: "Skicka två ansökningar" }] as Parameters<typeof rulesSummary>[1], { planned: 5, unregistered: 0, present: 5, late: 0, absentValid: 0, absentInvalid: 0 } as Parameters<typeof rulesSummary>[2]);
    expect(autoApproveHolds(base({ summary: rules, prefill: { summary: "rules" } }))).toEqual([]);
    // Samma text som coachen har ändrat (inte längre märkt) prövas.
    expect(autoApproveHolds(base({ summary: rules }))).toEqual(["source_refs"]);
    const sick = rules.replace("Skicka två ansökningar", "Boka tid hos läkaren");
    expect(autoApproveHolds(base({ summary: sick, prefill: { summary: "rules" } }))).toEqual(["sensitive"]);
  });

  it("text som kommunen ser: nästa steg och mål prövas; valfria områden bara med nivå", () => {
    const next = base();
    next.ma.areas[A] = { ...next.ma.areas[A], nextStep: "Ta upp sjukskrivningen med handläggaren." };
    expect(autoApproveHolds(next)).toEqual(["sensitive"]);
    const [opt] = P.optionalAreas;
    const optional = base();
    optional.ma.areas[opt] = { ...autoArea(), level: null, observation: "Medicinen gör henne trött." };
    expect(autoApproveHolds(optional)).toEqual([]);
    optional.ma.areas[opt] = { ...optional.ma.areas[opt], level: 1 };
    expect(autoApproveHolds(optional)).toEqual(["sensitive"]);
  });

  it("granskningen 2026-12-03: hänvisningarna prövas med källornas dagar – ett datum som är en antecknings dag stoppar", () => {
    const text = "Deltagaren har uppdaterat sitt CV – 9 nov.";
    const sources = { checkIns: [{ heldAt: "2026-11-03T10:00", note: "Gick igenom CV:t." }], notes: [{ date: "2026-11-09", text: "Ringde om CV." }] };
    // Utan underlaget syns inte hänvisningen; med anteckningens dag gör den det.
    expect(autoApproveHolds(base({ summary: text }))).toEqual([]);
    expect(autoApproveHolds({ ...base({ summary: text }), sources })).toEqual(["source_refs"]);
    // Ett utkast från en äldre körning utan märkning: samma kontroll med dagarna – märkt kontrollera.
    expect(autoApproveHolds({ ...base({ summary: text }), sources, draft: { summary: { text }, plan: null } })).toEqual(["source_refs", "needs_review"]);
    expect(draftNeedsReview({ text }, "2026-11")).toBe(false);
    expect(draftNeedsReview({ text }, "2026-11", sources)).toBe(true);
    // Ett datum som inte är en källas dag är ingen hänvisning.
    expect(autoApproveHolds({ ...base({ summary: "Deltagaren har uppdaterat sitt CV – 12 nov." }), sources })).toEqual([]);
  });

  it("granskningen 2026-12-03: en nivå som AI fyllt i stoppas när citatet inte längre står i månadens mötesrapporter eller anteckningar", () => {
    const quote = "Har ringt tre arbetsgivare om praktik på egen hand.";
    const withLevel = (sources: HoldInput["sources"], evidence: { quote: string; source: string; date: string } | null = { quote, source: "Anteckning 20 nov", date: "2026-11-20" }) => {
      const i = { ...base({ prefill: { areas: { [B]: { observation: "ai", level: "ai" } } } }), sources };
      i.ma.areas[B] = { ...autoArea(), level: 3, levelSource: "ai", observation: "Har tagit egna kontakter med arbetsgivare.", aiLevelSuggestion: 3, aiLevelEvidence: evidence };
      return i;
    };
    const note = { date: "2026-11-20", text: `Bra vecka. ${quote} Fortsätter nästa vecka.` };
    expect(autoApproveHolds(withLevel({ checkIns: [], notes: [note] }))).toEqual([]);
    // Citatet i en godkänd mötesrapport räcker lika bra.
    expect(autoApproveHolds(withLevel({ checkIns: [{ heldAt: "2026-11-24T10:00", note: quote }], notes: [] }))).toEqual([]);
    // Anteckningen ändrad efter utkastet, eller borttagen (inte längre i underlaget): stoppad.
    expect(autoApproveHolds(withLevel({ checkIns: [], notes: [{ ...note, text: "Bra vecka. Har ringt två arbetsgivare." }] }))).toEqual(["evidence"]);
    expect(autoApproveHolds(withLevel({ checkIns: [], notes: [] }))).toEqual(["evidence"]);
    // Utan underlag eller utan belägg på raden: stoppad (aldrig en AI-nivå utan kontrollerat citat).
    expect(autoApproveHolds(withLevel(undefined))).toEqual(["evidence"]);
    expect(autoApproveHolds(withLevel({ checkIns: [], notes: [note] }, null))).toEqual(["evidence"]);
    // Coachen har valt nivån själv (märkningen borta): inget citat behövs.
    const coach = withLevel({ checkIns: [], notes: [] });
    coach.ma.prefill = {};
    coach.ma.areas[B] = { ...coach.ma.areas[B], levelSource: "coach" };
    expect(autoApproveHolds(coach)).toEqual([]);
  });

  it("draftNeedsReview: märkt, eller ett äldre utkast med en hänvisning; aldrig utan belägg", () => {
    expect(draftNeedsReview({ text: "Har skrivit ett CV.", needsReview: true }, "2026-11")).toBe(true);
    expect(draftNeedsReview({ text: "Enligt anteckningen har hen skrivit ett CV." }, "2026-11")).toBe(true);
    expect(draftNeedsReview({ text: "Har skrivit ett CV." }, "2026-11")).toBe(false);
    expect(draftNeedsReview({ text: "Enligt anteckningen …", noEvidence: true, needsReview: true }, "2026-11")).toBe(false);
    expect(draftNeedsReview(null, "2026-11")).toBe(false);
  });
});

describe("uppgiftens text", () => {
  it("rubriken och orsakerna i klarspråk – bara månaden och orsakerna, i den fasta ordningen", () => {
    const t = heldTaskText("2026-11", ["sensitive", "overall_status"]);
    expect(t).toBe(`Månadsbedömningen för november 2026 väntar på dig. ${HOLD_REASON_TEXT.overall_status} ${HOLD_REASON_TEXT.sensitive}`);
    expect(heldTaskReasons(t, "2026-11")).toBe(`${HOLD_REASON_TEXT.overall_status} ${HOLD_REASON_TEXT.sensitive}`);
    for (const r of HOLD_REASONS) expect(HOLD_REASON_TEXT[r]).toMatch(/^[A-ZÅÄÖ][^]*\.$/);
  });
});
