// Nivåer, yrkesområden och taggar, filter och massanteckningar (coachmötet 2026-10-09, Karims beslut 3 och 4; Karims beslut
// 2026-10-22: grupperna är yrkesområdena, nivån krävs i kartläggningen och kan höjas). Samma steg mot prototypen och appen:
// coachen (Adam kartlägger – här som coachen Amira) sätter nivå och Vill arbeta i kartläggningen; deltagarkortet visar dem med
// yrkesområdet som text och Höj nivå under Fler åtgärder; ärendelistan filtrerar på yrkesområde, nivå och tagg; Grupper och nivåer; massanteckningar för ett
// yrkesområde; kommunen ser inget av det.
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { isDemo, open, openCardTab, switchPersona } from "./helpers";

const COACH = { userId: "u-amira", role: "coach" };
const MARIA = { userId: "k-maria", role: "kommun_handlaggare" };
const SARA = { userId: "u-sara", role: "samordnare" };
const SC = { nadia: "case-260143", amal: "case-270012" };

const main = (page: Page) => page.locator("#main");
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: typeof name === "string" }).first();
const card = (page: Page, title: string | RegExp) => page.locator("section").filter({ has: page.locator("h2", { hasText: title }) });
const relevant = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
/** Fler åtgärder i kortets huvud – där Höj nivå och Ändra nivå och yrkesområde står (U9: statusraden är bara text). */
async function moreActions(page: Page) {
  const group = page.getByRole("group", { name: "Åtgärder" });
  const toggle = group.getByRole("button", { name: "Fler åtgärder" });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  return page.locator(`#${await toggle.getAttribute("aria-controls")}`);
}

async function go(page: Page, info: TestInfo, to: string) {
  if (isDemo(info)) await page.evaluate((p) => { window.location.hash = p; }, to);
  else await page.goto(to);
  await expect(main(page)).toBeVisible();
}

test("kartläggningen: coachen sätter nivå och Vill arbeta – gruppen är yrkesområdet; sparas direkt och syns i deltagarkortet", async ({ page }, info) => {
  const errors = await open(page, info, `/kartlaggning/${SC.amal}`, COACH);
  const c = card(page, "Nivå och yrkesområde");
  // Märket säger att valen är interna – ingen förklarande rad (Karims designregel 2026-11-27).
  await expect(c).toContainText("Bara för Miljonbemanning");
  await expect(c).not.toContainText("Vem ser valen?");
  await expect(c).not.toContainText("Kommunen ser dem aldrig");
  await expect(c).toContainText("Välj nivå innan du godkänner kartläggningen");
  // Gruppen följer yrkesområdet – den väljs inte här, och fria grupper finns inte längre.
  await expect(c).toContainText("L – Övrigt");
  await expect(c.getByRole("button", { name: "Ny grupp" })).toHaveCount(0);
  const status = c.locator("[data-grouping-status]");
  await btn(c, "Nivå 2 – Behöver stöd för att komma igång").click();
  await expect(btn(c, "Nivå 2 – Behöver stöd för att komma igång")).toHaveAttribute("aria-pressed", "true");
  await expect(status).toHaveText(/Sparat \d\d\.\d\d/);
  // Nivån tas inte bort – "Ingen nivå än" finns inte längre som val.
  await expect(c.getByRole("button", { name: "Ingen nivå än" })).toHaveCount(0);
  await btn(c.getByRole("group", { name: "Vill arbeta" }), "Deltid").click();
  await expect(btn(c.getByRole("group", { name: "Vill arbeta" }), "Deltid")).toHaveAttribute("aria-pressed", "true");
  await expect(status).toHaveText(/Sparat \d\d\.\d\d/);
  await expect(c.getByTestId("nivahistorik")).toContainText("Nivå 2 från");
  // "En rad till coacherna" är borttagen (paket 1, C15) – anteckningen skrivs på deltagarkortets Översikt.
  await expect(c.getByLabel("En rad till coacherna (valfritt)")).toHaveCount(0);

  await go(page, info, `/arenden/${SC.amal}`);
  const row = page.locator("[data-grouping-row]");
  await expect(row).toContainText("Nivå 2 – Behöver stöd för att komma igång");
  await expect(row).toContainText("L – Övrigt");
  await expect(row).toContainText("Vill arbeta: Deltid");
  // Skriv anteckning på Översikt: samma dialog som Tidslinje, förvald Samtal med deltagaren och dagens datum.
  await btn(main(page), "Skriv anteckning").click();
  const note = page.getByRole("dialog", { name: "Skriv anteckning" });
  await expect(note.getByLabel("Vad gäller anteckningen?")).toHaveValue("conversation");
  await expect(note.getByLabel("Datum")).toHaveValue("2027-02-01");
  await note.locator("#note-body").fill("Vill börja med lager. Behöver stöd med CV.");
  await btn(note, "Spara anteckningen").click();
  await expect(note).toHaveCount(0);
  await expect(page.getByText("Anteckningen är sparad.")).toBeVisible();
  await openCardTab(page, "Tidslinje");
  await expect(main(page)).toContainText("Vill börja med lager. Behöver stöd med CV.");
  expect(relevant(errors)).toEqual([]);
});

test("deltagarkortet: Höj nivå ett steg och Ändra nivå och yrkesområde öppnar samma val; ärendelistan filtrerar på yrkesområde, nivå och tagg", async ({ page }, info) => {
  const errors = await open(page, info, `/arenden/${SC.nadia}`, COACH);
  const row = page.locator("[data-grouping-row]");
  await expect(row).toContainText("Nivå 4 – Nära arbete");
  await expect(row).toContainText("G – Lager och logistik");
  // Statusraden är bara text (U9) – Höj nivå och Ändra nivå och yrkesområde står under Fler åtgärder.
  await expect(row.getByRole("button")).toHaveCount(0);
  await btn(await moreActions(page), /^Höj nivå/).click();
  await expect(page.getByText(/Nivån är höjd till Nivå 5 – Redo för arbete\./)).toBeVisible();
  await expect(row).toContainText("Nivå 5 – Redo för arbete");
  // Nivå 5 är den högsta – ingen Höj nivå under Fler åtgärder.
  const more = await moreActions(page);
  await expect(more.getByRole("button", { name: /^Ändra nivå och yrkesområde/ })).toBeVisible();
  await expect(more.getByRole("button", { name: /^Höj nivå/ })).toHaveCount(0);
  await btn(more, /^Ändra nivå och yrkesområde/).click();
  const dialog = page.getByRole("dialog", { name: "Nivå och yrkesområde" });
  // Valen är interna: i dialogen (utan kortets märke) står det som en rad i uppgifterna.
  await expect(dialog.locator('dt:text-is("Vem ser valen?") + dd')).toHaveText("Bara Miljonbemanning");
  await expect(btn(dialog, "Nivå 5 – Redo för arbete")).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId("nivahistorik")).toContainText("Nivå 3 från");
  await expect(dialog.getByTestId("nivahistorik")).toContainText("Nivå 4 från");
  // Raden till coacherna finns inte längre i dialogen (paket 1, C15).
  await expect(dialog.getByLabel("En rad till coacherna (valfritt)")).toHaveCount(0);
  await btn(dialog, "Klar").click();
  await expect(dialog).toHaveCount(0);

  await go(page, info, "/arenden?vilka=alla");
  await expect(page.getByRole("columnheader", { name: "Nivå" })).toBeVisible();
  await page.getByLabel("Nivå", { exact: true }).selectOption({ label: "Nivå 5 – Redo för arbete" });
  await expect(main(page)).toContainText("BOT-26-0143");
  await page.getByLabel("Yrkesområde", { exact: true }).selectOption("F");
  await expect(main(page)).not.toContainText("BOT-26-0143");
  await page.getByLabel("Yrkesområde", { exact: true }).selectOption("G");
  await page.getByLabel("Tagg", { exact: true }).selectOption({ label: "Vill arbeta: Heltid" });
  await expect(main(page)).toContainText("BOT-26-0143");
  // Bara id:n och koder i adressen – aldrig namnen.
  expect(page.url()).toMatch(/niva=grp-c-bot-niva-5/);
  expect(page.url()).toMatch(/omrade=G/);
  expect(decodeURIComponent(page.url())).not.toMatch(/Lager|Heltid|Nivå/);
  await expect(page.getByLabel("Grupp", { exact: true })).toHaveCount(0);

  // Coachens Närvaro: samma filter (Nadia har yrkesområde G, inte F).
  await go(page, info, "/narvaro?vecka=forra");
  await page.getByRole("button", { name: "Filtrera" }).click();
  await page.getByRole("button", { name: /^Alla \(\d+\)$/ }).click();
  await expect(main(page)).toContainText("Nadia Warsame");
  await page.getByLabel("Yrkesområde", { exact: true }).selectOption("F");
  await expect(main(page)).not.toContainText("Nadia Warsame");
  // Det valda filtret står som text bredvid Filtrera.
  await expect(page.getByTestId("narvaro-filtertext")).toContainText("Lokalvård");
  await expect(page.getByTestId("narvaro-rad").first()).toBeVisible();
  expect(relevant(errors)).toEqual([]);
});

test("Grupper och nivåer: de utan nivå överst, yrkesområdena med månadens träff eller Planera, nivåerna med deltagare och återkommande aktiviteter", async ({ page }, info) => {
  const errors = await open(page, info, "/grupper", COACH);
  await expect(page.getByRole("heading", { level: 1, name: "Grupper och nivåer" })).toBeVisible();
  // Coachen når sidan i menyn under Min vardag (paket 1, C2).
  await expect(page.getByRole("navigation", { name: "Meny" }).getByRole("link", { name: "Grupper och nivåer" })).toBeVisible();
  // Utan nivå – att kartlägga står överst, med antalet i rubriken.
  const headings = await main(page).locator("h2").allInnerTexts();
  expect(headings[0]).toMatch(/^Utan nivå – att kartlägga \(\d+\)$/i);
  const areas = card(page, "Yrkesområden");
  // Tolv yrkesområden: listan är ihopfälld med en sammanfattning tills Visa yrkesområdena trycks.
  await expect(areas.getByRole("heading", { name: "Yrkesområden (12)" })).toBeVisible();
  await expect(areas.getByTestId("omraden-summa")).toContainText("av 12 yrkesområden har en träff planerad i februari");
  await expect(areas.getByTestId("yrkesomrade").first()).toBeHidden();
  await btn(areas, "Visa yrkesområdena (12)").click();
  await expect(btn(areas, "Dölj yrkesområdena")).toHaveAttribute("aria-expanded", "true");
  const g = areas.getByTestId("yrkesomrade").filter({ hasText: "G – Lager och logistik" });
  await expect(g).toContainText("aktiva deltagare");
  await expect(g).toContainText("Yrkesområdesträff: lager och logistik");
  const e = areas.getByTestId("yrkesomrade").filter({ hasText: "E – Transport och åkeri" });
  await expect(e).toContainText("Ingen träff planerad i februari");
  const levels = card(page, "Nivåer");
  // Nivåns avsnitt efter rubriken (Nivå 3:s avsnitt nämner också Nivå 4 – i Höj nivå till nästa nivå).
  const n4 = levels.getByRole("region", { name: "Nivå 4 – Nära arbete", exact: true });
  await expect(n4).toContainText("Jobbsök och CV – måndag och onsdag 13.30");
  // Många deltagare på nivån: listan är ihopfälld, antalet står på knappen.
  await expect(n4.getByRole("link", { name: /Nadia Warsame/ })).toBeHidden();
  await btn(n4, /^Visa deltagarna \(\d+\)/).click();
  await expect(n4.getByRole("link", { name: /Nadia Warsame/ })).toBeVisible();
  await expect(card(page, "Utan nivå – att kartlägga").getByTestId("utan-niva").filter({ hasText: "BOT-27-0012" })).toHaveCount(1);
  for (const word of ["Måndagsgruppen", "Lagergruppen", "Höstgruppen", "Ny grupp"]) await expect(main(page)).not.toContainText(word);
  // Planera: Ny aktivitet med yrkesområdet förvalt – deltagarna räknas direkt.
  // Planera är en länk till Ny aktivitet (den här månadens först).
  await e.getByRole("link", { name: /^Planera/ }).first().click();
  await expect(page.getByRole("heading", { level: 1, name: "Ny aktivitet" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Yrkesområde" })).toHaveAttribute("aria-selected", "true");
  // Fliken heter Yrkesområde (flikpanelen är märkt med fliken) – valet är rullistan, och dess etikett säger att nya bjuds in.
  await expect(page.getByRole("combobox", { name: "Yrkesområde (nya deltagare bjuds in automatiskt)", exact: true })).toHaveValue("E");
  // Namnet och typen som månadens träffar har (paket 1, C12).
  await expect(page.locator("#ny-akt-namn")).toHaveValue("Yrkesområdesträff: transport och åkeri");
  await expect(page.locator("#ny-akt-typ")).toHaveValue("annat");
  await expect(main(page).getByRole("status").filter({ hasText: "just nu" })).toHaveText("4 deltagare just nu.");
  expect(relevant(errors)).toEqual([]);
});

test("Grupper och nivåer: Höj nivå kan ångras och fokus stannar på Ångra; samordnaren väljer nivån direkt för den utan nivå", async ({ page }, info) => {
  const errors = await open(page, info, "/grupper", COACH);
  const levels = card(page, "Nivåer");
  const n4 = levels.getByRole("region", { name: "Nivå 4 – Nära arbete", exact: true });
  await btn(n4, /^Visa deltagarna \(\d+\)/).click();
  await btn(n4, /^Höj nivå för Nadia Warsame/).click();
  const last = page.getByTestId("senaste-hojning");
  await expect(last).toContainText("Nadia Warsame är nu på Nivå 5");
  const undo = btn(last, /^Ångra/);
  await expect(undo).toBeFocused();
  await expect(n4.getByRole("link", { name: /Nadia Warsame/ })).toHaveCount(0);
  await undo.click();
  await expect(page.getByText(/Ändringen är ångrad\. Nadia Warsame är på Nivå 4 – Nära arbete igen/).first()).toBeVisible();
  await expect(last).toHaveCount(0);
  await expect(n4.getByRole("link", { name: /Nadia Warsame/ })).toBeVisible();
  // Samordnaren når inte sidan Kartläggning – raden har Välj nivå i stället.
  if (isDemo(info)) await open(page, info, "/grupper", SARA);
  else {
    await switchPersona(page, SARA);
    await page.goto("/grupper");
  }
  const amal = card(page, "Utan nivå – att kartlägga").getByTestId("utan-niva").filter({ hasText: "BOT-27-0012" });
  await expect(amal).not.toContainText("Öppna kartläggningen");
  await btn(amal, /^Välj nivå/).click();
  const dialog = page.getByRole("dialog", { name: /^Välj nivå för / });
  await btn(dialog, "Nivå 2 – Behöver stöd för att komma igång").click();
  await btn(dialog, "Spara").click();
  await expect(dialog).toHaveCount(0);
  await expect(card(page, "Utan nivå – att kartlägga").getByTestId("utan-niva").filter({ hasText: "BOT-27-0012" })).toHaveCount(0);
  expect(relevant(errors)).toEqual([]);
});

test("massanteckningar för ett yrkesområde: en anteckning per ifylld rad, tomma hoppas över, personnummer stoppas vid raden", async ({ page }, info) => {
  const errors = await open(page, info, "/anteckningar", COACH);
  await page.getByLabel("Visa", { exact: true }).selectOption({ label: "Ett yrkesområde" });
  await page.getByLabel("Yrkesområde", { exact: true }).selectOption("G");
  const rows = page.locator("[data-mass-note-row]");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(2);
  await expect(page.getByLabel("Datum", { exact: true })).toHaveValue("2027-02-01");
  const save = page.getByRole("button", { name: /^Spara \d+ anteckning/ });
  await expect(save).toHaveText("Spara 0 anteckningar");
  await rows.nth(0).locator("textarea").fill("Var med på gruppträffen och pratade om CV.");
  await rows.nth(1).locator("textarea").fill("Personnummer 850101-1234 stod på lappen.");
  await expect(save).toHaveText("Spara 2 anteckningar");
  await save.click();
  await expect(rows.nth(1)).toContainText("Det ser ut som ett personnummer");
  await expect(main(page)).toContainText("Inget är sparat");
  await rows.nth(1).locator("textarea").fill("Kom sent men deltog.");
  await save.click();
  await expect(page.getByText("2 anteckningar är sparade.")).toBeVisible();
  await expect(save).toHaveText("Spara 0 anteckningar");
  expect(relevant(errors)).toEqual([]);
});

test("massanteckningar: samordnaren börjar med Ett yrkesområde och sidan säger vad hon ska välja (paket 1, S18)", async ({ page }, info) => {
  const errors = await open(page, info, "/anteckningar", SARA);
  await expect(page.getByLabel("Visa", { exact: true })).toHaveValue("omrade");
  await expect(main(page)).toContainText("Välj ett yrkesområde");
  // Den tomma rutans rubrik räcker – ingen hjälptext under (Karims designregel 2026-11-27).
  await expect(main(page)).not.toContainText("Välj yrkesområde i rutan Yrkesområde ovanför");
  await page.getByLabel("Yrkesområde", { exact: true }).selectOption("G");
  await expect(page.locator("[data-mass-note-row]").first()).toBeVisible();
  // Coachen börjar med alla deltagare i avtalet (Karims beslut 2026-11-11: alla coacher ser alla deltagare).
  if (isDemo(info)) await open(page, info, "/anteckningar", COACH);
  else {
    await switchPersona(page, COACH);
    await page.goto("/anteckningar");
  }
  await expect(page.getByLabel("Visa", { exact: true })).toHaveValue("alla");
  expect(relevant(errors)).toEqual([]);
});

test("kommunen ser inget av nivåer och taggar", async ({ page }, info) => {
  const errors = await open(page, info, `/arenden/${SC.nadia}`, COACH);
  await expect(page.locator("[data-grouping-row]")).toContainText("Nivå 4 – Nära arbete");
  if (isDemo(info)) await open(page, info, `/portal/deltagare/${SC.nadia}`, MARIA);
  else {
    await switchPersona(page, MARIA);
    await page.goto(`/portal/deltagare/${SC.nadia}`);
  }
  await expect(main(page)).toContainText("BOT-26-0143");
  for (const word of ["Nivå 4", "Nära arbete", "Vill arbeta", "Heltid", "Nivå och yrkesområde", "Byt yrkesområde", "Jobbsök och CV"]) await expect(main(page)).not.toContainText(word);
  await go(page, info, "/portal/deltagare");
  await expect(main(page)).toContainText("Mina deltagare");
  await expect(main(page)).toContainText("Nadia Öztürk");
  for (const word of ["Nivå 4", "Vill arbeta"]) await expect(main(page)).not.toContainText(word);
  expect(relevant(errors)).toEqual([]);
});
