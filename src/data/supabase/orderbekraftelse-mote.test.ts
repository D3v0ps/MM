// Orderbekräftelsen står kvar när bara mötet flyttas efter att deltagaren inte kom (Karims beslut 2026-11-27): servern fryser den
// levererade orderbekräftelsen (keepConfirmation i src/features/arenden/handlers.ts, ctx.system) och lägger till mötets datum och
// tid i en ögonblicksbild som frystes före beslutet. Här i databasen (alla migrationer och testdatat): service role får skriva
// ögonblicksbilden på en levererad, redan fryst rapport (triggern reports_protect_columns från 0014 gäller bara inloggade) –
// kommunen får det aldrig. Bara påhittade uppgifter.
// Kör: npx vitest run src/data/supabase/orderbekraftelse-mote.test.ts
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { authUserIdFor } from "../../../scripts/db/seed-sql";
import { asUser, attempt, createMigratedDatabase, loadSeed } from "./pglite";

const CASE = "case-270043";
const MEETING = "2027-01-29T14:00";
let db: PGlite;
let reportId = "";

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
  const r = await db.query<{ id: string }>("select id from public.reports where case_id = $1 and kind = 'order_confirmation' and status = 'delivered' order by version desc limit 1", [CASE]);
  reportId = r.rows[0].id;
  // Fryst före beslutet: modellen utan mötets datum och tid.
  await db.query("update public.reports set snapshot = $1 where id = $2", [
    JSON.stringify({ reportId, takenAt: "2027-01-30T10:00", deliveredAt: "2027-01-28T10:40", model: { kind: "order_confirmation", caseId: CASE, firstMeeting: "Fredag 29 januari 2027 klockan 14.00, Alby" } }),
    reportId,
  ]);
}, 120_000);

const withMeeting = () => JSON.stringify({
  reportId, takenAt: "2027-01-30T10:00", deliveredAt: "2027-01-28T10:40",
  model: { kind: "order_confirmation", caseId: CASE, firstMeeting: "Fredag 29 januari 2027 klockan 14.00, Alby", firstMeetingAt: MEETING },
});
const update = (tx: Parameters<Parameters<typeof asUser>[2]>[0]) => attempt(tx, "update public.reports set snapshot = $1::jsonb where id = $2", [withMeeting(), reportId], { keep: true });

describe("orderbekräftelsens ögonblicksbild får mötets tid – av servern, aldrig av kommunen", () => {
  it("testdatat: BOT-27-0043 har en levererad orderbekräftelse", () => {
    expect(reportId).not.toBe("");
  });

  it("service role skriver ögonblicksbilden på den levererade, frysta rapporten", async () => {
    const got = await asUser(db, null, async (tx) => {
      const res = await update(tx);
      const after = await tx.query<{ at: string | null }>("select snapshot->'model'->>'firstMeetingAt' as at from public.reports where id = $1", [reportId]);
      return { res, at: after.rows[0].at };
    }, { role: "service_role" });
    expect(got).toEqual({ res: { ok: true, rows: 1 }, at: MEETING });
  });

  it("kommunens handläggare (mottagaren) nekas – bara kvittensen får ändras (0014)", async () => {
    const res = await asUser(db, authUserIdFor("k-omar"), (tx) => update(tx));
    expect(res.ok && res.rows > 0).toBe(false);
  });
});

// Självregistreringen (linkCasesToProfile i src/features/session/self-register.ts, granskningen 2026-11-30): en handläggare som
// beställde med mejl innan hen hade konto fick orderbekräftelsen levererad till ingen. När kontot skapas kopplar servern ärendet
// och lägger till kontot som mottagare – då läser handläggaren orderbekräftelsen (reports_select läser delivered_to) och portalen
// visar mötet ur den. Påhittat läge: BOT-27-0043 beställd av k-linda, orderbekräftelsen levererad till ingen.
describe("självregistreringen: servern gör handläggaren till mottagare av orderbekräftelsen – då läser hen den", () => {
  const LINDA = "k-linda";
  const seen = (tx: Parameters<Parameters<typeof asUser>[2]>[0]) =>
    tx.query<{ id: string }>("select id from public.reports where id = $1", [reportId]).then((r) => r.rows.length);
  const append = (tx: Parameters<Parameters<typeof asUser>[2]>[0], keep = false) =>
    attempt(tx, "update public.reports set delivered_to = array_append(delivered_to, $1) where id = $2", [LINDA, reportId], { keep });

  beforeAll(async () => {
    await db.query("update public.cases set referrer_id = $1 where id = $2", [LINDA, CASE]);
    await db.query("update public.reports set delivered_to = '{}' where id = $1", [reportId]);
  });

  it("utan mottagare: handläggaren ser ärendet men inte orderbekräftelsen", async () => {
    const got = await asUser(db, authUserIdFor(LINDA), async (tx) => ({
      cases: (await tx.query("select id from public.cases_public where id = $1", [CASE])).rows.length,
      reports: await seen(tx),
    }));
    expect(got).toEqual({ cases: 1, reports: 0 });
  });

  it("service role lägger till kontot i delivered_to på den levererade orderbekräftelsen – sedan läser handläggaren den", async () => {
    const got = await asUser(db, null, async (tx) => {
      const res = await append(tx, true);
      await tx.exec("reset role");
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: authUserIdFor(LINDA), role: "authenticated" })]);
      await tx.exec("set local role authenticated");
      return { res, reports: await seen(tx) };
    }, { role: "service_role" });
    expect(got).toEqual({ res: { ok: true, rows: 1 }, reports: 1 });
  });

  it("handläggaren kan inte lägga till sig själv som mottagare (raden är dold för hen tills servern gjort det)", async () => {
    const res = await asUser(db, authUserIdFor(LINDA), (tx) => append(tx));
    expect(res.ok && res.rows > 0).toBe(false);
  });
});
