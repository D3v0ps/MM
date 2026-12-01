// Steg efter mappningen: Karims beslut 2026-11-25 i testdatat (påhittade uppgifter) – statistiken i beställarrapporten och den
// interna månadsrapporten. Prototypens tillstånd (createProtoState) och generatorerna ändras inte, så slumpen och ordningen ligger
// kvar – paritetstestet mot den gamla prototypen jämför dem.
//
//   Kommundel   Botkyrkaavtalets ärenden får en kommundel ur avtalets lista (BOTKYRKA_CONFIG.districts) i en fast ordning efter
//               ärendenumret. Vart elfte ärende saknar kommundel ("Uppgift saknas" i statistiken) – som en beställning från före
//               beslutet.
//   Födelseår   personerna har redan födelseåret (generatorn räknar det ur personnumret) – inget ändras.
import { BOTKYRKA_CONFIG } from "@/core/config";
import type { Db } from "../schema";

/** Var elfte ärende saknar kommundel. */
const MISSING_EVERY = 11;

/** Karims beslut 2026-11-25: kommundel i Botkyrkaavtalets ärenden. */
export function applyDecisions20261125Statistik(db: Db): void {
  const items = BOTKYRKA_CONFIG.districts?.items ?? [];
  if (!items.length) return;
  const botkyrka = new Set(db.contracts.filter((c) => c.config.casePrefix === BOTKYRKA_CONFIG.casePrefix).map((c) => c.id));
  const cases = db.cases.filter((c) => botkyrka.has(c.contractId)).sort((a, b) => (a.caseNumber < b.caseNumber ? -1 : a.caseNumber > b.caseNumber ? 1 : 0));
  cases.forEach((c, i) => {
    c.homeDistrict = (i + 1) % MISSING_EVERY === 0 ? null : items[(i * 7) % items.length].key;
  });
}
