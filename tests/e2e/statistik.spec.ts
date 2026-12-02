// Statistiken och kommundelen (Karims beslut 2026-11-25): kommunen beställer med kommundel, coachen och samordnaren ser och
// ändrar den på deltagarkortet (Visa alla uppgifter → Deltagaren), kommunens deltagarsida visar den, och avsnittet Statistik
// finns i beställarrapporten (avsnitt 2 – utan kommundel sedan Karims beslut 2026-12-02) och i den interna månadsrapporten
// (med kommundel). Samma test mot prototypen och appen.
// Bara påhittade uppgifter. Det som inte syns på skärmen (revisionsloggen, spärren i databasen) prövas i
// src/features/arenden/kommundel.test.ts och src/data/supabase/rls-parity.test.ts.
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { isDemo, open, switchPersona } from "./helpers";

type Who = { userId: string; role: string };
const SARA: Who = { userId: "u-sara", role: "samordnare" };
const AMIRA: Who = { userId: "u-amira", role: "coach" };
const JOHAN: Who = { userId: "u-johan", role: "avtalsansvarig" };
const MARIA = { userId: "k-maria", role: "kommun_handlaggare", contractIds: ["c-bot"], customerUnit: "Arbetsmarknadsenheten Alby" };
const PERSONA_KEY = "miljonmatch-prototyp-v2-persona";
const LOG_KEY = "miljonmatch-prototyp-v2-logg";
/** Beställarrapporten för januari 2027 i testdatat. */
const CS_JAN = "rep-16699";

const main = (page: Page) => page.locator("#main");
const dialog = (page: Page) => page.getByRole("dialog");

async function goAs(page: Page, info: TestInfo, who: Who, to: string) {
  if (isDemo(info)) {
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [PERSONA_KEY, JSON.stringify(who)] as const);
    await page.goto(`http://proto.test/index.html#${to}`);
    await page.reload();
  } else {
    await switchPersona(page, who);
    await page.goto(to);
  }
  await expect(main(page)).not.toContainText("Hämtar…", { timeout: 15_000 });
}

/** En beställning i portalen som Maria (prototypen: kommandologgen; appen: /api/rpc). Svaret: ärendets id. */
async function orderAsMaria(page: Page, info: TestInfo, input: Record<string, unknown>): Promise<string> {
  if (isDemo(info)) {
    await page.evaluate(([k, entry]) => {
      const log = JSON.parse(localStorage.getItem(k) ?? "[]");
      log.push(JSON.parse(entry));
      localStorage.setItem(k, JSON.stringify(log));
    }, [LOG_KEY, JSON.stringify({ key: "arenden.caseCreate", input, actor: MARIA })] as const);
    // Ärendets id ur länken i Marias lista (prototypen ger id:t när kommandologgen spelas upp).
    await goAs(page, info, MARIA, "/portal/deltagare");
    const href = (await main(page).getByRole("link", { name: new RegExp(`${String(input.firstName)} ${String(input.lastName)}`) }).first().getAttribute("href")) ?? "";
    const m = decodeURIComponent(href).match(/\/portal\/deltagare\/([^?#/]+)/);
    expect(m, "länken till den nya deltagaren").not.toBeNull();
    return (m as RegExpMatchArray)[1];
  }
  await switchPersona(page, MARIA);
  const res = await page.request.post("/api/rpc", { data: { kind: "command", key: "arenden.caseCreate", input } });
  expect(res.ok()).toBeTruthy();
  const body = (await res.json()) as { result: { ok: boolean; caseId: string } };
  expect(body.result.ok).toBe(true);
  return body.result.caseId;
}

/** Kommundelen på deltagarkortet (Visa alla uppgifter → Deltagaren). */
async function cardDistrict(page: Page): Promise<string> {
  const show = main(page).getByRole("button", { name: "Visa alla uppgifter" });
  if (await show.count()) await show.click();
  const facts = main(page).locator("#arende-uppgifter");
  await expect(facts).toContainText("Kommundel");
  return ((await facts.innerText()).match(/Kommundel\s+([^\n]+?)(?:\s+Ändra)?\n/) ?? [])[1]?.trim() ?? "";
}

async function changeDistrict(page: Page, to: string, label: string) {
  await main(page).getByRole("button", { name: "Ändra kommundel" }).click();
  const d = dialog(page);
  await expect(d.getByRole("heading", { name: "Ändra kommundel" })).toBeVisible();
  await expect(d.locator("#arn-district optgroup")).toHaveCount(3);
  await d.locator("#arn-district").selectOption(to);
  await d.getByRole("button", { name: "Spara kommundelen" }).click();
  await expect(d).toHaveCount(0);
  await expect.poll(() => cardDistrict(page)).toBe(label);
}

test("en beställning med kommundel: kommunen ser den, coachen och samordnaren ser och ändrar den på deltagarkortet", async ({ page }, info) => {
  const errors = await open(page, info, "/min-vecka", SARA);
  const caseId = await orderAsMaria(page, info, {
    source: "portal", referrerUnit: "Arbetsmarknadsenheten Alby", firstName: "Stina", lastName: "Statistiksson", pnr: "19950606-1111", phone: "070-000 33 44",
    desiredStart: "2027-02-15", orderPeriodMonths: 6, priorAssessment: "no", primaryArea: "G", homeDistrict: "fittja",
  });

  // Kommunens deltagarsida visar kommundelen.
  await goAs(page, info, MARIA, `/portal/deltagare/${caseId}`);
  await expect.poll(() => main(page).innerText()).toMatch(/Kommundel\s+Fittja/);

  // Coachen ser kommundelen under Deltagaren och ändrar den.
  await goAs(page, info, AMIRA, `/arenden/${caseId}`);
  expect(await cardDistrict(page)).toBe("Fittja");
  await changeDistrict(page, "tullinge", "Tullinge");

  // Samordnaren ser coachens ändring och ändrar igen.
  await goAs(page, info, SARA, `/arenden/${caseId}`);
  expect(await cardDistrict(page)).toBe("Tullinge");
  await changeDistrict(page, "storvreten", "Storvreten");

  // Kommunen ser den nya kommundelen – och inget Ändra.
  await goAs(page, info, MARIA, `/portal/deltagare/${caseId}`);
  await expect.poll(() => main(page).innerText()).toMatch(/Kommundel\s+Storvreten/);
  await expect(main(page).getByRole("button", { name: "Ändra kommundel" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("beställarrapporten: avsnitt 2 Statistik med kön, ålder och anvisande enhet – ingen kommundel – Resultat är avsnitt 3", async ({ page }) => {
  const errors = await open(page, test.info(), `/rapporter/${CS_JAN}`, JOHAN);
  const m = main(page);
  await expect(m.getByRole("heading", { level: 2, name: "2. Statistik" })).toBeVisible();
  await expect(m.getByRole("heading", { level: 2, name: "3. Resultat" })).toBeVisible();
  const tables = m.locator("[data-stat-table]");
  await expect(tables).toHaveCount(3);
  // Kommundelen är borttagen ur beställarrapporten (Karims beslut 2026-12-02) – den finns kvar i den interna månadsrapporten.
  await expect(tables.locator("thead th:first-child")).toHaveText(["Kön", "Ålder", "Anvisande enhet"]);
  await expect(m.locator("[data-stat-table=district]")).toHaveCount(0);
  await expect(m.getByRole("region", { name: "Förhandsvisning av rapporten" })).not.toContainText(/Kommundel|Norra Botkyrka|Södra Botkyrka/);
  // Beskrivningen läses bara av skärmläsare.
  await expect(tables.locator("caption.sr-only")).toHaveCount(3);
  await expect(tables.nth(2)).toContainText("Uppgift saknas");
  for (let i = 0; i < 3; i++) await expect(tables.nth(i).locator("tbody tr").last()).toContainText("Totalt");
  // Kön och ålder räknas ur personuppgifterna (de fyra sista siffrorna och födelseåret) – inte bara Uppgift saknas.
  const count = async (i: number, label: RegExp) => Number(((await tables.nth(i).innerText()).match(new RegExp(`${label.source}\\s+(\\d+)`)) ?? [])[1] ?? 0);
  expect((await count(0, /Kvinna/)) + (await count(0, /Man/))).toBeGreaterThan(0);
  expect((await count(1, /18–24/)) + (await count(1, /25–29/)) + (await count(1, /30–39/)) + (await count(1, /40–49/)) + (await count(1, /50–59/))).toBeGreaterThan(0);
  // Avsnitten i ordning: Deltagare, Statistik, Resultat.
  const heads = await m.getByRole("heading", { level: 2 }).allInnerTexts();
  expect(heads.map((h) => h.trim()).filter((h) => /^\d+\. /.test(h)).slice(0, 3).map((h) => h.toUpperCase())).toEqual(["1. DELTAGARE", "2. STATISTIK", "3. RESULTAT"]);
  await expect(m.locator("[data-stat-table]").first()).not.toContainText(/\d{6}-\d{4}/);
  expect(errors).toEqual([]);
});

test("interna månadsrapporten: Statistik för urvalet med tabellerna och ett diagram per område", async ({ page }) => {
  const errors = await open(page, test.info(), "/manadsrapport?manad=2027-01", SARA);
  const card = main(page).locator("#mr-statistik");
  await expect(card).toBeVisible();
  await expect(card.locator("table thead th:first-child")).toHaveText(["Kön", "Ålder", "Kommundel", "Anvisande enhet"]);
  await expect(card.locator("svg[role=img]")).toHaveCount(2);
  await expect(card.locator("svg[role=img]").first()).toHaveAttribute("aria-label", /Norra Botkyrka/);
  // Filtret på yrkesområde ger färre deltagare – Totalt följer urvalet.
  const total = async () => Number(((await card.locator("table").first().innerText()).match(/Totalt\s+(\d+)/) ?? [])[1]);
  const all = await total();
  expect(all).toBeGreaterThan(0);
  await main(page).locator("#mr-omrade").selectOption("G");
  await expect.poll(total).toBeLessThan(all);
  expect(errors).toEqual([]);
});
