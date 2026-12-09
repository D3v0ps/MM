// Steg efter mappningen: Karims beslut 2026-12-09 i testdatat (påhittade uppgifter) – delmålen delas upp.
// Prototypens tillstånd, generatorerna, startlistan och delmålet för teknisk kompetensutveckling ändras inte, så slumpen och
// ordningen ligger kvar.
//
//   Katalogen   de 44 nya delmålen pg-c-bot-29 … 72 (SPLIT_PROGRESS_GOALS_2026_12_09 i src/core/progress-goals.ts – samma nummer,
//               id, områden, namn och punkter som supabase/manual/2026-12-delmal-uppdelning-botkyrka.sql), sist i sitt område i
//               listans ordning, inlagda av systemet 9 december. Befintliga delmål rörs inte. Inga ärenden har dem och inga
//               tillfällen eller återkommande aktiviteter tränar dem – de märks om i appen. Numret 28 är produktionens (ett
//               delmål i Beredskap, lagt in för hand 2026-12-01) och finns inte i testdatat.
// Revisionsloggen: en rad för katalogen (samma som den manuella filen) – bara antalet och beslutets datum, aldrig namnen.
import { SYSTEM_ACTOR } from "@/api/roles";
import { splitProgressGoals } from "@/core/progress-goals";
import type { Db } from "../schema";

const CONTRACT = "c-bot";
/** När delmålen lades in (Karims beslut 2026-12-09). */
export const DELMAL_SPLIT_AT = "2026-12-09T18:00";

export function applyDecisions20261209Delmal(db: Db): void {
  if (!db.contracts.some((c) => c.id === CONTRACT)) return;
  const rows = splitProgressGoals(CONTRACT, db.progress_goals, DELMAL_SPLIT_AT, SYSTEM_ACTOR.userId);
  if (rows.some((r) => db.progress_goals.some((g) => g.id === r.id))) return;
  db.progress_goals.push(...rows);
  db.audit_log.push({
    id: "log-delmal-uppdelning", occurredAt: DELMAL_SPLIT_AT, actorId: SYSTEM_ACTOR.userId, action: "progress_goal.catalog_extended", entity: "contract", entityId: CONTRACT,
    contractId: CONTRACT, details: { count: rows.length, decision: "2026-12-09" },
  });
}
