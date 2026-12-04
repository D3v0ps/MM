// Kontrakt för området bonus (SPEC §7.17, beslut 2026-11-04 – incitamentsmodellen med bonussteg 1–5). Importeras av skärmar –
// aldrig hanterarna. Inga belopp i något svar här: coachen och kommunen ser aldrig belopp (beslut 2026-10-07). Bonusfakturan och
// beloppen finns bara hos ekonomen (ekonomi.bonus i src/features/ekonomi/api.ts). Inga dokument: kommunen läser bara
// redovisningsunderlaget (bonus_claims.snapshot) – intygen skickas på annat sätt.
import { z } from "zod";
import { command, query, type Result } from "@/api/contract";
import { BILLING, BONUS, CARD, LOG, MANADSRAPPORT, NAV, PORTAL } from "@/api/invalidation";
import type { LocalDate, LocalDateTime, MonthKey } from "@/core/time";
import { BONUS_CHECKLIST_ITEMS, type BonusClaimStatus, type BonusDecisionVia, type BonusSource, type StepItem } from "@/data/schema";
import { IdSchema, LocalDateSchema } from "../_shared/schemas";

/** Läget med ikon i klarspråk (status visas alltid som text och ikon). */
export type BonusStatusIcon = "circle" | "help" | "send" | "check-circle" | "x-circle" | "minus-circle";

/**
 * Redovisningsunderlaget (v1): det som fryses i bonus_claims.snapshot när anspråket skickas till kommunen och som kommunen läser
 * som PDF. Byggs bara av godkända uppgifter (src/features/bonus/underlag.ts). Aldrig belopp, nivå, taggar, gruppaktiviteter,
 * gruppmål, anteckningar, personnummer eller deltagarens namn (namnet slås upp när kommunen visar underlaget – ekonomen läser
 * raden och ser aldrig namn).
 */
export type BonusUnderlag = {
  v: 1;
  claimId: string;
  caseNumber: string;
  contractNumber: string;
  customerName: string;
  step: number;
  stepLabel: string;
  /** Vad steget innebär enligt modellen (talen ur avtalskonfigurationen). */
  rule: string;
  /** När underlaget frystes (skickades) – i förhandsvisningen nu. */
  createdAt: LocalDateTime;
  /** Förhandsvisning av ett anspråk som inte är skickat: "Utkast – inte skickat" i stället för "Skickat … av …". */
  draft?: boolean;
  sentByName: string | null;
  coachName: string | null;
  period: { start: LocalDate | null; end: LocalDate | null; plannedEnd: LocalDate | null; ongoing: boolean };
  /** Yrkesområdet ("G Lager och logistik") och yrkesspåret. */
  area: string;
  track: string | null;
  /** Målen ur den senaste godkända planen (mål 1 och 2). Tom = framgår inte. */
  goals: string[];
  attendance: { percent: number | null; planned: number; registered: number; attended: number; from: LocalDate | null; to: LocalDate | null; minPercent: number };
  /** Deltagarens egna tillfällen per typ under insatsen (inga gruppaktiviteter). */
  activities: { label: string; count: number }[];
  /** Progression före och efter: första och senaste godkända månadsbedömningen. */
  progression: {
    first: { month: MonthKey; overall: string | null };
    latest: { month: MonthKey; overall: string | null };
    rows: { label: string; first: number | null; latest: number | null }[];
    scale: string;
  } | null;
  /**
   * Steg 1 med bonus.step1Evidence.intakeApproved (Karims beslut 2026-12-03: "Kartläggning + en månadsbedömning"): kartläggningen som
   * bedömningen före – bara att den är godkänd och när, aldrig nivån eller texten. null = ingen godkänd. Saknas i äldre underlag.
   */
  intake?: { approvedOn: LocalDate | null } | null;
  /** Den senaste godkända månadsbedömningen när det inte finns två att jämföra (bedömningen efter). Saknas i äldre underlag. */
  latestMonthly?: { month: MonthKey; overall: string | null } | null;
  reachedOn: LocalDate | null;
  event: { label: string; date: LocalDate } | null;
  /** Steg 5: senaste dag för steg 3 (start + veckor). */
  speed: { deadline: LocalDate; weeks: number } | null;
  /** Steg 4: steg 3:s resultatdatum och hur länge resultatet ska kvarstå. */
  sustain: { since: LocalDate; until: LocalDate; months: number } | null;
  verification: { kind: string; on: LocalDate | null } | null;
  /** Arbetsgivaren eller skolan och kontaktpersonen där. */
  actor: { name: string; contactName: string | null; phone: string | null; email: string | null } | null;
  /** Steg 1: coachens avbockning med var underlaget finns – bara i underlag som frystes före delmålen (Karims beslut 2026-11-11). */
  checklist: { label: string; where: string }[];
  /**
   * Steg 1–2: punkterna i incitamentsmodellen och om de är uppfyllda ("Genomförd individuell plan: uppfyllt") – räknade ur de
   * uppnådda delmålen. Aldrig delmålen själva (kommunen ser inga delmål). Saknas i underlag som frystes före 2026-11-11.
   */
  items?: { label: string; fulfilled: boolean }[];
  comment: string;
};

/** Ett delmål som räknas mot en punkt i steg 1–2, med ärendets läge – dialogen som öppnas från punkten (Karims beslut 2026-11-25). */
export type StepItemGoalView = {
  goalId: string;
  label: string;
  state: "none" | "training" | "achieved";
  /** "Inte påbörjat", "Tränar (automatiskt)", "Tränar" eller "Uppnått 12 jan 2027" – samma som kortet Delmål. */
  stateText: string;
  icon: "circle" | "activity" | "check-circle";
};
/**
 * En punkt i steg 1–2 på deltagarkortet och i granskningen: uppfylld eller inte, och delmålen som uppfyller den (bara Miljonbemanning).
 * key och options bara på kortet, när punkten räknas fram ur dagens delmål (inte det som frystes i ett skickat anspråk): avtalets
 * aktiva delmål som räknas mot punkten (och inaktiverade som ärendet har ett läge för), i katalogens ordning.
 */
export type StepItemView = { label: string; fulfilled: boolean; need: number; goals: string[]; key?: StepItem; options?: StepItemGoalView[] };

// ---------------------------------------------------------------- Deltagarkortet: kortet Bonus
export type BonusStepRow = {
  step: number;
  label: string;
  status: BonusClaimStatus | "none";
  statusText: string;
  icon: BonusStatusIcon;
  /** Anspråket som räknas (eller det senaste avslagna eller återtagna), null = inget. */
  claimId: string | null;
  source: BonusSource | null;
  reachedOn: LocalDate | null;
  submittedAt: LocalDateTime | null;
  decidedAt: LocalDateTime | null;
  /**
   * Skapa underlag på stegets rad (Karims beslut 2026-11-25 – ingen knapp i kortets huvud): ett anspråk kan skapas nu och reglerna
   * täcker det inte själva – se manualCreateSteps i src/core/bonus.ts.
   */
  canCreate: boolean;
  /** Tidigare avslagna och återtagna anspråk för steget, nyast först. */
  history: { claimId: string; status: BonusClaimStatus; statusText: string; at: LocalDateTime | null }[];
  /**
   * Steg 1–2: punkterna ur de uppnådda delmålen (Karims beslut 2026-11-11). Tom för steg 3–5. Ett skickat eller godkänt anspråk
   * visar punkterna som de skickades (utan key och options – de kryssas inte i).
   */
  items: StepItemView[];
  /**
   * Felrader för steget som inte står under en punkt: steg 1 utan bedömningen före och efter (bonus.step1Evidence, Karims beslut
   * 2026-12-03). Tom när inget saknas och för skickade och beslutade anspråk.
   */
  missing: string[];
};
/**
 * Kortet Bonus på deltagarkortet (fliken Progression och resultat). on false = bonus är avstängd i avtalet, eller aktören får inte se bonus
 * (teamet, begränsade testare – bonus är ett ekonomiskt villkor). Inga belopp.
 */
export type BonusCardView =
  | { on: false }
  | {
      on: true;
      caseId: string;
      caseNumber: string;
      canAct: boolean;
      /**
       * Punkterna i steg 1–2 kryssas i med delmålen (Karims beslut 2026-11-25): samma som Markera uppnått på kortet Delmål – coach,
       * samordnare och avtalsansvarig som arbetar i ärendet, och insatsen har startat. Övriga läser.
       */
      canTick: boolean;
      today: LocalDate;
      /** Tidigaste dag för Uppnått: insatsens startdatum. */
      minDate: LocalDate | null;
      /**
       * Förvald dag i dialogen för en punkt: den senaste dagen som räknas mot punkterna – i dag, eller slutdatumet i en avslutad
       * insats (bara delmål som uppnåtts under insatsen räknas, caseStepItems).
       */
      defaultDate: LocalDate;
      /** Progressionen skickas automatiskt (bonus.autoSubmit, Karims beslut 2026-12-03) – ingen knapp Skicka. */
      autoSubmit: boolean;
      steps: BonusStepRow[];
    };
export const bonusCard = query("bonus.kort", z.object({ caseId: IdSchema })).returns<BonusCardView>();

// ---------------------------------------------------------------- Granska och skicka (coachen)
export type BonusChecklistRow = { item: (typeof BONUS_CHECKLIST_ITEMS)[number]; label: string; done: boolean; where: string };
export type BonusDecisionView = { decision: "approved" | "rejected"; at: LocalDateTime; byName: string; via: BonusDecisionVia; note: string | null };
export type BonusReviewView = {
  claimId: string;
  caseId: string;
  caseNumber: string;
  participantName: string;
  step: number;
  label: string;
  status: BonusClaimStatus;
  statusText: string;
  icon: BonusStatusIcon;
  source: BonusSource | null;
  /** Den som arbetar i ärendet granskar och skickar ett förslag. */
  canAct: boolean;
  canWithdraw: boolean;
  /**
   * Progressionen faktureras när anspråket skickas (bonus.invoiceOn "submitted", Karims beslut 2026-12-03): dialogerna för Skicka och
   * Återta säger att steget kommer med på månadens faktura och att ett återtaget anspråk krediteras. Inga belopp.
   */
  invoicedWhenSent: boolean;
  /**
   * Progressionen skickas automatiskt (bonus.autoSubmit, Karims beslut 2026-12-03): ingen knapp Skicka – ett förslag där inget saknas
   * skickas av systemet, också direkt när coachen sparar.
   */
  autoSubmit: boolean;
  /** Samordnare och avtalsansvarig registrerar ett beslut som kommunen skickade med mejl. */
  canRecordMail: boolean;
  rule: string;
  fields: { basis: string; reachedOn: LocalDate | null; verificationKind: string | null; verificationOn: LocalDate | null; checklist: BonusChecklistRow[] };
  /** Steg 1: checklistan. Steg 2–5: verifieringens typ och datum. */
  needsChecklist: boolean;
  needsVerification: boolean;
  facts: {
    start: LocalDate | null;
    end: LocalDate | null;
    attendancePercent: number | null;
    attendanceMeets: boolean;
    minPercent: number;
    approvedAssessments: number;
    /** Steg 1: så många godkända månadsbedömningar som krävs (bonus.step1Evidence, Karims beslut 2026-12-03). */
    minApprovedMonthly: number;
    /** Steg 1: ärendet har en godkänd kartläggning (bedömningen före). null = avtalet kräver ingen (step1Evidence). */
    intakeApproved: boolean | null;
    event: { label: string; date: LocalDate; actor: string; verificationKind: string | null } | null;
    step3: { status: BonusClaimStatus; statusText: string; reachedOn: LocalDate | null } | null;
    sustainDue: LocalDate | null;
    speedDeadline: LocalDate | null;
    windowEnd: LocalDate | null;
    /** Steg 1–2: punkterna ur de uppnådda delmålen (Karims beslut 2026-11-11). Tom för steg 3–5. */
    stepItems: StepItemView[];
  };
  /** Det som saknas innan anspråket kan skickas (med de sparade fälten). */
  problems: string[];
  /** Underlaget som kommunen får (förhandsvisning – eller det frysta efter att det skickats). */
  underlag: BonusUnderlag;
  /** auto = skickat av systemet (bonus.autoSubmit, Karims beslut 2026-12-03). */
  submitted: { at: LocalDateTime; byName: string; auto: boolean } | null;
  withdrawn: { at: LocalDateTime; byName: string } | null;
  decision: BonusDecisionView | null;
  /** Steg 4 och 5: beslut om bonussteg 3 behövs innan kommunen kan godkänna. */
  waitingForStep3: boolean;
};
export const bonusReview = query("bonus.granska", z.object({ claimId: IdSchema })).returns<BonusReviewView | null>();

// ---------------------------------------------------------------- Kommunens beslut (portalen)
export type BonusPortalView = {
  claimId: string;
  caseId: string;
  caseNumber: string;
  participantName: string;
  step: number;
  label: string;
  status: BonusClaimStatus;
  statusText: string;
  icon: BonusStatusIcon;
  sentAt: LocalDateTime | null;
  underlag: BonusUnderlag;
  /** Handläggaren kan besluta: anspråket är skickat och obeslutat (och steg 3 är godkänt för steg 4 och 5). */
  canDecide: boolean;
  waitingForStep3: boolean;
  decision: BonusDecisionView | null;
};
export const bonusPortal = query("bonus.portal", z.object({ claimId: IdSchema })).returns<BonusPortalView | null>();

// ---------------------------------------------------------------- Kommandon
/** Omräkning efter ett kommando som skriver bonusanspråk: bonus, kortet, coachens Min vecka, portalen, ekonomin och räknarna. */
const AFTER = [BONUS, CARD, "coach.minVecka", PORTAL, BILLING, "inkorg.start", NAV, MANADSRAPPORT, ...LOG] as const;
const StepSchema = z.number().int().min(1).max(5);
const ChecklistSchema = z.partialRecord(z.enum(BONUS_CHECKLIST_ITEMS), z.object({ done: z.boolean(), where: z.string().max(200) }).strict());
const FieldsSchema = {
  basis: z.string().max(500),
  reachedOn: LocalDateSchema.nullable(),
  verificationKind: z.string().max(200).nullable(),
  verificationOn: LocalDateSchema.nullable(),
  checklist: ChecklistSchema,
};

/** Coachen skapar ett anspråk för ett bonussteg (förslag att granska, källa manual). Steg 4 och 5 bygger på bonussteg 3. */
export const bonusCreate = command("bonus.skapa", z.object({ caseId: IdSchema, step: StepSchema }), { invalidates: [...AFTER] })
  .returns<Result<{ claimId: string }, "not_found" | "off" | "exists">>();

/**
 * Spara fälten i ett förslag (kommentar, resultatdatum, verifiering, checklista). Personnummer stoppas. Med bonus.autoSubmit (Karims
 * beslut 2026-12-03) skickas anspråket direkt när inget saknas längre – submitted säger det.
 */
export const bonusSave = command("bonus.spara", z.object({ claimId: IdSchema, ...FieldsSchema }), { invalidates: [...AFTER] })
  .returns<Result<{ problems: string[]; submitted: boolean }, "not_found" | "locked" | "pnr">>();

/**
 * Skicka anspråket till kommunen: fälten sparas, redovisningsunderlaget byggs av godkända uppgifter och fryses, och den
 * beställande handläggaren får ett mejl med bara ärendenumret och en länk till portalen. Nekas med bonus.autoSubmit (auto, Karims
 * beslut 2026-12-03: "Coacher ska inte skicka anspråk") – då skickar systemet.
 */
export const bonusSubmit = command("bonus.skicka", z.object({ claimId: IdSchema, ...FieldsSchema }), { invalidates: [...AFTER] })
  .returns<Result<object, "not_found" | "locked" | "pnr" | "problems" | "auto">>();

/** Återta ett förslag eller ett skickat anspråk som kommunen inte har beslutat om. Steg 4 och 5 som bygger på steg 3 följer med. */
export const bonusWithdraw = command("bonus.aterta", z.object({ claimId: IdSchema }), { invalidates: [...AFTER] })
  .returns<Result<{ withdrawn: number }, "not_found" | "locked">>();

/** Kommunens handläggare beslutar i portalen: godkänn eller avslå, med frivillig motivering. */
export const bonusDecide = command("bonus.besluta", z.object({ claimId: IdSchema, decision: z.enum(["approved", "rejected"]), note: z.string().max(1000).optional() }), {
  invalidates: [...AFTER, "notiser.", "inkorg.confirmation"],
}).returns<Result<object, "not_found" | "decided" | "needs_step3" | "pnr">>();

/**
 * Samordnaren eller avtalsansvarig registrerar ett beslut som kommunen skickade med mejl (mejl är kommunens formella kanal,
 * CLAUDE.md punkt 10). Motiveringen krävs – kommunens motivering eller en hänvisning till mejlet.
 */
export const bonusRecordMail = command("bonus.registreraMejl", z.object({ claimId: IdSchema, decision: z.enum(["approved", "rejected"]), note: z.string().trim().min(3).max(1000) }), {
  invalidates: [...AFTER, "notiser.", "inkorg.confirmation"],
}).returns<Result<object, "not_found" | "decided" | "needs_step3" | "pnr">>();

/**
 * Redovisningsunderlaget visas eller laddas ned (tyst): visningen loggas (bonus_claim.underlag_viewed / _downloaded) och svaret
 * har filnamnet (bara ärendenummer och steg) och underlaget med deltagarens namn för PDF:en, som byggs i webbläsaren.
 */
export const bonusUnderlag = command("bonus.underlag", z.object({ claimId: IdSchema, purpose: z.enum(["view", "download"]) }), { invalidates: "none" })
  .returns<Result<{ filename: string; underlag: BonusUnderlag; participantName: string }, "not_found">>();
