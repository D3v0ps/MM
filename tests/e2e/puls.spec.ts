// Interaktionstest för Puls & kvalitetsmätningen (/puls, deltagarens engångslänk – prototypens puls.svar; Karims beslut 2026-11-25).
// Sex frågor (fyra på skalan 1–6), bara svenska, inga hjälptexter. Det som prototypen kontrollerade i sitt tillstånd (svaret, länken,
// uppgiften, flaggorna) kontrolleras här i vyerna.
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { isDemo, open, switchPersona } from "./helpers";

type Who = { userId: string; role: string };
const DELTAGARE: Who = { userId: "deltagare", role: "deltagare" };
const main = (page: Page) => page.locator("#main");
const phone = (page: Page) => page.locator(".pulse-phone");
const text = (page: Page) => main(page).evaluate((el) => (el.textContent ?? "").replace(/\u00a0/g, " "));
const relevant = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const btn = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).first();
const radio = (page: Page, name: string) => phone(page).getByRole("radio", { name, exact: true });
/** Välj ett svar som deltagaren gör: klicka på rutan (etiketten runt radioknappen). */
const box = (page: Page, name: string) => phone(page).locator("label").filter({ has: page.getByRole("radio", { name, exact: true }) });
const choose = (page: Page, name: string) => box(page, name).click();

async function switchTo(page: Page, info: TestInfo, to: string, who: Who) {
  if (isDemo(info)) {
    await page.route("http://proto.test/blank.html", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Byter testperson</title>" }));
    await page.goto("http://proto.test/blank.html");
    await page.evaluate((a) => localStorage.setItem("miljonmatch-prototyp-v2-persona", JSON.stringify(a)), who);
    await page.goto(`http://proto.test/index.html#${to}`);
  } else {
    await switchPersona(page, who);
    await page.goto(to);
  }
  await expect(main(page)).toBeVisible();
}

test("Puls & kvalitetsmätning: sex frågor, svaret sparas och länken kan bara användas en gång", async ({ page }, info) => {
  const errors = await open(page, info, "/puls", DELTAGARE);
  await expect(phone(page)).toContainText("Vad tycker du om Miljonbemanning?");
  // Startsidan: bara frivilligheten, att coachen inte ser svaren och länkens sista dag.
  const t = await text(page);
  expect(t).toContain("Det är frivilligt att svara och det påverkar inte din insats.");
  expect(t).toContain("Din coach ser inte vad du svarar.");
  expect(t).toContain("Länken gäller till och med 8 februari 2027.");
  expect(t).not.toMatch(/Sex korta frågor|kan bara användas en gång|Översättning – granskas av människa|Fem korta frågor/);
  // Bara svenska: inget språkval.
  await expect(page.getByRole("button", { name: "العربية" })).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "English" })).toHaveCount(0);
  await expect(phone(page)).toHaveAttribute("lang", "sv");

  await btn(page, "Börja").click();
  // Stegräknaren finns bara för skärmläsare.
  const counter = phone(page).getByText("Fråga 1 av 6");
  await expect(counter).toHaveClass(/sr-only/);
  await expect(phone(page)).toContainText("Hur nöjd är du med insatsen hos Miljonbemanning som helhet?");
  await expect(btn(page, "Nästa")).toBeDisabled();
  // Ändpunkterna har sina ord för skärmläsaren; valet visas med en bock, inte bara färg.
  await expect(radio(page, "1 – Inte alls nöjd")).toHaveCount(1);
  await expect(radio(page, "6 – Mycket nöjd")).toHaveCount(1);
  await choose(page, "4");
  await expect(radio(page, "4")).toBeChecked();
  await expect(box(page, "4").locator("svg")).toHaveCount(1);
  await expect(box(page, "5").locator("svg")).toHaveCount(0);
  await btn(page, "Nästa").click();
  await expect(phone(page)).toContainText("Hur nöjd är du med kontakten med din coach?");
  await choose(page, "2");
  await btn(page, "Nästa").click();
  await expect(phone(page)).toContainText("Har aktiviteterna varit till nytta för dig?");
  await expect(radio(page, "6 – Ja, mycket")).toHaveCount(1);
  await choose(page, "5");
  await btn(page, "Nästa").click();
  await expect(phone(page)).toContainText("Har insatsen hjälpt dig att komma närmare arbete eller studier?");
  await choose(page, "3");
  await btn(page, "Nästa").click();
  await expect(phone(page)).toContainText("Vill du att någon kontaktar dig?");
  await expect(btn(page, "Nästa")).toBeDisabled();
  await choose(page, "Ja");
  await btn(page, "Nästa").click();
  // Fråga 6 (Karims beslut 2026-12-04): bara frågan – inget om personnummer och ingen hjälptext. Ett personnummer i texten tas
  // bort när svaret sparas, utan besked till deltagaren.
  await expect(phone(page).locator("label[for='pulse-text']")).toHaveText("Vill du skriva något?");
  expect(await text(page)).not.toMatch(/personnummer/i);
  await page.locator("#pulse-text").fill("Jag vill prata om min praktik. Mitt nummer är 850101-1234.");
  await btn(page, "Skicka svar").click();
  await expect(phone(page)).toContainText("Tack för dina svar!");
  await expect(phone(page)).toContainText("Någon från Miljonbemanning hör av sig till dig.");
  expect(await text(page)).not.toMatch(/Du kan stänga sidan nu|borttaget|personnummer/i);

  // Länken kan bara användas en gång
  await page.reload();
  await expect(phone(page)).toContainText("Länken är redan använd");
  await expect(phone(page)).toContainText("Du har redan svarat.");
  expect(await text(page)).not.toMatch(/Varje länk kan bara användas en gång|Tack!/);
  await expect(page.getByRole("button", { name: "Börja" })).toHaveCount(0);
  if (isDemo(info)) {
    await page.getByRole("button", { name: "Har gått ut" }).click();
    await expect(phone(page)).toContainText("Länken har gått ut");
    await expect(phone(page)).toContainText("Länken gällde till och med 8 februari 2027.");
    expect(await text(page)).not.toMatch(/Du behöver inte göra något/);
  }

  // Svaret loggas utan namn; "Ja" på fråga 5 blir en uppgift till samordnaren, 2 av 6 på kontakten med coachen går till chefen
  await switchTo(page, info, "/admin/logg", { userId: "u-karin", role: "chef" });
  await expect(main(page)).toContainText("Svar i Puls & kvalitetsmätningen");
  await expect(main(page)).toContainText("Deltagare (engångslänk)");
  await expect(main(page)).toContainText("Språk: svenska · Vill bli kontaktad: Ja");
  await expect(main(page)).toContainText("Personnummer borttaget ur texten: Ja");
  expect(await text(page)).not.toMatch(/850101/);
  await switchTo(page, info, "/ledning", { userId: "u-karin", role: "chef" });
  await expect(main(page)).toContainText("Ett svar 1 feb 2027 gav 2 av 6 på frågan om kontakten med coachen.");
  await switchTo(page, info, "/min-vecka", { userId: "u-sara", role: "samordnare" });
  await expect(main(page)).toContainText("En deltagare vill bli kontaktad (Puls & kvalitetsmätning 1 feb 2027, ärende BOT-26-0143). Avgör vem som tar kontakten.");
  expect(relevant(errors)).toEqual([]);
});

test("Puls & kvalitetsmätning: en länk som inte finns och förhandsvisning av länkens lägen", async ({ page }, info) => {
  const errors = await open(page, info, "/puls/okand-lank-12345", DELTAGARE);
  await expect(phone(page)).toContainText("Länken fungerar inte.");
  expect(await text(page)).not.toMatch(/Kontrollera att du har hela länken/);
  if (isDemo(info)) {
    await switchTo(page, info, "/puls", DELTAGARE);
    await page.getByRole("button", { name: "Redan använd" }).click();
    await expect(phone(page)).toContainText("Du har redan svarat.");
    await page.getByRole("button", { name: "Aktuell länk" }).click();
    await expect(phone(page)).toContainText("Vad tycker du om Miljonbemanning?");
  }
  expect(relevant(errors)).toEqual([]);
});

test("Puls & kvalitetsmätning: sex rutor i rad från 360 px, tre per rad under 360 px, minst 44 px och ingen vågrät rullning", async ({ page }, info) => {
  const boxes = async () => {
    const out = [];
    for (const v of ["1", "2", "3", "4", "5", "6"]) {
      const label = phone(page).locator("label").filter({ has: page.getByRole("radio", { name: new RegExp(`^${v}( –|$)`) }) });
      out.push((await label.boundingBox())!);
    }
    return out;
  };
  for (const [width, perRow] of [[400, 6], [375, 6], [360, 6], [359, 3], [320, 3]] as const) {
    await page.setViewportSize({ width, height: 760 });
    await open(page, info, "/puls", DELTAGARE);
    await btn(page, "Börja").click();
    const b = await boxes();
    for (const x of b) {
      expect(x.height, `${width} höjd`).toBeGreaterThanOrEqual(44);
      expect(x.width, `${width} bredd`).toBeGreaterThanOrEqual(44);
    }
    const rows = new Set(b.map((x) => Math.round(x.y)));
    expect([width, rows.size]).toEqual([width, 6 / perRow]);
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect([width, scroll]).toEqual([width, 0]);
  }
});
