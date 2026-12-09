// Kontaktlistan på Ärenden (Karims beslut 2026-12-09, SPEC beslutsblocket 2026-12-09): knappen Hämta kontaktlista finns för
// coachen men inte för chefen, Hämta Excel-fil sparar deltagare_bot_<dag>.xlsx utan personnummer och utan formler, och Kopiera
// mottagare lämnar mottagarna markerade i rutan Mottagare (bara läsning) när webbläsaren inte kan kopiera. Samma test körs mot
// prototypen (projekt "demo") och appen (projekt "app"). Rollerna, urvalet och revisionsloggen i detalj testas i
// src/features/arenden/kontaktlista.test.ts och dialogen i src/features/arenden/screens/kontaktlista.test.tsx. Bara påhittade uppgifter.
import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import { entryText, readZip } from "../../src/core/export/read-zip.test-helper";
import { open } from "./helpers";

const AMIRA = { userId: "u-amira", role: "coach" };
const KARIN = { userId: "u-karin", role: "chef" };

const main = (page: Page) => page.locator("#main");
const dialog = (page: Page) => page.getByRole("dialog");
const contactButton = (page: Page) => main(page).getByRole("button", { name: "Hämta kontaktlista", exact: true });
/** Personnummer: ÅÅMMDD-NNNN eller ÅÅÅÅMMDDNNNN, med bindestreck, tankstreck, plus eller mellanslag (som looksLikePnr). */
const PNR = /\b(19|20)?\d{6}\s*[-+‐-―−]?\s*\d{4}\b/;

/**
 * Webbläsaren nekar kopieringen – i båda projekten, så att testet inte beror på om huvudlöst läge eller adressen (http i
 * prototypen) ger tillgång till urklippet.
 */
async function denyClipboard(page: Page) {
  await page.addInitScript(() => {
    const deny = () => Promise.reject(new DOMException("Write permission denied.", "NotAllowedError"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: deny, write: deny, readText: deny, read: deny } });
  });
}

/** Bladets celler som text, rad för rad, på sin kolumn (A = 0). Tomma celler skrivs inte i filen och blir "". */
function sheetCells(xml: string): string[][] {
  const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  return [...xml.matchAll(/<row\b[^>]*>(.*?)<\/row>/g)].map((r) => {
    const cells: string[] = [];
    for (const c of r[1].matchAll(/<c r="([A-Z])\d+"[^>]*>(.*?)<\/c>/g)) cells[c[1].charCodeAt(0) - 65] = decode((c[2].match(/<t[^>]*>(.*?)<\/t>/) ?? c[2].match(/<v>(.*?)<\/v>/) ?? ["", ""])[1]);
    return Array.from(cells, (x) => x ?? "");
  });
}
/** Kolumnen Telefonnummer: svenskt nummer som "070-123 45 67" eller utländskt i E.164 ("+47…"). */
const PHONE_COLUMN = 4;
const PHONE = /^(0\d{1,3}-[\d ]+|\+\d{7,15})$/;

test("1. chefen har ingen kontaktlista – listan visas i läsläge utan knappen", async ({ page }, info) => {
  const errors = await open(page, info, "/arenden", KARIN);
  await expect(main(page)).toContainText(/\d+ ärenden/);
  await expect(main(page).getByText("Läsläge", { exact: true })).toBeVisible();
  await expect(main(page).getByRole("table", { name: "Ärenden" }).locator("tbody tr").first()).toBeVisible();
  await expect(contactButton(page)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("2. coachen hämtar Excel-filen och kopierar mottagarna – utan urklipp står de markerade i rutan Mottagare", async ({ page }, info) => {
  await denyClipboard(page);
  const errors = await open(page, info, "/arenden", AMIRA);
  await expect(main(page)).toContainText(/\d+ ärenden/);
  await contactButton(page).click();
  const d = dialog(page);
  await expect(d.getByRole("heading", { name: "Kontaktlista" })).toBeVisible();
  // Testdatats avtal har inte SMS via Telavox (participantContacts.telavoxSms saknas).
  await expect(d).not.toContainText("Telavox");

  // Hämta Excel-fil: deltagare_bot_<dag>.xlsx – bara prefixet och dagen i namnet.
  const [xlsx] = await Promise.all([page.waitForEvent("download", { timeout: 30_000 }), d.getByRole("button", { name: "Hämta Excel-fil", exact: true }).click()]);
  expect(xlsx.suggestedFilename()).toMatch(/^deltagare_bot_\d{4}-\d{2}-\d{2}\.xlsx$/);
  const file = fs.readFileSync((await xlsx.path())!);
  expect(file.subarray(0, 2).toString("latin1")).toBe("PK");
  const entries = await readZip(new Uint8Array(file));
  expect(entryText(entries, "xl/workbook.xml")).toContain('name="Deltagare"');
  // Inga formler någonstans i arbetsboken.
  for (const e of entries.filter((x) => x.name.endsWith(".xml"))) expect(entryText(entries, e.name), e.name).not.toMatch(/<f[\s>/]/);
  const xml = entryText(entries, "xl/worksheets/sheet1.xml");
  expect(xml).not.toContain("Telavox");
  const rows = sheetCells(xml);
  expect(rows[0]).toEqual(["Ärendenummer", "Förnamn", "Efternamn", "E-post", "Telefonnummer", "Yrkesområde", "Kontaktväg"]);
  expect(rows.length).toBeGreaterThan(1);
  // Inga personnummer i någon cell, och ingen cell som Excel läser som en formel. Telefonnumret står bara som ett tolkat nummer
  // (ett utländskt i E.164 börjar med +, men är text – aldrig en formel).
  for (const row of rows.slice(1)) {
    expect(row[0]).toMatch(/^BOT-\d{2}-\d{4}$/);
    row.forEach((cell, i) => {
      if (i === PHONE_COLUMN && cell) return expect(cell, `${row[0]}: telefonnummer`).toMatch(PHONE);
      expect(cell, `${row[0]}: personnummer`).not.toMatch(PNR);
      expect(cell, `${row[0]}: formel`).not.toMatch(/^[=+@]/);
    });
  }
  await expect(d).toContainText(`${rows.length - 1} deltagare.`);

  // Kopiera mottagare: webbläsaren nekar – adresserna står markerade i rutan Mottagare, som bara går att läsa.
  await d.getByRole("button", { name: "Kopiera mottagare", exact: true }).click();
  const box = d.getByLabel("Mottagare", { exact: true });
  await expect(box).toBeVisible();
  await expect(box).toHaveJSProperty("readOnly", true);
  await expect(box).toBeFocused();
  const value = await box.inputValue();
  expect(value).toMatch(/^[^\s;@]+@[^\s;@]+(; [^\s;@]+@[^\s;@]+)*$/);
  expect(value).not.toContain("telavox");
  expect(await box.evaluate((el) => (el as HTMLTextAreaElement).selectionStart === 0 && (el as HTMLTextAreaElement).selectionEnd === (el as HTMLTextAreaElement).value.length)).toBe(true);
  await expect(page.getByText("Mottagarna kunde inte kopieras automatiskt.", { exact: false })).toBeVisible();
  await expect(d).toContainText(`${value.split("; ").length} mottagare.`);
  // Inga nummer eller adresser i adressen.
  expect(decodeURIComponent(page.url())).not.toContain("@");
  expect(errors).toEqual([]);
});
