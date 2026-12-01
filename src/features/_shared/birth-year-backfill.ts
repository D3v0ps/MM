// Födelseåret för befintliga personer (Karims beslut 2026-11-25 – åldersfördelningen i statistiken). Bara för systemsteg –
// importeras aldrig av skärmar.
//
// Nya personer får födelseåret när beställningen skapas (createOrder). Personer från före beslutet fylls i av jobbet
// birth_year_backfill (src/server/jobs/birth-year.ts), som köas en gång av supabase/manual/2026-11-fodelsear.sql och kör den här
// funktionen med ctx.system (service role) och servernyckeln (ctx.crypto):
//   - Läser högst BIRTH_YEAR_BATCH personer i id-ordning efter markören (after) som saknar födelseår och har ett krypterat
//     personnummer – aldrig alla personer, och aldrig en rad utan personnummer (null eller tom sträng).
//   - Dekrypterar personnumret på servern, räknar födelseåret (birthYearFromPnr, mot ctx.now()) och sparar bara året – med ett
//     villkor (updateIf: födelseåret saknas fortfarande), så att ett år som redan finns aldrig skrivs över.
//   - Ett nummer som inte går att dekryptera eller läsa räknas som överhoppat; raden lämnas utan födelseår.
//   - Revisionsloggen får en rad (person.birth_year_backfilled) per 50 ifyllda personer – bara id:n och antal, aldrig personnummer
//     eller år. Raderna skrivs i finally, så att också en körning som avbryts loggar det som hann sparas.
//   - Finns fler personer kvar svarar funktionen med markören (sista id:t i satsen); jobbet lägger då ett fortsättningsjobb.
// Personnummer och födelseår loggas aldrig, varken i revisionsloggen, i felmeddelanden eller i jobbets utfall.
import type { Ctx } from "@/api/server";
import { birthYearFromPnr } from "@/core/birth-year";

/** Personer per körning. */
export const BIRTH_YEAR_BATCH = 100;
/** Personer per rad i revisionsloggen. */
export const BIRTH_YEAR_AUDIT_CHUNK = 50;
/** Revisionsloggens åtgärd. */
export const BIRTH_YEAR_AUDIT_ACTION = "person.birth_year_backfilled";

export type BirthYearRun = {
  /** Personer som fick födelseåret i den här körningen. */
  updated: number;
  /** Personer vars nummer inte gick att läsa, eller som redan hade fått ett år mellan läsningen och skrivningen. */
  skipped: number;
  /** Markören för fortsättningen (sista id:t i satsen), eller null när inga fler finns. */
  next: string | null;
};

export async function runBirthYearBackfill(ctx: Ctx, after = ""): Promise<BirthYearRun> {
  const persons = ctx.system.table("persons");
  // ctx.system: ett systemsteg utan användare (service role). Bara id och det krypterade numret läses – aldrig namn.
  const rows = await persons.pick(
    ["personnummerEnc"],
    { birthYear: { isNull: true }, personnummerEnc: { gt: "" }, id: { gt: after } },
    { orderBy: "id", limit: BIRTH_YEAR_BATCH + 1 },
  );
  const batch = rows.slice(0, BIRTH_YEAR_BATCH);
  const refYear = Number(ctx.now().slice(0, 4));
  const updatedIds: string[] = [];
  let skipped = 0;
  try {
    for (const p of batch) {
      let year: number | null = null;
      try {
        year = birthYearFromPnr(ctx.crypto.decryptPnr(p.personnummerEnc), refYear);
      } catch {
        year = null;
      }
      if (year == null) {
        skipped++;
        continue;
      }
      // Villkoret i samma steg som skrivningen: ett år som redan finns skrivs aldrig över.
      const done = await persons.updateIf(p.id, { birthYear: { isNull: true } }, { birthYear: year });
      if (done) updatedIds.push(p.id);
      else skipped++;
    }
  } finally {
    for (let i = 0; i < updatedIds.length; i += BIRTH_YEAR_AUDIT_CHUNK) {
      const chunk = updatedIds.slice(i, i + BIRTH_YEAR_AUDIT_CHUNK);
      const last = i + BIRTH_YEAR_AUDIT_CHUNK >= updatedIds.length;
      await ctx.audit({
        action: BIRTH_YEAR_AUDIT_ACTION, entity: "person", entityId: null, contractId: null,
        details: { personIds: chunk, count: chunk.length, ...(last ? { skipped } : {}) },
      });
    }
  }
  const next = rows.length > BIRTH_YEAR_BATCH ? batch[batch.length - 1].id : null;
  return { updated: updatedIds.length, skipped, next };
}
