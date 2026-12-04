// Migrationen 0057 (beställarrapporten godkänns bara av avtalsansvarig och lämnas bara när den är godkänd, granskningen 2026-12-03)
// på data från före migrationen. Kör migrationerna före 0057, läser in testdatat och kör sedan 0057 och eventuella senare
// migrationer – samma ordning som i driften. Bevisar att samordnaren före migrationen kunde registrera ett utkast som lämnat och
// godkänna det själv direkt mot databasen, byta innehållet bakom avtalsansvarigs godkännande (egen ögonblicksbild, annan period,
// annat avtal), skriva över eller tömma ögonblicksbilden i en lämnad rapport och byta id på en godkänd eller lämnad rapport (då
// kände appen inte igen ögonblicksbilden, hasSnapshot, och frysningen skrev över den), att det stoppas efter, att det appen gör
// fortfarande går (avtalsansvarig godkänner i eget namn, samordnaren lämnar en godkänd rapport, rättelse, ersatt version,
// kvalitetsgranskning), att andra rapporter och service role inte påverkas, att inga rader eller policyer ändras, att
// kontrollfrågan i docs/DRIFT.md hittar en rapport som lämnats genom felet och att en andra körning inte ändrar något.
// Bara påhittade uppgifter. Kör: npx vitest run src/data/supabase/migration-0057.test.ts
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { authUserIdFor } from "../../../scripts/db/seed-sql";
import { allowed, asUser, attempt, loadSeedForExistingTables, migrationFiles, SUPABASE_STUB_SQL, type Attempt, type Tx } from "./pglite";

const MIGRATION = "0057_bestallarrapport_godkannande.sql";
/** Beställarrapporten för januari 2027 (utkast) och december 2026 (lämnad, godkänd av Johan). */
const CS_JAN = "rep-16699";
const CS_DEC = "rep-16698";
const AT = "2027-02-01T09:30";
/** En påhittad ögonblicksbild – det samordnaren kunde lämna i stället för det avtalsansvarig godkände. */
const FORGED = (id: string) =>
  `'{"reportId": "${id}", "takenAt": "${AT}", "deliveredAt": "${AT}", "model": {"kind": "customer_summary", "summary": "Påhittad."}}'::jsonb`;
/** Kontrollfrågan i docs/DRIFT.md: lämnade beställarrapporter vars godkännare inte är avtalsansvarig i avtalet. */
const DRIFT_CHECK =
  "select r.id, r.approved_by, r.approved_at, r.delivered_at from public.reports r where r.kind = 'customer_summary' and r.status in ('delivered','opened') and (r.approved_by is null or r.approved_at = r.delivered_at or not exists (select 1 from public.memberships m where m.user_id = r.approved_by and m.contract_id = r.contract_id and m.role = 'avtalsansvarig'))";
/** Ett andra avtal där samordnaren också är med (som postgres) – member_in prövar bara den nya raden. */
const SECOND_CONTRACT = `insert into public.contracts select (jsonb_populate_record(null::public.contracts, to_jsonb(c) || '{"id": "c-x", "contract_number": "332026999", "intake_coach_id": null}'::jsonb)).* from public.contracts c where c.id = 'c-bot';
  insert into public.memberships (id, user_id, contract_id, role) values ('u-sara:c-x', 'u-sara', 'c-x', 'samordnare'), ('u-johan:c-x', 'u-johan', 'c-x', 'avtalsansvarig');`;

let db: PGlite;
let failure: string | null = null;
type Row = { id: string; kind: string; status: string; approved_by: string | null; delivered_at: string | null; summary: string | null };
const reports = async (): Promise<Row[]> =>
  (await db.query<Row>("select id, kind, status, approved_by, delivered_at::text, summary from public.reports order by id")).rows;
const reportPolicies = async () =>
  (await db.query("select policyname, cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'reports' order by policyname")).rows;
/** Som en testperson (rollen authenticated, rullas tillbaka): satserna i tur och ordning, varje sats som en Attempt. */
const as = (userId: string, ...sqls: string[]) =>
  asUser(db, authUserIdFor(userId), async (tx: Tx) => {
    const out: Attempt[] = [];
    for (const sql of sqls) out.push(await attempt(tx, sql, [], { keep: true }));
    return out;
  });
const sara = (...sqls: string[]) => as("u-sara", ...sqls);
const johan = (...sqls: string[]) => as("u-johan", ...sqls);
/** true = satsen gick och träffade en rad. */
const ok = (xs: Attempt[]) => xs.map(allowed);

const deliver = (id: string) => `update public.reports set status = 'delivered', delivered_at = '${AT}', delivered_to = '{}' where id = '${id}'`;
const approveAs = (id: string, by: string) => `update public.reports set status = 'approved', approved_by = '${by}', approved_at = '${AT}' where id = '${id}'`;
const setSummary = (id: string) => `update public.reports set summary = 'Ändrad sammanfattning.', summary_ai_used = false where id = '${id}'`;
const forge = (id: string) => `update public.reports set snapshot = ${FORGED(id)} where id = '${id}'`;
const wipe = (id: string) => `update public.reports set snapshot = null where id = '${id}'`;
const toFebruary = (id: string) => `update public.reports set month = '2027-02', period_start = '2027-02-01', period_end = '2027-02-28' where id = '${id}'`;
const toStatus = (id: string, status: string) => `update public.reports set status = '${status}' where id = '${id}'`;
/** Rapportens id byts – ögonblicksbildens reportId pekar då inte längre på rapporten (hasSnapshot i model.ts). */
const newId = (id: string) => `update public.reports set id = '${id}-x' where id = '${id}'`;
/** Triggerns fel när vilken rapport det är ändras (42501, med triggerns text – inte en policy). */
const FIXED_REFUSED = expect.objectContaining({ ok: false, code: "42501", message: expect.stringContaining("Beställarrapportens id, avtal, period och version") });
/** Godkänd av avtalsansvarig (Johan) med hans sammanfattning. */
const APPROVED = `update public.reports set status = 'approved', approved_by = 'u-johan', approved_at = '${AT}', summary = 'Godkänd.' where id = '${CS_JAN}'`;
/** Den lämnade rapporten med sin ögonblicksbild (frysningen är ett systemsteg). */
const FROZEN = `update public.reports set snapshot = '{"reportId": "${CS_DEC}", "takenAt": "2027-01-12T10:05", "deliveredAt": "2027-01-12T10:05", "model": {"kind": "customer_summary", "summary": "Lämnad."}}'::jsonb where id = '${CS_DEC}'`;
/** Som en testperson i en transaktion där rapporterna först fått läget i setup (som postgres). */
const after = (userId: string, setup: string, ...sqls: string[]) =>
  asUser(db, authUserIdFor(userId), async (tx: Tx) => {
    const out: Attempt[] = [];
    for (const sql of sqls) out.push(await attempt(tx, sql, [], { keep: true }));
    return out;
  }, { before: async (tx: Tx) => void (await tx.exec(setup)) });
/** Kontrollfrågan i en transaktion (rullas tillbaka) där rapporterna först fått läget i setup. */
const driftCheck = (setup?: string) =>
  asUser(db, null, async (tx: Tx) => (await tx.query<{ id: string }>(DRIFT_CHECK)).rows.map((x) => x.id), {
    role: "service_role",
    ...(setup ? { before: async (tx: Tx) => void (await tx.exec(setup)) } : {}),
  });

let before: Row[] = [];
let policiesBefore: unknown[] = [];
let gapBefore: boolean[] = [];
let contentGapBefore: boolean[][] = [];
let idGapBefore: boolean[][] = [];
let driftBefore: string[][] = [];

beforeAll(async () => {
  const files = migrationFiles();
  const at = files.findIndex((f) => f.endsWith(MIGRATION));
  expect(at).toBeGreaterThan(0);
  db = new PGlite();
  await db.waitReady;
  await db.exec(SUPABASE_STUB_SQL);
  for (const f of files.slice(0, at)) await db.exec(readFileSync(f, "utf8"));
  await loadSeedForExistingTables(db);
  before = await reports();
  policiesBefore = await reportPolicies();
  // Luckan före 0057: samordnaren registrerar utkastet som lämnat, respektive godkänner det i avtalsansvarigs namn.
  gapBefore = [ok(await sara(deliver(CS_JAN)))[0], ok(await sara(approveAs(CS_JAN, "u-johan")))[0], ok(await sara(approveAs(CS_JAN, "u-sara"), deliver(CS_JAN))).every(Boolean)];
  // Innehållet bakom avtalsansvarigs godkännande: egen ögonblicksbild, en annan månad respektive ett annat avtal, sedan lämnad –
  // och i den lämnade rapporten en ny ögonblicksbild, en tömd och statusen tillbaka till granskad.
  contentGapBefore = [
    ok(await after("u-sara", APPROVED, forge(CS_JAN), deliver(CS_JAN))),
    ok(await after("u-sara", APPROVED, toFebruary(CS_JAN), deliver(CS_JAN))),
    ok(await after("u-sara", `${APPROVED}; ${SECOND_CONTRACT}`, `update public.reports set contract_id = 'c-x' where id = '${CS_JAN}'`, deliver(CS_JAN))),
    ok(await after("u-sara", FROZEN, forge(CS_DEC))),
    ok(await after("u-sara", FROZEN, wipe(CS_DEC))),
    ok(await after("u-sara", FROZEN, toStatus(CS_DEC, "reviewed"), wipe(CS_DEC))),
  ];
  // Ett nytt id på den lämnade respektive den godkända rapporten – en sats per transaktion (efter bytet träffar det gamla id:t inget).
  idGapBefore = [ok(await after("u-sara", FROZEN, newId(CS_DEC))), ok(await after("u-sara", APPROVED, newId(CS_JAN)))];
  // Kontrollfrågan: tom för testdatat, och hittar en rapport som lämnats genom felet (reportDeliver gjorde samordnaren till
  // godkännare, med godkännandet samtidigt som leveransen).
  driftBefore = [
    await driftCheck(),
    await driftCheck(`update public.reports set status = 'delivered', approved_by = 'u-sara', approved_at = '${AT}', delivered_at = '${AT}' where id = '${CS_JAN}'`),
  ];
  try {
    for (const f of files.slice(at)) await db.exec(readFileSync(f, "utf8"));
  } catch (e) {
    failure = (e as Error).message;
  }
}, 120_000);

describe(`migrationen ${MIGRATION}`, () => {
  it("går igenom – och före migrationen kunde samordnaren lämna och godkänna beställarrapporten direkt mot databasen", () => {
    expect(failure).toBeNull();
    expect(gapBefore).toEqual([true, true, true]);
    expect(before.find((x) => x.id === CS_JAN)).toMatchObject({ kind: "customer_summary", status: "draft", approved_by: null, delivered_at: null });
  });

  it("efter: samordnaren lämnar aldrig ett utkast eller en granskad rapport, och godkänner aldrig – i eget eller någon annans namn", async () => {
    expect(ok(await sara(deliver(CS_JAN)))).toEqual([false]);
    expect(ok(await sara(approveAs(CS_JAN, "u-johan")))).toEqual([false]);
    expect(ok(await sara(approveAs(CS_JAN, "u-sara")))).toEqual([false]);
    expect(ok(await sara(`update public.reports set status = 'reviewed' where id = '${CS_JAN}'`, deliver(CS_JAN)))).toEqual([true, false]);
    expect(ok(await sara(`update public.reports set delivered_at = '${AT}' where id = '${CS_JAN}'`))).toEqual([false]);
    // Felkoden är behörighet saknas (42501), som policyerna.
    expect((await sara(deliver(CS_JAN)))[0]).toMatchObject({ ok: false, code: "42501" });
  });

  it("efter: avtalsansvarig godkänner i eget namn – samordnaren lämnar sedan rapporten men byter aldrig den godkända sammanfattningen", async () => {
    expect(ok(await johan(approveAs(CS_JAN, "u-sara")))).toEqual([false]);
    expect(ok(await johan(`update public.reports set status = 'approved' where id = '${CS_JAN}'`))).toEqual([false]);
    expect(ok(await johan(setSummary(CS_JAN), approveAs(CS_JAN, "u-johan"), deliver(CS_JAN)))).toEqual([true, true, true]);
    // Samordnaren i samma transaktion efter avtalsansvarigs godkännande (godkänt som postgres först).
    const approved = await asUser(db, authUserIdFor("u-sara"), async (tx) => [
      await attempt(tx, setSummary(CS_JAN), [], { keep: true }),
      await attempt(tx, deliver(CS_JAN), [], { keep: true }),
    ], { before: async (tx) => void (await tx.query(`update public.reports set status = 'approved', approved_by = 'u-johan', approved_at = '${AT}', summary = 'Godkänd.' where id = '${CS_JAN}'`)) });
    expect(ok(approved)).toEqual([false, true]);
  });

  it("efter: en lämnad rapport godkänns inte igen; en ny rad är ett utkast; slaget ändras aldrig till eller från beställarrapport", async () => {
    expect(ok(await johan(approveAs(CS_DEC, "u-johan")))).toEqual([false]);
    const copy = (status: string, approvedBy: string | null) =>
      `insert into public.reports (id, contract_id, kind, month, period_start, period_end, status, version, approved_by, approved_at, delivered_to, summary_ai_used, previous_id, superseded, provisional_due)
       values ('rep-x-kopia', 'c-bot', 'customer_summary', '2026-12', '2026-12-01', '2026-12-31', '${status}', 2, ${approvedBy ? `'${approvedBy}', '${AT}'` : "null, null"}, '{}', false, '${CS_DEC}', false, false)`;
    expect(ok(await sara(copy("delivered", "u-johan")))).toEqual([false]);
    expect(ok(await sara(copy("approved", "u-johan")))).toEqual([false]);
    expect(ok(await sara(copy("draft", null)))).toEqual([true]);
    const weekly = before.find((x) => x.kind === "weekly_attendance" && x.status === "draft")?.id ?? before.find((x) => x.kind === "weekly_attendance")!.id;
    expect(ok(await sara(`update public.reports set kind = 'weekly_attendance' where id = '${CS_JAN}'`))).toEqual([false]);
    expect(ok(await sara(`update public.reports set kind = 'customer_summary' where id = '${weekly}'`))).toEqual([false]);
  });

  it("efter: samordnaren byter aldrig innehållet bakom avtalsansvarigs godkännande – egen ögonblicksbild, annan period eller annat avtal", async () => {
    expect(contentGapBefore.slice(0, 3)).toEqual([[true, true], [true, true], [true, true]]);
    // Ögonblicksbilden respektive perioden stoppas (42501); leveransen av den godkända rapporten som den är går.
    const forged = await after("u-sara", APPROVED, forge(CS_JAN), deliver(CS_JAN));
    expect(forged[0]).toMatchObject({ ok: false, code: "42501" });
    expect(ok(forged)).toEqual([false, true]);
    const moved = await after("u-sara", APPROVED, toFebruary(CS_JAN), deliver(CS_JAN));
    expect(moved[0]).toMatchObject({ ok: false, code: "42501" });
    expect(ok(moved)).toEqual([false, true]);
    const otherContract = await after("u-sara", `${APPROVED}; ${SECOND_CONTRACT}`, `update public.reports set contract_id = 'c-x' where id = '${CS_JAN}'`);
    expect(otherContract).toEqual([expect.objectContaining({ ok: false, code: "42501" })]);
    // Vilken rapport det är ändras aldrig – inte heller i ett utkast och inte av avtalsansvarig.
    for (const sql of [
      toFebruary(CS_JAN),
      `update public.reports set period_end = '2027-01-15' where id = '${CS_JAN}'`,
      `update public.reports set case_id = (select id from public.cases order by id limit 1) where id = '${CS_JAN}'`,
      `update public.reports set version = 2 where id = '${CS_JAN}'`,
      `update public.reports set previous_id = '${CS_DEC}' where id = '${CS_JAN}'`,
      newId(CS_JAN),
    ]) {
      expect(await sara(sql)).toEqual([FIXED_REFUSED]);
      expect(await johan(sql)).toEqual([FIXED_REFUSED]);
    }
    // Ögonblicksbilden skrivs bara av systemsteget när rapporten lämnas – inte heller avtalsansvarig skriver den i ett utkast.
    expect(await sara(forge(CS_JAN))).toEqual([expect.objectContaining({ ok: false, code: "42501" })]);
    expect(await johan(forge(CS_JAN))).toEqual([expect.objectContaining({ ok: false, code: "42501" })]);
  });

  it("efter: en lämnad eller godkänd rapport byter aldrig id – ögonblicksbilden och godkännandet hör alltid till rapporten", async () => {
    // Före 0057 gick det: samordnaren gav den lämnade och den godkända rapporten ett nytt id.
    expect(idGapBefore).toEqual([[true], [true]]);
    for (const who of ["u-sara", "u-johan"]) {
      expect(await after(who, FROZEN, newId(CS_DEC))).toEqual([FIXED_REFUSED]);
      expect(await after(who, APPROVED, newId(CS_JAN))).toEqual([FIXED_REFUSED]);
    }
    // Rapporten ligger kvar under sitt id med sin ögonblicksbild, och leveransen av den godkända rapporten som den är går.
    const kept = await asUser(db, authUserIdFor("u-sara"), async (tx: Tx) => {
      const out = [await attempt(tx, newId(CS_DEC), [], { keep: true }), await attempt(tx, newId(CS_JAN), [], { keep: true }), await attempt(tx, deliver(CS_JAN), [], { keep: true })];
      const ids = (await tx.query<{ id: string; reportId: string | null }>(`select id, snapshot->>'reportId' as "reportId" from public.reports where id in ('${CS_DEC}', '${CS_JAN}', '${CS_DEC}-x', '${CS_JAN}-x') order by id`)).rows;
      return { out, ids };
    }, { before: async (tx: Tx) => void (await tx.exec(`${FROZEN}; ${APPROVED}`)) });
    expect(ok(kept.out)).toEqual([false, false, true]);
    expect(kept.ids).toEqual([{ id: CS_DEC, reportId: CS_DEC }, { id: CS_JAN, reportId: null }]);
  });

  it("efter: en lämnad rapports ögonblicksbild skrivs aldrig över eller töms, och en lämnad rapport förblir lämnad", async () => {
    expect(contentGapBefore.slice(3)).toEqual([[true], [true], [true, true]]);
    for (const who of ["u-sara", "u-johan"]) {
      expect(await after(who, FROZEN, forge(CS_DEC))).toEqual([expect.objectContaining({ ok: false, code: "42501" })]);
      expect(await after(who, FROZEN, wipe(CS_DEC))).toEqual([expect.objectContaining({ ok: false, code: "42501" })]);
      for (const status of ["reviewed", "draft", "approved"]) {
        expect(await after(who, FROZEN, toStatus(CS_DEC, status))).toEqual([expect.objectContaining({ ok: false, code: "42501" })]);
      }
    }
    expect(ok(await after("u-sara", FROZEN, toStatus(CS_DEC, "reviewed"), wipe(CS_DEC)))).toEqual([false, false]);
  });

  it("efter: det appen gör med en lämnad rapport går som förut – rättelse, rättelsens orsak, ersatt version och kvalitetsgranskning", async () => {
    const draft = (snapshot: string) =>
      `insert into public.reports (id, contract_id, kind, month, period_start, period_end, status, version, delivered_to, summary, summary_ai_used, previous_id, superseded, provisional_due, snapshot)
       values ('rep-x-ny', 'c-bot', 'customer_summary', '2026-12', '2026-12-01', '2026-12-31', 'draft', 2, '{}', 'Lämnad.', false, '${CS_DEC}', false, false, ${snapshot})`;
    // Rättelsen (rapporter.reportCorrect) är ett utkast utan ögonblicksbild; orsaken (rapporter.correctionNote) skrivs på det nya
    // utkastet, aldrig på den lämnade rapporten.
    expect(await sara(draft(FORGED("rep-x-ny")))).toEqual([expect.objectContaining({ ok: false, code: "42501" })]);
    expect(ok(await after("u-sara", FROZEN,
      draft("null"),
      `update public.reports set correction_pending = 'rep-x-ny' where id = '${CS_DEC}'`,
      `update public.reports set correction_reason = 'Fel siffra.', corrected_by = 'u-sara', corrected_at = '${AT}', quality_reviewed_by = null, quality_reviewed_at = null, snapshot = null where id = 'rep-x-ny'`,
      `update public.reports set superseded = true, superseded_at = '${AT}', superseded_by = 'rep-x-ny' where id = '${CS_DEC}'`,
      `update public.reports set quality_reviewed_by = 'u-sara', quality_reviewed_at = '${AT}' where id = '${CS_DEC}'`,
      `update public.reports set id = id where id = '${CS_JAN}'`,
    ))).toEqual([true, true, true, true, true, true]);
  });

  it("kontrollfrågan i docs/DRIFT.md hittar en beställarrapport som lämnats genom felet – och inget i testdatat", async () => {
    expect(readFileSync(new URL("../../../docs/DRIFT.md", import.meta.url), "utf8")).toContain(DRIFT_CHECK);
    expect(driftBefore).toEqual([[], [CS_JAN]]);
    expect(await driftCheck()).toEqual([]);
    // Godkänd av avtalsansvarig före leveransen: listas inte. Utan godkännare, eller med en godkännare som inte är avtalsansvarig: listas.
    expect(await driftCheck(`update public.reports set status = 'delivered', approved_by = 'u-johan', approved_at = '2027-02-01T09:00', delivered_at = '${AT}' where id = '${CS_JAN}'`)).toEqual([]);
    expect(await driftCheck(`update public.reports set approved_by = null where id = '${CS_DEC}'`)).toEqual([CS_DEC]);
    expect(await driftCheck(`update public.reports set approved_by = 'u-sara' where id = '${CS_DEC}'`)).toEqual([CS_DEC]);
  });

  it("efter: andra rapporter och service role påverkas inte", async () => {
    const monthly = before.find((x) => x.kind === "monthly" && x.status === "approved")!.id;
    const res = await asUser(db, null, (tx) => attempt(tx, deliver(CS_JAN)), { role: "service_role" });
    expect(allowed(res)).toBe(true);
    expect(ok(await sara(deliver(monthly)))).toEqual([true]);
  });

  it("inga rader ändras och policyerna på reports är oförändrade", async () => {
    expect(await reports()).toEqual(before);
    expect(await reportPolicies()).toEqual(policiesBefore);
  });

  it("en andra körning ändrar ingenting – en trigger, och lås- och tidsgränsen är återställda efteråt", async () => {
    const file = migrationFiles().find((f) => f.endsWith(MIGRATION))!;
    await db.exec(readFileSync(file, "utf8"));
    expect(await reports()).toEqual(before);
    const n = async (sql: string) => (await db.query<{ n: number }>(sql)).rows[0].n;
    expect(await n("select count(*)::int as n from pg_trigger where tgname = 'reports_customer_summary_guard'")).toBe(1);
    const setting = async (name: string) => (await db.query<{ v: string }>(`select current_setting('${name}') as v`)).rows[0].v;
    expect([await setting("lock_timeout"), await setting("statement_timeout")]).toEqual(["0", "0"]);
    expect(ok(await sara(deliver(CS_JAN)))).toEqual([false]);
  });
});
