// Kontaktlistan (Karims beslut 2026-12-09): raderna, Excel-bladet och mottagarna för Dold kopia. Bara påhittade uppgifter.
import { describe, expect, it } from "vitest";
import {
  CONTACT_COLUMNS, CONTACT_SHEET, contactListFilename, contactRecipients, contactRows, contactSheet, RECIPIENT_SEPARATOR, TELAVOX_COLUMN, type ContactSource,
} from "./participant-contacts";

const src = (over: Partial<ContactSource> & { caseId: string; caseNumber: string }): ContactSource => ({
  firstName: "Testa", lastName: "Testsson", email: null, phone: null, area: "G Lager och logistik", contact: "SMS", ...over,
});

const SOURCES: ContactSource[] = [
  src({ caseId: "case-3", caseNumber: "BOT-27-0003", firstName: " Cecilia ", email: "cecilia@example.invalid", phone: "070-000 00 03" }),
  src({ caseId: "case-1", caseNumber: "BOT-27-0001", firstName: "Adam", email: "ADAM@example.invalid", phone: "+46 70 000 00 01" }),
  // Samma telefon och samma e-post som case-1 (till exempel en familj som delar telefon).
  src({ caseId: "case-2", caseNumber: "BOT-27-0002", firstName: "Bo", email: "adam@example.invalid", phone: "0700000001" }),
  // Fritext i telefonfältet och en ogiltig e-postadress kommer aldrig med.
  src({ caseId: "case-4", caseNumber: "BOT-27-0004", firstName: "Dana", email: "inte-en-adress", phone: "ring mamma", contact: "Kontaktuppgift saknas – kontakta handläggaren" }),
  // Fast och utländskt nummer: telefonnumret står med, men ingen adress för SMS via Telavox.
  src({ caseId: "case-5", caseNumber: "BOT-27-0005", firstName: "Eli", phone: "08-123 456 78", area: "" }),
  src({ caseId: "case-6", caseNumber: "BOT-27-0006", firstName: "Fia", phone: "+45 20 12 34 56", contact: "Telefon" }),
];

describe("contactRows", () => {
  it("en rad per ärende i ärendenummerordning – bara värden som går att använda, aldrig fritext", () => {
    const rows = contactRows(SOURCES, { telavox: true });
    expect(rows.map((r) => r.caseNumber)).toEqual(["BOT-27-0001", "BOT-27-0002", "BOT-27-0003", "BOT-27-0004", "BOT-27-0005", "BOT-27-0006"]);
    expect(rows.map((r) => [r.firstName, r.email, r.phone, r.telavox])).toEqual([
      ["Adam", "ADAM@example.invalid", "070-000 00 01", "0700000001@sms.telavox.se"],
      ["Bo", "adam@example.invalid", "070-000 00 01", "0700000001@sms.telavox.se"],
      ["Cecilia", "cecilia@example.invalid", "070-000 00 03", "0700000003@sms.telavox.se"],
      ["Dana", null, null, null],
      ["Eli", null, "08-123 456 78", null],
      ["Fia", null, "+4520123456", null],
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/ring mamma|inte-en-adress/);
  });

  it("en adress med semikolon eller komma kommer aldrig med – den skulle bli två mottagare i Dold kopia", () => {
    const odd = [
      src({ caseId: "case-7", caseNumber: "BOT-27-0007", email: "anna;bo@example.invalid" }),
      src({ caseId: "case-8", caseNumber: "BOT-27-0008", email: "cia,dan@example.invalid" }),
      src({ caseId: "case-9", caseNumber: "BOT-27-0009", email: " eva@example.invalid " }),
    ];
    const rows = contactRows(odd, { telavox: false });
    expect(rows.map((r) => r.email)).toEqual([null, null, "eva@example.invalid"]);
    const r = contactRecipients(rows, "email");
    expect(r).toMatchObject({ text: "eva@example.invalid", recipients: 1, caseIds: ["case-9"], missing: 2 });
    expect(contactSheet(rows, { telavox: false }).counts.missingEmail).toBe(2);
  });

  it("utan Telavox i avtalet finns ingen adress för SMS via Telavox", () => {
    expect(contactRows(SOURCES, { telavox: false }).every((r) => r.telavox === null)).toBe(true);
  });
});

describe("contactSheet", () => {
  it("rubrikerna i ordning, bladet Deltagare med rubrikrad – utan Telavox ingen kolumn för SMS via Telavox", () => {
    const { sheet, counts } = contactSheet(contactRows(SOURCES, { telavox: false }), { telavox: false });
    expect(sheet.name).toBe(CONTACT_SHEET);
    expect(sheet.header).toBe(true);
    expect(sheet.rows[0]).toEqual(["Ärendenummer", "Förnamn", "Efternamn", "E-post", "Telefonnummer", "Yrkesområde", "Kontaktväg"]);
    expect(sheet.rows[0]).toEqual([...CONTACT_COLUMNS]);
    expect(sheet.rows[1]).toEqual(["BOT-27-0001", "Adam", "Testsson", "ADAM@example.invalid", "070-000 00 01", "G Lager och logistik", "SMS"]);
    expect(sheet.rows[4]).toEqual(["BOT-27-0004", "Dana", "Testsson", "", "", "G Lager och logistik", "Kontaktuppgift saknas – kontakta handläggaren"]);
    expect(JSON.stringify(sheet)).not.toContain(TELAVOX_COLUMN);
    expect(JSON.stringify(sheet)).not.toContain("telavox");
    expect(counts).toEqual({ rows: 6, missingEmail: 3, missingPhone: 1, missingMobile: 0, duplicatePhone: 0 });
  });

  it("med Telavox: kolumnen sist, och samma mobilnummer får bara en adress – på den första raden", () => {
    const { sheet, counts } = contactSheet(contactRows(SOURCES, { telavox: true }), { telavox: true });
    expect(sheet.rows[0]).toEqual([...CONTACT_COLUMNS, TELAVOX_COLUMN]);
    expect(sheet.rows.slice(1).map((r) => r[7])).toEqual(["0700000001@sms.telavox.se", "", "0700000003@sms.telavox.se", "", "", ""]);
    expect(counts).toEqual({ rows: 6, missingEmail: 3, missingPhone: 1, missingMobile: 3, duplicatePhone: 1 });
  });
});

describe("contactRecipients", () => {
  it("e-post med semikolon, varje adress en gång (utan hänsyn till versaler) – bara ärendena vars adress kom med", () => {
    const r = contactRecipients(contactRows(SOURCES, { telavox: true }), "email");
    expect(r.text).toBe(["ADAM@example.invalid", "cecilia@example.invalid"].join(RECIPIENT_SEPARATOR));
    expect(r).toMatchObject({ recipients: 2, caseIds: ["case-1", "case-3"], missing: 3, duplicates: 1 });
  });

  it("SMS via Telavox: bara svenska mobilnummer, varje telefon en gång", () => {
    const r = contactRecipients(contactRows(SOURCES, { telavox: true }), "telavox");
    expect(r.text).toBe("0700000001@sms.telavox.se; 0700000003@sms.telavox.se");
    expect(r).toMatchObject({ recipients: 2, caseIds: ["case-1", "case-3"], missing: 3, duplicates: 1 });
    // Utan Telavox i avtalet finns inga mottagare.
    expect(contactRecipients(contactRows(SOURCES, { telavox: false }), "telavox")).toMatchObject({ text: "", recipients: 0, caseIds: [] });
  });

  it("filnamnet har bara avtalets prefix och dagen", () => {
    expect(contactListFilename("BOT", "2027-02-01")).toBe("deltagare_bot_2027-02-01.xlsx");
  });
});
