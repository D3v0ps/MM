// Avtalskonfiguration (contracts.config) och Miljonbemannings interna regler (org_settings).
// CLAUDE.md punkt 4: avtalet är konfiguration – hårdkoda aldrig avtalsvärden. All konfiguration valideras med zod.
// SPEC §6.2 (Botkyrka). Värdena är exakt den gamla prototypens (prototyp/src/01-seed.js, CONFIG_BOT och S.orgConfig).
// Miljonmatch är kommunernas plattform: fler kommunavtal kan läggas till som konfiguration utan kodändring.
//
// "ATT_FASTSTÄLLA" = värdet ska bekräftas med kunden (SPEC §13). Värdet får ha en förklaring efter, t.ex.
// "ATT_FASTSTÄLLA (förslag: 5 arbetsdagar)". En regel med det värdet ska inte aktiveras – visa "Ej fastställt".
import { z } from "zod";
import { OUTCOME_EVENT_KINDS, STEP_ITEMS } from "@/data/schema";
// Mötesrapportens aktivitetstyper (mall 02) – den enda listan; konfigurationen får bara namnge typer som finns i den.
import { ACTIVITY_TYPES } from "@/data/seed/constants";
import { SWEDISH_E164 } from "./phone";
import { emailValid } from "./email";

// ---------------------------------------------------------------- ATT_FASTSTÄLLA
export const UNSET = "ATT_FASTSTÄLLA" as const;
/** Ett värde som ännu inte är fastställt, med eller utan förklaring efter. */
export type Unset = `${typeof UNSET}${string}`;
export const UnsetSchema = z.templateLiteral([UNSET, z.string()]);
/** Sant om värdet ska bekräftas (börjar med "ATT_FASTSTÄLLA"). */
export const isUnset = (v: unknown): v is Unset => typeof v === "string" && v.startsWith(UNSET);
/** Text som visas i stället för ett värde som inte är fastställt. */
export const UNSET_LABEL = "Ej fastställt";
/** Tillåt ett värde eller ATT_FASTSTÄLLA. */
const unsetOr = <S extends z.ZodType>(schema: S) => z.union([schema, UnsetSchema]);

/** Värdet som text: "Ej fastställt" om det inte är fastställt, annars formaterat (standard: String). */
export function configValueText<T>(v: T | Unset | null | undefined, format: (x: T) => string = (x) => String(x)): string {
  if (isUnset(v)) return UNSET_LABEL;
  if (v == null || v === "") return "–";
  return format(v as T);
}

/**
 * Förklaringen efter ATT_FASTSTÄLLA, i klarspråk (samma regler som prototypens adminvy):
 *   "ATT_FASTSTÄLLA (förslag: 5 arbetsdagar)"      -> "Förslag: 5 arbetsdagar"
 *   "ATT_FASTSTÄLLA (own | unit | all)"            -> "Alternativ: egna ärenden, enhetens ärenden eller alla"
 *   "ATT_FASTSTÄLLA enligt PUB-avtalet"            -> "Fastställs enligt PUB-avtalet"
 *   "ATT_FASTSTÄLLA"                               -> null
 */
export function unsetHint(v: unknown): string | null {
  if (!isUnset(v)) return null;
  const s = v.slice(UNSET.length).trim();
  if (!s) return null;
  if (s.startsWith("(") && s.endsWith(")")) {
    const inner = s.slice(1, -1).trim();
    if (/^förslag:/i.test(inner)) return `Förslag: ${inner.replace(/^förslag:\s*/i, "")}`;
    if (inner === "own | unit | all") return "Alternativ: egna ärenden, enhetens ärenden eller alla";
    const t = inner.replace(/\s*–\s*väljs genom test$/i, "");
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  return `Fastställs ${s}`;
}

// ---------------------------------------------------------------- Byggstenar
const LocalDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum ska skrivas ÅÅÅÅ-MM-DD");
const TimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Klockslag ska skrivas TT:MM");
const RegexSchema = z.string().min(1).refine((p) => {
  try {
    new RegExp(p);
    return true;
  } catch {
    return false;
  }
}, "Ogiltigt mönster");
const Share = z.number().min(0).max(1);
const PosInt = z.int().min(1);

/** Miljonbemannings personuppgiftsroll i avtalet. I kommunavtalen är kommunen personuppgiftsansvarig och MB biträde. */
export const DataRoleSchema = z.enum(["processor"]);
export type DataRole = z.infer<typeof DataRoleSchema>;
/** Beställningskanaler (samma värden som cases.source). */
export const OrderChannelSchema = z.enum(["email", "portal", "phone"]);
export type OrderChannel = z.infer<typeof OrderChannelSchema>;
/**
 * Prisenhet (price_items.unit, SPEC §6.1). Kommunavtalen faktureras per deltagare och vecka. bonus_step = ett bonussteg i
 * incitamentsmodellen (§7.17, beslut 2026-11-04): en prisrad per bonussteg, utan avtalsområde. Veckofaktureringen läser bara
 * participant_week (src/core/cases.ts priceItem) – bonusstegen faktureras bara på bonusfakturan (src/core/bonus-billing.ts).
 */
export const PriceUnitSchema = z.enum(["participant_week", "bonus_step"]);
export type PriceUnit = z.infer<typeof PriceUnitSchema>;
/** Avtalets enhet för den periodiska faktureringen (billing.unit): bara deltagarvecka. */
export const BillingUnitSchema = z.enum(["participant_week"]);
/** Vilka ärenden kommunens handläggare ser: egna, enhetens eller alla. */
export const VisibilityScopeSchema = z.enum(["own", "unit", "all"]);
export type VisibilityScope = z.infer<typeof VisibilityScopeSchema>;
export const KpiWindowSchema = z.enum(["rolling_6m", "rolling_3m", "since_start", "month"]);
export type KpiWindow = z.infer<typeof KpiWindowSchema>;
/** Mottagare av KPI-varningar. "controller" = chef/controller (rollen chef i appen). */
export const KpiNotifyRoleSchema = z.enum(["chef", "controller", "avtalsansvarig", "samordnare", "coach"]);
export type KpiNotifyRole = z.infer<typeof KpiNotifyRoleSchema>;
export const PulseOccasionSchema = z.enum(["week2", "exit", "periodic"]);
export type PulseOccasion = z.infer<typeof PulseOccasionSchema>;
export const EscalationLevelSchema = z.enum(["mindre", "större", "allvarlig", "hävning"]);
export type EscalationLevel = z.infer<typeof EscalationLevelSchema>;
/** Progressionsnivå 0–3 (SPEC §6.2). Sätts alltid av coachen, aldrig av AI (CLAUDE.md punkt 5). */
export type ProgressLevel = 0 | 1 | 2 | 3;
export const PROGRESS_LEVELS: readonly ProgressLevel[] = [0, 1, 2, 3];

// ---------------------------------------------------------------- Avsnitt
const CustomerVisibilitySchema = z.strictObject({
  /** Egna ärenden, enhetens eller alla. ATT_FASTSTÄLLA tills kommunen bestämt. */
  scope: unsetOr(VisibilityScopeSchema).optional(),
  /** Preliminärt värde som används så länge scope inte är fastställt (det mest begränsade: own). */
  prototypeScope: VisibilityScopeSchema.optional(),
  seesIndividualReports: z.boolean(),
  seesCoachNotes: z.boolean(),
  seesSlaStats: z.boolean().optional(),
  /**
   * Kommunen läser deltagarens röstmeddelanden (participant_voice_notes) när coachen granskat dem. Standard: nej –
   * röstmeddelandena är underlag för coachen (docs/PLAN-ROST.md).
   */
  seesParticipantVoiceNotes: z.boolean().optional(),
});

const ReportDeliverySchema = z.strictObject({
  channel: z.enum(["portal"]),
  /** Rapporter som bilaga i vanlig e-post (CLAUDE.md punkt 9: bara om avtalet uttryckligen tillåter). */
  emailAttachmentAllowed: z.boolean(),
  /**
   * Mejl till kommunens handläggare när veckorapporten om närvaro levereras (Karims beslut 2026-11-11: "Inga automatiska
   * utskick, kommunens handläggare ser närvaron när den är inloggad"). Saknas = inget mejl – också för ett avtal vars
   * konfiguration sparades före beslutet. Rapporten publiceras och syns som ny i portalen som förut. Månadsrapporten,
   * slutrapporten och orderbekräftelsen har alltid sina mejl (weeklyAttendanceEmail gäller bara veckorapporten).
   */
  weeklyAttendanceEmail: z.boolean().optional(),
});

const PhaseSchema = z.strictObject({ no: PosInt, name: z.string().min(1) });
const StuckRuleSchema = z.strictObject({
  phase: PosInt,
  maxDays: PosInt,
  /** Räknas inte som fastnat om praktik är planerad. */
  unlessPlacementPlanned: z.boolean().optional(),
});

const AreaKeySchema = z.string().regex(/^[a-z][a-z_]*$/, "Områdesnyckel: små bokstäver och understreck");
const ProgressionSchema = z
  .strictObject({
    scale: z.record(z.enum(["0", "1", "2", "3"]), z.string().min(1)),
    areas: z.array(AreaKeySchema).min(1),
    optionalAreas: z.array(AreaKeySchema),
    areaLabels: z.record(z.string(), z.string().min(1)),
    /** Observation krävs från och med den här nivån. */
    observationRequiredFromLevel: z.int().min(0).max(3),
    /**
     * Tydlig progression (beslut 2026-10-01): ett område på minst den här nivån. Botkyrka: 2. Räknas bara på de
     * obligatoriska områdena (areas) – de valfria räknas aldrig i statistik (progressionFlags nedan).
     */
    clearFromLevel: z.int().min(1).max(3),
    /** Någon progression: ett område på minst den här nivån. Botkyrka: 1. Högst clearFromLevel. */
    anyFromLevel: z.int().min(0).max(3),
    /**
     * Äldre fritext ("minst ett område på nivå >= 2"). Läses inte längre – talen ovan gäller. Finns kvar som valfritt fält så
     * att en sparad konfiguration med texten fortfarande validerar.
     */
    statDefinition: z.strictObject({ clear: z.string().min(1), any: z.string().min(1) }).optional(),
    /**
     * Delmål som blir Uppnått automatiskt när insatsen startar (Karims beslut 2026-12-02: "Så fort vi har startat en deltagare,
     * bocka i individuell plan och förbättrade handlingar direkt automatiskt. Det är det vi går igenom på det mötet."): id:n i
     * avtalets katalog (progress_goals). Saknas = inga (goalsAchievedAtStart nedan). Ett id som inte finns i avtalet eller är
     * inaktiverat hoppas över när insatsen startar (bara id:t loggas). Botkyrka: individuell plan, CV och personligt brev.
     */
    goalsAchievedAtStart: z.array(z.string().min(1).max(100)).max(20).optional(),
    /**
     * Avsnitt 4 Progression i månadsrapporten visar bara områdena från den här progressionsnivån (Karims beslut 2026-12-02: "I
     * progressions månadsrapporten ska det inte finnas med delmål som inte är uppnådda. Vi behöver inte skriva dem. Bara det som är
     * uppnått." – på frågan vilka nivåer: "Bara nivå 3"). Botkyrka: 3. Saknas = alla områden, som före beslutet (reportFromLevel
     * nedan). Bara visningen: månadsbedömningen, beställarrapporten och resultatfilen räknar som förut.
     */
    reportFromLevel: z.int().min(1).max(3).optional(),
  })
  .superRefine((p, ctx) => {
    for (const key of [...p.areas, ...p.optionalAreas]) {
      if (!p.areaLabels[key]) ctx.addIssue({ code: "custom", message: `Etikett saknas för progressionsområdet ${key}`, path: ["areaLabels", key] });
    }
    if (p.goalsAchievedAtStart && new Set(p.goalsAchievedAtStart).size !== p.goalsAchievedAtStart.length) {
      ctx.addIssue({ code: "custom", message: "Samma delmål står två gånger i goalsAchievedAtStart", path: ["goalsAchievedAtStart"] });
    }
    if (p.anyFromLevel > p.clearFromLevel) {
      ctx.addIssue({ code: "custom", message: "Någon progression (anyFromLevel) kan inte kräva en högre nivå än tydlig progression (clearFromLevel)", path: ["anyFromLevel"] });
    }
  });

const ResultSchema = z.strictObject({
  definition: z.string().min(1),
  /** Preliminär definition som används tills definitionen är fastställd (visas som preliminär). */
  prototypeDefinition: z.string().optional(),
  /** Avslutsorsaker som räknas som resultat (cases.end_reason). */
  countsAsResult: z.array(z.string().min(1)).min(1),
  excludedFromDenominator: unsetOr(z.array(z.string().min(1))),
  /** Preliminärt: avslutsorsaker som inte räknas i nämnaren tills excludedFromDenominator är fastställt. */
  prototypeExcluded: z.array(z.string().min(1)).optional(),
  requiresVerification: z.boolean(),
});

const KpiSchema = z.strictObject({
  key: z.string().min(1),
  label: z.string().min(1).optional(),
  windows: z.array(KpiWindowSchema).optional(),
  contractTarget: Share.optional(),
  internalTarget: unsetOr(Share).optional(),
  /** Minsta antal avslutade för att värdet ska visas som annat än preliminärt. */
  minN: PosInt.optional(),
  notify: z.strictObject({ belowInternal: z.array(KpiNotifyRoleSchema), belowContract: z.array(KpiNotifyRoleSchema) }).optional(),
});

/** Tidsgräns: exakt en av minuter, arbetsdagar eller kalenderdagar. */
const WithinSchema = z
  .strictObject({ minutes: PosInt.optional(), workingDays: PosInt.optional(), days: PosInt.optional() })
  .refine((w) => [w.minutes, w.workingDays, w.days].filter((x) => x != null).length === 1, "Ange exakt en av minutes, workingDays eller days");
export type Within = z.infer<typeof WithinSchema>;

const SlaRuleSchema = z.strictObject({
  key: z.string().min(1),
  label: z.string().min(1).optional(),
  /** Startpunkt, t.ex. avrop_mottaget, avslutsdatum, bestallning. */
  from: z.string().min(1).optional(),
  within: unsetOr(WithinSchema).optional(),
  /** Beskrivning av förfallotiden, t.ex. "måndag 10:00 för föregående vecka", eller ATT_FASTSTÄLLA. */
  due: z.string().min(1).optional(),
  /** Veckodag (0 = måndag) och klockslag för veckovisa tidsgränser. */
  weekday: z.int().min(0).max(6).optional(),
  time: TimeSchema.optional(),
  /** Sköts automatiskt av systemet (t.ex. ordererkännande). */
  automatic: z.boolean().optional(),
  /** Förslag som används preliminärt så länge regeln inte är fastställd. */
  proposal: z.strictObject({ nthWorkingDay: PosInt.optional(), workingDays: PosInt.optional() }).optional(),
});

/**
 * Automatisk avvikelse vid ogiltig frånvaro (Karims beslut 2026-11-25): "Om man har över 20% ogiltig frånvaro så ska man dyka
 * upp i avvikelser." Per kalendermånad: andelen ogiltig frånvaro av deltagarens registrerade tillfällen i månaden – avvikelsen
 * skapas när andelen är över percentAbove procent (heltal, exakt gränsen räcker inte) och minst minSessions tillfällen är
 * registrerade. Saknas nyckeln är regeln avstängd. Reglerna i src/core/deviations.ts.
 */
export const InvalidAbsenceDeviationSchema = z.strictObject({
  percentAbove: z.int().min(1).max(99),
  minSessions: PosInt,
});
export type InvalidAbsenceDeviationRule = z.infer<typeof InvalidAbsenceDeviationSchema>;
const AttendanceSchema = z.strictObject({
  sameDayNoticeOnInvalidAbsence: unsetOr(z.boolean()),
  repeatedAbsenceRule: z.strictObject({ absentInvalid: PosInt, withinDays: PosInt }),
  /** Automatisk avvikelse vid ogiltig frånvaro (valfri – saknas nyckeln är regeln avstängd, Karims beslut 2026-11-25). */
  invalidAbsenceDeviation: InvalidAbsenceDeviationSchema.optional(),
});
// ---- Veckoplan (beslut 2026-10-08, skarp drift): standardtillfällena som skapas när insatsen startar.
/** Tillfällen som en veckoplan kan innehålla (delmängd av activities.kind). */
export const WEEK_PLAN_KINDS = ["möte", "yrkesmoment", "praktikdag"] as const;
export type WeekPlanKind = (typeof WEEK_PLAN_KINDS)[number];
/**
 * En rad i avtalets standardveckoplan. weekday 0–4 = måndag–fredag; "first_meeting" = första mötets veckodag (och tid om
 * time saknas). Helgdagar hoppas alltid över när tillfällena skapas (src/core/schedule.ts).
 */
const WeekPlanDaySchema = z
  .strictObject({
    weekday: z.union([z.int().min(0).max(4), z.literal("first_meeting")]),
    kind: z.enum(WEEK_PLAN_KINDS),
    time: TimeSchema.optional(),
    durationMin: PosInt,
    location: z.string().min(1),
  })
  .refine((d) => d.time != null || d.weekday === "first_meeting", "Klockslag krävs för alla dagar utom första mötets dag");
export type WeekPlanDay = z.infer<typeof WeekPlanDaySchema>;
const ActivitiesSchema = z.strictObject({
  /** Standardveckoplanen som föreslås när insatsen startar. Utan avsnittet föreslås bara coachträffen på första mötets dag. */
  defaultWeekPlan: z.array(WeekPlanDaySchema).max(10).optional(),
});

const PatternRuleSchema = z.strictObject({ required: z.boolean(), pattern: RegexSchema });
const BillingSchema = z.strictObject({
  unit: BillingUnitSchema,
  /** Debiterbar vecka = varje ISO-vecka med minst en inskriven dag, utom pausade veckor (SPEC §3.1). */
  billableWeekRule: z.enum(["every_iso_week_with_at_least_one_enrolled_day_excluding_paused_weeks"]),
  flagZeroAttendanceWeeks: z.boolean(),
  /** Veckan faktureras i månaden där torsdagen infaller. */
  weekToMonthRule: z.enum(["iso_thursday"]),
  /**
   * En faktura per avtal och månad med en rad per ärende (beslut 2026-10-07, synpunkt #13), eller en faktura per ärende och
   * månad. "contract_and_month" kräver collectiveInvoiceAllowed (samlingsfaktura – kontrolleras i crossCheck).
   */
  invoicePer: z.enum(["case_and_month", "contract_and_month"]),
  collectiveInvoiceAllowed: z.boolean(),
  /** Kommunens beställarreferens (8–10 siffror). */
  buyerReference: PatternRuleSchema,
  /** Kommunens inköpsordernummer (nio siffror som börjar med 99). Aldrig våra egna nummer. */
  purchaseOrderNumber: PatternRuleSchema,
  invoicedObject: z.enum(["case_number"]),
  showAccruedAndRemaining: z.boolean(),
  separatePeriodicFromOther: z.boolean(),
  paymentTermsDays: PosInt,
  unbilledWarningDays: PosInt,
  format: z.string().min(1),
  fallback: z.array(z.string().min(1)),
  /**
   * Fakturera från planerat startdatum (Karims beslut 2026-11-25: "vi kan fakturera för deltagare som är inskrivna hos oss även
   * fast de inte har startats – vi har fått beställning så vi har rätt till det"). En bekräftad beställning faktureras med
   * veckomodellen från planerat startdatum i orderbekräftelsen (cases.planned_start, annars första mötets dag) till starten eller
   * avslutet – veckorna märks "Ej startad" (src/core/billing.ts). Saknas eller false = som förut: från startdatumet. Påslaget
   * gäller också veckor bakåt i tiden som inte är fakturerade.
   */
  billFromPlannedStart: z.boolean().optional(),
  /**
   * Från vilken månad ett byte av yrkesområde gäller fakturan och kommunens rapporter (Karims beslut 2026-12-02: "vi vill att det
   * ska faktureras / ändras redan i december"): "change_month" = från bytesmånaden, "next_month" = från månaden efter bytet (som
   * före beslutet). Saknas nyckeln gäller bytesmånaden (DEFAULT_AREA_CHANGE_FROM, areaChangeFrom nedan) – samma standard i
   * databasen (mm.area_change_effective_month, 0049). Regeln gäller alla byten i avtalet, också de som redan är gjorda: ändras
   * värdet måste bytenas månad räknas om (docs/DRIFT.md).
   */
  areaChangeFrom: z.enum(["change_month", "next_month"]).optional(),
});

/** Från vilken månad ett byte av yrkesområde gäller fakturan och kommunens rapporter (billing.areaChangeFrom). */
export type AreaChangeFrom = "change_month" | "next_month";
/**
 * Standard för ett avtal utan billing.areaChangeFrom: bytesmånaden (Karims beslut 2026-12-02 – en regel för alla byten). Säkert
 * därför att ett byte registreras med aktuell tid (triggern i 0036, högst 10 minuter från klockan) och bytesmånadens faktura först
 * kan godkännas och skapas när månaden är slut (monthEnded i src/core/billing.ts) – bytesmånaden har aldrig en skapad faktura när
 * bytet görs. Månadsrapporten för bytesmånaden skapas också först efter månadsskiftet. Samma standard i databasen (0049), så att
 * appen och triggern aldrig räknar olika när nyckeln saknas.
 */
export const DEFAULT_AREA_CHANGE_FROM: AreaChangeFrom = "change_month";
/**
 * Regeln för avtalet. Tar emot konfigurationen som den står i databasen (också utan validering – policy.ts läser den som rå data):
 * bara "next_month" ger månaden efter, allt annat bytesmånaden – exakt som mm.area_change_effective_month (0049).
 */
export function areaChangeFrom(cfg: unknown): AreaChangeFrom {
  const v = (cfg as { billing?: { areaChangeFrom?: unknown } } | null | undefined)?.billing?.areaChangeFrom;
  return v === "next_month" ? "next_month" : DEFAULT_AREA_CHANGE_FROM;
}

// ---- Bonus: incitamentsmodellen (SPEC §7.17, beslut 2026-11-04 – Botkyrka har godtagit modellen)
/** Bonusstegen 1–5 (aldrig "nivå" – deltagarna har redan nivåer 1–5). */
export const BONUS_STEPS = [1, 2, 3, 4, 5] as const;
export type BonusStep = (typeof BONUS_STEPS)[number];
const BonusStepSchema = z.strictObject({
  step: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  /** Bonusstegets namn, t.ex. "Arbete eller studier". */
  label: z.string().min(1).max(80),
  /** Prisradens kod i price_items (unit bonus_step) – beloppet står i prislistan, aldrig i konfigurationen. */
  priceItemCode: z.string().min(1).max(40),
});
/**
 * Bonus (fas 3). Äldre form (produktionen före beslutet): { enabled: false, model, separateInvoice } – den validerar fortfarande.
 * När enabled är true krävs hela modellen (superRefine): taket per deltagare i öre (capOre – det enda beloppet i
 * konfigurationen; stegens belopp står i prislistan), att stegen aldrig avräknas (offset "never"), närvarogränsen för steg 1,
 * snabbhetspremiens veckor, hållbarhetens månader, fönstret efter insatsen och händelsetyperna för steg 2 och 3, och exakt
 * stegen 1–5 en gång var. Modellen får inte vara ATT_FASTSTÄLLA när bonus är påslagen.
 */
const BonusSchema = z
  .strictObject({
    enabled: z.boolean(),
    model: z.string().min(1),
    /**
     * true = egen bonusfaktura per avtal och månad, skild från månadens faktura (beslutet 2026-11-04); false = stegen står på månadens
     * faktura med deltagarveckorna, en rad per anspråk (Karims beslut 2026-12-03: "Dem ska gå iväg i samma faktura").
     */
    separateInvoice: z.boolean(),
    /** Taket per deltagare (ärende), öre exkl. moms. */
    capOre: z.int().min(1).optional(),
    /** "never" = tidigare steg avräknas aldrig: stegen läggs ihop upp till taket (Karims beslut 2026-11-04). */
    offset: z.enum(["never"]).optional(),
    /** Steg 1: minsta närvarograd i procent (från start till i dag eller slutdatum). */
    attendanceMinPercent: z.int().min(1).max(100).optional(),
    /** Steg 5: steg 3 nås senast så här många veckor från start. */
    speedWeeks: PosInt.optional(),
    /** Steg 4: arbetet eller studierna kvarstår så här många månader efter resultatdatum. */
    sustainMonths: PosInt.optional(),
    /** Steg 3: "i anslutning till insatsen" = under insatsen eller högst så här många månader efter slutdatum. */
    resultWindowMonthsAfterEnd: z.int().min(0).optional(),
    /** Händelsetyper som ger förslag till steg 2 (under insatsen). */
    step2EventKinds: z.array(z.enum(OUTCOME_EVENT_KINDS)).min(1).optional(),
    /** Händelsetyper som ger förslag till steg 3 (med registrerad verifiering). */
    step3EventKinds: z.array(z.enum(OUTCOME_EVENT_KINDS)).min(1).optional(),
    /** Stegen 1–5, exakt en gång var. */
    steps: z.array(BonusStepSchema).optional(),
    /**
     * Delmål (Karims beslut 2026-11-11): hur många uppnådda delmål som krävs för att en punkt i steg 1–2 ska vara uppfylld, per
     * punkt (STEP_ITEMS i src/data/schema.ts). En punkt som inte står här kräver ett. Botkyrka: förbättrade ansökningshandlingar
     * kräver två.
     */
    stepItemMin: z.partialRecord(z.enum(STEP_ITEMS), z.int().min(1).max(20)).optional(),
    /**
     * Aktiviteter före progressionsersättning (Karims beslut 2026-12-02: "All progression ska speglas i aktiviteter, aktiviteter
     * måste vara ikryssat innan det ens är möjligt att begära progressionsersättning"): per punkt i steg 1–2 de aktivitetstyper
     * (mötesrapportens Genomförda aktiviteter, ACTIVITY_TYPES) varav minst en ska vara ikryssad i en godkänd mötesrapport för att
     * punkten ska räknas (src/core/step-activities.ts). En punkt som inte står här kräver ingen aktivitet; saknas avsnittet gäller
     * regeln inte alls (som före beslutet).
     */
    stepItemActivities: z.partialRecord(z.enum(STEP_ITEMS), z.array(z.enum(ACTIVITY_TYPES)).min(1).max(ACTIVITY_TYPES.length)).optional(),
    /**
     * Händelsernas aktiviteter (samordnarens standard för SPEC §13 fråga 43, Karims godkända koppling mellan punkterna och aktiviteterna
     * använd på händelserna, öppen för Karim): ett anspråk på steg 2 från en händelse av typen kräver att minst en av aktiviteterna är
     * ikryssad i en godkänd mötesrapport (src/core/step-activities.ts eventActivityGate). Bara händelsetyper i step2EventKinds. En typ
     * som inte står här prövas som förut mot alla aktiviteter för punkterna i steg 2.
     */
    eventActivities: z.partialRecord(z.enum(OUTCOME_EVENT_KINDS), z.array(z.enum(ACTIVITY_TYPES)).min(1).max(ACTIVITY_TYPES.length)).optional(),
    /**
     * När progressionen faktureras (Karims beslut 2026-12-03): "submitted" = när anspråket skickas till kommunen – raden står på
     * fakturan för månaden då det skickades, och ett avslag eller ett återtagande krediteras på nästa faktura; "approved" = när
     * kommunen godkänner (beslutet 2026-11-04). Saknas: "approved". Gäller alla fem stegen (steg 4 och 5 behåller sina regler för
     * när de kan skickas) – src/core/bonus-billing.ts.
     */
    invoiceOn: z.enum(["submitted", "approved"]).optional(),
    /**
     * Steg 1 – progressionsbedömning före och efter (Karims beslut 2026-12-03: "Kartläggning + en månadsbedömning"): intakeApproved =
     * en godkänd kartläggning (före) krävs; minApprovedMonthly = så många godkända månadsbedömningar (efter). Saknas: ingen
     * kartläggning och två månadsbedömningar (före och efter, beslutet 2026-11-04).
     */
    step1Evidence: z.strictObject({ intakeApproved: z.boolean(), minApprovedMonthly: z.int().min(0).max(24) }).optional(),
  })
  .superRefine((b, ctx) => {
    for (const [item, types] of Object.entries(b.stepItemActivities ?? {})) {
      if (types && new Set(types).size !== types.length) ctx.addIssue({ code: "custom", message: "Samma aktivitet står två gånger för punkten", path: ["stepItemActivities", item] });
    }
    for (const [kind, types] of Object.entries(b.eventActivities ?? {})) {
      if (types && new Set(types).size !== types.length) ctx.addIssue({ code: "custom", message: "Samma aktivitet står två gånger för händelsen", path: ["eventActivities", kind] });
      if (!(b.step2EventKinds ?? []).includes(kind as (typeof OUTCOME_EVENT_KINDS)[number])) {
        ctx.addIssue({ code: "custom", message: "Händelsen ger inget förslag till steg 2 (step2EventKinds)", path: ["eventActivities", kind] });
      }
    }
    if (b.step1Evidence && !b.step1Evidence.intakeApproved && b.step1Evidence.minApprovedMonthly < 1) {
      ctx.addIssue({ code: "custom", message: "Steg 1 kräver minst en bedömning före och efter", path: ["step1Evidence"] });
    }
    if (!b.enabled) return;
    if (isUnset(b.model)) ctx.addIssue({ code: "custom", message: "Bonus kan inte slås på medan modellen inte är fastställd", path: ["model"] });
    const required = ["capOre", "offset", "attendanceMinPercent", "speedWeeks", "sustainMonths", "resultWindowMonthsAfterEnd", "step2EventKinds", "step3EventKinds", "steps"] as const;
    for (const k of required) if (b[k] === undefined) ctx.addIssue({ code: "custom", message: `Bonus är påslagen men ${k} saknas`, path: [k] });
    if (b.steps) {
      const nos = b.steps.map((s) => s.step).sort((x, y) => x - y);
      if (nos.join(",") !== BONUS_STEPS.join(",")) ctx.addIssue({ code: "custom", message: "Bonusstegen ska vara 1–5, exakt en gång var", path: ["steps"] });
      if (new Set(b.steps.map((s) => s.priceItemCode)).size !== b.steps.length) ctx.addIssue({ code: "custom", message: "Prisradernas koder måste vara unika", path: ["steps"] });
    }
  });
/**
 * Ett utskick i Puls & kvalitetsmätningen (Karims beslut 2026-11-25): mejl till avtalets deltagare sendOn kl. sendAt
 * (standard 09:00, campaignAt), en påminnelse remindOn till dem som inte svarat och samma länk till och med validThrough 23:59.
 * Nyckeln ("2026-12") ingår i länkens id ("pi-<nyckel>-<ärende>") och är unik i avtalet.
 */
const PulseCampaignSchema = z.strictObject({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, "Nyckel: små bokstäver, siffror och bindestreck, t.ex. 2026-12"),
  sendOn: LocalDateSchema,
  /** Klockslaget sendOn (Stockholms tid). Saknas: 09:00 (campaignAt). */
  sendAt: TimeSchema.optional(),
  /** Påminnelsen (samma klockslag). Saknas: ingen påminnelse. */
  remindOn: LocalDateSchema.optional(),
  /** Sista dagen länken gäller (till och med 23:59). */
  validThrough: LocalDateSchema,
});
export type PulseCampaign = z.infer<typeof PulseCampaignSchema>;

const PulseSchema = z
  .strictObject({
    occasions: z.array(PulseOccasionSchema),
    periodicEveryDays: PosInt,
    languages: z.array(z.string().min(2)).min(1),
    /** Aggregat visas först från så här många svar. */
    minNForAggregate: PosInt,
    /** Skalans högsta värde i Puls & kvalitetsmätningen (Botkyrka 6, som Kammarkollegiets nöjdhetsmätning). Läses via pulseScale. */
    scaleMax: z.int().min(2).max(10).optional(),
    /** Nöjd = från det här värdet till och med scaleMax (Botkyrka 4, alltså 4–6). Läses via pulseScale. */
    satisfiedFrom: z.int().min(1).optional(),
    /** Utskicken (Karims beslut 2026-11-25). Läses via pulseCampaigns. */
    campaigns: z.array(PulseCampaignSchema).optional(),
  })
  .superRefine((p, ctx) => {
    if ((p.scaleMax === undefined) !== (p.satisfiedFrom === undefined)) {
      ctx.addIssue({ code: "custom", message: "Ange både scaleMax och satisfiedFrom, eller ingen av dem", path: [p.scaleMax === undefined ? "scaleMax" : "satisfiedFrom"] });
    }
    if (p.scaleMax !== undefined && p.satisfiedFrom !== undefined && p.satisfiedFrom > p.scaleMax) {
      ctx.addIssue({ code: "custom", message: "satisfiedFrom kan inte vara större än scaleMax", path: ["satisfiedFrom"] });
    }
    const cs = p.campaigns ?? [];
    // Utskick utan skala skulle tolka svaren på en gissad skala – stoppa i stället (pulseScale kastar också).
    if (cs.length > 0 && p.scaleMax === undefined) ctx.addIssue({ code: "custom", message: "Utskick kräver skalan (scaleMax och satisfiedFrom)", path: ["scaleMax"] });
    if (new Set(cs.map((c) => c.key)).size !== cs.length) ctx.addIssue({ code: "custom", message: "Utskickens nycklar måste vara unika", path: ["campaigns"] });
    cs.forEach((c, i) => {
      if (c.validThrough < c.sendOn) ctx.addIssue({ code: "custom", message: "validThrough kan inte vara före sendOn", path: ["campaigns", i, "validThrough"] });
      if (c.remindOn !== undefined && (c.remindOn <= c.sendOn || c.remindOn > c.validThrough)) {
        ctx.addIssue({ code: "custom", message: "remindOn ska vara efter sendOn och senast validThrough", path: ["campaigns", i, "remindOn"] });
      }
    });
    // Två utskick samtidigt i samma avtal skulle ge två länkar till samma deltagare – perioderna får inte överlappa.
    const sorted = [...cs].sort((a, b) => (a.sendOn < b.sendOn ? -1 : a.sendOn > b.sendOn ? 1 : 0));
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].sendOn <= sorted[i - 1].validThrough) {
        ctx.addIssue({ code: "custom", message: `Utskicken ${sorted[i - 1].key} och ${sorted[i].key} överlappar`, path: ["campaigns"] });
      }
    }
  });
// ---- Statistik i rapporterna (Karims beslut 2026-11-25)
/** Längsta namnet på en kommundel, ett område eller en åldersgrupp. */
export const STAT_LABEL_MAX = 60;
/** Kommundelens och områdets nyckel – samma form som kontrollen cases_home_district_format (0046). */
export const DistrictKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, "Nyckel: gemener, siffror och understreck, börjar med en bokstav (högst 40 tecken)");
const StatLabelSchema = z.string().min(1).max(STAT_LABEL_MAX).refine((s) => s.trim() === s, "Namnet får inte börja eller sluta med mellanslag");
/**
 * Kommunens indelning i kommundelar (Karims beslut 2026-11-25): områdena (regions, t.ex. norra och södra Botkyrka) i den ordning
 * de visas, och kommundelarna (items) med sitt område. Kommunen väljer kommundel i beställningen (cases.home_district = nyckeln);
 * den interna månadsrapportens statistik räknar delsummor per område i den här ordningen (beställarrapporten har ingen kommundel,
 * Karims beslut 2026-12-02). Inget område eller ingen kommundel hårdkodas – bara "Uppgift
 * saknas" finns i koden. Ett avtal utan avsnittet frågar inte efter kommundel och visar ingen tabell för den.
 */
const DistrictsSchema = z
  .strictObject({
    regions: z.array(z.strictObject({ key: DistrictKeySchema, label: StatLabelSchema })),
    items: z.array(z.strictObject({ key: DistrictKeySchema, label: StatLabelSchema, region: DistrictKeySchema })),
  })
  .superRefine((d, ctx) => {
    if (!d.regions.length) ctx.addIssue({ code: "custom", message: "Kommundelarna behöver minst ett område", path: ["regions"] });
    const dup = (xs: readonly string[]) => new Set(xs).size !== xs.length;
    if (dup(d.regions.map((r) => r.key))) ctx.addIssue({ code: "custom", message: "Områdenas nycklar måste vara unika", path: ["regions"] });
    if (dup(d.regions.map((r) => r.label.toLowerCase()))) ctx.addIssue({ code: "custom", message: "Områdenas namn måste vara unika", path: ["regions"] });
    if (dup(d.items.map((x) => x.key))) ctx.addIssue({ code: "custom", message: "Kommundelarnas nycklar måste vara unika", path: ["items"] });
    if (dup(d.items.map((x) => x.label.toLowerCase()))) ctx.addIssue({ code: "custom", message: "Kommundelarnas namn måste vara unika", path: ["items"] });
    const regions = new Set(d.regions.map((r) => r.key));
    d.items.forEach((x, i) => {
      if (!regions.has(x.region)) ctx.addIssue({ code: "custom", message: `Området ${x.region} finns inte`, path: ["items", i, "region"] });
    });
  });
/**
 * En åldersgrupp i statistiken: från och med min till och med max år (max saknas = och äldre, bara i den sista gruppen).
 * Åldern är rapportmånadens år minus födelseåret (src/core/statistics.ts).
 */
const AgeGroupSchema = z
  .strictObject({ label: StatLabelSchema, min: z.int().min(0).max(130), max: z.int().min(0).max(130).optional() })
  .refine((g) => g.max === undefined || g.max >= g.min, { message: "max måste vara minst min", path: ["max"] });
const StatisticsSchema = z
  .strictObject({
    onRequestMaxPerYear: PosInt,
    free: z.boolean(),
    /** Åldersgrupperna i statistiken, stigande och utan överlapp (Karims beslut 2026-11-25). Saknas = ingen tabell för ålder. */
    ageGroups: z.array(AgeGroupSchema).min(1).optional(),
  })
  .superRefine((st, ctx) => {
    const gs = st.ageGroups ?? [];
    gs.forEach((g, i) => {
      if (g.max === undefined && i !== gs.length - 1) ctx.addIssue({ code: "custom", message: "Bara den sista åldersgruppen kan sakna max", path: ["ageGroups", i, "max"] });
      const prev = gs[i - 1];
      if (prev && (prev.max === undefined || g.min <= prev.max)) ctx.addIssue({ code: "custom", message: "Åldersgrupperna ska vara stigande och utan överlapp", path: ["ageGroups", i, "min"] });
    });
    if (new Set(gs.map((g) => g.label.toLowerCase())).size !== gs.length) ctx.addIssue({ code: "custom", message: "Åldersgruppernas namn måste vara unika", path: ["ageGroups"] });
  });
const TerminationSchema = z.strictObject({ returnDataWithinDays: PosInt, deleteAfterReturn: z.boolean() });
const EscalationStepSchema = z.strictObject({ step: z.int().min(0), level: EscalationLevelSchema, text: z.string().min(1) });
const PenaltiesSchema = z.strictObject({
  /** Vite per tillfälle vid avvikelse, i öre. */
  deviationOre: z.int().min(0),
  /** Vite vid bristfällig löpande information, i öre. */
  insufficientInformationOre: z.int().min(0),
});
// ---- AI-stöd och röstinspelning (SPEC §8, docs/PLAN-ROST.md, beslut 2026-09-30)
/**
 * AI-leverantörer som ett avtal kan godkänna. vertex_eu = Gemini via Google Cloud Vertex AI, EU multi-region-endpoint
 * (aiplatform.eu.rep.googleapis.com, location eu) – aldrig AI Studio-nyckel eller global endpoint (CLAUDE.md).
 * Modellen är en miljövariabel (MM_AI_MODEL). Vilken adapter servern kör (vertex eller simulerad) styrs av MM_AI_PROVIDER.
 */
export const AI_PROVIDERS = ["vertex_eu"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];
export const AI_PROVIDER_LABEL: Record<AiProvider, string> = { vertex_eu: "Gemini Flash via Google Cloud Vertex AI (EU)" };
/** De tre inspelningsflödena: coachens avstämning, kommunens handläggare ("Tala in") och deltagarens egen inspelning via länk. */
export const RECORDING_KINDS = ["coach", "customer", "participant"] as const;
export type RecordingKind = (typeof RECORDING_KINDS)[number];
/** Språk för transkribering och deltagarens inspelning (ISO 639-1). */
const LanguageCodeSchema = z.string().regex(/^[a-z]{2}$/, "Språkkod: två små bokstäver, t.ex. sv");
const RecordingFlagsSchema = z.strictObject({
  /** Coachen spelar in avstämningen live eller laddar upp en ljudfil (kräver deltagarens samtycke, consents). */
  coach: z.boolean(),
  /** Kommunens handläggare talar in text (beställningens bakgrund, meddelanden). Inget ljud sparas. */
  customer: z.boolean(),
  /** Deltagaren spelar in via en länk utan inloggning (samtycke i länken). Inget ljud sparas. */
  participant: z.boolean(),
  /** När kommunen skriftligen godkände inspelningen för de påslagna delarna. Krävs om någon del är påslagen. */
  approvedByCustomerOn: LocalDateSchema.nullable(),
});
const AiSchema = z
  .strictObject({
    /** Godkänd AI-leverantör för avtalet, eller ATT_FASTSTÄLLA (då körs ingen AI – bara den simulerade i test). */
    provider: unsetOr(z.enum(AI_PROVIDERS)),
    /** Kommunens godkännande av inspelade avstämningar (SPEC §3.1). Visas i administrationen. */
    recordingApprovedByCustomer: LocalDateSchema.nullable(),
    /** Vilka inspelningsflöden som är påslagna i avtalet. Utan avsnittet är allt avstängt. */
    recording: RecordingFlagsSchema,
    /** Längsta inspelning i minuter per flöde. */
    maxMinutes: z.strictObject({ coach: PosInt, customer: PosInt, participant: PosInt }),
    /** Språk som deltagaren kan spela in på och som transkriberas (översätts till svenska). Svenska måste finnas med. */
    languages: z.array(LanguageCodeSchema).min(1),
    /** Så många dagar gäller deltagarens inspelningslänk. */
    participantLinkValidDays: PosInt,
  })
  .superRefine((ai, ctx) => {
    if (!ai.languages.includes("sv")) ctx.addIssue({ code: "custom", message: "Svenska (sv) måste finnas bland språken", path: ["languages"] });
    if (new Set(ai.languages).size !== ai.languages.length) ctx.addIssue({ code: "custom", message: "Språken måste vara unika", path: ["languages"] });
    const on = RECORDING_KINDS.some((k) => ai.recording[k]);
    if (on && !ai.recording.approvedByCustomerOn) {
      ctx.addIssue({ code: "custom", message: "Inspelning kräver kommunens skriftliga godkännande (datum)", path: ["recording", "approvedByCustomerOn"] });
    }
  });
/**
 * Äldre: beställningens omfattning i veckor (min–max). Läses inte längre – omfattningen är månader (orderPeriods, beslut
 * 2026-10-07). Finns kvar som valfritt fält så att en sparad konfiguration med avsnittet fortfarande validerar.
 */
const OrderWeeksSchema = z.strictObject({ min: PosInt, max: PosInt, note: z.string() }).refine((w) => w.max >= w.min, "max måste vara minst min");
/**
 * Beställningens omfattning (synpunkt #3 och #5, beslut 2026-10-07): alternativen i månader (Botkyrka 6 och 12) och om
 * kommunen kan välja "Annan tidsperiod" (då anges slutdatum och en motivering). Planerat slutdatum räknas fram med
 * orderPeriodEnd (src/core/time.ts): preliminärt från önskat startdatum i beställningen, och från första mötets dag när
 * beställningen accepteras eller mötet bokas om (beslut 7, 2026-10-08).
 */
const OrderPeriodsSchema = z
  .strictObject({ months: z.array(PosInt).min(1), allowOther: z.boolean() })
  .refine((o) => new Set(o.months).size === o.months.length, "Månaderna måste vara unika");
/** E-postdomän utan @, t.ex. "botkyrka.se". */
const EmailDomainSchema = z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Domän: små bokstäver, t.ex. botkyrka.se (utan @)");
/**
 * Självregistrering (beslut 2026-10-07, synpunkt #2): alla med en e-postadress på en av domänerna kan själva skapa ett konto
 * i portalen och blir kommunens handläggare. Domänen måste dessutom finnas bland beställarens tillåtna domäner
 * (organizations.email_domains) – båda listorna krävs (src/core/self-registration.ts). Kräver att handläggaren bara ser sina
 * egna beställningar (customerVisibility, kontrolleras i crossCheck): enheten är fritext som handläggaren skriver själv.
 */
const SelfRegistrationSchema = z.strictObject({ emailDomains: z.array(EmailDomainSchema).min(1) });
/**
 * Äldre: gallring av bilagor per avtal (beslut 2026-10-07). Läses inte längre – bilagor i ett ärende gallras aldrig automatiskt
 * utan tas bort för hand av Miljonbemanning tidigast när ärendet är avslutat (beslut 5, 2026-10-08, svar till Botkyrka).
 * Finns kvar som valfritt fält så att en sparad konfiguration med avsnittet fortfarande validerar. Uppladdningar som aldrig
 * kopplades till en beställning raderas alltid efter ett dygn (plattformsregel, inte ett avtalsvärde).
 */
const RetentionRulesSchema = z.strictObject({ attachmentsAfterCloseDays: unsetOr(PosInt) });

/** Längsta namnet på kommunens avtalsansvarig. */
export const CUSTOMER_CONTACT_NAME_MAX = 80;
/** Längsta e-postadressen (samma gräns som hasEmail i src/core/contact.ts). */
export const CUSTOMER_CONTACT_EMAIL_MAX = 254;
/**
 * Kommunens avtalsansvarig – kontaktpersonen för avtalet hos kommunen (Karims beslut 2026-11-27). Valfritt avsnitt; bara
 * systemadministratören ändrar det (admin.setCustomerContact). Telefonnumret sparas som svenskt E.164-nummer ("+46…",
 * src/core/phone.ts) och visas som "070-123 45 67". Namnet utan mellanslag först och sist. Personuppgifter: värdena loggas aldrig.
 */
export const CustomerContactSchema = z.strictObject({
  name: z.string().min(1).max(CUSTOMER_CONTACT_NAME_MAX).refine((s) => s.trim() === s && s.trim().length > 0, "Namnet får inte börja eller sluta med mellanslag"),
  phone: z.string().regex(SWEDISH_E164, "Telefon: +46 och numret utan inledande nolla, t.ex. +46701234567"),
  email: z.string().max(CUSTOMER_CONTACT_EMAIL_MAX).refine((s) => emailValid(s) && s.trim() === s, "Ogiltig e-postadress"),
});
export type CustomerContact = z.infer<typeof CustomerContactSchema>;

/** Avtalstexter i klarspråk som visas under Avtalsfakta i administrationen (prototypens CONTRACT_NOTES). */
const ContractTextsSchema = z.strictObject({
  /** Omfattning, t.ex. antal årsplatser, avtalsområden och rangordning. */
  scope: z.string().min(1).optional(),
  /** Uppsägning av avtalet (tidigaste tidpunkt och uppsägningstid). */
  termination: z.string().min(1).optional(),
});

// ---- Rapportutkast som skapas automatiskt (beslut 2026-10-01, rapportarbetet steg 1)
/** Rapporttyper som kan skapas automatiskt som utkast när perioden är slut (src/core/report-schedule.ts). */
export const AUTO_REPORT_KINDS = ["weekly_attendance", "monthly", "customer_summary"] as const;
export type AutoReportKind = (typeof AUTO_REPORT_KINDS)[number];
const ReportScheduleSchema = z
  .strictObject({
    /**
     * Rapporterna som skapas automatiskt (tom lista = inga):
     *   weekly_attendance  en per handläggare och ISO-vecka med minst ett inskrivet ärende hos handläggaren, när veckan är
     *                      slut (status waiting). Sista dag: sla[veckorapport_publicering] (veckodag och klockslag veckan efter).
     *   monthly            en per ärende och månad där ärendet är inskrivet minst monthly.minEnrolledDays dagar, när månaden
     *                      är slut (status draft). Sista dag: sla[manadsrapport] (n:e arbetsdagen efter månadsskiftet).
     *   customer_summary   en per avtal och månad, när månaden är slut (status draft, ingen mottagare). Sista dag: customerSummaryDue.
     * Veckorapporten och månadsrapporten kräver att sla-regeln finns (kontrolleras i crossCheck nedan).
     */
    automatic: z.array(z.enum(AUTO_REPORT_KINDS)),
    /**
     * Månadsrapporten (beslut 2026-10-01): skapas bara för en månad där ärendet varit inskrivet minst så här många
     * kalenderdagar (startdatum och slutdatum räknas med). Botkyrka: 11 – färre dagar ger ingen rapport för månaden.
     */
    monthly: z.strictObject({ minEnrolledDays: PosInt }).optional(),
    /** Beställarrapportens sista dag: n:e arbetsdagen efter månadsskiftet och klockslaget. Ett förslag – inte fastställt med kommunen. */
    customerSummaryDue: z.strictObject({ nthWorkingDay: PosInt, time: TimeSchema }).optional(),
  })
  .superRefine((s, ctx) => {
    if (new Set(s.automatic).size !== s.automatic.length) ctx.addIssue({ code: "custom", message: "Rapporttyperna måste vara unika", path: ["automatic"] });
    if (s.automatic.includes("monthly") && !s.monthly) {
      ctx.addIssue({ code: "custom", message: "Månadsrapporten behöver ett minsta antal inskrivna dagar (monthly.minEnrolledDays)", path: ["monthly"] });
    }
    if (s.automatic.includes("customer_summary") && !s.customerSummaryDue) {
      ctx.addIssue({ code: "custom", message: "Beställarrapporten behöver en sista dag (customerSummaryDue)", path: ["customerSummaryDue"] });
    }
  });

// ---------------------------------------------------------------- Hela konfigurationen
const ContractConfigBase = z.strictObject({
  casePrefix: z.string().regex(/^[A-Z]{2,5}$/, "Prefix: 2–5 versaler"),
  dataRole: DataRoleSchema,
  thirdCountryProcessing: z.enum(["forbidden_without_written_approval"]).optional(),
  orderChannels: z.array(OrderChannelSchema).min(1).optional(),
  orderWeeks: OrderWeeksSchema.optional(),
  orderPeriods: OrderPeriodsSchema.optional(),
  selfRegistration: SelfRegistrationSchema.optional(),
  customerVisibility: CustomerVisibilitySchema.optional(),
  reportDelivery: ReportDeliverySchema.optional(),
  phases: z.array(PhaseSchema).min(1).optional(),
  stuckRules: z.array(StuckRuleSchema).optional(),
  progression: ProgressionSchema.optional(),
  result: ResultSchema.optional(),
  kpis: z.array(KpiSchema).optional(),
  sla: z.array(SlaRuleSchema).optional(),
  attendance: AttendanceSchema.optional(),
  /** Veckoplanen när insatsen startar (valfritt avsnitt, beslut 2026-10-08). */
  activities: ActivitiesSchema.optional(),
  billing: BillingSchema.optional(),
  bonus: BonusSchema.optional(),
  pulse: PulseSchema.optional(),
  statistics: StatisticsSchema.optional(),
  /** Kommunens kommundelar och områden (Karims beslut 2026-11-25). Valfritt – utan avsnittet frågas inte efter kommundel. */
  districts: DistrictsSchema.optional(),
  termination: TerminationSchema.optional(),
  retention: z.string().min(1).optional(),
  /** Äldre, läses inte (beslut 5, 2026-10-08). */
  retentionRules: RetentionRulesSchema.optional(),
  escalationLadder: z.array(EscalationStepSchema).min(1).optional(),
  warningsBeforeTermination: PosInt.optional(),
  penalties: PenaltiesSchema.optional(),
  economicDeviation: z.string().min(1).optional(),
  keyPersonnelChangeRequiresApproval: z.boolean().optional(),
  ai: AiSchema.optional(),
  texts: ContractTextsSchema.optional(),
  /** Kommunens avtalsansvarig (kontaktperson för avtalet, Karims beslut 2026-11-27). Inget driftavsnitt. */
  customerContact: CustomerContactSchema.optional(),
  /** Rapportutkast som skapas automatiskt. Utan avsnittet skapas inga rapporter automatiskt. */
  reportSchedule: ReportScheduleSchema.optional(),
});

type ConfigShape = z.infer<typeof ContractConfigBase>;

/** Kontroller som går över flera avsnitt. */
function crossCheck(cfg: ConfigShape, ctx: z.RefinementCtx) {
  const phaseNos = new Set((cfg.phases ?? []).map((p) => p.no));
  if (cfg.phases && phaseNos.size !== cfg.phases.length) ctx.addIssue({ code: "custom", message: "Fasnumren måste vara unika", path: ["phases"] });
  for (const [i, r] of (cfg.stuckRules ?? []).entries()) {
    if (cfg.phases && !phaseNos.has(r.phase)) ctx.addIssue({ code: "custom", message: `Fas ${r.phase} finns inte`, path: ["stuckRules", i, "phase"] });
  }
  const unique = (xs: { key: string }[] | undefined, path: string) => {
    if (xs && new Set(xs.map((x) => x.key)).size !== xs.length) ctx.addIssue({ code: "custom", message: "Nycklarna måste vara unika", path: [path] });
  };
  unique(cfg.kpis, "kpis");
  unique(cfg.sla, "sla");
  if (cfg.escalationLadder && new Set(cfg.escalationLadder.map((s) => s.step)).size !== cfg.escalationLadder.length) {
    ctx.addIssue({ code: "custom", message: "Stegen i eskaleringstrappan måste vara unika", path: ["escalationLadder"] });
  }
  // Rapportutkasten: varje rapporttyp som skapas automatiskt måste ha en sista dag i sla – annars skulle inga rader skapas
  // utan att någon märker det (src/core/report-schedule.ts).
  const auto = cfg.reportSchedule?.automatic ?? [];
  const slaCfg = { sla: cfg.sla ?? [] };
  if (auto.includes("weekly_attendance") && !slaRule(slaCfg, "veckorapport_publicering")?.time) {
    ctx.addIssue({ code: "custom", message: "Veckorapporten behöver en sista dag: sla-regeln veckorapport_publicering med klockslag (time)", path: ["reportSchedule", "automatic"] });
  }
  if (auto.includes("monthly") && monthlyReportWorkingDay(slaCfg) == null) {
    ctx.addIssue({ code: "custom", message: "Månadsrapporten behöver en sista dag: sla-regeln manadsrapport med within.workingDays eller proposal.nthWorkingDay", path: ["reportSchedule", "automatic"] });
  }
  // Självregistrering (beslut 2026-10-07): enheten är fritext som handläggaren skriver själv. Med synlighet "unit" eller "all"
  // skulle en självregistrerad handläggare kunna se andras beställningar – därför bara "own".
  if (cfg.selfRegistration && cfg.customerVisibility && effectiveVisibilityScope({ customerVisibility: cfg.customerVisibility }) !== "own") {
    ctx.addIssue({ code: "custom", message: "Självregistrering kräver att kommunens handläggare bara ser sina egna beställningar (customerVisibility: own)", path: ["selfRegistration"] });
  }
  if (cfg.selfRegistration && new Set(cfg.selfRegistration.emailDomains).size !== cfg.selfRegistration.emailDomains.length) {
    ctx.addIssue({ code: "custom", message: "Domänerna måste vara unika", path: ["selfRegistration", "emailDomains"] });
  }
  // En faktura per avtal och månad är en samlingsfaktura – den måste vara tillåten i avtalet (SPEC §3).
  if (cfg.billing?.invoicePer === "contract_and_month" && !cfg.billing.collectiveInvoiceAllowed) {
    ctx.addIssue({ code: "custom", message: "En faktura per avtal och månad kräver att samlingsfaktura är tillåten (collectiveInvoiceAllowed)", path: ["billing", "invoicePer"] });
  }
}

/** Avtalskonfiguration. Allt utom casePrefix och dataRole är valfritt – ett nytt kommunavtal i utkast har bara delar. */
export const ContractConfigSchema = ContractConfigBase.superRefine(crossCheck);
export type ContractConfig = z.infer<typeof ContractConfigSchema>;

/** Avsnitt som måste finnas för att ärenden ska kunna hanteras i avtalet (Botkyrka har alla). */
export const OPERATIONAL_SECTIONS = [
  "thirdCountryProcessing", "orderChannels", "orderPeriods", "customerVisibility", "reportDelivery", "phases", "stuckRules", "progression",
  "result", "kpis", "sla", "attendance", "billing", "bonus", "pulse", "statistics", "termination", "retention", "escalationLadder",
  "warningsBeforeTermination", "penalties", "economicDeviation", "keyPersonnelChangeRequiresApproval", "ai",
] as const satisfies readonly (keyof ConfigShape)[];
type OperationalSection = (typeof OPERATIONAL_SECTIONS)[number];

/** Konfiguration för ett avtal där ärenden hanteras: alla driftavsnitt finns. Hanterare för ärenden använder den här typen. */
export const OperationalConfigSchema = ContractConfigBase.required(
  Object.fromEntries(OPERATIONAL_SECTIONS.map((k) => [k, true])) as { [K in OperationalSection]: true },
).superRefine(crossCheck);
export type OperationalConfig = z.infer<typeof OperationalConfigSchema>;

// Deltyper som andra moduler behöver.
export type CustomerVisibility = OperationalConfig["customerVisibility"];
export type Phase = OperationalConfig["phases"][number];
export type StuckRule = OperationalConfig["stuckRules"][number];
export type ProgressionConfig = OperationalConfig["progression"];
export type ResultConfig = OperationalConfig["result"];
export type KpiDef = OperationalConfig["kpis"][number];
export type SlaRule = OperationalConfig["sla"][number];
export type AttendanceConfig = OperationalConfig["attendance"];
/** Veckoplanen (valfritt avsnitt). */
export type ActivitiesConfig = NonNullable<ContractConfig["activities"]>;
export type BillingConfig = OperationalConfig["billing"];
/** Bonusavsnittet som det står i konfigurationen (äldre form eller hela modellen). */
export type BonusSection = OperationalConfig["bonus"];
/**
 * Bonusmodellen när bonus är påslagen (alla regler finns – superRefine i BonusSchema). Taket i öre (capOre) är valfritt här:
 * kommunens version av avtalet saknar det (mm.customer_safe_config, customerSafeConfig nedan) – bara faktureringen behöver det
 * (BonusBillingModel).
 */
export type BonusModel = Required<Omit<BonusSection, "capOre" | "stepItemMin" | "stepItemActivities" | "eventActivities" | "invoiceOn" | "step1Evidence">> & {
  enabled: true;
  capOre?: number;
  stepItemMin?: NonNullable<BonusSection>["stepItemMin"];
  stepItemActivities?: NonNullable<BonusSection>["stepItemActivities"];
  eventActivities?: NonNullable<BonusSection>["eventActivities"];
  invoiceOn?: NonNullable<BonusSection>["invoiceOn"];
  step1Evidence?: NonNullable<BonusSection>["step1Evidence"];
};
/** När progressionen faktureras (bonus.invoiceOn, Karims beslut 2026-12-03): "approved" när avtalet inte säger något (beslutet 2026-11-04). */
export const bonusInvoiceOn = (m: Pick<BonusModel, "invoiceOn"> | null | undefined): "submitted" | "approved" => m?.invoiceOn ?? "approved";
export type Step1Evidence = NonNullable<NonNullable<BonusSection>["step1Evidence"]>;
/** Steg 1:s bedömningar före och efter (bonus.step1Evidence, Karims beslut 2026-12-03). Saknas: två godkända månadsbedömningar (2026-11-04). */
export const step1EvidenceOf = (m: Pick<BonusModel, "step1Evidence"> | null | undefined): Step1Evidence => m?.step1Evidence ?? { intakeApproved: false, minApprovedMonthly: 2 };
/** Bonusmodellen med taket – för faktureringen och prislistan (bara ekonomen, som läser hela avtalet). */
export type BonusBillingModel = BonusModel & { capOre: number };
const BONUS_RULE_KEYS = ["offset", "attendanceMinPercent", "speedWeeks", "sustainMonths", "resultWindowMonthsAfterEnd", "step2EventKinds", "step3EventKinds", "steps"] as const;
/**
 * Bonusmodellen om bonus är påslagen i avtalet, annars null (avstängd, äldre form eller avsnittet saknas). Läses av allt som
 * rör bonus – inget värde i modellen hårdkodas (CLAUDE.md punkt 4). Fungerar också på kommunens version av avtalet (utan taket).
 */
export function bonusModel(cfg: Pick<ContractConfig, "bonus"> | null | undefined): BonusModel | null {
  const b = cfg?.bonus;
  if (!b || !b.enabled) return null;
  return BONUS_RULE_KEYS.every((k) => b[k] !== undefined) ? (b as BonusModel) : null;
}
/** Bonusmodellen med taket per deltagare, annars null – faktureringen räknar aldrig bonus utan taket. */
export function bonusBillingModel(cfg: Pick<ContractConfig, "bonus"> | null | undefined): BonusBillingModel | null {
  const m = bonusModel(cfg);
  return m && typeof m.capOre === "number" ? (m as BonusBillingModel) : null;
}
/** Bonusstegets namn ur konfigurationen ("Arbete eller studier"), eller "Bonussteg n" om det saknas. */
export const bonusStepLabel = (m: Pick<BonusModel, "steps"> | null | undefined, step: number): string => m?.steps.find((s) => s.step === step)?.label ?? `Bonussteg ${step}`;

/**
 * Avtalet som kommunen får läsa (spegel av mm.customer_safe_config, 0026, 0039 och 0050): utan de interna målen och mottagarna
 * för KPI-varningarna (internalTarget, notify), med tomma viten (penalties – belopp i öre), utan bonusens tak i öre (bonus.capOre)
 * och utan delmålen vid start (progression.goalsAchievedAtStart – delmålen är interna, Karims beslut 2026-12-02). Kommunen ser
 * aldrig belopp (beslut 2026-10-07). Används av testerna som jämför med vyn contracts_public; i minnesläget läser kommunens
 * hanterare inga av fälten.
 */
export function customerSafeConfig<C extends ContractConfig>(cfg: C): C {
  const out = JSON.parse(JSON.stringify(cfg)) as Record<string, unknown>;
  if (Array.isArray(out.kpis)) out.kpis = (out.kpis as Record<string, unknown>[]).map((k) => { const { internalTarget: _i, notify: _n, ...rest } = k; void _i; void _n; return rest; });
  if (out.penalties && typeof out.penalties === "object") out.penalties = {};
  if (out.bonus && typeof out.bonus === "object") delete (out.bonus as Record<string, unknown>).capOre;
  if (out.progression && typeof out.progression === "object") delete (out.progression as Record<string, unknown>).goalsAchievedAtStart;
  return out as C;
}
export type PulseConfig = OperationalConfig["pulse"];

/** Skalan i Puls & kvalitetsmätningen: högsta värdet och var "nöjd" börjar. */
export type PulseScale = { max: number; satisfiedFrom: number };
/** Standardskalan (Kammarkollegiets nöjdhetsmätning: 1–6, nöjd 4–6) – bara för ett avtal utan utskick. */
export const DEFAULT_PULSE_SCALE: PulseScale = Object.freeze({ max: 6, satisfiedFrom: 4 });
/** Standardklockslaget för ett utskick (campaignAt). */
const DEFAULT_CAMPAIGN_TIME = "09:00";

/**
 * Skalan för nya svar. Läses bara här. Avtal utan utskick: standardskalan. Ett avtal med utskick men utan skala är ett fel
 * (zod-schemat stoppar det också) – hellre ett tydligt fel än svar på en gissad skala.
 */
export function pulseScale(cfg: Pick<ContractConfig, "pulse"> | null | undefined): PulseScale {
  const p = cfg?.pulse;
  if (p?.scaleMax !== undefined && p.satisfiedFrom !== undefined) return { max: p.scaleMax, satisfiedFrom: p.satisfiedFrom };
  if ((p?.campaigns ?? []).length > 0) throw new Error("Avtalskonfigurationen har utskick i pulse.campaigns men saknar skalan (pulse.scaleMax och pulse.satisfiedFrom)");
  return DEFAULT_PULSE_SCALE;
}

/** Avtalets utskick, sorterade på första dagen. Läses bara här. */
export function pulseCampaigns(cfg: Pick<ContractConfig, "pulse"> | null | undefined): PulseCampaign[] {
  return [...(cfg?.pulse?.campaigns ?? [])].sort((a, b) => (a.sendOn < b.sendOn ? -1 : a.sendOn > b.sendOn ? 1 : 0));
}

/** Tidpunkten för utskicket en dag (sendOn eller remindOn) – klockslaget sendAt, annars 09:00. */
export const campaignAt = (c: Pick<PulseCampaign, "sendAt">, day: string): string => `${day}T${c.sendAt ?? DEFAULT_CAMPAIGN_TIME}`;

/** Kommunens kommundelar (valfritt avsnitt). */
export type DistrictsConfig = NonNullable<ContractConfig["districts"]>;
export type DistrictRegion = DistrictsConfig["regions"][number];
export type DistrictItem = DistrictsConfig["items"][number];
/** Statistikens åldersgrupper (valfritt i statistics). */
export type AgeGroup = NonNullable<NonNullable<ContractConfig["statistics"]>["ageGroups"]>[number];
/** Avtalets kommundelar, eller null när avtalet inte har avsnittet (eller inga kommundelar) – då frågas inte efter kommundel. */
export function districtsOf(cfg: Pick<ContractConfig, "districts"> | null | undefined): DistrictsConfig | null {
  const d = cfg?.districts;
  return d && d.items.length ? d : null;
}
/** Kommundelen med nyckeln, eller null om nyckeln inte finns i avtalet. */
export const districtItem = (cfg: Pick<ContractConfig, "districts"> | null | undefined, key: string | null | undefined): DistrictItem | null =>
  (key && districtsOf(cfg)?.items.find((x) => x.key === key)) || null;
/** Kommundelens namn, eller null om nyckeln saknas eller inte finns i avtalet. */
export const districtLabel = (cfg: Pick<ContractConfig, "districts"> | null | undefined, key: string | null | undefined): string | null => districtItem(cfg, key)?.label ?? null;
/** Kommundelarna grupperade per område i avtalets ordning. Ett område utan kommundelar tas inte med. */
export function districtGroups(cfg: Pick<ContractConfig, "districts"> | null | undefined): { region: DistrictRegion; items: DistrictItem[] }[] {
  const d = districtsOf(cfg);
  if (!d) return [];
  return d.regions.map((region) => ({ region, items: d.items.filter((x) => x.region === region.key) })).filter((g) => g.items.length > 0);
}
/** Kommundelen på deltagarkortet när ärendet saknar en (eller nyckeln inte längre finns i avtalet). */
export const DISTRICT_NOT_GIVEN = "Inte angiven";
/** Kommundelarna som val i en rullgardin: en grupp per område (områdets namn) med kommundelarna, i avtalets ordning. */
export type DistrictOptionGroup = { label: string; options: { value: string; label: string }[] };
export const districtOptionGroups = (cfg: Pick<ContractConfig, "districts"> | null | undefined): DistrictOptionGroup[] =>
  districtGroups(cfg).map((g) => ({ label: g.region.label, options: g.items.map((x) => ({ value: x.key, label: x.label })) }));
/** Åldersgrupperna, eller null när avtalet inte har dem – då visas ingen tabell för ålder. */
export const ageGroupsOf = (cfg: Pick<ContractConfig, "statistics"> | null | undefined): readonly AgeGroup[] | null => cfg?.statistics?.ageGroups?.length ? cfg.statistics.ageGroups : null;
export type EscalationStep = OperationalConfig["escalationLadder"][number];
/** AI-avsnittet (leverantör, inspelningsflöden, maxlängd, språk, länkens giltighet). */
export type AiConfig = OperationalConfig["ai"];
/**
 * Får mottagaren ett mejl (utan personuppgifter) när en rapport av den här typen levereras i portalen? Veckorapporten om
 * närvaro bara när avtalet uttryckligen säger det (reportDelivery.weeklyAttendanceEmail – Karims beslut 2026-11-11);
 * alla andra rapporter som förut. Beställarrapporten lämnas utanför Miljonmatch och har aldrig något mejl (rapporter/handlers.ts).
 */
export const reportDeliveryEmail = (cfg: Pick<OperationalConfig, "reportDelivery">, kind: string): boolean =>
  kind !== "weekly_attendance" || cfg.reportDelivery.weeklyAttendanceEmail === true;

/** Rapportutkast som skapas automatiskt (reportSchedule). */
export type ReportSchedule = NonNullable<ContractConfig["reportSchedule"]>;

/** Validera rå konfiguration (t.ex. contracts.config från databasen). Kastar ZodError vid fel. */
export const parseContractConfig = (raw: unknown): ContractConfig => ContractConfigSchema.parse(raw);

/** Sant om avtalet har alla avsnitt som behövs för att hantera ärenden. */
export const isOperational = (cfg: ContractConfig): cfg is OperationalConfig =>
  OPERATIONAL_SECTIONS.every((k) => cfg[k] !== undefined);

/** Driftkonfigurationen för ett avtal. Kastar ett fel (utan personuppgifter) om avsnitt saknas, t.ex. för ett avtal i utkast. */
export function requireOperational(cfg: ContractConfig): OperationalConfig {
  if (isOperational(cfg)) return cfg;
  const missing = OPERATIONAL_SECTIONS.filter((k) => cfg[k] === undefined);
  throw new Error(`Avtalskonfigurationen (${cfg.casePrefix}) saknar ${missing.join(", ")}`);
}

/**
 * Sökvägar till värden som fortfarande är ATT_FASTSTÄLLA – för varningen i adminvyn (SPEC §6.2).
 * Listelement med nyckel skrivs med nyckeln: "kpis[narvarograd].internalTarget".
 */
export function unsetPaths(cfg: ContractConfig): string[] {
  const out: string[] = [];
  const walk = (v: unknown, path: string) => {
    if (isUnset(v)) out.push(path);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${x && typeof x === "object" && "key" in x ? String((x as { key: unknown }).key) : i}]`));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
  };
  walk(cfg, "");
  return out;
}

// ---------------------------------------------------------------- Hjälpare
/** Mönstret för kommunens beställarreferens. */
export const buyerRefPattern = (cfg: Pick<OperationalConfig, "billing">): RegExp => new RegExp(cfg.billing.buyerReference.pattern);
/** Mönstret för kommunens inköpsordernummer. */
export const purchaseOrderPattern = (cfg: Pick<OperationalConfig, "billing">): RegExp => new RegExp(cfg.billing.purchaseOrderNumber.pattern);
/** Antal siffror i beställarreferensen ur mönstret, t.ex. "8–10" (tankstreck). Tom sträng om mönstret inte anger antal. */
export function buyerRefLengthText(cfg: Pick<OperationalConfig, "billing">): string {
  const p = cfg.billing.buyerReference.pattern;
  const range = p.match(/\{(\d+),(\d+)\}/);
  if (range) return `${range[1]}–${range[2]}`;
  const exact = p.match(/\{(\d+)\}/);
  return exact ? exact[1] : "";
}

/** Fasens namn, t.ex. fas 4 -> "Praktik/APL". "–" om fasen saknas. */
export function phaseName(cfg: Pick<OperationalConfig, "phases">, n: number | null | undefined): string {
  return cfg.phases.find((p) => p.no === n)?.name ?? "–";
}
/** "Fas 4 · Praktik/APL" */
export const phaseLabel = (cfg: Pick<OperationalConfig, "phases">, n: number): string => `Fas ${n} · ${phaseName(cfg, n)}`;

export type ProgressionArea = { key: string; label: string; optional: boolean };
/** Progressionsområdena med etiketter, i konfigurationens ordning. De valfria kommer sist om de tas med. */
export function progressionAreas(cfg: Pick<OperationalConfig, "progression">, opts: { includeOptional?: boolean } = {}): ProgressionArea[] {
  const p = cfg.progression;
  const main = p.areas.map((key) => ({ key, label: p.areaLabels[key] ?? key, optional: false }));
  return opts.includeOptional ? [...main, ...p.optionalAreas.map((key) => ({ key, label: p.areaLabels[key] ?? key, optional: true }))] : main;
}
/** Delmålen som blir Uppnått automatiskt när insatsen startar (Karims beslut 2026-12-02) – inga när avsnittet saknar nyckeln. */
export const goalsAchievedAtStart = (cfg: { progression?: { goalsAchievedAtStart?: readonly string[] } }): readonly string[] => cfg.progression?.goalsAchievedAtStart ?? [];
/**
 * Lägsta progressionsnivån som avsnitt 4 i månadsrapporten visar (Karims beslut 2026-12-02, progression.reportFromLevel) – null när
 * avtalet saknar nyckeln: då visas alla områden, som före beslutet.
 */
export const reportFromLevel = (cfg: { progression?: { reportFromLevel?: number } }): number | null => cfg.progression?.reportFromLevel ?? null;
// ---------------------------------------------------------------- Tydlig och någon progression (beslut 2026-10-01)
// Gränserna är tal i konfigurationen (clearFromLevel, anyFromLevel). Andelen med tydlig/någon progression räknas bara på de
// obligatoriska områdena (progressionAreas) – de valfria (hälsa, livskvalitet) räknas aldrig i statistik till kommunen.
type ProgressionRuleCfg = { progression: Pick<OperationalConfig["progression"], "clearFromLevel" | "anyFromLevel"> };

/** Tydlig progression i ett enskilt område: nivån är satt och minst clearFromLevel. */
export const levelIsClear = (cfg: ProgressionRuleCfg, level: number | null | undefined): boolean => level != null && level >= cfg.progression.clearFromLevel;
/** Någon progression i ett enskilt område: nivån är satt och minst anyFromLevel. */
export const levelIsAny = (cfg: ProgressionRuleCfg, level: number | null | undefined): boolean => level != null && level >= cfg.progression.anyFromLevel;

export type ProgressionFlags = {
  /** Bedömda obligatoriska områden (nivå satt). */
  assessed: number;
  /** Obligatoriska områden med tydlig progression. */
  clearCount: number;
  /** Obligatoriska områden med någon progression. */
  anyCount: number;
  /** Minst ett obligatoriskt område med tydlig progression. */
  clear: boolean;
  /** Minst ett obligatoriskt område med någon progression. */
  any: boolean;
};
/**
 * Tydlig och någon progression för en bedömning (månadsbedömningens areas). Filtrerar själv på de obligatoriska områdena –
 * valfria områden (optionalAreas) och okända nycklar räknas aldrig, även när de är bedömda.
 */
export function progressionFlags(
  cfg: { progression: Pick<OperationalConfig["progression"], "areas" | "clearFromLevel" | "anyFromLevel"> },
  areas: Readonly<Record<string, { level: number | null } | null | undefined>> | null | undefined,
): ProgressionFlags {
  let assessed = 0;
  let clearCount = 0;
  let anyCount = 0;
  for (const key of cfg.progression.areas) {
    const level = areas?.[key]?.level ?? null;
    if (level == null) continue;
    assessed++;
    if (levelIsClear(cfg, level)) clearCount++;
    if (levelIsAny(cfg, level)) anyCount++;
  }
  return { assessed, clearCount, anyCount, clear: clearCount > 0, any: anyCount > 0 };
}
export type ProgressionRuleText = {
  clear: string;
  any: string;
  /**
   * Vilka områden som inte räknas, med namn ur konfigurationen – null när avtalet saknar valfria områden. Botkyrka:
   * "Hälsa (funktionellt beskrivet) och livskvalitet (deltagarens egen skattning) är valfria områden och räknas inte."
   */
  excluded: string | null;
};
/**
 * Texterna för reglerna, byggda av talen och områdena: { clear: "Minst ett område på nivå 2 eller högre", any: "Minst ett
 * område på nivå 1 eller högre", excluded: "… är valfria områden och räknas inte." }. Kommunen ska kunna förstå vilka
 * områden som inte räknas utan att känna till begreppet "obligatoriska områden".
 */
export function progressionRuleText(cfg: {
  progression: Pick<OperationalConfig["progression"], "clearFromLevel" | "anyFromLevel" | "optionalAreas" | "areaLabels">;
}): ProgressionRuleText {
  const p = cfg.progression;
  const t = (n: number) => `Minst ett område på nivå ${n} eller högre`;
  const labels = p.optionalAreas.map((k, i) => {
    const l = p.areaLabels[k] ?? k;
    return i === 0 ? l : l.charAt(0).toLowerCase() + l.slice(1);
  });
  const names = labels.length <= 1 ? labels.join("") : `${labels.slice(0, -1).join(", ")} och ${labels[labels.length - 1]}`;
  const excluded = labels.length === 0 ? null : labels.length === 1 ? `${names} är ett valfritt område och räknas inte.` : `${names} är valfria områden och räknas inte.`;
  return { clear: t(p.clearFromLevel), any: t(p.anyFromLevel), excluded };
}

/** Skalans text för en nivå, t.ex. 2 -> "Tydlig". */
export const progressionScaleLabel = (cfg: Pick<OperationalConfig, "progression">, level: ProgressLevel): string =>
  cfg.progression.scale[String(level) as "0" | "1" | "2" | "3"];

/** SLA-regel per nyckel (t.ex. "avrop_svar"). */
export const slaRule = (cfg: Pick<ContractConfig, "sla">, key: string): SlaRule | null => cfg.sla?.find((x) => x.key === key) ?? null;
/** Regelns tidsgräns om den är fastställd, annars null (ATT_FASTSTÄLLA eller saknas). */
export function slaWithin(cfg: Pick<ContractConfig, "sla">, key: string): Within | null {
  const w = slaRule(cfg, key)?.within;
  return w && !isUnset(w) ? w : null;
}
/**
 * Månadsrapportens sista dag som n:e arbetsdagen efter månadsskiftet: den fastställda regeln (within.workingDays från
 * månadsskiftet), annars förslaget (proposal.nthWorkingDay – Botkyrka: 5). null om ingen av dem finns.
 */
export function monthlyReportWorkingDay(cfg: Pick<ContractConfig, "sla">): number | null {
  return slaWithin(cfg, "manadsrapport")?.workingDays ?? slaRule(cfg, "manadsrapport")?.proposal?.nthWorkingDay ?? null;
}
/** KPI-definition per nyckel (t.ex. "resultatgrad"). */
export const kpiDef = (cfg: Pick<ContractConfig, "kpis">, key: string): KpiDef | null => cfg.kpis?.find((x) => x.key === key) ?? null;
/** "Fastnat"-regel för en fas, om det finns någon. */
export const stuckRule = (cfg: Pick<OperationalConfig, "stuckRules">, phase: number): StuckRule | null =>
  cfg.stuckRules.find((r) => r.phase === phase) ?? null;
/** Synlighet för kommunens handläggare som gäller nu: fastställt värde, annars det preliminära, annars "own". */
export function effectiveVisibilityScope(cfg: Pick<OperationalConfig, "customerVisibility">): VisibilityScope {
  const v = cfg.customerVisibility;
  if (v.scope && !isUnset(v.scope)) return v.scope;
  return v.prototypeScope ?? "own";
}

// ---------------------------------------------------------------- AI och röstinspelning
/**
 * Är inspelningsflödet påslaget i avtalet? Kräver ai-avsnittet, flödet påslaget, kommunens godkännande (datum) och en
 * fastställd leverantör. Tål en äldre sparad konfiguration utan recording (ger false). Hanteraren kontrollerar dessutom
 * samtycke (coachen), att ärendet inte har skyddade personuppgifter och rollen.
 */
export function recordingEnabled(cfg: Pick<ContractConfig, "ai"> | null | undefined, kind: RecordingKind): boolean {
  const ai = cfg?.ai;
  const rec = ai?.recording as Partial<z.infer<typeof RecordingFlagsSchema>> | undefined;
  return !!ai && !!rec && rec[kind] === true && !!rec.approvedByCustomerOn && !isUnset(ai.provider);
}
/** Längsta inspelning i minuter för flödet, eller null om flödet inte är påslaget. */
export function recordingMaxMinutes(cfg: Pick<ContractConfig, "ai"> | null | undefined, kind: RecordingKind): number | null {
  if (!recordingEnabled(cfg, kind)) return null;
  return (cfg?.ai?.maxMinutes as Partial<Record<RecordingKind, number>> | undefined)?.[kind] ?? null;
}
/** Språken deltagaren kan spela in på (svenska först). Bara svenska om avtalet inte anger fler. */
export function aiLanguages(cfg: Pick<ContractConfig, "ai"> | null | undefined): string[] {
  const langs = (cfg?.ai?.languages as string[] | undefined) ?? [];
  return ["sv", ...langs.filter((l) => l !== "sv")];
}
/** Leverantören i klarspråk, "Ej fastställt" eller "–". */
export function aiProviderText(cfg: Pick<ContractConfig, "ai"> | null | undefined): string {
  const p = cfg?.ai?.provider;
  if (p == null) return "–";
  if (isUnset(p)) return UNSET_LABEL;
  return AI_PROVIDER_LABEL[p] ?? p;
}

const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

// ---------------------------------------------------------------- Botkyrka (SPEC §6.2) – exakt prototypens CONFIG_BOT
// Tillägg: texts (prototypens CONTRACT_NOTES i admin.js, som var hårdkodade per avtal – CLAUDE.md punkt 4) och reportSchedule
// (rapportutkast som skapas automatiskt, beslut 2026-10-01 – samma regler och sista dagar som testdatats rapporter).
// Avvikelser från prototypen (beslut 2026-09-30, röstinspelning): ai-avsnittet har fastställd leverantör och inspelningsflödena
// (recording, maxMinutes, languages, participantLinkValidDays); customerVisibility.seesParticipantVoiceNotes = false.
// Avvikelse (beslut 2026-10-01, rapporter steg 2): progression.clearFromLevel/anyFromLevel (tal) ersätter fritexten
// statDefinition, och tydlig/någon progression räknas bara på de obligatoriska områdena.
// /*#__PURE__*/: konstanterna används bara av testdatat och servern. Utan markeringen följer de med i webbläsarens JS-paket
// (anropen kan ha sidoeffekter, så de får annars inte tas bort) – med priserna och de interna målen (beslut 2026-10-02).
export const BOTKYRKA_CONFIG: OperationalConfig = /*#__PURE__*/ deepFreeze(
  /*#__PURE__*/ OperationalConfigSchema.parse({
    casePrefix: "BOT",
    dataRole: "processor",
    thirdCountryProcessing: "forbidden_without_written_approval",
    orderChannels: ["email", "portal", "phone"],
    // Beslut 2026-10-07 (synpunkt #3): omfattningen är 6 eller 12 månader, eller annan tidsperiod med motivering. Ersätter
    // orderWeeks (4–10 veckor), som inte längre läses.
    orderPeriods: { months: [6, 12], allowOther: true },
    // Beslut 2026-10-07 (synpunkt #2): alla med en adress på botkyrka.se kan skapa ett konto som kommunens handläggare.
    selfRegistration: { emailDomains: ["botkyrka.se"] },
    customerVisibility: { scope: "ATT_FASTSTÄLLA (own | unit | all)", prototypeScope: "own", seesIndividualReports: true, seesCoachNotes: false, seesSlaStats: false, seesParticipantVoiceNotes: false },
    // Karims beslut 2026-11-11: inget mejl när veckorapporten om närvaro levereras – handläggaren ser den i portalen.
    reportDelivery: { channel: "portal", emailAttachmentAllowed: false, weeklyAttendanceEmail: false },
    phases: [
      { no: 1, name: "Kartläggning" },
      { no: 2, name: "Yrkesförberedande grund" },
      { no: 3, name: "Yrkesspecifika moment" },
      { no: 4, name: "Praktik/APL" },
      { no: 5, name: "Matchning och slutrapport" },
    ],
    stuckRules: [{ phase: 1, maxDays: 10 }, { phase: 3, maxDays: 35, unlessPlacementPlanned: true }],
    progression: {
      scale: { "0": "Ingen / för tidigt att bedöma", "1": "Liten", "2": "Tydlig", "3": "Uppnått delmål" },
      areas: ["narvaro_rutiner", "yrkesfardigheter", "arbetskapacitet", "sjalvstandighet", "digital_sjalvstandighet", "instruktioner", "arbetsgivarkontakter", "beredskap", "sprak_kommunikation", "ovrigt"],
      optionalAreas: ["halsa_funktionellt", "livskvalitet_sjalvskattad"],
      areaLabels: {
        narvaro_rutiner: "Närvaro, punktlighet och rutiner",
        yrkesfardigheter: "Yrkesfärdigheter/praktisk förmåga",
        arbetskapacitet: "Arbetskapacitet och uthållighet",
        sjalvstandighet: "Självständighet och ansvarstagande",
        digital_sjalvstandighet: "Digital självständighet",
        instruktioner: "Förmåga att förstå och följa yrkesrelaterade instruktioner",
        arbetsgivarkontakter: "Arbetsgivarkontakter/nätverk",
        beredskap: "Beredskap för praktik, arbete eller studier",
        sprak_kommunikation: "Språk och kommunikation",
        ovrigt: "Övrig relevant progression",
        halsa_funktionellt: "Hälsa (funktionellt beskrivet)",
        livskvalitet_sjalvskattad: "Livskvalitet (deltagarens egen skattning)",
      },
      observationRequiredFromLevel: 1,
      // Beslut 2026-10-01: gränserna är tal (ersätter fritexten statDefinition "minst ett område på nivå >= 2" / ">= 1").
      clearFromLevel: 2,
      anyFromLevel: 1,
      // Karims beslut 2026-12-02: Uppnått automatiskt när insatsen startar. Testdatats katalog har inte produktionens pg-c-bot-26
      // "Genomförd individuell plan" – i stället startlistans "Följer sin individuella plan" (10), "Har ett uppdaterat CV" (20)
      // och "Har ett personligt brev" (21). Produktionen: pg-c-bot-26, pg-c-bot-20 och pg-c-bot-21 (docs/DRIFT.md).
      goalsAchievedAtStart: ["pg-c-bot-10", "pg-c-bot-20", "pg-c-bot-21"],
      // Karims beslut 2026-12-02: månadsrapportens avsnitt 4 visar "Bara nivå 3" (Uppnått delmål). Produktionen: den manuella filen
      // supabase/manual/2026-12-manadsrapport-progression-botkyrka.sql efter koden (docs/DRIFT.md).
      reportFromLevel: 3,
    },
    result: {
      definition: "ATT_FASTSTÄLLA",
      prototypeDefinition: "Preliminärt i prototypen: avslut till arbete eller studier som är verifierade räknas som resultat. Avbrott på grund av flytt eller kommunens beslut räknas inte i nämnaren.",
      countsAsResult: ["arbete", "studier"],
      excludedFromDenominator: "ATT_FASTSTÄLLA",
      prototypeExcluded: ["avbrott_flytt", "avbrott_kommunens_beslut"],
      requiresVerification: true,
    },
    kpis: [
      { key: "resultatgrad", label: "Resultatgrad (arbete eller studier)", windows: ["rolling_6m", "since_start"], contractTarget: 0.32, internalTarget: 0.35, minN: 10,
        notify: { belowInternal: ["chef", "controller"], belowContract: ["chef", "controller", "avtalsansvarig"] } },
      { key: "avrop_besvarade_i_tid", label: "Avrop besvarade inom en arbetsdag", windows: ["month"], internalTarget: 1.0 },
      { key: "forsta_mote_inom_en_vecka", label: "Första möte inom en vecka", windows: ["month"], internalTarget: 1.0 },
      { key: "veckorapporter_i_tid", label: "Veckorapporter i tid", windows: ["month"], internalTarget: 1.0 },
      { key: "manadsrapporter_i_tid", label: "Månadsrapporter i tid", windows: ["month"], internalTarget: 1.0 },
      { key: "narvarograd", label: "Närvarograd", windows: ["month"], internalTarget: "ATT_FASTSTÄLLA" },
      // Karims beslut 2026-11-25: skalan 1–6 som Kammarkollegiets nöjdhetsmätning (pulse.scaleMax, pulse.satisfiedFrom).
      { key: "nojdhet", label: "Nöjdhet (andel 4–6)", windows: ["rolling_3m"], internalTarget: "ATT_FASTSTÄLLA" },
    ],
    sla: [
      { key: "ordererkannande", label: "Ordererkännande", from: "avrop_mottaget", within: { minutes: 5 }, automatic: true },
      { key: "avrop_svar", label: "Svar på avrop", from: "avrop_mottaget", within: { workingDays: 1 } },
      { key: "forsta_mote", label: "Första möte", from: "avrop_mottaget", within: { days: 7 } },
      { key: "veckorapport_registrering", label: "Närvaro registrerad", due: "måndag 10:00 för föregående vecka", weekday: 0, time: "10:00" },
      { key: "veckorapport_publicering", label: "Veckorapport publicerad", due: "måndag 16:00 för föregående vecka", weekday: 0, time: "16:00" },
      { key: "manadsrapport", label: "Månadsrapport", due: "ATT_FASTSTÄLLA (förslag: 5:e arbetsdagen efter månadsskiftet)", proposal: { nthWorkingDay: 5 } },
      { key: "slutrapport", label: "Slutrapport", from: "avslutsdatum", within: "ATT_FASTSTÄLLA (förslag: 5 arbetsdagar)", proposal: { workingDays: 5 } },
    ],
    attendance: {
      sameDayNoticeOnInvalidAbsence: "ATT_FASTSTÄLLA", repeatedAbsenceRule: { absentInvalid: 2, withinDays: 14 },
      // Karims beslut 2026-11-25: över 20 % ogiltig frånvaro i en kalendermånad, med minst 5 registrerade tillfällen, ger en avvikelse.
      invalidAbsenceDeviation: { percentAbove: 20, minSessions: 5 },
    },
    // Standardveckoplanen när insatsen startar (beslut 2026-10-08, samma mönster som testdatat): coachträff på första mötets
    // dag och tid, yrkesmoment tisdag och torsdag 09.00. Praktikdagar läggs till när en praktik planeras.
    activities: {
      defaultWeekPlan: [
        { weekday: "first_meeting", kind: "möte", durationMin: 60, location: "Miljonbemanning" },
        { weekday: 1, kind: "yrkesmoment", time: "09:00", durationMin: 180, location: "Miljonbemanning" },
        { weekday: 3, kind: "yrkesmoment", time: "09:00", durationMin: 180, location: "Miljonbemanning" },
      ],
    },
    billing: {
      unit: "participant_week",
      billableWeekRule: "every_iso_week_with_at_least_one_enrolled_day_excluding_paused_weeks",
      flagZeroAttendanceWeeks: true,
      weekToMonthRule: "iso_thursday",
      // Beslut 2026-10-07 (Karim, synpunkt #13): en faktura per månad med ett ärende per rad. Botkyrkas villkor tillåter
      // samlingsfaktura bara om det avtalats särskilt – stäms av med Botkyrka (SPEC §3 och §13 fråga 5).
      invoicePer: "contract_and_month",
      collectiveInvoiceAllowed: true,
      buyerReference: { required: true, pattern: "^[0-9]{8,10}$" },
      purchaseOrderNumber: { required: false, pattern: "^99[0-9]{7}$" },
      invoicedObject: "case_number",
      showAccruedAndRemaining: true,
      separatePeriodicFromOther: true,
      paymentTermsDays: 30,
      unbilledWarningDays: 45,
      format: "peppol_bis_3_via_fortnox",
      fallback: ["export_xlsx_pdf", "botkyrka_fakturaportal"],
      // Karims beslut 2026-11-25: bekräftade beställningar faktureras från planerat startdatum, också före starten. Produktionen:
      // supabase/manual/2026-11-fakturera-fran-planerad-start-botkyrka.sql.
      billFromPlannedStart: true,
      // Karims beslut 2026-12-02: ett byte av yrkesområde gäller fakturan och kommunens rapporter från bytesmånaden – också de byten
      // som redan är gjorda (migration 0049 räknar om dem). Produktionen: supabase/manual/2026-12-yrkesomrade-bytesmanaden-botkyrka.sql
      // efter koden (fram till dess ger standarden samma regel).
      areaChangeFrom: "change_month",
    },
    // Incitamentsmodellen (beslut 2026-11-04, Botkyrka har godtagit modellen): fem bonussteg som läggs ihop utan avräkning upp
    // till taket 12 000 kr per deltagare. Stegens belopp står i prislistan (price_items, unit bonus_step, artiklarna
    // BOT-BONUS-1 … BOT-BONUS-5) – bara taket är ett belopp här. Produktionen slås på med supabase/manual/2026-11-bonus-botkyrka.sql.
    bonus: {
      enabled: true,
      model: "Miljonbemannings incitamentsmodell med bonussteg 1–5, godtagen av Botkyrka kommun",
      // Karims beslut 2026-12-03: progressionen faktureras på månadens faktura (samma faktura som deltagarveckorna) när anspråket
      // skickas till kommunen – ett avslag eller ett återtagande krediteras på nästa faktura. Produktionen:
      // supabase/manual/2026-12-incitamentsmodellen-faktura-botkyrka.sql.
      separateInvoice: false,
      invoiceOn: "submitted",
      capOre: 1200000,
      offset: "never",
      attendanceMinPercent: 80,
      speedWeeks: 10,
      sustainMonths: 3,
      resultWindowMonthsAfterEnd: 3,
      step2EventKinds: ["praktik_startad", "validering_uppnadd", "yrkesbevis", "intervju_arbetsgivarkontakt"],
      step3EventKinds: ["arbete_paborjat", "studier_paborjade"],
      steps: [
        { step: 1, label: "Dokumenterad progression", priceItemCode: "BOT-BONUS-1" },
        { step: 2, label: "Stark progression", priceItemCode: "BOT-BONUS-2" },
        { step: 3, label: "Arbete eller studier", priceItemCode: "BOT-BONUS-3" },
        { step: 4, label: "Hållbart resultat", priceItemCode: "BOT-BONUS-4" },
        { step: 5, label: "Snabbhetspremie", priceItemCode: "BOT-BONUS-5" },
      ],
      // Delmålen (Karims beslut 2026-11-11): förbättrade ansökningshandlingar kräver två uppnådda delmål, övriga punkter ett.
      // Produktionen: supabase/manual/2026-11-delmal-botkyrka.sql.
      stepItemMin: { ansokningshandlingar: 2 },
      // Aktiviteter före progressionsersättning (Karims beslut 2026-12-02, mappningen godkänd av Karim): en punkt räknas bara när minst
      // en av aktiviteterna är ikryssad i en godkänd mötesrapport. Produktionen: supabase/manual/2026-12-aktiviteter-progression-botkyrka.sql.
      // Karims beslut 2026-12-02 (aktiviteterna speglar progressionen): branschintroduktion → Branschkännedom, teknisk kompetens →
      // Teknisk kompetensutveckling eller Yrkesförberedande träning. Produktionen: 2026-12-incitamentsmodellen-faktura-botkyrka.sql.
      stepItemActivities: {
        individuell_plan: ["Kartläggning och individuell planering"],
        ansokningshandlingar: ["CV och ansökningar"],
        branschintroduktion: ["Branschkännedom"],
        arbetsgivarnara: ["Studiebesök och arbetsplatsbesök", "Matchning mot arbetsgivare"],
        praktik: ["Praktik/APL"],
        validering: ["Vägledning om studier och validering"],
        utbildning: ["Vägledning om studier och validering"],
        jobbspar: ["Vägledning om studier och validering"],
        branschintyg: ["Yrkesspecifika moment"],
        arbetsintervju: ["Intervjuträning", "Matchning mot arbetsgivare"],
        teknisk_kompetens: ["Teknisk kompetensutveckling", "Yrkesförberedande träning"],
      },
      // Samordnarens standard för SPEC §13 fråga 43 (Karims koppling mellan punkterna och aktiviteterna använd på händelserna, öppen för
      // Karim): ett anspråk på steg 2 från en händelse kräver händelsens aktivitet i en godkänd mötesrapport.
      eventActivities: {
        praktik_startad: ["Praktik/APL"],
        validering_uppnadd: ["Vägledning om studier och validering"],
        yrkesbevis: ["Yrkesspecifika moment"],
        intervju_arbetsgivarkontakt: ["Intervjuträning", "Matchning mot arbetsgivare"],
      },
      // Karims beslut 2026-12-03: progressionsbedömning före och efter i steg 1 = en godkänd kartläggning och minst en godkänd
      // månadsbedömning.
      step1Evidence: { intakeApproved: true, minApprovedMonthly: 1 },
    },
    // Puls & kvalitetsmätningen (Karims beslut 2026-11-25): skalan 1–6 (nöjd 4–6) och decemberutskicket – mejl måndag 14 december
    // 09.00, påminnelse 21 december, länken gäller till och med 3 januari. Produktionen: supabase/manual/2026-12-puls-kvalitet-botkyrka.sql.
    pulse: {
      occasions: ["week2", "exit"], periodicEveryDays: 30, languages: ["sv", "en", "ar", "so"], minNForAggregate: 5,
      scaleMax: 6, satisfiedFrom: 4,
      campaigns: [{ key: "2026-12", sendOn: "2026-12-14", sendAt: "09:00", remindOn: "2026-12-21", validThrough: "2027-01-03" }],
    },
    // Åldersgrupperna i statistiken (Karims beslut 2026-11-25). Produktionen: supabase/manual/2026-11-kommundelar-botkyrka.sql.
    statistics: {
      onRequestMaxPerYear: 2, free: true,
      ageGroups: [
        { label: "18–24", min: 18, max: 24 }, { label: "25–29", min: 25, max: 29 }, { label: "30–39", min: 30, max: 39 },
        { label: "40–49", min: 40, max: 49 }, { label: "50–59", min: 50, max: 59 }, { label: "60 år och äldre", min: 60 },
      ],
    },
    // Kommundelarna (Karims beslut 2026-11-25): Botkyrkas sex kommundelar (Hallunda–Norsborg, Fittja, Alby, Tumba, Tullinge och
    // Vårsta–Grödinge, botkyrka.se) med Hallunda och Norsborg, Vårsta och Grödinge var för sig och Storvreten i Tumba, uppdelade
    // i norra och södra Botkyrka. Deltagare som bor utanför kommunen räknas för sig. Produktionen: supabase/manual/2026-11-kommundelar-botkyrka.sql.
    districts: {
      regions: [{ key: "norra", label: "Norra Botkyrka" }, { key: "sodra", label: "Södra Botkyrka" }, { key: "utanfor", label: "Utanför Botkyrka" }],
      items: [
        { key: "alby", label: "Alby", region: "norra" },
        { key: "fittja", label: "Fittja", region: "norra" },
        { key: "hallunda", label: "Hallunda", region: "norra" },
        { key: "norsborg", label: "Norsborg", region: "norra" },
        { key: "grodinge", label: "Grödinge", region: "sodra" },
        { key: "storvreten", label: "Storvreten", region: "sodra" },
        { key: "tullinge", label: "Tullinge", region: "sodra" },
        { key: "tumba", label: "Tumba", region: "sodra" },
        { key: "varsta", label: "Vårsta", region: "sodra" },
        { key: "utanfor_botkyrka", label: "Utanför Botkyrka", region: "utanfor" },
      ],
    },
    termination: { returnDataWithinDays: 31, deleteAfterReturn: true },
    retention: "ATT_FASTSTÄLLA enligt PUB-avtalet",
    // Bilagor till beställningen gallras inte automatiskt (beslut 5, 2026-10-08) – ingen retentionRules.
    escalationLadder: [
      { step: 0, level: "mindre", text: "Mindre avvikelse – påverkar inte kärnverksamheten och kan åtgärdas enkelt och snabbt." },
      { step: 1, level: "större", text: "Större avvikelse – flera återkommande mindre avvikelser eller en avvikelse som kännbart påverkar kärnverksamheten. Skriftlig varning kan ges." },
      { step: 2, level: "allvarlig", text: "Allvarlig avvikelse – flera återkommande större avvikelser eller avbrott i kärnverksamheten. Skriftlig varning kan ges." },
      { step: 3, level: "allvarlig", text: "Upprepade allvarliga avvikelser. Skriftlig varning kan ges. Tre varningar kan leda till uppsägning." },
      { step: 4, level: "hävning", text: "Risk för hävning av avtalet." },
    ],
    warningsBeforeTermination: 3,
    penalties: { deviationOre: 2500000, insufficientInformationOre: 2500000 },
    economicDeviation: "Kostnader avviker från anbud, timmar stämmer inte med utfört uppdrag, fel pris eller fel/saknad information på fakturan.",
    keyPersonnelChangeRequiresApproval: true,
    // Beslut 2026-09-30 (SPEC §8.4, docs/PLAN-ROST.md): Gemini Flash via Vertex AI EU. Botkyrka har skriftligen godkänt inspelning
    // för coacher (2026-09-29) och för kommunens handläggare och deltagare (2026-09-30). Tills kontot i Google Cloud finns kör
    // testmiljön den simulerade leverantören (MM_AI_PROVIDER=simulated).
    ai: {
      provider: "vertex_eu",
      recordingApprovedByCustomer: "2026-09-29",
      recording: { coach: true, customer: true, participant: true, approvedByCustomerOn: "2026-09-30" },
      maxMinutes: { coach: 60, customer: 5, participant: 5 },
      languages: ["sv", "en", "ar", "so"],
      participantLinkValidDays: 7,
    },
    texts: {
      termination: "Uppsägning utan skäl tidigast två år efter start. Tre månaders uppsägningstid.",
      scope: "Minst 70 och upp till 100 årsplatser i tolv avtalsområden (A–L). Miljonbemanning är rangordnad 1 i alla områden.",
    },
    // Veckorapport (AFK: närvaro på deltagarnivå varje vecka), månadsrapport (mall 02) och beställarrapport (SPEC §7.11 e).
    // Månadsrapport bara för en månad med minst 11 inskrivna dagar (beslut 2026-10-01, samma regel som testdatat).
    // Beställarrapportens sista dag är inte fastställd med Botkyrka – förslaget är 8:e arbetsdagen kl. 16.00 (som testdatat).
    reportSchedule: {
      automatic: ["weekly_attendance", "monthly", "customer_summary"],
      monthly: { minEnrolledDays: 11 },
      customerSummaryDue: { nthWorkingDay: 8, time: "16:00" },
    },
  }),
);

// ---------------------------------------------------------------- Miljonbemannings interna regler (org_settings)
// Inte avtalskrav – styr notiser, påminnelser och eskalering. Prototypens S.orgConfig.
export const ESCALATION_ROLES = ["chef", "avtalsansvarig", "samordnare"] as const;
export type EscalationRole = (typeof ESCALATION_ROLES)[number];
/** Kanaler för personliga notiser: i appen och e-post (e-posten innehåller aldrig personuppgifter). */
export const APP_NOTIFY_CHANNELS = ["app", "email"] as const;
export type AppNotifyChannel = (typeof APP_NOTIFY_CHANNELS)[number];

const AppNotifyChannelSchema = z.enum(APP_NOTIFY_CHANNELS);
export const OrgSettingsSchema = z.strictObject({
  billing: z.strictObject({
    /** Internt mål: fakturor i Fortnox senast n:e arbetsdagen efter månadsskiftet. */
    fortnoxWithinWorkingDays: PosInt,
    internalGoal: z.boolean(),
  }),
  alerts: z.strictObject({
    /** Flagga när första mötet inte är bokat efter så här många dagar. */
    firstMeetingNotBookedAfterDays: PosInt,
    /** Klockslag då uppföljningar och åtgärdsplaner förfaller. */
    followUpDueTime: TimeSchema,
  }),
  notifications: z.strictObject({
    onAssignment: z.strictObject({
      to: z.array(z.enum(["lead_coach", "team"])).min(1),
      channels: z.array(AppNotifyChannelSchema).min(1),
      /** Låst: e-post innehåller aldrig personuppgifter (CLAUDE.md punkt 9). */
      emailContainsPersonalData: z.literal(false),
    }),
    progressionWatch: z
      .strictObject({
        internalRule: z.boolean(),
        noProgressSignals: z.array(z.enum(["weekly_goal_not_met", "no_approved_check_in"])),
        remindCoachAfterWeeks: PosInt,
        escalateAfterConsecutiveWeeks: PosInt,
        escalateTo: z.array(z.enum(ESCALATION_ROLES)).min(1),
        /** Låst: eskaleringen syns aldrig för coachen (styrs av behörigheten, inte av en inställning). */
        escalationVisibleToCoach: z.literal(false),
        reminderSchedule: z.string().min(1),
        channels: z.array(AppNotifyChannelSchema).min(1),
      })
      .refine((w) => w.escalateAfterConsecutiveWeeks > w.remindCoachAfterWeeks, {
        message: "Eskaleringen måste komma efter påminnelsen",
        path: ["escalateAfterConsecutiveWeeks"],
      }),
  }),
  /**
   * Automatisk närvaro (Karims beslut 1, 2026-10-09): efter dagens slut registreras Närvarande (källa "auto") för varje
   * passerat tillfälle som saknar närvaro – frånvaro registreras av coachen. Saknas avsnittet gäller standardvärdena
   * (AUTO_ATTENDANCE_DEFAULTS: på, 18:00 Stockholmstid). Läses med autoAttendanceOf().
   */
  attendance: z
    .strictObject({
      /** Jobbet auto_attendance registrerar närvaro automatiskt. */
      autoPresent: z.boolean(),
      /** Klockslaget (Europe/Stockholm) då dagen räknas som slut och jobbet körs. */
      autoPresentAt: TimeSchema,
    })
    .optional(),
});
export type OrgSettings = z.infer<typeof OrgSettingsSchema>;
export const parseOrgSettings = (raw: unknown): OrgSettings => OrgSettingsSchema.parse(raw);

/** Standard för automatisk närvaro när organisationens inställningar saknar avsnittet (beslut 2026-10-09). */
export const AUTO_ATTENDANCE_DEFAULTS = deepFreeze({ autoPresent: true, autoPresentAt: "18:00" });
export type AutoAttendanceSettings = { autoPresent: boolean; autoPresentAt: string };
/** Inställningen för automatisk närvaro med standardvärdena (DEFAULT_ORG_SETTINGS är prototypens regler och saknar den). */
export function autoAttendanceOf(s: Pick<OrgSettings, "attendance"> | null | undefined): AutoAttendanceSettings {
  return { ...AUTO_ATTENDANCE_DEFAULTS, ...(s?.attendance ?? {}) };
}

export const DEFAULT_ORG_SETTINGS: OrgSettings = deepFreeze(
  OrgSettingsSchema.parse({
    billing: { fortnoxWithinWorkingDays: 3, internalGoal: true },
    alerts: { firstMeetingNotBookedAfterDays: 3, followUpDueTime: "16:00" },
    notifications: {
      onAssignment: { to: ["lead_coach", "team"], channels: ["app", "email"], emailContainsPersonalData: false },
      progressionWatch: {
        internalRule: true,
        noProgressSignals: ["weekly_goal_not_met", "no_approved_check_in"],
        remindCoachAfterWeeks: 1,
        escalateAfterConsecutiveWeeks: 2,
        escalateTo: ["chef"],
        escalationVisibleToCoach: false,
        reminderSchedule: "måndag 08.00 för föregående vecka",
        channels: ["app", "email"],
      },
    },
  }),
);
