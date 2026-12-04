// Bonusstegen (Karims beslut 2026-11-04, SPEC §7.17) från coachen till kommunen och ekonomen – samma test mot prototypen
// och appen. BOT-26-0043 (Erik, Maria) har förslag till bonussteg 3 och 5 från regeln; verifieringen kommer från händelsen.
//   1. Erik granskar, skriver en kommentar och sparar – systemet skickar steget (Karims beslut 2026-12-03, G: ingen knapp Skicka)
//      och sidan visar Skickad till kommunen automatiskt. Inga belopp.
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
  await bonusCard.getByRole("link", { name: /^Granska\s+steg 3/ }).click();
  await expect(main(page)).toContainText("Steg 3 · Arbete eller studier");
  // Karims beslut 2026-12-03 (G): coachen skickar inte – ingen knapp Skicka. Verifieringen hämtas från händelsen (anställningsbevis),
  // så inget saknas; systemet skickar när förslaget sparas (eller vid nästa körning av jobbet).
  await expect(main(page).getByRole("button", { name: "Skicka till kommunen" })).toHaveCount(0);
  await expect(main(page)).not.toContainText("Det här saknas");
  await page.getByLabel("Kommentar till kommunen").fill("Tillsvidareanställning som lagerarbetare.");
  await btn(main(page), "Spara").click();
  await expect(toasts(page)).toContainText("Sparat. Steg 3 är skickat till kommunen.");
  await expect(main(page)).toContainText("Skickad till kommunen automatiskt");
  await expect(main(page)).toContainText(CASE_NO);
  await expect(main(page)).not.toContainText(AMOUNT);
  await expect(btn(main(page), "Återta anspråket")).toBeVisible();

  // 2. Kommunen: Att göra – Läs och besluta – Godkänn – Bekräfta beslutet (testdatats bonussteg 3 i BOT-26-0027 och de nya i
  // BOT-26-0043: steg 3 och steg 2, som systemet skickade samtidigt eftersom allt fanns; bonussteg 5 beslutas efter bonussteg 3 och
  // räknas inte).
  await goAs(page, info, "/portal", MARIA);
  await expect(main(page)).toContainText("Att göra (3)");
  await expect(main(page)).toContainText(`Steg 2 · Stark progression`);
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
  // Kvar: BOT-26-0027 steg 3, BOT-26-0043 steg 2 och – nu när steg 3 är godkänt – steg 5 (Snabbt resultat).
  await goAs(page, info, "/portal", MARIA);
  await expect(main(page)).toContainText("Att göra (3)");
  await expect(main(page)).toContainText(`Läs och besluta om steg 5 för ${CASE_NO}`);

  // 3. Ekonomen: februaris faktura (förhandsvisningen) – raden för bonussteg 3 med veckorna, skickat i februari. Kommunens
  // godkännande flyttar inte raden, och det finns ingen egen bonusfaktura (Karims beslut 2026-12-03).
  await goAs(page, info, `/ekonomi/2027-02/faktura/${CASE}`, LARS);
  await expect(main(page)).toContainText("Faktura februari 2027");
  // Fakturans rader per artikel (Karims beslut 2026-12-03, H) och stegen per ärendenummer i specifikationen (H2).
  await expect(main(page)).toContainText("BOT-BONUS-3");
  await expect(main(page).getByRole("row", { name: new RegExp(`^${CASE_NO} Steg 3 1 `) }).first()).toBeVisible();
  await expect(main(page)).toContainText("Deltagarveckor feb 2027 – avtalsområde G");
  await expect(main(page)).toContainText(AMOUNT);
  await goAs(page, info, "/ekonomi/bonus/2027-02", LARS);
  await expect(main(page)).not.toContainText(`${CASE_NO} · Bonussteg 3`);
  expect(relevant(errors)).toEqual([]);
});

// ------------------------------------------------------------ Delmålet räcker (Karims beslut 2026-12-03, G2 – fråga 43)
// BOT-26-0130 (Mehmet, huvudcoach Amira): ingen godkänd mötesrapport har Praktik/APL ikryssad. Delmålet Påbörjat praktik eller
// arbetsträning räcker – punkten är uppfylld direkt, utan aktivitet, och steg 2 skickas till kommunen automatiskt med delmålet som
// verifiering (Karims beslut 2026-12-03, G). Ingen knapp Skicka.
test("steg 2: delmålet räcker – ingen aktivitet krävs och steget skickas till kommunen automatiskt", async ({ page }, info) => {
  const AMIRA = { userId: "u-amira", role: "coach" };
  const MEHMET = "case-260130";
  const PUNKT = "Praktik eller arbetsträning";
  const stepsCard = () => main(page).locator("section").filter({ has: page.getByRole("heading", { name: "Progression och resultat", exact: true }) }).first();
  const errors = await open(page, info, `/arenden/${MEHMET}?flik=handelser`, AMIRA);
  await stepsCard().getByRole("button", { name: new RegExp(`^${PUNKT}:`) }).click();
  const dlg = page.getByRole("dialog", { name: PUNKT });
  await dlg.getByLabel("Påbörjat praktik eller arbetsträning").check();
  await btn(dlg, "Spara").click();
  await expect(dlg).toHaveCount(0);
  await expect(toasts(page)).toContainText(`${PUNKT}: sparat. Steg 2 är skickat till kommunen.`);
  // Punkten är uppfylld utan aktivitet; steget är skickat – punkterna står som de skickades.
  await expect(stepsCard()).toContainText(`${PUNKT}: Uppfyllt`);
  await expect(stepsCard()).not.toContainText(/Aktiviteten .* är inte ikryssad/);
  await expect(stepsCard()).toContainText("Skickad till kommunen automatiskt");
  await stepsCard().getByRole("link", { name: /^Visa\s+steg 2/ }).click();
  await expect(main(page)).toContainText("Steg 2 · Stark progression");
  await expect(main(page)).toContainText("Skickad till kommunen automatiskt");
  await expect(main(page)).toContainText("Delmål registrerat av coachen");
  await expect(main(page).getByRole("button", { name: "Skicka till kommunen" })).toHaveCount(0);
  await expect(btn(main(page), "Återta anspråket")).toBeVisible();
  await expect(main(page)).not.toContainText(AMOUNT);
  expect(relevant(errors)).toEqual([]);
});
