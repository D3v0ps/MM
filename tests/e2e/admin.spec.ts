// Interaktionstest för området admin (/admin/avtal, /admin/anvandare, /admin/integrationer, /admin/mallar, /admin/logg).
// Port av den gamla prototypens prototyp/tools/test-admin.mjs (stegen för admin.*). Pulsmätningen och arbetsgivarregistret
// finns i puls.spec.ts och praktik.spec.ts. Varje test börjar med nollställda testdata; data läses via skärmen.
// Det som prototypen kontrollerade i sitt interna tillstånd (MM.store) kontrolleras här i vyerna (t.ex. revisionsloggen).
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { isDemo, loaded, open, switchPersona } from "./helpers";

type Who = { userId: string; role: string };
const ROBIN: Who = { userId: "u-robin", role: "admin" };
const JOHAN: Who = { userId: "u-johan", role: "avtalsansvarig" };
const SARA: Who = { userId: "u-sara", role: "samordnare" };
const KARIN: Who = { userId: "u-karin", role: "chef" };
const AMIRA: Who = { userId: "u-amira", role: "coach" };
const MARIA: Who = { userId: "k-maria", role: "kommun_handlaggare" };
/** Aktörerna som prototypens kommandologg sparar (avtal och enhet som i testdatat). */
const ACTOR: Record<string, object> = {
  "u-robin": { userId: "u-robin", role: "admin", contractIds: ["c-bot"], customerUnit: null },
  "k-maria": { userId: "k-maria", role: "kommun_handlaggare", contractIds: ["c-bot"], customerUnit: "Arbetsmarknadsenheten Alby" },
  deltagare: { userId: "deltagare", role: "deltagare", contractIds: [], customerUnit: null },
};

const main = (page: Page) => page.locator("#main");
/** textContent (inte innerText) så att CSS-versaler inte påverkar jämförelserna; hårda mellanslag som vanliga. */
const text = (page: Page) => main(page).evaluate((el) => (el.textContent ?? "").replace(/ /g, " "));
const relevant = (errors: string[]) => errors.filter((e) => !/Failed to load resource/.test(e));
const btn = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).first();
const modal = (page: Page) => page.getByRole("dialog");

/** Byt testperson utan att nollställa testdata. */
async function switchTo(page: Page, info: TestInfo, to: string, who: Who) {
  if (isDemo(info)) {
    await page.route("http://proto.test/blank.html", (r) => r.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Byter testperson</title>" }));
    await page.goto("http://proto.test/blank.html");
    await page.evaluate((a) => localStorage.setItem("miljonmatch-prototyp-v2-persona", JSON.stringify(a)), who);
    await page.goto(`http://proto.test/index.html#${to}`);
  } else {
    await switchPersona(page, who);
    await page.goto(to);
    await loaded(page);
  }
  await expect(main(page)).toBeVisible();
}

/**
 * Kör ett kommando som en annan användare gjort (motsvarar prototypens MM.dispatch i det gamla testet).
 * Prototypen: läggs i kommandologgen och spelas upp vid nästa laddning. Appen: POST /api/rpc som den användaren.
 * Anroparen byter sedan till den testperson som ska se resultatet (switchTo).
 */
async function runAs(page: Page, info: TestInfo, who: Who, key: string, input: unknown) {
  if (isDemo(info)) {
    await page.evaluate(
      ({ key, input, actor }) => {
        const k = "miljonmatch-prototyp-v2-logg";
        const log = JSON.parse(localStorage.getItem(k) ?? "[]");
        log.push({ key, input, actor });
        localStorage.setItem(k, JSON.stringify(log));
      },
      { key, input, actor: ACTOR[who.userId] },
    );
  } else {
    await switchPersona(page, who);
    const res = await page.request.post("/api/rpc", { data: { kind: "command", key, input } });
    expect(res.ok()).toBeTruthy();
    expect((await res.json()).result.ok).toBe(true);
  }
}

/** "Vyn renderar utan problem": rubrik och inga undefined/NaN i texten. */
async function rendersOk(page: Page) {
  await expect(main(page).locator("h1").first()).toBeVisible();
  expect(await text(page)).not.toMatch(/undefined|NaN|\[object Object\]/);
}

// ------------------------------------------------------------------ admin.avtal
test("avtal: konfiguration och ej fastställda värden – ett avtal, ingen väljare, ingen jämförelse och inga belopp (beslut 5)", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/avtal", ROBIN);
  await rendersOk(page);
  // AI-leverantören är fastställd sedan 2026-09-30 (Gemini Flash via Vertex AI EU). Gallringen av bilagor till beställningen
  // togs bort 2026-10-08 (beslut 5: bilagor gallras inte automatiskt) – därför 10. Incitamentsmodellen är fastställd sedan
  // 2026-11-04 (bonussteg 1–5) – därför 9.
  await expect(main(page)).toContainText("9 värden är inte fastställda – reglerna aktiveras inte");
  let t = await text(page);
  expect(t).not.toContain("Gallring av bilagor");
  expect((t.match(/Ej fastställt – regeln aktiveras inte/g) ?? []).length).toBeGreaterThanOrEqual(8);
  expect(t).toContain("Påslagen – steg 1–5");
  // Taket är ett belopp – systemadministratören ser bara "Enligt avtalet" (beslut 5).
  expect(t).toMatch(/Tak per deltagare\s*Enligt avtalet/);
  expect(!/\b35 %/.test(t) || t.includes("Internt mål")).toBe(true);
  expect(t).not.toMatch(/deadline/i);
  // Bara kommunavtal i Miljonmatch (beslut 2026-10-06): ett avtal i testdatat – ingen avtalsväljare, ingen jämförelse.
  await expect(page.getByRole("group", { name: "Välj avtal" })).toHaveCount(0);
  // Beslut 5 (2026-10-07): belopp syns bara för ekonomen – prislistan finns under Ekonomi, inte här.
  await expect(page.getByRole("tab")).toHaveText([/Avtal och regler/, /Interna regler \(Miljonbemanning\)/]);
  expect(t).toContain("Per tillfälle enligt avtalet.");
  expect(t).not.toMatch(/\d[\u00a0 ]kr(?![a-zåäö])/i);
  expect(t).not.toMatch(/Kammarkollegiet|Jämför avtalen|Mötesminimum|Startpaket|Personuppgiftsansvarig –/);
  expect(t).toContain("Personuppgiftsbiträde – kommunen är personuppgiftsansvarig");
  await page.locator("summary", { hasText: "Visa JSON (contracts.config)" }).click();
  expect(await text(page)).toContain('"casePrefix": "BOT"');
  // Bonusens tak är ett belopp – inte heller i JSON för systemadministratören.
  expect(await text(page)).not.toContain("capOre");
  await expect(page.locator("summary", { hasText: "Dölj JSON (contracts.config)" })).toHaveCount(1);
  if (isDemo(info)) {
    await btn(page, "Öppna frågor till Botkyrka").click();
    await expect(page).toHaveURL(/#\/om\/fragor/);
  } else {
    // Frågorna till Botkyrka är en sida i prototypen – knappen finns inte i appen.
    await expect(page.getByRole("button", { name: "Öppna frågor till Botkyrka" })).toHaveCount(0);
  }

  // Den gamla adressen till prislistan visar avtalet.
  await switchTo(page, info, "/admin/avtal?flik=prislista", ROBIN);
  await expect(page.getByRole("tab", { name: /Avtal och regler/ })).toHaveAttribute("aria-selected", "true");
  t = await text(page);
  expect(t).not.toContain("Prislista – pris per deltagare och vecka");
  expect(relevant(errors)).toEqual([]);
});

// Kommunens avtalsansvarig (Karims beslut 2026-11-27): systemadministratören lägger in kommunens kontaktperson för avtalet.
// Påhittade uppgifter. Loggen har bara vilka fält som ändrades.
test("avtal: kommunens avtalsansvarig – lägg in, visas som text, loggas utan värden och tas bort", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/avtal", ROBIN);
  const m = main(page);
  const row = () => m.locator("dl > div").filter({ has: page.locator("dt", { hasText: /^Kommunens avtalsansvarig$/ }) });
  await expect(row().locator("dd")).toHaveText(/^–/);
  await row().getByRole("button", { name: "Ändra kommunens avtalsansvarig" }).click();
  await expect(row().locator("label")).toHaveText(["Namn", "Telefon", "E-post"]);
  await row().getByLabel("Namn").fill("Testa Testsson");
  await row().getByLabel("Telefon").fill("0700000000");
  await row().getByLabel("E-post").fill("testa.testsson@exempel.se");
  await row().getByRole("button", { name: "Spara" }).click();
  await expect(page.locator("div[role=status][data-print=hide]")).toContainText("Kommunens avtalsansvarig är sparad.");
  await expect(row().locator("dd")).toContainText("Testa Testsson");
  await expect(row().locator("dd")).toContainText("070-000 00 00");
  await expect(row().locator("dd")).toContainText("testa.testsson@exempel.se");
  await expect(row().locator("a")).toHaveCount(0);

  // Uppgifterna ligger kvar efter omladdning, och loggen har bara fälten.
  await switchTo(page, info, "/admin/avtal", ROBIN);
  await expect(row().locator("dd")).toContainText("070-000 00 00");
  await switchTo(page, info, "/admin/logg", ROBIN);
  await page.locator("#log-action").selectOption("contract.customer_contact_changed");
  await expect(m).toContainText("Poster (1)");
  await expect(m).toContainText("Fält: namn, telefon, e-post");
  expect(await text(page)).not.toMatch(/Testsson|exempel\.se|070-000|\+46700000000/);

  // Tre tomma fält tar bort kontaktpersonen.
  await switchTo(page, info, "/admin/avtal", ROBIN);
  await row().getByRole("button", { name: "Ändra kommunens avtalsansvarig" }).click();
  for (const label of ["Namn", "Telefon", "E-post"]) await row().getByLabel(label).fill("");
  await row().getByRole("button", { name: "Spara" }).click();
  await expect(page.locator("div[role=status][data-print=hide]")).toContainText("Kommunens avtalsansvarig är borttagen.");
  await expect(row().locator("dd")).toHaveText(/^–/);
  expect(relevant(errors)).toEqual([]);
});

test("avtal: inte i menyn – nås från Användare och roller; gamla adresser till jämförelsen visar avtalet", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/anvandare", ROBIN);
  await expect(main(page).getByRole("heading", { level: 1 })).toContainText("Användare och roller");
  await expect(page.getByRole("link", { name: "Avtal och konfiguration" })).toHaveCount(1);
  await main(page).getByRole("link", { name: "Avtal och konfiguration" }).click();
  await expect(page).toHaveURL(isDemo(info) ? /#\/admin\/avtal$/ : /\/admin\/avtal$/);
  await expect(main(page).getByRole("heading", { level: 1 })).toContainText("Avtal och konfiguration");
  // Brödsmulan leder tillbaka.
  await expect(page.getByRole("navigation", { name: "Brödsmulor" }).getByRole("link", { name: "Användare och roller" })).toBeVisible();

  for (const to of ["/admin/avtal?avtal=c-finns-inte&flik=jamfor", "/admin/avtal?flik=jamforelse"]) {
    await switchTo(page, info, to, ROBIN);
    await expect(page.getByRole("tab", { name: /Avtal och regler/ })).toHaveAttribute("aria-selected", "true");
    await expect(main(page)).toContainText("Botkyrka kommun (212000-2882)");
    await expect(page).toHaveTitle(/Avtal och konfiguration/);
  }
  await switchTo(page, info, "/admin/avtal", ROBIN);
  // Eskaleringstrappans text räknas fram ur konfigurationen (steg med "skriftlig varning")
  // Raderna under trappan (förut en fotnot, Karims designregel).
  await expect(main(page)).toContainText(/Skriftliga varningar\s*Steg 1–3/);
  await expect(main(page)).toContainText(/Uppsägning\s*Efter 3 varningar/);
  expect(relevant(errors)).toEqual([]);
});

test("avtal: interna regler – ändra, slå igenom i notiserna och återställ", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/avtal?flik=interna", ROBIN);
  // Fliken säger att reglerna är Miljonbemannings egna – ingen förklarande ruta (Karims designregel).
  await expect(page.getByRole("tab", { name: /Interna regler \(Miljonbemanning\)/ })).toHaveAttribute("aria-selected", "true");
  await expect(main(page)).not.toContainText("Reglerna styr hur vi själva följer upp");
  const escBefore = Number((await text(page)).match(/Eskaleringar(\d+)/)?.[1]);
  expect(escBefore).toBe(3);
  await expect(main(page)).toContainText(/Påminnelser till coacher\s*17/);
  await page.locator("#rule-remind").selectOption("2");
  await expect(main(page)).toContainText("Eskaleringen måste komma efter påminnelsen");
  await expect(btn(page, "Spara reglerna")).toBeDisabled();
  await page.locator("#rule-esc").selectOption("3");
  await page.locator("#rule-to-avtalsansvarig").check();
  await expect(page.locator("#rule-to-coach")).toBeDisabled();
  await expect(main(page)).toContainText("Med de sparade reglerna: 17 påminnelser och 3 eskaleringar.");
  await btn(page, "Spara reglerna").click();
  await expect(main(page)).toContainText("Inga osparade ändringar.");
  await expect(main(page)).toContainText("Påminnelse efter 1 vecka → 2 veckor");
  const escAfter = Number((await text(page)).match(/Eskaleringar(\d+)/)?.[1]);
  expect(escAfter).toBeLessThanOrEqual(escBefore);
  // Reglerna är sparade (även efter omladdning)
  await page.reload();
  await expect(page.locator("#rule-remind")).toHaveValue("2");
  await expect(page.locator("#rule-esc")).toHaveValue("3");
  await expect(page.locator("#rule-to-avtalsansvarig")).toBeChecked();
  await expect(page.locator("#rule-to-chef")).toBeChecked();

  // Avtalsansvarig får eskaleringarna direkt, coachen aldrig
  await switchTo(page, info, "/notiser", JOHAN);
  await expect(main(page)).toContainText("Eskalering:");
  expect(((await text(page)).match(/Eskalering: \d+ veckor i rad utan progression/g) ?? []).length).toBe(escAfter);
  await switchTo(page, info, "/notiser", AMIRA);
  await expect(main(page).locator("h1")).toBeVisible();
  expect(await text(page)).not.toMatch(/Eskalering:/);

  // Ändringen loggas i revisionsloggen
  await switchTo(page, info, "/admin/logg", ROBIN);
  await page.locator("#log-action").selectOption("org_rule.updated");
  await expect(main(page)).toContainText("Poster (1)");

  // Återställ till de ursprungliga reglerna
  await switchTo(page, info, "/admin/avtal?flik=interna", ROBIN);
  await page.locator("#rule-remind").selectOption("1");
  await page.locator("#rule-esc").selectOption("2");
  await page.locator("#rule-to-avtalsansvarig").uncheck();
  await btn(page, "Spara reglerna").click();
  await expect(main(page)).toContainText("Inga osparade ändringar.");
  await page.reload();
  await expect(page.locator("#rule-remind")).toHaveValue("1");
  await expect(page.locator("#rule-esc")).toHaveValue("2");
  await expect(page.locator("#rule-to-avtalsansvarig")).not.toBeChecked();
  expect(relevant(errors)).toEqual([]);
});

// ------------------------------------------------------------------ admin.anvandare – rollistan (Karims beslut 2026-10-09)
test("användare: rollistan i Lägg till kollega och Ändra roller har inte rollen handledare – Petra är huvudcoach", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/anvandare", ROBIN);
  const colleagues = page.getByRole("table", { name: "Kollegor på Miljonbemanning" });
  await expect(colleagues).toBeVisible();
  await expect(colleagues, "ingen kollega har rollen handledare").not.toContainText("Handledare");
  await expect(colleagues.getByRole("row", { name: /Petra Ek/ })).toContainText("Huvudcoach");
  const STAFF = ["Systemadministratör", "Avtalsansvarig", "Operativ samordnare", "Huvudcoach", "Chef och controller", "Ekonom"];
  await btn(page, "Lägg till kollega").click();
  let roles = modal(page).getByRole("group", { name: "Roller" });
  await expect(roles.getByRole("checkbox")).toHaveCount(STAFF.length);
  for (const r of STAFF) await expect(roles, r).toContainText(r);
  await expect(roles).not.toContainText("Handledare");
  await expect(page.locator("#ny-kollega-role-handledare")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(modal(page)).toHaveCount(0);
  await colleagues.getByRole("row", { name: /Petra Ek/ }).getByRole("button", { name: "Ändra roller" }).click();
  roles = modal(page).getByRole("group", { name: "Roller" });
  await expect(roles.getByRole("checkbox")).toHaveCount(STAFF.length);
  await expect(roles).not.toContainText("Handledare");
  expect(relevant(errors)).toEqual([]);
});

// ------------------------------------------------------------------ admin.anvandare
test("användare: avtalsansvarig bjuder in och spärrar en kommunanvändare", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/anvandare", JOHAN);
  await expect(main(page)).toContainText("Kommunens användare");
  await expect(main(page).getByRole("heading", { level: 1 })).toContainText("Kommunanvändare");
  if (isDemo(info)) {
    await page.setViewportSize({ width: 400, height: 860 });
    const sw = await page.getByRole("button", { name: "Se kundens inloggning" }).evaluate((b) => {
      const card = b.closest("section")!;
      const r = b.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      return { over: r.right - c.right, scroll: b.scrollWidth - b.clientWidth };
    });
    expect(sw.over).toBeLessThanOrEqual(0);
    expect(sw.scroll).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 900 });
  }
  const table = page.getByRole("table", { name: "Kommunens användare" });
  // Kommunens chef finns inte längre (beslut 2026-10-07): fyra handläggare, enhetschefen (Karims beslut 2026-12-02) och rubrikraden.
  await expect(table.getByRole("row")).toHaveCount(6);
  // Konto utan inbjudan (beslut 2026-10-07) står som en rad under tabellen – inte som förklaring i dialogen.
  await expect(main(page)).toContainText("Konto utan inbjudan: alla med en adress på @botkyrka.se");
  await btn(page, "Bjud in kommunanvändare").click();
  const dialog = page.getByRole("dialog");
  await page.locator("#inv-name").fill("Kim Andersson");
  await page.locator("#inv-email").fill("kim.andersson@gmail.com");
  await page.locator("#inv-unit").fill("Arbetsmarknadsenheten Tumba");
  // Kommunen har bara rollen handläggare och ingen beställarreferens (beslut 2026-10-07).
  await expect(page.locator("#inv-role")).toHaveCount(0);
  await expect(dialog).not.toContainText("Beställarreferens");
  await dialog.getByRole("button", { name: "Skicka inbjudan" }).click();
  await expect(dialog).toContainText("Adressen måste sluta på @botkyrka.se");
  // Ingen användare skapas med fel domän (tabellen är dold för skärmläsare medan dialogen är öppen)
  await expect(page.getByRole("table", { name: "Kommunens användare", includeHidden: true }).getByRole("row", { includeHidden: true })).toHaveCount(6);
  await page.locator("#inv-email").fill("kim.andersson@botkyrka.se");
  await dialog.getByRole("button", { name: "Skicka inbjudan" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(table.getByRole("row")).toHaveCount(7);
  const row = page.getByRole("row", { name: /Kim Andersson/ });
  await expect(row).toContainText("Handläggare");
  await expect(row).toContainText("Arbetsmarknadsenheten Tumba");
  await expect(row).not.toContainText("Beställarreferens");
  await expect(row).toContainText("Inbjuden 1 feb");
  await expect(main(page)).toContainText(/Väntande inbjudningar\s*1/);
  await row.getByRole("button", { name: "Spärra" }).click();
  await expect(row).toContainText("Spärrad");
  await expect(row.getByRole("button", { name: "Aktivera" })).toBeVisible();
  await page.getByRole("tab", { name: /Behörigheter/ }).click();
  const t = await text(page);
  expect(t).toContain("Påminnelser om utebliven progression: coach");
  expect(t).toContain("Eskaleringar: chef/controller – syns inte för coachen");
  // Matrisen stämmer med verkligheten (paket 1, A1): bara ekonomen ser belopp, coachen alla ärenden, chefen signerar loggkontrollen.
  const cells = async (key: string) => (await main(page).locator(`[data-matrix-row="${key}"] td`).allInnerTexts()).map((x) => x.trim());
  expect(await cells("billing")).toEqual(["Nej", "Nej", "Nej", "Nej", "Nej", "Ja", "Nej", "Nej"]);
  expect((await cells("cases"))[3]).toBe("Alla");
  expect(await cells("logcheck")).toEqual(["Nej", "Nej", "Nej", "Nej", "Ja", "Nej", "Nej", "Nej"]);
  expect((await cells("alerts"))[4]).toBe("Ja");
  await expect(page.getByRole("tab", { name: /Miljonbemanning/ })).toHaveCount(0);

  // Inbjudan skickas utan personuppgifter i texten och loggas
  await switchTo(page, info, "/admin/mallar?flik=logg", ROBIN);
  const mail = main(page).locator("[data-send-item]", { hasText: "Inbjudan till portalen" });
  await expect(mail).toHaveCount(1);
  await expect(mail).toContainText("Till kim.andersson@botkyrka.se");
  await expect(mail).toContainText("Du har bjudits in till Miljonbemannings portal för beställare.");
  await expect(mail).not.toContainText("Kim Andersson");
  await switchTo(page, info, "/admin/logg", ROBIN);
  await page.locator("#log-action").selectOption("customer_user.invited");
  await expect(main(page)).toContainText("Poster (1)");
  await expect(main(page)).toContainText("Domän: botkyrka.se");
  await switchTo(page, info, "/admin/anvandare", ROBIN);
  await expect(main(page)).toContainText("Kollegor på Miljonbemanning");
  expect(relevant(errors)).toEqual([]);
});

// ------------------------------------------------------------------ admin.integrationer
test("integrationer: underbiträden, regioner och bakgrundsjobb", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/integrationer", ROBIN);
  await rendersOk(page);
  const t = await text(page);
  for (const s of ["eu-north-1", "arn1", "Vertex AI", "Fortnox"]) expect(t).toContain(s);
  expect(t).not.toContain("Berget AI");
  expect(t).toContain("Gallringsregeln är inte fastställd med kommunen ännu");
  // Veckorapportjobbets tid läses från avtalet (veckorapport_publicering 16:00)
  expect(t).toContain("senast 16.00 enligt avtalet");
  expect(t).toContain("17 påminnelser till coacher, 3 eskaleringar till chef");
  // Ett läge per jobb (paket 1, A2): automatisk närvaro är Inte körd än – inte Klar; jobben i fas 2 är inte Klar i prototypen.
  const auto = page.getByRole("row", { name: /Registrera närvaro automatiskt/ });
  await expect(auto).toContainText("Inte körd än");
  await expect(auto).not.toContainText("Klar");
  if (isDemo(info)) {
    for (const row of await page.getByRole("row").filter({ hasText: "Byggs i fas" }).all()) await expect(row).not.toContainText("Klar");
  }
  await expect(main(page)).toContainText(/Bakgrundsjobb\s*\d+ av 9\s*går som de ska/i);
  await expect(page.getByRole("row", { name: /Gallring enligt PUB-avtalet/ }).getByRole("button", { name: /Kör nu/ })).toBeDisabled();
  await page.getByRole("row", { name: /Läs avrop@-inkorgen/ }).getByRole("button", { name: /Kör nu/ }).click();
  await expect(page.getByRole("row", { name: /Läs avrop@-inkorgen/ })).toContainText("Manuellt av dig");
  await expect(page.getByRole("row", { name: /Läs avrop@-inkorgen/ })).toContainText("1 feb kl. 09.13");
  await switchTo(page, info, "/admin/logg", ROBIN);
  await page.locator("#log-action").selectOption("job.run_manual");
  await expect(main(page)).toContainText("Poster (1)");
  await expect(main(page)).toContainText("Läs avrop@-inkorgen");
  expect(relevant(errors)).toEqual([]);
});

test("Min vecka: bara bakgrundsjobb som avviker och en rad för de som går som de ska (paket 1, A2)", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", ROBIN);
  const jobs = main(page).locator("#mv-jobb");
  await expect(jobs).toContainText("Registrera närvaro automatiskt");
  await expect(jobs).toContainText("Inte körd än");
  await expect(jobs).toContainText(/\d+ jobb går som de ska/);
  // Inga Klar-märken i listan – de klara jobben står på en rad.
  await expect(jobs.getByText("Klar", { exact: true })).toHaveCount(0);
  // Rutan räknar samma sak: x av 9 går som de ska.
  const n = Number((await jobs.getByText(/\d+ jobb går som de ska/).innerText()).match(/\d+/)?.[0]);
  await expect(main(page)).toContainText(new RegExp(`Bakgrundsjobb\\s*${n} av 9\\s*`, "i"));
  expect(relevant(errors)).toEqual([]);
});

// ------------------------------------------------------------------ admin.mallar
test("mallar: den generiska bekräftelsen används inte (skyddade personuppgifter borttagna) och tidsgräns från avtalet", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/mallar?flik=logg", ROBIN);
  // Beslut 2026-10-07: skyddet är borttaget ur appen – ingen generisk mottagningsbekräftelse i utskicken.
  await expect(main(page)).toContainText("Utskickslogg (");
  await expect(main(page).locator("[data-send-item]", { hasText: "Generisk mottagningsbekräftelse" })).toHaveCount(0);
  let t = await text(page);
  // Inga mallkoder syns i utskicksloggen
  expect(t.replace(/@[\w.-]+/g, "")).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
  // En portalbeställning ger ordererkännandet med ärendenummer (ingen fråga om skydd).
  await runAs(page, info, MARIA, "arenden.caseCreate", {
    source: "portal", referrerUnit: "Arbetsmarknadsenheten Alby", firstName: "Test", lastName: "Mallsson", pnr: "19950505-1111", desiredStart: "2027-02-15", orderPeriodMonths: 6, priorAssessment: "no",
    primaryArea: "G", homeDistrict: "alby",
  });
  await switchTo(page, info, "/admin/mallar?flik=logg", ROBIN);
  const first = main(page).locator("[data-send-item]").first();
  await expect(first).toContainText(/Ordererkännande/);
  await expect(first).toContainText("BOT-27-0051");
  await expect(first).not.toContainText("Mallsson");
  if (isDemo(info)) await expect(first).toContainText("Orsakat av dig i prototypen");
  // Mallarna finns kvar för gamla utskick – märkta att de inte används.
  await page.getByRole("tab", { name: /Mallar/ }).click();
  await btn(page, /Generisk mottagningsbekräftelse – mejl/).click();
  await expect(page.locator("#tpl-body")).toHaveValue("Tack för ditt mejl. Vi har tagit emot det och ringer dig i dag.");
  await expect(main(page)).toContainText("Två varianter – används inte sedan 2026-10-07");
  t = await text(page);
  expect(t).toContain("Används inte sedan 2026-10-07");
  await btn(page, /^Ordererkännande/).click();
  // Ordererkännandets tidsgräns läses från avtalet (5 minuter)
  await expect(main(page)).toContainText("Automatiskt inom 5 minuter");
  expect(relevant(errors)).toEqual([]);
});

test("mallar: personuppgiftskontroll, ny version och utskickslogg", async ({ page }, info) => {
  // Samordnaren ser mallarna och kan pröva texten, men bara systemadmin sparar nya versioner (SPEC §9, policyn).
  const errors = await open(page, info, "/admin/mallar", SARA);
  await btn(page, /Pulslänk/).click();
  await page.locator("#tpl-body").fill("Hej {namn}! Svara på fem korta frågor: {lank}");
  await expect(main(page)).toContainText("Innehåller personuppgifter – kan inte sparas");
  await expect(page.getByRole("button", { name: /Spara som version/ })).toHaveCount(0);
  await expect(main(page)).toContainText("Bara systemadmin kan spara en ny version av mallen.");

  await switchTo(page, info, "/admin/mallar", ROBIN);
  await btn(page, /Pulslänk/).click();
  await page.locator("#tpl-body").fill("Hej {namn}! Svara på fem korta frågor: {lank}");
  // SMS:ets antal tecken hör ihop med textfältet för skärmläsare (data, inte hjälptext).
  await expect(page.locator("#tpl-body")).toHaveAttribute("aria-describedby", /\btpl-body-count\b/);
  await expect(page.locator("#tpl-body")).toHaveAccessibleDescription(/^Tecken 45 av 160$/);
  await expect(main(page).getByText("45 av 160", { exact: true })).toBeVisible();
  await expect(main(page)).toContainText("Innehåller personuppgifter – kan inte sparas");
  await expect(page.getByRole("button", { name: /Spara som version/ })).toBeDisabled();
  await page.locator("#tpl-body").fill("Hej! Hur går det hos oss? Svara på fem korta frågor: {lank} Länken gäller i 7 dagar. Det är frivilligt och påverkar inte din insats.");
  await page.getByRole("button", { name: /Spara som version 3/ }).click();
  await expect(main(page)).toContainText("Version 3");
  await expect(main(page)).toContainText("Tidigare versioner");
  await expect(main(page)).toContainText("Version 3 · 1 feb kl. 09.13 · Robin Åberg");
  // Inloggningskoden (beslut 2026-10-02): fast text som servern bygger – visas, men kan inte ändras här.
  await btn(page, /Inloggningskod/).click();
  await expect(main(page)).toContainText("Fast text – mejlet byggs av servern");
  await expect(main(page)).toContainText("Din inloggningskod till Miljonmatch");
  await expect(main(page)).toContainText("418302");
  await expect(page.locator("#tpl-body")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Spara som version/ })).toHaveCount(0);
  await page.getByRole("tab", { name: /Utskickslogg/ }).click();
  await expect(main(page)).toContainText("Kontroll: inga utskick innehåller namn eller personnummer");
  await switchTo(page, info, "/admin/mallar?flik=logg", ROBIN);
  await expect(main(page)).toContainText("Utskickslogg (");
  expect(relevant(errors)).toEqual([]);
});

// ------------------------------------------------------------------ admin.logg
test("revisionslogg: läsbara värden, filter, export och markering", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/logg", ROBIN);
  // Det testaren gjort: interna regler ändrade två gånger, ett pulssvar och ett manuellt jobb
  await runAs(page, info, ROBIN, "admin.setOrgRule", { remindCoachAfterWeeks: 2, escalateAfterConsecutiveWeeks: 3, escalateTo: ["chef"], channels: ["app", "email"], assignmentChannels: ["app", "email"] });
  await runAs(page, info, ROBIN, "admin.setOrgRule", { remindCoachAfterWeeks: 1, escalateAfterConsecutiveWeeks: 2, escalateTo: ["chef"], channels: ["app", "email"], assignmentChannels: ["app", "email"] });
  await runAs(page, info, { userId: "deltagare", role: "deltagare" }, "puls.submit", { answers: { q1: 4, q2: 3, q3: 2, q4: 5, q5: "ja" }, text: "" });
  await switchTo(page, info, "/admin/logg", ROBIN);
  const t = await text(page);
  // Mallen för den generiska bekräftelsen finns inte i loggen sedan 2026-10-07 (em-104 är en vanlig fråga).
  for (const s of ["Tolkning: Word-mall", "Tolkning: AI", "Period: rullande 6 månader", "Typ: tolka mejl", "Typ: transkribering och utkast", "Mall: Ordererkännande"]) expect(t).toContain(s);
  expect(t).not.toMatch(/Tolkning: template|Kanal: email|Typ: parse_email|rolling_6m|Mall: generisk_/);
  expect(t).not.toMatch(/\b(report\.view|case\.view|notify\.email|email\.received)\b/);
  expect(await page.locator('[title="Åtgärdskod: notify.email"]').count()).toBeGreaterThan(0);
  expect(t).toContain("Deltagare (engångslänk)");
  expect(t).toContain("Svar i Puls & kvalitetsmätningen");
  expect(t).toContain("Påminnelse efter 1 vecka → 2 veckor");
  if (isDemo(info)) expect(t).toContain("Gjort av dig i prototypen");
  await page.locator("#log-action").selectOption("org_rule.updated");
  await expect(main(page)).toContainText("Poster (2)");
  await page.locator("#log-action").selectOption("");
  await page.locator("#log-actor").selectOption("u-robin");
  await expect(main(page)).toContainText("Poster (2)");
  await page.locator("#log-actor").selectOption("__null");
  await expect(main(page)).toContainText("Poster (1)");
  await page.locator("#log-actor").selectOption("");
  // Nadias ärende: visat deltagarkort, meddelande från Maria och pulssvaret – och två delmål som coachen markerat uppnått
  // (testdatats delmål, Karims beslut 2026-11-11)
  await page.locator("#log-case").fill("BOT-26-0143");
  await expect(main(page)).toContainText("Poster (5)");
  await page.locator("#log-case").fill("");
  // 23 poster: utskicket av den generiska bekräftelsen till em-104 finns inte sedan 2026-10-07, och testdatats ändring av
  // startdatum (Karims beslut 2026-10-29) har sin loggrad. Plus testdatats bonusanspråk och december månads bonusfaktura
  // (Karims beslut 2026-11-04): 21 rader – 44 poster. Plus testdatats delmål (Karims beslut 2026-11-11): startlistan, två
  // automatiska Tränar och sju uppnådda – 54 poster. Plus decemberutskicket i Puls & kvalitetsmätningen (Karims beslut
  // 2026-11-25): det första mejlet och påminnelsen – 56 poster. Plus delmålet för teknisk kompetensutveckling som räknas mot steg 2
  // (Karims beslut 2026-12-01) – 57 poster. Plus decembers automatiskt godkända månadsbedömning för BOT-26-0145 (Karims beslut
  // 2026-12-03) – 58 poster. Plus uppdelningen av delmålen (Karims beslut 2026-12-09, seed/decisions-2026-12-09-delmal.ts) – en rad
  // med antalet – 59 poster.
  await expect(main(page)).toContainText("Poster (59)");

  // Exporten loggas och innehåller åtgärdskoden
  let csv = "";
  if (isDemo(info)) {
    await btn(page, "Exportera (CSV)").click();
    csv = await page.locator("#text-dialog-area").inputValue();
    await page.keyboard.press("Escape");
  } else {
    const [dl] = await Promise.all([page.waitForEvent("download"), btn(page, "Exportera (CSV)").click()]);
    const fs = await import("node:fs");
    csv = fs.readFileSync((await dl.path())!, "utf8").replace(/^﻿/, "");
  }
  expect(csv.startsWith('"Tidpunkt";"Aktör"')).toBe(true);
  expect(csv).toContain('"Åtgärdskod"');
  expect(csv).toContain('"notify.email"');
  await expect(main(page)).toContainText("Exporterade revisionslogg");
  await expect(main(page)).toContainText(/Exporter\s*1/);
  if (isDemo(info)) await expect(main(page)).toContainText("Gör kontrollen som chef");
  else await expect(main(page)).toContainText("Inte gjord ännu.");
  expect(relevant(errors)).toEqual([]);
});

test("revisionslogg: chefens månatliga loggkontroll", async ({ page }, info) => {
  const errors = await open(page, info, "/admin/logg", KARIN);
  await expect(main(page)).toContainText("Månatlig loggkontroll – januari 2027");
  const verdicts = page.locator('[aria-label^="Bedömning av"]');
  const n = await verdicts.count();
  expect(n).toBe(5);
  for (let i = 0; i < n; i++) await verdicts.nth(i).getByRole("button", { name: i === 0 ? /Avvikelse/ : /Motiverad/ }).click();
  await expect(main(page)).toContainText("5 av 5 poster bedömda");
  await btn(page, "Signera loggkontrollen").click();
  await expect(main(page)).toContainText("Beskriv avvikelsen");
  await page.locator("#logcheck-note").fill("Visningen saknar koppling till ett pågående ärende. Följs upp med samordnaren.");
  await btn(page, "Signera loggkontrollen").click();
  await expect(main(page)).toContainText("Loggkontrollen för januari 2027 är signerad");
  await expect(main(page)).toContainText("Karin Wallin signerade 1 feb kl. 09.13. 5 poster kontrollerade, 1 avvikelse.");
  await page.reload();
  await expect(main(page)).toContainText("är signerad");
  expect(relevant(errors)).toEqual([]);
});
