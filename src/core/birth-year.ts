// Födelseåret ur personnumret (Karims beslut 2026-11-25 – åldersfördelningen i statistiken). Ren funktion utan I/O.
//
// Personnumret lämnar aldrig servern i klartext: födelseåret räknas där personnumret redan finns (createOrder när beställningen
// skapas, och jobbet birth_year_backfill för befintliga personer, som dekrypterar på servern). Bara året sparas
// (persons.birth_year) och loggas aldrig.
//
// Former som godtas (efter att mellanslag och streck tagits bort):
//   ÅÅÅÅMMDDNNNN   tolv siffror – året står i numret
//   ÅÅMMDD-NNNN    tio siffror med bindestreck (eller utan skiljetecken) – personen är under 100 år: det senaste århundradet
//                  som inte ger ett år efter referensåret
//   ÅÅMMDD+NNNN    plus – personen har fyllt 100: ett århundrade tidigare än med bindestreck
// Samordningsnummer har dagen + 60 (61–91) och tolkas på samma sätt. En ogiltig månad eller dag ger null.

/** Streck som Word, Outlook och andra skriver i stället för bindestreck. */
const DASHES = /[‐-―−﹘﹣－]/g;

/**
 * Födelseåret ur personnumret eller samordningsnumret, eller null om det inte går att läsa (fel form, ogiltig månad eller dag,
 * ett år efter referensåret). refYear: året som tiosiffriga nummer tolkas mot – alltid ur ctx.now(), aldrig systemklockan.
 */
export function birthYearFromPnr(raw: string | null | undefined, refYear: number): number | null {
  const s = String(raw ?? "").normalize("NFKC").replace(DASHES, "-").replace(/\s+/g, "");
  const m = /^(\d{2})?(\d{2})(\d{2})(\d{2})([-+])?(\d{4})$/.exec(s);
  if (!m) return null;
  const [, century, yy, mm, ddRaw, sep] = m;
  const month = Number(mm);
  if (month < 1 || month > 12) return null;
  const day = Number(ddRaw) > 60 ? Number(ddRaw) - 60 : Number(ddRaw);
  let year: number;
  if (century) {
    // Tolv siffror: ett plustecken ändrar inte året (det står i numret).
    year = Number(`${century}${yy}`);
  } else {
    const y2 = Number(yy);
    year = Math.floor(refYear / 100) * 100 + y2;
    if (year > refYear) year -= 100;
    if (sep === "+") year -= 100;
  }
  if (year > refYear || year < refYear - 130) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  return year;
}

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
function daysInMonth(year: number, month: number): number {
  return month === 2 && leap(year) ? 29 : DAYS[month - 1];
}
