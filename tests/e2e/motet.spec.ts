// Mötet (Karims beslut 2026-12-02): Hinder – Annat öppnar rutan Annat hinder; Avbryt under mötesformulären (mötesrapporten och
// kartläggningen) sparar det osparade och frågar Behåll utkastet / Ta bort utkastet. Veckomålet (Karims beslut 2026-12-09) är
// valfritt och frågas högst en gång per ISO-vecka. Samma test mot prototypen och appen.
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { isDemo, leaveWarnings, loaded, open } from "./helpers";

const AMIRA = { userId: "u-amira", role: "coach" };
const NADIA = "case-260143"; // BOT-26-0143, Amira
const AMAL = "case-270012"; // BOT-27-0012, Amira – kartläggningen är ett utkast i testdatat

const main = (page: Page) => page.locator("#main");
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: typeof name === "string" });
const group = (scope: Page | Locator, name: string) => scope.getByRole("group", { name, exact: true });
const autosave = (page: Page) => page.locator("[data-autosave]");
const askDialog = (page: Page) => page.getByRole("dialog", { name: "Du har inte sparat" });
const cancelDialog = (page: Page, name: string) => page.getByRole("dialog", { name });
const here = (page: Page, info: TestInfo) =>
  page.evaluate((demo) => (demo ? window.location.hash.slice(1) : window.location.pathname + window.location.search), isDemo(info));
async function settle(page: Page, info: TestInfo) {
  if (!isDemo(info)) await loaded(page);
  await page.waitForTimeout(150);
}
/** Navigera utan att nollställa testdatat (prototypen: hash-URL, appen: en ny sidladdning mot samma server). */
async function go(page: Page, info: TestInfo, to: string) {
  if (isDemo(info)) await page.evaluate((p) => { window.location.hash = p; }, to);
  else await page.goto(to);
  await expect.poll(() => here(page, info)).toBe(to);
  await settle(page, info);
}
/** Ett nytt möte efter ett godkänt möte i samma test: via deltagarkortet, så att mötessidan öppnas på nytt. */
async function nextMeeting(page: Page, info: TestInfo) {
  await go(page, info, `/arenden/${NADIA}?flik=avstamningar`);
  await go(page, info, `/avstamning/${NADIA}`);
  await expect(page.getByRole("heading", { level: 1, name: "Möte" })).toBeVisible();
}
/** Den skrivskyddade raden för veckans svar (termen och värdet). */
const kvValue = (page: Page, term: string) => page.locator("dt", { hasText: new RegExp(`^${term}$`) }).first().locator("xpath=following-sibling::dd[1]");
async function approveGreen(page: Page) {
  await btn(group(page, "Antal arbetsgivarkontakter"), "0").click();
  await group(page, "Samlad status").getByRole("button", { name: /Grön/ }).click();
  await btn(page, "Godkänn mötesrapporten").click();
  await expect(page.getByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" })).toBeVisible();
}

/** Nytt möte från deltagarkortets flik Möten – en vanlig navigering i appen, så att Avbryt går tillbaka dit. */
async function newMeetingFromCard(page: Page, info: TestInfo) {
  const errors = await open(page, info, `/arenden/${NADIA}?flik=avstamningar`, AMIRA);
  await main(page).getByRole("link", { name: /Nytt möte|Spela in mötet/ }).first().click();
  await expect.poll(() => here(page, info)).toMatch(new RegExp(`^/avstamning/${NADIA}`));
  await settle(page, info);
  await expect(page.getByRole("heading", { level: 1, name: "Möte" })).toBeVisible();
  return errors;
}

test("Hinder – Annat: rutan Annat hinder visas när Annat väljs och töms när Annat väljs bort; texten står i fliken Möten efter godkännandet", async ({ page }, info) => {
  const errors = await open(page, info, `/avstamning/${NADIA}`, AMIRA);
  const hinder = group(page, "Hinder");
  await expect(page.locator("#ci-obst-other")).toHaveCount(0);
  await btn(hinder, "Annat").click();
  await expect(page.getByLabel("Annat hinder")).toBeVisible();
  await page.locator("#ci-obst-other").fill("Barnomsorgen saknas på onsdagar");
  await btn(hinder, "Annat").click();
  await expect(page.locator("#ci-obst-other")).toHaveCount(0);
  await btn(hinder, "Annat").click();
  await expect(page.locator("#ci-obst-other")).toHaveValue("");
  await page.locator("#ci-obst-other").fill("Barnomsorgen saknas på onsdagar");
  await btn(hinder, "Språk").click();
  // Personnummer stoppas vid fältet.
  await page.locator("#ci-obst-other").fill("Ring 19900101-1239");
  await expect(autosave(page)).toHaveText("Det ser ut som ett personnummer i texten. Ta bort det – ärendenumret räcker.", { timeout: 6000 });
  await page.locator("#ci-obst-other").fill("Barnomsorgen saknas på onsdagar");
  await btn(page.locator("#ci-goal"), "Ja").click();
  await page.locator("#ci-nextgoal").fill("Skicka två ansökningar");
  await btn(group(page, "Antal arbetsgivarkontakter"), "0").click();
  await group(page, "Samlad status").getByRole("button", { name: /Grön/ }).click();
  await btn(page, "Godkänn mötesrapporten").click();
  await expect(page.getByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" })).toBeVisible();
  // Deltagarkortet: fliken Möten visar hindren med texten efter Annat.
  if (isDemo(info)) await page.evaluate((p) => { window.location.hash = p; }, `/arenden/${NADIA}?flik=avstamningar`);
  else await page.goto(`/arenden/${NADIA}?flik=avstamningar`);
  await settle(page, info);
  // Hindren i den ordning de valdes.
  await expect(main(page)).toContainText("Annat: Barnomsorgen saknas på onsdagar, Språk");
  expect(errors).toEqual([]);
});

test("Veckomålet: ett möte utan svar godkänns, nästa möte samma vecka frågar igen, och efter ett svar står veckans svar skrivskyddat", async ({ page }, info) => {
  const errors = await open(page, info, `/avstamning/${NADIA}`, AMIRA);
  // 1. Måndag 1 februari (v. 5): båda frågorna visas, men mötesrapporten godkänns utan svar på veckomålet.
  const question = await page.locator("#ci-goal").getAttribute("aria-label");
  expect(question).toMatch(/^Nådde deltagaren målet ”[^”]+”\?$/);
  await expect(page.locator("#ci-nextgoal")).toBeVisible();
  await approveGreen(page);
  // 2. Ett andra möte samma vecka: ingen rapport i veckan har svarat – samma fråga om samma mål och Nytt veckomål igen.
  await nextMeeting(page, info);
  await expect(page.locator("#ci-goal")).toHaveAttribute("aria-label", question!);
  await expect(page.getByText("Veckomål uppnått", { exact: true })).toHaveCount(0);
  await btn(page.locator("#ci-goal"), "Ja").click();
  await page.locator("#ci-nextgoal").fill("Skicka två ansökningar");
  await approveGreen(page);
  // 3. Ett tredje möte samma vecka: veckan har svaren – inga frågor, svaren står skrivskyddat.
  await nextMeeting(page, info);
  await expect(page.locator("#ci-goal")).toHaveCount(0);
  await expect(page.locator("#ci-nextgoal")).toHaveCount(0);
  await expect(kvValue(page, "Veckomål uppnått")).toHaveText("Ja");
  await expect(kvValue(page, "Veckomål")).toHaveText("Skicka två ansökningar");
  expect(errors).toEqual([]);
});

test("Avbryt i mötesrapporten: sparar först, Ta bort utkastet tar bort det och går tillbaka till kortet – ingen fråga från vakten", async ({ page }, info) => {
  const errors = await newMeetingFromCard(page, info);
  await page.locator("#ci-note").fill("Ett möte som inte blev av.");
  // Avbryt direkt (före autosparningen): det osparade sparas först, sedan frågar dialogen.
  await btn(page, "Avbryt").click();
  const dialog = cancelDialog(page, "Avbryt mötesrapporten?");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/Utkast sparat \d\d\.\d\d\./);
  // Behåll utkastet är förvalt (första knappen har fokus).
  await expect(btn(dialog, "Behåll utkastet")).toBeFocused();
  await btn(dialog, "Ta bort utkastet").click();
  await expect.poll(() => here(page, info)).toBe(`/arenden/${NADIA}?flik=avstamningar`);
  await settle(page, info);
  await expect(askDialog(page)).toHaveCount(0);
  await expect(page.getByText("Utkastet är borttaget.")).toBeVisible();
  await expect(main(page)).not.toContainText("utkast väntar på granskning");
  expect(leaveWarnings(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("Avbryt i mötesrapporten: Behåll utkastet – utkastet ligger kvar och kortet visar det; krysset stannar kvar", async ({ page }, info) => {
  const errors = await newMeetingFromCard(page, info);
  await page.locator("#ci-note").fill("Fortsätter i morgon.");
  await expect(autosave(page)).toHaveText(/^Utkast sparat \d\d\.\d\d$/, { timeout: 6000 });
  await btn(page, "Avbryt").click();
  const dialog = cancelDialog(page, "Avbryt mötesrapporten?");
  await expect(dialog).toBeVisible();
  // Krysset: dialogen stängs och formuläret står kvar.
  await dialog.getByRole("button", { name: "Stäng" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("#ci-note")).toHaveValue("Fortsätter i morgon.");
  await btn(page, "Avbryt").click();
  await btn(cancelDialog(page, "Avbryt mötesrapporten?"), "Behåll utkastet").click();
  await expect.poll(() => here(page, info)).toBe(`/arenden/${NADIA}?flik=avstamningar`);
  await settle(page, info);
  await expect(askDialog(page)).toHaveCount(0);
  await expect(main(page)).toContainText("1 utkast väntar på granskning");
  expect(leaveWarnings(page)).toBe(0);
  expect(errors).toEqual([]);
});

test("Avbryt utan något ifyllt: tillbaka direkt, inget utkast och ingen fråga", async ({ page }, info) => {
  const errors = await newMeetingFromCard(page, info);
  await btn(page, "Avbryt").click();
  await expect.poll(() => here(page, info)).toBe(`/arenden/${NADIA}?flik=avstamningar`);
  await settle(page, info);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(main(page)).not.toContainText("utkast väntar på granskning");
  expect(errors).toEqual([]);
});

test("Avbryt i kartläggningen: utkastet kan tas bort – sidan öppnad direkt går till deltagarkortet", async ({ page }, info) => {
  const errors = await open(page, info, `/kartlaggning/${AMAL}`, AMIRA);
  await expect(page.getByRole("heading", { level: 1, name: "Kartläggning vecka 1" })).toBeVisible();
  await btn(page, "Avbryt").click();
  const dialog = cancelDialog(page, "Avbryt kartläggningen?");
  await expect(dialog).toBeVisible();
  await expect(btn(dialog, "Behåll utkastet")).toBeFocused();
  await btn(dialog, "Ta bort utkastet").click();
  await expect.poll(() => here(page, info)).toBe(`/arenden/${AMAL}`);
  await settle(page, info);
  await expect(page.getByText("Utkastet är borttaget.")).toBeVisible();
  expect(leaveWarnings(page)).toBe(0);
  expect(errors).toEqual([]);
});
