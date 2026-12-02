// Delmål för progressionerna (Karims beslut 2026-11-11, 0043): det som flera områden delar – bara för hanterare och jobb, aldrig
// för skärmar. Reglerna finns i src/core/progress-goals.ts (rena funktioner med tester).
//
//   trainFromAttendance  systemsteget Tränar automatiskt: efter att närvaro registrerats (coachen, Markera alla, den automatiska
//                        närvaron) eller delmålen på ett tillfälle ändrats. ctx.system (motsvarar service role – källan auto skrivs
//                        bara av servern). Idempotent: ett delmål som redan tränas eller är uppnått rörs aldrig, och raden har ett
//                        fast id (ärendet och delmålet) och en unik nyckel – två samtidiga körningar skriver aldrig två. En loggrad
//                        per avtal och körning med bara id:n. Bästa försök: närvaron är redan sparad när steget körs – ett fel här
//                        stoppar aldrig coachen (bara felets kod loggas, som för månadsbedömningens förifyllnad). En rad som
//                        databasen nekar (23505 eller 23514, till exempel ett delmål som inaktiverats under tiden) hoppas över –
//                        resten skrivs ändå. Inte heller loggraden kastar.
//   goalTagsCheck        prövar delmålen som ska stå på ett tillfälle (avtalet, aktiva, inga dubbletter) – samma regel som
//                        triggrarna i 0043.
//   ownGoalTags          delmålen på deltagarens egna tillfällen (activity_progress_goals – inte på activities, som kommunen och
//   setOwnGoalTags       ekonomen läser): läsa per tillfälle och skriva via behörigheten (ctx.repo, i eget namn).
//   syncStartGoals       systemsteget Uppnått automatiskt när insatsen startar (Karims beslut 2026-12-02): avtalets delmål vid
//   achieveStartGoals    start (progression.goalsAchievedAtStart) blir Uppnått med källan auto och startdatumet, och raderna följer
//   ensureStartGoals     en ändring av startdatumet. Se längre ned.
import type { Ctx } from "@/api/server";
import { SYSTEM_ACTOR } from "@/api/roles";
import { goalsAchievedAtStart, isOperational, progressionAreas, type OperationalConfig } from "@/core/config";
import { caseGoalId, goalTagsProblem, shownCaseGoals, sortGoals, startGoalPlan, stepItemsOf, trainingRowsToAdd, type StartGoalSkip } from "@/core/progress-goals";
import { addDays, dayOf, type LocalDate } from "@/core/time";
import { uniq } from "@/core/util";
import { PolicyError, UniqueError } from "@/data/repo";
import { PROGRESS_GOAL_TAGS_MAX, type Activity, type AppRepo, type Case, type CaseProgressGoal, type ProgressGoal } from "@/data/schema";
import { ensureBonusClaims } from "../bonus/ensure";
import { GOAL_SETTERS, type GoalPickerArea } from "../delmal/api";
import { canEditCase } from "./context";

/**
 * Valet "Tränar delmål" i formulären: avtalets progressionsområden i avtalets ordning med delmålen (aktiva och inaktiverade – de
 * inaktiverade visas bara när de redan står på tillfället). Läser via repot som anroparen ger (ctx.repo – behörigheten).
 */
export async function goalPickerAreas(repo: AppRepo, contractId: string): Promise<GoalPickerArea[]> {
  const contract = await repo.table("contracts").get(contractId);
  if (!contract || !isOperational(contract.config)) return [];
  const areas = progressionAreas(contract.config);
  const goals = sortGoals(await repo.table("progress_goals").list({ contractId }), areas.map((a) => a.key));
  return areas
    .map((a) => ({ key: a.key, label: a.label, goals: goals.filter((g) => g.areaKey === a.key).map((g) => ({ id: g.id, label: g.label, active: g.active })) }))
    .filter((a) => a.goals.length);
}

/** Felets kod eller namn till loggen – aldrig meddelandet (det kan innehålla värden). */
const errorCode = (e: unknown): string => {
  const x = e as { code?: unknown; name?: unknown } | null;
  return typeof x?.code === "string" && x.code ? x.code : typeof x?.name === "string" && x.name ? x.name : "error";
};

/**
 * Har ärendet delmål att visa? Avgör om deltagarkortet har fliken Delmål (Karims beslut 2026-11-25) – samma urval som kortet
 * Delmål (shownCaseGoals). Läser via repot som anroparen ger (ctx.repo – behörigheten: kommunen och ekonomen läser inga delmål).
 */
export async function caseHasGoals(repo: AppRepo, c: Pick<Case, "id" | "contractId">, cfg: Pick<OperationalConfig, "progression">): Promise<boolean> {
  const [goals, rows] = await Promise.all([repo.table("progress_goals").list({ contractId: c.contractId }), repo.table("case_progress_goals").list({ caseId: c.id })]);
  return shownCaseGoals(goals, new Set(rows.map((r) => r.goalId)), progressionAreas(cfg).map((a) => a.key)).length > 0;
}

/** Statusar där delmålen kan markeras: insatsen har startat (också avslutad – ett intyg kan komma efteråt). */
export const GOALS_STARTED: readonly Case["status"][] = ["active", "paused", "closed"];
/**
 * Får aktören markera Uppnått och Ångra i ärendet? Samma svar på kortet Delmål (delmal.arende) och för punkterna i steg 1–2 under
 * Progression och resultat (bonus.kort, Karims beslut 2026-11-25): rollerna GOAL_SETTERS (coach, samordnare, avtalsansvarig),
 * insatsen har startat och aktören arbetar i ärendet med full åtkomst (canEditCase – personen läsbar via behörigheten). Chefen,
 * systemadministratören, teamet och den vilande rollen handledare läser bara.
 */
export async function canSetCaseGoals(ctx: Ctx, c: Pick<Case, "status" | "startDate" | "personId" | "leadCoachId" | "referrerId">): Promise<boolean> {
  return GOAL_SETTERS.includes(ctx.actor.role) && GOALS_STARTED.includes(c.status) && !!c.startDate && (await canEditCase(ctx, c));
}

/** Avtalets katalog (också inaktiva) via repot som anroparen ger – ctx.repo (behörigheten) eller ctx.system. */
export const goalsOfContract = (repo: AppRepo, contractId: string): Promise<ProgressGoal[]> => repo.table("progress_goals").list({ contractId });

/**
 * Delmålen som ska stå på ett tillfälle: null = godkänt, annars felet i klarspråk. Katalogen läses via ctx.repo – den som skapar
 * tillfället läser avtalets delmål (Miljonbemanning utom ekonomen).
 */
export async function goalTagsCheck(ctx: Ctx, contractId: string, next: readonly string[] | undefined, before: readonly string[] = []): Promise<string | null> {
  const ids = next ?? [];
  if (!ids.length) return null;
  const goals = await ctx.repo.table("progress_goals").list({ id: { in: uniq(ids) } });
  return goalTagsProblem(ids, before, goals, contractId, PROGRESS_GOAL_TAGS_MAX);
}

/**
 * Delmålen på deltagarens egna tillfällen (activity_progress_goals): tillfällets id → delmålen. Ett tillfälle utan rad har inga.
 * Läser via repot som anroparen ger – ctx.repo (full- eller teamåtkomst) eller ctx.system.
 */
export async function ownGoalTags(repo: AppRepo, activityIds: readonly string[]): Promise<Map<string, string[]>> {
  const ids = uniq(activityIds);
  if (!ids.length) return new Map();
  const rows = await repo.table("activity_progress_goals").list({ id: { in: ids } });
  return new Map(rows.map((r) => [r.id, r.goalIds]));
}

/**
 * Skriv delmålen på deltagarens eget tillfälle (efter goalTagsCheck): via behörigheten (ctx.repo), i eget namn. En tom lista på ett
 * tillfälle utan rad skriver ingenting. changed = något ändrades.
 */
export async function setOwnGoalTags(ctx: Ctx, a: Pick<Activity, "id" | "caseId">, goalIds: readonly string[]): Promise<boolean> {
  const table = ctx.repo.table("activity_progress_goals");
  const next = [...goalIds];
  const patch = { goalIds: next, updatedBy: ctx.actor.userId, updatedAt: ctx.now() };
  const cur = await table.get(a.id);
  if (cur) {
    if (JSON.stringify(cur.goalIds) === JSON.stringify(next)) return false;
    await table.update(a.id, patch);
    return true;
  }
  if (!next.length) return false;
  try {
    await table.insert({ id: a.id, caseId: a.caseId, ...patch });
  } catch (e) {
    // Någon hann skriva raden samtidigt: den skrivs över med det här valet.
    if (!(e instanceof UniqueError) && (e as { code?: unknown } | null)?.code !== "23505") throw e;
    await table.update(a.id, patch);
  }
  return true;
}

export type TrainingRun = { added: number; failed: boolean };

/**
 * Tränar automatiskt för tillfällena (se överst i filen). Bara närvaro som närvarande eller sen räknas, bara aktiva delmål i
 * ärendets avtal, och bara ärende och delmål som saknar läge. Returnerar antalet nya rader.
 */
export async function trainFromAttendance(ctx: Ctx, activityIds: readonly string[]): Promise<TrainingRun> {
  const ids = uniq(activityIds);
  if (!ids.length) return { added: 0, failed: false };
  const s = ctx.system;
  const written: { id: string; caseId: string; contractId: string; goalId: string; activityId: string }[] = [];
  try {
    const acts = await s.table("activities").list({ id: { in: ids } });
    const groupIds = uniq(acts.map((a) => a.groupActivityId).filter((x): x is string => !!x));
    const [groups, ownTags] = await Promise.all([
      groupIds.length ? s.table("group_activities").list({ id: { in: groupIds } }) : Promise.resolve([]),
      ownGoalTags(s, acts.filter((a) => !a.groupActivityId).map((a) => a.id)),
    ]);
    const tagIds = uniq([...[...ownTags.values()].flat(), ...groups.filter((g) => !g.cancelledAt).flatMap((g) => g.progressGoalIds ?? [])]);
    if (!tagIds.length) return { added: 0, failed: false };
    const caseIds = uniq(acts.map((a) => a.caseId));
    const [attendance, goals, cases, existing] = await Promise.all([
      s.table("attendance").list({ activityId: { in: acts.map((a) => a.id) } }),
      s.table("progress_goals").list({ id: { in: tagIds } }),
      s.table("cases").pick(["contractId"], { id: { in: caseIds } }),
      s.table("case_progress_goals").list({ caseId: { in: caseIds }, goalId: { in: tagIds } }),
    ]);
    const rows = trainingRowsToAdd({ activities: acts, ownTags, groupActivities: groups, attendance, goals, existing, contractOfCase: new Map(cases.map((c) => [c.id, c.contractId])) });
    const now = ctx.now();
    for (const r of rows) {
      const id = caseGoalId(r.caseId, r.goalId);
      try {
        await s.table("case_progress_goals").insert({
          id, caseId: r.caseId, contractId: r.contractId, goalId: r.goalId, status: "training", source: "auto", achievedOn: null, evidenceKind: "activity", evidenceId: r.activityId,
          setBy: SYSTEM_ACTOR.userId, setAt: now,
        });
      } catch (e) {
        // En coach eller en samtidig körning hann sätta ett läge (23505), eller raden stämmer inte längre – till exempel ett delmål
        // som inaktiverats under tiden (23514; minnet: PolicyError från kontrollen). Den raden hoppas över, resten skrivs.
        if (e instanceof UniqueError || e instanceof PolicyError || isCode(e, "23505") || isCode(e, "23514")) {
          if (!(e instanceof UniqueError) && !isCode(e, "23505")) console.error("delmålen: ett Tränar hoppades över", errorCode(e), id);
          continue;
        }
        throw e;
      }
      written.push({ id, ...r });
    }
  } catch (e) {
    console.error("delmålen: Tränar kunde inte registreras efter närvaron", errorCode(e));
    await logTraining(ctx, written);
    return { added: written.length, failed: true };
  }
  await logTraining(ctx, written);
  return { added: written.length, failed: false };
}

const isCode = (e: unknown, code: string): boolean => (e as { code?: unknown } | null)?.code === code;

/**
 * En loggrad per avtal: id:n på raderna, ärendena, delmålen och tillfällena – aldrig namn eller delmålens text. Kastar aldrig: raderna
 * är redan sparade och närvaron likaså – går loggraden inte att skriva loggas felets kod och radernas id:n.
 */
async function logTraining(ctx: Ctx, written: readonly { id: string; caseId: string; contractId: string; goalId: string; activityId: string }[]): Promise<void> {
  for (const contractId of uniq(written.map((w) => w.contractId)).sort()) {
    const mine = written.filter((w) => w.contractId === contractId);
    try {
      await ctx.audit({
        action: "case_progress_goal.training_auto", entity: "case_progress_goal", entityId: mine.length === 1 ? mine[0].id : null, contractId,
        details: {
          count: mine.length, ids: mine.map((w) => w.id), caseIds: uniq(mine.map((w) => w.caseId)).sort(), goalIds: uniq(mine.map((w) => w.goalId)).sort(),
          activityIds: uniq(mine.map((w) => w.activityId)).sort(), automatic: true,
        },
      });
    } catch (e) {
      console.error("delmålen: loggraden för Tränar kunde inte skrivas", errorCode(e), mine.map((w) => w.id).join(","));
    }
  }
}

// ================================================================ Uppnått automatiskt när insatsen startar (Karims beslut 2026-12-02)
// "Så fort vi har startat en deltagare, bocka i individuell plan och förbättrade handlingar direkt automatiskt. Det är det vi går
// igenom på det mötet." Avtalets delmål vid start (progression.goalsAchievedAtStart – id:n i katalogen) blir Uppnått med källan
// auto, dagen = ärendets startdatum (cases.start_date – första mötets dag) och systemet som den som satte (ctx.system, som Tränar
// automatiskt: databasens trigger 0043 tar bara emot källan auto från servern och prövar dagen bara för inloggade). Regeln är
// startGoalPlan i src/core/progress-goals.ts:
//   - ett delmål utan läge får en ny rad; Tränar (automatiskt eller av en människa) blir Uppnått; Uppnått – av en människa eller
//     automatiskt – rörs aldrig; ett id som inte finns i avtalet eller är inaktiverat hoppas över (bara id:t loggas).
//   - raderna som sattes vid start (Uppnått + källan auto – inget annat skriver det paret) flyttas till startdatumet när det ändras.
//     Ett delmål som coachen ändrat (Ångra: Tränar eller Inte påbörjat, i eget namn) flyttas aldrig och sätts aldrig igen.
//   - dagen för Uppnått ligger aldrig i framtiden (samma regel som databasen för inloggade och Markera uppnått): ligger
//     startdatumet efter i dag skjuts steget upp. Loggen får case_progress_goal.start_deferred, och ensureStartGoals (rapportjobbet
//     var tionde minut, minnesläget en gång per dag) gör det klart när dagen kommer. Rader som redan satts ligger kvar tills dess.
//   - avtalets delmål sätts en gång per ärende: när insatsen startar (eller en uppskjuten start blir av). Loggen
//     case_progress_goal.start_done säger att det är gjort – en ändring av startdatumet sätter dem aldrig igen. Ärenden som startade
//     före beslutet har ingen rad om uppskjuten start och får aldrig delmålen i efterhand av koden (docs/DRIFT.md och
//     supabase/manual/2026-12-delmal-vid-start-botkyrka.sql).
//   - ett avbrutet steg görs klart av jobbet: Starta insatsen skriver case_progress_goal.start_pending innan ärendet startas
//     (markStartGoalsPending) och steget självt innan det sätter något. Tills start_done finns är delmålen skyldiga ärendet, och
//     ensureStartGoals gör klart det som fattas – ett fel mitt i steget, eller ett avbrott mellan starten och steget, lämnar
//     aldrig ärendet halvklart utan att något gör det klart.
// Loggen: en rad case_progress_goal.achieved per satt delmål (caseId, goalId, achievedOn, source auto, reason start, from) och en
// rad case_progress_goal.moved per flyttad rad – bara id:n och datum, aldrig delmålets namn. Ett delmål som räknas mot steg 1–2
// prövar förslaget om Progression och resultat direkt (ensureBonusClaims – bara ett förslag; inget skickas, godkänns eller
// faktureras). Starta insatsen kör steget som bästa försök (startStartGoals – insatsen är redan startad), Ändra startdatum i sin
// städning (finishStartChange – ett fel gör ändringen ofullständig, och den görs klar igen).

/**
 * Loggens händelser på ärendet (entity case): avtalets delmål ska sättas (insatsen startar – skrivs innan något sätts), steget är
 * uppskjutet till startdatumet, och avtalets delmål är satta.
 */
export const START_GOALS_PENDING = "case_progress_goal.start_pending";
export const START_GOALS_DEFERRED = "case_progress_goal.start_deferred";
export const START_GOALS_DONE = "case_progress_goal.start_done";
/** Så långt bakåt (dagar från i dag) ensureStartGoals letar efter ärenden vars startdatum har kommit. */
export const START_GOALS_LOOKBACK_DAYS = 30;

export type StartGoalsRun = {
  /** off = inget att göra (inte startad eller inga delmål), deferred = startdatumet är efter i dag, done = gjort. */
  state: "off" | "deferred" | "done";
  /** Delmål som blev Uppnått nu (nya rader och Tränar som blev Uppnått). */
  achieved: string[];
  /** Delmål vars rad flyttades till startdatumet. */
  moved: string[];
  /** Delmål som redan var uppnådda. */
  kept: string[];
  skipped: StartGoalSkip[];
};
const OFF: StartGoalsRun = { state: "off", achieved: [], moved: [], kept: [], skipped: [] };

/** Loggens rader om steget för ärendena (ctx.system – bara id:n och datum). */
async function startGoalLogs(ctx: Ctx, caseIds: readonly string[]) {
  if (!caseIds.length) return [];
  return ctx.system.table("audit_log").list({ entity: "case", entityId: { in: [...caseIds] }, action: { in: [START_GOALS_PENDING, START_GOALS_DEFERRED, START_GOALS_DONE] } });
}
/** Väntar en start på steget: Starta insatsen har markerat det (start_pending) eller skjutit upp det till startdatumet (start_deferred). */
const isStartMarker = (action: string): boolean => action === START_GOALS_PENDING || action === START_GOALS_DEFERRED;
/** Är avtalets delmål skyldiga ärendet: insatsen startar nu (start) eller en start väntar på steget – och de är inte satta än. */
const owedFor = (caseId: string, logs: readonly { entityId: string | null; action: string }[], start: boolean): boolean =>
  !logs.some((l) => l.entityId === caseId && l.action === START_GOALS_DONE) && (start || logs.some((l) => l.entityId === caseId && isStartMarker(l.action)));

/** Avtalets delmål vid start (tom lista = steget är avstängt i avtalet). */
async function configuredStartGoals(ctx: Ctx, contractId: string): Promise<readonly string[]> {
  const contract = await ctx.system.table("contracts").get(contractId);
  return contract && isOperational(contract.config) ? goalsAchievedAtStart(contract.config) : [];
}

/**
 * Starta insatsen (arenden.caseStart), innan ärendet ändras: avtalets delmål vid start är skyldiga ärendet
 * (case_progress_goal.start_pending, bara ärendets id och startdatumet). Avbryts något mellan starten och steget gör jobbet steget
 * klart (ensureStartGoals). En markering på ett ärende som sedan inte startar gör ingenting – steget och jobbet kräver en startad
 * insats. Bara när avtalet har delmål vid start och steget inte redan är gjort. Bästa försök: kastar aldrig (steget i
 * syncStartGoals skriver markeringen igen om den saknas).
 */
export async function markStartGoalsPending(ctx: Ctx, c: Pick<Case, "id" | "contractId">, startDate: LocalDate): Promise<void> {
  try {
    if (!(await configuredStartGoals(ctx, c.contractId)).length) return;
    const logs = await startGoalLogs(ctx, [c.id]);
    if (logs.some((l) => l.action === START_GOALS_DONE || (l.action === START_GOALS_PENDING && l.details?.startDate === startDate))) return;
    await ctx.audit({ action: START_GOALS_PENDING, entity: "case", entityId: c.id, contractId: c.contractId, details: { caseId: c.id, startDate } });
  } catch (e) {
    console.error("delmålen vid start: kunde inte markeras före starten", errorCode(e), c.id);
  }
}

/**
 * Steget för ett ärende (se ovan). start = insatsen startar nu (arenden.caseStart). Kastar vid fel – anroparen avgör: Starta
 * insatsen tar bästa försök (startStartGoals), Ändra startdatum och jobbet låter ett fel göra om steget. Idempotent.
 */
export async function syncStartGoals(ctx: Ctx, caseId: string, opts: { start?: boolean } = {}): Promise<StartGoalsRun> {
  const s = ctx.system;
  const c = await s.table("cases").get(caseId);
  if (!c || !c.startDate || (c.status !== "active" && c.status !== "paused")) return OFF;
  const configured = await configuredStartGoals(ctx, c.contractId);
  const [logs, rows] = await Promise.all([startGoalLogs(ctx, [c.id]), s.table("case_progress_goals").list({ caseId: c.id })]);
  const owed = owedFor(c.id, logs, !!opts.start) && configured.length > 0;
  const start = c.startDate;
  if (start > dayOf(ctx.now())) {
    // Dagen för Uppnått ligger aldrig i framtiden: steget väntar till startdatumet. En loggrad per startdatum räcker.
    const waiting = owed || rows.some((r) => r.status === "achieved" && r.source === "auto" && r.achievedOn !== start);
    if (!waiting) return OFF;
    if (!logs.some((l) => l.action === START_GOALS_DEFERRED && l.details?.startDate === start)) {
      await ctx.audit({ action: START_GOALS_DEFERRED, entity: "case", entityId: c.id, contractId: c.contractId, details: { caseId: c.id, startDate: start } });
    }
    return { ...OFF, state: "deferred" };
  }
  if (owed && opts.start && !logs.some((l) => isStartMarker(l.action))) {
    // Insatsen startar och markeringen från Starta insatsen saknas: den skrivs innan något sätts, så att jobbet gör klart ett steg
    // som avbryts här (ett fel på en av raderna, ett avbrott) – tills start_done finns.
    await ctx.audit({ action: START_GOALS_PENDING, entity: "case", entityId: c.id, contractId: c.contractId, details: { caseId: c.id, startDate: start } });
  }
  const goals = owed ? await s.table("progress_goals").list({ contractId: c.contractId }) : [];
  const plan = startGoalPlan({ configured, goals, rows, contractId: c.contractId, startDate: start, apply: owed });
  const run: StartGoalsRun = { state: "done", achieved: [], moved: [], kept: [...plan.kept], skipped: [...plan.skipped] };
  const table = s.table("case_progress_goals");
  const now = ctx.now();
  // 1. Raderna som sattes vid start följer startdatumet – villkorat på läget, så att coachens samtidiga Ångra vinner.
  for (const m of plan.move) {
    if (!(await table.updateIf(m.id, { status: "achieved", source: "auto", achievedOn: m.from }, { achievedOn: start, setAt: now }))) continue;
    run.moved.push(m.goalId);
    await ctx.audit({
      action: "case_progress_goal.moved", entity: "case_progress_goal", entityId: m.id, contractId: c.contractId,
      details: { caseId: c.id, goalId: m.goalId, previousOn: m.from, achievedOn: start, source: "auto", reason: "start_date" },
    });
  }
  if (!owed) return run.moved.length ? run : OFF;
  // 2. Avtalets delmål – en gång per ärende.
  const patch = { status: "achieved" as const, source: "auto" as const, achievedOn: start, evidenceKind: null, evidenceId: null, setBy: SYSTEM_ACTOR.userId, setAt: now };
  const achieve = async (goalId: string, from: "none" | "training") => {
    run.achieved.push(goalId);
    await ctx.audit({
      action: "case_progress_goal.achieved", entity: "case_progress_goal", entityId: caseGoalId(c.id, goalId), contractId: c.contractId,
      details: { caseId: c.id, goalId, achievedOn: start, source: "auto", reason: "start", from },
    });
  };
  /** Tränar → Uppnått, villkorat på läget: en människa som hann markera Uppnått samtidigt vinner (raden räknas som redan uppnådd). */
  const upgrade = async (row: Pick<CaseProgressGoal, "id" | "goalId">) => {
    if (await table.updateIf(row.id, { status: "training" }, patch)) await achieve(row.goalId, "training");
    else run.kept.push(row.goalId);
  };
  for (const u of plan.upgrade) await upgrade(u);
  for (const goalId of plan.insert) {
    try {
      await table.insert({ id: caseGoalId(c.id, goalId), caseId: c.id, contractId: c.contractId, goalId, ...patch });
    } catch (e) {
      if (e instanceof UniqueError || isCode(e, "23505")) {
        // Tränar eller Uppnått hann sättas under tiden (närvaron, en coach): raden finns.
        const again = await table.first({ caseId: c.id, goalId });
        if (again?.status === "training") await upgrade(again);
        else run.kept.push(goalId);
        continue;
      }
      if (e instanceof PolicyError || isCode(e, "23514")) {
        // Raden stämmer inte längre – till exempel ett delmål som inaktiverades under tiden. Bara id:t loggas.
        run.skipped.push({ goalId, why: "inactive" });
        continue;
      }
      throw e;
    }
    await achieve(goalId, "none");
  }
  if (run.skipped.length) console.error("delmålen vid start: id som inte kunde sättas hoppades över", run.skipped.map((x) => `${x.goalId}:${x.why}`).join(","), c.id);
  await ctx.audit({
    action: START_GOALS_DONE, entity: "case", entityId: c.id, contractId: c.contractId,
    details: {
      caseId: c.id, startDate: start, goalIds: [...run.achieved].sort(), ...(run.kept.length ? { keptGoalIds: uniq(run.kept).sort() } : {}),
      ...(run.skipped.length ? { skippedGoalIds: run.skipped.map((x) => x.goalId).sort() } : {}), automatic: true,
    },
  });
  // Ett delmål som räknas mot steg 1–2 kan göra en punkt uppfylld: förslaget prövas direkt för ärendet (samma regler som jobbet –
  // bara ett förslag, en människa granskar och skickar alltid; inget skickas, godkänns eller faktureras). Bästa försök.
  const counting = goals.filter((g) => run.achieved.includes(g.id) && g.stepItems.some((it) => stepItemsOf(1).includes(it) || stepItemsOf(2).includes(it)));
  if (counting.length) {
    try {
      await ensureBonusClaims(ctx, { floor: null, caseIds: [c.id] });
    } catch (e) {
      console.error("delmålen vid start: förslaget om progression och resultat kunde inte prövas", errorCode(e), c.id);
    }
  }
  return run;
}

/**
 * Starta insatsen (arenden.caseStart): steget som bästa försök – insatsen är redan startad och sparad, så ett fel här stoppar aldrig
 * coachen. Bara felets kod och ärendets id loggas. Ett avbrutet steg görs klart av jobbet (ensureStartGoals, inom tio minuter):
 * markeringen start_pending finns kvar tills start_done skrivs.
 */
export async function startStartGoals(ctx: Ctx, caseId: string): Promise<StartGoalsRun | null> {
  try {
    return await syncStartGoals(ctx, caseId, { start: true });
  } catch (e) {
    console.error("delmålen vid start: kunde inte sättas", errorCode(e), caseId);
    return null;
  }
}

/**
 * Jobbet (report_schedule och minnesläget): ärenden vars startdatum har kommit (högst START_GOALS_LOOKBACK_DAYS dagar sedan) och som
 * väntar på steget – en start som inte gjorts klar eller en uppskjuten start (case_progress_goal.start_pending eller
 * start_deferred utan start_done) eller rader som sattes vid start och
 * inte står på startdatumet (startdatumet ändrades till en dag efter dåvarande i dag). Ett fel i ett ärende stoppar inte de andra;
 * det första kastas sist (jobbet sparar felorsaken). Returnerar antalet ärenden där något ändrades.
 */
export async function ensureStartGoals(ctx: Ctx): Promise<number> {
  const s = ctx.system;
  const today: LocalDate = dayOf(ctx.now());
  const cases = await s.table("cases").pick(["startDate", "status"], { status: { in: ["active", "paused"] }, startDate: { gte: addDays(today, -START_GOALS_LOOKBACK_DAYS), lte: today } });
  if (!cases.length) return 0;
  const ids = cases.map((c) => c.id);
  const [logs, autoRows] = await Promise.all([
    startGoalLogs(ctx, ids),
    s.table("case_progress_goals").pick(["caseId", "achievedOn"], { caseId: { in: ids }, status: "achieved", source: "auto" }),
  ]);
  const due = cases.filter((c) => owedFor(c.id, logs, false) || autoRows.some((r) => r.caseId === c.id && r.achievedOn !== c.startDate));
  let changed = 0;
  let first: unknown = null;
  for (const c of [...due].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    try {
      const run = await syncStartGoals(ctx, c.id);
      if (run.achieved.length || run.moved.length) changed++;
    } catch (e) {
      first ??= e;
    }
  }
  if (first) throw first;
  return changed;
}
