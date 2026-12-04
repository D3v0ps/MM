// Det automatiska godkännandet av månadsbedömningen (Karims beslut 2026-12-03) mot riktiga migrationer och testdatat (PGlite,
// supabase/seed.sql) – som service role, precis som jobbkörningen i drift: steget i rapportjobbet (ensureAutoApprovals) via
// appRepo(postgrestClient(tx)), samma SupabaseRepo som produktionen (jsonb, updateIf, timestamptz). Bevisar mot Postgres:
//   * godkänt med decided_by 'system' (text, ingen främmande nyckel), tiden i Stockholm, versionen + 1 – planen godkänd och rapporten
//     granskad
//   * först när samma version stått orörd en timme (granskningen 2026-12-03): den första körningen skriver bara revisionsloggens rad
//     assessment.auto_approve_seen (id:n och versionen), en senare godkänner – raden läses tillbaka ur audit_log
//   * versionsvakten i databasen: en samtidig sparning av coachen gör att inget skrivs; en senare körning godkänner
//   * uppgiften till huvudcoachen (tasks, kind assessment_held) – och RLS: mottagaren ser den, kommunens handläggare inte
//   * revisionsloggen bara med id:n och koder; idempotent
//   * månadens underlag läses ur databasen (granskningen 2026-12-03): en AI-nivå vars anteckning ändras stoppas (evidence), och ett
//     datum som är en antecknings dag är en hänvisning (source_refs)
// Bara påhittade uppgifter. Kör: npx vitest run src/server/jobs/auto-approve-db.test.ts
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import type { Ctx } from "@/api/server";
import { autoArea } from "@/core/monthly-prefill";
import { BOTKYRKA_CONFIG } from "@/core/config";
import { appRepo } from "@/data/supabase";
import { asUser, createMigratedDatabase, loadSeed, postgrestClient, type Tx } from "@/data/supabase/pglite";
import { TEST_PNR_CRYPTO } from "@/data/seed/pnr";
import type { AppRepo, TableName } from "@/data/schema";
import { MESSAGING_OFF } from "@/features/_shared/messaging-port";
import { ensureAutoApprovals } from "@/features/coach/auto-approve";
import { authUserIdFor } from "../../../scripts/db/seed-sql";
import type { JobRow } from "../notify/types";
import { JOB_HANDLERS, type JobDeps } from "./registry";
import { REPORT_SCHEDULE_JOB } from "./reports";
import { jobCtx } from "./system-ctx";

const NOW = "2027-02-03T00:05";
/** En timme efter NOW: samma version har stått orörd länge nog. */
const LATER = "2027-02-03T01:05";
const NADIA = "case-260143";
const NADIA_JAN = "rep-16011";
let db: PGlite;

const asService = <T,>(fn: (tx: Tx) => Promise<T>) => asUser(db, null, fn, { role: "service_role" });
const ctxOf = (tx: Tx, now = NOW): Ctx =>
  jobCtx({ system: appRepo(postgrestClient(tx)), enqueue: async () => undefined, crypto: TEST_PNR_CRYPTO, messaging: MESSAGING_OFF }, { now });
const AREAS = Object.fromEntries(BOTKYRKA_CONFIG.progression.areas.map((k) => [k, { ...autoArea(), nextStep: "Fortsätta med yrkesmomenten." }]));
/** Nadias januari som klarar kontrollen (som postgres i transaktionen). */
const clean = async (tx: Tx, summary = "Deltagaren har följt planen under månaden.") => {
  await tx.query(
    "update public.monthly_assessments set areas = $2::jsonb, overall_status = 'green', summary = $3, prefill = '{}'::jsonb where case_id = $1 and month = '2027-01'",
    [NADIA, JSON.stringify(AREAS), summary],
  );
  await tx.query("update public.monthly_plans set goal1 = 'Skicka tre ansökningar.', goal2 = 'Öva inför intervju.', planned_activities = 'Yrkesmoment två dagar i veckan.' where case_id = $1 and month = '2027-01'", [NADIA]);
};
type Row = { id: string; status: string; decided_by: string | null; decided_at: string | null; version: number; overall_status: string | null };
const rowOf = async (tx: Tx) =>
  (await tx.query<Row>("select id, status, decided_by, to_char(decided_at at time zone 'Europe/Stockholm', 'YYYY-MM-DD\"T\"HH24:MI') as decided_at, version, overall_status from public.monthly_assessments where case_id = $1 and month = '2027-01'", [NADIA])).rows[0];

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
}, 120_000);

describe("ensureAutoApprovals mot databasen", () => {
  it("godkänner som coachen: decided_by system, tiden i Stockholm, versionen + 1, rapporten granskad, loggat med id:n – en gång", async () => {
    await asService(async (tx) => {
      await clean(tx);
      const before = await rowOf(tx);
      expect(before.status).toBe("draft");
      // Den första körningen: bara uppskriven, med versionen i revisionsloggen.
      const first = await ensureAutoApprovals(ctxOf(tx), { floor: null });
      expect(first).toMatchObject({ approved: [], recheckAt: LATER });
      expect(first.pending).toContain(before.id);
      expect(await rowOf(tx)).toEqual(before);
      const seen = (await tx.query<{ actor_id: string; details: Record<string, unknown> }>("select actor_id, details from public.audit_log where action = 'assessment.auto_approve_seen' and entity_id = $1", [before.id])).rows;
      expect(seen).toEqual([{ actor_id: "system", details: { caseId: NADIA, caseIds: [NADIA], month: "2027-01", version: before.version, automatic: true } }]);
      // En minut för tidigt: ingenting, och ingen ny rad.
      expect((await ensureAutoApprovals(ctxOf(tx, "2027-02-03T01:04"), { floor: null })).approved).toEqual([]);
      const r = await ensureAutoApprovals(ctxOf(tx, LATER), { floor: null });
      expect(r.approved).toContain(before.id);
      const after = await rowOf(tx);
      expect(after).toEqual({ ...before, status: "approved", decided_by: "system", decided_at: LATER, version: before.version + 1 });
      expect((await tx.query("select 1 from public.audit_log where action = 'assessment.auto_approve_seen' and entity_id = $1", [before.id])).rows).toHaveLength(1);
      const rep = (await tx.query<{ status: string; delivered_at: string | null }>("select status, delivered_at from public.reports where id = $1", [NADIA_JAN])).rows[0];
      expect(rep).toEqual({ status: "reviewed", delivered_at: null });
      // Planen godkänd med bedömningen (som coachens godkännande på sidan).
      expect((await tx.query<{ status: string }>("select status from public.monthly_plans where case_id = $1 and month = '2027-01'", [NADIA])).rows).toEqual([{ status: "approved" }]);
      const logs = (await tx.query<{ actor_id: string; details: Record<string, unknown> }>("select actor_id, details from public.audit_log where action = 'assessment.auto_approved' and entity_id = $1", [before.id])).rows;
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ actor_id: "system", details: { caseId: NADIA, month: "2027-01", reportId: NADIA_JAN, automatic: true, version: before.version + 1 } });
      // En körning till: ingenting nytt.
      const again = await ensureAutoApprovals(ctxOf(tx, "2027-02-03T01:15"), { floor: null });
      expect(again.approved).toEqual([]);
      expect(await rowOf(tx)).toEqual(after);
      expect((await tx.query("select 1 from public.audit_log where action = 'assessment.auto_approved' and entity_id = $1", [before.id])).rows).toHaveLength(1);
    });
  });

  it("rapportjobbet (report_schedule) kör steget: den 3:e arbetsdagen godkänns det som klarar kontrollen", async () => {
    await asService(async (tx) => {
      await clean(tx);
      const before = await rowOf(tx);
      // Rapportutkasten är redan gjorda fram till nu (högvattenmärket) – bara stegen efter dem.
      const state = { floor: null, checkedThrough: async () => NOW, markChecked: async () => undefined };
      const job = { id: "job-report_schedule-test", kind: REPORT_SCHEDULE_JOB, payload: {}, status: "running", attempts: 1, runAfter: NOW, lastError: null, createdAt: NOW, createdBy: null, finishedAt: null } as unknown as JobRow;
      const runAt = (now: string) => JOB_HANDLERS[REPORT_SCHEDULE_JOB].run(job, { reportSchedule: async () => ({ ctx: ctxOf(tx, now), state }) } as unknown as JobDeps);
      await runAt(NOW);
      expect((await rowOf(tx)).status).toBe("draft");
      expect(await runAt(LATER)).toBe("created");
      expect(await rowOf(tx)).toMatchObject({ status: "approved", decided_by: "system", decided_at: LATER, version: before.version + 1 });
    });
  });

  it("versionsvakten: coachen sparar mellan läsningen och skrivningen – inget skrivs; en senare körning godkänner det coachen sparade", async () => {
    await asService(async (tx) => {
      await clean(tx);
      await ensureAutoApprovals(ctxOf(tx), { floor: null });
      const base = ctxOf(tx, LATER);
      const racing: Ctx = {
        ...base,
        system: {
          table: ((name: TableName) => {
            const t = base.system.table(name);
            if (name !== "monthly_assessments") return t;
            // SupabaseRepo:s tabell är en klass – en Proxy behåller metoderna och byter bara list.
            const list = async (...a: Parameters<typeof t.list>) => {
              const out = await t.list(...a);
              await tx.query("update public.monthly_assessments set summary = 'Coachens nya text.', version = version + 1 where case_id = $1 and month = '2027-01' and status = 'draft'", [NADIA]);
              return out;
            };
            return new Proxy(t, {
              get: (target, prop) => {
                if (prop === "list") return list;
                const v = (target as unknown as Record<PropertyKey, unknown>)[prop];
                return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(target) : v;
              },
            });
          }) as AppRepo["table"],
        } as AppRepo,
      };
      const before = await rowOf(tx);
      const r = await ensureAutoApprovals(racing, { floor: null });
      expect(r.approved).not.toContain(before.id);
      expect(r.conflicts).toBeGreaterThan(0);
      expect(await rowOf(tx)).toMatchObject({ status: "draft", decided_by: null, version: before.version + 1 });
      expect((await tx.query<{ status: string }>("select status from public.reports where id = $1", [NADIA_JAN])).rows[0].status).toBe("draft");
      // Coachens version är ny: uppskriven nästa körning, godkänd en timme senare.
      expect((await ensureAutoApprovals(ctxOf(tx, "2027-02-03T01:15"), { floor: null })).pending).toContain(before.id);
      expect((await ensureAutoApprovals(ctxOf(tx, "2027-02-03T02:15"), { floor: null })).approved).toContain(before.id);
      expect(await rowOf(tx)).toMatchObject({ status: "approved", decided_by: "system", version: before.version + 2 });
      expect((await tx.query<{ summary: string }>("select summary from public.monthly_assessments where id = $1", [before.id])).rows[0].summary).toBe("Coachens nya text.");
    });
  });

  it("månadens underlag ur databasen: en AI-nivå med citatet i en anteckning väntar; ändras anteckningen stoppas den (evidence); en antecknings dag är en hänvisning", async () => {
    await asService(async (tx) => {
      await clean(tx);
      const quote = "Har ringt tre arbetsgivare om praktik på egen hand.";
      await tx.query(
        "insert into public.case_notes (id, contract_id, case_id, author_id, occurred_on, kind, audience, body, created_at) values ('note-aa-test', 'c-bot', $1, 'u-amira', '2027-01-20', 'practical', 'full', $2, '2027-01-20T15:00')",
        [NADIA, `Bra vecka. ${quote}`],
      );
      const [k] = BOTKYRKA_CONFIG.progression.areas;
      const areas = { ...AREAS, [k]: { ...AREAS[k], level: 3, levelSource: "ai", observation: "Har tagit egna kontakter med arbetsgivare.", aiLevelSuggestion: 3, aiLevelEvidence: { quote, source: "Anteckning 20 jan", date: "2027-01-20" } } };
      await tx.query("update public.monthly_assessments set areas = $2::jsonb, prefill = $3::jsonb where case_id = $1 and month = '2027-01'", [
        NADIA, JSON.stringify(areas), JSON.stringify({ areas: { [k]: { observation: "ai", level: "ai" } } }),
      ]);
      const ma = await rowOf(tx);
      // Citatet står i anteckningen: klarar kontrollen och väntar på sin timme.
      const r1 = await ensureAutoApprovals(ctxOf(tx), { floor: null });
      expect(r1.pending).toContain(ma.id);
      expect(r1.held.find((h) => h.id === ma.id)).toBeUndefined();
      // Anteckningen ändras: citatet finns inte längre i underlaget.
      await tx.query("update public.case_notes set body = 'Bra vecka. Har ringt två arbetsgivare.', updated_at = '2027-02-03T00:10' where id = 'note-aa-test'");
      const r2 = await ensureAutoApprovals(ctxOf(tx, "2027-02-03T00:15"), { floor: null });
      expect(r2.held.find((h) => h.id === ma.id)?.reasons).toEqual(["evidence"]);
      // Ett datum sist i sammanfattningen som är en antecknings dag (12 januari): en hänvisning.
      await clean(tx, "Deltagaren har uppdaterat sitt CV – 12 jan.");
      await tx.query(
        "insert into public.case_notes (id, contract_id, case_id, author_id, occurred_on, kind, audience, body, created_at) values ('note-aa-test-2', 'c-bot', $1, 'u-amira', '2027-01-12', 'practical', 'full', 'Gick igenom CV:t.', '2027-01-12T15:00')",
        [NADIA],
      );
      const r3 = await ensureAutoApprovals(ctxOf(tx, "2027-02-03T00:25"), { floor: null });
      expect(r3.held.find((h) => h.id === ma.id)?.reasons).toEqual(["source_refs"]);
      // Citatet ur en godkänd mötesrapport i januari (läst ur check_ins med tiden i Stockholm): klarar kontrollen.
      const ci = (await tx.query<{ note: string }>("select note from public.check_ins where case_id = $1 and status = 'approved' and held_at >= '2027-01-01' and held_at < '2027-02-01' and length(note) > 30 order by held_at limit 1", [NADIA])).rows[0];
      expect(ci).toBeTruthy();
      const ciQuote = ci.note.replace(/\s+/g, " ").trim().split(" ").slice(0, 6).join(" ");
      await clean(tx);
      const fromCheckIn = { ...AREAS, [k]: { ...areas[k], aiLevelEvidence: { quote: ciQuote, source: "Mötesrapport", date: "2027-01-11" } } };
      await tx.query("update public.monthly_assessments set areas = $2::jsonb, prefill = $3::jsonb where case_id = $1 and month = '2027-01'", [
        NADIA, JSON.stringify(fromCheckIn), JSON.stringify({ areas: { [k]: { observation: "ai", level: "ai" } } }),
      ]);
      const r4 = await ensureAutoApprovals(ctxOf(tx, "2027-02-03T00:35"), { floor: null });
      expect(r4.held.find((h) => h.id === ma.id)).toBeUndefined();
      expect(r4.pending).toContain(ma.id);
    });
  });

  it("stoppad: uppgiften till huvudcoachen (kind assessment_held) med bara månaden och orsakerna; RLS – mottagaren ser den, kommunens handläggare inte", async () => {
    await asService(async (tx) => {
      await clean(tx, "Har problem med hälsan.");
      const ma = await rowOf(tx);
      const r = await ensureAutoApprovals(ctxOf(tx), { floor: null });
      expect(r.held.find((h) => h.id === ma.id)?.reasons).toEqual(["sensitive"]);
      expect(await rowOf(tx)).toEqual(ma);
      const task = (await tx.query<{ id: string; kind: string; to_role: string; to_id: string; from_id: string; status: string; text: string; case_ids: string[]; month: string }>(
        "select id, kind, to_role, to_id, from_id, status, text, case_ids, month from public.tasks where id = $1", [`task-ma-held-${ma.id}`],
      )).rows[0];
      expect(task).toMatchObject({ kind: "assessment_held", to_role: "coach", to_id: "u-amira", from_id: "system", status: "open", case_ids: [NADIA], month: "2027-01" });
      expect(task.text).toBe("Månadsbedömningen för januari 2027 väntar på dig. Texten nämner hälsa, vård, medicin eller brott.");
      const held = (await tx.query<{ details: Record<string, unknown> }>("select details from public.audit_log where action = 'assessment.auto_approve_held' and entity_id = $1", [ma.id])).rows;
      expect(held).toHaveLength(1);
      expect(held[0].details).toMatchObject({ caseId: NADIA, month: "2027-01", reasons: ["sensitive"], taskId: task.id });
      expect(JSON.stringify(held[0].details)).not.toContain("hälsan");
      // RLS i samma transaktion: Amira (mottagaren) ser uppgiften, kommunens handläggare inte.
      const sees = async (profileId: string) => {
        await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: authUserIdFor(profileId), role: "authenticated" })]);
        await tx.exec("set local role authenticated");
        const ids = (await tx.query<{ id: string }>("select id from public.tasks where kind = 'assessment_held'")).rows.map((x) => x.id);
        await tx.exec("set local role service_role");
        return ids;
      };
      expect(await sees("u-amira")).toContain(task.id);
      expect(await sees("k-maria")).not.toContain(task.id);
    });
  });
});
