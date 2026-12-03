// Kommunens vy (Karims beslut 2026-12-02, src/api/view-as.ts): systemadministratören och avtalsansvarig ser portalen exakt som
// en kommunanvändare – bara läsning. Prövas mot testdatat i minnet med samma hanterare som appen (MemoryRuntime):
//   * varje fråga som kommunens roller når ger SAMMA svar i kommunens vy som för kommunanvändaren själv (handläggaren och
//     enhetschefen, också med valet handlaggare) – frågorna räknas upp ur kontrakten, så att en ny fråga utan exempel stoppar testet;
//   * uppgifterna till kommunanvändaren läses med läsarens behörighet; hens personliga rader ("sedd") inte, så osedda händelser
//     är den enda skillnaden;
//   * varje kommando nekas på servern (view_as_read_only) – utom visningsloggen, som loggas med läsaren och details.viewAs;
//   * portal.view_as i revisionsloggen när vyn öppnas; inga utskick, notiser eller ändrade rader;
//   * bara admin och avtalsansvarig – coach, samordnare, ekonom, chef och kommunen nekas, och avtalsansvarig bara i sina avtal.
import { beforeEach, describe, expect, it } from "vitest";
import type { Actor, Role } from "@/api/roles";
import { listPersonas } from "@/data/actors";
import type { MemoryData } from "@/data/memory";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { createSeed, DEMO_START } from "@/data/seed";
import type { Tables } from "@/data/schema";
import { addDays } from "@/core/time";
import type { AnyDef } from "./contract";
import { rolesOf } from "./handlers";
import { ApiError } from "./server";
import { VIEW_AS_CODE } from "./view-as";

const apis = {
  ...(import.meta.glob("../features/*/api.ts", { eager: true }) as Record<string, Record<string, unknown>>),
  ...(import.meta.glob("../features/session/nav-api.ts", { eager: true }) as Record<string, Record<string, unknown>>),
};
const defs = (kind: "query" | "command") =>
  [...new Map(Object.values(apis).flatMap((m) => Object.values(m))
    .filter((v): v is AnyDef => !!v && typeof v === "object" && (v as AnyDef).kind === kind && typeof (v as AnyDef).key === "string")
    .map((d) => [d.key, d])).values()];

const SEED: MemoryData<Tables> = createSeed();
let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});
const actor = (userId: string, role?: Role): Actor => {
  const p = listPersonas(rt.raw()).find((x) => x.actor.userId === userId && (!role || x.actor.role === role));
  if (!p) throw new Error(`Ingen testperson ${userId}`);
  return p.actor;
};
const errorOf = async (p: Promise<unknown>): Promise<ApiError | null> => p.then(() => null, (e) => (e instanceof ApiError ? e : Promise.reject(e)));
const rows = <N extends keyof Tables>(n: N) => rt.raw().all(n) as readonly Tables[N][];

const NADIA = "case-260143";
/** En levererad rapport till Maria. */
const mariaReport = () => rows("reports").find((r) => r.deliveredTo.includes("k-maria") && r.deliveredAt && r.caseId)!.id;
/** En levererad rapport till en annan handläggare (enhetschefen läser den). */
const otherReport = () => rows("reports").find((r) => r.deliveredTo.includes("k-ahmed") && r.deliveredAt && r.caseId)!.id;
const anyCaseOf = (userId: string) => rows("cases").find((c) => c.referrerId === userId)!.id;

/** Exempel per fråga som kommunens roller når: [kommunanvändare, parametrar]. En fråga utan exempel stoppar testet. */
const SAMPLES: Record<string, [string, unknown | (() => unknown)][]> = {
  "kommun.start": [["k-maria", {}], ["k-sanna", {}], ["k-sanna", { handlaggare: "k-maria" }], ["k-sanna", { handlaggare: "k-ahmed" }]],
  "kommun.handlaggare": [["k-maria", {}], ["k-sanna", {}]],
  "kommun.bestallning": [["k-maria", {}], ["k-sanna", {}]],
  "kommun.dubblett": [["k-maria", { pnr: "19900101-1234" }]],
  "kommun.kvitto": [["k-maria", { caseId: NADIA }]],
  "kommun.deltagareLista": [["k-maria", {}], ["k-sanna", {}], ["k-sanna", { handlaggare: "k-linda" }]],
  "kommun.deltagare": [["k-maria", { caseId: NADIA }], ["k-sanna", { caseId: NADIA }], ["k-sanna", () => ({ caseId: anyCaseOf("k-omar") })]],
  "kommun.rapporter": [["k-maria", {}], ["k-sanna", {}], ["k-sanna", { handlaggare: "k-maria" }]],
  "kommun.profil": [["k-maria", {}], ["k-sanna", {}]],
  "kommun.dictationOptions": [["k-maria", { caseId: NADIA }], ["k-sanna", { caseId: NADIA }]],
  "kommun.dictationState": [["k-maria", { aiRunId: "ai-run-mehmet" }]],
  "bonus.portal": [["k-maria", { claimId: "bonus-case-260027-3-1" }], ["k-sanna", { claimId: "bonus-case-260027-3-1" }]],
  "rapporter.dokument": [["k-maria", () => ({ reportId: mariaReport() })], ["k-sanna", () => ({ reportId: otherReport() })]],
  "session.ping": [["k-maria", {}]],
  "session.navCounts": [["k-maria", {}], ["k-sanna", {}]],
};
/** Frågor som alla roller når men som inte hör till portalen – med orsak. */
const NOT_PORTAL: Record<string, string> = {
  "feedback.list": "synpunkterna i testmiljön – testarens egna (Actor.testerId), inte kommunanvändarens",
};
const resolve = (p: unknown | (() => unknown)) => (typeof p === "function" ? (p as () => unknown)() : p);
/** Frågorna som kommunens roller når (rollerna i hanteraren, eller alla roller). */
const portalQueries = () => defs("query").map((d) => d.key).filter((k) => {
  const r = rolesOf(k);
  return !NOT_PORTAL[k] && (!r || r.includes("kommun_handlaggare") || r.includes("kommun_enhetschef"));
}).sort();

describe("kommunens vy: samma svar som kommunanvändaren själv", () => {
  it("varje fråga som kommunens roller når har ett exempel här", () => {
    expect(portalQueries().filter((k) => !SAMPLES[k])).toEqual([]);
  });

  for (const reader of ["u-robin", "u-johan"] as const) {
    it(`${reader === "u-robin" ? "systemadministratören" : "avtalsansvarig"} ser exakt det handläggaren och enhetschefen ser – i varje fråga`, async () => {
      const viewer = actor(reader);
      for (const key of portalQueries()) {
        for (const [userId, params] of SAMPLES[key] ?? []) {
          const p = resolve(params);
          const own = await rt.run("query", key, p, actor(userId));
          const seen = await rt.run("query", key, p, viewer, userId);
          expect([key, userId, seen]).toEqual([key, userId, own]);
        }
      }
    });
  }

  it("uppgifterna till kommunanvändaren syns i vyn (läsarens behörighet); hens personliga rader inte – osedda händelser är den enda skillnaden", async () => {
    const now = (await rt.run("query", "session.ping", {}, actor("k-maria")) as { now: string }).now;
    const nadia = rows("cases").find((c) => c.id === NADIA)!;
    expect(nadia.referrerId).toBe("k-maria");
    const task = (id: string, patch: Partial<Tables["tasks"]>): Tables["tasks"] => ({
      id, toRole: "kommun_handlaggare", toId: "k-maria", fromId: "u-amira", createdAt: now, status: "open", kind: "customer_decision", caseIds: [NADIA],
      text: "Behöver ert beslut", deviationId: null, emailId: null, responseId: null, month: null, doneAt: null, doneBy: null, doneNote: null, ...patch,
    });
    // En uppgift till Maria om hennes beställning, en till hela kommunrollen om samma beställning och en till rollen utan ärende
    // (den har inget avtal och visas inte i vyn).
    rt.store.insertRow("tasks", task("task-t-maria", {}));
    rt.store.insertRow("tasks", task("task-t-rollen", { toId: null }));
    rt.store.insertRow("tasks", task("task-t-utan", { toId: null, caseIds: [] }));
    // Ett nytt coachbyte i går, och Maria har sett beställningen i dag ("sedd" är hennes egen rad – läsaren får inte läsa den).
    rt.store.insertRow("case_status_history", {
      id: "csh-t-coach", caseId: NADIA, fromStatus: null, toStatus: nadia.status, fromCoach: "u-amira", toCoach: "u-erik", reason: "Byte", changedBy: "u-sara",
      changedAt: `${addDays(now.slice(0, 10), -1)}T09:00`, customerNotifiedAt: null,
    });
    rt.store.insertRow("case_seen", { id: `k-maria:${NADIA}`, userId: "k-maria", caseId: NADIA, seenAt: now });
    type Start = { tasks: { id: string }[] };
    type Detail = { kind: string; tasks: { id: string }[]; unseenEvents: number };
    const ownStart = (await rt.run("query", "kommun.start", {}, actor("k-maria"))) as Start;
    const ownCase = (await rt.run("query", "kommun.deltagare", { caseId: NADIA }, actor("k-maria"))) as Detail;
    expect(ownStart.tasks.map((t) => t.id)).toEqual(["task-t-maria"]);
    expect(ownCase.unseenEvents).toBe(0);
    for (const reader of ["u-robin", "u-johan"] as const) {
      const viewer = actor(reader);
      expect([reader, await rt.run("query", "kommun.start", {}, viewer, "k-maria")]).toEqual([reader, ownStart]);
      const seen = (await rt.run("query", "kommun.deltagare", { caseId: NADIA }, viewer, "k-maria")) as Detail;
      expect(seen.tasks.map((t) => t.id)).toEqual(["task-t-maria"]);
      // Läsaren får inte läsa Marias "sedd": coachbytet räknas som osett i vyn. Det styr bara kvittensen, som inte körs i vyn.
      expect(seen.unseenEvents).toBe(1);
      expect([reader, { ...seen, unseenEvents: 0 }]).toEqual([reader, ownCase]);
    }
  });

  it("valet handlaggare begränsar enhetschefens portal till en handläggares beställningar – också i kommunens vy", async () => {
    const all = (await rt.run("query", "kommun.deltagareLista", {}, actor("k-sanna"))) as { rows: { id: string; referrerName: string | null }[] };
    const linda = (await rt.run("query", "kommun.deltagareLista", { handlaggare: "k-linda" }, actor("k-sanna"))) as { rows: { id: string; referrerName: string | null }[] };
    expect(all.rows.length).toBe(rows("cases").filter((c) => c.contractId === "c-bot").length);
    expect(linda.rows.map((r) => r.id).sort()).toEqual(rows("cases").filter((c) => c.referrerId === "k-linda").map((c) => c.id).sort());
    expect(new Set(linda.rows.map((r) => r.referrerName))).toEqual(new Set(["Linda Karlsson"]));
    // Handläggaren får aldrig andras – valet används inte för henne.
    const maria = (await rt.run("query", "kommun.deltagareLista", { handlaggare: "k-linda" }, actor("k-maria"))) as { rows: { id: string; referrerName: string | null }[] };
    expect(maria.rows.map((r) => r.id).sort()).toEqual(rows("cases").filter((c) => c.referrerId === "k-maria").map((c) => c.id).sort());
    expect(maria.rows.every((r) => r.referrerName === null)).toBe(true);
  });
});

describe("kommunens vy: bara läsning", () => {
  it("varje kommando nekas på servern innan något körs – utom visningsloggen", async () => {
    const before = JSON.stringify(rt.raw().all("audit_log").length);
    const robin = actor("u-robin");
    const commands = defs("command").map((d) => d.key).filter((k) => k !== "session.auditView");
    expect(commands.length).toBeGreaterThan(100);
    for (const key of commands) {
      const e = await errorOf(rt.run("command", key, {}, robin, "k-maria"));
      expect([key, e?.status, e?.code]).toEqual([key, 403, VIEW_AS_CODE]);
    }
    expect(JSON.stringify(rt.raw().all("audit_log").length)).toBe(before);
  });

  it("de vanliga skrivningarna i portalen nekas också med riktiga uppgifter: meddelande, beställning, kvittens och läskvitto", async () => {
    const johan = actor("u-johan");
    const msgs = rows("messages").length;
    for (const [key, input] of [
      ["arenden.messageSend", { caseId: NADIA, body: "Hej" }],
      ["arenden.messageRead", { caseId: NADIA }],
      ["rapporter.reportOpen", { reportId: mariaReport() }],
      ["kommun.caseSeen", { caseId: NADIA }],
      ["kommun.profilSpara", { fullName: "Maria Ekdahl", phone: "08-530 000 11", unit: "Alby" }],
    ] as const) {
      const e = await errorOf(rt.run("command", key, input, johan, "k-maria"));
      expect([key, e?.code]).toEqual([key, VIEW_AS_CODE]);
    }
    expect(rows("messages").length).toBe(msgs);
    expect(rows("reports").find((r) => r.id === mariaReport())?.openedAt ?? null).toBe(SEED.reports.find((r) => r.id === mariaReport())?.openedAt ?? null);
  });

  it("öppnandet loggas (portal.view_as) och visningen loggas med läsaren och details.viewAs – inga utskick eller notiser", async () => {
    const robin = actor("u-robin");
    const out = rows("outbound_messages").length;
    const notes = rows("user_notifications").length;
    const opened = (await rt.run("command", "kommunvy.oppna", { userId: "k-maria" }, robin)) as { ok: boolean; actor: Actor; user: { name: string; email: string } };
    expect(opened).toMatchObject({ ok: true, actor: { userId: "k-maria", role: "kommun_handlaggare", contractIds: ["c-bot"] }, user: { name: "Maria Ekdahl", email: "" } });
    const log = rows("audit_log").at(-1)!;
    expect(log).toMatchObject({ actorId: "u-robin", action: "portal.view_as", entity: "profile", entityId: "k-maria", contractId: "c-bot", details: { targetUserId: "k-maria" } });
    // Portalens sidor i vyn: frågorna och visningsloggen för deltagarens sida.
    for (const key of ["kommun.start", "kommun.deltagareLista", "kommun.rapporter"]) await rt.run("query", key, {}, robin, "k-maria");
    expect(await rt.run("command", "session.auditView", { action: "case.view", entity: "case", entityId: NADIA }, robin, "k-maria")).toMatchObject({ ok: true });
    expect(rows("audit_log").at(-1)).toMatchObject({ actorId: "u-robin", action: "case.view", entityId: NADIA, details: { viewAs: "k-maria" } });
    expect(rows("outbound_messages").length).toBe(out);
    expect(rows("user_notifications").length).toBe(notes);
  });

  it("rapporten och redovisningsunderlaget loggas på den som tittar med details.viewAs – aldrig ett objekt som kommunanvändaren inte ser", async () => {
    const claim = rows("bonus_claims").find((k) => k.id === "bonus-case-260027-3-1")!;
    expect(rows("cases").find((c) => c.id === claim.caseId)?.referrerId).toBe("k-maria");
    expect(claim.snapshot).toBeTruthy();
    const report = mariaReport();
    for (const reader of ["u-robin", "u-johan"] as const) {
      const viewer = actor(reader);
      expect(await rt.run("command", "session.auditView", { action: "report.view", entity: "report", entityId: report }, viewer, "k-maria")).toMatchObject({ ok: true });
      expect(rows("audit_log").at(-1)).toMatchObject({ actorId: reader, action: "report.view", entity: "report", entityId: report, contractId: "c-bot", details: { viewAs: "k-maria" } });
      expect(await rt.run("command", "session.auditView", { action: "bonus_claim.underlag_viewed", entity: "bonus_claim", entityId: claim.id }, viewer, "k-maria")).toMatchObject({ ok: true });
      expect(rows("audit_log").at(-1)).toMatchObject({
        actorId: reader, action: "bonus_claim.underlag_viewed", entity: "bonus_claim", entityId: claim.id, contractId: "c-bot",
        details: { caseId: claim.caseId, step: claim.step, frozen: true, viewAs: "k-maria" },
      });
      // Detaljerna slås upp av servern – inget ur anropet följer med.
      expect(Object.keys(rows("audit_log").at(-1)!.details).sort()).toEqual(["caseId", "frozen", "step", "viewAs"]);
      // Omar ser bara sina egna beställningar: Marias rapport och anspråk loggas inte i hans vy.
      const n = rows("audit_log").length;
      expect(await rt.run("command", "session.auditView", { action: "bonus_claim.underlag_viewed", entity: "bonus_claim", entityId: claim.id }, viewer, "k-omar")).toMatchObject({ ok: false });
      expect(await rt.run("command", "session.auditView", { action: "report.view", entity: "report", entityId: report }, viewer, "k-omar")).toMatchObject({ ok: false });
      expect(rows("audit_log").length).toBe(n);
    }
    // Utanför vyn: handläggaren själv loggar samma händelse, med sig själv som aktör och utan viewAs.
    expect(await rt.run("command", "session.auditView", { action: "bonus_claim.underlag_viewed", entity: "bonus_claim", entityId: claim.id }, actor("k-maria"))).toMatchObject({ ok: true });
    expect(rows("audit_log").at(-1)).toMatchObject({ actorId: "k-maria", action: "bonus_claim.underlag_viewed", entityId: claim.id });
    expect(rows("audit_log").at(-1)!.details).not.toHaveProperty("viewAs");
  });
});

describe("kommunens vy: bara systemadministratören och avtalsansvarig", () => {
  it("coach, samordnare, ekonom, chef och kommunen nekas – både valet, öppnandet och frågorna i vyn", async () => {
    for (const userId of ["u-amira", "u-sara", "u-lars", "u-karin", "k-maria", "k-sanna"]) {
      const a = actor(userId);
      expect([userId, (await errorOf(rt.run("query", "kommunvy.anvandare", {}, a)))?.status]).toEqual([userId, 403]);
      expect([userId, (await errorOf(rt.run("command", "kommunvy.oppna", { userId: "k-maria" }, a)))?.status]).toEqual([userId, 403]);
      expect([userId, (await errorOf(rt.run("query", "kommun.start", {}, a, "k-maria")))?.status]).toEqual([userId, 403]);
    }
  });

  it("bara kommunens användare i läsarens avtal: inte personalen, inte någon som inte finns", async () => {
    const johan = actor("u-johan");
    expect((await errorOf(rt.run("query", "kommun.start", {}, johan, "u-amira")))?.status).toBe(403);
    expect((await errorOf(rt.run("query", "kommun.start", {}, johan, "k-finns-inte")))?.status).toBe(403);
    expect(await rt.run("command", "kommunvy.oppna", { userId: "u-amira" }, johan)).toMatchObject({ ok: false, error: "not_found" });
    // En avtalsansvarig utan avtalet ser ingen.
    const other: Actor = { ...johan, contractIds: ["c-annat"] };
    expect((await errorOf(rt.run("query", "kommun.start", {}, other, "k-maria")))?.status).toBe(403);
  });

  it("valet listar avtalets kommunanvändare med namn och roll – enhetschefen först, aldrig e-postadresser", async () => {
    const d = (await rt.run("query", "kommunvy.anvandare", {}, actor("u-johan"))) as { contracts: { id: string; users: { userId: string; name: string; role: string }[] }[] };
    expect(d.contracts.map((c) => c.id)).toEqual(["c-bot"]);
    expect(d.contracts[0].users.map((u) => `${u.name}:${u.role}`)).toEqual([
      "Sanna Holm:kommun_enhetschef", "Ahmed Yusuf:kommun_handlaggare", "Linda Karlsson:kommun_handlaggare", "Maria Ekdahl:kommun_handlaggare", "Omar Farah:kommun_handlaggare",
    ]);
    expect(JSON.stringify(d)).not.toMatch(/@/);
  });
});
