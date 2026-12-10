// Röstinspelningen (docs/PLAN-ROST.md): coachens inspelade avstämning, deltagarens länk, coachens granskning och länk,
// kommunens "Tala in" och AI-utkast till månadsbedömningen. Samma steg mot båda projekten:
//   demo  prototypen – mikrofon saknas (sidan är inte https), inspelningen simuleras ("Simulera en inspelning")
//   app   appen i minnesläge – riktig inspelning med Chromiums falska mikrofon, simulerad AI och ljud i minnet
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import fs from "node:fs";
import { allowLeaveWarnings, isDemo, open, openCardTab, switchPersona } from "./helpers";

const chromium = fs.existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined;
// Falsk mikrofon (ljudton) och automatiskt ja till mikrofonen – gäller appen på localhost.
test.use({
  launchOptions: { executablePath: chromium, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  permissions: ["microphone"],
});

const COACH = { userId: "u-amira", role: "coach" };
const MARIA = { userId: "k-maria", role: "kommun_handlaggare" };
const JOHAN = { userId: "u-johan", role: "avtalsansvarig" };
const KARIN = { userId: "u-karin", role: "chef" };
const DELTAGARE = { userId: "deltagare", role: "deltagare" };
const SC = { nadia: "case-260143", amal: "case-270012", skyddad: "case-260120" };
const DICTATION = /Deltagaren har arbetat på lager i två år|Deltagaren har läst svenska för invandrare|Jag vill boka ett uppföljningsmöte/;

const main = (page: Page) => page.locator("#main");
const btn = (scope: Page | Locator, name: string | RegExp) => scope.getByRole("button", { name, exact: typeof name === "string" }).first();
const card = (page: Page, title: string | RegExp) => page.locator("section").filter({ has: page.locator("h2", { hasText: title }) });
const aiGroup = (page: Page, field: string) => page.getByRole("group", { name: `AI-förslag för ${field}`, exact: true });
const relevant = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));

/** Deltagarkortet: röstmeddelandena ligger under fliken Meddelanden (sedan 2026-10-09) – fäll ut rutan ("Läs" eller "Visa"). */
async function openVoice(page: Page) {
  await openCardTab(page, "Meddelanden");
  await page.getByRole("group", { name: "Röstmeddelanden:" }).getByRole("button", { name: /^(Läs|Visa)$/ }).click();
}

async function go(page: Page, info: TestInfo, to: string) {
  if (isDemo(info)) await page.evaluate((p) => { window.location.hash = p; }, to);
  else await page.goto(to);
  await expect(main(page)).toBeVisible();
}
async function switchUser(page: Page, info: TestInfo, as: { userId: string; role: string }, to: string) {
  if (isDemo(info)) {
    await page.evaluate((a) => localStorage.setItem("miljonmatch-prototyp-v2-persona", JSON.stringify(a)), as);
    await page.evaluate((p) => { window.location.hash = p; }, to);
    await page.reload();
  } else {
    await switchPersona(page, as);
    await page.goto(to);
  }
  await expect(main(page)).toBeVisible();
}

/** Starta inspelningen: prototypen simulerar (ingen mikrofon), appen spelar in med den falska mikrofonen. */
async function startRecording(scope: Page | Locator, info: TestInfo, startLabel: string) {
  await btn(scope, isDemo(info) ? "Simulera en inspelning" : startLabel).click();
}

/**
 * Appen: svaret på återkallandet av samtycket hålls kvar tills testet släpper det – som när servern är upptagen. `held` uppfylls
 * när återkallandet har nått servern och svaret väntar.
 */
async function holdRevoke(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let reached!: () => void;
  const held = new Promise<void>((r) => (reached = r));
  await page.route("**/api/rpc", async (route) => {
    const body = route.request().postDataJSON() as { key?: string; input?: { value?: string } } | null;
    if (body?.key !== "arenden.consentSet" || body.input?.value !== "revoked") return route.fallback();
    const res = await route.fetch();
    reached();
    await gate;
    await route.fulfill({ response: res });
  });
  return { held, release };
}

test("coachen spelar in avstämningen: paus, stopp, transkribering, ljudet raderas och förslagen har belägg (Nadia)", async ({ page }, info) => {
  const errors = await open(page, info, `/avstamning/${SC.nadia}`, COACH);
  await btn(page, "Med AI-stöd").click();
  await expect(page.getByText(/^Samtycke registrerat/).first()).toBeVisible();
  const src = page.getByRole("group", { name: "Källa" });
  await expect(btn(src, "Spela in mötet")).toHaveAttribute("aria-pressed", "true");
  await expect(btn(src, "Ladda upp ljudfil")).toBeVisible();
  await expect(main(page)).toContainText("Högst 60 minuter.");
  // Prototypen: knappen Simulera en inspelning utan förklarande text (Karims designregel).
  if (isDemo(info)) await expect(btn(page, "Simulera en inspelning")).toBeVisible();
  else await expect(main(page)).not.toContainText("Simulera en inspelning");
  await startRecording(page, info, "Starta inspelning");
  const timer = page.getByRole("timer").filter({ hasText: /^Spelar in \d\d:\d\d$/ });
  await expect(timer).toBeVisible();
  // Källan kan inte bytas medan inspelningen pågår
  await expect(btn(src, "Teams-transkript")).toBeDisabled();
  await btn(page, "Pausa").click();
  await expect(page.getByText(/^Inspelningen är pausad · \d\d:\d\d$/)).toBeVisible();
  await btn(page, "Fortsätt").click();
  await expect(timer).toBeVisible();
  await page.waitForTimeout(1200);
  await btn(page, "Stoppa och tolka").click();
  await expect(page.getByText(/Laddar upp inspelningen|Transkriberar/).first()).toBeVisible();
  await page.getByText("Ljudet är raderat").waitFor({ timeout: 20_000 });
  await expect(page.getByRole("group", { name: /^AI-förslag för / })).toHaveCount(8);
  // Fasen nämns inte i samtalet: "Framgår inte" och inget förslag att acceptera. Samlad status föreslås aldrig.
  await expect(aiGroup(page, "fas")).toContainText("Framgår inte");
  await expect(btn(aiGroup(page, "fas"), "Acceptera")).toHaveCount(0);
  // Leverantör och modell står inte i formuläret (bara i revisionsloggen); den simulerade AI:n märks med testmiljönotisen.
  await expect(page.getByRole("note").filter({ hasText: "Testmiljö: AI:n är simulerad" }).first()).toBeVisible();
  await expect(page.getByText("Simulerad AI (testdata)")).toHaveCount(0);
  await expect(page.getByText(/^måndag 1 feb 2027 kl\. \d\d\.\d\d – direkt efter transkriberingen$/)).toBeVisible();
  for (const f of ["kommentar om närvaron", "veckomål uppnått", "nytt veckomål", "genomförda aktiviteter", "arbetsgivarkontakter", "hinder", "anteckning"]) await btn(aiGroup(page, f), "Acceptera").click();
  await page.getByRole("group", { name: "Samlad status", exact: true }).getByRole("button", { name: /Gul/ }).click();
  await btn(page, "Godkänn mötesrapporten").click();
  await expect(page.getByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" })).toBeVisible();
  await expect(main(page)).toContainText(/AI-förslag\s*7 \/ 0 \/ 0/i);
  await expect(page.getByText("Ljudet raderades direkt efter transkriberingen", { exact: true })).toBeVisible();
  await expect(page.getByText("Råtranskriptet raderades vid godkännandet", { exact: true })).toBeVisible();
  expect(relevant(errors)).toEqual([]);
});

test("utan samtycke spelas inget in – samtycket registreras i rutan (Elif)", async ({ page }, info) => {
  const revoke = isDemo(info) ? null : await holdRevoke(page);
  const errors = await open(page, info, "/avstamning/case-270003", COACH);
  await btn(page, "Med AI-stöd").click();
  await expect(page.getByText("Samtycke saknas")).toBeVisible();
  // Ingen förklarande mening med länk (Karims designregel) – samtycket registreras i rutan.
  await expect(main(page).getByRole("link", { name: "deltagarkortet" })).toHaveCount(0);
  await expect(btn(page, "Deltagaren säger ja")).toBeVisible();
  await expect(btn(page, "Starta inspelning")).toHaveCount(0);
  await expect(btn(page, "Simulera en inspelning")).toHaveCount(0);
  // Ja, sedan återkallat i samma besök: frågan ligger bakom "Deltagaren vill ändra sitt svar" och börjar från en tom kryssruta
  // (frivilligheten som layout, granskningen 2026-12-01).
  await page.locator("#cons-informed").check();
  await btn(page, "Deltagaren säger ja").click();
  await btn(page, "Deltagaren återkallar").click();
  // Tills svaret har kommit är knappen upptagen och valet av indatasätt låst: sidan byter till Manuellt när svaret kommer, och
  // det sena bytet får aldrig skriva över ett val som coachen gör under väntan (kapplöpningen i E2E 2026-12-09).
  if (revoke) {
    await revoke.held;
    await expect(btn(page, "Deltagaren återkallar")).toHaveAttribute("aria-busy", "true");
    await expect(btn(page, "Med AI-stöd")).toHaveAttribute("aria-disabled", "true");
    revoke.release();
  }
  await btn(page, "Med AI-stöd").click();
  await expect(page.getByText("Deltagaren har återkallat sitt samtycke.")).toBeVisible();
  await expect(btn(page, "Deltagaren säger ja")).toHaveCount(0);
  await btn(page, "Deltagaren vill ändra sitt svar").click();
  await expect(page.locator("#cons-informed")).not.toBeChecked();
  await expect(btn(page, "Deltagaren säger ja")).toBeDisabled();
  expect(relevant(errors)).toEqual([]);
});

test("deltagaren spelar in via länken: språk, samtycke, inspelning och kvitto – coachen granskar texten", async ({ page }, info) => {
  const errors = await open(page, info, "/rost", DELTAGARE);
  const phone = page.locator(".rost-phone");
  // Exempellänken har arabiska som förval
  await expect(phone).toHaveAttribute("dir", "rtl");
  await expect(main(page)).toContainText("Översättning – granskas av människa");
  await btn(phone, "Soomaali").click();
  await expect(phone).toHaveAttribute("lang", "so");
  await btn(phone, "Svenska").click();
  await expect(phone).toContainText("Berätta för din coach");
  await expect(phone).toContainText("Du kan prata i högst 5 minuter.");
  await expect(phone).toContainText("Länken gäller i 7 dagar och kan bara användas en gång.");
  await expect(phone).toContainText("Ljudet raderas direkt efter det.");
  // Samtycket först
  await expect(btn(phone, "Börja spela in")).toBeDisabled();
  await expect(phone).toContainText("Kryssa i rutan ovan för att kunna spela in.");
  await page.locator("#rost-consent").check();
  await expect(btn(phone, "Börja spela in")).toBeEnabled();
  await startRecording(phone, info, "Börja spela in");
  await expect(phone.getByRole("timer")).toContainText(/^Spelar in \d\d:\d\d$/);
  await page.waitForTimeout(isDemo(info) ? 1200 : 4000);
  await btn(phone, "Klar").click();
  await expect(phone).toContainText("Din inspelning är klar");
  if (!isDemo(info)) await expect(phone.locator("audio")).toHaveCount(1);
  await btn(phone, "Skicka till min coach").click();
  await expect(phone).toContainText("Tack! Ditt meddelande är skickat.", { timeout: 20_000 });
  await expect(phone).toContainText("Din coach läser det. Ljudet är raderat.");
  // Länken fungerar en gång
  await page.reload();
  await expect(phone).toContainText("Länken är redan använd");
  await expect(btn(phone, "Börja spela in")).toHaveCount(0);

  // Coachen: nytt röstmeddelande på Min vecka och i deltagarkortet
  await switchUser(page, info, COACH, "/min-vecka");
  // Paket 2: röstmeddelandena står i coachens lista Att göra i dag (inget eget kort).
  const inbox = main(page).getByRole("list", { name: "Att göra i dag", exact: true });
  await expect(inbox).toContainText("Amal Hassan");
  await expect(inbox).toContainText("Nadia Warsame");
  await expect(inbox).toContainText("talat på somaliska, AI-översättning");
  await go(page, info, `/arenden/${SC.amal}`);
  await openVoice(page);
  const voice = card(page, "Deltagarens röstmeddelanden");
  await expect(voice).toContainText("Nytt – att granska");
  await expect(voice).toContainText("AI-transkribering");
  // Testmiljön: AI:n är simulerad och märks så (synpunkt #8, beslut 2026-10-07).
  await expect(voice).toContainText("Testmiljö: AI:n är simulerad – texten är påhittad och inte det deltagaren sa.");
  await expect(voice).toContainText(/Samtycke i länken 1 feb kl\. \d\d\.\d\d, textversion röst-v1\.0 \(2026-09-30\)\./);
  await btn(voice, "Markera som granskat").click();
  await expect(voice).toContainText("Granskat 1 feb av Amira Haddad");
  expect(relevant(errors)).toEqual([]);
});

test("coachen skickar inspelningslänk utan personuppgifter och granskar Nadias meddelande på somaliska", async ({ page }, info) => {
  const errors = await open(page, info, `/arenden/${SC.nadia}`, COACH);
  await openVoice(page);
  const voice = card(page, "Deltagarens röstmeddelanden");
  await expect(voice).toContainText("Praktiken har börjat bra");
  await expect(voice).toContainText("AI-översättning");
  await expect(voice).toContainText("Talat på somaliska");
  await expect(voice).toContainText(/Senaste länk: 28 jan kl\. 15\.10 med SMS på somaliska/);
  await btn(voice, "Visa originaltexten (somaliska)").click();
  await expect(voice.locator('blockquote[lang="so"]')).toContainText("Tababarka shaqadu");
  await btn(voice, "Skicka inspelningslänk till deltagaren").click();
  const dialog = page.getByRole("dialog", { name: "Skicka inspelningslänk" });
  await expect(dialog).toContainText("SMS till deltagarens telefonnummer");
  await expect(dialog).toContainText("Länken gäller");
  await expect(dialog).toContainText("Inga – inget namn och inget ärendenummer");
  await expect(dialog.locator("#vl-lang")).toHaveValue("so");
  await btn(dialog, "Skicka länken").click();
  await expect(page.getByText(/^Länken är skickad med SMS\. Den gäller till /)).toBeVisible();
  await expect(voice).toContainText("Inte använd ännu");
  if (isDemo(info)) await expect(voice.getByRole("button", { name: "Öppna länken som deltagaren" })).toBeVisible();
  // Använd texten som underlag i avstämningen
  await voice.getByRole("link", { name: "Använd i mötet" }).click();
  await expect(main(page)).toContainText("Deltagarens röstmeddelanden – underlag");
  await btn(page, "Lägg till i anteckningen").click();
  await expect(page.locator("#ci-note")).toHaveValue(/^Deltagarens röstmeddelande 28 jan: Hej, det är jag\./);

  // Ärendet som var skyddat är ett vanligt ärende sedan 2026-10-07 (skyddet borttaget ur appen, spärren vilande): länken kan
  // skickas som till alla andra. Avstämningen sparas inte – sidan lämnas med text i anteckningen, och webbläsaren varnar.
  allowLeaveWarnings(page);
  await switchUser(page, info, JOHAN, `/arenden/${SC.skyddad}`);
  await openVoice(page);
  const prot = card(page, "Deltagarens röstmeddelanden");
  await expect(prot).not.toContainText("skyddade personuppgifter");
  await expect(btn(prot, "Skicka inspelningslänk till deltagaren")).toHaveCount(1);
  expect(relevant(errors)).toEqual([]);
});

test("kommunen talar in ett meddelande och beställningens bakgrund – inget ljud sparas", async ({ page }, info) => {
  const errors = await open(page, info, `/portal/deltagare/${SC.nadia}?flik=meddelanden`, MARIA);
  await btn(page, "Tala in").click();
  const tala = page.getByRole("region", { name: "Tala in" });
  // Rutan säger bara att inget ljud sparas (CLAUDE.md punkt 7) – ingen förklaring av knappen (Karims designregel 2026-11-27).
  await expect(tala).toContainText("Inget ljud sparas.");
  await expect(tala).not.toContainText("Tala in i stället för att skriva");
  // Längsta tiden står i tidtagningen ("Spelar in 00:01 av 05:00"), inte som en rad bredvid knappen.
  await expect(tala).not.toContainText("högst");
  await startRecording(tala, info, "Börja tala in");
  await expect(tala.getByRole("timer")).toBeVisible();
  await expect(tala.getByRole("timer")).toContainText(/^Spelar in \d\d:\d\d av \d\d:00$/);
  await page.waitForTimeout(isDemo(info) ? 1000 : 4000);
  await btn(tala, "Klar").click();
  await expect(page.locator("#kom-msg")).toHaveValue(DICTATION, { timeout: 20_000 });
  await expect(main(page)).toContainText("Texten står nu i fältet. Läs den och rätta det som blev fel innan du skickar.");
  // Testmiljön: AI:n är simulerad och märks så (synpunkt #8 "Tal till text fungerar ej", beslut 2026-10-07).
  await expect(main(page).getByRole("note").first()).toContainText("Testmiljö: AI:n är simulerad – texten är påhittad och inte det du sa.");
  await page.locator("#kom-msg").fill(`${await page.locator("#kom-msg").inputValue()} (rättat)`);
  await btn(page, "Skicka meddelandet").click();
  await expect(page.getByRole("log", { name: "Meddelanden" })).toContainText("(rättat)");

  // Ny beställning: Tala in vid bakgrunden (steg 3)
  await go(page, info, "/portal/bestall");
  await page.fill("#kom-o-start", "2027-02-15");
  await page.getByRole("group", { name: "Omfattning" }).getByRole("button", { name: "6 månader" }).click();
  await btn(page, /^Nästa/).click();
  await page.fill("#kom-o-fn", "Samira");
  await page.fill("#kom-o-ln", "Testsson");
  await page.fill("#kom-o-pnr", "19880412-3456");
  await page.fill("#kom-o-dphone", "070-000 11 22");
  await page.selectOption("#kom-o-area", "G");
  await page.selectOption("#kom-o-district", "fittja");
  await btn(page, /^Nästa/).click();
  await expect(main(page).getByRole("heading", { level: 2, name: "Bakgrundsinformation om deltagaren" })).toHaveCount(1);
  await page.fill("#kom-o-bg", "Har arbetat på lager.");
  await btn(page, "Tala in").click();
  const tala2 = page.getByRole("region", { name: "Tala in" });
  await startRecording(tala2, info, "Börja tala in");
  await page.waitForTimeout(isDemo(info) ? 1000 : 4000);
  await btn(tala2, "Klar").click();
  await expect(page.locator("#kom-o-bg")).toHaveValue(/^Har arbetat på lager\. \S/, { timeout: 20_000 });
  await expect(main(page).getByRole("note").first()).toContainText("Testmiljö: AI:n är simulerad – texten är påhittad och inte det du sa.");
  // Sidan lämnas med ett påbörjat formulär (webbläsaren varnar, som den ska).
  allowLeaveWarnings(page);
  expect(relevant(errors)).toEqual([]);
});

// CLAUDE.md punkt 5 "AI fyller i – människan godkänner" (Karims beslut 2026-12-02: "Ja, text och nivå") som coachen ser den.
test("månadsbedömningen: AI fyller i text och nivå – nivån bara med citat ur mötesrapport eller anteckning, aldrig över coachens val, coachen godkänner", async ({ page }, info) => {
  const url = `/manadsbedomning/${SC.nadia}?manad=2027-01`;
  const errors = await open(page, info, url, COACH);
  const AI_MARK = "Ifyllt automatiskt från AI-utkastet – kontrollera";
  // Kortet har bara knappen och läget – stycket om underlaget är borta (Karims designregel; reglerna gäller i servern).
  const draft = card(page, "AI-utkast");
  await expect(draft).not.toContainText("aldrig råtranskript");
  const table = page.getByTestId("progressionsomraden");
  const rows = table.locator("tbody tr");
  const isFilled = async (i: number) => (await rows.nth(i).getByTestId("omrade-lage").getByText(AI_MARK).count()) > 0;
  // Nivån 1–3 bara där ett kontrollerat citat ur en mötesrapport eller anteckning finns (märkt och med källan) – aldrig ur
  // kartläggningen; annars den automatiska 0:an. Källorna för texten står under området (internt).
  const checkLevels = async () => {
    const filled: number[] = [];
    for (let i = 0; i < 10; i++) {
      const value = await rows.nth(i).locator("select").inputValue();
      if (await isFilled(i)) {
        filled.push(i);
        expect(value).toMatch(/^[123]$/);
        const ev = rows.nth(i).getByTestId("ai-nivaforslag");
        await expect(ev).toContainText(/Källa: (Mötesrapport|Anteckning) \d+ \w+/);
        await expect(ev).not.toContainText("Kartläggning");
      } else if (!(await rows.nth(i).getByTestId("omrade-lage").getByText("Ditt val", { exact: true }).count())) expect(value).toBe("0");
    }
    return filled;
  };
  const filled = await checkLevels();
  expect(filled.length).toBeGreaterThan(0);
  await expect(table.getByTestId("omrade-kallor").first()).toContainText("Närvaroregistrering");
  // Samlad status kommer från coachens mötesrapport – aldrig från AI.
  await expect(main(page)).toContainText(/Från mötesrapporten \d+ \w+/);

  // Coachen väljer en annan nivå i ett ifyllt område och skriver egen text i ett annat ifyllt område, och sparar.
  const lvl = filled[0];
  const chosen = (await rows.nth(lvl).locator("select").inputValue()) === "1" ? "2" : "1";
  await rows.nth(lvl).locator("select").selectOption(chosen);
  await expect(rows.nth(lvl).getByTestId("omrade-lage")).toHaveText("Ditt val");
  let txt = -1;
  for (let i = 9; i >= 0 && txt < 0; i--) if (i !== lvl && (await rows.nth(i).getByTestId("omrade-ai-ifyllt").count())) txt = i;
  expect(txt).toBeGreaterThanOrEqual(0);
  const OWN = "Coachens egen observation om januari.";
  await rows.nth(txt).locator("textarea").fill(OWN);
  await expect(rows.nth(txt).getByTestId("omrade-ai-ifyllt")).toHaveCount(0);
  await btn(page, "Spara utkast").click();
  await expect(page.getByText("Utkastet är sparat.").first()).toBeVisible();

  // Ett nytt AI-utkast skriver aldrig över det coachen valt eller skrivit – också efter att sidan laddats om (serverns värden).
  // Testdatat har redan AI-utkast i områdena – då säger knappen "Skapa nytt AI-utkast" redan från början (fynd B24).
  await btn(draft, /^Skapa (nytt )?AI-utkast/).click();
  await expect(page.getByText(/^AI-utkasten är ifyllda\. |^AI skriver utkasten/).first()).toBeVisible({ timeout: 20_000 });
  await expect(draft).toContainText(/Skapade 1 feb kl\. \d\d\.\d\d/, { timeout: 20_000 });
  await expect(btn(draft, "Skapa nytt AI-utkast")).toBeVisible();
  await page.reload();
  await expect(rows.nth(lvl).locator("select")).toHaveValue(chosen);
  await expect(rows.nth(lvl).getByTestId("omrade-lage")).toHaveText("Ditt val");
  await expect(rows.nth(txt).locator("textarea")).toHaveValue(OWN);
  await expect(rows.nth(txt).getByTestId("omrade-ai-ifyllt")).toHaveCount(0);
  expect((await checkLevels()).includes(lvl)).toBe(false);

  // Formuläret utan osparade ändringar följer servern: en observation som coachen tömt fylls i av nästa AI-utkast och syns direkt
  // (utan omladdning), och nästa sparning går igenom (ingen "ändrats i en annan flik").
  let emp = -1;
  for (let i = 0; i < 10 && emp < 0; i++) {
    if (i !== lvl && i !== txt && (await rows.nth(i).getByTestId("omrade-ai-ifyllt").count()) && (await rows.nth(i).locator("select").inputValue()) === "0") emp = i;
  }
  expect(emp).toBeGreaterThanOrEqual(0);
  const aiText = await rows.nth(emp).locator("textarea").inputValue();
  expect(aiText.length).toBeGreaterThan(0);
  await rows.nth(emp).locator("textarea").fill("");
  await btn(page, "Spara utkast").click();
  await expect(page.getByText("Utkastet är sparat.").first()).toBeVisible();
  // Granskningen efter beslutet (fynd 5): coachen har kryssat "Jag har gått igenom bedömningen" – när AI-utkastet fyller i något nytt
  // gäller inte genomgången längre och krysset tas bort, så att Godkänn kräver en ny genomgång.
  const reviewed = page.getByRole("checkbox", { name: "Jag har gått igenom bedömningen" });
  await reviewed.check();
  await expect(reviewed).toBeChecked();
  await btn(draft, "Skapa nytt AI-utkast").click();
  await expect(page.getByText(/^AI-utkasten är ifyllda\. |^AI skriver utkasten/).first()).toBeVisible({ timeout: 20_000 });
  await expect(rows.nth(emp).locator("textarea")).toHaveValue(aiText, { timeout: 20_000 });
  await expect(rows.nth(emp).getByTestId("omrade-ai-ifyllt")).toHaveCount(1);
  await expect(reviewed).not.toBeChecked();
  // Coachens egen sparning tar inte bort krysset.
  await reviewed.check();
  await rows.nth(emp).locator("textarea").fill(`${aiText} Coachen har lagt till en mening.`);
  await btn(page, "Spara utkast").click();
  await expect(page.getByText(/ändrats i en annan flik/)).toHaveCount(0);
  await expect(page.getByText("Utkastet är sparat.").first()).toBeVisible();
  await expect(reviewed).toBeChecked();
  await page.reload();
  await expect(rows.nth(emp).locator("textarea")).toHaveValue(`${aiText} Coachen har lagt till en mening.`);

  // AI godkänner aldrig: Godkänn utan "Jag har gått igenom bedömningen" stoppas vid kryssrutan.
  await btn(page, "Godkänn bedömningen").click();
  await expect(page.getByRole("checkbox", { name: "Jag har gått igenom bedömningen" })).toHaveAttribute("aria-invalid", "true");
  await expect(main(page)).toContainText("Kryssa i att du har gått igenom bedömningen innan du godkänner.");
  await expect(page.getByText("Bedömningen är godkänd", { exact: true })).toHaveCount(0);

  // Utan samtycke till AI fylls ingenting i (Yusuf har sagt nej).
  await go(page, info, "/manadsbedomning/case-260148?manad=2027-01");
  await expect(main(page)).toContainText("AI-stöd används inte – deltagaren har inte samtyckt.");
  await expect(main(page).getByText(AI_MARK)).toHaveCount(0);
  await expect(btn(page, /^Skapa (nytt )?AI-utkast/)).toHaveCount(0);
  // En godkänd månad (Nadias december) är låst – inget AI-utkast och ingenting ifyllt.
  await go(page, info, `/manadsbedomning/${SC.nadia}?manad=2026-12`);
  await expect(main(page)).toContainText(/Godkänd \d+ \w+/);
  await expect(btn(page, /^Skapa (nytt )?AI-utkast/)).toHaveCount(0);
  await expect(main(page).getByText(AI_MARK)).toHaveCount(0);
  expect(relevant(errors)).toEqual([]);
});

// Samordnarens beslut 2026-12-03: ett AI-utkast som hänvisar till underlaget fylls aldrig i och skrivs aldrig om – det står kvar som
// förslag, exakt som AI skrev det, med märket "Inte ifyllt automatiskt – kontrollera" tills coachen ändrat texten.
test("månadsbedömningen: ett AI-utkast som hänvisar till underlaget fylls inte i – texten står kvar exakt och märkt tills coachen ändrar den", async ({ page }, info) => {
  const url = `/manadsbedomning/${SC.nadia}?manad=2027-01`;
  // Hjälpsidan skickar inga kommandon – anteckningen läggs i kommandologgen innan sidan med bedömningen öppnas.
  const errors = await open(page, info, "/hjalp", COACH);
  // En anteckning vars första mening hänvisar till en mötesrapport: den simulerade AI:n tar med den i sammanfattningen.
  const REF = "Enligt avstämningen den 15 januari har deltagaren sökt tre jobb inom lager.";
  const note = { caseId: SC.nadia, occurredOn: "2027-01-31", kind: "practical", audience: "team", body: `${REF} Hen ringde också en arbetsgivare.` };
  if (isDemo(info)) {
    await page.evaluate(({ input, actor }) => {
      const key = "miljonmatch-prototyp-v2-logg";
      const log = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown[];
      log.push({ key: "arenden.noteSave", input, actor });
      localStorage.setItem(key, JSON.stringify(log));
    }, { input: note, actor: { ...COACH, contractIds: ["c-bot"], customerUnit: null } });
    // Omladdningen spelar upp loggen (anteckningen finns) – sedan till bedömningen utan ny omladdning.
    await page.reload();
    await expect(main(page)).toBeVisible();
    await go(page, info, url);
  } else {
    const res = await page.request.post("/api/rpc", { data: { kind: "command", key: "arenden.noteSave", input: note } });
    expect(res.ok()).toBeTruthy();
    await page.goto(url);
  }
  await expect(page.getByRole("heading", { level: 1, name: "Månadsbedömning januari 2027" })).toBeVisible();
  await expect(main(page)).toContainText(REF);
  const draft = card(page, "AI-utkast");
  await btn(draft, /^Skapa (nytt )?AI-utkast/).click();
  await expect(page.getByText(/^AI-utkasten är ifyllda\. |^AI skriver utkasten/).first()).toBeVisible({ timeout: 20_000 });
  const sumCard = card(page, "Samlad status och sammanfattning");
  const summary = sumCard.getByRole("textbox", { name: "Sammanfattning i månadsrapporten till kommunen" });
  // Förslaget står i rutan AI-utkast exakt som AI skrev det, märkt – sammanfattningen är inte ifylld med det.
  await expect(sumCard.getByTestId("ai-kontrollera")).toHaveCount(1, { timeout: 20_000 });
  await expect(sumCard.getByTestId("ai-kontrollera")).toHaveText("Inte ifyllt automatiskt – kontrollera");
  await expect(sumCard).toContainText(REF);
  await expect(summary).not.toHaveValue(new RegExp(REF.slice(0, 20)));
  await expect(sumCard.getByText("Ifyllt automatiskt från AI-utkastet – kontrollera")).toHaveCount(0);
  // Coachen tar utkastet: märket står kvar under fältet tills texten ändrats.
  await btn(sumCard, "Använd utkastet").click();
  await expect(summary).toHaveValue(new RegExp(REF.replace(/[.]/g, "\\.")));
  await expect(sumCard.getByTestId("ai-kontrollera")).toHaveCount(1);
  await expect(btn(sumCard, "Använd utkastet")).toHaveCount(0);
  const own = (await summary.inputValue()).replace(REF, "Deltagaren har sökt tre jobb inom lager.");
  await summary.fill(own);
  // Ändrad text: märket under fältet är borta – förslaget står åter i rutan AI-utkast (med sitt märke), oförändrat.
  await expect(btn(sumCard, "Använd utkastet")).toBeVisible();
  await expect(sumCard.getByTestId("ai-kontrollera")).toHaveCount(1);
  await expect(sumCard).toContainText(REF);
  await expect(summary).toHaveValue(own);
  expect(relevant(errors)).toEqual([]);
});

/** Rader i kortets revisionslogg (chefens flik Historik) med en viss text av en viss person. */
async function logRows(page: Page, text: string, who = "Amira Haddad"): Promise<number> {
  const table = page.getByRole("table", { name: "Revisionslogg" });
  await expect(table).toBeVisible();
  const more = page.getByRole("button", { name: "Visa alla" });
  if (await more.count()) await more.click();
  return table.locator("tbody tr").filter({ hasText: text }).filter({ hasText: who }).count();
}

test("visningen av röstmeddelanden loggas när texten fälls ut – inte när kortet laddas – och kortets öppning loggas en gång per besök", async ({ page }, info) => {
  const errors = await open(page, info, `/arenden/${SC.nadia}`, COACH);
  // Kortet laddat, två flikbyten – texten inte utfälld: ingen visning loggad. Öppningen loggad en gång.
  await openCardTab(page, "Tidslinje");
  await page.getByRole("tab", { name: /^Närvaro/ }).click();
  await expect(main(page)).toContainText("Närvaro");
  await switchUser(page, info, KARIN, `/arenden/${SC.nadia}?flik=historik`);
  expect(await logRows(page, "Visade röstmeddelanden")).toBe(0);
  const opened0 = await logRows(page, "Öppnade deltagarkortet");
  expect(opened0).toBe(1);

  // Läs → Dölj → Läs: två utfällningar = två visningar.
  await switchUser(page, info, COACH, `/arenden/${SC.nadia}`);
  await openCardTab(page, "Meddelanden");
  const group = page.getByRole("group", { name: "Röstmeddelanden:" });
  await btn(group, "Läs").click();
  await expect(card(page, "Deltagarens röstmeddelanden")).toContainText("Praktiken har börjat bra");
  await btn(group, "Dölj").click();
  await expect(card(page, "Deltagarens röstmeddelanden")).toHaveCount(0);
  await btn(group, "Läs").click();
  await expect(card(page, "Deltagarens röstmeddelanden")).toContainText("Praktiken har börjat bra");
  await switchUser(page, info, KARIN, `/arenden/${SC.nadia}?flik=historik`);
  expect(await logRows(page, "Visade röstmeddelanden")).toBe(2);
  expect(await logRows(page, "Öppnade deltagarkortet")).toBe(opened0 + 1);

  // Min vecka → "Läs röstmeddelandet" (?visa=rost): utfälld från början = en visning.
  await switchUser(page, info, COACH, "/min-vecka");
  await main(page).getByRole("list", { name: "Att göra i dag", exact: true }).getByRole("link", { name: /^Läs röstmeddelandet/ }).first().click();
  await expect(card(page, "Deltagarens röstmeddelanden")).toContainText("Praktiken har börjat bra");
  // Nytt sidbesök på kortet: Min vecka och tillbaka → öppningen loggas igen (en gång per besök, inte per session), och
  // eftersom Tillbaka leder till ?visa=rost fälls texten ut igen = en ny visning av transkriptet (loggas).
  await page.locator("aside nav").getByRole("link", { name: /^Min vecka/ }).click();
  await expect(main(page).getByRole("heading", { level: 1 })).toContainText("Min vecka");
  await page.goBack();
  await expect(card(page, "Deltagarens röstmeddelanden")).toContainText("Praktiken har börjat bra");
  await switchUser(page, info, KARIN, `/arenden/${SC.nadia}?flik=historik`);
  expect(await logRows(page, "Visade röstmeddelanden")).toBe(4);
  expect(await logRows(page, "Öppnade deltagarkortet")).toBe(opened0 + 3);

  // Avstämningen visar texten direkt som underlag: en visning per besök, inte en per omrendering.
  await switchUser(page, info, COACH, `/avstamning/${SC.nadia}`);
  await expect(main(page)).toContainText("Deltagarens röstmeddelanden – underlag");
  // Sidan ritas om flera gånger medan frågorna kommer in – fortfarande en visning.
  await page.waitForTimeout(500);
  await switchUser(page, info, KARIN, `/arenden/${SC.nadia}?flik=historik`);
  expect(await logRows(page, "Visade röstmeddelanden")).toBe(5);
  expect(relevant(errors)).toEqual([]);
});
