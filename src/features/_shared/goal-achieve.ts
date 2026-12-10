// Markera uppnått – samma kärna för delmal.uppnatt (fliken Delmål och punkterna under Progression och resultat) och för
// anteckningens Uppnådda delmål (arenden.noteSave, Karims beslut 2026-12-09: "AI borde kunna läsa av anteckningar och koppla
// aktiviteter till progression annars blir det dubbel registrering." – steg 0, utan AI). Bara för hanterare, aldrig för skärmar.
//
//   caseAndGoal           ärendet och delmålet via behörigheten (ctx.repo) – den som arbetar i ärendet (canEditCase)
//   achieveGoal           ett delmål blir Uppnått: källan manual, i eget namn, dagen och underlaget prövade, loggat med id:n
//                         (case_progress_goal.achieved – aldrig delmålets namn). Bara en människa – AI sätter aldrig något.
//   proposeAfterGoals     förslaget om Progression och resultat för ärendet (ensureBonusClaims, med bonus.autoSubmit skickat) –
//                         en gång efter delmålen. Bästa försök: delmålen är redan sparade.
//   achieveGoalsFromNote  anteckningens Uppnådda delmål: varje valt delmål med anteckningen som underlag och anteckningens dag,
//                         samma behörighet som Markera uppnått. Ett delmål som inte kan markeras stoppar aldrig anteckningen –
//                         svaret säger varför i klartext. Kastar aldrig: anteckningen är redan sparad.
import type { Ctx } from "@/api/server";
import { hidesCommercial } from "@/api/tester-access";
import { achievedOnProblem, caseGoalId, stepItemsOf } from "@/core/progress-goals";
import { dayOf, type LocalDate } from "@/core/time";
import { uniq } from "@/core/util";
import { UniqueError } from "@/data/repo";
import type { Case, CaseProgressGoal, ProgressEvidenceKind, ProgressGoal } from "@/data/schema";
import { ensureBonusClaims } from "../bonus/ensure";
import { GOAL_SETTERS, type NoteGoalsOutcome } from "../delmal/api";
import { canEditCase } from "./context";
import { GOALS_STARTED } from "./progress-goals";

const CASE_NOT_FOUND = "Ärendet finns inte, eller så har du inte behörighet att se det.";
const NO_EDIT = "Du kan inte ändra delmålen i det här ärendet.";
const ALREADY = "Delmålet är redan uppnått. Ladda om sidan.";

export type GoalInCase = { c: Case; g: ProgressGoal; row: CaseProgressGoal | null };
export type AchieveInput = { achievedOn: LocalDate; evidence: { kind: ProgressEvidenceKind; id: string } | null };
export type AchieveFail = { error: "wrong_status" | "date" | "inactive" | "evidence" | "already"; text: string };

/** Ärendet och delmålet för Uppnått och Ångra – via behörigheten. */
export async function caseAndGoal(ctx: Ctx, caseId: string, goalId: string): Promise<GoalInCase | { error: "not_found" | "forbidden"; text: string }> {
  const c = await ctx.repo.table("cases").get(caseId);
  if (!c) return { error: "not_found", text: CASE_NOT_FOUND };
  if (!(await canEditCase(ctx, c))) return { error: "forbidden", text: NO_EDIT };
  const g = await ctx.repo.table("progress_goals").get(goalId);
  if (!g || g.contractId !== c.contractId) return { error: "not_found", text: "Delmålet finns inte i ärendets avtal. Ladda om sidan." };
  const row = await ctx.repo.table("case_progress_goals").first({ caseId: c.id, goalId: g.id });
  return { c, g, row };
}

const isUnique = (e: unknown): boolean => e instanceof UniqueError || (e as { code?: unknown } | null)?.code === "23505";

/**
 * Ett delmål blir Uppnått (källan manual, i eget namn) – via behörigheten (ctx.repo). null = sparat och loggat, annars felet. Rollen
 * och åtkomsten att arbeta i ärendet prövar anroparen (GOAL_SETTERS och canEditCase).
 */
export async function achieveGoal(ctx: Ctx, { c, g, row }: GoalInCase, input: AchieveInput): Promise<AchieveFail | null> {
  if (!GOALS_STARTED.includes(c.status) || !c.startDate) return { error: "wrong_status", text: "Delmål kan markeras när insatsen har startat." };
  if (row?.status === "achieved") return { error: "already", text: ALREADY };
  // Ett nytt läge för ett inaktiverat delmål sätts inte – ett som redan tränas kan fortfarande bli uppnått.
  if (!g.active && !row) return { error: "inactive", text: "Delmålet är inaktiverat och kan inte markeras." };
  const dateProblem = achievedOnProblem(input.achievedOn, c.startDate, dayOf(ctx.now()));
  if (dateProblem) return { error: "date", text: dateProblem };
  // Underlaget hör till ärendet (samma kontroll som databasen, 0043) – läst via behörigheten.
  const ev = input.evidence;
  if (ev) {
    const e = ev.kind === "activity" ? await ctx.repo.table("activities").get(ev.id)
      : ev.kind === "check_in" ? await ctx.repo.table("check_ins").get(ev.id)
        : await ctx.repo.table("case_notes").get(ev.id);
    if (!e || e.caseId !== c.id) return { error: "evidence", text: "Underlaget finns inte i ärendet. Ladda om sidan." };
  }
  const patch = {
    status: "achieved" as const, source: "manual" as const, achievedOn: input.achievedOn, evidenceKind: ev?.kind ?? null, evidenceId: ev?.id ?? null,
    setBy: ctx.actor.userId, setAt: ctx.now(),
  };
  const table = ctx.repo.table("case_progress_goals");
  // Från Tränar med ett villkor på läget: två som markerar samtidigt går inte båda igenom (den andra får "already").
  const fromTraining = (id: string) => table.updateIf(id, { status: "training" }, patch);
  let from: "none" | "training" = row ? "training" : "none";
  let wasAuto = row?.source === "auto";
  if (row) {
    if (!(await fromTraining(row.id))) return { error: "already", text: ALREADY };
  } else {
    try {
      await table.insert({ id: caseGoalId(c.id, g.id), caseId: c.id, contractId: c.contractId, goalId: g.id, ...patch });
    } catch (e) {
      // Tränar sattes automatiskt under tiden (närvaron): raden finns – den blir uppnådd.
      if (!isUnique(e)) throw e;
      const again = await table.first({ caseId: c.id, goalId: g.id });
      if (!again) throw e;
      from = "training";
      wasAuto = again.source === "auto";
      if (!(await fromTraining(again.id))) return { error: "already", text: ALREADY };
    }
  }
  await ctx.audit({
    action: "case_progress_goal.achieved", entity: "case_progress_goal", entityId: caseGoalId(c.id, g.id), contractId: c.contractId,
    details: { caseId: c.id, goalId: g.id, achievedOn: input.achievedOn, from, ...(wasAuto ? { wasAuto: true } : {}), ...(ev ? { evidenceKind: ev.kind, evidenceId: ev.id } : {}) },
  });
  return null;
}

/**
 * Ett delmål som räknas mot steg 1–2 kan göra en punkt uppfylld: förslaget om Progression och resultat prövas direkt för ärendet
 * (samma regler som jobbet, ingen AI) – en gång, också när flera delmål markerades. Med bonus.autoSubmit (Karims beslut 2026-12-03, G)
 * skickar systemet ett förslag som har allt – sent är stegen som skickades nu. Bästa försök: delmålen är redan sparade.
 */
export async function proposeAfterGoals(ctx: Ctx, c: Pick<Case, "id">, goals: readonly Pick<ProgressGoal, "stepItems">[]): Promise<{ suggested: number; sent: number[] }> {
  const counts = goals.some((g) => g.stepItems.some((it) => stepItemsOf(1).includes(it) || stepItemsOf(2).includes(it)));
  if (!counts) return { suggested: 0, sent: [] };
  try {
    const r = await ensureBonusClaims(ctx, { floor: null, caseIds: [c.id] });
    // Progression och resultat är ett ekonomiskt villkor: en begränsad testare får inget besked om förslagen (samma som bonus.kort).
    if (hidesCommercial(ctx.actor)) return { suggested: 0, sent: [] };
    const sentIds = new Set(r.submitted.map((x) => x.id));
    return {
      suggested: r.created.filter((x) => !sentIds.has(x.id)).length,
      sent: r.submitted.filter((x) => x.caseId === c.id).map((x) => x.step).sort((a, b) => a - b),
    };
  } catch (e) {
    console.error("delmålen: förslaget om progression och resultat kunde inte prövas", errorCode(e));
    return { suggested: 0, sent: [] };
  }
}

const errorCode = (e: unknown): string => {
  const x = e as { code?: unknown; name?: unknown } | null;
  return typeof x?.code === "string" && x.code ? x.code : typeof x?.name === "string" && x.name ? x.name : "error";
};

/** Står delmålet som Uppnått med anteckningen som underlag? Efter ett fel i achieveGoal – false också när läsningen misslyckas. */
async function achievedByNote(ctx: Ctx, c: Case, g: ProgressGoal, noteId: string): Promise<boolean> {
  try {
    const now = await ctx.repo.table("case_progress_goals").first({ caseId: c.id, goalId: g.id });
    return now?.status === "achieved" && now.evidenceKind === "case_note" && now.evidenceId === noteId;
  } catch (e) {
    console.error("delmålen: läget kunde inte läsas efter ett fel", errorCode(e));
    return false;
  }
}

/** Beskedet i anteckningen – kortare än på fliken Delmål (där står "Ladda om sidan."). */
const NOTE_TEXT: Record<AchieveFail["error"], string | null> = {
  wrong_status: "Delmål kan markeras när insatsen har startat.",
  already: "Delmålet är redan uppnått.",
  inactive: "Delmålet är inaktiverat.",
  date: null, // achievedOnProblem: "Datumet kan inte vara före startdatumet 11 dec 2026."
  evidence: "Anteckningen kunde inte användas som underlag.",
};
const NOT_SAVED = "Delmålet kunde inte sparas. Markera det på fliken Delmål.";

/**
 * Anteckningens Uppnådda delmål (Karims beslut 2026-12-09, steg 0 – coachen väljer, ingen AI): efter att anteckningen sparats blir
 * varje valt delmål Uppnått med samma kärna som Markera uppnått – källan manual, i eget namn, anteckningen som underlag och
 * anteckningens dag – och förslaget om Progression och resultat prövas en gång för ärendet. Samma behörighet som Markera uppnått:
 * rollerna GOAL_SETTERS och åtkomsten att arbeta i ärendet. Kastar aldrig – anteckningen är redan sparad; det som inte gick står i
 * failed med texten till coachen (delmålets namn bara i svaret, aldrig i loggen).
 */
export async function achieveGoalsFromNote(ctx: Ctx, c: Case, note: { id: string; occurredOn: LocalDate }, goalIds: readonly string[]): Promise<NoteGoalsOutcome> {
  const ids = uniq(goalIds);
  const out: NoteGoalsOutcome = { achieved: [], failed: [], suggested: 0, sent: [] };
  const labels = new Map<string, string>();
  const failRest = (text: string) => {
    const done = new Set([...out.achieved, ...out.failed.map((f) => f.goalId)]);
    for (const id of ids) if (!done.has(id)) out.failed.push({ goalId: id, label: labels.get(id) ?? null, text });
  };
  try {
    // Katalogen via behörigheten (Miljonbemanning i avtalet utom ekonomen) – namnen bara till svaret.
    const goals = ids.length ? await ctx.repo.table("progress_goals").list({ id: { in: ids } }) : [];
    for (const g of goals) labels.set(g.id, g.label);
    if (!(GOAL_SETTERS.includes(ctx.actor.role) && (await canEditCase(ctx, c)))) {
      failRest(NO_EDIT);
      return out;
    }
    const byId = new Map(goals.map((g) => [g.id, g]));
    const achieved: ProgressGoal[] = [];
    for (const id of ids) {
      const g = byId.get(id);
      if (!g || g.contractId !== c.contractId) {
        out.failed.push({ goalId: id, label: g?.label ?? null, text: "Delmålet finns inte i ärendets avtal." });
        continue;
      }
      try {
        const row = await ctx.repo.table("case_progress_goals").first({ caseId: c.id, goalId: g.id });
        const f = await achieveGoal(ctx, { c, g, row }, { achievedOn: note.occurredOn, evidence: { kind: "case_note", id: note.id } });
        if (f) out.failed.push({ goalId: g.id, label: g.label, text: NOTE_TEXT[f.error] ?? f.text });
        else {
          out.achieved.push(g.id);
          achieved.push(g);
        }
      } catch (e) {
        // Databasen nekade raden (till exempel ett delmål som inaktiverats under tiden) – de andra delmålen prövas ändå.
        console.error("delmålen: ett delmål i anteckningen kunde inte markeras", errorCode(e));
        // Felet kan ha kommit efter att raden sparats (till exempel loggraden): står delmålet nu som Uppnått med anteckningen som
        // underlag är det uppnått – och räknas med i förslaget. Läsningen har ett eget försök, så att de andra delmålen prövas.
        if (await achievedByNote(ctx, c, g, note.id)) {
          out.achieved.push(g.id);
          achieved.push(g);
        } else out.failed.push({ goalId: g.id, label: g.label, text: NOT_SAVED });
      }
    }
    const b = await proposeAfterGoals(ctx, c, achieved);
    out.suggested = b.suggested;
    out.sent = b.sent;
  } catch (e) {
    console.error("delmålen: delmålen i anteckningen kunde inte markeras", errorCode(e));
    failRest(NOT_SAVED);
  }
  return out;
}
