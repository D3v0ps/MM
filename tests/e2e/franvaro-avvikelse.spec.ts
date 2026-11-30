// Avvikelse vid ogiltig frånvaro över 20 % och Övrig avvikelse (Karims beslut 2026-11-25, SPEC §7.6, §7.7 och §7.12) – samma test
// mot prototypen och appen. Demoklockan: måndag 1 februari 2027 kl. 09.12.
//   1. Erik (coach) registrerar ogiltig frånvaro för BOT-26-0120 i vecka 4: januari blir 3 av 11 (27 %) – avvikelsen skapas direkt.
//      Min vecka → Följ upp har Avvikelse att åtgärda med bara ärendenumret och avvikelsens text. Deltagarkortet (Mer → Avvikelser)
//      visar märket Automatiskt och antalen; Fyll i åtgärd → flaggan försvinner.
//   2. Amira (coach) sparar en Övrig avvikelse i Nadias månadsbedömning för januari. Den står i avsnitt 6 i januaris
//      månadsrapport. December (godkänd bedömning) har ingen kryssruta.
// Bara påhittade uppgifter.
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { isDemo, open } from "./helpers";

const ERIK = { userId: "u-erik", role: "coach" };
const AMIRA = { userId: "u-amira", role: "coach" };
const CASE = "case-260120";
const CASE_NO = "BOT-26-0120";
const NADIA = "case-260143";
const NADIA_JAN_REPORT = "rep-16011";
const TEXT = "Ogiltig frånvaro över 20 % i januari 2027.";

const main = (page: Page) => page.locator("#main");
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: typeof name === "string" }).first();
const toasts = (page: Page) => page.locator("div[role=status][data-print=hide]");

/** Samma testperson, en annan sida – utan att nollställa det som gjorts i testet. */
async function go(page: Page, info: TestInfo, to: string) {
  if (isDemo(info)) await page.evaluate((h) => { window.location.hash = h; }, to);
  else await page.goto(to);
  await expect(main(page)).toBeVisible();
  await expect(main(page)).not.toContainText("Hämtar…", { timeout: 15_000 });
}
/** Raden för avvikelse att åtgärda under Följ upp på Min vecka. */
const followUp = (page: Page) => page.locator("#mv-folj-upp");

test("ogiltig frånvaro över 20 %: avvikelsen skapas direkt, flaggan på Min vecka och Fyll i åtgärd på deltagarkortet", async ({ page }, info) => {
  const errors = await open(page, info, "/narvaro?vecka=forra", ERIK);
  // Alla tillfällen förra veckan (vecka 4) – också de som redan är registrerade.
  const filter = page.getByRole("button", { name: /^(Filtrera|Dölj filtren)$/ });
  if ((await filter.getAttribute("aria-expanded")) !== "true") await filter.click();
  await page.getByRole("group", { name: "Visa" }).getByRole("button", { name: /^Alla \(/ }).click();
  const row = page.getByTestId("narvaro-rad").filter({ hasText: CASE_NO }).filter({ has: page.getByRole("button", { name: "Närvarande", pressed: true }) }).first();
  await expect(row).toBeVisible();
  // Raden låses på tillfällets knappgrupp (namnet har deltagaren, dagen och tiden) – filtret ovan gäller inte efter klicket.
  const label = await row.getByRole("group", { name: /^Närvaro för / }).getAttribute("aria-label");
  const seg = page.getByRole("group", { name: label ?? "", exact: true });
  await btn(seg, "Ogiltig frånvaro").click();
  await expect(btn(seg, "Ogiltig frånvaro")).toHaveAttribute("aria-pressed", "true");

  // Min vecka → Följ upp: Avvikelse att åtgärda – ärendenumret och avvikelsens text, ingen instruktion och inga antal.
  await go(page, info, "/min-vecka");
  await expect(followUp(page)).toContainText("Avvikelse att åtgärda.");
  await expect(followUp(page)).toContainText(`${CASE_NO}: ${TEXT}`);
  await expect(followUp(page)).not.toContainText(/\d+ av \d+ registrerade/);

  // Deltagarkortet (Mer → Avvikelser): märket Automatiskt, antalen (bara här) och Fyll i åtgärd.
  await go(page, info, `/arenden/${CASE}?flik=avvikelser`);
  const card = main(page).locator("section", { hasText: TEXT }).first();
  await expect(card).toContainText("Automatiskt");
  await expect(card.getByTestId("avvikelse-antal")).toHaveText("Ogiltig frånvaro: 3 av 11 registrerade tillfällen");
  await expect(main(page)).not.toContainText("En avvikelse är alltid en åtgärd");
  await btn(card, "Fyll i åtgärd").click();
  // Systemets text ändras inte – bara åtgärd, ansvarig och uppföljning.
  await expect(page.locator("#arn-dev-desc")).toHaveCount(0);
  await page.fill("#arn-dev-action", "Samtal om frånvaron och en ny veckoplan.");
  await btn(card, "Spara avvikelsen").click();
  await expect(toasts(page).filter({ hasText: "Avvikelsen är sparad." })).toBeVisible();
  await expect(card).toContainText("Samtal om frånvaron och en ny veckoplan.");
  await expect(btn(card, "Ändra")).toBeVisible();

  // Åtgärden är ifylld: flaggan är borta.
  await go(page, info, "/min-vecka");
  await expect(followUp(page)).toBeVisible();
  await expect(followUp(page)).not.toContainText(TEXT);
  expect(errors).toEqual([]);
});

test("Övrig avvikelse i månadsbedömningen: sparas i januari och står i månadsrapportens avsnitt 6 – december är godkänd och låst", async ({ page }, info) => {
  const errors = await open(page, info, `/manadsbedomning/${NADIA}?manad=2027-01`, AMIRA);
  const box = page.locator("#cm-ovrig");
  await expect(box).toBeVisible();
  await expect(page.locator("#cm-ovrig-text")).toHaveCount(0);
  // Ett osparat utkast i bedömningen ligger kvar när avvikelsen sparas – och kan sparas utan konflikt efteråt.
  const summary = "Deltagaren har varit på alla tillfällen i januari.";
  await page.fill("#cm-summary", summary);
  await box.click();
  await page.fill("#cm-ovrig-text", "Deltagaren vill inte ta del av insatsen.");
  await btn(page, "Spara avvikelsen").click();
  await expect(toasts(page).filter({ hasText: "Avvikelsen är sparad." })).toBeVisible();
  await expect(page.locator("#cm-summary")).toHaveValue(summary);
  await expect(page.locator("#cm-ovrig-text")).toHaveValue("Deltagaren vill inte ta del av insatsen.");
  await btn(page, "Spara utkast").click();
  await expect(toasts(page).filter({ hasText: "Utkastet är sparat." })).toBeVisible();
  await expect(page.locator("#cm-summary")).toHaveValue(summary);

  // Månadsrapportens avsnitt 6 (utkastet för januari).
  await go(page, info, `/rapporter/${NADIA_JAN_REPORT}`);
  const sec6 = main(page).locator("section", { has: page.getByRole("heading", { name: /^6\.\s*Avvikelse, risk och åtgärd/ }) }).first();
  await expect(sec6).toContainText("Deltagaren vill inte ta del av insatsen.");

  // December: bedömningen är godkänd – ingen kryssruta.
  await go(page, info, `/manadsbedomning/${NADIA}?manad=2026-12`);
  await expect(main(page)).toContainText(/Godkänd|Bedömningen är godkänd/);
  await expect(page.locator("#cm-ovrig")).toHaveCount(0);
  expect(errors).toEqual([]);
});
