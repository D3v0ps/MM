// Kontrakt för området ärenden (frågor och kommandon). Importeras av skärmar – aldrig hanterarna.
import { z } from "zod";
import { command, query, type Result } from "@/api/contract";
import { AKTIVITETER, BILLING, BONUS, CARD, CASE_FACTS, CASE_STATS, CASES, COACH, DELMAL, GRUPPER, INBOX, LOG, MGMT, NAV, PORTAL, REPORTS } from "@/api/invalidation";
import { CASE_GOAL_WRITES, GoalIdsSchema, type NoteGoalsOutcome } from "../delmal/api";
import {
  ACTIVITY_KINDS, CASE_NOTE_AUDIENCES, CASE_NOTE_KINDS, CASE_SOURCES, END_REASONS, FIRST_MEETING_NO_SHOW_KINDS, PARTICIPANT_FILE_CATEGORIES, PREFERRED_CONTACTS, PRIOR_ASSESSMENTS, TEAM_ROLES,
  type FirstMeetingNoShowKind, type PreferredContact, type PriorAssessment, type TeamRole,
  type ParticipantFileCategory,
  type ActivityKind, type CaseNoteAudience, type CaseNoteKind, type LocalDate, type LocalDateTime, type MonthKey, type AiConsentStatus, type AlertKind, type AlertSeverity, type AttendanceStatus, type CaseStatus, type CheckInMode, type FourRights,
  type GoalStatus, type OutcomeEventKind, type PlacementStatus, type ReportKind, type ReportStatus, type ResultClass, type TrafficLight,
} from "@/data/schema";
import type { SlaTone } from "@/core/sla";
import { WEEK_PLAN_KINDS, type DistrictOptionGroup, type WeekPlanDay } from "@/core/config";
import type { OrderPeriodBasis } from "@/core/early-start";
import type { WeekPlanRow } from "@/core/schedule";
import { IdSchema, LocalDateSchema, LocalDateTimeSchema, LongText, MonthKeySchema, ShortText, WeekKeySchema } from "../_shared/schemas";
import type { DecisionForm } from "../inkorg/api";
import type { MonthlyModel, ReportDocView } from "../rapporter/api";
import type { MonthlyGaps } from "../rapporter/model";

// ---- Delade kommandon (portade från prototypens 03-domain.js)
// Samma beteende, valideringar, felkoder och texter som prototypens MM.defineAction. Nyckeln är "arenden.<prototypens namn>".
// Affärsfel returneras som { ok: false, error, message } – message är en text till användaren (klarspråk).
// Gemensamma felkoder: not_found = ärendet finns inte eller rollen får inte se det, forbidden = rollen får se men inte ändra.

/** Högsta antal veckor i en beställning (12 månader kan bli 53 ISO-veckor, annan tidsperiod lite längre). */
export const MAX_ORDER_WEEKS = 60;
/** Motiveringen vid "Annan tidsperiod": minst och högst så här många tecken. */
export const ORDER_REASON_MIN = 10;
/**
 * Felet när enheten ser ut att innehålla ett personnummer (CLAUDE.md punkt 2): enheten är fritext som handläggaren skriver, och
 * den räknas i statistiken (anvisande enhet, Karims beslut 2026-11-25). Samma text i portalen, Registrera beställning,
 * arenden.caseCreate och arenden.caseUpdate (koden "unit") och inkorg.register (koden "referrer"). Återexporteras från ./order.ts.
 */
export const UNIT_PNR = "Skriv bara enhetens namn, utan personnummer.";
/** Felet när kommundelen saknas i kommunens formulär (avtalet har kommundelar). */
export const DISTRICT_REQUIRED = "Välj deltagarens kommundel.";
/** Felet när kommundelen inte finns i avtalets lista. */
export const DISTRICT_UNKNOWN = "Välj en kommundel i listan.";
export const ORDER_REASON_MAX = 500;

/**
 * Ny beställning (portalen; telefon eller mejl registreras av Miljonbemanning) – prototypens case.create, ändrad efter
 * beslutet 2026-10-07 (synpunkt #3–#10): enheten är fritext, ingen beställarreferens, inget yrkesspår och ingen fråga om
 * skyddade personuppgifter i kommunens formulär. Beslut 2026-10-09: kommunen anger yrkesområdet (primaryArea – ett aktivt
 * avtalsområde, obligatoriskt för kommunen), ingen bostadsort och ingen kontaktväg (city och preferredContact är valfria –
 * utan kontaktväg blir den SMS, e-post eller telefon efter uppgifterna, se defaultPreferredContact). Omfattningen är
 * orderPeriodMonths (ett av avtalets alternativ – planerat slut räknas fram från önskat startdatum) eller "Annan
 * tidsperiod": plannedEnd och orderPeriodReason. Bakgrundsinformation om deltagaren: priorAssessment (kartläggning – ja
 * eller nej för kommunen; "vet inte" finns kvar för äldre beställningar och Miljonbemannings registrering), background och
 * bilagor (attachmentIds – egna uppladdningar med arenden.bilagaStart/bilagaKlar). Ger nästa ärendenummer i avtalets serie
 * och skickar ordererkännandet. Kommunens handläggare beställer alltid i eget namn. contractId: utelämnas = användarens
 * aktiva avtal. Personnummer krypteras innan det sparas och skickas aldrig tillbaka.
 */
// Omräkning brett med flit: ett nytt ärende syns i listor, inkorg, portal, KPI:er och fakturering.
export const caseCreate = command("arenden.caseCreate", z.object({
  contractId: IdSchema.optional(),
  source: z.enum(CASE_SOURCES).optional(),
  /** Beställande handläggare. Ignoreras för kommunens handläggare (alltid den inloggade). */
  referrerId: IdSchema.nullable().optional(),
  /** Enheten som handläggaren arbetar på (fritext, synpunkt #4). Sparas i profilen om den saknas där. */
  referrerUnit: z.string().max(120).optional(),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  pnr: z.string().max(20).optional(),
  phone: z.string().max(40).optional(),
  email: z.string().max(200).optional(),
  city: z.string().max(100).optional(),
  /** Bara när kontaktvägen är brev. */
  address: z.string().max(300).nullable().optional(),
  /** Utelämnas = SMS, e-post eller telefon efter uppgifterna (kommunens formulär frågar inte, beslut 2026-10-09). */
  preferredContact: z.enum(PREFERRED_CONTACTS).optional(),
  language: z.string().max(60).optional(),
  needsInterpreter: z.boolean().optional(),
  /** Bara Miljonbemanning (mejl eller telefon) – kommunens formulär har ingen beställarreferens (beslut 2026-10-07). */
  buyerReference: z.string().max(40).optional(),
  purchaseOrderNumber: z.string().max(40).nullable().optional(),
  /** Yrkesområdet (avtalsområdets kod) – obligatoriskt för kommunen (beslut 2026-10-09). Kan ändras när avropet accepteras. */
  primaryArea: z.string().max(10).nullable().optional(),
  /**
   * Deltagarens kommundel – nyckeln i avtalets lista (Karims beslut 2026-11-25). Obligatoriskt för kommunen när avtalet har
   * kommundelar; ett avtal utan kommundelar tar inte emot någon.
   */
  homeDistrict: z.string().max(40).nullable().optional(),
  /** Bara Miljonbemanning – alternativt område och yrkesspår sätts annars när avropet accepteras (synpunkt #8). */
  secondaryArea: z.string().max(10).nullable().optional(),
  vocationalTrack: z.string().max(200).optional(),
  desiredStart: LocalDateSchema.nullable().optional(),
  /** Omfattningen i månader (avtalets orderPeriods.months). */
  orderPeriodMonths: z.number().int().min(1).max(60).nullable().optional(),
  /** "Annan tidsperiod": slutdatumet och motiveringen. */
  plannedEnd: LocalDateSchema.nullable().optional(),
  orderPeriodReason: z.string().max(ORDER_REASON_MAX).nullable().optional(),
  /** Har en kartläggning genomförts? */
  priorAssessment: z.enum(PRIOR_ASSESSMENTS).nullable().optional(),
  /** Bakgrundsinformation om deltagaren (fritext). */
  background: z.string().max(4000).optional(),
  /** Bilagor som den inloggade redan har laddat upp (arenden.bilagaStart och arenden.bilagaKlar). */
  attachmentIds: z.array(IdSchema).max(10).optional(),
}), { invalidates: [CASES, INBOX, PORTAL, "coach.casePicker", "coach.minVecka", MGMT, BILLING, REPORTS, ...CASE_STATS, NAV, GRUPPER, ...LOG] }).returns<
  Result<{ caseId: string; caseNumber: string }, "buyer_ref" | "po_number" | "duplicate" | "referrer" | "forbidden" | "no_contract" | "order_period" | "unit" | "area" | "district" | "prior_assessment" | "attachments">
>();

/**
 * Acceptera avrop → orderbekräftelse (prototypens case.accept). Avtalsområde och yrkesspår sätts här (synpunkt #8) –
 * avtalsområdet är förifyllt med yrkesområdet ur beställningen (beslut 2026-10-09) och krävs om ärendet saknar det. Första mötet är obligatoriskt: planerat slut
 * räknas från mötesdagen (beslut 7, 2026-10-08 – också vid ombokning, se caseBookFirstMeeting). Omfattningen (6/12 månader
 * eller annan tidsperiod) är förifylld ur beställningen och kan ändras; "annan tidsperiod" behåller slutdatumet. Beställarreferensen
 * är valfri (MB fyller i den här eller före faktureringen, beslut 2026-10-07) – formatet kontrolleras om något skrivits.
 * Skapar orderbekräftelsen (levererad i portalen), teamet, notiser till coach och team, mejl till kommunen och kallelse till
 * deltagaren. buyerReference: utelämnas = ärendets nuvarande referens. Första mötet ska vara en arbetsdag som inte har passerat och
 * inte före beställningens dag (past, before_order, not_working_day – firstMeetingBookingProblem, samma regel som bokningen).
 *
 * Vem (Karims beslut 2026-11-09, migration 0041): samordnaren och avtalsansvarig – och avtalets intagsansvarige
 * (contracts.intake_coach_id): en coach tar emot bara i avtal där hen är intagsansvarig, andra coacher nekas (forbidden).
 * Efter en lyckad accept får avtalets samordnare, utom den som tog emot, notisen "Ny deltagare mottagen – BOT-…" i appen (aldrig
 * e-post eller SMS), och den intagsansvariges notis om beställningen märks som läst. Två som tar emot samtidigt: bara den första
 * går igenom (wrong_status för den andra – inget skrivs två gånger).
 */
// Omräkning brett med flit: skapar orderbekräftelsen (reports), ändrar inkorgen och deadlines, och ger coachen ärendet. Den
// intagsansvariges egen notis märks som läst – därför "notiser.".
export const caseAccept = command("arenden.caseAccept", z.object({
  caseId: IdSchema,
  leadCoachId: IdSchema,
  /** Första mötet – obligatoriskt: slutdatumet räknas från mötesdagen (beslut 7, 2026-10-08). */
  firstMeetingAt: LocalDateTimeSchema,
  primaryArea: z.string().max(10).nullable().optional(),
  secondaryArea: z.string().max(10).nullable().optional(),
  vocationalTrack: z.string().max(200).optional(),
  orderPeriodMonths: z.number().int().min(1).max(60).nullable().optional(),
  plannedEnd: LocalDateSchema.nullable().optional(),
  orderPeriodReason: z.string().max(ORDER_REASON_MAX).nullable().optional(),
  buyerReference: z.string().max(40).nullable().optional(),
  team: z.array(z.object({ userId: IdSchema, role: z.enum(TEAM_ROLES) })).max(10).optional(),
}), { invalidates: [CASES, INBOX, PORTAL, COACH, REPORTS, MGMT, BILLING, "praktik.", "notiser.", ...CASE_STATS, NAV, GRUPPER, ...LOG] }).returns<
  /** invitation: hur kallelsen går, i klarspråk (t.ex. "Kallelsen skickas med e-post.") – notifyParticipant. */
  Result<
    { reportId: string; caseNumber: string; invitation: string },
    | "not_found" | "buyer_ref" | "wrong_status" | "forbidden" | "coach" | "team" | "area" | "track" | "order_period" | "past" | "before_order" | "not_working_day"
    // Den intagsansvarige: en komplettering från kommunen väntar i avropsinkorgen – samordnaren för in den först.
    | "pending_supplement"
  >
>();

/**
 * Underlaget till dialogen som tar emot en beställning – samma dialog för alla (src/features/inkorg/screens/modals.tsx):
 * Acceptera i avropsinkorgen (samordnare och avtalsansvarig) och Ta emot för avtalets intagsansvarige (Karims beslut
 * 2026-11-09). intake = dialogen visas för den intagsansvarige (rubriken Ta emot, ingen kvittens ur inkorgen);
 * defaultCoachId = huvudcoachen som är förvald – den intagsansvarige själv, annars ingen. supplementPending = kommunen har
 * skickat en komplettering som väntar i avropsinkorgen: den intagsansvarige tar inte emot förrän samordnaren har fört in den
 * (bara ja eller nej – coachen läser aldrig mejlet; alltid false för samordnaren och avtalsansvarig, som ser kompletteringen i
 * pendingSup). null = beställningen finns inte, är redan besvarad (för den intagsansvarige) eller så får rollen inte ta emot
 * den (andra coacher).
 */
export type AcceptFormView = DecisionForm & { intake: boolean; defaultCoachId: string | null; supplementPending: boolean };
export const caseAcceptForm = query("arenden.acceptForm", z.object({ caseId: IdSchema })).returns<AcceptFormView | null>();

/**
 * Avböj avrop med orsak (prototypens case.decline). Kommunen får ett mejl utan personuppgifter. Bara samordnaren och
 * avtalsansvarig – aldrig den intagsansvarige (0041).
 */
// Omräkning som caseAccept (samma listor, inkorg och deadlines berörs).
export const caseDecline = command("arenden.caseDecline", z.object({
  caseId: IdSchema,
  reason: z.string().max(2000),
}), { invalidates: [CASES, INBOX, PORTAL, COACH, REPORTS, MGMT, BILLING, "praktik.", "notiser.", ...CASE_STATS, NAV, GRUPPER, ...LOG] }).returns<Result<object, "not_found" | "reason" | "wrong_status" | "forbidden">>();

/** Fält som kan ändras med arenden.caseUpdate. Kommunens handläggare får bara ändra beställarens kontaktuppgifter. */
export const CasePatchSchema = z.strictObject({
  referrerName: ShortText.nullable(),
  referrerUnit: ShortText.nullable(),
  referrerPhone: z.string().max(40).nullable(),
  referrerEmail: z.string().max(200).nullable(),
  desiredStart: LocalDateSchema.nullable(),
  // Inget plannedStart: planerat startdatum sätts av accept och Boka första möte, och faktureringen räknas från det (Karims beslut
  // 2026-11-25) – en ändring här gick förbi spärren för fakturerade månader.
  plannedWeeks: z.number().int().min(1).max(MAX_ORDER_WEEKS).nullable(),
  plannedEnd: LocalDateSchema.nullable(),
  orderValueWeeks: z.number().int().min(1).max(104).nullable(),
  orderPeriodMonths: z.number().int().min(1).max(60).nullable(),
  orderPeriodReason: z.string().max(ORDER_REASON_MAX).nullable(),
  priorAssessment: z.enum(PRIOR_ASSESSMENTS).nullable(),
  meetingDay: z.number().int().min(0).max(6).nullable(),
  meetingTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  location: ShortText,
  vocationalTrack: ShortText,
  secondaryAreaCode: z.string().max(10).nullable(),
  purchaseOrderNumber: z.string().max(40).nullable(),
  pausedWeeks: z.array(WeekKeySchema).max(60),
  pauseReason: ShortText.nullable(),
  backgroundInfo: z.string().max(4000),
}).partial();
export type CasePatch = z.infer<typeof CasePatchSchema>;
export const CUSTOMER_PATCH_FIELDS = ["referrerName", "referrerUnit", "referrerPhone", "referrerEmail"] as const satisfies readonly (keyof CasePatch)[];

/**
 * Ändra ärendefält med revisionslogg (prototypens case.update). Prototypens patch ordererContact { name, unit, phone, email }
 * motsvaras av referrerName, referrerUnit, referrerPhone och referrerEmail.
 */
export const caseUpdate = command("arenden.caseUpdate", z.object({
  caseId: IdSchema,
  patch: CasePatchSchema,
}), { invalidates: [CASES, PORTAL, INBOX, BILLING, COACH, REPORTS, MGMT, NAV, GRUPPER, ...LOG] }).returns<Result<{ changed: string[] }, "not_found" | "forbidden" | "po_number" | "unit">>();

/** Rollerna som ändrar kommundelen på deltagarkortet (samma som triggern cases_district_guard, 0046). */
export const DISTRICT_EDITOR_ROLES = ["samordnare", "avtalsansvarig", "coach"] as const;
/**
 * Ändra deltagarens kommundel på deltagarkortet (Karims beslut 2026-11-25): samordnaren, avtalsansvarig och coachen, i alla lägen.
 * Nyckeln ska finnas i avtalets lista; null = Uppgift saknas. Revisionsloggen: case.updated med fields ["homeDistrict"] – aldrig
 * värdet.
 */
export const caseSetHomeDistrict = command("arenden.kommundel", z.object({
  caseId: IdSchema,
  homeDistrict: z.string().trim().max(40).nullable(),
}), { invalidates: [CASES, PORTAL, INBOX, COACH, REPORTS, MGMT, NAV, GRUPPER, ...LOG] }).returns<Result<{ changed: boolean }, "not_found" | "forbidden" | "district">>();

/** Ändra beställarreferens (prototypens case.setBuyerRef). source = t.ex. uppgiftens id eller "ekonom". */
export const caseSetBuyerRef = command("arenden.caseSetBuyerRef", z.object({
  caseId: IdSchema,
  reference: z.string().max(40),
  source: ShortText.optional(),
}), { invalidates: [CASES, BILLING, INBOX, PORTAL, REPORTS, MGMT, "coach.minVecka", "admin.users", NAV, GRUPPER, ...LOG] }).returns<Result<object, "not_found" | "buyer_ref" | "forbidden">>();

/**
 * Boka eller boka om första mötet (prototypens case.bookFirstMeeting). Slutdatumet, planerade veckor och ordervärdet i veckor
 * räknas om från mötesdagen (beslut 7, 2026-10-08; "annan tidsperiod" behåller kommunens slutdatum). Bokas mötet om efter att
 * orderbekräftelsen levererats skapas en ny version av den (den gamla märks ersatt) och kommunen får ett mejl utan
 * personuppgifter. Kallelse med e-post, SMS och utringning (notifyParticipant, beslut 2026-10-09) – finns ingen kanal får
 * samordnaren en uppgift att ringa deltagaren. Aldrig vid skyddade personuppgifter. Tiden ska vara en arbetsdag som inte har
 * passerat, inte före beställningens dag, inte samma som det bokade mötet och inte en tid som redan är registrerad som frånvaro i
 * ärendet (past, before_order, same_time, registered, not_working_day – firstMeetingBookingProblem, alla roller). Med fakturering
 * från planerat startdatum (billing.billFromPlannedStart) nekas en vanlig ombokning som flyttar planerat startdatum över en månad
 * som är fakturerad eller godkänd (invoiced – rebookBillingProblem, samma spärr som Ändra startdatum).
 *
 * Efter en registrering av att deltagaren inte kom eller inte kan komma (Karims beslut 2026-11-27 – ett bekräftat ärende utan
 * startdatum med en registrering för något av sina första möten): bara mötet flyttas. Planerat startdatum, planerat slut,
 * planerade veckor och omfattningen står kvar som i orderbekräftelsen som kommunen har. Ingen ny version av orderbekräftelsen,
 * inget mejl och inget i portalen – den levererade orderbekräftelsen fryses (utan att skickas) så att den visar det ursprungliga
 * mötet (confirmation om den inte går att frysa – inget ändras). Mötet får inte ligga efter planerat slut (after_end). Deltagaren
 * får kallelsen som vanligt. Loggen case.first_meeting_booked med reason after_no_show. Coachen bokar om efter varje registrering.
 */
// Omräkning som caseAccept: skriver ärendet, orderbekräftelsen (reports) och utskicken; slutdatumet påverkar deadlines, flaggor och fakturering.
export const caseBookFirstMeeting = command("arenden.caseBookFirstMeeting", z.object({
  caseId: IdSchema,
  at: LocalDateTimeSchema,
}), { invalidates: [CASES, INBOX, PORTAL, COACH, REPORTS, MGMT, BILLING, "praktik.", ...CASE_STATS, NAV, GRUPPER, ...LOG] }).returns<
  /** invitation: hur kallelsen gick, i klarspråk – till bekräftelsen efter bokningen. */
  Result<{ invitation: string }, "not_found" | "forbidden" | "order_period" | "past" | "before_order" | "same_time" | "registered" | "not_working_day" | "after_end" | "confirmation" | "invoiced">
>();

/** Byt huvudcoach med orsak (prototypens case.changeCoach). Nya coachen och kommunen får notis utan personuppgifter. */
export const caseChangeCoach = command("arenden.caseChangeCoach", z.object({
  caseId: IdSchema,
  toCoachId: IdSchema,
  reason: z.string().max(2000),
}), { invalidates: [CASES, COACH, PORTAL, INBOX, MGMT, REPORTS, "praktik.", "rost.", "notiser.", NAV, GRUPPER, ...LOG] }).returns<Result<object, "not_found" | "reason" | "coach" | "forbidden">>();

// ---- Starta insatsen, veckoplan, tillfällen och team (beslut 2026-10-08, skarp drift: i skarp drift blev ett ärende aldrig "Pågår")
const TimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Klockslag ska skrivas TT:MM");
/** En rad i veckoplanen: veckodag 0–4 (måndag–fredag), typ, klockslag, längd och plats. */
export const WeekPlanRowSchema = z.strictObject({
  weekday: z.number().int().min(0).max(4),
  kind: z.enum(WEEK_PLAN_KINDS),
  time: TimeSchema,
  durationMin: z.number().int().min(15).max(600),
  location: ShortText,
});
export const WeekPlanSchema = z.array(WeekPlanRowSchema).min(1).max(10);

/**
 * Starta insatsen: bekräftat ärende med bokat första möte. Startdatumet är första mötets dag om inget annat anges och
 * aldrig före mötet. Sätter status Pågår och startdatum, skapar tillfällena från startdatumet till planerat slut enligt
 * veckoplanen (helgdagar hoppas över, högst 60 veckor), statushistorik och loggen case.started. Huvudcoachen, samordnare
 * och avtalsansvarig. Kom deltagaren inte till det bokade första mötet (Karims beslut 2026-11-09) nekas starten (no_show) tills
 * ett nytt första möte är bokat – sedan gäller den vanliga regeln (tidigast det nya mötets dag).
 *
 * Deltagaren kom före det bokade första mötet (Karims beslut 2026-11-09): startdatumet får ligga före mötets dag när dagen är i
 * dag eller har varit (start_date annars – en kommande dag före mötet bokas om), inte ligger före beställningens dag
 * (before_order), är en arbetsdag (not_working_day) och inte hör till en fakturerad eller godkänd månad (invoiced). Första mötet
 * flyttas då till startdagen med klockslaget meetingTime (annars det bokade mötets klockslag; no_show om det flyttade mötet inte
 * ligger efter ett möte som deltagaren enligt en registrering inte kom till), planerat slut räknas om från startdagen (order_period om omfattningen inte går att
 * räkna), kommunen får en ny version av orderbekräftelsen och mejlet "Orderbekräftelsen … är uppdaterad" – och deltagaren får
 * ingen kallelse. Loggen får case.first_meeting_booked (rebooked, reason came_earlier) och case.started. Svaret: movedMeetingAt
 * (det flyttade mötet, annars null) och plannedEnd (det slut som gäller efter starten).
 *
 * Efter en registrering av att deltagaren inte kom (Karims beslut 2026-11-27): bara mötet flyttas till startdagen – planerat
 * startdatum och planerat slut står kvar som i orderbekräftelsen, och kommunen får ingen ny version (orderbekräftelsen fryses,
 * confirmation om det inte går). Loggen får afterNoShow. Svaret confirmationUpdated: kommunen fick en ny version.
 */
// Omräkning brett med flit: statusen och tillfällena syns i listor, Min vecka, närvaro, portal, rapporter, KPI:er och fakturering.
// Delmålen vid start (Karims beslut 2026-12-02) blir Uppnått automatiskt – fliken Delmål och punkterna räknas om (DELMAL, BONUS).
export const caseStart = command("arenden.caseStart", z.object({
  caseId: IdSchema,
  startDate: LocalDateSchema,
  plan: WeekPlanSchema,
  /** Klockslaget för första mötet när startdatumet ligger före det bokade mötet (TT:MM). Läses bara då. */
  meetingTime: TimeSchema.optional(),
}), { invalidates: [CASES, COACH, PORTAL, INBOX, REPORTS, MGMT, BILLING, "praktik.", ...CASE_STATS, NAV, AKTIVITETER, GRUPPER, BONUS, DELMAL, ...LOG] }).returns<
  Result<
    { activities: number; firstActivityAt: string | null; movedMeetingAt: string | null; plannedEnd: string | null; confirmationUpdated: boolean },
    | "not_found" | "forbidden" | "wrong_status" | "no_meeting" | "no_show" | "registered" | "start_date" | "before_order" | "not_working_day" | "invoiced" | "order_period"
    | "no_end" | "plan" | "confirmation"
  >
>();

/**
 * Ändra veckoplanen för ett pågående ärende: framtida tillfällen utan registrerad närvaro ersätts av den nya planen;
 * tillfällen med närvaro rörs aldrig. Praktikdagar från en praktik rörs bara om planen själv innehåller praktikdagar.
 * Logg case.schedule_changed.
 */
export const caseScheduleChange = command("arenden.caseScheduleChange", z.object({
  caseId: IdSchema,
  plan: WeekPlanSchema,
}), { invalidates: [CASES, COACH, PORTAL, INBOX, REPORTS, MGMT, BILLING, "praktik.", ...CASE_STATS, NAV, AKTIVITETER, GRUPPER, BONUS, ...LOG] }).returns<
  Result<{ removed: number; added: number }, "not_found" | "forbidden" | "wrong_status" | "no_end" | "plan" | "location">
>();

/** Lägg till ett enstaka tillfälle i ett pågående ärende (den som arbetar i ärendet). Logg activity.added. */
export const activityAdd = command("arenden.activityAdd", z.object({
  caseId: IdSchema,
  kind: z.enum(ACTIVITY_KINDS),
  startsAt: LocalDateTimeSchema,
  durationMin: z.number().int().min(15).max(600),
  location: ShortText,
  /** Delmålen som tillfället tränar (Karims beslut 2026-11-11): aktiva delmål i ärendets avtal. Internt. */
  progressGoalIds: GoalIdsSchema.optional(),
}), { invalidates: [CASES, COACH, PORTAL, INBOX, REPORTS, MGMT, BILLING, "praktik.", ...CASE_STATS, NAV, AKTIVITETER, BONUS, ...LOG] }).returns<
  Result<{ activityId: string }, "not_found" | "forbidden" | "wrong_status" | "date" | "duplicate" | "location" | "goals">
>();

/**
 * Ta bort ett tillfälle som saknar registrerad närvaro. Logg activity.removed. Ett tillfälle i en gruppaktivitet tas bort i
 * aktivitetsvyn (aktiviteter.taBort) – här nekas det (group_activity).
 */
export const activityRemove = command("arenden.activityRemove", z.object({ activityId: IdSchema }), {
  invalidates: [CASES, COACH, PORTAL, INBOX, REPORTS, MGMT, BILLING, "praktik.", ...CASE_STATS, NAV, AKTIVITETER, BONUS, ...LOG],
}).returns<Result<object, "not_found" | "forbidden" | "has_attendance" | "group_activity">>();

/**
 * Ändra tiden för ett tillfälle utan att göra om det (Karims beslut 2026-11-11): ny dag, tid och längd – och plats om den anges.
 * Reglerna: src/core/activity-move.ts (ingen närvaro, inom insatsen, arbetsdag, inget uppehåll, ingen fakturerad eller godkänd
 * månad, ingen krock). Deltagaren får meddelandet aktivitet_andrad (tid, plats och Miljonbemannings telefonnummer – CLAUDE.md
 * punkt 9) när notify är sant och den nya tiden inte har passerat. Ett tillfälle i en gruppaktivitet flyttas i aktivitetsvyn
 * (group_activity). expectedStartsAt = tiden dialogen visade: flyttades tillfället under tiden nekas flytten (conflict).
 * Logg activity.moved med id:n och tiderna.
 */
export const activityMove = command("arenden.activityMove", z.object({
  activityId: IdSchema,
  expectedStartsAt: LocalDateTimeSchema,
  startsAt: LocalDateTimeSchema,
  durationMin: z.number().int().min(15).max(600),
  location: ShortText.optional(),
  notify: z.boolean(),
  /**
   * Delmålen som tillfället tränar (Karims beslut 2026-11-11). Utelämnat = oförändrat. Ändras bara delmålen flyttas inget och inget
   * meddelande skickas.
   */
  progressGoalIds: GoalIdsSchema.optional(),
}), {
  // Nya delmål på ett tillfälle med närvaro ger Tränar automatiskt (delmålen på deltagarkortet).
  invalidates: [CASES, COACH, PORTAL, INBOX, REPORTS, MGMT, BILLING, "praktik.", ...CASE_STATS, NAV, AKTIVITETER, BONUS, DELMAL, ...LOG],
}).returns<
  Result<
    { changed: boolean; notified: string | null },
    "not_found" | "group_activity" | "wrong_status" | "conflict" | "has_attendance" | "started" | "past" | "date" | "not_working_day" | "paused_week" | "invoiced" | "overlap" | "location"
    | "goals"
  >
>();

/**
 * Ändra teamet (samordnare och avtalsansvarig): arbetsgivarmatchare och SYV/metodstöd läggs till eller tas bort (teamvalet
 * Handledare finns inte sedan 2026-10-09 – en befintlig yrkesspecifik handledare tas bort när teamet sparas). Huvudcoachen byts med arenden.caseChangeCoach (orsak och notis till kommunen). Nya medlemmar får samma notis som
 * vid accept (bara ärendenummer). Logg case.team_changed.
 */
export const caseSetTeam = command("arenden.caseSetTeam", z.object({
  caseId: IdSchema,
  team: z.array(z.object({ userId: IdSchema, role: z.enum(TEAM_ROLES) })).max(10),
}), { invalidates: [CASES, COACH, INBOX, MGMT, REPORTS, "praktik.", "rost.", "notiser.", GRUPPER, NAV, ...LOG] }).returns<
  Result<{ added: number; removed: number }, "not_found" | "forbidden" | "wrong_status" | "team">
>();

// ---------------------------------------------------------------- Kontaktväg på deltagarkortet (coachmötet 2026-10-09)
/** Rollerna som ändrar deltagarens kontaktväg (Miljonbemanning frågar deltagaren vid första mötet). */
export const CONTACT_EDITORS = ["samordnare", "avtalsansvarig", "coach", "admin"] as const;
/** Kontaktvägarna som väljs på deltagarkortet. Brev finns kvar för äldre ärenden men väljs inte här. */
export const CARD_CONTACTS = ["sms", "phone", "email"] as const;
/**
 * Ändra deltagarens kontaktväg (SMS, telefon eller e-post), telefonnummer och e-postadress. Samma regler som Registrera
 * beställning (contactErrors i src/core/contact.ts). Skriver persons via behörigheten (mm.person_write, 0032 – admin bara
 * kontaktuppgifterna). Revisionslogg person.contact_changed med id:n och vilka fält som ändrades – aldrig värdena.
 */
export const caseSetContact = command("arenden.caseSetContact", z.object({
  caseId: IdSchema,
  preferredContact: z.enum(CARD_CONTACTS),
  phone: z.string().trim().max(40),
  email: z.string().trim().max(200),
}), { invalidates: [CASES, COACH, PORTAL, INBOX, REPORTS, ...LOG] }).returns<Result<{ changed: boolean }, "not_found" | "forbidden" | "phone" | "email">>();

// ---------------------------------------------------------------- Byt yrkesområde (Karims beslut 2026-10-22)
/**
 * Yrkesområdet på deltagarkortet (bara Miljonbemanning): nuvarande yrkesområde, om det får bytas, de andra aktiva
 * yrkesområdena i avtalet och bytena hittills (nyast först). null = ingen åtkomst till ärendet (kommunen ser kortet i portalen,
 * där bara nuvarande yrkesområde visas som förut).
 */
export type CaseAreaView = {
  caseId: string;
  current: { code: string; name: string } | null;
  /** Coach, samordnare och avtalsansvarig med full åtkomst i ett bekräftat, pågående eller pausat ärende. */
  canChange: boolean;
  /** Varför bytet inte går (avslutat ärende …) – bara för den som annars får byta. */
  blockedText: string | null;
  /** Avtalets andra aktiva yrkesområden att byta till, med yrkesspåren att välja bland (tom lista = inga förslag). */
  options: { code: string; name: string; tracks: string[] }[];
  /** Nuvarande yrkesspår ("" = inte valt) – det hör till det nuvarande yrkesområdet och följer inte med bytet. */
  track: string;
  /** Månaden då fakturan börjar räknas på det nya yrkesområdet om bytet görs nu ("november 2026"). */
  effectiveMonth: MonthKey;
  /**
   * Bytena, nyast först, med yrkesområdenas namn och motiveringen (den låsta anteckningen – null om läsaren inte ser den).
   */
  history: {
    id: string; changedAt: LocalDateTime; fromArea: string; toArea: string; fromName: string; toName: string; byName: string; effectiveMonth: MonthKey;
    motivation: string | null;
  }[];
};
// Nyckeln ligger utanför CARD ("arenden.kort…"): raden ändras bara när ärendet ändras (CASES räknar om den), inte av kortets
// övriga kommandon (meddelanden, anteckningar).
export const caseAreaView = query("arenden.yrkesomrade", z.object({ caseId: IdSchema })).returns<CaseAreaView | null>();

/**
 * Byt deltagarens yrkesområde med en kort motivering (10–300 tecken, inga personnummer). I ordning: motiveringen sparas som
 * en anteckning i deltagarkortet (bara Miljonbemanning ser den), bytet sparas (case_area_changes), ärendets yrkesområde ändras,
 * revisionsloggen får case.area_changed (id:n och koder – aldrig motiveringen) och grupp och inbjudningar följer med
 * (afterCaseAreaChanged). Fakturan räknas på det nya yrkesområdet från och med bytets månad (effectiveMonth – avtalets
 * billing.areaChangeFrom: bytesmånaden, Karims beslut 2026-12-02).
 */
// Omräkning CASE_FACTS (brett med flit), grupperna och inkorgen: yrkesområdet styr fakturaunderlaget, ledningens jämförelse per
// område, listorna, inkorgen, kortet, aktiviteterna och Grupper och nivåer (grupp och inbjudningar) och revisionsloggen.
export const caseChangeArea = command("arenden.bytYrkesomrade", z.object({
  caseId: IdSchema,
  toArea: z.string().trim().min(1).max(10),
  motivation: z.string().max(2000),
  /** Yrkesområdet som dialogen visade – har ärendet ett annat nu blir det conflict (någon annan har bytt under tiden). */
  fromArea: z.string().trim().min(1).max(10).optional(),
  /** Yrkesspåret i det nya yrkesområdet. Tomt eller utelämnat = väljs i kartläggningen (det gamla spåret följer aldrig med). */
  vocationalTrack: z.string().max(200).optional(),
}), { invalidates: [...CASE_FACTS, GRUPPER, INBOX] }).returns<
  Result<
    {
      changeId: string; noteId: string; effectiveMonth: MonthKey;
      /** Kommande aktiviteter med målgrupp som deltagaren bjöds in till och togs bort ur. null = stäms av senare (jobbet). */
      groups: { invited: number; removed: number } | null;
    },
    "not_found" | "forbidden" | "closed" | "no_area" | "area" | "same" | "motivation" | "pnr" | "track" | "conflict" | "unknown"
  >
>();

// ---------------------------------------------------------------- Ändra startdatum (Karims beslut 2026-10-29)
/**
 * Startdatumet på deltagarkortet (bara Miljonbemanning): nuvarande startdatum, om det får ändras och inom vilka datum, och
 * ändringarna hittills (nyast först) med motiveringen. null = ingen åtkomst till ärendet (kommunen ser startdatumet i portalen –
 * aldrig ändringarna eller motiveringen).
 */
export type CaseStartView = {
  caseId: string;
  startDate: LocalDate | null;
  /** Coach, samordnare och avtalsansvarig med full åtkomst i en pågående eller pausad insats (annars ingen knapp). */
  canChange: boolean;
  /** Tidigast: första mötets dag (null = inget möte registrerat). */
  earliest: LocalDate | null;
  /** Senast: slutdatumet, annars planerat slut (null = inget angivet). */
  latest: LocalDate | null;
  /** Ändringarna, nyast först. motivation = den låsta anteckningen (null om läsaren inte ser den). */
  history: { id: string; changedAt: LocalDateTime; fromDate: LocalDate; toDate: LocalDate; byName: string; motivation: string | null }[];
};
// Nyckeln ligger utanför CARD ("arenden.kort…") som yrkesområdets rad: den ändras bara när ärendet ändras (CASES räknar om den).
export const caseStartView = query("arenden.startdatum", z.object({ caseId: IdSchema })).returns<CaseStartView | null>();

/**
 * Ändra startdatumet i en pågående eller pausad insats med en kort motivering (10–300 tecken, inga personnummer). Kontrollen och
 * följderna i src/core/start-date.ts (planStartChange): inte före första mötets dag, inte efter planerat slut, ingen av månaderna
 * som ändringen rör får vara fakturerad eller godkänd (då behöver ekonomen kreditera först), ett tillfälle före det nya datumet
 * med närvaro som en människa registrerat eller en godkänd mötesrapport före det stoppar ändringen, och en månad som blir utan
 * månadsrapport får inte redan ha en lämnad eller godkänd rapport, en godkänd bedömning eller en bedömning som coachen sparat
 * (report). I ordning: motiveringen
 * sparas som en låst anteckning i deltagarkortet (bara Miljonbemanning ser den), ändringen sparas (case_start_changes – ärendets
 * startdatum ändras i samma steg), tillfällena före det nya datumet utan närvaro eller med bara automatisk närvaro tas bort (den
 * automatiska närvaron med dem), systemets utkast för en månad som blir utan månadsrapport tas bort (planen ligger kvar när nästa
 * månad får en rapport), samordnaren får en uppgift att rätta rapporter som redan är lämnade till kommunen och räknade med ett annat
 * startdatum (ärendets tidigare uppgift stängs), revisionsloggen får case.start_date_changed (id:n och datum – aldrig
 * motiveringen) och inbjudningarna till kommande gruppaktiviteter med målgrupp följer det nya datumet (deltagaren får då
 * aktivitetens vanliga meddelande med tid och plats). Inga tillfällen skapas bakåt i tiden. Planerat slut ändras inte. Kommunen
 * får inget meddelande. Avbryts det som görs efter att ändringen sparats svarar kommandot ok med incomplete – resten görs klart av
 * nästa ändring i ärendet eller rapportjobbet.
 */
// Omräkning CASE_FACTS (brett med flit), grupperna och inkorgen: startdatumet styr fakturaunderlaget, närvaron, veckorapporterna,
// flaggorna, listorna, kortet, portalen och aktiviteterna (tillfällen och inbjudningar tas bort eller läggs till).
export const caseChangeStart = command("arenden.andraStartdatum", z.object({
  caseId: IdSchema,
  startDate: LocalDateSchema,
  /** Startdatumet som dialogen visade – har ärendet ett annat nu blir det conflict (någon annan har ändrat under tiden). */
  expectedStartDate: LocalDateSchema,
  motivation: z.string().max(2000),
}), { invalidates: [...CASE_FACTS, GRUPPER, INBOX] }).returns<
  Result<
    {
      changeId: string; noteId: string; startDate: LocalDate;
      /** Tillfällen före det nya startdatumet som togs bort (också rader i gruppaktiviteter). */
      removed: number;
      /** Automatiska närvarorader som togs bort med tillfällena. */
      autoAttendanceRemoved: number;
      /** Kommande gruppaktiviteter med målgrupp som deltagaren bjöds in till och togs bort ur. null = stäms av senare (jobbet). */
      groups: { invited: number; removed: number } | null;
      /** Månaderna som blev utan månadsrapport och månadsbedömning. */
      droppedMonths: MonthKey[];
      /** Månaderna där systemets utkast (rapport, bedömning eller plan) togs bort – tomt när månaden inte hade några utkast än. */
      draftMonths: MonthKey[];
      /**
       * Rapporter som redan är lämnade till kommunen och räknade med ett annat startdatum – samordnaren har fått en uppgift (en
       * tidigare uppgift i ärendet stängs). 0 = inget behöver rättas, också när starten flyttats tillbaka.
       */
      corrections: number;
      /** Allt hann inte göras – startdatumet är ändrat och resten görs klart automatiskt. */
      incomplete: boolean;
    },
    | "not_found" | "forbidden" | "wrong_status" | "same" | "before_meeting" | "after_end" | "invoiced" | "attendance" | "report" | "motivation" | "pnr" | "conflict"
    | "unknown"
  >
>();

/**
 * Deltagaren kom inte till första mötet (Karims beslut 2026-11-09, migration 0040): ett bekräftat ärende utan startdatum med ett
 * bokat första möte. Giltig frånvaro när som helst efter bokningen (orsaken krävs – kort och saklig, inga personnummer), uteblev
 * utan att meddela när mötets tid har varit (Karims beslut 2026-11-27, 0047). Bara coach, samordnare och avtalsansvarig med full
 * åtkomst (samma som Starta insatsen). Kontrollen i src/core/first-meeting.ts (noShowProblem). Internt: kommunen får inget besked
 * och ser det aldrig – inga mejl, inga notiser, inget till deltagaren. Det är ingen närvaro: inga tillfällen och ingen närvaro
 * skapas (beställningen faktureras från planerat startdatum, Karims beslut 2026-11-25). Revisionsloggen får case.first_meeting_no_show
 * med id:n och slaget – aldrig orsaken. meetingAt = mötet som dialogen visade; har mötet bokats om under tiden blir det conflict.
 * Samma registrering igen (samma person, möte, slag och orsak – svaret kom inte fram) svarar som första gången.
 */
// Omräkning: kortet (rutan, knapparna, tidslinjen och Starta insatsen), startdatumets tidigaste dag, listan och flaggorna (som läser
// mötesdatumen för nyckeltalet Första möte inom en vecka), Min vecka (coachens och samordnarens rad), förfallotiderna, menyns
// räknare och revisionsloggen.
export const caseFirstMeetingNoShow = command("arenden.caseFirstMeetingNoShow", z.object({
  caseId: IdSchema,
  meetingAt: LocalDateTimeSchema,
  kind: z.enum(FIRST_MEETING_NO_SHOW_KINDS),
  reason: z.string().max(2000).optional(),
}), { invalidates: [CASES, "coach.minVecka", INBOX, NAV, ...LOG] }).returns<
  Result<{ noShowId: string; kind: FirstMeetingNoShowKind }, "not_found" | "forbidden" | "wrong_status" | "no_meeting" | "conflict" | "not_passed" | "already" | "reason" | "pnr">
>();

/**
 * Avsluta insatsen (prototypens case.close): resultatklass enligt avtalets resultatdefinition, utkast till slutrapport
 * och exit-pulsmätning (inte vid skyddade personuppgifter). verified = arbete/studier är verifierat.
 */
// Omräkning brett med flit: avslutet skapar slutrapporten och pulsinbjudan och påverkar fakturering, KPI:er och portalen.
export const caseClose = command("arenden.caseClose", z.object({
  caseId: IdSchema,
  endDate: z.union([LocalDateSchema, z.literal("")]).nullable().optional(),
  endReason: z.union([z.enum(END_REASONS), z.literal("")]).nullable().optional(),
  verified: z.boolean().optional(),
}), { invalidates: [CASES, COACH, PORTAL, INBOX, REPORTS, MGMT, BILLING, "rost.", "puls.", ...CASE_STATS, AKTIVITETER, GRUPPER, NAV, BONUS, ...LOG] }).returns<Result<{ reportId: string; resultClass: ResultClass }, "not_found" | "missing" | "forbidden" | "wrong_status">>();

/**
 * Säkert meddelande i ärendet (prototypens message.send). Från Miljonbemanning: kommunen får ett mejl utan innehåll.
 * Från kommunen: huvudcoachen får en notis i appen och ett mejl. Bara beställande handläggare skriver från kommunen.
 */
export const messageSend = command("arenden.messageSend", z.object({
  caseId: IdSchema,
  body: LongText,
}), { invalidates: [CARD, "arenden.lista", PORTAL, INBOX, "coach.minVecka", "notiser.", ...LOG] }).returns<Result<{ messageId: string }, "not_found" | "forbidden" | "empty">>();

/** Läskvitto: markera andras meddelanden i ärendet som lästa (prototypens message.read, tyst). Gör inget för läsroller. */
export const messageRead = command("arenden.messageRead", z.object({
  caseId: IdSchema,
  /** Bara det här meddelandet (texten fälldes ut i tidslinjen). Utan: alla olästa i ärendet (fliken Meddelanden). */
  messageId: IdSchema.optional(),
}), { invalidates: [CARD, "arenden.lista", PORTAL, "inkorg.item", "coach.minVecka", "notiser."] }).returns<Result<{ marked: number }, "not_found">>();

/** Samtycke till inspelning och AI (prototypens consent.set). */
export const consentSet = command("arenden.consentSet", z.object({
  caseId: IdSchema,
  value: z.enum(["given", "declined", "revoked"]),
  /** Språket informationen gavs på (standard "lättläst svenska"). */
  language: z.string().max(60).optional(),
}), { invalidates: [CARD, "arenden.lista", "coach.checkInPage", "coach.assessmentPage", "coach.minVecka", "rost.", ...LOG] }).returns<Result<object, "not_found" | "protected" | "forbidden">>();

// ---- Bilagor till beställningen (beslut 2026-10-07, synpunkt #7 och beslut 4)
// Delas av portalen (beställningen och deltagarens sida) och Miljonbemanning (deltagarkortet och inkorgen). Filerna ligger i
// den privata bucketen "bilagor" (Stockholm) – appen laddar upp direkt med en signerad adress; minnesläget skickar innehållet
// med arenden.bilagaKlar (contentBase64). Filnamnet visas bara i appen och hamnar aldrig i en URL eller i revisionsloggen.
// Läsrätt: den som laddade upp (innan beställningen skickats), samordnare, avtalsansvarig och namngiven huvudcoach (full
// åtkomst) och beställande handläggare – aldrig handledare, ekonom, chef eller admin (policy.ts case_attachments, 0024).

/** En bilaga i listorna. */
export type AttachmentRow = {
  id: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  /** "2,4 MB" */
  sizeText: string;
  uploadedByName: string;
  createdAt: string;
  /**
   * Den inloggade får ta bort filen: egen uppladdning innan beställningen skickats, eller samordnare/avtalsansvarig när ärendet
   * är avslutat eller avböjt (beslut 5, 2026-10-08). Deltagarfilerna: samordnare, avtalsansvarig och coach – när som helst.
   */
  canRemove: boolean;
};

/** Bakgrundsinformationen från beställningen (portalens deltagarsida, deltagarkortet och inkorgen). */
export type CaseBackground = {
  /** "6 månader", "Annan tidsperiod" eller "8 veckor" (äldre beställning). */
  orderPeriodText: string;
  orderPeriodReason: string | null;
  priorAssessment: PriorAssessment | null;
  text: string;
  attachments: AttachmentRow[];
};

/**
 * Börja ladda upp en bilaga. caseId null = en ny beställning som inte är skickad (kommunens handläggare). Kontroller: rollen,
 * ärendet (via behörigheten), filtyp (PDF, Word, bild), storlek (högst 10 MB) och antal (högst 10). Svaret: var webbläsaren
 * laddar upp (uploadUrl, null i minnesläget). Loggas attachment.upload_started (id, typ, storlek – aldrig filnamnet).
 */
export const attachmentStart = command("arenden.bilagaStart", z.object({
  caseId: IdSchema.nullable(),
  fileName: z.string().max(400),
  mimeType: z.string().max(200),
  bytes: z.number().int().min(0).max(1_000_000_000),
}), { invalidates: [...LOG] }).returns<Result<{ attachmentId: string; uploadUrl: string | null; token: string | null; maxBytes: number }, "not_found" | "forbidden" | "invalid" | "too_many" | "no_contract">>();

/**
 * Filen är uppladdad: storleken och filsignaturen kontrolleras (fel typ eller för stor = filen raderas). contentBase64 bara i
 * minnesläget och prototypen (ingen lagring att ladda upp till) – ignoreras på servern. Loggas attachment.uploaded.
 */
export const attachmentDone = command("arenden.bilagaKlar", z.object({
  attachmentId: IdSchema,
  contentBase64: z.string().max(14_500_000).optional(),
}), { invalidates: [CARD, "arenden.acceptForm", PORTAL, INBOX, ...LOG] }).returns<Result<{ attachment: AttachmentRow }, "not_found" | "invalid">>();

/**
 * Ta bort en bilaga: den som laddade upp innan beställningen skickats, eller samordnare/avtalsansvarig i ärendet – tidigast när
 * ärendet är avslutat eller beställningen avböjd (beslut 5, 2026-10-08; ingen automatisk gallring av bilagor).
 */
export const attachmentRemove = command("arenden.bilagaTaBort", z.object({ attachmentId: IdSchema }), { invalidates: [CARD, "arenden.acceptForm", PORTAL, INBOX, ...LOG] }).returns<
  Result<object, "not_found" | "forbidden">
>();

/**
 * Hämta en bilaga (tyst kommando – loggar attachment.viewed innan något lämnas ut; misslyckas loggningen lämnas inget ut).
 * Appen: en signerad adress som gäller i 60 sekunder (utan filnamn) – webbläsaren hämtar filen och sparar den med fileName.
 * Minnesläget: innehållet (base64).
 */
export const attachmentDownload = command("arenden.bilagaHamta", z.object({ attachmentId: IdSchema }), { invalidates: "none" }).returns<
  Result<{ url: string | null; contentBase64: string | null; fileName: string; mimeType: string }, "not_found">
>();

// ---- Skärmarna i området ärenden (prototypens views/arenden.js: arenden.lista, arende.kort, hand.start)
// Varje fråga returnerar en vy-modell med bara det skärmen visar och rollen får se. Personnummer skickas bara maskerat.
// Behörighet per ärende enligt caseAccess (src/core/access.ts): full = allt (alla på Miljonbemanning i avtalets ärenden sedan
// 2026-10-09); team = finns kvar i typen men ges inte längre (handledare/teammedlem utan coachanteckningar, bedömningar eller
// rapporter). Nivån restricted (skyddade personuppgifter) är vilande sedan 2026-10-07 och behandlas som ingen åtkomst.

/** Närvarostatistik (prototypens sel.attendanceStats). rate = (närvarande + sena) / registrerade, null om inget registrerats. */
export type AttendanceSummary = {
  planned: number;
  present: number;
  late: number;
  absentValid: number;
  absentInvalid: number;
  unregistered: number;
  rate: number | null;
};
/** Flagga (prototypens sel.alerts) för rollen – coach och handledare ser aldrig eskaleringar till chef. */
export type CaseFlag = {
  key: string;
  kind: AlertKind;
  severity: AlertSeverity;
  title: string;
  text: string;
  /** Sökvägen flaggan leder till. */
  href: string;
  /** Leder flaggan till en flik i samma deltagarkort? Då byter knappen flik ("Visa"). tab null = översikten. */
  sameCase: { tab: string | null } | null;
  /** Prototypens vy-id för länken (för att avgöra om rollen får öppna den). */
  view: string;
};

// ---------------------------------------------------------------- Ärendelistan (/arenden)
export type CaseListDetail = {
  areaCode: string | null;
  /** "G Lager och logistik" */
  areaName: string;
  vocationalTrack: string;
  phase: number;
  phaseName: string;
  leadCoachId: string | null;
  leadCoachName: string | null;
  /** Start: startdatum, annars planerat första möte, annars önskad start. */
  start: string | null;
  /** Visas under datumet när insatsen inte har startat. */
  startNote: "planerad start" | "önskad start" | null;
  /** Avslutsdatum, annars planerat slut. */
  end: string | null;
  /** Samlad status i senaste godkända avstämningen. */
  latest: { overallStatus: TrafficLight | null; heldAt: string } | null;
  /** De fyra senaste hela ISO-veckorna. */
  attendance: AttendanceSummary;
  flags: CaseFlag[];
  /** Olästa meddelanden från kommunen till den inloggade (0 för chef och systemadmin). */
  unread: number;
  /** Nivån (internt – coachmötet 2026-10-09). Null = ingen nivå satt. */
  levelName: string | null;
  /** Ärendets aktiva nivå, grupper och taggar (id:n) – filtren Nivå, Grupp och Tagg. */
  groupingIds: string[];
};
export type CaseListRow = {
  id: string;
  caseNumber: string;
  status: CaseStatus;
  referredAt: string;
  /** Sorteringsnyckel "planerat slut – närmast först" (avslutade och avböjda sist). */
  endSortKey: string;
  /** Namnet. Används också i sökningen. */
  displayName: string;
  /** Ärendet har flaggor för rollen. */
  flagged: boolean;
  /** Allvarligaste flaggan: 0 kritisk, 1 varning, 2 information, 9 ingen (sortering "Flaggade först"). */
  flagRank: number;
  /** Tilldelat mig: huvudcoach eller i teamet (listans val Mina ärenden / Alla ärenden, beslut 2026-10-09). */
  mine: boolean;
  detail: CaseListDetail;
};
export type CaseListModel = {
  customerName: string;
  today: string;
  /** De fyra senaste hela ISO-veckorna ("v. 1–4"). */
  weeks: { from: string; to: string; label: string };
  coaches: { id: string; name: string }[];
  /** Avtalets yrkesområden (avtalsområdena A–L) – filtret Yrkesområde (ärendets yrkesområde, Karims beslut 2026-10-22). */
  areas: { code: string; name: string }[];
  phases: { no: number; name: string }[];
  /** Filtren Nivå och Tagg (aktiva nivåer och taggar i aktörens avtal – internt, aldrig för kommunen). Fler avtal: prefixet efter namnet. */
  groupings: { levels: { id: string; name: string }[]; tags: { id: string; name: string }[] };
  rows: CaseListRow[];
  /** Kontaktlistan (Karims beslut 2026-12-09): avtalet och om det har SMS via Telavox. null för roller utan kontaktlistan. */
  contactList: { contractId: string; telavox: boolean } | null;
};
export const caseList = query("arenden.lista", z.object({})).returns<CaseListModel>();
/** Listans urval för coach och handledare: egna (huvudcoach eller i teamet) eller alla ärenden i avtalet (beslut 2026-10-09). */
export const CASE_LIST_SCOPES = ["mina", "alla"] as const;

// ---------------------------------------------------------------- Kontaktlistan (Karims beslut 2026-12-09)
/**
 * Deltagarnas kontaktuppgifter som Excel-fil eller som mottagare att kopiera (fältet Dold kopia): samordnare, avtalsansvarig och
 * coach – aldrig kommunen, ekonomen, chefen eller systemadministratören. Bara bekräftade, pågående och pausade insatser.
 * Varje uttag loggas (bara antal, koder och id:n) innan svaret, och filen sparas aldrig på servern.
 */
export const CONTACT_LIST_ROLES = ["samordnare", "avtalsansvarig", "coach"] as const;
/** Vilka insatser: pågående och pausade, bekräftade som inte har startat, eller alla tre. Aldrig mottagna, avslutade eller avböjda. */
export const CONTACT_SELECTIONS = ["pagaende", "bekraftade", "alla"] as const;
export type ContactSelection = (typeof CONTACT_SELECTIONS)[number];
const ContactListFilter = z.strictObject({
  contractId: IdSchema.optional(),
  selection: z.enum(CONTACT_SELECTIONS),
  /** Yrkesområdet (avtalsområdets kod). */
  areaCode: z.string().min(1).max(20).optional(),
  leadCoachId: IdSchema.optional(),
  /** Mina = huvudcoach eller i teamet, som listans val. */
  scope: z.enum(CASE_LIST_SCOPES),
});
export type ContactListFilterInput = z.infer<typeof ContactListFilter>;
type ContactListError = "forbidden" | "empty";
/** Antalen efter ett uttag (skärmens statusrad). */
export type ContactListCounts = { rows: number; missingEmail: number; missingPhone: number; missingMobile: number; duplicatePhone: number };
/** Excel-filen (base64) – byggs i minnet och lämnas ut direkt. */
export const caseContactsFile = command("arenden.kontaktlistaFil", ContactListFilter, { invalidates: "none" }).returns<
  Result<{ filename: string; mime: string; content: string; counts: ContactListCounts }, ContactListError>
>();
/** Mottagarna med semikolon för fältet Dold kopia: e-post, eller SMS via Telavox när avtalet har det. */
export const caseContactsCopy = command("arenden.kontaktlistaKopiera", ContactListFilter.extend({ recipients: z.enum(["email", "telavox"]) }), { invalidates: "none" }).returns<
  Result<{ text: string; recipients: number; missing: number; duplicates: number }, ContactListError | "telavox_off">
>();

// ---------------------------------------------------------------- Deltagarkortet (/arenden/:caseId)
/**
 * Deltagarkortets flikar (nyckeln i ?flik=). Karims beslut 2026-11-25: sex flikar i raden och resten under Mer (CASE_MORE_TABS,
 * modellen i card-tabs.ts). handelser heter Progression och resultat men behåller nyckeln, så att gamla länkar fungerar.
 */
export type CaseTab =
  | "oversikt" | "narvaro" | "avstamningar" | "anteckningar" | "delmal" | "handelser" | "tidslinje" | "kartlaggning" | "manad" | "avvikelser" | "praktik" | "rapporter"
  | "meddelanden" | "historik";
/** Alla flikar i visningsordning: först de i raden, sedan de under Mer. */
export const CASE_TABS = [
  "oversikt", "narvaro", "avstamningar", "anteckningar", "delmal", "handelser", "tidslinje", "kartlaggning", "manad", "avvikelser", "praktik", "rapporter", "meddelanden",
  "historik",
] as const satisfies readonly CaseTab[];
/** Flikarna under Mer (Karims beslut 2026-11-25), i menyns ordning. */
export const CASE_MORE_TABS = ["tidslinje", "kartlaggning", "manad", "avvikelser", "praktik", "rapporter", "meddelanden", "historik"] as const satisfies readonly CaseTab[];
/**
 * Flikarna som teamet (handledare) ser – inga coachanteckningar, bedömningar eller rapporter. Tidslinjen och Anteckningar visar
 * bara teamets delar (anteckningar med audience team). Delmål som förut (kortet låg under Händelser), när ärendet har delmål.
 */
export const TEAM_TABS = ["oversikt", "tidslinje", "anteckningar", "narvaro", "praktik", "handelser", "delmal"] as const satisfies readonly CaseTab[];

export type CaseCard = {
  kind: "ok";
  /** Klockan när frågan räknades (förval och kontroller i formulären). */
  now: string;
  caseId: string;
  caseNumber: string;
  displayName: string;
  access: "full" | "team";
  /** Får ändra i ärendet: samordnare och avtalsansvarig, huvudcoachen i egna ärenden. */
  edit: boolean;
  /** Samordnare eller avtalsansvarig med full åtkomst (byter coach, bokar möte). */
  manage: boolean;
  /** Chef och systemadmin ser ärendet i läsläge. */
  readOnly: boolean;
  /** Kortet Filer (CV, personligt brev, betyg och intyg) visas: samordnare, avtalsansvarig och coach med full åtkomst (0037). */
  files: boolean;
  /**
   * Fliken Delmål visas (Karims beslut 2026-11-25): Miljonbemanning med full- eller teamåtkomst som läser delmålen, och ärendet har
   * delmål att visa – samma urval som kortet Delmål (delmal.arende). Aldrig kommunen.
   */
  progressGoals: boolean;
  status: CaseStatus;
  phase: number;
  phaseName: string;
  phaseCount: number;
  /** Sedan när ärendet är i nuvarande fas (bara pågående). */
  phaseSince: string | null;
  /** Fastnat i fasen (gränsen i avtalet). acked = flaggan är kvitterad med åtgärdsplan (samma källa som Min vecka och listan). */
  stuck: { days: number; phase: number; maxDays: number; acked: { byName: string; at: string } | null } | null;
  areaName: string;
  secondaryAreaName: string | null;
  vocationalTrack: string;
  referredAt: string;
  /** "mejl", "portalen", "telefon" */
  sourceText: string;
  startDate: string | null;
  firstMeetingAt: string | null;
  plannedEnd: string | null;
  endDate: string | null;
  endReasonLabel: string | null;
  /** Avslut till arbete eller studier som inte är verifierat. */
  resultPrelim: boolean;
  /**
   * Beställningens omfattning i veckor (inte för teamet). Inget pris och inget ordervärde – belopp syns bara för ekonomen
   * (synpunkt #10/#11 och beslut 5, 2026-10-07).
   */
  order: { weeks: number | null } | null;
  pnr: { masked: string | null; canReveal: boolean; hidden: boolean };
  contactText: string;
  /** Deltagarens föredragna kontaktväg ("SMS", "E-post" …). */
  contactLabel: string | null;
  /** Deltagaren saknar telefonnummer och e-postadress – kontaktvägen är bara förvalet (kallelsen når inte fram). */
  contactMissing: boolean;
  /**
   * Kontaktuppgifterna att ändra med Ändra kontaktväg (arenden.caseSetContact) – bara för samordnare, avtalsansvarig, coach
   * och systemadministratör med full åtkomst, annars null. Kommunen anger inte längre kontaktvägen (beslut 2026-10-09).
   */
  contact: { preferredContact: PreferredContact; phone: string; email: string } | null;
  languageText: string;
  /** Deltagarens språk (för samtyckets språkval). */
  language: string;
  accessibilityNeeds: string;
  /**
   * Deltagarens kommundel (Karims beslut 2026-11-25): namnet, eller "Uppgift saknas". null när avtalet inte har kommundelar eller
   * läsaren inte får se personen (canSeePerson). options = valen för Ändra (samordnare, avtalsansvarig och coach), annars null.
   */
  homeDistrict: { key: string | null; label: string; options: DistrictOptionGroup[] | null } | null;
  /** Beställande handläggare. */
  referrer: { name: string; title: string; unit: string; email: string } | null;
  /** Inte för teamet. */
  buyer: { reference: string | null; problem: string | null; purchaseOrderNumber: string | null } | null;
  leadCoach: { id: string; name: string } | null;
  team: { userId: string; name: string; role: TeamRole; roleLabel: string }[];
  /** Teamet har en huvudcoach (för texten "Bara huvudcoach"). */
  hasLeadInTeam: boolean;
  /** Den inloggades roll i teamet (teamåtkomst). */
  myTeamRoleLabel: string | null;
  location: string;
  flags: CaseFlag[];
  /** Olästa meddelanden från kommunen till den inloggade. */
  unread: number;
  openDeviations: number;
  /** Samtycke till inspelning och AI (inte för teamet). */
  consent: {
    /** "not_applicable" (skyddade personuppgifter, vilande sedan 2026-10-07) visas som "not_asked". */
    value: Exclude<AiConsentStatus, "not_applicable">;
    givenAt: string | null;
    informedByName: string | null;
    textVersion: string | null;
    language: string | null;
    revokedAt: string | null;
  } | null;
  /** Första mötet: senaste tid enligt avtalet och text om tidsgränsen. */
  firstMeeting: { dueAt: string | null; sla: { label: string; tone: SlaTone } | null; withinText: string };
  keyPersonnelChangeRequiresApproval: boolean;
  /** Kommunens roll som har åtkomst till ärendet (bara för perspektivbytet i prototypen). */
  customerRole: "kommun_handlaggare" | null;
  /**
   * Bakgrundsinformation från beställningen (beslut 2026-10-07): omfattningen, om en kartläggning genomförts, texten och
   * bilagorna. Bara med full åtkomst (samordnare, avtalsansvarig, namngiven huvudcoach – chef och admin ser inte bilagorna).
   */
  background: CaseBackground | null;
  /** Coacher att byta till, med antal aktiva ärenden (bara samordnare och avtalsansvarig). */
  coachOptions: { id: string; name: string; active: number }[];
  /**
   * Starta insatsen (beslut 2026-10-08): bekräftat ärende med bokat första möte, för den som får ändra i ärendet.
   * Standardplanen ur avtalet med första mötets dag och tid, och startdatumet (första mötets dag).
   * Deltagaren kom före det bokade mötet (Karims beslut 2026-11-09): earliest = beställningens dag (tidigaste startdatum),
   * period = omfattningen som planerat slut räknas om från (plannedEndFrom i src/core/early-start.ts) och planRows = avtalets
   * standardveckoplan, så att dialogen kan föreslå planen för det flyttade mötet (defaultWeekPlan).
   */
  start: {
    firstMeetingAt: string;
    startDate: string;
    plan: WeekPlanRow[];
    earliest: LocalDate;
    period: OrderPeriodBasis;
    planRows: WeekPlanDay[] | null;
  } | null;
  /**
   * Ta emot (Karims beslut 2026-11-09, 0041): beställningen väntar på svar och den inloggade är avtalets intagsansvarige – knappen
   * Ta emot på kortet öppnar samma dialog som inkorgens Acceptera. False för andra coacher och för alla andra roller (samordnaren
   * och avtalsansvarig hanterar avropet i inkorgen, som förut).
   */
  canReceive: boolean;
  /** Nuvarande veckoplan i ett pågående ärende (ur kommande tillfällen, annars avtalets standard) – för Ändra veckoplan. */
  weekPlan: WeekPlanRow[] | null;
  /**
   * Kandidater till teamet (bara samordnare och avtalsansvarig i ett öppet ärende): all MB-personal utom ekonom och admin.
   * Teamvalet Handledare finns inte (rollen handledare borttagen, Karims beslut 2026-10-09).
   */
  teamOptions: { staff: { id: string; name: string }[] } | null;
  /**
   * Ändra startdatum (Karims beslut 2026-10-29): canChange = coach, samordnare eller avtalsansvarig med full åtkomst i en pågående
   * eller pausad insats (knappen bland åtgärderna i kortets huvud); changes = antal ändringar hittills (raden med ändringarna hämtas bara då,
   * arenden.startdatum).
   */
  startChange: { canChange: boolean; changes: number };
  /**
   * Deltagaren kom inte till första mötet (Karims beslut 2026-11-09, 0040 – internt, aldrig för kommunen). canRegister = knappen
   * "Deltagaren kom inte" (coach, samordnare eller avtalsansvarig som får ändra i ärendet, i ett bekräftat ärende utan startdatum
   * med ett bokat första möte som inte redan är registrerat). kinds = slagen som går nu: före mötets tid bara giltig frånvaro
   * ("Deltagaren kan inte komma"), efter mötets tid båda (Karims beslut 2026-11-27). current = registreringen för ärendets nuvarande första möte (rutan
   * "Kom inte till första mötet …"; reason bara för den som får ändra i ärendet). canRebook = Boka nytt första möte (samordnare
   * och avtalsansvarig, och coachen efter en registrering). canClose = Avsluta – deltagaren kom aldrig (rollen avslutar insatser).
   * missedBefore = deltagaren har inte kommit till ett första möte i ärendet (vilket som helst): nyckeltalet räknas på det första
   * bokade mötet (Karims beslut 2026-11-09), så bokningsdialogen varnar inte för en sen tid. null = ärendet är inte bekräftat.
   */
  noShow: {
    canRegister: boolean;
    kinds: FirstMeetingNoShowKind[];
    missedBefore: boolean;
    /** Mötestiderna som är registrerade i ärendet: Boka nytt första möte nekar dem (firstMeetingBookingProblem – registered). */
    registeredMeetings: LocalDateTime[];
    current: { id: string; meetingAt: LocalDateTime; kind: FirstMeetingNoShowKind; text: string; reason: string | null } | null;
    canRebook: boolean;
    canClose: boolean;
  } | null;
};
export type CaseCardResult =
  | CaseCard
  | { kind: "not_found" }
  /** Ärendet finns men rollen har ingen åtkomst. */
  | { kind: "denied" };
export const caseCard = query("arenden.kort", z.object({ caseId: IdSchema })).returns<CaseCardResult>();

const CaseParams = z.object({ caseId: IdSchema });
type CaseActivity = { id: string; kind: ActivityKind; startsAt: string; location: string };

/** Flik Översikt. null = ingen åtkomst. */
export type CaseOverview = {
  nextMeeting: { startsAt: string; first: boolean; location: string } | null;
  closed: boolean;
  /**
   * Senaste godkända avstämning (inte för teamet). nextGoal = det senaste veckomålet i en godkänd mötesrapport – finns inget, den
   * godkända kartläggningens Första veckomål – så länge ingen godkänd mötesrapport på en senare dag har följt upp det, annars tomt
   * (currentGoal i src/core/weekly-goal.ts, samma regel som mötets uppföljningsfråga). Veckomålet är valfritt sedan Karims
   * beslut 2026-12-09.
   */
  latest: { overallStatus: TrafficLight | null; heldAt: string; mode: CheckInMode | null; goalStatus: GoalStatus | null; nextGoal: string; note: string } | null;
  drafts: { count: number; ai: boolean };
  weeksLabel: string;
  attendance: AttendanceSummary;
  /** Kommande 14 dagar (teamet: inga coachmöten). */
  upcoming: CaseActivity[];
  placement: { employerName: string | null; startsOn: string; endsOn: string | null; supervisorName: string; fourRights: FourRights | null } | null;
  /**
   * Kortet Filer (Karims beslut 2026-10-29) – med i Översikt så att kortet inte gör ett eget anrop. null för alla utom
   * samordnare, avtalsansvarig och coach med full åtkomst (samma som CaseCard.files).
   */
  files: CaseFiles | null;
  /**
   * Kortet Senaste anteckningar (Karims beslut 2026-11-11): de tre senaste – samma rader som fliken Anteckningar
   * (arenden.kortAnteckningar med limit 3), med i Översikt så att kortet inte gör ett eget anrop.
   */
  notes: CaseNotes;
  /** Rollen skriver anteckningar i ärendet (samma roller som arenden.noteSave) – knappen "Skriv anteckning" på Översikt. */
  canWriteNotes: boolean;
};
export const caseOverview = query("arenden.kortOversikt", CaseParams).returns<CaseOverview | null>();

// ---- Filer på deltagarkortet (Karims beslut 2026-10-29, 0037): CV, personligt brev, betyg och intyg – bara Miljonbemanning.
// "Vi vill kunna ladda upp filer på deltagares profiler. Typ CVn o så." Kommunen ser dem aldrig ("Nej, bara MB"). Samma lagring,
// filtyper (PDF, Word, bild), storlek (10 MB) och filsignaturkontroll som bilagorna till beställningen (case_attachments,
// kind participant). Läses, laddas upp och tas bort av samordnare, avtalsansvarig och coach med full åtkomst – aldrig ekonom,
// chef, admin eller kommunen. Öppnas med arenden.bilagaHamta (signerad adress i 60 sekunder, loggas attachment.viewed).
// Högst PARTICIPANT_FILE_MAX_FILES (30) filer per ärende. Uppladdning i bekräftade, pågående, pausade och avslutade ärenden;
// ta bort när som helst. Aldrig i AI-underlag, rapporter, resultatfil, exporter, fakturor eller kommunens portal.

/** En fil på deltagarkortet. */
export type ParticipantFileRow = AttachmentRow & { category: ParticipantFileCategory; categoryLabel: string };
/** Kortet Filer – i CaseOverview.files (arenden.kortOversikt). */
export type CaseFiles = {
  /** Alla fyra typer i ordning (CV, Personligt brev, Betyg och intyg, Övrigt), nyaste filen först i varje grupp. */
  groups: { category: ParticipantFileCategory; label: string; files: ParticipantFileRow[] }[];
  /** Antalet uppladdade filer (det som visas). */
  count: number;
  maxFiles: number;
  /**
   * Null = det högsta antalet är inte nått; annars varför det inte går att ladda upp fler. Samma räkning som
   * arenden.deltagarfilStart: uppladdade filer plus uppladdningar som pågår (participantFileSlots i src/core/attachments.ts).
   */
  fullText: string | null;
  /** Null = filer kan laddas upp; annars varför inte (beställningen är inte bekräftad eller är avböjd). */
  uploadBlocked: string | null;
  categories: { value: ParticipantFileCategory; label: string }[];
  accept: string;
  typesText: string;
  maxBytes: number;
};

/**
 * Börja ladda upp en fil på deltagarkortet. Kontroller: rollen, full åtkomst till ärendet, ärendets status, typen (category),
 * filtyp, storlek och antal (högst 30 per ärende). Loggas attachment.upload_started med id, slag, typ och storlek – aldrig
 * filnamnet. Svaret som arenden.bilagaStart (uploadUrl null i minnesläget).
 */
export const participantFileStart = command("arenden.deltagarfilStart", z.object({
  caseId: IdSchema,
  category: z.enum(PARTICIPANT_FILE_CATEGORIES),
  fileName: z.string().max(400),
  mimeType: z.string().max(200),
  bytes: z.number().int().min(0).max(1_000_000_000),
  // Raden är pending och visas inte förrän deltagarfilKlar – bara loggen (kortets Historik och revisionsloggen) räknas om.
}), { invalidates: ["arenden.kortHistorik", ...LOG] }).returns<Result<{ attachmentId: string; uploadUrl: string | null; token: string | null; maxBytes: number }, "not_found" | "forbidden" | "wrong_status" | "invalid" | "too_many">>();

/** Filen på deltagarkortet är uppladdad: storleken och filsignaturen kontrolleras (som arenden.bilagaKlar). Loggas attachment.uploaded. */
export const participantFileDone = command("arenden.deltagarfilKlar", z.object({
  attachmentId: IdSchema,
  contentBase64: z.string().max(14_500_000).optional(),
}), { invalidates: [CARD, ...LOG] }).returns<Result<{ file: ParticipantFileRow }, "not_found" | "invalid">>();

/** Ta bort en fil på deltagarkortet – när som helst (inte bara efter avslutet, som beställningens bilagor). Loggas attachment.removed. */
export const participantFileRemove = command("arenden.deltagarfilTaBort", z.object({ attachmentId: IdSchema }), { invalidates: [CARD, ...LOG] }).returns<
  Result<object, "not_found" | "forbidden">
>();

export type CaseIntake = {
  intake: {
    workExperience: string; education: string; languageNotes: string; digitalSkills: string; drivingLicence: string; workGoals: string;
    chosenTrack: string; adaptations: string; firstWeekGoal: string; approved: boolean; approvedAt: string | null; approvedByName: string | null;
  } | null;
  stuck: { days: number; phase: number; maxDays: number } | null;
};
export const caseIntake = query("arenden.kortKartlaggning", CaseParams).returns<CaseIntake | null>();

export type CaseCheckInRow = {
  id: string; heldAt: string; mode: CheckInMode | null; goalStatus: GoalStatus | null; phase: number | null; overallStatus: TrafficLight | null;
  obstacles: string[];
  /** Annat hinder (Karims beslut 2026-12-02) – bara i en godkänd mötesrapport, som anteckningen. */
  otherObstacle: string;
  note: string; approved: boolean; ai: boolean;
};
export const caseCheckIns = query("arenden.kortAvstamningar", CaseParams).returns<{ checkIns: CaseCheckInRow[] } | null>();

export type CaseAttendanceWeek = { key: string; paused: boolean; stats: AttendanceSummary; future: number };
export type CaseAttendance = {
  started: boolean;
  weeks: CaseAttendanceWeek[];
  total: AttendanceSummary & { reasons: [string, number][] };
  last4: AttendanceSummary;
  weeksLabel: string;
  /** Upprepad ogiltig frånvaro enligt avtalets regel. */
  repeated: { dates: string[]; absentInvalid: number; withinDays: number } | null;
  /** Senaste tio passerade tillfällena, senaste först. */
  past: (CaseActivity & { attendance: { status: AttendanceStatus; reason: string } | null })[];
  /**
   * Kommande tillfällen (högst tio) – kan tas bort tills närvaro registrerats (beslut 2026-10-08). groupActivityId: tillfället hör
   * till en gruppaktivitet och tas bort i aktivitetsvyn.
   */
  upcoming: (CaseActivity & { durationMin: number; groupActivityId: string | null; progressGoalIds: string[] })[];
  /** "måndag 10.00" – när närvaron ska vara registrerad (avtalet), eller null. */
  registerBy: string | null;
};
export const caseAttendance = query("arenden.kortNarvaro", CaseParams).returns<CaseAttendance | null>();

// ---------------------------------------------------------------- Flik: Tidslinje (rapporter steg 2, SPEC §7.18)
/** Filterknapparna (visa=). */
export const TIMELINE_CATS = ["alla", "insatser", "narvaro", "progression", "resultat", "anteckningar", "ovrigt"] as const;
export type TimelineCat = (typeof TIMELINE_CATS)[number];
export type TimelineEntryCat = Exclude<TimelineCat, "alla">;
export const TIMELINE_CAT_LABEL: Record<TimelineCat, string> = {
  alla: "Allt", insatser: "Insatser och aktiviteter", narvaro: "Närvaro", progression: "Progression", resultat: "Resultat", anteckningar: "Anteckningar", ovrigt: "Övrigt",
};
/** Ikon för en post (namn i src/ui/icons). */
export type TimelineIcon =
  | "calendar" | "check-square" | "edit" | "briefcase" | "activity" | "pause" | "alert" | "clipboard" | "chart" | "award" | "users" | "flag" | "mic" | "file"
  | "message" | "check-circle" | "x-circle" | "minus-circle" | "info";
/** En fri anteckning i tidslinjen. Texten är innehållet (hela anteckningen, radbrytningar bevaras). */
export type TimelineNote = {
  id: string;
  kind: CaseNoteKind;
  audience: CaseNoteAudience;
  occurredOn: LocalDate;
  body: string;
  /** Författaren kan ändra (och ta bort) – bara den som skrev anteckningen och fortfarande arbetar i ärendet. */
  canEdit: boolean;
  /** Får ta bort: författaren, eller samordnare/avtalsansvarig med full åtkomst (beslut 2026-10-01). */
  canRemove: boolean;
  /** Författarens namn (bekräftelsetexten när någon annan tar bort anteckningen). */
  authorName: string;
  /** Borttagen av någon annan: visas bara för författaren ("Borttagen av Sara Lindqvist 29 jan"). */
  removed: { byName: string; at: LocalDateTime } | null;
  /**
   * Var anteckningen skrevs, när det inte är deltagarkortet: "Från aktiviteten Lagerkunskap 3 feb kl. 13.30" (aktivitetsvyns
   * anteckningsrader – Karims beslut 2026-11-11). Härleds när anteckningen visas; den sparade raden ändras inte.
   */
  context: string | null;
};
export type TimelineEntry = {
  id: string;
  /** Datum (eller datum och tid) som posten sorteras och visas på. */
  at: string;
  /** Veckoposter visar veckan i stället för datumet ("Vecka 39"). */
  weekLabel?: string;
  cat: TimelineEntryCat;
  icon: TimelineIcon;
  title: string;
  sub?: string;
  /** Samlad status (månadsbedömning) – visas med ikon och text. */
  light?: TrafficLight | null;
  state?: "utkast" | "ej_verifierad" | "varning";
  /** Fliken som "Öppna" går till. */
  tab?: CaseTab;
  /** Månaden som fliken Månadsunderlag ska öppnas på (?manad=). */
  month?: MonthKey;
  note?: TimelineNote;
  /**
   * Posten har text som kan fällas ut i tidslinjen ("Visa text"): meddelandets text eller avstämningens anteckning och
   * hinder (arenden.kortTidslinjeText, hämtas först vid utfällning). Bara vid full åtkomst – teamet får aldrig sådana poster.
   */
  text?: "message" | "check_in";
};
export type CaseTimelineMonth = {
  month: MonthKey;
  /** Månadsrapportens status – bara vid full åtkomst. id null = ingen rapportrad än. */
  report: { id: string | null; statusLabel: string } | null;
  entries: TimelineEntry[];
};
export type CaseTimeline = {
  months: CaseTimelineMonth[];
  /** Det finns äldre månader med poster (för "Visa tidigare månader" – fore = den äldsta månaden här). */
  more: boolean;
  /** Får skriva anteckningar (den som arbetar i ärendet). */
  canWrite: boolean;
  /** Ärendet har inga poster alls (oavsett filter) – "Här samlas allt som händer i insatsen …". */
  empty: boolean;
};
export const caseTimeline = query("arenden.kortTidslinje", CaseParams.extend({ visa: z.enum(TIMELINE_CATS).optional(), fore: MonthKeySchema.optional() })).returns<CaseTimeline | null>();

/** Tidslinjepostens id för text som kan fällas ut: "msg:<meddelande>" eller "ci:<avstämning>". */
export const TIMELINE_TEXT_ID = /^(msg|ci):[A-Za-z0-9_-]{1,64}$/;
/** Texten bakom en tidslinjepost – samma uppgifter som fliken Meddelanden respektive Avstämningar visar. */
export type TimelineText =
  /** unreadByMe: meddelandet från kommunen är oläst av den som tittar – skärmen kör arenden.messageRead när texten fälls ut. */
  | { kind: "message"; senderName: string; orgName: string; createdAt: LocalDateTime; meetingRequest: boolean; body: string; readText: string; unreadByMe: boolean }
  /**
   * note, otherObstacle (Annat hinder) och attendanceComment bara när avstämningen är godkänd (utkast: tomma, som fliken – "Granskas av
   * coachen"); hindrens kategorier alltid.
   */
  | { kind: "check_in"; heldAt: LocalDateTime; approved: boolean; note: string; obstacles: string[]; otherObstacle: string; attendanceComment: string };
/**
 * Texten som fälls ut i tidslinjen (beslut 2026-10-02, Karim): hämtas först när posten fälls ut – aldrig i grundfrågan.
 * Samma åtkomst som fliken (teamet och kommunen: null). Ingen extra loggning – flikarna loggar inte heller visning.
 */
export const caseTimelineText = query("arenden.kortTidslinjeText", CaseParams.extend({ id: z.string().regex(TIMELINE_TEXT_ID) })).returns<TimelineText | null>();

// ---------------------------------------------------------------- Flik: Anteckningar (Karims beslut 2026-11-11)
// "Anteckningar borde hamna under deltagarkortet." Alla fria anteckningar (case_notes) i ärendet med det senaste först, och den
// korta anteckningen i godkända mötesrapporter som rader som bara läses ("Från mötesrapport 3 feb"). Utkast och AI-utkast visas
// aldrig. Samma läsregler som tidslinjen: full åtkomst ser alla, teamet bara audience team, kommunen och ekonomen aldrig (null).
/** En rad i fliken Anteckningar och i kortet Senaste anteckningar på Översikt. */
export type CaseNoteRow = {
  /** "note:<id>" för en anteckning, "ci:<id>" för en mötesrapports anteckning (samma id:n som tidslinjen). */
  id: string;
  /** Datumet (anteckningens datum, mötets dag och tid). */
  at: string;
  /** Typen ("Samtal med deltagaren"), "Byte av yrkesområde", "Ändrat startdatum" eller "Från mötesrapport 3 feb". */
  title: string;
  /** "Skriven av Amira Haddad · Även teamet · Ändrad 2 feb", eller "Borttagen av …". */
  sub: string;
  body: string;
  /** Var anteckningen skrevs (aktivitetsvyn) – se TimelineNote.context. */
  context: string | null;
  /** Anteckningen (ändra, ta bort). null = raden bara läses (mötesrapportens anteckning). */
  note: TimelineNote | null;
};
export type CaseNotes = {
  /** Får skriva anteckningar (knappen Skriv anteckning). */
  canWrite: boolean;
  rows: CaseNoteRow[];
  /** Antal rader utan limit ("Visa alla anteckningar (12)"). */
  total: number;
};
/** limit: Översiktens kort Senaste anteckningar (3). Utan limit: hela fliken. */
export const caseNotes = query("arenden.kortAnteckningar", CaseParams.extend({ limit: z.number().int().min(1).max(20).optional() })).returns<CaseNotes | null>();

// ---------------------------------------------------------------- Fria anteckningar (case_notes)
/** Högst så många Uppnådda delmål i en anteckning – mer än en katalog har (Botkyrka 27). */
export const NOTE_GOALS_MAX = 100;
/**
 * Spara en ny anteckning eller ändra en egen. Personnummer och framtida datum nekas. Kommunen ser aldrig anteckningar.
 * achievedGoalIds – Uppnådda delmål (Karims beslut 2026-12-09, utan AI): efter anteckningen markeras varje delmål uppnått med
 * samma kärna och behörighet som delmal.uppnatt – anteckningen som underlag och anteckningens dag. Ett delmål som inte kan
 * markeras stoppar aldrig anteckningen: goals.failed säger varför. goals är null när inga delmål valdes.
 */
export const caseNoteSave = command("arenden.noteSave", z.object({
  caseId: IdSchema,
  noteId: IdSchema.optional(),
  occurredOn: LocalDateSchema,
  kind: z.enum(CASE_NOTE_KINDS),
  audience: z.enum(CASE_NOTE_AUDIENCES),
  body: z.string().trim().min(1).max(2000),
  // Inte GoalIdsSchema (högst 20 på ett tillfälle): ett ärende kan ha fler delmål att välja, och valet får aldrig stoppa anteckningen.
  achievedGoalIds: z.array(IdSchema).max(NOTE_GOALS_MAX).optional(),
}), {
  // Kortets flikar (CARD), månadsbedömningen och loggen ingår i CASE_GOAL_WRITES – delmålen, Progression och resultat och fakturan.
  invalidates: ["aktiviteter.visa", ...CASE_GOAL_WRITES],
}).returns<Result<{ noteId: string; goals: NoteGoalsOutcome | null }, "not_found" | "forbidden" | "not_author" | "locked" | "pnr" | "date">>();

/**
 * Ta bort (dölja) en anteckning: författaren, eller samordnare och avtalsansvarig i avtalet. Inget raderas på riktigt. DELMAL:
 * fliken Delmål visar anteckningen som underlag för ett uppnått delmål ("Anteckning 29 jan 2027") – en borttagen visas inte.
 */
export const caseNoteRemove = command("arenden.noteRemove", z.object({
  caseId: IdSchema,
  noteId: IdSchema,
}), { invalidates: ["arenden.kortTidslinje", "arenden.kortAnteckningar", "arenden.kortOversikt", "arenden.kortManad", "arenden.kortHistorik", "coach.assessmentPage", "aktiviteter.visa", DELMAL, ...LOG] }).returns<Result<object, "not_found" | "forbidden" | "not_author" | "locked">>();

// ---------------------------------------------------------------- Flik: Månadsunderlag (?flik=manad)
/** Det som saknas innan månadsrapporten kan godkännas – bara antal, aldrig text (monthlyGaps i rapporter/model.ts). */
export type { MonthlyGaps };
/**
 * Raden om godkända mötesrapporter i "Innan rapporten kan godkännas": antalet godkända avstämningar under månaden (som
 * rapporten och dataexporten räknar dem). Jämförs aldrig med antalet veckor – en vecka över månadsskiftet hör till båda
 * månadernas veckorader, men avstämningen räknas bara i den månad den hölls. Det som saknas är utkasten (egen rad).
 */
export function checkInsApprovedGap(g: Pick<MonthlyGaps, "checkInsApproved">): { kind: "ok" | "info"; text: string } {
  const n = g.checkInsApproved;
  if (n === 0) return { kind: "info", text: "Ingen mötesrapport är godkänd än." };
  return { kind: "ok", text: n === 1 ? "1 mötesrapport är godkänd." : `${n} mötesrapporter är godkända.` };
}
export type CaseMonthOption = { month: MonthKey; current: boolean; delivered: boolean };
export type CaseMonthBasis = {
  /** Månaderna från startmånaden till innevarande månad (eller slutmånaden), senaste först. */
  months: CaseMonthOption[];
  /** Vald månad. */
  month: MonthKey;
  /** Insatsen hade inte startat i den valda månaden. */
  beforeStart: boolean;
  /** Progression över tid: områdena (obligatoriska + valfria som någon gång bedömts) × månader med godkänd bedömning. */
  matrix: { months: MonthKey[]; rows: { key: string; label: string; optional: boolean; levels: (number | null)[] }[]; scale: Record<string, string> };
  /**
   * Förra månaden saknar bedömning (pågående ärende där förra månaden behöver en månadsbedömning – minst avtalets
   * reportSchedule.monthly.minEnrolledDays inskrivna dagar, samma regel som rapportjobbet och coachens sparning).
   */
  missingMonth: MonthKey | null;
  /**
   * Den valda månaden får ingen månadsrapport och ingen månadsbedömning (färre inskrivna dagar än avtalets gräns, needsAssessment)
   * och har ingen rapportrad: talen visas i stället för underlaget (gaps och doc är null). assessment = en bedömning finns ändå
   * (sparad innan regeln gällde på kortet) – coachen kan öppna den. null = månaden behöver en rapport, är levererad eller före start.
   */
  noReport: { enrolledDays: number; minDays: number; assessment: boolean } | null;
  /** Det som saknas (null när månaden är levererad, före start eller utan månadsrapport). */
  gaps: MonthlyGaps | null;
  /** Samma dokument som månadsrapporten (monthlyPreview) – null när månaden är levererad, före start eller utan månadsrapport. */
  doc: (Extract<ReportDocView, { kind: "monthly" }> & { m: MonthlyModel }) | null;
  /** Den levererade versionen, och en rättelse som är ett utkast. */
  delivered: { reportId: string; deliveredAt: LocalDateTime; version: number; correctionDraft: number | null } | null;
  /** Rapportraden för månaden om den finns (senaste version som inte är ersatt). */
  reportId: string | null;
  /** Huvudcoachen gör månadsbedömningen (räknat på servern). */
  canAssess: boolean;
  /** Den valda månadens bedömning godkändes automatiskt (Karims beslut 2026-12-03): när – "Godkänd automatiskt" på kortet. Annars null. */
  autoApprovedAt: LocalDateTime | null;
};
export const caseMonthBasis = query("arenden.kortManad", CaseParams.extend({ manad: MonthKeySchema.optional() })).returns<CaseMonthBasis | null>();

export type CaseEventRow = {
  id: string; kind: OutcomeEventKind; label: string; occurredOn: string; actor: string; note: string; verificationKind: string | null;
  /** Möjligt bonusunderlag. Alltid false för teamet och för begränsade testare (bonus är ett ekonomiskt villkor). */
  needsVerification: boolean; possibleBonus: boolean;
};
export type CaseEvents = {
  events: CaseEventRow[];
  /** Arbetsgivarkontakter i godkända avstämningar (teamet). */
  checkInContacts: number;
  result: { endDate: string | null; endReasonLabel: string; resultClass: ResultClass | null; verifiedAt: string | null } | null;
  resultDefinitionUnset: boolean;
  prototypeDefinition: string | null;
  bonusEnabled: boolean;
};
export const caseEvents = query("arenden.kortHandelser", CaseParams).returns<CaseEvents | null>();

export type CaseDeviationRow = {
  id: string; createdAt: string; description: string; assessment: string; action: string; ownerId: string | null; ownerName: string | null; followUpOn: string | null;
  needsCustomerDecision: boolean; followUpMeetingAt: string | null; open: boolean; fromCheckIn: boolean;
  /** Uppföljningens tidsgräns (öppna avvikelser). */
  due: { dueAt: string; sla: { label: string; tone: SlaTone } } | null;
  /** Skapad av systemet: ogiltig frånvaro över avtalets gräns (Karims beslut 2026-11-25). */
  automatic: boolean;
  /**
   * Den automatiska avvikelsens antal i månaden, räknade om vid varje visning: "Ogiltig frånvaro: 2 av 8 registrerade tillfällen".
   * Bara på Miljonbemannings deltagarkort – aldrig i avvikelsens text, rapporterna eller hos kommunen.
   */
  counts: string | null;
  /** Beskrivningen ändras inte här: systemets text, eller en övrig avvikelse vars månad är låst (samma regler som sparningen). */
  descriptionLocked: boolean;
};
export type CaseDeviations = {
  deviations: CaseDeviationRow[];
  repeated: { count: number; withinDays: number } | null;
  owners: { id: string; label: string }[];
  defaultOwnerId: string | null;
  defaultFollowUpOn: string;
  defaultCallAt: string;
  today: string;
  now: string;
};
export const caseDeviations = query("arenden.kortAvvikelser", CaseParams).returns<CaseDeviations | null>();

export type CasePlacements = {
  placements: {
    id: string; employerName: string | null; contactName: string | null; phone: string | null; status: PlacementStatus; startsOn: string; endsOn: string | null;
    tasks: string; goals: string; supervisorName: string; followUpDates: string[]; fourRights: FourRights;
  }[];
  contacts: { id: string; actor: string; label: string; occurredOn: string }[];
  checkInContacts: number;
  phase: number;
  today: string;
};
export const casePlacements = query("arenden.kortPraktik", CaseParams).returns<CasePlacements | null>();

export type CaseReportRow = {
  id: string; kind: ReportKind; kindLabel: string; periodText: string; version: number; status: ReportStatus; statusLabel: string;
  /** Version som håller på att rättas och inte levererats än. */
  correctionVersion: number | null;
  dueAt: string | null; sla: { label: string; tone: SlaTone } | null; provisionalDue: boolean; deliveredAt: string | null; openedAt: string | null;
};
export const caseReports = query("arenden.kortRapporter", CaseParams).returns<{ reports: CaseReportRow[] } | null>();

export type CaseMessageRow = { id: string; senderName: string; mine: boolean; orgName: string; createdAt: string; meetingRequest: boolean; body: string; readText: string };
export const caseMessages = query("arenden.kortMeddelanden", CaseParams).returns<{ messages: CaseMessageRow[] } | null>();

export type CaseHistoryItem = {
  id: string; icon: "users" | "check-square" | "x-circle" | "check" | "inbox"; filled: boolean; red: boolean; title: string; sub: string;
  reason: string | null; customerNotifiedAt: string | null; leadCoachName: string | null;
};
export type CaseLogRow = { id: string; occurredAt: string; actorName: string; text: string; sub: string };
export type CaseHistory = {
  items: CaseHistoryItem[];
  /** Coach och handledare ser bara sina egna åtgärder. */
  ownOnly: boolean;
  log: CaseLogRow[];
};
export const caseHistory = query("arenden.kortHistorik", CaseParams).returns<CaseHistory | null>();

/**
 * Visa hela personnumret (maskerat i vy-modellen). Bara roller med full åtkomst till ärendet. Visningen loggas i
 * revisionsloggen (pnr.revealed) – numret skickas aldrig i loggen.
 */
export const caseRevealPnr = command("arenden.visaPersonnummer", CaseParams, { invalidates: "none" }).returns<Result<{ pnr: string }, "not_found" | "forbidden" | "missing">>();

// Handledarens startsida (/handledare, arenden.handledare) är borttagen med rollen handledare (Karims beslut 2026-10-09).
