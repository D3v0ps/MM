// Steg efter mappningen: Karims beslut 2026-12-02 och 2026-12-03 (incitamentsmodellen i faktureringen) i testdatat. Bara påhittade
// uppgifter.
//
//   Aktiviteterna speglar progressionen   Branschkännedom är en ny aktivitet i mötesrapporten (Karims beslut 2026-12-02). Sedan
//                                          Karims beslut 2026-12-03 (G2, "Nej, delmålet räcker") krävs ingen aktivitet för en punkt –
//                                          BOT-26-0002 (förslaget till steg 1, decisions-2026-11-04.ts) har ändå Branschkännedom ikryssad
//                                          i de godkända mötesrapporter där Yrkesförberedande träning är ikryssad, som en coach skulle
//                                          ha gjort. Andra ärendens mötesrapporter rörs inte (äldre mötesrapporter behåller sina värden).
//   Skickas automatiskt                    Förslagen skickas till kommunen av jobbet (bonus.autoSubmit, Karims beslut 2026-12-03, G) –
//                                          inte på testdatats första dag (golvet i jobbet), så förslagen i testdatat står kvar att granska.
//   Progressionen på månadens faktura      Avtalet fakturerar progressionen när anspråket skickas, på samma faktura som
//                                          deltagarveckorna (BOTKYRKA_CONFIG, Karims beslut 2026-12-03). Decembers bonusfaktura
//                                          (decisions-2026-11-04.ts) skapades innan avtalet ändrades och står kvar som en skapad
//                                          faktura: anspråket på den faktureras aldrig igen. Januaris skickade anspråk står på
//                                          januaris faktura med veckorna; BOT-26-0064 avslogs innan januaris faktura skapades och
//                                          står inte på någon faktura.
import type { Db } from "../schema";

/** Ärendet med förslaget till steg 1 i testdatat. */
const STEP1_CASE = "case-260002";
/** Aktivitetstypen som beslutssteget kryssar i. */
const BRANSCH = "Branschkännedom";

export function applyDecisions20261203(db: Db): void {
  for (const ci of db.check_ins) {
    if (ci.caseId !== STEP1_CASE || ci.status !== "approved") continue;
    if (ci.activitiesDone.includes("Yrkesförberedande träning") && !ci.activitiesDone.includes(BRANSCH)) ci.activitiesDone = [...ci.activitiesDone, BRANSCH];
  }
}

/**
 * Testdatat utan beslutsstegets ikryssade Branschkännedom i BOT-26-0002:s mötesrapporter – för jämförelserna med den gamla prototypen
 * (rapporternas facit), som inte hade aktivitetstypen. Bara de mötesrapporter som beslutssteget ändrar.
 */
export function withoutActivityTicks20261203<T extends Pick<Db, "check_ins">>(db: T): T {
  return {
    ...db,
    check_ins: db.check_ins.map((ci) =>
      ci.caseId === STEP1_CASE && ci.status === "approved" && ci.activitiesDone.includes(BRANSCH) ? { ...ci, activitiesDone: ci.activitiesDone.filter((a) => a !== BRANSCH) } : ci,
    ),
  };
}

/**
 * Testdatat utan bonusanspråk – för jämförelserna med den gamla prototypen och den gamla modellens fakturor per ärende, som inte
 * hade bonusstegen på månadens faktura (Karims beslut 2026-12-03). Bonusraderna prövas för sig.
 */
export function withoutBonusBilling(db: Db): Db {
  return { ...db, bonus_claims: [], invoice_lines: db.invoice_lines.filter((l) => !l.bonusClaimId) };
}
