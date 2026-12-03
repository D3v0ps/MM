// Månadsbedömningen godkänns automatiskt den 3:e arbetsdagen (Karims beslut 2026-12-03) mot testdatat i minnet (MemoryRuntime, samma
// hanterare och jobbsteg som appen):
//   * inte före dagen, från kl. 00.00 dagen; helgdagar (också tabellen holidays) flyttar dagen; bara månaden att bedöma nu; golvet
//   * exakt följderna av coachens godkännande: status, decided_by "system", decided_at, versionen + 1, rapporten granskad, inget levereras
//   * varje orsak att inte godkänna (samlad status, område utan observation, AI-text utan samtycke, källhänvisning, "kontrollera",
//     personnummer, känsliga ord) – uppgiften till huvudcoachen (annars intagsansvarige), revisionsloggen bara med id:n och koder
//   * coachens godkända rader rörs aldrig; en samtidig sparning av coachen vinner; idempotent; ett pågående AI-utkast väntar
//   * bara en bedömning som stått oförändrad en timme (granskningen 2026-12-03): den första körningen som ser en version klara
//     kontrollen skriver bara upp den (assessment.auto_approve_seen), en senare godkänner – en halvskriven text som coachen
//     autosparat när en stoppad bedömning rättas godkänns aldrig av nästa körning
//   * kommunen ser aldrig att bedömningen godkändes automatiskt
import { beforeEach, describe, expect, it } from "vitest";
import type { CommandDef, ParamsOf, QueryDef, ResultOf } from "@/api/contract";
import { SYSTEM_ACTOR, type Actor, type Role } from "@/api/roles";
import type { Ctx } from "@/api/server";
import { AUTO_APPROVE_SEEN_ACTION, AUTO_APPROVE_STABLE_MINUTES, AUTO_APPROVER, autoApproveDay, heldTaskId, HOLD_REASON_TEXT, isAutoApproved } from "@/core/auto-approve";
import { BOTKYRKA_CONFIG } from "@/core/config";
import { autoArea } from "@/core/monthly-prefill";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import type { AppRepo, AreaAssessment, TableName, Tables } from "@/data/schema";
import { createSeed, DEMO_START } from "@/data/seed";
import { AUTO_APPROVED_SEED } from "@/data/seed/decisions-2026-12-03-godkannande";
import { personName } from "@/core/labels";
import { ApiError } from "@/api/server";
import { addMinutes } from "@/core/time";
import { caseMonthBasis, caseTimeline } from "@/features/arenden/api";
import { kommunCase, kommunCaseList, kommunReports, kommunStart } from "@/features/kommun/api";
import { reportApprove, reportDeliver, reportDocument } from "@/features/rapporter/api";
import { caseNoteRemove, caseNoteSave } from "@/features/arenden/api";
import { assessmentPage, assessmentSave, minVecka } from "./api";
import { closeHeldTask, ensureAutoApprovals, HELD_TASK_KIND, IN_FLIGHT_HOURS } from "./auto-approve";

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
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = <D extends CommandDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor) => rt.run("command", def.key, input, actor) as Promise<ResultOf<D>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const q = <D extends QueryDef<any, any>>(def: D, input: ParamsOf<D>, actor: Actor) => rt.run("query", def.key, input, actor) as Promise<ResultOf<D>>;
const rows = <N extends TableName>(name: N): Tables[N][] => rt.store.rows(name);
const amira = () => as("u-amira", "coach");
const maria = () => as("k-maria", "kommun_handlaggare");
const NADIA = "case-260143"; // huvudcoach Amira, januari är ett utkast, rapporten rep-16011 ett utkast
const NADIA_JAN = "rep-16011";
const JAN = "2027-01";
const DAY3 = "2027-02-03"; // februari 2027: måndag 1, tisdag 2, onsdag 3
const maOf = (caseId: string, month = JAN) => rows("monthly_assessments").find((m) => m.caseId === caseId && m.month === month)!;
const planOf = (caseId: string, month = JAN) => rows("monthly_plans").find((p) => p.caseId === caseId && p.month === month);
const sys = (): Ctx => rt.ctxFor(SYSTEM_ACTOR);
const log = (action: string) => rows("audit_log").filter((l) => l.action === action);
const taskOf = (assessmentId: string) => rows("tasks").find((t) => t.id === heldTaskId(assessmentId));
const at = (t: string) => rt.clock.set(t);
const job = (ctx: Ctx = sys(), floor: string | null = null) => ensureAutoApprovals(ctx, { floor });
/** En timme efter t – då har en bedömning som en körning såg vid t stått oförändrad länge nog. */
const later = (t: string) => addMinutes(t, AUTO_APPROVE_STABLE_MINUTES);
/** Två körningar: den första (vid t) ser bedömningen klara kontrollen, den andra (en timme senare) godkänner. Den andras resultat. */
const jobTwice = async (t = `${DAY3}T00:05`, ctx: () => Ctx = sys) => {
  at(t);
  await job(ctx());
  at(later(t));
  return job(ctx());
};
const AREAS = BOTKYRKA_CONFIG.progression.areas;

/** Nadias januari som klarar kontrollen: samlad status, inga texter som stoppas, områdena automatiska. */
const clean = (caseId = NADIA, patch: Partial<Tables["monthly_assessments"]> = {}) => {
  const ma = maOf(caseId);
  const areas = Object.fromEntries(AREAS.map((k) => [k, { ...autoArea(), nextStep: "Fortsätta med yrkesmomenten." }]));
  rt.store.updateRow("monthly_assessments", ma.id, { status: "draft", decidedBy: null, decidedAt: null, areas, overallStatus: "green", summary: "Deltagaren har följt planen under månaden och deltagit i yrkesmomenten.", prefill: {}, ...patch });
  const plan = planOf(caseId);
  if (plan) rt.store.updateRow("monthly_plans", plan.id, { goal1: "Skicka tre ansökningar.", goal2: "Öva inför intervju.", plannedActivities: "Yrkesmoment två dagar i veckan och en coachträff." });
  // En kopia: maOf ger raden i minnet, som jobbet ändrar på plats.
  return structuredClone(maOf(caseId));
};
const withArea = (caseId: string, key: string, a: Partial<AreaAssessment>) => {
  const ma = maOf(caseId);
  rt.store.updateRow("monthly_assessments", ma.id, { areas: { ...ma.areas, [key]: { ...ma.areas[key], ...a } } });
};

describe("dagen (Karims beslut 2026-12-03: \"3:e arbetsdagen\")", () => {
  it("den 3:e arbetsdagen i månaden efter – helgdagarna räknas bort, och tabellens rader kan bara flytta dagen senare", () => {
    expect(autoApproveDay("2027-01", 3)).toBe("2027-02-03");
    // Januari 2027: nyårsdagen (fredag 1) och trettondedag jul (onsdag 6) – måndag 4, tisdag 5, torsdag 7.
    expect(autoApproveDay("2026-12", 3)).toBe("2027-01-07");
    // November 2026 -> december: tisdag 1, onsdag 2, torsdag 3 (dagen för driftsättningen).
    expect(autoApproveDay("2026-11", 3)).toBe("2026-12-03");
    // Påsken 2026: långfredagen 3 april, annandag påsk 6 april – april: onsdag 1, torsdag 2, tisdag 7.
    expect(autoApproveDay("2026-03", 3)).toBe("2026-04-07");
    expect(autoApproveDay("2027-01", 3, new Set(["2027-02-02"]))).toBe("2027-02-04");
    // En rad som saknas i tabellen gör inte dagen tidigare: de uträknade helgdagarna gäller ändå.
    expect(autoApproveDay("2026-12", 3, new Set())).toBe("2027-01-07");
  });
});

describe("jobbsteget", () => {
  it("inte före dagen: kl. 23.59 dagen före godkänns ingenting och ingen uppgift skapas", async () => {
    const before = clean();
    at("2027-02-02T23:59");
    const r = await job();
    expect(r).toMatchObject({ month: JAN, approved: [], held: [] });
    expect(maOf(NADIA)).toEqual(before);
    expect(rows("tasks").filter((t) => t.kind === HELD_TASK_KIND)).toEqual([]);
    // Bara testdatats rad (decembers automatiska godkännande för BOT-26-0145).
    expect(log("assessment.auto_approved").map((l) => l.details.caseId)).toEqual([AUTO_APPROVED_SEED.caseId]);
  });

  it("dagen kl. 00.00: exakt coachens godkännande – status, decided_by system, tiden, versionen + 1, rapporten granskad, inget levereras; loggat med id:n", async () => {
    const before = clean();
    const planBefore = structuredClone(planOf(NADIA)!);
    expect(planBefore.status).toBe("draft");
    const outbound = rows("outbound_messages").length;
    at(`${DAY3}T00:00`);
    // Den första körningen godkänner inte: den skriver upp versionen som klarade kontrollen (bara id:n och versionen).
    const first = await job();
    expect(first.approved).toEqual([]);
    expect(first.pending).toContain(before.id);
    expect(first.recheckAt).toBe(`${DAY3}T01:00`);
    expect(maOf(NADIA)).toEqual(before);
    const seen = log(AUTO_APPROVE_SEEN_ACTION).filter((x) => x.entityId === before.id);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ actorId: AUTO_APPROVER, details: { caseId: NADIA, month: JAN, version: before.version, automatic: true } });
    // Inte förrän versionen stått orörd en timme – och ingen ny rad för samma version.
    at(`${DAY3}T00:59`);
    expect((await job()).approved).toEqual([]);
    expect(log(AUTO_APPROVE_SEEN_ACTION).filter((x) => x.entityId === before.id)).toHaveLength(1);
    at(`${DAY3}T01:00`);
    const r = await job();
    expect(r.approved).toContain(before.id);
    const ma = maOf(NADIA);
    expect(ma).toEqual({ ...before, status: "approved", decidedBy: AUTO_APPROVER, decidedAt: `${DAY3}T01:00`, version: before.version + 1 });
    expect(isAutoApproved(ma)).toBe(true);
    // Samlad status, områdena, texterna och planen är som förut – regeln sätter ingenting själv.
    expect(ma.overallStatus).toBe("green");
    const rep = rows("reports").find((x) => x.id === NADIA_JAN)!;
    expect(rep).toMatchObject({ status: "reviewed", deliveredAt: null });
    // Planen godkänns med bedömningen (som när coachen godkänner på sidan) – texten är densamma.
    expect(planOf(NADIA)).toEqual({ ...planBefore, status: "approved" });
    expect(rows("outbound_messages")).toHaveLength(outbound);
    const l = log("assessment.auto_approved").filter((x) => x.entityId === ma.id);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ actorId: AUTO_APPROVER, contractId: "c-bot", details: { caseId: NADIA, caseIds: [NADIA], month: JAN, version: ma.version, reportId: NADIA_JAN, planId: planBefore.id, workingDay: 3, automatic: true } });
    // Bara id:n, månaden och antal – aldrig text.
    for (const v of Object.values(l[0].details)) expect(typeof v === "string" ? v.length < 40 : true).toBe(true);
    expect(JSON.stringify(l[0].details)).not.toContain("Deltagaren");
  });

  it("en helgdag i tabellen holidays flyttar dagen: inte den dagen, utan nästa arbetsdag", async () => {
    clean();
    rt.store.insertRow("holidays", { date: "2027-02-03", name: "Extra ledig dag (påhittad)" } as Tables["holidays"]);
    at(`${DAY3}T12:00`);
    expect(await job()).toMatchObject({ approved: [], pending: [] });
    expect(maOf(NADIA).status).toBe("draft");
    expect((await jobTwice("2027-02-04T00:00")).approved).toContain(maOf(NADIA).id);
    expect(maOf(NADIA).status).toBe("approved");
  });

  it("bara månaden att bedöma nu: ett äldre utkast (december) rörs aldrig", async () => {
    clean();
    const dec = rows("monthly_assessments").find((m) => m.month === "2026-12" && m.status === "approved")!;
    rt.store.updateRow("monthly_assessments", dec.id, { status: "draft", decidedBy: null, decidedAt: null, overallStatus: "green" });
    const before = structuredClone(rt.store.getRow("monthly_assessments", dec.id));
    at(`${DAY3}T00:05`);
    await job();
    expect(rt.store.getRow("monthly_assessments", dec.id)).toEqual(before);
    expect(taskOf(dec.id)).toBeUndefined();
  });

  it("golvet (testmiljöns testdata): en dag som började senast vid golvet rörs inte", async () => {
    clean();
    at(`${DAY3}T00:05`);
    expect(await job(sys(), `${DAY3}T00:00`)).toMatchObject({ approved: [], pending: [] });
    expect(maOf(NADIA).status).toBe("draft");
    expect((await job(sys(), "2027-02-02T23:59")).pending).toContain(maOf(NADIA).id);
  });

  it("utan progression.autoApprove i avtalet är regeln avstängd", async () => {
    clean();
    const contract = rows("contracts").find((c) => c.id === "c-bot")!;
    const { autoApprove: _a, ...progression } = contract.config.progression as typeof BOTKYRKA_CONFIG.progression;
    void _a;
    rt.store.updateRow("contracts", contract.id, { config: { ...contract.config, progression } as typeof contract.config });
    at(`${DAY3}T00:05`);
    expect(await job()).toMatchObject({ approved: [], held: [] });
    expect(maOf(NADIA).status).toBe("draft");
  });

  it("idempotent: en körning till ändrar ingenting och loggar inget nytt – varken godkännanden eller uppgifter", async () => {
    clean();
    expect((await jobTwice()).approved).toContain(maOf(NADIA).id);
    const snapshot = { ma: structuredClone(rows("monthly_assessments")), tasks: structuredClone(rows("tasks")), log: rows("audit_log").length, reports: structuredClone(rows("reports")) };
    at(`${DAY3}T01:15`);
    const again = await job();
    expect(again.approved).toEqual([]);
    expect(rows("monthly_assessments")).toEqual(snapshot.ma);
    expect(rows("tasks")).toEqual(snapshot.tasks);
    expect(rows("reports")).toEqual(snapshot.reports);
    expect(rows("audit_log")).toHaveLength(snapshot.log);
  });

  it("coachens godkända bedömningar rörs aldrig", async () => {
    clean();
    expect(await run(assessmentSave, { caseId: NADIA, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(NADIA).version }, amira())).toMatchObject({ ok: true });
    const approved = structuredClone(rows("monthly_assessments").filter((m) => m.status === "approved"));
    at(`${DAY3}T00:05`);
    await job();
    for (const m of approved) expect(rt.store.getRow("monthly_assessments", m.id)).toEqual(m);
    expect(maOf(NADIA).decidedBy).toBe("u-amira");
  });

  it("en samtidig sparning av coachen vinner: versionen stämmer inte – inget skrivs, och en senare körning godkänner det coachen sparade", async () => {
    clean();
    at(`${DAY3}T00:05`);
    await job();
    at(`${DAY3}T01:05`);
    const base = sys();
    // Coachen sparar mellan jobbets läsning och skrivning.
    const racing: Ctx = {
      ...base,
      system: {
        table: ((name: TableName) => {
          const t = base.system.table(name);
          if (name !== "monthly_assessments") return t;
          return {
            ...t,
            list: async (...a: Parameters<typeof t.list>) => {
              const out = await t.list(...a);
              const ma = maOf(NADIA);
              if (ma.status === "draft") rt.store.updateRow("monthly_assessments", ma.id, { summary: "Coachens nya sammanfattning utan hänvisningar.", version: ma.version + 1 });
              return out;
            },
          };
        }) as AppRepo["table"],
      } as AppRepo,
    };
    const r = await job(racing);
    expect(r.conflicts).toBeGreaterThan(0);
    expect(r.approved).not.toContain(maOf(NADIA).id);
    expect(maOf(NADIA)).toMatchObject({ status: "draft", summary: "Coachens nya sammanfattning utan hänvisningar." });
    expect(log("assessment.auto_approved").filter((x) => x.entityId === maOf(NADIA).id)).toEqual([]);
    expect(rows("reports").find((x) => x.id === NADIA_JAN)?.status).toBe("draft");
    // Coachens version är ny: nästa körning skriver upp den, och en timme senare godkänns den.
    at(`${DAY3}T01:15`);
    expect((await job()).pending).toContain(maOf(NADIA).id);
    at(`${DAY3}T02:15`);
    expect((await job()).approved).toContain(maOf(NADIA).id);
    expect(maOf(NADIA)).toMatchObject({ status: "approved", summary: "Coachens nya sammanfattning utan hänvisningar." });
  });

  it("ett AI-utkast som pågår: vänta till nästa körning – inget godkänns, ingen uppgift", async () => {
    clean();
    const run0 = rows("ai_runs")[0];
    rt.store.insertRow("ai_runs", { ...structuredClone(run0), id: "ai-pagar-test", caseId: NADIA, kind: "monthly_draft", inputRef: JAN, status: "running", output: null, createdAt: `${DAY3}T00:01` });
    at(`${DAY3}T00:05`);
    const r = await job();
    expect(r.waiting).toBeGreaterThan(0);
    expect(maOf(NADIA).status).toBe("draft");
    expect(taskOf(maOf(NADIA).id)).toBeUndefined();
  });
});

describe("körs av minnesläget och prototypen", () => {
  it("när dagen byts till den 3:e arbetsdagen kör körningen steget själv – och igen när en timme har gått, utan att jobbsteget anropas", async () => {
    clean();
    at("2027-02-02T16:00");
    await q(minVecka, {}, amira());
    expect(maOf(NADIA).status).toBe("draft");
    at(`${DAY3}T07:30`);
    await q(minVecka, {}, amira());
    expect(maOf(NADIA).status).toBe("draft");
    expect(log(AUTO_APPROVE_SEEN_ACTION).filter((x) => x.entityId === maOf(NADIA).id)).toHaveLength(1);
    at(`${DAY3}T08:00`);
    await q(minVecka, {}, amira());
    expect(maOf(NADIA).status).toBe("draft");
    at(`${DAY3}T08:30`);
    await q(minVecka, {}, amira());
    expect(maOf(NADIA)).toMatchObject({ status: "approved", decidedBy: AUTO_APPROVER, decidedAt: `${DAY3}T08:30` });
    expect(rows("reports").find((x) => x.id === NADIA_JAN)?.status).toBe("reviewed");
  });
});

describe("robusthet", () => {
  it("en AI-körning som fastnat (pågående längre än gränsen) väntas inte in – bedömningen godkänns", async () => {
    clean();
    const run0 = rows("ai_runs")[0];
    rt.store.insertRow("ai_runs", { ...structuredClone(run0), id: "ai-fast-test", caseId: NADIA, kind: "monthly_draft", inputRef: JAN, status: "running", output: null, createdAt: addMinutes(`${DAY3}T09:00`, -(IN_FLIGHT_HOURS * 60 + 1)) });
    const r = await jobTwice(`${DAY3}T09:00`);
    expect(r.waiting).toBe(0);
    expect(r.approved).toContain(maOf(NADIA).id);
  });

  it("planen: en godkänd plan rörs inte, ingen plan skapas, och en plan som blev kvar som utkast efter ett avbrott godkänns nästa körning", async () => {
    // Ett avbrott efter godkännandet: bedömningen är godkänd automatiskt men planen står kvar som utkast.
    clean();
    const id = maOf(NADIA).id;
    rt.store.updateRow("monthly_assessments", id, { status: "approved", decidedBy: AUTO_APPROVER, decidedAt: `${DAY3}T01:00` });
    at(`${DAY3}T01:10`);
    await job();
    expect(planOf(NADIA)?.status).toBe("approved");
  });

  it("planen: en plan som redan är godkänd rörs inte, och utan plan skapas ingen", async () => {
    // En godkänd plan (t.ex. från coachens sparning) står kvar exakt som den är.
    clean();
    const plan = planOf(NADIA)!;
    rt.store.updateRow("monthly_plans", plan.id, { status: "approved" });
    const approvedPlan = structuredClone(planOf(NADIA)!);
    expect((await jobTwice()).approved).toContain(maOf(NADIA).id);
    expect(planOf(NADIA)).toEqual(approvedPlan);
    expect(log("assessment.auto_approved").find((x) => x.entityId === maOf(NADIA).id)?.details.planId).toBeNull();
  });

  it("planen: utan plan för månaden godkänns bedömningen och ingen plan skapas", async () => {
    clean();
    rt.store.removeRow("monthly_plans", planOf(NADIA)!.id);
    expect((await jobTwice()).approved).toContain(maOf(NADIA).id);
    expect(planOf(NADIA)).toBeUndefined();
  });

  it("en rättelse efter leveransen (Rätta) går aldrig till granskad – varken vid godkännandet eller när jobbet gör klart", async () => {
    clean();
    const rep = rows("reports").find((x) => x.id === NADIA_JAN)!;
    // Den första versionen är levererad och en rättelse är ett utkast.
    rt.store.updateRow("reports", rep.id, { status: "delivered", deliveredAt: "2027-02-02T10:00" });
    rt.store.insertRow("reports", { ...structuredClone(rep), id: "rep-ratta-test", status: "draft", deliveredAt: null, version: (rep.version ?? 1) + 1 });
    const r = await jobTwice();
    expect(r.approved).toContain(maOf(NADIA).id);
    expect(rows("reports").find((x) => x.id === "rep-ratta-test")?.status).toBe("draft");
    at(`${DAY3}T01:15`);
    await job();
    expect(rows("reports").find((x) => x.id === "rep-ratta-test")?.status).toBe("draft");
    expect(log("assessment.auto_approved").find((x) => x.entityId === maOf(NADIA).id)?.details.reportId).toBeNull();
  });

  it("revisionsloggen skrivs också när rapporten inte går att ändra – och nästa körning gör klart rapporten utan en ny loggrad", async () => {
    clean();
    at(`${DAY3}T00:05`);
    await job();
    at(`${DAY3}T01:05`);
    const base = sys();
    let fail = true;
    const broken: Ctx = {
      ...base,
      system: {
        table: ((name: TableName) => {
          const t = base.system.table(name);
          if (name !== "reports") return t;
          return new Proxy(t, {
            get: (target, prop) => {
              if (prop === "updateIf" && fail) {
                return async (id: string, ...rest: unknown[]) => {
                  if (id === NADIA_JAN) throw new Error("rapporten gick inte att skriva (test)");
                  return (target.updateIf as (...x: unknown[]) => unknown)(id, ...rest);
                };
              }
              const v = (target as unknown as Record<PropertyKey, unknown>)[prop];
              return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(target) : v;
            },
          });
        }) as AppRepo["table"],
      } as AppRepo,
    };
    await expect(job(broken)).rejects.toThrow(/rapporten gick inte att skriva/);
    const id = maOf(NADIA).id;
    expect(maOf(NADIA)).toMatchObject({ status: "approved", decidedBy: AUTO_APPROVER });
    expect(log("assessment.auto_approved").filter((x) => x.entityId === id)).toHaveLength(1);
    expect(rows("reports").find((x) => x.id === NADIA_JAN)?.status).toBe("draft");
    fail = false;
    at(`${DAY3}T01:15`);
    await job();
    expect(rows("reports").find((x) => x.id === NADIA_JAN)?.status).toBe("reviewed");
    expect(log("assessment.auto_approved").filter((x) => x.entityId === id)).toHaveLength(1);
  });

  it("samma följder som coachens godkännande: ett orört AI-ifyllt utkast ur testdatat godkänns lika av regeln och av coachen", async () => {
    // Ett utkast i testdatat som klarar kontrollen som det står (AI-ifyllt, märkt, inget ändrat). Coachen godkänner i en egen körning
    // dagen före (annars hinner regeln före).
    at("2027-02-02T12:00");
    const viaJob = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(`${DAY3}T00:05`) });
    await ensureAutoApprovals(viaJob.ctxFor(SYSTEM_ACTOR), { floor: null });
    viaJob.clock.set(later(`${DAY3}T00:05`));
    const r = await ensureAutoApprovals(viaJob.ctxFor(SYSTEM_ACTOR), { floor: null });
    const id = r.approved.find((x) => {
      const m = viaJob.store.getRow("monthly_assessments", x);
      return !!m && Object.keys(m.prefill.areas ?? {}).length > 0;
    }) ?? r.approved[0];
    expect(id).toBeTruthy();
    const auto = viaJob.store.getRow("monthly_assessments", id)!;
    const c = rows("cases").find((k) => k.id === auto.caseId)!;
    const lead = listPersonas(rt.raw()).find((p) => p.actor.userId === c.leadCoachId && p.actor.role === "coach")!.actor;
    const before = maOf(c.id);
    // Som sidan: planen skickas med status "approved" när coachen godkänner (manadsbedomning.tsx).
    const p0 = planOf(c.id)!;
    expect(p0.status).toBe("draft");
    const plan = { goal1: p0.goal1, goal2: p0.goal2, plannedActivities: p0.plannedActivities, status: "approved" as const };
    expect(await run(assessmentSave, { caseId: c.id, month: JAN, approve: true, reviewed: true, plan, expectedVersion: before.version }, lead)).toMatchObject({ ok: true });
    const byCoach = maOf(c.id);
    const strip = (m: typeof auto) => ({ ...m, decidedBy: null, decidedAt: null });
    expect(strip(auto)).toEqual(strip(byCoach));
    const repOf = (x: typeof rt) => x.store.rows("reports").filter((y) => y.kind === "monthly" && y.caseId === c.id && y.month === JAN).map((y) => y.status);
    expect(repOf(viaJob)).toEqual(repOf(rt));
    // Planen: godkänd i båda, med samma text.
    const planIn = (x: typeof rt) => x.store.rows("monthly_plans").filter((y) => y.caseId === c.id && y.month === JAN);
    expect(planIn(viaJob)).toEqual(planIn(rt));
    expect(planIn(viaJob).map((y) => y.status)).toEqual(["approved"]);
  });
});

describe("kommunen – handläggaren och Kommunens enhetschef", () => {
  const sanna = () => as("k-sanna", "kommun_enhetschef");
  it("får aldrig kortets månadsunderlag eller tidslinje (där Godkänd automatiskt står)", async () => {
    for (const who of [maria(), sanna()]) {
      for (const p of [
        q(caseMonthBasis, { caseId: AUTO_APPROVED_SEED.caseId, manad: AUTO_APPROVED_SEED.month }, who),
        q(caseTimeline, { caseId: AUTO_APPROVED_SEED.caseId }, who),
        q(assessmentPage, { caseId: AUTO_APPROVED_SEED.caseId, month: AUTO_APPROVED_SEED.month }, who),
      ]) {
        await expect(p).rejects.toBeInstanceOf(ApiError);
      }
    }
  });

  it("portalen och den levererade rapporten för den automatiskt godkända bedömningen säger ingenting om hur den godkändes", async () => {
    const rep = rows("reports").find((r) => r.kind === "monthly" && r.caseId === AUTO_APPROVED_SEED.caseId && r.month === AUTO_APPROVED_SEED.month)!;
    expect(rep.deliveredAt).toBeTruthy();
    const c = rows("cases").find((k) => k.id === AUTO_APPROVED_SEED.caseId)!;
    const referrer = listPersonas(rt.raw()).find((p) => p.actor.userId === c.referrerId)?.actor;
    for (const who of [sanna(), ...(referrer ? [referrer] : [])]) {
      const texts = [
        await q(kommunStart, {}, who), await q(kommunCaseList, {}, who), await q(kommunReports, {}, who), await q(kommunCase, { caseId: c.id }, who),
        await q(reportDocument, { reportId: rep.id }, who),
      ].map((x) => JSON.stringify(x));
      for (const t of texts) expect(t).not.toMatch(/automatisk|Automatisk|"system"|Systemet/);
      const d = await q(reportDocument, { reportId: rep.id }, who);
      if (!d.ok) throw new Error(`Rapporten visas inte: ${d.reason}`);
      expect(JSON.stringify(d)).toContain(personName(rows("profiles"), c.leadCoachId));
    }
  });
});

describe("orsakerna att inte godkänna automatiskt – en uppgift till huvudcoachen", () => {
  const reasonCases: [string, () => void, string][] = [
    ["samlad status saknas", () => clean(NADIA, { overallStatus: null }), "overall_status"],
    ["ett område på nivå 2 utan observation", () => { clean(); withArea(NADIA, AREAS[0], { level: 2, levelSource: "coach" }); }, "incomplete"],
    ["AI-text står kvar utan samtycke (återställningen väntar)", () => {
      clean(NADIA, { prefill: { areas: { [AREAS[0]]: { observation: "ai" } } } });
      withArea(NADIA, AREAS[0], { observation: "Har skickat två ansökningar under månaden." });
      rt.store.updateRow("cases", NADIA, { aiConsentStatus: "revoked" });
    }, "ai_without_consent"],
    ["en observation hänvisar till underlaget", () => { clean(); withArea(NADIA, AREAS[1], { observation: "Enligt anteckningen har deltagaren skrivit ett nytt CV." }); }, "source_refs"],
    ["AI-text märkt kontrollera står kvar", () => {
      clean();
      const text = "Har skrivit ett nytt CV och skickat två ansökningar.";
      withArea(NADIA, AREAS[1], { observation: text, aiObservationDraft: { text, sources: ["Anteckning 9 jan"], needsReview: true } });
    }, "needs_review"],
    ["ett personnummer i planen", () => { clean(); rt.store.updateRow("monthly_plans", planOf(NADIA)!.id, { goal1: "Ring 19850101-1234 om praktiken." }); }, "pnr"],
    ["ett känsligt ord i sammanfattningen", () => clean(NADIA, { summary: "Har problem med hälsan och väntar på svar från läkaren." }), "sensitive"],
    ["belastningsregistret i nästa steg", () => { clean(); withArea(NADIA, AREAS[2], { nextStep: "Begära utdrag ur belastningsregistret." }); }, "sensitive"],
  ];
  for (const [label, setup, code] of reasonCases) {
    it(`${label}: inte godkänd, uppgiften till Amira med orsaken i klarspråk, loggat med koden (${code})`, async () => {
      setup();
      const before = structuredClone(maOf(NADIA));
      at(`${DAY3}T00:05`);
      const r = await job();
      const ma = maOf(NADIA);
      expect(ma).toEqual(before);
      expect(r.held.find((h) => h.id === ma.id)?.reasons).toContain(code);
      const t = taskOf(ma.id)!;
      expect(t).toMatchObject({ kind: HELD_TASK_KIND, toRole: "coach", toId: "u-amira", fromId: AUTO_APPROVER, status: "open", caseIds: [NADIA], month: JAN });
      expect(t.text).toContain("Månadsbedömningen för januari 2027 väntar på dig.");
      expect(t.text).toContain(HOLD_REASON_TEXT[code as keyof typeof HOLD_REASON_TEXT]);
      // Aldrig personuppgifter eller ordet som kontrollen hittade.
      expect(t.text).not.toMatch(/19850101|1234|hälsan|läkaren|belastningsregistret|anteckningen|Nadia/);
      const l = log("assessment.auto_approve_held").filter((x) => x.entityId === ma.id);
      expect(l).toHaveLength(1);
      expect(l[0].details).toMatchObject({ caseId: NADIA, month: JAN, taskId: t.id });
      expect(l[0].details.reasons).toContain(code);
      expect(JSON.stringify(l[0].details)).not.toMatch(/19850101|hälsan|läkaren|belastnings|anteckningen/);
      // Rapporten är kvar som utkast.
      expect(rows("reports").find((x) => x.id === NADIA_JAN)?.status).toBe("draft");
    });
  }

  it("granskningen 2026-12-03: ett datum som är en antecknings dag stoppar – jobbet prövar med månadens underlag", async () => {
    clean(NADIA, { summary: "Deltagaren har uppdaterat sitt CV – 12 jan." });
    // Ingen källa den dagen: ingen hänvisning.
    at(`${DAY3}T00:05`);
    expect((await job()).pending).toContain(maOf(NADIA).id);
    // En anteckning från 12 januari (Amira): datumet är nu en källas dag – stoppad.
    at(`${DAY3}T00:30`);
    expect(await run(caseNoteSave, { caseId: NADIA, occurredOn: "2027-01-12", kind: "practical", audience: "full", body: "Har gått igenom CV:t tillsammans." }, amira())).toMatchObject({ ok: true });
    at(`${DAY3}T01:05`);
    const r = await job();
    expect(r.approved).not.toContain(maOf(NADIA).id);
    expect(r.held.find((h) => h.id === maOf(NADIA).id)?.reasons).toEqual(["source_refs"]);
  });

  it("granskningen 2026-12-03: en AI-nivå vars anteckning ändras eller tas bort efter utkastet godkänns inte – evidence, uppgift till Amira", async () => {
    const quote = "Har ringt tre arbetsgivare om praktik på egen hand.";
    expect(await run(caseNoteSave, { caseId: NADIA, occurredOn: "2027-01-20", kind: "practical", audience: "full", body: `Bra vecka. ${quote}` }, amira())).toMatchObject({ ok: true });
    const noteId = rows("case_notes").find((n) => n.caseId === NADIA && n.body.includes(quote))!.id;
    const area = AREAS[1];
    clean(NADIA, { prefill: { areas: { [area]: { observation: "ai", level: "ai" } } } });
    withArea(NADIA, area, { level: 3, levelSource: "ai", observation: "Har tagit egna kontakter med arbetsgivare.", aiLevelSuggestion: 3, aiLevelEvidence: { quote, source: "Anteckning 20 jan", date: "2027-01-20" } });
    // Citatet står i anteckningen: klarar kontrollen.
    at(`${DAY3}T00:05`);
    expect((await job()).pending).toContain(maOf(NADIA).id);
    // Amira rättar anteckningen: citatet finns inte längre – stoppad med evidence, nivån står kvar men godkänns inte.
    at(`${DAY3}T00:30`);
    expect(await run(caseNoteSave, { caseId: NADIA, noteId, occurredOn: "2027-01-20", kind: "practical", audience: "full", body: "Bra vecka. Har ringt två arbetsgivare." }, amira())).toMatchObject({ ok: true });
    at(`${DAY3}T01:05`);
    const r = await job();
    const id = maOf(NADIA).id;
    expect(r.approved).not.toContain(id);
    expect(r.held.find((h) => h.id === id)?.reasons).toEqual(["evidence"]);
    expect(maOf(NADIA)).toMatchObject({ status: "draft" });
    expect(taskOf(id)?.text).toContain(HOLD_REASON_TEXT.evidence);
    expect(taskOf(id)?.text).not.toContain("arbetsgivare om praktik");
    expect(JSON.stringify(log("assessment.auto_approve_held").filter((x) => x.entityId === id).map((x) => x.details))).not.toMatch(/arbetsgivare|Bra vecka/);
    // Borttagen anteckning: fortfarande stoppad.
    expect(await run(caseNoteRemove, { caseId: NADIA, noteId }, amira())).toMatchObject({ ok: true });
    at(`${DAY3}T01:15`);
    expect((await job()).held.find((h) => h.id === id)?.reasons).toEqual(["evidence"]);
  });

  it("ett AI-utkast som inte är ifyllt (bara förslaget i rutan) stoppar inget", async () => {
    clean();
    withArea(NADIA, AREAS[1], { aiObservationDraft: { text: "Enligt anteckningen har deltagaren skrivit ett CV.", sources: ["Anteckning 9 jan"], needsReview: true } });
    expect((await jobTwice()).approved).toContain(maOf(NADIA).id);
  });

  it("samma orsaker igen: ingen ny loggrad; nya orsaker: uppgiften får den nya texten och en ny loggrad; borta: godkänd och uppgiften klar", async () => {
    clean(NADIA, { overallStatus: null });
    at(`${DAY3}T00:05`);
    await job();
    const id = maOf(NADIA).id;
    at(`${DAY3}T00:15`);
    await job();
    expect(log("assessment.auto_approve_held").filter((x) => x.entityId === id)).toHaveLength(1);
    rt.store.updateRow("monthly_assessments", id, { summary: "Deltagaren väntar på besked från vårdcentralen." });
    at(`${DAY3}T00:25`);
    await job();
    expect(log("assessment.auto_approve_held").filter((x) => x.entityId === id)).toHaveLength(2);
    expect(taskOf(id)?.text).toContain(HOLD_REASON_TEXT.sensitive);
    rt.store.updateRow("monthly_assessments", id, { overallStatus: "yellow", summary: "Deltagaren har följt planen.", version: maOf(NADIA).version + 1 });
    expect((await jobTwice(`${DAY3}T00:35`)).approved).toContain(id);
    expect(taskOf(id)).toMatchObject({ status: "done", doneBy: AUTO_APPROVER, doneNote: "Godkänd automatiskt." });
  });

  it("granskningen 2026-12-03: en halvskriven text som coachens autosparning lämnat när orsaken försvann godkänns inte av nästa körning", async () => {
    // Stoppad för ett känsligt ord. Amira tar bort ordet – autosparningen sparar en halvskriven mening (en ny version).
    clean(NADIA, { summary: "Deltagaren väntar på svar från läkaren." });
    at(`${DAY3}T00:05`);
    await job();
    const id = maOf(NADIA).id;
    expect(taskOf(id)?.status).toBe("open");
    at(`${DAY3}T09:00`);
    expect(await run(assessmentSave, { caseId: NADIA, month: JAN, autosave: true, summary: "Deltagaren väntar på svar från", expectedVersion: maOf(NADIA).version }, amira())).toMatchObject({ ok: true });
    // Nästa körning: kontrollen släpper igenom texten, men den har inte stått orörd – inte godkänd, bara uppskriven.
    at(`${DAY3}T09:10`);
    const r1 = await job();
    expect(r1.approved).toEqual([]);
    expect(r1.pending).toContain(id);
    expect(maOf(NADIA)).toMatchObject({ status: "draft", summary: "Deltagaren väntar på svar från" });
    // Amira skriver vidare (en ny version): väntan börjar om.
    at(`${DAY3}T09:40`);
    expect(await run(assessmentSave, { caseId: NADIA, month: JAN, autosave: true, summary: "Deltagaren väntar på svar från arbetsgivaren om praktik.", expectedVersion: maOf(NADIA).version }, amira())).toMatchObject({ ok: true });
    for (const t of ["09:50", "10:10", "10:30"]) {
      at(`${DAY3}T${t}`);
      expect((await job()).approved).toEqual([]);
      expect(maOf(NADIA).status).toBe("draft");
    }
    // En timme efter körningen som först såg Amiras sista version: godkänd med hennes färdiga text, och uppgiften är klar.
    at(`${DAY3}T10:50`);
    expect((await job()).approved).toContain(id);
    expect(maOf(NADIA)).toMatchObject({ status: "approved", decidedBy: AUTO_APPROVER, summary: "Deltagaren väntar på svar från arbetsgivaren om praktik." });
    expect(taskOf(id)).toMatchObject({ status: "done", doneBy: AUTO_APPROVER });
    // Revisionsloggen: en rad per version som klarade kontrollen – id:n och versionen, aldrig texten.
    const seen = log(AUTO_APPROVE_SEEN_ACTION).filter((x) => x.entityId === id);
    expect(seen.map((x) => x.occurredAt)).toEqual([`${DAY3}T09:10`, `${DAY3}T09:50`]);
    for (const x of seen) expect(JSON.stringify(x.details)).not.toMatch(/Deltagaren|läkaren|arbetsgivaren/);
  });

  it("coachen godkänner själv som förut – uppgiften blir klar", async () => {
    clean(NADIA, { overallStatus: null });
    at(`${DAY3}T00:05`);
    await job();
    const id = maOf(NADIA).id;
    expect(taskOf(id)?.status).toBe("open");
    expect(await run(assessmentSave, { caseId: NADIA, month: JAN, overallStatus: "green", expectedVersion: maOf(NADIA).version }, amira())).toMatchObject({ ok: true });
    expect(await run(assessmentSave, { caseId: NADIA, month: JAN, approve: true, reviewed: true, expectedVersion: maOf(NADIA).version }, amira())).toMatchObject({ ok: true });
    expect(maOf(NADIA)).toMatchObject({ status: "approved", decidedBy: "u-amira" });
    expect(taskOf(id)).toMatchObject({ status: "done", doneBy: "u-amira", doneNote: "Godkänd av coachen." });
    // closeHeldTask är idempotent.
    expect(await closeHeldTask(sys(), id, "x")).toBe(false);
  });

  it("utan huvudcoach går uppgiften till avtalets intagsansvarige", async () => {
    clean(NADIA, { overallStatus: null });
    rt.store.updateRow("cases", NADIA, { leadCoachId: null });
    const intake = rows("contracts").find((c) => c.id === "c-bot")!.intakeCoachId;
    expect(intake).toBeTruthy();
    at(`${DAY3}T00:05`);
    await job();
    expect(taskOf(maOf(NADIA).id)).toMatchObject({ toRole: "coach", toId: intake });
  });

  it("utan huvudcoach och intagsansvarig går uppgiften till samordnarna – markerad klar öppnas den bara igen med nya orsaker", async () => {
    clean(NADIA, { overallStatus: null });
    rt.store.updateRow("cases", NADIA, { leadCoachId: null });
    rt.store.updateRow("contracts", "c-bot", { intakeCoachId: null });
    at(`${DAY3}T00:05`);
    await job();
    const id = maOf(NADIA).id;
    expect(taskOf(id)).toMatchObject({ toRole: "samordnare", toId: null, status: "open" });
    // Samordnaren markerar den klar i sin lista.
    rt.store.updateRow("tasks", heldTaskId(id), { status: "done", doneBy: "u-sara", doneAt: `${DAY3}T08:00` });
    at(`${DAY3}T08:15`);
    await job();
    expect(taskOf(id)?.status).toBe("done");
    expect(log("assessment.auto_approve_held").filter((x) => x.entityId === id)).toHaveLength(1);
    // Nya orsaker: öppen igen, med en ny loggrad.
    rt.store.updateRow("monthly_assessments", id, { summary: "Har en tid hos läkaren." });
    at(`${DAY3}T08:25`);
    await job();
    expect(taskOf(id)).toMatchObject({ status: "open", doneBy: null });
    expect(log("assessment.auto_approve_held").filter((x) => x.entityId === id)).toHaveLength(2);
  });

  it("Min vecka: huvudcoachen ser uppgiften med orsakerna – inte en annan coach", async () => {
    clean(NADIA, { overallStatus: null });
    at(`${DAY3}T00:05`);
    await job();
    const v = await q(minVecka, {}, amira());
    const h = v.held.find((x) => x.caseId === NADIA);
    expect(h).toMatchObject({ month: JAN, reasons: HOLD_REASON_TEXT.overall_status, caseNumber: "BOT-26-0143" });
    const other = listPersonas(rt.raw()).find((p) => p.actor.role === "coach" && p.actor.userId !== "u-amira")!.actor;
    expect((await q(minVecka, {}, other)).held.find((x) => x.caseId === NADIA)).toBeUndefined();
  });
});

describe("det som visas", () => {
  it("sidan Månadsbedömning: autoApproved bara för den automatiskt godkända (testdatats december för BOT-26-0145)", async () => {
    const auto = await q(assessmentPage, { caseId: AUTO_APPROVED_SEED.caseId, month: AUTO_APPROVED_SEED.month }, amira());
    if (auto.kind !== "ok") throw new Error("sidan visas inte");
    expect(auto.assessment).toMatchObject({ status: "approved", autoApproved: true, decidedAt: "2027-01-07T01:10" });
    const coach = await q(assessmentPage, { caseId: NADIA, month: "2026-12" }, amira());
    if (coach.kind !== "ok") throw new Error("sidan visas inte");
    expect(coach.assessment).toMatchObject({ status: "approved", autoApproved: false });
  });

  it("kommunen ser aldrig att bedömningen godkändes automatiskt: rapporten har huvudcoachen och inget om hur", async () => {
    clean();
    await jobTwice();
    expect(maOf(NADIA).decidedBy).toBe(AUTO_APPROVER);
    expect(await run(reportApprove, { reportId: NADIA_JAN }, amira())).toMatchObject({ ok: true });
    expect(await run(reportDeliver, { reportId: NADIA_JAN }, amira())).toMatchObject({ ok: true });
    const d = await q(reportDocument, { reportId: NADIA_JAN }, maria());
    if (!d.ok) throw new Error(`Rapporten visas inte: ${d.reason}`);
    const text = JSON.stringify(d);
    expect(text).toContain(personName(rows("profiles"), "u-amira"));
    expect(text).not.toMatch(/automatisk|Automatisk|"system"|Systemet/);
    const snapshot = JSON.stringify(rows("reports").find((r) => r.id === NADIA_JAN)?.snapshot ?? null);
    expect(snapshot).not.toMatch(/automatisk|"system"/);
  });
});
