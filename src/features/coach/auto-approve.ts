// Månadsbedömningen godkänns automatiskt (Karims beslut 2026-12-03): steget i rapportjobbet. Bara för systemsteg – importeras aldrig av
// skärmar.
//
// Karim fick frågan "ska månadsbedömningen godkännas automatiskt varje månad, utan att coachen går igenom den?" och svarade "Ja,
// godkänn automatiskt varje månad", och valde tidpunkten "3:e arbetsdagen": AI-utkastet fylls i vid månadsskiftet, och den 3:e
// arbetsdagen godkänns bedömningen automatiskt. Fram till dess kan coachen ändra den. En regel i appen – inte ett AI-beslut.
//
// Körs av:
//   - jobbkörningen i testmiljön och produktionen, i samma jobb som rapportutkasten (src/server/jobs/reports.ts) högst var tionde
//     minut, efter ensureMonthlyAssessments
//   - minnesläget och prototypen (src/data/memory-runtime.ts) – samma funktion, en gång per dag, vid vecko- och månadsgränserna och
//     när en väntande bedömning har stått orörd länge nog (recheckAt)
//
// Avtalen: de med progression.autoApprove (Botkyrka: workingDay 3). Saknas nyckeln är regeln avstängd – inget godkänns automatiskt.
// Månaden: bara "månaden att bedöma nu" (månaden före dagens, samma som Min vecka och ensureMonthlyAssessments). Äldre utkast rörs
// aldrig – de godkänns av coachen som förut.
// När: från kl. 00.00 den workingDay:e arbetsdagen i månaden efter den bedömda (Stockholmstid, svenska helgdagar – de uträknade och
// raderna i tabellen holidays, autoApproveDay i src/core/auto-approve.ts).
// Golvet (opts.floor, testklockans start i testmiljön och prototypen): en månad vars dag började senast då rörs inte – testdatat har
// sina godkända bedömningar. null i produktionen.
//
// Per månadsbedömning för månaden som fortfarande är ett utkast (status draft) och behövs (needsAssessment):
//   - ett AI-utkast för ärendet och månaden pågår (ai_runs running, högst IN_FLIGHT_HOURS gammalt): vänta till nästa körning – inget
//     görs, inget loggas
//   - kontrollen (autoApproveHolds i src/features/_shared/auto-approve-holds.ts, med månadens godkända mötesrapporter och anteckningar
//     – källornas dagar och nivåernas citat) stoppar: bedömningen godkänns inte. Huvudcoachen
//     (annars avtalets intagsansvarige, annars samordnaren) får EN uppgift på Min vecka (tasks, fast id task-ma-held-<bedömning>,
//     kind assessment_held): "Månadsbedömningen för november väntar på dig" med orsakerna i klarspråk – aldrig personuppgifter eller
//     ordet som kontrollen hittade. Revisionsloggen assessment.auto_approve_held (id:n och orsakernas koder) när uppgiften skapas
//     eller orsakerna ändras – aldrig vid varje körning. En uppgift som någon markerat klar öppnas bara igen när orsakerna ändras.
//     När orsaken är borta godkänner nästa körning, eller coachen som förut.
//   - kontrollen godkänner, men bedömningen har inte stått oförändrad länge nog (granskningen 2026-12-03): den första körningen som ser
//     en version klara kontrollen godkänner den inte – den skriver revisionsloggens rad assessment.auto_approve_seen (id:n och
//     versionen). En senare körning godkänner först när samma version har stått orörd minst AUTO_APPROVE_STABLE_MINUTES (en timme)
//     sedan den första raden. Varje sparning – också coachens autosparning medan hen skriver – ger en ny version och börjar om
//     väntan, så en halvskriven text godkänns inte medan coachen arbetar med den. Gäller också en bedömning som kontrollen stoppat:
//     när coachen rättat texten godkänns den tidigast en timme efter coachens sista ändring (eller av coachen själv).
//   - annars: exakt följderna av coachens godkännande (assessmentSave) – status approved, decided_by "system" (AUTO_APPROVER),
//     decided_at nu, versionen + 1, villkorat på versionen och statusen som lästes (updateIf). En samtidig sparning av coachen vinner:
//     villkoret missar, inget skrivs och nästa körning försöker igen. Planen för månaden går från utkast till godkänd (som när coachen
//     godkänner på sidan – sidan skickar plan.status "approved"; ingen plan skapas), och ärendets månadsrapport för månaden från
//     utkast till granskad (aldrig en rättelse efter en leverans).
//     Inget levereras. Revisionsloggen assessment.auto_approved (id:n och antalen per
//     ursprung – aldrig text), också när rapporten eller uppgiften inte gick att ändra.
// Aldrig: samlad status, avslutsorsak eller resultat (inget fält i bedömningen ändras utom status, decided_by, decided_at, versionen
// och de automatiska områdena som saknas – samma som coachens godkännande) och aldrig en godkänd bedömning.
// Idempotent: en körning till ändrar ingenting. Ett avbrott efter godkännandet görs klart nästa körning (planen, rapporten och
// uppgiften).
import type { Ctx } from "@/api/server";
import { AUTO_APPROVE_SEEN_ACTION, AUTO_APPROVE_STABLE_MINUTES, AUTO_APPROVER, autoApproveStartsAt, firstSeenAt, heldTaskId, heldTaskText, stableSince, type HoldReason } from "@/core/auto-approve";
import { aiAllowed } from "@/core/cases";
import { autoApproveOf, isOperational, requireOperational } from "@/core/config";
import { approvalCounts, withAutoAreas } from "@/core/monthly-prefill";
import { needsAssessment } from "@/core/report-schedule";
import { addMinutes, addMonths, monthEnd, monthKey, type LocalDateTime, type MonthKey } from "@/core/time";
import { UniqueError } from "@/data/repo";
import type { AiRun, Case, Contract, MonthlyAssessment, Task } from "@/data/schema";
import { approvedCheckIns, draftNotes, internalNoteIds } from "../_shared/ai-port";
import { autoApproveHolds, type DraftMark, type HoldSources } from "../_shared/auto-approve-holds";
import { planFieldsOf } from "../_shared/monthly-prefill";
import type { MonthlyDraftOutput } from "../_shared/voice-jobs";
import { assessMonthOf } from "./ensure-assessments";

/** En AI-körning som stått som pågående längre än så här har fastnat och väntas inte in (se ensureAutoApprovals). */
export const IN_FLIGHT_HOURS = 6;

/** Uppgiftens sort i tabellen tasks (kolumnen är text utan check – ingen migration). */
export const HELD_TASK_KIND = "assessment_held" as const;

export type AutoApproveResult = {
  month: MonthKey;
  /** Godkända bedömningar (id). */
  approved: string[];
  /** Bedömningar som kontrollen stoppade (id och orsaker). */
  held: { id: string; reasons: HoldReason[] }[];
  /** Coachen sparade samtidigt – försöker igen nästa körning. */
  conflicts: number;
  /** Ett AI-utkast pågår – försöker igen nästa körning. */
  waiting: number;
  /** Klarar kontrollen men har inte stått oförändrad länge nog (AUTO_APPROVE_STABLE_MINUTES) – godkänns av en senare körning. */
  pending: string[];
  /** Tidigast då en väntande bedömning kan godkännas (minnesläget kör steget igen då). null = ingen väntar. */
  recheckAt: LocalDateTime | null;
};

/** Utkasten i AI-körningens svar (sammanfattningen och planen) – för märkningen "kontrollera". */
function draftMarks(runs: readonly AiRun[]): { summary: DraftMark | null; plan: DraftMark | null } | null {
  const run = [...runs].filter((r) => r.status === "succeeded").sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).pop();
  const out = run?.output as MonthlyDraftOutput | null | undefined;
  return out ? { summary: out.summary ?? null, plan: out.plan ?? null } : null;
}

/** Godkänn automatiskt det som klarar kontrollen, och ge huvudcoachen en uppgift för resten (se överst i filen). */
export async function ensureAutoApprovals(ctx: Ctx, opts: { floor: LocalDateTime | null }): Promise<AutoApproveResult> {
  const s = ctx.system;
  const now = ctx.now();
  const month = assessMonthOf(now);
  const res: AutoApproveResult = { month, approved: [], held: [], conflicts: 0, waiting: 0, pending: [], recheckAt: null };
  const recheck = (at: LocalDateTime) => {
    if (res.recheckAt == null || at < res.recheckAt) res.recheckAt = at;
  };
  const contracts = (await s.table("contracts").list({ status: "active" }, { orderBy: "id" })).filter((c) => isOperational(c.config) && !!autoApproveOf(c.config));
  if (!contracts.length) return res;
  const next = addMonths(month, 1);
  const offDays = new Set((await s.table("holidays").list({ date: { gte: `${next}-01`, lte: monthEnd(next) } })).map((h) => h.date));
  // Ett fel i en bedömning stoppar inte de andra – det första kastas sist, så att jobbet sparar felorsaken och försöker igen.
  const errors: unknown[] = [];
  for (const contract of contracts) {
    const cfg = requireOperational(contract.config);
    const rule = autoApproveOf(cfg);
    if (!rule) continue;
    const startsAt = autoApproveStartsAt(month, rule.workingDay, offDays);
    if (now < startsAt || (opts.floor && startsAt <= opts.floor)) continue;
    const minDays = cfg.reportSchedule?.monthly?.minEnrolledDays;
    const cases = (await s.table("cases").list({ contractId: contract.id }, { orderBy: "id" })).filter((c) => needsAssessment(c, month, minDays));
    if (!cases.length) continue;
    const caseById = new Map(cases.map((c) => [c.id, c]));
    const ids = cases.map((c) => c.id);
    const monthRows = await s.table("monthly_assessments").list({ caseId: { in: ids }, month }, { orderBy: "id" });
    const drafts = monthRows.filter((m) => m.status === "draft");
    // Ett avbrott efter ett godkännande görs klart: rapporten och uppgiften för det som redan är godkänt.
    try {
      await finishApproved(ctx, monthRows.filter((m) => m.status === "approved"), month);
    } catch (e) {
      errors.push(e);
    }
    if (!drafts.length) continue;
    const draftCaseIds = drafts.map((m) => m.caseId);
    const inMonth = { gte: `${month}-01`, lte: monthEnd(month) };
    const [plans, persons, runs, tasks, seen, checkIns, notes, areaChanges, startChanges] = await Promise.all([
      s.table("monthly_plans").list({ caseId: { in: draftCaseIds }, month }),
      s.table("persons").list({ id: { in: [...new Set(drafts.map((m) => caseById.get(m.caseId)?.personId).filter((x): x is string => !!x))] } }),
      s.table("ai_runs").list({ caseId: { in: draftCaseIds }, kind: "monthly_draft" }),
      s.table("tasks").list({ id: { in: drafts.map((m) => heldTaskId(m.id)) } }),
      // Körningarna som sett bedömningarna klara kontrollen (revisionsloggen, index på entity och entity_id).
      s.table("audit_log").list({ entity: "monthly_assessment", entityId: { in: drafts.map((m) => m.id) }, action: AUTO_APPROVE_SEEN_ACTION }),
      // Månadens underlag (granskningen 2026-12-03): de godkända mötesrapporterna och anteckningarna – källornas dagar för hänvisningarna
      // och texten för nivåernas citat, som när AI-utkastet skrevs (monthlyDraftInput).
      s.table("check_ins").list({ caseId: { in: draftCaseIds }, status: "approved", heldAt: { gte: `${inMonth.gte}T00:00`, lte: `${inMonth.lte}T23:59` } }),
      s.table("case_notes").list({ caseId: { in: draftCaseIds }, occurredOn: inMonth }),
      s.table("case_area_changes").pick(["caseId", "noteId"], { caseId: { in: draftCaseIds } }),
      s.table("case_start_changes").pick(["caseId", "noteId"], { caseId: { in: draftCaseIds } }),
    ]);
    // Motiveringen till ett byte av yrkesområde eller ett ändrat startdatum är aldrig underlag (internalNoteIds, som AI-utkastet).
    const internal = internalNoteIds(areaChanges, startChanges);
    const sourcesOf = (caseId: string): HoldSources => ({
      checkIns: approvedCheckIns(checkIns.filter((x) => x.caseId === caseId && monthKey(x.heldAt) === month)),
      notes: draftNotes(notes.filter((n) => n.caseId === caseId), month, { exclude: internal }),
    });
    for (const ma of drafts) {
      const c = caseById.get(ma.caseId);
      if (!c) continue;
      try {
        const caseRuns = runs.filter((r) => r.caseId === c.id && r.inputRef === month);
        // Ett AI-utkast pågår: det kan fylla i mer – vänta till nästa körning. En körning som stått som pågående längre än
        // IN_FLIGHT_HOURS har fastnat (jobbet gav upp utan att markera den) och räknas inte – annars blev bedömningen varken godkänd
        // eller en uppgift.
        if (caseRuns.some((r) => r.status === "running" && r.createdAt > addMinutes(now, -IN_FLIGHT_HOURS * 60))) {
          res.waiting++;
          continue;
        }
        const planRow = plans.find((p) => p.caseId === c.id) ?? null;
        const reasons = autoApproveHolds({
          ma, plan: planRow ? planFieldsOf(planRow) : null, progression: cfg.progression,
          aiAllowed: aiAllowed(c, persons.find((p) => p.id === c.personId) ?? null), draft: draftMarks(caseRuns), sources: sourcesOf(c.id),
        });
        if (reasons.length) {
          res.held.push({ id: ma.id, reasons });
          await hold(ctx, { contract, c, ma, month, reasons, task: tasks.find((t) => t.id === heldTaskId(ma.id)) ?? null });
          continue;
        }
        // Oförändrad länge nog? Den första körningen som ser versionen klara kontrollen skriver bara upp det; en senare godkänner när
        // samma version stått orörd i AUTO_APPROVE_STABLE_MINUTES (en halvskriven text som coachen just autosparat godkänns aldrig).
        const seenAt = firstSeenAt(seen, ma.id, ma.version);
        if (!stableSince(seenAt, now)) {
          res.pending.push(ma.id);
          if (seenAt == null) {
            await ctx.audit({
              action: AUTO_APPROVE_SEEN_ACTION, entity: "monthly_assessment", entityId: ma.id, contractId: contract.id,
              details: { caseId: c.id, caseIds: [c.id], month, version: ma.version, automatic: true },
            });
          }
          recheck(addMinutes(seenAt ?? now, AUTO_APPROVE_STABLE_MINUTES));
          continue;
        }
        // Exakt följderna av coachens godkännande (assessmentSave): de automatiska områdena som saknas fylls i, status, beslutet och
        // versionen – villkorat på versionen och statusen som lästes. Coachen sparade samtidigt: nästa körning.
        const areas = withAutoAreas(ma.areas, cfg.progression.areas);
        const counts = approvalCounts(areas, cfg.progression.areas, ma.prefill ?? {});
        const version = ma.version + 1;
        const done = await s.table("monthly_assessments").updateIf(ma.id, { version: ma.version, status: "draft" }, { areas, status: "approved", decidedBy: AUTO_APPROVER, decidedAt: now, version });
        if (!done) {
          res.conflicts++;
          continue;
        }
        res.approved.push(ma.id);
        // Revisionsloggen direkt när godkännandet är skrivet – också när rapporten eller uppgiften kastar (finally); de görs klart nästa
        // körning (finishApproved), men godkännandet loggas bara här.
        let reportId: string | null = null;
        let planId: string | null = null;
        try {
          // Planen godkänns med bedömningen, som när coachen godkänner på sidan (plan.status "approved"): progressionsunderlaget tar
          // målen ur godkända planer, och en ändring av startdatumet tar aldrig bort en godkänd plan.
          planId = await approvePlan(ctx, c.id, month);
          reportId = await reviewReport(ctx, c.id, month);
          await closeHeldTask(ctx, ma.id, "Godkänd automatiskt.");
        } finally {
          await ctx.audit({
            action: "assessment.auto_approved", entity: "monthly_assessment", entityId: ma.id, contractId: contract.id,
            details: { caseId: c.id, caseIds: [c.id], month, version, reportId, planId, workingDay: rule.workingDay, automatic: true, ...counts },
          });
        }
      } catch (e) {
        errors.push(e);
      }
    }
  }
  if (errors.length) throw errors[0];
  return res;
}

/**
 * Månadsrapporten för ärendet och månaden: från utkast till granskad (som coachens godkännande). Returnerar rapportens id om den
 * ändrades. Finns en levererad version är ett utkast en rättelse (Rätta) – den rörs aldrig.
 */
async function reviewReport(ctx: Ctx, caseId: string, month: MonthKey): Promise<string | null> {
  const reports = ctx.system.table("reports");
  const rows = await reports.list({ kind: "monthly", caseId, month });
  if (rows.some((r) => !!r.deliveredAt || r.status === "delivered" || r.status === "opened")) return null;
  const rep = rows.find((r) => r.status === "draft" && !r.superseded);
  if (!rep) return null;
  return (await reports.updateIf(rep.id, { status: "draft" }, { status: "reviewed" })) ? rep.id : null;
}

/**
 * Planen för ärendet och månaden: från utkast till godkänd (som coachens godkännande, där sidan skickar plan.status "approved").
 * Villkorat på utkast – en godkänd plan rörs inte, och ingen plan skapas. Returnerar planens id om den ändrades.
 */
async function approvePlan(ctx: Ctx, caseId: string, month: MonthKey): Promise<string | null> {
  const plans = ctx.system.table("monthly_plans");
  const plan = await plans.first({ caseId, month, status: "draft" });
  if (!plan) return null;
  return (await plans.updateIf(plan.id, { status: "draft" }, { status: "approved" })) ? plan.id : null;
}

/** Godkända bedömningar (automatiskt) vars plan eller rapport fortfarande är ett utkast eller vars uppgift står öppen – görs klart. */
async function finishApproved(ctx: Ctx, approved: readonly MonthlyAssessment[], month: MonthKey): Promise<void> {
  // Planerna som fortfarande är utkast för de automatiskt godkända (en läsning för alla).
  const auto = approved.filter((ma) => ma.decidedBy === AUTO_APPROVER);
  const draftPlans = auto.length ? await ctx.system.table("monthly_plans").list({ caseId: { in: auto.map((ma) => ma.caseId) }, month, status: "draft" }) : [];
  for (const ma of approved) {
    if (ma.decidedBy === AUTO_APPROVER) {
      if (draftPlans.some((p) => p.caseId === ma.caseId)) await approvePlan(ctx, ma.caseId, month);
      await reviewReport(ctx, ma.caseId, month);
    }
    await closeHeldTask(ctx, ma.id, ma.decidedBy === AUTO_APPROVER ? "Godkänd automatiskt." : "Godkänd av coachen.");
  }
}

/**
 * Stäng uppgiften "Månadsbedömningen … väntar på dig" när bedömningen är godkänd – automatiskt eller av coachen (assessmentSave).
 * ctx.system: uppgiften kan vara till en annan coach än den som godkänner, och policyn låter bara mottagaren klarmarkera.
 * doneBy är aktören (systemet eller coachen). Ingen uppgift eller redan klar: ingenting.
 */
export async function closeHeldTask(ctx: Ctx, assessmentId: string, note: string): Promise<boolean> {
  const id = heldTaskId(assessmentId);
  const tasks = ctx.system.table("tasks");
  const t = await tasks.get(id);
  if (!t || t.status !== "open") return false;
  return !!(await tasks.updateIf(id, { status: "open" }, { status: "done", doneAt: ctx.now(), doneBy: ctx.actor.userId, doneNote: note }));
}

/** Uppgiften till huvudcoachen och revisionsloggen när orsakerna är nya (se överst i filen). */
async function hold(ctx: Ctx, o: { contract: Contract; c: Case; ma: MonthlyAssessment; month: MonthKey; reasons: HoldReason[]; task: Task | null }): Promise<void> {
  const tasks = ctx.system.table("tasks");
  const id = heldTaskId(o.ma.id);
  const text = heldTaskText(o.month, o.reasons);
  // Huvudcoachen, annars avtalets intagsansvarige, annars samordnarna (rollen).
  const toId = o.c.leadCoachId ?? o.contract.intakeCoachId ?? null;
  const toRole = toId ? "coach" : "samordnare";
  let changed = false;
  if (!o.task) {
    try {
      await tasks.insert({
        id, toRole, toId, fromId: AUTO_APPROVER, createdAt: ctx.now(), status: "open", kind: HELD_TASK_KIND, caseIds: [o.c.id], text,
        deviationId: null, emailId: null, responseId: null, month: o.month, doneAt: null, doneBy: null, doneNote: null,
      });
      changed = true;
    } catch (e) {
      // En samtidig körning hann skapa uppgiften (samma fasta id) – den loggade också.
      if (!(e instanceof UniqueError)) throw e;
    }
  } else if (o.task.text !== text) {
    // Nya orsaker: uppgiften får den nya texten och står öppen igen. Samma orsaker i en uppgift som någon markerat klar (t.ex.
    // samordnaren i sin lista) öppnas aldrig igen.
    await tasks.update(id, { text, status: "open", toRole, toId, doneAt: null, doneBy: null, doneNote: null });
    changed = true;
  } else if (o.task.status === "open" && (o.task.toId !== toId || o.task.toRole !== toRole)) {
    // Ny huvudcoach: uppgiften följer med. Orsakerna är desamma – ingen ny loggrad.
    await tasks.update(id, { toRole, toId });
  }
  if (!changed) return;
  await ctx.audit({
    action: "assessment.auto_approve_held", entity: "monthly_assessment", entityId: o.ma.id, contractId: o.contract.id,
    details: { caseId: o.c.id, caseIds: [o.c.id], month: o.month, reasons: [...o.reasons], taskId: id, version: o.ma.version, automatic: true },
  });
}
