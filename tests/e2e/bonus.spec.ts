// Bonusstegen (Karims beslut 2026-11-04, SPEC §7.17) från coachen till kommunen och ekonomen – samma test mot prototypen
// och appen. BOT-26-0043 (Erik, Maria) har förslag till bonussteg 3 och 5 från regeln; verifieringens datum saknas.
//   1. Erik granskar: det som saknas står på sidan, han fyller i datumet, sparar och skickar – inga belopp.
//   2. Maria: bonusanspråket står under Att göra – Läs och besluta, Godkänn, Bekräfta beslutet.
//   3. Lars (ekonom): februaris faktura har raden för bonussteg 3 med veckorna – fakturerad när anspråket skickades, och kommunens
//      beslut flyttar den inte (Karims beslut 2026-12-03). Ingen egen bonusfaktura.
// Bara påhittade uppgifter.
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { isDemo, open, switchPersona } from "./helpers";

const ERIK = { userId: "u-erik", role: "coach" };
const MARIA = { userId: "k-maria", role: "kommun_handlaggare" };
const LARS = { userId: "u-lars", role: "ekonom" };
const CASE = "case-260043";
const CASE_NO = "BOT-26-0043";
const PERSONA_KEY = "miljonmatch-prototyp-v2-persona";

const main = (page: Page) => page.locator("#main");
const toasts = (page: Page) => page.locator("div[role=status][data-print=hide]");
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: typeof name === "string" }).first();
const relevant = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
/** Belopp i kronor – får aldrig synas för coachen eller kommunen. */
const AMOUNT = /\d[  ]kr(?![a-zåäö])/i;

/** En annan testperson utan att nollställa det som gjorts i testet (prototypen spelar upp kommandologgen igen). */
async function goAs(page: Page, info: TestInfo, to: string, as: { userId: string; role: string }) {
  if (isDemo(info)) {
    await page.evaluate(({ key, as, to }) => {
      localStorage.setItem(key, JSON.stringify(as));
      window.location.hash = to;
    }, { key: PERSONA_KEY, as, to });
    await page.reload();
  } else {
    await switchPersona(page, as);
    await page.goto(to);
  }
  await expect(main(page)).not.toContainText("Hämtar…", { timeout: 15_000 });
}

test("bonussteg 3: coachen skickar, kommunen godkänner i portalen och ekonomen ser steget på månadens faktura", async ({ page }, info) => {
  // 1. Coachen: kortet Progression och resultat på deltagarkortet och granskningen (Karims beslut 2026-11-11: ordet bonus
  // syns bara för ekonomen).
  const errors = await open(page, info, `/arenden/${CASE}?flik=handelser`, ERIK);
  const bonusCard = main(page).locator("section").filter({ has: page.getByRole("heading", { name: "Progression och resultat", exact: true }) }).first();
  await expect(bonusCard).toContainText("Steg 3 · Arbete eller studier");
  await expect(bonusCard).not.toContainText(/bonus/i);
  await expect(bonusCard).toContainText("Förslag att granska");
  await expect(main(page)).not.toContainText(AMOUNT);
  await bonusCard.getByRole("link", { name: /^Granska och skicka\s+steg 3/ }).click();
  await expect(main(page)).toContainText("Steg 3 · Arbete eller studier");
  await expect(main(page)).toContainText("Fyll i verifieringens datum.");
  await page.getByLabel("Verifieringens datum").fill("2026-12-17");
  await page.getByLabel("Kommentar till kommunen").fill("Tillsvidareanställning som lagerarbetare.");
  await btn(main(page), "Spara").click();
  await expect(toasts(page)).toContainText("Sparat.");
  await expect(main(page)).toContainText("Allt som behövs finns.");
  await expect(main(page)).not.toContainText(AMOUNT);
  await btn(main(page), "Skicka till kommunen").click();
  const dialog = page.getByRole("dialog", { name: "Skicka till kommunen?" });
  await expect(dialog).toContainText("Mejlet har bara ärendenumret.");
  // Karims beslut 2026-12-03: steget faktureras när det skickas – dialogen säger det, utan belopp.
  await expect(dialog).toContainText("Steget kommer med på månadens faktura till kommunen.");
  await expect(dialog).not.toContainText(AMOUNT);
  await btn(dialog, "Skicka till kommunen").click();
  await expect(toasts(page)).toContainText("Steg 3 är skickat till kommunen.");
  await expect(main(page)).toContainText(CASE_NO);

  // 2. Kommunen: Att göra – Läs och besluta – Godkänn – Bekräfta beslutet (testdatats bonussteg 3 i BOT-26-0027 och det nya;
  // bonussteg 5 i BOT-26-0027 beslutas efter bonussteg 3 och räknas inte).
  await goAs(page, info, "/portal", MARIA);
  await expect(main(page)).toContainText("Att göra (2)");
  await expect(main(page)).toContainText(`Progression och resultat att besluta om – ${CASE_NO}`);
  await main(page).getByRole("link", { name: new RegExp(`^Läs och besluta\\s+om steg 3 för ${CASE_NO}`) }).click();
  // Karims designregel (2026-11-27): ingen ingress och ingen förklarande text – underlaget själv, i portalens 18 px (U31).
  await expect(main(page)).not.toContainText("Miljonbemanning redovisar progression och resultat enligt incitamentsmodellen.");
  await expect(main(page)).not.toContainText("Intyg och andra dokument finns inte i portalen.");
  const paper = main(page).locator('[data-print="paper"]');
  await expect(paper).toContainText(CASE_NO);
  for (const el of [paper.locator("td").first(), paper.locator("p").first()]) {
    expect(await el.evaluate((x) => getComputedStyle(x).fontSize), "underlaget i 18 px i portalen").toBe("18px");
  }
  await expect(main(page)).not.toContainText(AMOUNT);
  await btn(main(page), "Gå vidare till beslut").click();
  await expect(main(page).getByRole("heading", { level: 1 })).toContainText(`Ditt beslut om steg 3 för ${CASE_NO}`);
  await btn(page.getByRole("group", { name: "Godkänner du underlaget om progression och resultat?" }), "Godkänn").click();
  await btn(main(page), "Fortsätt").click();
  await expect(main(page)).toContainText(`Du godkänner steg 3 (Arbete eller studier) för ${CASE_NO}.`);
  await btn(main(page), "Bekräfta beslutet").click();
  await expect(main(page)).toContainText("Du har godkänt underlaget om progression och resultat");
  // Det beslutade läget visar inte underlaget – deltagaren och ärendenumret står som uppgifter under beskedet.
  await expect(main(page)).toContainText(CASE_NO);
  await expect(main(page)).not.toContainText(/bonus/i);
  await expect(main(page)).not.toContainText(AMOUNT);
  await goAs(page, info, "/portal", MARIA);
  await expect(main(page)).toContainText("Att göra (1)");

  // 3. Ekonomen: februaris faktura (förhandsvisningen) – en rad för bonussteg 3 med veckorna, skickat i februari. Kommunens
  // godkännande flyttar inte raden, och det finns ingen egen bonusfaktura (Karims beslut 2026-12-03).
  await goAs(page, info, `/ekonomi/2027-02/faktura/${CASE}`, LARS);
  await expect(main(page)).toContainText("Faktura februari 2027");
  await expect(main(page)).toContainText(`${CASE_NO} · Bonussteg 3 · Arbete eller studier`);
  await expect(main(page)).toContainText("BOT-BONUS-3");
  await expect(main(page)).toContainText(/deltagarvecka/);
  await expect(main(page)).toContainText(AMOUNT);
  await goAs(page, info, "/ekonomi/bonus/2027-02", LARS);
  await expect(main(page)).not.toContainText(`${CASE_NO} · Bonussteg 3`);
  expect(relevant(errors)).toEqual([]);
});

// ------------------------------------------------------------ Aktiviteter före progressionsersättning (Karims beslut 2026-12-02)
// BOT-26-0130 (Mehmet, huvudcoach Amira): ingen godkänd mötesrapport har Praktik/APL ikryssad. Delmålet Påbörjat praktik eller
// arbetsträning ger inget förslag – punkten visar aktiviteten som saknas. En godkänd mötesrapport med Praktik/APL ger förslaget
// till steg 2 direkt, och granskningen har inget aktivitetsfel.
test("steg 2: inget förslag förrän Praktik/APL är ikryssad i en godkänd mötesrapport – sedan förslaget direkt", async ({ page }, info) => {
  const AMIRA = { userId: "u-amira", role: "coach" };
  const MEHMET = "case-260130";
  const PUNKT = "Praktik eller arbetsträning";
  const MISSING = "Aktiviteten Praktik/APL är inte ikryssad i någon godkänd mötesrapport.";
  const stepsCard = () => main(page).locator("section").filter({ has: page.getByRole("heading", { name: "Progression och resultat", exact: true }) }).first();
  const errors = await open(page, info, `/arenden/${MEHMET}?flik=handelser`, AMIRA);
  const punkt = stepsCard().getByRole("button", { name: new RegExp(`^${PUNKT}:`) });
  await punkt.click();
  const dlg = page.getByRole("dialog", { name: PUNKT });
  await dlg.getByLabel("Påbörjat praktik eller arbetsträning").check();
  await btn(dlg, "Spara").click();
  await expect(dlg).toHaveCount(0);
  await expect(punkt).toContainText(MISSING);
  await expect(stepsCard().getByRole("link", { name: /^Granska och skicka\s+steg 2/ })).toHaveCount(0);

  // Mötesrapporten med Praktik/APL ikryssad – godkänd.
  await goAs(page, info, `/avstamning/${MEHMET}`, AMIRA);
  await expect(page.getByRole("heading", { level: 1, name: "Möte" })).toBeVisible();
  const group = (name: string) => page.getByRole("group", { name, exact: true });
  await btn(group("Genomförda aktiviteter"), "Praktik/APL").click();
  await btn(page.locator("#ci-goal"), "Ja").click();
  await page.locator("#ci-nextgoal").fill("Två dagar praktik i veckan");
  await btn(group("Antal arbetsgivarkontakter"), "1").click();
  await group("Samlad status").getByRole("button", { name: /Grön/ }).click();
  await btn(page, "Godkänn mötesrapporten").click();
  await expect(page.getByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" })).toBeVisible();

  // Kortet: punkten är uppfylld och förslaget till steg 2 finns – utan aktivitetsfel i granskningen.
  await goAs(page, info, `/arenden/${MEHMET}?flik=handelser`, AMIRA);
  await expect(stepsCard().getByRole("button", { name: new RegExp(`^${PUNKT}:`) })).toHaveText(`${PUNKT}: Uppfyllt – Påbörjat praktik eller arbetsträning`);
  await stepsCard().getByRole("link", { name: /^Granska och skicka\s+steg 2/ }).click();
  await expect(main(page)).toContainText("Steg 2 · Stark progression");
  // Det som saknas är bara verifieringen – ingen aktivitet.
  const missing = main(page).locator("section").filter({ has: page.getByRole("heading", { name: "Skicka till kommunen", exact: true }) }).first();
  await expect(missing).toContainText("Det här saknas innan anspråket kan skickas");
  await expect(missing).toContainText("Fyll i verifieringens datum.");
  await expect(missing).not.toContainText("är inte ikryssad i någon godkänd mötesrapport");
  // Under punkterna står bara aktiviteten som stoppar en punkt med delmålen – inga rader för punkter utan delmål.
  await expect(main(page)).not.toContainText("Aktiviteten Vägledning om studier och validering är inte ikryssad");
  expect(relevant(errors)).toEqual([]);
});
