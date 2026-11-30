// Automatisk avvikelse vid ogiltig frånvaro (Karims beslut 2026-11-25): "Om man har över 20% ogiltig frånvaro så ska man dyka upp i
// avvikelser." Bara för hanterare och jobb – importeras aldrig av skärmar. Reglerna (andelen, gränsen, id:t, texten) finns i
// src/core/deviations.ts.
//
// Körs direkt efter att närvaro registrerats eller tagits bort:
//   - coach.attendanceSet och coach.attendanceSetAll (en registrering, "Markera alla som närvarande")
//   - runAutoAttendance (jobbet 18:00, minnesläget och "Kör nu"): de automatiskt registrerade tillfällena, och dessutom en
//     omkontroll av innevarande och föregående månad för alla pågående ärenden i avtal med regeln (recheckAbsenceDeviations) – en
//     missad eller misslyckad kontroll lagas då av nästa körning
//   - Ändra startdatum när den automatiska närvaron före det nya startdatumet tas bort (finishStartChange)
//
// Avvikelsen skrivs av systemet (ctx.system – motsvarar service role) med typen "absence" och det fasta id:t
// dev-franvaro-<ärende>-<månad>: primärnyckeln stoppar en andra avvikelse för samma ärende och månad, också när två registreringar
// sker samtidigt (UniqueError/23505 = någon annan hann före). Åtgärd, ansvarig och uppföljningsdatum är tomma tills en människa
// fyller i dem på deltagarkortet. Kommunen får ingen uppgift, ingen notis och inget mejl. En avvikelse tas aldrig bort när
// andelen sjunker, och en stängd öppnas aldrig igen. Avslutade ärenden hoppas över. Revisionsloggen deviation.auto_created har
// bara id:n, månaden, antalen och automatic: true.
//
// Ett fast antal frågor oavsett hur många ärenden som berörs: ärendena, avtalen, befintliga avvikelser, den ogiltiga frånvaron
// (förhandskontrollen) och – bara för månader som kan komma över gränsen – månadens tillfällen och närvaro. Kontrollen är bästa
// försök: ett fel loggas med felkoden (aldrig meddelandet) och stoppar aldrig registreringen av närvaron.
import type { Ctx } from "@/api/server";
import { InvalidAbsenceDeviationSchema, type InvalidAbsenceDeviationRule } from "@/core/config";
import { absenceCount, absenceDeviationId, canPassAbsenceThreshold, newAbsenceDeviation, overAbsenceThreshold, type AbsenceCount } from "@/core/deviations";
import { addMonths, dayOf, monthEnd, monthKey, type LocalDateTime, type MonthKey } from "@/core/time";
import { uniq } from "@/core/util";
import { UniqueError } from "@/data/repo";
import type { CaseStatus } from "@/data/schema";

/** Felets kod eller namn till loggen – aldrig meddelandet (det kan innehålla värden). */
const errorCode = (e: unknown): string => {
  const x = e as { code?: unknown; name?: unknown } | null;
  return typeof x?.code === "string" && x.code ? x.code : typeof x?.name === "string" && x.name ? x.name : "error";
};

/** Ärenden som kontrolleras: pågående (också med uppehåll). Avslutade och avböjda hoppas över. */
const CHECKED_STATUSES: readonly CaseStatus[] = ["active", "paused"];

/** Ett tillfälle vars närvaro har ändrats: ärendet och när tillfället startar (månaden räknas ur dagen). */
export type AbsenceTouch = { caseId: string; startsAt: LocalDateTime };
/** En avvikelse som skapades: id:n, månaden och antalen (inga namn). */
export type AbsenceDeviationCreated = { deviationId: string; caseId: string; contractId: string; month: MonthKey } & AbsenceCount;

/** Avtalets regel ur den lagrade konfigurationen – bara nyckeln läses (en trasig nyckel = regeln är avstängd). */
function ruleOf(config: unknown): InvalidAbsenceDeviationRule | null {
  const raw = (config as { attendance?: { invalidAbsenceDeviation?: unknown } } | null)?.attendance?.invalidAbsenceDeviation;
  if (raw == null) return null;
  const r = InvalidAbsenceDeviationSchema.safeParse(raw);
  return r.success ? r.data : null;
}

type CaseInfo = { id: string; contractId: string; status: CaseStatus };
type Pair = { caseId: string; month: MonthKey };

/**
 * Kontrollen för ärendena och månaderna (systemsteg). cases och rules kan skickas med när de redan är lästa (omkontrollen).
 * Returnerar avvikelserna som skapades nu.
 */
async function checkPairs(ctx: Ctx, pairs: readonly Pair[], known?: { cases: readonly CaseInfo[]; rules: ReadonlyMap<string, InvalidAbsenceDeviationRule> }, floor?: LocalDateTime | null): Promise<AbsenceDeviationCreated[]> {
  const s = ctx.system;
  const now = ctx.now();
  const current = monthKey(dayOf(now));
  const wanted = uniq(pairs.filter((p) => p.month <= current).map((p) => `${p.caseId}|${p.month}`)).sort().map((k) => {
    const [caseId, month] = k.split("|");
    return { caseId, month } as Pair;
  });
  if (!wanted.length) return [];
  const caseIds = uniq(wanted.map((p) => p.caseId));
  // 1–2. Ärendena och avtalens regler.
  const cases = known?.cases ?? (await s.table("cases").pick(["contractId", "status"], { id: { in: caseIds } }));
  const caseById = new Map(cases.map((c) => [c.id, c]));
  let rules = known?.rules;
  if (!rules) {
    const contractIds = uniq(cases.map((c) => c.contractId));
    const contracts = contractIds.length ? await s.table("contracts").pick(["config"], { id: { in: contractIds } }) : [];
    rules = new Map(contracts.flatMap((k) => {
      const r = ruleOf(k.config);
      return r ? [[k.id, r] as const] : [];
    }));
  }
  const ruleFor = (caseId: string): InvalidAbsenceDeviationRule | null => {
    const c = caseById.get(caseId);
    return c && CHECKED_STATUSES.includes(c.status) ? (rules.get(c.contractId) ?? null) : null;
  };
  let todo = wanted.filter((p) => ruleFor(p.caseId));
  if (!todo.length) return [];
  // 3. Befintliga avvikelser (också stängda): högst en per ärende och månad, och en stängd öppnas aldrig igen.
  const ids = todo.map((p) => absenceDeviationId(p.caseId, p.month));
  const existing = new Set((await s.table("deviations").pick(["caseId"], { id: { in: ids } })).map((d) => d.id));
  todo = todo.filter((p) => !existing.has(absenceDeviationId(p.caseId, p.month)));
  if (!todo.length) return [];
  // 4–5. Förhandskontrollen: den ogiltiga frånvaron i ärendena och dess tillfällen. Bara månader som kan komma över gränsen läses
  //      i sin helhet.
  const todoCases = uniq(todo.map((p) => p.caseId));
  const invalid = await s.table("attendance").pick(["activityId", "caseId"], { caseId: { in: todoCases }, status: "absent_invalid" });
  const invalidActs = invalid.length ? await s.table("activities").pick(["caseId", "startsAt"], { id: { in: uniq(invalid.map((a) => a.activityId)) } }) : [];
  const invalidCount = new Map<string, number>();
  for (const a of invalidActs) {
    if (a.startsAt >= now) continue;
    const k = `${a.caseId}|${monthKey(dayOf(a.startsAt))}`;
    invalidCount.set(k, (invalidCount.get(k) ?? 0) + 1);
  }
  todo = todo.filter((p) => canPassAbsenceThreshold(invalidCount.get(`${p.caseId}|${p.month}`) ?? 0, ruleFor(p.caseId) as InvalidAbsenceDeviationRule));
  if (!todo.length) return [];
  // 6–7. Månaderna i sin helhet: tillfällena som har startat och deras närvaro.
  const months = uniq(todo.map((p) => p.month)).sort();
  const acts = await s.table("activities").pick(["caseId", "startsAt"], {
    caseId: { in: uniq(todo.map((p) => p.caseId)) }, startsAt: { gte: `${months[0]}-01T00:00`, lte: `${monthEnd(months[months.length - 1])}T23:59` },
  });
  const started = acts.filter((a) => a.startsAt < now);
  const att = started.length
    ? await s.table("attendance").pick(["activityId", "status", "registeredAt"], { activityId: { in: started.map((a) => a.id) } })
    : [];
  const created: AbsenceDeviationCreated[] = [];
  for (const p of todo) {
    const rule = ruleFor(p.caseId) as InvalidAbsenceDeviationRule;
    const mine = started.filter((a) => a.caseId === p.caseId && monthKey(dayOf(a.startsAt)) === p.month);
    const mineIds = new Set(mine.map((a) => a.id));
    const rows = att.filter((a) => mineIds.has(a.activityId));
    // Golvet (minnesläget och testmiljöns automatiska körningar, bara omkontrollen): testdatat är komplett dit – en månad där
    // ingenting registrerats efter golvet rörs inte.
    if (floor && !rows.some((a) => a.registeredAt > floor)) continue;
    const n = absenceCount(mine, rows, p.month, now);
    if (!overAbsenceThreshold(n, rule)) continue;
    const c = caseById.get(p.caseId) as CaseInfo;
    const dv = newAbsenceDeviation(p.caseId, p.month, rule, now);
    try {
      await s.table("deviations").insert(dv);
    } catch (e) {
      // En annan registrering hann skapa avvikelsen (samma fasta id): den gäller – ingenting skrivs över.
      if (e instanceof UniqueError || (e as { code?: unknown })?.code === "23505") continue;
      throw e;
    }
    await ctx.audit({
      action: "deviation.auto_created", entity: "deviation", entityId: dv.id, contractId: c.contractId,
      details: { caseId: p.caseId, month: p.month, absentInvalid: n.absentInvalid, registered: n.registered, percentAbove: rule.percentAbove, minSessions: rule.minSessions, automatic: true },
    });
    created.push({ deviationId: dv.id, caseId: p.caseId, contractId: c.contractId, month: p.month, ...n });
  }
  return created;
}

/**
 * Kontrollen efter att närvaro registrerats eller tagits bort för tillfällena (en månad per tillfälle). Bästa försök: kastar aldrig
 * – ett fel loggas med felkoden och närvaron är redan sparad.
 */
export async function checkAbsenceDeviations(ctx: Ctx, touched: readonly AbsenceTouch[]): Promise<AbsenceDeviationCreated[]> {
  if (!touched.length) return [];
  try {
    return await checkPairs(ctx, touched.map((t) => ({ caseId: t.caseId, month: monthKey(dayOf(t.startsAt)) })));
  } catch (e) {
    console.error("avvikelse vid ogiltig frånvaro: kontrollen kunde inte göras", errorCode(e));
    return [];
  }
}

/**
 * Omkontrollen i jobbet auto_attendance (18:00, minnesläget och "Kör nu"): innevarande och föregående månad för alla pågående
 * ärenden i aktiva avtal med regeln. floor (minnesläget och testmiljöns automatiska körningar): en månad där ingen närvaro
 * registrerats efter golvet rörs inte – testdatat är komplett dit. Produktionen och "Kör nu": inget golv. Bästa försök.
 */
export async function recheckAbsenceDeviations(ctx: Ctx, opts: { floor?: LocalDateTime | null } = {}): Promise<AbsenceDeviationCreated[]> {
  try {
    const s = ctx.system;
    const contracts = await s.table("contracts").pick(["config"], { status: "active" });
    const rules = new Map(contracts.flatMap((k) => {
      const r = ruleOf(k.config);
      return r ? [[k.id, r] as const] : [];
    }));
    if (!rules.size) return [];
    const cases = await s.table("cases").pick(["contractId", "status"], { contractId: { in: [...rules.keys()] }, status: { in: [...CHECKED_STATUSES] } });
    if (!cases.length) return [];
    const current = monthKey(dayOf(ctx.now()));
    const months = [addMonths(current, -1), current];
    return await checkPairs(ctx, cases.flatMap((c) => months.map((month) => ({ caseId: c.id, month }))), { cases, rules }, opts.floor ?? null);
  } catch (e) {
    console.error("avvikelse vid ogiltig frånvaro: omkontrollen kunde inte göras", errorCode(e));
    return [];
  }
}
