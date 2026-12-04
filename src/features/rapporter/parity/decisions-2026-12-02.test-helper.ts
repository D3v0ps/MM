// BARA FÖR TESTER. Dokumenterade avvikelser mot facit (den gamla prototypen, parity/facit.json) från Karims beslut 2026-12-02
// om månadsrapporten. Jämförelserna i model.test.ts och handlers.test.ts kontrollerar det nya för sig och lägger tillbaka
// prototypens innehåll – så att resten av modellen fortfarande jämförs med facit.
import { expect } from "vitest";
import { BOTKYRKA_CONFIG, reportFromLevel } from "@/core/config";
import type { MonthlyPlan } from "@/data/schema";
import { ACTIVITY_TYPES } from "@/data/seed/constants";
import { parseLevel } from "../facts";
import { PLAN_LABELS_BEFORE_2026_12_02, type FinalModel, type Kv, type MonthlyModel } from "../model";
import { dFull } from "../report-helpers";

/**
 * Avsnitt 7 Plan för nästa månad har bara mål 1, mål 2 och planerade aktiviteter. Prototypens tre sista rader – planerad
 * arbetsgivarkontakt, anpassning och nästa uppföljning med kommunen – läggs tillbaka ur testdatats plan med prototypens text.
 */
export function withPrototypePlan<M extends Pick<MonthlyModel, "caseId" | "month" | "plan">>(m: M, plans: readonly MonthlyPlan[]): M {
  if (!m.plan) return m;
  expect(m.plan.map(([label]) => label), `${m.caseId} ${m.month}: planens rader`).toEqual(["Mål 1", "Mål 2", "Planerade aktiviteter"]);
  // Sista raden vinner, som rapportens datakälla (makeSrc).
  const p = plans.filter((x) => x.caseId === m.caseId && x.month === m.month).pop();
  if (!p) throw new Error(`Ingen plan för ${m.caseId} ${m.month}`);
  const [employer, adaptation, meeting] = PLAN_LABELS_BEFORE_2026_12_02;
  const old: Kv[] = [
    [employer, p.plannedEmployerContact || "Inget planerat"], [adaptation, p.plannedAdaptation || "Ingen särskild anpassning"],
    [meeting, p.nextCustomerMeeting ? dFull(p.nextCustomerMeeting) : "Inte bokad"],
  ];
  return { ...m, plan: [...m.plan, ...old] };
}

/** Avsnitt 3 visar inte dokumentationen (docTextHidden). Texten finns kvar i Miljonbemannings modell och jämförs med facit. */
export function withPrototypeDocText<M extends Pick<MonthlyModel | FinalModel, "caseId" | "docTextHidden">>(m: M): Omit<M, "docTextHidden"> {
  const { docTextHidden, ...rest } = m;
  expect(docTextHidden, `${m.caseId}: docTextHidden`).toBe(true);
  return rest;
}

/**
 * Avsnitt 4 visar bara områdena från avtalets gräns (progression.shown – Botkyrka "Bara nivå 3"). Kontrollerar att shown är exakt
 * de raderna i avtalets ordning, och tar bort fältet. Raderna (alla bedömda områden) jämförs med facit som förut.
 */
export function withPrototypeProgression<M extends Pick<MonthlyModel, "caseId" | "month" | "progression">>(m: M): M {
  if (!m.progression) return m;
  const { shown, ...rest } = m.progression;
  const from = reportFromLevel(BOTKYRKA_CONFIG);
  expect(from, "testdatats avtal har gränsen").toBe(3);
  const want = m.progression.rows
    .filter((r) => {
      const level = parseLevel(r.level);
      return level != null && level >= from!;
    })
    .map((r) => r.key);
  expect(shown, `${m.caseId} ${m.month}: progression.shown`).toEqual(want);
  return { ...m, progression: rest };
}

/** Aktivitetstyperna som den här beslutsrundan lade till (Karims beslut 2026-12-02: aktiviteterna speglar progressionen). */
export const ACTIVITY_TYPES_ADDED_2026_12_02 = ["Branschkännedom", "Teknisk kompetensutveckling"] as const;

/**
 * Avsnitt 3 Genomförda aktiviteter listar alla mötesrapportens aktivitetstyper – sedan Karims beslut 2026-12-02 också Branschkännedom
 * och Teknisk kompetensutveckling, sist. Kontrollerar att listan är exakt ACTIVITY_TYPES med de två sist, och tar bort dem (prototypen
 * hade nio). De ikryssade (done) jämförs med facit som förut.
 */
export function withPrototypeActivities<M extends Pick<MonthlyModel | FinalModel, "caseId" | "activities">>(m: M): M {
  expect(m.activities.types, `${m.caseId}: aktivitetstyperna`).toEqual([...ACTIVITY_TYPES]);
  expect(m.activities.types.slice(-ACTIVITY_TYPES_ADDED_2026_12_02.length), `${m.caseId}: de nya typerna sist`).toEqual([...ACTIVITY_TYPES_ADDED_2026_12_02]);
  const added: readonly string[] = ACTIVITY_TYPES_ADDED_2026_12_02;
  return { ...m, activities: { ...m.activities, types: m.activities.types.filter((t) => !added.includes(t)) } };
}

/** Månads- eller slutrapportens modell som prototypen byggde den (alla avvikelser från Karims beslut 2026-12-02). */
export function asPrototypeDocument(m: MonthlyModel | FinalModel, plans: readonly MonthlyPlan[]): unknown {
  const doc = withPrototypeActivities(m);
  return doc.kind === "monthly" ? withPrototypeDocText(withPrototypeProgression(withPrototypePlan(doc, plans))) : withPrototypeDocText(doc);
}

/** Modellen som den frystes i en ögonblicksbild före Karims beslut 2026-12-02 (för tester av levererade rapporter). */
export function beforeDecision<M extends MonthlyModel | FinalModel>(m: M, plans: readonly MonthlyPlan[]): M {
  return asPrototypeDocument(m, plans) as M;
}
