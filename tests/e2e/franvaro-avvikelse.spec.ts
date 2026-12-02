// Avvikelse vid ogiltig frånvaro över 20 % och Övrig avvikelse (Karims beslut 2026-11-25, SPEC §7.6, §7.7 och §7.12) – samma test
// mot prototypen och appen. Demoklockan: måndag 1 februari 2027 kl. 09.12.
//   1. Erik (coach) registrerar ogiltig frånvaro för BOT-26-0120 i vecka 4: januari blir 3 av 11 (27 %) – avvikelsen skapas direkt.
//      Min vecka → Följ upp har Avvikelse att åtgärda med bara ärendenumret och avvikelsens text. Deltagarkortet (Mer → Avvikelser)
//      visar märket Automatiskt och antalen; Fyll i åtgärd → flaggan försvinner.
//   2. Amira (coach) sparar en Övrig avvikelse i Nadias månadsbedömning för januari. Den står i avsnitt 6 i januaris
//      månadsrapport. December (godkänd bedömning) har ingen kryssruta.
//   3. Mötesrapportens avvikelse vid Röd samlad status: ett personnummer i texten ger felet vid fältet (samma text som servern),
//      ingen Stopp-ruta om något som saknas, och inget sparas förrän det är borta.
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
/** Samma text som DEVIATION_PNR_TEXT i src/core/deviations.ts. */
const PNR_TEXT = "Det ser ut som ett personnummer i texten. Ta bort det – ärendenumret räcker.";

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

  // Åtgärden är ifylld: flaggan är borta (testdatats öppna avvikelse i ett annat ärende, BOT-26-0159, står kvar).
  await go(page, info, "/min-vecka");
  await expect(followUp(page)).toBeVisible();
  await expect(followUp(page)).not.toContainText(`${CASE_NO}: ${TEXT}`);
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

test("mötesrapportens avvikelse vid Röd status: ett personnummer i texten ger felet vid fältet – inget sparas förrän det är borta", async ({ page }, info) => {
  const errors = await open(page, info, "/avstamning/case-260148", AMIRA);
  const group = (name: string) => page.getByRole("group", { name, exact: true });
  await group("Samlad status").getByRole("button", { name: /Röd/ }).click();
  await page.locator("#dev-desc").fill("Upprepad ogiltig frånvaro två onsdagar i rad");
  await page.locator("#dev-action").fill("Ring arbetsgivaren 0701234567 och boka ett möte.");
  await page.selectOption("#dev-owner", "u-amira");
  await page.getByRole("button", { name: /^Om en vecka/ }).click();
  await btn(group("Behöver kommunen fatta ett beslut?"), "Nej").click();
  await btn(page, "Spara utkast").click();
  // Felet står vid fältet och i felsammanfattningen – ingen Stopp-ruta om något som saknas.
  await expect(page.locator("#dev-action-error")).toHaveText(PNR_TEXT);
  await expect(page.locator("#dev-desc-error")).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: "Rätta det här innan du sparar" }).getByRole("link", { name: PNR_TEXT })).toBeVisible();
  await expect(page.getByText("Stopp: röd status kräver en avvikelse")).toHaveCount(0);
  await expect(page.locator("#dev-action")).toBeFocused();
  await expect(toasts(page).filter({ hasText: "Utkastet är sparat." })).toHaveCount(0);
  // Utan personnumret sparas utkastet.
  await page.locator("#dev-action").fill("Ring arbetsgivaren och boka ett möte.");
  await expect(page.locator("#dev-action-error")).toHaveCount(0);
  await btn(page, "Spara utkast").click();
  await expect(toasts(page).filter({ hasText: "Utkastet är sparat." })).toBeVisible();
  expect(errors).toEqual([]);
});
