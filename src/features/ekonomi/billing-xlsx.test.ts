// Excel-filen med fakturaunderlaget (reservvägen, SPEC §7.15): bladen och rubrikerna, summorna (öre → kronor utan glidning,
// samma som fakturakörningen), statusen (stoppad av referensen eller av ett exempelpris, väntar, klar, skapad), inga namn och
// bara ekonomen får exportera (loggas som export.billing med format xlsx). Körs genom samma execute() som appen och prototypen,
// mot testdatat i minnet (behörighet via policy.ts).
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import "@/api/handlers";
import type { Actor, Role } from "@/api/roles";
import { ApiError } from "@/api/server";
import { base64ToBytes } from "@/core/export/base64";
import { entryText, readZip } from "@/core/export/read-zip.test-helper";
import { XLSX_MIME } from "@/core/export/xlsx";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START, decodeTestPnr, normalizePnr } from "@/data/seed";
import type { TableName, Tables } from "@/data/schema";
import { billingApproveZeroWeek, billingExportXlsx, ekoBonus, ekoPreview, ekoRun, invoiceSetBuyerRef } from "./api";
import { LINE_COLUMNS, oreToKr } from "./billing-xlsx";

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});

const as = (userId: string, role?: Role): Actor => {
  const p = listPersonas(rt.raw()).find((x) => x.actor.userId === userId && (!role || x.actor.role === role));
  if (!p) throw new Error(`Ingen testperson ${userId}`);
  return p.actor;
};
const lars = () => as("u-lars", "ekonom");
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const cmd = <D extends CommandDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor = lars()) => rt.run("command", def.key, input, actor) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const qry = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor = lars()) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
const rows = <N extends TableName>(name: N): Tables[N][] => rt.store.rows(name);
const JAN = "inv-c-bot-2027-01-avtal";

// ---------------------------------------------------------------- Läs tillbaka filen (som Excel läser den)
type Cell = string | number | null;
type Sheet = { xml: string; grid: Cell[][]; styles: Map<string, string> };
const unxml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const colIndex = (letters: string) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

async function readWorkbook(content: string): Promise<{ names: string[]; sheets: Record<string, Sheet>; all: string }> {
  const es = await readZip(base64ToBytes(content));
  const names = [...entryText(es, "xl/workbook.xml").matchAll(/<sheet name="([^"]+)"/g)].map((m) => unxml(m[1]));
  const sheets: Record<string, Sheet> = {};
  names.forEach((name, i) => {
    const xml = entryText(es, `xl/worksheets/sheet${i + 1}.xml`);
    const grid: Cell[][] = [];
    const styles = new Map<string, string>();
    for (const m of xml.matchAll(/<c r="([A-Z]+)(\d+)"( s="(\d+)")?( t="inlineStr")?>(.*?)<\/c>/g)) {
      const [, col, row, , style, inline, body] = m;
      const r = Number(row) - 1;
      const c = colIndex(col);
      grid[r] ??= [];
      grid[r][c] = inline ? unxml(/<t xml:space="preserve">([\s\S]*)<\/t>/.exec(body)![1]) : Number(/<v>(.*)<\/v>/.exec(body)![1]);
      if (style) styles.set(`${col}${row}`, style);
    }
    for (let r = 0; r < grid.length; r++) grid[r] = Array.from({ length: grid[r]?.length ?? 0 }, (_, c) => grid[r]?.[c] ?? null);
    sheets[name] = { xml, grid, styles };
  });
  return { names, sheets, all: es.map((e) => new TextDecoder().decode(e.data)).join("\n") };
}
/** Värdet bredvid etiketten i ett block på bladet Faktura (från och med raden `from`). */
const valueOf = (grid: Cell[][], label: string, from = 0): Cell => grid.slice(from).find((r) => r?.[0] === label)?.[1] ?? null;
const blockStarts = (grid: Cell[][]): number[] => grid.flatMap((r, i) => (r?.[0] === "Faktura" ? [i] : []));

async function exportFile(month: string, actor: Actor = lars()) {
  const r = await cmd(billingExportXlsx, { month }, actor);
  if (!r.ok) throw new Error(r.message);
  return { ...r, wb: await readWorkbook(r.content) };
}

/** Namn och personnummer på deltagarna – får aldrig finnas i filen. */
function expectNoPersonalData(text: string) {
  const digits = text.replace(/\D/g, "");
  for (const p of rows("persons")) {
    for (const n of [p.firstName, p.lastName].filter((x) => x && x.length >= 4)) expect(new RegExp(`\\b${n}\\b`).test(text), `namnet ${n}`).toBe(false);
    const pnr = normalizePnr(decodeTestPnr(p.personnummerEnc));
    if (pnr) expect(digits.includes(pnr), "personnummer").toBe(false);
  }
}

async function approveZeroWeeks(month: string) {
  const v = await qry(ekoRun, { month });
  for (const l of v.invoices.flatMap((x) => x.lines).filter((x) => x.needsApproval)) {
    for (const ch of l.checks.filter((c) => c.kind === "zero_week" && c.severity === "needs_approval")) {
      await cmd(billingApproveZeroWeek, { month, caseId: l.caseId, weekKey: ch.weekKey!, note: "Kontrollerat med samordnaren." });
    }
  }
}

describe("Excel-filen med fakturaunderlaget", () => {
  it("bladen Faktura, Fakturarader (en rad per artikel), Specifikation och Om underlaget – samma summor som körningen (Karims beslut 2026-12-03, H och H2)", async () => {
    const run = await qry(ekoRun, { month: "2027-01" });
    const f = await exportFile("2027-01");
    expect(f.filename).toBe("fakturaunderlag-2027-01.xlsx");
    expect(f.mime).toBe(XLSX_MIME);
    const { names, sheets, all } = f.wb;
    expect(names).toEqual(["Faktura", "Fakturarader", "Specifikation", "Om underlaget"]);
    // Ingen formel någonstans – text är alltid text.
    expect(all).not.toMatch(/<f[ >]/);
    const inv = run.invoices[0];
    const weekLines = inv.lines.filter((l) => l.bonusStep == null);

    // Fakturarader: en rad per artikel – deltagarveckorna per avtalsområde och progressionen per steg. Låst rubrikrad och autofilter.
    const lines = sheets.Fakturarader;
    expect(lines.grid[0]).toEqual([...LINE_COLUMNS]);
    expect(LINE_COLUMNS).toEqual(["Faktura", "Artikelnummer", "Benämning", "Antal", "Enhet", "À-pris exkl. moms", "Moms %", "Belopp exkl. moms"]);
    const data = lines.grid.slice(1);
    expect([f.invoices, f.rows]).toEqual([1, data.length]);
    expect(lines.xml).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(lines.xml).toContain(`<autoFilter ref="A1:H${data.length + 1}"/>`);
    const weeks = data.filter((r) => r[4] === "vecka");
    const areas = [...new Set(weekLines.map((l) => l.areaCode))].sort();
    expect(weeks.map((r) => r[2])).toEqual(expect.arrayContaining(areas.map((a) => `Deltagarveckor jan 2027 – avtalsområde ${a}`)));
    for (const r of weeks) {
      expect(r[0]).toBe("Faktura januari 2027");
      expect(String(r[2])).toMatch(/^Deltagarveckor jan 2027 – avtalsområde [A-L]$/);
      // Antal × à-pris = belopp på varje rad.
      expect(Math.round((r[3] as number) * (r[5] as number) * 100)).toBe(Math.round((r[7] as number) * 100));
    }
    // Summan per artikel är exakt summan av raderna per ärende (öre) – veckorna och beloppet.
    expect(weeks.reduce((n, r) => n + (r[3] as number), 0)).toBe(inv.quantity);
    expect(weeks.reduce((n, r) => n + Math.round((r[7] as number) * 100), 0)).toBe(weekLines.reduce((n, l) => n + l.amountOre, 0));
    expect(data.reduce((n, r) => n + Math.round((r[7] as number) * 100), 0)).toBe(inv.amountOre);
    // Progressionen: en rad per steg (artikel) med antalet steg – benämningen bara "Progression".
    const steps = data.filter((r) => r[4] === "st");
    expect(steps.map((r) => [r[1], r[2], r[3], r[4], r[6]])).toEqual([["BOT-BONUS-3", "Progression", 2, "st", 25], ["BOT-BONUS-5", "Progression", 2, "st", 25]]);
    expect(steps.reduce((n, r) => n + Math.round((r[7] as number) * 100), 0)).toBe(1600000);
    expect(lines.styles.get("F2")).toBe("4");
    expect(lines.styles.get("H2")).toBe("4");
    // Inget upparbetat, ingen anmärkning och inga ärendenummer på raderna.
    expect(JSON.stringify(data)).not.toMatch(/BOT-2\d-\d{4}|Upparbetat|Återstår|Tidigare fakturerat/);

    // Specifikation (H2): deltagarveckorna per ärendenummer, progressionen per ärende och steg och fakturans rader med summorna.
    const sp = sheets.Specifikation.grid;
    const at = (label: string) => sp.findIndex((r) => r?.[0] === label);
    expect(sp[0]?.[0]).toBe("Specifikation – Faktura januari 2027");
    const wh = at("Deltagarveckor") + 1;
    expect(sp[wh]).toEqual(["Ärendenummer", "Avtalsområde", "Veckor", "Antal veckor", "À-pris", "Belopp"]);
    const weekRows = sp.slice(wh + 1, wh + 1 + weekLines.length);
    expect(weekRows.map((r) => r[0])).toEqual([...weekLines].map((l) => l.caseNumber).sort());
    const w143 = weekRows.find((r) => r[0] === "BOT-26-0143")!;
    const l143 = weekLines.find((l) => l.caseNumber === "BOT-26-0143")!;
    expect(w143).toEqual(["BOT-26-0143", l143.areaCode, l143.lineText.split(" · ")[1], l143.quantity, l143.unitPriceOre / 100, l143.amountOre / 100]);
    expect(sp[wh + 1 + weekLines.length]).toEqual(["Summa", null, null, inv.quantity, null, weekLines.reduce((n, l) => n + l.amountOre, 0) / 100]);
    const ph = at("Progression") + 1;
    expect(sp[ph]).toEqual(["Ärendenummer", "Steg", "Antal", "Belopp"]);
    expect(sp.slice(ph + 1, ph + 5).map((r) => [r[0], r[1], r[2]])).toEqual([
      ["BOT-26-0008", "Steg 3", 1], ["BOT-26-0008", "Steg 5", 1], ["BOT-26-0027", "Steg 3", 1], ["BOT-26-0027", "Steg 5", 1],
    ]);
    expect(sp[ph + 5]).toEqual(["Summa", null, 4, 16000]);
    const rh = at("Fakturans rader") + 1;
    expect(sp[rh]).toEqual(["Benämning", "Antal", "Enhet", "À-pris", "Belopp"]);
    expect(sp.find((r) => r?.[0] === "Summa exkl. moms")?.[4]).toBe(inv.amountOre / 100);
    expect(sp.find((r) => r?.[0] === "Moms 25 %")?.[4]).toBe(inv.vat[0].vatOre / 100);
    expect(sp.find((r) => r?.[0] === "Summa inkl. moms")?.[4]).toBe((inv.amountOre + inv.vatOre) / 100);
    // H2: ingen förklarande text, inget upparbetat eller återstående, inga datum och aldrig ordet bonus.
    const specText = sheets.Specifikation.xml;
    expect(specText).not.toMatch(/bonus/i);
    expect(specText).not.toMatch(/upparbetat|återstå|tidigare fakturerat|debiterbar vecka|inskriven dag|steget nått/i);
    expect(specText).not.toMatch(/\d{1,2} (jan|feb|mars|apr|maj|juni|juli|aug|sep|okt|nov|dec) \d{4}/);

    // Faktura: ett block per faktura med fälten som i Fortnox och summorna – veckorna och stegen för sig.
    const g = sheets.Faktura.grid;
    const starts = blockStarts(g);
    expect(starts).toEqual([0]);
    expect(valueOf(g, "Bonussteg")).toBe(4);
    expect(valueOf(g, "Faktura")).toBe("Faktura januari 2027");
    expect(valueOf(g, "Avtal")).toBe("332026110 (dnr AVN/2026:00048)");
    expect(valueOf(g, "Period")).toBe("Januari 2027 · v. 1–4 2027 (4 jan 2027 – 31 jan 2027)");
    expect(valueOf(g, "Status")).toBe("Stoppad – beställarreferens saknas. Dessutom: veckor utan närvaro ska godkännas i Miljonmatch");
    expect(valueOf(g, "Er referens")).toBeNull();
    expect(valueOf(g, "Ert ordernummer")).toBeNull();
    expect(valueOf(g, "Kund")).toBe("Botkyrka kommun (org.nr 212000-2882)");
    expect(valueOf(g, "Kundnummer i Fortnox")).toBeNull();
    expect(valueOf(g, "Betalningsvillkor")).toBe("30 dagar");
    expect(valueOf(g, "Antal rader")).toBe(data.length);
    expect(valueOf(g, "Veckor")).toBe(357);
    // Veckorna 512 932 kr och stegen 16 000 kr.
    expect(valueOf(g, "Summa exkl. moms")).toBe(528932);
    expect(run.totalOre).toBe(52893200);
    const preview = (await qry(ekoPreview, { month: "2027-01", invoiceId: JAN })).preview!;
    expect(valueOf(g, "Öresavrundning")).toBe(preview.roundingOre / 100);
    expect(valueOf(g, "Att betala")).toBe(preview.grossRoundedOre / 100);
    expect(valueOf(g, "Fakturatext")).toBe(preview.invoiceText);
    expect(preview.invoiceText).toBe(
      "Avtal 332026110 (AVN/2026:00048). Deltagarveckor januari 2027 (v. 1–4): 125 ärenden, 357 deltagarveckor. Progression: 2 ärenden. Specifikation per ärendenummer i bilagan.",
    );
    const sumRow = g.findIndex((r) => r?.[0] === "Summa exkl. moms") + 1;
    expect(sheets.Faktura.styles.get(`B${sumRow}`)).toBe("4");

    // Om underlaget (bara för ekonomen): avtalet, månaden, reglerna och hur filen används i Fortnox – med bilagan.
    const about = sheets["Om underlaget"].grid.map((r) => r.filter((x) => x !== null).join(" | ")).join("\n");
    for (const t of [
      "Fakturaunderlag januari 2027", "332026110 (dnr AVN/2026:00048), Botkyrka kommun", "Januari 2027: v. 1–4 2027", "Debiterbar vecka", "Torsdagsregeln", "En faktura per avtal och månad",
      "Er referens = beställarreferensen", "Ert ordernummer lämnas tomt", "Peppol", "Markera som manuellt fakturerad", "Progression på fakturan", "utan avräkning upp till taket",
      "krediteras på nästa faktura", "Bifoga specifikationen",
    ]) {
      expect(about, t).toContain(t);
    }
    expect(about).toMatch(/Exporterad \| \d+ [a-z]+ \d{4} kl\. \d{2}:\d{2}/);
    expectNoPersonalData(all);
  });

  it("exporten loggas som export.billing med format xlsx – bara antal, inga ärendenummer eller belopp", async () => {
    const before = rows("audit_log").length;
    const f = await exportFile("2027-01");
    const log = rows("audit_log").slice(before);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ action: "export.billing", entity: "billing_run", entityId: "2027-01", actorId: "u-lars", contractId: "c-bot" });
    expect(log[0].details).toEqual({ format: "xlsx", invoices: 1, rows: f.wb.sheets.Fakturarader.grid.length - 1 });
  });

  it("bara ekonomen får exportera: alla andra roller nekas på servern och ingenting loggas", async () => {
    const before = rows("audit_log").filter((l) => l.action === "export.billing").length;
    for (const who of [
      as("u-karin", "chef"), as("u-johan", "avtalsansvarig"), as("u-robin", "admin"), as("u-sara", "samordnare"), as("k-maria", "kommun_handlaggare"),
    ]) {
      await expect(cmd(billingExportXlsx, { month: "2027-01" }, who), who.role).rejects.toBeInstanceOf(ApiError);
    }
    const coach = listPersonas(rt.raw()).find((p) => p.actor.role === "coach")?.actor;
    expect(coach).toBeTruthy();
    await expect(cmd(billingExportXlsx, { month: "2027-01" }, coach!)).rejects.toBeInstanceOf(ApiError);
    expect(rows("audit_log").filter((l) => l.action === "export.billing")).toHaveLength(before);
  });

  it("exempelpris stoppar fakturan: statusen säger det och avtalsområdets rad står med artikeln", async () => {
    rt.store.updateRow("price_items", "pi-G", { exampleOnly: true });
    await cmd(invoiceSetBuyerRef, { month: "2027-01", invoiceId: JAN, reference: "55102938" });
    await approveZeroWeeks("2027-01");
    const { sheets } = (await exportFile("2027-01")).wb;
    expect(valueOf(sheets.Faktura.grid, "Status")).toBe("Stoppad – exempelpris i prislistan (avtalsområde G)");
    expect(valueOf(sheets.Faktura.grid, "Er referens")).toBe("55102938");
    const g = sheets.Fakturarader.grid.slice(1).filter((r) => r[1] === "BOT-G");
    expect(g.map((r) => r[2])).toEqual(["Deltagarveckor jan 2027 – avtalsområde G"]);
  });

  it("klar att skapa när referensen finns och veckorna utan närvaro är godkända", async () => {
    await cmd(invoiceSetBuyerRef, { month: "2027-01", invoiceId: JAN, reference: "55102938" });
    await approveZeroWeeks("2027-01");
    const { sheets } = (await exportFile("2027-01")).wb;
    expect(valueOf(sheets.Faktura.grid, "Status")).toBe("Klar att skapa");
  });

  it("december: fakturan som är skickad, tilläggsfakturan som returnerades och bonusfakturan – ett block per faktura och fakturanumret", async () => {
    const run = await qry(ekoRun, { month: "2026-12" });
    const bonus = (await qry(ekoBonus, { month: "2026-12" })).invoices;
    const invs = [...run.invoices, ...bonus];
    const { sheets } = (await exportFile("2026-12")).wb;
    const g = sheets.Faktura.grid;
    const starts = blockStarts(g);
    expect(starts).toHaveLength(invs.length);
    expect(starts.map((i) => g[i][1])).toEqual(invs.map((x) => x.title));
    expect(invs.map((x) => x.title)).toEqual(["Faktura december 2026", "Tilläggsfaktura 2 · december 2026", "Bonusfaktura december 2026"]);
    // Bonusfakturan i december är manuellt fakturerad (testdatat) med fakturanumret.
    expect(String(valueOf(g, "Status", starts[2]))).toMatch(/20261299/);
    const data = sheets.Fakturarader.grid.slice(1);
    invs.forEach((inv, k) => {
      expect(valueOf(g, "Summa exkl. moms", starts[k])).toBe(oreToKr(inv.amountOre));
      // Månadens fakturor: en rad per artikel; den äldre bonusfakturan: en rad per bonussteg.
      expect(valueOf(g, "Antal rader", starts[k])).toBe(k === 2 ? inv.lines.length : data.filter((r) => r[0] === inv.title).length);
      expect(data.filter((r) => r[0] === inv.title).reduce((n, r) => n + Math.round((r[7] as number) * 100), 0)).toBe(inv.amountOre);
    });
    const statuses = starts.map((i) => String(valueOf(g, "Status", i)));
    expect(statuses[0]).toMatch(/^Skickad \(Peppol\), fakturanummer \d+$/);
    expect(statuses.some((t) => t.startsWith("Returnerad av kommunen") && t.includes("krediteras och görs om") && t.includes("beställarreferensen är fel eller spärrad"))).toBe(true);
    // Specifikationen: ett block per månadens faktura (inte den äldre bonusfakturan).
    expect(sheets.Specifikation.grid.filter((r) => String(r?.[0] ?? "").startsWith("Specifikation – ")).map((r) => r[0])).toEqual([
      "Specifikation – Faktura december 2026", "Specifikation – Tilläggsfaktura 2 · december 2026",
    ]);
  });

  it("februari (pågår): stoppad av referensen och väntar på månadsskiftet", async () => {
    const { sheets } = (await exportFile("2027-02")).wb;
    expect(String(valueOf(sheets.Faktura.grid, "Status"))).toMatch(/^Stoppad – beställarreferens saknas\. Dessutom: .*månaden är inte slut, fakturan kan skapas från 1 mars 2027$/);
  });

  it("öre till kronor: heltal i öre delas en gång", () => {
    expect([152300, 12345, 1, 0, 51133200].map(oreToKr)).toEqual([1523, 123.45, 0.01, 0, 511332]);
  });
});
