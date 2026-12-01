// Steg efter mappningen: Karims beslut 2026-12-01 i testdatat (påhittade uppgifter) – teknisk kompetens är en punkt i steg 2.
// Prototypens tillstånd, generatorerna och startlistan (decisions-2026-11-11-delmal.ts) ändras inte, så slumpen och ordningen ligger
// kvar.
//
//   Katalogen   delmålet pg-c-bot-27 "Genomfört teknisk kompetensutveckling" (Digital självständighet, sist i området) som det ser
//               ut i produktionen efter supabase/manual/2026-12-teknisk-kompetens-botkyrka.sql: lagt till 1 december utan punkter
//               och sedan satt att räknas mot teknisk_kompetens ("Genomförd teknisk kompetensutveckling", steg 2). Inga ärenden har
//               det uppnått – coachen kan kryssa i punkten under Progression och resultat.
// Revisionsloggen: raden när punkten sattes (samma som den manuella filen) – bara id:t, fälten, punkten och beslutets datum.
import { SYSTEM_ACTOR } from "@/api/roles";
import type { Db } from "../schema";

const CONTRACT = "c-bot";
/** Delmålet i produktionen (samma id). */
export const TEKNISK_KOMPETENS_GOAL_ID = "pg-c-bot-27";
const CREATED_AT = "2026-12-01T09:00";
const UPDATED_AT = "2026-12-01T12:00";

export function applyDecisions20261201(db: Db): void {
  if (!db.contracts.some((c) => c.id === CONTRACT) || db.progress_goals.some((g) => g.id === TEKNISK_KOMPETENS_GOAL_ID)) return;
  const area = "digital_sjalvstandighet";
  const last = Math.max(0, ...db.progress_goals.filter((g) => g.contractId === CONTRACT && g.areaKey === area).map((g) => g.sortOrder));
  db.progress_goals.push({
    id: TEKNISK_KOMPETENS_GOAL_ID, contractId: CONTRACT, areaKey: area, label: "Genomfört teknisk kompetensutveckling", sortOrder: last + 10, active: true,
    stepItems: ["teknisk_kompetens"], createdBy: SYSTEM_ACTOR.userId, createdAt: CREATED_AT, updatedBy: SYSTEM_ACTOR.userId, updatedAt: UPDATED_AT,
  });
  db.audit_log.push({
    id: `log-${TEKNISK_KOMPETENS_GOAL_ID}-steg2`, occurredAt: UPDATED_AT, actorId: SYSTEM_ACTOR.userId, action: "progress_goal.updated", entity: "progress_goal",
    entityId: TEKNISK_KOMPETENS_GOAL_ID, contractId: CONTRACT, details: { fields: ["stepItems"], stepItems: ["teknisk_kompetens"], decision: "2026-12-01" },
  });
}
