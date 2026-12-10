// Delmål för progressionerna (Karims beslut 2026-11-11). Samma steg mot prototypen och appen: avtalsansvarig lägger till ett
// delmål i katalogen (/avtal/delmal) som räknas mot steg 1 – genomförd branschintroduktion; coachen skapar en gruppaktivitet som
// tränar delmålet och registrerar Nadias närvaro; deltagarkortet visar Tränar (automatiskt); coachen markerar delmålet uppnått och
// punkten i steg 1 under Progression och resultat blir uppfylld; kommunen ser inget av det. Karims beslut 2026-12-01: katalogen
// erbjuder Genomförd teknisk kompetensutveckling i steg 2, och delmålet Genomfört teknisk kompetensutveckling räknas mot den.
// Karims beslut 2026-12-03 (G2, fråga 43 – "Nej, delmålet räcker"): punkten blir uppfylld av delmålet, utan aktivitet i en
// mötesrapport. Karims beslut 2026-12-09 (steg 0, ingen AI): coachen kryssar i Uppnådda delmål när hen skriver en anteckning – delmålet
// blir Uppnått med anteckningen som underlag och steg 2 skickas till kommunen automatiskt.
// Bara påhittade uppgifter.
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { isDemo, loaded, open, switchPersona } from "./helpers";

const JOHAN = { userId: "u-johan", role: "avtalsansvarig" };
const COACH = { userId: "u-amira", role: "coach" };
const MARIA = { userId: "k-maria", role: "kommun_handlaggare" };
const NADIA = "case-260143";
const GOAL = "Har provat på ett yrkesmoment i köket";
const AREA = "Yrkesfärdigheter/praktisk förmåga";

const main = (page: Page) => page.locator("#main");
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: typeof name === "string" });
const toasts = (page: Page) => page.locator("div[role=status][data-print=hide]");
const card = (page: Page, title: string) => main(page).locator("section").filter({ has: page.getByRole("heading", { name: title, exact: true }) }).first();
function currentPath(page: Page, info: TestInfo): string {
  const u = new URL(page.url());
  return isDemo(info) ? decodeURIComponent(u.hash.replace(/^#/, "")) : `${u.pathname}${u.search}`;
}
async function go(page: Page, info: TestInfo, to: string) {
  if (isDemo(info)) await page.evaluate((p) => { window.location.hash = p; }, to);
  else {
    await page.goto(to);
    await loaded(page);
  }
  await expect(main(page)).toBeVisible();
}
/** Byt testperson utan att nollställa det man gjort. */
async function switchUser(page: Page, info: TestInfo, as: { userId: string; role: string }, to: string) {
  if (isDemo(info)) {
    await page.evaluate((a) => localStorage.setItem("miljonmatch-prototyp-v2-persona", JSON.stringify(a)), as);
    await page.evaluate((p) => { window.location.hash = p; }, to);
    await page.reload();
  } else {
    await switchPersona(page, as);
    await page.goto(to);
    await loaded(page);
  }
  await expect(main(page)).toBeVisible();
}

test("Delmål: avtalsansvarig lägger till – coachen tränar det i en gruppaktivitet, närvaron ger Tränar, Uppnått uppfyller steg 1 – kommunen ser inget", async ({ page }, info) => {
  // 1. Avtalsansvarig: katalogen per progressionsområde, ett nytt delmål som räknas mot steg 1.
  const errors = await open(page, info, "/avtal/delmal", JOHAN);
  await expect(page.getByRole("heading", { level: 1, name: "Delmål" })).toBeVisible();
  const area = card(page, AREA);
  await expect(area).toContainText("Genomfört branschintroduktion");
  await btn(area, `Lägg till delmål – ${AREA}`).click();
  const add = page.getByRole("dialog", { name: `Lägg till delmål – ${AREA}` });
  await add.getByLabel("Delmål").fill(GOAL);
  // Punkterna: fyra i steg 1 och sju i steg 2 – teknisk kompetens sist i steg 2, aldrig i steg 1.
  await expect(add.getByRole("checkbox", { name: /^Steg 1 · / })).toHaveCount(4);
  await expect(add.getByRole("checkbox", { name: /^Steg 2 · / })).toHaveCount(7);
  await expect(add.getByRole("checkbox", { name: /^Steg 2 · / }).last()).toHaveAccessibleName("Steg 2 · Genomförd teknisk kompetensutveckling");
  await expect(add.getByRole("checkbox", { name: "Steg 1 · Genomförd teknisk kompetensutveckling" })).toHaveCount(0);
  await add.getByLabel("Steg 1 · Genomförd branschintroduktion").check();
  await btn(add, "Lägg till").click();
  await expect(add).toHaveCount(0);
  await expect(toasts(page)).toContainText(`${GOAL} är tillagt.`);
  const row = area.locator("[data-delmal]").filter({ hasText: GOAL });
  await expect(row).toContainText("Genomförd branschintroduktion");
  // Delmålet för teknisk kompetensutveckling räknas mot punkten i steg 2.
  const digital = card(page, "Digital självständighet");
  await expect(digital.locator("[data-delmal]").filter({ hasText: "Genomfört teknisk kompetensutveckling" })).toContainText("Steg 2 · Genomförd teknisk kompetensutveckling");

  // 2. Coachen: en gruppaktivitet i morse som tränar delmålet, med Nadia.
  await switchUser(page, info, COACH, "/aktiviteter/ny");
  await expect(page.getByRole("heading", { level: 1, name: "Ny aktivitet" })).toBeVisible();
  await page.locator("#ny-akt-namn").fill("Kök och servering");
  await page.locator("#ny-akt-datum").fill("2027-02-01");
  await page.locator("#ny-akt-tid").fill("08:00");
  const picker = page.getByTestId("tranar-delmal");
  await btn(picker, "Välj delmål").click();
  await picker.getByLabel(GOAL).check();
  await expect(picker).toContainText("Tränar delmål (1)");
  await page.locator("#ny-bjud-sok").fill("Nadia");
  await page.locator(`#ny-bjud-${NADIA}`).check();
  await btn(page, "Skapa aktiviteten med 1 deltagare").click();
  await expect(toasts(page)).toContainText("Aktiviteten är skapad med 1 deltagare.");
  await expect.poll(() => currentPath(page, info)).toMatch(/^\/aktiviteter\/[^/]+$/);
  await expect(main(page)).toContainText(GOAL);
  const nadia = page.getByTestId("aktivitet-deltagare").filter({ hasText: "Nadia Warsame" });
  const att = nadia.getByRole("group", { name: "Närvaro för Nadia Warsame" });
  await btn(att, "Närvarande").click();
  await expect(btn(att, "Närvarande")).toHaveAttribute("aria-pressed", "true");

  // 3. Deltagarkortet: punkten i steg 1 är inte uppfylld under Progression och resultat (gamla nyckeln handelser). Delmålen har
  // en egen flik (Karims beslut 2026-11-25): Tränar (automatiskt) – coachen markerar delmålet uppnått i dag.
  await go(page, info, `/arenden/${NADIA}?flik=handelser`);
  await expect(page.getByRole("tab", { name: /^Progression och resultat/ })).toHaveAttribute("aria-selected", "true");
  const steps = card(page, "Progression och resultat");
  await expect(steps.getByTestId("steg-punkter").first()).toContainText("Genomförd branschintroduktion: Inte uppfyllt");
  await expect(card(page, "Delmål"), "delmålen står inte längre under Progression och resultat").toHaveCount(0);
  await page.getByRole("tab", { name: /^Delmål/ }).click();
  await expect.poll(() => currentPath(page, info)).toBe(`/arenden/${NADIA}?flik=delmal`);
  const goals = card(page, "Delmål");
  const goal = goals.locator("[data-delmal]").filter({ hasText: GOAL });
  await expect(goal).toContainText("Tränar (automatiskt)");
  await btn(goal, `Markera uppnått – ${GOAL}`).click();
  const dlg = page.getByRole("dialog", { name: "Markera uppnått" });
  await expect(dlg).toContainText(GOAL);
  await btn(dlg, "Markera uppnått").click();
  await expect(dlg).toHaveCount(0);
  await expect(toasts(page)).toContainText(`${GOAL}: uppnått.`);
  await expect(goal).toContainText("Uppnått 1 feb 2027");
  await expect(btn(goal, `Ångra – ${GOAL}`)).toBeVisible();
  await page.getByRole("tab", { name: /^Progression och resultat/ }).click();
  // Delmålet räcker (Karims beslut 2026-12-03, G2): punkten är uppfylld utan aktivitet i en mötesrapport.
  await expect(steps.getByTestId("steg-punkter").first()).toContainText(`Genomförd branschintroduktion: Uppfyllt – ${GOAL}`);
  await expect(steps).not.toContainText("är inte ikryssad i någon godkänd mötesrapport");
  expect(await main(page).innerText()).not.toMatch(/undefined|NaN|\[object Object\]/);

  // 4. Kommunen: deltagarens sida i portalen har inga delmål.
  await switchUser(page, info, MARIA, `/portal/deltagare/${NADIA}`);
  await expect(main(page)).toContainText("BOT-26-0143");
  const text = await main(page).innerText();
  expect(text).not.toContain(GOAL);
  expect(text).not.toMatch(/Delmål|Tränar|Genomfört branschintroduktion/);
  expect(errors).toEqual([]);
});

// Karims beslut 2026-12-09 – Uppnådda delmål i anteckningen (steg 0, ingen AI): "annars blir det dubbel registrering". BOT-26-0130
// (Mehmet, huvudcoach Amira, beställd 1 dec 2026, start 11 dec 2026) har inget anspråk för steg 2. Delmålet Påbörjat praktik eller
// arbetsträning räcker för steg 2 (G2), som skickas till kommunen automatiskt (G).
test("Uppnådda delmål i anteckningen: delmålet blir Uppnått med anteckningen som underlag och steg 2 skickas till kommunen automatiskt", async ({ page }, info) => {
  const MEHMET = "case-260130";
  const PRAKTIK = "Påbörjat praktik eller arbetsträning";
  const BODY = "Samtal om veckan. Har börjat arbetsträna på lagret.";
  const errors = await open(page, info, `/arenden/${MEHMET}?flik=anteckningar`, COACH);
  await btn(main(page), "Skriv anteckning").click();
  const dlg = page.getByRole("dialog", { name: "Skriv anteckning" });
  await dlg.locator("#note-kind").selectOption("conversation");
  await dlg.locator("#note-body").fill(BODY);
  const picker = dlg.getByTestId("uppnadda-delmal");
  await expect(picker).toContainText("Uppnådda delmål");
  await btn(picker, "Välj delmål").click();
  await picker.getByLabel(PRAKTIK).check();
  await expect(picker).toContainText("Uppnådda delmål (1)");

  // Ett datum före insatsens start stoppas i dialogen innan något sparas – felet står vid Datum och dialogen står kvar.
  await dlg.locator("#note-date").fill("2026-12-05");
  await btn(dlg, "Spara anteckningen").click();
  await expect(dlg).toContainText("Datumet kan inte vara före startdatumet 11 dec 2026.");
  await expect(dlg.locator("#note-date")).toHaveAttribute("aria-invalid", "true");
  await expect(main(page)).not.toContainText(BODY);

  // Dagens datum: anteckningen och delmålet sparas, steg 2 skickas – kvittensen säger det.
  await dlg.locator("#note-date").fill("2027-02-01");
  await btn(dlg, "Spara anteckningen").click();
  await expect(dlg).toHaveCount(0);
  await expect(toasts(page)).toContainText("Anteckningen är sparad. 1 delmål är uppnått. Steg 2 är skickat till kommunen.");
  await expect(main(page)).toContainText(BODY);

  // Fliken Delmål: Uppnått i dag med anteckningen som underlag.
  await page.getByRole("tab", { name: /^Delmål/ }).click();
  await expect.poll(() => currentPath(page, info)).toBe(`/arenden/${MEHMET}?flik=delmal`);
  const goal = card(page, "Delmål").locator("[data-delmal]").filter({ hasText: PRAKTIK });
  await expect(goal).toContainText("Uppnått 1 feb 2027");
  await expect(goal.locator("[data-delmal-underlag]")).toHaveText("Anteckning 1 feb 2027");
  await expect(btn(goal, `Ångra – ${PRAKTIK}`)).toBeVisible();

  // Progression och resultat: punkten är uppfylld och steg 2 är skickat till kommunen automatiskt – ingen knapp Skicka.
  await page.getByRole("tab", { name: /^Progression och resultat/ }).click();
  const steps = card(page, "Progression och resultat");
  await expect(steps).toContainText("Praktik eller arbetsträning: Uppfyllt");
  await expect(steps).toContainText("Skickad till kommunen automatiskt");
  await expect(steps.getByRole("button", { name: "Skicka till kommunen" })).toHaveCount(0);
  expect(await main(page).innerText()).not.toMatch(/undefined|NaN|\[object Object\]/);
  expect(errors).toEqual([]);
});
