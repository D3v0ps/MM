// Återställningen av månadsbedömningen fylld från AI-utkasten (granskningen av Karims beslut 2026-12-02) mot riktiga migrationer och
// testdatat (PGlite, supabase/seed.sql): den manuella filen supabase/manual/2026-12-ai-ifyllt-aterstall.sql körs före den förra koden
// driftsätts. Det som AI fyllt i och coachen inte rört blir automatiskt igen; coachens val och text och godkända bedömningar rörs inte.
// Bara påhittade uppgifter.
// Kör: npx vitest run src/server/jobs/ai-ifyllt-aterstall-db.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { AUTO_OBSERVATION } from "@/core/monthly-prefill";
import { createMigratedDatabase, loadSeed } from "@/data/supabase/pglite";
import type { AreaAssessment, MonthlyPrefill } from "@/data/schema";

const FILE = `${process.cwd()}/supabase/manual/2026-12-ai-ifyllt-aterstall.sql`;
let db: PGlite;

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
}, 120_000);

type Row = { id: string; areas: Record<string, AreaAssessment>; prefill: MonthlyPrefill; version: number; status: string };
const read = async (id: string): Promise<Row> =>
  (await db.query<Row>("select id, areas, prefill, version, status from public.monthly_assessments where id = $1", [id])).rows[0];

describe("den manuella återställningsfilen", () => {
  it("AI:s ifyllda nivåer och observationer blir automatiska igen – coachens val och text, godtagna förslag och godkända bedömningar rörs inte; loggat med id:n", async () => {
    const draft = (await db.query<Row>("select id, areas, prefill, version, status from public.monthly_assessments where status = 'draft' order by id limit 1")).rows[0];
    const approved = (await db.query<Row>("select id, areas, prefill, version, status from public.monthly_assessments where status = 'approved' order by id limit 1")).rows[0];
    const ev = { quote: "Klarade momentet utan stöd.", source: "Mötesrapport 15 jan", date: "2027-01-15" };
    const base = { nextStep: "", aiObservationDraft: { text: "AI-text.", sources: ["Mötesrapport 15 jan"], noEvidence: false }, aiLevelSuggestion: null, aiLevelEvidence: null };
    const areas: Record<string, AreaAssessment> = {
      a: { ...base, level: 2, levelSource: "ai", observation: "AI-text.", observationSources: ["Mötesrapport 15 jan"], aiLevelSuggestion: 2, aiLevelEvidence: ev },
      b: { ...base, level: 1, levelSource: "ai", observation: "Coachens text.", aiLevelSuggestion: 1, aiLevelEvidence: ev },
      c: { ...base, level: 2, levelSource: "coach", observation: "AI-text.", observationSources: ["Mötesrapport 15 jan"] },
      d: { ...base, level: 0, levelSource: "auto", observation: "AI-text.", observationSources: ["Mötesrapport 15 jan"] },
      e: { ...base, level: 1, levelSource: "ai", observation: "Godtaget.", aiLevelSuggestion: 1, aiLevelEvidence: ev },
      // Granskningen: ett förslag som coachen godtog (Godta – nivån inte märkt) med AI:s ifyllda observation bredvid.
      f: { ...base, level: 2, levelSource: "ai", observation: "AI-text.", observationSources: ["Mötesrapport 15 jan"], aiLevelSuggestion: 2, aiLevelEvidence: ev },
      // En äldre rad utan nivå (JSON null) med coachens ursprung och AI:s text.
      g: { ...base, level: null, levelSource: "coach", observation: "AI-text.", observationSources: ["Mötesrapport 15 jan"] },
      // Coachens uttryckliga 0 bredvid AI:s text (samordnarens beslut 2026-12-03): nivån är coachens, texten står kvar.
      i: { ...base, level: 0, levelSource: "coach", observation: "AI-text.", observationSources: ["Mötesrapport 15 jan"] },
      // En äldre rad med en nivå men utan ursprung: coachens val.
      j: { ...base, level: 1, observation: "AI-text.", observationSources: ["Mötesrapport 15 jan"] },
    };
    const prefill: MonthlyPrefill = {
      summary: "ai",
      // h: märkning för ett område som inte finns i raden – hoppas över, märkningen tas bort.
      areas: {
        a: { level: "ai", observation: "ai" }, b: { level: "ai" }, c: { observation: "ai" }, d: { observation: "ai" }, f: { observation: "ai" }, g: { observation: "ai" },
        h: { level: "ai", observation: "ai" }, i: { observation: "ai" }, j: { observation: "ai" },
      },
    };
    for (const id of [draft.id, approved.id]) {
      await db.query("update public.monthly_assessments set areas = $2::jsonb, prefill = $3::jsonb where id = $1", [id, JSON.stringify(areas), JSON.stringify(prefill)]);
    }
    const before = await read(draft.id);
    const sql = readFileSync(FILE, "utf8");
    await db.exec(sql);
    const after = await read(draft.id);
    expect(after.version).toBe(before.version + 1);
    expect(after.prefill).toEqual({ summary: "ai" });
    expect(after.areas.a).toMatchObject({ level: 0, levelSource: "auto", observation: AUTO_OBSERVATION, observationSources: null, aiLevelSuggestion: 2, aiLevelEvidence: ev });
    expect(after.areas.b).toMatchObject({ level: 0, levelSource: "auto", observation: "Coachens text." });
    // Coachens nivå 2: texten är coachens belägg och står kvar.
    expect(after.areas.c).toMatchObject({ level: 2, levelSource: "coach", observation: "AI-text." });
    expect(after.areas.d).toMatchObject({ level: 0, levelSource: "auto", observation: AUTO_OBSERVATION, observationSources: null });
    expect(after.areas.e).toMatchObject({ level: 1, levelSource: "ai", observation: "Godtaget." });
    // Godtagen nivå 2: texten är coachens belägg och står kvar (som under coachens egen nivå).
    expect(after.areas.f).toMatchObject({ level: 2, levelSource: "ai", observation: "AI-text.", aiLevelSuggestion: 2, aiLevelEvidence: ev });
    // Coachens ursprung – också utan nivå, med ett uttryckligt 0 eller (äldre rad) en nivå utan ursprung: texten står kvar (coachOwnsLevel).
    expect(after.areas.g).toMatchObject({ level: null, levelSource: "coach", observation: "AI-text." });
    expect(after.areas.i).toMatchObject({ level: 0, levelSource: "coach", observation: "AI-text." });
    expect(after.areas.j).toMatchObject({ level: 1, observation: "AI-text." });
    expect(after.areas.h).toBeUndefined();
    expect(Object.keys(after.areas).sort()).toEqual(Object.keys(before.areas).sort());
    // Godkänd: orörd.
    const appr = await read(approved.id);
    expect(appr.areas).toEqual(areas);
    expect(appr.prefill).toEqual(prefill);
    expect(appr.version).toBe(approved.version);
    // Loggen: bara id:n och antal.
    const logs = (await db.query<{ details: { assessmentIds: string[]; count: number } }>("select details from public.audit_log where action = 'job.run_manual' and entity_id = 'ai-ifyllt-aterstall'")).rows;
    expect(logs).toHaveLength(1);
    expect(logs[0].details.assessmentIds).toContain(draft.id);
    expect(logs[0].details.assessmentIds).not.toContain(approved.id);
    expect(JSON.stringify(logs[0].details)).not.toMatch(/AI-text|Coachens|Mötesrapport/);
    // En gång till: ingenting ändras och ingen ny loggrad.
    await db.exec(sql);
    expect(await read(draft.id)).toEqual(after);
    expect((await db.query("select 1 from public.audit_log where action = 'job.run_manual' and entity_id = 'ai-ifyllt-aterstall'")).rows).toHaveLength(1);
    expect((await db.query<{ n: number }>("select count(*)::int as n from public.monthly_assessments where status <> 'approved' and prefill ? 'areas'")).rows[0].n).toBe(0);
  });
});
