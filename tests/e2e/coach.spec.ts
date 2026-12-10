// Coachens flöden: Min vecka, närvaro, veckoavstämning (manuellt, AI-utkast, anteckningar, inspelning med samtycke),
// månadsbedömning, kartläggning, händelse och avslut. Port av prototyp/tools/test-coach.mjs – samma steg och värden,
// men allt läses från skärmen. Varje test öppnar en nollställd prototyp (projektet "demo"); mot appen körs samma steg.
// Id:n är testdatats (prototyp/tools/data-samples.json -> script_tags).
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import fs from "node:fs";
import { isDemo, loaded, open, switchPersona } from "./helpers";

// Falsk mikrofon för inspelningen i appen (Chromium på localhost). Påverkar inga andra tester.
test.use({
  launchOptions: {
    executablePath: fs.existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined,
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
  },
  permissions: ["microphone"],
});

const COACH = { userId: "u-amira", role: "coach" };
/** Petra Ek – var handledare, är coach sedan rollen handledare togs bort (Karims beslut 2026-10-09). Inga egna ärenden. */
const PETRA = { userId: "u-petra", role: "coach" };
const MARIA = { userId: "k-maria", role: "kommun_handlaggare" };
const KARIN = { userId: "u-karin", role: "chef" };
const SC = { nadia: "case-260143", yusuf: "case-260148", elif: "case-270003", hodan: "case-260119", mehmet: "case-260130", amal: "case-270012", skyddad: "case-260120", mikael: "case-260128" };

// ---------------------------------------------------------------- Hjälpare
const main = (page: Page) => page.locator("main");
/** Ingen undefined/NaN i texten och inga eskaleringar som coachen inte ska se. */
async function noBadText(page: Page) {
  const t = await main(page).innerText();
  expect(t).not.toMatch(/undefined|NaN|\[object Object\]/);
  expect(t).not.toMatch(/eskaler/i);
}
/** Kort med rubriken (Card är en section med en h2). */
const card = (page: Page | Locator, title: string | RegExp) => page.locator("section").filter({ has: page.locator("h2", { hasText: title }) });
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: typeof name === "string" });
const group = (scope: Page | Locator, name: string) => scope.getByRole("group", { name, exact: true });
const aiGroup = (page: Page, field: string) => page.getByRole("group", { name: `AI-förslag för ${field}`, exact: true });
/** Aktuell sökväg med query (prototypen: hash-URL, appen: riktig URL). */
function currentPath(page: Page, info: TestInfo): string {
  const u = new URL(page.url());
  return isDemo(info) ? decodeURIComponent(u.hash.replace(/^#/, "")) : `${u.pathname}${u.search}`;
}
/** Navigera utan att nollställa prototypen. */
async function go(page: Page, info: TestInfo, to: string) {
  if (isDemo(info)) await page.evaluate((p) => { window.location.hash = p; }, to);
  else await page.goto(to);
}
/** Byt testperson utan att nollställa det man gjort (prototypen: rollvalet sparas och sidan laddas om – loggen spelas upp igen). */
async function switchUser(page: Page, info: TestInfo, as: { userId: string; role: string }, to: string) {
  if (isDemo(info)) {
    await page.evaluate((a) => localStorage.setItem("miljonmatch-prototyp-v2-persona", JSON.stringify(a)), as);
    await page.evaluate((p) => { window.location.hash = p; }, to);
    await page.reload();
  } else {
    await switchPersona(page, as);
    await page.goto(to);
  }
}
/** Närvaron: filtren (vecka, visa, dag, yrkesområde, nivå, tagg) ligger bakom knappen Filtrera (paket 1, C5). */
async function showFilters(page: Page) {
  const b = page.getByRole("button", { name: /^(Filtrera|Dölj filtren)$/ });
  if ((await b.getAttribute("aria-expanded")) !== "true") await b.click();
}
/** Registrera närvaro för en rad och vänta tills valet syns som sparat. */
async function registerRow(row: Locator, label: string) {
  await btn(row, label).click();
  await expect(btn(row, label)).toHaveAttribute("aria-pressed", "true");
}
/** Registrera förra veckans sex tillfällen (som i det gamla testet). */
async function registerWeek4(page: Page) {
  const rows = page.getByTestId("narvaro-rad");
  await expect(rows).toHaveCount(6);
  await btn(rows.nth(0), "Giltig frånvaro").click();
  await btn(page.getByRole("group", { name: "Orsak till giltig frånvaro" }), "Sjukdom").click();
  await expect(rows.nth(0)).toContainText("Orsak: Sjukdom");
  await registerRow(rows.nth(1), "Ogiltig frånvaro");
  for (let i = 2; i < 6; i++) await registerRow(rows.nth(i), i === 2 ? "Sen" : "Närvarande");
}

// ================================================================ Min vecka
/** Raderna i en att göra-lista på Min vecka (paket 2). */
const todo = (page: Page, name = "Att göra i dag") => main(page).getByRole("list", { name, exact: true }).locator(":scope > li");

test("Min vecka: Att göra i dag sorterad på tid, månadsbedömningar, Följ upp, kalendern bakom en knapp och länk till närvaron", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", COACH);
  await expect(page.getByRole("heading", { level: 1, name: "Min vecka" })).toBeVisible();
  await noBadText(page);
  // Närvaron att registrera. Alla coacher ser alla deltagare i avtalet (Karims beslut 2026-11-11), så det som är försenat i
  // kollegornas ärenden (Munas insats att starta) står överst.
  await expect(todo(page).first()).toContainText("Insats att starta");
  const first = todo(page).filter({ hasText: "Närvaro att registrera – vecka 4" });
  await expect(first).toHaveCount(1);
  // En sista tid, den som har verkan (granskningen 2026-12-01): automatisk närvaro kl. 18.00 (organisationens inställning) –
  // inte veckans "Senast i dag kl. 10.00". SLA-märket räknar fortfarande mot veckans tid.
  await expect(first).toContainText(/Registrera frånvaro senast kl\. 18\.00 samma dag\s*48 min kvar/);
  await expect(first).not.toContainText("Senast i dag kl. 10.00");
  await expect(first).toContainText("6 tillfällen saknar närvaro");
  // Inga regelmeningar under raden (Karims designregel).
  await expect(first).not.toContainText("registreras automatiskt som närvarande");
  // "Förslag/ej fastställt" står en gång på sidan: i månadsbedömningarnas rad (förklaringen som verktygstips).
  await expect(page.getByText(/^Förslag: senast /).first()).toBeVisible();
  await expect(page.getByTitle("Sista dag ej fastställd – förslag 5:e arbetsdagen")).toHaveCount(1);
  await expect(page.getByText("Förslag – ej fastställt")).toHaveCount(0);
  const text = await main(page).innerText();
  expect(text).not.toMatch(/deadline/i);
  expect(text).not.toMatch(/\b1 (godkända|granskade|tillfällen|olästa)\b/);
  // Månadsbedömningarna: en rad – nästa att bedöma som knapp, resten bakom Visa alla.
  const manad = todo(page).filter({ hasText: "Månadsbedömningar januari 2027" });
  // Alla deltagare i avtalet (Karims beslut 2026-11-11): 100 bedömningar. Månadsrapporterna: bara de där Amira är huvudcoach
  // (granskningen 2026-11-11) – 14.
  await expect(manad).toContainText("52 av 100 godkända – 48 kvar att gå igenom");
  await expect(manad).toContainText("Månadsrapporter: 14 · 11 väntar på din bedömning · 3 godkända, ska levereras");
  await expect(manad.getByRole("link", { name: /^Bedöm / })).toHaveCount(1);
  await manad.getByRole("button", { name: "Visa alla 48" }).click();
  await expect(manad.getByRole("list", { name: "Månadsbedömningar som återstår" }).locator("li")).toHaveCount(47);
  // Svara kommunen: Marias olästa meddelande från 1 februari 08.15 (samma räkning som deltagarkortets olästa) – och Ahmeds i
  // Guleds ärende (alla deltagare i avtalet). Samma ärende en rad: meddelandet står på Nadias mötesrad (kl. 10.00) med Läs och
  // svara som textknapp.
  await expect(todo(page).filter({ hasText: "Svara kommunen" })).toHaveCount(2);
  const msg = todo(page).filter({ hasText: "Svara kommunen" }).filter({ hasText: "BOT-26-0143" });
  await expect(msg).toHaveCount(1);
  await expect(msg).toContainText("Kan vi ses på ett uppföljningsmöte vecka 6?");
  await expect(msg).toContainText("från Maria Ekdahl");
  await expect(msg).toContainText("10.00");
  await expect(msg.getByRole("link", { name: /^Nadia Warsame/ })).toHaveAttribute("href", isDemo(info) ? `#/arenden/${SC.nadia}` : `/arenden/${SC.nadia}`);
  await expect(todo(page).filter({ has: page.getByRole("link", { name: /^Nadia Warsame\s*BOT-26-0143/ }) })).toHaveCount(1);
  await expect(msg.getByRole("button", { name: /^Läs och svara/ })).toBeVisible();

  await page.setViewportSize({ width: 400, height: 860 });
  const bb = await manad.getByRole("link", { name: /^Bedöm / }).boundingBox();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(bb && bb.x >= 0 && bb.x + bb.width <= 400).toBeTruthy();
  expect(over).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 900 });

  // Mötesrapporten att granska och Följ upp: Yusuf har en påminnelse och en flagga – en rad.
  await expect(page.getByRole("link", { name: /^Granska/ })).toHaveCount(1);
  await expect(todo(page).filter({ hasText: "Mötesrapport att granska" })).toContainText("Mehmet Kaya");
  const follow = todo(page, "Följ upp");
  await expect(follow.filter({ hasText: "Yusuf Abdi" })).toHaveCount(1);
  await expect(follow.filter({ hasText: "Yusuf Abdi" })).toContainText("Påminnelse: ingen progression 3 veckor i rad – inget möte dokumenterat (v. 4 2027).");
  await expect(follow.filter({ hasText: "Yusuf Abdi" })).toContainText("Upprepad ogiltig frånvaro");
  await expect(follow.filter({ hasText: "Amal Hassan" })).toContainText("Fastnat i fas 1");
  await expect(main(page).getByRole("link", { name: "4 olästa notiser" })).toBeVisible();
  // Rapporter som förfaller har inget eget kort (de står i listan). Att kartlägga: Amal saknar nivå.
  await expect(card(page, "Rapporter som förfaller")).toHaveCount(0);
  await expect(card(page, "Att kartlägga (12)")).toContainText("Amal Hassan");
  // Veckokalendern bakom "Visa hela veckan".
  await expect(page.getByTestId("kalender-dag")).toHaveCount(0);
  await page.getByRole("button", { name: /Visa hela veckan/ }).click();
  await expect(page.getByTestId("kalender-dag")).toHaveCount(5);
  // Tid, typ, namn och dagens rader i kalendern är brödtext – minst 16 px (regel C, granskningen 2026-12-01). Undantag: dagens
  // versala etikett och märket "I dag" (B2). Fem kolumner får plats vid 1280 och 1100 px: ingen ruta där texten går utanför och
  // ingen sidledsskroll.
  for (const w of [1280, 1100]) {
    await page.setViewportSize({ width: w, height: 900 });
    const small = await page.getByTestId("kalender-dag").evaluateAll((days) =>
      days
        .flatMap((d) => [...d.querySelectorAll<HTMLElement>("*")])
        .filter((e) => [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim()))
        .filter((e) => !e.classList.contains("sr-only") && !e.closest(".uppercase, .rounded-full"))
        .filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16)
        .map((e) => (e.textContent ?? "").trim()),
    );
    expect(small, `${w} px`).toEqual([]);
    const over = await page.getByTestId("kalender-dag").evaluateAll((days) =>
      days
        .flatMap((d) => [...d.querySelectorAll<HTMLElement>("a, button, a > span, button > span")])
        .filter((e) => !e.classList.contains("sr-only") && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.textContent),
    );
    expect(over, `${w} px: text utanför rutan`).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${w} px`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await first.getByRole("link", { name: "Registrera närvaro för vecka 4" }).click();
  await expect.poll(() => currentPath(page, info)).toBe("/narvaro?vecka=forra");
  await expect(page.getByRole("heading", { level: 1, name: "Närvaro" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Min vecka (C17): bara nästa möte har en svart knapp – övriga möten är textlänkar med ikon", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", COACH);
  const list = main(page).getByRole("list", { name: "Att göra i dag", exact: true });
  await expect(list).toBeVisible();
  const black = await list.evaluate((el) => [...el.querySelectorAll("a, button")].filter((b) => b.classList.contains("bg-antracit")).map((b) => (b.textContent ?? "").trim()));
  // Nästa bara bland coachens egna möten (granskningen 2026-11-11): Nadia kl. 10.00 – inte Eriks deltagare Mikael, som också är kl. 10.00.
  expect(black).toEqual(["Spela in mötet med Nadia Warsame"]);
  const next = todo(page).filter({ hasText: "Nästa" });
  await expect(next).toContainText("Nadia Warsame");
  await expect(next.getByRole("link", { name: "Spela in mötet med Nadia Warsame" })).toHaveAttribute("href", isDemo(info) ? `#/avstamning/${SC.nadia}?spela=1` : `/avstamning/${SC.nadia}?spela=1`);
  await expect(todo(page).filter({ hasText: "Mikael Lindström" }).getByRole("link", { name: "Spela in mötet med Mikael Lindström" })).toBeVisible();
  await expect(todo(page).filter({ hasText: "Habiba Karlsson" }).getByRole("link", { name: "Spela in mötet med Habiba Karlsson" })).toBeVisible();
  // Klara möten (närvaro och godkänd mötesrapport) står i listans fot.
  await expect(main(page)).toContainText(/Klart i dag: .*09\.00 Jonna Osman, .*09\.00 Guled Farah/);
  expect(errors).toEqual([]);
});

test("Min vecka visar att vecka 4 är klar när närvaron är registrerad", async ({ page }, info) => {
  const errors = await open(page, info, "/narvaro?vecka=forra", COACH);
  await registerWeek4(page);
  await go(page, info, "/min-vecka");
  await expect(page.getByText("Närvaron för vecka 4 är registrerad.", { exact: false })).toBeVisible();
  await expect(todo(page).filter({ hasText: "Närvaro att registrera" })).toHaveCount(0);
  await noBadText(page);
  expect(errors).toEqual([]);
});

// ================================================================ Närvaro
test("Närvaro: snabbregistrering vecka 4 publicerar veckorapporterna automatiskt", async ({ page }, info) => {
  const errors = await open(page, info, "/narvaro?vecka=forra", COACH);
  await noBadText(page);
  // Karims designregel: ingen ingress, ingen ruta som förklarar registreringen och ingen märkning "Ej registrerad" på raderna.
  await expect(main(page)).not.toContainText("Registrera bara frånvaro och sen ankomst");
  await expect(page.getByTestId("narvaro-regel")).toHaveCount(0);
  await expect(main(page).getByRole("heading", { name: "Så fungerar registreringen" })).toHaveCount(0);
  // Listan först – filtren bakom Filtrera, de valda som text.
  // Alla deltagare är förvalt (granskningen 2026-11-11: Mina deltagare eller Alla deltagare).
  await expect(page.getByTestId("narvaro-filtertext")).toHaveText("Visar: Förra veckan (v. 4) · Ej registrerade · Hela veckan · Alla deltagare");
  await expect(page.getByRole("group", { name: "Vecka" })).toBeHidden();
  // Räknarens sista tid är den som har verkan (C4, granskningen 2026-12-01): klockslaget från den automatiska närvarons
  // inställning (kl. 18.00) – inte veckans "senast måndag 10.00", som inte hjälper när tillfällena redan blivit Närvarande.
  await expect(page.getByTestId("narvaro-raknare")).toContainText("6 tillfällen kvar – registrera frånvaro senast kl. 18.00 samma dag");
  await expect(page.getByTestId("narvaro-raknare")).not.toContainText("senast måndag 10.00");
  const rows = page.getByTestId("narvaro-rad");
  await expect(rows).toHaveCount(6);
  // En sista tid på sidan: räknaren och SLA-märket, ingen andra mening "Registrera senast …".
  await expect(page.getByTestId("narvaro-raknare")).not.toContainText("Registrera senast");
  // "Ej registrerad" bara för skärmläsaren – ingen märkning på varje rad.
  await expect(rows.first().getByText("Ej registrerad", { exact: true })).toHaveClass(/sr-only/);
  // Nadia onsdag: giltig frånvaro kräver orsak
  await btn(rows.nth(0), "Giltig frånvaro").click();
  await expect(page.getByRole("group", { name: "Orsak till giltig frånvaro" })).toBeVisible();
  await btn(page.getByRole("group", { name: "Orsak till giltig frånvaro" }), "Sjukdom").click();
  // Statusen en gång per rad (paket 1, C5): knappgruppen visar valet, raden orsaken.
  await expect(btn(rows.nth(0), "Giltig frånvaro")).toHaveAttribute("aria-pressed", "true");
  await expect(rows.nth(0)).toContainText("Orsak: Sjukdom");
  await expect(rows.nth(0).getByText("Giltig frånvaro", { exact: true })).toHaveCount(1);
  // Elif onsdag: ogiltig frånvaro
  await registerRow(rows.nth(1), "Ogiltig frånvaro");
  await expect(rows.nth(1)).toContainText("Frånvaronotis samma dag: tillval som inte är fastställt");
  for (let i = 2; i < 6; i++) await registerRow(rows.nth(i), i === 2 ? "Sen" : "Närvarande");
  await expect(page.getByTestId("narvaro-raknare")).toContainText("Alla passerade tillfällen vecka 4 är registrerade");
  const reports = card(page, "Veckorapporter – vecka 4");
  await expect(reports).toContainText(/Maria Ekdahl[\s\S]*?Publicerad 1 feb/);
  await expect(reports).toContainText(/Linda Karlsson[\s\S]*?Publicerad 1 feb/);
  await expect(page.getByText("Veckorapporten för v. 4 2027 till Linda Karlsson publicerades automatiskt.")).toBeVisible();

  // Efter omladdning finns publiceringen kvar (prototypen spelar upp loggen igen)
  await page.reload();
  await expect(page.getByTestId("narvaro-raknare")).toContainText("Alla passerade tillfällen vecka 4 är registrerade");
  await expect(card(page, "Veckorapporter – vecka 4")).toContainText(/Maria Ekdahl[\s\S]*?Publicerad 1 feb/);
  await expect(page.getByRole("link", { name: "Se veckorapporten" }).first()).toBeVisible();
  if (isDemo(info)) await expect(btn(page, "Se veckorapporten från kundens håll")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Närvaro: rollen handledare finns inte – Petra (coach utan egna ärenden) ser coachens vy med alla deltagare i avtalet", async ({ page }, info) => {
  const errors = await open(page, info, "/narvaro?vecka=forra", PETRA);
  await expect(main(page).getByRole("heading", { level: 1, name: "Närvaro" })).toBeVisible();
  await expect(main(page)).not.toContainText("Handledare – dina teamärenden");
  await expect(main(page)).not.toContainText("där du ingår i teamet");
  // Alla coacher ser alla deltagare (Karims beslut 2026-11-11): förra veckans sex oregistrerade tillfällen, med huvudcoachen på raden.
  await expect(page.getByTestId("narvaro-rad")).toHaveCount(6);
  await expect(page.getByTestId("narvaro-rad").first()).toContainText("huvudcoach");
  expect(errors).toEqual([]);
});

test("Närvaro: 'Markera övriga som närvarande' för hela den visade listan – bekräftelse med namnen, ett kommando per dag, enskilda rättas efteråt och chefen ser loggraderna", async ({ page }, info) => {
  const errors = await open(page, info, "/narvaro?vecka=forra", COACH);
  await expect(page.getByTestId("narvaro-raknare")).toContainText("6 tillfällen kvar – registrera frånvaro senast kl. 18.00 samma dag");
  // Smal skärm (390 px): knappen är minst 44 px hög och sidan skrollar inte i sidled.
  await page.setViewportSize({ width: 390, height: 844 });
  const markButton = page.getByRole("button", { name: "Markera övriga som närvarande (6)" });
  await expect(markButton).toBeVisible();
  expect((await markButton.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 900 });
  // Appen: ett kommando per dag (inte ett per tillfälle).
  const commands: string[] = [];
  page.on("request", (r) => {
    if (!r.url().includes("/api/rpc")) return;
    try {
      const b = JSON.parse(r.postData() || "{}") as { kind?: string; key?: string };
      if (b.kind === "command" && b.key) commands.push(b.key);
    } catch {
      /* ignoreras */
    }
  });
  // Bara onsdagen visas (Dag under Filtrera): knappen gäller den visade listan.
  await showFilters(page);
  await page.getByRole("group", { name: "Dag" }).getByRole("button", { name: /^ons 27 jan/ }).click();
  await expect(page.getByTestId("narvaro-filtertext")).toContainText("onsdag 27 januari");
  await page.getByRole("button", { name: "Markera övriga som närvarande (3)" }).click();
  const dialog = page.getByRole("dialog", { name: "Markera 3 som närvarande?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Närvarande registreras för:");
  await expect(dialog).toContainText("Nadia Warsame (BOT-26-0143) · ons 27 jan");
  await expect(dialog).toContainText("Elif Yilmaz (BOT-27-0003)");
  await expect(dialog).toContainText("Amal Hassan (BOT-27-0012)");
  await expect(dialog).not.toContainText("Tillfällen som redan är registrerade ändras inte.");
  await dialog.getByRole("button", { name: "Markera 3 som närvarande" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("status").filter({ hasText: "3 av 3 tillfällen markerade som närvarande" })).toBeVisible();
  await expect(page.getByTestId("narvaro-raknare")).toContainText("3 tillfällen kvar – registrera frånvaro senast kl. 18.00 samma dag");
  // De tre raderna står kvar med sina knappar: Närvarande valt – rättas med samma knappar som förut.
  const rows = page.getByTestId("narvaro-rad");
  await expect(rows).toHaveCount(3);
  for (let i = 0; i < 3; i++) await expect(btn(rows.nth(i), "Närvarande")).toHaveAttribute("aria-pressed", "true");
  if (!isDemo(info)) expect(commands).toEqual(["coach.attendanceSetAll"]);
  // Hela veckan: de tre på torsdagen – allt registrerat, veckorapporterna publiceras som vid enskild registrering.
  await page.getByRole("group", { name: "Dag" }).getByRole("button", { name: /^Hela veckan/ }).click();
  await page.getByRole("button", { name: "Markera övriga som närvarande (3)" }).click();
  await page.getByRole("dialog", { name: "Markera 3 som närvarande?" }).getByRole("button", { name: "Markera 3 som närvarande" }).click();
  await expect(page.getByTestId("narvaro-raknare")).toContainText("Alla passerade tillfällen vecka 4 är registrerade");
  const status = page.getByRole("status").filter({ hasText: "3 av 3 tillfällen markerade som närvarande" });
  await expect(status).toContainText("Veckorapporten för v. 4 2027 till Linda Karlsson publicerades automatiskt.");
  await expect(status).toContainText("Veckorapporten för v. 4 2027 till Maria Ekdahl publicerades automatiskt.");
  const reports = card(page, "Veckorapporter – vecka 4");
  await expect(reports).toContainText(/Maria Ekdahl[\s\S]*?Publicerad 1 feb/);
  await expect(reports).toContainText(/Linda Karlsson[\s\S]*?Publicerad 1 feb/);
  await expect(page.getByRole("button", { name: /^Markera övriga som närvarande/ })).toHaveCount(0);
  if (!isDemo(info)) expect(commands).toEqual(["coach.attendanceSetAll", "coach.attendanceSetAll"]);
  // Rätta en enskild: Elif onsdag blir ogiltig frånvaro med radens knappar.
  const elif = rows.filter({ hasText: "BOT-27-0003" }).first();
  await registerRow(elif, "Ogiltig frånvaro");
  await expect(btn(elif, "Ogiltig frånvaro")).toHaveAttribute("aria-pressed", "true");
  // Omladdning: allt kvar (prototypen spelar upp loggen igen).
  await page.reload();
  if (!isDemo(info)) await loaded(page);
  await expect(page.getByTestId("narvaro-raknare")).toContainText("Alla passerade tillfällen vecka 4 är registrerade");
  await showFilters(page);
  await page.getByRole("button", { name: /^Alla \(/ }).click();
  const after = page.getByTestId("narvaro-rad");
  await expect(btn(after.filter({ hasText: "BOT-27-0003" }).filter({ hasText: "ons" }), "Ogiltig frånvaro")).toHaveAttribute("aria-pressed", "true");
  await expect(btn(after.filter({ hasText: "BOT-26-0143" }).filter({ hasText: "ons" }), "Närvarande")).toHaveAttribute("aria-pressed", "true");
  await expect(btn(after.filter({ hasText: "BOT-27-0012" }).filter({ hasText: "tor" }), "Närvarande")).toHaveAttribute("aria-pressed", "true");
  // Chefen: kortets Historik visar en loggrad per dag med antalet – inga namn i raden.
  await switchUser(page, info, KARIN, `/arenden/${SC.nadia}?flik=historik`);
  const table = page.getByRole("table", { name: "Revisionslogg" });
  await expect(table).toBeVisible();
  const more = page.getByRole("button", { name: "Visa alla" });
  if (await more.count()) await more.click();
  const bulkRows = table.locator("tbody tr").filter({ hasText: "Närvaro registrerades för flera tillfällen samma dag" });
  await expect(bulkRows).toHaveCount(2);
  await expect(bulkRows.first()).toContainText("3 tillfällen");
  await expect(bulkRows.first()).toContainText("Amira Haddad");
  expect(errors).toEqual([]);
});

// ================================================================ Veckoavstämning
test("Veckoavstämning manuellt: röd status kräver avvikelse (Yusuf)", async ({ page }, info) => {
  const errors = await open(page, info, `/avstamning/${SC.yusuf}`, COACH);
  await noBadText(page);
  await expect(page.getByText(/Påminnelse: ingen dokumenterad progression/)).toBeVisible();
  // Ingen tickande dokumentationsklocka i formuläret (Karims designregel) – tiden mäts ändå och står i kvittot.
  await expect(page.getByText(/Dokumentationstid: \d+ min/)).toHaveCount(0);
  // Frågan med förra veckans mål är knappgruppens namn (granskningen 2026-12-01) – målet hörs med skärmläsare. Utan mål att följa
  // upp ställs ingen uppföljning (Karims beslut 2026-12-09) – den allmänna frågan "Nådde deltagaren veckomålet?" finns inte längre.
  await expect(page.locator("#ci-goal")).toHaveAttribute("aria-label", /^Nådde deltagaren målet ”[^”]+”\?$/);
  await expect(page.getByText(/^Förra veckans mål:/)).toHaveCount(0);
  await btn(page.locator("#ci-goal"), "Nej").click();
  await page.getByRole("group", { name: "Förslag på veckomål" }).getByRole("button").first().click();
  await expect(page.locator("#ci-nextgoal")).toHaveValue("Skicka tre ansökningar");
  await btn(group(page, "Antal arbetsgivarkontakter"), "0").click();
  await group(page, "Samlad status").getByRole("button", { name: /Röd/ }).click();
  await expect(page.locator("#dev-desc")).toBeVisible();
  for (const id of ["#dev-desc", "#dev-action", "#dev-owner", "#dev-follow"]) await expect(page.locator(id)).toHaveValue("");
  await expect(page.locator('#dev-cust button[aria-pressed="true"]')).toHaveCount(0);
  await page.locator("#ci-note").fill("Uteblev två onsdagar. Vi har gått igenom schemat och bokat uppföljning med handläggaren.");
  await btn(page, "Godkänn mötesrapporten").click();
  await expect(page.getByText("Stopp: röd status kräver en avvikelse")).toBeVisible();
  // Varje fel står vid fältet och som länk i felsammanfattningen överst (länken flyttar fokus till fältet).
  const summary = page.getByRole("alert").filter({ hasText: "Mötesrapporten kan inte godkännas ännu" });
  for (const t of ["Beskriv avvikelsen.", "Skriv vilken åtgärd som ska göras.", "Välj ansvarig.", "Välj datum för uppföljning."]) {
    await expect(page.locator("[id$='-error']").getByText(t)).toBeVisible();
    await expect(summary.getByRole("link", { name: t })).toBeVisible();
  }
  await expect(page.locator("#dev-desc"), "fokus på första fältet med fel").toBeFocused();
  // Ingen avstämning sparades: formuläret står kvar
  await expect(page.getByRole("heading", { level: 1, name: "Möte" })).toBeVisible();
  await btn(page, "Använd förslaget från flaggan").click();
  await expect(page.locator("#dev-desc")).toHaveValue(/Upprepad ogiltig frånvaro/);
  expect((await page.locator("#dev-action").inputValue()).length).toBeGreaterThan(10);
  await page.locator("#dev-desc").fill("Upprepad ogiltig frånvaro två onsdagar i rad");
  await page.selectOption("#dev-owner", "u-amira");
  await page.getByRole("button", { name: /^Om en vecka/ }).click();
  await expect(page.locator("#dev-follow")).toHaveValue("2027-02-08");
  // Följden för kommunen står i valet – inte som hjälptext (granskningen 2026-12-01).
  await btn(group(page, "Behöver kommunen fatta ett beslut?"), "Ja – handläggaren får en uppgift").click();
  await expect(page.getByText("Stopp: röd status kräver en avvikelse")).toHaveCount(0);
  await btn(page, "Godkänn mötesrapporten").click();

  await expect(page.getByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" })).toBeVisible();
  await expect(main(page)).toContainText(/Samlad status\s*Röd/i);
  await expect(main(page)).toContainText(/Dokumentationstid\s*\d+ min \d\d s/i);
  const dev = card(page, "Avvikelse skapad");
  await expect(dev).toContainText(/Ansvarig\s*Amira Haddad/);
  await expect(dev).toContainText(/Uppföljning\s*8 feb 2027/);
  await expect(dev).toContainText(/Beslut från kommunen\s*Behövs/);
  await expect(page.getByText(/har fått en uppgift i portalen/)).toBeVisible();
  await btn(page, "Kalla kommunen till uppföljning").click();
  const sent = page.getByText("Mötesförfrågan är skickad", { exact: true });
  await expect(sent).toBeVisible();
  const notice = page.getByText(/^Föreslagen tid:/);
  await expect(notice).toContainText("Föreslagen tid: onsdag 3 feb 2027 kl. 10.00");
  await expect(notice).not.toContainText("Du har ett nytt meddelande om ärende");
  expect(await notice.innerText()).not.toMatch(/Yusuf|Abdi/);
  if (isDemo(info)) await expect(btn(page, "Se mötesförfrågan som kommunen")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Mötesrapport utan starttid: dagen är förifylld och klockslaget tas från dagens planerade möte (Nadia, coachmötet 2026-10-09)", async ({ page }, info) => {
  const errors = await open(page, info, `/avstamning/${SC.nadia}`, COACH);
  await expect(page.getByRole("heading", { level: 1, name: "Möte" })).toBeVisible();
  // Bara datumet – ingen tid att fylla i.
  await expect(page.locator("#ci-date")).toHaveValue("2027-02-01");
  await expect(page.locator("#ci-time")).toHaveCount(0);
  await expect(page.getByText("Starttid", { exact: true })).toHaveCount(0);
  await btn(page.locator("#ci-goal"), "Ja").click();
  await page.getByRole("group", { name: "Förslag på veckomål" }).getByRole("button").first().click();
  await btn(group(page, "Antal arbetsgivarkontakter"), "0").click();
  await group(page, "Samlad status").getByRole("button", { name: /Grön/ }).click();
  await btn(page, "Godkänn mötesrapporten").click();
  await expect(page.getByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" })).toBeVisible();
  // Möten-fliken: mötet står på dagen med klockslaget från kalendern (Nadias coachträff kl. 10.00), inte när rapporten sparades.
  await go(page, info, `/arenden/${SC.nadia}?flik=avstamningar`);
  const first = page.getByRole("table", { name: "Möten" }).locator("tbody tr").first();
  await expect(first).toContainText("kl. 10.00");
  await expect(first).toContainText("v. 5");
  expect(errors).toEqual([]);
});

test("Veckoavstämning med AI-utkast: varje förslag bedöms och loggas (Mehmet)", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", COACH);
  const granska = page.getByRole("link", { name: "Granska" });
  const href = (await granska.getAttribute("href")) ?? "";
  expect(href).toContain(`/avstamning/${SC.mehmet}?avstamning=`);
  await granska.click();
  await expect(page.getByRole("heading", { level: 1, name: "Möte" })).toBeVisible();
  await noBadText(page);
  await expect(page.getByRole("group", { name: /^AI-förslag för / })).toHaveCount(8);
  expect(await page.getByText(/^Tidpunkt \d\d:\d\d$/).count()).toBeGreaterThanOrEqual(8);
  // Närvarokommentaren föreslås som text med citat – närvarostatusen föreslås aldrig
  await expect(aiGroup(page, "kommentar om närvaron").getByTestId("ai-forslag-varde")).toHaveText(/^Närvarande måndag, tisdag och torsdag\./);
  await expect(aiGroup(page, "kommentar om närvaron")).toContainText("Tidpunkt 02:30");
  await expect(group(page, "Samlad status").locator('button[aria-pressed="true"]')).toHaveCount(0);
  await expect(page.getByText("Ljudet är raderat")).toBeVisible();
  await btn(page, "Visa råtranskriptet").click();
  await expect(page.getByTestId("ratranskript")).toBeVisible();
  await expect(page.getByText("Visningen är loggad.")).toBeVisible();
  await group(page, "Samlad status").getByRole("button", { name: /Grön/ }).click();
  await btn(page, "Godkänn mötesrapporten").click();
  await expect(page.getByText(/Ta ställning till alla AI-förslag/)).toBeVisible();
  for (const f of ["kommentar om närvaron", "veckomål uppnått", "fas", "arbetsgivarkontakter", "anteckning"]) await btn(aiGroup(page, f), "Acceptera").click();
  await expect(page.locator("#ci-attc")).toHaveValue(/^Närvarande måndag, tisdag och torsdag\./);
  // Ändra men behåll värdet -> loggas som accepterat, och det syns
  await btn(aiGroup(page, "genomförda aktiviteter"), "Ändra").click();
  await expect(aiGroup(page, "genomförda aktiviteter").getByText("Oförändrat", { exact: true })).toBeVisible();
  await btn(aiGroup(page, "nytt veckomål"), "Ändra").click();
  await expect(page.locator("#ci-nextgoal")).toBeFocused();
  await page.locator("#ci-nextgoal").fill("Köra hela distributionsrundan själv på tisdag");
  await expect(aiGroup(page, "nytt veckomål").getByText("Ändrat", { exact: true })).toBeVisible();
  await btn(aiGroup(page, "hinder"), "Avvisa").click();
  await btn(page, "Godkänn mötesrapporten").click();

  await expect(page.getByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" })).toBeVisible();
  await expect(main(page)).toContainText(/AI-förslag\s*6 \/ 1 \/ 1/i);
  await expect(main(page)).toContainText(/Samlad status\s*Grön\s*Fas 3 · Yrkesspecifika moment/i);
  const log = card(page, "Loggade AI-beslut");
  await expect(log.getByText("Du valde Ändra men behöll förslaget")).toHaveCount(0);
  await expect(log).toContainText(/Kommentar om närvaron\s*Förslag: Närvarande måndag, tisdag och torsdag\..*\s*Accepterat/);
  await expect(log).toContainText(/Veckomål uppnått\s*Förslag: Delvis\s*Accepterat/);
  await expect(log).toContainText(/Nytt veckomål\s*Förslag: .+ · Sparat: Köra hela distributionsrundan själv på tisdag\s*Ändrat/);
  await expect(log).toContainText(/Hinder\s*Förslag: Språk\s*Avvisat/);
  await expect(page.getByText("Råtranskriptet raderades vid godkännandet", { exact: true })).toBeVisible();
  await expect(page.getByText("Ljudet raderades direkt efter transkriberingen", { exact: true })).toBeVisible();
  // Den godkända avstämningen: avvisat förslag är tomt och det ändrade värdet sparat
  await go(page, info, "/min-vecka");
  await go(page, info, href.replace(/^#/, ""));
  await expect(page.getByText(/^Godkänd 1 feb kl\. \d\d\.\d\d av Amira Haddad$/)).toBeVisible();
  await expect(main(page)).toContainText(/Nytt veckomål\s*Köra hela distributionsrundan själv på tisdag/);
  await expect(main(page)).toContainText(/Hinder\s*Inga/);
  await expect(main(page)).toContainText(/Fas\s*Fas 3 · Yrkesspecifika moment/);
  expect(errors).toEqual([]);
});

test("Veckoavstämning: AI-förslag från inklistrade anteckningar (Hodan)", async ({ page }, info) => {
  const errors = await open(page, info, `/avstamning/${SC.hodan}`, COACH);
  await btn(page, "Med AI-stöd").click();
  await btn(page, "Inklistrade anteckningar").click();
  // För kort text: felet vid fältet i stället för en avstängd knapp med hjälptext (Karims designregel) – inget tolkas.
  await page.locator("#ai-notes").fill("Sjuk.");
  await btn(page, "Tolka anteckningarna").click();
  await expect(page.locator("#ai-notes-error")).toHaveText(/Skriv minst 20 tecken\./);
  await expect(page.getByRole("group", { name: /^AI-förslag för / })).toHaveCount(0);
  await page.locator("#ai-notes").fill("Deltagaren var sjuk hela veckan och deltog inte i något. Ingen arbetsgivarkontakt.");
  await expect(page.locator("#ai-notes-error")).toHaveCount(0);
  await btn(page, "Tolka anteckningarna").click();
  await aiGroup(page, "veckomål uppnått").waitFor({ timeout: 5000 });
  await expect(aiGroup(page, "veckomål uppnått").getByTestId("ai-forslag-varde")).toHaveText("Nej");
  await expect(aiGroup(page, "veckomål uppnått")).toContainText("sjuk hela veckan");
  await expect(aiGroup(page, "arbetsgivarkontakter").getByTestId("ai-forslag-varde")).toHaveText(/^0\b/);
  await expect(aiGroup(page, "arbetsgivarkontakter")).toContainText("Ingen arbetsgivarkontakt");
  for (const f of ["nytt veckomål", "fas", "hinder"]) {
    await expect(aiGroup(page, f)).toContainText("Framgår inte");
    await expect(btn(aiGroup(page, f), "Acceptera")).toHaveCount(0);
  }
  await noBadText(page);
  await expect(aiGroup(page, "kommentar om närvaron")).toContainText("sjuk hela veckan");
  for (const f of ["kommentar om närvaron", "veckomål uppnått", "genomförda aktiviteter", "arbetsgivarkontakter", "anteckning"]) await btn(aiGroup(page, f), "Acceptera").click();
  await page.locator("#ci-nextgoal").fill("Komma tillbaka och gå igenom ansökningarna");
  await group(page, "Samlad status").getByRole("button", { name: /Gul/ }).click();
  await btn(page, "Godkänn mötesrapporten").click();
  await expect(page.getByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" })).toBeVisible();
  // Bara förslag med belägg loggas som AI-beslut – och de sparade värdena är förslagen (Nej, 0)
  await expect(main(page)).toContainText(/AI-förslag\s*5 \/ 0 \/ 0/i);
  const log = card(page, "Loggade AI-beslut");
  await expect(log.locator("div.font-bold")).toHaveText(["Kommentar om närvaron", "Veckomål uppnått", "Genomförda aktiviteter", "Arbetsgivarkontakter", "Anteckning"]);
  await expect(log).toContainText(/Veckomål uppnått\s*Förslag: Nej\s*Accepterat/);
  await expect(log).toContainText(/Arbetsgivarkontakter\s*Förslag: 0\s*Accepterat/);
  await expect(card(page, "Dataminimering")).toContainText("Inget ljud användes");
  expect(errors).toEqual([]);
});

// Röstinspelningen (docs/PLAN-ROST.md): prototypen simulerar inspelningen (sidan saknar mikrofon), appen spelar in med
// Chromiums falska mikrofon (test.use överst i filen). Transkriberingen går via ctx.ai (simulerad AI) – fasen nämns inte i
// samtalet ("Framgår inte").
test("Veckoavstämning: samtycke och inspelning (Elif)", async ({ page }, info) => {
  const errors = await open(page, info, `/avstamning/${SC.elif}`, COACH);
  await btn(page, "Med AI-stöd").click();
  await expect(page.getByText("Samtycke saknas")).toBeVisible();
  await expect(btn(page, "Deltagaren säger ja")).toBeDisabled();
  await page.locator("#cons-informed").check();
  await btn(page, "Deltagaren säger ja").click();
  await expect(page.getByText("Samtycke registrerat 1 feb 2027")).toBeVisible();
  await expect(page.getByText(/^Version v1\.0 \(2026-10-01\), informerad av Amira Haddad på [a-zåäö ]+\.$/)).toBeVisible();
  await btn(page, isDemo(info) ? "Simulera en inspelning" : "Starta inspelning").click();
  await expect(page.getByRole("timer").filter({ hasText: /^Spelar in \d\d:\d\d$/ })).toBeVisible();
  await btn(page, "Pausa").click();
  await expect(page.getByText(/^Inspelningen är pausad · \d\d:\d\d$/)).toBeVisible();
  await btn(page, "Fortsätt").click();
  await page.waitForTimeout(1200);
  await btn(page, "Stoppa och tolka").click();
  await expect(page.getByText("Transkriberar …")).toBeVisible();
  await page.getByText("Ljudet är raderat").waitFor({ timeout: 15_000 });
  await expect(page.getByRole("group", { name: /^AI-förslag för / })).toHaveCount(8);
  // AI-körningen är loggad och ljudet raderat direkt. Fasen framgår inte av samtalet – inget förslag att acceptera.
  // Leverantör och modell står inte i formuläret (bara i revisionsloggen); den simulerade AI:n märks med testmiljönotisen.
  await expect(page.getByRole("note").filter({ hasText: "Testmiljö: AI:n är simulerad" }).first()).toBeVisible();
  await expect(page.getByText("Simulerad AI (testdata)")).toHaveCount(0);
  await expect(page.getByText(/^måndag 1 feb 2027 kl\. \d\d\.\d\d – direkt efter transkriberingen$/)).toBeVisible();
  await expect(aiGroup(page, "fas")).toContainText("Framgår inte");
  for (const f of ["kommentar om närvaron", "veckomål uppnått", "nytt veckomål", "genomförda aktiviteter", "arbetsgivarkontakter", "hinder", "anteckning"]) await btn(aiGroup(page, f), "Acceptera").click();
  await group(page, "Samlad status").getByRole("button", { name: /Gul/ }).click();
  await btn(page, "Godkänn mötesrapporten").click();
  await expect(page.getByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" })).toBeVisible();
  await expect(main(page)).toContainText(/AI-förslag\s*7 \/ 0 \/ 0/i);
  await expect(main(page)).toContainText(/Samlad status\s*Gul/i);
  await expect(page.getByText("Ljudet raderades direkt efter transkriberingen", { exact: true })).toBeVisible();
  await expect(page.getByText("Råtranskriptet raderades vid godkännandet", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("Veckoavstämning: nekat samtycke; kollegans ärende öppnas (beslut 2026-10-09)", async ({ page }, info) => {
  const errors = await open(page, info, `/avstamning/${SC.yusuf}`, COACH);
  await btn(page, "Med AI-stöd").click();
  await expect(page.getByText(/Deltagaren sa nej/)).toBeVisible();
  await expect(btn(page, "Starta inspelning")).toHaveCount(0);
  // Efter ett nej frågar coachen inte igen (frivilligheten som layout, granskningen 2026-12-01): frågan ligger bakom en knapp som
  // bara används när deltagaren själv vill ändra sitt svar.
  await expect(btn(page, "Deltagaren säger ja")).toHaveCount(0);
  await expect(page.locator("#cons-informed")).toHaveCount(0);
  const change = btn(page, "Deltagaren vill ändra sitt svar");
  await expect(change).toHaveAttribute("aria-expanded", "false");
  await change.click();
  await expect(change).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("Läs upp eller ge informationen i skrift")).toBeVisible();
  await expect(page.locator("#cons-ask")).toBeFocused();
  await expect(btn(page, "Deltagaren säger ja")).toBeDisabled();
  // Stängs frågan börjar nästa gång från en tom kryssruta.
  await page.locator("#cons-informed").check();
  await change.click();
  await expect(btn(page, "Deltagaren säger ja")).toHaveCount(0);
  await change.click();
  await expect(page.locator("#cons-informed")).not.toBeChecked();
  // Eriks ärende: Amira når avstämningen (alla på Miljonbemanning arbetar i alla ärenden i avtalet).
  await go(page, info, `/avstamning/${SC.skyddad}`);
  await expect(page.getByText("Du saknar åtkomst till ärendet")).toHaveCount(0);
  await expect(page.getByText("Inte ditt ärende")).toHaveCount(0);
  await expect(page.getByText(/BOT-26-0120/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

// ================================================================ Månadsbedömning
test("Månadsbedömning januari: allt är ifyllt automatiskt från AI-utkasten – coachen går igenom, ändrar och godkänner (Nadia)", async ({ page }, info) => {
  // Karims beslut 2026-10-22 och 2026-12-02: progressionsnivå 0 "Automatiskt – inget belägg" där inget belägg finns, AI:s förslag 1–3
  // (bara med citat och källa) och AI:s observation ifyllda och märkta, samlad status från senaste godkända mötesrapporten och "Jag har
  // gått igenom bedömningen" före Godkänn.
  const errors = await open(page, info, `/manadsbedomning/${SC.nadia}?manad=2027-01`, COACH);
  await expect(page.getByRole("heading", { level: 1, name: "Månadsbedömning januari 2027" })).toBeVisible();
  await noBadText(page);
  // Ingen ruta som förklarar förifyllnaden och inget kort "Skala och statistik" (Karims designregel) – det automatiska är märkt
  // där det står, och tydlig/någon progression står som text och ikon i områdenas rubrikrad.
  await expect(main(page)).not.toContainText("Bedömningen är ifylld automatiskt");
  await expect(card(page, "Skala och statistik")).toHaveCount(0);
  await expect(page.getByTestId("progression-lage")).toContainText(/Tydlig progression: (ja|nej)\s*Någon progression: (ja|nej)/);
  const table = page.getByTestId("progressionsomraden");
  const selects = table.locator("select");
  await expect(selects).toHaveCount(10);
  await expect(table.getByText("Automatiskt – inget belägg").first()).toBeVisible();
  const suggestion = page.getByTestId("ai-nivaforslag").first();
  await expect(suggestion).toContainText(/AI-förslag: progressionsnivå [123] – /);
  await expect(suggestion).toContainText(/Källa: (Mötesrapport|Anteckning) \d+ \w+/);
  const rows = table.locator("tbody tr");
  // Nivån: AI:s förslag ifyllt och märkt där det finns ett citat, annars 0 automatiskt. Inget att godta – det är redan ifyllt.
  let filledLevels = 0;
  let firstFilled = -1;
  for (let i = 0; i < 10; i++) {
    const filled = (await rows.nth(i).getByTestId("omrade-lage").getByText("Ifyllt automatiskt från AI-utkastet – kontrollera").count()) > 0;
    if (filled) {
      filledLevels++;
      if (firstFilled < 0) firstFilled = i;
      await expect(selects.nth(i)).toHaveValue(/^[123]$/);
      await expect(rows.nth(i).getByTestId("ai-nivaforslag")).toBeVisible();
      await expect(btn(rows.nth(i), /^Godta/)).toHaveCount(0);
    } else await expect(selects.nth(i)).toHaveValue("0");
  }
  expect(filledLevels).toBeGreaterThan(0);
  // Granskningen: en nivå som AI-utkastet fyllt i räknas inte som "vald av dig", och skärmläsaren hör aldrig "godtaget" för den.
  const chosenText = page.getByText(/^\d+ av 10 valda av dig$/);
  const chosenBefore = Number((await chosenText.textContent())!.split(" ")[0]);
  expect(chosenBefore).toBeLessThanOrEqual(10 - filledLevels);
  await expect(rows.nth(firstFilled).getByTestId("ai-nivaforslag").getByRole("status")).toHaveText("");
  await expect(btn(page, /^Godta alla AI-förslag/)).toHaveCount(0);
  for (let i = 0; i < 10; i++) {
    if (!(await rows.nth(i).getByText("Inget AI-förslag").count())) continue;
    await expect(rows.nth(i).getByTestId("ai-nivaforslag")).toHaveCount(0);
    await expect(btn(rows.nth(i), "Använd utkastet")).toHaveCount(0);
  }
  await expect(main(page)).toContainText(/Från mötesrapporten \d+ \w+/);
  await expect(main(page).getByText(/^Ifyllt automatiskt/).first()).toBeVisible();
  // Karims beslut 2026-12-02: AI-utkastets observation är ifylld och märkt, med Källor (internt) under området – utkastet visas inte
  // en gång till i rutan AI-utkast.
  await expect(table.getByTestId("omrade-ai-ifyllt").first()).toContainText("Ifyllt automatiskt från AI-utkastet – kontrollera");
  await expect(table.getByTestId("omrade-kallor").first()).toContainText(/Källor\s*(Mötesrapport|Anteckning|Närvaroregistrering|Kartläggning)/);
  const filledRow = rows.filter({ has: page.getByTestId("omrade-ai-ifyllt") }).first();
  await expect(btn(filledRow, "Använd utkastet")).toHaveCount(0);
  // Godkänn är inte avstängd (paket 1, C10): utan kryss står felet vid kryssrutan och den får fokus.
  const approve = btn(page, "Godkänn bedömningen");
  await expect(approve).not.toHaveAttribute("aria-disabled", "true");
  await approve.click();
  const reviewed = page.getByRole("checkbox", { name: "Jag har gått igenom bedömningen" });
  await expect(reviewed).toBeFocused();
  await expect(reviewed).toHaveAttribute("aria-invalid", "true");
  await expect(main(page)).toContainText("Kryssa i att du har gått igenom bedömningen innan du godkänner.");
  // Kryssrutan och Godkänn ligger i en knapprad som följer med längst ned när man skrollar (som i mötet), klickytan minst 44 px.
  const bar = page.getByTestId("manad-knapprad");
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(bar).toBeInViewport();
  expect((await page.locator("label[for=cm-reviewed]").boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // Coachen ändrar en ifylld nivå: den blir coachens val och märkningen försvinner.
  const filledLevelRow = rows.nth(firstFilled);
  const filledSelect = filledLevelRow.locator("select");
  await filledSelect.selectOption((await filledSelect.inputValue()) === "1" ? "2" : "1");
  await expect(filledLevelRow.getByTestId("omrade-lage")).toHaveText("Ditt val");
  await expect(chosenText).toHaveText(`${chosenBefore + 1} av 10 valda av dig`);
  // Ett område som fortfarande är automatiskt: nivå 2 utan egen observation stoppas – den automatiska texten är inget belägg.
  let auto = -1;
  // (ett område utan AI-text – där AI-utkastet saknade belägg står den automatiska texten kvar)
  for (let i = 0; i < 10 && auto < 0; i++) {
    if ((await rows.nth(i).getByText("Automatiskt – inget belägg").count()) && (await rows.nth(i).locator("textarea").inputValue()) === "Ingen förändring noterad denna månad.") auto = i;
  }
  expect(auto).toBeGreaterThanOrEqual(0);
  await expect(rows.nth(auto).locator("textarea")).toHaveValue("Ingen förändring noterad denna månad.");
  await selects.nth(auto).selectOption("2");
  // Den automatiska texten är inget belägg: fältet töms när coachen väljer en nivå över 0.
  await expect(rows.nth(auto).locator("textarea")).toHaveValue("");
  await reviewed.check();
  await expect(main(page)).not.toContainText("Kryssa i att du har gått igenom bedömningen innan du godkänner.");
  await btn(page, "Godkänn bedömningen").click();
  await expect(page.getByText(/Skriv en konkret observation/).first()).toBeVisible();
  // Fokus på det som saknas: observationen (nivån är vald).
  await expect(rows.nth(auto).locator("textarea")).toBeFocused();
  await expect(btn(page, "Godkänn bedömningen")).toBeVisible(); // fortfarande utkast
  const levels = [2, 1, 2, 1, 2, 3, 2, 2, 1, 0];
  for (let i = 0; i < 10; i++) {
    await selects.nth(i).selectOption(String(levels[i]));
    if (levels[i] >= 1) {
      const use = btn(rows.nth(i), "Använd utkastet");
      if (await use.count()) await use.click();
      else if (["", "Ingen förändring noterad denna månad."].includes(await rows.nth(i).locator("textarea").inputValue())) {
        await rows.nth(i).locator("textarea").fill("Har tagit egna initiativ till nya arbetsuppgifter på praktiken.");
      }
    }
  }
  await group(page, "Samlad status").getByRole("button", { name: /Grön/ }).click();
  await page.locator("#cm-summary").fill("Nadia har tagit tydliga steg under januari och klarar allt fler moment på praktiken.");
  await btn(page, "Godkänn bedömningen").click();
  await expect(page.getByText("Bedömningen är godkänd", { exact: true })).toBeVisible();
  await expect(main(page)).toContainText("Rapportens status: granskad av coach.");
  await expect(main(page)).toContainText(/Förmåga att förstå och följa yrkesrelaterade instruktioner\s*3 – Uppnått delmål/);
  await expect(main(page)).toContainText(/Närvaro, punktlighet och rutiner\s*2 – Tydlig\s*Närvarande vid 9 av 9/);
  await expect(main(page)).toContainText("Grön – enligt plan");
  await expect(page.getByRole("link", { name: "Förhandsgranska månadsrapporten" })).toBeVisible();
  expect(errors).toEqual([]);
});

// ================================================================ Månadsbedömning: planen för nästa månad (Karims beslut 2026-12-02)
test("Månadsbedömning januari: planen för februari har bara Mål 1, Mål 2 och Planerade aktiviteter (Nadia)", async ({ page }, info) => {
  const errors = await open(page, info, `/manadsbedomning/${SC.nadia}?manad=2027-01`, COACH);
  await expect(page.getByRole("heading", { level: 1, name: "Månadsbedömning januari 2027" })).toBeVisible();
  const plan = card(page, "Plan för februari 2027");
  await expect(plan).toBeVisible();
  for (const id of ["#pl-g1", "#pl-g2", "#pl-act"]) await expect(plan.locator(id)).toBeVisible();
  // Planerad arbetsgivarkontakt, Planerad anpassning och Nästa möte med kommunen är borttagna.
  for (const id of ["#pl-emp", "#pl-adapt", "#pl-meet"]) await expect(page.locator(id)).toHaveCount(0);
  await expect(plan).not.toContainText(/arbetsgivarkontakt|anpassning|möte med kommunen/i);
  expect(errors).toEqual([]);
});

// ================================================================ Månadsbedömningen godkänns automatiskt (Karims beslut 2026-12-03)
// Testdatat: decembers bedömning för BOT-26-0145 (huvudcoach Amira) godkändes automatiskt den 3:e arbetsdagen i januari (7 januari 2027).
test("Månadsbedömning december: Godkänd automatiskt med datumet – på sidan, i deltagarkortets månadsunderlag och i tidslinjen (BOT-26-0145)", async ({ page }, info) => {
  const auto = "case-260145";
  const errors = await open(page, info, `/manadsbedomning/${auto}?manad=2026-12`, COACH);
  await expect(page.getByRole("heading", { level: 1, name: "Månadsbedömning december 2026" })).toBeVisible();
  await expect(main(page).getByText("Godkänd automatiskt 7 januari 2027", { exact: true })).toBeVisible();
  // En bedömning som coachen själv godkände visar coachens godkännande, inte "automatiskt".
  await go(page, info, `/manadsbedomning/${SC.nadia}?manad=2026-12`);
  await expect(page.getByRole("heading", { level: 1, name: "Månadsbedömning december 2026" })).toBeVisible();
  await expect(main(page)).not.toContainText("Godkänd automatiskt");
  // Deltagarkortets månadsunderlag (levererad månad): text och ikon.
  await go(page, info, `/arenden/${auto}?flik=manad&manad=2026-12`);
  await expect(main(page).getByText("Månadsbedömningen är godkänd automatiskt 7 januari 2027.", { exact: true })).toBeVisible();
  await noBadText(page);
  // Tidslinjen (januari 2027, då den godkändes).
  await go(page, info, `/arenden/${auto}?flik=tidslinje`);
  await expect(main(page).getByText(/Månadsbedömning december( 2026)? godkänd automatiskt/).first()).toBeVisible();
  expect(errors).toEqual([]);
});

// ================================================================ Månadsbedömning: anteckningar från månaden (rapporter steg 2)
test("Månadsbedömning januari: 'Lägg till i sammanfattningen' lägger in anteckningen, och den finns kvar efter sparning (Nadia)", async ({ page }, info) => {
  const errors = await open(page, info, `/manadsbedomning/${SC.nadia}?manad=2027-01`, COACH);
  await expect(page.getByRole("heading", { level: 1, name: "Månadsbedömning januari 2027" })).toBeVisible();
  await expect(card(page, "Anteckningar från januari")).toBeVisible();
  await expect(main(page)).not.toContainText("De kommer inte med i rapporten av sig själva.");
  // Etiketten säger vem som läser sammanfattningen (granskningen 2026-12-01) – anteckningarna når inte kommunen av sig själva.
  await expect(page.getByLabel("Sammanfattning i månadsrapporten till kommunen")).toHaveAttribute("id", "cm-summary");
  const note = "Handläggaren ringde och frågade om det planerade slutdatumet.";
  await expect(main(page)).toContainText(note);
  // Sammanfattningen är ifylld automatiskt (Karims beslut 2026-10-22) – anteckningen (hela texten, som börjar med note) läggs
  // till i ett eget stycke efter den.
  await expect(main(page)).toContainText(/\d+ av 4000 tecken/);
  await btn(page, "Lägg till i sammanfattningen").first().click();
  // Knappen byter till "Tillagd" utan att tappa fokus, och kvittensen läses upp.
  await expect(btn(page, "Tillagd i sammanfattningen")).toHaveAttribute("aria-disabled", "true");
  await expect(btn(page, "Tillagd i sammanfattningen")).toBeFocused();
  await expect(page.getByText("Anteckningen är tillagd i sammanfattningen.", { exact: false })).toBeVisible();
  await expect(page.locator("#cm-summary")).toHaveValue(new RegExp(`(^|\n\n)${note}`));
  await btn(page, "Spara utkast").click();
  await expect(page.getByText("Utkastet är sparat.")).toBeVisible();
  await page.reload();
  if (!isDemo(info)) await loaded(page);
  await expect(page.locator("#cm-summary")).toHaveValue(new RegExp(`(^|\n\n)${note}`));
  // Efter omladdning: texten finns i sammanfattningen – samma anteckning kan inte läggas in en gång till.
  await expect(btn(page, "Tillagd i sammanfattningen")).toHaveCount(1);
  await expect(btn(page, "Lägg till i sammanfattningen")).toHaveCount(2);
  expect(errors).toEqual([]);
});

// ================================================================ Kartläggning
test("Kartläggning: yrkesspår och nivå krävs och diagnoser stoppas (Amal)", async ({ page }, info) => {
  const errors = await open(page, info, `/kartlaggning/${SC.amal}`, COACH);
  await noBadText(page);
  await expect(page.getByText(/Fastnat i fas 1/)).toBeVisible();
  await btn(page, "Godkänn kartläggningen").click();
  // Felsammanfattningen överst får fokus och länkar till fälten – också yrkesspåret och nivån (paket 1, C7).
  const summary = page.locator("#ia-fel");
  await expect(summary).toBeFocused();
  await expect(summary).toContainText("Kartläggningen kan inte godkännas ännu");
  await expect(summary.getByRole("link", { name: "Välj yrkesspår." })).toBeVisible();
  await expect(summary.getByRole("link", { name: "Välj nivå innan du godkänner kartläggningen." })).toBeVisible();
  const box = await summary.boundingBox();
  expect(box!.y).toBeLessThan(400);
  await summary.getByRole("link", { name: "Välj yrkesspår." }).click();
  await expect(group(page, "Valt yrkesspår").getByRole("button").first()).toBeFocused();
  await expect(page.getByText("Välj yrkesspår.").first()).toBeVisible();
  await page.locator("#ia-adapt").fill("Har diagnosen ADHD");
  await expect(page.getByText("Det ser ut som en diagnos")).toBeVisible();
  await page.locator("#ia-adapt").fill("Behöver tydlig struktur och schema i förväg");
  await btn(group(page, "Valt yrkesspår"), "Individuellt spår").click();
  // Nivån krävs innan kartläggningen godkänns (Karims beslut 2026-10-22) – den väljs i kortet Nivå och yrkesområde.
  await btn(page, "Godkänn kartläggningen").click();
  await expect(page.getByText("Välj nivå innan du godkänner kartläggningen.").first()).toBeVisible();
  await expect(page.getByText("Kartläggningen är godkänd", { exact: true })).toHaveCount(0);
  const levels = card(page, "Nivå och yrkesområde");
  await btn(levels, "Nivå 1 – Långt från arbete").click();
  await expect(levels.locator("[data-grouping-status]")).toHaveText(/Sparat \d\d\.\d\d/);
  await btn(page, "Godkänn kartläggningen").click();
  await expect(page.getByText("Kartläggningen är godkänd", { exact: true })).toBeVisible();
  // Rutan överst får fokus – ingen kvittens täcker Spara ändringar.
  await expect(page.locator("#ia-godkand")).toBeFocused();
  await expect(main(page)).toContainText("L Övrigt · Individuellt spår");
  await expect(main(page)).toContainText("Godkänd 1 feb 2027");
  const saveBtn = btn(page, "Spara ändringar");
  await expect(saveBtn).toBeVisible();
  await saveBtn.scrollIntoViewIfNeeded();
  expect(await saveBtn.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  })).toBe(true);
  expect(errors).toEqual([]);
});

// ================================================================ Händelse och avslut
test("Händelse och avslut: bonusunderlag, verifierat resultat, slutrapport och puls (Hodan)", async ({ page }, info) => {
  const errors = await open(page, info, `/handelse/${SC.hodan}`, COACH);
  await noBadText(page);
  const events = card(page, "Registrerade händelser").locator("tbody tr");
  await expect(events).toHaveCount(2);
  await btn(group(page, "Typ av händelse"), "Arbete påbörjat").click();
  await expect(main(page).getByText("Möjligt underlag för progression och resultat", { exact: true })).toBeVisible();
  // Stegen är påslagna (Karims beslut 2026-11-04): kortet Progression och resultat (2026-11-11) leder till stegen på
  // deltagarkortet – ingen avstängd-bricka.
  await expect(page.getByText("Progression och resultat avstängt – modellen ej fastställd")).toHaveCount(0);
  await expect(card(page, "Progression och resultat").getByRole("link", { name: "Progression och resultat på deltagarkortet" })).toBeVisible();
  await btn(page, "Tumba Städ & Fastighet AB").click();
  await expect(page.locator("#ev-actor")).toHaveValue("Tumba Städ & Fastighet AB");
  await btn(group(page, "Verifiering"), "Anställningsbevis").click();
  await btn(page, "Bifoga fil").click();
  await expect(page.getByText("anstallningsbevis.pdf")).toBeVisible();
  // Filens sanna läge vid märket, samma ord som i avslutet (granskningen 2026-12-01).
  await expect(card(page, "Ny händelse").getByText(isDemo(info) ? "Simulerad fil." : "Filen laddas inte upp ännu.", { exact: true })).toBeVisible();
  await btn(page, "Registrera händelsen").click();
  await expect(events).toHaveCount(3);
  const row = events.filter({ hasText: "Arbete påbörjat" });
  await expect(row).toContainText("Tumba Städ & Fastighet AB");
  await expect(row).toContainText("Anställningsbevis");
  await expect(row).toContainText("Möjligt");
  await expect(main(page)).toContainText("1 händelse i ärendet är markerad som möjligt underlag för progression och resultat.");

  // Lägesväxlaren säger "Avslut" – "Avsluta insatsen" är bara den riktiga knappen i kortet.
  await btn(group(page, "Välj uppgift"), "Avslut").click();
  await expect(page.getByText("Ingen avslutsorsak vald.")).toBeVisible();
  await btn(group(page, "Avslutsorsak"), "Arbete").click();
  await expect(page.getByText("Resultat – preliminärt")).toBeVisible();
  await btn(group(page, "Finns verifiering"), "Ja, registrera nu").click();
  await btn(group(page, "Typ av verifiering"), "Anställningsbevis").click();
  await expect(page.getByText("Resultat – verifierat")).toBeVisible();
  await btn(card(page, "Avslut"), "Avsluta insatsen").click();
  // Resultatklassen står i bekräftelsen (förklaringskortet "Vid avslut" är borta – Karims designregel).
  await expect(page.getByRole("dialog")).toContainText("Räknas som: resultat – verifierat.");
  await expect(card(page, "Vid avslut")).toHaveCount(0);
  await btn(page.getByRole("dialog"), "Avsluta insatsen").click();
  await page.getByText("Insatsen är avslutad").first().waitFor({ timeout: 3000 });
  await expect(main(page)).toContainText("Arbete · 1 feb 2027. Resultatklass: resultat (verifierat).");
  await expect(page.getByRole("link", { name: "Öppna slutrapportutkastet" })).toBeVisible();
  // Puls & kvalitetsmätningen skickas inte vid avslut (Karims beslut 2026-11-25) – inget kort om den.
  await expect(card(page, "Pulsmätning vid avslut")).toHaveCount(0);
  await expect(card(page, "Utkast till slutrapport")).toContainText("Förslag 5 arbetsdagar – ej fastställt");
  await expect(group(page, "Välj uppgift")).toHaveCount(0);
  expect(errors).toEqual([]);
});

// ================================================================ Vyer utan ärende
test("Vyer utan ärende visar coachens deltagarlista", async ({ page }, info) => {
  const errors = await open(page, info, "/avstamning", COACH);
  for (const p of ["/avstamning", "/manadsbedomning", "/kartlaggning", "/handelse", "/handelse?lage=avslut"]) {
    await go(page, info, p);
    await expect(card(page, "Välj deltagare")).toBeVisible();
    await expect(card(page, "Välj deltagare").getByRole("listitem").or(card(page, "Välj deltagare").locator("a")).first()).toBeVisible();
  }
  await expect(page.getByRole("heading", { level: 1, name: "Avsluta insatsen" })).toBeVisible();
  await go(page, info, "/manadsbedomning");
  await expect(page.getByRole("heading", { level: 1, name: "Månadsbedömning januari 2027" })).toBeVisible();
  await expect(card(page, "Välj deltagare")).toContainText("Hodan Farah");
  expect(errors).toEqual([]);
});

// ================================================================ Meddelande från kommunen
test("Meddelande från kommunen syns i Min vecka och räknas som läst efteråt", async ({ page }, info) => {
  const errors = await open(page, info, `/portal/deltagare/${SC.nadia}?flik=meddelanden`, MARIA);
  // Meddelandet skrivs i kommunportalen (området kommun).
  const field = page.getByLabel("Nytt meddelande");
  await expect(field).toBeVisible({ timeout: 8000 });
  await field.fill("Tiden passar bra. Vi ses på torsdag.");
  await page.getByRole("button", { name: "Skicka meddelandet" }).click();
  await expect(page.getByText("Tiden passar bra. Vi ses på torsdag.").first()).toBeVisible();
  await switchUser(page, info, COACH, "/min-vecka");
  const msg = todo(page).filter({ hasText: "Svara kommunen" }).filter({ hasText: "BOT-26-0143" });
  await expect(msg).toContainText("Tiden passar bra");
  await expect(msg).toContainText("BOT-26-0143");
  await expect(msg).toContainText("från Maria Ekdahl");
  await msg.getByRole("button", { name: /^Läs och svara/ }).click();
  await expect.poll(() => currentPath(page, info)).toBe(`/arenden/${SC.nadia}?flik=meddelanden`);
  await go(page, info, "/min-vecka");
  await expect(todo(page).first()).toBeVisible();
  await expect(todo(page).filter({ hasText: "Svara kommunen" }).filter({ hasText: "BOT-26-0143" })).toHaveCount(0);
  await noBadText(page);
  expect(errors).toEqual([]);
});

// ================================================================ Mötet (beslut 2026-10-09): Spela in mötet från deltagarkortet
test("Deltagarkortet: Spela in mötet öppnar sidan MÖTE med inspelningsläget valt (Nadia)", async ({ page }, info) => {
  const errors = await open(page, info, `/arenden/${SC.nadia}`, COACH);
  const actions = page.getByRole("group", { name: "Åtgärder" });
  await expect(actions.getByRole("link", { name: "Nytt möte utan inspelning", exact: true })).toBeVisible();
  await actions.getByRole("link", { name: "Spela in mötet", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Möte" })).toBeVisible();
  expect(currentPath(page, info)).toBe(`/avstamning/${SC.nadia}?spela=1`);
  // AI-stöd med inspelning är förvalt – coachen trycker bara på inspelningsknappen. Bedömningsfälten är tomma tills coachen väljer.
  await expect(btn(page, "Med AI-stöd")).toHaveAttribute("aria-pressed", "true");
  const src = page.getByRole("group", { name: "Källa" });
  await expect(btn(src, "Spela in mötet")).toHaveAttribute("aria-pressed", "true");
  await expect(btn(page, isDemo(info) ? "Simulera en inspelning" : "Starta inspelning")).toBeVisible();
  await expect(main(page)).not.toContainText("Spela in mötet eller fyll i mötesrapporten själv.");
  // Yusuf har sagt nej till inspelning: huvudknappen är Nytt möte och ingen inspelningsknapp visas (kortet och fliken Möten).
  await go(page, info, `/arenden/${SC.yusuf}`);
  const yusuf = page.getByRole("group", { name: "Åtgärder" });
  await expect(yusuf.getByRole("link", { name: "Nytt möte", exact: true })).toBeVisible();
  await expect(yusuf.getByRole("link", { name: "Spela in mötet", exact: true })).toHaveCount(0);
  await expect(yusuf.getByRole("link", { name: "Nytt möte utan inspelning", exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: /^Möten/ }).click();
  await expect(page.getByRole("link", { name: "Spela in mötet", exact: true })).toHaveCount(0);
  await expect(card(page, /^Möten/).getByRole("link", { name: "Nytt möte", exact: true })).toHaveCount(1);
  await noBadText(page);
  expect(errors).toEqual([]);
});
