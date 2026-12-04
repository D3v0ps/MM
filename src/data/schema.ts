// Typer för alla tabeller (SPEC §6.1) plus de tabeller den gamla prototypen använder utöver SPEC.
// Fält i camelCase, en rad = ett objekt med `id: string`. Tabellnamnen i `Tables` är desamma som i Postgres (snake_case).
// Tider är Stockholms lokala tid: LocalDate 'YYYY-MM-DD', LocalDateTime 'YYYY-MM-DDTHH:mm' (src/core/time.ts).
// Belopp är öre (heltal), priser exkl. moms. Avtalsvärden finns bara i contracts.config (src/core/config.ts).
//
// ================================================================ PORTNING FRÅN DEN GAMLA PROTOTYPEN
// Prototypens tillstånd (prototyp/src/01-seed.js, S.*) -> tabeller här. Namnbyten följer SPEC §6.1.
//
// Tillstånd i prototypen             -> tabell
//   S.contracts                      -> contracts + organizations (kund/leverantör bryts ut, se nedan)
//   S.areas                          -> contract_areas (får id)
//   S.priceItems                     -> price_items
//   S.users + S.customerUsers        -> profiles + memberships (rollen ligger i memberships, per avtal)
//   S.buyerReferences                -> buyer_references
//   S.persons                        -> persons
//   S.cases                          -> cases (+ case_team för c.team)
//   S.caseCounters {'c-bot:2026': n} -> case_counters (id = `${contractId}:${year}`, lastValue = n)
//   S.caseStatusHistory              -> case_status_history
//   S.inboundEmails                  -> inbound_emails
//   S.intakeAssessments              -> intake_assessments
//   S.activities / S.attendance      -> activities / attendance
//   S.checkIns                       -> check_ins
//   S.monthlyAssessments             -> monthly_assessments (en rad per ärende och månad, se typen)
//   S.monthlyPlans                   -> monthly_plans
//   S.outcomeEvents                  -> outcome_events
//   S.deviations                     -> deviations
//   S.contractDeviations             -> contract_deviations
//   S.employers / S.placements       -> employers / placements
//   S.reports                        -> reports
//   S.pulseInvites / pulseResponses  -> pulse_invites / pulse_responses
//   S.alertAcks {key: {by,at,plan}}  -> alert_acks (id = flaggans nyckel)
//   S.messages                       -> messages
//   S.billingRuns                    -> billing_runs
//   S.invoiceStatus {mån: {default, caseId: status}}
//                                    -> invoice_drafts (en faktura per avtal och månad, beslut 2026-10-07) + invoice_lines
//                                       (frysta rader per ärende) – byggs i src/data/seed/decisions-2026-10-07.ts
//   S.billingApprovals {mån: {zeroWeeks, approved, manual}}
//                                    -> billing_week_approvals (zeroWeeks, id = `${caseId}:${weekKey}`)
//                                       + invoice_drafts.approvedAt/approvedBy (approved, per faktura) + invoice_drafts.manualInvoiceNo (manual)
//   S.ekoFortnox {runs, keys, credits, lastSync}
//                                    -> fortnox_runs (runs och lastSync, kind 'create'/'sync')
//                                       + invoice_drafts.fortnoxIdempotencyKey/fortnoxCreatedAt (keys) + invoice_credits (credits)
//   S.consents                       -> consents
//   S.aiRuns / S.aiFieldDecisions    -> ai_runs / ai_field_decisions
//   S.auditLog                       -> audit_log
//   S.notifications (utskick)        -> outbound_messages (at -> createdAt, + subject, status, sentAt)
//   S.userNotifications              -> user_notifications
//   S.notifRead {userId: {notisId: at}} -> notification_reads (id = `${userId}:${notisId}`) – gäller även beräknade notiser
//   S.tasks                          -> tasks
//   S.orgConfig                      -> org_settings (en rad, settings = OrgSettings)
//   S.komSeen {userId: {caseId: at}} -> case_seen (id = `${userId}:${caseId}`)
//   S.adminTemplates {key: [..]}     -> template_versions (grundtexterna ligger i koden, sparade versioner här)
//   S.adminJobRuns {key: {at, by}}   -> jobs (kind = key, status 'done', createdAt = at, createdBy = by, payload { manual: true })
//   S.logChecks                      -> log_checks
//   S.script {tagg: caseId}, S.meta.w4MissingActivityIds, c.tags, ci.tags, pi-demo
//                                    -> demo_tags (bara testdata)
//   S.deadlineOverrides              -> används inte (deadlines räknas fram; tabellen deadlines finns för produktionen)
//   (finns inte i prototypen)        -> voice_links, participant_voice_notes, audio_uploads (röstinspelning, beslut 2026-09-30,
//                                       docs/PLAN-ROST.md). Testdatat: src/data/seed/gen-voice.ts
//   (finns inte i prototypen)        -> case_notes (fria anteckningar i deltagarkortet, rapporter steg 2, 0019).
//                                       Testdatat: src/data/seed/gen-notes.ts
//   (finns inte i prototypen)        -> saved_reports (rapportbyggaren, rapporter steg 4, 0021).
//                                       Testdatat: src/data/seed/gen-saved-reports.ts
//   (finns inte i prototypen)        -> group_activities (gruppaktiviteter, coachmötet 2026-10-09, 0030), activities.groupActivityId
//                                       och attendance.source (automatisk närvaro).
//   (finns inte i prototypen)        -> group_activities.goal och group_goal_results (gruppmål, Karims beslut 2, 0033).
//   (finns inte i prototypen)        -> group_activity_series, group_activities.audience/seriesId/notify och activities.inviteSource
//                                       (nivå- och yrkesområdesaktiviteter, Karims beslut 2026-10-22, 0035).
//                                       Testdatat: src/data/seed/gen-group-activities.ts
//   (finns inte i prototypen)        -> case_area_changes (byt yrkesområde, Karims beslut 2026-10-22, 0036) och
//                                       monthly_assessments.prefill (automatisk månadsbedömning, samma beslut, 0036).
//                                       Testdatat: src/data/seed/decisions-2026-10-22.ts
//   (finns inte i prototypen)        -> case_start_changes (ändra startdatum, Karims beslut 2026-10-29, 0038).
//                                       Testdatat: src/data/seed/decisions-2026-10-29.ts
//   (finns inte i prototypen)        -> first_meeting_no_shows (deltagaren kom inte till första mötet, Karims beslut 2026-11-09,
//                                       0040). Testdatat: src/data/seed/decisions-2026-11-09.ts (ett ärende vars första möte har varit)
//   (finns inte i prototypen)        -> progress_goals, case_progress_goals, activity_progress_goals (deltagarens egna tillfällen) och
//                                       progressGoalIds på group_activities och group_activity_series (delmål för progressionerna,
//                                       Karims beslut 2026-11-11, 0043).
//                                       Testdatat: src/data/seed/decisions-2026-11-11-delmal.ts
//
// Fältbyten (prototyp -> här):
//   contracts:  customerName/customerOrgNr/supplierName/supplierOrgNr -> customerId/supplierId (organizations.name/orgNr)
//               emailDomains -> organizations.emailDomains (kundens organisation)
//   areas:      (inget id) -> id; contractId, code, name, active oförändrade
//   priceItems: oförändrade (areaCode behålls – SPEC area_id? ersätts av områdeskoden)
//   users/customerUsers: name -> fullName; role -> memberships.role (alla -> 'kommun_handlaggare' – kommunens chef är borttagen 2026-10-07);
//               org ('mb'/'customer') -> organizationId; unit -> customerUnit (även memberships.customerUnit);
//               buyerReferenceId, teamRole, lastLoginAt, invitedAt, invitedBy, title, email, phone, active oförändrade
//   buyerReferences: customer (namn) -> customerId; note behålls. (SPEC default_for_user_id ersätts av profiles.buyerReferenceId)
//   persons:    pnr -> personnummerEnc (krypterat, AES-256-GCM i produktion) + personnummerHash (HMAC, för sökning och dubbletter);
//               pnrLast4 -> personnummerLast4 (maskerad visning). Övriga fält oförändrade.
//   cases:      number -> caseNumber; primaryArea -> primaryAreaCode; secondaryArea -> secondaryAreaCode;
//               aiConsent -> aiConsentStatus; team -> tabellen case_team; tags -> demo_tags.
//               Nya fält från SPEC: referrerName/referrerUnit/referrerPhone/referrerEmail (beställarens kontaktuppgifter –
//               mejlavrop kan komma från handläggare utan konto, CLAUDE.md punkt 10).
//               Seedens hjälpfält forcePhase, coachChange, noMeeting, forcedEnd, interrupted finns inte (bara för att bygga testdata).
//               createdInDemo finns inte (demodata känns igen på id från ctx.newId, se memory-runtime).
//   caseStatusHistory: oförändrade (fromCoach/toCoach = SPEC from_coach/to_coach)
//   inboundEmails: attachments [{name, kind}] -> attachments [{name, kind, path}] (SPEC attachment_paths[])
//               extracted behåller prototypens nycklar (pnr, primaryArea, background …) – se OrderExtract.
//   outcomeEvents: verificationFile -> verificationPath
//   checkIns:   tags -> demo_tags. ai (AI-förslag med belägg) behålls på raden.
//   pulseInvites: demo -> demo_tags; nytt tokenHash (SPEC token_hash)
//   notifications: at -> createdAt; byTester finns inte
//   auditLog:   byTester finns inte (demodata känns igen på id från ctx.newId)
//
import type { Repo, UniqueKey } from "./repo";
import type { Role } from "@/api/roles";
import type { LocalDate, LocalDateTime, MonthKey, WeekKey } from "@/core/time";
import type {
  AppNotifyChannel,
  ContractConfig,
  DataRole,
  KpiWindow,
  OrgSettings,
  PriceUnit,
  ProgressLevel,
  PulseOccasion,
} from "@/core/config";

export type { LocalDate, LocalDateTime, MonthKey, WeekKey, ProgressLevel, PriceUnit, DataRole, PulseOccasion };

/** Områdeskod inom avtalet, t.ex. "G" (Lager och logistik). Unik per avtal – (contract_id, code). */
export type AreaCode = string;
/** Id för en användare (profiles.id) eller "system" för automatiska steg. */
export type UserId = string;

// ================================================================ Statusar och kategorier (exakt prototypens värden)
export const ORGANIZATION_KINDS = ["supplier", "customer"] as const;
export type OrganizationKind = (typeof ORGANIZATION_KINDS)[number];

export const CONTRACT_STATUSES = ["draft", "active"] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

export const CASE_STATUSES = ["received", "acknowledged", "confirmed", "active", "paused", "closed", "declined"] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

// other = annan väg (t.ex. besök eller brev), registrerad av Miljonbemanning i avropsinkorgen (beslut 4a, 2026-10-08).
export const CASE_SOURCES = ["email", "portal", "phone", "other"] as const;
export type CaseSource = (typeof CASE_SOURCES)[number];

/** Har en kartläggning av deltagaren genomförts innan beställningen? (beslut 2026-10-07, synpunkt #7) */
export const PRIOR_ASSESSMENTS = ["yes", "no", "unknown"] as const;
export type PriorAssessment = (typeof PRIOR_ASSESSMENTS)[number];

/** Bilagor till beställningen (0024_bilagor.sql, beslut 2026-10-07). */
export const ATTACHMENT_STATUSES = ["pending", "uploaded", "deleted"] as const;
export type AttachmentStatus = (typeof ATTACHMENT_STATUSES)[number];
/** Varför filen raderades: aldrig kopplad (24 h), gallring enligt avtalet, borttagen av en användare eller ogiltig fil. */
export const ATTACHMENT_DELETE_REASONS = ["unlinked_24h", "retention", "removed", "invalid"] as const;
export type AttachmentDeleteReason = (typeof ATTACHMENT_DELETE_REASONS)[number];
/**
 * Filens slag (0037_deltagarfiler.sql): order = bilaga till beställningen (kommunen och Miljonbemanning), participant = fil på
 * deltagarkortet – CV, personligt brev, betyg och intyg – som bara Miljonbemanning ser (Karims beslut 2026-10-29).
 */
export const ATTACHMENT_KINDS = ["order", "participant"] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];
/** Deltagarfilens typ (0037). Bara för kind participant – beställningens bilagor har ingen typ. */
export const PARTICIPANT_FILE_CATEGORIES = ["cv", "personligt_brev", "betyg_intyg", "ovrigt"] as const;
export type ParticipantFileCategory = (typeof PARTICIPANT_FILE_CATEGORIES)[number];

export const END_REASONS = ["arbete", "studier", "avbrott_flytt", "avbrott_kommunens_beslut", "avbrott_deltagarens_val", "avbrott_ovriga_skal", "planerat_utan_resultat"] as const;
export type EndReason = (typeof END_REASONS)[number];

/** Hur ett avslut räknas i resultatgraden. */
export const RESULT_CLASSES = ["result", "no_result", "excluded"] as const;
export type ResultClass = (typeof RESULT_CLASSES)[number];

/** Samtycke till inspelning och AI. not_applicable = skyddade personuppgifter (ingen AI). */
// not_applicable användes för skyddade personuppgifter. Skyddet är borttaget ur appen (beslut 2026-10-07) – nya ärenden får
// not_asked; värdet finns kvar för äldre rader.
export const AI_CONSENT_STATUSES = ["given", "declined", "not_asked", "not_applicable", "revoked"] as const;
export type AiConsentStatus = (typeof AI_CONSENT_STATUSES)[number];

export const TEAM_ROLES = ["lead_coach", "vocational_supervisor", "employer_matcher", "guidance_counselor"] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

export const PREFERRED_CONTACTS = ["sms", "phone", "email", "letter"] as const;
export type PreferredContact = (typeof PREFERRED_CONTACTS)[number];

export const ACTIVITY_KINDS = ["möte", "yrkesmoment", "praktikdag", "arbetsgivarbesök", "annat"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];
/**
 * Typerna en gruppaktivitet kan ha (0030, coachmötet 2026-10-09): delmängd av activities.kind. Coachträffen (möte) och
 * praktikdagen är individuella – coachträffen hör till veckans möte med huvudcoachen och praktikdagen till praktiken.
 */
export const GROUP_ACTIVITY_KINDS = ["yrkesmoment", "arbetsgivarbesök", "annat"] as const;
export type GroupActivityKind = (typeof GROUP_ACTIVITY_KINDS)[number];
/**
 * Målgruppen för en gruppaktivitet (0035, Karims beslut 2026-10-22): manual = deltagarna bjuds in för hand; level = en nivå
 * (audienceLevelId); area = ett yrkesområde (audienceAreaCode, ett av avtalets avtalsområden A–L). Med en målgrupp bjuder
 * servern in de aktiva deltagarna i målgruppen och håller listan aktuell fram till aktiviteten.
 */
export const GROUP_AUDIENCES = ["manual", "level", "area"] as const;
export type GroupAudience = (typeof GROUP_AUDIENCES)[number];
/** Hur deltagaren bjöds in (0035): för hand, eller av målgruppen (den automatiska synkningen rör bara de senare). */
export const INVITE_SOURCES = ["manual", "audience"] as const;
export type InviteSource = (typeof INVITE_SOURCES)[number];

export const ATTENDANCE_STATUSES = ["present", "late", "absent_valid", "absent_invalid"] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];
/**
 * Hur närvaron registrerades (0030, Karims beslut 1 2026-10-09): manual = en människa registrerade (radknapp, "Markera
 * alla/övriga som närvarande", aktivitetsvyn); auto = jobbet auto_attendance registrerade Närvarande efter dagens slut för ett
 * tillfälle som saknade närvaro. En automatisk rad som coachen ändrar blir manuell. Bara systemet skriver auto (RLS).
 */
export const ATTENDANCE_SOURCES = ["manual", "auto"] as const;
export type AttendanceSource = (typeof ATTENDANCE_SOURCES)[number];

/** Utkast eller godkänd (kartläggning, avstämning, månadsbedömning, månadsplan). */
export const APPROVAL_STATUSES = ["draft", "approved"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const CHECK_IN_MODES = ["fysiskt", "telefon", "video"] as const;
export type CheckInMode = (typeof CHECK_IN_MODES)[number];

export const INPUT_METHODS = ["manual", "ai_recording", "ai_upload", "teams", "notes"] as const;
export type InputMethod = (typeof INPUT_METHODS)[number];

export const GOAL_STATUSES = ["yes", "partly", "no"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

/** Samlad status (mallarnas Grön/Gul/Röd). Visas alltid som text + ikon; Grön -> blå, Gul -> ljusgrå, Röd -> röd. */
export const TRAFFIC_LIGHTS = ["green", "yellow", "red"] as const;
export type TrafficLight = (typeof TRAFFIC_LIGHTS)[number];

export const EMPLOYER_CONTACT_COUNTS = ["0", "1", "2+"] as const;
export type EmployerContactCount = (typeof EMPLOYER_CONTACT_COUNTS)[number];

export const OUTCOME_EVENT_KINDS = [
  "praktik_startad", "intervju_arbetsgivarkontakt", "arbetserbjudande", "arbete_paborjat", "studier_paborjade",
  "validering_uppnadd", "annat_resultat", "reell_kompetens", "vagledning_validering", "yrkesbevis",
] as const;
export type OutcomeEventKind = (typeof OUTCOME_EVENT_KINDS)[number];

export const DEVIATION_STATUSES = ["open", "closed"] as const;
export type DeviationStatus = (typeof DEVIATION_STATUSES)[number];
/**
 * Avvikelsens typ (0045, Karims beslut 2026-11-25) – sätts bara av servern: "absence" = automatisk vid ogiltig frånvaro över
 * avtalets gräns, "red_status" = från en mötesrapport med Röd samlad status, "other" = övriga (deltagarkortet och Övrig
 * avvikelse i månadsbedömningen). Databasens standard är "other".
 */
export const DEVIATION_KINDS = ["absence", "red_status", "other"] as const;
export type DeviationKind = (typeof DEVIATION_KINDS)[number];

export const CONTRACT_DEVIATION_SOURCES = ["beställare", "intern", "deltagare", "arbetsgivare"] as const;
export type ContractDeviationSource = (typeof CONTRACT_DEVIATION_SOURCES)[number];
export const CONTRACT_DEVIATION_TYPES = ["kvalitet", "process", "avtal", "ekonomi", "klagomål"] as const;
export type ContractDeviationType = (typeof CONTRACT_DEVIATION_TYPES)[number];
export const CONTRACT_DEVIATION_LEVELS = ["mindre", "större", "allvarlig"] as const;
export type ContractDeviationLevel = (typeof CONTRACT_DEVIATION_LEVELS)[number];
/** open = åtgärdsplan saknas eller inte skickad, action_plan = plan finns (väntar på eller har kommunens godkännande), closed = klar. */
export const CONTRACT_DEVIATION_STATUSES = ["open", "action_plan", "closed"] as const;
export type ContractDeviationStatus = (typeof CONTRACT_DEVIATION_STATUSES)[number];
/** Vite för avvikelse eller för bristfällig löpande information (beloppen i avtalskonfigurationen, penalties). */
export const PENALTY_KINDS = ["deviation", "information"] as const;
export type PenaltyKind = (typeof PENALTY_KINDS)[number];

export const PLACEMENT_STATUSES = ["planned", "ongoing", "completed"] as const;
export type PlacementStatus = (typeof PLACEMENT_STATUSES)[number];

export const REPORT_KINDS = ["weekly_attendance", "monthly", "final", "order_confirmation", "customer_summary", "skills_certificate", "statistics"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
/** waiting = veckorapporten väntar på att all närvaro registreras. opened = kvitterad (används i etiketter och filter). */
export const REPORT_STATUSES = ["draft", "reviewed", "approved", "delivered", "opened", "waiting"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/**
 * Kanalen för pulslänken. none = Puls & kvalitetsmätningens utskick till en deltagare utan e-postadress (Karims beslut
 * 2026-11-25): raden räknas som deltagare men har ingen länk och räknas inte i svarsfrekvensen.
 */
export const PULSE_CHANNELS = ["sms", "email", "none"] as const;
export type PulseChannel = (typeof PULSE_CHANNELS)[number];
/** Fråga 4 i den äldre enkäten (v1): vad deltagaren vill prioritera. */
export const PULSE_PRIORITIES = ["jobb", "praktik", "utbildning", "svenska", "annat"] as const;
export type PulsePriority = (typeof PULSE_PRIORITIES)[number];
/** Betyg i den äldre enkäten (v1, skala 1–5). */
export type PulseScore = 1 | 2 | 3 | 4 | 5;
/** Tillfället för en pulslänk: vecka 2, avslut, periodisk – eller ett utskick i en kampanj ("campaign:2026-12"). */
export type PulseInviteOccasion = PulseOccasion | `campaign:${string}`;

export const INBOUND_EMAIL_STATUSES = ["received", "acknowledged", "linked", "protected", "other", "accepted", "declined", "applied", "handled"] as const;
export type InboundEmailStatus = (typeof INBOUND_EMAIL_STATUSES)[number];
export const PARSE_METHODS = ["template", "ai", "manual"] as const;
export type ParseMethod = (typeof PARSE_METHODS)[number];
// order_protected: mejl om skyddade personuppgifter. Skyddet är borttaget ur appen (beslut 2026-10-07) – värdet finns kvar för
// äldre rader och visas som "Övrigt".
export const EMAIL_CLASSIFICATIONS = ["order", "supplement", "order_protected", "other"] as const;
export type EmailClassification = (typeof EMAIL_CLASSIFICATIONS)[number];

/**
 * Fakturans status. blocked räknas fram (stoppande kontroll) och lagras inte. credited = en returnerad faktura som krediterats
 * utan ny faktura, eftersom ingen av dess veckor längre är debiterbar (eko.reissue) – den täcker inga veckor och visas inte
 * bland månadens fakturor.
 */
export const INVOICE_STATUSES = ["draft", "approved", "fortnox_created", "booked", "sent", "paid", "returned", "manual", "credited"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export type InvoiceDisplayStatus = InvoiceStatus | "blocked";
export const INVOICE_KINDS = ["periodic", "bonus"] as const;
export type InvoiceKind = (typeof INVOICE_KINDS)[number];
export const BILLING_RUN_STATUSES = ["draft", "closed"] as const;
export type BillingRunStatus = (typeof BILLING_RUN_STATUSES)[number];

export const TASK_STATUSES = ["open", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
// protected_order skapas inte längre (skyddet borttaget ur appen, beslut 2026-10-07) – värdet finns kvar för äldre rader.
/**
 * participant_contact = ring deltagaren: kallelsen eller inbjudan kunde inte skickas (ingen e-postadress och SMS inte kopplat,
 * src/features/_shared/participant-notify.ts). Går till samordnaren med ärendenumret – aldrig namnet.
 * report_correction = rätta rapporter som redan är lämnade till kommunen efter ett ändrat startdatum (Karims beslut 2026-10-29,
 * src/features/arenden/start-handlers.ts). Går till samordnaren med ärendenumret och perioderna – aldrig namnet. Kolumnen är
 * text utan check – ingen migration behövs.
 * assessment_held = månadsbedömningen godkändes inte automatiskt (Karims beslut 2026-12-03, src/features/coach/auto-approve.ts): till
 * huvudcoachen (annars intagsansvarige, annars samordnaren), en per bedömning (fast id task-ma-held-<bedömning>), med månaden och
 * orsakerna i klarspråk – aldrig personuppgifter. Stängs när bedömningen godkänns (automatiskt eller av coachen).
 */
export const TASK_KINDS = ["customer_decision", "protected_order", "billing_question", "pulse_contact", "participant_contact", "report_correction", "assessment_held"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/**
 * bonus_decision = kommunen har beslutat om ett bonusanspråk (till huvudcoachen, 0039 – kolumnen är text utan check).
 * new_order = en ny beställning att ta emot (till avtalets intagsansvarige när beställningen kommer in) och case_received = en ny
 * deltagare är mottagen (till avtalets samordnare när någon har tagit emot beställningen) – Karims beslut 2026-11-09. Bara i appen,
 * aldrig e-post eller SMS, och bara ärendenumret – aldrig deltagarens namn.
 */
export const USER_NOTIFICATION_KINDS = ["assignment", "message", "progress_reminder", "progress_escalation", "bonus_decision", "new_order", "case_received"] as const;
export type UserNotificationKind = (typeof USER_NOTIFICATION_KINDS)[number];

/**
 * Kanal för utskick. brev = kallelse per post (deltagarens föredragna kontaktväg letter). call = utringning till deltagaren med
 * en kort inspelning utan personuppgifter (46elks, beslut 2026-10-09). Kolumnen är text utan check – ingen migration behövs.
 */
export const OUTBOUND_CHANNELS = ["email", "sms", "brev", "call"] as const;
export type OutboundChannel = (typeof OUTBOUND_CHANNELS)[number];
/**
 * Utskickets status (src/server/notify): queued väntar på att skickas · sent lämnat till leverantören (Resend, 46elks) ·
 * failed gick inte att skicka (t.ex. telefonnummer med fel format) · suppressed stoppat med avsikt (t.ex. testmiljöns spärr,
 * SMS eller utringning som inte är kopplad) · manual skickas för hand (brev) · sent_manually ett SMS som coachen skickade själv
 * från sin telefon och markerade som skickat på Min vecka (SMS att skicka, Karims beslut 2026-11-11 – sentBy, 0042).
 */
export const OUTBOUND_STATUSES = ["queued", "sent", "failed", "suppressed", "manual", "sent_manually"] as const;
export type OutboundStatus = (typeof OUTBOUND_STATUSES)[number];

export const ALERT_KINDS = [
  "kpi", "stuck", "absence", "first_meeting", "no_progress_escalated", "no_progress", "report_overdue",
  "unbilled", "pulse_contact", "pulse_low", "protected_order", "ai_draft",
  // Rapportarbetet steg 1: inskrivet ärende utan handläggare med aktivt konto – ingen veckorapport tar med deltagaren.
  "no_report_recipient",
  // Karims beslut 2026-11-25: en öppen avvikelse utan åtgärd (till exempel den automatiska vid ogiltig frånvaro över 20 %).
  "deviation_action",
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export const ALERT_SEVERITIES = ["critical", "warning", "info"] as const;
export type AlertSeverity = (typeof ALERT_SEVERITIES)[number];

export const DEADLINE_KINDS = [
  "avrop_svar", "forsta_mote", "veckorapport_registrering", "veckorapport_publicering", "manadsrapport",
  "slutrapport", "bestallarrapport", "atgardsplan", "fakturering", "avvikelse_uppfoljning",
] as const;
export type DeadlineKind = (typeof DEADLINE_KINDS)[number];
export const DEADLINE_STATUSES = ["open", "met", "missed"] as const;
export type DeadlineStatus = (typeof DEADLINE_STATUSES)[number];

/**
 * transcribe_extract = coachens inspelning/ljudfil -> transkript -> förslag till avstämningen · transcribe_dictation = kommunens
 * "Tala in" (bara text tillbaka) · transcribe_participant = deltagarens inspelning -> transkript -> översättning till svenska.
 */
export const AI_RUN_KINDS = [
  "parse_email", "transcribe_extract", "extract_notes", "extract_teams", "report_summary", "monthly_draft", "transcribe_dictation", "transcribe_participant",
] as const;
export type AiRunKind = (typeof AI_RUN_KINDS)[number];
export const AI_RUN_STATUSES = ["running", "succeeded", "failed"] as const;
export type AiRunStatus = (typeof AI_RUN_STATUSES)[number];
export const AI_DECISIONS = ["accepted", "edited", "rejected"] as const;
export type AiDecision = (typeof AI_DECISIONS)[number];

export const CONSENT_KINDS = ["recording_and_ai"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

/** Kanal för deltagarens inspelningslänk (samma som pulslänken). Aldrig vid skyddade personuppgifter. */
export const VOICE_LINK_CHANNELS = ["sms", "email"] as const;
export type VoiceLinkChannel = (typeof VOICE_LINK_CHANNELS)[number];
/** Deltagarens röstmeddelande: new = väntar på coachens granskning, reviewed = granskat (underlag), archived = arkiverat. */
export const VOICE_NOTE_STATUSES = ["new", "reviewed", "archived"] as const;
export type VoiceNoteStatus = (typeof VOICE_NOTE_STATUSES)[number];
/** Vad ljudet är till: coachens avstämning, kommunens "Tala in" eller deltagarens inspelning via länk. */
export const AUDIO_PURPOSES = ["checkin", "dictation", "participant"] as const;
export type AudioPurpose = (typeof AUDIO_PURPOSES)[number];
/**
 * Ljudfilens läge: pending = uppladdningsadressen är skapad men filen inte bekräftad · uploaded = filen finns ·
 * transcribed = transkriberad (raderas direkt) · failed = transkriberingen misslyckades (raderas senast efter 24 h) ·
 * deleted = ljudet är raderat (raden finns kvar som spår, utan innehåll).
 */
export const AUDIO_UPLOAD_STATUSES = ["pending", "uploaded", "transcribed", "failed", "deleted"] as const;
export type AudioUploadStatus = (typeof AUDIO_UPLOAD_STATUSES)[number];

export const INTEGRATION_KINDS = ["graph", "entra", "fortnox", "sms", "email", "ai"] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];
/** notchosen = leverantör inte vald ännu, test = testmiljö. */
export const INTEGRATION_STATUSES = ["active", "off", "notchosen", "test"] as const;
export type IntegrationStatus = (typeof INTEGRATION_STATUSES)[number];

export const JOB_STATUSES = ["queued", "running", "done", "failed"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Bonusanspråkets äldre indelning: steg 1–2 = progression, steg 3–5 = work (arbete eller studier). */
export const BONUS_KINDS = ["work", "progression"] as const;
export type BonusKind = (typeof BONUS_KINDS)[number];
/**
 * Bonusanspråkets läge (§7.17, 0039): suggested = förslag (regelstyrt eller skapat av coachen) som Miljonbemanning granskar ·
 * submitted = skickat till kommunen med det frysta redovisningsunderlaget · approved / rejected = kommunens beslut (bara via
 * bonus_claim_decisions) · withdrawn = återtaget av Miljonbemanning. Kommunen läser bara submitted, approved och rejected.
 */
export const BONUS_CLAIM_STATUSES = ["suggested", "submitted", "approved", "rejected", "withdrawn"] as const;
export type BonusClaimStatus = (typeof BONUS_CLAIM_STATUSES)[number];
/** Ett anspråk som räknas: högst ett per ärende och bonussteg (bonus_claims_case_step_active_key, 0039). */
export const BONUS_ACTIVE_STATUSES: readonly BonusClaimStatus[] = ["suggested", "submitted", "approved"];
/** auto = förslag från regeln (jobbet report_schedule), manual = skapat av coachen. */
export const BONUS_SOURCES = ["auto", "manual"] as const;
export type BonusSource = (typeof BONUS_SOURCES)[number];
/** Kommunens beslut i portalen, eller ett beslut som kommunen skickade med mejl och som Miljonbemanning registrerar. */
export const BONUS_DECISION_VIAS = ["portal", "mejl"] as const;
export type BonusDecisionVia = (typeof BONUS_DECISION_VIAS)[number];
/** Punkterna som coachen bockar av för bonussteg 1 (med var underlaget finns). Närvaron och bedömningarna räknas fram. */
export const BONUS_CHECKLIST_ITEMS = ["individuell_plan", "ansokningshandlingar", "branschintroduktion", "arbetsgivarnara_aktivitet"] as const;
export type BonusChecklistItem = (typeof BONUS_CHECKLIST_ITEMS)[number];
/**
 * Punkterna i incitamentsmodellens steg 1 och 2 som ett delmål kan räknas mot (Karims beslut 2026-11-11, 0043 –
 * progress_goals.step_items). Steg 1: alla fyra ska vara uppfyllda (och närvaron och bedömningarna). Steg 2: en räcker. En punkt
 * är uppfylld när minst N av delmålen som räknas mot den är uppnådda (N ur avtalets bonus.stepItemMin, annars 1).
 * Karims beslut 2026-12-01: teknisk_kompetens (genomförd teknisk kompetensutveckling) är en punkt i steg 2 (0048).
 */
export const STEP1_ITEMS = ["individuell_plan", "ansokningshandlingar", "branschintroduktion", "arbetsgivarnara"] as const;
export const STEP2_ITEMS = ["praktik", "validering", "branschintyg", "arbetsintervju", "jobbspar", "utbildning", "teknisk_kompetens"] as const;
export const STEP_ITEMS = [...STEP1_ITEMS, ...STEP2_ITEMS] as const;
export type StepItem = (typeof STEP_ITEMS)[number];
/** Delmålets läge i ärendet (case_progress_goals.status, 0043): training = Tränar, achieved = Uppnått. Ingen rad = Inte påbörjat. */
export const PROGRESS_GOAL_STATUSES = ["training", "achieved"] as const;
export type ProgressGoalStatus = (typeof PROGRESS_GOAL_STATUSES)[number];
/** auto = Tränar satt av systemet när närvaro registrerades på ett tillfälle som tränar delmålet; manual = en människa. */
export const PROGRESS_GOAL_SOURCES = ["auto", "manual"] as const;
export type ProgressGoalSource = (typeof PROGRESS_GOAL_SOURCES)[number];
/** Underlaget för ett delmål (case_progress_goals.evidence_kind): ett tillfälle, en mötesrapport eller en anteckning i ärendet. */
export const PROGRESS_EVIDENCE_KINDS = ["activity", "check_in", "case_note"] as const;
export type ProgressEvidenceKind = (typeof PROGRESS_EVIDENCE_KINDS)[number];
/** Längsta namn på ett delmål (0043, progress_goals_label_length). */
export const PROGRESS_GOAL_LABEL_MAX = 120;
/** Högst så många delmål på ett tillfälle (0043). */
export const PROGRESS_GOAL_TAGS_MAX = 20;

// ================================================================ Organisationer, avtal, användare
export type Organization = {
  id: string;
  name: string;
  orgNr: string;
  kind: OrganizationKind;
  /** Tillåtna e-postdomäner för inbjudan och inloggning (kund), t.ex. ["botkyrka.se"]. */
  emailDomains: string[];
};

export type Contract = {
  id: string;
  supplierId: string;
  customerId: string;
  name: string;
  contractNumber: string;
  dnr: string | null;
  startsOn: LocalDate;
  endsOn: LocalDate | null;
  casePrefix: string;
  dataRole: DataRole;
  /**
   * Följer ContractConfigSchema (src/core/config.ts) – testerna kontrollerar testdatat, men appen validerar inte konfigurationen
   * när avtalet läses. Säkerhetsregler i schemat (t.ex. att självregistrering kräver synligheten "own") kontrolleras därför
   * också i koden där de gäller (src/core/self-registration.ts). Ärendehantering: requireOperational(config).
   */
  config: ContractConfig;
  status: ContractStatus;
  /** Avtalsansvarig (kundansvarig) hos Miljonbemanning. */
  contractManagerId: UserId | null;
  /**
   * Intagsansvarig (Karims beslut 2026-11-09, 0041): coachen som tar emot avtalets nya beställningar – får en notis när en
   * beställning kommer in, bokar första mötet och trycker Ta emot utan samordnarens OK. null = samordnaren tar emot, som förut.
   * Personen har ett medlemskap med rollen coach i avtalet (triggern contracts_intake_coach_check – för alla roller). Bara
   * systemadministratören ändrar (contracts_update). Kommunen läser aldrig kolumnen (contracts_public).
   */
  intakeCoachId: UserId | null;
};

export type ContractArea = {
  id: string;
  contractId: string;
  /** A–L i Botkyrka. */
  code: AreaCode;
  name: string;
  active: boolean;
};

export type PriceItem = {
  id: string;
  contractId: string;
  /** Avtalsområdet priset gäller, eller null för pris som gäller hela avtalet. */
  areaCode: AreaCode | null;
  code: string;
  unit: PriceUnit;
  packageMonths: number | null;
  /** Öre, exkl. moms. */
  priceOre: number;
  /** Momssats i procent, t.ex. 25. */
  vatRate: number;
  validFrom: LocalDate;
  validTo: LocalDate | null;
  fortnoxArticleNo: string | null;
  /** Priset är ett exempel i testdata (inte avtalets bekräftade pris). */
  exampleOnly: boolean;
};

/** Användare (MB-personal och kommunanvändare). id = auth.users.id i produktion. */
export type Profile = {
  id: string;
  organizationId: string;
  fullName: string;
  email: string;
  phone: string;
  title: string;
  active: boolean;
  lastLoginAt: LocalDateTime | null;
  /** Kommunens enhet, t.ex. "Arbetsmarknadsenheten Alby". Null för MB-personal. */
  customerUnit: string | null;
  /** Handläggarens sparade beställarreferens (förval vid beställning). */
  buyerReferenceId: string | null;
  /** Teamroll för handledare (yrkesspecifik handledare, arbetsgivarmatchare, SYV/metodstöd). */
  teamRole: TeamRole | null;
  invitedAt: LocalDateTime | null;
  invitedBy: UserId | null;
};

/** Roll per avtal. */
export type Membership = {
  id: string;
  userId: string;
  contractId: string;
  role: Role;
  customerUnit: string | null;
};

/**
 * Vald roll för en användare med flera medlemskap (beslut 2026-10-08, migration 0027): en rad per användare, id = userId.
 * Styr aktörens roll (actorFor i src/data/actors.ts och mm.current_role() i databasen) när rollen inte ges av testpersonens
 * val – bara om ett medlemskap med rollen finns. Bara den egna raden får läsas och skrivas.
 */
export type RoleChoice = {
  /** Samma som userId (varje tabell har id som nyckel). */
  id: string;
  userId: string;
  role: Role;
  chosenAt: LocalDateTime;
};

export type BuyerReference = {
  id: string;
  customerId: string;
  /** 8–10 siffror (mönstret i avtalskonfigurationen). */
  reference: string;
  unit: string;
  active: boolean;
  /** T.ex. varför referensen är spärrad. */
  note: string | null;
};

// ================================================================ Person och ärende
export type Person = {
  id: string;
  /** Personnummer krypterat på applikationsnivå (AES-256-GCM, nyckel i miljövariabel). Visas aldrig i klartext utan loggad "visa". */
  personnummerEnc: string;
  /**
   * HMAC-SHA256 av normaliserat personnummer (de tio sista siffrorna, ÅÅMMDDNNNN – samma normalisering som prototypens
   * dubblettkontroll) – för sökning och dubblettkontroll. Tom sträng när personnummer saknas (även personnummerEnc).
   */
  personnummerHash: string;
  /** Sista fyra siffrorna, för maskerad visning. */
  personnummerLast4: string;
  birthYear: number | null;
  firstName: string;
  lastName: string;
  /** Tom sträng när uppgiften saknas (alltid tom vid skyddade personuppgifter). */
  phone: string;
  email: string;
  city: string;
  /** Bara när kontaktvägen är brev. */
  address: string | null;
  preferredContact: PreferredContact;
  /**
   * Skyddade personuppgifter. VILANDE sedan 2026-10-07 (Karims beslut, stäms av med Botkyrka): frågan ställs inte och alla
   * deltagare hanteras lika, så värdet är alltid false. Spärren i RLS och src/data/policy.ts ligger kvar så att skyddet kan
   * slås på igen utan ny migration.
   */
  protectedIdentity: boolean;
  /** Anpassningsbehov, funktionellt beskrivet. Frågas inte längre i beställningen (beslut 2026-10-07) – finns kvar för äldre ärenden. */
  accessibilityNeeds: string;
  language: string;
  needsInterpreter: boolean;
};

/** Ärende = beställning (en anvisning i ett avtal). */
export type Case = {
  id: string;
  /** T.ex. "BOT-27-0049". Människornas nummer – används i utskick, aldrig i URL:er. */
  caseNumber: string;
  contractId: string;
  personId: string;
  status: CaseStatus;
  source: CaseSource;
  referredAt: LocalDateTime;
  /** Beställande handläggare (profiles.id) om hon har konto, annars null. */
  referrerId: string | null;
  referrerName: string | null;
  referrerUnit: string | null;
  referrerPhone: string | null;
  referrerEmail: string | null;
  /** Kommunens beställarreferens (krävs före fakturering). */
  buyerReference: string | null;
  /** Kommunens inköpsordernummer (99…) – aldrig våra egna nummer. */
  purchaseOrderNumber: string | null;
  primaryAreaCode: AreaCode | null;
  secondaryAreaCode: AreaCode | null;
  vocationalTrack: string;
  desiredStart: LocalDate | null;
  /** Planerad start enligt orderbekräftelsen: första mötets dag. */
  plannedStart: LocalDate | null;
  /** Planerade veckor (debiterbara ISO-veckor mellan start och planerat slut – räknas av servern, internt). */
  plannedWeeks: number | null;
  /**
   * Planerat slut. Före accept preliminärt från önskat startdatum; från accept räknas det från första mötets dag och räknas om
   * vid varje ombokning (orderPeriodEnd; beslut 7, 2026-10-08). "Annan tidsperiod" behåller kommunens slutdatum.
   */
  plannedEnd: LocalDate | null;
  /** Beställningens värde i veckor (för upparbetat och återstående belopp – bara internt, aldrig för kommunen). */
  orderValueWeeks: number | null;
  /**
   * Omfattningen i månader enligt avtalets alternativ (orderPeriods.months, Botkyrka 6 eller 12). null = annan tidsperiod
   * (orderPeriodReason är satt) eller en äldre beställning i veckor (plannedWeeks). Beslut 2026-10-07, 0025.
   */
  orderPeriodMonths: number | null;
  /** Motiveringen när kommunen valt "Annan tidsperiod" (då anges slutdatumet själv). */
  orderPeriodReason: string | null;
  /** Har en kartläggning genomförts? (beställningens bakgrundsinformation). null = äldre beställning. */
  priorAssessment: PriorAssessment | null;
  acknowledgedAt: LocalDateTime | null;
  confirmedAt: LocalDateTime | null;
  declinedAt: LocalDateTime | null;
  declineReason: string | null;
  firstMeetingAt: LocalDateTime | null;
  startDate: LocalDate | null;
  endDate: LocalDate | null;
  closedAt: LocalDateTime | null;
  endReason: EndReason | null;
  resultClass: ResultClass | null;
  resultVerifiedAt: LocalDateTime | null;
  /** Fas 1–5 (namnen i avtalskonfigurationen). */
  phase: number;
  /** När nuvarande fas började, om det inte framgår av godkända avstämningar. */
  phaseSince: LocalDate | null;
  leadCoachId: string | null;
  /** Bakgrundsinformation om deltagaren från beställningen (fritext, beslut 2026-10-07 – ersätter fältet Bakgrund). */
  backgroundInfo: string;
  aiConsentStatus: AiConsentStatus;
  /** Veckodag för coachträffen (0 = måndag) och klockslag 'HH:mm'. */
  meetingDay: number | null;
  meetingTime: string | null;
  /** Ort, t.ex. "Alby". */
  location: string;
  /** Pausade ISO-veckor (debiteras inte). */
  pausedWeeks: WeekKey[];
  pauseReason: string | null;
  /** Mejlet som beställningen kom med när den registrerades efter telefonsamtal (skyddade personuppgifter). */
  sourceEmailId: string | null;
  /**
   * Deltagarens kommundel – nyckeln i avtalets lista (contracts.config.districts, Karims beslut 2026-11-25, 0046). null = inte
   * angiven. Kommunen anger den i beställningen; samordnaren, avtalsansvarig och coachen ändrar den på deltagarkortet. En nyckel
   * som inte finns i avtalet räknas som "Uppgift saknas" i statistiken. Dold för ekonomen och i skyddade ärenden (cases_public).
   */
  homeDistrict: string | null;
};

/** Status- och coachbyten. */
export type CaseStatusHistory = {
  id: string;
  caseId: string;
  fromStatus: CaseStatus | null;
  toStatus: CaseStatus;
  fromCoach: string | null;
  toCoach: string | null;
  /** Fritext, eller avslutsorsakens nyckel vid avslut. */
  reason: string;
  changedBy: UserId;
  changedAt: LocalDateTime;
  customerNotifiedAt: LocalDateTime | null;
};

/** Löpnummer för ärendenummer per avtal och år. */
export type CaseCounter = {
  /** `${contractId}:${year}` */
  id: string;
  contractId: string;
  year: number;
  lastValue: number;
};

export type CaseTeamMember = {
  id: string;
  caseId: string;
  userId: string;
  role: TeamRole;
};

// ================================================================ Mejlavrop
export type EmailAttachment = { name: string; kind: string; path: string | null };

/**
 * Tolkade beställningsuppgifter (jsonb). Nycklarna är prototypens:
 * primaryArea/secondaryArea -> cases.primaryAreaCode/secondaryAreaCode, background -> cases.backgroundInfo,
 * pnr -> persons.personnummerEnc. Tom sträng = uppgiften framgår inte.
 * pnr: personnummer som det stod i mejlet – krypteras i produktion innan det sparas.
 */
export type OrderExtract = {
  referrerName?: string;
  referrerUnit?: string;
  referrerPhone?: string;
  referrerEmail?: string;
  buyerReference?: string;
  desiredStart?: LocalDate | "";
  plannedEnd?: LocalDate | "";
  plannedWeeks?: number | "";
  firstName?: string;
  lastName?: string;
  pnr?: string;
  phone?: string;
  email?: string;
  city?: string;
  preferredContact?: PreferredContact | "";
  protectedIdentity?: boolean;
  accessibilityNeeds?: string;
  primaryArea?: AreaCode;
  secondaryArea?: AreaCode;
  /**
   * Kommundelen (Karims beslut 2026-11-25): nyckeln i avtalets lista (contracts.config.districts). "" med säkerheten 0 = det
   * stod en kommundel som inte gick att koppla till listan.
   */
  homeDistrict?: string;
  vocationalTrack?: string;
  background?: string;
  /** Omfattning (beslut 2026-10-07): antal månader ur avtalet ("6", "12"), "annan" eller "" (framgår inte). */
  orderPeriod?: string;
  /** Motivering när omfattningen är "annan". */
  orderPeriodReason?: string;
  /** Har en kartläggning genomförts? "ja", "nej", "vet_inte" eller "". */
  priorAssessment?: "ja" | "nej" | "vet_inte" | "";
};
export type OrderField = keyof OrderExtract;
/** Samordnarens rättelse eller bekräftelse av ett tolkat fält. */
export type FieldCorrection = { by: UserId; at: LocalDateTime; changed: boolean; from: string | number | boolean };

export type InboundEmail = {
  id: string;
  graphMessageId: string;
  receivedAt: LocalDateTime;
  fromAddress: string;
  fromName: string;
  subject: string;
  bodyText: string;
  attachments: EmailAttachment[];
  parseMethod: ParseMethod;
  classification: EmailClassification;
  extracted: OrderExtract;
  /** Säkerhet 0–1 per fält. */
  confidence: Partial<Record<OrderField, number>>;
  missingFields: OrderField[];
  corrections: Partial<Record<OrderField, FieldCorrection>>;
  status: InboundEmailStatus;
  caseId: string | null;
  /** När ordererkännandet (eller den generiska mottagningsbekräftelsen) skickades. */
  ackSentAt: LocalDateTime | null;
  /** generic = generisk mottagningsbekräftelse (skyddade personuppgifter eller otolkbart). */
  ackKind: "generic" | null;
  aiRunId: string | null;
  /** Hur mejlet kopplades till ärendet, t.ex. "ärendenummer i ämnesraden". */
  linkedBy: string | null;
  registeredBy: UserId | null;
  registeredAt: LocalDateTime | null;
  handledBy: UserId | null;
  handledAt: LocalDateTime | null;
};

// ================================================================ Coachning
export type IntakeAssessment = {
  id: string;
  caseId: string;
  workExperience: string;
  education: string;
  languageNotes: string;
  digitalSkills: string;
  drivingLicence: string;
  workGoals: string;
  chosenTrack: string;
  /** Anpassningar, funktionellt beskrivet. */
  adaptations: string;
  firstWeekGoal: string;
  status: ApprovalStatus;
  approvedBy: UserId | null;
  approvedAt: LocalDateTime | null;
  /** Radens version (0022): ökas vid varje sparning – en sparning med fel expectedVersion avvisas (två flikar). */
  version: number;
};

export type Activity = {
  id: string;
  caseId: string;
  kind: ActivityKind;
  startsAt: LocalDateTime;
  durationMin: number;
  location: string;
  note: string;
  /**
   * Gruppaktiviteten tillfället hör till (0030), annars null. Varje inbjuden deltagare har en egen rad här – veckorapporten,
   * närvarograden och fakturan räknar raderna som förut. Tid, längd, plats och typ följer gruppaktiviteten.
   */
  groupActivityId: string | null;
  /**
   * Hur deltagaren bjöds in till gruppaktiviteten (0035): manual (för hand – också alla tillfällen utanför gruppaktiviteter) eller
   * audience (av aktivitetens målgrupp, en nivå eller ett yrkesområde). Den automatiska synkningen tar bara bort audience-rader.
   * Användare skriver bara manual och ändrar aldrig källan (triggern activities_invite_source) – audience skrivs av servern.
   */
  inviteSource: InviteSource;
};

/**
 * Gruppaktivitet (0030, coachmötet 2026-10-09): ett tillfälle för flera deltagare. Bara Miljonbemanning i avtalet ser och
 * arbetar i dem – aldrig kommunen eller ekonomen. Deltagarna har var sin rad i activities (groupActivityId). Inget raderas:
 * en inställd aktivitet får cancelledAt och deltagarnas oregistrerade tillfällen tas bort.
 */
export type GroupActivity = {
  id: string;
  contractId: string;
  /** Namnet MB väljer ("CV-verkstad"). 1–120 tecken. Bara internt – syns inte för kommunen. */
  name: string;
  kind: GroupActivityKind;
  startsAt: LocalDateTime;
  durationMin: number;
  location: string;
  /** Ansvarig coach (profiles.id), om någon. */
  responsibleId: UserId | null;
  createdBy: UserId;
  createdAt: LocalDateTime;
  updatedAt: LocalDateTime | null;
  updatedBy: UserId | null;
  cancelledAt: LocalDateTime | null;
  cancelledBy: UserId | null;
  /**
   * Gruppmålet (0033, Karims beslut 2) – ett mål för hela gruppen, 1–300 tecken, eller null. Ett internt arbetsverktyg: aldrig
   * deltagarens veckomål, aldrig progression, samlad status, rapporter, resultatfil, export, faktura eller kommunen.
   */
  goal: string | null;
  /**
   * Gruppmålets version (0033): räknas upp med ett varje gång målet ändras – också när det tas bort eller skrivs in igen. Coachens
   * val (group_goal_results) gäller bara den version de gjordes för.
   */
  goalVersion: number;
  /** Målgruppen (0035): manual, level eller area – se GROUP_AUDIENCES. */
  audience: GroupAudience;
  /** Nivån (groupings.id, kind level) när målgruppen är en nivå, annars null. */
  audienceLevelId: string | null;
  /** Yrkesområdet (avtalsområdets kod) när målgruppen är ett yrkesområde, annars null. */
  audienceAreaCode: AreaCode | null;
  /** Den återkommande aktiviteten tillfället hör till (0035), annars null. Unikt (seriesId, startsAt). Skapas bara av servern. */
  seriesId: string | null;
  /**
   * Seriens tid för tillfället (0042): tiden jobbet skapade det på. Ändras aldrig – inte heller när tillfället får ny tid – så att
   * jobbet aldrig skapar ett nytt tillfälle på den gamla tiden. Unikt (seriesId, seriesSlot). Null utan serie; sätts bara av servern.
   */
  seriesSlot?: LocalDateTime | null;
  /**
   * Deltagarna som målgruppen bjuder in eller tar bort efter att aktiviteten skapats får meddelande (aktivitetsinbjudan,
   * aktivitet_installd). Enstaka aktiviteter: kryssrutan när aktiviteten skapades; återkommande: seriens val (standard av).
   */
  notify: boolean;
  /**
   * Delmålen som aktiviteten tränar (0043): id:n i progress_goals i avtalet. Närvaro (närvarande eller sen) på en deltagares tillfälle
   * ger deltagaren Tränar automatiskt. Tillfällen i en återkommande aktivitet får seriens delmål när jobbet skapar dem. Internt.
   */
  progressGoalIds: string[];
};

/**
 * Återkommande gruppaktivitet (0035, Karims beslut 2026-10-22: "Nivå aktiviteterna sker 1-3 gånger i veckan"): samma tid varje
 * vecka på de valda veckodagarna, för en nivå eller ett yrkesområde. Tillfällena är vanliga group_activities med seriesId – servern
 * skapar dem från i dag och 14 dagar framåt (aldrig på helgdagar, aldrig ett inställt tillfälle igen). Samma behörighet som
 * gruppaktiviteterna: Miljonbemanning i avtalet utom ekonomen – aldrig kommunen. Raderas aldrig – avslutas (endedAt).
 */
export type GroupActivitySeries = {
  id: string;
  contractId: string;
  /** 1–120 tecken, internt. */
  name: string;
  kind: GroupActivityKind;
  /** level eller area – en återkommande aktivitet har alltid en målgrupp. */
  audience: Exclude<GroupAudience, "manual">;
  audienceLevelId: string | null;
  audienceAreaCode: AreaCode | null;
  /** ISO-veckodagar 1–5 (måndag–fredag), stigande, minst en. */
  weekdays: number[];
  /** "HH:MM". */
  startTime: string;
  durationMin: number;
  location: string;
  responsibleId: UserId | null;
  /** Gruppmålet för varje tillfälle (internt), eller null. */
  goal: string | null;
  startsOn: LocalDate;
  /** Sista dagen, eller null (tills vidare). Sätts till dagen när serien avslutas. */
  endsOn: LocalDate | null;
  /** Deltagarna får meddelande inför varje tillfälle (standard av – coachen ger tiderna). */
  notify: boolean;
  createdBy: UserId;
  createdAt: LocalDateTime;
  updatedAt: LocalDateTime | null;
  updatedBy: UserId | null;
  /** Avslutad: inga nya tillfällen, kommande tillfällen utan närvaro är inställda. */
  endedAt: LocalDateTime | null;
  endedBy: UserId | null;
  /** Delmålen som varje tillfälle tränar (0043) – kopieras till tillfällena som jobbet skapar. Internt. */
  progressGoalIds: string[];
};
/** Längsta längd för en serie (samma som en gruppaktivitet). */
export const SERIES_NAME_MAX = 120;

/** Gruppmålets längd (0033, group_activities_goal_length). */
export const GROUP_GOAL_MAX = 300;

/**
 * Coachens val för en deltagare och ett gruppmål (0033). Alla klarar målet automatiskt (ingen rad); coachen markerar den som
 * inte klarade det (achieved = false) och kan ändra tillbaka (achieved = true – då inte längre automatiskt). En rad per
 * deltagare och gruppaktivitet; den gäller bara målets version och deltagarens tillfälle den gjordes för (annars automatiskt). Internt: läses bara i aktivitetsvyn – aldrig av rapporter, export, faktura eller kommunen.
 */
export type GroupGoalResult = {
  id: string;
  contractId: string;
  groupActivityId: string;
  caseId: string;
  /** Deltagarens tillfälle i aktiviteten (activities.id) som valet gäller – tas deltagaren bort och bjuds in igen gäller valet inte längre. */
  activityId: string;
  /** Målets version (group_activities.goal_version) som valet gäller – byts målet gäller valet inte längre. */
  goalVersion: number;
  achieved: boolean;
  setBy: UserId;
  setAt: LocalDateTime;
};

export type Attendance = {
  id: string;
  activityId: string;
  caseId: string;
  status: AttendanceStatus;
  /** Frånvaroorsak (giltig frånvaro) eller "Uteblev utan att meddela". Tom vid närvaro. */
  reason: string;
  registeredBy: UserId;
  registeredAt: LocalDateTime;
  customerNotifiedAt: LocalDateTime | null;
  /** manual eller auto (jobbet auto_attendance, 0030). Visas "Automatiskt registrerad" tills någon ändrar raden. */
  source: AttendanceSource;
};

export type EmployerContacts = { count: EmployerContactCount | null; types: string[] };
/** AI-förslag med belägg: citat och tidpunkt (sekunder in i samtalet). Inklistrade anteckningar saknar tidpunkt (t = null).
 *  noEvidence = inget belägg hittades – förslaget visas som "Framgår inte". */
export type AiSuggestion<T> = { value: T; quote: string; t: number | null; noEvidence?: boolean };
export type TranscriptLine = { t: number | null; who: string; text: string };
/**
 * AI-utkast till en avstämning. Bedömningsfält (samlad status) föreslås aldrig – därför finns inget overallStatus här
 * (CLAUDE.md punkt 5). Råtranskriptet raderas när avstämningen godkänts, senast efter 30 dagar (punkt 7).
 * I databasen kan förslagen ligga i ai_runs.output/evidence – datalagret mappar.
 */
export type CheckInAiDraft = {
  attendanceComment?: AiSuggestion<string>;
  goalStatus?: AiSuggestion<GoalStatus>;
  nextGoal?: AiSuggestion<string>;
  phase?: AiSuggestion<number>;
  activitiesDone?: AiSuggestion<string[]>;
  employerContacts?: AiSuggestion<EmployerContacts>;
  obstacles?: AiSuggestion<string[]>;
  note?: AiSuggestion<string>;
  transcript: TranscriptLine[];
  audioDeletedAt: LocalDateTime | null;
  rawTranscriptDeleteBy: LocalDateTime | null;
  rawTranscriptDeletedAt?: LocalDateTime | null;
};

/** Veckoavstämning. */
/** Hindret som öppnar fältet Annat hinder i mötesrapporten (OBSTACLES i src/data/seed/constants.ts) och textens längsta längd (0055). */
export const OTHER_OBSTACLE = "Annat";
export const OTHER_OBSTACLE_MAX = 200;
export type CheckIn = {
  id: string;
  caseId: string;
  heldAt: LocalDateTime;
  durationMin: number | null;
  mode: CheckInMode | null;
  inputMethod: InputMethod;
  goalStatus: GoalStatus | null;
  nextGoal: string;
  phase: number | null;
  activitiesDone: string[];
  employerContacts: EmployerContacts;
  /** Coachens bedömning – tom tills coachen valt. */
  overallStatus: TrafficLight | null;
  obstacles: string[];
  /**
   * Coachens text när hindret Annat är valt ("Annat hinder", Karims beslut 2026-12-02, migration 0055) – null annars. Internt för
   * Miljonbemanning: aldrig till kommunen, aldrig i rapporter och aldrig till AI eller som belägg.
   */
  otherObstacle?: string | null;
  note: string;
  /** Coachens kommentar till veckans närvaro (valfri). */
  attendanceComment?: string | null;
  status: ApprovalStatus;
  approvedBy: UserId | null;
  approvedAt: LocalDateTime | null;
  aiRunId: string | null;
  /** Dokumentationstid i minuter: från mötets slut till godkänd dokumentation (mätning av AI-stödet, SPEC §8.5). */
  docMinutes: number | null;
  ai: CheckInAiDraft | null;
  /** Radens version (0022): ökas vid varje sparning – en sparning med fel expectedVersion avvisas (två flikar). */
  version: number;
};

/**
 * AI-utkast till en observation, med källor ("Mötesrapport 15 jan"). noEvidence = "Framgår inte". needsReview = texten hänvisar till
 * underlaget ("Enligt anteckningen …"): utkastet fylls aldrig i automatiskt och märks "kontrollera" (samordnarens beslut 2026-12-03).
 */
export type AiObservationDraft = { text: string; sources: string[]; noEvidence?: boolean; needsReview?: boolean };
/**
 * Varifrån nivån kommer (Karims beslut 2026-10-22 och 2026-12-02, automatisk månadsbedömning):
 *   auto   förifylld progressionsnivå 0 – inget belägg ("Automatiskt – inget belägg"), tills coachen väljer något annat
 *   coach  coachens eget val
 *   ai     AI:s förslag (1–3, bara med ett kontrollerat citat och bara med samtycke): ifyllt automatiskt av AI-utkastet och märkt
 *          (MonthlyPrefill.areas[k].level "ai") tills coachen ändrar det, eller godtaget av coachen ("Godta", ingen märkning).
 *          Coachen går igenom och godkänner – AI godkänner aldrig.
 * Saknas fältet (äldre rader): en satt nivå räknas som coachens val (levelSourceOf i src/core/monthly-prefill.ts).
 */
export const LEVEL_SOURCES = ["auto", "coach", "ai"] as const;
export type LevelSource = (typeof LEVEL_SOURCES)[number];
/**
 * Belägget för AI:s nivåförslag: ett ordagrant citat som finns i en källa i underlaget (en godkänd mötesrapport eller en
 * anteckning), källans namn ("Mötesrapport 15 jan", "Anteckning 26 jan") och dag. Citatet kontrolleras på servern mot
 * underlaget – finns det inte där slängs förslaget (verifyLevelSuggestion i src/features/_shared/ai-port.ts).
 */
export type AiLevelEvidence = { quote: string; source: string; date: LocalDate };
export type AreaAssessment = {
  /**
   * Progressionsnivån 0–3. Förifylld 0 (levelSource auto); AI-utkastet fyller i 1–3 bara med ett kontrollerat citat (levelSource ai,
   * märkt – Karims beslut 2026-12-02); coachen ändrar och godkänner.
   */
  level: ProgressLevel | null;
  observation: string;
  nextStep: string;
  /** AI:s förslag (1–3, bara med belägg). Fylls i automatiskt där nivån fortfarande är AI:s (applyAiDraft); annars "Godta". */
  aiLevelSuggestion: ProgressLevel | null;
  aiObservationDraft: AiObservationDraft | null;
  /** Varifrån nivån kommer (se LevelSource). Saknas: äldre rad – en satt nivå är coachens val. */
  levelSource?: LevelSource;
  /** Belägget för aiLevelSuggestion (citat, källa, dag). Utan belägg finns inget förslag. */
  aiLevelEvidence?: AiLevelEvidence | null;
  /**
   * Källorna för observationen när den är AI:s text ("Mötesrapport 24 nov", "Anteckning 9 nov", "Närvaroregistrering",
   * "Kartläggning") – skrivna när AI-utkastet fylldes i automatiskt eller coachen tog utkastet (Karims beslut 2026-12-02 d). Bara
   * internt: "Källor" i månadsbedömningen, aldrig i månadsrapporten eller för kommunen. null när observationen är coachens egen text.
   */
  observationSources?: string[] | null;
};

/**
 * Månadsbedömning: prototypens form – en rad per ärende och månad med alla områden i `areas`
 * (nyckel = progressionsområde i avtalskonfigurationen). SPEC §6.1 har en rad per ärende, månad och område
 * (unik (case_id, month, area_key)); databasen kan ha den formen och datalagret mappar.
 */
export type MonthlyAssessment = {
  id: string;
  caseId: string;
  month: MonthKey;
  areas: Record<string, AreaAssessment>;
  status: ApprovalStatus;
  decidedBy: UserId | null;
  decidedAt: LocalDateTime | null;
  summary: string;
  aiSummaryDraft: string | null;
  overallStatus: TrafficLight | null;
  /** Radens version (0022): ökas vid varje sparning – en sparning med fel expectedVersion avvisas (två flikar). */
  version: number;
  /**
   * Vad som fylldes i automatiskt och ännu inte ändrats av coachen ("Ifyllt automatiskt – kontrollera", Karims beslut
   * 2026-10-22, 0036). Tomt objekt = inget förifyllt. Ett fält försvinner härifrån när coachen ändrar värdet.
   */
  prefill: MonthlyPrefill;
};

/**
 * Förifyllda fält i månadsbedömningen och planen (src/core/monthly-prefill.ts). Bara id:n, dagar och källornas typ – aldrig
 * texten (den står i fälten själva).
 *   overallStatus  samlad status från coachens senaste godkända mötesrapport i månaden (coachens eget val, inte AI)
 *   summary        sammanfattningen: AI-utkastet ("ai") eller en saklig text ur godkända uppgifter ("rules")
 *   plan           planens fält: AI-utkastet ("ai"), senaste godkända veckomålet ("check_in") eller förra månadens plan ("previous")
 *   areas          per område: observationen och nivån ifyllda från AI-utkastet ("ai", Karims beslut 2026-12-02)
 */
export type MonthlyPrefill = {
  overallStatus?: { checkInId: string; heldAt: LocalDateTime };
  summary?: "ai" | "rules";
  /** plannedEmployerContact och plannedAdaptation bara i rader från före Karims beslut 2026-12-02 – läses inte längre. */
  plan?: Partial<Record<"goal1" | "goal2" | "plannedActivities" | "plannedEmployerContact" | "plannedAdaptation", "ai" | "check_in" | "previous">>;
  /**
   * Områden där AI-utkastet fyllts i automatiskt och coachen ännu inte ändrat det (Karims beslut 2026-12-02 a): observationen och
   * nivån ("Ifyllt automatiskt från AI-utkastet – kontrollera"). Nyckel = progressionsområdet. Försvinner när coachen ändrar fältet.
   */
  areas?: Record<string, AreaPrefill>;
};
/** Det som fyllts i automatiskt från AI-utkastet i ett område (MonthlyPrefill.areas): observationen och nivån (1–3 med citat). */
export type AreaPrefill = { observation?: "ai"; level?: "ai" };

/** Plan för nästa månad (mall 02 avsnitt 7). */
export type MonthlyPlan = {
  id: string;
  caseId: string;
  month: MonthKey;
  goal1: string;
  goal2: string;
  plannedActivities: string;
  /**
   * Planerad arbetsgivarkontakt, planerad anpassning och nästa uppföljning med kommunen: borttagna ur formuläret, förifyllnaden och
   * månadsrapporten (Karims beslut 2026-12-02). Kolumnerna ligger kvar vilande – äldre rader och levererade rapporter har dem.
   */
  plannedEmployerContact: string;
  plannedAdaptation: string;
  nextCustomerMeeting: LocalDate | null;
  status: ApprovalStatus;
};

export type OutcomeEvent = {
  id: string;
  caseId: string;
  kind: OutcomeEventKind;
  occurredOn: LocalDate;
  /** Arbetsgivare, skola eller annan aktör. */
  actor: string;
  /** T.ex. "anställningsbevis", "antagningsbesked", "praktikavtal". */
  verificationKind: string | null;
  /** Sökväg till underlaget i privat lagring (prototypen: filnamn). */
  verificationPath: string | null;
  note: string;
  /** Kan ge bonus (arbete påbörjat). */
  possibleBonus: boolean;
};

/** Avvikelse, risk och åtgärd på deltagarnivå. */
export type Deviation = {
  id: string;
  caseId: string;
  createdAt: LocalDateTime;
  description: string;
  assessment: string;
  action: string;
  ownerId: UserId | null;
  followUpOn: LocalDate | null;
  needsCustomerDecision: boolean;
  followUpMeetingAt: LocalDateTime | null;
  status: DeviationStatus;
  /** Avstämningen där avvikelsen registrerades (vid Röd). */
  checkInId: string | null;
  closedAt?: LocalDateTime | null;
  /** Typen (0045) – sätts bara av servern. */
  kind: DeviationKind;
};

/** Avtalsavvikelser, varningar och klagomål (SPEC §7.16). */
export type ContractDeviation = {
  id: string;
  contractId: string;
  caseId: string | null;
  source: ContractDeviationSource;
  type: ContractDeviationType;
  level: ContractDeviationLevel;
  /** Steg i avtalets eskaleringstrappa (config.escalationLadder). */
  escalationStep: number;
  description: string;
  raisedAt: LocalDateTime;
  registeredBy: UserId | null;
  actionPlan: string;
  actionPlanDue: LocalDate | null;
  ownerId: UserId | null;
  /** När åtgärdsplanen skickades till kommunen för godkännande. */
  planSubmittedAt: LocalDateTime | null;
  customerApprovedAt: LocalDateTime | null;
  customerApprovedBy: UserId | null;
  warningIssued: boolean;
  warningIssuedAt: LocalDateTime | null;
  penaltyKind: PenaltyKind | null;
  /** Öre. */
  penaltyOre: number;
  /** Månaden då vitet avräknas på faktura. */
  penaltyOffsetMonth: MonthKey | null;
  orderStop: boolean;
  status: ContractDeviationStatus;
  lessons: string;
  closedAt: LocalDateTime | null;
  closedBy: UserId | null;
};

// ================================================================ Praktik
export type Employer = {
  id: string;
  name: string;
  orgNr: string;
  contactName: string;
  phone: string;
  email: string;
  /** Avtalsområden (koder) arbetsgivaren passar för. */
  areas: AreaCode[];
  createdAt: LocalDateTime | null;
  createdBy: UserId | null;
};

/** "Fyra rätt": rätt arbetsuppgift, handledning, timing och uppföljning. */
export type FourRights = { uppgift: boolean; handledning: boolean; timing: boolean; uppfoljning: boolean };

export type Placement = {
  id: string;
  caseId: string;
  employerId: string;
  startsOn: LocalDate;
  endsOn: LocalDate | null;
  tasks: string;
  supervisorName: string;
  goals: string;
  followUpDates: LocalDate[];
  status: PlacementStatus;
  fourRights: FourRights;
};

// ================================================================ Rapporter
export type FinalReportText = { obstacles: string; recommendation: string };
/**
 * Frusen kopia av en levererad rapport (vy-modellen som JSON). facts = rapportens fakta för kommunens resultatfil (bara koder,
 * tal, sanningsvärden och datum – src/features/rapporter/facts.ts), frysta i samma pass som modellen. jsonb – ingen migration.
 */
export type ReportSnapshot = { reportId: string; takenAt: LocalDateTime; deliveredAt: LocalDateTime | null; model: unknown; facts?: unknown };

export type Report = {
  id: string;
  contractId: string;
  /** Null för veckorapporter (per handläggare) och beställarrapporter. */
  caseId: string | null;
  /** Mottagare för rapporter utan ärende (veckorapport: handläggaren). Beställarrapporten har ingen mottagare sedan 2026-10-07 (null). */
  recipientUserId: string | null;
  kind: ReportKind;
  /** Veckorapporter. */
  week: WeekKey | null;
  /** Månads- och beställarrapporter. */
  month: MonthKey | null;
  periodStart: LocalDate | null;
  periodEnd: LocalDate | null;
  status: ReportStatus;
  version: number;
  dueAt: LocalDateTime | null;
  approvedBy: UserId | null;
  approvedAt: LocalDateTime | null;
  deliveredAt: LocalDateTime | null;
  deliveredTo: UserId[];
  /** Kvittens: när mottagaren själv öppnade rapporten. */
  openedAt: LocalDateTime | null;
  openedBy: UserId | null;
  /** Förfallotiden bygger på ett förslag som inte är fastställt (ATT_FASTSTÄLLA). */
  provisionalDue: boolean;
  pdfPath: string | null;
  /** AI-utkast till sammanfattning (beställarrapport). */
  aiSummaryDraft: string | null;
  /** Avtalsansvarigs sammanfattning (beställarrapport). */
  summary: string | null;
  summaryAiUsed: boolean;
  /** Slutrapportens kvarstående hinder och rekommenderade fortsättning (coachens text). */
  finalText: FinalReportText | null;
  /** Rättelse: föregående version. */
  previousId: string | null;
  /** Rättelse: id för den nya versionen som ännu inte levererats. */
  correctionPending: string | null;
  superseded: boolean;
  supersededAt: LocalDateTime | null;
  supersededBy: string | null;
  correctionReason: string | null;
  correctedBy: UserId | null;
  correctedAt: LocalDateTime | null;
  qualityReviewedBy: UserId | null;
  qualityReviewedAt: LocalDateTime | null;
  snapshot: ReportSnapshot | null;
};

// ================================================================ Puls
export type PulseInvite = {
  id: string;
  caseId: string;
  /** Hash av engångslänkens token (token lagras aldrig i klartext). */
  tokenHash: string | null;
  channel: PulseChannel;
  language: string;
  occasion: PulseInviteOccasion;
  /** När raden skapades (kampanjen: när mejlet lades i kön – skickat är det först när utskicket har status sent). */
  sentAt: LocalDateTime;
  expiresAt: LocalDateTime;
  usedAt: LocalDateTime | null;
};

/** Den äldre enkäten (v1, fem frågor, skala 1–5): trivsel, närmare jobb eller studier, stöd från coachen, prioritet, kontakt. */
export type PulseAnswersV1 = { v?: 1; q1: PulseScore; q2: PulseScore; q3: PulseScore; q4: PulsePriority; q5: "ja" | "nej" };
/**
 * Puls & kvalitetsmätningen (v2, Karims beslut 2026-11-25, som Kammarkollegiets nöjdhetsmätning): helheten, kontakten med
 * coachen, nyttan av aktiviteterna, närmare arbete eller studier (1–max), kontakt (fritexten står i PulseResponse.text).
 * Skalan sparas i svaret (max, satisfiedFrom), så att en senare ändring i avtalet aldrig tolkar om gamla svar.
 */
export type PulseAnswersV2 = { v: 2; max: number; satisfiedFrom: number; q1: number; q2: number; q3: number; q4: number; q5: "ja" | "nej" };
/** Svaren läses bara via pulseAnswerView (src/core/pulse.ts), som tolkar varje svar på sin egen skala. */
export type PulseAnswers = PulseAnswersV1 | PulseAnswersV2;
/** Enskilda svar läses aldrig av coachen – bara aggregat från minNForAggregate svar. */
export type PulseResponse = {
  id: string;
  inviteId: string;
  caseId: string;
  coachId: string | null;
  occasion: PulseInviteOccasion;
  language: string;
  answers: PulseAnswers;
  text: string;
  contactRequested: boolean;
  submittedAt: LocalDateTime;
};

// ================================================================ Bonus, KPI, flaggor, deadlines (SPEC)
/** Coachens avbockning för bonussteg 1: klar och var underlaget finns (kort text, inga personnummer). */
export type BonusChecklist = Partial<Record<BonusChecklistItem, { done: boolean; where: string }>>;

/**
 * Bonusanspråk (§7.17, 0039 – incitamentsmodellen, beslut 2026-11-04). Ett anspråk gäller ett bonussteg (1–5) i ett ärende –
 * högst ett anspråk per steg som räknas (suggested, submitted, approved). Ett avslaget eller återtaget anspråk hindrar inte ett
 * nytt för samma steg. Aldrig belopp på anspråket (amountOre är alltid null, check i 0039) – beloppet räknas på bonusfakturan
 * ur prislistan och taket (src/core/bonus-billing.ts), så att kommunen och coachen aldrig kan läsa ett belopp i raden. Inga
 * underlag som filer (evidencePaths är alltid tom) – intygen skickas till kommunen på annat sätt.
 */
export type BonusClaim = {
  id: string;
  caseId: string;
  contractId: string;
  /** Bonussteget 1–5 (aldrig "nivå"). Null bara i äldre rader före 0039. */
  step: number | null;
  /** Steg 1–2 = progression, steg 3–5 = work. */
  kind: BonusKind;
  status: BonusClaimStatus;
  /** Null bara i äldre rader före 0039. */
  source: BonusSource | null;
  /** Coachens korta kommentar i redovisningsunderlaget (högst 500 tecken, inga personnummer). */
  basis: string;
  /** Alltid tom – inga dokument i Miljonmatch. */
  evidencePaths: string[];
  /** Händelsen som gav förslaget (steg 2 och 3). */
  outcomeEventId: string | null;
  /** Steg 4 och 5: anspråket för steg 3 som de bygger på. */
  followsClaimId: string | null;
  /** Resultatdatum (steg 3–5: dagen arbetet eller studierna började; steg 1–2: dagen steget nåddes). */
  reachedOn: LocalDate | null;
  /** Verifieringens typ ("anställningsavtal", "antagningsbesked" …) och datum – aldrig själva dokumentet. */
  verificationKind: string | null;
  verificationOn: LocalDate | null;
  /** Steg 1: coachens avbockning. Tomt objekt för andra steg. */
  checklist: BonusChecklist;
  /** Det frysta redovisningsunderlaget (BonusSnapshot i src/core/bonus.ts) – sätts när anspråket skickas till kommunen. */
  snapshot: Record<string, unknown> | null;
  createdBy: UserId;
  createdAt: LocalDateTime;
  submittedAt: LocalDateTime | null;
  submittedBy: UserId | null;
  withdrawnBy: UserId | null;
  withdrawnAt: LocalDateTime | null;
  customerDecision: "approved" | "rejected" | null;
  decidedBy: UserId | null;
  decidedAt: LocalDateTime | null;
  /** Kommunens motivering (frivillig i portalen, krävs när Miljonbemanning registrerar ett beslut som kom med mejl). */
  decisionNote: string | null;
  /** Alltid null (0039) – beloppet står bara på bonusfakturan. */
  amountOre: number | null;
  /** Används inte (0039) – fakturaraden pekar på anspråket (invoice_lines.bonusClaimId). */
  invoiceDraftId: string | null;
};

/**
 * Kommunens beslut om ett bonusanspråk (0039) – append-only: en rad per anspråk, ändras och raderas aldrig. En ny rad ändrar
 * anspråket i samma transaktion (triggern bonus_claim_decisions_apply, policy.ts bonusDecisionApply): status, beslut, vem, när
 * och motiveringen – bara när anspråket är skickat och ännu inte beslutat.
 *   via portal  kommunens handläggare beslutar i portalen i eget namn (decidedBy = recordedBy = handläggaren).
 *   via mejl    kommunen skickade beslutet med mejl (CLAUDE.md punkt 10) och samordnaren eller avtalsansvarig registrerar det
 *               i eget namn (recordedBy) med kommunens motivering eller en hänvisning till mejlet (note krävs). decidedBy = null.
 */
export type BonusClaimDecision = {
  id: string;
  claimId: string;
  caseId: string;
  contractId: string;
  decision: "approved" | "rejected";
  /** Motiveringen (högst 1000 tecken, inga personnummer). Krävs när via är mejl. */
  note: string | null;
  via: BonusDecisionVia;
  /** Kommunens handläggare (portalen). Null när beslutet kom med mejl. */
  decidedBy: UserId | null;
  /** Den som registrerade beslutet i Miljonmatch (portalen: handläggaren själv). */
  recordedBy: UserId;
  decidedAt: LocalDateTime;
};

export type KpiSnapshot = {
  id: string;
  contractId: string;
  kpiKey: string;
  window: KpiWindow;
  value: number | null;
  numerator: number;
  denominator: number;
  computedAt: LocalDateTime;
};

/** Flagga. Prototypen räknar fram flaggorna och sparar bara kvittensen (alert_acks); tabellen finns för bakgrundsjobb. */
export type Alert = {
  id: string;
  /** Stabil nyckel, t.ex. "stuck:case-260143:3" – samma som i alert_acks. */
  key: string;
  contractId: string;
  caseId: string | null;
  kind: AlertKind;
  severity: AlertSeverity;
  title: string;
  message: string;
  recipientRoles: Role[];
  createdAt: LocalDateTime;
  acknowledgedBy: UserId | null;
  acknowledgedAt: LocalDateTime | null;
  actionPlan: string | null;
};

/** Kvittens av en flagga med kort åtgärdsplan. */
export type AlertAck = {
  /** = alertKey */
  id: string;
  alertKey: string;
  acknowledgedBy: UserId;
  acknowledgedAt: LocalDateTime;
  actionPlan: string;
};

/** SLA-bevakning. Prototypen räknar fram deadlines; tabellen finns för bakgrundsjobb. */
export type Deadline = {
  id: string;
  contractId: string;
  caseId: string | null;
  reportId: string | null;
  kind: DeadlineKind;
  dueAt: LocalDateTime;
  metAt: LocalDateTime | null;
  status: DeadlineStatus;
};

// ================================================================ Fakturering
export type BillingRun = {
  id: string;
  contractId: string;
  month: MonthKey;
  status: BillingRunStatus;
  createdBy: UserId;
  createdAt: LocalDateTime;
  closedAt: LocalDateTime | null;
  closedBy: UserId | null;
};

/**
 * En faktura (beslut 2026-10-07, synpunkt #13): en per avtal och månad med en rad per ärende (invoice_lines), plus
 * tilläggsfakturor för veckor som tillkommer efter att månadens faktura skapats (src/core/billing.ts). Med
 * billing.invoicePer "case_and_month" en per ärende och månad. Fakturan finns som rad först när ekonomen gjort något med den
 * (referens, godkännande, skapad) – innan dess räknas den fram ur underlaget.
 */
export type InvoiceDraft = {
  /** `inv-${contractId}-${month}-${groupingKey}` (invoiceIdOf i src/core/billing.ts). */
  id: string;
  billingRunId: string | null;
  contractId: string;
  month: MonthKey;
  kind: InvoiceKind;
  /** Ärendet när fakturan gäller ett ärende (invoicePer "case_and_month"), annars null. */
  caseId: string | null;
  /** "avtal" (månadens faktura), "avtal-tillagg-2" … (tilläggsfakturor), eller ärendets id (en faktura per ärende). */
  groupingKey: string;
  /** Kommunens beställarreferens – en per faktura, fylls i av Miljonbemanning (ekonomen) och kontrolleras före fakturan. */
  buyerReference: string | null;
  /**
   * Kommunens inköpsordernummer (99…) om ekonomen har angett det – "" = inget. null = inte angivet: då gäller radernas
   * gemensamma nummer. Aldrig ärendenummer eller andra egna nummer.
   */
  purchaseOrderNumber: string | null;
  /** Faktureringsobjekt: avtalsnumret på månadens faktura; ärendenumret står på varje rad. */
  invoicedObject: string;
  /** Upparbetat och återstående på beställningen inklusive denna faktura (öre). Null = inte beräknat ännu (räknas fram ur underlaget). */
  accruedOre: number | null;
  remainingOre: number | null;
  /** Omfattar även Fortnox-status (fortnox_created, booked, sent, paid, returned) – SPEC fortnox_status. */
  status: InvoiceStatus;
  approvedBy: UserId | null;
  approvedAt: LocalDateTime | null;
  /** Fakturanummer när fakturan skapats manuellt (t.ex. i kommunens fakturaportal). */
  manualInvoiceNo: string | null;
  fortnoxDocumentNumber: string | null;
  /** `${contractId}:${month}:${groupingKey}` (+ ":ny" efter kreditering) – samma faktura skapas aldrig två gånger. */
  fortnoxIdempotencyKey: string | null;
  fortnoxCreatedAt: LocalDateTime | null;
  syncedAt: LocalDateTime | null;
  /**
   * Fakturan skapades utanför appen (i Fortnox) och registrerades i efterhand med sina rader (Karims beslut 2026-12-03, I – oktober och
   * november 2026, 0056). Bara då får en debitering gälla ett anspråk som ännu är ett förslag. Ändras aldrig efter att raden skapats.
   */
  registeredExternally: boolean;
};

/**
 * En fryst fakturarad: skrivs när fakturan skapas (Fortnox eller manuellt) och ändras sedan aldrig (0023: RLS och trigger).
 * id = `${invoiceDraftId}:${caseId}` – en rad per ärende och faktura.
 */
export type InvoiceLine = {
  id: string;
  invoiceDraftId: string;
  caseId: string;
  priceItemId: string;
  quantity: number;
  /** Öre, exkl. moms. */
  unitPriceOre: number;
  vatRate: number;
  /** Radtext: "BOT-26-0042 · v. 1–4 2027" (ärendenumret är faktureringsobjekt – inga namn). */
  description: string;
  /** Veckorna på raden. Tom = äldre rad som täcker ärendets alla veckor i månaden. */
  isoWeeks: WeekKey[];
  zeroAttendanceWeeks: WeekKey[];
  /** Radens anmärkning (Peppol BT-127): upparbetat och återstående på beställningen. Tom = räknas fram. */
  note: string;
  /**
   * Bonusfakturans rad (0039): anspråket som raden fakturerar – en rad per godkänt anspråk, id
   * `${invoiceDraftId}:${caseId}:steg${n}`. Null på periodiska fakturor (en rad per ärende, id `${invoiceDraftId}:${caseId}`).
   */
  bonusClaimId: string | null;
};

/** Godkänd debiterbar vecka utan närvaro (prototypens billingApprovals[mån].zeroWeeks). */
export type BillingWeekApproval = {
  /** `${caseId}:${weekKey}` */
  id: string;
  contractId: string;
  month: MonthKey;
  caseId: string;
  weekKey: WeekKey;
  approvedBy: UserId;
  approvedAt: LocalDateTime;
  note: string;
};

/** Kreditering av en returnerad faktura (prototypens ekoFortnox.credits). */
export type InvoiceCredit = {
  id: string;
  contractId: string;
  month: MonthKey;
  /** Fakturan som krediterades (0023). Null bara för äldre rader som gällde ett ärende. */
  invoiceDraftId: string | null;
  /** Äldre rader (före 0023): ärendet vars faktura krediterades. Null för krediteringar av en faktura. */
  caseId: string | null;
  creditedAt: LocalDateTime;
  creditedBy: UserId;
  buyerReference: string | null;
};

/** Körning mot Fortnox: skapa fakturor eller hämta status (prototypens ekoFortnox.runs och lastSync). */
export type FortnoxRun = {
  id: string;
  contractId: string;
  month: MonthKey;
  kind: "create" | "sync";
  ranAt: LocalDateTime;
  ranBy: UserId;
  created: number;
  /** Hoppades över eftersom de redan var skapade (idempotens). */
  skipped: number;
  notReady: number;
  blocked: number;
  /** Antal fakturor som bytte status vid statushämtning. */
  changed: number;
};

// ================================================================ Integrationer, jobb, AI
export type Integration = {
  id: string;
  kind: IntegrationKind;
  name: string;
  status: IntegrationStatus;
  config: Record<string, unknown>;
  /** Hemligheter krypterade – aldrig i klartext. */
  secretsEnc: string | null;
  tokenExpiresAt: LocalDateTime | null;
};

/** Bakgrundsjobb (tabellen jobs + /api/jobs/run). Manuella körningar i adminvyn har payload.manual = true. */
export type Job = {
  id: string;
  kind: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  attempts: number;
  runAfter: LocalDateTime;
  lastError: string | null;
  createdAt: LocalDateTime;
  createdBy: UserId | null;
  finishedAt: LocalDateTime | null;
  /** När mm.claim_jobs senast hämtade jobbet (för att hitta jobb som fastnat i running). */
  startedAt?: LocalDateTime | null;
};

/** Varje AI-anrop. Aldrig för skyddade ärenden och aldrig utan samtycke. */
export type AiRun = {
  id: string;
  caseId: string | null;
  kind: AiRunKind;
  provider: string;
  model: string;
  inputRef: string | null;
  status: AiRunStatus;
  createdAt: LocalDateTime;
  audioSeconds: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  /** Öre. */
  costOre: number;
  latencyMs: number | null;
  output: unknown;
  evidence: unknown;
  /** Ljudet raderas direkt efter lyckad transkribering. */
  inputDeletedAt: LocalDateTime | null;
};

/** Coachens beslut per AI-förslag. */
export type AiFieldDecision = {
  id: string;
  aiRunId: string | null;
  field: string;
  suggested: unknown;
  final: unknown;
  decision: AiDecision;
  changed: boolean;
  decidedBy: UserId;
  decidedAt: LocalDateTime;
};

/** Samtycke till inspelning och AI. */
export type Consent = {
  id: string;
  personId: string;
  caseId: string;
  kind: ConsentKind;
  /** T.ex. "v1.0 (2026-10-01)". */
  textVersion: string;
  givenAt: LocalDateTime | null;
  declinedAt: LocalDateTime | null;
  informedBy: UserId;
  /** T.ex. "lättläst svenska". */
  language: string | null;
  revokedAt: LocalDateTime | null;
};

// ================================================================ Röstinspelning (SPEC §8, docs/PLAN-ROST.md)
// Ljud raderas direkt efter lyckad transkribering (senast efter 24 h vid fel) – CLAUDE.md punkt 7. Aldrig för skyddade
// personuppgifter (punkt 8). Deltagarens inspelning och kommunens "Tala in" sparar bara text.

/** Deltagarens inspelningslänk (/rost/:token, publik, som pulslänken). Aldrig för skyddade ärenden. */
export type VoiceLink = {
  id: string;
  caseId: string;
  /** SHA-256 (hex) av länkens token – token lagras aldrig i klartext. Null i testdatats exempellänk (demo_tags "vl-demo"). */
  tokenHash: string | null;
  channel: VoiceLinkChannel;
  /** Förvalt språk på sidan (ISO 639-1, ett av avtalets ai.languages). Deltagaren kan byta. */
  language: string;
  sentAt: LocalDateTime;
  /** sentAt + avtalets ai.participantLinkValidDays. */
  expiresAt: LocalDateTime;
  /** När deltagaren skickade in sin inspelning (länken gäller en gång). */
  usedAt: LocalDateTime | null;
  /** Coachen som skickade länken. */
  createdBy: UserId;
};

/**
 * Deltagarens röstmeddelande som text: underlag för coachen (inte en rapport, inte en bedömning). Inget ljud sparas.
 * Kommunen läser dem bara om avtalet säger det (customerVisibility.seesParticipantVoiceNotes) och coachen granskat dem.
 */
export type ParticipantVoiceNote = {
  id: string;
  caseId: string;
  linkId: string;
  /** Språket deltagaren talade (ISO 639-1). */
  language: string;
  /** Texten på svenska (transkriptet, eller översättningen när deltagaren talade ett annat språk). Märks "AI-översättning". */
  textSv: string;
  /** Transkriptet på originalspråket. Null när deltagaren talade svenska (då är textSv originalet). */
  textOriginal: string | null;
  /** Samtyckestextens version som deltagaren godkände i länken, t.ex. "röst-v1.0 (2026-09-30)". */
  consentTextVersion: string;
  consentGivenAt: LocalDateTime;
  status: VoiceNoteStatus;
  createdAt: LocalDateTime;
  reviewedBy: UserId | null;
  reviewedAt: LocalDateTime | null;
  /** AI-körningen (transkribering + översättning). Null i testdatat. */
  aiRunId: string | null;
};

/**
 * Ljudfil i privat lagring (Supabase Storage, bucket "ljud", Stockholm). Skapas och ändras bara av systemet via ctx.audio
 * (service role) – användare läser bara läget. Sökvägen innehåller bara id:n, aldrig personuppgifter.
 */
export type AudioUpload = {
  id: string;
  /** Ärendet (coachens avstämning, deltagarens inspelning, kommunens meddelande). Null för "Tala in" i en ny beställning. */
  caseId: string | null;
  /** Den som spelade in: profiles.id, eller "deltagare" för deltagarens länk. */
  ownerId: UserId;
  purpose: AudioPurpose;
  /** Sökväg i bucketen, t.ex. "checkin/aud-….webm". */
  storagePath: string;
  /** Grundtypen utan parametrar, t.ex. "audio/webm". */
  mimeType: string;
  bytes: number | null;
  /** Längd i hela sekunder. */
  durationSec: number | null;
  status: AudioUploadStatus;
  createdAt: LocalDateTime;
  /** När ljudet raderades ur lagringen. */
  deletedAt: LocalDateTime | null;
};

// ================================================================ Fria anteckningar i deltagarkortet (0019, rapporter steg 2)
// Anteckningar som MB skriver i ärendet (SPEC §7.18). De kommer bara in i månadsrapporten genom att coachen lägger in dem i
// månadsbedömningens sammanfattning och godkänner den – aldrig av sig själva. Aldrig i loggar, utskick eller export. Underlag
// till AI-utkastet för månadsbedömningen bara med deltagarens samtycke till AI, personnummer tvättade och utan författare
// (Karims beslut 4, 2026-10-09 – draftNotes i src/features/_shared/ai-port.ts); coachen bedömer och godkänner.
// Kommunen läser dem aldrig (inte heller när avtalet har customerVisibility.seesCoachNotes). Ingen hård radering: en
// borttagen anteckning får removedAt och removedBy och visas inte längre (bara för författaren, när någon annan tog bort den).
export const CASE_NOTE_KINDS = ["conversation", "customer_contact", "practical", "other"] as const;
export type CaseNoteKind = (typeof CASE_NOTE_KINDS)[number];
/** full = de med full åtkomst till ärendet (huvudcoach, samordnare, avtalsansvarig, chef, systemadministratör) · team = även teamet. */
export const CASE_NOTE_AUDIENCES = ["full", "team"] as const;
export type CaseNoteAudience = (typeof CASE_NOTE_AUDIENCES)[number];
/** Högsta längd på en anteckning (tecken). Samma gräns som kontrollen i 0019. */
export const CASE_NOTE_MAX = 2000;

export type CaseNote = {
  id: string;
  contractId: string;
  caseId: string;
  authorId: UserId;
  /** Dagen anteckningen gäller (förval i dag). */
  occurredOn: LocalDate;
  kind: CaseNoteKind;
  audience: CaseNoteAudience;
  /** 1–2000 tecken. Aldrig i loggar, utskick eller export. Till AI bara som underlag för månadsutkastet (se ovan). */
  body: string;
  createdAt: LocalDateTime;
  /** Senaste ändringen av texten (bara författaren ändrar). */
  updatedAt: LocalDateTime | null;
  /** Borttagen (dold) – raden finns kvar tills den gallras. */
  removedAt: LocalDateTime | null;
  /** Vem som tog bort den: författaren, eller samordnare/avtalsansvarig i avtalet (beslut 2026-10-01). */
  removedBy: UserId | null;
};

// ================================================================ Sparade rapporter i rapportbyggaren (0021, rapporter steg 4)
// Miljonbemanning bygger rapporter av de levererade rapporternas frysta fakta och sparar definitionen (SPEC §7.11 k). En sparad
// rapport visas för ägaren (private) eller för samordnare, avtalsansvarig och chef i avtalet (mb). Delning med kommunens chef
// (customer) är borttagen med rollen (beslut 2026-10-07, 0026). Bara ägaren ändrar titel och definition; avtalsansvarig ändrar
// delningen och arkiverar. Rader raderas aldrig – de arkiveras. Definitionen innehåller aldrig personuppgifter, och titeln
// står aldrig i filnamn eller logg.
export const SAVED_REPORT_VISIBILITIES = ["private", "mb"] as const;
export type SavedReportVisibility = (typeof SAVED_REPORT_VISIBILITIES)[number];

export type SavedReport = {
  id: string;
  contractId: string;
  /** Den som skapade raden (profiles.id). Ändras aldrig. */
  ownerId: UserId;
  /** 3–80 tecken. Inga personnummer eller ärendenummer (kontrolleras av hanteraren). */
  title: string;
  /** Mallen rapporten började i (en nyckel i koden, TEMPLATES) – sätts när raden skapas. */
  templateKey: string | null;
  /**
   * Definitionen – ett jsonb-objekt med v = 1 (kontrollen i 0021). Innehållet valideras med zod i hanteraren
   * (ReportDefinitionSchema i src/features/rapporter/builder/definition.ts) – en äldre definition kan vara ogiltig.
   */
  definition: Record<string, unknown>;
  visibility: SavedReportVisibility;
  createdAt: LocalDateTime;
  /** Senaste ändringen av titel eller definition (bara ägaren). */
  updatedAt: LocalDateTime | null;
  updatedBy: UserId | null;
  /** Senaste ändringen av delningen. Satt när rapporten inte är privat. */
  sharedAt: LocalDateTime | null;
  sharedBy: UserId | null;
  /** Arkiverad – visas inte i listorna, och kommunen ser den inte. */
  archivedAt: LocalDateTime | null;
  archivedBy: UserId | null;
};

// ================================================================ Kommunikation och logg
/** Säkra meddelanden per ärende. */
export type Message = {
  id: string;
  caseId: string;
  senderId: UserId;
  body: string;
  createdAt: LocalDateTime;
  readBy: UserId[];
  readAt: LocalDateTime | null;
  /** meeting_request = kallelse till uppföljningsmöte (AFK 7.8). */
  kind: "meeting_request" | null;
};

/** Revisionslogg – append-only. Inga personuppgifter i details (bara id:n). */
export type AuditLogEntry = {
  id: string;
  occurredAt: LocalDateTime;
  /** profiles.id eller "system". */
  actorId: UserId | null;
  action: string;
  entity: string;
  entityId: string | null;
  contractId: string | null;
  details: Record<string, unknown>;
};

export type Holiday = {
  /** = date */
  id: string;
  date: LocalDate;
  name: string;
};

/** Utskick (e-post, SMS, brev, utringning). Innehåller aldrig personuppgifter – bara ärendenummer och "logga in för att läsa". */
export type OutboundMessage = {
  id: string;
  createdAt: LocalDateTime;
  channel: OutboundChannel;
  /**
   * Mottagarens adress eller en beskrivning. Deltagare alltid som beskrivning ("deltagare (SMS)", PARTICIPANT_TO i
   * src/features/_shared/messaging-port.ts) – numret eller adressen slås upp via ärendet när utskicket skickas.
   */
  to: string;
  template: string;
  subject: string | null;
  body: string;
  caseId: string | null;
  status: OutboundStatus;
  sentAt: LocalDateTime | null;
  /** Varför utskicket stoppades, misslyckades eller skickades om (t.ex. "redirected" i testmiljön). Aldrig adresser eller personuppgifter. */
  statusReason?: string | null;
  /** Leverantörens id för utskicket (Resend för e-post, 46elks för SMS och samtal). */
  providerMessageId?: string | null;
  /**
   * Vem som markerade ett SMS som skickat för hand (status sent_manually, profiles.id – 0042). Null för utskick som servern
   * skickar. Aldrig deltagarens nummer eller adress.
   */
  sentBy?: string | null;
};

/** Personlig notis i appen. Exakt en mottagare – ingen ser andras notiser. */
export type UserNotification = {
  id: string;
  recipientId: UserId;
  kind: UserNotificationKind;
  caseId: string | null;
  createdAt: LocalDateTime;
  channels: AppNotifyChannel[];
  title: string;
  body: string;
  /** Texten i e-postnotisen (utan personuppgifter). */
  emailBody: string;
};

/** Läst-markering för notiser – både sparade (user_notifications.id) och beräknade (t.ex. "nprog:case-1:2027-W04"). */
export type NotificationRead = {
  /** `${userId}:${notificationKey}` */
  id: string;
  userId: UserId;
  notificationKey: string;
  readAt: LocalDateTime;
};

/** Uppgift till en roll (eller en namngiven kommunanvändare via toId). */
export type Task = {
  id: string;
  toRole: Role;
  toId: UserId | null;
  fromId: UserId;
  createdAt: LocalDateTime;
  status: TaskStatus;
  kind: TaskKind | null;
  caseIds: string[];
  text: string;
  deviationId: string | null;
  emailId: string | null;
  responseId: string | null;
  month: MonthKey | null;
  doneAt: LocalDateTime | null;
  doneBy: UserId | null;
  doneNote: string | null;
};

/** Miljonbemannings interna regler (en rad per organisation). */
export type OrgSettingsRow = {
  id: string;
  organizationId: string;
  /** Validerad med OrgSettingsSchema (src/core/config.ts). */
  settings: OrgSettings;
  updatedAt: LocalDateTime | null;
  updatedBy: UserId | null;
};

/** När en kommunanvändare senast öppnade ärendet i portalen (händelser före räknas som lästa på startsidan). */
export type CaseSeen = {
  /** `${userId}:${caseId}` */
  id: string;
  userId: UserId;
  caseId: string;
  seenAt: LocalDateTime;
};

/** Sparad version av en mall för e-post/SMS (grundtexterna finns i koden). Stoppas om texten innehåller personuppgifter. */
export type TemplateVersion = {
  id: string;
  templateKey: string;
  version: number;
  subject: string;
  body: string;
  savedAt: LocalDateTime;
  savedBy: UserId;
  note: string;
};

/** Månatlig loggkontroll (stickprov) av chef/controller, SPEC §10. */
export type LogCheck = {
  id: string;
  month: MonthKey;
  items: { logId: string; verdict: "ok" | "avvikelse" }[];
  note: string;
  signedBy: UserId;
  signedAt: LocalDateTime;
};

/**
 * BARA TESTDATA. Namngivna rader i testdatat som scenarier och demoförklaringar pekar på:
 * prototypens S.script (tagg -> ärende-id, t.ex. "nadia"), c.tags (t.ex. "prelim2", "ny-i-demo"), ci.tags ("ai-draft"),
 * S.meta.w4MissingActivityIds, pulslänken pi-demo och röstinspelningens exempel (vl-demo, pvn-nadia, pvn-yusuf).
 * Finns inte i produktionsdatabasen.
 */
export type DemoTag = {
  /** = tag */
  id: string;
  tag: string;
  /** Tabellen raderna finns i, t.ex. "cases", "activities", "check_ins", "pulse_invites". */
  entity: TableName;
  entityIds: string[];
};

// ================================================================ Synpunkter i testmiljön (0017, beslut 2026-10-01)
// "Lämna synpunkt" i testmiljöns verktygsfält. Samma modell som prototypens feedback (src/demo/feedback-store.ts).
// Bara inloggade testare i testmiljön läser och skriver (RLS: mm.auth_is_tester(); policy.ts: Actor.testerId).
// Synpunkterna hör inte till testdatat: "Läs in testdata på nytt" och seeden tömmer dem aldrig.
export const FEEDBACK_TYPES = ["fel", "forbattring", "fraga", "bra"] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];
export const FEEDBACK_PRIORITIES = ["maste", "bor", "kan"] as const;
export type FeedbackPriority = (typeof FEEDBACK_PRIORITIES)[number];
export const FEEDBACK_STATUSES = ["ny", "diskutera", "andras", "klar", "avfardad"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

/** En synpunkt från en testare. */
export type Feedback = {
  id: string;
  type: FeedbackType;
  priority: FeedbackPriority;
  /** Testarens text (högst 4 000 tecken). Loggas aldrig. */
  text: string;
  status: FeedbackStatus;
  /** Rollen testaren agerade som när synpunkten lämnades (testpersonens roll). */
  role: Role;
  /** Sidan: bara sökväg och id:n – aldrig namn, personnummer eller fritext (sanitizeFeedbackPath). Null = hela Miljonmatch. */
  path: string | null;
  /** Skärmens titel ur rutt-tabellen, t.ex. "Deltagarkort". Null = hela Miljonmatch. */
  viewTitle: string | null;
  /** ctx.now() – testtid i testmiljön. */
  createdAt: LocalDateTime;
  /** Testarens egen profil (inte testpersonen). */
  authorId: UserId;
  statusChangedAt: LocalDateTime | null;
  statusChangedBy: UserId | null;
  /**
   * Riktig tid när synpunkten sparades. Sätts alltid av databasen (triggern i 0017) – hanteraren skickar null. Testklockan
   * (createdAt) börjar om när testdatat läses in på nytt, men synpunkterna finns kvar; listan sorteras därför på den här
   * tiden. Null i minnesläget.
   */
  submittedAt: LocalDateTime | null;
};

/** Svar på en synpunkt. */
export type FeedbackReply = {
  id: string;
  feedbackId: string;
  text: string;
  createdAt: LocalDateTime;
  /** Testarens egen profil. */
  authorId: UserId;
  /** Riktig tid när svaret sparades – sätts av databasen (som Feedback.submittedAt). Null i minnesläget. */
  submittedAt: LocalDateTime | null;
};

// ================================================================ Bilagor till beställningen (0024, beslut 2026-10-07) och deltagarfiler (0037)
/**
 * En fil som kommunens handläggare (eller Miljonbemanning) bifogat beställningen, t.ex. en kartläggning (kind order), eller en
 * fil som Miljonbemanning laddat upp på deltagarkortet, t.ex. deltagarens CV (kind participant – aldrig synlig för kommunen,
 * Karims beslut 2026-10-29). Innehållet ligger i den privata bucketen "bilagor" (Supabase Storage, Stockholm) – raden är
 * spåret. Filnamnet visas bara i appen: sökvägen har bara avtal och id, och revisionsloggen får aldrig filnamnet. Raderna
 * skrivs bara av systemet (ctx.attachments).
 */
export type CaseAttachment = {
  id: string;
  contractId: string;
  /** order = bilaga till beställningen, participant = fil på deltagarkortet (bara Miljonbemanning). */
  kind: AttachmentKind;
  /** Deltagarfilens typ (CV, personligt brev, betyg och intyg, övrigt). Null för beställningens bilagor. */
  category: ParticipantFileCategory | null;
  /** Ärendet, eller null tills beställningen har skickats (uppladdningen görs medan formuläret fylls i). */
  caseId: string | null;
  /** Den som laddade upp (profiles.id). */
  uploadedBy: UserId;
  /** Filnamnet som det visas i appen (1–200 tecken). Aldrig i sökvägar, URL:er eller loggar. */
  fileName: string;
  mimeType: string;
  bytes: number;
  /** Sökvägen i bucketen: "<avtal>/<id>.<ändelse>". */
  storagePath: string;
  status: AttachmentStatus;
  createdAt: LocalDateTime;
  linkedAt: LocalDateTime | null;
  /** Borttagen av en användare (raderas samtidigt). */
  removedAt: LocalDateTime | null;
  removedBy: UserId | null;
  deletedAt: LocalDateTime | null;
  deleteReason: AttachmentDeleteReason | null;
};

// ================================================================ Grupper, nivåer och taggar (0031, coachmötet 2026-10-09)
// Miljonbemannings interna arbetsverktyg (Karims beslut 3, 2026-10-09): en människa (Adam i kartläggningen, coacherna,
// samordnaren) placerar deltagaren på en nivå, i grupper och med taggar – aldrig AI. Allt är internt: kommunen och ekonomen
// ser det aldrig, och det kommer aldrig med i rapporter, resultatfilen, exporter, fakturor eller underlaget till AI.
// Inget raderas: en gruppering arkiveras, ett medlemskap får removedAt.
export const GROUPING_KINDS = ["level", "group", "tag"] as const;
/** level = nivå 1–5 (högst en per ärende) · group = grupp som MB skapar fritt · tag = tagg i en kategori (högst en per kategori och ärende). */
export type GroupingKind = (typeof GROUPING_KINDS)[number];
/** Längsta namn och beskrivning (samma gränser som kontrollerna i 0031). */
export const GROUPING_NAME_MAX = 80;
export const GROUPING_DESCRIPTION_MAX = 300;
export const GROUPING_CATEGORY_MAX = 60;

/** En nivå, grupp eller tagg i ett avtal. */
export type Grouping = {
  id: string;
  contractId: string;
  kind: GroupingKind;
  /** Taggens kategori, t.ex. "Vill arbeta". Bara taggar har kategori. Ändras aldrig (medlemskapens slot bygger på den). */
  category: string | null;
  /** 1–80 tecken. Namnen väljer MB själva – neutrala ord om stödbehovet, aldrig omdömen om personen. */
  name: string;
  /** 0–300 tecken ("" när ingen beskrivning finns). */
  description: string;
  /** Ordningen i listor och val (nivåerna 1–5). */
  sortOrder: number;
  createdAt: LocalDateTime;
  /** Null för standardvärdena som migrationen lade in. */
  createdBy: UserId | null;
  updatedAt: LocalDateTime | null;
  updatedBy: UserId | null;
  /** Arkiverad – kan inte väljas för fler deltagare; befintliga medlemskap ligger kvar. */
  archivedAt: LocalDateTime | null;
  archivedBy: UserId | null;
};

/** En deltagares (ärendets) plats på en nivå, i en grupp eller med en tagg. */
export type GroupingMember = {
  id: string;
  contractId: string;
  caseId: string;
  groupingId: string;
  /** Samma som grupperingens typ (denormaliserad, så att databasens unika index kan bygga på den). */
  kind: GroupingKind;
  /**
   * Platsen som högst ett aktivt medlemskap per ärende får ha: "level" för nivån, "tag:<kategori>" för en tagg, null för
   * grupper (en deltagare kan vara med i flera grupper). Partiellt unikt index (case_id, slot) där removed_at är null (0031).
   */
  slot: string | null;
  addedAt: LocalDateTime;
  addedBy: UserId;
  /** Borttagen ur nivån, gruppen eller taggen – raden finns kvar. */
  removedAt: LocalDateTime | null;
  removedBy: UserId | null;
};

// ================================================================ Byt yrkesområde (0036, Karims beslut 2026-10-22)
/**
 * Huvudcoachen (och samordnare, avtalsansvarig) byter deltagarens yrkesområde (avtalsområde A–L) med en kort motivering.
 * Motiveringen är en vanlig anteckning i deltagarkortet (case_notes, noteId) – raden här har bara koder, id:n, tider och
 * yrkesspåren (ingen fritext), så att ekonomen kan läsa den för faktureringen. Grupp och inbjudningar ändras direkt; fakturan
 * och kommunens rapporter räknas på det nya yrkesområdet från och med effectiveMonth (areaForMonth i src/core/area-changes.ts) –
 * bytesmånaden eller månaden efter enligt avtalets billing.areaChangeFrom (Karims beslut 2026-12-02: bytesmånaden, 0049).
 * En ny rad ändrar ärendet i samma steg (yrkesområdet, yrkesspåret och alternativet – triggern case_area_changes_apply, 0036;
 * policy.ts afterInsert): bytet och ärendet skrivs alltid tillsammans. Ändras och raderas aldrig av användare. Kommunen läser
 * den aldrig.
 */
export type CaseAreaChange = {
  id: string;
  contractId: string;
  caseId: string;
  fromArea: AreaCode;
  toArea: AreaCode;
  /** 'YYYY-MM': från den månaden faktureras det nya yrkesområdet – avtalets regel (billing.areaChangeFrom; bytesmånaden). */
  effectiveMonth: MonthKey;
  changedBy: UserId;
  changedAt: LocalDateTime;
  /** Anteckningen med motiveringen (case_notes.id) – en ny anteckning av den som byter, en per byte. */
  noteId: string;
  /**
   * Bytets nummer i ärendet: 1, 2, 3 … i tur och ordning (unikt per ärende). Ordningen för faktureringen (areaForMonth) – två
   * byten samma minut har samma changedAt, men aldrig samma nummer. Ett nytt byte utgår från det förra bytets nya yrkesområde.
   */
  seq: number;
  /** Ärendets yrkesspår före bytet – rapporterna för månaderna före bytet visar det (trackForMonth). */
  fromTrack: string;
  /** Yrkesspåret i det nya yrkesområdet ('' = väljs i kartläggningen). */
  toTrack: string;
  /** Ärendets alternativa yrkesområde före bytet (det tas bort när det blir det nya – secondaryAreaForMonth). */
  fromSecondaryArea: AreaCode | null;
};

// ================================================================ Ändra startdatum (0038, Karims beslut 2026-10-29)
/**
 * Huvudcoachen (och samordnare, avtalsansvarig) ändrar startdatumet i en pågående eller pausad insats med en kort motivering.
 * Motiveringen är en anteckning i deltagarkortet (case_notes, noteId) – raden här har bara datum, id:n och tid (ingen fritext).
 * En ny rad ändrar ärendets startdatum i samma steg (triggern case_start_changes_apply, 0038; policy.ts afterInsert): ändringen
 * och ärendet skrivs alltid tillsammans, och bara när ärendet fortfarande har det gamla startdatumet, det nya ligger mellan
 * första mötet och planerat slut, ingen av månaderna emellan är fakturerad eller godkänd och inget tillfälle före det nya
 * datumet har närvaro som en människa registrerat (src/core/start-date.ts). Ändras och raderas aldrig av användare. Kommunen
 * och ekonomen läser den aldrig.
 */
export type CaseStartChange = {
  id: string;
  contractId: string;
  caseId: string;
  /** Startdatumet före ändringen. */
  fromDate: LocalDate;
  /** Det nya startdatumet. */
  toDate: LocalDate;
  changedBy: UserId;
  changedAt: LocalDateTime;
  /** Anteckningen med motiveringen (case_notes.id) – en ny anteckning av den som ändrar, en per ändring. */
  noteId: string;
  /** Ändringens nummer i ärendet: 1, 2, 3 … i tur och ordning (unikt per ärende). */
  seq: number;
};

// ================================================================ Deltagaren kom inte till första mötet (0040, Karims beslut 2026-11-09)
/** Slaget: uteblev utan att meddela, eller giltig frånvaro (orsaken krävs). */
export const FIRST_MEETING_NO_SHOW_KINDS = ["uteblev", "giltig"] as const;
export type FirstMeetingNoShowKind = (typeof FIRST_MEETING_NO_SHOW_KINDS)[number];
/**
 * Deltagaren kom inte till första mötet (ett bekräftat ärende där insatsen inte har startat). Internt: kommunen får inget besked
 * och läser aldrig raden, och den räknas aldrig som närvaro – inga tillfällen och ingen närvaro skapas, och ingen närvarograd,
 * rapport, resultatfil, export, faktura, bonus, automatisk närvaro eller spärr för Ändra startdatum läser den. En rad per ärende
 * och möte (meetingAt = ärendets firstMeetingAt när raden registrerades). Append-only för alla roller (0040; policy.ts guard).
 * Läses av Miljonbemanning med åtkomst full eller team – aldrig kommunen eller ekonomen. Skapas av den som arbetar i ärendet.
 */
export type FirstMeetingNoShow = {
  id: string;
  caseId: string;
  contractId: string;
  /** Första mötet som deltagaren inte kom till (ärendets firstMeetingAt). */
  meetingAt: LocalDateTime;
  kind: FirstMeetingNoShowKind;
  /** Orsaken – krävs vid giltig frånvaro (inte bara blanksteg), frivillig annars. Högst 300 tecken, inga personnummer. */
  reason: string | null;
  registeredBy: UserId;
  registeredAt: LocalDateTime;
};

// ================================================================ Delmål för progressionerna (0043, Karims beslut 2026-11-11)
/**
 * Ett delmål i avtalets katalog: ett konkret steg inom ett progressionsområde ("Har ett uppdaterat CV"), med de punkter i
 * incitamentsmodellens steg 1–2 som det räknas mot. Avtalsansvarig och systemadministratören ändrar listan i appen (därför en
 * tabell, inte avtalskonfigurationen). Ett delmål tas aldrig bort – det inaktiveras (active false) och kan inte väljas igen, men
 * det som redan står på tillfällen och i ärenden ligger kvar. Läses av Miljonbemanning i avtalet utom ekonomen – aldrig kommunen.
 */
export type ProgressGoal = {
  id: string;
  contractId: string;
  /** Progressionsområdet (avtalets progression.areas, t.ex. digital_sjalvstandighet). */
  areaKey: string;
  /** 1–120 tecken. */
  label: string;
  /** Ordningen inom området (lägst först). */
  sortOrder: number;
  active: boolean;
  /** Punkterna i steg 1–2 som delmålet räknas mot (STEP_ITEMS). Tom = räknas inte mot något steg. */
  stepItems: StepItem[];
  createdBy: UserId;
  createdAt: LocalDateTime;
  updatedBy: UserId | null;
  updatedAt: LocalDateTime | null;
};

/**
 * Ett delmåls läge i ett ärende (0043): en rad per ärende och delmål. Ingen rad = Inte påbörjat. Tränar sätts automatiskt
 * (source auto, setBy "system") när närvaro registreras på ett tillfälle som tränar delmålet – aldrig över Uppnått. Uppnått sätts
 * bara av en människa (coach, samordnare, avtalsansvarig), aldrig av AI, med datum och frivilligt underlag (ett tillfälle, en
 * mötesrapport eller en anteckning i ärendet). Ångra: tillbaka till Tränar eller bort (raden tas bort). Alla ändringar loggas.
 * Läses av Miljonbemanning med full- eller teamåtkomst – aldrig kommunen eller ekonomen. Ett uppnått delmål är ingen nivå i
 * månadsbedömningen – coachen väljer nivån själv.
 */
export type CaseProgressGoal = {
  id: string;
  caseId: string;
  contractId: string;
  goalId: string;
  status: ProgressGoalStatus;
  source: ProgressGoalSource;
  /** Dagen delmålet uppnåddes (bara Uppnått). */
  achievedOn: LocalDate | null;
  evidenceKind: ProgressEvidenceKind | null;
  evidenceId: string | null;
  setBy: UserId;
  setAt: LocalDateTime;
};

/**
 * Delmålen som deltagarens eget tillfälle tränar (0043, Karims beslut 2026-11-11): en rad per tillfälle, id = tillfällets id
 * (activities.id; tas tillfället bort försvinner raden med det i databasen). Ligger i en egen tabell och inte på activities, eftersom
 * ekonomen läser tillfällena (kommunen inte sedan 0044) – raden läses bara med full- eller teamåtkomst till ärendet. Bara tillfällen utanför
 * gruppaktiviteter: i en gruppaktivitet står delmålen på aktiviteten (group_activities.progressGoalIds). Ingen rad = inga delmål.
 */
export type ActivityProgressGoal = {
  id: string;
  caseId: string;
  /** Id:n i progress_goals i ärendets avtal, högst PROGRESS_GOAL_TAGS_MAX. */
  goalIds: string[];
  updatedBy: UserId;
  updatedAt: LocalDateTime;
};

// ================================================================ Tabellerna
export type Tables = {
  organizations: Organization;
  contracts: Contract;
  contract_areas: ContractArea;
  price_items: PriceItem;
  profiles: Profile;
  memberships: Membership;
  role_choices: RoleChoice;
  buyer_references: BuyerReference;
  persons: Person;
  cases: Case;
  case_status_history: CaseStatusHistory;
  case_counters: CaseCounter;
  case_team: CaseTeamMember;
  inbound_emails: InboundEmail;
  intake_assessments: IntakeAssessment;
  group_activity_series: GroupActivitySeries;
  group_activities: GroupActivity;
  group_goal_results: GroupGoalResult;
  activities: Activity;
  attendance: Attendance;
  check_ins: CheckIn;
  monthly_assessments: MonthlyAssessment;
  monthly_plans: MonthlyPlan;
  outcome_events: OutcomeEvent;
  deviations: Deviation;
  contract_deviations: ContractDeviation;
  employers: Employer;
  placements: Placement;
  reports: Report;
  pulse_invites: PulseInvite;
  pulse_responses: PulseResponse;
  bonus_claims: BonusClaim;
  bonus_claim_decisions: BonusClaimDecision;
  kpi_snapshots: KpiSnapshot;
  alerts: Alert;
  alert_acks: AlertAck;
  deadlines: Deadline;
  billing_runs: BillingRun;
  invoice_drafts: InvoiceDraft;
  invoice_lines: InvoiceLine;
  billing_week_approvals: BillingWeekApproval;
  invoice_credits: InvoiceCredit;
  fortnox_runs: FortnoxRun;
  integrations: Integration;
  jobs: Job;
  ai_runs: AiRun;
  ai_field_decisions: AiFieldDecision;
  consents: Consent;
  messages: Message;
  audit_log: AuditLogEntry;
  holidays: Holiday;
  outbound_messages: OutboundMessage;
  user_notifications: UserNotification;
  notification_reads: NotificationRead;
  tasks: Task;
  org_settings: OrgSettingsRow;
  case_seen: CaseSeen;
  template_versions: TemplateVersion;
  log_checks: LogCheck;
  demo_tags: DemoTag;
  voice_links: VoiceLink;
  participant_voice_notes: ParticipantVoiceNote;
  audio_uploads: AudioUpload;
  feedback: Feedback;
  feedback_replies: FeedbackReply;
  case_notes: CaseNote;
  saved_reports: SavedReport;
  case_attachments: CaseAttachment;
  groupings: Grouping;
  grouping_members: GroupingMember;
  case_area_changes: CaseAreaChange;
  case_start_changes: CaseStartChange;
  first_meeting_no_shows: FirstMeetingNoShow;
  progress_goals: ProgressGoal;
  case_progress_goals: CaseProgressGoal;
  activity_progress_goals: ActivityProgressGoal;
};
export type TableName = keyof Tables & string;
export type AppRepo = Repo<Tables>;
/** Hela datat (eller en delmängd via Pick<Db, …>) – indata till domänfunktionerna i src/core. */
export type Db = { [N in TableName]: Tables[N][] };

/** Alla tabellnamn i migrationsordning (docs/PLAN-FAS1.md). */
export const TABLE_NAMES = [
  "holidays", "organizations", "contracts", "contract_areas", "price_items",
  "profiles", "memberships", "role_choices",
  "persons", "cases", "case_status_history", "case_counters", "case_team", "buyer_references",
  "inbound_emails",
  // Grupperingarna före gruppaktiviteterna: group_activities.audience_level_id pekar på en nivå (0035).
  "groupings", "grouping_members",
  // Delmålen före tillfällena: progress_goal_ids på group_activities och group_activity_series prövas mot katalogen (0043).
  "progress_goals",
  "intake_assessments", "group_activity_series", "group_activities", "activities", "attendance", "check_ins", "monthly_assessments", "monthly_plans", "outcome_events", "deviations", "consents", "employers", "placements",
  "reports", "messages", "user_notifications", "notification_reads", "tasks", "outbound_messages", "case_seen",
  "contract_deviations", "alerts", "alert_acks", "deadlines", "kpi_snapshots", "pulse_invites", "pulse_responses", "bonus_claims",
  "billing_runs", "invoice_drafts", "invoice_lines", "billing_week_approvals", "invoice_credits", "fortnox_runs", "integrations",
  "jobs", "ai_runs", "ai_field_decisions", "audit_log", "org_settings", "template_versions", "log_checks",
  "demo_tags",
  "voice_links", "participant_voice_notes", "audio_uploads",
  "feedback", "feedback_replies",
  "case_notes",
  "saved_reports",
  "case_attachments",
  "group_goal_results",
  "case_area_changes",
  "case_start_changes",
  "bonus_claim_decisions",
  "first_meeting_no_shows",
  "case_progress_goals",
  // Efter tillfällena (id = activities.id).
  "activity_progress_goals",
] as const satisfies readonly TableName[];
// Kompileringskontroll: TABLE_NAMES innehåller varje tabell.
type MissingTables = Exclude<TableName, (typeof TABLE_NAMES)[number]>;
const allTablesListed: [MissingTables] extends [never] ? true : MissingTables = true;
void allTablesListed;

/** Tomt dataset med alla tabeller (t.ex. för seed och tester). */
export function emptyDb(): Db {
  return Object.fromEntries(TABLE_NAMES.map((n) => [n, []])) as unknown as Db;
}

/**
 * Tabeller där inloggade inte får läsa alla kolumner direkt i tabellen (resten läses via en vy: cases_public och
 * bonus_claims_public) – och kolumnerna de får läsa utöver id. En villkorad ändring (Table.updateIf) genom användarens repo
 * blir i Postgres "update … where id = ? and <villkor>", och Postgres kräver läsrätt på varje kolumn i villkoret: ett villkor på
 * en annan kolumn nekas med 42501 för alla roller – utan att minnesläget märker något. Därför:
 *   - minneslägets körning (memory-runtime.ts) och SupabaseRepo (userRepo) stoppar ett villkor på en kolumn utanför listan
 *     (FilterColumnError) – varje hanterartest prövar alltså sina villkor;
 *   - listan prövas mot databasens rättigheter i src/data/supabase/villkorade-andringar.test.ts (samma tabeller, samma kolumner).
 * cases: id (0013) och status (0041 – arenden.caseAccept och arenden.caseStart). bonus_claims: 0039.
 */
export const USER_FILTER_COLUMNS: { readonly [N in TableName]?: readonly (keyof Tables[N] & string)[] } = {
  cases: ["status"],
  bonus_claims: ["caseId", "contractId", "step", "status"],
};

/**
 * Unika nycklar utöver id – samma som databasens unika index, så att minnesläget stoppar samma dubbletter (UniqueError,
 * src/data/memory.ts): en närvarorad per tillfälle (0022, två samtidiga registreringar), ett pulssvar per länk (0016).
 */
export const UNIQUE_KEYS: { [N in TableName]?: readonly UniqueKey<Tables[N]>[] } = {
  attendance: ["activityId"],
  // En rad per deltagare och gruppaktivitet (0030, activities_group_activity_case_key – bara rader med group_activity_id).
  activities: [{ fields: ["groupActivityId", "caseId"] }],
  // Ett tillfälle per återkommande aktivitet och starttid (0035, group_activities_series_starts_key – bara rader med series_id).
  group_activities: [{ fields: ["seriesId", "startsAt"] }, { fields: ["seriesId", "seriesSlot"] }],
  // Ett val per deltagare och gruppmål (0033, group_goal_results_activity_case_key).
  group_goal_results: [{ fields: ["groupActivityId", "caseId"] }],
  pulse_responses: ["inviteId"],
  // Samma faktura skapas aldrig två gånger i Fortnox (0008, invoice_drafts_fortnox_idempotency_key).
  invoice_drafts: ["fortnoxIdempotencyKey"],
  // En vald roll per användare (0027).
  role_choices: ["userId"],
  // Grupper, nivåer och taggar (0031): högst en aktiv nivå och högst ett aktivt värde per taggkategori per ärende
  // (grouping_members_one_per_slot), och samma gruppering bara en gång per ärende (grouping_members_active_once).
  grouping_members: [
    { fields: ["caseId", "slot"], whenNull: ["removedAt"] },
    { fields: ["caseId", "groupingId"], whenNull: ["removedAt"] },
  ],
  // Bytena av yrkesområde numreras i tur och ordning per ärende (0036, case_area_changes_case_seq_key): två samtidiga byten kan
  // aldrig få samma nummer. En anteckning är motivering till högst ett byte (case_area_changes_note_id_key).
  case_area_changes: [{ fields: ["caseId", "seq"] }, "noteId"],
  // Ändringarna av startdatum numreras på samma sätt (0038, case_start_changes_case_seq_key), och en anteckning är motivering
  // till högst en ändring (case_start_changes_note_id_key).
  case_start_changes: [{ fields: ["caseId", "seq"] }, "noteId"],
  // Högst ett anspråk som räknas per ärende och bonussteg (0039, bonus_claims_case_step_active_key – bara suggested, submitted och
  // approved). Ett avslaget eller återtaget anspråk hindrar inte ett nytt.
  bonus_claims: [{ fields: ["caseId", "step"], whenIn: { field: "status", values: BONUS_ACTIVE_STATUSES } }],
  // Ett beslut per anspråk (0039, bonus_claim_decisions_claim_id_key).
  bonus_claim_decisions: ["claimId"],
  // En rad per anspråk på en bonusfaktura (0039, invoice_lines_draft_bonus_claim_key).
  invoice_lines: [{ fields: ["invoiceDraftId", "bonusClaimId"] }],
  // Ett första möte en gång per ärende (0040, first_meeting_no_shows_case_meeting_key).
  first_meeting_no_shows: [{ fields: ["caseId", "meetingAt"] }],
  // Ett läge per ärende och delmål (0043, case_progress_goals_case_goal_key).
  case_progress_goals: [{ fields: ["caseId", "goalId"] }],
};
