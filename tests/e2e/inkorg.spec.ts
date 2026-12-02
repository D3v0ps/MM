// Området inkorg: samordnarens och avtalsansvarigs Min vecka (/min-vecka – /start leder dit), avropsinkorgen (/inkorg/:emailId?)
// och förfaller (/forfaller).
// Port av alla steg i den gamla prototypens prototyp/tools/test-inkorg.mjs. Data läses via skärmen.
// Varje test börjar med nollställda testdata; steg som byggde på varandra i det gamla testet gör förarbetet själva
// (samma åtgärder i gränssnittet), och flödet i sin helhet körs i testet "hela flödet".
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { isDemo, open, switchPersona } from "./helpers";

type Who = { userId: string; role: string };
const SARA: Who = { userId: "u-sara", role: "samordnare" };
const JOHAN: Who = { userId: "u-johan", role: "avtalsansvarig" };
const KARIN: Who = { userId: "u-karin", role: "chef" };
/** Kommunens handläggare som beställer i portalen (aktören i prototypens kommandologg). */
const MARIA = { userId: "k-maria", role: "kommun_handlaggare", contractIds: ["c-bot"], customerUnit: "Arbetsmarknadsenheten Alby" };

const PERSONA_KEY = "miljonmatch-prototyp-v2-persona";
const LOG_KEY = "miljonmatch-prototyp-v2-logg";

const main = (page: Page) => page.locator("#main");
const dialog = (page: Page) => page.getByRole("dialog");
const toastWith = (page: Page, text: string | RegExp) => page.getByRole("status").filter({ hasText: text });

/** Byt testperson och sida utan att nollställa det som gjorts (prototypen: kommandologgen spelas upp igen). */
async function goAs(page: Page, info: TestInfo, who: Who, to: string) {
  if (isDemo(info)) {
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [PERSONA_KEY, JSON.stringify(who)] as const);
    await page.goto(`http://proto.test/index.html#${to}`);
    await page.reload();
  } else {
    await switchPersona(page, who);
    await page.goto(to);
  }
}

/** Förarbete som en annan användare gör (t.ex. en beställning i portalen): körs via API:t som den användaren. */
async function commandAs(page: Page, info: TestInfo, actor: typeof MARIA, key: string, input: unknown, back: Who, to: string) {
  if (isDemo(info)) {
    await page.evaluate(([k, entry]) => {
      const log = JSON.parse(localStorage.getItem(k) ?? "[]");
      log.push(JSON.parse(entry));
      localStorage.setItem(k, JSON.stringify(log));
    }, [LOG_KEY, JSON.stringify({ key, input, actor })] as const);
  } else {
    await switchPersona(page, { userId: actor.userId, role: actor.role });
    const res = await page.request.post("/api/rpc", { data: { kind: "command", key, input } });
    expect(res.ok()).toBeTruthy();
  }
  await goAs(page, info, back, to);
}

// ---------------------------------------------------------------- Flöden i gränssnittet (används av flera tester)
/** em-101 (Word-mall): acceptera med Amira som huvudcoach och Petra som arbetsgivarmatchare i teamet (teamvalet Handledare finns inte sedan 2026-10-09). */
async function acceptEm101(page: Page) {
  const m = main(page);
  await m.getByRole("button", { name: "Acceptera", exact: true }).click();
  await dialog(page).getByRole("button", { name: "Acceptera avropet" }).click();
  // Felet står i felsammanfattningen överst och vid fältet.
  await expect(dialog(page).getByText("Välj huvudcoach.").first()).toBeVisible();
  await page.check("#ink-coach-u-amira");
  await expect(page.locator("#ink-team-u-petra")).toHaveCount(0);
  await expect(dialog(page)).not.toContainText(/handledare/i);
  await page.locator("#ink-matcher").selectOption({ label: "Petra Ek" });
  await dialog(page).getByRole("button", { name: "Acceptera avropet" }).click();
  await expect(dialog(page).getByText("Amira Haddad har fått en notis om tilldelningen")).toBeVisible();
}

/** em-103: för in kompletteringen och acceptera avropet BOT-27-0049 med Leila. */
async function supplementAndAccept(page: Page) {
  const m = main(page);
  // Kopplad till ärendet: rutan Ärendet visar ärendenumret (ingen egen ruta "Kopplad automatiskt" – samma uppgift en gång).
  await expect(m.locator("[data-inkorg-detail]").getByRole("heading", { name: "Ärendet" })).toBeVisible();
  await expect(m.locator("[data-inkorg-detail]").getByText("BOT-27-0049").first()).toBeVisible();
  await m.getByRole("button", { name: "För in uppgifterna" }).click();
  await expect(toastWith(page, "Uppgifterna är införda i BOT-27-0049. Nu kan avropet accepteras.")).toBeVisible();
  await expect(m.getByText("Uppgifterna är införda")).toBeVisible();
  await m.getByRole("button", { name: "Acceptera avropet" }).click();
  await expect(dialog(page).getByLabel("Beställarreferens")).toHaveValue("55102938");
  await page.check("#ink-coach-u-leila");
  await dialog(page).getByRole("button", { name: "Acceptera avropet" }).click();
  await expect(dialog(page).getByText("Leila Nouri har fått en notis om tilldelningen")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Klart" }).click();
}

/** em-104 (Övrigt sedan 2026-10-07 – skyddade personuppgifter är borttagna ur appen): markera som hanterat. */
async function handleEm104(page: Page) {
  const m = main(page);
  // Huvudet säger att mejlet är Övrigt – ingen förklarande ruta (Karims designregel 2026-11-27).
  await expect(m.locator("[data-inkorg-detail]").getByText("Övrigt", { exact: true }).first()).toBeVisible();
  await m.getByRole("button", { name: "Markera som hanterad" }).click();
  await expect(m.getByText(/^Hanterad av Sara Lindqvist i dag kl\. \d\d\.\d\d$/)).toBeVisible();
}

/** em-105 (Övrigt): svara med säkert meddelande och markera som hanterat. */
async function answerOther(page: Page) {
  const m = main(page);
  await expect(m.locator("[data-inkorg-detail]").getByText("Övrigt", { exact: true }).first()).toBeVisible();
  await m.getByRole("button", { name: "Svara med säkert meddelande" }).click();
  await expect(m.getByText(/Svar skickat .* som säkert meddelande/)).toBeVisible();
  await m.getByRole("button", { name: "Markera som hanterad" }).click();
  await expect(m.getByText(/^Hanterad av Sara Lindqvist i dag kl\. \d\d\.\d\d$/)).toBeVisible();
}

/** em-106: avböj kräver orsak (och beskrivning vid Annat skäl). */
async function declineEm106(page: Page, total = 231) {
  const m = main(page);
  await m.getByRole("button", { name: "Avböj", exact: true }).click();
  // Antalet avböjda är en rad med data – ingen varningsruta.
  await expect(dialog(page).getByText(`Avböjda hittills i avtalet: 0 av ${total}.`)).toBeVisible();
  await expect(dialog(page).getByLabel("Vilken orsak ska kommunen se?")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Avböj avropet" }).click();
  await expect(dialog(page).getByText("Välj en orsak.")).toBeVisible();
  await page.selectOption("#ink-decline-reason", "Annat skäl");
  await dialog(page).getByRole("button", { name: "Avböj avropet" }).click();
  await expect(dialog(page).getByText("Beskriv orsaken.")).toBeVisible();
  await page.fill("#ink-decline-text", "Deltagaren behöver en insats på annat språk än vi kan erbjuda.");
  await dialog(page).getByRole("button", { name: "Avböj avropet" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(toastWith(page, "BOT-27-0048 är avböjt. Kommunen har fått besked.")).toBeVisible();
  await expect(m.getByText("Avropet är avböjt")).toBeVisible();
  await expect(m.getByText("Annat skäl: Deltagaren behöver en insats på annat språk än vi kan erbjuda.")).toBeVisible();
}

// ---------------------------------------------------------------- Förfaller
test("förfaller: Mitt ansvar först, Alla, grupper, filter per typ och sammanslagna månadsrapporter (paket 2, S7)", async ({ page }, info) => {
  const errors = await open(page, info, "/forfaller", KARIN);
  const m = main(page);
  // Förvalet är det som är chefens ansvar: slutrapporten som eskalerats till chefen.
  await expect(m.getByRole("button", { name: "Mitt ansvar (1)" })).toHaveAttribute("aria-pressed", "true");
  await expect(m.getByRole("heading", { name: "Försenat (1)" })).toBeVisible();
  await expect(m.getByRole("heading", { name: "Denna vecka (0)" })).toBeVisible();
  await m.getByRole("button", { name: "Alla (96)" }).click();
  for (const t of ["Försenat (1)", "I dag (5)", "Denna vecka (90)"]) await expect(m.getByRole("heading", { name: t })).toBeVisible();
  // Regler som inte är fastställda: märkta per rad – ingen fotnot och ingen egen ruta.
  await expect(m.getByText("Ej fastställd med Botkyrka").first()).toBeVisible();
  await expect(m.getByText(/förfallotiden bygger på ett förslag/)).toHaveCount(0);
  await expect(m.getByText("Ej fastställda", { exact: true })).toHaveCount(0);
  await expect(m.getByText("81 ärenden").first()).toBeVisible();
  await expect(m.getByText("Leila Nouri 20 · Erik Sjöberg 17 · Sofia Grahn 16 · Mats Holm 14 · Amira Haddad 14").first()).toBeVisible();
  await expect(m.getByRole("button", { name: "Alla typer (96)" })).toBeVisible();
  await m.getByRole("button", { name: /^Svar på avrop \(3\)/ }).click();
  await expect(m).not.toContainText("Månadsrapport januari");
  await expect(m.locator("tbody tr").filter({ hasText: "Svar på avrop" })).toHaveCount(3);
  await expect(m).toContainText(/Samordnare(\s|\S)*Chef/);
  // Chefen kan inte öppna inkorgen – ingen knapp för avropen.
  await expect(m.locator("tbody tr").filter({ hasText: "Svar på avrop" }).getByRole("link", { name: "Öppna" })).toHaveCount(0);
  await m.getByRole("button", { name: /^Alla typer \(/ }).click();
  await expect(m.locator("tbody tr").first()).toContainText("Försenad 2 dagar");
  await expect(m.locator("tbody tr").first()).toContainText("Chef (eskalerat)");
  // Mobil: korten i stället för tabellen som klipps – ingen sidledsrullning.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(m.getByRole("list", { name: "Det som förfaller" }).first()).toBeVisible();
  await expect(m.locator("table").first()).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});

test("förfaller (samordnaren): Mitt ansvar är samordnarens egna och de eskalerade – menyn räknar samma", async ({ page }, info) => {
  const errors = await open(page, info, "/forfaller", SARA);
  const m = main(page);
  await expect(m.getByRole("button", { name: "Mitt ansvar (7)" })).toHaveAttribute("aria-pressed", "true");
  await expect(m).not.toContainText("Närvaroregistrering");
  // Menyn: försenat och i dag som är mitt ansvar (1 + 4).
  await expect(page.getByRole("navigation", { name: "Meny" }).getByRole("link", { name: /Förfaller/ })).toContainText("5");
  await m.getByRole("button", { name: "Alla (96)" }).click();
  await expect(m).toContainText("Närvaroregistrering");
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- UX-genomgången, paket 1 (S9 och S13)
test("smal skärm: adressen till en post visar bara posten med Till listan – listan utan nyckeltalsrutor (S9)", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await open(page, info, "/inkorg/em-106", SARA);
  const m = main(page);
  const back = m.getByRole("button", { name: "Till listan" });
  await expect(back).toBeVisible();
  await expect(m.locator("[data-inkorg-row]").first()).toBeHidden();
  await expect(m.locator("[data-inkorg-summary]")).toBeHidden();
  await back.click();
  // Listan: posten som visades har fokus, posten själv är dold.
  await expect(m.locator('[data-inkorg-row][aria-current="true"]')).toBeFocused();
  await expect(back).toBeHidden();
  await expect(m.locator("[data-inkorg-summary]")).toBeHidden();
  // En rad i listan: bara posten igen.
  await m.locator("[data-inkorg-row]").nth(1).click();
  await expect(m.getByRole("button", { name: "Till listan" })).toBeVisible();
  await expect(m.locator("[data-inkorg-row]").first()).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  // ?arende= pekar också på en post.
  await open(page, info, "/inkorg?arende=case-270049", SARA);
  await expect(main(page).getByRole("button", { name: "Till listan" })).toBeVisible();
  await expect(main(page).locator("[data-inkorg-row]").first()).toBeHidden();
  // Bred skärm: listan, nyckeltalen och posten bredvid varandra som förut.
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(main(page).locator("[data-inkorg-summary]")).toBeVisible();
  await expect(main(page).locator("[data-inkorg-row]").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("SLA-klockan en gång per beställning: i raden när listan står bredvid, i huvudet på smal skärm (U23)", async ({ page }, info) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  const errors = await open(page, info, "/inkorg/em-106", SARA);
  const m = main(page);
  const row = m.locator('[data-inkorg-row][aria-current="true"]');
  await expect(row).toBeVisible();
  await expect(row.locator('span[title^="Förfaller"]')).toBeVisible();
  await expect(m.locator("[data-inkorg-head-sla]")).toBeHidden();
  // Smal skärm: listan är dold när posten visas – klockan står i huvudet.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(row).toBeHidden();
  await expect(m.locator("[data-inkorg-head-sla]")).toBeVisible();
  expect(errors).toEqual([]);
});

test("tolkat avrop: procent bara under 80 % och varning när slutdatumet inte stämmer med omfattningen (S13)", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg/em-106", SARA);
  const parsed = main(page).locator("section").filter({ has: page.locator("h2", { hasText: "Tolkat formulär" }) });
  await expect(page.getByTestId("slutdatum-varning")).toContainText("Slutdatumet 2 apr 2027 stämmer inte med 12 månader och används inte.");
  await expect(parsed).not.toContainText(/99\s%/);
  await open(page, info, "/inkorg/em-102", SARA);
  const ai = main(page).locator("section").filter({ has: page.locator("h2", { hasText: "Tolkat formulär" }) });
  await expect(ai.getByText(/^Osäker \d+\s%$/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- Min vecka (samordnarens och avtalsansvarigs startsida)
/** Raderna i en att göra-lista på Min vecka. */
const todo = (page: Page, name = "Att göra") => main(page).getByRole("list", { name, exact: true }).locator(":scope > li");

test("inkorgens antal: menyn, fliken och startsidan visar samma avrop – samma ärende en gång i att göra-listan", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg", SARA);
  const m = main(page);
  const n = "6"; // prototypens MM.sel.inboxToHandle().length vid demostart
  await expect(page.getByRole("navigation", { name: "Meny" }).getByRole("link", { name: /Avropsinkorg/ })).toContainText(n);
  // Totalen står en gång – i fliken (och menyn). Sammanfattningen delar bara upp den (samma uppgift en gång).
  await expect(m.locator("[data-summary-total]")).toHaveCount(0);
  await expect(m.getByRole("tab", { name: /Att hantera/ })).toContainText(n);
  const parts = await m.locator("[data-summary-part]").allInnerTexts();
  expect(parts.map(Number).reduce((a, b) => a + b, 0)).toBe(Number(n));
  // Avrop att besvara, kompletteringar och övrigt. em-104 är en vanlig fråga (Övrigt) sedan 2026-10-07 – ingen skyddad grupp.
  expect(parts).toEqual(["3", "1", "2"]);
  await goAs(page, info, SARA, "/min-vecka");
  // Sex poster i inkorgen, fem rader: BOT-27-0049 (avropet och kompletteringen) står en gång.
  await expect(m.getByRole("button", { name: /^Acceptera BOT-27-00(48|50)$/ })).toHaveCount(2);
  await expect(todo(page).filter({ hasText: "BOT-27-0049" })).toHaveCount(1);
  await expect(todo(page).filter({ hasText: "BOT-27-0049" })).toContainText("Komplettering");
  await expect(todo(page).filter({ hasText: "BOT-27-0049" })).toContainText("Beställning");
  expect(errors).toEqual([]);
});

test("startsidan: tiden och rubriken överlappar inte (1280, 1024 och 390 px), status med text och ikon, ingen sidledsrullning", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", SARA);
  for (const [who, w] of [[SARA, 1280], [JOHAN, 1280], [SARA, 1024], [SARA, 390]] as const) {
    await page.setViewportSize({ width: w, height: 900 });
    await goAs(page, info, who, "/min-vecka");
    await expect(main(page).getByRole("heading", { level: 1, name: "Min vecka" })).toBeVisible();
    await expect(todo(page).first()).toBeVisible();
    const over = await page.evaluate(() =>
      [...document.querySelectorAll('#main ol[aria-label="Att göra"] > li')].map((r) => {
        const [a, b] = [...r.children].map((x) => x.getBoundingClientRect());
        if (!a || !b) return null;
        return a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1 ? (r as HTMLElement).innerText.split("\n")[0] : null;
      }).filter(Boolean));
    expect(over, `${who.role} ${w}: överlapp`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${who.role} ${w}`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  // Status med text och ikon: insatsen att starta (BOT-27-0043 – första mötet var i fredags, Karims beslut 2026-11-09) står först,
  // sedan den försenade slutrapporten.
  await goAs(page, info, SARA, "/min-vecka");
  await expect(todo(page).first()).toContainText("BOT-27-0043 · Insats att starta");
  await expect(todo(page).first()).toContainText("Försenad 3 dagar");
  // Första mötets tid är en tidpunkt, inte en sista tid: utan "Senast", och anmärkningen säger vad tiden är (granskningen 2026-12-01).
  await expect(todo(page).first()).toContainText(/Fre 29 jan kl\. 14\.00\s*Försenad 3 dagar/);
  await expect(todo(page).first()).toContainText("Första mötet har hållits · coach Erik Sjöberg.");
  await expect(todo(page).first()).not.toContainText("Senast");
  await expect(todo(page).first().locator("svg").first()).toBeVisible();
  await expect(todo(page).nth(1)).toContainText("Försenad 2 dagar");
  await expect(todo(page).nth(1).locator("svg").first()).toBeVisible();
  await expect(main(page)).not.toContainText(/deadline/i);
  expect(errors).toEqual([]);
});

test("startsidan (avtalsansvarig): hans egna saker först, inkorgen en rad, inga skyddade avrop (S5, beslut 2026-10-07)", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", JOHAN);
  const m = main(page);
  await expect(m.getByRole("heading", { name: "Skyddade avrop" })).toHaveCount(0);
  await expect(m).not.toContainText(/skyddade personuppgifter|väntar på telefonsamtal/i);
  // Inkorgen är samordnarens: en rad med länk – inga avrop i hans lista.
  await expect(m.getByRole("link", { name: "6 i inkorgen" })).toBeVisible();
  await expect(m.getByRole("link", { name: "Fråga om startdatum" })).toHaveCount(0);
  await expect(todo(page).filter({ hasText: "Beställarrapport januari 2027 att godkänna" })).toHaveCount(1);
  await expect(m.getByText("Lämnas till kommunen utanför Miljonmatch.", { exact: false })).toHaveCount(0);
  await expect(m.getByText("3 varningar kan leda till uppsägning.", { exact: false })).toBeVisible();
  // Flaggorna under hans egna saker.
  const heads = await m.getByRole("heading", { level: 2 }).allInnerTexts();
  expect(heads.map((x) => x.trim().toUpperCase()).slice(0, 3)).toEqual(["ATT GÖRA", "VARNINGAR OCH MÅL", "FLAGGOR (11)"]);
  // Tomma block visas inte.
  await expect(m.getByRole("heading", { name: /Öppna uppgifter/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("startsidan: översikt, kvittera flagga med åtgärdsplan", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", SARA);
  const m = main(page);
  for (const t of ["Att göra", "Avrop besvarade inom en arbetsdag", "Första möte inom en vecka"]) {
    await expect(m.getByText(t, { exact: false }).first()).toBeVisible();
  }
  // Borttaget (S1): Ärenden utan coach (samma som inkorgen), Tilldelning ger notis och tomma block.
  for (const t of ["Ärenden utan coach", "Tilldelning ger notis", "Öppna uppgifter (0)"]) await expect(m.getByText(t)).toHaveCount(0);
  await expect(todo(page).filter({ hasText: "Fastnat i fas 3" })).toHaveCount(1);
  await m.getByRole("button", { name: /^Kvittera BOT-26-0128/ }).click();
  await dialog(page).getByRole("button", { name: "Kvittera", exact: true }).click();
  await expect(dialog(page).getByText("Skriv en kort åtgärdsplan")).toBeVisible();
  await page.fill("#ink-ack-plan", "Sara ringer handläggaren i dag före kl. 12.");
  await dialog(page).getByRole("button", { name: "Kvittera", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(toastWith(page, "Flaggan är kvitterad. Åtgärdsplanen är sparad i revisionsloggen.")).toBeVisible();
  await expect(todo(page).filter({ hasText: "Fastnat i fas 3" })).toHaveCount(0);
  await m.getByRole("button", { name: "Visa kvitterade (1)" }).click();
  await expect(m.getByText(/Kvitterad av Sara Lindqvist i dag kl\. \d\d\.\d\d\. Åtgärd: Sara ringer handläggaren/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("startsidan: boka första möte för ärende utan bokat möte – ärendet står en gång med knappen", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", SARA);
  const m = main(page);
  // BOT-27-0039: första mötet, flaggan och förfallotiden – en rad med knappen Boka första mötet.
  const row = todo(page).filter({ hasText: "BOT-27-0039" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Första möte inte bokat");
  await row.getByRole("button", { name: "Boka första mötet för BOT-27-0039" }).click();
  // Ingen tidsgräns i dialogen (Karims beslut 2026-11-11, punkt 9).
  await expect(dialog(page).getByText("Huvudcoach: Sofia Grahn.", { exact: true })).toBeVisible();
  await expect(dialog(page)).not.toContainText(/senast|avtalets gräns/i);
  await dialog(page).getByRole("button", { name: "Boka mötet" }).click();
  await expect(dialog(page)).toHaveCount(0);
  // Kallelsen (beslut 2026-10-09): e-post när adressen finns; deltagaren har valt brev, så ett brev skickas också för hand.
  await expect(toastWith(page, "Första mötet för BOT-27-0039 är bokat tisdag 2 februari kl. 10.00. Kallelsen skickas med e-post. Ett brev skickas också för hand.")).toBeVisible();
  await expect(m.getByRole("button", { name: /^Boka första mötet/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- Inkorgen: Word-mall (em-101) → acceptera
test("em-101: acceptera med coach och team → orderbekräftelse och notis till coachen", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg/em-101", SARA);
  const m = main(page);
  await expect(m.getByText("Originalmejlet")).toBeVisible();
  await expect(m.getByText("Tolkat formulär")).toBeVisible();
  await expect(m.getByText("Ordererkännande", { exact: true }).first()).toBeVisible();
  await expect(m.getByText("Dubblettkontroll")).toBeVisible();
  if (isDemo(info)) await expect(m.getByRole("button", { name: "Se vad kommunen fick" }).first()).toBeVisible();
  await acceptEm101(page);
  const d = dialog(page);
  await expect(toastWith(page, "BOT-27-0050 är accepterat. Orderbekräftelsen är skickad till kommunen.")).toBeVisible();
  await expect(d.getByText("Deltagaren fick kallelse via e-post, sin föredragna kontaktväg", { exact: false })).toBeVisible();
  await expect(d.getByText("Även Petra Ek har fått en notis.", { exact: false })).toBeVisible();
  await expect(d.getByText("Petra Ek (arbetsgivarmatchare)")).toBeVisible();
  await expect(d.getByText("Amira Haddad", { exact: true })).toBeVisible();
  // Orderbekräftelsen till kommunen innehåller bara ärendenumret – inga personuppgifter.
  const custMail = d.getByText("Kommunen fick:").locator("..");
  await expect(custMail).toContainText("Orderbekräftelse för ärende BOT-27-0050 finns i portalen – logga in för att läsa.");
  await d.getByRole("button", { name: "Klart" }).click();
  await expect(m.getByText("Orderbekräftelse skickad")).toBeVisible();
  await expect(m.getByText("Accepterad", { exact: true }).first()).toBeVisible();
  await expect(m.getByRole("tab", { name: /Att hantera/ })).toContainText("5");
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- Fritext (em-102)
test("em-102: acceptera stoppas när omfattningen saknas – felet syns direkt (felsammanfattningen och fältet)", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg/em-102", SARA);
  const m = main(page);
  await expect(m.getByText("Tolkat med AI")).toBeVisible();
  await expect(m.getByText(/Osäker \d+/).first()).toBeVisible();
  // Ordererkännandet bad om omfattningen (beslut 2026-10-07) – inte om beställarreferens eller avtalsområde.
  await expect(m.getByText("Saknas: omfattning", { exact: false })).toBeVisible();
  if (isDemo(info)) await expect(m.getByRole("button", { name: "Se vad kommunen fick" })).toBeVisible();
  await m.getByRole("button", { name: "Acceptera", exact: true }).click();
  const d = dialog(page);
  await page.check("#ink-coach-u-erik");
  await d.getByRole("button", { name: "Acceptera avropet" }).click();
  // Ingen toast (den täckte knappen): felsammanfattningen överst i dialogen och felet vid fältet.
  await expect(d.getByText("Rätta det här innan du accepterar")).toBeVisible();
  await expect(d.getByText("Välj hur länge insatsen ska pågå.").first()).toBeVisible();
  // Beställarreferensen är valfri (beslut 2026-10-07) – den stoppar inte.
  await expect(d.getByText(/Beställarreferens saknas/)).toHaveCount(0);
  await expect(d.getByText("Det finns en komplettering att föra in först")).toBeVisible();
  await d.getByRole("button", { name: "Avbryt" }).click();
  // Kompletteringen ska föras in först: det är huvudhandlingen i mejlets huvud, Acceptera är sekundär.
  await expect(m.getByRole("button", { name: "Öppna kompletteringen" })).toBeVisible();
  await expect(m.getByText("Väntar på beslut", { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("em-102: rätta omfattningen – loggas som rättad, övrigt som kontrollerat", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg/em-102", SARA);
  const m = main(page);
  await m.getByRole("button", { name: "Rätta uppgifter" }).click();
  await dialog(page).getByRole("group", { name: "Omfattning" }).getByRole("button", { name: "6 månader" }).click();
  await dialog(page).getByRole("button", { name: /Spara och markera/ }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(toastWith(page, /^Rättat: omfattning.*Ändringen är loggad\.$/)).toBeVisible();
  await expect(m.getByText("Rättad", { exact: true }).first()).toBeVisible();
  await expect(m.getByText("Kontrollerad", { exact: true }).first()).toBeVisible();
  // Omfattningen är rättad i ärendet och förifylld när avropet accepteras.
  await m.getByRole("button", { name: "Acceptera", exact: true }).click();
  await expect(dialog(page).getByRole("group", { name: "Omfattning" }).getByRole("button", { name: "6 månader" })).toHaveAttribute("aria-pressed", "true");
  await dialog(page).getByRole("button", { name: "Avbryt" }).click();
  expect(errors).toEqual([]);
});

test("em-103: för in kompletteringen och acceptera", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg/em-103", SARA);
  await supplementAndAccept(page);
  const m = main(page);
  await expect(m.getByText("Nu kan avropet accepteras.")).toHaveCount(0);
  await m.getByRole("button", { name: "Visa avropet" }).click();
  await expect(m.getByRole("heading", { name: "Ny deltagare till er – kök" })).toBeVisible();
  await expect(m.getByText("Accepterad", { exact: true }).first()).toBeVisible();
  await expect(m.getByText("Orderbekräftelse skickad")).toBeVisible();
  await expect(m.getByText("Från komplettering").first()).toBeVisible();
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- em-104: en vanlig fråga (beslut 2026-10-07)
test("em-104: Omars mejl är en vanlig fråga (Övrigt) – ingen säker rutin och ingen registrering efter telefonsamtal", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg/em-104", SARA);
  const m = main(page);
  await expect(m.getByRole("heading", { name: "Fråga om startdatum" })).toBeVisible();
  await expect(m.locator("[data-inkorg-detail]").getByText("Övrigt", { exact: true }).first()).toBeVisible();
  await expect(m.getByRole("button", { name: "Registrera efter telefonsamtal" })).toHaveCount(0);
  await expect(m).not.toContainText(/skyddade personuppgifter|säkra rutinen|Generisk mottagningsbekräftelse/i);
  // Inget ärende: svaret går utanför appen – vägen i rubriken och e-postregeln som en rad (CLAUDE.md punkt 9), ingen mening.
  const reply = m.locator("section").filter({ has: page.getByRole("heading", { level: 2, name: "Svara handläggaren per telefon" }) });
  await expect(reply).toContainText(/Svar per e-post\s*Aldrig med personuppgifter/);
  // Samma för avtalsansvarig.
  await goAs(page, info, JOHAN, "/inkorg/em-104");
  await expect(m.locator("[data-inkorg-detail]").getByText("Övrigt", { exact: true }).first()).toBeVisible();
  await expect(m.getByRole("button", { name: "Registrera efter telefonsamtal" })).toHaveCount(0);
  // Samordnaren markerar frågan som hanterad.
  await goAs(page, info, SARA, "/inkorg/em-104");
  await handleEm104(page);
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- Övrigt (em-105)
test("em-105: svara med säkert meddelande och markera som hanterad", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg/em-105", SARA);
  await expect(page.locator("#ink-reply")).toHaveValue(/^Hej Maria!\n\nTack för ditt mejl om BOT-26-0143\. Den här veckan \(v\. 5\) är deltagaren schemalagd måndag, onsdag och torsdag\./);
  await answerOther(page);
  const m = main(page);
  await expect(toastWith(page, "Mejlet är markerat som hanterat.")).toBeVisible();
  // Kommunen får ett mejl utan innehåll och utan personuppgifter.
  const mail = m.getByText("Kommunen fick ett mejl utan innehåll:").locator("..");
  await expect(mail).toContainText("Du har ett nytt meddelande om ärende BOT-26-0143 – logga in för att läsa.");
  await expect(mail).not.toContainText(/Nadia|Warsame/);
  await expect(m.getByText("Hanterad", { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- Avböj (em-106)
test("em-106: avböj kräver orsak", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg/em-106", SARA);
  await declineEm106(page);
  await expect(main(page).getByText("Avböjd", { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- Portalbeställning
test("portalbeställning från kommunen syns i inkorgen och kan accepteras", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", SARA);
  await commandAs(page, info, MARIA, "arenden.caseCreate", {
    source: "portal", referrerId: "k-maria", referrerUnit: "Arbetsmarknadsenheten Alby", firstName: "Lina", lastName: "Portaltest", pnr: "19950505-1111",
    orderPeriodMonths: 6, priorAssessment: "no", desiredStart: "2027-02-10", background: "Vill arbeta med lokalvård.", primaryArea: "F", homeDistrict: "fittja",
  }, SARA, "/inkorg?senaste=1");
  const m = main(page);
  await expect(m.getByRole("heading", { name: "Beställning i portalen" })).toBeVisible(); // ?senaste=1 väljer den senast mottagna (scenario 3 steg 4)
  await expect(m.locator("[data-inkorg-detail]").getByText("BOT-27-0051").first()).toBeVisible();
  await expect(m.getByText("Ordererkännande", { exact: true })).toBeVisible();
  // Beställningen från portalen: kortet med beställningens uppgifter. Sättet är säkert – inget märke "Portalen" (U22).
  await expect(m.locator("[data-inkorg-detail]").getByText("1. Beställning och kontakt")).toBeVisible();
  await expect(m.locator("[data-inkorg-detail]").getByText("Portalen", { exact: true })).toHaveCount(0);
  // Yrkesområdet från kommunens beställning (beslut 2026-10-09) står under Deltagare.
  await expect(m.locator("[data-inkorg-detail]")).toContainText(/Yrkesområde\s*F Lokalvård/);
  await m.getByRole("button", { name: "Acceptera", exact: true }).click();
  await page.check("#ink-coach-u-mats");
  // Avtalsområdet är förifyllt med yrkesområdet ur beställningen och kan ändras. Yrkesspåret väljer Miljonbemanning senare.
  await expect(page.locator("#ink-area")).toHaveValue("F");
  // Ett tomt avtalsområde går inte att acceptera.
  await page.selectOption("#ink-area", "");
  await dialog(page).getByRole("button", { name: "Acceptera avropet" }).click();
  await expect(dialog(page).getByText("Välj avtalsområde.").first()).toBeVisible();
  await page.selectOption("#ink-area", "F");
  await dialog(page).getByRole("button", { name: "Acceptera avropet" }).click();
  await expect(dialog(page).getByText("Mats Holm har fått en notis om tilldelningen")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Klart" }).click();
  await expect(m.getByText("Orderbekräftelse skickad")).toBeVisible();
  await expect(m.getByText("Accepterad", { exact: true }).first()).toBeVisible();
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- Hela flödet
test("hela flödet: alla avrop hanteras – flikar, ?arende=, tom startsida och omladdning", async ({ page }, info) => {
  test.setTimeout(180_000);
  const errors = await open(page, info, "/inkorg/em-101", SARA);
  const m = main(page);
  await acceptEm101(page);
  await dialog(page).getByRole("button", { name: "Klart" }).click();
  await goAs(page, info, SARA, "/inkorg/em-103");
  await supplementAndAccept(page);
  await goAs(page, info, SARA, "/inkorg/em-104");
  await handleEm104(page);
  await goAs(page, info, SARA, "/inkorg/em-105");
  await answerOther(page);
  await goAs(page, info, SARA, "/inkorg/em-106");
  await declineEm106(page);

  // Flikar och ?arende=
  await goAs(page, info, SARA, "/inkorg");
  await expect(m.getByText("Inget att hantera")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Meny" }).getByRole("link", { name: /Avropsinkorg/ })).not.toContainText(/\d/);
  await m.getByRole("tab", { name: /Hanterade/ }).click();
  await expect(m.locator("[data-inkorg-row]").first()).toBeVisible();
  expect(await m.locator("[data-inkorg-row]").count()).toBeGreaterThanOrEqual(6);
  await goAs(page, info, SARA, "/inkorg?arende=case-270049");
  await expect(m.getByRole("heading", { name: "Ny deltagare till er – kök" })).toBeVisible();
  await expect(m.getByRole("tab", { name: "Alla" })).toHaveAttribute("aria-selected", "true");

  // Startsidan efter flödena: inga avrop att acceptera och inga öppna uppgifter.
  await goAs(page, info, SARA, "/min-vecka");
  await expect(m.getByRole("heading", { name: "Att göra" })).toBeVisible();
  await expect(m.getByRole("button", { name: /^Acceptera BOT-/ })).toHaveCount(0);
  await expect(m.getByRole("button", { name: /^(Markera som klar|Ringt)/ })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Meny" }).getByRole("link", { name: /Min vecka/ })).not.toContainText(/\d/);

  // Åtgärderna spelas upp igen efter omladdning (deterministiska): samma inkorg och samma klocka.
  await goAs(page, info, SARA, "/inkorg");
  await m.getByRole("tab", { name: "Alla" }).click();
  const snap = async () => [await m.locator("nav[aria-label='Mejl i inkorgen']").innerText(), isDemo(info) ? await page.getByRole("banner", { name: "Prototypens verktyg" }).innerText() : ""];
  const before = await snap();
  await page.reload();
  await m.getByRole("tab", { name: "Alla" }).click();
  expect(await snap()).toEqual(before);
  expect(errors).toEqual([]);
});

// ---------------------------------------------------------------- Registrera beställning (beslut 4a, 2026-10-08)
test("registrera beställning per telefon: ärendenummer, ordererkännande och vanligt flöde i inkorgen", async ({ page }, info) => {
  const errors = await open(page, info, "/inkorg", SARA);
  const m = main(page);
  await m.getByRole("link", { name: "Registrera beställning" }).click();
  await expect(m.getByRole("heading", { level: 1, name: "Registrera beställning" })).toBeVisible();
  // Telefon är förvalt; mottagen tid är nu. Handläggaren skrivs in (inget konto skapas).
  await expect(page.locator("#reg-channel").getByRole("button", { name: "Telefon" })).toHaveAttribute("aria-pressed", "true");
  await page.fill("#reg-ref-name", "Anna Ny");
  await page.fill("#reg-ref-email", "anna.ny@botkyrka.se");
  await page.fill("#reg-ref-unit", "Arbetsmarknadsenheten Tumba");
  await page.fill("#reg-start", "2027-02-15");
  await page.locator("#reg-period").getByRole("button", { name: "6 månader" }).click();
  await page.fill("#reg-fn", "Test");
  await page.fill("#reg-ln", "Telefonsson");
  await page.fill("#reg-pnr", "19930303-1111");
  await page.fill("#reg-phone", "070-000 00 00");
  await page.fill("#reg-city", "Tumba");
  // Yrkesområdet (beslut 2026-10-09): valfritt för Miljonbemanning, samma lista som portalen (avtalets aktiva avtalsområden).
  await expect(page.locator("#reg-area option"), "Inte angivet och avtalets tolv avtalsområden").toHaveCount(13);
  await expect(page.locator("#reg-area")).toHaveValue("");
  await page.selectOption("#reg-area", "G");
  await page.locator("#reg-prior").getByRole("button", { name: "Nej" }).click();
  // En bilaga laddas upp innan beställningen registreras (samordnaren får ladda upp utan ärende).
  await page.locator("#reg-files").setInputFiles({ name: "kartlaggning-test.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7\n% påhittad kartläggning\n") });
  await expect(m.getByText("kartlaggning-test.pdf").first()).toBeVisible();
  await page.fill("#reg-bg", "Vill jobba i lager. Har truckkort.");
  await m.getByRole("button", { name: "Registrera beställningen" }).click();
  await expect(toastWith(page, "Beställningen är registrerad. Ärendenummer BOT-27-0051.")).toBeVisible();
  // Inkorgen visar posten: registrerad av Sara, ärendets uppgifter, ordererkännandet och Acceptera.
  await expect(m.getByRole("heading", { name: "Beställning per telefon" })).toBeVisible();
  await expect(m.locator("[data-inkorg-detail]").getByText("BOT-27-0051").first()).toBeVisible();
  await expect(m.getByText(/Registrerad av Sara Lindqvist i dag kl\. \d\d\.\d\d/)).toBeVisible();
  await expect(m.getByText("Skickat när beställningen registrerades")).toBeVisible();
  await expect(m.getByText("Anna Ny", { exact: true }).first()).toBeVisible();
  // Beställningens uppgifter (registrerad per telefon – sättet är säkert, inget märke, U22).
  await expect(m.locator("[data-inkorg-detail]").getByText("1. Beställning och kontakt")).toBeVisible();
  await expect(m.locator("[data-inkorg-detail]")).toContainText(/Handläggare\s*Anna Ny/);
  await expect(m).not.toContainText("19930303");
  await expect(m.getByRole("button", { name: "Acceptera", exact: true })).toBeVisible();
  // Bilagan ligger i ärendet (acceptdialogens underlag) och yrkesområdet från registreringen är förvalt.
  await m.getByRole("button", { name: "Acceptera", exact: true }).click();
  await expect(dialog(page).getByText("kartlaggning-test.pdf")).toBeVisible();
  await expect(page.locator("#ink-area")).toHaveValue("G");
  await dialog(page).getByRole("button", { name: "Avbryt" }).click();
  // Ett validerat fel: utan personnummer stoppas registreringen med en felsammanfattning.
  await goAs(page, info, SARA, "/inkorg/registrera");
  await m.getByRole("button", { name: "Registrera beställningen" }).click();
  // Felsammanfattningen överst (varje fält har dessutom sin egen felrad).
  await expect(m.getByRole("alert").first()).toContainText("Skriv personnumret så här: ÅÅÅÅMMDD-NNNN.");
  expect(errors).toEqual([]);
});
