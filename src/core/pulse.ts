// Puls & kvalitetsmätningen (före 2026-11-25: pulsmätningen): aggregat över svaren (prototypens sel.pulseStats). Enskilda svar
// visas aldrig – varje fördelning och andel visas först från avtalets minsta antal svar (pulse.minNForAggregate), räknat för just
// den fördelningen. En andel som blandar enkäter eller skalor kräver minsta antal i varje enkät och skala (mixedShareAllowed).
// Hanteraren räknar via ctx.system.
//
// Två enkäter finns i datat (Karims beslut 2026-11-25):
//   v1  den äldre pulsmätningen: fem frågor, skala 1–5, nöjd = 4–5. Lågt betyg på stödet från coachen = 1–2 på fråga 3.
//   v2  Puls & kvalitetsmätningen (som Kammarkollegiets nöjdhetsmätning): sex frågor, skalan sparad i svaret (max,
//       satisfiedFrom – Botkyrka 1–6, nöjd 4–6). Lågt betyg på kontakten med coachen = under satisfiedFrom på fråga 2 (1–3).
// Svaren läses bara via pulseAnswerView, som tolkar varje svar på sin egen skala – en senare ändring av skalan i avtalet tolkar
// aldrig om gamla svar.
//
// Utskick (svarsfrekvensens nämnare) räknas bara när länken har en token och en kanal (isPulseSend): de äldre länkarna vid avslut
// skapades utan token och skickades aldrig, och en deltagare utan e-postadress får ingen länk (kanalen none).
import { pulseScale, type PulseScale } from "./config";
import type { Db, PulseAnswers, PulseInvite, PulsePriority } from "@/data/schema";
import { byId } from "./db-index";
import { windowStart, type DomainEnv } from "./env";
import type { LocalDate } from "./time";

/** Den äldre enkätens skala (v1). */
export const PULSE_SCALE_V1: PulseScale = Object.freeze({ max: 5, satisfiedFrom: 4 });

/** Ett svar tolkat på sin egen skala. */
export type PulseAnswerView = {
  version: 1 | 2;
  scale: PulseScale;
  /** Helheten: v2 fråga 1 (nöjd med insatsen), v1 fråga 1 (trivsel). */
  overall: number;
  /** Nöjd på helhetsfrågan (v1: 4–5, v2: från den sparade satisfiedFrom). */
  satisfied: boolean;
  /** Coachen: v2 fråga 2 (kontakten med coachen), v1 fråga 3 (stödet från coachen). */
  coach: number;
  coachSatisfied: boolean;
  /** Lågt betyg om coachen – går till chefen, inte till coachen (v1: 1–2, v2: under satisfiedFrom, alltså 1–3). */
  coachLow: boolean;
  /** Nyttan av aktiviteterna (bara v2 fråga 3). */
  activities: number | null;
  /** Närmare arbete eller studier: v2 fråga 4, v1 fråga 2. */
  closer: number;
  /** Vad som är viktigast just nu (bara v1 fråga 4). */
  priority: PulsePriority | null;
  /** Ja på frågan om kontakt (fråga 5 i båda). */
  contact: boolean;
};

/** Svaret på sin egen skala. */
export function pulseAnswerView(a: PulseAnswers): PulseAnswerView {
  if (a.v === 2) {
    const scale = { max: a.max, satisfiedFrom: a.satisfiedFrom };
    const ok = (n: number) => n >= scale.satisfiedFrom && n <= scale.max;
    return {
      version: 2, scale, overall: a.q1, satisfied: ok(a.q1), coach: a.q2, coachSatisfied: ok(a.q2), coachLow: a.q2 >= 1 && a.q2 < scale.satisfiedFrom,
      activities: a.q3, closer: a.q4, priority: null, contact: a.q5 === "ja",
    };
  }
  const ok = (n: number) => n >= PULSE_SCALE_V1.satisfiedFrom && n <= PULSE_SCALE_V1.max;
  return {
    version: 1, scale: PULSE_SCALE_V1, overall: a.q1, satisfied: ok(a.q1), coach: a.q3, coachSatisfied: ok(a.q3), coachLow: a.q3 <= 2,
    activities: null, closer: a.q2, priority: a.q4, contact: a.q5 === "ja",
  };
}

/** "4–6" – nöjd-intervallet på en skala. */
export const satisfiedRangeText = (s: PulseScale): string => `${s.satisfiedFrom}–${s.max}`;

/**
 * Nöjd-intervallen för en blandning av svar, i stigande ordning: "4–6", eller "4–5 och 4–6" när svar på den äldre enkäten ingår.
 * Utan svar: avtalets skala (fallback).
 */
export function satisfiedRangesText(views: readonly Pick<PulseAnswerView, "scale">[], fallback: PulseScale): string {
  const ranges = [...new Set(views.map((v) => satisfiedRangeText(v.scale)))].sort();
  return ranges.length ? ranges.join(" och ") : satisfiedRangeText(fallback);
}

/** Gruppen ett svar räknas i när andelar blandar enkäter eller skalor: enkäten och den sparade skalan ("v2:6/4"). */
const scaleGroup = (v: Pick<PulseAnswerView, "version" | "scale">): string => `v${v.version}:${v.scale.max}/${v.scale.satisfiedFrom}`;

/**
 * Blandar svaren enkäter eller skalor, med färre än minN svar i någon av dem? Då kan den lilla gruppen räknas fram ur en andel
 * över alla svar och en fördelning som visas för sig (5 svar på 1–6 och 1 svar på 1–5: totalen × 6 − den nya enkätens andel × 5
 * = det enda svaret på den äldre).
 */
export function mixedGroupTooSmall(views: readonly Pick<PulseAnswerView, "version" | "scale">[], minN: number): boolean {
  const groups = new Map<string, number>();
  for (const v of views) groups.set(scaleGroup(v), (groups.get(scaleGroup(v)) ?? 0) + 1);
  return groups.size > 1 && [...groups.values()].some((n) => n < minN);
}

/** Får en andel över de här svaren visas? Minst minN svar totalt och minst minN i varje enkät och skala (mixedGroupTooSmall). */
export const mixedShareAllowed = (views: readonly Pick<PulseAnswerView, "version" | "scale">[], minN: number): boolean =>
  views.length > 0 && views.length >= minN && !mixedGroupTooSmall(views, minN);

/** Ett utskick som räknas i svarsfrekvensen: länken har en token och gick till en kanal. */
export const isPulseSend = (inv: Pick<PulseInvite, "tokenHash" | "channel">): boolean => inv.tokenHash != null && inv.channel !== "none";

/** En fördelning: antal per värde 1–max och andelen nöjda – båda null när fördelningen har färre än minN svar. */
export type PulseDistribution = { n: number; counts: number[] | null; share: number | null };

export type PulseStats = {
  /** Utskick i perioden (isPulseSend). */
  invites: number;
  /** Alla svar i perioden. */
  responses: number;
  /** Andel av utskicken i perioden som besvarats (null utan utskick). */
  responseRate: number | null;
  /**
   * Andel nöjda på helhetsfrågan, varje svar på sin egen skala – null under minN, och null när svaren blandar enkäter eller
   * skalor och någon av dem har färre än minN svar (mixedShareAllowed).
   */
  satisfaction: number | null;
  /** Intervallen som andelen räknar ("4–6", eller "4–5 och 4–6" med svar på den äldre enkäten). */
  satisfiedRange: string;
  /** Puls & kvalitetsmätningen: svar på avtalets nuvarande skala. */
  current: {
    scale: PulseScale;
    n: number;
    overall: PulseDistribution;
    coach: PulseDistribution;
    activities: PulseDistribution;
    closer: PulseDistribution;
  };
  /** Den äldre enkäten (v1, 1–5). */
  old: {
    n: number;
    overall: PulseDistribution;
    closer: PulseDistribution;
    support: PulseDistribution;
    /** Fråga 4 – null under minN. */
    priorities: Partial<Record<PulsePriority, number>> | null;
  };
  /** Minst minN svar totalt. */
  enough: boolean;
  minN: number;
};

export type PulseDb = Pick<Db, "pulse_invites" | "pulse_responses" | "cases"> & Partial<Pick<Db, "demo_tags">>;
export type PulseOpts = { from?: LocalDate | null; to?: LocalDate | null; coachId?: string | null };

/** Fördelningen av värdena 1–max, med andelen nöjda – null under minN. */
export function pulseDistribution(values: readonly number[], scale: PulseScale, minN: number): PulseDistribution {
  const n = values.length;
  if (n < minN || n === 0) return { n, counts: null, share: null };
  const counts = Array.from({ length: scale.max }, (_, i) => values.filter((v) => v === i + 1).length);
  return { n, counts, share: values.filter((v) => v >= scale.satisfiedFrom && v <= scale.max).length / n };
}

/**
 * Aggregat för Puls & kvalitetsmätningen i perioden (standard: rullande 3 månader). Utskick som bara finns för prototypens
 * genomgång (pulslänken i demo_tags) räknas inte.
 */
export function pulseStats(db: PulseDb, opts: PulseOpts, env: Pick<DomainEnv, "cfg" | "now" | "contractStart">): PulseStats {
  const from = opts.from || windowStart("rolling_3m", env);
  const end = opts.to ? `${opts.to}T23:59` : "9999";
  const coachId = opts.coachId ?? null;
  const demo = new Set((db.demo_tags ?? []).filter((t) => t.entity === "pulse_invites").flatMap((t) => t.entityIds));
  const cases = byId(db.cases);
  const inv = db.pulse_invites.filter(
    (x) => isPulseSend(x) && x.sentAt >= from && x.sentAt <= end && !demo.has(x.id) && (!coachId || cases.get(x.caseId)?.leadCoachId === coachId),
  );
  const rs = db.pulse_responses.filter((x) => x.submittedAt >= from && x.submittedAt <= end && (!coachId || x.coachId === coachId));
  const views = rs.map((x) => pulseAnswerView(x.answers));
  const invIds = new Set(inv.map((i) => i.id));
  const minN = env.cfg.pulse.minNForAggregate;
  const scale = pulseScale(env.cfg);
  // Puls & kvalitetsmätningen: bara svar på avtalets nuvarande skala i fördelningarna (en annan skala skulle blanda staplarna).
  const cur = views.filter((v) => v.version === 2 && v.scale.max === scale.max && v.scale.satisfiedFrom === scale.satisfiedFrom);
  const old = views.filter((v) => v.version === 1);
  const oldPrio = rs.map((x, i) => (views[i].version === 1 ? views[i].priority : null)).filter((p): p is PulsePriority => p != null);
  const prio: Partial<Record<PulsePriority, number>> = {};
  for (const p of oldPrio) prio[p] = (prio[p] ?? 0) + 1;
  return {
    invites: inv.length,
    responses: rs.length,
    responseRate: inv.length ? rs.filter((x) => invIds.has(x.inviteId)).length / inv.length : null,
    // Varje enkät och skala i andelen för sig från minN – annars går en liten grupp att räkna fram ur fördelningarna.
    satisfaction: mixedShareAllowed(views, minN) ? views.filter((v) => v.satisfied).length / rs.length : null,
    satisfiedRange: satisfiedRangesText(views, scale),
    current: {
      scale,
      n: cur.length,
      overall: pulseDistribution(cur.map((v) => v.overall), scale, minN),
      coach: pulseDistribution(cur.map((v) => v.coach), scale, minN),
      activities: pulseDistribution(cur.map((v) => v.activities ?? 0), scale, minN),
      closer: pulseDistribution(cur.map((v) => v.closer), scale, minN),
    },
    old: {
      n: old.length,
      overall: pulseDistribution(old.map((v) => v.overall), PULSE_SCALE_V1, minN),
      closer: pulseDistribution(old.map((v) => v.closer), PULSE_SCALE_V1, minN),
      support: pulseDistribution(old.map((v) => v.coach), PULSE_SCALE_V1, minN),
      priorities: oldPrio.length >= minN ? prio : null,
    },
    enough: rs.length >= minN,
    minN,
  };
}
