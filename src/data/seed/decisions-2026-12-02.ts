// Steg efter mappningen: Karims beslut 2026-12-02 (kommunens vy och enhetschef) i testdatat. Bara påhittade uppgifter.
//
//   Kommunens enhetschef   Sanna Holm (k-sanna, påhittad) har rollen kommun_enhetschef i Botkyrkaavtalet. Hon ser alla
//                          handläggares beställningar i portalen och kan välja att se portalen som en av dem. Hon har inga egna
//                          beställningar i testdatat – de hon gör i prototypen blir hennes egna (där kan hon skriva och besluta).
//                          Rollen ges bara av Miljonbemanning (systemadministratören i Användare och roller), aldrig av
//                          självregistreringen.
import type { Db } from "../schema";
import { ORG_BOTKYRKA } from "./map";

/** Testpersonen Kommunens enhetschef (påhittad). */
export const UNIT_MANAGER_ID = "k-sanna";

export function applyDecisions20261202(db: Db): void {
  if (db.profiles.some((p) => p.id === UNIT_MANAGER_ID)) return;
  db.profiles.push({
    id: UNIT_MANAGER_ID, organizationId: ORG_BOTKYRKA, fullName: "Sanna Holm", email: "sanna.holm@botkyrka.se", phone: "08-530 000 17", title: "Enhetschef",
    active: true, lastLoginAt: null, customerUnit: "Arbetsmarknadsenheten", buyerReferenceId: null, teamRole: null, invitedAt: null, invitedBy: null,
  });
  db.memberships.push({ id: `${UNIT_MANAGER_ID}:c-bot`, userId: UNIT_MANAGER_ID, contractId: "c-bot", role: "kommun_enhetschef", customerUnit: "Arbetsmarknadsenheten" });
}
