// Karims beslut 2026-12-02 (a och d) mot testdatat i minnet (MemoryRuntime, samma hanterare och jobb som appen):
//   * AI-utkastet skrivs in automatiskt i månadsbedömningen – observationen där den fortfarande är den automatiska, tom eller förra
//     utkastets oförändrade text – märkt, med källorna internt och loggat (assessment.ai_applied, bara id:n, nycklar och antal)
//   * idempotent; aldrig över coachens text; aldrig i en godkänd bedömning; inget utan samtycke; säker mot en samtidig sparning
//   * AI-utkasten på nytt för en månad (redraft_monthly – samordnarens SQL): nya körningar, förra utkastets oförändrade text byts
//   * samordnarens beslut 2026-12-03: ett utkast som hänvisar till underlaget fylls aldrig i, och ingen text skrivs om – varken på sidan,
//     i sparningen eller i kommunens rapport; ny AI-text efter genomgången kräver en ny genomgång; samtycket kontrolleras i varje försök
//   * kommunens månadsrapport visar aldrig källorna eller att texten kommer från AI
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import { SYSTEM_ACTOR, type Actor, type Role } from "@/api/roles";
import type { Ctx } from "@/api/server";
import { BOTKYRKA_CONFIG } from "@/core/config";
import { AUTO_OBSERVATION } from "@/core/monthly-prefill";
import { addMinutes } from "@/core/time";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import type { AppRepo, MonthlyAssessment, TableName, Tables } from "@/data/schema";
import type { AiPort } from "@/features/_shared/ai-port";
import { createSeed, DEMO_START } from "@/data/seed";
import { enqueueVoiceJob } from "@/features/_shared/voice-jobs";
import { reportApprove, reportDeliver, reportDocument, reportSnapshot } from "@/features/rapporter/api";
import { consentSet } from "@/features/arenden/api";
import { assessmentPage, assessmentSave } from "./api";
import { autoDraftIds } from "./ensure-assessments";
import { REDRAFT_JOB, RedraftPayloadError, redraftIds, redraftMonthlyAssessments } from "./redraft-assessments";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});
const as = (userId: string, role?: Role): Actor => {
  const p = listPersonas(rt.raw()).find((x) => x.actor.userId === userId && (!role || x.actor.role === role));
  if (!p) throw new Error(`Ingen testperson ${userId}`);
  return p.actor;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = <D extends CommandDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor) => rt.run("command", def.key, input, actor) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const q = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
const rows = <N extends TableName>(name: N): Tables[N][] => rt.store.rows(name);
const amira = () => as("u-amira", "coach");
const maria = () => as("k-maria", "kommun_handlaggare");
const MEHMET = "case-260130"; // samtycke givet, januari: två godkända mötesrapporter, en anteckning, godkänd kartläggning
const NADIA = "case-260143";
const YUSUF = "case-260148"; // har sagt nej till AI
const JAN = "2027-01";
const NADIA_JAN = "rep-16011";
const maOf = (caseId: string, month = JAN) => rows("monthly_assessments").find((m) => m.caseId === caseId && m.month === month)!;
const sys = (): Ctx => rt.ctxFor(SYSTEM_ACTOR);
const log = (action: string) => rows("audit_log").filter((l) => l.action === action);
/** Mehmets januari som jobbet ser den innan AI-utkastet: alla områden automatiska, utkasten tomma. */
const resetToAuto = (caseId = MEHMET) => {
  const ma = maOf(caseId);
  const areas = Object.fromEntries(Object.entries(ma.areas).map(([k, a]) => [k, { ...a, level: 0 as const, levelSource: "auto" as const, observation: AUTO_OBSERVATION, aiObservationDraft: null, aiLevelSuggestion: null, aiLevelEvidence: null, observationSources: null }]));
  rt.store.updateRow("monthly_assessments", ma.id, { areas, prefill: { ...ma.prefill, areas: undefined } });
};
const draftJob = async (ctx: Ctx = sys(), caseId = MEHMET) => enqueueVoiceJob(ctx, { kind: "draft_monthly", caseId, month: JAN });

describe("AI-utkastet skrivs in automatiskt (Karims beslut 2026-12-02 a)", () => {
  it("observationen och det kontrollerade nivåförslaget fylls i där belägg finns, med källorna och märkningen – samlad status och nästa steg rörs inte; loggat utan text", async () => {
    resetToAuto();
    const before = structuredClone(maOf(MEHMET));
    const r = await draftJob();
    expect(r.status).toBe("succeeded");
    const ma = maOf(MEHMET);
    const filled = Object.entries(ma.areas).filter(([, a]) => a.aiObservationDraft && !a.aiObservationDraft.noEvidence);
    expect(filled.length).toBeGreaterThan(0);
    const levels: string[] = [];
    for (const [k, a] of Object.entries(ma.areas)) {
      expect([k, a.nextStep]).toEqual([k, before.areas[k].nextStep]);
      if (a.aiObservationDraft && !a.aiObservationDraft.noEvidence) {
        expect(a.observation, k).toBe(a.aiObservationDraft.text);
        expect(a.observationSources, k).toEqual(a.aiObservationDraft.sources);
        expect(ma.prefill.areas?.[k]?.observation, k).toBe("ai");
      } else {
        expect(a.observation, k).toBe(AUTO_OBSERVATION);
        expect(ma.prefill.areas?.[k], k).toBeUndefined();
      }
      // Nivån: bara ett förslag med kontrollerat citat (aiLevelEvidence) fylls i – 1–3, märkt; annars 0 automatiskt.
      if (a.aiLevelSuggestion != null) {
        expect(a.aiLevelEvidence?.quote.length, k).toBeGreaterThan(0);
        expect([k, a.level, a.levelSource, ma.prefill.areas?.[k]?.level]).toEqual([k, a.aiLevelSuggestion, "ai", "ai"]);
        levels.push(k);
      } else expect([k, a.level, a.levelSource]).toEqual([k, 0, "auto"]);
    }
    expect(levels.length).toBeGreaterThan(0);
    // Texten hänvisar aldrig till underlaget; källorna står bara i observationSources (internt).
    for (const [, a] of filled) expect(a.observation).not.toMatch(/\(\d+ \w+|enligt (anteckning|avstämning|mötesrapport)|Källa/i);
    expect(ma).toMatchObject({ status: "draft", overallStatus: before.overallStatus, version: before.version + 1 });
    const applied = log("assessment.ai_applied");
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ entity: "monthly_assessment", entityId: ma.id, contractId: "c-bot", actorId: SYSTEM_ACTOR.userId });
    expect(applied[0].details).toEqual({
      caseId: MEHMET, month: JAN, aiRunId: r.aiRunId, count: filled.length + levels.length + (applied[0].details.summary as number) + (applied[0].details.plan as number),
      observations: filled.map(([k]) => k), levels, summary: expect.any(Number), plan: expect.any(Number), automatic: true,
    });
    // Bara id:n, nycklar och antal – aldrig texten.
    for (const [, a] of filled) expect(JSON.stringify(applied[0].details)).not.toContain(a.observation);
  });

  it("idempotent: samma utkast en gång till ändrar ingenting – ingen ny version och ingen ny loggrad", async () => {
    resetToAuto();
    await draftJob();
    const after = structuredClone(maOf(MEHMET));
    await draftJob();
    const again = maOf(MEHMET);
    expect(again.areas).toEqual(after.areas);
    expect(again.version).toBe(after.version);
    expect(log("assessment.ai_applied")).toHaveLength(1);
  });

  it("aldrig över coachens text eller val; coachen kan ändra allt och märkningen försvinner där hen ändrat", async () => {
    resetToAuto();
    const keys = BOTKYRKA_CONFIG.progression.areas;
    const [k1, k2] = keys;
    expect(await run(assessmentSave, {
      caseId: MEHMET, month: JAN, expectedVersion: maOf(MEHMET).version,
      areas: { [k1]: { level: 2, levelSource: "coach", observation: "Coachens egen observation." }, [k2]: { observation: "Coachens text i ett område med nivå 0." } },
    }, amira())).toMatchObject({ ok: true });
    await draftJob();
    const ma = maOf(MEHMET);
    expect(ma.areas[k1]).toMatchObject({ level: 2, levelSource: "coach", observation: "Coachens egen observation." });
    expect(ma.areas[k2].observation).toBe("Coachens text i ett område med nivå 0.");
    expect(ma.prefill.areas?.[k1]).toBeUndefined();
    expect(ma.prefill.areas?.[k2]?.observation).toBeUndefined();
    // Coachen ändrar en ifylld nivå: den är coachens val, märkningen försvinner, och nästa AI-utkast rör den inte.
    const lvlKey = Object.entries(ma.prefill.areas ?? {}).find(([, m]) => m.level === "ai")?.[0];
    expect(lvlKey).toBeDefined();
    const other = ma.areas[lvlKey!].level === 1 ? 2 : 1;
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: ma.version, areas: { [lvlKey!]: { level: other, levelSource: "coach" } } }, amira())).toMatchObject({ ok: true });
    expect(maOf(MEHMET).prefill.areas?.[lvlKey!]?.level).toBeUndefined();
    await draftJob();
    expect(maOf(MEHMET).areas[lvlKey!]).toMatchObject({ level: other, levelSource: "coach" });
    const ma2 = maOf(MEHMET);
    // Coachen ändrar en ifylld observation: märkningen och källorna försvinner för den – de andra står kvar.
    const ai = Object.entries(ma2.prefill.areas ?? {}).filter(([, m]) => m.observation === "ai").map(([k]) => k);
    expect(ai.length).toBeGreaterThan(1);
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: ma2.version, areas: { [ai[0]]: { observation: "Omskriven av coachen." } } }, amira())).toMatchObject({ ok: true });
    const saved = maOf(MEHMET);
    expect(saved.prefill.areas?.[ai[0]]?.observation).toBeUndefined();
    expect(saved.areas[ai[0]].observationSources ?? null).toBeNull();
    expect(saved.prefill.areas?.[ai[1]]?.observation).toBe("ai");
  });

  it("aldrig i en godkänd bedömning; inget samtycke ger inget utkast och ingenting ifyllt", async () => {
    resetToAuto();
    rt.store.updateRow("monthly_assessments", maOf(MEHMET).id, { status: "approved", decidedBy: "u-amira", decidedAt: DEMO_START });
    const approved = structuredClone(maOf(MEHMET));
    expect((await draftJob()).status).toBe("succeeded");
    expect(maOf(MEHMET)).toEqual(approved);
    expect(log("assessment.ai_applied")).toEqual([]);
    const yusuf = structuredClone(maOf(YUSUF));
    expect((await draftJob(sys(), YUSUF)).error?.code).toBe("blocked_no_consent");
    expect(maOf(YUSUF)).toEqual(yusuf);
  });

  it("samtycket återkallas medan AI arbetar: ingenting skrivs in", async () => {
    resetToAuto();
    const before = structuredClone(maOf(MEHMET));
    const base = sys();
    // Samtycket återkallas när jobbet läser ärendet en andra gång (efter AI-anropen, före skrivningen).
    let reads = 0;
    const ctx: Ctx = {
      ...base,
      system: {
        table: (name: string) => {
          const t = base.system.table(name as "cases");
          if (name !== "cases") return t;
          return { ...t, get: async (id: string) => {
            if (++reads === 2) rt.store.updateRow("cases", MEHMET, { aiConsentStatus: "revoked" });
            return t.get(id);
          } };
        },
      } as unknown as AppRepo,
    };
    expect((await draftJob(ctx)).error?.code).toBe("blocked_no_consent");
    expect(maOf(MEHMET).areas).toEqual(before.areas);
  });

  it("samtidig sparning: missar villkoret varje gång skrivs ingenting in och det loggas; coachens samtidiga text vinner", async () => {
    resetToAuto();
    const before = structuredClone(maOf(MEHMET));
    const base = sys();
    // Coachen sparar precis före varje villkorad skrivning (versionen ändras hela tiden).
    const racing: Ctx = {
      ...base,
      system: {
        table: (name: string) => {
          const t = base.system.table(name as "monthly_assessments");
          if (name !== "monthly_assessments") return t;
          return { ...t, updateIf: async (...args: Parameters<typeof t.updateIf>) => {
            const cur = rt.store.getRow("monthly_assessments", before.id)!;
            const k = Object.keys(cur.areas)[1];
            rt.store.updateRow("monthly_assessments", before.id, { areas: { ...cur.areas, [k]: { ...cur.areas[k], observation: "Coachen skrev samtidigt." } }, version: cur.version + 1 });
            return t.updateIf(...args);
          } };
        },
      } as unknown as AppRepo,
    };
    const r = await draftJob(racing);
    expect(r.status).toBe("succeeded");
    const ma = maOf(MEHMET);
    expect(ma.areas[Object.keys(ma.areas)[1]].observation).toBe("Coachen skrev samtidigt.");
    expect(Object.values(ma.areas).some((a) => a.observationSources?.length)).toBe(false);
    expect(log("assessment.ai_applied")).toEqual([]);
    expect(log("assessment.ai_apply_conflict").at(-1)).toMatchObject({ entityId: before.id, details: { caseId: MEHMET, month: JAN, aiRunId: r.aiRunId, attempts: 3, automatic: true } });
  });

  it("sidan: de ifyllda områdena är märkta och har Källor (internt); godkännandet kräver fortfarande coachens genomgång", async () => {
    resetToAuto();
    await draftJob();
    const v = await q(assessmentPage, { caseId: MEHMET, month: JAN }, amira());
    if (v.kind !== "ok") throw new Error("gate");
    const filled = v.areas.filter((a) => v.assessment?.prefill.areas?.[a.key]?.observation === "ai");
    expect(filled.length).toBeGreaterThan(0);
    for (const a of filled) {
      expect(a.observationSources?.length, a.key).toBeGreaterThan(0);
      expect(a.observation).toBe(a.aiObservationDraft?.text);
    }
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, expectedVersion: maOf(MEHMET).version }, amira())).toMatchObject({ ok: false, error: "not_reviewed" });
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(MEHMET).version }, amira())).toMatchObject({ ok: true });
    expect(maOf(MEHMET)).toMatchObject({ status: "approved", decidedBy: "u-amira" });
    const aiLevels = v.areas.filter((a) => v.assessment?.prefill.areas?.[a.key]?.level === "ai").length;
    expect(aiLevels).toBeGreaterThan(0);
    expect(log("assessment.approved").at(-1)?.details).toMatchObject({ reviewed: true, aiObservations: filled.length, aiLevels, aiAccepted: 0 });
  });
});

describe("granskningen av grenen: coachens text, AI-nivåer som står kvar och äldre utkast", () => {
  it("coachens egen text bredvid en automatisk nivå: jobbet fyller aldrig i nivån – förslaget står kvar att godta", async () => {
    resetToAuto();
    await draftJob();
    const withLevel = Object.entries(maOf(MEHMET).areas).filter(([, a]) => a.levelSource === "ai").map(([k]) => k);
    expect(withLevel.length).toBeGreaterThan(0);
    resetToAuto();
    const typed = Object.fromEntries(withLevel.map((k) => [k, { observation: "Ingen förändring – deltagaren har varit sjuk hela månaden." }]));
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: maOf(MEHMET).version, areas: typed }, amira())).toMatchObject({ ok: true });
    await draftJob();
    const ma = maOf(MEHMET);
    for (const k of withLevel) {
      expect(ma.areas[k], k).toMatchObject({ level: 0, levelSource: "auto", observation: "Ingen förändring – deltagaren har varit sjuk hela månaden." });
      expect(ma.areas[k].aiLevelSuggestion, k).not.toBeNull();
      expect(ma.prefill.areas?.[k], k).toBeUndefined();
    }
    const applied = log("assessment.ai_applied").at(-1)?.details as { levels: string[] } | undefined;
    for (const k of withLevel) expect(applied?.levels ?? []).not.toContain(k);
  });

  it("en ifylld nivå där coachen skrev om observationen behåller sin märkning och sitt citat; sidan visar citatet också när det senaste utkastet saknar belägg", async () => {
    resetToAuto();
    await draftJob();
    const k = Object.entries(maOf(MEHMET).areas).find(([, a]) => a.levelSource === "ai")![0];
    const lvl = maOf(MEHMET).areas[k].level;
    const ev = maOf(MEHMET).areas[k].aiLevelEvidence;
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: maOf(MEHMET).version, areas: { [k]: { observation: "Coachens omskrivna text." } } }, amira())).toMatchObject({ ok: true });
    expect(maOf(MEHMET).prefill.areas?.[k]).toEqual({ level: "ai" });
    // Nästa utkast saknar belägg i området (underlaget ändrat): nivån och citatet står kvar.
    const ma = maOf(MEHMET);
    rt.store.updateRow("monthly_assessments", ma.id, { areas: { ...ma.areas, [k]: { ...ma.areas[k], aiObservationDraft: { text: "Framgår inte.", sources: [], noEvidence: true } } } });
    const v = await q(assessmentPage, { caseId: MEHMET, month: JAN }, amira());
    if (v.kind !== "ok") throw new Error("gate");
    const row = v.areas.find((a) => a.key === k)!;
    expect(row).toMatchObject({ level: lvl, levelSource: "ai", aiLevelSuggestion: lvl, aiLevelEvidence: ev });
    for (const [key, a] of Object.entries(maOf(MEHMET).areas)) {
      if (a.levelSource === "ai") expect([key, a.aiLevelSuggestion, !!a.aiLevelEvidence]).toEqual([key, a.level, true]);
    }
  });

  it("jobbet skickar aldrig kartläggningens anpassningar i planens AI-anrop – de andra mallarna får dem", async () => {
    resetToAuto();
    const ia = rows("intake_assessments").find((x) => x.caseId === MEHMET && x.status === "approved")!;
    rt.store.updateRow("intake_assessments", ia.id, { adaptations: "Behöver skriftliga instruktioner." });
    const base = sys();
    const ai = base.ai!;
    const seen: { key: string; adaptations: string | null }[] = [];
    const ctx: Ctx = { ...base, ai: { ...ai, draft: (input, key, o) => {
      seen.push({ key, adaptations: input.intake?.adaptations ?? null });
      return ai.draft(input, key, o);
    } } };
    expect((await draftJob(ctx)).status).toBe("succeeded");
    expect(seen.find((x) => x.key === "monthly_plan")?.adaptations ?? "").toBe("");
    expect(seen.find((x) => x.key === "monthly_summary")?.adaptations).toBe("Behöver skriftliga instruktioner.");
  });

  it("äldre utkast med källhänvisningar: sidan visar dem exakt som de skrevs och märkta \"kontrollera\" – coachen som tar texten får källorna sparade", async () => {
    const ma = maOf(MEHMET);
    const k = BOTKYRKA_CONFIG.progression.areas[0];
    const OLD = "Har arbetat med sitt CV (9 nov). Kontakt har tagits med två arbetsgivare, enligt avstämning den 24 november.";
    const SUMMARY = "Under månaden har deltagaren fått stöd (9 nov, 11 nov).";
    rt.store.updateRow("monthly_assessments", ma.id, {
      areas: { ...ma.areas, [k]: { ...ma.areas[k], level: 0, levelSource: "auto", observation: AUTO_OBSERVATION, aiObservationDraft: { text: OLD, sources: ["Mötesrapport 24 nov"], noEvidence: false }, observationSources: null } },
      aiSummaryDraft: SUMMARY,
    });
    const v = await q(assessmentPage, { caseId: MEHMET, month: JAN }, amira());
    if (v.kind !== "ok") throw new Error("gate");
    const row = v.areas.find((a) => a.key === k)!;
    expect(row.aiObservationDraft).toMatchObject({ text: OLD, needsReview: true });
    expect([v.assessment?.aiSummaryDraft, v.assessment?.aiSummaryDraftNeedsReview]).toEqual([SUMMARY, true]);
    // Ett utkast utan hänvisning är inte märkt.
    expect(v.areas.filter((a) => a.key !== k && a.aiObservationDraft && !a.aiObservationDraft.noEvidence).every((a) => !a.aiObservationDraft!.needsReview)).toBe(true);
    // Coachen tar texten (Använd): källorna sparas med observationen, texten som den är.
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: maOf(MEHMET).version, areas: { [k]: { observation: OLD } } }, amira())).toMatchObject({ ok: true });
    expect(maOf(MEHMET).areas[k]).toMatchObject({ observation: OLD, observationSources: ["Mötesrapport 24 nov"] });
  });

  it("lagrad AI-text skrivs aldrig om (samordnarens beslut 2026-12-03): sidan visar raden som den är och sparningen sparar det coachen skickar – AI-märkningen står kvar", async () => {
    const ma = maOf(MEHMET);
    const [kAi, kOld, kCoach] = BOTKYRKA_CONFIG.progression.areas;
    const RAW_AI = "Vid mötet den 24 november berättade deltagaren om en intervju.";
    const RAW_OLD = "Coachen noterade att deltagaren har sökt två jobb.";
    const COACH = "Coachen noterade att hen vill jobba i lager.";
    const RAW_SUMMARY = "Enligt anteckningen har deltagaren sökt tre jobb. Deltagaren kom i tid alla dagar.";
    const RAW_PLAN = "I anteckningen från förra veckan står att deltagaren ska söka fem jobb.";
    rt.store.updateRow("monthly_assessments", ma.id, {
      areas: {
        ...ma.areas,
        // Ifylld av den förra koden (märkt, med källor), tagen med Använd (exakt utkastets text) och coachens egen text.
        [kAi]: { ...ma.areas[kAi], level: 0, levelSource: "auto", observation: RAW_AI, observationSources: ["Mötesrapport 24 nov"], aiObservationDraft: { text: RAW_AI, sources: ["Mötesrapport 24 nov"], noEvidence: false } },
        [kOld]: { ...ma.areas[kOld], level: 2, levelSource: "coach", observation: RAW_OLD, observationSources: null, aiObservationDraft: { text: RAW_OLD, sources: ["Anteckning 9 nov"], noEvidence: false } },
        [kCoach]: { ...ma.areas[kCoach], level: 1, levelSource: "coach", observation: COACH, observationSources: null, aiObservationDraft: null },
      },
      summary: RAW_SUMMARY, aiSummaryDraft: RAW_SUMMARY,
      prefill: { ...ma.prefill, summary: "ai", areas: { [kAi]: { observation: "ai" } }, plan: { ...ma.prefill.plan, plannedActivities: "ai" } },
    });
    const planRow = rows("monthly_plans").find((p) => p.caseId === MEHMET && p.month === JAN)!;
    rt.store.updateRow("monthly_plans", planRow.id, { plannedActivities: RAW_PLAN });
    const v = await q(assessmentPage, { caseId: MEHMET, month: JAN }, amira());
    if (v.kind !== "ok") throw new Error("gate");
    const area = (k: string) => v.areas.find((a) => a.key === k)!;
    expect([area(kAi).observation, area(kOld).observation, area(kCoach).observation]).toEqual([RAW_AI, RAW_OLD, COACH]);
    expect([v.assessment?.summary, v.plan?.plannedActivities]).toEqual([RAW_SUMMARY, RAW_PLAN]);
    // Coachen sparar formuläret som det visades (autosparning med alla fält): exakt samma text, AI-märkningen står kvar.
    const areas = Object.fromEntries([kAi, kOld, kCoach].map((k) => [k, { level: area(k).level!, observation: area(k).observation }]));
    expect(await run(assessmentSave, {
      caseId: MEHMET, month: JAN, expectedVersion: maOf(MEHMET).version, autosave: true, areas, summary: v.assessment!.summary, plan: { ...v.plan!, status: "draft" },
    }, amira())).toMatchObject({ ok: true });
    const after = maOf(MEHMET);
    expect(after.areas[kAi]).toMatchObject({ observation: RAW_AI, observationSources: ["Mötesrapport 24 nov"], levelSource: "auto" });
    expect([after.prefill.areas?.[kAi]?.observation, after.prefill.summary, after.prefill.plan?.plannedActivities]).toEqual(["ai", "ai", "ai"]);
    expect(after.areas[kOld]).toMatchObject({ observation: RAW_OLD, level: 2, levelSource: "coach" });
    expect(after.areas[kCoach]).toMatchObject({ observation: COACH, level: 1, levelSource: "coach" });
    expect(after.summary).toBe(RAW_SUMMARY);
    expect(rows("monthly_plans").find((p) => p.id === planRow.id)?.plannedActivities).toBe(RAW_PLAN);
    expect(log("assessment.ai_accepted")).toEqual([]);
  });
});

describe("ett AI-utkast som hänvisar till underlaget fylls aldrig i (samordnarens beslut 2026-12-03)", () => {
  // Granskningens exempel – den förra koden gjorde om dem till "Det är nya CV:t klart." och "Hon hade och deltagaren ett möte.".
  const CV = "Enligt anteckningen är det nya CV:t klart.";
  const MOTE = "Enligt anteckningen hade hon och deltagaren ett möte.";
  /** Jobbets AI med de två första områdenas text utbytt mot granskningens exempel – nivåförslagen och källorna som AI:n gav dem. */
  const withTexts = (texts: Record<string, string>, summary?: string): Ctx => {
    const base = sys();
    const ai = base.ai!;
    const port: AiPort = {
      provider: ai.provider, model: ai.model,
      transcribe: (...a) => ai.transcribe(...a), extract: (...a) => ai.extract(...a), translate: (...a) => ai.translate(...a),
      draft: async (input, key, opts) => {
        const r = await ai.draft(input, key, opts);
        const k = key.startsWith("monthly_area:") ? key.slice("monthly_area:".length) : null;
        const text = k ? texts[k] : key === "monthly_summary" ? summary : undefined;
        return text && !r.value.noEvidence ? { ...r, value: { ...r.value, text } } : r;
      },
    };
    return { ...base, ai: port };
  };

  it("texten står kvar exakt som den skrevs som förslag, märkt \"kontrollera\" – varken texten eller nivån fylls i; loggat med bara nycklar", async () => {
    resetToAuto();
    // Ett område med ett kontrollerat nivåförslag och ett med bara text i testdatat.
    await draftJob();
    const areas0 = Object.entries(maOf(MEHMET).areas);
    const withLevel = areas0.find(([, a]) => a.aiLevelSuggestion != null)![0];
    const textOnly = areas0.find(([k, a]) => k !== withLevel && a.aiObservationDraft && !a.aiObservationDraft.noEvidence)![0];
    const keys = BOTKYRKA_CONFIG.progression.areas.filter((k) => k === withLevel || k === textOnly);
    expect(keys).toHaveLength(2);
    resetToAuto();
    const r = await draftJob(withTexts({ [keys[0]]: CV, [keys[1]]: MOTE }));
    expect(r.status).toBe("succeeded");
    const ma = maOf(MEHMET);
    for (const [k, text] of [[keys[0], CV], [keys[1], MOTE]] as const) {
      expect(ma.areas[k], k).toMatchObject({ observation: AUTO_OBSERVATION, level: 0, levelSource: "auto", aiObservationDraft: { text, needsReview: true } });
      expect(ma.prefill.areas?.[k], k).toBeUndefined();
    }
    // Nivåförslaget står kvar som förslag (Godta) – det fylls inte i bredvid en text som inte fylls i.
    expect(ma.areas[withLevel].aiLevelSuggestion).not.toBeNull();
    // De andra områdena fylls i som förut.
    expect(Object.values(ma.prefill.areas ?? {}).some((m) => m.observation === "ai")).toBe(true);
    const v = await q(assessmentPage, { caseId: MEHMET, month: JAN }, amira());
    if (v.kind !== "ok") throw new Error("gate");
    for (const [k, text] of [[keys[0], CV], [keys[1], MOTE]] as const) {
      const row = v.areas.find((a) => a.key === k)!;
      expect(row.aiObservationDraft).toEqual({ text, sources: ma.areas[k].aiObservationDraft!.sources, noEvidence: false, needsReview: true });
      expect(row.levelSource).toBe("auto");
    }
    const review = log("assessment.ai_needs_review");
    expect(review).toHaveLength(1);
    expect(review[0]).toMatchObject({ entity: "monthly_assessment", entityId: ma.id, actorId: SYSTEM_ACTOR.userId, details: { caseId: MEHMET, month: JAN, aiRunId: r.aiRunId, areas: keys, count: 2, automatic: true } });
    expect(JSON.stringify(review[0].details)).not.toMatch(/Enligt|CV|möte/);
    // Coachen tar texten själv (Använd): den sparas exakt som den är – coachens val.
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: ma.version, areas: { [keys[0]]: { observation: CV } } }, amira())).toMatchObject({ ok: true });
    expect(maOf(MEHMET).areas[keys[0]].observation).toBe(CV);
  });

  it("en ny körning med ett märkt utkast tar bort förra utkastets ifyllda text och nivå – förslaget står kvar att ta själv; sammanfattningen blir texten ur godkända uppgifter", async () => {
    resetToAuto();
    await draftJob();
    const first = structuredClone(maOf(MEHMET));
    const k = Object.entries(first.prefill.areas ?? {}).find(([, m]) => m.level === "ai" && m.observation === "ai")![0];
    expect(first.prefill.summary).toBe("ai");
    await enqueueVoiceJob(withTexts({ [k]: CV }, "Enligt anteckningen har deltagaren sökt tre jobb."), { kind: "draft_monthly", caseId: MEHMET, month: JAN }, { ids: redraftIds(MEHMET, JAN, "t1") });
    const ma = maOf(MEHMET);
    expect(ma.areas[k]).toMatchObject({ observation: AUTO_OBSERVATION, observationSources: null, level: 0, levelSource: "auto", aiObservationDraft: { text: CV, needsReview: true } });
    expect(ma.prefill.areas?.[k]).toBeUndefined();
    expect([ma.aiSummaryDraft, ma.prefill.summary]).toEqual(["Enligt anteckningen har deltagaren sökt tre jobb.", "rules"]);
    expect(ma.summary).toMatch(/^Närvaro i januari/);
    expect(ma.version).toBeGreaterThan(first.version);
    expect(log("assessment.ai_needs_review").at(-1)?.details).toMatchObject({ areas: [k], summary: 1, plan: 0 });
  });

  it("sidan: en sammanfattning som märktes när den skrevs (en källas dag sist i meningen) är märkt också när sidans egen kontroll inte ser dagen", async () => {
    resetToAuto();
    const ci = rows("check_ins").filter((x) => x.caseId === MEHMET && x.status === "approved" && x.heldAt.startsWith(JAN)).sort((a, b) => (a.heldAt < b.heldAt ? -1 : 1))[0];
    const day = Number(ci.heldAt.slice(8, 10));
    const SUM = `Deltagaren har sökt tre jobb inom lager – ${day} jan.`;
    await enqueueVoiceJob(withTexts({}, SUM), { kind: "draft_monthly", caseId: MEHMET, month: JAN }, { ids: redraftIds(MEHMET, JAN, "t2") });
    const ma = maOf(MEHMET);
    expect(ma.aiSummaryDraft).toBe(SUM);
    expect(ma.summary).not.toBe(SUM);
    const v = await q(assessmentPage, { caseId: MEHMET, month: JAN }, amira());
    if (v.kind !== "ok") throw new Error("gate");
    expect(v.aiDraft?.summary).toMatchObject({ text: SUM, needsReview: true });
    expect([v.assessment?.aiSummaryDraft, v.assessment?.aiSummaryDraftNeedsReview]).toEqual([SUM, true]);
  });

  it("ny AI-text efter genomgången kräver en ny genomgång: jobbet ger raden en ny version också när bara förslagen ändras, och godkännandet med den äldre versionen nekas", async () => {
    resetToAuto();
    await draftJob();
    const k = BOTKYRKA_CONFIG.progression.areas.find((x) => maOf(MEHMET).areas[x].aiObservationDraft && !maOf(MEHMET).areas[x].aiObservationDraft!.noEvidence)!;
    // Coachen väljer nivån själv i området – AI fyller aldrig i under den – och går igenom bedömningen med den versionen.
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: maOf(MEHMET).version, areas: { [k]: { level: 0, levelSource: "coach" } } }, amira())).toMatchObject({ ok: true });
    const reviewed = maOf(MEHMET).version;
    // Ett nytt utkast: bara förslaget i området ändras (inget fylls i under coachens nivå).
    await enqueueVoiceJob(withTexts({ [k]: "Deltagaren har uppdaterat sitt CV och sökt två tjänster." }), { kind: "draft_monthly", caseId: MEHMET, month: JAN }, { ids: redraftIds(MEHMET, JAN, "t2") });
    const ma = maOf(MEHMET);
    expect(ma.areas[k]).toMatchObject({ level: 0, levelSource: "coach", aiObservationDraft: { text: "Deltagaren har uppdaterat sitt CV och sökt två tjänster." } });
    expect(ma.areas[k].observation).not.toBe("Deltagaren har uppdaterat sitt CV och sökt två tjänster.");
    expect(ma.version).toBe(reviewed + 1);
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true, expectedVersion: reviewed }, amira())).toMatchObject({ ok: false, error: "conflict" });
    // Utan version nekas godkännandet också.
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true }, amira())).toMatchObject({ ok: false, error: "conflict" });
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true, expectedVersion: ma.version }, amira())).toMatchObject({ ok: true });
  });

  it("jobbet kontrollerar samtycket i varje skrivförsök: återkallat mellan två försök skrivs ingenting in", async () => {
    resetToAuto();
    const before = structuredClone(maOf(MEHMET));
    const base = sys();
    let attempts = 0;
    // Första försöket missar villkoret (coachen sparade samtidigt) och samtycket återkallas innan nästa försök.
    const racing: Ctx = {
      ...base,
      system: {
        table: (name: string) => {
          const t = base.system.table(name as "monthly_assessments");
          if (name !== "monthly_assessments") return t;
          return { ...t, updateIf: async (...args: Parameters<typeof t.updateIf>) => {
            if (++attempts === 1) {
              const cur = rt.store.getRow("monthly_assessments", before.id)!;
              rt.store.updateRow("monthly_assessments", before.id, { version: cur.version + 1 });
              rt.store.updateRow("cases", MEHMET, { aiConsentStatus: "revoked" });
            }
            return t.updateIf(...args);
          } };
        },
      } as unknown as AppRepo,
    };
    expect((await draftJob(racing)).error?.code).toBe("blocked_no_consent");
    expect(attempts).toBe(1);
    expect(maOf(MEHMET).areas).toEqual(before.areas);
    expect(log("assessment.ai_applied")).toEqual([]);
  });
});

describe("samtycket till AI återkallas efter att utkastet fyllts i (granskningen)", () => {
  it("återkallat: nivåer och observationer som AI fyllt i och coachen inte rört blir automatiska igen – coachens val och text står kvar; loggat utan text", async () => {
    resetToAuto();
    await draftJob();
    const filled = structuredClone(maOf(MEHMET));
    const aiLevels = Object.entries(filled.prefill.areas ?? {}).filter(([, m]) => m.level === "ai").map(([k]) => k);
    const aiObs = Object.entries(filled.prefill.areas ?? {}).filter(([, m]) => m.observation === "ai").map(([k]) => k);
    expect(aiLevels.length).toBeGreaterThan(0);
    expect(aiObs.length).toBeGreaterThan(1);
    // Coachen skriver om en observation: den är coachens och står kvar.
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: filled.version, areas: { [aiObs[0]]: { observation: "Coachens egen text." } } }, amira())).toMatchObject({ ok: true });
    const before = structuredClone(maOf(MEHMET));
    expect(await run(consentSet, { caseId: MEHMET, value: "revoked" }, amira())).toMatchObject({ ok: true });
    const ma = maOf(MEHMET);
    expect(ma.version).toBe(before.version + 1);
    expect(ma.areas[aiObs[0]].observation).toBe("Coachens egen text.");
    for (const k of aiLevels) expect(ma.areas[k], k).toMatchObject({ level: 0, levelSource: "auto" });
    for (const k of aiObs.slice(1)) expect(ma.areas[k], k).toMatchObject({ observation: AUTO_OBSERVATION, observationSources: null });
    expect(Object.values(ma.prefill.areas ?? {}).some((m) => m.level === "ai" || m.observation === "ai")).toBe(false);
    // Sammanfattningen och planens planerade aktiviteter som AI fyllt i blir förifyllnaden utan AI (granskningen efter beslutet).
    expect([filled.prefill.summary, ma.prefill.summary]).toEqual(["ai", "rules"]);
    expect(ma.summary).toMatch(/^Närvaro i januari/);
    expect(ma.prefill.plan?.plannedActivities).not.toBe("ai");
    const logRow = log("assessment.ai_reverted").at(-1)!;
    expect(logRow).toMatchObject({ entity: "monthly_assessment", entityId: ma.id, details: { caseId: MEHMET, month: JAN, consent: "revoked", summary: 1 } });
    expect((logRow.details as { levels: string[] }).levels.sort()).toEqual([...aiLevels].sort());
    expect(JSON.stringify(logRow.details)).not.toMatch(/Mötesrapport|Anteckning|Ingen förändring/);
    // En godkänd bedömning rörs aldrig.
    const approved = rows("monthly_assessments").filter((m) => m.caseId === MEHMET && m.status === "approved");
    expect(approved.every((m) => !log("assessment.ai_reverted").some((l) => l.entityId === m.id))).toBe(true);
  });

  it("planen: AI:s planerade aktiviteter blir förifyllnaden utan AI – planen skrivs först och märkningen tas bort bara när texten är återställd", async () => {
    resetToAuto();
    await draftJob();
    const filled = structuredClone(maOf(MEHMET));
    const planOf = () => rows("monthly_plans").find((x) => x.caseId === MEHMET && x.month === JAN)!;
    const aiPlan = planOf().plannedActivities;
    expect(filled.prefill.plan?.plannedActivities).toBe("ai");
    expect(aiPlan.length).toBeGreaterThan(0);
    const samordnare = listPersonas(rt.raw()).find((x) => x.actor.role === "samordnare")!.actor;
    expect(await run(consentSet, { caseId: MEHMET, value: "revoked" }, samordnare)).toMatchObject({ ok: true });
    const ma = maOf(MEHMET);
    expect(planOf().plannedActivities).not.toBe(aiPlan);
    expect(ma.prefill.plan?.plannedActivities).not.toBe("ai");
    expect(log("assessment.ai_reverted").at(-1)).toMatchObject({ entityId: ma.id, details: { plan: 1, consent: "revoked" } });
    expect(JSON.stringify(log("assessment.ai_reverted").at(-1)!.details)).not.toContain(aiPlan);
  });

  it("planen går inte att skriva: AI:s text och dess märkning står kvar (aldrig AI-text utan märkning) och godkännandet stoppas", async () => {
    resetToAuto();
    await draftJob();
    const planOf = () => rows("monthly_plans").find((x) => x.caseId === MEHMET && x.month === JAN)!;
    const aiPlan = planOf().plannedActivities;
    const orig = rt.store.updateRow.bind(rt.store);
    const spy = vi.spyOn(rt.store, "updateRow").mockImplementation(((name: string, id: string, patch: unknown) => {
      if (name === "monthly_plans") throw new Error("planen kunde inte skrivas");
      return (orig as (n: string, i: string, p: unknown) => unknown)(name, id, patch);
    }) as typeof rt.store.updateRow);
    try {
      expect(await run(consentSet, { caseId: MEHMET, value: "revoked" }, amira())).toMatchObject({ ok: true });
    } finally {
      spy.mockRestore();
    }
    const ma = maOf(MEHMET);
    expect(planOf().plannedActivities).toBe(aiPlan);
    expect(ma.prefill.plan?.plannedActivities).toBe("ai");
    // Det andra är återställt som förut – bara planens märkning står kvar.
    expect(Object.values(ma.prefill.areas ?? {}).some((m) => m.level === "ai" || m.observation === "ai")).toBe(false);
    expect(log("assessment.ai_reverted").at(-1)).toMatchObject({ entityId: ma.id, details: { plan: 0 } });
    const r = await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true, expectedVersion: ma.version }, amira());
    expect(r).toMatchObject({ ok: false, error: "ai_without_consent" });
  });

  it("samordnaren avböjer samtycket: samma återställning (RLS och policyn låter samordnaren skriva bedömningen)", async () => {
    resetToAuto();
    await draftJob();
    const before = structuredClone(maOf(MEHMET));
    expect(Object.keys(before.prefill.areas ?? {}).length).toBeGreaterThan(0);
    const samordnare = listPersonas(rt.raw()).find((x) => x.actor.role === "samordnare")!.actor;
    expect(await run(consentSet, { caseId: MEHMET, value: "declined" }, samordnare)).toMatchObject({ ok: true });
    const ma = maOf(MEHMET);
    expect(ma.version).toBe(before.version + 1);
    expect(ma.prefill.areas).toBeUndefined();
    expect(log("assessment.ai_reverted").at(-1)).toMatchObject({ entityId: ma.id, actorId: samordnare.userId, details: { consent: "declined" } });
  });

  it("AI:s text under en nivå som coachen valt skrivs aldrig om – den står kvar märkt och godkännandet stoppas tills coachen ändrat den", async () => {
    resetToAuto();
    await draftJob();
    const k = Object.entries(maOf(MEHMET).prefill.areas ?? {}).find(([, m]) => m.observation === "ai")![0];
    const text = maOf(MEHMET).areas[k].observation;
    // Coachen väljer nivån själv bredvid AI:s text.
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: maOf(MEHMET).version, areas: { [k]: { level: 2, levelSource: "coach", observation: text } } }, amira())).toMatchObject({ ok: true });
    expect(await run(consentSet, { caseId: MEHMET, value: "revoked" }, amira())).toMatchObject({ ok: true });
    const ma = maOf(MEHMET);
    expect(ma.areas[k]).toMatchObject({ level: 2, levelSource: "coach", observation: text });
    expect(ma.prefill.areas?.[k]?.observation).toBe("ai");
    const r = await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true, expectedVersion: ma.version }, amira());
    expect(r).toMatchObject({ ok: false, error: "ai_without_consent" });
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: ma.version, areas: { [k]: { observation: "Coachens egen observation." } } }, amira())).toMatchObject({ ok: true });
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(MEHMET).version }, amira())).toMatchObject({ ok: true });
  });

  it("godkännandet stoppas när AI-ifyllda uppgifter står kvar utan samtycke – med samtycke går det igenom", async () => {
    resetToAuto();
    await draftJob();
    // Samtycket ändras utanför consentSet (t.ex. direkt i databasen): godkännandet är spärren.
    rt.store.updateRow("cases", MEHMET, { aiConsentStatus: "revoked" });
    const r = await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(MEHMET).version }, amira());
    expect(r).toMatchObject({ ok: false, error: "ai_without_consent" });
    expect(maOf(MEHMET).status).toBe("draft");
    // Också bara en sammanfattning eller plan som AI fyllt i stoppar godkännandet.
    const ma = maOf(MEHMET);
    rt.store.updateRow("monthly_assessments", ma.id, { prefill: { ...ma.prefill, areas: undefined, summary: "ai" } });
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(MEHMET).version }, amira())).toMatchObject({ ok: false, error: "ai_without_consent" });
    rt.store.updateRow("cases", MEHMET, { aiConsentStatus: "given" });
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(MEHMET).version }, amira())).toMatchObject({ ok: true });
  });
});

describe("AI-utkasten på nytt för en månad (redraft_monthly – samordnarens SQL)", () => {
  const OLD = "Gammalt utkast med hänvisning (9 nov).";
  /** Ett gammalt utkast (före 2026-12-02) som står kvar i observationen i ett område – coachen har inte ändrat det. */
  const oldDraft = (caseId: string, key: string) => {
    const ma = maOf(caseId);
    rt.store.updateRow("monthly_assessments", ma.id, {
      areas: { ...ma.areas, [key]: { ...ma.areas[key], observation: OLD, aiObservationDraft: { text: OLD, sources: ["Mötesrapport 9 nov"] }, observationSources: ["Mötesrapport 9 nov"] } },
    });
  };

  it("lägger ett nytt utkast för varje månadsbedömning som inte är godkänd och har samtycke – nya id:n, en körning till lägger inga fler", async () => {
    const drafts = rows("monthly_assessments").filter((m) => m.month === JAN && m.status === "draft");
    const consent = drafts.filter((m) => rows("cases").find((c) => c.id === m.caseId)?.aiConsentStatus === "given");
    expect(consent.length).toBeGreaterThan(0);
    const res = await redraftMonthlyAssessments(sys(), { month: JAN, run: "r1" }, { jobId: "job-redraft_monthly-2027-01-r1" });
    expect(res.queued.sort()).toEqual(consent.map((m) => m.caseId).sort());
    expect(res.skipped.noConsent).toBe(drafts.length - consent.length);
    expect(res.skipped.approved).toBe(rows("monthly_assessments").filter((m) => m.month === JAN && m.status === "approved").length);
    for (const caseId of res.queued) {
      const ids = redraftIds(caseId, JAN, "r1");
      expect(ids.aiRunId).not.toBe(autoDraftIds(caseId, JAN).aiRunId);
      expect(rt.raw().get("ai_runs", ids.aiRunId)).toMatchObject({ caseId, kind: "monthly_draft", inputRef: JAN, status: "succeeded" });
    }
    expect(log("assessment.ai_redraft")).toHaveLength(1);
    expect(log("assessment.ai_redraft")[0]).toMatchObject({ entity: "job", entityId: "job-redraft_monthly-2027-01-r1", details: { month: JAN, run: "r1", count: res.queued.length, automatic: true } });
    const again = await redraftMonthlyAssessments(sys(), { month: JAN, run: "r1" }, { jobId: "job-redraft_monthly-2027-01-r1" });
    expect(again.queued).toEqual([]);
    expect(again.already.sort()).toEqual([...res.queued].sort());
  });

  it("förra utkastets oförändrade text byts mot den nya – coachens text och godkända bedömningar rörs inte", async () => {
    const keys = BOTKYRKA_CONFIG.progression.areas;
    const target = keys.find((k) => {
      const d = maOf(MEHMET).areas[k]?.aiObservationDraft;
      return d && !d.noEvidence;
    })!;
    oldDraft(MEHMET, target);
    const coachKey = keys.find((k) => k !== target)!;
    expect(await run(assessmentSave, { caseId: MEHMET, month: JAN, expectedVersion: maOf(MEHMET).version, areas: { [coachKey]: { observation: "Coachens text." } } }, amira())).toMatchObject({ ok: true });
    const approvedBefore = structuredClone(rows("monthly_assessments").filter((m) => m.month === JAN && m.status === "approved"));
    await redraftMonthlyAssessments(sys(), { month: JAN, run: "r2", caseIds: [MEHMET, NADIA] }, { jobId: "job-x" });
    const ma = maOf(MEHMET);
    expect(ma.areas[target].observation).not.toBe(OLD);
    expect(ma.areas[target].observation).toBe(ma.areas[target].aiObservationDraft?.text);
    expect(ma.areas[target].observationSources).toEqual(ma.areas[target].aiObservationDraft?.sources);
    expect(ma.areas[coachKey].observation).toBe("Coachens text.");
    expect(rows("monthly_assessments").filter((m) => m.month === JAN && m.status === "approved")).toEqual(approvedBefore);
    // Bara de ärenden som angavs.
    expect(rows("ai_runs").filter((r) => r.id.startsWith("ai-redo-") && r.id.endsWith("-r2")).map((r) => r.caseId).sort()).toEqual([MEHMET, NADIA].sort());
  });

  it("granskningen: en ny körning rör aldrig coachens text, coachens nivå (också coachens 0) eller en godkänd bedömning", async () => {
    const [kLevel, kZero, kText] = BOTKYRKA_CONFIG.progression.areas;
    expect(await run(assessmentSave, {
      caseId: MEHMET, month: JAN, expectedVersion: maOf(MEHMET).version,
      areas: { [kLevel]: { level: 2, levelSource: "coach" }, [kZero]: { level: 0, levelSource: "coach" }, [kText]: { observation: "Coachens egen text." } },
    }, amira())).toMatchObject({ ok: true });
    const mehmet = structuredClone(maOf(MEHMET));
    expect(await run(assessmentSave, { caseId: NADIA, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(NADIA).version }, amira())).toMatchObject({ ok: true });
    const nadia = structuredClone(maOf(NADIA));
    const res = await redraftMonthlyAssessments(sys(), { month: JAN, run: "r5", caseIds: [MEHMET, NADIA] }, { jobId: "job-r5" });
    expect(res.queued).toEqual([MEHMET]);
    expect(res.skipped.approved).toBe(1);
    const ma = maOf(MEHMET);
    expect(ma.areas[kLevel]).toMatchObject({ level: 2, levelSource: "coach", observation: mehmet.areas[kLevel].observation });
    expect(ma.areas[kZero]).toMatchObject({ level: 0, levelSource: "coach" });
    expect(ma.areas[kText]).toMatchObject({ observation: "Coachens egen text.", level: mehmet.areas[kText].level, levelSource: mehmet.areas[kText].levelSource });
    for (const k of [kLevel, kZero]) expect(ma.prefill.areas?.[k]?.level, k).toBeUndefined();
    expect(ma.prefill.areas?.[kText]).toBeUndefined();
    expect(maOf(NADIA)).toEqual(nadia);
  });

  it("supabase-läget: de nya utkasten läggs i kön en minut isär; ogiltigt innehåll i jobbet stoppas utan nya försök", async () => {
    const queued: Ctx = { ...sys(), jobs: { schedule: () => undefined } };
    const res = await redraftMonthlyAssessments(queued, { month: JAN, run: "r3" }, { jobId: "job-y" });
    const jobs = res.queued.map((id) => rt.raw().get("jobs", redraftIds(id, JAN, "r3").jobId)!);
    expect(jobs.every((j) => j.kind === "draft_monthly" && j.status === "queued")).toBe(true);
    expect(jobs.map((j) => j.runAfter).sort()).toEqual(res.queued.map((_, i) => addMinutes(DEMO_START, i)).sort());
    for (const bad of [{}, { month: "2027-13", run: "r1" }, { month: JAN, run: "R 1" }, { month: JAN, run: "r1", extra: 1 }]) {
      await expect(redraftMonthlyAssessments(sys(), bad, { jobId: "job-z" }), JSON.stringify(bad)).rejects.toBeInstanceOf(RedraftPayloadError);
    }
    expect(REDRAFT_JOB).toBe("redraft_monthly");
  });

  it("AI-stödet av: ingenting läggs", async () => {
    const res = await redraftMonthlyAssessments({ ...sys(), ai: undefined }, { month: JAN, run: "r4" }, { jobId: "job-w" });
    expect(res.queued).toEqual([]);
  });
});

describe("kommunens månadsrapport: det godkända når kommunen exakt som det godkändes (samordnarens beslut 2026-12-03)", () => {
  const [kAi] = BOTKYRKA_CONFIG.progression.areas;
  const RAW = "Enligt anteckningen är det nya CV:t klart (9 nov). Hen var på intervju den 24 november.";
  /** En godkänd bedömning med AI-text som hänvisar till underlaget, tagen med Godta (nivå 3 "ai", ingen märkning). */
  const approvedWithRefs = (caseId: string, month: string) => {
    const ma = maOf(caseId, month);
    rt.store.updateRow("monthly_assessments", ma.id, {
      status: "approved",
      areas: {
        ...ma.areas,
        [kAi]: {
          ...ma.areas[kAi], level: 3, levelSource: "ai", observation: RAW, observationSources: null,
          aiObservationDraft: { text: RAW, sources: ["Anteckning 9 nov", "Mötesrapport 24 nov"], noEvidence: false }, aiLevelSuggestion: 3,
          aiLevelEvidence: { quote: "Var på intervju hos lagret och fick ett bra bemötande.", source: "Mötesrapport 24 nov", date: "2026-11-24" },
        },
      },
    });
  };
  const snapshotRow = (reportId: string) => {
    const m = rows("reports").find((r) => r.id === reportId)?.snapshot?.model as { progression: { rows: { key: string; level: string; observation: string }[] } | null } | undefined;
    return m?.progression?.rows.find((r) => r.key === kAi);
  };

  it("leveransen fryser rapporten med texten exakt som den godkändes – ingen parentes, ingen mening och ingen nivå ändras", async () => {
    expect(await run(assessmentSave, { caseId: NADIA, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(NADIA).version }, amira())).toMatchObject({ ok: true });
    approvedWithRefs(NADIA, JAN);
    expect(await run(reportApprove, { reportId: NADIA_JAN }, amira())).toMatchObject({ ok: true });
    expect(await run(reportDeliver, { reportId: NADIA_JAN }, amira())).toMatchObject({ ok: true });
    expect(snapshotRow(NADIA_JAN)?.observation).toBe(RAW);
    expect(snapshotRow(NADIA_JAN)?.level).toMatch(/^3 – /);
    const d = await q(reportDocument, { reportId: NADIA_JAN }, maria());
    if (!d.ok) throw new Error(`Rapporten visas inte: ${d.reason}`);
    expect(JSON.stringify(d)).toContain(RAW);
    expect(maOf(NADIA).areas[kAi].observation).toBe(RAW);
  });

  it("en levererad rapport utan ögonblicksbild fryses exakt som den levererades när den öppnas", async () => {
    const old = rows("reports").find((r) => r.id === "rep-16008")!;
    expect(old.deliveredAt && !old.snapshot).toBeTruthy();
    approvedWithRefs(old.caseId!, old.month!);
    expect(await run(reportSnapshot, { reportIds: [old.id] }, amira())).toMatchObject({ ok: true });
    expect(snapshotRow(old.id)?.observation).toBe(RAW);
  });
});

describe("kommunens månadsrapport: inga källor och ingen AI-märkning (Karims beslut 2026-12-02 d)", () => {
  it("Nadias januari godkänd med AI:s ifyllda observationer: rapporten har texten men aldrig källorna, Källor eller AI", async () => {
    const ma: MonthlyAssessment = maOf(NADIA);
    const filled = Object.entries(ma.areas).filter(([k]) => ma.prefill.areas?.[k]?.observation === "ai");
    expect(filled.length).toBeGreaterThan(0);
    const sources = [...new Set(filled.flatMap(([, a]) => a.observationSources ?? []))];
    expect(sources.length).toBeGreaterThan(0);
    // Coachen sätter nivå 3 i de ifyllda områdena (kommunens avsnitt 4 visar bara nivå 3 – Karims beslut 2026-12-02) och godkänner med
    // AI:s observationer kvar.
    const lvl3 = Object.fromEntries(filled.map(([k, a]) => [k, { level: 3 as const, levelSource: "coach" as const, observation: a.observation }]));
    expect(await run(assessmentSave, { caseId: NADIA, month: JAN, expectedVersion: ma.version, areas: lvl3 }, amira())).toMatchObject({ ok: true });
    expect(await run(assessmentSave, { caseId: NADIA, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(NADIA).version }, amira())).toMatchObject({ ok: true });
    expect(await run(reportApprove, { reportId: NADIA_JAN }, amira())).toMatchObject({ ok: true });
    expect(await run(reportDeliver, { reportId: NADIA_JAN }, amira())).toMatchObject({ ok: true });
    const d = await q(reportDocument, { reportId: NADIA_JAN }, maria());
    if (!d.ok) throw new Error(`Rapporten visas inte: ${d.reason}`);
    const text = JSON.stringify(d);
    for (const [, a] of filled) expect(text).toContain(a.observation);
    for (const x of sources) expect(text, x).not.toContain(x);
    expect(text).not.toMatch(/Källor|Källa:|observationSources|Ifyllt automatiskt|AI-utkast|"ai"/);
    // Ögonblicksbilden som kommunen kan läsa direkt i databasen (reports.snapshot) har inte heller källorna, märkningen eller
    // nivåförslagens citat.
    const snapshot = JSON.stringify(rows("reports").find((r) => r.id === NADIA_JAN)?.snapshot ?? null);
    expect(snapshot).not.toBe("null");
    for (const x of sources) expect(snapshot, x).not.toContain(x);
    const quotes = Object.values(ma.areas).flatMap((a) => (a.aiLevelEvidence ? [a.aiLevelEvidence.quote] : []));
    expect(quotes.length).toBeGreaterThan(0);
    for (const x of quotes) expect(snapshot, x).not.toContain(x);
    expect(snapshot).not.toMatch(/observationSources|aiLevelEvidence|aiObservationDraft|Ifyllt automatiskt|prefill/);
  });
});
