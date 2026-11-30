// Sidan Puls & kvalitetsmätning (/puls-och-kvalitet, Karims beslut 2026-11-25): utskicken med antal för samordnare, avtalsansvarig
// och chef – i Min vardag. Testdatat har decemberutskicket (82 deltagare, 81 mejl, 48 påminnelser, 49 svar).
import { expect, test, type Page } from "@playwright/test";
import { open } from "./helpers";

const main = (page: Page) => page.locator("#main");
const text = (page: Page) => main(page).evaluate((el) => (el.textContent ?? "").replace(/\u00a0/g, " "));
const relevant = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const nav = (page: Page) => page.getByRole("navigation").first();

test("Puls & kvalitetsmätning: decemberutskicket med läge, datum och antal – bara antal", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", { userId: "u-sara", role: "samordnare" });
  await nav(page).getByRole("link", { name: "Puls & kvalitetsmätning" }).click();
  await expect(page).toHaveURL(/puls-och-kvalitet/);
  await expect(main(page)).toContainText("Utskick december 2026");
  const t = await text(page);
  expect(t).toContain("Avslutad");
  expect(t).toContain("måndag 14 december 2026 klockan 09.00");
  expect(t).toContain("måndag 21 december 2026 klockan 09.00");
  expect(t).toContain("söndag 3 januari 2027");
  for (const [label, value] of [["Deltagare", "82"], ["Utan e-postadress", "1"], ["Svar", "49"], ["Svarsfrekvens", "60,5 %"]]) expect(t).toContain(`${label}${value}`);
  const rows = main(page).getByRole("table").getByRole("row");
  await expect(rows.filter({ hasText: "Första mejlet" })).toContainText("81");
  await expect(rows.filter({ hasText: "Påminnelsen" })).toContainText("48");
  for (const h of ["Skickade", "Väntar", "Stoppade av spärrlistan", "Kunde inte skickas"]) await expect(main(page).getByRole("columnheader", { name: h })).toBeVisible();
  // Inga namn, ärendenummer eller adresser.
  expect(t).not.toMatch(/BOT-\d|@/);
  expect(relevant(errors)).toEqual([]);
});

test("Puls & kvalitetsmätning: chefen når sidan från ledningsvyn; coachen har ingen meny och ingen åtkomst", async ({ page }, info) => {
  const errors = await open(page, info, "/ledning?flik=puls", { userId: "u-karin", role: "chef" });
  await main(page).getByRole("link", { name: "Utskick" }).click();
  await expect(main(page)).toContainText("Utskick december 2026");
  await open(page, info, "/min-vecka", { userId: "u-amira", role: "coach" });
  await expect(nav(page).getByRole("link", { name: "Puls & kvalitetsmätning" })).toHaveCount(0);
  await open(page, info, "/puls-och-kvalitet", { userId: "u-amira", role: "coach" });
  await expect(main(page).getByRole("alert")).toContainText("Du har inte behörighet till den här sidan");
  expect(relevant(errors)).toEqual([]);
});
