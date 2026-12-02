// Kommunens vy och Kommunens enhetschef (Karims beslut 2026-12-02). Samma test mot prototypen och appen.
//   1. Systemadministratören öppnar kommunens vy som en handläggare: portalen som hon ser den, raden "Kommunens vy: <namn>" med
//      Avsluta, och inget som skriver (ingen beställning, inget meddelandefält, ingen utloggning). Avsluta leder tillbaka, och
//      efter en omladdning leder portalens sida till valet.
//   2. Kommunens enhetschef (påhittad testperson) väljer "Visa" – alla handläggare eller en – och ser en annan handläggares
//      beställning utan något som skriver. Hon beställer och skriver i sina egna (servern och databasen prövar det,
//      src/data/supabase/rls-parity.test.ts och src/api/view-as.test.ts).
//   3. Bara systemadministratören ger och tar rollen (Användare och roller) – avtalsansvarig har inga knappar.
import { expect, test, type Page } from "@playwright/test";
import { open } from "./helpers";

const ROBIN = { userId: "u-robin", role: "admin" };
const JOHAN = { userId: "u-johan", role: "avtalsansvarig" };
const AMIRA = { userId: "u-amira", role: "coach" };
const SANNA = { userId: "k-sanna", role: "kommun_enhetschef" };

const main = (page: Page) => page.locator("#main");
const settle = async (page: Page) => {
  await expect(main(page)).not.toContainText("Hämtar…", { timeout: 15_000 });
  await page.waitForTimeout(250);
};
const bar = (page: Page) => page.getByRole("region", { name: "Kommunens vy" });

test("1. systemadministratören ser portalen som en handläggare – bara läsning, och Avsluta leder tillbaka", async ({ page }, info) => {
  const errors = await open(page, info, "/kommunens-vy", ROBIN);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Kommunens vy" })).toBeVisible();
  // Valet: avtalets kommunanvändare med namn och roll – enhetschefen först.
  const table = main(page).getByRole("table");
  await expect(table).toContainText("Sanna Holm");
  await expect(table).toContainText("Kommunens enhetschef");
  await expect(table).toContainText("Maria Ekdahl");
  await expect(table).not.toContainText("@");
  await page.getByRole("button", { name: "Öppna kommunens vy som Maria Ekdahl" }).click();

  // Portalen som Maria ser den.
  await expect(bar(page)).toContainText("Kommunens vy: Maria Ekdahl");
  await expect(page.getByRole("heading", { level: 1, name: /Välkommen, Maria/i })).toBeVisible();
  await settle(page);
  await expect(main(page).getByRole("link", { name: "Beställ ny insats" }), "ingen beställning i vyn").toHaveCount(0);
  await expect(page.getByRole("button", { name: "Logga ut" }), "ingen utloggning i vyn").toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Markera som klar" })).toHaveCount(0);

  // Deltagarens sida: meddelandena syns, men inget fält att skriva i och ingen Visa-knapp för personnumret.
  await main(page).getByRole("link", { name: "Mina deltagare" }).click();
  await settle(page);
  await main(page).getByLabel("Sök på namn eller ärendenummer").fill("BOT-26-0143");
  await main(page).getByRole("link").filter({ hasText: "BOT-26-0143" }).first().click();
  await settle(page);
  await expect(bar(page)).toContainText("Kommunens vy: Maria Ekdahl");
  await page.getByRole("tab", { name: /Meddelanden/ }).click();
  await expect(main(page)).toContainText("Hur går praktiken?");
  await expect(main(page).getByLabel("Nytt meddelande")).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Skicka meddelandet" })).toHaveCount(0);

  // Beställ ny insats och Mina uppgifter leder till startsidan i vyn.
  await expect(page.getByRole("navigation", { name: "Portalmeny" }).getByRole("link", { name: "Beställ ny insats" })).toHaveCount(0);

  // Avsluta: tillbaka till valet, som systemadministratören.
  await bar(page).getByRole("button", { name: "Avsluta" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Kommunens vy" })).toBeVisible();
  await expect(bar(page)).toHaveCount(0);

  // En omladdning avslutar vyen (vem som visas finns bara i minnet): systemadministratören är sig själv igen, och portalens
  // sida leder till valet av kommunanvändare – ingen sida om behörighet, inget fel. Öppna fungerar igen därifrån.
  await page.getByRole("button", { name: "Öppna kommunens vy som Maria Ekdahl" }).click();
  await expect(bar(page)).toContainText("Kommunens vy: Maria Ekdahl");
  await main(page).getByRole("link", { name: "Mina deltagare" }).click();
  await settle(page);
  await page.reload();
  await settle(page);
  await expect(bar(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Kommunens vy" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Du har inte behörighet till den här sidan" })).toHaveCount(0);
  await expect(page).toHaveURL(/kommunens-vy/);
  await page.getByRole("button", { name: "Öppna kommunens vy som Ahmed Yusuf" }).click();
  await expect(bar(page)).toContainText("Kommunens vy: Ahmed Yusuf");
  await expect(page.getByRole("heading", { level: 1, name: /Välkommen, Ahmed/i })).toBeVisible();
  expect(errors).toEqual([]);
});

test("2. avtalsansvarig har Kommunens vy i menyn – coachen inte", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", JOHAN);
  await settle(page);
  await expect(page.getByRole("link", { name: "Kommunens vy" })).toHaveCount(1);
  await open(page, info, "/min-vecka", AMIRA);
  await settle(page);
  await expect(page.getByRole("link", { name: "Kommunens vy" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("3. kommunens enhetschef: Visa alla handläggare eller en – andra handläggares beställningar utan något som skriver", async ({ page }, info) => {
  const errors = await open(page, info, "/portal/deltagare", SANNA);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: "Deltagare" })).toBeVisible();
  const visa = page.getByLabel("Visa", { exact: true });
  await expect(visa).toHaveValue("alla");
  const list = main(page).locator("section").last();
  await expect(list).toContainText("Maria Ekdahl");
  await expect(list).toContainText("Ahmed Yusuf");

  // En handläggares beställningar – "från hennes håll".
  await visa.selectOption({ label: "Maria Ekdahl" });
  await settle(page);
  await expect(list).toContainText("Maria Ekdahl");
  await expect(list).not.toContainText("Ahmed Yusuf");

  // En annan handläggares beställning: läsa, men inte skriva.
  await main(page).getByLabel("Sök på namn eller ärendenummer").fill("BOT-26-0143");
  await main(page).getByRole("link").filter({ hasText: "BOT-26-0143" }).first().click();
  await settle(page);
  await page.getByRole("tab", { name: /Meddelanden/ }).click();
  await expect(main(page)).toContainText("Hur går praktiken?");
  await expect(main(page).getByLabel("Nytt meddelande")).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Skicka meddelandet" })).toHaveCount(0);

  // Valet gäller startsidan också, och Beställ ny insats finns (hennes egna beställningar).
  await open(page, info, "/portal", SANNA);
  await settle(page);
  await expect(page.getByRole("heading", { level: 1, name: /Välkommen, Sanna/i })).toBeVisible();
  await expect(main(page).getByRole("link", { name: "Beställ ny insats" })).toHaveCount(1);
  await expect(page.getByLabel("Visa", { exact: true })).toBeVisible();
  // Att göra har bara det som är hennes att göra: Marias anspråk (BOT-26-0027) står inte där (granskningen 2026-12-02).
  await expect(main(page)).not.toContainText("att besluta om");
  expect(errors).toEqual([]);
});

test("4. bara systemadministratören ger och tar rollen Kommunens enhetschef – avtalsansvarig har inga knappar", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/anvandare", JOHAN);
  await settle(page);
  const table = page.getByRole("table", { name: "Kommunens användare" });
  await expect(table).toContainText("Enhetschef");
  await expect(main(page).getByRole("button", { name: /Gör till/ })).toHaveCount(0);

  await open(page, info, "/admin/anvandare", ROBIN);
  await settle(page);
  await page.getByRole("tab", { name: /Botkyrka/ }).click();
  const linda = table.getByRole("row", { name: /Linda/ });
  await expect(linda).toContainText("Handläggare");
  await linda.getByRole("button", { name: "Gör till enhetschef" }).click();
  await expect(linda).toContainText("Enhetschef");
  await linda.getByRole("button", { name: "Gör till handläggare" }).click();
  await expect(linda).toContainText("Handläggare");
  await expect(linda.getByRole("button", { name: "Gör till enhetschef" })).toBeVisible();
  expect(errors).toEqual([]);
});
