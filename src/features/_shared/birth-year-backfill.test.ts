// Födelseåret för befintliga personer (Karims beslut 2026-11-25) mot testdatat i minnet: jobbets funktion läser bara personer
// utan födelseår och med ett krypterat personnummer, i satser efter markören, skriver aldrig över ett år, räknar ett nummer som
// inte går att läsa som överhoppat och loggar id:n och antal per 50 – aldrig personnummer eller år. Saknas nyckeln stoppar den
// innan något läses. Påhittade uppgifter.
// Samma funktion prövas mot riktiga migrationer i src/server/jobs/birth-year-db.test.ts.
import { beforeEach, describe, expect, it } from "vitest";
import { SYSTEM_ACTOR } from "@/api/roles";
import type { Ctx } from "@/api/server";
import { MemoryRepo, MemoryStore } from "@/data/memory";
import { POLICIES } from "@/data/policy";
import { createSeed } from "@/data/seed";
import { encodeTestPnr, TEST_PNR_CRYPTO } from "@/data/seed/pnr";
import type { Person, Tables } from "@/data/schema";
import { BIRTH_YEAR_AUDIT_ACTION, BIRTH_YEAR_BATCH, BirthYearKeyError, runBirthYearBackfill } from "./birth-year-backfill";

const SEED = createSeed();
const NOW = "2027-02-01T09:12";
let store: MemoryStore<Tables>;
let reads: { where: unknown; limit: number | undefined }[];

function ctx(crypto: Ctx["crypto"] = TEST_PNR_CRYPTO): Ctx {
  const system = new MemoryRepo<Tables>(store, SYSTEM_ACTOR, POLICIES, { bypass: true }) as unknown as Ctx["system"];
  // Läsningarna av persons spelas in: aldrig list() av alla personer, bara pick med villkor och gräns.
  const persons = system.table("persons");
  const spy = {
    ...persons,
    list: () => {
      throw new Error("list() på persons ska aldrig användas");
    },
    pick: (fields: never, where: never, opts: { limit?: number } | undefined) => {
      reads.push({ where, limit: opts?.limit });
      return persons.pick(fields, where, opts as never);
    },
    updateIf: persons.updateIf.bind(persons),
    update: () => {
      throw new Error("update() utan villkor ska aldrig användas");
    },
    get: () => {
      throw new Error("get() + update ska aldrig användas");
    },
  };
  const sys = { table: (n: string) => (n === "persons" ? spy : system.table(n as never)) } as unknown as Ctx["system"];
  let seq = 0;
  const newId = (p: string) => `${p}-t${++seq}`;
  return {
    actor: SYSTEM_ACTOR, now: () => NOW, repo: sys, system: sys, newId, crypto,
    audit: async (e) => {
      await system.table("audit_log").insert({ id: newId("log"), occurredAt: NOW, actorId: "system", action: e.action, entity: e.entity, entityId: e.entityId, contractId: e.contractId ?? null, details: e.details ?? {} });
    },
    notify: async () => undefined,
  };
}
const person = (id: string, pnr: string | null, birthYear: number | null): Person => ({
  ...SEED.persons[0], id, personnummerEnc: pnr === null ? (null as unknown as string) : pnr ? encodeTestPnr(pnr) : "", personnummerHash: "", personnummerLast4: pnr ? pnr.slice(-4) : "", birthYear,
});
const logs = () => store.rows("audit_log").filter((l) => l.action === BIRTH_YEAR_AUDIT_ACTION);
const byId = (id: string) => store.rows("persons").find((p) => p.id === id)!;

beforeEach(() => {
  // Testdatats personer har redan födelseåret; här saknar fyra det.
  const persons: Person[] = [
    ...structuredClone(SEED.persons),
    person("pz-1", "19850315-1234", null),
    person("pz-2", "900101-1234", null),
    person("pz-3", "19900230-1234", null), // ogiltig dag – går inte att läsa
    person("pz-4", "", null), // tomt personnummer – läses aldrig
    person("pz-5", null, null), // null – läses aldrig
    person("pz-6", "19700101-1234", 1971), // har redan ett år – rörs aldrig
  ];
  store = new MemoryStore<Tables>({ ...structuredClone(SEED), persons } as never);
  reads = [];
});

describe("runBirthYearBackfill", () => {
  it("fyller i året för personer utan år, hoppar över det som inte går att läsa och rör aldrig tomma nummer eller ett år som finns", async () => {
    const before = store.rows("persons").filter((p) => p.birthYear != null).map((p) => [p.id, p.birthYear]);
    const res = await runBirthYearBackfill(ctx());
    expect(res).toEqual({ updated: 2, skipped: 1, next: null });
    expect([byId("pz-1").birthYear, byId("pz-2").birthYear, byId("pz-3").birthYear, byId("pz-4").birthYear, byId("pz-5").birthYear, byId("pz-6").birthYear]).toEqual([1985, 1990, null, null, null, 1971]);
    // Alla som hade ett år har kvar samma.
    expect(before.every(([id, y]) => byId(id as string).birthYear === y)).toBe(true);
    // En läsning med villkoren och gränsen – aldrig alla personer.
    expect(reads).toEqual([{ where: { birthYear: { isNull: true }, personnummerEnc: { gt: "" }, id: { gt: "" } }, limit: BIRTH_YEAR_BATCH + 1 }]);
  });

  it("revisionsloggen: en rad med id:n och antal – aldrig personnummer eller år", async () => {
    await runBirthYearBackfill(ctx());
    expect(logs().map((l) => [l.entity, l.entityId, l.details])).toEqual([["person", null, { personIds: ["pz-1", "pz-2"], count: 2, skipped: 1 }]]);
    expect(JSON.stringify(logs())).not.toMatch(/1985|1990|0315|0101|1234/);
  });

  it("i satser: högst BIRTH_YEAR_BATCH per körning, markören till nästa och en loggrad per 50", async () => {
    const many = Array.from({ length: 230 }, (_, i) => person(`pq-${String(i).padStart(3, "0")}`, `19${String(50 + (i % 40)).padStart(2, "0")}0101-1234`, null));
    store = new MemoryStore<Tables>({ ...structuredClone(SEED), persons: [...structuredClone(SEED.persons), ...many] } as never);
    const c = ctx();
    const r1 = await runBirthYearBackfill(c);
    expect(r1).toEqual({ updated: 100, skipped: 0, next: "pq-099" });
    expect(logs().map((l) => (l.details as { count: number }).count)).toEqual([50, 50]);
    const r2 = await runBirthYearBackfill(c, r1.next!);
    expect(r2).toEqual({ updated: 100, skipped: 0, next: "pq-199" });
    const r3 = await runBirthYearBackfill(c, r2.next!);
    expect(r3).toEqual({ updated: 30, skipped: 0, next: null });
    expect(logs().map((l) => (l.details as { count: number }).count)).toEqual([50, 50, 50, 50, 30]);
    expect(logs().every((l) => (l.details as { personIds: string[] }).personIds.length <= 50)).toBe(true);
    expect(many.every((p) => byId(p.id).birthYear === 1950 + (Number(p.id.slice(3)) % 40))).toBe(true);
    // En andra körning ändrar ingenting och loggar ingenting.
    const n = logs().length;
    expect(await runBirthYearBackfill(c)).toEqual({ updated: 0, skipped: 0, next: null });
    expect(logs()).toHaveLength(n);
  });

  it("en andra körning ändrar ingenting – det som inte gick att läsa räknas som överhoppat igen och loggas på en rad utan id:n", async () => {
    const c = ctx();
    await runBirthYearBackfill(c);
    const after = JSON.stringify(store.rows("persons"));
    expect(await runBirthYearBackfill(c)).toEqual({ updated: 0, skipped: 1, next: null });
    expect(JSON.stringify(store.rows("persons"))).toBe(after);
    expect(logs().map((l) => l.details)).toEqual([{ personIds: ["pz-1", "pz-2"], count: 2, skipped: 1 }, { personIds: [], count: 0, skipped: 1 }]);
  });

  it("en sats där inget nummer går att läsa loggar antalet överhoppade – summan i loggen stämmer med personerna utan år", async () => {
    const bad = Array.from({ length: 120 }, (_, i) => person(`pb-${String(i).padStart(3, "0")}`, "19900230-1234", null));
    store = new MemoryStore<Tables>({ ...structuredClone(SEED), persons: [...structuredClone(SEED.persons), ...bad] } as never);
    const c = ctx();
    const r1 = await runBirthYearBackfill(c);
    expect(r1).toEqual({ updated: 0, skipped: 100, next: "pb-099" });
    const r2 = await runBirthYearBackfill(c, r1.next!);
    expect(r2).toEqual({ updated: 0, skipped: 20, next: null });
    expect(logs().map((l) => l.details)).toEqual([{ personIds: [], count: 0, skipped: 100 }, { personIds: [], count: 0, skipped: 20 }]);
    const skippedInLog = logs().reduce((n, l) => n + ((l.details as { skipped?: number }).skipped ?? 0), 0);
    expect(skippedInLog).toBe(store.rows("persons").filter((p) => p.birthYear == null && p.personnummerEnc).length);
  });

  it("nyckeln saknas eller är fel: stoppar innan något läses – inget räknas som överhoppat, inget skrivs och ingen loggrad", async () => {
    const before = JSON.stringify(store.rows("persons"));
    const broken: Ctx["crypto"] = {
      ...TEST_PNR_CRYPTO,
      encryptPnr: () => {
        throw new Error("MM_PNR_KEY saknas");
      },
    };
    await expect(runBirthYearBackfill(ctx(broken))).rejects.toBeInstanceOf(BirthYearKeyError);
    // En nyckel som krypterar men inte dekrypterar tillbaka samma värde är också fel.
    const wrong: Ctx["crypto"] = { ...TEST_PNR_CRYPTO, decryptPnr: () => "annat" };
    await expect(runBirthYearBackfill(ctx(wrong))).rejects.toThrow("Nyckeln för personnummer saknas eller är fel");
    expect(reads).toEqual([]);
    expect(JSON.stringify(store.rows("persons"))).toBe(before);
    expect(logs()).toEqual([]);
  });
});
