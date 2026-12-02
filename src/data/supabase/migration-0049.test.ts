// Migrationen 0049 (ett byte av yrkesområde gäller från bytesmånaden, Karims beslut 2026-12-02) på data från före migrationen. Kör
// migrationerna före 0049, läser in testdatat som det såg ut före (seedBefore0049: Linneas byte med månaden efter, avtalet utan
// billing.areaChangeFrom), lägger till byten som i produktionen (fem i november och tre i december, med månaden efter – också
// 00.30 den 1 december och 23.59 den 30 november, och ett byte till ett yrkesområde som har stängts efteråt) och kör sedan 0049 –
// samma ordning som i driften. Bevisar att alla byten får sin bytesmånad, att varje ändrat byte får en rad i revisionsloggen med
// bara id:n, månaderna och beslutet, att en andra körning inte ändrar något, att kontrollen följer avtalets regel (bytesmånaden
// utan nyckeln och med change_month, månaden efter med next_month – samma som areaChangeFrom och effectiveMonthOf i appen), att
// omräkningen med next_month flyttar tillbaka, att inloggade fortfarande inte kan ändra ett byte och att lås- och tidsgränsen
// återställs. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/migration-0049.test.ts
import { readFileSync } from "node:fs";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { effectiveMonthOf } from "@/core/area-changes";
import { areaChangeFrom } from "@/core/config";
import { loadSeedForExistingTables, migrationFiles, seedBefore0049, SUPABASE_STUB_SQL } from "./pglite";

const MIGRATION = "0049_yrkesomrade_bytesmanaden.sql";
const migrationSql = () => readFileSync(migrationFiles().find((f) => f.endsWith(MIGRATION))!, "utf8");
/** Yrkesområdet som stängs efter bytet (inga andra byten i testet går dit). */
const CLOSED_AREA = "L";

/** Bytena som läggs till före migrationen: bytestid med tidszon och månaden efter (regeln före beslutet) → bytesmånaden. */
const FIXTURES: { at: string; before: string; after: string; closed?: boolean }[] = [
  { at: "2026-11-03T10:00:00+01:00", before: "2026-12", after: "2026-11" },
  { at: "2026-11-12T14:20:00+01:00", before: "2026-12", after: "2026-11" },
  { at: "2026-11-19T09:05:00+01:00", before: "2026-12", after: "2026-11", closed: true },
  { at: "2026-11-25T16:45:00+01:00", before: "2026-12", after: "2026-11" },
  // 23.59 den 30 november i Stockholm (22.59 UTC): november.
  { at: "2026-11-30T23:59:00+01:00", before: "2026-12", after: "2026-11" },
  // 00.30 den 1 december i Stockholm (23.30 den 30 november UTC): december.
  { at: "2026-12-01T00:30:00+01:00", before: "2027-01", after: "2026-12" },
  { at: "2026-12-01T11:00:00+01:00", before: "2027-01", after: "2026-12" },
  { at: "2026-12-02T08:40:00+01:00", before: "2027-01", after: "2026-12" },
];
const LINNEA = { id: "cac-seed-linnea", before: "2027-02", after: "2027-01" };

let db: PGlite;
let failure: string | null = null;
type Change = { id: string; case_id: string; contract_id: string; effective_month: string; local: string; seq: number };
const changes = async (q: PGlite | Transaction = db): Promise<Change[]> => (await q.query<Change>(
  `select id, case_id, contract_id, effective_month, seq, to_char(changed_at at time zone 'Europe/Stockholm', 'YYYY-MM-DD"T"HH24:MI') as local
     from public.case_area_changes order by id`,
)).rows;
type Log = { id: string; actor_id: string | null; action: string; entity: string; entity_id: string | null; contract_id: string | null; details: Record<string, unknown> };
const logs = async (q: PGlite | Transaction = db): Promise<Log[]> =>
  (await q.query<Log>("select id, actor_id, action, entity, entity_id, contract_id, details from public.audit_log where action = 'case.area_change_recomputed' order by id")).rows;
let fixtureIds: string[] = [];
let beforeRows: Change[] = [];

/** Kör satsen i en transaktion som rullas tillbaka: null = gick igenom, annars felkoden. */
const tryIn = (q: PGlite | Transaction, sql: string, params: unknown[] = []) =>
  q.query(`savepoint t`).then(() => q.query(sql, params)).then(
    async () => { await q.query("rollback to savepoint t"); return null; },
    async (e: { code?: string }) => { await q.query("rollback to savepoint t"); return e.code ?? "error"; },
  );
/** Avtalets regel i databasen (null = utan nyckeln). */
const setRule = (q: PGlite | Transaction, rule: string | null) =>
  q.query(rule === null
    ? "update public.contracts set config = config #- '{billing,areaChangeFrom}' where id = 'c-bot'"
    : "update public.contracts set config = jsonb_set(config, '{billing,areaChangeFrom}', to_jsonb($1::text)) where id = 'c-bot'", rule === null ? [] : [rule]);

beforeAll(async () => {
  const files = migrationFiles();
  const at = files.findIndex((f) => f.endsWith(MIGRATION));
  expect(at).toBeGreaterThan(0);
  db = new PGlite();
  await db.waitReady;
  await db.exec(SUPABASE_STUB_SQL);
  for (const f of files.slice(0, at)) await db.exec(readFileSync(f, "utf8"));
  await loadSeedForExistingTables(db, seedBefore0049());
  // Ärenden i avtalet utan byten, med ett yrkesområde; bytet går till ett annat aktivt yrkesområde (aldrig det som stängs, utom
  // för bytet som ska gå dit).
  const cases = (await db.query<{ id: string; area: string }>(
    `select c.id, c.primary_area_code as area from public.cases c
      where c.contract_id = 'c-bot' and c.primary_area_code is not null and c.primary_area_code <> '${CLOSED_AREA}'
        and not exists (select 1 from public.case_area_changes x where x.case_id = c.id)
      order by c.id limit ${FIXTURES.length}`,
  )).rows;
  expect(cases).toHaveLength(FIXTURES.length);
  const areas = (await db.query<{ code: string }>("select code from public.contract_areas where contract_id = 'c-bot' and active order by code")).rows.map((r) => r.code);
  fixtureIds = [];
  for (const [i, f] of FIXTURES.entries()) {
    const c = cases[i];
    const to = f.closed ? CLOSED_AREA : areas.find((a) => a !== c.area && a !== CLOSED_AREA)!;
    const id = `cac-0049-${i + 1}`;
    fixtureIds.push(id);
    await db.query(
      `insert into public.case_notes (id, contract_id, case_id, author_id, occurred_on, kind, audience, body, created_at, updated_at, removed_at, removed_by)
       values ($1, 'c-bot', $2, 'u-amira', ($3::timestamptz at time zone 'Europe/Stockholm')::date, 'other', 'team', 'Byte av yrkesområde: motivering.', $3::timestamptz, null, null, null)`,
      [`note-${id}`, c.id, f.at],
    );
    await db.query(
      `insert into public.case_area_changes (id, contract_id, case_id, from_area, to_area, effective_month, changed_by, changed_at, note_id, seq, from_track, to_track, from_secondary_area)
       values ($1, 'c-bot', $2, $3, $4, $5, 'u-amira', $6::timestamptz, $7, 1, '', '', null)`,
      [id, c.id, c.area, to, f.before, f.at, `note-${id}`],
    );
  }
  // Yrkesområdet stängs efter bytet – omräkningen ska ändå gå igenom.
  await db.query(`update public.contract_areas set active = false where contract_id = 'c-bot' and code = '${CLOSED_AREA}'`);
  beforeRows = await changes();
  try {
    for (const f of files.slice(at)) await db.exec(readFileSync(f, "utf8"));
  } catch (e) {
    failure = (e as Error).message;
  }
}, 120_000);

describe(`migrationen ${MIGRATION}`, () => {
  it("går igenom – före migrationen hade alla byten månaden efter, och avtalet saknar nyckeln (som produktionen)", async () => {
    expect(failure).toBeNull();
    expect(beforeRows.find((x) => x.id === LINNEA.id)?.effective_month).toBe(LINNEA.before);
    expect(fixtureIds.map((id) => beforeRows.find((x) => x.id === id)?.effective_month)).toEqual(FIXTURES.map((f) => f.before));
    const key = (await db.query<{ v: unknown }>("select config #> '{billing,areaChangeFrom}' as v from public.contracts where id = 'c-bot'")).rows[0].v;
    expect(key).toBeNull();
  });

  it("alla byten får bytesmånaden (Stockholmstid) – också 23.59 den 30 november och 00.30 den 1 december och bytet till ett stängt yrkesområde", async () => {
    const rows = await changes();
    expect(rows.find((x) => x.id === LINNEA.id)?.effective_month).toBe(LINNEA.after);
    expect(fixtureIds.map((id) => rows.find((x) => x.id === id)?.effective_month)).toEqual(FIXTURES.map((f) => f.after));
    // Samma månad som appen räknar (effectiveMonthOf med avtalets regel – utan nyckeln bytesmånaden).
    const rule = areaChangeFrom((await db.query<{ config: unknown }>("select config from public.contracts where id = 'c-bot'")).rows[0].config);
    expect(rule).toBe("change_month");
    for (const x of rows) expect(x.effective_month, x.id).toBe(effectiveMonthOf(x.local, rule));
    // Inget annat i bytena ändras.
    const strip = (xs: Change[]) => xs.map(({ effective_month: _m, ...rest }) => { void _m; return rest; });
    expect(strip(rows)).toEqual(strip(beforeRows));
  });

  it("en rad i revisionsloggen per ändrat byte: bara id:n, månaderna och beslutet", async () => {
    const rows = await logs();
    expect(rows).toHaveLength(FIXTURES.length + 1);
    const all = [...FIXTURES.map((f, i) => ({ id: fixtureIds[i], ...f })), { ...LINNEA }];
    const cur = await changes();
    for (const x of all) {
      const change = cur.find((c) => c.id === x.id)!;
      const log = rows.find((l) => l.details.changeId === x.id);
      expect(log, x.id).toMatchObject({ actor_id: "system", action: "case.area_change_recomputed", entity: "case", entity_id: change.case_id, contract_id: "c-bot" });
      expect(log!.details).toEqual({
        caseId: change.case_id, changeId: x.id, seq: change.seq, previousEffectiveMonth: x.before, effectiveMonth: x.after, decision: "Karim 2026-12-02",
      });
      expect(log!.id.startsWith(`log-0049-${x.id}-`), log!.id).toBe(true);
    }
  });

  it("en andra körning ändrar ingenting och skriver inget i revisionsloggen – lås- och tidsgränsen är återställda", async () => {
    const [rows, logRows] = [await changes(), await logs()];
    await db.exec(migrationSql());
    expect(await changes()).toEqual(rows);
    expect(await logs()).toEqual(logRows);
    const triggers = (await db.query<{ n: number }>("select count(*)::int as n from pg_trigger where tgname = 'case_area_changes_check' and not tgisinternal")).rows[0].n;
    expect(triggers).toBe(1);
    const setting = async (name: string) => (await db.query<{ v: string }>(`select current_setting('${name}') as v`)).rows[0].v;
    expect([await setting("lock_timeout"), await setting("statement_timeout")]).toEqual(["0", "0"]);
  });

  it("mm.area_change_effective_month: samma regel som areaChangeFrom och effectiveMonthOf – oberoende av sessionens tidszon", async () => {
    await db.transaction(async (tx) => {
      await tx.exec("set local timezone to 'UTC'");
      const month = async (at: string) => (await tx.query<{ m: string }>("select mm.area_change_effective_month('c-bot', $1::timestamptz) as m", [at])).rows[0].m;
      const cases: [string | null, string, string][] = [
        [null, "2026-12-01T00:30:00+01:00", "2026-12"], [null, "2026-11-30T23:59:00+01:00", "2026-11"], [null, "2026-12-31T23:59:00+01:00", "2026-12"],
        ["change_month", "2026-12-01T00:30:00+01:00", "2026-12"], ["change_month", "2026-11-30T23:59:00+01:00", "2026-11"],
        ["next_month", "2026-12-01T00:30:00+01:00", "2027-01"], ["next_month", "2026-11-30T23:59:00+01:00", "2026-12"], ["next_month", "2026-12-31T23:59:00+01:00", "2027-01"],
        // Ett okänt värde: bytesmånaden, som appen.
        ["annat", "2026-12-01T00:30:00+01:00", "2026-12"],
      ];
      for (const [rule, at, want] of cases) {
        await setRule(tx, rule);
        const local = (await tx.query<{ l: string }>(`select to_char($1::timestamptz at time zone 'Europe/Stockholm', 'YYYY-MM-DD"T"HH24:MI') as l`, [at])).rows[0].l;
        const cfg = (await tx.query<{ config: unknown }>("select config from public.contracts where id = 'c-bot'")).rows[0].config;
        expect({ db: await month(at), app: effectiveMonthOf(local, areaChangeFrom(cfg)) }, `${rule} ${at}`).toEqual({ db: want, app: want });
      }
      await tx.rollback();
    });
  });

  it("kontrollen följer avtalets regel för nya byten: utan nyckeln och med change_month bytesmånaden, med next_month månaden efter – också för servern", async () => {
    const c = (await db.query<{ id: string; area: string }>(
      `select c.id, c.primary_area_code as area from public.cases c where c.contract_id = 'c-bot' and c.primary_area_code is not null and c.primary_area_code <> '${CLOSED_AREA}'
          and not exists (select 1 from public.case_area_changes x where x.case_id = c.id) order by c.id limit 1`,
    )).rows[0];
    const to = c.area === "C" ? "D" : "C";
    const insert = (tx: Transaction, month: string) => tryIn(tx,
      `insert into public.case_area_changes (id, contract_id, case_id, from_area, to_area, effective_month, changed_by, changed_at, note_id, seq, from_track, to_track, from_secondary_area)
       values ('cac-ny', 'c-bot', $1, $2, $3, $4, 'u-amira', '2026-12-01T00:30:00+01:00'::timestamptz, 'note-cac-ny', 1, '', '', null)`, [c.id, c.area, to, month]);
    const results: Record<string, Record<string, string | null>> = {};
    await db.transaction(async (tx) => {
      await tx.query(`insert into public.case_notes (id, contract_id, case_id, author_id, occurred_on, kind, audience, body, created_at, updated_at, removed_at, removed_by)
        values ('note-cac-ny', 'c-bot', $1, 'u-amira', '2026-12-01', 'other', 'team', 'Byte av yrkesområde: motivering.', '2026-12-01T00:30:00+01:00', null, null, null)`, [c.id]);
      for (const rule of [null, "change_month", "next_month"] as const) {
        await setRule(tx, rule);
        results[String(rule)] = { "2026-11": await insert(tx, "2026-11"), "2026-12": await insert(tx, "2026-12"), "2027-01": await insert(tx, "2027-01") };
      }
      // Som servern (service role) – samma kontroll.
      await tx.exec("set local role service_role");
      await setRule(tx, "next_month");
      results.service = { "2026-12": await insert(tx, "2026-12"), "2027-01": await insert(tx, "2027-01") };
      await tx.rollback();
    });
    expect(results).toEqual({
      null: { "2026-11": "23514", "2026-12": null, "2027-01": "23514" },
      change_month: { "2026-11": "23514", "2026-12": null, "2027-01": "23514" },
      next_month: { "2026-11": "23514", "2026-12": "23514", "2027-01": null },
      // Servern läser avtalet med regeln next_month från förra steget (samma transaktion).
      service: { "2026-12": "23514", "2027-01": null },
    });
  });

  it("med next_month flyttar en ny körning tillbaka till månaden efter – och loggar det; ett stängt yrkesområde stoppar aldrig omräkningen men fortfarande ett nytt byte dit", async () => {
    await db.transaction(async (tx) => {
      await setRule(tx, "next_month");
      await tx.exec(migrationSql());
      const rows = await changes(tx);
      expect(fixtureIds.map((id) => rows.find((x) => x.id === id)?.effective_month)).toEqual(FIXTURES.map((f) => f.before));
      expect(rows.find((x) => x.id === LINNEA.id)?.effective_month).toBe(LINNEA.before);
      const back = (await logs(tx)).filter((l) => l.details.previousEffectiveMonth === LINNEA.after && l.details.changeId === LINNEA.id);
      expect(back.map((l) => l.details.effectiveMonth)).toEqual([LINNEA.before]);
      // Ett byte till det stängda yrkesområdet: nekas när to_area ändras, men månaden kan räknas om (ovan).
      const closed = fixtureIds[FIXTURES.findIndex((f) => f.closed)];
      expect(await tryIn(tx, `update public.case_area_changes set to_area = '${CLOSED_AREA}' where id = $1`, [fixtureIds[0]])).toBe("23514");
      expect(await tryIn(tx, "update public.case_area_changes set effective_month = '2030-01' where id = $1", [closed])).toBe("23514");
      await tx.rollback();
    });
  });

  it("ingen spärr är försvagad: inloggade har ingen update- eller delete-rättighet och ingen sådan policy på bytena", async () => {
    const priv = (await db.query<{ u: boolean; d: boolean }>(
      "select has_table_privilege('authenticated', 'public.case_area_changes', 'UPDATE') as u, has_table_privilege('authenticated', 'public.case_area_changes', 'DELETE') as d",
    )).rows[0];
    expect(priv).toEqual({ u: false, d: false });
    const policies = (await db.query<{ cmd: string }>("select cmd from pg_policies where schemaname = 'public' and tablename = 'case_area_changes' order by cmd")).rows.map((r) => r.cmd);
    expect(policies).toEqual(["INSERT", "SELECT"]);
    await db.transaction(async (tx) => {
      await tx.exec("set local role authenticated");
      expect(await tryIn(tx, "update public.case_area_changes set effective_month = '2027-02' where id = $1", [LINNEA.id])).toBe("42501");
      await tx.rollback();
    });
    // Revisionsloggen är fortfarande append-only.
    await db.transaction(async (tx) => {
      expect(await tryIn(tx, "update public.audit_log set details = '{}'::jsonb where action = 'case.area_change_recomputed'")).toBe("42501");
      await tx.rollback();
    });
  });
});
