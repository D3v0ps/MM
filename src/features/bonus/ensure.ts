// Förslagen till bonusanspråk (SPEC §7.17, beslut 2026-11-04) och – med bonus.autoSubmit (Karims beslut 2026-12-03, G: "Coacher ska
// inte skicka anspråk. Vi ska skicka progression utan att dem godkänner dessa. Om coacherna har sagt att det är gjort så är det gjort.")
// – att de skickas till kommunen. Regelstyrt, ingen AI. Bara för systemsteg – importeras aldrig av skärmar.
//
// Körs av:
//   - jobbkörningen i testmiljön och produktionen, i samma jobb som rapportutkasten (src/server/jobs/reports.ts) högst var tionde
//     minut
//   - minnesläget och prototypen (src/data/memory-runtime.ts) i samma steg som rapportutkasten
//   - direkt för ett ärende när coachen har registrerat något som kan uppfylla ett steg: ett delmål (delmal.uppnatt), en godkänd
//     mötesrapport, ett sparat eller skapat anspråk (bonus.spara, bonus.skapa) – caseIds
//
// Reglerna: bonusSuggestions i src/core/bonus.ts, bara när bonus är påslagen i avtalet (contracts.config.bonus). Ett förslag
// får status suggested, källa auto och skapas av systemet ("system").
// Idempotent och säker mot samtidiga körningar: förslagets id är fast för ärendet, steget och antalet tidigare anspråk för steget
// (bonus-<ärende>-<steg>-<n>), och högst ett anspråk som räknas per ärende och steg (bonus_claims_case_step_active_key) – en
// andra körning samtidigt stoppas (UniqueError) och hoppas över utan fel. Ett förslag skapas aldrig två gånger för samma underlag
// (samma händelse eller samma steg 3), inte heller efter ett avslag eller ett återtagande.
//
// Automatiskt skickat (autoSubmitClaims): varje anspråk i avtalet som är ett förslag – nytt, från en tidigare körning, eller skapat av
// coachen – skickas när inget saknas (submitProblems i src/core/bonus.ts; ingen aktivitet krävs, G2 "Nej, delmålet räcker").
// Verifieringen fylls i av autoVerification (aldrig påhittad: händelsens verifiering, "Delmål registrerat av coachen" eller steg 3:s);
// det som coachen har skrivit skrivs aldrig över. Steg 3 skickas först i ärendet, så att steg 4 och 5 kan bygga på det i samma körning.
// Redovisningsunderlaget byggs av samma byggare som när coachen skickade (claimUnderlag i ./underlag-load.ts) och fryses i samma
// ändring som skickar: status submitted, submittedBy "system", submittedAt nu. Ändringen är villkorad (updateIf på status suggested) –
// två samtidiga körningar skickar aldrig samma anspråk två gånger, och bara den som skickade loggar (bonus_claim.submitted med
// { caseId, step, auto: true }) och mejlar beställande handläggare (bara ärendenumret och en länk – CLAUDE.md punkt 9). Ett anspråk
// där något saknas står kvar som förslag och prövas igen vid nästa körning.
// Golvet: testdatat har sina anspråk – på den dag testdatat lästes in (testklockans start) skapas och skickas inget. null i produktionen.
//
// ctx.system används för allt: ett systemsteg utan användare (motsvarar service role). Raden har bara id:n, steg och datum – inga
// belopp och inga personuppgifter. Varje förslag loggas (bonus_claim.suggested, systemet).
import type { Ctx } from "@/api/server";
import { SYSTEM_ACTOR } from "@/api/roles";
import {
  approvedAssessments, autoVerification, bonusAttendance, bonusSuggestions, caseStepItems, hasApprovedIntake, submitProblems, type BonusRuleDb,
} from "@/core/bonus";
import { bonusAutoSubmit, bonusModel, isOperational, type BonusModel, type OperationalConfig } from "@/core/config";
import { step2ReachedOn } from "@/core/progress-goals";
import { dayOf, type LocalDateTime } from "@/core/time";
import { UniqueError } from "@/data/repo";
import type { BonusClaim, Case, Contract } from "@/data/schema";
import { notifyReferrer } from "../_shared/context";
import { claimUnderlag } from "./underlag-load";

export type EnsureBonusResult = {
  created: { id: string; caseId: string; step: number }[];
  /** Skickade till kommunen av systemet (bonus.autoSubmit). */
  submitted: { id: string; caseId: string; step: number }[];
  duplicates: number;
};

/** Förslagets id: ärendet, steget och antalet tidigare anspråk för steget i ärendet. */
export const suggestionIdOf = (caseId: string, step: number, n: number): string => `bonus-${caseId}-${step}-${n}`;

/** Mejlet till beställande handläggare när ett anspråk skickas – bara ärendenumret och en länk (CLAUDE.md punkt 9). */
export const BONUS_SUBMITTED_TEMPLATE = "bonusansprak";
export const bonusSubmittedText = (caseNumber: string): string =>
  `Ett underlag om progression och resultat för ärende ${caseNumber} väntar på ditt beslut. Logga in i portalen för att läsa underlaget och besluta.`;

/**
 * caseIds: bara dessa ärenden – när coachen har registrerat något som kan uppfylla ett steg prövas ärendet direkt, utan golv, i stället
 * för vid nästa körning av jobbet.
 */
export async function ensureBonusClaims(ctx: Ctx, opts: { floor: LocalDateTime | null; caseIds?: readonly string[] }): Promise<EnsureBonusResult> {
  const res: EnsureBonusResult = { created: [], submitted: [], duplicates: 0 };
  const now = ctx.now();
  if (opts.floor && dayOf(now) <= dayOf(opts.floor)) return res;
  const s = ctx.system;
  const contracts = (await s.table("contracts").list({ status: "active" }, { orderBy: "id" })).filter((c) => isOperational(c.config) && bonusModel(c.config));
  for (const contract of contracts) {
    const m = bonusModel(contract.config);
    if (!m || !isOperational(contract.config)) continue;
    const only = opts.caseIds ? new Set(opts.caseIds) : null;
    const cases = (await s.table("cases").list({ contractId: contract.id, ...(only ? { id: { in: [...only] } } : {}) })).filter((c) => !!c.startDate && ["active", "paused", "closed"].includes(c.status));
    if (!cases.length) continue;
    const ids = { in: cases.map((c) => c.id) };
    const [activities, attendance, assessments, events, claims, goals, caseGoals, intakes] = await Promise.all([
      s.table("activities").list({ caseId: ids }), s.table("attendance").list({ caseId: ids }), s.table("monthly_assessments").list({ caseId: ids, status: "approved" }),
      s.table("outcome_events").list({ caseId: ids }), s.table("bonus_claims").list({ contractId: contract.id }),
      // Delmålen (Karims beslut 2026-11-11): punkterna i steg 1–2 räknas fram ur de uppnådda delmålen.
      s.table("progress_goals").list({ contractId: contract.id }), s.table("case_progress_goals").list({ caseId: ids, status: "achieved" }),
      // Steg 1:s bedömning före (Karims beslut 2026-12-03): bara att kartläggningen är godkänd – aldrig nivån eller texten.
      s.table("intake_assessments").pick(["caseId", "status"], { caseId: ids, status: "approved" }),
    ]);
    const db: BonusRuleDb = {
      cases, activities, attendance, monthly_assessments: assessments, outcome_events: events, bonus_claims: claims, progress_goals: goals, case_progress_goals: caseGoals,
      intake_assessments: intakes,
    };
    // Ett steg som skickas kan göra nästa steg aktuellt (steg 4 efter steg 3): en omgång till, högst tre – en körning lämnar aldrig
    // ett förslag som reglerna redan tillåter.
    for (let round = 0; round < 3; round++) {
      const before = res.submitted.length;
      const suggestions = bonusSuggestions(db, m, { now });
      // Steg 3 som skapas i samma omgång (steg 5 bygger på det).
      const newStep3 = new Map<string, string | null>();
      for (const x of suggestions) {
        const follows = x.follows === "new" ? newStep3.get(x.caseId) ?? null : x.follows;
        if (x.follows === "new" && !follows) continue;
        const n = claims.filter((k) => k.caseId === x.caseId && k.step === x.step).length + 1;
        const row: BonusClaim = {
          id: suggestionIdOf(x.caseId, x.step, n), caseId: x.caseId, contractId: x.contractId, step: x.step, kind: x.kind, status: "suggested", source: "auto", basis: "",
          evidencePaths: [], outcomeEventId: x.outcomeEventId, followsClaimId: follows, reachedOn: x.reachedOn, verificationKind: x.verificationKind, verificationOn: null,
          checklist: {}, snapshot: null, createdBy: SYSTEM_ACTOR.userId, createdAt: now, submittedAt: null, submittedBy: null, withdrawnBy: null, withdrawnAt: null,
          customerDecision: null, decidedBy: null, decidedAt: null, decisionNote: null, amountOre: null, invoiceDraftId: null,
        };
        try {
          await s.table("bonus_claims").insert(row);
        } catch (e) {
          if (e instanceof UniqueError) {
            res.duplicates++;
            if (x.step === 3) newStep3.set(x.caseId, null);
            continue;
          }
          throw e;
        }
        claims.push(row);
        if (x.step === 3) newStep3.set(x.caseId, row.id);
        res.created.push({ id: row.id, caseId: row.caseId, step: x.step });
        await ctx.audit({ action: "bonus_claim.suggested", entity: "bonus_claim", entityId: row.id, contractId: row.contractId, details: { caseId: row.caseId, step: x.step, source: "auto" } });
      }
      if (bonusAutoSubmit(m)) await autoSubmitClaims(ctx, { contract, cfg: contract.config, m, db, claims }, now, res);
      if (!bonusAutoSubmit(m) || res.submitted.length === before) break;
    }
  }
  return res;
}

/** Ordningen i ärendet: steg 3 först (steg 4 och 5 kräver att det är skickat), sedan 1, 2, 4 och 5. */
const submitOrder = (step: number | null): number => (step === 3 ? 0 : step ?? 9);

/** Skickar avtalets förslag där inget saknas (se överst). claims ändras på plats, så att steg 4 och 5 ser ett steg 3 som just skickats. */
async function autoSubmitClaims(
  ctx: Ctx, x: { contract: Contract; cfg: OperationalConfig; m: BonusModel; db: BonusRuleDb; claims: BonusClaim[] }, now: LocalDateTime, res: EnsureBonusResult,
): Promise<void> {
  const { db, m, claims } = x;
  const s = ctx.system;
  const today = dayOf(now);
  const caseOf = new Map<string, Case>(db.cases.map((c) => [c.id, c]));
  const pending = claims
    .filter((k) => k.status === "suggested" && k.step != null && caseOf.has(k.caseId))
    .sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : submitOrder(a.step) - submitOrder(b.step) || (a.id < b.id ? -1 : 1)));
  for (const k of pending) {
    const c = caseOf.get(k.caseId) as Case;
    const step3 = k.followsClaimId ? claims.find((y) => y.id === k.followsClaimId) ?? null : null;
    const fill = autoVerification(k, { events: db.outcome_events, step3, step2Reached: k.step === 2 ? step2ReachedOn(caseStepItems(db, c, 2, m, today)) : null });
    const next: BonusClaim = { ...k, ...fill };
    const problems = submitProblems({
      claim: next, case: c, step3, attendance: bonusAttendance(db, c, m, { now }), approvedAssessments: approvedAssessments(db, c.id).length,
      approvedIntake: hasApprovedIntake(db.intake_assessments, c.id), stepItems: k.step === 1 ? caseStepItems(db, c, 1, m, today) : [], today,
    }, m);
    if (problems.length) continue;
    const snapshot = await claimUnderlag(s, { c, contract: x.contract, cfg: x.cfg, m }, next, SYSTEM_ACTOR.userId, now);
    const done = await s.table("bonus_claims").updateIf(k.id, { status: "suggested" }, {
      ...fill, status: "submitted", snapshot: snapshot as unknown as Record<string, unknown>, submittedAt: now, submittedBy: SYSTEM_ACTOR.userId,
    });
    // En samtidig körning (eller en kollega som återtog anspråket) hann före: inget loggas och inget mejl går två gånger.
    if (!done) continue;
    claims[claims.indexOf(k)] = done;
    res.submitted.push({ id: k.id, caseId: k.caseId, step: k.step as number });
    await ctx.audit({ action: "bonus_claim.submitted", entity: "bonus_claim", entityId: k.id, contractId: k.contractId, details: { caseId: k.caseId, step: k.step, auto: true } });
    await notifyReferrer(ctx, c, BONUS_SUBMITTED_TEMPLATE, bonusSubmittedText(c.caseNumber));
  }
}
