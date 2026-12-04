// Steg efter mappningen: Karims beslut 2026-10-22 i testdatat (påhittade uppgifter). Prototypens tillstånd (createProtoState)
// och generatorerna ändras inte, så slumpen och ordningen ligger kvar.
//
//   Byt yrkesområde   Linnea Olssons ärende (BOT-26-0163, huvudcoach Amira) bytte yrkesområde från G Lager och logistik till
//                     D Kök, restaurang och måltidsservice den 27 januari, med en motivering i deltagarkortet. Fakturan och
//                     rapporterna räknas på G till och med december och på D från bytesmånaden januari (case_area_changes, 0036;
//                     Karims beslut 2026-12-02, billing.areaChangeFrom "change_month", 0049). Det
//                     alternativa yrkesområdet (D) blev det nya och togs bort som alternativ, och yrkesspåret blev
//                     Restaurangbiträde (i ärendet och i kartläggningen – det gamla spåret sparas på bytet). Paritetstestet mot
//                     den gamla prototypen jämför testdatat utan bytet (withoutAreaChanges nedan).
//   Automatisk        januaris utkast till månadsbedömning (månaden att bedöma vid demoklockan) är ifyllda som jobbet fyller i
//   månadsbedömning   dem (src/core/monthly-prefill.ts, applyAiDraft): AI-utkastets observation ifylld och märkt där belägg finns
//                     (Karims beslut 2026-12-02 a), progressionsnivå 0 "Automatiskt – inget belägg" i varje område, samlad
//                     status från den senaste godkända mötesrapporten, sammanfattningen (AI-utkastet när det finns, annars ur
//                     godkända uppgifter) och planen (senaste veckomålet och förra månadens plan) – märkta "Ifyllt automatiskt".
//                     AI:s nivåförslag (deltagare med samtycke) räknas med den simulerade AI:n på testdatat och gäller bara med
//                     ett citat som finns i underlaget (verifyLevelSuggestion) – de slumpade förslagen utan belägg är borta.
//                     De godkända bedömningarna ändras inte (äldre rader – nivån är coachens val). AI-utkasten säger
//                     "mötesrapport" i stället för prototypens "avstämning" (samma ord som den simulerade AI:n och Vertex)
//                     och hänvisar inte till underlaget i texten (Karims beslut 2026-12-02 d).
import { attendanceStats } from "@/core/attendance";
import { BOTKYRKA_CONFIG } from "@/core/config";
import { applyAiDraft, autoArea, PREFILL_PLAN_FIELDS, prefillAssessment, previousMonth, type AiAreaDraft } from "@/core/monthly-prefill";
import { approvedCheckIns, areaChangeNoteIds, draftNotes, hasSourceRefs, stripSafeSourceRefs, verifyLevelSuggestion, type DraftInput } from "@/features/_shared/ai-port";
import { simulatedDraft } from "@/features/_shared/ai-sim";
import { monthEnd, monthKey, type MonthKey } from "@/core/time";
import type { CaseAreaChange, CaseNote, Db } from "../schema";
import { NOW } from "./constants";

/** Månaden att bedöma vid demoklockan (1 februari 2027). */
const ASSESS_MONTH = "2027-01";

/**
 * Prototypens AI-utkast skrev "avstämning" – appen och AI:n säger "mötesrapport" (samma ord som Vertex och skärmarna). Utkasten
 * i testdatat får samma lydelse som den simulerade AI:n ger i dag (src/features/_shared/ai-sim.ts).
 */
const CURRENT_WORDING: readonly [RegExp, string][] = [
  [/godkända avstämningar/g, "godkända mötesrapporter"],
  [/godkända avstämningen/g, "godkända mötesrapporten"],
  [/framgår av avstämningarna/g, "framgår av mötesrapporterna"],
];
/**
 * Och utan rena hänvisningar till underlaget (Karims beslut 2026-12-02 d): prototypens "(Källa: 2 godkända avstämningar, 8 jan, 22
 * jan.)" står inte i texten – som den simulerade AI:n och Vertex efter städningen (stripSafeSourceRefs, som bara tar bort parenteser och
 * meningar som är rena källuppgifter). Källorna står kvar i sources.
 */
const currentWording = (text: string, month: MonthKey): string => {
  const t = CURRENT_WORDING.reduce((x, [re, to]) => x.replace(re, to), text);
  return stripSafeSourceRefs(t, { month }) || t;
};

/** Bytet av yrkesområde i testdatat. */
export const SEED_AREA_CHANGES: readonly CaseAreaChange[] = [
  {
    id: "cac-seed-linnea", contractId: "c-bot", caseId: "case-260163", fromArea: "G", toArea: "D", effectiveMonth: "2027-01", changedBy: "u-amira",
    changedAt: "2027-01-27T14:10", noteId: "note-byte-linnea", seq: 1, fromTrack: "Lagerarbetare – plock och pack", toTrack: "Restaurangbiträde",
    fromSecondaryArea: "D",
  },
];

const motivation = (x: CaseAreaChange): CaseNote => ({
  id: x.noteId, contractId: x.contractId, caseId: x.caseId, authorId: x.changedBy, occurredOn: x.changedAt.slice(0, 10), kind: "other", audience: "team",
  body: "Byte av yrkesområde: G Lager och logistik → D Kök, restaurang och måltidsservice. Kartläggningen visade erfarenhet från storkök och ett tydligt mål att arbeta i kök.",
  createdAt: x.changedAt, updatedAt: null, removedAt: null, removedBy: null,
});

export function applyDecisions20261022(db: Db): void {
  // ---- Byt yrkesområde
  for (const x of SEED_AREA_CHANGES) {
    const c = db.cases.find((k) => k.id === x.caseId);
    if (!c) continue;
    db.case_notes.push(motivation(x));
    db.case_area_changes.push({ ...x });
    // Samma ändring som triggern case_area_changes_apply gör (bytet skrivs här av systemet): yrkesområdet, yrkesspåret och
    // alternativet – och kartläggningens valda spår som hanteraren för över.
    c.primaryAreaCode = x.toArea;
    c.vocationalTrack = x.toTrack;
    if (c.secondaryAreaCode === x.toArea) c.secondaryAreaCode = null;
    for (const ia of db.intake_assessments.filter((k) => k.caseId === c.id)) ia.chosenTrack = x.toTrack;
  }

  // ---- AI-utkastens lydelse i alla månadsbedömningar: "mötesrapport", som appen och AI:n (currentWording ovan).
  for (const ma of db.monthly_assessments) {
    if (ma.aiSummaryDraft) ma.aiSummaryDraft = currentWording(ma.aiSummaryDraft, ma.month);
    for (const a of Object.values(ma.areas)) if (a.aiObservationDraft) a.aiObservationDraft = { ...a.aiObservationDraft, text: currentWording(a.aiObservationDraft.text, ma.month) };
  }

  // ---- Automatisk månadsbedömning: januaris utkast
  const cfg = BOTKYRKA_CONFIG.progression;
  for (const ma of db.monthly_assessments.filter((m) => m.month === ASSESS_MONTH && m.status === "draft")) {
    const c = db.cases.find((k) => k.id === ma.caseId);
    if (!c) continue;
    const checkIns = db.check_ins.filter((x) => x.caseId === c.id);
    const att = attendanceStats(db, c.id, `${ASSESS_MONTH}-01`, monthEnd(ASSESS_MONTH), { now: NOW });
    const prev = db.monthly_plans.find((p) => p.caseId === c.id && p.month === previousMonth(ASSESS_MONTH)) ?? null;
    const pre = prefillAssessment({
      month: ASSESS_MONTH, areaKeys: cfg.areas, checkIns, attendance: att, previousPlan: prev,
      // Ett utkast som hänvisar till underlaget fylls inte i (samordnarens beslut 2026-12-03) – som jobbet.
      ai: { summary: ma.aiSummaryDraft && !hasSourceRefs(ma.aiSummaryDraft, { month: ASSESS_MONTH }) ? ma.aiSummaryDraft : null, plan: null },
    });
    // AI:s nivåförslag med belägg (bara med samtycke – samma underlag som jobbet draft_monthly).
    const person = db.persons.find((p) => p.id === c.personId);
    const consent = c.aiConsentStatus === "given" && !!person && !person.protectedIdentity;
    const input: DraftInput | null = consent
      ? {
          caseId: c.id, month: ASSESS_MONTH, checkIns: approvedCheckIns(checkIns.filter((x) => monthKey(x.heldAt) === ASSESS_MONTH)),
          attendance: db.activities
            .filter((a) => a.caseId === c.id && monthKey(a.startsAt) === ASSESS_MONTH && a.startsAt < NOW)
            .map((a) => db.attendance.find((x) => x.activityId === a.id))
            .filter((x): x is NonNullable<typeof x> => !!x)
            .map((x) => ({ status: x.status })),
          notes: draftNotes(db.case_notes.filter((n) => n.caseId === c.id), ASSESS_MONTH, { exclude: areaChangeNoteIds(db.case_area_changes.filter((x) => x.caseId === c.id)) }),
        }
      : null;
    const areas = { ...ma.areas };
    const drafts: Record<string, AiAreaDraft> = {};
    for (const key of cfg.areas) {
      const cur = areas[key];
      // Källorna heter "Mötesrapport <dag>" som nivåförslagets belägg (prototypens testdata skrev "Avstämning <dag>").
      const proto = consent ? (cur?.aiObservationDraft ?? null) : null;
      const obs = proto ? { ...proto, sources: proto.sources.map((x) => x.replace(/^Avstämning /, "Mötesrapport ")) } : null;
      const raw = input && obs && !obs.noEvidence ? simulatedDraft(input, `monthly_area:${key}`).levelSuggestion : null;
      const v = raw && input ? verifyLevelSuggestion(raw, input) : null;
      areas[key] = { ...autoArea(), nextStep: cur?.nextStep ?? "" };
      // Ett utkast som hänvisar till underlaget märks och fylls inte i (samordnarens beslut 2026-12-03) – som jobbet.
      const flagged = !!obs && !obs.noEvidence && hasSourceRefs(obs.text, input ?? { month: ASSESS_MONTH });
      if (obs) drafts[key] = { observation: flagged ? { ...obs, needsReview: true } : obs, suggestion: v ? { level: v.level, evidence: v.evidence } : null };
    }
    ma.areas = areas;
    ma.overallStatus = pre.overallStatus;
    ma.summary = pre.summary;
    ma.prefill = pre.prefill;
    // AI-utkastet in som jobbet skriver in det (Karims beslut 2026-12-02 a): observationen ifylld och märkt där belägg finns.
    const filled = applyAiDraft(ma, null, { areas: drafts, summary: null, plan: null });
    ma.areas = filled.ma.areas;
    ma.prefill = filled.ma.prefill;
    // Planen för februari: de förifyllda fälten (märkta), övriga som i testdatat.
    const plan = db.monthly_plans.find((p) => p.caseId === c.id && p.month === ASSESS_MONTH);
    if (plan && plan.status === "draft") {
      for (const k of PREFILL_PLAN_FIELDS) if (pre.prefill.plan?.[k]) plan[k] = pre.plan[k];
    }
  }
}

/**
 * Testdatat utan bytet av yrkesområde (paritetstestet mot den gamla prototypen, src/core/parity.test.ts): ärendets yrkesområden
 * och yrkesspår som före bytet och inga byten. Anteckningen med motiveringen ligger kvar – paritetsavsnitten läser inga
 * anteckningar.
 */
export function withoutAreaChanges(db: Db): Db {
  const changed = new Map(SEED_AREA_CHANGES.map((x) => [x.caseId, x]));
  return {
    ...db,
    case_area_changes: db.case_area_changes.filter((x) => !SEED_AREA_CHANGES.some((s) => s.id === x.id)),
    cases: db.cases.map((c) => {
      const x = changed.get(c.id);
      return x ? { ...c, primaryAreaCode: x.fromArea, secondaryAreaCode: x.fromSecondaryArea, vocationalTrack: x.fromTrack } : c;
    }),
    intake_assessments: db.intake_assessments.map((ia) => {
      const x = changed.get(ia.caseId);
      return x ? { ...ia, chosenTrack: x.fromTrack } : ia;
    }),
  };
}
