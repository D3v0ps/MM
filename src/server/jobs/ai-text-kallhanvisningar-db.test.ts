// Kontrollen av källhänvisningar i det kommunen ser (Karims beslut 2026-12-02 d, samordnarens beslut 2026-12-03) mot riktiga migrationer
// och testdatat (PGlite, supabase/seed.sql): supabase/manual/2026-12-ai-text-kallhanvisningar-kontroll.sql körs för hand före och efter
// driftsättningen (docs/DRIFT.md). Den räknar text som når kommunen med en källhänvisning – månadsbedömningarna, planerna och de
// levererade rapporternas ögonblicksbilder – bara läsning, bara antal och id:n.
// Bara påhittade uppgifter.
// Kör: npx vitest run src/server/jobs/ai-text-kallhanvisningar-db.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it } from "vitest";
import { createMigratedDatabase, loadSeed } from "@/data/supabase/pglite";
import type { AreaAssessment } from "@/data/schema";

const FILE = `${process.cwd()}/supabase/manual/2026-12-ai-text-kallhanvisningar-kontroll.sql`;
const SQL = readFileSync(FILE, "utf8");
const RE = /\$re\$([\s\S]*?)\$re\$/.exec(SQL)![1];
let db: PGlite;

beforeAll(async () => {
  db = await createMigratedDatabase();
  await loadSeed(db);
}, 120_000);

type Hit = { falt: string; status: string; antal: number; rader: number; id: string };
const check = async (): Promise<Hit[]> => (await db.query<Hit>(SQL)).rows.map((r) => ({ ...r, antal: Number(r.antal), rader: Number(r.rader) }));
const matches = async (text: string): Promise<boolean> => (await db.query<{ m: boolean }>("select $1 ~* $2 as m", [text, RE])).rows[0].m;

describe("kontrollen av källhänvisningar (bara läsning)", () => {
  it("regeln känner igen hänvisningarna – och inte vanliga meningar", async () => {
    for (const t of [
      "Deltagaren har sökt tre jobb (9 nov).",
      "Deltagaren har sökt jobb (9 och 11 nov).",
      "Deltagaren har uppdaterat sitt CV [24 nov].",
      "Enligt anteckningen behöver deltagaren stöd med CV:t.",
      "Enligt mötesanteckningarna har deltagaren sökt tre jobb.",
      "Deltagaren har sökt tre jobb, enligt coachen.",
      "Coachen noterade att deltagaren inte kom i tid.",
      "Coachen har noterat vid mötet att deltagaren kom i tid.",
      "Under månaden noterade coachen att deltagaren kom i tid.",
      "Som coachen noterade har deltagaren sökt tre jobb.",
      "Det framgår av mötesrapporten att deltagaren har ringt tre arbetsgivare och fått en intervju.",
      "Av mötesrapporten framgår att deltagaren ofta kommer sent.",
      "I anteckningen från förra veckan står att deltagaren sökt jobb.",
      "Mötesrapporten nämner en intervju.",
      "Deltagaren kom i tid. Anteckningen beskriver ett samtal om CV.",
      "Vid mötet den 24 november berättade deltagaren om en intervju.",
      "Vid mötet den 24:e november diskuterades CV:t.",
      "Vid avstämningen berättade deltagaren om en intervju.",
      "Källa: anteckning 9 nov.",
    ]) {
      expect(await matches(t), t).toBe(true);
    }
    for (const t of [
      "Deltagaren har sökt tre jobb.",
      "Ingen förändring noterad denna månad.",
      "Tillsammans skrev coachen och deltagaren ett nytt CV.",
      "Under månaden registrerade coachen tre arbetsgivarkontakter.",
      "Deltagaren lärde sig att skriva en mötesrapport.",
      "Deltagaren gick på mötet den 3 november hos Arbetsförmedlingen.",
      "Deltagaren deltog i mötet den 24 november med arbetsgivaren på Coop.",
      "Intervju är bokad den 9 december.",
      "Vid kartläggningen framkom behov av skriftliga instruktioner.",
      "Deltagaren har arbetat med flera delar (kartläggning, CV och ansökningar).",
      "Deltagaren har deltagit i alla avstämningar under november.",
      "Närvarande vid 9 av 9 registrerade tillfällen. Ingen ogiltig frånvaro.",
      "Arbetsgivarkontakt registrerad två veckor (intervju, studiebesök).",
    ]) {
      expect(await matches(t), t).toBe(false);
    }
  });

  it("räknar observationer (under en nivå för sig), sammanfattningar och planer med hänvisningar – godkända och inte godkända – och ändrar ingenting", async () => {
    expect(SQL.replace(/--.*$/gm, "")).not.toMatch(/\b(insert|update|delete|alter|drop|truncate|create)\b/i);
    const before = await check();
    const pick = async (status: string) =>
      (await db.query<{ id: string; areas: Record<string, AreaAssessment> }>("select id, areas from public.monthly_assessments where status = $1 order by id limit 1", [status])).rows[0];
    const approved = await pick("approved");
    const draft = await pick("draft");
    const [k] = Object.keys(approved.areas);
    const set = async (id: string, areas: Record<string, AreaAssessment>, summary: string) =>
      db.query("update public.monthly_assessments set areas = $2::jsonb, summary = $3 where id = $1", [id, JSON.stringify(areas), summary]);
    await set(approved.id, { ...approved.areas, [k]: { ...approved.areas[k], level: 2, levelSource: "ai", observation: "Coachen noterade att deltagaren inte kom i tid." } }, "Deltagaren har sökt tre jobb (9 nov).");
    await set(draft.id, { ...draft.areas, [k]: { ...draft.areas[k], level: 0, levelSource: "auto", observation: "Vid mötet den 24 november berättade deltagaren om en intervju." } }, "Deltagaren kom i tid.");
    const plan = (await db.query<{ id: string }>("select id from public.monthly_plans order by id limit 1")).rows[0];
    await db.query("update public.monthly_plans set planned_activities = $2 where id = $1", [plan.id, "Enligt anteckningen ska deltagaren söka fem jobb."]);
    const after = await check();
    const has = (rows: Hit[], falt: string, id: string) => rows.some((r) => r.falt === falt && r.id.split(", ").includes(id));
    expect(has(after, "observation (nivå 1–3)", approved.id)).toBe(true);
    expect(has(after, "sammanfattning", approved.id)).toBe(true);
    expect(has(after, "observation (nivå 0)", draft.id)).toBe(true);
    expect(has(after, "sammanfattning", draft.id)).toBe(has(before, "sammanfattning", draft.id));
    expect(has(after, "planerade aktiviteter", plan.id)).toBe(true);
    expect(after.find((r) => r.falt === "observation (nivå 1–3)" && r.id.split(", ").includes(approved.id))?.status).toBe("approved");
    // Bara id:n och antal – aldrig text.
    expect(JSON.stringify(after)).not.toMatch(/Coachen noterade|Vid mötet|Enligt anteckningen|\(9 nov\)/);
  });

  it("det kommunen redan har fått: en levererad månadsrapport med en hänvisning i ögonblicksbilden räknas – en ersatt rapport och ett utkast gör det inte", async () => {
    const reps = (await db.query<{ id: string; delivered_at: string | null; superseded: boolean }>(
      "select id, delivered_at, superseded from public.reports where kind = 'monthly' order by id",
    )).rows;
    const delivered = reps.find((r) => r.delivered_at && !r.superseded)!;
    const draft = reps.find((r) => !r.delivered_at)!;
    const model = (obs: string) => ({
      kind: "monthly", progression: { rows: [{ key: "narvaro_rutiner", level: "3 – uppnått delmål", observation: obs, nextStep: "" }] },
      assessment: { summary: "Deltagaren kom i tid." }, plan: [["Mål 1", "Söka två jobb"], ["Planerade aktiviteter", "CV-arbete."]],
    });
    const snap = (id: string, obs: string) =>
      db.query("update public.reports set snapshot = $2::jsonb where id = $1", [id, JSON.stringify({ reportId: id, takenAt: "2027-02-01T09:15", deliveredAt: "2027-02-01T09:15", model: model(obs) })]);
    await snap(delivered.id, "Enligt anteckningen är det nya CV:t klart.");
    await snap(draft.id, "Enligt anteckningen hade hon och deltagaren ett möte.");
    const hits = (await check()).filter((r) => r.falt === "levererad rapport");
    expect(hits.some((r) => r.id.split(", ").includes(delivered.id))).toBe(true);
    expect(hits.some((r) => r.id.split(", ").includes(draft.id))).toBe(false);
    // Utan hänvisning: inte med.
    await snap(delivered.id, "Deltagaren har uppdaterat sitt CV.");
    expect((await check()).some((r) => r.falt === "levererad rapport" && r.id.split(", ").includes(delivered.id))).toBe(false);
    // Planen och sammanfattningen i ögonblicksbilden räknas också.
    await db.query("update public.reports set snapshot = jsonb_set(snapshot, '{model,plan,1,1}', to_jsonb($2::text)) where id = $1", [delivered.id, "Vid mötet den 24 november bestämdes CV-arbete."]);
    expect((await check()).some((r) => r.falt === "levererad rapport" && r.id.split(", ").includes(delivered.id))).toBe(true);
    expect(JSON.stringify(await check())).not.toMatch(/Enligt anteckningen|Vid mötet/);
  });
});
