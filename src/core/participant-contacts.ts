// Kontaktlistan (Karims beslut 2026-12-09, SPEC beslutsblocket 2026-12-09 och §9): deltagarnas e-post och telefonnummer för samordnare, avtalsansvarig
// och coach – som Excel-fil eller som mottagare att kopiera till fältet Dold kopia. Rena funktioner, isomorfa – hanteraren
// (src/features/arenden/kontaktlista-handlers.ts) läser ärendena och personerna med läsarens behörighet och anropar dem.
//
// Bara de här fälten: ärendenummer, förnamn, efternamn, e-post, telefonnummer, yrkesområde, kontaktväg och – bara när avtalet har
// nyckeln – SMS via Telavox. Aldrig personnummer, födelseår, adress, kommundel, nivå, taggar, grupper, gruppmål, delmål eller
// anteckningar. Ett telefonnummer eller en e-postadress som inte går att tolka skrivs aldrig ut som det står: cellen blir tom och
// räknas. Samma adress (två deltagare med samma telefon eller e-post) står bara en gång bland mottagarna och i kolumnen SMS via
// Telavox – annars skulle samma telefon få två SMS.
import { hasEmail } from "./contact";
import type { XlsxSheet } from "./export/xlsx";
import { SWEDISH_E164, swedishPhoneText, telavoxSmsAddress, toE164 } from "./phone";

/** En deltagare som hanteraren har läst (ett ärende – samma person kan inte ha två öppna insatser i samma avtal). */
export type ContactSource = {
  caseId: string;
  caseNumber: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  /** "G Lager och logistik" – tom när ärendet saknar yrkesområde. */
  area: string;
  /** Kontaktvägen i klarspråk ("SMS", "E-post" …). */
  contact: string;
};

/** En rad i listan: bara värden som går att använda. */
export type ContactRow = {
  caseId: string;
  caseNumber: string;
  firstName: string;
  lastName: string;
  /** Giltig e-postadress utan semikolon eller komma, annars null. */
  email: string | null;
  /** Svenskt nummer som "070-123 45 67", utländskt i E.164 – null när numret inte går att tolka. */
  phone: string | null;
  area: string;
  contact: string;
  /** "0701234567@sms.telavox.se" – null utan Telavox i avtalet eller utan svenskt mobilnummer. */
  telavox: string | null;
};

/**
 * E-postadressen att använda: giltig (hasEmail) och utan semikolon eller komma – de skiljer mottagarna åt i Outlook, så
 * "anna;bo@example.invalid" skulle bli två mottagare i Dold kopia (en av dem en annan adress). Annars null.
 */
function emailCell(raw: string | null): string | null {
  const s = String(raw ?? "").trim();
  return hasEmail(s) && !/[;,]/.test(s) ? s : null;
}

/** Telefonnumret att visa: svenskt med riktnummer och grupper, utländskt i E.164. Aldrig fritext. */
function phoneCell(raw: string | null): string | null {
  const e = toE164(raw);
  if (!e) return null;
  return SWEDISH_E164.test(e) ? swedishPhoneText(e) : e;
}

/** Raderna i ärendenummerordning. telavox = avtalet har SMS via Telavox (participantContacts.telavoxSms). */
export function contactRows(src: readonly ContactSource[], opts: { telavox: boolean }): ContactRow[] {
  return [...src]
    .sort((a, b) => a.caseNumber.localeCompare(b.caseNumber))
    .map((s) => ({
      caseId: s.caseId,
      caseNumber: s.caseNumber,
      firstName: s.firstName.trim(),
      lastName: s.lastName.trim(),
      email: emailCell(s.email),
      phone: phoneCell(s.phone),
      area: s.area,
      contact: s.contact,
      telavox: opts.telavox ? telavoxSmsAddress(s.phone) : null,
    }));
}

/** Antalen som skärmen visar och revisionsloggen sparar – aldrig värdena. */
export type ContactCounts = {
  rows: number;
  missingEmail: number;
  missingPhone: number;
  /** Utan svenskt mobilnummer (bara med Telavox). */
  missingMobile: number;
  /** Samma mobilnummer som en tidigare rad – står bara på den första (bara med Telavox). */
  duplicatePhone: number;
};

/** Första förekomsten av varje adress (utan hänsyn till versaler) – resten räknas som dubbletter. */
function firstOf(rows: readonly ContactRow[], value: (r: ContactRow) => string | null): { first: Set<ContactRow>; duplicates: number; missing: number } {
  const seen = new Set<string>();
  const first = new Set<ContactRow>();
  let duplicates = 0;
  let missing = 0;
  for (const r of rows) {
    const v = value(r);
    if (!v) missing++;
    else if (seen.has(v.toLowerCase())) duplicates++;
    else {
      seen.add(v.toLowerCase());
      first.add(r);
    }
  }
  return { first, duplicates, missing };
}

/** Kolumnerna i filen, i ordning. SMS via Telavox bara när avtalet har nyckeln. */
export const CONTACT_COLUMNS = ["Ärendenummer", "Förnamn", "Efternamn", "E-post", "Telefonnummer", "Yrkesområde", "Kontaktväg"] as const;
export const TELAVOX_COLUMN = "SMS via Telavox";
/** Bladets namn. */
export const CONTACT_SHEET = "Deltagare";

/** Excel-bladet: rubrikrad (fet, låst, autofilter) och en rad per deltagare. Allt är text – nollan först i numret står kvar. */
export function contactSheet(rows: readonly ContactRow[], opts: { telavox: boolean }): { sheet: XlsxSheet; counts: ContactCounts } {
  const sms = firstOf(rows, (r) => r.telavox);
  const header: string[] = [...CONTACT_COLUMNS, ...(opts.telavox ? [TELAVOX_COLUMN] : [])];
  const body = rows.map((r) => [
    r.caseNumber, r.firstName, r.lastName, r.email ?? "", r.phone ?? "", r.area, r.contact,
    ...(opts.telavox ? [sms.first.has(r) ? (r.telavox ?? "") : ""] : []),
  ]);
  const widths = [14, 16, 18, 32, 16, 28, 14, ...(opts.telavox ? [30] : [])];
  return {
    sheet: { name: CONTACT_SHEET, header: true, rows: [header, ...body], widths },
    counts: {
      rows: rows.length,
      missingEmail: rows.filter((r) => !r.email).length,
      missingPhone: rows.filter((r) => !r.phone).length,
      missingMobile: opts.telavox ? sms.missing : 0,
      duplicatePhone: opts.telavox ? sms.duplicates : 0,
    },
  };
}

/** Mottagarna att kopiera: e-post eller SMS via Telavox. */
export type RecipientKind = "email" | "telavox";
export const RECIPIENT_SEPARATOR = "; ";

/**
 * Adresserna med semikolon, för fältet Dold kopia – varje adress en gång. caseIds = ärendena vars adress kom med (för
 * revisionsloggen), missing = deltagare utan adress, duplicates = deltagare med samma adress som en tidigare.
 */
export function contactRecipients(rows: readonly ContactRow[], kind: RecipientKind): { text: string; recipients: number; caseIds: string[]; missing: number; duplicates: number } {
  const value = (r: ContactRow) => (kind === "email" ? r.email : r.telavox);
  const { first, duplicates, missing } = firstOf(rows, value);
  const chosen = rows.filter((r) => first.has(r));
  return { text: chosen.map((r) => value(r)).join(RECIPIENT_SEPARATOR), recipients: chosen.length, caseIds: chosen.map((r) => r.caseId), missing, duplicates };
}

/** "deltagare_bot_2027-02-01.xlsx" – bara avtalets prefix och dagen, aldrig namn eller urval. */
export const contactListFilename = (casePrefix: string, day: string): string => `deltagare_${casePrefix.toLowerCase()}_${day}.xlsx`;
