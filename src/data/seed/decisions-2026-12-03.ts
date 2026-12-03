// Steg efter mappningen: Karims beslut 2026-12-02 och 2026-12-03 (incitamentsmodellen i faktureringen) i testdatat. Bara påhittade
// uppgifter.
//
//   Aktiviteterna speglar progressionen   Branschkännedom är en ny aktivitet i mötesrapporten (Karims beslut 2026-12-02), och punkten
//                                          genomförd branschintroduktion kräver den (bonus.stepItemActivities). BOT-26-0002 har ett
//                                          förslag till steg 1 i testdatat (decisions-2026-11-04.ts): Branschkännedom kryssas i i
//                                          ärendets godkända mötesrapporter där Yrkesförberedande träning är ikryssad, så att förslaget
//                                          fortfarande uppfyller regeln. Andra ärendens mötesrapporter rörs inte (äldre mötesrapporter
//                                          behåller sina värden).
//   Progressionen på månadens faktura      Avtalet fakturerar progressionen när anspråket skickas, på samma faktura som
//                                          deltagarveckorna (BOTKYRKA_CONFIG, Karims beslut 2026-12-03). Decembers bonusfaktura
//                                          (decisions-2026-11-04.ts) skapades innan avtalet ändrades och står kvar som en skapad
//                                          faktura: anspråket på den faktureras aldrig igen. Januaris skickade anspråk står på
//                                          januaris faktura med veckorna; BOT-26-0064 avslogs innan januaris faktura skapades och
//                                          står inte på någon faktura.
import type { Db } from "../schema";

/** Ärendet med förslaget till steg 1 i testdatat. */
const STEP1_CASE = "case-260002";

export function applyDecisions20261203(db: Db): void {
  for (const ci of db.check_ins) {
    if (ci.caseId !== STEP1_CASE || ci.status !== "approved") continue;
    if (ci.activitiesDone.includes("Yrkesförberedande träning") && !ci.activitiesDone.includes("Branschkännedom")) ci.activitiesDone = [...ci.activitiesDone, "Branschkännedom"];
  }
}

/**
 * Testdatat utan bonusanspråk – för jämförelserna med den gamla prototypen och den gamla modellens fakturor per ärende, som inte
 * hade bonusstegen på månadens faktura (Karims beslut 2026-12-03). Bonusraderna prövas för sig.
 */
export function withoutBonusBilling(db: Db): Db {
  return { ...db, bonus_claims: [], invoice_lines: db.invoice_lines.filter((l) => !l.bonusClaimId) };
}
