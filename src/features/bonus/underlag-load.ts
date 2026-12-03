// Redovisningsunderlaget för ett anspråk, läst ur repot (SPEC §7.17) – den enda vägen till underlaget: hanterarna (granskningen,
// Skicka till kommunen, nedladdningen – ctx.repo, behörigheten gäller) och jobbet som skickar progressionen automatiskt (Karims beslut
// 2026-12-03, G – ./ensure.ts med ctx.system, ett systemsteg utan användare). Samma tabeller och samma byggare (buildUnderlag i
// ./underlag.ts) i båda – underlaget som kommunen får är detsamma vem som än skickar. Ett skickat anspråk har sitt frysta underlag.
// Bara för hanterarna och jobbet – importeras aldrig av skärmar.
import { loadDb } from "@/api/load";
import type { BonusModel, OperationalConfig } from "@/core/config";
import type { LocalDateTime } from "@/core/time";
import type { AppRepo, BonusClaim, Case, Contract } from "@/data/schema";
import type { BonusUnderlag } from "./api";
import { buildUnderlag } from "./underlag";

/** Ärendet med avtalet och bonusmodellen. */
export type UnderlagCase = { c: Case; contract: Pick<Contract, "id" | "contractNumber" | "customerId">; cfg: OperationalConfig; m: BonusModel };

/**
 * Underlaget för anspråket: det frysta (skickat), eller det som fryses nu. sentBy = den som skickar just nu ("system" när jobbet skickar
 * automatiskt – "Miljonmatch (automatiskt)"); null = förhandsvisning, märkt "Utkast – inte skickat" och utan "Skickat … av …".
 */
export async function claimUnderlag(repo: AppRepo, x: UnderlagCase, k: BonusClaim, sentBy: string | null, now: LocalDateTime): Promise<BonusUnderlag> {
  if (k.snapshot) return k.snapshot as unknown as BonusUnderlag;
  const byCase = { caseId: x.c.id };
  const db = await loadDb(
    repo,
    ["activities", "attendance", "monthly_assessments", "monthly_plans", "outcome_events", "placements", "bonus_claims", "contract_areas", "profiles", "employers", "progress_goals", "case_progress_goals"],
    {
      activities: byCase, attendance: byCase, monthly_assessments: byCase, monthly_plans: byCase, outcome_events: byCase, placements: byCase, bonus_claims: byCase,
      contract_areas: { contractId: x.c.contractId }, progress_goals: { contractId: x.c.contractId }, case_progress_goals: byCase,
    },
  );
  // Steg 1: kartläggningen som bedömningen före – bara att den är godkänd och när (Karims beslut 2026-12-03).
  const intake = await repo.table("intake_assessments").list({ caseId: x.c.id, status: "approved" });
  const customer = await repo.table("organizations").get(x.contract.customerId);
  return buildUnderlag({ db: { ...db, intake_assessments: intake }, cfg: x.cfg, model: x.m, claim: k, case: x.c, contract: x.contract, customerName: customer?.name ?? "", now, sentBy });
}
