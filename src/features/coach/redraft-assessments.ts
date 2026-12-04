// Ny körning av månadens AI-utkast (Karims beslut 2026-12-02): samordnaren lägger ett jobb av slaget redraft_monthly i kön med SQL
// (supabase/manual/2026-12-ai-utkast-pa-nytt-november.sql, docs/DRIFT.md "AI-utkasten på nytt för en månad"). Jobbet lägger ett nytt
// AI-utkast (draft_monthly) för varje månadsbedömning i månaden som inte är godkänd – bara med samtycke till AI, aldrig vid skyddade
// personuppgifter och bara när AI-stödet är kopplat. Utkastet skrivs in som vanligt (applyAiDraft i src/core/monthly-prefill.ts):
//   - aiObservationDraft, aiLevelSuggestion och aiLevelEvidence ersätts med det nya utkastets
//   - en observation som fortfarande är exakt förra AI-utkastets text (coachen har inte ändrat den) får den nya texten; coachens
//     egen text, coachens val och texten under en nivå som coachen valt eller godtagit rörs aldrig
//   - nivån: AI:s kontrollerade nivåförslag 1–3 skrivs in där både nivån och observationen fortfarande är AI:s; en AI-nivå som står
//     kvar behåller sitt förslag och citat
//   - en godkänd bedömning rörs aldrig
// Id:na bestäms av ärendet, månaden och körningens etikett (payload.run): en ny ai_runs-rad som aldrig krockar med det automatiska
// utkastets fasta id (ai-auto-<ärende>-<månad>), och ett jobb som körs om (nytt försök) lägger aldrig två utkast för samma ärende.
// Jobben sprids en minut isär i kön (som de automatiska utkasten). Revisionsloggen: en rad per avtal med id:n och antal – aldrig text.
// Isomorf: samma funktion i jobbkörningen (src/server/jobs/redraft.ts) och i testerna mot minnet.
import { z } from "zod";
import type { Ctx } from "@/api/server";
import { aiAllowed } from "@/core/cases";
import { addMinutes, type MonthKey } from "@/core/time";
import { UniqueError } from "@/data/repo";
import { aiOff } from "../_shared/ai-port";
import { enqueueVoiceJob } from "../_shared/voice-jobs";
import { AI_QUEUE_SPACING_MINUTES } from "./ensure-assessments";

/** Jobbets slag i tabellen jobs. */
export const REDRAFT_JOB = "redraft_monthly";

/**
 * Jobbets innehåll: månaden, körningens etikett (bestämmer id:na – en ny etikett för varje ny körning) och, om bara några ärenden
 * ska köras om, deras id:n.
 */
export const RedraftPayloadSchema = z.strictObject({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  run: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
  caseIds: z.array(z.string().min(1).max(64)).max(1000).optional(),
});
export type RedraftPayload = z.infer<typeof RedraftPayloadSchema>;

/** Ogiltigt innehåll i jobbet – inte värt att försöka igen. */
export class RedraftPayloadError extends Error {
  constructor() {
    super("Jobbet redraft_monthly har ogiltigt innehåll (month, run, caseIds).");
    this.name = "RedraftPayloadError";
  }
}

/** Den nya körningens id:n för ärendet, månaden och etiketten – krockar aldrig med det automatiska utkastets (autoDraftIds). */
export const redraftIds = (caseId: string, month: MonthKey, run: string): { aiRunId: string; jobId: string } => ({
  aiRunId: `ai-redo-${caseId}-${month}-${run}`, jobId: `job-draft_monthly-redo-${caseId}-${month}-${run}`,
});

export type RedraftResult = {
  month: MonthKey;
  run: string;
  /** Ärenden där ett nytt AI-utkast lades. */
  queued: string[];
  /** Ärenden där körningen redan fanns (jobbet kördes om). */
  already: string[];
  /** Antal månadsbedömningar som inte fick något utkast: godkända, utan samtycke eller skyddade. */
  skipped: { approved: number; noConsent: number };
};

/** Lägg ett nytt AI-utkast för varje månadsbedömning i månaden som inte är godkänd (se överst i filen). ctx.system: systemsteg. */
export async function redraftMonthlyAssessments(ctx: Ctx, payload: unknown, opts: { jobId: string }): Promise<RedraftResult> {
  const p = RedraftPayloadSchema.safeParse(payload ?? {});
  if (!p.success) throw new RedraftPayloadError();
  const { month, run } = p.data;
  const res: RedraftResult = { month, run, queued: [], already: [], skipped: { approved: 0, noConsent: 0 } };
  if (aiOff(ctx)) return res;
  const s = ctx.system;
  const only = p.data.caseIds ? new Set(p.data.caseIds) : null;
  const rows = (await s.table("monthly_assessments").list({ month }, { orderBy: "caseId" })).filter((m) => !only || only.has(m.caseId));
  const cases = rows.length ? await s.table("cases").list({ id: { in: rows.map((m) => m.caseId) } }) : [];
  const persons = cases.length ? await s.table("persons").list({ id: { in: [...new Set(cases.map((c) => c.personId))] } }) : [];
  const now = ctx.now();
  const byContract = new Map<string, string[]>();
  for (const ma of rows) {
    if (ma.status === "approved") {
      res.skipped.approved++;
      continue;
    }
    const c = cases.find((x) => x.id === ma.caseId);
    const person = c ? (persons.find((x) => x.id === c.personId) ?? null) : null;
    if (!c || !aiAllowed(c, person)) {
      res.skipped.noConsent++;
      continue;
    }
    try {
      await enqueueVoiceJob(ctx, { kind: "draft_monthly", caseId: c.id, month }, {
        ids: redraftIds(c.id, month, run), runAfter: addMinutes(now, res.queued.length * AI_QUEUE_SPACING_MINUTES),
      });
    } catch (e) {
      if (!(e instanceof UniqueError)) throw e;
      res.already.push(c.id);
      continue;
    }
    res.queued.push(c.id);
    byContract.set(c.contractId, [...(byContract.get(c.contractId) ?? []), c.id]);
  }
  for (const [contractId, caseIds] of byContract) {
    await ctx.audit({
      action: "assessment.ai_redraft", entity: "job", entityId: opts.jobId, contractId,
      details: { month, run, caseIds, count: caseIds.length, skippedApproved: res.skipped.approved, skippedNoConsent: res.skipped.noConsent, automatic: true },
    });
  }
  return res;
}
