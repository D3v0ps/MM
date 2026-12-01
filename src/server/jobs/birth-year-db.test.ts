// Födelseåret för befintliga personer (Karims beslut 2026-11-25) mot riktiga migrationer och testdatat (PGlite, supabase/seed.sql) –
// som service role, precis som jobbkörningen i drift: den riktiga hanteraren (JOB_HANDLERS.birth_year_backfill) med en Ctx som läser
// och skriver via appRepo(postgrestClient(tx)) – samma SupabaseRepo som produktionen, med PostgRESTs filter (is, gt, limit) och
// det villkorade skrivandet (updateIf). Testdatats personnummer är krypterade med testdatats ersättning (TEST_PNR_CRYPTO). Saknas
// nyckeln misslyckas jobbet utan nya försök.
// Prövar också den manuella filen supabase/manual/2026-11-fodelsear.sql: den lägger jobbet i kön och lägger tillbaka misslyckade
// jobb av slaget, en gång. Bara påhittade uppgifter.
// Kör: npx vitest run src/server/jobs/birth-year-db.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import type { PnrCrypto } from "@/api/server";
import { appRepo } from "@/data/supabase";
import { asUser, createMigratedDatabase, loadSeed, postgrestClient, type Tx } from "@/data/supabase/pglite";
import { encodeTestPnr, TEST_PNR_CRYPTO } from "@/data/seed/pnr";
import { MESSAGING_OFF } from "@/features/_shared/messaging-port";
import { BIRTH_YEAR_BATCH } from "@/features/_shared/birth-year-backfill";
import type { JobRow } from "../notify/types";
import { BIRTH_YEAR_FIRST_JOB_ID, BIRTH_YEAR_JOB, birthYearContinuationId } from "./birth-year";
import { isRetryable, JobError, safeErrorText } from "./errors";
import { JOB_HANDLERS, type JobDeps } from "./registry";
import { jobCtx } from "./system-ctx";

const FILE = `${process.cwd()}/supabase/manual/2026-11-fodelsear.sql`;
const NOW = "2027-02-01T09:12";
let db: PGlite;

const asService = <T,>(fn: (tx: Tx) => Promise<T>) => asUser(db, null, fn, { role: "service_role" });
/** Den riktiga hanteraren med systemstegens Ctx mot databasen i transaktionen. */
async function runJob(tx: Tx, payload: Record<string, unknown>, crypto: PnrCrypto = TEST_PNR_CRYPTO): Promise<string | void> {
  const system = appRepo(postgrestClient(tx));
  const ctx = jobCtx({ system, enqueue: async () => undefined, crypto, messaging: MESSAGING_OFF }, { now: NOW });
  const job = { id: "job-test", kind: BIRTH_YEAR_JOB, payload, status: "running", attempts: 1, runAfter: NOW, lastError: null, createdAt: NOW, createdBy: null, finishedAt: null } as unknown as JobRow;
  return JOB_HANDLERS[BIRTH_YEAR_JOB].run(job, { birthYearCtx: () => ctx } as unknown as JobDeps);
}
/** Lägg in personer (som postgres): id, krypterat personnummer och födelseår. Övriga fält är testdatats. */
async function addPersons(tx: Tx, rows: [string, string, number | null][]) {
  for (const [id, enc, year] of rows) {
    await tx.query(
      `insert into public.persons (id, personnummer_enc, personnummer_hash, personnummer_last4, birth_year, first_name, last_name, phone, email, city, address, preferred_contact, protected_identity, accessibility_needs, language, needs_interpreter)
       values ($1, $2, '', '', $3, 'Test', 'Testsson', '', '', '', null, 'sms', false, '', 'svenska', false)`,
      [id, enc, year],
    );
  }
}
const years = async (tx: Tx, ids: string[]) => Object.fromEntries((await tx.query<{ id: string; birth_year: number | null }>("select id, birth_year from public.persons where id = any($1) order by id", [ids])).rows.map((r) => [r.id, r.birth_year]));
const logs = async (tx: Tx) => (await tx.query<{ entity: string; entity_id: string | null; details: Record<string, unknown> }>("select entity, entity_id, details from public.audit_log where action = 'person.birth_year_backfilled' order by id")).rows;
const continuations = async (tx: Tx) => (await tx.query<{ id: string; kind: string; payload: unknown; status: string }>("select id, kind, payload, status from public.jobs where kind = $1 order by id", [BIRTH_YEAR_JOB])).rows;

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  // Före beslutet: testdatats personer saknar födelseår (som produktionen).
  await db.exec("update public.persons set birth_year = null");
}, 120_000);

describe("jobbet birth_year_backfill mot databasen", () => {
  it("fyller i året ur det krypterade numret – tomt nummer läses aldrig, ett år som finns skrivs aldrig över, det som inte går att läsa hoppas över", async () => {
    const got = await asService(async (tx) => {
      // Bara de egna personerna: testdatats får ett år först.
      await tx.query("update public.persons set birth_year = 1980");
      await addPersons(tx, [
        ["pz-1", encodeTestPnr("19850315-1234"), null],
        ["pz-2", encodeTestPnr("900101-1234"), null],
        ["pz-3", encodeTestPnr("19900230-1234"), null],
        ["pz-4", "", null],
        ["pz-5", "trasigt-värde", null],
        ["pz-6", encodeTestPnr("19700101-1234"), 1971],
      ]);
      const outcome = await runJob(tx, {});
      const after = await years(tx, ["pz-1", "pz-2", "pz-3", "pz-4", "pz-5", "pz-6"]);
      const firstLogs = await logs(tx);
      // En andra körning ändrar ingenting – de två som inte går att läsa hoppas över igen och loggas på en rad utan id:n.
      const again = await runJob(tx, {});
      return { outcome, after, firstLogs, again, afterAgain: await years(tx, ["pz-1", "pz-2", "pz-3", "pz-4", "pz-5", "pz-6"]), logsAgain: await logs(tx), jobs: await continuations(tx) };
    });
    expect(got.outcome).toBe("updated:2 skipped:2");
    expect(got.after).toEqual({ "pz-1": 1985, "pz-2": 1990, "pz-3": null, "pz-4": null, "pz-5": null, "pz-6": 1971 });
    expect(got.firstLogs).toEqual([{ entity: "person", entity_id: null, details: { personIds: ["pz-1", "pz-2"], count: 2, skipped: 2 } }]);
    expect(JSON.stringify(got.firstLogs)).not.toMatch(/1985|1990|0315|1234/);
    expect(got.again).toBe("updated:0 skipped:2");
    expect(got.afterAgain).toEqual(got.after);
    // Båda raderna har samma tid och slumpade id:n – ordningen i tabellen säger inget, så de jämförs utan ordning.
    expect(got.logsAgain).toHaveLength(2);
    expect(got.logsAgain).toEqual(expect.arrayContaining([...got.firstLogs, { entity: "person", entity_id: null, details: { personIds: [], count: 0, skipped: 2 } }]));
    expect(got.jobs).toEqual([]);
  });

  it("nyckeln saknas: jobbet misslyckas utan nya försök med en fast felorsak – inget läses, skrivs, loggas eller köas", async () => {
    const broken: PnrCrypto = {
      ...TEST_PNR_CRYPTO,
      encryptPnr: () => {
        throw new Error("MM_PNR_KEY saknas");
      },
      decryptPnr: () => {
        throw new Error("MM_PNR_KEY saknas");
      },
    };
    const got = await asService(async (tx) => {
      await tx.query("update public.persons set birth_year = 1980");
      await addPersons(tx, [["pk-1", encodeTestPnr("19850315-1234"), null]]);
      let error: unknown = null;
      try {
        await runJob(tx, {}, broken);
      } catch (e) {
        error = e;
      }
      return { error, after: await years(tx, ["pk-1"]), logs: await logs(tx), jobs: await continuations(tx) };
    });
    expect(got.error).toBeInstanceOf(JobError);
    expect(isRetryable(got.error)).toBe(false);
    expect(safeErrorText(got.error)).toBe("Nyckeln för personnummer saknas eller är fel");
    expect(got.after).toEqual({ "pk-1": null });
    expect(got.logs).toEqual([]);
    expect(got.jobs).toEqual([]);
  });

  it("i satser om BIRTH_YEAR_BATCH: fortsättningsjobb med markören (bara id:t), loggrader om högst 50 – och den sista satsen lägger ingen fortsättning", async () => {
    const got = await asService(async (tx) => {
      await tx.query("update public.persons set birth_year = 1980");
      const ids = Array.from({ length: 130 }, (_, i) => `pq-${String(i).padStart(3, "0")}`);
      await addPersons(tx, ids.map((id, i): [string, string, number | null] => [id, encodeTestPnr(`19${String(50 + (i % 40)).padStart(2, "0")}0101-1234`), null]));
      const first = await runJob(tx, {});
      const jobs1 = await continuations(tx);
      const second = await runJob(tx, (jobs1[0]?.payload ?? {}) as Record<string, unknown>);
      const jobs2 = await continuations(tx);
      const filled = Object.values(await years(tx, ids)).filter((y) => y != null).length;
      return { first, jobs1, second, jobs2, filled, logs: await logs(tx) };
    });
    expect(BIRTH_YEAR_BATCH).toBe(100);
    expect(got.first).toBe("updated:100 skipped:0 more");
    expect(got.jobs1).toEqual([{ id: birthYearContinuationId("pq-099"), kind: BIRTH_YEAR_JOB, payload: { after: "pq-099" }, status: "queued" }]);
    expect(got.second).toBe("updated:30 skipped:0");
    expect(got.jobs2).toEqual(got.jobs1);
    expect(got.filled).toBe(130);
    // Loggradernas id är slumpade: storlekarna jämförs utan ordning.
    expect(got.logs.map((l) => (l.details.personIds as string[]).length).sort((a, b) => b - a)).toEqual([50, 50, 30]);
    expect(got.logs.every((l) => Object.keys(l.details).every((k) => ["personIds", "count", "skipped"].includes(k)))).toBe(true);
  });
});

describe("supabase/manual/2026-11-fodelsear.sql", () => {
  const jobsSql = "select id, kind, payload, status, attempts, last_error from public.jobs where kind = 'birth_year_backfill' or id = 'job-annat' order by id";
  const body = () => readFileSync(FILE, "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");

  it("stoppar om migration 0046 saknas – inget läggs i kön", async () => {
    await db.exec("begin; alter table public.cases drop column home_district cascade;");
    let message = "";
    try {
      await db.exec(body());
    } catch (e) {
      message = (e as Error).message;
    }
    await db.exec("rollback");
    expect(message).toMatch(/Migration 0046/);
    expect((await db.query("select id from public.jobs where kind = 'birth_year_backfill'")).rows).toEqual([]);
  });

  it("lägger jobbet i kön och lägger tillbaka misslyckade jobb av slaget (också fortsättningar) – en gång, med en loggrad utan personuppgifter", async () => {
    // Ett misslyckat fortsättningsjobb och ett jobb av ett annat slag som också misslyckats (rörs inte).
    await db.query(
      `insert into public.jobs (id, kind, payload, status, attempts, run_after, last_error, created_at) values
         ($1, $2, '{"after":"p-1"}', 'failed', 5, now(), 'Fel', now()),
         ('job-annat', 'send_message', '{}', 'failed', 5, now(), 'Fel', now())`,
      [birthYearContinuationId("p-1"), BIRTH_YEAR_JOB],
    );
    // Som i SQL Editor: hela filen i en egen transaktion.
    await db.exec(readFileSync(FILE, "utf8"));
    const jobs = (await db.query(jobsSql)).rows;
    const log1 = (await db.query<{ action: string; entity: string; entity_id: string; details: Record<string, unknown> }>("select action, entity, entity_id, details from public.audit_log where id like 'log-fodelsear-2026-11-%'")).rows;
    expect(jobs).toEqual([
      { id: "job-annat", kind: "send_message", payload: {}, status: "failed", attempts: 5, last_error: "Fel" },
      { id: BIRTH_YEAR_FIRST_JOB_ID, kind: BIRTH_YEAR_JOB, payload: {}, status: "queued", attempts: 0, last_error: null },
      { id: birthYearContinuationId("p-1"), kind: BIRTH_YEAR_JOB, payload: { after: "p-1" }, status: "queued", attempts: 0, last_error: null },
    ].sort((a, b) => (a.id < b.id ? -1 : 1)));
    expect(log1).toHaveLength(1);
    expect(log1[0]).toMatchObject({ action: "job.run_manual", entity: "job", entity_id: BIRTH_YEAR_FIRST_JOB_ID });
    expect(log1[0].details).toEqual({ queued: [BIRTH_YEAR_FIRST_JOB_ID], requeued: [birthYearContinuationId("p-1")], count: 2, decision: "2026-11-25" });

    // En andra körning (en ny transaktion): jobbet finns och inget har misslyckats – inget ändras och ingen ny loggrad.
    await db.exec(readFileSync(FILE, "utf8"));
    expect((await db.query(jobsSql)).rows).toEqual(jobs);
    expect((await db.query("select id from public.audit_log where id like 'log-fodelsear-2026-11-%'")).rows).toHaveLength(1);

    // Jobbet har körts och misslyckats: en tredje körning lägger tillbaka det – och loggar det.
    await db.exec(`update public.jobs set status = 'failed', attempts = 5, last_error = 'Fel' where id = '${BIRTH_YEAR_FIRST_JOB_ID}'`);
    await db.exec(readFileSync(FILE, "utf8"));
    expect((await db.query<{ status: string }>(`select status from public.jobs where id = '${BIRTH_YEAR_FIRST_JOB_ID}'`)).rows).toEqual([{ status: "queued" }]);
    expect((await db.query("select id from public.audit_log where id like 'log-fodelsear-2026-11-%'")).rows).toHaveLength(2);
  });
});
