// Kommunens vy (Karims beslut 2026-12-02, src/api/view-as.ts) mot databasen – i PGlite med alla migrationer och testdatat.
// Läsarens rader kommer här från databasen med läsarens EGEN behörighet (userRepo – RLS som systemadministratören eller
// avtalsansvarig), uppslagen från service role (appRepo), och filtreras genom kommunanvändarens regler i policy.ts. Svaret ska vara
// exakt det som kommunanvändaren själv får med SIN behörighet (userRepo – RLS som handläggaren eller enhetschefen) – för portalens
// frågor och för båda kommunrollerna. Så prövas att policy.ts (spegeln) och RLS ger samma vy, i drift och inte bara i minnet.
// Kör: npx vitest run src/data/supabase/kommunens-vy.test.ts
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execute } from "@/api/handlers";
import type { Actor } from "@/api/roles";
import { ApiError } from "@/api/server";
import { executeViewAs, VIEW_AS_CODE } from "@/api/view-as";
import { liveCtx } from "@/server/ctx";
import { authUserIdFor, seedData } from "../../../scripts/db/seed-sql";
import { listPersonas } from "../actors";
import { MemoryStore } from "../memory";
import { TEST_PNR_CRYPTO } from "../seed/pnr";
import type { Tables } from "../schema";
import { appRepo, userRepo } from "./index";
import { asUser, createMigratedDatabase, loadSeed, postgrestClient, type Tx } from "./pglite";
import type { PgClient, PgFilter, PgResult } from "./repo";

let db: PGlite;
beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  await db.exec("set timezone to 'Europe/Stockholm'");
}, 120_000);
afterAll(async () => {
  await db?.close();
});

const data = seedData();
const raw = new MemoryStore<Tables>(data).raw();
const actorOf = (userId: string): Actor => listPersonas(raw).find((p) => p.actor.userId === userId)!.actor;

/**
 * En PgClient där varje anrop körs i en egen transaktion som den inloggade (authUserId) eller som service role (null) – som
 * PostgREST med användarens respektive serverns nyckel. Kedjan (eq, in, order …) spelas in och körs mot postgrestClient i
 * transaktionen. Transaktionen rullas tillbaka (frågorna skriver inget).
 */
function clientAs(authUserId: string | null): PgClient {
  const run = (table: string, start: (t: ReturnType<PgClient["from"]>) => PgFilter, chain: [string, unknown[]][], single: boolean): Promise<PgResult> =>
    asUser(db, authUserId, async (tx: Tx) => {
      let f = start(postgrestClient(tx).from(table));
      for (const [m, args] of chain) f = (f as unknown as Record<string, (...a: unknown[]) => PgFilter>)[m](...args);
      return single ? await f.maybeSingle() : await f;
    }, authUserId ? {} : { role: "service_role" });
  const builder = (table: string, start: (t: ReturnType<PgClient["from"]>) => PgFilter): PgFilter => {
    const chain: [string, unknown[]][] = [];
    const b: Record<string, unknown> = {};
    for (const m of ["eq", "neq", "gt", "gte", "lt", "lte", "in", "is", "not", "or", "order", "range", "select"]) {
      b[m] = (...args: unknown[]) => {
        chain.push([m, args]);
        return b;
      };
    }
    b.maybeSingle = () => run(table, start, chain, true);
    b.then = (res: (v: PgResult) => unknown, rej?: (e: unknown) => unknown) => run(table, start, chain, false).then(res, rej);
    return b as unknown as PgFilter;
  };
  return {
    from: (table) => ({
      select: (c, o) => builder(table, (t) => t.select(c, o)),
      insert: (v) => builder(table, (t) => t.insert(v)),
      update: (v) => builder(table, (t) => t.update(v)),
      delete: () => builder(table, (t) => t.delete()),
    }),
  };
}

const NOW = "2027-02-01T09:12";
const system = appRepo(clientAs(null));
/** Ctx som i drift (src/server/ctx.ts): användarens repo med RLS och serverns repo. Inga utskick. */
const ctxAs = (userId: string) =>
  liveCtx({ actor: actorOf(userId), now: NOW, repo: userRepo(clientAs(authUserIdFor(userId))), system, enqueue: async () => undefined, crypto: TEST_PNR_CRYPTO, newId: (p) => `${p}-test` });

const NADIA = "case-260143";
const QUERIES: [string, string, unknown][] = [
  ["k-maria", "kommun.start", {}],
  ["k-maria", "kommun.deltagareLista", {}],
  ["k-maria", "kommun.deltagare", { caseId: NADIA }],
  ["k-maria", "kommun.rapporter", {}],
  ["k-sanna", "kommun.start", {}],
  ["k-sanna", "kommun.handlaggare", {}],
  ["k-sanna", "kommun.deltagareLista", { handlaggare: "k-linda" }],
  ["k-sanna", "kommun.deltagare", { caseId: NADIA }],
  ["k-sanna", "kommun.rapporter", { handlaggare: "k-maria" }],
];

describe("kommunens vy mot databasen: läsarens RLS genom kommunanvändarens regler = kommunanvändarens egen RLS", () => {
  for (const reader of ["u-robin", "u-johan"]) {
    it(`${reader === "u-robin" ? "systemadministratören" : "avtalsansvarig"} ser portalen exakt som handläggaren och enhetschefen`, async () => {
      for (const [userId, key, params] of QUERIES) {
        const own = await execute("query", key, params, ctxAs(userId));
        const seen = await executeViewAs("query", key, params, ctxAs(reader), userId, execute);
        expect([userId, key, seen]).toEqual([userId, key, own]);
      }
      // Svaren är inte tomma: Marias deltagare och alla avtalets deltagare för enhetschefen.
      const maria = (await executeViewAs("query", "kommun.deltagareLista", {}, ctxAs(reader), "k-maria", execute)) as { rows: { referrerName: string | null }[] };
      const sanna = (await executeViewAs("query", "kommun.deltagareLista", {}, ctxAs(reader), "k-sanna", execute)) as { rows: { referrerName: string | null }[] };
      expect(maria.rows.length).toBe(data.cases.filter((c) => c.referrerId === "k-maria").length);
      expect(sanna.rows.length).toBe(data.cases.filter((c) => c.contractId === "c-bot").length);
    }, 120_000);
  }

  it("ett kommando nekas innan något körs – också mot databasen", async () => {
    const e = await executeViewAs("command", "arenden.messageSend", { caseId: NADIA, body: "Hej" }, ctxAs("u-johan"), "k-maria", execute).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).code).toBe(VIEW_AS_CODE);
  });
});
