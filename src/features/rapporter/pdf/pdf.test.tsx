// PDF:erna (react-pdf) byggs av samma vy-modell som HTML-pappret: varje rapporttyp renderas till en buffer i Node från
// testdatat (börjar med %PDF, minst en sida, metadata), innehåller samma rubriker och texter som pappret, och aldrig något
// som liknar ett personnummer. Den renderade PDF:en kontrolleras också (pdf-text.ts – det som faktiskt ritas): kryssen,
// långa texter som bryts mellan sidor, kolumnrubriker på varje sida, etiketten för en rapport som inte är levererad och
// veckodagen från avtalet.
import { Fragment, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderToBuffer } from "@react-pdf/renderer";
import { beforeAll, describe, expect, it } from "vitest";
import type { Actor, Role } from "@/api/roles";
import { listPersonas } from "@/data/actors";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import { decodeTestPnr } from "@/data/seed/pnr";
import { SEED_ABSENCE_CASE } from "@/data/seed/decisions-2026-11-25";
import { pct } from "@/core/format";
import { reportDocument, reportSnapshot, type ReportDocResult, type ReportDocView } from "../api";
import { customerFinalModel, customerMonthlyModel, customerWeeklyModel, customerWeeklySection, PLAN_LABELS_BEFORE_2026_12_02, type FinalModel, type MonthlyModel, type WeeklyModel } from "../model";
import { beforeDecision } from "../parity/decisions-2026-12-02.test-helper";
import { ReportDocument } from "../components/report-document";
import { metaTitle, ReportPdf } from "./documents";
import { pdfMultiUnicodeMappings, pdfPages, pdfText as renderedText, type PdfPage } from "./pdf-text";
import { AUTO_SUMMARY_MARK, NO_PROGRESSION_TEXT, plain } from "../report-helpers";
import { DRAFT_WATERMARK, P, PdfDocument, Table } from "./primitives";
import { registerPdfFonts } from "./theme";

let rt: MemoryRuntime;
beforeAll(() => {
  rt = createMemoryRuntime({ data: createSeed(), clock: demoClock(DEMO_START) });
  registerPdfFonts();
});
const as = (userId: string, role: Role): Actor => listPersonas(rt.raw()).find((p) => p.actor.userId === userId && p.actor.role === role)!.actor;
async function docOf(reportId: string, actor: Actor): Promise<ReportDocView> {
  const res = (await rt.run("query", reportDocument.key, { reportId }, actor)) as ReportDocResult;
  if (!res.ok) throw new Error(`${reportId}: ${res.reason}`);
  return res.doc;
}
const weeklyMaria = () => rt.store.rows("reports").find((r) => r.kind === "weekly_attendance" && r.recipientUserId === "k-maria" && r.week === "2027-W03")!.id;
const orderId = () => rt.store.rows("reports").find((r) => r.kind === "order_confirmation" && r.caseId === "case-260143")!.id;

// ---------------------------------------------------------------- Texten i PDF:en (react-pdf-trädet)
/**
 * All text i PDF-trädet: en rad per Text-element (inbäddade Text sätts ihop), i dokumentets ordning. Sidnumret (render) är inte med.
 * dropColumn: tabeller (Table) med en kolumn med den rubriken läses utan den kolumnen – rubriken och cellen på samma plats i varje rad.
 */
function pdfText(node: ReactNode, opts: { dropColumn?: string } = {}): string[] {
  const out: string[] = [];
  const inline = (n: ReactNode): string => {
    if (n == null || typeof n === "boolean") return "";
    if (typeof n === "string" || typeof n === "number") return String(n);
    if (Array.isArray(n)) return n.map(inline).join("");
    if (isValidElement(n)) {
      const el = n as ReactElement<{ children?: ReactNode }>;
      if (typeof el.type === "function") return inline((el.type as (p: unknown) => ReactNode)(el.props));
      return inline(el.props.children);
    }
    return "";
  };
  const walk = (n: ReactNode) => {
    if (n == null || typeof n === "boolean") return;
    if (typeof n === "string" || typeof n === "number") {
      out.push(String(n));
      return;
    }
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    const el = n as ReactElement<{ children?: ReactNode }>;
    if (el.type === Table && opts.dropColumn) {
      const t = el.props as unknown as Parameters<typeof Table>[0];
      const i = t.cols.findIndex((c) => c.label === opts.dropColumn);
      const drop = <X,>(xs: readonly X[]) => xs.filter((_, k) => k !== i);
      if (i >= 0) return walk(Table({ cols: drop(t.cols), rows: t.rows.map((r) => ({ ...r, cells: drop(r.cells) })), foot: t.foot && drop(t.foot) }));
    }
    if (typeof el.type === "function") return walk((el.type as (p: unknown) => ReactNode)(el.props));
    if (el.type === "TEXT") {
      out.push(inline(el.props.children));
      return;
    }
    if ((el.type as unknown) === Fragment || typeof el.type === "string") walk(el.props.children);
  };
  walk(node);
  return out.filter((t) => t.trim() !== "");
}
const squash = (s: string) => s.replace(/\s+/g, "");

/** jsdom (finns som utvecklingsberoende, utan typer) – bara för att läsa HTML-pappret. */
type Dom = { window: { document: Document } };
let JSDOM: new (html: string) => Dom;
beforeAll(async () => {
  const name = "jsdom";
  JSDOM = ((await import(/* @vite-ignore */ name)) as { JSDOM: typeof JSDOM }).JSDOM;
});

/**
 * Texterna i HTML-pappret (rubriker, stycken, tabellceller, nyckel–värde, listor och informationsblocket). sr-only räknas inte.
 * dropColumn: tabeller med en kolumn med den rubriken läses utan den kolumnen – rubriken och cellen på samma plats i varje rad.
 */
function htmlBlocks(doc: ReportDocView, opts: { dropColumn?: string } = {}): string[] {
  const dom = new JSDOM(renderToStaticMarkup(<ReportDocument doc={doc} />));
  const d = dom.window.document;
  d.querySelectorAll(".sr-only").forEach((e) => e.remove());
  if (opts.dropColumn) {
    for (const table of d.querySelectorAll("table")) {
      const i = [...table.querySelectorAll("thead th")].findIndex((th) => (th.textContent ?? "").trim() === opts.dropColumn);
      if (i >= 0) table.querySelectorAll("tr").forEach((tr) => tr.children[i]?.remove());
    }
  }
  return [...d.querySelectorAll("h1, h2, h3, p, th, td, dt, dd, li, .text-right > div, [data-print=paper] > div")]
    .map((e) => (e.textContent ?? "").trim())
    .filter(Boolean);
}

const PNR_LIKE = [/\b(19|20)?\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[-+]\d{4}\b/, /\b(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{4}\b/];

// ---------------------------------------------------------------- Fallen
type Case = { name: string; id: () => string; actor: () => Actor; delivered: boolean };
const CASES: Case[] = [
  { name: "månadsrapport, utkast (Nadia januari)", id: () => "rep-16011", actor: () => as("u-amira", "coach"), delivered: false },
  { name: "månadsrapport, levererad (Nadia december, ögonblicksbild)", id: () => "rep-16008", actor: () => as("k-maria", "kommun_handlaggare"), delivered: true },
  { name: "slutrapport, levererad", id: () => "rep-16258", actor: () => as("u-sara", "samordnare"), delivered: true },
  { name: "veckorapport, väntar på närvaro (med skyddat ärende)", id: () => "rep-16692", actor: () => as("u-sara", "samordnare"), delivered: false },
  { name: "veckorapport, levererad, kommunens vy", id: weeklyMaria, actor: () => as("k-maria", "kommun_handlaggare"), delivered: true },
  { name: "orderbekräftelse", id: orderId, actor: () => as("u-sara", "samordnare"), delivered: true },
  // Beställarrapporten lämnas till kommunen utanför portalen (beslut 2026-10-07) – avtalsansvarig hämtar PDF:en.
  { name: "beställarrapport, levererad", id: () => "rep-16698", actor: () => as("u-johan", "avtalsansvarig"), delivered: true },
  { name: "beställarrapport, utkast", id: () => "rep-16699", actor: () => as("u-johan", "avtalsansvarig"), delivered: false },
];

describe("PDF för varje rapporttyp", () => {
  const pnrs = () => rt.store.rows("persons").map((p) => (p.personnummerEnc ? decodeTestPnr(p.personnummerEnc) : "")).filter(Boolean);

  for (const c of CASES) {
    it(`${c.name}: renderas till en PDF med metadata, samma texter som pappret och inga personnummer`, async () => {
      const doc = await docOf(c.id(), c.actor());
      const buf = await renderToBuffer(<ReportPdf doc={doc} />);
      expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      const raw = buf.toString("latin1");
      expect((raw.match(/\/Type \/Page[^s]/g) ?? []).length).toBeGreaterThanOrEqual(1);
      expect(raw).toContain("/Lang (sv)");
      expect(raw).toMatch(/\/Author/);
      // Metadata: rubrik och ärendenummer – aldrig namn.
      const title = metaTitle(doc);
      if ("participant" in doc) expect(title).not.toContain(doc.participant);
      expect(title).toMatch(/^(Månadsrapport|Slutrapport|Veckorapport närvaro|Orderbekräftelse|Beställarrapport)/);

      const texts = pdfText(<ReportPdf doc={doc} />);
      const all = texts.join("\n");
      // Samma rubriker och texter som HTML-pappret (whitespace räknas inte).
      const flat = squash(texts.join(""));
      const missing = htmlBlocks(doc).filter((b) => !flat.includes(squash(b)));
      expect(missing).toEqual([]);
      // Vattenstämpeln bara på rapporter som inte är levererade.
      expect(all.includes(DRAFT_WATERMARK)).toBe(!c.delivered);
      expect(all).toContain("Miljonbemanning AB · Miljonmatch");
      // Inga personnummer – varken i PDF-texten eller i dokumentet den byggs av.
      const json = JSON.stringify(doc);
      for (const re of PNR_LIKE) {
        expect(all).not.toMatch(re);
        expect(json).not.toMatch(re);
      }
      for (const p of pnrs()) {
        expect(squash(all)).not.toContain(p.replace(/\D/g, "").slice(-10));
      }
    }, 30_000);
  }

  it("namn med tecken utanför latin (ž, ć, ı) ritas med reservtypsnittet", async () => {
    const doc = await docOf("rep-16011", as("u-amira", "coach"));
    const buf = await renderToBuffer(<ReportPdf doc={{ ...doc, participant: "Emir Hodžić Aydın" } as ReportDocView} />);
    expect(buf.subarray(0, 4).toString("latin1")).toBe("%PDF");
    // Två typsnitt (latin och latin-ext) är inbäddade.
    expect((buf.toString("latin1").match(/\/FontFile2/g) ?? []).length).toBeGreaterThanOrEqual(2);
  }, 30_000);
});

// ---------------------------------------------------------------- Beslut 2026-10-07 (synpunkt #10 och #12)
/** Sektionen med rubriken som börjar med `heading` i HTML-pappret. */
function htmlSection(doc: ReportDocView, heading: string): Element {
  const d = new JSDOM(renderToStaticMarkup(<ReportDocument doc={doc} />)).window.document;
  const h = [...d.querySelectorAll("section > h2")].find((e) => (e.textContent ?? "").trim().startsWith(heading));
  if (!h?.parentElement) throw new Error(`${heading} saknas`);
  return h.parentElement;
}
const MONEY_TEXT = /\d\s?kr\b|kronor|värde|pris/i;

describe("orderbekräftelsen och månadsrapportens närvaro (beslut 2026-10-07)", () => {
  it("orderbekräftelsen (HTML och PDF) har inget pris och inget ordervärde – bara omfattningen; samma för kommunen och internt", async () => {
    for (const actor of [as("u-sara", "samordnare"), as("u-johan", "avtalsansvarig"), as("k-maria", "kommun_handlaggare")]) {
      const doc = await docOf(orderId(), actor);
      if (doc.kind !== "order_confirmation") throw new Error(doc.kind);
      const html = htmlBlocks(doc).join("\n");
      const pdf = pdfText(<ReportPdf doc={doc} />).join("\n");
      for (const text of [html, pdf]) {
        expect(text).not.toMatch(MONEY_TEXT);
        expect(text).toContain("Planerad omfattning");
        expect(text).toContain(doc.m.period);
        expect(text).not.toMatch(/Saknas – måste kompletteras/);
      }
      expect(JSON.stringify(doc)).not.toMatch(/"price"/);
      expect(squash(htmlSection(doc, "Insatsen").textContent ?? "")).toContain(squash(`Planerad omfattning${doc.m.period}`));
    }
  });

  it("månadsrapportens avsnitt 2 heter Närvaro och har exakt två rader: perioden och närvarograden (HTML och PDF)", async () => {
    for (const [id, actor] of [["rep-16008", as("k-maria", "kommun_handlaggare")], ["rep-16011", as("u-amira", "coach")]] as const) {
      const doc = await docOf(id, actor);
      if (doc.kind !== "monthly") throw new Error(doc.kind);
      const sec = htmlSection(doc, "2.");
      expect(sec.querySelector("h2")?.textContent?.trim()).toBe("2. Närvaro");
      expect([...sec.querySelectorAll("dt")].map((e) => e.textContent?.trim())).toEqual(["Period", "Närvarograd"]);
      expect(sec.querySelectorAll("table")).toHaveLength(0);
      const dd = [...sec.querySelectorAll("dd")].map((e) => e.textContent?.trim());
      expect(dd[0]).toMatch(/^1–3[01] [a-zåäö]+ \d{4}$/);
      expect(dd[1]).toMatch(/^\d{1,3}\s%$|^–$/);
      expect(sec.textContent).toContain("Närvarograd = ");
      // Veckotabellen, orsakerna och upprepad frånvaro finns inte längre i rapporten (finns internt på fliken Närvaro).
      const all = htmlBlocks(doc).join("\n");
      const pdf = pdfText(<ReportPdf doc={doc} />).join("\n");
      for (const text of [all, pdf]) {
        expect(text).not.toMatch(/Giltig frånvaro per orsak|Upprepad ogiltig frånvaro:|Planerade tillfällen|Närvaro och frånvaro/);
        expect(text).toContain("2. Närvaro");
        expect(text).toContain(dd[1]!);
      }
    }
  });
});

// ---------------------------------------------------------------- Beslut 6 (2026-10-08): slutrapportens närvaro bara som närvarograd
describe("slutrapportens närvaro (beslut 6, 2026-10-08)", () => {
  it("avsnitt 2 heter Närvaro och har exakt två rader: hela perioden och närvarograden – samma i HTML och PDF; risken står kvar i avsnitt 6", async () => {
    for (const actor of [as("u-sara", "samordnare"), as("k-maria", "kommun_handlaggare")]) {
      const doc = await docOf("rep-16258", actor);
      if (doc.kind !== "final") throw new Error(doc.kind);
      const sec = htmlSection(doc, "2.");
      expect(sec.querySelector("h2")?.textContent?.trim()).toBe("2. Närvaro");
      expect([...sec.querySelectorAll("dt")].map((e) => e.textContent?.trim())).toEqual(["Period", "Närvarograd"]);
      expect(sec.querySelectorAll("table")).toHaveLength(0);
      const dd = [...sec.querySelectorAll("dd")].map((e) => e.textContent?.trim());
      expect(dd[0]).toBe(doc.m.period);
      expect(dd[0]).toMatch(/^\d{1,2} [a-zåäö]+ \d{4} – \d{1,2} [a-zåäö]+ \d{4}$/);
      expect(dd[1]).toMatch(/^\d{1,3}\s%$|^–$/);
      expect(sec.textContent).toContain("Närvarograd = ");
      const all = htmlBlocks(doc).join("\n");
      const pdf = pdfText(<ReportPdf doc={doc} />).join("\n");
      for (const text of [all, pdf]) {
        // Inga månadsrader, inga orsaker, inga antal – men risken "Upprepad ogiltig frånvaro" i avsnitt 6 om den finns.
        expect(text).not.toMatch(/Giltig frånvaro per orsak|Upprepad ogiltig frånvaro:|Planerade tillfällen|Närvaro och frånvaro|Totalt/);
        expect(text).toContain("2. Närvaro");
        expect(text).toContain(dd[1]!);
        expect(text).toContain("6. Avvikelse, risk och åtgärd");
        if (doc.m.deviations.repeated.hit) expect(text).toContain("Upprepad ogiltig frånvaro (");
      }
      // Den renderade PDF:en: inget av det borttagna ritas.
      expect(renderedText(await render(doc))).not.toMatch(/Giltig frånvaro per orsak|Planerade tillfällen|Ogiltig frånvaro\b/);
    }
  }, 30_000);
});

// ---------------------------------------------------------------- Fynd 9 (2026-10-08): "fi"-ligaturen i textlagret
describe("textlagret i PDF:en (fynd 9, 2026-10-08)", () => {
  it("varje teckenkod står för exakt ett tecken – ord med fi och fl går att söka och kopiera", async () => {
    const buf = await renderToBuffer(
      <PdfDocument metaTitle="Test" title="Test" info={[["Avtal", "332026110"]]} label={null} watermark={false}>
        <P>Sofia Grahn – certifiering, Yrkesspecifika moment, identifierar, verifierat, flytt och fluga.</P>
      </PdfDocument>,
    );
    const pdf = new Uint8Array(buf);
    expect(pdfMultiUnicodeMappings(pdf)).toEqual([]);
    const text = renderedText(pdf);
    for (const w of ["Sofia", "certifiering", "Yrkesspecifika", "identifierar", "verifierat", "flytt", "fluga"]) expect(text).toContain(w);
    expect(text).not.toContain("\ufb01");
    expect(text).not.toContain("�");
  }, 30_000);

  it("rapporterna (månadsrapport, slutrapport, orderbekräftelse) har inga flerteckensmappningar", async () => {
    for (const [id, actor] of [["rep-16008", as("k-maria", "kommun_handlaggare")], ["rep-16258", as("u-sara", "samordnare")], [orderId(), as("u-sara", "samordnare")]] as const) {
      const pdf = await render(await docOf(id, actor));
      expect(pdfMultiUnicodeMappings(pdf), id).toEqual([]);
      expect(renderedText(pdf), id).not.toContain("�");
    }
  }, 60_000);
});

// ---------------------------------------------------------------- Den renderade PDF:en
const render = async (doc: ReportDocView): Promise<Uint8Array> => new Uint8Array(await renderToBuffer(<ReportPdf doc={doc} />));
const isFooter = (t: string) => /^(Miljonbemanning AB · Miljonmatch|Sida \d+ av \d+)$/.test(t.trim());
const WATERMARK_TEXT = DRAFT_WATERMARK.toUpperCase();
/** Raderna i själva innehållet (inte sidfoten eller vattenstämpeln), med sidnummer. */
const bodyLines = (pages: PdfPage[]) =>
  pages.flatMap((p, i) => p.lines.filter((l) => !isFooter(l.text) && l.text.trim() !== WATERMARK_TEXT).map((l) => ({ ...l, page: i + 1 })));

describe("den renderade PDF:en", () => {
  it("kryssen i avsnitt 3 ritas – ett X per genomförd aktivitetstyp (månadsrapport och slutrapport)", async () => {
    for (const [id, actor] of [["rep-16008", as("k-maria", "kommun_handlaggare")], ["rep-16258", as("u-sara", "samordnare")]] as const) {
      const doc = await docOf(id, actor);
      if (doc.kind !== "monthly" && doc.kind !== "final") throw new Error(id);
      const done = doc.m.activities.types.filter((t) => doc.m.activities.done.includes(t)).length;
      expect(done, id).toBeGreaterThan(0);
      const pages = pdfPages(await render(doc));
      expect(bodyLines(pages).filter((l) => l.text === "X").length, id).toBe(done);
    }
  }, 30_000);

  it("lång sammanfattning (4000 tecken) och avvikelse (3 × 2000 tecken): all text kommer med och inget rinner ut över sidfoten", async () => {
    const doc = await docOf("rep-16008", as("k-maria", "kommun_handlaggare"));
    if (doc.kind !== "monthly" || !doc.m.assessment) throw new Error("rep-16008");
    // Ord som går att känna igen ("S000xxxxx S001xxxxx …"), så att det syns exakt vad som saknas.
    const long = (p: string, n: number) => Array.from({ length: n / 10 }, (_, i) => `${p}${String(i).padStart(3, "0")}xxxxx`).join(" ");
    const dv = doc.m.deviations;
    const item = { id: "dv-lang", date: "4 januari", status: "Öppen", follow: "Följs upp 1 februari", description: long("D", 2000), assessment: long("A", 2000), action: long("T", 2000) };
    const big = { ...doc, m: { ...doc.m, assessment: { ...doc.m.assessment, summary: long("S", 4000) }, deviations: { ...dv, items: [item, ...dv.items] } } } as ReportDocView;
    const pages = pdfPages(await render(big));
    const flat = squash(pages.flatMap((p) => p.lines.map((l) => l.text)).join(""));
    for (const p of ["S", "D", "A", "T"]) {
      const n = p === "S" ? 400 : 200;
      const missing = Array.from({ length: n }, (_, i) => `${p}${String(i).padStart(3, "0")}xxxxx`).filter((w) => !flat.includes(w));
      expect(missing, p).toEqual([]);
    }
    // Inget ritas i sidfotens område eller utanför sidan (sidfoten: 26 pt från nederkanten, innehållet slutar 58 pt upp).
    const low = bodyLines(pages).filter((l) => l.y < 50 || l.y > 842);
    expect(low).toEqual([]);
    pages.forEach((p, i) => expect(p.lines.map((l) => l.text)).toContain(`Sida ${i + 1} av ${pages.length}`));
    // Ett avsnitts rubrik hamnar aldrig ensam sist på en sida.
    for (const [i, p] of pages.entries()) {
      if (i === pages.length - 1) continue;
      const lines = bodyLines([p]);
      const last = lines.reduce((a, b) => (b.y < a.y ? b : a));
      expect(last.text, `sida ${i + 1}`).not.toMatch(/^\d\. [A-ZÅÄÖ ]+/);
    }
  }, 30_000);

  it("tabellens kolumnrubriker upprepas överst på nästa sida (veckorapporten med 28 deltagare)", async () => {
    const doc = await docOf("rep-16692", as("u-sara", "samordnare"));
    const pages = pdfPages(await render(doc));
    expect(pages.length).toBeGreaterThan(2);
    const top = (p: PdfPage) => bodyLines([p]).reduce((a, b) => (b.y > a.y ? b : a)).text;
    // Sida 2 börjar med sammanfattningstabellens rubrikrad, inte mitt i en deltagarrad.
    expect(top(pages[1])).toBe("Deltagare");
    expect(bodyLines([pages[1]]).filter((l) => l.y > bodyLines([pages[1]]).reduce((a, b) => (b.y > a.y ? b : a)).y - 30).map((l) => l.text)).toEqual(
      expect.arrayContaining(["Deltagare", "Närvaro", "Risk"]),
    );
  }, 30_000);

  it("godkänd men inte levererad: etiketten \"Utkast – inte levererad\" står i antracit överst, inte bara i vattenstämpeln", async () => {
    const approved = rt.store.rows("reports").find((r) => r.kind === "monthly" && r.status === "approved")!;
    const doc = await docOf(approved.id, as("u-sara", "samordnare"));
    const first = pdfPages(await render(doc))[0].lines.filter((l) => l.text.trim() === WATERMARK_TEXT);
    // Etiketten (vågrät, överst) och vattenstämpeln.
    expect(first).toHaveLength(2);
    const delivered = renderedText(await render(await docOf("rep-16008", as("k-maria", "kommun_handlaggare"))));
    expect(delivered).not.toContain(WATERMARK_TEXT);
  }, 30_000);

  it("veckorapportens fasta text: veckodagen och klockslaget kommer från avtalet (sla veckorapport_publicering)", async () => {
    const original = structuredClone(rt.store.getRow("contracts", "c-bot")!.config);
    const sla = original.sla!.map((r) => (r.key === "veckorapport_publicering" ? { ...r, weekday: 1, time: "12:00" } : r));
    rt.store.updateRow("contracts", "c-bot", { config: { ...original, sla } });
    try {
      const doc = await docOf(weeklyMaria(), as("k-maria", "kommun_handlaggare"));
      const want = "senast tisdag klockan 12.00 för föregående vecka";
      expect(squash(renderedText(await render(doc)))).toContain(squash(want));
      expect(squash(htmlBlocks(doc).join(" "))).toContain(squash(want));
    } finally {
      rt.store.updateRow("contracts", "c-bot", { config: original });
    }
    const doc = await docOf(weeklyMaria(), as("k-maria", "kommun_handlaggare"));
    expect(squash(renderedText(await render(doc)))).toContain(squash("senast måndag klockan 16.00 för föregående vecka"));
  }, 30_000);
});

// ---------------------------------------------------------------- Granskningen inför mötet med Botkyrka (2026-10-13)
/** Värdet efter en etikett (Kv: etiketten och värdet står efter varandra). */
const valueAfter = (texts: string[], label: string) => texts[texts.indexOf(label) + 1];

describe("granskningen av rapporterna (2026-10-13)", () => {
  const KRYSS = "Kryss betyder minst en registrerad aktivitet av typen i en godkänd avstämning.";
  it("månadsrapport och slutrapport (HTML och PDF): ingen intern text om mall 02 – månadsrapporten förklarar kryssen", async () => {
    for (const [id, actor] of [["rep-16008", as("k-maria", "kommun_handlaggare")], ["rep-16011", as("u-amira", "coach")], ["rep-16258", as("u-sara", "samordnare")]] as const) {
      const doc = await docOf(id, actor);
      const html = squash(htmlBlocks(doc).join(" "));
      const pdf = squash(renderedText(await render(doc)));
      for (const t of [html, pdf]) {
        expect(t, id).not.toContain(squash("mall 02"));
        expect(t, id).not.toContain(squash("Aktivitetstyperna är exempel"));
      }
      if (doc.kind === "monthly") {
        expect(html, id).toContain(squash(KRYSS));
        expect(pdf, id).toContain(squash(KRYSS));
      }
    }
  }, 30_000);

  it("beställarrapporten (HTML och PDF): avvikelser med exakt antal (Karims beslut 2026-11-25), ingen rad Mottagare och inga ord om prototypen", async () => {
    const base = await docOf("rep-16698", as("u-johan", "avtalsansvarig"));
    if (base.kind !== "customer_summary") throw new Error("rep-16698");
    // Avtalets text om resultatdefinitionen ("Preliminärt i prototypen: …") står inte längre i rapporten (inga hjälptexter).
    expect("resultNote" in base).toBe(false);
    // Avvikelserna per typ (Karims beslut 2026-11-25): ogiltig frånvaro över 20 % och övriga – summan bara i en äldre ögonblicksbild.
    for (const [absence, other, contractDeviations, wantAbsence, wantOther, wantContract] of [[1, 2, 3, "1", "2", "3"], [0, 0, 1, "0", "0", "1"], [3, 4, 0, "3", "4", "0"]] as const) {
      const doc = { ...base, m: { ...base.m, deviations: absence + other, deviationsByKind: { absence, other, absencePercentAbove: 20 }, contractDeviations } } as ReportDocView;
      const html = htmlBlocks(doc);
      const pdf = pdfText(<ReportPdf doc={doc} />);
      for (const texts of [html, pdf]) {
        expect(valueAfter(texts, "Ogiltig frånvaro över 20 %")).toBe(wantAbsence);
        expect(valueAfter(texts, "Övriga avvikelser")).toBe(wantOther);
        expect(texts).not.toContain("Avvikelser på deltagarnivå");
        expect(valueAfter(texts, "Avtalsavvikelser")).toBe(wantContract);
        expect(texts.filter((t) => /^Mottagare\b/.test(t))).toEqual([]);
        expect(texts.join("\n")).not.toMatch(/prototyp/i);
      }
      const rendered = renderedText(await render(doc));
      expect(rendered).not.toMatch(/Mottagare|prototyp/i);
    }
  }, 60_000);

  it("beställarrapportens resultattabell: rubrikraden står aldrig ensam på en sida – rubriken och alla tre raderna hålls ihop", async () => {
    const base = await docOf("rep-16698", as("u-johan", "avtalsansvarig"));
    if (base.kind !== "customer_summary") throw new Error("rep-16698");
    // Fler yrkesområden flyttar resultattabellen nedåt, så att sidbrytningen hamnar före, i och efter tabellen.
    for (let extra = 0; extra <= 14; extra++) {
      const areas = [...base.m.byArea, ...Array.from({ length: extra }, (_, i) => ({ ...base.m.byArea[0], code: `X${i}`, name: `Testområde ${i + 1}` }))];
      const doc = { ...base, m: { ...base.m, byArea: areas } } as ReportDocView;
      const lines = bodyLines(pdfPages(await render(doc)));
      const pagesWith = (t: string) => [...new Set(lines.filter((l) => l.text.trim() === t).map((l) => l.page))];
      const head = pagesWith("Period");
      expect(head, `extra ${extra}`).toHaveLength(1);
      for (const row of ["Rullande 6 månader", "Sedan avtalets start"]) expect(pagesWith(row), `extra ${extra}: ${row}`).toEqual(head);
    }
  }, 120_000);
});

// ---------------------------------------------------------------- Karims beslut 2026-11-25: kommunen ser inte närvarons detaljer
describe("kommunens månads- och slutrapport: bara närvarograden lämnas ut – dokumentet ser likadant ut (Karims beslut 2026-11-25)", () => {
  const KOMMUN = ["k-maria", "k-ahmed", "k-linda", "k-omar"];
  /** Levererade månads- och slutrapporter till kommunens handläggare (den senaste versionen, som kommunen ser). */
  const delivered = () =>
    rt.store.rows("reports").filter((r) => (r.kind === "monthly" || r.kind === "final") && !!r.deliveredAt && !r.superseded && r.deliveredTo.some((u) => KOMMUN.includes(u)));
  const DETAIL_KEYS = /"(weeks|months|reasons|planned|present|late|absentValid|unregistered)"/;

  it("svaret till kommunen har inga veckor, månader, antal, orsaker eller upprepad frånvaro – Miljonbemanning får hela modellen", async () => {
    const reps = delivered();
    expect(reps.filter((r) => r.kind === "monthly").length).toBeGreaterThan(5);
    expect(reps.filter((r) => r.kind === "final").length).toBeGreaterThan(0);
    let hits = 0;
    for (const r of reps) {
      const kom = await docOf(r.id, as(r.deliveredTo.find((u) => KOMMUN.includes(u))!, "kommun_handlaggare"));
      const mb = await docOf(r.id, as("u-sara", "samordnare"));
      if ((kom.kind !== "monthly" && kom.kind !== "final") || kom.kind !== mb.kind) throw new Error(`${r.id}: ${kom.kind}`);
      // Kommunen: bara närvarograden.
      expect([r.id, Object.keys(kom.m.total)]).toEqual([r.id, ["rate"]]);
      for (const key of ["weeks", "months", "reasons", "repeated"]) expect(kom.m, `${r.id} ${key}`).not.toHaveProperty(key);
      expect([r.id, DETAIL_KEYS.test(JSON.stringify(kom))]).toEqual([r.id, false]);
      // Avsnitt 6: risken bara när regeln slår till – annars inget antal.
      if (!kom.m.deviations.repeated.hit) expect([r.id, kom.m.deviations.repeated.count]).toEqual([r.id, 0]);
      else hits++;
      // Miljonbemanning: hela modellen, och kommunens vy är exakt den utan detaljerna.
      const full = mb.m as Record<string, unknown>;
      expect([r.id, mb.kind === "monthly" ? Array.isArray(full.weeks) : Array.isArray(full.months)]).toEqual([r.id, true]);
      expect([r.id, Object.keys(full.total as object).sort()]).toEqual([r.id, ["absentInvalid", "absentValid", "late", "planned", "present", "rate", "reasons", "unregistered"]]);
      expect(kom.m).toEqual(mb.kind === "monthly" ? customerMonthlyModel(mb.m as Parameters<typeof customerMonthlyModel>[0]) : customerFinalModel(mb.m as Parameters<typeof customerFinalModel>[0]));
      // Avsnitt 3 och 4 (Karims beslut 2026-12-02): kommunen får inte dokumentationen och bara raderna som avsnitt 4 visar (nivå 3).
      // Miljonbemanning har kvar texten och alla rader (resultatfilen och kontrollen av levererade rapporter läser dem).
      expect([r.id, kom.m.docTextHidden, "docText" in kom.m]).toEqual([r.id, true, false]);
      expect([r.id, typeof (mb.m as MonthlyModel | FinalModel).docText]).toEqual([r.id, "string"]);
      if (kom.kind === "monthly" && mb.kind === "monthly" && kom.m.progression && mb.m.progression) {
        const shown = mb.m.progression.shown!;
        expect([r.id, kom.m.progression.shown, kom.m.progression.rows.map((x) => x.key)]).toEqual([r.id, shown, shown]);
        expect([r.id, mb.m.progression.rows.length]).toEqual([r.id, (mb.m as MonthlyModel).progression!.rows.length]);
        expect([r.id, mb.m.progression.rows.filter((x) => shown.includes(x.key)).every((x) => x.level.startsWith("3 "))]).toEqual([r.id, true]);
        expect([r.id, mb.m.progression.rows.filter((x) => !shown.includes(x.key)).some((x) => x.level.startsWith("3 "))]).toEqual([r.id, false]);
      }
      // Samma text i HTML-pappret och i PDF:en (react-pdf-trädet) för kommunen och för Miljonbemanning.
      expect([r.id, htmlBlocks(kom)]).toEqual([r.id, htmlBlocks(mb)]);
      expect([r.id, pdfText(<ReportPdf doc={kom} />)]).toEqual([r.id, pdfText(<ReportPdf doc={mb} />)]);
    }
    expect(hits, "testdatat har en rapport där risken Upprepad ogiltig frånvaro står i avsnitt 6").toBeGreaterThan(0);
  }, 120_000);

  it("den renderade PDF:en är likadan för kommunen och Miljonbemanning (text och läge) – månadsrapport och slutrapport", async () => {
    // Också en rapport där risken "Upprepad ogiltig frånvaro" står i avsnitt 6 (antal och regel visas då för kommunen).
    let withRisk: string | null = null;
    for (const r of delivered()) {
      const mb = await docOf(r.id, as("u-sara", "samordnare"));
      if ((mb.kind === "monthly" || mb.kind === "final") && mb.m.deviations.repeated.hit) {
        withRisk = r.id;
        break;
      }
    }
    expect(withRisk).not.toBeNull();
    for (const id of ["rep-16008", "rep-16258", withRisk!]) {
      const r = rt.store.rows("reports").find((x) => x.id === id)!;
      const kom = await docOf(id, as(r.deliveredTo.find((u) => KOMMUN.includes(u))!, "kommun_handlaggare"));
      const mb = await docOf(id, as("u-sara", "samordnare"));
      expect([id, pdfPages(await render(kom))]).toEqual([id, pdfPages(await render(mb))]);
    }
  }, 120_000);
});

// ---------------------------------------------------------------- Karims beslut 2026-12-02: kommunens veckorapport bara i procent
type WeeklyDocView = Extract<ReportDocView, { kind: "weekly_attendance" }>;

/** De element i `all` som inte är med i `sub`, om `sub` är `all` med några element borttagna (samma ordning) – annars null. */
function removedFrom(all: readonly string[], sub: readonly string[]): string[] | null {
  const removed: string[] = [];
  let j = 0;
  for (const x of all) {
    if (j < sub.length && x === sub[j]) j++;
    else removed.push(x);
  }
  return j === sub.length ? removed : null;
}

/** Veckorapportens första tabell (Sammanfattning) i HTML-pappret: kolumnrubrikerna och cellernas text per rad. */
function htmlSummaryTable(doc: ReportDocView): { heads: string[]; rows: string[][] } {
  const d = new JSDOM(renderToStaticMarkup(<ReportDocument doc={doc} />)).window.document;
  const table = d.querySelector("section table");
  const text = (e: Element) => (e.textContent ?? "").trim();
  return {
    heads: [...(table?.querySelectorAll("thead th") ?? [])].map(text),
    rows: [...(table?.querySelectorAll("tbody tr") ?? [])].map((tr) => [...tr.querySelectorAll("td")].map(text)),
  };
}

/** Om `run` står i följd någonstans i `all`. */
const hasRun = (all: readonly string[], run: readonly string[]) => all.some((_, i) => run.every((x, k) => all[i + k] === x));

describe("kommunens veckorapport om närvaro: bara närvarograden per deltagare – samma dokument utan detaljerna (Karims beslut 2026-12-02)", () => {
  const KOMMUN = ["k-maria", "k-ahmed", "k-linda", "k-omar"];
  /** Levererade veckorapporter till kommunens handläggare (den senaste versionen, som kommunen ser). */
  const delivered = () => rt.store.rows("reports").filter((r) => r.kind === "weekly_attendance" && !!r.deliveredAt && !r.superseded && r.deliveredTo.some((u) => KOMMUN.includes(u)));
  const kommunOf = (id: string) => as(rt.store.getRow("reports", id)!.deliveredTo.find((u) => KOMMUN.includes(u))!, "kommun_handlaggare");
  const sara = () => as("u-sara", "samordnare");
  type KomDoc = Extract<WeeklyDocView, { customer: true }>;
  type MbDoc = Extract<WeeklyDocView, { customer: false }>;
  async function weeklyOf(id: string, actor: Actor): Promise<WeeklyDocView> {
    const d = await docOf(id, actor);
    if (d.kind !== "weekly_attendance") throw new Error(`${id}: ${d.kind}`);
    return d;
  }
  /** Veckorapporten som kommunens handläggare får den (customer) – annars fel. */
  async function komOf(id: string, actor: Actor = kommunOf(id)): Promise<KomDoc> {
    const d = await weeklyOf(id, actor);
    if (!d.customer) throw new Error(`${id}: kommunen fick Miljonbemannings veckorapport`);
    return d;
  }
  /** Veckorapporten som Miljonbemanning (samordnaren) får den – annars fel. */
  async function mbOf(id: string): Promise<MbDoc> {
    const d = await weeklyOf(id, sara());
    if (d.customer) throw new Error(`${id}: Miljonbemanning fick kommunens veckorapport`);
    return d;
  }
  /** Närvarons detaljer: tillfällen, tider, orsaker, sena ankomster, antal, åtgärder, risk och uppehåll. */
  const DETAIL_KEYS = /"(rows|stats|startsAt|reason|reasons|planned|present|late|absentValid|absentInvalid|unregistered|actions|risk|paused)"/;
  /** Ett tillfälle ("Måndag 18 januari klockan 13.00") – inte den fasta texten ("senast måndag klockan 16.00"). */
  const SESSION = /(Måndag|Tisdag|Onsdag|Torsdag|Fredag|Lördag|Söndag) \d{1,2} \S+ klockan/;
  const DETAIL_TEXT = /Planerade tillfällen|Giltig frånvaro|Ogiltig frånvaro|ej registrerade|Ej registrerad|Uppehåll|Risk|Åtgärd|Orsak|tillfällen och åtgärder|Närvarograd = /;
  /** Kommunens kolumn med närvarograden per deltagare. */
  const RATE = "Närvarograd";
  /** Kolumnerna i Miljonbemannings sammanfattningstabell – oförändrade av beslutet. */
  const MB_COLUMNS = ["Deltagare", "Närvaro", "Giltig frånvaro", "Ogiltig frånvaro", "Risk"];
  /** Kommunens vy av Miljonbemannings dokument: samma dokument, och per deltagare bara närvarograden (customerWeeklyModel). */
  const projected = (mb: MbDoc): KomDoc => {
    const { sections: _none, ...head } = customerWeeklyModel({ ...mb.m, sections: [] });
    void _none;
    return { ...mb, customer: true, m: head, sections: mb.sections.map((s) => (s.restricted ? s : { ...customerWeeklySection(s), restricted: false, name: s.name })) };
  };

  it("svaret till kommunen har per deltagare bara ärendet, namnet och närvarograden – exakt Miljonbemannings rapport utan detaljerna", async () => {
    const reps = delivered();
    expect(reps.length).toBeGreaterThan(50);
    let sessions = 0;
    let withoutRegistered = 0;
    for (const r of reps) {
      const kom = await komOf(r.id);
      const mb = await mbOf(r.id);
      expect([r.id, kom.customer, mb.customer]).toEqual([r.id, true, false]);
      expect([r.id, Object.keys(kom.m).sort()]).toEqual([r.id, ["kind", "now", "recipientUserId", "week"]]);
      for (const sec of kom.sections) expect([r.id, Object.keys(sec).sort()]).toEqual([r.id, sec.restricted ? ["caseId", "caseNumber", "restricted"] : ["caseId", "caseNumber", "name", "rate", "restricted"]]);
      const json = JSON.stringify(kom);
      expect([r.id, DETAIL_KEYS.test(json)]).toEqual([r.id, false]);
      // Inga tillfällen: inget id för veckans tillfällen i svaret.
      const ids = mb.sections.flatMap((sec) => (sec.restricted ? [] : sec.rows.map((x) => x.id)));
      sessions += ids.length;
      expect([r.id, ids.filter((id) => json.includes(`"${id}"`))]).toEqual([r.id, []]);
      // Miljonbemanning får hela rapporten, och kommunens vy är exakt den utan detaljerna.
      expect(kom).toEqual(projected(mb));
      withoutRegistered += kom.sections.filter((sec) => !sec.restricted && sec.rate === null).length;
    }
    expect(sessions, "Miljonbemannings veckorapporter har tillfällena").toBeGreaterThan(100);
    expect(withoutRegistered, "testdatat har deltagare utan registrerade tillfällen under veckan").toBeGreaterThan(0);
  }, 120_000);

  it("HTML-pappret och PDF:en (react-pdf-trädet): Miljonbemannings dokument utan detaljerna och med närvarograden per deltagare – – utan registrerade tillfällen", async () => {
    let dashes = 0;
    for (const r of delivered()) {
      const kom = await komOf(r.id);
      const mb = await mbOf(r.id);
      // Samma dokument i samma ordning – utan kolumnen Närvarograd är kommunens texter Miljonbemannings med detaljerna borttagna.
      const html = removedFrom(htmlBlocks(mb), htmlBlocks(kom, { dropColumn: RATE }));
      expect([r.id, html !== null]).toEqual([r.id, true]);
      expect([r.id, html!.includes("Deltagare – tillfällen och åtgärder")]).toEqual([r.id, true]);
      const tree = removedFrom(pdfText(<ReportPdf doc={mb} />), pdfText(<ReportPdf doc={kom} />, { dropColumn: RATE }));
      expect([r.id, tree !== null]).toEqual([r.id, true]);
      // Det enda kommunen har som Miljonbemannings rapport inte har: kolumnen Närvarograd – rubriken och en procentsats per
      // deltagare, i tabellens ordning.
      const added = [RATE, ...kom.sections.map((sec) => (sec.restricted ? "–" : pct(sec.rate, 0)))];
      expect([r.id, removedFrom(htmlBlocks(kom), htmlBlocks(kom, { dropColumn: RATE }))]).toEqual([r.id, added]);
      expect([r.id, removedFrom(pdfText(<ReportPdf doc={kom} />), pdfText(<ReportPdf doc={kom} />, { dropColumn: RATE }))]).toEqual([r.id, added]);
      // Kommunen: inga tillfällen, tider, orsaker, antal, åtgärder eller risk.
      for (const t of [...htmlBlocks(kom), ...pdfText(<ReportPdf doc={kom} />)]) {
        expect([r.id, t, SESSION.test(t) || DETAIL_TEXT.test(t)]).toEqual([r.id, t, false]);
      }
      // Tabellen: deltagaren och närvarograden i procent – samma procent som i Miljonbemannings tabell, och – (inte 0 %) när
      // inget tillfälle i veckan är registrerat.
      const open = mb.sections.filter((sec): sec is Extract<typeof sec, { restricted: false }> => !sec.restricted);
      const { heads, rows } = htmlSummaryTable(kom);
      expect([r.id, heads]).toEqual([r.id, kom.sections.length ? ["Deltagare", RATE] : []]);
      expect([r.id, rows]).toEqual([r.id, open.map((sec) => [`${sec.name}${sec.caseNumber}`, pct(sec.stats.rate, 0)])]);
      // Miljonbemannings tabell är oförändrad: samma kolumner som före beslutet, och samma deltagare i samma ordning.
      const mbTable = htmlSummaryTable(mb);
      expect([r.id, mbTable.heads]).toEqual([r.id, open.length ? MB_COLUMNS : []]);
      expect([r.id, mbTable.rows.map((x) => x[0])]).toEqual([r.id, rows.map((x) => x[0])]);
      if (open.length) expect([r.id, hasRun(pdfText(<ReportPdf doc={mb} />), MB_COLUMNS)]).toEqual([r.id, true]);
      for (const sec of open.filter((x) => x.stats.planned - x.stats.unregistered === 0)) {
        expect([r.id, sec.caseNumber, rows.find((x) => x[0].endsWith(sec.caseNumber))?.[1]]).toEqual([r.id, sec.caseNumber, "–"]);
        dashes++;
      }
    }
    expect(dashes, "testdatat har deltagare utan registrerade tillfällen under veckan").toBeGreaterThan(0);
  }, 120_000);

  it("den renderade PDF:en: samma informationsblock på samma ställe som Miljonbemannings, och bara procent per deltagare", async () => {
    const PERCENT = /^(\d{1,3} %|–)$/;
    // Vecka 3 till Maria, och en vecka där en deltagare inte har något registrerat tillfälle (BOT-26-0010, "–").
    const dash = "rep-16631";
    for (const id of [weeklyMaria(), dash]) {
      const kom = await komOf(id);
      const mb = await mbOf(id);
      if (id === dash) expect(kom.sections.some((sec) => !sec.restricted && sec.caseNumber === "BOT-26-0010" && sec.rate === null)).toBe(true);
      const kp = pdfPages(await render(kom));
      const mp = pdfPages(await render(mb));
      // Sidhuvudet och informationsblocket fram till avsnittet Sammanfattning: samma text och samma läge.
      const head = (pages: PdfPage[]) => {
        const lines = bodyLines(pages.slice(0, 1));
        return lines.slice(0, lines.findIndex((l) => l.text === "SAMMANFATTNING") + 1);
      };
      expect(head(kp).length).toBeGreaterThan(5);
      expect([id, head(kp)]).toEqual([id, head(mp)]);
      const lines = bodyLines(kp).map((l) => l.text);
      for (const t of lines) expect([id, t, SESSION.test(t) || DETAIL_TEXT.test(t)]).toEqual([id, t, false]);
      // En procentsats (eller –) per deltagare.
      const open = kom.sections.filter((sec) => !sec.restricted);
      expect([id, lines.filter((t) => PERCENT.test(t.trim())).length]).toEqual([id, open.length]);
      expect(squash(lines.join(""))).toContain(squash("senast måndag klockan 16.00 för föregående vecka"));
    }
  }, 120_000);

  it("en veckorapport som frystes före beslutet visas för kommunen med bara procent – ögonblicksbilden ändras inte och Miljonbemanning får tillfällena", async () => {
    const r = delivered().find((x) => !x.snapshot)!;
    // Fryst som före beslutet: hela modellen med tillfällena i ögonblicksbilden.
    expect(await rt.run("command", reportSnapshot.key, { reportIds: [r.id] }, sara())).toMatchObject({ ok: true, reportIds: [r.id] });
    const original = structuredClone(rt.store.getRow("reports", r.id)!.snapshot!);
    const frozen = original.model as WeeklyModel;
    expect(frozen.sections.some((sec) => sec.rows.length > 0)).toBe(true);
    // En äldre ögonblicksbild kan ha fält som modellen inte har i dag – de lämnas inte heller ut.
    const legacy = { ...frozen, note: "Uteblev utan att meddela", sections: frozen.sections.map((sec) => ({ ...sec, comment: "Sjukdom" })) };
    rt.store.updateRow("reports", r.id, { snapshot: { ...original, model: legacy } });
    try {
      const before = structuredClone(rt.store.getRow("reports", r.id)!.snapshot);
      const kom = await komOf(r.id);
      const json = JSON.stringify(kom);
      expect(DETAIL_KEYS.test(json)).toBe(false);
      expect(json).not.toMatch(/Uteblev|Sjukdom|"note"|"comment"/);
      expect(Object.keys(kom.m).sort()).toEqual(["kind", "now", "recipientUserId", "week"]);
      expect(kom.sections.map((sec) => (sec.restricted ? null : [sec.caseId, sec.rate]))).toEqual(frozen.sections.map((sec) => [sec.caseId, sec.stats.rate]));
      for (const t of [...htmlBlocks(kom), ...renderedText(await render(kom)).split("\n")]) expect([t, SESSION.test(t) || DETAIL_TEXT.test(t)]).toEqual([t, false]);
      // Ögonblicksbilden är orörd, och Miljonbemanning får hela den frysta rapporten.
      expect(rt.store.getRow("reports", r.id)!.snapshot).toEqual(before);
      const mb = await mbOf(r.id);
      expect(mb.sections.flatMap((sec) => (sec.restricted ? [] : sec.rows))).toEqual(frozen.sections.flatMap((sec) => sec.rows));
    } finally {
      rt.store.updateRow("reports", r.id, { snapshot: original });
    }
  }, 60_000);

  it("kommunen öppnar rapporten först: den fryses med hela modellen, och kommunen får ändå bara procent", async () => {
    const r = delivered().find((x) => !x.snapshot)!;
    const kommun = kommunOf(r.id);
    const first = (await rt.run("query", reportDocument.key, { reportId: r.id }, kommun)) as ReportDocResult;
    if (!first.ok) throw new Error(first.reason);
    expect(first.needsSnapshot).toBe(true);
    // Skärmen fryser rapporten när den öppnas (rapporter.snapshot) – ett systemsteg som sparar hela modellen.
    expect(await rt.run("command", reportSnapshot.key, { reportIds: [r.id] }, kommun)).toMatchObject({ ok: true, reportIds: [r.id] });
    const frozen = rt.store.getRow("reports", r.id)!.snapshot!.model as WeeklyModel;
    expect(frozen.sections.length).toBeGreaterThan(0);
    expect(frozen.sections.every((sec) => Array.isArray(sec.rows) && typeof sec.stats.planned === "number")).toBe(true);
    const kom = await komOf(r.id, kommun);
    expect(kom).toEqual(first.doc);
    expect(DETAIL_KEYS.test(JSON.stringify(kom))).toBe(false);
    expect(kom).toEqual(projected(await mbOf(r.id)));
  }, 60_000);
});

// ---------------------------------------------------------------- Karims beslut 2026-11-25: beställarrapportens innehåll
type SummaryDoc = Extract<ReportDocView, { kind: "customer_summary" }>;
const summaryDoc = async (id: string): Promise<SummaryDoc> => {
  const d = await docOf(id, as("u-johan", "avtalsansvarig"));
  if (d.kind !== "customer_summary") throw new Error(id);
  return d;
};
const withM = (d: SummaryDoc, m: Partial<SummaryDoc["m"]>): SummaryDoc => ({ ...d, m: { ...d.m, ...m } });
/** Tabellens kolumnrubriker och rader i HTML-pappret, i avsnittet som börjar med `heading`. */
const htmlTable = (doc: ReportDocView, heading: string, i = 0) => {
  const t = htmlSection(doc, heading).querySelectorAll("table")[i];
  if (!t) throw new Error(`${heading}: ingen tabell ${i}`);
  return {
    head: [...t.querySelectorAll("th")].map((e) => e.textContent?.trim()),
    rows: [...t.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((e) => e.textContent?.trim())),
  };
};
const htmlKv = (doc: ReportDocView, heading: string) => {
  const sec = htmlSection(doc, heading);
  const dt = [...sec.querySelectorAll("dt")].map((e) => e.textContent?.trim() ?? "");
  const dd = [...sec.querySelectorAll("dd")].map((e) => e.textContent?.trim() ?? "");
  return Object.fromEntries(dt.map((k, i) => [k, dd[i]]));
};
/** PDF-texterna mellan två avsnittsrubriker. */
const pdfBetween = (texts: string[], from: string, to: string) => texts.slice(texts.indexOf(from), texts.indexOf(to) > 0 ? texts.indexOf(to) : undefined);
/** "85,5 %" → 85.5 */
const pctNum = (s: string | undefined) => Number(String(s).replace(/\s|%/g, "").replace(",", "."));

// Texterna som är borttagna ur beställarrapporten (hjälptexter, maskering och avtalsmålet).
const REMOVED = [
  /färre än/i, /Rapporten innehåller inga namn/, /Resultatdefinitionen/, /Preliminärt/, /Minst ett område på nivå/, /räknas inte/i, /redovisas inte/i,
  /Underlag:/, /väntar på verifiering/, /Sammanfattningen skrivs/, /avtalsmål/i, /32\s?%/, /35\s?%/, /Avslut som räknas/, /Jämfört med/, /Planerade tillfällen/,
  /Yrkesspår/, /Avtalsområde/, /Övriga \d+ yrkesspår/, /Inte valt än/, /av deltagarna (med|som)/,
];

describe("beställarrapporten (Karims beslut 2026-11-25): HTML och PDF", () => {
  it("exakta antal med 1–4 deltagare i ett yrkesområde – kolumnen heter Yrkesområde och ingen tabell för yrkesspår", async () => {
    const base = await summaryDoc("rep-16699");
    expect(base.m.byTrack.length).toBeGreaterThan(0);
    const doc = withM(base, {
      active: 7, started: 1, closed: 3,
      byArea: [{ code: "A", name: "A Administration", active: 4, started: 1, closed: 2 }, { code: "B", name: "B Hälsa och sjukvård", active: 3, started: 0, closed: 1 }],
    });
    const t = htmlTable(doc, "1.");
    expect(t.head).toEqual(["Yrkesområde", "Aktiva", "Nya", "Avslutade"]);
    expect(t.rows).toEqual([["A Administration", "4", "1", "2"], ["B Hälsa och sjukvård", "3", "0", "1"]]);
    expect(htmlSection(doc, "1.").querySelectorAll("table")).toHaveLength(1);
    expect(htmlKv(doc, "1.")).toEqual({ "Aktiva under månaden": "7", "Nya insatser": "1", "Avslutade insatser": "3" });
    const pdf = pdfText(<ReportPdf doc={doc} />);
    const sec = pdfBetween(pdf, "1. Deltagare", "2. Statistik");
    expect(sec).toEqual(expect.arrayContaining(["Yrkesområde", "A Administration", "4", "1", "2", "B Hälsa och sjukvård", "3", "0"]));
    expect(valueAfter(pdf, "Aktiva under månaden")).toBe("7");
    for (const text of [htmlBlocks(doc).join("\n"), pdf.join("\n"), renderedText(await render(doc))]) {
      expect(text).not.toMatch(/färre än|Yrkesspår|Avtalsområde/i);
    }
  }, 30_000);

  it("resultattabellen har exakt Period · Resultat (arbete eller studier) · Avbrott – inget avtalsmål, ingen andel och ingen mätare", async () => {
    const doc = await summaryDoc("rep-16699");
    const t = htmlTable(doc, "3.");
    expect(htmlSection(doc, "3.").querySelector("h2")?.textContent?.trim()).toBe("3. Resultat");
    expect(t.head).toEqual(["Period", "Resultat (arbete eller studier)", "Avbrott"]);
    const r = doc.m.result;
    expect(r.month.avbrott).toBeGreaterThan(0);
    expect(t.rows).toEqual([
      ["Januari 2027", String(r.month.num), String(r.month.avbrott)],
      ["Rullande 6 månader", String(r.rolling.num), String(r.rolling.avbrott)],
      ["Sedan avtalets start", String(r.sinceStart.num), String(r.sinceStart.avbrott)],
    ]);
    const sec = htmlSection(doc, "3.");
    expect(sec.querySelectorAll("p, [role=meter], meter, svg")).toHaveLength(0);
    const pdf = pdfBetween(pdfText(<ReportPdf doc={doc} />), "3. Resultat", "4. Progression");
    expect(pdf).toEqual(["3. Resultat", "Period", "Resultat (arbete eller studier)", "Avbrott", ...t.rows.flat()]);
    for (const text of [sec.textContent ?? "", pdf.join("\n")]) expect(text).not.toMatch(/32\s?%|Andel|Avslut som räknas|avtalsmål|Resultatgrad/i);
    expect(renderedText(await render(doc))).not.toMatch(/32\s?%|Avslut som räknas|avtalsmål|Resultatgrad/i);
  }, 30_000);

  it("nöjdhet: antalet svar står alltid; andelen nöjda (intervallet ur avtalet, 4–6) bara från pulse.minNForAggregate (5) svar – annars \"–\"", async () => {
    const base = await summaryDoc("rep-16699");
    expect(base.m.minN).toBe(5);
    // Januari har svar på båda enkäterna (decemberutskicket och den äldre pulsmätningen) – intervallen står båda.
    expect(base.m.pulse.satisfiedRange).toBe("4–5 och 4–6");
    // Karims beslut 2026-11-25: intervallet ur avtalets skala (4–6); en frysta rapport utan fältet har den äldre enkätens 4–5.
    for (const [range, label] of [["4–6", "Andel nöjda (4–6)"], [undefined, "Andel nöjda (4–5)"]] as const) {
      for (const [responses, satisfaction, want] of [[3, 2 / 3, "–"], [4, 1, "–"], [5, 0.6, "60 %"], [6, 4 / 6, "67 %"], [0, null, "–"]] as const) {
        const { satisfiedRange: _r, ...pulse } = base.m.pulse;
        void _r;
        const doc = withM(base, { pulse: { ...pulse, responses, satisfaction, enough: responses >= 5, ...(range ? { satisfiedRange: range } : {}) } });
        const kv = htmlKv(doc, "7.");
        expect(Object.keys(kv)).toEqual(["Svarsperiod", "Antal svar", label]);
        expect(kv["Antal svar"]).toBe(String(responses));
        expect(kv[label]?.replace(/\s/g, " ")).toBe(want);
        expect(kv["Svarsperiod"]).toBe(base.m.pulse.period);
        const pdf = pdfText(<ReportPdf doc={doc} />);
        expect(valueAfter(pdf, "Antal svar")).toBe(String(responses));
        expect(valueAfter(pdf, label).replace(/\s/g, " ")).toBe(want);
        expect(pdfBetween(pdf, "7. Nöjdhet", "8. Sammanfattning")).toHaveLength(7);
      }
    }
  }, 30_000);

  it("närvaron i procent med samma nämnare: närvarograd + giltig + ogiltig frånvaro = 100 % – inga planerade tillfällen och inga antal", async () => {
    const base = await summaryDoc("rep-16699");
    expect(base.m.attendance.unregistered).toBeGreaterThan(0);
    const a = { ...base.m.attendance, present: 300, late: 42, absentValid: 37, absentInvalid: 21, unregistered: 9, planned: 409 };
    for (const [doc, st] of [[base, base.m.attendance], [withM(base, { attendance: a, attendanceRate: (300 + 42) / 400 }), a]] as const) {
      const kv = htmlKv(doc, "5.");
      expect(Object.keys(kv)).toEqual(["Närvarograd", "Giltig frånvaro", "Ogiltig frånvaro"]);
      const reg = st.present + st.late + st.absentValid + st.absentInvalid;
      // En decimal: avrundat till närmaste tiondel.
      expect(Math.abs(pctNum(kv["Giltig frånvaro"]) - (st.absentValid / reg) * 100)).toBeLessThanOrEqual(0.05 + 1e-9);
      expect(Math.abs(pctNum(kv["Ogiltig frånvaro"]) - (st.absentInvalid / reg) * 100)).toBeLessThanOrEqual(0.05 + 1e-9);
      const sum = pctNum(kv["Närvarograd"]) + pctNum(kv["Giltig frånvaro"]) + pctNum(kv["Ogiltig frånvaro"]);
      expect(Math.abs(sum - 100)).toBeLessThanOrEqual(0.15);
      for (const v of Object.values(kv)) expect(v).toMatch(/^\d{1,3},\d\s%$/);
      const pdf = pdfText(<ReportPdf doc={doc} />);
      for (const k of Object.keys(kv)) expect(valueAfter(pdf, k)).toBe(kv[k]);
      expect(pdfBetween(pdf, "5. Närvaro", "6. Avvikelser")).toHaveLength(7);
    }
    // Inget registrerat: tre streck.
    const none = withM(base, { attendance: { ...a, present: 0, late: 0, absentValid: 0, absentInvalid: 0, unregistered: 12, planned: 12, rate: null }, attendanceRate: null });
    expect(htmlKv(none, "5.")).toEqual({ Närvarograd: "–", "Giltig frånvaro": "–", "Ogiltig frånvaro": "–" });
    for (const text of [htmlBlocks(base).join("\n"), pdfText(<ReportPdf doc={base} />).join("\n"), renderedText(await render(base))]) expect(text).not.toMatch(/Planerade tillfällen/);
  }, 30_000);

  it("avvikelser: deltagare utan progression och avbrott utan resultat med exakta antal, också 0", async () => {
    const base = await summaryDoc("rep-16699");
    expect(base.m.noProgression).toBe(0);
    expect(base.m.avbrottNoResult).toBeGreaterThan(0);
    const k = base.m.deviationsByKind!;
    for (const [absence, other, contractDeviations, noProgression, avbrottNoResult] of [[1, 2, 1, 3, 4], [0, 0, 0, 0, 0], [k.absence, k.other, base.m.contractDeviations, base.m.noProgression, base.m.avbrottNoResult]] as const) {
      const doc = withM(base, { deviations: absence + other, deviationsByKind: { absence, other, absencePercentAbove: 20 }, contractDeviations, noProgression, avbrottNoResult });
      const want = {
        "Ogiltig frånvaro över 20 %": String(absence), "Övriga avvikelser": String(other), Avtalsavvikelser: String(contractDeviations),
        "Deltagare utan progression": String(noProgression), "Avbrott utan resultat": String(avbrottNoResult),
      };
      expect(htmlKv(doc, "6.")).toEqual(want);
      const pdf = pdfText(<ReportPdf doc={doc} />);
      for (const [key, v] of Object.entries(want)) expect(valueAfter(pdf, key)).toBe(v);
    }
  }, 30_000);

  it("avvikelser per typ (Karims beslut 2026-11-25): gränsen ur avtalet, ingen rad utan regeln, en äldre ögonblicksbild visar summan", async () => {
    const base = await summaryDoc("rep-16699");
    // Gränsen ur avtalets konfiguration (25 %).
    const other25 = withM(base, { deviations: 5, deviationsByKind: { absence: 2, other: 3, absencePercentAbove: 25 } });
    expect(htmlKv(other25, "6.")).toMatchObject({ "Ogiltig frånvaro över 25 %": "2", "Övriga avvikelser": "3" });
    // Regeln saknas i avtalet: bara Övriga avvikelser.
    const off = withM(base, { deviations: 3, deviationsByKind: { absence: 0, other: 3, absencePercentAbove: null } });
    const offKv = htmlKv(off, "6.");
    expect(Object.keys(offKv)).toEqual(["Övriga avvikelser", "Avtalsavvikelser", "Deltagare utan progression", "Avbrott utan resultat"]);
    expect(pdfText(<ReportPdf doc={off} />).some((t) => /^Ogiltig frånvaro över/.test(t))).toBe(false);
    // En ögonblicksbild från före beslutet (utan typerna): den gamla raden med summan.
    const { deviationsByKind: _k, ...old } = base.m;
    void _k;
    const snap = withM({ ...base, m: old } as typeof base, { deviations: 4 });
    expect(htmlKv(snap, "6.")).toMatchObject({ "Avvikelser på deltagarnivå": "4" });
    expect(htmlKv(snap, "6.")).not.toHaveProperty("Övriga avvikelser");
    expect(valueAfter(pdfText(<ReportPdf doc={snap} />), "Avvikelser på deltagarnivå")).toBe("4");
  }, 30_000);

  it("progression utan godkända bedömningar: siffrorna (0) och \"–\" – ingen mening", async () => {
    const base = await summaryDoc("rep-16699");
    const doc = withM(base, { progression: { assessed: 0, clear: 0, areaDist: base.m.progression.areaDist.map((a) => ({ ...a, clear: 0, n: 0 })) } });
    expect(htmlKv(doc, "4.")).toEqual({ "Godkända månadsbedömningar": "0", "Tydlig progression": "0", "Andel med tydlig progression": "–" });
    const t = htmlTable(doc, "4.");
    expect(t.head).toEqual(["Område", "Tydlig progression", "Andel"]);
    expect(t.rows).toEqual(base.m.progression.areaDist.map((a) => [a.label, "0", "–"]));
    expect(htmlSection(doc, "4.").querySelectorAll("p")).toHaveLength(0);
    // Med 3 bedömningar (färre än 5) visas andelen ändå.
    const few = withM(base, { progression: { assessed: 3, clear: 2, areaDist: base.m.progression.areaDist.map((a, i) => ({ ...a, clear: i === 0 ? 2 : 0, n: 3 })) } });
    expect(htmlKv(few, "4.")["Andel med tydlig progression"]?.replace(/\s/g, " ")).toBe("67 %");
  });

  it("ingen av de borttagna texterna står i HTML-pappret, PDF-texten eller den renderade PDF:en (utkast, levererad, små tal)", async () => {
    const jan = await summaryDoc("rep-16699");
    const small = withM(jan, {
      active: 3, started: 1, closed: 2, deviations: 1, progression: { ...jan.m.progression, assessed: 2, clear: 1 },
      pulse: { ...jan.m.pulse, responses: 3, satisfaction: 1, enough: false }, result: { ...jan.m.result, rolling: { ...jan.m.result.rolling, prelim: 2 } },
    });
    for (const doc of [jan, await summaryDoc("rep-16698"), small]) {
      const texts = [htmlBlocks(doc).join("\n"), pdfText(<ReportPdf doc={doc} />).join("\n"), renderedText(await render(doc))];
      for (const text of texts) for (const re of REMOVED) expect(text, `${doc.id}: ${re}`).not.toMatch(re);
    }
    // Utkastet utan sparad sammanfattning: förslaget ur siffrorna med märket – ingen förklaring (Karims fråga 2026-12-02).
    expect(jan.m.summary).toBeNull();
    expect(squash(htmlSection(jan, "8.").textContent ?? "")).toBe(squash(`8. Sammanfattning${AUTO_SUMMARY_MARK}${jan.m.autoSummary}`));
  }, 60_000);

  it("en levererad rapport med en ögonblicksbild från före beslutet (utan avbrott och de nya raderna, med byTrack) visas med \"–\" och utan yrkesspår", async () => {
    const id = "rep-16698";
    const row = rt.store.getRow("reports", id)!;
    // updateRow ändrar raden på plats – spara ögonblicksbilden före ändringen så att den kan läggas tillbaka.
    const saved = row.snapshot;
    const fresh = structuredClone((await summaryDoc(id)).m) as SummaryDoc["m"];
    // Från före Karims beslut 2026-11-25: utan avbrott, de nya raderna, avvikelserna per typ, nöjdhetens intervall och statistiken.
    const { noProgression, avbrottNoResult, statistics, deviationsByKind, pulse: { satisfiedRange, ...pulse }, ...rest } = fresh;
    void noProgression;
    void avbrottNoResult;
    void satisfiedRange;
    expect(statistics).toBeTruthy();
    expect(deviationsByKind).toBeTruthy();
    const strip = (x: SummaryDoc["m"]["result"]["month"]) => ({ value: x.value, num: x.num, den: x.den, prelim: x.prelim });
    const old = { ...rest, pulse, result: { ...rest.result, month: strip(rest.result.month), rolling: strip(rest.result.rolling), sinceStart: strip(rest.result.sinceStart) } };
    expect(old.byTrack.length).toBeGreaterThan(0);
    rt.store.updateRow("reports", id, { snapshot: { reportId: id, takenAt: "2027-01-12T10:05", deliveredAt: row.deliveredAt, model: old } });
    try {
      const doc = await summaryDoc(id);
      expect(doc.m).toEqual(old);
      expect(htmlTable(doc, "2.").rows.map((r) => r[2])).toEqual(["–", "–", "–"]);
      const kv = htmlKv(doc, "5.");
      expect(kv["Deltagare utan progression"]).toBe("–");
      expect(kv["Avbrott utan resultat"]).toBe("–");
      // Utan typerna: den gamla raden med summan. Utan intervallet: den äldre enkätens 4–5.
      expect(kv["Avvikelser på deltagarnivå"]).toBe(String(old.deviations));
      expect(kv).not.toHaveProperty("Övriga avvikelser");
      expect(Object.keys(htmlKv(doc, "6."))).toEqual(["Svarsperiod", "Antal svar", "Andel nöjda (4–5)"]);
      // Utan statistiken: den gamla numreringen – Resultat är avsnitt 2 och inget avsnitt Statistik.
      expect(htmlSection(doc, "2.").querySelector("h2")?.textContent?.trim()).toBe("2. Resultat");
      const buf = await renderToBuffer(<ReportPdf doc={doc} />);
      expect(buf.subarray(0, 5).toString("latin1")).toBe("%PDF-");
      const pdf = pdfText(<ReportPdf doc={doc} />);
      expect(valueAfter(pdf, "Avbrott utan resultat")).toBe("–");
      expect(pdf).toContain("2. Resultat");
      for (const text of [htmlBlocks(doc).join("\n"), pdf.join("\n")]) expect(text).not.toMatch(/Statistik|Kommundel|Anvisande enhet/);
      const flat = squash(pdf.join(""));
      expect(htmlBlocks(doc).filter((b) => !flat.includes(squash(b)))).toEqual([]);
      for (const text of [htmlBlocks(doc).join("\n"), pdf.join("\n"), renderedText(new Uint8Array(buf))]) expect(text).not.toMatch(/Yrkesspår|färre än/i);
    } finally {
      rt.store.updateRow("reports", id, { snapshot: saved });
    }
  }, 30_000);

  it("en ögonblicksbild med avvikelserna per typ men från före statistiken: den gamla numreringen, raderna per typ i avsnitt 5", async () => {
    const id = "rep-16698";
    const row = rt.store.getRow("reports", id)!;
    // updateRow ändrar raden på plats – spara ögonblicksbilden före ändringen så att den kan läggas tillbaka.
    const saved = row.snapshot;
    const fresh = structuredClone((await summaryDoc(id)).m) as SummaryDoc["m"];
    const { statistics, ...old } = fresh;
    expect(statistics).toBeTruthy();
    const k = old.deviationsByKind!;
    rt.store.updateRow("reports", id, { snapshot: { reportId: id, takenAt: "2027-01-12T10:05", deliveredAt: row.deliveredAt, model: old } });
    try {
      const doc = await summaryDoc(id);
      expect(doc.m).toEqual(old);
      expect(htmlSection(doc, "2.").querySelector("h2")?.textContent?.trim()).toBe("2. Resultat");
      const want = { "Ogiltig frånvaro över 20 %": String(k.absence), "Övriga avvikelser": String(k.other) };
      expect(htmlKv(doc, "5.")).toMatchObject(want);
      expect(htmlKv(doc, "5.")).not.toHaveProperty("Avvikelser på deltagarnivå");
      const pdf = pdfText(<ReportPdf doc={doc} />);
      expect(pdfBetween(pdf, "5. Avvikelser", "6. Nöjdhet")).toEqual(expect.arrayContaining(Object.keys(want)));
      for (const [key, v] of Object.entries(want)) expect(valueAfter(pdf, key)).toBe(v);
      for (const text of [htmlBlocks(doc).join("\n"), pdf.join("\n")]) expect(text).not.toMatch(/Statistik|Kommundel|Anvisande enhet/);
    } finally {
      rt.store.updateRow("reports", id, { snapshot: saved });
    }
  }, 30_000);

  it("avsnitt 2 Statistik: kön, ålder och anvisande enhet – ingen kommundel (Karims beslut 2026-12-02) – exakta antal, Totalt = aktiva under månaden, beskrivningen bara för skärmläsare", async () => {
    const doc = await summaryDoc("rep-16699");
    const sec = htmlSection(doc, "2.");
    expect(sec.querySelector("h2")?.textContent?.trim()).toBe("2. Statistik");
    const tables = [...sec.querySelectorAll("table")];
    expect(tables.map((t) => t.querySelector("thead th")?.textContent?.trim())).toEqual(["Kön", "Ålder", "Anvisande enhet"]);
    for (const t of tables) {
      expect(t.querySelector("caption")?.className).toContain("sr-only");
      const rows = [...t.querySelectorAll("tbody tr")].map((tr) => [tr.querySelector("th")?.textContent?.trim(), tr.querySelector("td")?.textContent?.trim()]);
      expect(rows.at(-1)).toEqual(["Totalt", String(doc.m.active)]);
    }
    expect(sec.querySelectorAll("p")).toHaveLength(0);
    // PDF:en: samma avsnitt mellan Deltagare och Resultat, med samma tabeller.
    const pdf = pdfText(<ReportPdf doc={doc} />);
    const stat = pdfBetween(pdf, "2. Statistik", "3. Resultat");
    expect(stat).toEqual(expect.arrayContaining(["Kön", "Kvinna", "Man", "Ålder", "18–24", "60 år och äldre", "Anvisande enhet", "Uppgift saknas", "Totalt"]));
    expect(stat.filter((x) => x === "Totalt")).toHaveLength(3);
    // Ingen kommundel någonstans i rapporten – pappret, PDF-trädet och den renderade PDF:en (kommundelarnas namn kan stå i en
    // anvisande enhet, "Arbetsmarknadsenheten Hallunda–Fittja", så bara tabellen och områdena prövas).
    const NO_DISTRICT = /Kommundel|Norra Botkyrka|Södra Botkyrka|Utanför Botkyrka/i;
    for (const text of [htmlBlocks(doc).join("\n"), pdf.join("\n"), renderedText(await render(doc))]) expect(text).not.toMatch(NO_DISTRICT);
    // Inga personnummer, födelseår eller namn.
    expect(JSON.stringify(doc.m.statistics)).not.toMatch(/\d{6}-\d{4}|19[4-9]\d|200\d/);
  }, 30_000);

  it("en levererad rapport som frystes med tabellen Kommundel visas som den levererades – pappret, PDF-trädet och den renderade PDF:en", async () => {
    const id = "rep-16698";
    const row = rt.store.getRow("reports", id)!;
    const saved = row.snapshot;
    const fresh = structuredClone((await summaryDoc(id)).m) as SummaryDoc["m"];
    const [gender, age, unit] = fresh.statistics!.tables;
    const district = {
      key: "district" as const, title: "Kommundel",
      rows: [
        { key: "region:norra", label: "Norra Botkyrka", count: 2, kind: "region" as const },
        { key: "alby", label: "Alby", count: 2, kind: "item" as const },
        { key: "saknas", label: "Uppgift saknas", count: fresh.active - 2, kind: "missing" as const },
        { key: "total", label: "Totalt", count: fresh.active, kind: "total" as const },
      ],
    };
    const old = { ...fresh, statistics: { ...fresh.statistics!, tables: [gender, age, district, unit] } };
    rt.store.updateRow("reports", id, { snapshot: { reportId: id, takenAt: "2027-01-12T10:05", deliveredAt: row.deliveredAt, model: old } });
    try {
      const doc = await summaryDoc(id);
      expect(doc.m).toEqual(old);
      const tables = [...htmlSection(doc, "2.").querySelectorAll("table")];
      expect(tables.map((t) => t.querySelector("thead th")?.textContent?.trim())).toEqual(["Kön", "Ålder", "Kommundel", "Anvisande enhet"]);
      expect([...tables[2].querySelectorAll("tbody th")].map((th) => th.textContent?.trim())).toEqual(["Norra Botkyrka", "Alby", "Uppgift saknas", "Totalt"]);
      const pdf = pdfText(<ReportPdf doc={doc} />);
      expect(pdfBetween(pdf, "2. Statistik", "3. Resultat")).toEqual(expect.arrayContaining(["Kön", "Ålder", "Kommundel", "Norra Botkyrka", "Alby", "Anvisande enhet"]));
      const rendered = renderedText(await render(doc));
      for (const t of ["Kommundel", "Norra Botkyrka", "Alby"]) expect(rendered).toContain(t);
    } finally {
      rt.store.updateRow("reports", id, { snapshot: saved });
    }
  }, 30_000);
});

// ---------------------------------------------------------------- Karims fråga 2026-12-02: sammanfattningen i utkastet
describe("beställarrapportens sammanfattning: utkastet visar förslaget ur siffrorna, märkt som automatiskt (Karims fråga 2026-12-02)", () => {
  const MARK = new RegExp(AUTO_SUMMARY_MARK, "i");
  /** Avsnittet Sammanfattning i PDF-trädet: från rubriken till slutet. */
  const pdfSummary = (doc: SummaryDoc) => {
    const pdf = pdfText(<ReportPdf doc={doc} />);
    return pdf.slice(pdf.findIndex((t) => /^\d+\. Sammanfattning$/.test(t)));
  };

  it("utkast utan sparad text: förslaget med märket i pappret, PDF-trädet och den renderade PDF:en – ingen rad Godkänd av", async () => {
    const doc = await summaryDoc("rep-16699");
    expect(doc.status).toBe("draft");
    expect(doc.m.summary).toBeNull();
    const text = doc.m.autoSummary!;
    expect(text).toMatch(/^Under januari 2027 var \d+ deltagare aktiva/);
    const sec = htmlSection(doc, "8.");
    expect([...sec.querySelectorAll("p")].map((p) => p.textContent?.trim())).toEqual([text]);
    expect(sec.textContent).toContain(AUTO_SUMMARY_MARK);
    expect(sec.textContent).not.toMatch(/Godkänd av/);
    const pdf = pdfSummary(doc);
    expect(pdf.slice(1)).toEqual([AUTO_SUMMARY_MARK, text]);
    const rendered = renderedText(await render(doc));
    expect(rendered).toMatch(MARK);
    expect(squash(rendered)).toContain(squash(text));
  }, 30_000);

  it("en godkänd rapport utan sparad text (äldre rad – servern godkänner inte längre utan text) visar \"–\" utan märket, som förut", async () => {
    const id = "rep-16699";
    const row = rt.store.getRow("reports", id)!;
    const saved = { status: row.status, approvedBy: row.approvedBy, approvedAt: row.approvedAt, summary: row.summary };
    rt.store.updateRow("reports", id, { status: "approved", approvedBy: "u-johan", approvedAt: "2027-02-08T10:00", summary: null });
    try {
      const doc = await summaryDoc(id);
      expect(doc.status).toBe("approved");
      expect([doc.m.summary, doc.m]).toEqual([null, expect.not.objectContaining({ autoSummary: expect.anything() })]);
      const sec = htmlSection(doc, "8.");
      expect([...sec.querySelectorAll("p")].map((p) => p.textContent?.trim())).toEqual(["–"]);
      expect(sec.textContent).not.toMatch(MARK);
      expect(pdfSummary(doc).slice(1)).toEqual(["–"]);
      expect(renderedText(await render(doc))).not.toMatch(MARK);
    } finally {
      rt.store.updateRow("reports", id, saved);
    }
  }, 30_000);

  it("en sparad sammanfattning gäller – inget märke; den levererade rapporten visar den godkända texten som förut", async () => {
    const draft = await summaryDoc("rep-16699");
    const own = withM(draft, { summary: "Egen sammanfattning.", autoSummary: undefined });
    const delivered = await summaryDoc("rep-16698");
    expect(delivered.m).not.toHaveProperty("autoSummary");
    expect(delivered.m.summary).toBeTruthy();
    for (const doc of [own, delivered]) {
      const sec = htmlSection(doc, doc.m.sla ? "9." : "8.");
      expect(sec.textContent).toContain(doc.m.summary!);
      expect(sec.textContent).toMatch(/Godkänd av/);
      expect(sec.textContent).not.toMatch(MARK);
      expect(pdfSummary(doc).join("\n")).not.toMatch(MARK);
      expect(renderedText(await render(doc))).not.toMatch(MARK);
    }
  }, 30_000);
});

// ---------------------------------------------------------------- Karims beslut 2026-11-25: avvikelse vid ogiltig frånvaro över 20 %
describe("avvikelse vid ogiltig frånvaro över 20 % i avsnitt 6 – utan antal, likadan för kommunen och Miljonbemanning (Karims beslut 2026-11-25)", () => {
  const PHRASE = "Ogiltig frånvaro över 20 % i november 2026.";
  const COUNTS = /\d+\s*av\s*\d+\s*registrerade/i;
  /** Ett antal direkt efter frasen ("3 av 12", "Ogiltig frånvaro: …"). */
  const COUNT_AFTER = /^\s*(\d+\s*av\s*\d+|Ogiltig\s*frånvaro:)/i;
  /** Texten från rubriken för avsnitt 6 till nästa avsnitt (blocken i ordning), ihopsatt. */
  const section6 = (blocks: string[]) => {
    const from = blocks.findIndex((t) => /^6\.\s*Avvikelse, risk och åtgärd$/i.test(t.trim()));
    const to = blocks.findIndex((t, i) => i > from && /^7\.\s/.test(t.trim()));
    expect(from).toBeGreaterThanOrEqual(0);
    return blocks.slice(from, to < 0 ? undefined : to).join("\n");
  };
  /** Frasen står i texten, inget antal direkt efter den och inga antal någonstans. */
  const noCounts = (text: string, tag: string) => {
    const at = text.indexOf(PHRASE);
    expect(at, tag).toBeGreaterThanOrEqual(0);
    expect(text.slice(at + PHRASE.length), tag).not.toMatch(COUNT_AFTER);
    expect(COUNTS.test(text), tag).toBe(false);
  };

  it("novembers månadsrapport och slutrapporten för BOT-26-0030: HTML-pappret, PDF-trädet och den renderade PDF:en", async () => {
    // En egen körning med färskt testdata – testet beror inte på vad andra tester har ändrat i den delade körningen.
    const fresh = createMemoryRuntime({ data: createSeed(), clock: demoClock(DEMO_START) });
    const actor = (userId: string, role: Role) => listPersonas(fresh.raw()).find((p) => p.actor.userId === userId && p.actor.role === role)!.actor;
    const doc = async (reportId: string, a: Actor) => {
      const res = (await fresh.run("query", reportDocument.key, { reportId }, a)) as ReportDocResult;
      if (!res.ok) throw new Error(`${reportId}: ${res.reason}`);
      return res.doc;
    };
    const reps = fresh.store.rows("reports").filter((r) => r.caseId === SEED_ABSENCE_CASE && !!r.deliveredAt && !r.superseded && ((r.kind === "monthly" && r.month === "2026-11") || r.kind === "final"));
    expect(reps.map((r) => r.kind).sort()).toEqual(["final", "monthly"]);
    for (const r of reps) {
      const kom = await doc(r.id, actor(r.deliveredTo.find((u) => u.startsWith("k-"))!, "kommun_handlaggare"));
      const mb = await doc(r.id, actor("u-sara", "samordnare"));
      for (const [who, d] of [["kommunen", kom], ["Miljonbemanning", mb]] as const) {
        const tag = `${r.id} ${who}`;
        // HTML-pappret: frasen står i avsnitt 6, och inga antal.
        noCounts(htmlSection(d, "6.").textContent ?? "", `${tag} HTML`);
        // PDF-trädet (react-pdf): samma.
        noCounts(section6(pdfText(<ReportPdf doc={d} />)), `${tag} PDF-trädet`);
        // Den renderade PDF:en: raderna i innehållet (utan sidfoten och vattenstämpeln), ihopskrivna utan mellanslag.
        const body = squash(bodyLines(pdfPages(await render(d))).map((l) => l.text).join(""));
        const at = body.indexOf(squash(PHRASE));
        expect(at, tag).toBeGreaterThan(body.search(/6\.Avvikelse,riskochåtgärd/i));
        expect(body.slice(at + squash(PHRASE).length), tag).not.toMatch(/^(\d+av\d+|Ogiltigfrånvaro:)/);
        expect(COUNTS.test(body), tag).toBe(false);
      }
      // Kommunens dokument och Miljonbemannings är identiska (Karims beslut 2026-11-25, PR #44).
      expect(htmlBlocks(kom), r.id).toEqual(htmlBlocks(mb));
      expect(pdfText(<ReportPdf doc={kom} />), r.id).toEqual(pdfText(<ReportPdf doc={mb} />));
    }
  }, 120_000);
});

// ---------------------------------------------------------------- Karims beslut 2026-12-02: månadsrapportens innehåll
describe("månadsrapporten (Karims beslut 2026-12-02): HTML, react-pdf-trädet och den renderade PDF:en", () => {
  type MonthlyDoc = Extract<ReportDocView, { kind: "monthly" }>;
  const DEC = "rep-16008";
  const FIN = "rep-16258";
  /** BOT-26-0102:s månadsrapport för december, levererad till Maria Ekdahl: nivå 3 i två områden, nivå 1–2 i resten. */
  const DEC_LEVEL3 = "rep-15786";
  const mbActor = () => as("u-sara", "samordnare");
  const komActor = (id: string) => as(rt.store.getRow("reports", id)!.deliveredTo.find((u) => u.startsWith("k-"))!, "kommun_handlaggare");
  const monthlyDoc = async (id: string, actor: Actor): Promise<MonthlyDoc> => {
    const d = await docOf(id, actor);
    if (d.kind !== "monthly") throw new Error(`${id}: ${d.kind}`);
    return d;
  };
  /** Texterna i ett numrerat avsnitt i PDF-trädet: från rubriken "n. …" till nästa avsnitts rubrik. */
  const pdfSection = (texts: string[], n: number) => {
    const from = texts.findIndex((t) => t.startsWith(`${n}. `));
    const to = texts.findIndex((t) => t.startsWith(`${n + 1}. `));
    expect(from, `avsnitt ${n}`).toBeGreaterThanOrEqual(0);
    return texts.slice(from, to > from ? to : undefined);
  };
  /** Raderna i den renderade PDF:en (utan sidfot och vattenstämpel) ihopskrivna utan mellanslag. */
  const renderedBody = async (d: ReportDocView) => squash(bodyLines(pdfPages(await render(d))).map((l) => l.text).join(""));
  const PLAN = ["Mål 1", "Mål 2", "Planerade aktiviteter"];

  it("avsnitt 7 Plan för nästa månad: bara mål 1, mål 2 och planerade aktiviteter – för kommunen och för Miljonbemanning", async () => {
    const kom = await monthlyDoc(DEC, komActor(DEC));
    const mb = await monthlyDoc(DEC, mbActor());
    for (const [who, d] of [["kommunen", kom], ["Miljonbemanning", mb]] as const) {
      expect(d.m.approved, who).toBe(true);
      expect(d.m.plan?.map(([label]) => label), who).toEqual(PLAN);
      expect(Object.keys(htmlKv(d, "7.")), who).toEqual(PLAN);
      const pdf = pdfSection(pdfText(<ReportPdf doc={d} />), 7);
      for (const label of PLAN) expect(pdf, `${who} ${label}`).toContain(label);
      const body = await renderedBody(d);
      for (const label of PLAN_LABELS_BEFORE_2026_12_02) {
        expect(pdf, `${who} PDF-trädet`).not.toContain(label);
        expect(htmlSection(d, "7.").textContent, `${who} HTML`).not.toContain(label);
        expect(body.includes(squash(label)), `${who} renderad: ${label}`).toBe(false);
      }
      expect(body, who).not.toMatch(/Ingensärskildanpassning|Intebokad|Nästamötemedkommunen/);
    }
    // Kommunens dokument och Miljonbemannings är identiska (Karims beslut 2026-11-25, PR #44).
    expect(kom.m).toEqual(customerMonthlyModel(mb.m as Parameters<typeof customerMonthlyModel>[0]));
    expect(htmlBlocks(kom)).toEqual(htmlBlocks(mb));
    expect(pdfText(<ReportPdf doc={kom} />)).toEqual(pdfText(<ReportPdf doc={mb} />));
  }, 60_000);

  /** Områdena i tabellen i avsnitt 4 i HTML-pappret (första kolumnen). */
  const htmlProgressionLabels = (d: ReportDocView) => [...htmlSection(d, "4.").querySelectorAll("tbody tr")].map((tr) => (tr.querySelector("td")?.textContent ?? "").trim());
  /** Avsnitt 4 i den renderade PDF:en, ihopskrivet utan mellanslag. */
  const renderedSection4 = (body: string) => body.slice(body.search(/4\.Progression/i), body.search(/5\.Resultatochutfall/i));

  it("avsnitt 3 Genomförda aktiviteter: bara kryssen, ingen dokumentation – månadsrapport och slutrapport, kommunen och Miljonbemanning", async () => {
    for (const id of [DEC, FIN]) {
      const kom = await docOf(id, komActor(id));
      const mb = await docOf(id, mbActor());
      if ((mb.kind !== "monthly" && mb.kind !== "final") || (kom.kind !== "monthly" && kom.kind !== "final")) throw new Error(mb.kind);
      // Miljonbemannings modell har texten kvar (resultatfilen) – den får inte synas någonstans i dokumentet.
      const docText = (mb.m as MonthlyModel | FinalModel).docText;
      expect(docText.length, id).toBeGreaterThan(20);
      expect("docText" in kom.m, `${id} kommunen`).toBe(false);
      for (const [who, d] of [["kommunen", kom], ["Miljonbemanning", mb]] as const) {
        const tag = `${id} ${who}`;
        expect(d.m.docTextHidden, tag).toBe(true);
        const html = htmlSection(d, "3.").textContent ?? "";
        expect(html, tag).not.toContain("Dokumentation");
        expect(html, tag).not.toContain(docText);
        for (const type of d.m.activities.types) expect(html, `${tag} ${type}`).toContain(plain(type));
        const pdf = pdfSection(pdfText(<ReportPdf doc={d} />), 3);
        expect(pdf.join("\n"), tag).not.toContain("Dokumentation");
        for (const type of d.m.activities.types) expect(pdf.join("\n"), `${tag} ${type}`).toContain(plain(type));
        const body = await renderedBody(d);
        expect(body.includes("Dokumentation:"), tag).toBe(false);
        expect(body.includes(squash(docText)), tag).toBe(false);
      }
      expect(htmlBlocks(kom), id).toEqual(htmlBlocks(mb));
      expect(pdfText(<ReportPdf doc={kom} />), id).toEqual(pdfText(<ReportPdf doc={mb} />));
    }
  }, 120_000);

  it("avsnitt 4 Progression: bara områdena på nivå 3 (\"Bara nivå 3\") – samma dokument för kommunen och Miljonbemanning, och kommunen får inga andra rader", async () => {
    const kom = await monthlyDoc(DEC_LEVEL3, komActor(DEC_LEVEL3));
    const mb = await monthlyDoc(DEC_LEVEL3, mbActor());
    const p = mb.m.progression!;
    const shown = p.rows.filter((x) => p.shown!.includes(x.key));
    const hidden = p.rows.filter((x) => !p.shown!.includes(x.key));
    expect(shown.map((x) => x.key)).toEqual(["beredskap", "sprak_kommunikation"]);
    expect(shown.every((x) => x.level === "3 – uppnått delmål")).toBe(true);
    expect(hidden.length).toBe(8);
    expect(hidden.every((x) => /^[12] – /.test(x.level))).toBe(true);
    // Kommunens svar: bara de två raderna.
    expect(kom.m.progression).toEqual({ scale: p.scale, rows: shown, shown: p.shown });
    const komJson = JSON.stringify(kom);
    for (const row of hidden) expect([row.key, komJson.includes(`"${row.key}"`), komJson.includes(row.label)]).toEqual([row.key, false, false]);
    for (const [who, d] of [["kommunen", kom], ["Miljonbemanning", mb]] as const) {
      expect(htmlProgressionLabels(d), who).toEqual(shown.map((x) => x.label));
      const html = htmlSection(d, "4.").textContent ?? "";
      expect(html, who).toContain(`Skala: ${p.scale}.`);
      expect(html, who).not.toContain(NO_PROGRESSION_TEXT);
      const pdf4 = pdfSection(pdfText(<ReportPdf doc={d} />), 4);
      for (const row of shown) expect([who, row.label, pdf4.includes(row.label), pdf4.includes(row.level)]).toEqual([who, row.label, true, true]);
      for (const row of hidden) expect([who, row.label, pdf4.includes(row.label)]).toEqual([who, row.label, false]);
      expect(pdf4, who).not.toContain(NO_PROGRESSION_TEXT);
      const sec4 = renderedSection4(await renderedBody(d));
      for (const row of shown) expect([who, row.label, sec4.includes(squash(row.label))]).toEqual([who, row.label, true]);
      for (const row of hidden) expect([who, row.label, sec4.includes(squash(row.label))]).toEqual([who, row.label, false]);
    }
    expect(htmlBlocks(kom)).toEqual(htmlBlocks(mb));
    expect(pdfText(<ReportPdf doc={kom} />)).toEqual(pdfText(<ReportPdf doc={mb} />));
    expect(pdfPages(await render(kom))).toEqual(pdfPages(await render(mb)));
  }, 60_000);

  it("avsnitt 4 utan något område på nivå 3: bara raden \"Inget uppnått delmål denna månad.\" – ingen tabell och ingen skala", async () => {
    expect(NO_PROGRESSION_TEXT).toBe("Inget uppnått delmål denna månad.");
    // Nadias december har nivå 0–2.
    const kom = await monthlyDoc(DEC, komActor(DEC));
    const mb = await monthlyDoc(DEC, mbActor());
    expect(mb.m.progression?.shown).toEqual([]);
    expect(mb.m.progression?.rows.length).toBe(10);
    expect(kom.m.progression).toEqual({ scale: mb.m.progression!.scale, rows: [], shown: [] });
    for (const [who, d] of [["kommunen", kom], ["Miljonbemanning", mb]] as const) {
      const sec = htmlSection(d, "4.");
      expect(sec.querySelectorAll("table"), who).toHaveLength(0);
      expect([...sec.querySelectorAll("p")].map((e) => e.textContent?.trim()), who).toEqual([NO_PROGRESSION_TEXT]);
      expect(pdfSection(pdfText(<ReportPdf doc={d} />), 4), who).toEqual(["4. Progression", NO_PROGRESSION_TEXT]);
      expect(renderedSection4(await renderedBody(d)).replace(/^4\.Progression/i, ""), who).toBe(squash(NO_PROGRESSION_TEXT));
    }
    expect(htmlBlocks(kom)).toEqual(htmlBlocks(mb));
    expect(pdfText(<ReportPdf doc={kom} />)).toEqual(pdfText(<ReportPdf doc={mb} />));
  }, 60_000);

  it("kommunen öppnar rapporten först: den fryses med Miljonbemannings hela modell – dokumentationen och alla rader – och kommunen får ändå bara det som visas", async () => {
    const before = structuredClone(rt.store.getRow("reports", DEC_LEVEL3)!.snapshot);
    const kommun = komActor(DEC_LEVEL3);
    rt.store.updateRow("reports", DEC_LEVEL3, { snapshot: null });
    try {
      const first = (await rt.run("query", reportDocument.key, { reportId: DEC_LEVEL3 }, kommun)) as ReportDocResult;
      if (!first.ok) throw new Error(first.reason);
      expect(first.needsSnapshot).toBe(true);
      expect(await rt.run("command", reportSnapshot.key, { reportIds: [DEC_LEVEL3] }, kommun)).toMatchObject({ ok: true, reportIds: [DEC_LEVEL3] });
      const frozen = rt.store.getRow("reports", DEC_LEVEL3)!.snapshot!.model as MonthlyModel;
      expect([frozen.docTextHidden, frozen.docText.length > 20, frozen.progression?.rows.length, frozen.progression?.shown]).toEqual([true, true, 10, ["beredskap", "sprak_kommunikation"]]);
      const kom = await monthlyDoc(DEC_LEVEL3, kommun);
      expect(kom).toEqual(first.doc);
      expect(kom.m).toEqual(customerMonthlyModel(frozen));
      expect("docText" in kom.m).toBe(false);
      expect(kom.m.progression?.rows.map((x) => x.key)).toEqual(["beredskap", "sprak_kommunikation"]);
    } finally {
      rt.store.updateRow("reports", DEC_LEVEL3, { snapshot: before });
    }
  }, 60_000);

  /** Kör fn med en ögonblicksbild som den såg ut före beslutet – efteråt som förut. */
  async function withLegacySnapshot(id: string, fn: (legacy: MonthlyModel | FinalModel) => Promise<void>) {
    const before = structuredClone(rt.store.getRow("reports", id)!.snapshot);
    expect(await rt.run("command", reportSnapshot.key, { reportIds: [id] }, mbActor())).toMatchObject({ ok: true });
    const original = structuredClone(rt.store.getRow("reports", id)!.snapshot!);
    const legacy = beforeDecision(original.model as MonthlyModel | FinalModel, rt.store.rows("monthly_plans"));
    rt.store.updateRow("reports", id, { snapshot: { ...original, model: legacy } });
    try {
      const frozen = structuredClone(rt.store.getRow("reports", id)!.snapshot);
      await fn(legacy);
      // Ögonblicksbilden ändras inte av att rapporten visas.
      expect(rt.store.getRow("reports", id)!.snapshot).toEqual(frozen);
    } finally {
      rt.store.updateRow("reports", id, { snapshot: before });
    }
  }

  it("en månadsrapport som levererades och frystes före beslutet visas som den levererades – planen med alla sex rader, dokumentationen och alla områden", async () => {
    await withLegacySnapshot(DEC, async (legacy) => {
      if (legacy.kind !== "monthly") throw new Error(legacy.kind);
      expect(legacy.docTextHidden).toBeUndefined();
      expect(legacy.progression?.shown).toBeUndefined();
      const kom = await monthlyDoc(DEC, komActor(DEC));
      const mb = await monthlyDoc(DEC, mbActor());
      const all = [...PLAN, ...PLAN_LABELS_BEFORE_2026_12_02];
      // Kommunen får rapporten som den levererades: dokumentationen och alla områden.
      expect(kom.m.docText).toBe(legacy.docText);
      expect(kom.m.progression).toEqual(legacy.progression);
      for (const [who, d] of [["kommunen", kom], ["Miljonbemanning", mb]] as const) {
        expect(d.m.plan, who).toEqual(legacy.plan);
        expect(Object.keys(htmlKv(d, "7.")), who).toEqual(all);
        const pdf = pdfSection(pdfText(<ReportPdf doc={d} />), 7);
        for (const [label, value] of legacy.plan!) expect([who, label, pdf.includes(label), pdf.includes(value)]).toEqual([who, label, true, true]);
        const body = await renderedBody(d);
        for (const label of PLAN_LABELS_BEFORE_2026_12_02) expect(body.includes(squash(label)), `${who} renderad: ${label}`).toBe(true);
        // Avsnitt 3 med dokumentationen.
        expect(htmlSection(d, "3.").textContent, who).toContain(`Dokumentation: ${legacy.docText}`);
        expect(pdfSection(pdfText(<ReportPdf doc={d} />), 3), who).toContain(`Dokumentation: ${legacy.docText}`);
        expect(body.includes(squash(`Dokumentation: ${legacy.docText}`)), who).toBe(true);
        // Avsnitt 4 med alla områden – också de på nivå 0 – och ingen rad om uppnådda delmål.
        expect(legacy.progression?.rows.some((x) => x.level.startsWith("0 ")), who).toBe(true);
        expect(htmlProgressionLabels(d), who).toEqual(legacy.progression!.rows.map((x) => x.label));
        const pdf4 = pdfSection(pdfText(<ReportPdf doc={d} />), 4);
        for (const row of legacy.progression!.rows) expect([who, row.label, pdf4.includes(row.label)]).toEqual([who, row.label, true]);
        expect(pdf4, who).not.toContain(NO_PROGRESSION_TEXT);
        const sec4 = renderedSection4(body);
        for (const row of legacy.progression!.rows) expect([who, row.label, sec4.includes(squash(row.label))]).toEqual([who, row.label, true]);
      }
      expect(htmlBlocks(kom)).toEqual(htmlBlocks(mb));
      expect(pdfText(<ReportPdf doc={kom} />)).toEqual(pdfText(<ReportPdf doc={mb} />));
    });
  }, 60_000);

  it("en slutrapport som levererades och frystes före beslutet visas med dokumentationen i avsnitt 3", async () => {
    await withLegacySnapshot(FIN, async (legacy) => {
      for (const actor of [komActor(FIN), mbActor()]) {
        const d = await docOf(FIN, actor);
        if (d.kind !== "final") throw new Error(d.kind);
        expect(d.m.docTextHidden).toBeUndefined();
        expect(d.m.docText).toBe(legacy.docText);
        expect(htmlSection(d, "3.").textContent).toContain(`Dokumentation: ${legacy.docText}`);
        expect(pdfSection(pdfText(<ReportPdf doc={d} />), 3)).toContain(`Dokumentation: ${legacy.docText}`);
        expect((await renderedBody(d)).includes(squash(`Dokumentation: ${legacy.docText}`))).toBe(true);
      }
    });
  }, 60_000);
});
