// Paritet mot den gamla prototypen: rapportmodellerna byggs av testdatat (createSeed) och jämförs med facit som tagits
// fram ur prototypens egen kod (parity/generate-facit.mjs -> parity/facit.json, MM.reports.modelFor för varje rapport).
// Dessutom: frysningen (levererade rapporter ändras inte) och att beställarrapporten aldrig innehåller det interna målet.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { orderPeriodText, priceFor } from "@/core/cases";
import { requireOperational } from "@/core/config";
import { pct } from "@/core/format";
import { dayOf } from "@/core/time";
import { createSeed } from "@/data/seed";
import { withoutAreaChanges } from "@/data/seed/decisions-2026-10-22";
import { withoutFirstMeetingDemo } from "@/data/seed/decisions-2026-11-09";
import { withoutAbsenceDeviationDemo } from "@/data/seed/decisions-2026-11-25";
import { withoutPulseCampaign } from "@/data/seed/decisions-2026-11-25-puls";
import { ACTIVITY_TYPES } from "@/data/seed/constants";
import { emptyDb, type Db, type Report } from "@/data/schema";
import {
  canonicalJson, customerMonthlyModel, customerWeeklyModel, driftedSinceDelivery, frozenModel, reportModel, summaryFromNumbers, type AttStats, type MonthlyModel, type OrderModel,
  type ReportEnv, type SummaryModel, type WeeklyModel, type WeeklySection,
} from "./model";
import { parseDocText } from "./facts";
import { customerSummaryContent, effStatus, goalSentence, periodText, reportTitle, statusLabel } from "./report-helpers";
import type { StatTable } from "@/core/statistics";

type FacitRow = { model: string; title: string; period: string; eff: string; statusLabel: string; next: string; overdue: boolean; week: boolean };
type Facit = { meta: { now: string; count: number }; sample: Record<string, { id: string; model: unknown }>; reports: Record<string, FacitRow> };
const facit = JSON.parse(readFileSync(new URL("./parity/facit.json", import.meta.url), "utf8")) as Facit;

// Facit är från före bytet av yrkesområde i testdatat (Karims beslut 2026-10-22) och före BOT-27-0043:s första möte i januari
// (Karims beslut 2026-11-09) – rapporterna visar ärendets nuvarande yrkesområde, första möte och planerade slut, så jämförelsen
// görs på testdatat utan dem (som src/core/parity.test.ts).
// Avvikelsen vid ogiltig frånvaro över 20 % i BOT-26-0030 (Karims beslut 2026-11-25) finns inte heller i den gamla prototypen.
// Puls & kvalitetsmätningens decemberutskick (Karims beslut 2026-11-25) finns inte i facit – jämförelsen görs utan det.
const db = withoutAbsenceDeviationDemo(withoutPulseCampaign(withoutFirstMeetingDemo(withoutAreaChanges({ ...emptyDb(), ...(createSeed() as unknown as Partial<Db>) } as Db))));
const contract = db.contracts.find((c) => c.id === "c-bot")!;
const supplier = db.organizations.find((o) => o.id === contract.supplierId)!;
const env: ReportEnv = { cfg: requireOperational(contract.config), contract: { id: contract.id, startsOn: contract.startsOn, supplierName: supplier.name }, now: facit.meta.now, activityTypes: ACTIVITY_TYPES };
const hash = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex").slice(0, 16);
const J = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const rep = (id: string) => db.reports.find((r) => r.id === id)!;
/**
 * Dokumenterad avvikelse (granskningen 2026-10-13): meningen om veckomålet i avsnitt 3 skriver inte ut delar som är noll
 * (goalSentence). Jämförelsen läser tillbaka antalen (parseDocText), kontrollerar att meningen är exakt goalSentence av dem och
 * sätter tillbaka prototypens mening med alla tre delarna – så att resten av texten och modellen fortfarande jämförs med facit.
 * Frysta rapporter har kvar den äldre meningen och lämnas som de är.
 */
function protoDocText(t: string): string {
  const p = parseDocText(t);
  if (!p || /^Inga godkända veckoavstämningar/.test(t)) return t;
  const g = p.goals;
  const times = (n: number) => `${n} ${n === 1 ? "gång" : "gånger"}`;
  const old = `Veckomålet uppnåddes ${times(g.yes)}, delvis ${times(g.partly)} och inte ${times(g.no)}.`;
  if (t.endsWith(` ${old}`)) return t;
  const sentence = goalSentence(g);
  expect(t.endsWith(` ${sentence}`), t).toBe(true);
  return `${t.slice(0, -sentence.length)}${old}`;
}
/**
 * Dokumenterad avvikelse (beslut 2026-10-07, synpunkt #10): orderbekräftelsen har inget veckopris – fältet price är ersatt av
 * omfattningen i text (period). Jämförelsen kontrollerar omfattningen för sig och lägger tillbaka prototypens pris, så att alla
 * andra fält fortfarande jämförs med facit.
 */
/**
 * Dokumenterad avvikelse (Karims beslut 2026-11-25): beställarrapporten har exakta antal och tre nya fält – avbrott per
 * resultatrad, deltagare utan progression och avbrott utan resultat. Jämförelsen kontrollerar dem för sig (se nedan), tar
 * bort dem och skriver sammanfattningen med prototypens "färre än 5" – så att resten av modellen fortfarande jämförs med facit.
 * Avvikelsemeningen säger bara att avvikelserna registrerades (den automatiska vid ogiltig frånvaro och Övrig avvikelse skapas
 * utan åtgärd) – jämförelsen skriver tillbaka prototypens "har hanterats med åtgärd".
 */
function protoSummary(m: SummaryModel): string {
  const sm = (n: number) => (n > 0 && n < m.minN ? `färre än ${m.minN}` : String(n));
  const uc = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
  return summaryFromNumbers(m)
    .replace(/var (\d+) deltagare aktiva och (\d+) nya/, (_, a: string, b: string) => `var ${sm(+a)} deltagare aktiva och ${sm(+b)} nya`)
    .replace(/startade\. (\d+) insatser avslutades, varav (\d+) till/, (_, a: string, b: string) => `startade. ${uc(sm(+a))} insatser avslutades, varav ${sm(+b)} till`)
    .replace(/(\d+) avvikelser? på deltagarnivå registrerades\./, (_, a: string) => `${uc(sm(+a))} avvikelser på deltagarnivå har hanterats med åtgärd.`);
}
function summaryAsPrototype(m: SummaryModel): unknown {
  // Statistiken (Karims beslut 2026-11-25) finns inte i den gamla prototypen: deltagarna är de aktiva under månaden.
  // Förslaget i utkastet (autoSummary, Karims fråga 2026-12-02) är nytt: bara i utkast utan sparad text, och då är summary null.
  const { noProgression, avbrottNoResult, statistics, deviationsByKind, autoSummary, ...rest } = m;
  if (statistics) expect(statistics.participants, "statistics.participants").toBe(m.active);
  if (statistics) expect(statistics.tables.map((t) => t.key), "statistics.tables").toEqual(["gender", "age", "unit"]);
  if (autoSummary !== undefined) {
    expect(m.summary, "summary i ett utkast med förslag").toBeNull();
    expect(autoSummary).toBe(summaryFromNumbers(m));
  }
  expect(noProgression, "noProgression").toEqual(expect.any(Number));
  expect(avbrottNoResult, "avbrottNoResult").toEqual(expect.any(Number));
  // Avvikelserna per typ (Karims beslut 2026-11-25): summan står kvar och jämförs med facit.
  expect(deviationsByKind, "deviationsByKind").toEqual({ absence: expect.any(Number), other: expect.any(Number), absencePercentAbove: 20 });
  expect(deviationsByKind!.absence + deviationsByKind!.other).toBe(m.deviations);
  // Nöjdhetens intervall (Karims beslut 2026-11-25): testdatats svar är på den äldre enkäten (4–5).
  const { satisfiedRange, ...pulse } = m.pulse;
  expect(satisfiedRange, "satisfiedRange").toBe("4–5");
  const rate = (x: SummaryModel["result"]["month"]) => {
    const { avbrott, ...r } = x;
    expect(avbrott, "avbrott").toEqual(expect.any(Number));
    return r;
  };
  if (m.summary != null) expect(m.summary).toBe(summaryFromNumbers(m));
  return {
    ...rest, pulse, summary: m.summary == null ? null : protoSummary(m),
    result: { ...m.result, month: rate(m.result.month), rolling: rate(m.result.rolling), sinceStart: rate(m.result.sinceStart) },
  };
}
function asPrototype(r: Report, m: unknown): unknown {
  if (r.kind === "customer_summary" && m) return summaryAsPrototype(m as SummaryModel);
  if ((r.kind === "monthly" || r.kind === "final") && m && typeof (m as { docText?: unknown }).docText === "string") {
    return { ...(m as object), docText: protoDocText((m as { docText: string }).docText) };
  }
  if (r.kind !== "order_confirmation" || !m) return m;
  // Det första mötets datum och tid (Karims beslut 2026-11-27) finns inte i den gamla prototypen.
  const { period, firstMeetingAt, ...rest } = m as OrderModel;
  void firstMeetingAt;
  const c = db.cases.find((x) => x.id === r.caseId)!;
  expect(period).toBe(orderPeriodText(c));
  expect(canonicalJson(m)).not.toMatch(/price/i);
  return { ...rest, price: priceFor(db.price_items, c.primaryAreaCode, c.startDate || c.plannedStart || c.desiredStart || dayOf(env.now), c.contractId) };
}

describe("rapportmodellerna har paritet med den gamla prototypen", () => {
  it("samma antal rapporter", () => {
    expect(db.reports.length).toBe(facit.meta.count);
  });
  for (const [name, s] of Object.entries(facit.sample)) {
    it(`hela modellen: ${name} (${s.id})`, () => {
      expect(asPrototype(rep(s.id), J(reportModel(db, rep(s.id), env)))).toEqual(s.model);
    });
  }
  it("kontrollsumma för varje rapports modell, rubrik, period och status", () => {
    const diff: string[] = [];
    for (const r of db.reports) {
      const f = facit.reports[r.id];
      if (!f) {
        diff.push(`${r.id}: saknas i facit`);
        continue;
      }
      if (hash(asPrototype(r, J(reportModel(db, r, env)))) !== f.model) diff.push(`${r.id} (${r.kind}): modellen`);
      if (reportTitle(r) !== f.title) diff.push(`${r.id}: rubriken ${reportTitle(r)} ≠ ${f.title}`);
      if (periodText(r) !== f.period) diff.push(`${r.id}: perioden ${periodText(r)} ≠ ${f.period}`);
      // Dokumenterad avvikelse (beslut 2026-10-07): beställarrapporten lämnas utanför Miljonmatch – levererad men aldrig
      // kvitterad i portalen (prototypen: öppnad av kommunens chef).
      const outside = r.kind === "customer_summary" && r.status === "delivered" && f.eff === "opened";
      const [eff, label] = outside ? ["delivered", "Lämnad till kommunen"] : [f.eff, f.statusLabel];
      if (effStatus(r) !== eff || statusLabel(r) !== label) diff.push(`${r.id}: statusen`);
    }
    expect(diff).toEqual([]);
  });
});

describe("frysning", () => {
  const dec = rep("rep-16008");
  it("en levererad rapport byggs av uppgifterna vid leveransen – en senare ändring av närvaron syns inte", () => {
    const before = J(reportModel(db, dec, env));
    const act = db.activities.find((a) => a.caseId === dec.caseId && a.startsAt.startsWith("2026-12") && db.attendance.some((x) => x.activityId === a.id && x.status === "present"))!;
    const changed: Db = { ...db, attendance: db.attendance.map((x) => (x.activityId === act.id ? { ...x, status: "absent_invalid", reason: "", registeredAt: "2027-02-01T09:13" } : x)) };
    const snap: Report = { ...dec, snapshot: { reportId: dec.id, takenAt: "2027-02-01T09:12", deliveredAt: dec.deliveredAt, model: frozenModel(db, dec, env) } };
    // Med ögonblicksbild: oförändrat, och ändringen upptäcks.
    expect(J(reportModel(changed, snap, env))).toEqual(before);
    expect(driftedSinceDelivery(changed, snap, env)).toBe(true);
    expect(driftedSinceDelivery(db, snap, env)).toBe(false);
    // Dagens data ger en annan modell.
    expect(J(reportModel(changed, snap, env, { live: true }))).not.toEqual(before);
  });
});

describe("beställarrapporten", () => {
  it("förslaget till sammanfattning nämner aldrig det interna målet", () => {
    const m = reportModel(db, rep("rep-16699"), env) as SummaryModel;
    const text = summaryFromNumbers(m);
    expect(text).toMatch(/^Under januari 2027 var 134 deltagare aktiva och 44 nya insatser startade\./);
    expect(text).not.toMatch(/35\s?%|internt? mål/i);
    expect(canonicalJson(m)).not.toMatch(/internalTarget|0\.35/);
  });
});

describe("beställarrapporten utan kommundel och med förslaget till sammanfattning i utkastet (Karims beslut 2026-12-02)", () => {
  const jan = rep("rep-16699");
  const dec = rep("rep-16698");
  const OWN = "Egen sammanfattning från avtalsansvarig.";

  it("statistiken har kön, ålder och anvisande enhet – ingen kommundel – i utkastet och den frysta modellen, fast avtalet och ärendena har kommundelar", () => {
    expect(env.cfg.districts?.items.length).toBeGreaterThan(0);
    expect(db.cases.some((c) => c.homeDistrict)).toBe(true);
    for (const m of [reportModel(db, jan, env), frozenModel(db, dec, env)] as SummaryModel[]) {
      expect(m.statistics?.tables.map((t) => t.key)).toEqual(["gender", "age", "unit"]);
      expect(canonicalJson(m.statistics)).not.toMatch(/Kommundel|Norra Botkyrka|Södra Botkyrka|district|region:/i);
      for (const t of m.statistics!.tables) expect(t.rows.find((r) => r.kind === "total")?.count, t.key).toBe(m.active);
    }
  });

  it("en rapport som levererades med tabellen Kommundel visas som den levererades – och ser inte ändrad ut", () => {
    const fresh = J(frozenModel(db, dec, env) as SummaryModel);
    const district: StatTable = {
      key: "district", title: "Kommundel",
      rows: [
        { key: "region:norra", label: "Norra Botkyrka", count: fresh.active, kind: "region" },
        { key: "saknas", label: "Uppgift saknas", count: 0, kind: "missing" },
        { key: "total", label: "Totalt", count: fresh.active, kind: "total" },
      ],
    };
    const [gender, age, unit] = fresh.statistics!.tables;
    const old: SummaryModel = { ...fresh, statistics: { ...fresh.statistics!, tables: [gender, age, district, unit] } };
    const snap: Report = { ...dec, snapshot: { reportId: dec.id, takenAt: "2027-01-12T10:05", deliveredAt: dec.deliveredAt, model: old } };
    expect(J(reportModel(db, snap, env))).toEqual(old);
    expect(driftedSinceDelivery(db, snap, env)).toBe(false);
  });

  it("utkastet utan sparad sammanfattning: förslaget ur siffrorna som autoSummary – summary är null", () => {
    expect(jan.summary).toBeFalsy();
    const m = reportModel(db, jan, env) as SummaryModel;
    expect(m.summary).toBeNull();
    expect(m.autoSummary).toBe(summaryFromNumbers(m));
    expect(m.autoSummary).toMatch(/^Under januari 2027 var \d+ deltagare aktiva/);
    expect(m.autoSummary).not.toMatch(/35\s?%|internt? mål/i);
  });

  it("med en sparad sammanfattning gäller den – inget förslag, också när rapporten är godkänd men inte levererad", () => {
    for (const r of [{ ...jan, summary: OWN }, { ...jan, summary: OWN, status: "approved" as const, approvedBy: "u-johan", approvedAt: "2027-02-08T10:00" }]) {
      const m = reportModel(db, r, env) as SummaryModel;
      expect(m.summary).toBe(OWN);
      expect(m).not.toHaveProperty("autoSummary");
    }
  });

  it("förslaget bara i utkast: en godkänd rapport utan sparad text har inget autoSummary (granskningen 2026-12-02)", () => {
    // Servern godkänner inte utan sparad text (reportApprove), men raden kan finnas sedan tidigare – då visas "–", som förut.
    const m = reportModel(db, { ...jan, summary: null, status: "approved", approvedBy: "u-johan", approvedAt: "2027-02-08T10:00" }, env) as SummaryModel;
    expect(m.summary).toBeNull();
    expect(m).not.toHaveProperty("autoSummary");
    // Granskad (reviewed) är fortfarande ett utkast.
    expect((reportModel(db, { ...jan, summary: null, status: "reviewed" }, env) as SummaryModel).autoSummary).toBe(summaryFromNumbers(m));
  });

  it("vid leveransen och frysningen: den sparade texten, som förut – aldrig autoSummary", () => {
    const saved = frozenModel(db, { ...dec, summary: OWN }, env) as SummaryModel;
    expect(saved.summary).toBe(OWN);
    expect(saved).not.toHaveProperty("autoSummary");
    // En levererad rapport utan sparad text (testdatat) får förslaget fryst som sammanfattning – oförändrat.
    const seeded = frozenModel(db, dec, env) as SummaryModel;
    expect(seeded.summary).toBe(summaryFromNumbers(seeded));
    expect(seeded).not.toHaveProperty("autoSummary");
    expect(reportModel(db, dec, env)).not.toHaveProperty("autoSummary");
  });
});

describe("beställarrapporten: Första möte inom en vecka räknar det första bokade mötet (seesSlaStats, Karims beslut 2026-11-09)", () => {
  it("en sen ombokning efter att deltagaren inte kom ändrar inte raden – bara ärendet och mötets tid läses", () => {
    // Testdatat med BOT-27-0043:s första möte fredag 29 januari kl. 14.00 (beställt i januari).
    const live = { ...emptyDb(), ...(createSeed() as unknown as Partial<Db>) } as Db;
    const senv: ReportEnv = { ...env, cfg: { ...env.cfg, customerVisibility: { ...env.cfg.customerVisibility, seesSlaStats: true } } };
    const jan = live.reports.find((x) => x.kind === "customer_summary" && x.month === "2027-01");
    expect(jan).toBeTruthy();
    const draft: Report = { ...jan!, status: "draft", deliveredAt: null };
    const sla = (d: Parameters<typeof reportModel>[0]) => (reportModel(d, draft, senv) as SummaryModel).sla;
    const before = sla(live);
    expect(before?.some(([label]) => /första möte/i.test(label))).toBe(true);
    // Deltagaren kom inte och mötet bokades om till 15 februari – långt efter veckan.
    const rebooked = { ...live, cases: live.cases.map((c) => (c.id === "case-270043" ? { ...c, firstMeetingAt: "2027-02-15T10:00" } : c)) };
    expect(sla({ ...rebooked, first_meeting_no_shows: [{ caseId: "case-270043", meetingAt: "2027-01-29T14:00" }] })).toEqual(before);
    // Utan registreringen räknas ombokningen som sent (så som det var före beslutet).
    expect(sla({ ...rebooked, first_meeting_no_shows: [] })).not.toEqual(before);
  });
});

describe("beställarrapporten: Karims beslut 2026-11-25 (exakta antal, avbrott, deltagare utan progression, avbrott utan resultat)", () => {
  const summary = (d: Db) => reportModel(d, rep("rep-16699"), env) as SummaryModel;
  const inJan = (c: Db["cases"][number]) => c.status === "closed" && c.endDate != null && c.endDate >= "2027-01-01" && c.endDate <= "2027-01-31";
  const isAvbrott = (r: string | null) => r != null && r.startsWith("avbrott_");

  it("sammanfattningen har exakta antal – aldrig \"färre än 5\"", () => {
    const m = summary(db);
    const small = { ...m, active: 3, started: 1, closed: 4, deviations: 2, result: { ...m.result, month: { ...m.result.month, num: 1 } } };
    const text = summaryFromNumbers(small);
    expect(text).toMatch(/^Under januari 2027 var 3 deltagare aktiva och 1 nya insatser startade\. 4 insatser avslutades, varav 1 till arbete eller studier\./);
    expect(text).toContain("2 avvikelser på deltagarnivå registrerades.");
    expect(text).not.toMatch(/färre än/i);
    // Den automatiska avvikelsen och Övrig avvikelse skapas utan åtgärd – meningen säger inte att de har hanterats med åtgärd.
    expect(text).not.toMatch(/hanterats/);
    expect(summaryFromNumbers({ ...small, deviations: 1 })).toContain(" 1 avvikelse på deltagarnivå registrerades.");
    expect(summaryFromNumbers({ ...small, deviations: 0 })).toMatch(/ Inga avvikelser på deltagarnivå registrerades\.$/);
  });

  it("Avbrott per resultatrad: alla avslut i perioden med en avbrottsorsak – också flytt och kommunens beslut, som inte räknas i nämnaren", () => {
    const m = summary(db);
    const want = db.cases.filter((c) => inJan(c) && isAvbrott(c.endReason)).length;
    expect(want).toBeGreaterThan(0);
    expect(m.result.month.avbrott).toBe(want);
    // En deltagare som flyttar räknas inte i resultatgraden men är ett avbrott.
    const c = db.cases.find((x) => inJan(x) && x.endReason === "arbete")!;
    const moved = summary({ ...db, cases: db.cases.map((x) => (x.id === c.id ? { ...x, endReason: "avbrott_flytt" as const, resultClass: "excluded" as const } : x)) });
    expect(moved.result.month.avbrott).toBe(want + 1);
    expect(moved.result.month.den).toBe(m.result.month.den - 1);
    expect(m.result.rolling.avbrott).toBeGreaterThanOrEqual(want);
    expect(m.result.sinceStart.avbrott).toBe(db.cases.filter((x) => x.status === "closed" && x.endDate != null && x.endDate <= "2027-01-31" && isAvbrott(x.endReason)).length);
  });

  it("Avbrott utan resultat: avslutade under månaden med avbrott och utan resultat – ett avbrott med resultat räknas inte; 0 utan avbrott", () => {
    const m = summary(db);
    const ab = db.cases.filter((c) => inJan(c) && isAvbrott(c.endReason));
    expect(m.avbrottNoResult).toBe(ab.filter((c) => c.resultClass !== "result").length);
    expect(m.avbrottNoResult).toBeGreaterThan(0);
    const withResult = summary({ ...db, cases: db.cases.map((x) => (x.id === ab[0].id ? { ...x, resultClass: "result" as const } : x)) });
    expect(withResult.avbrottNoResult).toBe(m.avbrottNoResult! - 1);
    // Avbrottet står kvar i resultattabellens Avbrott.
    expect(withResult.result.month.avbrott).toBe(m.result.month.avbrott);
    const none = summary({ ...db, cases: db.cases.map((x) => (inJan(x) && isAvbrott(x.endReason) ? { ...x, endReason: "planerat_utan_resultat" as const } : x)) });
    expect(none.avbrottNoResult).toBe(0);
    expect(none.result.month.avbrott).toBe(0);
  });

  it("Deltagare utan progression: bara godkända bedömningar för månaden, inget obligatoriskt område på nivå 1 eller högre – de valfria räknas aldrig", () => {
    const cfg = env.cfg;
    const approved = db.monthly_assessments.filter((x) => x.month === "2027-01" && x.status === "approved");
    expect(approved.length).toBeGreaterThan(3);
    expect(summary(db).noProgression).toBe(0);
    type Ma = (typeof approved)[number];
    const levels = (x: Ma, level: (key: string) => number): Ma => ({
      ...x, areas: Object.fromEntries([...cfg.progression.areas, ...cfg.progression.optionalAreas].map((k) => [k, { ...x.areas[k], level: level(k) }])) as Ma["areas"],
    });
    const optional = new Set<string>(cfg.progression.optionalAreas);
    const [a, b, c] = approved;
    // a: alla obligatoriska på 0, de valfria på 3 – räknas. b: ett obligatoriskt område på nivå 1 – räknas inte. c: utkast med allt på 0 – räknas inte.
    const changed = db.monthly_assessments.map((x) =>
      x.id === a.id ? levels(x, (k) => (optional.has(k) ? 3 : 0))
        : x.id === b.id ? levels(x, (k) => (k === cfg.progression.areas[0] ? 1 : 0))
          : x.id === c.id ? { ...levels(x, () => 0), status: "draft" as const }
            : x,
    );
    expect(summary({ ...db, monthly_assessments: changed }).noProgression).toBe(1);
  });

  it("en ögonblicksbild från före beslutet (utan de nya fälten, med byTrack) visas som den är och ser inte ut att ha ändrats", () => {
    const dec = rep("rep-16698");
    const fresh = J(frozenModel(db, dec, env) as SummaryModel);
    const { noProgression, avbrottNoResult, ...old } = fresh;
    void noProgression;
    void avbrottNoResult;
    const strip = (x: SummaryModel["result"]["month"]) => {
      const { avbrott, ...r } = x;
      void avbrott;
      return r;
    };
    // Ögonblicksbilden från före besluten har inte heller nöjdhetens intervall (pulse.satisfiedRange).
    const { satisfiedRange, ...oldPulse } = old.pulse;
    expect(satisfiedRange).toBe("4–5");
    const oldModel = { ...old, pulse: oldPulse, result: { ...old.result, month: strip(old.result.month), rolling: strip(old.result.rolling), sinceStart: strip(old.result.sinceStart) } };
    expect(oldModel.pulse).not.toHaveProperty("satisfiedRange");
    expect(oldModel.byTrack.length).toBeGreaterThan(0);
    const snap: Report = { ...dec, snapshot: { reportId: dec.id, takenAt: "2027-01-12T10:05", deliveredAt: dec.deliveredAt, model: oldModel } };
    expect(J(reportModel(db, snap, env))).toEqual(oldModel);
    expect(driftedSinceDelivery(db, snap, env)).toBe(false);
    // Den frysta rapporten visar den äldre enkätens intervall.
    expect(customerSummaryContent(oldModel as SummaryModel).pulse.map(([k]) => k)).toContain("Andel nöjda (4–5)");
    // En verklig ändring av underlaget upptäcks fortfarande: ett verifierat resultat i december blir inget resultat.
    const c = db.cases.find((x) => x.status === "closed" && x.endDate?.startsWith("2026-12") && x.resultClass === "result" && x.resultVerifiedAt)!;
    expect(driftedSinceDelivery({ ...db, cases: db.cases.map((x) => (x.id === c.id ? { ...x, resultClass: "no_result" as const } : x)) }, snap, env)).toBe(true);
    // En ny ögonblicksbild (med fälten) jämförs som vanligt.
    expect(driftedSinceDelivery(db, { ...snap, snapshot: { ...snap.snapshot!, model: fresh } }, env)).toBe(false);
  });

  it("statistiken (Karims beslut 2026-11-25) räknas inte i kontrollen av levererade rapporter – kommundelen och födelseåret har ingen historik", () => {
    const dec = rep("rep-16698");
    const fresh = J(frozenModel(db, dec, env) as SummaryModel);
    expect(fresh.statistics?.participants).toBe(fresh.active);
    const snap: Report = { ...dec, snapshot: { reportId: dec.id, takenAt: "2027-01-12T10:05", deliveredAt: dec.deliveredAt, model: fresh } };
    // Kommundelen rättas och ett födelseår fylls i efter leveransen: statistiken blir en annan, men rapporten har inte "ändrats".
    const changed = {
      ...db,
      cases: db.cases.map((x) => ({ ...x, homeDistrict: "tumba" })),
      persons: db.persons.map((p) => ({ ...p, birthYear: 1950 })),
    };
    expect(J(frozenModel(changed, dec, env) as SummaryModel).statistics).not.toEqual(fresh.statistics);
    expect(driftedSinceDelivery(changed, snap, env)).toBe(false);
  });
});

describe("beställarrapporten: avvikelserna per typ (Karims beslut 2026-11-25)", () => {
  const summary = (d: Db) => reportModel(d, rep("rep-16699"), env) as SummaryModel;
  const inJan = (t: string) => t >= "2027-01-01" && t <= "2027-01-31T23:59";

  it("ogiltig frånvaro över gränsen för sig, övriga och Röd samlad status tillsammans – summan står kvar, gränsen ur avtalet", () => {
    const m = summary(db);
    const jan = db.deviations.filter((x) => inJan(x.createdAt));
    expect(m.deviationsByKind).toEqual({ absence: 0, other: jan.length, absencePercentAbove: 20 });
    const [a, b] = jan;
    const changed = summary({ ...db, deviations: db.deviations.map((x) => (x.id === a.id ? { ...x, kind: "absence" as const } : x.id === b.id ? { ...x, kind: "red_status" as const } : x)) });
    expect(changed.deviationsByKind).toEqual({ absence: 1, other: jan.length - 1, absencePercentAbove: 20 });
    expect(changed.deviations).toBe(m.deviations);
    // Regeln saknas i avtalet: ingen gräns (raden visas inte), antalen står kvar.
    const { invalidAbsenceDeviation: _r, ...attendance } = env.cfg.attendance;
    void _r;
    const off = reportModel(db, rep("rep-16699"), { ...env, cfg: { ...env.cfg, attendance } }) as SummaryModel;
    expect(off.deviationsByKind).toEqual({ absence: 0, other: jan.length, absencePercentAbove: null });
  });

  it("raderna i avsnittet Avvikelser: med regeln två rader – utan regeln räknas en automatisk avvikelse med i Övriga avvikelser", () => {
    const jan = db.deviations.filter((x) => inJan(x.createdAt));
    const withAbsence = { ...db, deviations: db.deviations.map((x) => (x.id === jan[0].id ? { ...x, kind: "absence" as const } : x)) };
    const rows = (m: SummaryModel) => customerSummaryContent(m).deviations.slice(0, -3);
    expect(rows(summary(withAbsence))).toEqual([["Ogiltig frånvaro över 20 %", "1"], ["Övriga avvikelser", String(jan.length - 1)]]);
    const { invalidAbsenceDeviation: _r, ...attendance } = env.cfg.attendance;
    void _r;
    const off = reportModel(withAbsence, rep("rep-16699"), { ...env, cfg: { ...env.cfg, attendance } }) as SummaryModel;
    expect(off.deviationsByKind).toEqual({ absence: 1, other: jan.length - 1, absencePercentAbove: null });
    // Regeln avstängd (eller nyckeln borttagen vid en återställning): avvikelsen försvinner inte ur dokumentet till kommunen.
    expect(rows(off)).toEqual([["Övriga avvikelser", String(jan.length)]]);
    expect(customerSummaryContent(off).deviations.slice(-3).map(([k]) => k)).toEqual(["Avtalsavvikelser", "Deltagare utan progression", "Avbrott utan resultat"]);
    // En ögonblicksbild från före beslutet: den gamla raden med summan.
    const { deviationsByKind: _k, ...old } = off;
    void _k;
    expect(rows(old as SummaryModel)).toEqual([["Avvikelser på deltagarnivå", String(jan.length)]]);
  });

  it("en ögonblicksbild utan typerna ser inte ut att ha ändrats – en verklig ändring upptäcks fortfarande", () => {
    const dec = rep("rep-16698");
    const fresh = J(frozenModel(db, dec, env) as SummaryModel);
    expect(fresh.deviationsByKind).toEqual({ absence: 0, other: fresh.deviations, absencePercentAbove: 20 });
    const { deviationsByKind: _k, ...old } = fresh;
    void _k;
    const snap: Report = { ...dec, snapshot: { reportId: dec.id, takenAt: "2027-01-12T10:05", deliveredAt: dec.deliveredAt, model: old } };
    expect(J(reportModel(db, snap, env))).toEqual(old);
    expect(driftedSinceDelivery(db, snap, env)).toBe(false);
    // En verklig ändring: ett verifierat resultat i december blir inget resultat.
    const c = db.cases.find((x) => x.status === "closed" && x.endDate?.startsWith("2026-12") && x.resultClass === "result" && x.resultVerifiedAt)!;
    expect(driftedSinceDelivery({ ...db, cases: db.cases.map((x) => (x.id === c.id ? { ...x, resultClass: "no_result" as const } : x)) }, snap, env)).toBe(true);
    // En ögonblicksbild med typerna: en ändrad typ i december upptäcks.
    const withKinds: Report = { ...snap, snapshot: { ...snap.snapshot!, model: fresh } };
    expect(driftedSinceDelivery(db, withKinds, env)).toBe(false);
    const decDev = db.deviations.find((x) => x.createdAt.startsWith("2026-12"))!;
    expect(driftedSinceDelivery({ ...db, deviations: db.deviations.map((x) => (x.id === decDev.id ? { ...x, kind: "absence" as const } : x)) }, withKinds, env)).toBe(true);
  });

  it("gränsen är avtalets konfiguration vid leveransen: regeln på eller av efteråt ger ingen falsk ändring – antalen jämförs fortfarande", () => {
    const dec = rep("rep-16698");
    const { invalidAbsenceDeviation: _r, ...attendance } = env.cfg.attendance;
    void _r;
    const envOff: ReportEnv = { ...env, cfg: { ...env.cfg, attendance } };
    // Levererad innan den manuella filen satt nyckeln (koden driftsatt först): ögonblicksbilden har ingen gräns.
    const frozenOff = J(frozenModel(db, dec, envOff) as SummaryModel);
    expect(frozenOff.deviationsByKind?.absencePercentAbove).toBeNull();
    const snapOff: Report = { ...dec, snapshot: { reportId: dec.id, takenAt: "2027-01-12T10:05", deliveredAt: dec.deliveredAt, model: frozenOff } };
    expect(driftedSinceDelivery(db, snapOff, envOff)).toBe(false);
    // Nyckeln sätts (den manuella filen): ingen ändring – och rapporten visar fortfarande det som lämnades.
    expect(driftedSinceDelivery(db, snapOff, env)).toBe(false);
    expect((reportModel(db, snapOff, env) as SummaryModel).deviationsByKind?.absencePercentAbove).toBeNull();
    // Spegelfallet: levererad med regeln, nyckeln tas bort (återställningens första steg).
    const snapOn: Report = { ...snapOff, snapshot: { ...snapOff.snapshot!, model: J(frozenModel(db, dec, env) as SummaryModel) } };
    expect(driftedSinceDelivery(db, snapOn, env)).toBe(false);
    expect(driftedSinceDelivery(db, snapOn, envOff)).toBe(false);
    // En verklig ändring av typen upptäcks fortfarande, med regeln på eller av.
    const decDev = db.deviations.find((x) => x.createdAt.startsWith("2026-12") && x.kind !== "absence")!;
    const changed = { ...db, deviations: db.deviations.map((x) => (x.id === decDev.id ? { ...x, kind: "absence" as const } : x)) };
    expect(driftedSinceDelivery(changed, snapOff, env)).toBe(true);
    expect(driftedSinceDelivery(changed, snapOn, envOff)).toBe(true);
  });
});

describe("testdatats avvikelser vid ogiltig frånvaro i dokumenten (Karims beslut 2026-11-25)", () => {
  // Hela testdatat – utan withoutAbsenceDeviationDemo (som jämförelsen med facit ovan använder).
  const full = withoutFirstMeetingDemo(withoutAreaChanges({ ...emptyDb(), ...(createSeed() as unknown as Partial<Db>) } as Db));
  const fullRep = (id: string) => full.reports.find((r) => r.id === id)!;

  it("beställarrapporten: december (lämnad) räknar BOT-26-0107, januari (utkast) BOT-26-0148 och BOT-26-0159", () => {
    const dec = reportModel(full, fullRep("rep-16698"), env) as SummaryModel;
    const jan = reportModel(full, fullRep("rep-16699"), env) as SummaryModel;
    expect(dec.deviationsByKind).toMatchObject({ absence: 1, absencePercentAbove: 20 });
    expect(jan.deviationsByKind).toMatchObject({ absence: 2, absencePercentAbove: 20 });
    expect(customerSummaryContent(dec).deviations[0]).toEqual(["Ogiltig frånvaro över 20 %", "1"]);
    expect(customerSummaryContent(jan).deviations[0]).toEqual(["Ogiltig frånvaro över 20 %", "2"]);
  });

  it("BOT-26-0107:s lämnade månadsrapport för december: avvikelsen i avsnitt 6, likadant för kommunen, utan antal", () => {
    const r = fullRep("rep-15819");
    expect([r.caseId, r.kind, r.month, !!r.deliveredAt]).toEqual(["case-260107", "monthly", "2026-12", true]);
    const m = reportModel(full, r, env) as MonthlyModel;
    const item = m.deviations.items.find((x) => x.id === "dev-franvaro-case-260107-2026-12");
    expect(item).toMatchObject({ description: "Ogiltig frånvaro över 20 % i december 2026.", status: "Avslutad" });
    expect(customerMonthlyModel(m).deviations).toEqual(m.deviations);
    expect(canonicalJson(m.deviations)).not.toMatch(/\d+ av \d+/);
  });
});

// ================================================================ Karims beslut 2026-12-02: kommunens veckorapport bara i procent
describe("kommunens veckorapport om närvaro: bara närvarograden per deltagare (Karims beslut 2026-12-02)", () => {
  const stats = (p: Partial<AttStats>): AttStats => ({ planned: 0, present: 0, late: 0, absentValid: 0, absentInvalid: 0, unregistered: 0, reasons: {}, rate: null, ...p });
  const section = (caseNumber: string, st: AttStats, extra: Partial<WeeklySection> = {}): WeeklySection => ({
    caseId: `case-${caseNumber}`, caseNumber, stats: st, paused: false, rows: [], actions: [], risk: "Ingen risk noterad", ...extra,
  });
  const NOW = "2027-02-01T09:00";
  const model: WeeklyModel = {
    kind: "weekly_attendance", week: "2027-W03", recipientUserId: "k-maria", now: NOW,
    sections: [
      // Två närvarande, en sen, en giltig och en ogiltig frånvaro: 3 av 5 registrerade.
      section("BOT-26-0001", stats({ planned: 5, present: 2, late: 1, absentValid: 1, absentInvalid: 1, reasons: { Sjukdom: 1 }, rate: 0.6 }), {
        rows: [
          { id: "a-1", startsAt: "2027-01-18T09:00", kind: "yrkesmoment", status: "present", reason: "" },
          { id: "a-2", startsAt: "2027-01-19T09:00", kind: "möte", status: "late", reason: "" },
          { id: "a-3", startsAt: "2027-01-20T09:00", kind: "yrkesmoment", status: "absent_valid", reason: "Sjukdom" },
          { id: "a-4", startsAt: "2027-01-21T09:00", kind: "yrkesmoment", status: "absent_invalid", reason: "" },
          { id: "a-5", startsAt: "2027-01-22T09:00", kind: "möte", status: "present", reason: "" },
        ],
        actions: ["Samtal om frånvaron."], risk: "Bevakas",
      }),
      // Inga tillfällen under veckan.
      section("BOT-26-0002", stats({})),
      // Två tillfällen, inget registrerat.
      section("BOT-26-0003", stats({ planned: 2, unregistered: 2 }), {
        rows: [{ id: "a-6", startsAt: "2027-01-18T13:00", kind: "möte", status: null, reason: "" }, { id: "a-7", startsAt: "2027-01-20T13:00", kind: "möte", status: null, reason: "" }],
      }),
      // Uppehåll.
      section("BOT-26-0004", stats({}), { paused: true }),
    ],
  };

  it("per deltagare bara ärendet och närvarograden – inga tillfällen, tider, orsaker, sena ankomster, antal, åtgärder, risk eller uppehåll", () => {
    const c = customerWeeklyModel(model);
    expect(c).toEqual({
      kind: "weekly_attendance", week: "2027-W03", recipientUserId: "k-maria", now: NOW,
      sections: [
        { caseId: "case-BOT-26-0001", caseNumber: "BOT-26-0001", rate: 0.6 }, { caseId: "case-BOT-26-0002", caseNumber: "BOT-26-0002", rate: null },
        { caseId: "case-BOT-26-0003", caseNumber: "BOT-26-0003", rate: null }, { caseId: "case-BOT-26-0004", caseNumber: "BOT-26-0004", rate: null },
      ],
    });
    expect(canonicalJson(c)).not.toMatch(/rows|stats|startsAt|a-\d|reason|Sjukdom|planned|present|late|absent|unregistered|actions|Samtal|risk|Bevakas|paused|yrkesmoment|möte/);
  });

  it("utan registrerade tillfällen under veckan är närvarograden null – dokumentet visar –, aldrig 0 %", () => {
    expect(customerWeeklyModel(model).sections.map((s) => pct(s.rate, 0))).toEqual(["60 %", "–", "–", "–"]);
  });

  it("modellen ändras inte, och fält som en äldre ögonblicksbild kan ha följer inte med", () => {
    const before = J(model);
    const legacy = { ...model, note: "Uteblev", sections: model.sections.map((s) => ({ ...s, comment: "Sjukdom" })) } as WeeklyModel;
    expect(customerWeeklyModel(legacy)).toEqual(customerWeeklyModel(model));
    expect(J(model)).toEqual(before);
  });

  it("testdatats veckorapporter: samma deltagare i samma ordning, och närvarograden är exakt Miljonbemannings", () => {
    const weekly = db.reports.filter((r) => r.kind === "weekly_attendance");
    expect(weekly.length).toBeGreaterThan(50);
    let none = 0;
    for (const r of weekly) {
      const m = reportModel(db, r, env) as WeeklyModel;
      const c = customerWeeklyModel(m);
      expect([r.id, c.sections]).toEqual([r.id, m.sections.map((s) => ({ caseId: s.caseId, caseNumber: s.caseNumber, rate: s.stats.rate }))]);
      for (const s of m.sections.filter((x) => x.stats.planned - x.stats.unregistered === 0)) {
        expect([r.id, s.caseNumber, c.sections.find((x) => x.caseId === s.caseId)!.rate]).toEqual([r.id, s.caseNumber, null]);
        none++;
      }
    }
    expect(none, "testdatat har deltagare utan registrerade tillfällen under veckan").toBeGreaterThan(0);
  });
});

describe("lagrad AI-text i kommunens rapport: bara den lätta städningen – frysta och äldre levererade rapporter visas som de levererades (granskningen efter Karims beslut 2026-12-02, fynd 1, 6 och 7)", () => {
  const dec = rep("rep-16008");
  const maRow = db.monthly_assessments.find((m) => m.caseId === dec.caseId && m.month === dec.month)!;
  const [kAi, kOld, kCoach] = env.cfg.progression.areas;
  const RAW_AI = "Vid mötet den 24 november berättade deltagaren om en intervju. Deltagaren har uppdaterat sitt CV (9 nov).";
  const RAW_OLD = "Coachen noterade att deltagaren har sökt två jobb.";
  const COACH = "Coachen noterade att hen vill jobba i lager.";
  const RAW_SUMMARY = "Enligt anteckningen har deltagaren sökt tre jobb. Deltagaren kom i tid alla dagar.";
  /**
   * Bedömningen som den äldre koden kunde lämna den: AI:s ifyllda observation (märkt, med källor), ett utkast som coachen tog med Använd
   * (utan märkning och källor – exakt utkastets text), coachens egen text och sammanfattningen som är exakt det lagrade utkastet.
   */
  const raw: Db = {
    ...db,
    monthly_assessments: db.monthly_assessments.map((m) => (m.id !== maRow.id ? m : {
      ...m,
      areas: {
        ...m.areas,
        [kAi]: { ...m.areas[kAi], observation: RAW_AI, observationSources: ["Mötesrapport 24 nov"], aiObservationDraft: { text: RAW_AI, sources: ["Mötesrapport 24 nov"], noEvidence: false } },
        [kOld]: { ...m.areas[kOld], observation: RAW_OLD, observationSources: null, aiObservationDraft: { text: RAW_OLD, sources: ["Anteckning 9 nov"], noEvidence: false } },
        [kCoach]: { ...m.areas[kCoach], observation: COACH, observationSources: null, aiObservationDraft: null },
      },
      summary: RAW_SUMMARY, aiSummaryDraft: RAW_SUMMARY, prefill: { ...m.prefill, areas: { [kAi]: { observation: "ai" } } },
    })),
  };
  const obs = (m: MonthlyModel, k: string) => m.progression!.rows.find((r) => r.key === k)!.observation;

  it("en rapport som byggs nu (utkast och frysningen vid leveransen): bara parenteser och \"enligt <källa>\" bort – ingen mening skrivs om eller försvinner", () => {
    expect(maRow.status).toBe("approved");
    const draft: Report = { ...dec, status: "draft", deliveredAt: null, snapshot: null };
    for (const m of [reportModel(raw, draft, env), frozenModel(raw, dec, env, { atDelivery: true })] as MonthlyModel[]) {
      expect(obs(m, kAi)).toBe("Vid mötet den 24 november berättade deltagaren om en intervju. Deltagaren har uppdaterat sitt CV.");
      expect(obs(m, kOld)).toBe(RAW_OLD);
      expect(obs(m, kCoach)).toBe(COACH);
      expect(m.assessment?.summary).toBe("Deltagaren har sökt tre jobb. Deltagaren kom i tid alla dagar.");
      expect(canonicalJson(m)).not.toMatch(/\(9 nov\)|Enligt anteckningen/);
    }
    // Raden i databasen rörs inte (en godkänd bedömning ändras aldrig).
    expect(raw.monthly_assessments.find((m) => m.id === maRow.id)?.areas[kAi].observation).toBe(RAW_AI);
  });

  it("en levererad rapport utan ögonblicksbild (levererad före städningen) byggs exakt som den levererades och fryses så när den öppnas", () => {
    expect(dec.snapshot ?? null).toBeNull();
    for (const m of [reportModel(raw, dec, env), frozenModel(raw, dec, env)] as MonthlyModel[]) {
      expect(obs(m, kAi)).toBe(RAW_AI);
      expect(obs(m, kOld)).toBe(RAW_OLD);
      expect(m.assessment?.summary).toBe(RAW_SUMMARY);
    }
    expect(J(reportModel(raw, dec, env))).toEqual(J(frozenModel(raw, dec, env)));
  });

  it("en rapport som frystes städad vid leveransen ser inte ändrad ut mot samma underlag (driftedSinceDelivery med samma lätta städning)", () => {
    const atDelivery = J(frozenModel(raw, dec, env, { atDelivery: true }) as MonthlyModel);
    expect(obs(atDelivery, kAi)).not.toMatch(/\(9 nov\)/);
    const snap: Report = { ...dec, snapshot: { reportId: dec.id, takenAt: dec.deliveredAt!, deliveredAt: dec.deliveredAt, model: atDelivery } };
    expect(driftedSinceDelivery(raw, snap, env)).toBe(false);
    const edited: Db = { ...raw, monthly_assessments: raw.monthly_assessments.map((m) => (m.id !== maRow.id ? m : { ...m, areas: { ...m.areas, [kCoach]: { ...m.areas[kCoach], observation: "Ny text." } } })) };
    expect(driftedSinceDelivery(edited, snap, env)).toBe(true);
  });

  it("granskningens prov på rep-16008: en godkänd nivå 2 från Godta med AI:s text når kommunen som den godkändes – aldrig \"Ingen förändring noterad\"", () => {
    const TEXT = "Det framgår av mötesrapporten att deltagaren har ringt tre arbetsgivare och fått en intervju.";
    const ev = { quote: "Har ringt tre arbetsgivare och fått en intervju.", source: "Mötesrapport 24 nov", date: "2026-11-24" };
    const probe: Db = {
      ...db,
      monthly_assessments: db.monthly_assessments.map((m) => (m.id !== maRow.id ? m : {
        ...m,
        areas: { ...m.areas, [kAi]: { ...m.areas[kAi], level: 2, levelSource: "ai", observation: TEXT, observationSources: null, aiObservationDraft: { text: TEXT, sources: ["Mötesrapport 24 nov"], noEvidence: false }, aiLevelSuggestion: 2, aiLevelEvidence: ev } },
      })),
    };
    const draft: Report = { ...dec, status: "draft", deliveredAt: null, snapshot: null };
    for (const m of [reportModel(probe, draft, env), frozenModel(probe, dec, env, { atDelivery: true }), reportModel(probe, dec, env)] as MonthlyModel[]) {
      for (const view of [m, customerMonthlyModel(m)]) {
        const row = view.progression!.rows.find((r) => r.key === kAi)!;
        expect(row).toMatchObject({ level: "2 – tydlig", observation: TEXT });
      }
    }
  });

  it("en rapport som frystes med hänvisningarna (före städningen) visas exakt som den levererades och ser inte ändrad ut", () => {
    const fresh = J(frozenModel(raw, dec, env) as MonthlyModel);
    const old: MonthlyModel = {
      ...fresh,
      progression: { ...fresh.progression!, rows: fresh.progression!.rows.map((r) => (r.key === kAi ? { ...r, observation: RAW_AI } : r.key === kOld ? { ...r, observation: RAW_OLD } : r)) },
      assessment: { ...fresh.assessment!, summary: RAW_SUMMARY },
    };
    const snap: Report = { ...dec, snapshot: { reportId: dec.id, takenAt: "2027-01-05T10:00", deliveredAt: dec.deliveredAt, model: old } };
    expect(J(reportModel(raw, snap, env))).toEqual(old);
    expect(driftedSinceDelivery(raw, snap, env)).toBe(false);
    // En verklig ändring (coachens text) syns fortfarande.
    const edited: Db = { ...raw, monthly_assessments: raw.monthly_assessments.map((m) => (m.id !== maRow.id ? m : { ...m, areas: { ...m.areas, [kCoach]: { ...m.areas[kCoach], observation: "Ny text." } } })) };
    expect(driftedSinceDelivery(edited, snap, env)).toBe(true);
  });
});
