// Punkterna i steg 1–2 kryssas i direkt på kortet Progression och resultat (Karims beslut 2026-11-25). Samma test mot prototypen och
// appen: coachen öppnar BOT-26-0130 (Mehmet, huvudcoach Amira, inga uppnådda delmål) → Progression och resultat → Förbättrade
// ansökningshandlingar (med tangentbordet) → kryssar i två delmål → Spara: punkten är uppfylld och fliken Delmål visar båda som
// Uppnått. Påbörjat praktik eller arbetsträning räcker för steg 2, som skickas till kommunen automatiskt (Karims beslut 2026-12-03,
// G och G2). Ett kryss som tas bort är Ångra. Chefen läser punkterna utan att kunna kryssa i. Karims beslut 2026-12-01: Genomförd
// teknisk kompetensutveckling är en punkt i steg 2 – delmålet Genomfört teknisk kompetensutveckling ger steg 2. Karims beslut
// 2026-12-09: punktens dialog har också AI-delmålen (ett kryss räcker).
// Bara påhittade uppgifter.
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { isDemo, open } from "./helpers";

const AMIRA = { userId: "u-amira", role: "coach" };
const KARIN = { userId: "u-karin", role: "chef" };
const MEHMET = "case-260130";
const ANS = "Förbättrade ansökningshandlingar";
const CV = "Har ett uppdaterat CV";
const BREV = "Har ett personligt brev";
const PRAKTIK = "Påbörjat praktik eller arbetsträning";

const main = (page: Page) => page.locator("#main");
const toasts = (page: Page) => page.locator("div[role=status][data-print=hide]");
const card = (page: Page, title: string) => main(page).locator("section").filter({ has: page.getByRole("heading", { name: title, exact: true }) }).first();
const item = (scope: Locator, label: string) => scope.getByRole("button", { name: new RegExp(`^${label}:`) });
function currentPath(page: Page, info: TestInfo): string {
  const u = new URL(page.url());
  return isDemo(info) ? decodeURIComponent(u.hash.replace(/^#/, "")) : `${u.pathname}${u.search}`;
}

test("coachen kryssar i två delmål under Förbättrade ansökningshandlingar – punkten är uppfylld och fliken Delmål visar Uppnått", async ({ page }, info) => {
  const errors = await open(page, info, `/arenden/${MEHMET}?flik=handelser`, AMIRA);
  await expect(page.getByRole("tab", { name: /^Progression och resultat/ })).toHaveAttribute("aria-selected", "true");
  const steps = card(page, "Progression och resultat");
  await expect(steps).toContainText("Steg 1 · Dokumenterad progression");
  // Ingen knapp i kortets huvud och ingen förklaring av stegen – bara stegen med sitt läge.
  await expect(steps.getByRole("button", { name: /^Skapa underlag/ })).toHaveCount(0);
  await expect(steps).not.toContainText("Så fungerar stegen");
  await expect(steps).not.toContainText("Skapa anspråket för steg 3 först");
  await expect(steps).not.toContainText("Inget anspråk än");

  // 1. Punkten är en knapp (minst 44 × 44 px) med läget i text – öppnas med tangentbordet.
  const ans = item(steps, ANS);
  await expect(ans).toHaveText(`${ANS}: Inte uppfyllt (0 av 2)`);
  await expect(ans).toHaveAttribute("aria-haspopup", "dialog");
  const box = (await ans.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.width).toBeGreaterThanOrEqual(44);
  await ans.focus();
  await page.keyboard.press("Enter");

  // 2. Dialogen: rubriken är punkten, delmålen med läget, datum i dag.
  const dlg = page.getByRole("dialog", { name: ANS });
  await expect(dlg).toBeVisible();
  const goals = dlg.getByTestId("punkt-delmal");
  await expect(goals.locator("[data-punkt-delmal]")).toHaveCount(4);
  await expect(goals.locator("[data-punkt-delmal]").filter({ hasText: CV })).toContainText("Inte påbörjat");
  await expect(dlg.getByLabel("Datum")).toHaveValue("2027-02-01");
  await dlg.getByLabel(CV).check();
  await dlg.getByLabel(BREV).check();
  await dlg.getByRole("button", { name: "Spara", exact: true }).click();
  await expect(dlg).toHaveCount(0);
  await expect(toasts(page)).toContainText(`${ANS}: sparat.`);

  // 3. Punkten är uppfylld direkt.
  await expect(item(steps, ANS)).toHaveText(`${ANS}: Uppfyllt – ${CV}, ${BREV}`);

  // 4. Påbörjat praktik eller arbetsträning: delmålet räcker (Karims beslut 2026-12-03, G2 – ingen aktivitet krävs) – punkten är
  // uppfylld och steg 2 skickas till kommunen automatiskt (G). Punkterna i steg 2 står sedan som de skickades.
  await item(steps, "Praktik eller arbetsträning").click();
  const dlg2 = page.getByRole("dialog", { name: "Praktik eller arbetsträning" });
  await dlg2.getByLabel(PRAKTIK).check();
  await dlg2.getByRole("button", { name: "Spara", exact: true }).click();
  await expect(dlg2).toHaveCount(0);
  await expect(toasts(page)).toContainText("Praktik eller arbetsträning: sparat. Steg 2 är skickat till kommunen.");
  await expect(steps).toContainText("Praktik eller arbetsträning: Uppfyllt");
  await expect(steps).toContainText("Skickad till kommunen automatiskt");

  // 5. Fliken Delmål visar samma: båda uppnådda i dag.
  await page.getByRole("tab", { name: /^Delmål/ }).click();
  await expect.poll(() => currentPath(page, info)).toBe(`/arenden/${MEHMET}?flik=delmal`);
  const tab = card(page, "Delmål");
  for (const g of [CV, BREV, PRAKTIK]) await expect(tab.locator("[data-delmal]").filter({ hasText: g })).toContainText("Uppnått 1 feb 2027");

  // 6. Ett kryss som tas bort är Ångra: tillbaka till Tränar (förvalt) – punkten är inte längre uppfylld.
  await page.getByRole("tab", { name: /^Progression och resultat/ }).click();
  await item(steps, ANS).click();
  const dlg3 = page.getByRole("dialog", { name: ANS });
  await expect(dlg3.getByLabel(CV)).toBeChecked();
  await expect(dlg3.getByLabel(BREV)).toBeChecked();
  await expect(dlg3.getByText("Ångra uppnått – ändra till")).toHaveCount(0);
  await dlg3.getByLabel(BREV).uncheck();
  await expect(dlg3.getByText("Ångra uppnått – ändra till")).toBeVisible();
  await dlg3.getByRole("button", { name: "Spara", exact: true }).click();
  await expect(dlg3).toHaveCount(0);
  await expect(item(steps, ANS)).toHaveText(`${ANS}: Inte uppfyllt (1 av 2) – ${CV}`);
  await page.getByRole("tab", { name: /^Delmål/ }).click();
  const brev = tab.locator("[data-delmal]").filter({ hasText: BREV });
  await expect(brev).toContainText("Tränar");
  await expect(brev).not.toContainText("Uppnått");
  await expect(tab.locator("[data-delmal]").filter({ hasText: CV })).toContainText("Uppnått 1 feb 2027");
  expect(await main(page).innerText()).not.toMatch(/undefined|NaN|\[object Object\]/);
  expect(errors).toEqual([]);
});

test("teknisk kompetens är en punkt i steg 2 (Karims beslut 2026-12-01): coachen kryssar i delmålet – förslaget till steg 2", async ({ page }, info) => {
  const TECH = "Genomförd teknisk kompetensutveckling";
  const TECH_GOAL = "Genomfört teknisk kompetensutveckling";
  const errors = await open(page, info, `/arenden/${MEHMET}?flik=handelser`, AMIRA);
  const steps = card(page, "Progression och resultat");
  // Punkten står sist i steg 2 – aldrig i steg 1.
  const lists = steps.getByTestId("steg-punkter");
  await expect(lists).toHaveCount(2);
  await expect(lists.first()).not.toContainText(TECH);
  await expect(lists.nth(1).locator("li").last()).toHaveText(`${TECH}: Inte uppfyllt`);
  const tech = item(steps, TECH);
  await expect(tech).toHaveAttribute("aria-haspopup", "dialog");
  await tech.click();
  const dlg = page.getByRole("dialog", { name: TECH });
  // Karims beslut 2026-12-09 ("Ja, namn och punkter", SPEC §13 fråga 55): AI-delmålen 36–41 räknas också mot punkten – sju rutor, delmålet
  // för teknisk kompetensutveckling först.
  await expect(dlg.getByTestId("punkt-delmal").locator("[data-punkt-delmal]")).toHaveCount(7);
  await expect(dlg.getByTestId("punkt-delmal").locator("[data-punkt-delmal]").filter({ hasText: "AI: " })).toHaveCount(6);
  await expect(dlg.getByTestId("punkt-delmal").locator("[data-punkt-delmal]").filter({ hasText: TECH_GOAL })).toContainText("Inte påbörjat");
  await dlg.getByLabel(TECH_GOAL).check();
  await dlg.getByRole("button", { name: "Spara", exact: true }).click();
  await expect(dlg).toHaveCount(0);
  // Karims beslut 2026-12-03 (G): steget skickas till kommunen automatiskt – punkterna står som de skickades.
  await expect(toasts(page)).toContainText(`${TECH}: sparat. Steg 2 är skickat till kommunen.`);
  await expect(steps).toContainText(`${TECH}: Uppfyllt`);
  await expect(steps.getByRole("link", { name: /^Visa\s+steg 2/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test("chefen läser punkterna utan att kunna kryssa i", async ({ page }, info) => {
  const errors = await open(page, info, `/arenden/${MEHMET}?flik=handelser`, KARIN);
  const steps = card(page, "Progression och resultat");
  await expect(steps.getByTestId("steg-punkter").first()).toContainText(`${ANS}: Inte uppfyllt (0 av 2)`);
  await expect(steps.getByTestId("steg-punkter").getByRole("button")).toHaveCount(0);
  await expect(steps.getByRole("button", { name: /^Skapa underlag/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});
