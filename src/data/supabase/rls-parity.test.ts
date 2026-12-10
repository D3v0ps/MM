// Bevis: Row Level Security i Postgres ger exakt samma resultat som prototypens policy (src/data/policy.ts).
// Kör alla migrationer och supabase/seed.sql i PGlite (lokal Postgres i processen) och jämför, för varje testperson och
// varje tabell, vad RLS släpper igenom med vad MemoryRepo + POLICIES släpper igenom på samma testdata.
// Kör: npx vitest run src/data/supabase/rls-parity.test.ts
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SYSTEM_ACTOR } from "@/api/roles";
import { accessIndex, caseAccessIn } from "@/core/access";
import { defaultGroupings } from "@/core/groupings";
import { SPLIT_PROGRESS_GOALS_2026_12_09 } from "@/core/progress-goals";
import { customerSafeConfig, requireOperational } from "@/core/config";
import { startChangeLock, startChangeMonths, startChangeReportLock } from "@/core/start-date";
import { COLUMNS, EXTRA_COLUMNS, quoteIdent, snakeCase, type SqlType } from "../../../scripts/db/columns";
import { authUserIdFor, seedData, seedSql, sqlLiteral, TESTERS } from "../../../scripts/db/seed-sql";
import { listPersonas, type Persona } from "../actors";
import { MemoryRepo, MemoryStore, UniqueError, type RawAccess } from "../memory";
import { canReadRow, canWriteRow, POLICIES } from "../policy";
import { TABLE_NAMES, UNIQUE_KEYS, type Case, type TableName, type Tables } from "../schema";
import {
  allowed, asUser, attempt, createMigratedDatabase, databaseFromSnapshot, loadSeed, MIGRATIONS_DIR, SEED_FILE, snapshotDatabase, type Attempt, type DatabaseSnapshot, type Tx,
} from "./pglite";

// Testarnas konton i auth.users (skapas av servern vid första inloggningen; seeden kopplar dem via e-postadressen).
const TESTER_AUTH: Record<string, string> = {
  "tester-karim": "aaaaaaaa-0000-4000-8000-000000000001",
  "tester-ali": "aaaaaaaa-0000-4000-8000-000000000002",
  "tester-sara": "aaaaaaaa-0000-4000-8000-000000000003",
  "tester-adam": "aaaaaaaa-0000-4000-8000-000000000004",
  "tester-shafik": "aaaaaaaa-0000-4000-8000-000000000005",
  "tester-moda": "aaaaaaaa-0000-4000-8000-000000000006",
  "tester-yacine": "aaaaaaaa-0000-4000-8000-000000000007",
};
const KARIM = TESTER_AUTH["tester-karim"];
const ALI = TESTER_AUTH["tester-ali"];
const authOf = (userId: string) => TESTER_AUTH[userId] ?? authUserIdFor(userId);

const data = seedData();
/**
 * Skyddade personuppgifter är borttagna ur appen (beslut 2026-10-07) och testdatat har inga skyddade personer – men spärren
 * ligger kvar vilande i RLS och policy.ts. Den prövas här: personen i ärendet "skyddad" (Omars beställning, huvudcoach Erik)
 * får protected_identity = true både i minnet och i databasen (beforeAll, som postgres).
 */
const SKYDDAD_CASE = data.cases.find((c) => c.id === data.demo_tags.find((t) => t.tag === "skyddad")!.entityIds[0])!;
const SKYDDAD_PERSON = data.persons.find((p) => p.id === SKYDDAD_CASE.personId)!;
SKYDDAD_PERSON.protectedIdentity = true;

/**
 * Kommunens enhetschef (0054, Karims beslut 2026-12-02): testdatat ger Sanna (k-sanna) inga egna beställningar. Här blir ett av
 * Lindas pågående ärenden med levererade rapporter Sannas egen beställning – i minnet och i databasen (beforeAll, som postgres) –
 * så att läsning och skrivning prövas både i hennes egna och i andras beställningar. Rapporterna i ärendet är olästa.
 */
const SANNA = "k-sanna";
const SANNA_CASE = data.cases.find((c) => c.referrerId === "k-linda" && c.status === "active" && data.reports.some((r) => r.caseId === c.id && r.deliveredAt && r.deliveredTo.includes("k-linda")))!;
SANNA_CASE.referrerId = SANNA;
for (const r of data.reports) {
  if (r.caseId !== SANNA_CASE.id) continue;
  r.deliveredTo = r.deliveredTo.map((id) => (id === "k-linda" ? SANNA : id));
  if (r.recipientUserId === "k-linda") r.recipientUserId = SANNA;
  r.openedAt = null;
  r.openedBy = null;
}
/** Ett ledigt bonussteg (1 eller 2) i Sannas ärende för ett skickat anspråk. */
const SANNA_STEP = [1, 2].find((n) => !data.bonus_claims.some((k) => k.caseId === SANNA_CASE.id && k.step === n))!;

/**
 * Extra rader för tabeller som testdatat lämnar tomma eller bara täcker delvis (flaggor, deadlines, bonus, fakturarader,
 * AI-beslut, skyddade ärenden …), så att deras policyer också prövas. Läggs in både i minnet och i databasen.
 */
function extraRows(): { [N in TableName]?: Tables[N][] } {
  const protectedCase = SKYDDAD_CASE;
  const mariaCase = data.cases.find((c) => c.referrerId === "k-maria")!;
  const amiraCase = data.cases.find((c) => c.leadCoachId === "u-amira")!;
  // Ett ärende där en kollega (David, arbetsgivarmatchare) är med i teamet utan att vara huvudcoach. Före 2026-10-09 var det
  // Petras ärende som handledare – teamplatserna som yrkesspecifik handledare finns inte längre i testdatat.
  const petraCase = data.cases.find((c) => data.case_team.some((t) => t.caseId === c.id && t.userId === "u-david"))!;
  const runWithCase = data.ai_runs.find((r) => r.caseId)!;
  const at = "2027-02-01T06:00";
  const alert = (id: string, contractId: string, caseId: string | null, recipientRoles: Tables["alerts"]["recipientRoles"]): Tables["alerts"] => ({
    id, key: `${id}-key`, contractId, caseId, kind: "stuck", severity: "warning", title: "Flagga", message: "Text", recipientRoles, createdAt: at,
    acknowledgedBy: null, acknowledgedAt: null, actionPlan: null,
  });
  const deadline = (id: string, contractId: string, caseId: string | null): Tables["deadlines"] => ({ id, contractId, caseId, reportId: null, kind: "forsta_mote", dueAt: at, metAt: null, status: "open" });
  // Bonusanspråk (0039) i alla lägen: förslag (Marias ärende), skickat (Amiras), godkänt (det skyddade ärendet), återtaget
  // (Petras), avslaget och skickat (Marias) – med kommunens beslut för de beslutade. Stegen är lediga i ärendena (Amiras ärende
  // BOT-26-0008 har testdatats anspråk för steg 2–5).
  const bonus = (id: string, caseId: string, step: number, status: Tables["bonus_claims"]["status"], by = "u-amira"): Tables["bonus_claims"] => {
    const sent = status === "submitted" || status === "approved" || status === "rejected";
    const decided = status === "approved" || status === "rejected";
    return {
      id, caseId, contractId: "c-bot", step, kind: step <= 2 ? "progression" : "work", status, source: "manual", basis: "Kommentar", evidencePaths: [], outcomeEventId: null,
      followsClaimId: null, reachedOn: "2027-01-20", verificationKind: step >= 2 ? "anställningsbevis" : null, verificationOn: step >= 2 ? "2027-01-18" : null, checklist: {},
      snapshot: sent ? { v: 1, claimId: id } : null, createdBy: by, createdAt: at, submittedAt: sent ? at : null, submittedBy: sent ? by : null,
      withdrawnBy: status === "withdrawn" ? by : null, withdrawnAt: status === "withdrawn" ? at : null, customerDecision: decided ? status : null,
      decidedBy: decided ? "k-maria" : null, decidedAt: decided ? at : null, decisionNote: null, amountOre: null, invoiceDraftId: null,
    };
  };
  const bonusDecision = (claim: Tables["bonus_claims"], decidedBy: string): Tables["bonus_claim_decisions"] => ({
    id: `bcd-${claim.id}`, claimId: claim.id, caseId: claim.caseId, contractId: claim.contractId, decision: claim.status as "approved" | "rejected", note: null, via: "portal",
    decidedBy, recordedBy: decidedBy, decidedAt: at,
  });
  const bonusRows = [
    bonus("bc-1", mariaCase.id, 1, "suggested"), bonus("bc-2", amiraCase.id, 1, "submitted"), { ...bonus("bc-3", protectedCase.id, 2, "approved"), decidedBy: protectedCase.referrerId },
    bonus("bc-4", petraCase.id, 3, "withdrawn", "u-petra"), bonus("bc-5", mariaCase.id, 3, "rejected"), bonus("bc-6", mariaCase.id, 2, "submitted"),
    // Kommunens enhetschef (0054): ett skickat anspråk i Sannas egen beställning.
    bonus("bc-7", SANNA_CASE.id, SANNA_STEP, "submitted"),
  ];
  const cdev = (id: string, caseId: string | null): Tables["contract_deviations"] => ({
    ...data.contract_deviations[0], id, caseId,
  });
  // Fakturan (0023): en öppen faktura (underlag) för januari med en rad – raderna på de skapade fakturorna finns i testdatat.
  const draft: Tables["invoice_drafts"] = {
    ...data.invoice_drafts[0], id: "inv-c-bot-2027-01-avtal", month: "2027-01", billingRunId: "br-2027-01", status: "draft", buyerReference: null, approvedBy: null,
    approvedAt: null, fortnoxDocumentNumber: null, fortnoxIdempotencyKey: null, fortnoxCreatedAt: null,
  };
  const draftCase = data.cases.find((c) => c.status === "active")!;
  const returnedInvoice = data.invoice_drafts.find((d) => d.status === "returned")!;
  const decision = (id: string, aiRunId: string | null, decidedBy: string): Tables["ai_field_decisions"] => ({
    id, aiRunId, field: "nextGoal", suggested: "a", final: "a", decision: "accepted", changed: false, decidedBy, decidedAt: at,
  });
  // Röstinspelning (0015): en länk och ett röstmeddelande i det skyddade ärendet (får aldrig skapas – prövar att ingen kan
  // ändra dem), ett granskat röstmeddelande i ett ärende som kommunens handläggare beställt, och ljudfiler för alla syften.
  const link = (id: string, caseId: string, tokenHash: string | null): Tables["voice_links"] => ({
    id, caseId, tokenHash, channel: "sms", language: "sv", sentAt: at, expiresAt: "2027-02-08T06:00", usedAt: null, createdBy: "u-amira",
  });
  const note = (id: string, caseId: string, linkId: string, status: Tables["participant_voice_notes"]["status"]): Tables["participant_voice_notes"] => ({
    id, caseId, linkId, language: "sv", textSv: "Text", textOriginal: null, consentTextVersion: "röst-v1.0 (2026-09-30)", consentGivenAt: at, status,
    createdAt: at, reviewedBy: status === "new" ? null : "u-amira", reviewedAt: status === "new" ? null : at, aiRunId: null,
  });
  const audio = (id: string, caseId: string | null, ownerId: string, purpose: Tables["audio_uploads"]["purpose"]): Tables["audio_uploads"] => ({
    id, caseId, ownerId, purpose, storagePath: `${purpose}/${id}.webm`, mimeType: "audio/webm", bytes: 4000, durationSec: 1, status: "uploaded", createdAt: at, deletedAt: null,
  });
  const attachment = (id: string, caseId: string | null, uploadedBy: string, deleted = false, category: Tables["case_attachments"]["category"] = null): Tables["case_attachments"] => ({
    id, contractId: "c-bot", kind: category ? "participant" : "order", category, caseId, uploadedBy, fileName: category ? "CV.pdf" : "Kartläggning.pdf", mimeType: "application/pdf", bytes: 2048, storagePath: `c-bot/${id}.pdf`,
    status: deleted ? "deleted" : "uploaded", createdAt: at, linkedAt: caseId ? at : null, removedAt: deleted ? at : null, removedBy: deleted ? uploadedBy : null,
    deletedAt: deleted ? at : null, deleteReason: deleted ? "removed" : null,
  });
  // Synpunkter (0017): Karims och Alis synpunkter, ett svar och en synpunkt med ändrad status.
  const fb = (id: string, authorId: string, status: Tables["feedback"]["status"]): Tables["feedback"] => ({
    id, type: "fel", priority: "bor", text: "Text", status, role: "coach", path: "/min-vecka", viewTitle: "Min vecka", createdAt: at, authorId,
    statusChangedAt: status === "ny" ? null : at, statusChangedBy: status === "ny" ? null : authorId, submittedAt: null,
  });
  // Ett andra kommunavtal i utkast (påhittat, c-ny) där bara avtalsansvarig är medlem: flera avtal i datamodellen prövas,
  // och kommunen ser inga individrapporter där.
  const bot = data.contracts.find((c) => c.id === "c-bot")!;
  const other: Tables["contracts"] = {
    // Ingen intagsansvarig (0041): Amira, Botkyrkaavtalets intagsansvarige, har ingen roll i det här avtalet.
    ...bot, id: "c-ny", name: "Nytt kommunavtal (påhittat)", contractNumber: "000000000", dnr: null, startsOn: "2027-06-01", endsOn: null, casePrefix: "NYK", status: "draft", intakeCoachId: null,
    config: { casePrefix: "NYK", dataRole: "processor", customerVisibility: { seesIndividualReports: false, seesCoachNotes: false }, reportSchedule: { automatic: [] } },
  };
  // Rapportbyggaren (0021): en arkiverad mb-rad, en rad i c-ny och en rad som ägs av samordnaren och delades inom
  // Miljonbemanning av avtalsansvarig (delningen med kommunen är borttagen, 0026).
  const saved = (id: string, contractId: string, ownerId: string, visibility: Tables["saved_reports"]["visibility"], sharedBy: string | null, archivedBy: string | null = null): Tables["saved_reports"] => ({
    id, contractId, ownerId, title: "Testrapport", templateKey: null, definition: { v: 1, dataset: "deltagarmanader" }, visibility, createdAt: at, updatedAt: null, updatedBy: null,
    sharedAt: sharedBy ? at : null, sharedBy, archivedAt: archivedBy ? at : null, archivedBy,
  });
  // Rollval (0027): Karims och Saras val, och Alis val av sin andra roll (avtalsansvarig) – bara den egna raden får läsas.
  const choice = (userId: string, role: Tables["role_choices"]["role"]): Tables["role_choices"] => ({ id: userId, userId, role, chosenAt: at });
  // Gruppaktiviteter (0030): Amiras i Botkyrka med två deltagare (Amiras och Marias ärenden), en inställd av Sara och en i c-ny.
  // Deltagarnas tillfällen i activities, och en automatiskt registrerad närvaro (attendance.source = auto, bara jobbet skriver) på
  // ett tillfälle i Saras aktivitet – en rad per deltagare och gruppaktivitet (activities_group_activity_case_key).
  const group = (id: string, contractId: string, createdBy: string, cancelledBy: string | null = null): Tables["group_activities"] => ({
    id, contractId, name: "CV-verkstad", kind: "yrkesmoment", startsAt: "2027-02-02T13:00", durationMin: 90, location: "Miljonbemanning Alby", responsibleId: createdBy,
    createdBy, createdAt: at, updatedAt: null, updatedBy: null, cancelledAt: cancelledBy ? at : null, cancelledBy, goal: null, goalVersion: 0,
    audience: "manual", audienceLevelId: null, audienceAreaCode: null, seriesId: null, notify: false, progressGoalIds: [],
  });
  // Gruppmål (0033): Amiras aktivitet har ett mål. Amira (Amiras ärende) och deltagaren i det skyddade ärendet (vilande spärr)
  // är markerade som Klarade inte; Maria (Marias ärende) har inget val – Klarade automatiskt. Valen gäller målets version 0 och
  // deltagarens tillfälle i aktiviteten.
  const goalResult = (id: string, caseId: string, activityId: string, setBy: string): Tables["group_goal_results"] => ({
    id, contractId: "c-bot", groupActivityId: "ga-x-bot", caseId, activityId, goalVersion: 0, achieved: false, setBy, setAt: at,
  });
  const groupAct = (id: string, caseId: string, groupActivityId: string, startsAt = "2027-02-02T13:00"): Tables["activities"] => ({
    id, caseId, kind: "yrkesmoment", startsAt, durationMin: 90, location: "Miljonbemanning Alby", note: "", groupActivityId, inviteSource: "manual",
  });
  return {
    // Först: raderna nedan pekar på avtalet (främmande nycklar).
    contracts: [other],
    group_activities: [
      { ...group("ga-x-bot", "c-bot", "u-amira"), goal: "Alla skriver ett CV" }, group("ga-x-installd", "c-bot", "u-sara", "u-sara"), group("ga-x-ny", "c-ny", "u-johan"),
    ],
    activities: [
      groupAct("a-x-grupp-amira", amiraCase.id, "ga-x-bot"), groupAct("a-x-grupp-maria", mariaCase.id, "ga-x-bot"), groupAct("a-x-grupp-forra", amiraCase.id, "ga-x-installd", "2027-01-28T13:00"),
      groupAct("a-x-grupp-skyddad", protectedCase.id, "ga-x-bot"),
    ],
    attendance: [{
      id: "at-x-auto", activityId: "a-x-grupp-forra", caseId: amiraCase.id, status: "present", reason: "", registeredBy: "system", registeredAt: "2027-01-28T18:00",
      customerNotifiedAt: null, source: "auto",
    }],
    group_goal_results: [
      goalResult("ggr-x-amira", amiraCase.id, "a-x-grupp-amira", "u-amira"), goalResult("ggr-x-skyddad", protectedCase.id, "a-x-grupp-skyddad", protectedCase.leadCoachId!),
    ],
    // Petra har två roller i testet (coach och den vilande rollen handledare, se memberships) – som Ali en rad för rollvalet.
    role_choices: [choice("tester-karim", "admin"), choice("u-sara", "samordnare"), choice("tester-ali", "avtalsansvarig"), choice("u-petra", "coach")],
    saved_reports: [
      saved("sr-x-arkiv", "c-bot", "u-karin", "mb", "u-karin", "u-karin"),
      saved("sr-x-ny", "c-ny", "u-johan", "mb", "u-johan"),
      saved("sr-x-sara-mb", "c-bot", "u-sara", "mb", "u-johan"),
    ],
    memberships: [
      { id: "u-johan:c-ny", userId: "u-johan", contractId: "c-ny", role: "avtalsansvarig", customerUnit: null },
      // Rollen handledare är vilande (Karims beslut 2026-10-09): ingen har den i testdatat och appen kan inte ge den. Petra (coach)
      // får den här så att RLS och policy.ts för den vilande rollen fortfarande jämförs – den ska kunna slås på utan migration.
      { id: "u-petra:c-bot:handledare", userId: "u-petra", contractId: "c-bot", role: "handledare", customerUnit: null },
    ],
    feedback: [fb("fb-x-karim", "tester-karim", "ny"), fb("fb-x-ali", "tester-ali", "klar")],
    feedback_replies: [{ id: "fbr-x-1", feedbackId: "fb-x-karim", text: "Svar", createdAt: at, authorId: "tester-ali", submittedAt: null }],
    alerts: [
      alert("al-1", "c-bot", amiraCase.id, ["coach", "samordnare"]), alert("al-2", "c-bot", null, ["chef"]),
      alert("al-3", "c-bot", protectedCase.id, ["avtalsansvarig", "samordnare"]), alert("al-4", "c-ny", null, ["avtalsansvarig"]),
      alert("al-5", "c-bot", petraCase.id, ["handledare", "ekonom"]),
    ],
    alert_acks: [{ id: "al-1-key", alertKey: "al-1-key", acknowledgedBy: "u-amira", acknowledgedAt: at, actionPlan: "Plan" }],
    deadlines: [deadline("dl-1", "c-bot", amiraCase.id), deadline("dl-2", "c-bot", null), deadline("dl-3", "c-bot", protectedCase.id), deadline("dl-4", "c-ny", null)],
    kpi_snapshots: [
      { id: "kpi-1", contractId: "c-bot", kpiKey: "resultatgrad", window: "rolling_6m", value: 0.34, numerator: 17, denominator: 50, computedAt: at },
      { id: "kpi-2", contractId: "c-ny", kpiKey: "resultatgrad", window: "month", value: null, numerator: 0, denominator: 0, computedAt: at },
    ],
    bonus_claims: bonusRows,
    bonus_claim_decisions: [bonusDecision(bonusRows[2], protectedCase.referrerId!), bonusDecision(bonusRows[4], "k-maria")],
    contract_deviations: [cdev("cd-x1", mariaCase.id), cdev("cd-x2", protectedCase.id)],
    invoice_drafts: [draft],
    invoice_lines: [{
      id: `${draft.id}:${draftCase.id}`, invoiceDraftId: draft.id, caseId: draftCase.id, priceItemId: "pi-G", quantity: 4, unitPriceOre: 350000, vatRate: 25,
      description: `${draftCase.caseNumber} · v. 1–4 2027`, isoWeeks: ["2027-W01", "2027-W02", "2027-W03", "2027-W04"], zeroAttendanceWeeks: [], note: "", bonusClaimId: null,
    }],
    billing_week_approvals: [{ id: `${draftCase.id}:2026-W45`, contractId: "c-bot", month: "2026-11", caseId: draftCase.id, weekKey: "2026-W45", approvedBy: "u-lars", approvedAt: at, note: "" }],
    invoice_credits: [{ id: "ic-1", contractId: "c-bot", month: "2026-12", invoiceDraftId: returnedInvoice.id, caseId: null, creditedAt: at, creditedBy: "u-lars", buyerReference: "55102938" }],
    fortnox_runs: [
      { id: "fr-1", contractId: "c-bot", month: "2027-01", kind: "create", ranAt: at, ranBy: "u-lars", created: 1, skipped: 0, notReady: 0, blocked: 0, changed: 0 },
      { id: "fr-2", contractId: "c-ny", month: "2027-01", kind: "sync", ranAt: at, ranBy: "u-lars", created: 0, skipped: 0, notReady: 0, blocked: 0, changed: 0 },
    ],
    jobs: [{ id: "job-seed", kind: "send_message", payload: {}, status: "done", attempts: 1, runAfter: at, lastError: null, createdAt: at, createdBy: null, finishedAt: at }],
    ai_runs: [{ ...runWithCase, id: "ai-run-utan-arende", caseId: null }],
    ai_field_decisions: [
      decision("afd-1", runWithCase.id, "u-amira"), decision("afd-2", "ai-run-utan-arende", "u-sara"), decision("afd-3", null, "u-amira"), decision("afd-4", "saknas", "u-sara"),
    ],
    case_seen: [{ id: `k-maria:${mariaCase.id}`, userId: "k-maria", caseId: mariaCase.id, seenAt: at }, { id: `${SANNA}:${SANNA_CASE.id}`, userId: SANNA, caseId: SANNA_CASE.id, seenAt: at }],
    // Kommunens enhetschef (0054): ett meddelande från Sanna och ett till henne (oläst) i hennes egen beställning.
    messages: [
      { id: "msg-x-sanna-egen", caseId: SANNA_CASE.id, senderId: SANNA, body: "Hej", createdAt: at, readBy: [], readAt: null, kind: null },
      { id: "msg-x-sanna-till", caseId: SANNA_CASE.id, senderId: SANNA_CASE.leadCoachId ?? "u-amira", body: "Hej", createdAt: at, readBy: [], readAt: null, kind: null },
    ],
    template_versions: [{ id: "tv-1", templateKey: "ordererkannande", version: 1, subject: "Ärende", body: "Text", savedAt: at, savedBy: "u-robin", note: "" }],
    log_checks: [{ id: "lc-1", month: "2027-01", items: [{ logId: "log-17284", verdict: "ok" }], note: "", signedBy: "u-karin", signedAt: at }],
    tasks: [
      { ...data.tasks[0], id: "task-x1", toRole: "kommun_handlaggare", toId: "k-maria", fromId: "u-sara", caseIds: [mariaCase.id] },
      { ...data.tasks[0], id: "task-x2", toRole: "coach", toId: null, fromId: "u-sara", caseIds: [amiraCase.id] },
      { ...data.tasks[0], id: "task-x3", toRole: "kommun_enhetschef", toId: SANNA, fromId: "u-sara", caseIds: [SANNA_CASE.id] },
    ],
    inbound_emails: [{ ...data.inbound_emails[0], id: "em-x1", caseId: protectedCase.id, classification: "order" }],
    voice_links: [link("vl-x-skyddad", protectedCase.id, "x-skyddad"), link("vl-x-maria", mariaCase.id, null), link("vl-x-petra", petraCase.id, "x-petra")],
    participant_voice_notes: [note("pvn-x-skyddad", protectedCase.id, "vl-x-skyddad", "new"), note("pvn-x-maria", mariaCase.id, "vl-x-maria", "reviewed"), note("pvn-x-arkiv", petraCase.id, "vl-x-petra", "archived")],
    audio_uploads: [
      audio("aud-x-diktat", null, "k-maria", "dictation"), audio("aud-x-diktat-arende", mariaCase.id, "k-maria", "dictation"),
      audio("aud-x-petra", petraCase.id, "u-petra", "checkin"), audio("aud-x-skyddad", protectedCase.id, protectedCase.leadCoachId!, "checkin"),
      audio("aud-x-deltagare", amiraCase.id, "deltagare", "participant"),
    ],
    // Grupperingar (0031): en tagg i det andra avtalet (c-ny), där bara avtalsansvarig Johan är medlem. Fria grupper finns inte längre (0035).
    groupings: [{
      id: "grp-x-ny", contractId: "c-ny", kind: "tag", category: "Körkort", name: "B-körkort", description: "", sortOrder: 1, createdAt: at, createdBy: "u-johan",
      updatedAt: null, updatedBy: null, archivedAt: null, archivedBy: null,
    }],
    // Bilagor till beställningen (0024): i Marias ärende, en uppladdning som ännu inte hör till en beställning, en raderad,
    // en i det skyddade ärendet (Omar) och en i Petras ärende som samordnaren lade till.
    case_attachments: [
      attachment("att-x-maria", mariaCase.id, "k-maria"), attachment("att-x-utkast", null, "k-maria"),
      attachment("att-x-borttagen", mariaCase.id, "k-maria", true), attachment("att-x-skyddad", protectedCase.id, protectedCase.referrerId!),
      attachment("att-x-petra", petraCase.id, "u-sara"),
      // Kommunens enhetschef (0054): en bilaga till hennes egen beställning – hon läser aldrig andras (som handläggaren).
      attachment("att-x-sanna", SANNA_CASE.id, SANNA),
      // Filer på deltagarkortet (0037): i Marias ärende (Maria beställde – får ändå aldrig läsa dem), en raderad, en i det
      // skyddade ärendet och en som (felaktigt) skulle ha laddats upp av Maria själv – uppladdaren avgör aldrig läsrätten.
      attachment("att-x-deltagare-cv", mariaCase.id, "u-sara", false, "cv"), attachment("att-x-deltagare-borttagen", mariaCase.id, "u-sara", true, "betyg_intyg"),
      attachment("att-x-deltagare-skyddad", protectedCase.id, protectedCase.leadCoachId!, false, "personligt_brev"),
      attachment("att-x-deltagare-maria", mariaCase.id, "k-maria", false, "ovrigt"),
    ],
    // Deltagaren kom inte till första mötet (0040): BOT-27-0043:s första möte fredag 29 januari kl. 14.00 (Erik, Omars beställning) –
    // Erik registrerade att deltagaren uteblev. Läses av Miljonbemanning, aldrig av Omar eller ekonomen.
    first_meeting_no_shows: [{
      id: "fmns-x-0043", caseId: "case-270043", contractId: "c-bot", meetingAt: "2027-01-29T14:00", kind: "uteblev", reason: null, registeredBy: "u-erik",
      registeredAt: "2027-01-29T15:10",
    }],
  };
}
const EXTRA = extraRows();
for (const [t, rows] of Object.entries(EXTRA)) (data[t as TableName] as unknown as object[]).push(...(rows as object[]));
const store = new MemoryStore<Tables>(data);
const raw: RawAccess<Tables> = store.raw();
const personas = listPersonas(raw);
const personaKey = (p: Persona) => `${p.actor.userId}|${p.actor.role}`;
/** Testpersonen för en användare – eller för en användare och roll ("u-petra|handledare", samma form som personaKey). */
const findPersona = (key: string) => {
  const [userId, role] = key.split("|");
  const p = personas.find((x) => x.actor.userId === userId && (!role || x.actor.role === role));
  if (!p) throw new Error(`Testperson saknas: ${key}`);
  return p;
};
/** Den vilande rollen handledare (se EXTRA.memberships). */
const SUPERVISOR = "u-petra|handledare";

let db: PGlite;

/** Välj testperson åt testaren (i samma transaktion, som postgres). */
const chooseTestPerson = (profileId: string, role: string) => async (tx: Tx) => {
  await tx.query("insert into public.tester_sessions (auth_user_id, profile_id, role) values ($1, $2, $3)", [KARIM, profileId, role]);
};

/**
 * Aktören som policy.ts ska se för testpersonen – samma som databasen: testarna (och deltagaren, som testaren Karim agerar
 * som) har testerId, eftersom den inloggade (auth.uid()) är en testare i testmiljön (mm.auth_is_tester()). Bara
 * synpunkterna (0017) läser testerId.
 */
function actorOf(p: Persona): Persona["actor"] {
  if (p.actor.role === "deltagare") return { ...p.actor, testerId: "tester-karim" };
  return TESTER_AUTH[p.actor.userId] ? { ...p.actor, testerId: p.actor.userId } : p.actor;
}

/**
 * Kör fn som testpersonen: vanliga personer med sitt auth-id, deltagaren (ingen profil) via testarens val. En person med flera
 * roller (Ali: admin och avtalsansvarig) agerar i rollen via rollvalet (0027, role_choices) – som sidopanelens rollväljare.
 */
function asPersona<T>(p: Persona, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (p.actor.role === "deltagare") return asUser(db, KARIM, fn, { before: chooseTestPerson(p.actor.userId, "deltagare") });
  const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
  const before = roles.size > 1 ? chooseRole(p.actor.userId, p.actor.role) : undefined;
  return asUser(db, authOf(p.actor.userId), fn, before ? { before } : {});
}

/** Välj roll (0027) i samma transaktion, som postgres. */
const chooseRole = (userId: string, role: string) => async (tx: Tx) => {
  await tx.query("insert into public.role_choices (id, user_id, role, chosen_at) values ($1, $1, $2, '2027-02-01T06:00') on conflict (id) do update set role = excluded.role", [userId, role]);
};

/** Tabellen som RLS-läsningen görs mot: avtal och ärenden läses via vyerna contracts_public och cases_public (se supabase/README.md). */
const readSource = (t: TableName) => (t === "contracts" ? "contracts_public" : t === "cases" ? "cases_public" : t === "bonus_claims" ? "bonus_claims_public" : t);
const COUNT_SQL = TABLE_NAMES.map((t) => `select '${t}' as t, count(*)::int as n from public.${readSource(t)}`).join(" union all ");

async function pgCounts(tx: Tx): Promise<Record<string, number>> {
  const r = await tx.query<{ t: string; n: number }>(COUNT_SQL);
  return Object.fromEntries(r.rows.map((x) => [x.t, x.n]));
}
async function memCounts(p: Persona): Promise<Record<string, number>> {
  const repo = new MemoryRepo<Tables>(store, actorOf(p), POLICIES);
  const out: Record<string, number> = {};
  for (const t of TABLE_NAMES) out[t] = await repo.table(t).count();
  return out;
}
const pgIds = async (tx: Tx, t: TableName) => (await tx.query<{ id: string }>(`select id from public.${readSource(t)} order by id`)).rows.map((r) => r.id);
const memIds = async (p: Persona, t: TableName) =>
  (await new MemoryRepo<Tables>(store, actorOf(p), POLICIES).table(t).list()).map((r) => r.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

beforeAll(async () => {
  db = await createMigratedDatabase();
  for (const [id, auth] of Object.entries(TESTER_AUTH)) {
    await db.query("insert into auth.users (id, email) values ($1, $2)", [auth, TESTERS.find((t) => t.id === id)!.email]);
  }
  await loadSeed(db);
  for (const [t, rows] of Object.entries(EXTRA)) {
    for (const row of rows as Record<string, unknown>[]) await db.exec(insertSql(t as TableName, row));
  }
  // Den vilande spärren (se SKYDDAD_PERSON): samma person får skyddade personuppgifter i databasen.
  await db.query("update public.persons set protected_identity = true where id = $1", [SKYDDAD_PERSON.id]);
  // Kommunens enhetschef (se SANNA_CASE): samma ärende blir Sannas beställning i databasen, rapporterna hennes och olästa.
  await db.query("update public.cases set referrer_id = $2 where id = $1", [SANNA_CASE.id, SANNA]);
  await db.query(
    "update public.reports set delivered_to = array_replace(delivered_to, 'k-linda', $2), recipient_user_id = case when recipient_user_id = 'k-linda' then $2 else recipient_user_id end, opened_at = null, opened_by = null where case_id = $1",
    [SANNA_CASE.id, SANNA],
  );
  snapshot = await snapshotDatabase(db);
}, 120_000);

// Varje describe-block börjar med en egen kopia av databasen ovan. PGlite tappar lite stack för varje fel som når testet
// (se snapshotDatabase i pglite.ts) – med alla block mot samma databas stoppades till slut också enkla satser. Testerna lämnar
// inga spår (asUser rullar alltid tillbaka), så kopian är samma databas som blocken annars hade sett.
let snapshot: DatabaseSnapshot;
let currentSuite: unknown;
beforeEach(async (ctx) => {
  const suite = ctx.task.suite;
  if (suite === currentSuite) return;
  const first = currentSuite === undefined;
  currentSuite = suite;
  if (first) return;
  await db.close();
  db = await databaseFromSnapshot(snapshot);
}, 60_000);

// ================================================================ Schema och seed
describe("schema och seed", () => {
  it("supabase/seed.sql är genererad från nuvarande testdata (npx tsx scripts/db/generate-seed.ts)", () => {
    expect(readFileSync(SEED_FILE, "utf8") === seedSql(seedData())).toBe(true);
  });

  it("migrationerna ger exakt kolumnerna i scripts/db/columns.ts (namn, typ, nullbarhet)", async () => {
    const r = await db.query<{ table_name: string; column_name: string; udt_name: string; is_nullable: string }>(
      "select table_name, column_name, udt_name, is_nullable from information_schema.columns where table_schema = 'public' and table_name = any ($1)",
      [TABLE_NAMES as unknown as string[]],
    );
    const udt: Record<string, string> = { text: "text", date: "date", timestamptz: "timestamptz", boolean: "bool", integer: "int4", bigint: "int8", numeric: "numeric", jsonb: "jsonb", "text[]": "_text", "date[]": "_date", "integer[]": "_int4", uuid: "uuid" };
    const actual = r.rows.map((c) => `${c.table_name}.${c.column_name}:${c.udt_name}${c.is_nullable === "YES" ? "?" : ""}`).sort();
    const expected: string[] = [];
    for (const t of TABLE_NAMES) {
      const cols = { ...(COLUMNS[t] as Record<string, SqlType>), ...(EXTRA_COLUMNS[t] ?? {}) };
      for (const [field, type] of Object.entries(cols)) {
        const base = type.replace(" | null", "");
        expected.push(`${t}.${snakeCase(field)}:${udt[base]}${type.endsWith("| null") ? "?" : ""}`);
      }
    }
    expect(actual).toEqual(expected.sort());
  });

  it("varje tabell har RLS, och anon har inga rättigheter alls", async () => {
    const tables = [...TABLE_NAMES, "app_settings", "tester_sessions", "login_attempts"];
    const r = await db.query<{ relname: string; relrowsecurity: boolean }>(
      "select c.relname, c.relrowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r'",
    );
    expect(r.rows.map((x) => x.relname).sort()).toEqual([...tables].sort());
    expect(r.rows.filter((x) => !x.relrowsecurity).map((x) => x.relname)).toEqual([]);
    const anon = await db.query<{ t: string }>(
      `select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'v')
         and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
           or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete'))`,
    );
    expect(anon.rows).toEqual([]);
    const res = await asUser(db, null, (tx) => attempt(tx, "select count(*) from public.cases"));
    expect(res.ok).toBe(false);
  });

  it("härdning (0011): alla funktioner i mm och public har fast search_path, alla främmande nycklar har ett index", async () => {
    const fns = await db.query<{ fn: string }>(
      `select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as fn
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('mm', 'public') and p.prokind = 'f'
         and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`,
    );
    expect(fns.rows.map((x) => x.fn)).toEqual([]);
    const fks = await db.query<{ fk: string }>(
      `select c.conrelid::regclass::text || '.' || a.attname as fk
       from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
       where c.contype = 'f' and c.connamespace = 'public'::regnamespace and array_length(c.conkey, 1) = 1
         and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])`,
    );
    expect(fks.rows.map((x) => x.fk)).toEqual([]);
    // Stickprov: funktionerna som rådgivaren pekade ut ger samma svar som förut.
    const r = await db.query<{ a: string; b: boolean; c: string }>(
      "select mm.case_access_level('kommun_handlaggare', 'k-maria', array['c-bot'], 'Arbetsmarknadsenheten Alby', 'c-bot', 'u-amira', 'k-maria', false, false, 'Arbetsmarknadsenheten Alby', 'own') as a, mm.unit_covers('', 'x') as b, mm.customer_scope('{\"customerVisibility\":{\"scope\":\"ATT_FASTSTÄLLA\",\"prototypeScope\":\"own\"}}'::jsonb) as c",
    );
    expect(r.rows[0]).toEqual({ a: "customer", b: true, c: "own" });
  });

  it("tider läses tillbaka som samma Stockholmstid (vintertid och sommartid)", async () => {
    const rows = await db.query<{ id: string; t: string }>("select id, to_char(starts_at at time zone 'Europe/Stockholm', 'YYYY-MM-DD\"T\"HH24:MI') as t from public.activities");
    const byId = new Map(data.activities.map((a) => [a.id, a.startsAt]));
    expect(rows.rows.length).toBe(data.activities.length);
    for (const r of rows.rows) expect(r.t).toBe(byId.get(r.id));
    const offsets = await db.query<{ o: string }>("select distinct to_char(changed_at, 'OF') as o from public.case_status_history order by 1");
    expect(offsets.rows.map((x) => x.o)).toEqual(["+01", "+02"]);
  });
});

// ================================================================ Läsning: RLS = policy.ts för varje testperson
describe("läsning: samma rader som policy.ts", () => {
  it("testpersonerna omfattar alla roller och testarna", () => {
    // Tio roller: kommunens handläggare (beslut 2026-10-07) och Kommunens enhetschef (Karims beslut 2026-12-02) – aldrig kommunens chef.
    expect(new Set(personas.map((p) => p.actor.role)).size).toBe(10);
    expect(personas.some((p) => p.actor.role === "kommun_enhetschef")).toBe(true);
    expect(personas.some((p) => (p.actor.role as string) === "kommun_chef")).toBe(false);
    expect(personas.some((p) => p.actor.userId === "tester-karim")).toBe(true);
  });

  for (const p of personas) {
    it(`${personaKey(p)}: antal rader per tabell, aktören och id:n för ärenden, rapporter, meddelanden och avstämningar`, async () => {
      const expected = await memCounts(p);
      const expectedIds = { cases: await memIds(p, "cases"), reports: await memIds(p, "reports"), messages: await memIds(p, "messages"), check_ins: await memIds(p, "check_ins") };
      const got = await asPersona(p, async (tx) => ({
        counts: await pgCounts(tx),
        actor: (await tx.query<{ a: { userId: string; role: string; contractIds: string[]; customerUnit: string | null } }>("select public.current_actor() as a")).rows[0].a,
        ids: { cases: await pgIds(tx, "cases"), reports: await pgIds(tx, "reports"), messages: await pgIds(tx, "messages"), check_ins: await pgIds(tx, "check_ins") },
      }));
      expect(got.counts).toEqual(expected);
      expect(got.ids).toEqual(expectedIds);
      expect({ userId: got.actor.userId, role: got.actor.role, contractIds: [...got.actor.contractIds].sort(), customerUnit: got.actor.customerUnit ?? null })
        .toEqual({ userId: p.actor.userId, role: p.actor.role, contractIds: [...p.actor.contractIds].sort(), customerUnit: p.actor.customerUnit ?? null });
    });
  }

  it("mm.case_access(case_id) = caseAccess i src/core/access.ts för varje ärende", async () => {
    const src = accessIndex(data);
    const levels = new Set<string>();
    for (const userId of ["u-sara", "u-johan", "u-amira", "u-petra", SUPERVISOR, "u-karin", "u-lars", "u-robin", "k-maria", "k-omar", "k-sanna"]) {
      const p = findPersona(userId);
      const expected = Object.fromEntries(data.cases.map((c) => [c.id, caseAccessIn(c, p.actor, src)]));
      const got = await asPersona(p, async (tx) =>
        Object.fromEntries((await tx.query<{ id: string; a: string }>("select c.id, mm.case_access(c.id) as a from (select id from unnest($1::text[]) as id) c", [data.cases.map((c) => c.id)])).rows.map((r) => [r.id, r.a])));
      expect(got).toEqual(expected);
      for (const v of Object.values(expected)) levels.add(v);
    }
    // Nivån "team" ges inte längre till någon (beslut 2026-10-09): coach och den vilande rollen handledare har "full" i hela avtalet.
    expect([...levels].sort()).toEqual(["billing", "customer", "full", "none", "restricted"]);
  }, 30_000); // nio testpersoner mot databasen – tar längre tid när hela testsviten körs parallellt
});

// ================================================================ Kommunens roller (0026)
describe("kommunens roller: handläggaren (0026) och enhetschefen (0054) – aldrig kommunens chef", () => {
  it("mm.customer_roles() är handläggaren och enhetschefen (0054), testdatat har inga chefsmedlemskap och ett nytt stoppas av kontrollen", async () => {
    const r = await db.query<{ roles: string[]; chefs: number }>("select mm.customer_roles() as roles, (select count(*)::int from public.memberships where role = 'kommun_chef') as chefs");
    expect(r.rows[0]).toEqual({ roles: ["kommun_handlaggare", "kommun_enhetschef"], chefs: 0 });
    // Inte ens service role (servern) kan lägga till rollen.
    const ins = await asUser(db, null, (tx) => attempt(tx, "insert into public.memberships (id, user_id, contract_id, role, customer_unit) values ('ms-x-chef', 'k-maria', 'c-bot', 'kommun_chef', null)"), { role: "service_role" });
    expect(ins).toMatchObject({ ok: false, code: "23514" });
  });

  it("beställarrapporten: en per avtal och månad, utan mottagare – och kommunen läser den inte", async () => {
    const summaries = data.reports.filter((r) => r.kind === "customer_summary");
    expect(summaries.length).toBeGreaterThan(0);
    const pg = (await db.query<{ n: number; recipients: number }>("select count(*)::int as n, count(recipient_user_id)::int as recipients from public.reports where kind = 'customer_summary'")).rows[0];
    expect(pg).toEqual({ n: summaries.length, recipients: 0 });
    // En andra beställarrapport för samma avtal och månad stoppas av det unika indexet (också för service role).
    const first = summaries.find((r) => !r.previousId)!;
    const dup = await asUser(db, null, (tx) => attempt(tx, insertSql("reports", { ...first, id: "rep-x-dubblett" } as unknown as Record<string, unknown>)), { role: "service_role" });
    expect(dup).toMatchObject({ ok: false, code: "23505" });
    for (const userId of ["k-maria", "k-ahmed", "k-linda", "k-omar"]) {
      const n = await asPersona(findPersona(userId), async (tx) => (await tx.query<{ n: number }>("select count(*)::int as n from public.reports where kind = 'customer_summary'")).rows[0].n);
      expect([userId, n]).toEqual([userId, 0]);
    }
  });

  it("prislistan läses bara av Miljonbemanning (synpunkt #11)", async () => {
    for (const userId of ["k-maria", "k-omar", "u-johan", "u-lars"]) {
      const p = findPersona(userId);
      const pg = await asPersona(p, async (tx) => (await tx.query<{ n: number }>("select count(*)::int as n from public.price_items")).rows[0].n);
      const mem = data.price_items.filter((x) => canReadRow("price_items", x, actorOf(p), raw)).length;
      expect([userId, pg]).toEqual([userId, mem]);
      expect([userId, pg > 0]).toEqual([userId, userId.startsWith("u-")]);
    }
  });
});

// ================================================================ Kommunen utan närvaro och möten (0044)
describe("kommunen läser inte tillfällen, närvaro eller mötesrapporter (0044, Karims beslut 2026-11-25)", () => {
  const KOMMUN = ["k-maria", "k-ahmed", "k-linda", "k-omar"];
  const TABLES = ["activities", "attendance", "check_ins"] as const;
  const src = accessIndex(data);
  const caseById = new Map(data.cases.map((c) => [c.id, c]));
  /** Oberoende facit (inte policy.ts): raderna i ärenden där personen har åtkomsten full, team eller billing (caseAccess). */
  const oracle = (userId: string, t: (typeof TABLES)[number], levels: readonly string[]) => {
    const p = findPersona(userId);
    return (data[t] as { id: string; caseId: string }[]).filter((x) => levels.includes(caseAccessIn(caseById.get(x.caseId)!, p.actor, src))).map((x) => x.id).sort();
  };
  const pgIdsAs = (userId: string, t: string, where = "") =>
    asPersona(findPersona(userId), async (tx) => (await tx.query<{ id: string }>(`select id from public.${t} ${where} order by id`)).rows.map((r) => r.id));

  it("handläggarna läser 0 rader ur activities, attendance och check_ins – också i sina egna ärenden", async () => {
    for (const userId of KOMMUN) {
      const own = data.cases.filter((c) => c.referrerId === userId).map((c) => c.id);
      expect([userId, own.length > 0]).toEqual([userId, true]);
      for (const t of TABLES) {
        // Inte ett tomt test: handläggarens egna ärenden har rader i tabellen.
        expect([userId, t, (data[t] as { caseId: string }[]).some((x) => own.includes(x.caseId))]).toEqual([userId, t, true]);
        expect([userId, t, await pgIdsAs(userId, t)]).toEqual([userId, t, []]);
        // Samma med ett villkor på de egna ärendena (som portalens fråga) – och policy.ts ger samma svar.
        const own1 = await asPersona(findPersona(userId), async (tx) => (await tx.query<{ n: number }>(`select count(*)::int as n from public.${t} where case_id = any($1::text[])`, [own])).rows[0].n);
        expect([userId, t, own1]).toEqual([userId, t, 0]);
        expect([userId, t, (data[t] as Tables[typeof t][]).filter((x) => canReadRow(t, x as never, actorOf(findPersona(userId)), raw)).length]).toEqual([userId, t, 0]);
      }
    }
  });

  it("en ändring från kommunen träffar inga rader (ingen läsrätt – neka som standard) och ger inget fel som avslöjar raden", async () => {
    const own = data.cases.filter((c) => c.referrerId === "k-maria").map((c) => c.id);
    const res = await asPersona(findPersona("k-maria"), async (tx) => ({
      activities: await attempt(tx, "update public.activities set note = note where case_id = any($1::text[])", [own]),
      attendance: await attempt(tx, "update public.attendance set reason = reason where case_id = any($1::text[])", [own]),
    }));
    expect(res).toEqual({ activities: { ok: true, rows: 0 }, attendance: { ok: true, rows: 0 } });
  });

  it("Miljonbemanning och ekonomen som förut: coach, samordnare, avtalsansvarig och chef med full åtkomst, ekonomen med billing (facit ur caseAccess)", async () => {
    for (const [userId, levels] of [["u-amira", ["full", "team"]], ["u-sara", ["full", "team"]], ["u-johan", ["full", "team"]], ["u-karin", ["full", "team"]], ["u-lars", ["billing"]]] as const) {
      for (const t of ["activities", "attendance"] as const) {
        const expected = oracle(userId, t, levels);
        expect([userId, t, expected.length > 0]).toEqual([userId, t, true]);
        expect([userId, t, await pgIdsAs(userId, t)]).toEqual([userId, t, expected]);
      }
    }
    // Mötesrapporterna (check_ins, oförändrade sedan 0005): Miljonbemanning med full eller team – aldrig ekonomen.
    expect(await pgIdsAs("u-amira", "check_ins")).toEqual(oracle("u-amira", "check_ins", ["full", "team"]));
    expect(await pgIdsAs("u-lars", "check_ins")).toEqual([]);
  });

  it("de levererade veckorapporterna om närvaro läses fortfarande av handläggaren (reports är oförändrad)", async () => {
    for (const userId of ["k-maria", "k-ahmed", "k-linda"]) {
      const expected = data.reports.filter((r) => r.kind === "weekly_attendance" && !!r.deliveredAt && r.deliveredTo.includes(userId)).map((r) => r.id).sort();
      expect([userId, expected.length > 0]).toEqual([userId, true]);
      expect([userId, await pgIdsAs(userId, "reports", "where kind = 'weekly_attendance'")]).toEqual([userId, expected]);
    }
  });

  it("policyerna: select och update på activities och attendance utan 'customer'; ändringarnas villkor oförändrade", async () => {
    const r = await db.query<{ tablename: string; policyname: string; qual: string | null; with_check: string | null }>(
      "select tablename, policyname, qual, with_check from pg_policies where tablename in ('activities', 'attendance', 'check_ins') order by tablename, policyname",
    );
    const by = Object.fromEntries(r.rows.map((x) => [`${x.tablename}.${x.policyname}`, x]));
    expect(Object.keys(by)).toEqual([
      "activities.activities_delete", "activities.activities_insert", "activities.activities_select", "activities.activities_update",
      "attendance.attendance_insert", "attendance.attendance_select", "attendance.attendance_update",
      // check_ins_delete (0055, Karims beslut 2026-12-02): bara ett utkast – se blocket "mötesrapporten: Annat hinder och Ta bort utkastet".
      "check_ins.check_ins_delete", "check_ins.check_ins_insert", "check_ins.check_ins_select", "check_ins.check_ins_update",
    ]);
    for (const k of ["activities.activities_select", "activities.activities_update", "attendance.attendance_select", "attendance.attendance_update"]) {
      expect([k, by[k].qual]).toEqual([k, expect.stringContaining("{full,team,billing}")]);
      expect([k, by[k].qual ?? ""]).toEqual([k, expect.not.stringContaining("customer")]);
    }
    expect(by["activities.activities_update"].with_check).toContain("work_on");
    expect(by["attendance.attendance_update"].with_check).toMatch(/work_on[\s\S]*source = 'manual'/);
    expect(by["check_ins.check_ins_select"].qual).toContain("{full,team}");
  });

  it("migrationen tål att köras igen (SQL Editor) och ändrar då ingenting", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0044_kommun_utan_narvaro.sql`, "utf8");
    const POL = "select tablename, policyname, cmd, qual, with_check from pg_policies where tablename in ('activities', 'attendance') order by tablename, policyname";
    let res: { before: unknown; after: unknown; rows: [number, number] } | null = null;
    await db.transaction(async (tx) => {
      const count = async () => (await tx.query<{ a: number; t: number }>("select (select count(*)::int from public.activities) as a, (select count(*)::int from public.attendance) as t")).rows[0];
      const before = (await tx.query(POL)).rows;
      const n0 = await count();
      await tx.exec(sql);
      await tx.exec(sql);
      const n1 = await count();
      res = { before, after: (await tx.query(POL)).rows, rows: [n1.a - n0.a, n1.t - n0.t] };
      await tx.rollback();
    });
    expect(res).not.toBeNull();
    expect(res!.after).toEqual(res!.before);
    expect(res!.rows).toEqual([0, 0]);
  });
});

// ================================================================ Avvikelsens typ (0045)
describe("avvikelsens typ (0045, Karims beslut 2026-11-25): policyerna oförändrade – samma läsning i RLS och policy.ts", () => {
  const ABSENCE = data.deviations.find((d) => d.id === "dev-franvaro-case-260030-2026-11");
  const pgDevs = (userId: string) => asPersona(findPersona(userId), async (tx) => (await tx.query<{ id: string; kind: string }>("select id, kind from public.deviations order by id")).rows);
  const memDevs = (userId: string) => data.deviations.filter((d) => canReadRow("deviations", d, actorOf(findPersona(userId)), raw)).map((d) => d.id).sort();

  it("testdatat har automatiska avvikelser (typen absence) – kommunen läser inga avvikelser, Miljonbemanning läser dem med typen", async () => {
    expect(ABSENCE?.kind).toBe("absence");
    expect(data.deviations.filter((d) => d.kind === "absence").map((d) => d.id).sort()).toEqual([
      "dev-franvaro-case-260030-2026-11", "dev-franvaro-case-260107-2026-12", "dev-franvaro-case-260148-2027-01", "dev-franvaro-case-260159-2027-01",
    ]);
    const referrer = data.cases.find((c) => c.id === ABSENCE!.caseId)!.referrerId!;
    expect(referrer.startsWith("k-")).toBe(true);
    for (const userId of ["k-maria", "k-ahmed", "k-linda", "k-omar"]) {
      expect([userId, await pgDevs(userId)]).toEqual([userId, []]);
      expect([userId, memDevs(userId)]).toEqual([userId, []]);
    }
    for (const userId of ["u-amira", "u-sara", "u-johan"]) {
      const rows = await pgDevs(userId);
      expect([userId, rows.map((r) => r.id)]).toEqual([userId, memDevs(userId)]);
      expect([userId, rows.find((r) => r.id === ABSENCE!.id)?.kind]).toEqual([userId, "absence"]);
    }
    // Ekonomen läser inga avvikelser (som förut).
    expect(await pgDevs("u-lars")).toEqual([]);
    expect(memDevs("u-lars")).toEqual([]);
  });

  it("en ny avvikelse utan typ (kod från före 0045) får other; kontrollen stoppar en okänd typ", async () => {
    const c = data.cases.find((x) => x.status === "active" && x.leadCoachId === "u-amira")!;
    const res = await asPersona(findPersona("u-amira"), async (tx) => {
      const ins = await attempt(tx, `insert into public.deviations (id, case_id, created_at, description, assessment, action, owner_id, follow_up_on, needs_customer_decision, follow_up_meeting_at, status, check_in_id, closed_at)
        values ('dev-rls-0045', $1, now(), 'Hinder', '', 'Ny plan', null, null, false, null, 'open', null, null)`, [c.id], { keep: true });
      const kind = (await tx.query<{ kind: string }>("select kind from public.deviations where id = 'dev-rls-0045'")).rows[0]?.kind ?? null;
      const bad = await attempt(tx, "update public.deviations set kind = 'okand' where id = 'dev-rls-0045'");
      return { ins: ins.ok, kind, bad: bad.ok ? "ok" : bad.code };
    });
    expect(res).toEqual({ ins: true, kind: "other", bad: "23514" });
  });

  it("policyerna för avvikelserna: Miljonbemanning med full eller team, aldrig ekonomen – oförändrade sedan 0005", async () => {
    const r = await db.query<{ policyname: string; qual: string | null; with_check: string | null }>("select policyname, qual, with_check from pg_policies where tablename = 'deviations' order by policyname");
    // deviations_delete (0055, granskningen 2026-12-02): bara en avvikelse som hör till ett utkast – se blocket "mötesrapporten: Annat
    // hinder och Ta bort utkastet".
    expect(r.rows.map((x) => x.policyname)).toEqual(["deviations_delete", "deviations_insert", "deviations_select", "deviations_update"]);
    const sel = r.rows.find((x) => x.policyname === "deviations_select")!;
    expect(sel.qual).toContain("{full,team}");
    expect(sel.qual).toContain("ekonom");
    expect(sel.qual ?? "").not.toContain("customer");
  });
});

// ================================================================ Bilagor till beställningen (0024)
describe("bilagor till beställningen (0024): läsning och skrivning – samma regler i RLS och policy.ts", () => {
  const pgAtt = (userId: string) => asPersona(findPersona(userId), async (tx) => (await tx.query<{ id: string }>("select id from public.case_attachments order by id")).rows.map((r) => r.id));
  const memAtt = (userId: string) => data.case_attachments.filter((x) => canReadRow("case_attachments", x, actorOf(findPersona(userId)), raw)).map((x) => x.id).sort();

  // Beställningens bilagor (kind order) – deltagarfilerna prövas i blocket för 0037 nedan.
  const orderAtt = (userId: string) => memAtt(userId).filter((id) => data.case_attachments.find((x) => x.id === id)?.kind === "order");

  it("läsning per testperson: den som laddade upp, samordnare, avtalsansvarig, namngiven huvudcoach och beställande handläggare", async () => {
    // Samma rader i RLS och policy.ts för varje testperson.
    for (const p of personas) expect(await pgAtt(p.actor.userId), personaKey(p)).toEqual(memAtt(p.actor.userId));
    // Det som reglerna säger, i klartext.
    expect(memAtt("k-maria")).toEqual(expect.arrayContaining(["att-x-maria", "att-x-utkast"]));
    expect(memAtt("k-omar")).toEqual(["att-x-skyddad"]);
    expect(memAtt("u-sara")).toEqual(expect.arrayContaining(["att-x-maria", "att-x-petra"]));
    expect(orderAtt("u-johan")).toEqual(["att-x-maria", "att-x-petra", "att-x-sanna", "att-x-skyddad"]);
    expect(memAtt(SKYDDAD_CASE.leadCoachId!)).toContain("att-x-skyddad");
    // Den vilande spärren: samordnaren ser inte bilagan i det skyddade ärendet; ingen ser utkastet utom uppladdaren eller en raderad fil.
    for (const p of personas) {
      const ids = memAtt(p.actor.userId);
      if (p.actor.userId !== "k-maria") expect(ids, p.actor.userId).not.toContain("att-x-utkast");
      expect(ids, p.actor.userId).not.toContain("att-x-borttagen");
      if (!["u-johan", "k-omar", SKYDDAD_CASE.leadCoachId].includes(p.actor.userId)) expect(ids, p.actor.userId).not.toContain("att-x-skyddad");
    }
    for (const userId of [SUPERVISOR, "u-lars", "u-karin", "u-robin", "deltagare", "tester-karim", "k-ahmed"]) expect(memAtt(userId), userId).toEqual([]);
  }, 30_000);

  it("ingen inloggad användare skriver raderna – bara servern (service role)", async () => {
    const row = { ...data.case_attachments.find((a) => a.id === "att-x-maria")!, id: "att-x-ny", storagePath: "c-bot/att-x-ny.pdf" };
    for (const userId of ["k-maria", "u-sara", "u-johan", "u-robin"]) {
      const res = await asPersona(findPersona(userId), async (tx) => ({
        insert: await attempt(tx, insertSql("case_attachments", row as unknown as Record<string, unknown>)),
        update: await attempt(tx, "update public.case_attachments set status = 'deleted' where id = 'att-x-maria'"),
        remove: await attempt(tx, "delete from public.case_attachments where id = 'att-x-maria'"),
      }));
      expect([userId, allowed(res.insert), allowed(res.update), allowed(res.remove)]).toEqual([userId, false, false, false]);
      expect(canWriteRow("case_attachments", row, actorOf(findPersona(userId)), raw)).toBe(false);
    }
    const sys = await asUser(db, null, (tx) => attempt(tx, insertSql("case_attachments", row as unknown as Record<string, unknown>)), { role: "service_role" });
    expect(sys).toMatchObject({ ok: true, rows: 1 });
  });

  it("filtyper, storlek och sökväg: kontrollerna i tabellen stoppar fel värden", async () => {
    const base = { ...data.case_attachments.find((a) => a.id === "att-x-maria")! };
    const tryRow = (patch: Partial<Tables["case_attachments"]>) =>
      asUser(db, null, (tx) => attempt(tx, insertSql("case_attachments", { ...base, id: "att-x-k", storagePath: "c-bot/att-x-k.pdf", ...patch } as unknown as Record<string, unknown>)), { role: "service_role" });
    expect(await tryRow({ mimeType: "application/zip" })).toMatchObject({ ok: false, code: "23514" });
    expect(await tryRow({ bytes: 10 * 1024 * 1024 + 1 })).toMatchObject({ ok: false, code: "23514" });
    expect(await tryRow({ fileName: "" })).toMatchObject({ ok: false, code: "23514" });
    expect(await tryRow({ storagePath: base.storagePath })).toMatchObject({ ok: false, code: "23505" });
    expect(await tryRow({ caseId: null })).toMatchObject({ ok: false, code: "23514" }); // kopplad tid utan ärende
    expect(await tryRow({})).toMatchObject({ ok: true, rows: 1 });
  });
});

// ================================================================ Filer på deltagarkortet (0037)
describe("filer på deltagarkortet (0037): bara Miljonbemanning – samma regler i RLS och policy.ts", () => {
  const PARTICIPANT = () => data.case_attachments.filter((x) => x.kind === "participant").map((x) => x.id);
  const pgFiles = (key: string) =>
    asPersona(findPersona(key), async (tx) => (await tx.query<{ id: string }>("select id from public.case_attachments where kind = 'participant' order by id")).rows.map((r) => r.id));
  const memFiles = (key: string) => data.case_attachments.filter((x) => x.kind === "participant" && canReadRow("case_attachments", x, actorOf(findPersona(key)), raw)).map((x) => x.id).sort();

  it("läsning per testperson: samordnare, avtalsansvarig och coach med full åtkomst – aldrig kommunen, ekonom, chef, admin eller handledare", async () => {
    // Testdatats egna deltagarfiler (att-seed-…) och de extra raderna ovan.
    expect(PARTICIPANT().filter((id) => id.startsWith("att-seed-")).length).toBeGreaterThan(0);
    for (const p of personas) expect(await pgFiles(personaKey(p)), personaKey(p)).toEqual(memFiles(personaKey(p)));
    const live = PARTICIPANT().filter((id) => !["att-x-deltagare-borttagen", "att-x-deltagare-skyddad"].includes(id)).sort();
    for (const key of ["u-sara", "u-johan", "u-amira", "u-erik"]) expect(memFiles(key), key).toEqual(expect.arrayContaining(live));
    expect(memFiles("u-johan")).toContain("att-x-deltagare-skyddad");
    expect(memFiles(SKYDDAD_CASE.leadCoachId!)).toContain("att-x-deltagare-skyddad");
    expect(memFiles("u-sara"), "den vilande spärren: samordnaren ser inte det skyddade ärendets filer").not.toContain("att-x-deltagare-skyddad");
    // Kommunen aldrig – inte heller handläggaren som beställde, inte heller en fil som står i hennes namn.
    for (const key of ["k-maria", "k-omar", "k-ahmed", SUPERVISOR, "u-lars", "u-karin", "u-robin", "deltagare", "tester-karim"]) expect(memFiles(key), key).toEqual([]);
    for (const p of personas) expect(memFiles(personaKey(p)), personaKey(p)).not.toContain("att-x-deltagare-borttagen");
  }, 30_000);

  it("kommunens handläggare läser beställningens bilagor i sitt ärende men aldrig deltagarfilerna – också med get på id", async () => {
    const got = await asPersona(findPersona("k-maria"), async (tx) => ({
      order: (await tx.query<{ id: string }>("select id from public.case_attachments where id = 'att-x-maria'")).rows.length,
      files: (await tx.query<{ id: string }>("select id from public.case_attachments where id in ('att-x-deltagare-cv', 'att-x-deltagare-maria')")).rows.length,
    }));
    expect(got).toEqual({ order: 1, files: 0 });
  });

  it("ingen inloggad användare skriver deltagarfilerna – bara servern (service role)", async () => {
    const row = { ...data.case_attachments.find((a) => a.id === "att-x-deltagare-cv")!, id: "att-x-deltagare-ny", storagePath: "c-bot/att-x-deltagare-ny.pdf" };
    for (const userId of ["u-sara", "u-johan", "u-amira", "k-maria"]) {
      const res = await asPersona(findPersona(userId), async (tx) => ({
        insert: await attempt(tx, insertSql("case_attachments", row as unknown as Record<string, unknown>)),
        update: await attempt(tx, "update public.case_attachments set category = 'ovrigt' where id = 'att-x-deltagare-cv'"),
        kind: await attempt(tx, "update public.case_attachments set kind = 'order', category = null where id = 'att-x-deltagare-cv'"),
        remove: await attempt(tx, "delete from public.case_attachments where id = 'att-x-deltagare-cv'"),
      }));
      expect([userId, allowed(res.insert), allowed(res.update), allowed(res.kind), allowed(res.remove)]).toEqual([userId, false, false, false, false]);
      expect(canWriteRow("case_attachments", row, actorOf(findPersona(userId)), raw)).toBe(false);
    }
    const sys = await asUser(db, null, (tx) => attempt(tx, insertSql("case_attachments", row as unknown as Record<string, unknown>)), { role: "service_role" });
    expect(sys).toMatchObject({ ok: true, rows: 1 });
  });

  it("kontrollerna i tabellen: en deltagarfil har alltid en typ och ett ärende, en bilaga till beställningen aldrig en typ", async () => {
    const base = { ...data.case_attachments.find((a) => a.id === "att-x-deltagare-cv")! };
    const tryRow = (patch: Partial<Tables["case_attachments"]>) =>
      asUser(db, null, (tx) => attempt(tx, insertSql("case_attachments", { ...base, id: "att-x-k", storagePath: "c-bot/att-x-k.pdf", ...patch } as unknown as Record<string, unknown>)), { role: "service_role" });
    expect(await tryRow({ category: null })).toMatchObject({ ok: false, code: "23514" });
    expect(await tryRow({ category: "intyg" as never })).toMatchObject({ ok: false, code: "23514" });
    expect(await tryRow({ caseId: null, linkedAt: null })).toMatchObject({ ok: false, code: "23514" });
    expect(await tryRow({ kind: "annat" as never })).toMatchObject({ ok: false, code: "23514" });
    expect(await tryRow({ kind: "order" })).toMatchObject({ ok: false, code: "23514" }); // bilaga med typ
    expect(await tryRow({})).toMatchObject({ ok: true, rows: 1 });
    // Befintliga rader (före 0037) blev bilagor till beställningen: standardvärdet order och ingen typ.
    const def = await db.query<{ d: string | null; n: string }>("select column_default as d, is_nullable as n from information_schema.columns where table_name = 'case_attachments' and column_name = 'kind'");
    expect(def.rows[0]).toEqual({ d: "'order'::text", n: "NO" });
  });

  it("migrationen tål att köras igen (SQL Editor) och ändrar då ingenting", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0037_deltagarfiler.sql`, "utf8");
    // 0054 skriver om läspolicyn (kommunens roller i stället för bara handläggaren) – migrationerna körs i nummerordning.
    const later = readFileSync(`${MIGRATIONS_DIR}/0054_kommunens_enhetschef.sql`, "utf8");
    type Snap = { rows: string; policies: string; constraints: string };
    let res: { before: Snap; after: Snap } | null = null;
    await db.transaction(async (tx) => {
      const snap = async (): Promise<Snap> => ({
        rows: (await tx.query<{ x: string }>("select string_agg(id || ':' || kind || ':' || coalesce(category, '-'), ',' order by id) as x from public.case_attachments")).rows[0].x,
        policies: (await tx.query<{ x: string }>("select string_agg(policyname || ':' || cmd || ':' || coalesce(qual, '-'), ',' order by policyname) as x from pg_policies where tablename = 'case_attachments'")).rows[0].x,
        constraints: (await tx.query<{ x: string }>("select string_agg(conname, ',' order by conname) as x from pg_constraint where conrelid = 'public.case_attachments'::regclass")).rows[0].x,
      });
      const before = await snap();
      await tx.exec(sql);
      await tx.exec(sql);
      await tx.exec(later);
      res = { before, after: await snap() };
      await tx.rollback();
    });
    expect(res).not.toBeNull();
    expect(res!.after).toEqual(res!.before);
    // En enda policy (select) – ingen insert-, update- eller delete-policy.
    expect(res!.after.policies.startsWith("case_attachments_select:SELECT:")).toBe(true);
    expect(res!.after.policies.match(/case_attachments_\w+:(SELECT|INSERT|UPDATE|DELETE|ALL):/g)).toHaveLength(1);
    expect(res!.after.policies).toContain("kind = 'order'");
    expect(res!.after.constraints).toContain("case_attachments_participant_shape");
  });
});

// ================================================================ Avtalets interna mål
describe("avtal: kommunen läser aldrig de interna målen", () => {
  it("kommunen får avtalet utan internalTarget och notify via contracts_public – men aldrig tabellen direkt", async () => {
    const got = await asPersona(findPersona("k-maria"), async (tx) => ({
      view: (await tx.query<{ id: string; config: Record<string, unknown> }>("select id, config from public.contracts_public")).rows,
      table: (await tx.query("select id from public.contracts")).rows.length,
    }));
    expect(got.table).toBe(0);
    expect(got.view.map((c) => c.id)).toEqual(["c-bot"]);
    const cfg = got.view[0].config;
    expect(JSON.stringify(cfg)).not.toMatch(/internalTarget|belowInternal/);
    // Bonusens tak per deltagare är ett belopp (0039, Karims beslut 2026-11-04): reglerna finns, taket inte – samma som customerSafeConfig.
    expect(cfg.bonus).toMatchObject({ enabled: true, speedWeeks: 10 });
    expect(cfg.bonus).not.toHaveProperty("capOre");
    // Delmålen vid start är interna (0050, Karims beslut 2026-12-02): testdatats avtal har dem – kommunens version inte, men
    // progressionsområdena och gränserna står kvar.
    expect(requireOperational(data.contracts.find((c) => c.id === "c-bot")!.config).progression.goalsAchievedAtStart).toEqual(["pg-c-bot-10", "pg-c-bot-20", "pg-c-bot-21"]);
    expect(cfg.progression).not.toHaveProperty("goalsAchievedAtStart");
    expect(cfg.progression).toMatchObject({ clearFromLevel: 2, anyFromLevel: 1 });
    expect(JSON.stringify(cfg)).not.toMatch(/pg-c-bot/);
    expect(cfg).toEqual(JSON.parse(JSON.stringify(customerSafeConfig(data.contracts.find((c) => c.id === "c-bot")!.config))));
    expect(() => requireOperational(cfg as never)).not.toThrow();
    const original = data.contracts.find((c) => c.id === "c-bot")!.config;
    expect((cfg.kpis as { key: string; contractTarget?: number }[]).map((k) => [k.key, k.contractTarget ?? null]))
      .toEqual((original.kpis ?? []).map((k) => [k.key, k.contractTarget ?? null]));
  });

  it("MB läser hela avtalet (samma config som testdatat)", async () => {
    const view = await asPersona(findPersona("u-karin"), async (tx) => (await tx.query<{ id: string; config: unknown }>("select id, config from public.contracts_public order by id")).rows);
    expect(view.map((c) => c.id)).toEqual(["c-bot"]);
    expect(view[0].config).toEqual(JSON.parse(JSON.stringify(data.contracts.find((c) => c.id === "c-bot")!.config)));
  });
});

// ================================================================ Kommunens avtalsansvarig (Karims beslut 2026-11-27)
describe("kommunens avtalsansvarig (contracts.config.customerContact): bara systemadministratören ändrar – samma regler i RLS och policy.ts", () => {
  // admin.setCustomerContact skriver hela config (jsonb – ingen migration) som den inloggade. Påhittade uppgifter.
  const TESTA = { name: "Testa Testsson", phone: "+46700000000", email: "testa.testsson@exempel.se" };
  const SET = "update public.contracts set config = jsonb_set(config, '{customerContact}', $1::jsonb) where id = 'c-bot'";
  const CLEAR = "update public.contracts set config = config - 'customerContact' where id = 'c-bot'";
  const bot = data.contracts.find((c) => c.id === "c-bot")!;
  const memUpdate = (p: Persona, config: Tables["contracts"]["config"]) =>
    new MemoryRepo<Tables>(new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS), actorOf(p), POLICIES).table("contracts").update("c-bot", { config }).then(() => true, () => false);

  it("sätta och ta bort: systemadministratören – ingen annan roll, varken Miljonbemanning, kommunen, deltagaren eller den vilande handledaren", async () => {
    const admins = personas.filter((p) => p.actor.role === "admin").map(personaKey);
    expect(admins).toContain("u-robin|admin");
    for (const p of personas) {
      const isAdmin = p.actor.role === "admin";
      const set = await asPersona(p, (tx) => attempt(tx, SET, [JSON.stringify(TESTA)]));
      const clear = await asPersona(p, (tx) => attempt(tx, CLEAR));
      const got = {
        set: allowed(set), clear: allowed(clear),
        memSet: await memUpdate(p, { ...bot.config, customerContact: TESTA }), memWrite: canWriteRow("contracts", { ...bot, config: { ...bot.config, customerContact: TESTA } }, actorOf(p), raw),
      };
      expect(got, personaKey(p)).toEqual({ set: isAdmin, clear: isAdmin, memSet: isAdmin, memWrite: isAdmin });
    }
  });

  it("kommunen läser kontaktpersonen i sitt avtal via contracts_public (hen är kommunens egen) – samma i minnet", async () => {
    const maria = findPersona("k-maria");
    const pg = await asUser(db, authOf("k-maria"), async (tx) => (await tx.query<{ c: unknown }>("select config -> 'customerContact' as c from public.contracts_public where id = 'c-bot'")).rows.map((r) => r.c), {
      before: async (tx) => {
        await tx.query(SET, [JSON.stringify(TESTA)]);
      },
    });
    expect(pg).toEqual([TESTA]);
    const s = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    s.updateRow("contracts", "c-bot", { config: { ...bot.config, customerContact: TESTA } });
    expect((await new MemoryRepo<Tables>(s, actorOf(maria), POLICIES).table("contracts").get("c-bot"))?.config.customerContact).toEqual(TESTA);
    expect(customerSafeConfig({ ...bot.config, customerContact: TESTA }).customerContact).toEqual(TESTA);
  });
});

// ================================================================ Ärenden: detaljerna i skyddade ärenden (0013)
describe("ärenden: cases_public döljer plats, mötestider och bakgrund i skyddade ärenden och för ekonomen", () => {
  const protectedIds = new Set(data.persons.filter((p) => p.protectedIdentity).map((p) => p.id));
  const prot = () => data.cases.find((c) => protectedIds.has(c.personId) && c.location && c.meetingDay != null && c.meetingTime && c.firstMeetingAt && c.backgroundInfo)!;
  const DETAIL_SQL = `select case_number, status, background_info, location, meeting_day, meeting_time, pause_reason,
    to_char(first_meeting_at at time zone 'Europe/Stockholm', 'YYYY-MM-DD"T"HH24:MI') as first_meeting, buyer_reference,
    to_char(start_date, 'YYYY-MM-DD') as start_date from public.cases_public where id = $1`;
  type Detail = { case_number: string; status: string; background_info: string; location: string; meeting_day: number | null; meeting_time: string | null; pause_reason: string | null; first_meeting: string | null; buyer_reference: string | null; start_date: string | null };
  const detail = (userId: string, caseId: string) => asPersona(findPersona(userId), async (tx) => (await tx.query<Detail>(DETAIL_SQL, [caseId])).rows[0]);

  it("samordnare, chef, admin och ekonom ser nummer och status – inte var eller när personen träffas", async () => {
    const c = prot();
    for (const userId of ["u-sara", "u-karin", "u-robin", "u-lars"]) {
      const row = await detail(userId, c.id);
      expect(row, userId).toEqual({
        case_number: c.caseNumber, status: c.status, background_info: "", location: "", meeting_day: null, meeting_time: null, pause_reason: null,
        // Klockslaget döljs; datumet finns kvar så att "första mötet är bokat" fungerar i flaggor och listor.
        first_meeting: `${c.firstMeetingAt!.slice(0, 10)}T00:00`, buyer_reference: c.buyerReference, start_date: c.startDate,
      });
    }
  });

  it("namngiven huvudcoach och avtalsansvarig ser hela det skyddade ärendet", async () => {
    const c = prot();
    for (const userId of [c.leadCoachId!, "u-johan"]) {
      const row = await detail(userId, c.id);
      expect(row, userId).toMatchObject({ background_info: c.backgroundInfo, location: c.location, meeting_day: c.meetingDay, meeting_time: c.meetingTime, first_meeting: c.firstMeetingAt });
    }
  });

  it("ekonomen ser perioder och referenser men inte bakgrund, plats eller mötestider i vanliga ärenden", async () => {
    const c = data.cases.find((x) => !protectedIds.has(x.personId) && x.backgroundInfo && x.location && x.meetingDay != null && x.buyerReference && x.startDate)!;
    expect(await detail("u-lars", c.id)).toMatchObject({ background_info: "", location: "", meeting_day: null, meeting_time: null, buyer_reference: c.buyerReference, start_date: c.startDate });
    // Samordnaren (full åtkomst) ser allt i samma ärende.
    expect(await detail("u-sara", c.id)).toMatchObject({ background_info: c.backgroundInfo, location: c.location, meeting_day: c.meetingDay });
  });

  it("omfattning och kartläggning (0025): ekonomen ser antalet månader men inte motiveringen eller kartläggningssvaret", async () => {
    const c = data.cases.find((x) => x.orderPeriodMonths != null && x.priorAssessment)!;
    expect(c).toBeTruthy();
    const before = async (tx: Tx) => {
      await tx.query("update public.cases set order_period_reason = 'Motivering till perioden', prior_assessment = 'no' where id = $1", [c.id]);
    };
    const read = (userId: string) =>
      asUser(db, authOf(userId), async (tx) => (await tx.query("select order_period_months, order_period_reason, prior_assessment from public.cases_public where id = $1", [c.id])).rows[0], { before });
    expect(await read("u-lars")).toEqual({ order_period_months: c.orderPeriodMonths, order_period_reason: null, prior_assessment: null });
    expect(await read("u-sara")).toEqual({ order_period_months: c.orderPeriodMonths, order_period_reason: "Motivering till perioden", prior_assessment: "no" });
    // Testdatat utan ändring: samma värden som i minnet.
    const plain = await asPersona(findPersona("u-sara"), async (tx) => (await tx.query("select order_period_months, prior_assessment from public.cases_public where id = $1", [c.id])).rows[0]);
    expect(plain).toEqual({ order_period_months: c.orderPeriodMonths, prior_assessment: c.priorAssessment });
  });

  it("tabellen: bara id går att läsa direkt, och en ändring kan inte lämna ut kolumnerna", async () => {
    const c = prot();
    const lars = await asPersona(findPersona("u-lars"), async (tx) => ({
      id: (await tx.query("select id from public.cases where id = $1", [c.id])).rows.length,
      location: await attempt(tx, "select location from public.cases where id = $1", [c.id]),
      star: await attempt(tx, "select * from public.cases where id = $1", [c.id]),
      returningAll: await attempt(tx, "update public.cases set buyer_reference = '1234567890' where id = $1 returning *", [c.id]),
      returningId: await attempt(tx, "update public.cases set buyer_reference = '1234567890' where id = $1 returning id", [c.id]),
    }));
    expect(lars.id).toBe(1);
    expect(lars.location.ok).toBe(false);
    expect(lars.star.ok).toBe(false);
    expect(lars.returningAll.ok).toBe(false);
    // Ekonomen får fortfarande ändra beställarreferensen (policyn cases_update), men får bara tillbaka id.
    expect(lars.returningId).toMatchObject({ ok: true, rows: 1 });
    const sara = await asPersona(findPersona("u-sara"), (tx) => attempt(tx, "select background_info, meeting_day from public.cases where id = $1", [c.id]));
    expect(sara.ok).toBe(false);
  });
});

// ================================================================ Kommundel (0046)
describe("kommundel (0046, Karims beslut 2026-11-25): vem ändrar och vem läser – samma regler i RLS, triggern och policy.ts", () => {
  /** Som testpersonen, med rollvalet för den som har flera roller, och ett förberedande steg som postgres. */
  const asWith = <T,>(userId: string, fn: (tx: Tx) => Promise<T>, prep?: (tx: Tx) => Promise<void>) => {
    const p = findPersona(userId);
    const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
    return asUser(db, authOf(p.actor.userId), fn, {
      before: async (tx) => {
        if (prep) await prep(tx);
        if (roles.size > 1) await chooseRole(p.actor.userId, p.actor.role)(tx);
      },
    });
  };
  const SET_SQL = "update public.cases set home_district = $2 where id = $1";
  const pgSet = async (userId: string, caseId: string, v: string | null, prep?: (tx: Tx) => Promise<void>) => allowed(await asWith(userId, (tx) => attempt(tx, SET_SQL, [caseId, v]), prep));
  /** policy.ts för samma ändring – med ärendets rad ändrad före (som prep i databasen). */
  const memSet = (userId: string, caseId: string, patch: Partial<Case>, before: Partial<Case> = {}) => {
    const s = new MemoryStore<Tables>({ ...data, cases: data.cases.map((c) => (c.id === caseId ? { ...c, ...before } : c)) });
    const r = s.raw();
    return canWriteRow("cases", { ...r.get("cases", caseId)!, ...patch }, actorOf(findPersona(userId)), r);
  };
  // Kommunens handläggare: ett eget ärende som väntar på svar (acknowledged) och ett eget som pågår.
  const kommunUsers = new Set(personas.filter((p) => p.actor.role === "kommun_handlaggare").map((p) => p.actor.userId));
  const waiting = data.cases.find((c) => c.status === "acknowledged" && c.contractId === "c-bot" && !!c.referrerId && kommunUsers.has(c.referrerId) && c.personId !== SKYDDAD_PERSON.id)!;
  const kommun = waiting.referrerId!;
  const active = data.cases.find((c) => c.status === "active" && c.contractId === "c-bot" && c.referrerId === kommun && c.personId !== SKYDDAD_PERSON.id)!;

  it("samordnaren, avtalsansvarig och coachen ändrar kommundelen när som helst; kommunen bara medan beställningen väntar på svar; ekonomen, chefen och systemadministratören aldrig", async () => {
    expect(waiting).toBeTruthy();
    expect(active).toBeTruthy();
    const want: [string, string, boolean][] = [
      ["u-sara", active.id, true], ["u-johan", active.id, true], ["u-amira", active.id, true],
      ["u-sara", waiting.id, true], ["u-amira", waiting.id, true],
      [kommun, waiting.id, true], [kommun, active.id, false],
      ["u-lars", active.id, false], ["u-lars", waiting.id, false], ["u-karin", active.id, false], ["u-robin", active.id, false],
    ];
    for (const [userId, caseId, ok] of want) {
      expect({ pg: await pgSet(userId, caseId, "fittja"), mem: memSet(userId, caseId, { homeDistrict: "fittja" }) }, `${userId} ${caseId}`).toEqual({ pg: ok, mem: ok });
    }
    // Ekonomen ändrar fortfarande beställarreferensen – bara kommundelen är stängd.
    const ref = allowed(await asWith("u-lars", (tx) => attempt(tx, "update public.cases set buyer_reference = '1234567890' where id = $1", [active.id])));
    expect({ pg: ref, mem: memSet("u-lars", active.id, { buyerReference: "1234567890" }) }).toEqual({ pg: true, mem: true });
    // Triggern svarar 42501, som de andra spärrarna på ärendet.
    expect(await asWith("u-lars", (tx) => attempt(tx, SET_SQL, [active.id, "fittja"]))).toMatchObject({ ok: false, code: "42501" });
    expect(await asWith(kommun, (tx) => attempt(tx, SET_SQL, [active.id, "fittja"]))).toMatchObject({ ok: false, code: "42501" });
  });

  it("statusen avgör för kommunen: mottagen och kvitterad beställning ja – bekräftad, pågående, avböjd och avslutad nej (vidare än yrkesområdet med flit)", async () => {
    for (const status of ["received", "acknowledged", "confirmed", "active", "declined", "closed"] as const) {
      const want = status === "received" || status === "acknowledged";
      const prep = async (tx: Tx) => {
        await tx.query("update public.cases set status = $2 where id = $1", [waiting.id, status]);
      };
      expect({ pg: await pgSet(kommun, waiting.id, "alby", prep), mem: memSet(kommun, waiting.id, { homeDistrict: "alby" }, { status }) }, status).toEqual({ pg: want, mem: want });
      // Miljonbemanning ändrar i alla lägen.
      expect({ pg: await pgSet("u-sara", waiting.id, "alby", prep), mem: memSet("u-sara", waiting.id, { homeDistrict: "alby" }, { status }) }, `u-sara ${status}`).toEqual({ pg: true, mem: true });
    }
  });

  it("en ändring som lämnar kommundelen oförändrad prövas inte – också ekonomen kan skriva samma värde", async () => {
    const prep = async (tx: Tx) => {
      await tx.query("update public.cases set home_district = 'tumba' where id = $1", [active.id]);
    };
    expect({ pg: await pgSet("u-lars", active.id, "tumba", prep), mem: memSet("u-lars", active.id, { homeDistrict: "tumba" }, { homeDistrict: "tumba" }) }).toEqual({ pg: true, mem: true });
    expect({ pg: await pgSet("u-lars", active.id, null, prep), mem: memSet("u-lars", active.id, { homeDistrict: null }, { homeDistrict: "tumba" }) }).toEqual({ pg: false, mem: false });
  });

  it("formen på nyckeln (cases_home_district_format): gemen bokstav först, sedan gemener, siffror och understreck, högst 40 tecken – för alla, också servern", async () => {
    const tries: [string | null, boolean][] = [
      ["fittja", true], ["utanfor", true], ["a", true], [`a${"b".repeat(39)}`, true], ["norra_1", true], [null, true],
      ["Fittja", false], ["", false], ["1alby", false], ["norra-botkyrka", false], ["grödinge", false], [" alby", false], [`a${"b".repeat(40)}`, false],
    ];
    const cur = raw.get("cases", active.id)!;
    for (const [v, ok] of tries) {
      const pg = allowed(await asUser(db, null, (tx) => attempt(tx, SET_SQL, [active.id, v]), { role: "service_role" }));
      const mem = POLICIES.cases!.guard!({ ...cur, homeDistrict: v }, cur, raw);
      expect({ pg, mem }, String(v)).toEqual({ pg: ok, mem: ok });
    }
  });

  it("cases_public: kommundelen syns för Miljonbemanning och kommunen – null för ekonomen och i ett skyddat ärende för den som bara ser ärendet", async () => {
    const ids = [active.id, SKYDDAD_CASE.id];
    const prep = async (tx: Tx) => {
      await tx.query("update public.cases set home_district = 'tumba' where id = any($1)", [ids]);
    };
    const pgRead = (userId: string, caseId: string) =>
      asWith(userId, async (tx) => (await tx.query<{ home_district: string | null }>("select home_district from public.cases_public where id = $1", [caseId])).rows[0]?.home_district, prep);
    const memStore = new MemoryStore<Tables>({ ...data, cases: data.cases.map((c) => (ids.includes(c.id) ? { ...c, homeDistrict: "tumba" } : c)) });
    const memRead = async (userId: string, caseId: string) => (await new MemoryRepo<Tables>(memStore, actorOf(findPersona(userId)), POLICIES).table("cases").get(caseId))?.homeDistrict;
    const cases: [string, string, string | null][] = [
      ["u-sara", active.id, "tumba"], ["u-johan", active.id, "tumba"], ["u-amira", active.id, "tumba"], ["u-karin", active.id, "tumba"], [kommun, active.id, "tumba"],
      ["u-lars", active.id, null],
      // Det skyddade ärendet (den vilande spärren): samordnaren och chefen ser det bara som ärende – huvudcoachen och avtalsansvarig ser allt.
      ["u-sara", SKYDDAD_CASE.id, null], ["u-karin", SKYDDAD_CASE.id, null], [SKYDDAD_CASE.leadCoachId!, SKYDDAD_CASE.id, "tumba"], ["u-johan", SKYDDAD_CASE.id, "tumba"],
    ];
    for (const [userId, caseId, want] of cases) {
      expect({ pg: await pgRead(userId, caseId), mem: await memRead(userId, caseId) }, `${userId} ${caseId}`).toEqual({ pg: want, mem: want });
    }
  });

  it("migrationen tål att köras igen: samma kolumn, kontroll, trigger och vy – inga rader ändras", async () => {
    const state = async () => ({
      cols: (await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_schema = 'public' and table_name = 'cases_public' order by ordinal_position")).rows.map((r) => r.column_name),
      tableCols: (await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_schema = 'public' and table_name = 'cases' order by ordinal_position")).rows.map((r) => r.column_name),
      checks: (await db.query("select conname, pg_get_constraintdef(oid) as def from pg_constraint where conname = 'cases_home_district_format'")).rows,
      triggers: (await db.query("select tgname from pg_trigger where tgname = 'cases_district_guard'")).rows,
      rows: (await db.query("select md5(string_agg(id || ':' || coalesce(home_district, '-'), ',' order by id)) as h, count(*)::int as n from public.cases")).rows,
    });
    const first = await state();
    expect(first.cols.at(-1)).toBe("home_district");
    expect(first.cols).toEqual(first.tableCols);
    expect(first.checks).toHaveLength(1);
    expect(first.triggers).toHaveLength(1);
    await db.exec(readFileSync(`${MIGRATIONS_DIR}/0046_kommundel.sql`, "utf8"));
    // 0054 skriver om triggerfunktionen (kommunens roller) – kör migrationerna i nummerordning, så att resten av filen prövar dagens regler.
    await db.exec(readFileSync(`${MIGRATIONS_DIR}/0054_kommunens_enhetschef.sql`, "utf8"));
    expect(await state()).toEqual(first);
  });
});

// ================================================================ Kvittenser (0014)
describe("kvittenser ändrar bara sina egna kolumner", () => {
  const maria = () => findPersona("k-maria");
  const unopened = () => data.reports.find((r) => r.deliveredTo.includes("k-maria") && r.deliveredAt && !r.openedAt && r.status === "delivered")!;
  const opened = () => data.reports.find((r) => r.deliveredTo.includes("k-maria") && r.deliveredAt && r.openedAt && r.status === "delivered")!;
  const memWrite = <N extends "reports" | "messages">(t: N, row: Tables[N], userId: string) => canReadRow(t, raw.get(t, row.id)!, findPersona(userId).actor, raw) && canWriteRow(t, row, findPersona(userId).actor, raw);

  it("kommunen kan inte skriva om en levererad rapport – bara kvittera den en gång, i eget namn", async () => {
    const r = unopened();
    const o = opened();
    const at = "2027-02-01T09:30";
    const res = await asPersona(maria(), async (tx) => ({
      forged: await attempt(tx, "update public.reports set status = 'draft', approved_by = 'k-maria' where id = $1", [r.id]),
      snapshot: await attempt(tx, `update public.reports set snapshot = '{"model":{"forfalskad":true}}'::jsonb where id = $1`, [r.id]),
      summary: await attempt(tx, "update public.reports set summary = 'Ändrad av kommunen' where id = $1", [r.id]),
      otherName: await attempt(tx, "update public.reports set opened_at = $2, opened_by = 'k-ahmed' where id = $1", [r.id, at]),
      again: await attempt(tx, "update public.reports set opened_at = $2, opened_by = 'k-maria' where id = $1", [o.id, at]),
      receipt: await attempt(tx, "update public.reports set opened_at = $2, opened_by = 'k-maria' where id = $1", [r.id, at]),
    }));
    expect(res.forged.ok).toBe(false);
    expect(res.snapshot.ok).toBe(false);
    expect(res.summary.ok).toBe(false);
    expect(res.otherName.ok).toBe(false);
    expect(res.again.ok).toBe(false);
    expect(res.receipt).toMatchObject({ ok: true, rows: 1 });
    // Samma svar i minnesläget (policy.ts).
    expect(memWrite("reports", { ...r, status: "draft", approvedBy: "k-maria" }, "k-maria")).toBe(false);
    expect(memWrite("reports", { ...r, summary: "Ändrad av kommunen" }, "k-maria")).toBe(false);
    expect(memWrite("reports", { ...r, openedAt: at, openedBy: "k-ahmed" }, "k-maria")).toBe(false);
    expect(memWrite("reports", { ...o, openedAt: at, openedBy: "k-maria" }, "k-maria")).toBe(false);
    expect(memWrite("reports", { ...r, openedAt: at, openedBy: "k-maria" }, "k-maria")).toBe(true);
  });

  it("meddelanden: bara läskvittot ändras – aldrig text eller avsändare – och en annan handläggare ändrar inget", async () => {
    const own = new Set(data.cases.filter((c) => c.referrerId === "k-maria").map((c) => c.id));
    const fromMb = data.messages.find((m) => own.has(m.caseId) && m.senderId.startsWith("u-") && !m.readBy.includes("k-maria"))
      ?? data.messages.find((m) => own.has(m.caseId) && m.senderId.startsWith("u-"))!;
    // Utgångsläge (som postgres): läst av Sara men inte av Maria.
    const before = { ...fromMb, readBy: ["u-sara"], readAt: "2027-01-27T13:40" };
    const res = await asUser(db, authOf("k-maria"), async (tx) => ({
      body: await attempt(tx, "update public.messages set body = 'Ändrad av kommunen', sender_id = 'u-sara' where id = $1", [fromMb.id]),
      other: await attempt(tx, "update public.messages set read_by = array_append(read_by, 'u-johan') where id = $1", [fromMb.id]),
      clear: await attempt(tx, "update public.messages set read_by = '{}' where id = $1", [fromMb.id]),
      readAt: await attempt(tx, "update public.messages set read_at = '2027-02-01T10:00' where id = $1", [fromMb.id]),
      self: await attempt(tx, "update public.messages set read_by = array_append(read_by, 'k-maria') where id = $1", [fromMb.id]),
    }), { before: async (tx) => { await tx.query("update public.messages set read_by = '{u-sara}', read_at = '2027-01-27T13:40' where id = $1", [fromMb.id]); } });
    expect(res.body.ok).toBe(false);
    expect(res.other.ok).toBe(false);
    expect(res.clear.ok).toBe(false);
    expect(res.readAt.ok).toBe(false);
    expect(res.self).toMatchObject({ ok: true, rows: 1 });
    const omar = await asPersona(findPersona("k-omar"), async (tx) => ({
      body: await attempt(tx, "update public.messages set body = 'Ändrad av Omar' where id = $1", [fromMb.id]),
      read: await attempt(tx, "update public.messages set read_by = array_append(read_by, 'k-omar') where id = $1", [fromMb.id]),
    }));
    expect(allowed(omar.body)).toBe(false);
    expect(allowed(omar.read)).toBe(false);
    const coach = await asPersona(findPersona("u-amira"), (tx) => attempt(tx, "update public.messages set body = 'Ändrad' where id = $1", [fromMb.id]));
    expect(coach.ok).toBe(false);
    // Samma svar i minnesläget (policy.ts).
    expect(memWrite("messages", { ...fromMb, body: "Ändrad av kommunen", senderId: "u-sara" }, "k-maria")).toBe(false);
    expect(memWrite("messages", { ...fromMb, readBy: [...fromMb.readBy, "u-sara"] }, "k-maria")).toBe(false);
    expect(memWrite("messages", { ...fromMb, body: "Ändrad av Omar" }, "k-omar")).toBe(false);
    expect(memWrite("messages", { ...fromMb, body: "Ändrad" }, "u-amira")).toBe(false);
    // Minnesläget med samma utgångsläge som i databasen.
    const rawBefore: RawAccess<Tables> = { ...raw, get: ((t: TableName, id: string) => (t === "messages" && id === before.id ? before : raw.get(t as never, id))) as RawAccess<Tables>["get"] };
    const memMaria = (row: Tables["messages"]) => canWriteRow("messages", row, maria().actor, rawBefore);
    expect(memMaria({ ...before, readBy: ["u-sara", "u-johan"] })).toBe(false);
    expect(memMaria({ ...before, readBy: [] })).toBe(false);
    expect(memMaria({ ...before, readAt: "2027-02-01T10:00" })).toBe(false);
    expect(memMaria({ ...before, readBy: ["u-sara", "k-maria"] })).toBe(true);
  });
});

// ================================================================ Skrivning: RLS = policy.ts
/** INSERT av en rad med kolumnerna i schema.ts (utan databasens extra kolumner). */
function insertSql(t: TableName, row: Record<string, unknown>): string {
  const cols = Object.entries(COLUMNS[t] as Record<string, SqlType>);
  return `insert into public.${t} (${cols.map(([f]) => quoteIdent(snakeCase(f))).join(", ")}) values (${cols.map(([f, type]) => sqlLiteral(row[f], type)).join(", ")})`;
}

/** Kopia av en rad med nytt id (och nya värden i unika kolumner) – en ny rad i samma ärende/avtal. */
function copyOf(t: TableName, row: Record<string, unknown>): Record<string, unknown> {
  const c: Record<string, unknown> = { ...row, id: `${row.id}-ny` };
  if (t === "holidays") Object.assign(c, { id: "2099-12-31", date: "2099-12-31" });
  if (t === "profiles") c.email = `ny-${row.id}@example.invalid`;
  if (t === "cases") c.caseNumber = `${row.caseNumber}-NY`;
  if (t === "voice_links" && row.tokenHash) c.tokenHash = `${row.tokenHash}-ny`;
  if (t === "contract_areas") c.code = `${row.code}NY`;
  // Intagsansvarig (0041): personen har rollen coach i avtalet – kopian är ett nytt avtal där ingen har en roll, så den har
  // ingen intagsansvarig (regeln prövas i blocket för 0041, också för servern).
  if (t === "contracts") c.intakeCoachId = null;
  // Rapportutkastens unika nycklar (0018): samma typ, mottagare/ärende och period får bara finnas en gång.
  if (t === "reports" && row.week) c.week = "2099-W01";
  if (t === "reports" && row.month) c.month = "2099-12";
  // En närvarorad per tillfälle (0022): kopian får ett tillfälle i samma ärende som ännu saknar närvaro.
  if (t === "attendance") {
    const taken = new Set(data.attendance.map((a) => a.activityId));
    c.activityId = (data.activities.find((a) => a.caseId === row.caseId && !taken.has(a.id)) ?? data.activities.find((a) => !taken.has(a.id)))?.id;
  }
  // Fakturan (0023): en periodisk faktura per avtal, månad och grupp; en rad per ärende och faktura; unik idempotensnyckel.
  if (t === "invoice_drafts") {
    c.groupingKey = `${row.groupingKey}-kopia`;
    if (row.fortnoxIdempotencyKey) c.fortnoxIdempotencyKey = `${row.fortnoxIdempotencyKey}:kopia`;
  }
  if (t === "invoice_lines") c.caseId = data.cases.find((x) => !data.invoice_lines.some((l) => l.invoiceDraftId === row.invoiceDraftId && l.caseId === x.id))?.id;
  // Bonusanspråk (0039): högst ett som räknas per ärende och steg – kopian får ett ledigt steg 1–3 (de bygger inte på steg 3) och
  // aktuell tid (testklockan). Utan ledigt steg blir kopian återtagen – den kan då ingen skapa.
  if (t === "bonus_claims") {
    const taken = new Set(data.bonus_claims.filter((k) => k.caseId === row.caseId && ["suggested", "submitted", "approved"].includes(k.status)).map((k) => k.step));
    const free = [1, 2, 3].find((s) => !taken.has(s));
    Object.assign(c, { step: free ?? 1, kind: (free ?? 1) <= 2 ? "progression" : "work", followsClaimId: null, createdAt: "2027-02-01T09:12" });
    if (free == null) Object.assign(c, { status: "withdrawn", withdrawnAt: "2027-02-01T09:12", withdrawnBy: row.createdBy });
  }
  if (t === "memberships") {
    const taken = new Set(data.memberships.map((m) => `${m.userId}|${m.contractId}|${m.role}`));
    c.userId = data.profiles.map((p) => p.id).find((u) => !taken.has(`${u}|${row.contractId}|${row.role}`));
  }
  // Grupper (0031): högst en aktiv nivå och ett värde per taggkategori per ärende, samma gruppering en gång – kopian får ett
  // ärende i samma avtal som saknar platsen och grupperingen (bara ett ärende som inte är skyddat, så att bara policyn avgör).
  if (t === "grouping_members") {
    const active = data.grouping_members.filter((m) => m.removedAt == null);
    const free = (caseId: string) => !active.some((m) => m.caseId === caseId && (m.groupingId === row.groupingId || (row.slot != null && m.slot === row.slot)));
    c.caseId = data.cases.find((x) => x.contractId === row.contractId && x.personId !== SKYDDAD_PERSON.id && free(x.id))?.id;
  }
  // Deltagaren kom inte till första mötet (0040): ett möte en gång per ärende – kopian gäller ett annat möte än ärendets första,
  // som både triggern och policy.ts nekar (skrivreglerna prövas i blocket för 0040).
  if (t === "first_meeting_no_shows") c.meetingAt = "2027-01-28T14:00";
  // Delmålen på ett eget tillfälle (0043): id = tillfällets id – kopian gäller ett annat eget tillfälle i samma ärende som saknar rad
  // (raden i övrigt prövas av triggern och policyns guard, i blocket för 0043).
  if (t === "activity_progress_goals") {
    const taken = new Set(data.activity_progress_goals.map((r) => r.id));
    c.id = data.activities.find((a) => a.caseId === row.caseId && !a.groupActivityId && !taken.has(a.id))?.id;
  }
  // Gruppmål (0033): ett val per deltagare och aktivitet – kopian får en inbjuden deltagare i samma aktivitet som saknar val, och
  // deltagarens tillfälle.
  if (t === "group_goal_results") {
    const taken = new Set(data.group_goal_results.filter((r) => r.groupActivityId === row.groupActivityId).map((r) => r.caseId));
    const act = data.activities.find((a) => a.groupActivityId === row.groupActivityId && !taken.has(a.caseId));
    c.caseId = act?.caseId;
    c.activityId = act?.id;
  }
  return c;
}

/** Några rader per tabell som testpersonen får läsa och några den inte får läsa enligt policy.ts (deterministiskt). */
function sampleRows(t: TableName, p: Persona, n = 2): Record<string, unknown>[] {
  const rows = data[t] as unknown as Record<string, unknown>[];
  const readable = rows.filter((r) => canReadRow(t, r as never, actorOf(p), raw));
  const hidden = rows.filter((r) => !canReadRow(t, r as never, actorOf(p), raw));
  const pick = (xs: Record<string, unknown>[]) => (xs.length <= n ? xs : Array.from({ length: n }, (_, i) => xs[Math.floor((i * (xs.length - 1)) / Math.max(n - 1, 1))]));
  return [...pick(readable), ...pick(hidden)];
}

// Testpersonerna i två block: varje block börjar från en egen kopia av databasen (PGlite tappar stack för varje nekad sats –
// med 0035:s tabell blev det för många i ett och samma block, "stack depth limit exceeded" för den sista personen).
const WRITE_HALF = Math.ceil(personas.length / 2);
for (const [part, group] of [["1", personas.slice(0, WRITE_HALF)], ["2", personas.slice(WRITE_HALF)]] as const) describe(`skrivning: samma regler som policy.ts (del ${part})`, () => {
  for (const p of group) {
    it(`${personaKey(p)}: ändra och skapa rader i varje tabell`, async () => {
      const expected: string[] = [];
      const plan: { label: string; sql: string; params: unknown[] }[] = [];
      for (const t of TABLE_NAMES) {
        for (const row of sampleRows(t, p, 1)) {
          // Ändring: policy.ts kräver läsrätt på raden och skrivrätt på den nya raden (här oförändrad).
          const upd = canReadRow(t, row as never, actorOf(p), raw) && canWriteRow(t, row as never, actorOf(p), raw);
          expected.push(`update ${t} ${row.id}: ${upd}`);
          plan.push({ label: `update ${t} ${row.id}`, sql: `update public.${t} set id = id where id = $1`, params: [row.id] });
        }
        for (const row of sampleRows(t, p, 1)) {
          const copy = copyOf(t, row);
          const ins = canWriteRow(t, copy as never, actorOf(p), raw);
          expected.push(`insert ${t} ${copy.id}: ${ins}`);
          plan.push({ label: `insert ${t} ${copy.id}`, sql: insertSql(t, copy), params: [] });
        }
      }
      const got = await asPersona(p, async (tx) => {
        const out: string[] = [];
        for (const s of plan) out.push(`${s.label}: ${allowed(await attempt(tx, s.sql, s.params))}`);
        return out;
      });
      expect(got).toEqual(expected);
    });
  }
});

// ================================================================ Kommunens enhetschef (0054)
describe("Kommunens enhetschef (0054, Karims beslut 2026-12-02): läser som kommunen i hela avtalet, skriver bara i sina egna beställningar", () => {
  const sanna = () => findPersona(SANNA);
  const mariaCase = () => data.cases.find((c) => c.referrerId === "k-maria" && c.contractId === "c-bot")!;
  const at = "2027-02-01T09:12";
  // Bonusbeslutet prövar aktuell tid (mm.app_now() står på 09.12 när testet börjar – samma som blocket för 0039).
  beforeEach(async () => {
    await db.exec("set timezone to 'Europe/Stockholm'");
    await db.query(`update public.app_settings set value = to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') where key = 'clock_real_epoch'`);
  });

  it("läser alla ärenden i avtalet med kommunens nivå – aldrig Miljonbemannings interna tabeller; handläggaren är oförändrad", async () => {
    const isProtected = (c: Case) => !!data.persons.find((p) => p.id === c.personId)?.protectedIdentity;
    const expected = data.cases.filter((c) => c.contractId === "c-bot" && (c.referrerId === SANNA || !isProtected(c))).map((c) => c.id).sort();
    // Nivåer, grupper, taggar, delmål, gruppmål, belopp, anteckningar, närvaro, möten och allt annat som kommunen aldrig ser.
    const INTERNAL: TableName[] = [
      "activities", "attendance", "check_ins", "case_notes", "monthly_assessments", "monthly_plans", "intake_assessments", "deviations", "consents", "groupings",
      "grouping_members", "group_activities", "group_activity_series", "group_goal_results", "progress_goals", "case_progress_goals", "activity_progress_goals",
      "case_area_changes", "case_start_changes", "first_meeting_no_shows", "price_items", "invoice_drafts", "invoice_lines", "billing_runs", "billing_week_approvals",
      "kpi_snapshots", "alerts", "deadlines", "ai_runs", "audit_log", "outbound_messages", "pulse_invites", "pulse_responses", "inbound_emails", "contract_deviations",
      "case_counters", "saved_reports", "voice_links", "org_settings",
    ];
    const got = await asPersona(sanna(), async (tx) => ({
      cases: await pgIds(tx, "cases"),
      counts: await pgCounts(tx),
      levels: (await tx.query<{ a: string }>("select distinct mm.case_access(id) as a from public.cases_public")).rows.map((r) => r.a),
      amounts: (await tx.query<{ n: number }>("select count(*)::int as n from public.bonus_claims_public where amount_ore is not null")).rows[0].n,
    }));
    expect(got.cases).toEqual(expected);
    expect(got.cases.length).toBeGreaterThan(data.cases.filter((c) => c.referrerId === SANNA).length);
    expect(got.levels).toEqual(["customer"]);
    expect(got.amounts).toBe(0);
    for (const t of INTERNAL) expect([t, got.counts[t]]).toEqual([t, 0]);
    // Samma i minnet (policy.ts), och ingen rad i det andra avtalet (c-ny).
    expect(await memIds(sanna(), "cases")).toEqual(expected);
    expect(data.cases.filter((c) => c.contractId !== "c-bot").every((c) => !expected.includes(c.id))).toBe(true);
    const mem = await memCounts(sanna());
    for (const t of INTERNAL) expect([t, mem[t]]).toEqual([t, 0]);
    // Handläggaren är oförändrad: bara sina egna beställningar (avtalets synlighet "own").
    const maria = data.cases.filter((c) => c.referrerId === "k-maria").map((c) => c.id).sort();
    expect(await memIds(findPersona("k-maria"), "cases")).toEqual(maria);
    expect(await asPersona(findPersona("k-maria"), (tx) => pgIds(tx, "cases"))).toEqual(maria);
  });

  it("rapporter: läser de levererade rapporterna i avtalet – också andra handläggares – men kvitterar bara sina egna", async () => {
    const other = data.reports.find((r) => r.deliveredTo.includes("k-maria") && r.deliveredAt && !r.openedAt && r.status === "delivered" && r.caseId)!;
    const own = data.reports.find((r) => r.caseId === SANNA_CASE.id && r.deliveredAt && r.deliveredTo.includes(SANNA) && r.status === "delivered")!;
    const summary = data.reports.find((r) => r.kind === "customer_summary" && r.deliveredAt)!;
    const res = await asPersona(sanna(), async (tx) => ({
      readOther: (await tx.query("select id from public.reports where id = $1", [other.id])).rows.length,
      readSummary: (await tx.query("select id from public.reports where id = $1", [summary.id])).rows.length,
      receiptOther: await attempt(tx, "update public.reports set opened_at = $2, opened_by = $3 where id = $1", [other.id, at, SANNA]),
      receiptOwn: await attempt(tx, "update public.reports set opened_at = $2, opened_by = $3 where id = $1", [own.id, at, SANNA]),
    }));
    expect(res.readOther).toBe(1);
    expect(res.readSummary).toBe(0);
    expect(allowed(res.receiptOther)).toBe(false);
    expect(res.receiptOwn).toMatchObject({ ok: true, rows: 1 });
    const a = actorOf(sanna());
    expect(canReadRow("reports", other, a, raw)).toBe(true);
    expect(canReadRow("reports", summary, a, raw)).toBe(false);
    expect(canWriteRow("reports", { ...other, openedAt: at, openedBy: SANNA }, a, raw)).toBe(false);
    expect(canWriteRow("reports", { ...own, openedAt: at, openedBy: SANNA }, a, raw)).toBe(true);
  });

  it("meddelanden: skriver och kvitterar bara i sin egen beställning", async () => {
    // Ett meddelande från Miljonbemanning i en av Marias beställningar.
    const theirs = data.messages.find((m) => data.cases.find((c) => c.id === m.caseId)?.referrerId === "k-maria" && m.senderId.startsWith("u-"))!;
    const msg = (id: string, caseId: string) => [
      "insert into public.messages (id, case_id, sender_id, body, created_at, read_by, read_at, kind) values ($1, $2, $3, 'Hej', $4, '{}', null, null)", [id, caseId, SANNA, at],
    ] as const;
    const res = await asPersona(sanna(), async (tx) => ({
      readOther: (await tx.query("select id from public.messages where id = $1", [theirs.id])).rows.length,
      own: await attempt(tx, ...msg("msg-t-sanna-egen", SANNA_CASE.id)),
      other: await attempt(tx, ...msg("msg-t-sanna-annan", theirs.caseId)),
      receiptOwn: await attempt(tx, "update public.messages set read_by = array_append(read_by, $2) where id = $1", ["msg-x-sanna-till", SANNA]),
      receiptOther: await attempt(tx, "update public.messages set read_by = array_append(read_by, $2) where id = $1", [theirs.id, SANNA]),
    }));
    expect(res.readOther).toBe(1);
    expect(res.own).toMatchObject({ ok: true, rows: 1 });
    expect(allowed(res.other)).toBe(false);
    expect(res.receiptOwn).toMatchObject({ ok: true, rows: 1 });
    expect(allowed(res.receiptOther)).toBe(false);
    const a = actorOf(sanna());
    const row = (caseId: string): Tables["messages"] => ({ id: "msg-t", caseId, senderId: SANNA, body: "Hej", createdAt: at, readBy: [], readAt: null, kind: null });
    expect(canWriteRow("messages", row(SANNA_CASE.id), a, raw)).toBe(true);
    expect(canWriteRow("messages", row(theirs.caseId), a, raw)).toBe(false);
    const till = raw.get("messages", "msg-x-sanna-till")!;
    expect(canWriteRow("messages", { ...till, readBy: [SANNA] }, a, raw)).toBe(true);
    expect(canWriteRow("messages", { ...theirs, readBy: [...theirs.readBy, SANNA] }, a, raw)).toBe(false);
  });

  it("ärendet, sedd och bonusbeslut: bara i sin egen beställning – bilagorna bara till den", async () => {
    const theirs = mariaCase();
    const claim = data.bonus_claims.find((k) => k.id === "bc-7")!;
    const maria = data.bonus_claims.find((k) => k.id === "bc-6")!;
    const decision = (k: Tables["bonus_claims"]): Tables["bonus_claim_decisions"] => ({
      id: `bcd-t-sanna-${k.id}`, claimId: k.id, caseId: k.caseId, contractId: k.contractId, decision: "approved", note: null, via: "portal", decidedBy: SANNA, recordedBy: SANNA, decidedAt: at,
    });
    const res = await asPersona(sanna(), async (tx) => ({
      caseOwn: await attempt(tx, "update public.cases set referrer_phone = '08-000 00 00' where id = $1", [SANNA_CASE.id]),
      caseOther: await attempt(tx, "update public.cases set referrer_phone = '08-000 00 00' where id = $1", [theirs.id]),
      seenOwn: await attempt(tx, "update public.case_seen set seen_at = $2 where id = $1", [`${SANNA}:${SANNA_CASE.id}`, at]),
      seenOther: await attempt(tx, "insert into public.case_seen (id, user_id, case_id, seen_at) values ($1, $2, $3, $4)", [`${SANNA}:${theirs.id}`, SANNA, theirs.id, at]),
      decideOther: await attempt(tx, insertSql("bonus_claim_decisions", decision(maria) as unknown as Record<string, unknown>)),
      decideOwn: await attempt(tx, insertSql("bonus_claim_decisions", decision(claim) as unknown as Record<string, unknown>)),
      files: (await tx.query<{ id: string }>("select id from public.case_attachments order by id")).rows.map((r) => r.id),
    }));
    expect(res.caseOwn).toMatchObject({ ok: true, rows: 1 });
    expect(allowed(res.caseOther)).toBe(false);
    expect(res.seenOwn).toMatchObject({ ok: true, rows: 1 });
    expect(allowed(res.seenOther)).toBe(false);
    expect(allowed(res.decideOther)).toBe(false);
    expect(res.decideOwn).toMatchObject({ ok: true, rows: 1 });
    expect(res.files).toEqual(["att-x-sanna"]);
    const a = actorOf(sanna());
    expect(canWriteRow("cases", { ...SANNA_CASE, referrerPhone: "08-000 00 00" }, a, raw)).toBe(true);
    expect(canWriteRow("cases", { ...theirs, referrerPhone: "08-000 00 00" }, a, raw)).toBe(false);
    expect(canWriteRow("case_seen", { id: `${SANNA}:${theirs.id}`, userId: SANNA, caseId: theirs.id, seenAt: at }, a, raw)).toBe(false);
    expect(canWriteRow("case_seen", { id: `${SANNA}:${SANNA_CASE.id}`, userId: SANNA, caseId: SANNA_CASE.id, seenAt: at }, a, raw)).toBe(true);
    expect(canWriteRow("bonus_claim_decisions", decision(maria), a, raw)).toBe(false);
    expect(canWriteRow("bonus_claim_decisions", decision(claim), a, raw)).toBe(true);
    expect(data.case_attachments.filter((x) => canReadRow("case_attachments", x, a, raw)).map((x) => x.id)).toEqual(["att-x-sanna"]);
  });

  it("ärendet fryses för kommunen (båda rollerna): ingen tar över en annans beställning, byter deltagare eller ändrar Miljonbemannings kolumner", async () => {
    // Omars pågående beställning – inte skyddad (den vilande spärren gäller ett annat av Omars ärenden).
    const omar = data.cases.find((c) => c.referrerId === "k-omar" && c.contractId === "c-bot" && c.status === "active" && c.id !== SKYDDAD_CASE.id)!;
    const maria = data.cases.find((c) => c.referrerId === "k-maria" && c.contractId === "c-bot" && c.status === "active")!;
    expect(omar).toBeTruthy();
    expect(maria).toBeTruthy();
    const own: Record<string, Case> = { [SANNA]: SANNA_CASE, "k-maria": maria };
    const memCase = (userId: string, id: string, patch: Partial<Case>) => canWriteRow("cases", { ...raw.get("cases", id)!, ...patch }, actorOf(findPersona(userId)), raw);
    const sqlOf = (patch: Partial<Case>) => Object.entries(patch).map(([k, v]) => `${snakeCase(k)} = ${v == null ? "null" : `'${String(v)}'`}`).join(", ");
    for (const userId of [SANNA, "k-maria"]) {
      const mine = own[userId];
      const tries: [string, string, Partial<Case>, boolean][] = [
        // Ta över en annan handläggares beställning (enhetschefen läser den – handläggaren ser den inte ens).
        ["ta över", omar.id, { referrerId: userId }, false],
        // Byta deltagare i den egna beställningen till en annan beställnings deltagare, eller ge bort beställningen.
        ["byt deltagare", mine.id, { personId: omar.personId }, false],
        ["ge bort", mine.id, { referrerId: userId === SANNA ? "k-maria" : "k-ahmed" }, false],
        // Miljonbemannings kolumner i den egna beställningen (gick före 0054 direkt mot databasens API).
        ["resultat", mine.id, { resultClass: "result" }, false],
        ["avslutsorsak", mine.id, { endReason: "arbete" }, false],
        ["ordervärde", mine.id, { orderValueWeeks: 1 }, false],
        ["huvudcoach", mine.id, { leadCoachId: "u-amira" === mine.leadCoachId ? "u-erik" : "u-amira" }, false],
        ["bakgrund", mine.id, { backgroundInfo: "Ändrad" }, false],
        // Beställarens kontaktuppgifter går som förut.
        ["kontakt", mine.id, { referrerPhone: "08-000 00 00", referrerName: "Ny Namn", referrerUnit: "Ny enhet", referrerEmail: "ny@botkyrka.se" }, true],
      ];
      for (const [label, id, patch, want] of tries) {
        const pg = await asPersona(findPersona(userId), (tx) => attempt(tx, `update public.cases set ${sqlOf(patch)} where id = $1`, [id]));
        expect({ label, userId, pg: allowed(pg), mem: memCase(userId, id, patch) }).toEqual({ label, userId, pg: want, mem: want });
      }
      // Spärren i den egna beställningen svarar 42501 (triggern cases_customer_guard), som de andra spärrarna på ärendet.
      expect(await asPersona(findPersona(userId), (tx) => attempt(tx, "update public.cases set person_id = $2 where id = $1", [mine.id, omar.personId]))).toMatchObject({ ok: false, code: "42501" });
      expect(await asPersona(findPersona(userId), (tx) => attempt(tx, "update public.cases set contract_id = 'c-annat' where id = $1", [mine.id]))).toMatchObject({ ok: false, code: "42501" });
    }
  });

  it("personen: kommunen skriver aldrig i en annan beställnings deltagare – inte heller via en ny beställning med samma person", async () => {
    const omar = data.cases.find((c) => c.referrerId === "k-omar" && c.contractId === "c-bot" && c.status === "active" && c.id !== SKYDDAD_CASE.id)!;
    const omarPerson = data.persons.find((p) => p.id === omar.personId)!;
    const maria = data.cases.find((c) => c.referrerId === "k-maria" && c.contractId === "c-bot" && c.status === "active")!;
    const own: Record<string, Case> = { [SANNA]: SANNA_CASE, "k-maria": maria };
    for (const userId of [SANNA, "k-maria"]) {
      const a = actorOf(findPersona(userId));
      const newCase = (id: string, personId: string): Case => ({ ...own[userId], id, caseNumber: `BOT-27-T${id.slice(-3)}`, personId, referrerId: userId, status: "acknowledged", startDate: null, leadCoachId: null, firstMeetingAt: null, confirmedAt: null, sourceEmailId: null });
      const steal = newCase("case-t-stold", omarPerson.id);
      const fresh = newCase("case-t-ny", "p-t-ny");
      const freshPerson: Tables["persons"] = { ...omarPerson, id: "p-t-ny", personnummerHash: "", personnummerEnc: "", personnummerLast4: "", city: "" };
      const res = await asPersona(findPersona(userId), async (tx) => ({
        // Enhetschefen läser Omars deltagare (kommunens nivå i hela avtalet) – handläggaren inte.
        reads: (await tx.query("select id from public.persons where id = $1", [omarPerson.id])).rows.length,
        stealCase: await attempt(tx, insertSql("cases", steal as unknown as Record<string, unknown>)),
        writePerson: await attempt(tx, "update public.persons set city = 'Annanstans' where id = $1", [omarPerson.id]),
        // Först den nya personen, sedan beställningen – som arenden.caseCreate – går som förut.
        freshPerson: await attempt(tx, insertSql("persons", freshPerson as unknown as Record<string, unknown>), [], { keep: true }),
        freshCase: await attempt(tx, insertSql("cases", fresh as unknown as Record<string, unknown>)),
      }));
      expect(res.reads, userId).toBe(userId === SANNA ? 1 : 0);
      expect(allowed(res.stealCase), userId).toBe(false);
      expect(allowed(res.writePerson), userId).toBe(false);
      expect(res.freshPerson, userId).toMatchObject({ ok: true, rows: 1 });
      expect(res.freshCase, userId).toMatchObject({ ok: true, rows: 1 });
      // Samma i policy.ts.
      expect(canWriteRow("cases", steal, a, raw), userId).toBe(false);
      expect(canWriteRow("persons", { ...omarPerson, city: "Annanstans" }, a, raw), userId).toBe(false);
      expect(canWriteRow("cases", fresh, a, raw), userId).toBe(true);
    }
  });

  it("rollen ges bara av systemadministratören: avtalsansvarig bjuder in och ändrar bara handläggare", async () => {
    const sannaMs = data.memberships.find((m) => m.userId === SANNA)!;
    const mariaMs = data.memberships.find((m) => m.userId === "k-maria")!;
    const johan = await asPersona(findPersona("u-johan"), async (tx) => ({
      grant: await attempt(tx, "update public.memberships set role = 'kommun_enhetschef' where id = $1", [mariaMs.id]),
      revoke: await attempt(tx, "update public.memberships set role = 'kommun_handlaggare' where id = $1", [sannaMs.id]),
      insert: await attempt(tx, "insert into public.memberships (id, user_id, contract_id, role, customer_unit) values ('ms-t-chef', 'k-ahmed', 'c-bot', 'kommun_enhetschef', null)"),
      remove: await attempt(tx, "delete from public.memberships where id = $1", [sannaMs.id]),
    }));
    expect(allowed(johan.grant)).toBe(false);
    expect(allowed(johan.revoke)).toBe(false);
    expect(allowed(johan.insert)).toBe(false);
    expect(allowed(johan.remove)).toBe(false);
    const robin = await asPersona(findPersona("u-robin"), async (tx) => ({
      grant: await attempt(tx, "update public.memberships set role = 'kommun_enhetschef' where id = $1", [mariaMs.id]),
      revoke: await attempt(tx, "update public.memberships set role = 'kommun_handlaggare' where id = $1", [sannaMs.id]),
    }));
    expect(robin.grant).toMatchObject({ ok: true, rows: 1 });
    expect(robin.revoke).toMatchObject({ ok: true, rows: 1 });
    const j = actorOf(findPersona("u-johan"));
    const r = actorOf(findPersona("u-robin"));
    expect(canWriteRow("memberships", { ...mariaMs, role: "kommun_enhetschef" }, j, raw)).toBe(false);
    expect(canWriteRow("memberships", { ...sannaMs, role: "kommun_handlaggare" }, j, raw)).toBe(false);
    expect(canWriteRow("memberships", { ...mariaMs, role: "kommun_enhetschef" }, r, raw)).toBe(true);
    // Avtalsansvarig bjuder fortfarande in handläggare.
    expect(canWriteRow("memberships", { id: "ms-t-ny", userId: "k-ahmed", contractId: "c-bot", role: "kommun_handlaggare", customerUnit: null }, j, raw)).toBe(true);
  });
});

describe("skrivning: särskilda fall", () => {
  const maria = () => findPersona("k-maria");
  const ownCase = () => data.cases.find((c) => c.referrerId === "k-maria")!;
  const otherCase = () => data.cases.find((c) => c.referrerId && c.referrerId !== "k-maria" && c.contractId === "c-bot")!;

  it("kommunen kan inte uppdatera ärenden den inte beställt", async () => {
    const res = await asPersona(maria(), async (tx) => ({
      other: await attempt(tx, "update public.cases set status = 'closed' where id = $1", [otherCase().id]),
      moveAway: await attempt(tx, "update public.cases set referrer_id = 'k-ahmed' where id = $1", [ownCase().id]),
      own: await attempt(tx, "update public.cases set referrer_phone = '08-000 00 00' where id = $1", [ownCase().id]),
    }));
    expect(allowed(res.other)).toBe(false);
    expect(allowed(res.moveAway)).toBe(false);
    // policy.ts: beställande handläggare får ändra sin beställning (t.ex. sina kontaktuppgifter)
    expect(allowed(res.own)).toBe(true);
  });

  it("kommunen kan skapa meddelanden bara i egna ärenden och bara i eget namn", async () => {
    const msg = (caseId: string, senderId: string) =>
      [`insert into public.messages (id, case_id, sender_id, body, created_at, read_by, read_at, kind) values ($1, $2, $3, 'Hej', '2027-02-01T09:12', '{}', null, null)`, [`msg-test-${caseId}-${senderId}`, caseId, senderId]] as const;
    const res = await asPersona(maria(), async (tx) => ({
      own: await attempt(tx, ...msg(ownCase().id, "k-maria")),
      other: await attempt(tx, ...msg(otherCase().id, "k-maria")),
      forged: await attempt(tx, ...msg(ownCase().id, "u-amira")),
    }));
    expect(res).toMatchObject({ own: { ok: true, rows: 1 }, other: { ok: false }, forged: { ok: false } });
    const omar = await asPersona(findPersona("k-omar"), (tx) => attempt(tx, ...msg(ownCase().id, "k-omar")));
    expect(omar.ok).toBe(false);
  });

  it("ingen kan ändra eller ta bort i revisionsloggen – inte ens service role", async () => {
    for (const userId of ["u-robin", "u-karin", "tester-karim"]) {
      const res = await asPersona(findPersona(userId), async (tx) => ({
        upd: await attempt(tx, "update public.audit_log set action = 'x'"),
        del: await attempt(tx, "delete from public.audit_log"),
        ins: await attempt(tx, "insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details) values ('log-x', now(), null, 'x', 'x', null, null, '{}')"),
        visible: (await tx.query("select id from public.audit_log")).rows.length,
      }));
      expect(res.upd.ok || res.del.ok || res.ins.ok).toBe(false);
      expect(res.visible).toBeGreaterThan(0);
    }
    const service = await asUser(db, null, async (tx) => ({
      ins: await attempt(tx, "insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details) values ('log-x', now(), 'system', 'test', 'case', null, null, '{}')", [], { keep: true }),
      upd: await attempt(tx, "update public.audit_log set action = 'x' where id = 'log-x'"),
      del: await attempt(tx, "delete from public.audit_log where id = 'log-x'"),
    }), { role: "service_role" });
    expect(service.ins).toMatchObject({ ok: true, rows: 1 });
    expect(service.upd.ok).toBe(false);
    expect(service.del.ok).toBe(false);
  });

  it("testaren kan agera som en testperson bara i testmiljön", async () => {
    const actorSql = "select public.current_actor() as a";
    type A = { userId: string; role: string; isTester: boolean; impersonating: boolean };
    const staging = await asUser(db, KARIM, async (tx) => ({
      actor: (await tx.query<{ a: A }>(actorSql)).rows[0].a,
      cases: await pgIds(tx, "cases"),
    }), { before: chooseTestPerson("k-maria", "kommun_handlaggare") });
    expect(staging.actor).toMatchObject({ userId: "k-maria", role: "kommun_handlaggare", isTester: true, impersonating: true });
    expect(staging.cases).toEqual(await memIds(maria(), "cases"));

    // Testaren väljer själv (via RLS) en testperson
    const self = await asUser(db, KARIM, async (tx) => {
      const ins = await attempt(tx, "insert into public.tester_sessions (auth_user_id, profile_id, role) values ($1, 'u-amira', 'coach')", [KARIM], { keep: true });
      return { ins, actor: (await tx.query<{ a: A }>(actorSql)).rows[0].a };
    });
    expect(allowed(self.ins)).toBe(true);
    expect(self.actor).toMatchObject({ userId: "u-amira", role: "coach" });

    // En roll som personen inte har ger ingen testperson (testaren agerar som sig själv)
    const wrongRole = await asUser(db, KARIM, async (tx) => (await tx.query<{ a: A }>(actorSql)).rows[0].a, { before: chooseTestPerson("k-maria", "admin") });
    expect(wrongRole).toMatchObject({ userId: "tester-karim", role: "admin", impersonating: false });

    // Produktion: ingen testperson, och testaren kan inte välja någon
    const production = await asUser(db, KARIM, async (tx) => ({
      actor: (await tx.query<{ a: A }>(actorSql)).rows[0].a,
      sessions: (await tx.query("select * from public.tester_sessions")).rows.length,
      ins: await attempt(tx, "insert into public.tester_sessions (auth_user_id, profile_id, role) values ($1, 'u-amira', 'coach') on conflict (auth_user_id) do update set profile_id = excluded.profile_id", [KARIM]),
      cases: (await tx.query("select id from public.cases")).rows.length,
    }), {
      before: async (tx) => {
        await chooseTestPerson("k-maria", "kommun_handlaggare")(tx);
        await tx.query("update public.app_settings set value = 'production' where key = 'environment'");
      },
    });
    expect(production.actor).toMatchObject({ userId: "tester-karim", role: "admin", isTester: false, impersonating: false });
    expect(production.sessions).toBe(0);
    expect(allowed(production.ins)).toBe(false);
    expect(production.cases).toBe(data.cases.length); // admin ser alla ärenden

    // Den som inte är testare kan aldrig välja testperson
    const sara = await asPersona(findPersona("u-sara"), (tx) => attempt(tx, "insert into public.tester_sessions (auth_user_id, profile_id, role) values ($1, 'u-robin', 'admin')", [authOf("u-sara")]));
    expect(allowed(sara)).toBe(false);
  });

  it("rollval (0027): valet styr rollen bara med medlemskap, testpersonens roll vinner, bara den egna raden – och admin tar bort medlemskap", async () => {
    const actorSql = "select public.current_actor() as a";
    type A = { userId: string; role: string; contractIds: string[] };
    const actor = async (tx: Tx) => (await tx.query<{ a: A }>(actorSql)).rows[0].a;
    const ALI = TESTER_AUTH["tester-ali"];
    // Ali har admin och avtalsansvarig; testdatats val (EXTRA) är avtalsansvarig. Karims val är admin (samma som lägst id).
    expect(await asUser(db, ALI, actor)).toMatchObject({ userId: "tester-ali", role: "avtalsansvarig", contractIds: ["c-bot"] });
    expect(await asUser(db, KARIM, actor)).toMatchObject({ userId: "tester-karim", role: "admin" });
    // Utan rad: medlemskapet med lägst id ("tester-ali:c-bot" = admin).
    expect(await asUser(db, ALI, actor, { before: (tx) => tx.query("delete from public.role_choices where id = 'tester-ali'").then(() => undefined) })).toMatchObject({ role: "admin" });
    // Ett val utan medlemskap ignoreras (raden kan bara få en sådan roll med service role – RLS stoppar inloggade).
    expect(await asUser(db, ALI, actor, { before: (tx) => tx.query("update public.role_choices set role = 'coach' where id = 'tester-ali'").then(() => undefined) })).toMatchObject({ role: "admin" });
    // Testpersonens roll (tester_sessions, Ali som testare i testmiljön) vinner över valet.
    const aliChooses = (tx: Tx) => tx.query("insert into public.tester_sessions (auth_user_id, profile_id, role) values ($1, 'u-amira', 'coach')", [ALI]).then(() => undefined);
    expect(await asUser(db, ALI, actor, { before: aliChooses })).toMatchObject({ userId: "u-amira", role: "coach" });

    // RLS: bara den egna raden, id = user_id, bara en roll man har medlemskap för. Amira (en roll) väljer sin roll; aldrig någon annans.
    const amira = await asPersona(findPersona("u-amira"), async (tx) => ({
      own: await attempt(tx, "insert into public.role_choices (id, user_id, role, chosen_at) values ('u-amira', 'u-amira', 'coach', '2027-02-01T09:00')", [], { keep: true }),
      rows: (await tx.query("select id from public.role_choices")).rows.length,
      update: await attempt(tx, "update public.role_choices set role = 'chef' where id = 'u-amira'"),
      other: await attempt(tx, "update public.role_choices set role = 'coach' where id = 'u-sara'"),
      forOther: await attempt(tx, "insert into public.role_choices (id, user_id, role, chosen_at) values ('u-erik', 'u-erik', 'coach', '2027-02-01T09:00')"),
      wrongId: await attempt(tx, "insert into public.role_choices (id, user_id, role, chosen_at) values ('x', 'u-amira', 'coach', '2027-02-01T09:00')"),
      del: await attempt(tx, "delete from public.role_choices where id = 'u-amira'"),
    }));
    expect(allowed(amira.own)).toBe(true);
    expect(amira.rows).toBe(1); // bara den egna – inte Karims, Saras eller Alis
    expect(allowed(amira.update)).toBe(false);
    expect(allowed(amira.other)).toBe(false);
    expect(allowed(amira.forOther)).toBe(false);
    expect(allowed(amira.wrongId)).toBe(false);
    expect(allowed(amira.del)).toBe(true);
    // Ali byter till admin via RLS (eget val) – och får rollen i samma transaktion.
    const ali = await asUser(db, ALI, async (tx) => ({
      upd: await attempt(tx, "update public.role_choices set role = 'admin', chosen_at = '2027-02-01T09:30' where id = 'tester-ali'", [], { keep: true }),
      actor: await actor(tx),
    }));
    expect(allowed(ali.upd)).toBe(true);
    expect(ali.actor).toMatchObject({ role: "admin" });

    // Ändra roller (admin.setStaffRoles): admin tar bort medlemskap; avtalsansvarig bara kommunens; samordnaren inget.
    const petraMembership = data.memberships.find((m) => m.userId === "u-petra")!.id;
    const mariaMembership = data.memberships.find((m) => m.userId === "k-maria")!.id;
    const robin = await asPersona(findPersona("u-robin"), async (tx) => ({
      staff: await attempt(tx, "delete from public.memberships where id = $1", [petraMembership]),
      customer: await attempt(tx, "delete from public.memberships where id = $1", [mariaMembership]),
    }));
    expect(allowed(robin.staff)).toBe(true);
    expect(allowed(robin.customer)).toBe(true);
    const johan = await asPersona(findPersona("u-johan"), async (tx) => ({
      staff: await attempt(tx, "delete from public.memberships where id = $1", [petraMembership]),
      customer: await attempt(tx, "delete from public.memberships where id = $1", [mariaMembership]),
    }));
    expect(allowed(johan.staff)).toBe(false);
    expect(allowed(johan.customer)).toBe(true);
    expect(allowed(await asPersona(findPersona("u-sara"), (tx) => attempt(tx, "delete from public.memberships where id = $1", [mariaMembership])))).toBe(false);
  });

  it("synpunkter (0017): bara testare i testmiljön, oavsett testperson – i eget namn, bara status ändras, ingen tar bort", async () => {
    const insertFb = (id: string, authorId: string) =>
      [
        "insert into public.feedback (id, type, priority, text, status, role, path, view_title, created_at, author_id) values ($1, 'fraga', 'kan', 'Hej', 'ny', 'coach', '/min-vecka', 'Min vecka', '2027-02-01T09:30', $2)",
        [id, authorId],
      ] as const;
    // Karim agerar som kommunens handläggare: läser alla synpunkter och skriver i sitt eget namn.
    const karim = await asUser(db, KARIM, async (tx) => ({
      feedback: (await tx.query("select id from public.feedback")).rows.length,
      replies: (await tx.query("select id from public.feedback_replies")).rows.length,
      own: await attempt(tx, ...insertFb("fb-t1", "tester-karim")),
      forged: await attempt(tx, ...insertFb("fb-t2", "tester-ali")),
      persona: await attempt(tx, ...insertFb("fb-t3", "k-maria")),
      status: await attempt(tx, "update public.feedback set status = 'andras', status_changed_at = '2027-02-01T09:40', status_changed_by = 'tester-karim' where id = 'fb-x-ali'"),
      statusOther: await attempt(tx, "update public.feedback set status = 'klar', status_changed_by = 'tester-ali' where id = 'fb-x-karim'"),
      text: await attempt(tx, "update public.feedback set text = 'Ändrad' where id = 'fb-x-ali'"),
      author: await attempt(tx, "update public.feedback set author_id = 'tester-karim' where id = 'fb-x-ali'"),
      reply: await attempt(tx, "insert into public.feedback_replies (id, feedback_id, text, created_at, author_id) values ('fbr-t1', 'fb-x-ali', 'Svar', '2027-02-01T09:31', 'tester-karim')"),
      replyForged: await attempt(tx, "insert into public.feedback_replies (id, feedback_id, text, created_at, author_id) values ('fbr-t2', 'fb-x-ali', 'Svar', '2027-02-01T09:31', 'tester-ali')"),
      replyEdit: await attempt(tx, "update public.feedback_replies set text = 'Ändrat' where id = 'fbr-x-1'"),
      del: await attempt(tx, "delete from public.feedback where id = 'fb-x-karim'"),
      delReply: await attempt(tx, "delete from public.feedback_replies where id = 'fbr-x-1'"),
      // Sidan får inte innehålla fritext (kontrollen i tabellen, samma tecken som sanitizeFeedbackPath).
      freeText: await attempt(tx, "insert into public.feedback (id, type, priority, text, status, role, path, view_title, created_at, author_id) values ('fb-t4', 'fraga', 'kan', 'Hej', 'ny', 'coach', '/arenden/Anna Svensson', 'Min vecka', '2027-02-01T09:30', 'tester-karim')"),
      // Aldrig en adress till en annan webbplats: '//värd/…' blir https://värd/… i webbläsaren ("Gå till sidan").
      otherSite: await attempt(tx, "insert into public.feedback (id, type, priority, text, status, role, path, view_title, created_at, author_id) values ('fb-t5', 'fraga', 'kan', 'Hej', 'ny', 'coach', '//evil.example/logga-in', 'Min vecka', '2027-02-01T09:30', 'tester-karim')"),
      // Den riktiga tiden sätter databasen – det som skickas in ersätts, och den ändras aldrig efteråt.
      forgedTime: await attempt(tx, "insert into public.feedback (id, type, priority, text, status, role, path, view_title, created_at, author_id, submitted_at) values ('fb-t6', 'fraga', 'kan', 'Hej', 'ny', 'coach', '/min-vecka', 'Min vecka', '2027-02-01T09:30', 'tester-karim', '2020-01-01T00:00')", [], { keep: true }),
      forgedReplyTime: await attempt(tx, "insert into public.feedback_replies (id, feedback_id, text, created_at, author_id, submitted_at) values ('fbr-t6', 'fb-t6', 'Svar', '2027-02-01T09:31', 'tester-karim', '2020-01-01T00:00')", [], { keep: true }),
      times: (await tx.query<{ ok: boolean }>("select submitted_at = now() as ok from public.feedback where id = 'fb-t6' union all select submitted_at = now() from public.feedback_replies where id = 'fbr-t6'")).rows,
      changeTime: await attempt(tx, "update public.feedback set submitted_at = '2020-01-01T00:00' where id = 'fb-t6'"),
    }), { before: chooseTestPerson("k-maria", "kommun_handlaggare") });
    expect([karim.feedback, karim.replies]).toEqual([2, 1]);
    expect(karim.own).toMatchObject({ ok: true, rows: 1 });
    expect([karim.forged.ok, karim.persona.ok]).toEqual([false, false]);
    expect(karim.status).toMatchObject({ ok: true, rows: 1 });
    expect([karim.statusOther.ok, karim.text.ok, karim.author.ok]).toEqual([false, false, false]);
    expect(karim.reply).toMatchObject({ ok: true, rows: 1 });
    expect([karim.replyForged.ok, allowed(karim.replyEdit), allowed(karim.del), allowed(karim.delReply), karim.freeText.ok]).toEqual([false, false, false, false, false]);
    expect(karim.otherSite.ok).toBe(false);
    expect([karim.forgedTime, karim.forgedReplyTime]).toMatchObject([{ ok: true, rows: 1 }, { ok: true, rows: 1 }]);
    expect(karim.times).toEqual([{ ok: true }, { ok: true }]);
    expect(karim.changeTime.ok).toBe(false);
    // Samma svar i minnesläget (policy.ts) för Karim som kommunens handläggare.
    const mem = { ...findPersona("k-maria").actor, testerId: "tester-karim" };
    const ali = raw.get("feedback", "fb-x-ali")!;
    const karimFb = raw.get("feedback", "fb-x-karim")!;
    expect(canWriteRow("feedback", { ...karimFb, id: "fb-t1" }, mem, raw)).toBe(true);
    expect(canWriteRow("feedback", { ...karimFb, id: "fb-t2", authorId: "tester-ali" }, mem, raw)).toBe(false);
    expect(canWriteRow("feedback", { ...ali, status: "andras", statusChangedBy: "tester-karim" }, mem, raw)).toBe(true);
    expect(canWriteRow("feedback", { ...karimFb, status: "klar", statusChangedBy: "tester-ali" }, mem, raw)).toBe(false);
    expect(canWriteRow("feedback", { ...ali, text: "Ändrad" }, mem, raw)).toBe(false);
    expect(canWriteRow("feedback_replies", { id: "fbr-t1", feedbackId: "fb-x-ali", text: "Svar", createdAt: "2027-02-01T09:31", authorId: "tester-karim", submittedAt: null }, mem, raw)).toBe(true);
    expect(canWriteRow("feedback_replies", { id: "fbr-t2", feedbackId: "fb-x-ali", text: "Svar", createdAt: "2027-02-01T09:31", authorId: "tester-ali", submittedAt: null }, mem, raw)).toBe(false);

    // Vanliga användare – även systemadministratören – ser inga synpunkter och kan inte skriva.
    for (const userId of ["u-robin", "u-sara", "k-maria"]) {
      const res = await asPersona(findPersona(userId), async (tx) => ({
        n: (await tx.query("select id from public.feedback")).rows.length + (await tx.query("select id from public.feedback_replies")).rows.length,
        ins: await attempt(tx, ...insertFb(`fb-${userId}`, userId)),
      }));
      expect(res.n, userId).toBe(0);
      expect(res.ins.ok, userId).toBe(false);
    }
    // Produktion: inte ens testarna.
    const prod = await asUser(db, ALI, async (tx) => ({
      n: (await tx.query("select id from public.feedback")).rows.length,
      ins: await attempt(tx, ...insertFb("fb-prod", "tester-ali")),
      upd: await attempt(tx, "update public.feedback set status = 'klar' where id = 'fb-x-ali'"),
    }), { before: async (tx) => { await tx.query("update public.app_settings set value = 'production' where key = 'environment'"); } });
    expect(prod.n).toBe(0);
    expect(prod.ins.ok).toBe(false);
    expect(allowed(prod.upd)).toBe(false);
  });

  it("inloggningskolumnerna (auth_user_id, is_tester) ändras bara av servern", async () => {
    const res = await asPersona(findPersona("u-sara"), async (tx) => ({
      tester: await attempt(tx, "update public.profiles set is_tester = true where id = 'u-sara'"),
      auth: await attempt(tx, "update public.profiles set auth_user_id = gen_random_uuid() where id = 'u-sara'"),
      phone: await attempt(tx, "update public.profiles set phone = '08-111 11 11' where id = 'u-sara'"),
    }));
    expect(res.tester.ok).toBe(false);
    expect(res.auth.ok).toBe(false);
    expect(allowed(res.phone)).toBe(true);
    const admin = await asPersona(findPersona("u-robin"), (tx) => attempt(tx, "update public.profiles set is_tester = true where id = 'k-maria'"));
    expect(admin.ok).toBe(false);
  });

  it("mm.claim_jobs hämtar jobb med radlås en gång, och bara service role får anropa den", async () => {
    const res = await asUser(db, null, async (tx) => {
      await tx.exec(`insert into public.jobs (id, kind, payload, status, attempts, run_after, last_error, created_at, created_by, finished_at) values
        ('job-1', 'send_message', '{}', 'queued', 0, '2027-02-01T09:00', null, '2027-02-01T09:00', null, null),
        ('job-2', 'send_message', '{}', 'queued', 0, '2027-02-01T10:00', null, '2027-02-01T09:00', null, null),
        ('job-3', 'send_message', '{}', 'queued', 5, '2027-02-01T09:00', null, '2027-02-01T09:00', null, null)`);
      const first = (await tx.query<{ id: string; status: string; attempts: number }>("select id, status, attempts from public.claim_jobs(10, '2027-02-01T09:30'::timestamptz)")).rows;
      const second = (await tx.query<{ id: string }>("select id from mm.claim_jobs(10, '2027-02-01T09:30'::timestamptz)")).rows;
      const later = (await tx.query<{ id: string }>("select id from mm.claim_jobs(10, '2027-02-01T09:45'::timestamptz)")).rows;
      return { first, second, later };
    }, { role: "service_role" });
    expect(res.first).toEqual([{ id: "job-1", status: "running", attempts: 1 }]);
    expect(res.second).toEqual([]);
    // job-1 har fastnat i running i mer än 10 minuter och hämtas igen; job-2 är fortfarande inte dags
    expect(res.later.map((r) => r.id)).toEqual(["job-1"]);
    const denied = await asPersona(findPersona("u-robin"), (tx) => attempt(tx, "select * from public.claim_jobs(1)"));
    expect(denied.ok).toBe(false);
  });

  it("mm.next_case_number ger löpnummer per avtal och år (bara service role)", async () => {
    const res = await asUser(db, null, async (tx) => {
      const a = (await tx.query<{ n: number }>("select public.next_case_number('c-bot', 2027) as n")).rows[0].n;
      const b = (await tx.query<{ n: number }>("select public.next_case_number('c-bot', 2027) as n")).rows[0].n;
      const c = (await tx.query<{ n: number }>("select public.next_case_number('c-bot', 2031) as n")).rows[0].n;
      return { a, b, c };
    }, { role: "service_role" });
    const start = data.case_counters.find((x) => x.id === "c-bot:2027")!.lastValue;
    expect(res).toEqual({ a: start + 1, b: start + 2, c: 1 });
    const denied = await asPersona(findPersona("u-sara"), (tx) => attempt(tx, "select public.next_case_number('c-bot', 2027)"));
    expect(denied.ok).toBe(false);
  });

  it("testklockan: mm.app_now() startar på testtiden när seeden lästes in", async () => {
    const r = await db.query<{ t: string }>("select to_char(mm.app_now() at time zone 'Europe/Stockholm', 'YYYY-MM-DD\"T\"HH24:MI') as t");
    expect(r.rows[0].t >= "2027-02-01T09:12" && r.rows[0].t <= "2027-02-01T09:20").toBe(true);
  });
});

// ================================================================ Kontaktvägen på deltagarkortet (0032, coachmötet 2026-10-09)
describe("kontaktvägen (0032): vem ändrar deltagarens kontaktuppgifter – samma regler i RLS, triggern och policy.ts", () => {
  const NADIA = "case-260143";
  const person = () => raw.get("persons", raw.get("cases", NADIA)!.personId)!;
  /** policy.ts: läsrätt på den befintliga raden och skrivrätt på den nya. */
  const memWrite = (row: Tables["persons"], key: string) => {
    const a = findPersona(key).actor;
    return canReadRow("persons", raw.get("persons", row.id)!, a, raw) && canWriteRow("persons", row, a, raw);
  };
  const changes = (p: Tables["persons"]) => ({
    contact: { sql: "update public.persons set preferred_contact = 'email', phone = '', email = 'ny@example.invalid', address = null where id = $1", row: { ...p, preferredContact: "email" as const, phone: "", email: "ny@example.invalid", address: null } },
    phone: { sql: "update public.persons set phone = '070-000 00 09' where id = $1", row: { ...p, phone: "070-000 00 09" } },
    name: { sql: "update public.persons set first_name = 'Annat' where id = $1", row: { ...p, firstName: "Annat" } },
    language: { sql: "update public.persons set language = 'engelska', phone = '070-000 00 09' where id = $1", row: { ...p, language: "engelska", phone: "070-000 00 09" } },
  });

  it("systemadministratören ändrar bara kontaktuppgifterna; samordnare, avtalsansvarig och coach som förut; ekonom och chef aldrig", async () => {
    const p = person();
    const c = changes(p);
    const expected: Record<string, Record<keyof typeof c, boolean>> = {
      "u-robin|admin": { contact: true, phone: true, name: false, language: false },
      "u-sara|samordnare": { contact: true, phone: true, name: true, language: true },
      "u-johan|avtalsansvarig": { contact: true, phone: true, name: true, language: true },
      "u-amira|coach": { contact: true, phone: true, name: true, language: true },
      "u-lars|ekonom": { contact: false, phone: false, name: false, language: false },
      "u-karin|chef": { contact: false, phone: false, name: false, language: false },
    };
    for (const [key, want] of Object.entries(expected)) {
      const got = await asPersona(findPersona(key), async (tx) => {
        const out: Record<string, boolean> = {};
        for (const [k, v] of Object.entries(c)) out[k] = allowed(await attempt(tx, v.sql, [p.id]));
        return out;
      });
      expect(got, key).toEqual(want);
      const mem = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, memWrite(v.row, key)]));
      expect(mem, key).toEqual(want);
    }
  });

  it("triggern stoppar systemadministratörens ändring av annat än kontaktuppgifterna med ett behörighetsfel (42501)", async () => {
    const p = person();
    const res = await asPersona(findPersona("u-robin|admin"), (tx) => attempt(tx, "update public.persons set first_name = 'Annat' where id = $1", [p.id]));
    expect(res).toMatchObject({ ok: false, code: "42501" });
    // Servern (service role) påverkas inte av triggern.
    const service = await asUser(db, null, (tx) => attempt(tx, "update public.persons set first_name = 'Annat' where id = $1", [p.id]), { role: "service_role" });
    expect(service).toMatchObject({ ok: true, rows: 1 });
  });

  it("den vilande spärren: i ett skyddat ärende ändrar systemadministratören ingenting (åtkomsten är 'restricted')", async () => {
    const p = SKYDDAD_PERSON;
    const res = await asPersona(findPersona("u-robin|admin"), (tx) => attempt(tx, "update public.persons set phone = '070-000 00 09' where id = $1", [p.id]));
    expect(allowed(res)).toBe(false);
    expect(canWriteRow("persons", { ...raw.get("persons", p.id)!, phone: "070-000 00 09" }, findPersona("u-robin|admin").actor, raw)).toBe(false);
  });
});

// ================================================================ Fria anteckningar (0019, beslut 2026-10-01)
describe("anteckningar (0019): läsning, skrivning och dölja – samma regler i RLS, triggern och policy.ts", () => {
  const NADIA = "case-260143";
  const SKYDDAD = "case-260120";
  const note = (id: string) => raw.get("case_notes", id)!;
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort();
  const pgNotes = (userId: string, opts?: Parameters<typeof asUser>[3]) =>
    opts ? asUser(db, authOf(userId), async (tx) => (await tx.query<{ id: string }>("select id from public.case_notes order by id")).rows.map((r) => r.id), opts)
      : asPersona(findPersona(userId), async (tx) => (await tx.query<{ id: string }>("select id from public.case_notes order by id")).rows.map((r) => r.id));
  const memNotes = async (userId: string, rawOverride?: RawAccess<Tables>) =>
    ids(data.case_notes.filter((n) => canReadRow("case_notes", n, actorOf(findPersona(userId)), rawOverride ?? raw)));

  it("testdatat har anteckningar för full och team, en borttagen och en i det skyddade ärendet", () => {
    expect(data.case_notes.filter((n) => n.caseId === NADIA).map((n) => [n.audience, !!n.removedAt]).sort()).toEqual([["full", false], ["full", false], ["team", false], ["team", true]]);
    expect(note("note-skyddad")).toMatchObject({ caseId: SKYDDAD, audience: "full", authorId: "u-erik" });
  });

  it("läsning per roll: coach och handledare alla anteckningar i avtalet (beslut 2026-10-09), ekonom och kommunen inget, skyddat ärende bara namngivna", async () => {
    const open = data.case_notes.filter((n) => n.caseId !== SKYDDAD).map((n) => n.id).sort();
    // note-byte-linnea: motiveringen till testdatats byte av yrkesområde (Karims beslut 2026-10-22); note-startdatum-0031:
    // motiveringen till testdatats ändring av startdatum (Karims beslut 2026-10-29).
    expect(open).toEqual([
      "note-byte-linnea", "note-mehmet-handledare", "note-nadia-borttagen", "note-nadia-kommun", "note-nadia-praktiskt", "note-nadia-samtal", "note-startdatum-0031",
    ]);
    const expected: Record<string, string[]> = {
      // Amira är huvudcoach för Nadia och Mehmet; Petra (coach, och i den vilande rollen handledare) och Leila läser samma
      // anteckningar – men inte det skyddade ärendets (vilande spärr: bara namngiven huvudcoach Erik och avtalsansvarig).
      "u-amira": open, "u-petra": open, [SUPERVISOR]: open, "u-leila": open,
      "u-lars": [], "k-maria": [], "k-omar": [],
      "u-erik": [...data.case_notes.map((n) => n.id)].sort(),
      "u-johan": [...data.case_notes.map((n) => n.id)].sort(),
      "u-sara": open, "u-karin": open, "u-robin": open,
    };
    for (const [userId, want] of Object.entries(expected)) {
      expect(await pgNotes(userId), userId).toEqual(want);
      expect(await memNotes(userId), userId).toEqual(want);
    }
  });

  it("kommunen läser inga anteckningar – inte heller när avtalet har seesCoachNotes: true", async () => {
    const before = async (tx: Tx) => {
      await tx.query("update public.contracts set config = jsonb_set(config, '{customerVisibility,seesCoachNotes}', 'true'::jsonb) where id = 'c-bot'");
    };
    const bot = raw.get("contracts", "c-bot")!;
    const open = { ...bot, config: { ...bot.config, customerVisibility: { ...bot.config.customerVisibility!, seesCoachNotes: true } } };
    const rawOpen: RawAccess<Tables> = { ...raw, get: ((t: TableName, id: string) => (t === "contracts" && id === "c-bot" ? open : raw.get(t as never, id))) as RawAccess<Tables>["get"] };
    for (const userId of ["k-maria", "k-ahmed", "k-omar"]) {
      expect(await pgNotes(userId, { before }), userId).toEqual([]);
      expect(await memNotes(userId, rawOpen), userId).toEqual([]);
    }
  });

  /** Kör satsen som personen i Postgres och samma rad i policy.ts – svaren ska vara lika. */
  const both = async (userId: string, sql: string, params: unknown[], row: Tables["case_notes"], opts: { team?: boolean } = {}) => {
    const p = findPersona(userId);
    const extraTeam = opts.team ? [{ id: "ct-x-leila", caseId: NADIA, userId: "u-leila", role: "employer_matcher" as const }] : [];
    const st = opts.team ? new MemoryStore<Tables>({ ...data, case_team: [...data.case_team, ...extraTeam] }) : store;
    const r = st.raw();
    const cur = r.get("case_notes", row.id);
    const mem = (cur ? canReadRow("case_notes", cur, actorOf(p), r) : true) && canWriteRow("case_notes", row, actorOf(p), r);
    // Coach i teamet utan att vara huvudcoach: testdatat har ingen sådan, så en teamrad läggs in i samma transaktion.
    const pg = opts.team
      ? await asUser(db, authOf(userId), (tx) => attempt(tx, sql, params), {
          before: async (tx) => { await tx.query("insert into public.case_team (id, case_id, user_id, role) values ('ct-x-leila', $1, 'u-leila', 'employer_matcher')", [NADIA]); },
        })
      : await asPersona(p, (tx) => attempt(tx, sql, params));
    return { pg: allowed(pg), mem };
  };
  const at = "2027-02-01T09:30";
  const insertNote = (id: string, caseId: string, contractId: string, authorId: string, audience: string, extra = "") =>
    `insert into public.case_notes (id, contract_id, case_id, author_id, occurred_on, kind, audience, body, created_at, updated_at, removed_at, removed_by)
     values ('${id}', '${contractId}', '${caseId}', '${authorId}', '2027-01-30', 'other', '${audience}', 'Text', '${at}', ${extra || "null, null, null"})`;
  const newRow = (id: string, caseId: string, contractId: string, authorId: string, audience: "full" | "team", patch: Partial<Tables["case_notes"]> = {}): Tables["case_notes"] => ({
    id, contractId, caseId, authorId, occurredOn: "2027-01-30", kind: "other", audience, body: "Text", createdAt: at, updatedAt: null, removedAt: null, removedBy: null, ...patch,
  });

  it("ny anteckning: tillåten i eget namn (handledaren också 'full' sedan 2026-10-09) – nekas för annan författare, fel avtal och borttagen/ändrad vid start", async () => {
    const cases: [string, string, Tables["case_notes"], boolean][] = [
      ["u-amira", insertNote("n-t1", NADIA, "c-bot", "u-amira", "full"), newRow("n-t1", NADIA, "c-bot", "u-amira", "full"), true],
      [SUPERVISOR, insertNote("n-t2", NADIA, "c-bot", "u-petra", "team"), newRow("n-t2", NADIA, "c-bot", "u-petra", "team"), true],
      [SUPERVISOR, insertNote("n-t3", NADIA, "c-bot", "u-petra", "full"), newRow("n-t3", NADIA, "c-bot", "u-petra", "full"), true],
      ["u-amira", insertNote("n-t4", NADIA, "c-bot", "u-sara", "full"), newRow("n-t4", NADIA, "c-bot", "u-sara", "full"), false],
      ["u-amira", insertNote("n-t5", NADIA, "c-ny", "u-amira", "full"), newRow("n-t5", NADIA, "c-ny", "u-amira", "full"), false],
      ["u-amira", insertNote("n-t6", NADIA, "c-bot", "u-amira", "full", `null, '${at}', 'u-amira'`), newRow("n-t6", NADIA, "c-bot", "u-amira", "full", { removedAt: at, removedBy: "u-amira" }), false],
      ["u-amira", insertNote("n-t7", NADIA, "c-bot", "u-amira", "full", `'${at}', null, null`), newRow("n-t7", NADIA, "c-bot", "u-amira", "full", { updatedAt: at }), false],
      ["u-karin", insertNote("n-t8", NADIA, "c-bot", "u-karin", "full"), newRow("n-t8", NADIA, "c-bot", "u-karin", "full"), false],
      ["u-robin", insertNote("n-t9", NADIA, "c-bot", "u-robin", "full"), newRow("n-t9", NADIA, "c-bot", "u-robin", "full"), false],
      ["u-lars", insertNote("n-t10", NADIA, "c-bot", "u-lars", "team"), newRow("n-t10", NADIA, "c-bot", "u-lars", "team"), false],
      ["k-maria", insertNote("n-t11", NADIA, "c-bot", "k-maria", "team"), newRow("n-t11", NADIA, "c-bot", "k-maria", "team"), false],
      ["u-sara", insertNote("n-t12", SKYDDAD, "c-bot", "u-sara", "full"), newRow("n-t12", SKYDDAD, "c-bot", "u-sara", "full"), false],
      ["u-erik", insertNote("n-t13", SKYDDAD, "c-bot", "u-erik", "full"), newRow("n-t13", SKYDDAD, "c-bot", "u-erik", "full"), true],
    ];
    for (const [userId, sql, row, want] of cases) {
      const r = await both(userId, sql, [], row);
      expect(r, `${userId} ${row.id}`).toEqual({ pg: want, mem: want });
    }
  });

  it("ändra: bara författaren; ärende, avtal och författare ändras aldrig; en borttagen anteckning är låst", async () => {
    const samtal = note("note-nadia-samtal");
    const gone = note("note-nadia-borttagen");
    const cases: [string, string, Tables["case_notes"], boolean][] = [
      ["u-amira", "update public.case_notes set body = 'Ny text' where id = 'note-nadia-samtal'", { ...samtal, body: "Ny text" }, true],
      ["u-sara", "update public.case_notes set body = 'Ny text' where id = 'note-nadia-samtal'", { ...samtal, body: "Ny text" }, false],
      ["u-johan", "update public.case_notes set kind = 'practical' where id = 'note-nadia-samtal'", { ...samtal, kind: "practical" }, false],
      ["u-amira", "update public.case_notes set case_id = 'case-260130' where id = 'note-nadia-samtal'", { ...samtal, caseId: "case-260130" }, false],
      ["u-amira", "update public.case_notes set contract_id = 'c-ny' where id = 'note-nadia-samtal'", { ...samtal, contractId: "c-ny" }, false],
      ["u-amira", "update public.case_notes set author_id = 'u-sara' where id = 'note-nadia-samtal'", { ...samtal, authorId: "u-sara" }, false],
      ["u-amira", "update public.case_notes set body = 'Ny text' where id = 'note-nadia-borttagen'", { ...gone, body: "Ny text" }, false],
      ["u-amira", "update public.case_notes set removed_at = null, removed_by = null where id = 'note-nadia-borttagen'", { ...gone, removedAt: null, removedBy: null }, false],
      ["u-sara", "update public.case_notes set removed_at = null, removed_by = null where id = 'note-nadia-borttagen'", { ...gone, removedAt: null, removedBy: null }, false],
      ["u-amira", "delete from public.case_notes where id = 'note-nadia-samtal'", samtal, false],
    ];
    for (const [userId, sql, row, want] of cases) {
      const r = await both(userId, sql, [], row);
      expect(r, `${userId}: ${sql}`).toEqual({ pg: want, mem: want });
    }
    // Ingen hård radering i minnesläget heller: MemoryRepo.remove() nekas av samma regel (raden ändras inte).
    expect(canWriteRow("case_notes", samtal, actorOf(findPersona("u-amira")), raw)).toBe(false);
  });

  it("dölja: författaren och samordnare/avtalsansvarig i eget namn – aldrig handledare, coach i teamet, ekonom, chef, admin eller kommunen", async () => {
    const praktiskt = note("note-nadia-praktiskt");
    const skyddad = note("note-skyddad");
    const hide = (id: string, by: string) => `update public.case_notes set removed_at = '${at}', removed_by = '${by}' where id = '${id}'`;
    const hidden = (n: Tables["case_notes"], by: string): Tables["case_notes"] => ({ ...n, removedAt: at, removedBy: by });
    const cases: [string, string, Tables["case_notes"], boolean, { team?: boolean }?][] = [
      ["u-amira", hide(praktiskt.id, "u-amira"), hidden(praktiskt, "u-amira"), true],
      ["u-sara", hide(praktiskt.id, "u-sara"), hidden(praktiskt, "u-sara"), true],
      ["u-johan", hide(praktiskt.id, "u-johan"), hidden(praktiskt, "u-johan"), true],
      ["u-sara", hide(praktiskt.id, "u-amira"), hidden(praktiskt, "u-amira"), false], // inte i någon annans namn
      ["u-sara", `update public.case_notes set removed_at = '${at}', removed_by = 'u-sara', body = 'Ändrad' where id = '${praktiskt.id}'`, { ...hidden(praktiskt, "u-sara"), body: "Ändrad" }, false],
      ["u-sara", `update public.case_notes set removed_by = 'u-sara' where id = '${praktiskt.id}'`, { ...praktiskt, removedBy: "u-sara" }, false],
      [SUPERVISOR, hide(praktiskt.id, "u-petra"), hidden(praktiskt, "u-petra"), false],
      ["u-leila", hide(praktiskt.id, "u-leila"), hidden(praktiskt, "u-leila"), false, { team: true }],
      ["u-lars", hide(praktiskt.id, "u-lars"), hidden(praktiskt, "u-lars"), false],
      ["u-karin", hide(praktiskt.id, "u-karin"), hidden(praktiskt, "u-karin"), false],
      ["u-robin", hide(praktiskt.id, "u-robin"), hidden(praktiskt, "u-robin"), false],
      ["k-maria", hide(praktiskt.id, "k-maria"), hidden(praktiskt, "k-maria"), false],
      // Skyddat ärende: avtalsansvarig (full) får dölja, samordnaren (bara ärendenumret) får inte.
      ["u-johan", hide(skyddad.id, "u-johan"), hidden(skyddad, "u-johan"), true],
      ["u-sara", hide(skyddad.id, "u-sara"), hidden(skyddad, "u-sara"), false],
      [SUPERVISOR, hide("note-mehmet-handledare", "u-petra"), hidden(note("note-mehmet-handledare"), "u-petra"), true],
    ];
    for (const [userId, sql, row, want, opts] of cases) {
      const r = await both(userId, sql, [], row, opts);
      expect(r, `${userId}: ${sql}`).toEqual({ pg: want, mem: want });
    }
  });

  it("reset_test_data tömmer anteckningarna (nya tabeller töms automatiskt)", async () => {
    const n = await asUser(db, null, async (tx) => {
      await tx.query("select public.reset_test_data('2027-02-01T09:12')");
      return (await tx.query<{ n: number }>("select count(*)::int as n from public.case_notes")).rows[0].n;
    }, { role: "service_role" });
    expect(n).toBe(0);
  });

  it("0020: talen för tydlig och någon progression läses ur avtalets fritext när de saknas – annars orört", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0020_progressionsgranser.sql`, "utf8");
    const res = await asUser(db, null, async (tx) => {
      // Som en äldre konfiguration i testmiljön: fritexten finns, talen saknas.
      await tx.query(`update public.contracts set config = jsonb_set(config #- '{progression,clearFromLevel}' #- '{progression,anyFromLevel}', '{progression,statDefinition}',
        '{"clear":"minst ett område på nivå >= 2","any":"minst ett område på nivå >= 1"}'::jsonb) where id = 'c-bot'`);
      await tx.exec(sql);
      const after = (await tx.query<{ p: Record<string, unknown> }>("select config -> 'progression' as p from public.contracts where id = 'c-bot'")).rows[0].p;
      await tx.exec(sql); // idempotent
      const again = (await tx.query<{ p: Record<string, unknown> }>("select config -> 'progression' as p from public.contracts where id = 'c-bot'")).rows[0].p;
      const draft = (await tx.query<{ c: unknown }>("select config -> 'progression' as c from public.contracts where id = 'c-ny'")).rows[0].c;
      return { after, again, draft };
    }, { role: "service_role" });
    expect(res.after).toMatchObject({ clearFromLevel: 2, anyFromLevel: 1 });
    expect(res.again).toEqual(res.after);
    expect(res.draft).toBeNull();
    const cfg = { ...data.contracts.find((c) => c.id === "c-bot")!.config, progression: res.after };
    expect(() => requireOperational(cfg as never)).not.toThrow();
  });
});

// ================================================================ Sparade rapporter (0021)
describe("sparade rapporter (0021): läsning, skrivning och delning – samma regler i RLS, triggern och policy.ts", () => {
  const sr = (id: string) => raw.get("saved_reports", id)!;
  const pgSaved = (userId: string) => asPersona(findPersona(userId), async (tx) => (await tx.query<{ id: string }>("select id from public.saved_reports order by id")).rows.map((r) => r.id));
  const memSaved = (userId: string) => data.saved_reports.filter((x) => canReadRow("saved_reports", x, actorOf(findPersona(userId)), raw)).map((x) => x.id).sort();
  const at = "2027-02-01T09:30";

  it("läsning per testperson: byggrollerna egna och delade inom Miljonbemanning (också arkiverade) – aldrig kommunen", async () => {
    const bot = (ids: string[]) => ids.sort();
    const expected: Record<string, string[]> = {
      "u-sara": bot(["sr-seed-privat", "sr-seed-mb", "sr-seed-kommun", "sr-x-arkiv", "sr-x-sara-mb"]),
      "u-karin": bot(["sr-seed-mb", "sr-seed-kommun", "sr-x-arkiv", "sr-x-sara-mb"]),
      "u-johan": bot(["sr-seed-mb", "sr-seed-kommun", "sr-x-arkiv", "sr-x-sara-mb", "sr-x-ny"]),
      "u-robin": [], "u-amira": [], "u-petra": [], [SUPERVISOR]: [], "u-lars": [], "k-maria": [], "k-omar": [], "tester-karim": [],
    };
    for (const [userId, want] of Object.entries(expected)) {
      expect(await pgSaved(userId), userId).toEqual(want);
      expect(memSaved(userId), userId).toEqual(want);
    }
  });

  /** Kör satsen som personen i Postgres och samma rad i policy.ts – svaren ska vara lika. */
  const both = async (userId: string, sql: string, row: Tables["saved_reports"]) => {
    const p = findPersona(userId);
    const cur = raw.get("saved_reports", row.id);
    const mem = (cur ? canReadRow("saved_reports", cur, actorOf(p), raw) : true) && canWriteRow("saved_reports", row, actorOf(p), raw);
    const pg = await asPersona(p, (tx) => attempt(tx, sql));
    return { pg: allowed(pg), mem };
  };
  const insert = (r: Tables["saved_reports"]) => insertSql("saved_reports", r as unknown as Record<string, unknown>);
  const row = (id: string, ownerId: string, visibility: Tables["saved_reports"]["visibility"], sharedBy: string | null, patch: Partial<Tables["saved_reports"]> = {}): Tables["saved_reports"] => ({
    id, contractId: "c-bot", ownerId, title: "Ny rapport", templateKey: null, definition: { v: 1, dataset: "avslut" }, visibility, createdAt: at, updatedAt: null, updatedBy: null,
    sharedAt: sharedBy ? at : null, sharedBy, archivedAt: null, archivedBy: null, ...patch,
  });

  it("ny rad: i eget namn – ingen delar med kommunen (0026), delningen i eget namn, ingen ändrad eller arkiverad", async () => {
    const cases: [string, Tables["saved_reports"], boolean][] = [
      ["u-sara", row("n-1", "u-sara", "private", null), true],
      ["u-karin", row("n-2", "u-karin", "mb", "u-karin"), true],
      ["u-johan", row("n-3", "u-johan", "customer" as never, "u-johan"), false],
      ["u-sara", row("n-4", "u-sara", "customer" as never, "u-sara"), false],
      ["u-karin", row("n-5", "u-karin", "customer" as never, "u-karin"), false],
      ["u-sara", row("n-6", "u-karin", "private", null), false],
      ["u-sara", row("n-7", "u-sara", "mb", "u-karin"), false],
      ["u-sara", row("n-8", "u-sara", "private", "u-sara"), false],
      ["u-sara", row("n-9", "u-sara", "private", null, { archivedAt: at, archivedBy: "u-sara" }), false],
      ["u-sara", row("n-10", "u-sara", "private", null, { updatedAt: at, updatedBy: "u-sara" }), false],
      ["u-sara", row("n-11", "u-sara", "private", null, { templateKey: "Anna Andersson" }), false],
      ["u-johan", row("n-12", "u-johan", "customer" as never, "u-johan", { contractId: "c-ny" }), false],
      ["u-robin", row("n-13", "u-robin", "private", null), false],
      ["u-amira", row("n-14", "u-amira", "private", null), false],
      ["u-lars", row("n-15", "u-lars", "private", null), false],
      ["k-maria", row("n-16", "k-maria", "private", null), false],
      // Titelns längd räknas i tecken som char_length (kodpunkter): "a📊" och "📊📊" är 2 tecken i Postgres (3 och 4 i JavaScript).
      ["u-sara", row("n-17", "u-sara", "private", null, { title: "a📊" }), false],
      ["u-sara", row("n-18", "u-sara", "private", null, { title: "📊📊" }), false],
      ["u-sara", row("n-19", "u-sara", "private", null, { title: "ab📊" }), true],
      ["u-sara", row("n-20", "u-sara", "private", null, { title: "📊".repeat(80) }), true],
      ["u-sara", row("n-21", "u-sara", "private", null, { title: "📊".repeat(81) }), false],
    ];
    for (const [userId, r, want] of cases) expect(await both(userId, insert(r), r), `${userId} ${r.id}`).toEqual({ pg: want, mem: want });
  });

  it("ändringar som nekas: fasta fält, delning i någon annans namn, tom ändring, mallnyckel, innehåll av någon annan än ägaren, privat av avtalsansvarig, arkiverad rad, delete", async () => {
    const privat = sr("sr-seed-privat");
    const mb = sr("sr-seed-mb");
    const saras = sr("sr-x-sara-mb");
    const arkiv = sr("sr-x-arkiv");
    const upd = (id: string, set: string) => `update public.saved_reports set ${set} where id = '${id}'`;
    const cases: [string, string, Tables["saved_reports"], boolean][] = [
      ["u-sara", upd(privat.id, "owner_id = 'u-karin'"), { ...privat, ownerId: "u-karin" }, false],
      ["u-sara", upd(privat.id, "contract_id = 'c-ny'"), { ...privat, contractId: "c-ny" }, false],
      ["u-sara", upd(privat.id, `created_at = '${at}'`), { ...privat, createdAt: at }, false],
      ["u-sara", upd(privat.id, `visibility = 'mb', shared_at = '${at}', shared_by = 'u-karin'`), { ...privat, visibility: "mb", sharedAt: at, sharedBy: "u-karin" }, false],
      ["u-sara", upd(privat.id, "visibility = 'mb'"), { ...privat, visibility: "mb" }, false],
      ["u-johan", upd(mb.id, "visibility = 'customer'"), { ...mb, visibility: "customer" as never }, false],
      ["u-karin", upd(mb.id, `shared_at = '${at}'`), { ...mb, sharedAt: at }, false],
      ["u-sara", upd(privat.id, "title = title"), privat, false],
      ["u-sara", upd(privat.id, "template_key = 'Anna Andersson'"), { ...privat, templateKey: "Anna Andersson" }, false],
      ["u-johan", upd(saras.id, `title = 'Ändrad', updated_at = '${at}', updated_by = 'u-johan'`), { ...saras, title: "Ändrad", updatedAt: at, updatedBy: "u-johan" }, false],
      // Delningen med kommunen är borttagen (0026) – inte heller avtalsansvarig i eget namn.
      ["u-johan", upd(mb.id, `visibility = 'customer', shared_at = '${at}', shared_by = 'u-johan'`), { ...mb, visibility: "customer" as never, sharedAt: at, sharedBy: "u-johan" }, false],
      ["u-sara", upd(saras.id, `visibility = 'customer', shared_at = '${at}', shared_by = 'u-sara'`), { ...saras, visibility: "customer" as never, sharedAt: at, sharedBy: "u-sara" }, false],
      ["u-johan", upd(mb.id, `title = 'Ändrad', updated_at = '${at}', updated_by = 'u-johan'`), { ...mb, title: "Ändrad", updatedAt: at, updatedBy: "u-johan" }, false],
      ["u-johan", upd(mb.id, `visibility = 'private', shared_at = '${at}', shared_by = 'u-johan'`), { ...mb, visibility: "private", sharedAt: at, sharedBy: "u-johan" }, false],
      ["u-karin", upd(arkiv.id, `title = 'Ändrad', updated_at = '${at}', updated_by = 'u-karin'`), { ...arkiv, title: "Ändrad", updatedAt: at, updatedBy: "u-karin" }, false],
      ["u-karin", upd(mb.id, `updated_at = '${at}', updated_by = 'u-sara', title = 'X ändrad'`), { ...mb, updatedAt: at, updatedBy: "u-sara", title: "X ändrad" }, false],
      ["u-karin", `delete from public.saved_reports where id = '${mb.id}'`, mb, false],
      // Tillåtna: ägaren ändrar sin egen (också den som avtalsansvarig delade), avtalsansvarig arkiverar.
      ["u-sara", upd(privat.id, `title = 'Ändrad', updated_at = '${at}', updated_by = 'u-sara'`), { ...privat, title: "Ändrad", updatedAt: at, updatedBy: "u-sara" }, true],
      ["u-sara", upd(saras.id, `title = 'Ändrad', updated_at = '${at}', updated_by = 'u-sara'`), { ...saras, title: "Ändrad", updatedAt: at, updatedBy: "u-sara" }, true],
      ["u-johan", upd(mb.id, `archived_at = '${at}', archived_by = 'u-johan'`), { ...mb, archivedAt: at, archivedBy: "u-johan" }, true],
      ["u-johan", upd(saras.id, `archived_at = '${at}', archived_by = 'u-johan'`), { ...saras, archivedAt: at, archivedBy: "u-johan" }, true],
    ];
    for (const [userId, sql, r, want] of cases) expect(await both(userId, sql, r), `${userId}: ${sql}`).toEqual({ pg: want, mem: want });
    // Ingen hård radering i minnesläget heller: MemoryRepo.remove() nekas av samma regel (raden ändras inte).
    expect(canWriteRow("saved_reports", mb, actorOf(findPersona("u-karin")), raw)).toBe(false);
  });

  it("samma person ändrar delningen två gånger inom samma minut och ägaren arkiverar sin rad – och läser tillbaka den (update … select)", async () => {
    const mb = sr("sr-seed-mb");
    const shareTo = (v: string) => `update public.saved_reports set visibility = '${v}', shared_at = '${at}', shared_by = 'u-karin' where id = '${mb.id}' returning id`;
    const pg = await asPersona(findPersona("u-karin"), async (tx) => ({
      first: await attempt(tx, shareTo("private"), [], { keep: true }),
      second: await attempt(tx, shareTo("mb"), [], { keep: true }),
      archive: await attempt(tx, `update public.saved_reports set archived_at = '${at}', archived_by = 'u-karin' where id = '${mb.id}' returning *`, [], { keep: true }),
      readBack: (await tx.query<{ id: string }>("select id from public.saved_reports where id = $1", [mb.id])).rows.length,
    }));
    expect(pg.first).toMatchObject({ ok: true, rows: 1 });
    expect(pg.second).toMatchObject({ ok: true, rows: 1 });
    expect(pg.archive).toMatchObject({ ok: true, rows: 1 });
    expect(pg.readBack).toBe(1);
    // policy.ts med samma steg.
    const step1 = { ...mb, visibility: "private" as const, sharedAt: at, sharedBy: "u-karin" };
    const karin = actorOf(findPersona("u-karin"));
    expect(canWriteRow("saved_reports", step1, karin, raw)).toBe(true);
    const after1: RawAccess<Tables> = { ...raw, get: ((t: TableName, id: string) => (t === "saved_reports" && id === mb.id ? step1 : raw.get(t as never, id))) as RawAccess<Tables>["get"] };
    const step2 = { ...step1, visibility: "mb" as const };
    expect(canWriteRow("saved_reports", step2, karin, after1)).toBe(true);
    const after2: RawAccess<Tables> = { ...raw, get: ((t: TableName, id: string) => (t === "saved_reports" && id === mb.id ? step2 : raw.get(t as never, id))) as RawAccess<Tables>["get"] };
    const archived = { ...step2, archivedAt: at, archivedBy: "u-karin" };
    expect(canWriteRow("saved_reports", archived, karin, after2)).toBe(true);
    expect(canReadRow("saved_reports", archived, karin, after2)).toBe(true);
  });

  it("reset_test_data tömmer de sparade rapporterna (nya tabeller töms automatiskt)", async () => {
    const n = await asUser(db, null, async (tx) => {
      await tx.query("select public.reset_test_data('2027-02-01T09:12')");
      return (await tx.query<{ n: number }>("select count(*)::int as n from public.saved_reports")).rows[0].n;
    }, { role: "service_role" });
    expect(n).toBe(0);
  });

  it("kontrollen tillåter bara private och mb – inte ens servern sparar en rapport delad med kommunen (0026)", async () => {
    const r = row("n-kommun", "u-johan", "customer" as never, "u-johan");
    const res = await asUser(db, null, (tx) => attempt(tx, insert(r)), { role: "service_role" });
    expect(res).toMatchObject({ ok: false, code: "23514" });
  });
});

// ================================================================ Grupper, nivåer och taggar (0031)
describe("grupper, nivåer och taggar (0031): läsning och skrivning – samma regler i RLS, triggrarna och policy.ts", () => {
  const NADIA = "case-260143";
  const AMAL = "case-270012";
  const SKYDDAD = SKYDDAD_CASE.id;
  const at = "2027-02-01T09:30";
  const sorted = (xs: string[]) => [...xs].sort();
  const pgIdsOf = (userId: string, t: "groupings" | "grouping_members") =>
    asPersona(findPersona(userId), async (tx) => (await tx.query<{ id: string }>(`select id from public.${t} order by id`)).rows.map((r) => r.id));
  const memIdsOf = (userId: string, t: "groupings" | "grouping_members") =>
    sorted((data[t] as Tables[typeof t][]).filter((x) => canReadRow(t, x as never, actorOf(findPersona(userId)), raw)).map((x) => x.id));

  it("testdatat: standardvärdena (fem nivåer, Vill arbeta), tre gamla grupper – alla arkiverade (0035) – och medlemskap i det skyddade ärendet", () => {
    const bot = data.groupings.filter((g) => g.contractId === "c-bot");
    expect(bot.filter((g) => g.kind === "level").map((g) => g.name)).toEqual([
      "Nivå 1 – Långt från arbete", "Nivå 2 – Behöver stöd för att komma igång", "Nivå 3 – På väg", "Nivå 4 – Nära arbete", "Nivå 5 – Redo för arbete",
    ]);
    expect(bot.filter((g) => g.kind === "tag").map((g) => `${g.category}: ${g.name}`)).toEqual(["Vill arbeta: Heltid", "Vill arbeta: Deltid", "Vill arbeta: Vet inte än"]);
    expect(bot.filter((g) => g.kind === "group").map((g) => [g.name, !!g.archivedAt])).toEqual([["Måndagsgruppen", true], ["Lagergruppen", true], ["Höstgruppen 2026", true]]);
    // Fria grupper finns inte längre (Karims beslut 2026-10-22): inga aktiva medlemskap i grupper – bara historik.
    expect(data.grouping_members.filter((m) => m.kind === "group" && m.removedAt == null)).toEqual([]);
    expect(data.grouping_members.some((m) => m.kind === "group" && m.removedAt != null)).toBe(true);
    expect(data.grouping_members.some((m) => m.caseId === SKYDDAD && m.removedAt == null)).toBe(true);
    expect(data.grouping_members.some((m) => m.removedAt != null)).toBe(true);
  });

  it("läsning per roll: MB utom ekonomen läser grupperingarna och medlemskapen – kommunen, ekonomen och deltagaren inget; skyddat ärende bara namngivna", async () => {
    const botGroupings = sorted(data.groupings.filter((g) => g.contractId === "c-bot").map((g) => g.id));
    const allGroupings = sorted(data.groupings.map((g) => g.id));
    const open = sorted(data.grouping_members.filter((m) => m.caseId !== SKYDDAD).map((m) => m.id));
    const all = sorted(data.grouping_members.map((m) => m.id));
    const expected: Record<string, [string[], string[]]> = {
      "u-sara": [botGroupings, open], "u-amira": [botGroupings, open], "u-petra": [botGroupings, open], "u-karin": [botGroupings, open],
      // Admin: alla avtal (också c-ny) – men det skyddade ärendet bara som ärende (vilande spärr).
      "u-robin": [allGroupings, open],
      // Avtalsansvarig Johan är medlem i c-ny och ser det skyddade ärendet; Erik är namngiven huvudcoach i det.
      "u-johan": [allGroupings, all], "u-erik": [botGroupings, all],
      "u-lars": [[], []], "k-maria": [[], []], "k-omar": [[], []], deltagare: [[], []],
    };
    for (const [userId, [g, m]] of Object.entries(expected)) {
      expect([userId, await pgIdsOf(userId, "groupings")]).toEqual([userId, g]);
      expect([userId, memIdsOf(userId, "groupings")]).toEqual([userId, g]);
      expect([userId, await pgIdsOf(userId, "grouping_members")]).toEqual([userId, m]);
      expect([userId, memIdsOf(userId, "grouping_members")]).toEqual([userId, m]);
    }
  }, 60_000);

  /** Kör satsen som personen i Postgres och samma rad i policy.ts – svaren ska vara lika. */
  async function both<T extends "groupings" | "grouping_members">(t: T, userId: string, sql: string, row: Tables[T]) {
    const p = findPersona(userId);
    const cur = raw.get(t, row.id);
    const mem = (cur ? canReadRow(t, cur, actorOf(p), raw) : true) && canWriteRow(t, row, actorOf(p), raw);
    const pg = await asPersona(p, (tx) => attempt(tx, sql));
    return { pg: allowed(pg), mem };
  }
  const level = (n: number) => `grp-c-bot-niva-${n}`;
  const member = (id: string, caseId: string, groupingId: string, addedBy: string, patch: Partial<Tables["grouping_members"]> = {}): Tables["grouping_members"] => {
    const g = raw.get("groupings", groupingId)!;
    return {
      id, contractId: "c-bot", caseId, groupingId, kind: g.kind, slot: g.kind === "level" ? "level" : g.kind === "tag" ? `tag:${g.category}` : null, addedAt: at, addedBy,
      removedAt: null, removedBy: null, ...patch,
    };
  };
  const insertMember = (r: Tables["grouping_members"]) => insertSql("grouping_members", r as unknown as Record<string, unknown>);

  it("nytt medlemskap: samordnare, avtalsansvarig och coach med full åtkomst i eget namn – aldrig admin (läsläge), handledare, chef, ekonom eller kommunen", async () => {
    const cases: [string, Tables["grouping_members"], boolean][] = [
      ["u-amira", member("gm-t1", AMAL, level(3), "u-amira"), true],
      ["u-sara", member("gm-t2", AMAL, level(3), "u-sara"), true],
      ["u-johan", member("gm-t3", AMAL, level(3), "u-johan"), true],
      ["u-robin", member("gm-t4", AMAL, level(3), "u-robin"), false],
      // Petra är coach sedan rollen handledare togs bort (Karims beslut 2026-10-09); den vilande rollen placerar aldrig.
      ["u-petra", member("gm-t5", AMAL, level(3), "u-petra"), true],
      [SUPERVISOR, member("gm-t5b", AMAL, level(3), "u-petra"), false],
      ["u-karin", member("gm-t6", AMAL, level(3), "u-karin"), false],
      ["u-lars", member("gm-t7", AMAL, level(3), "u-lars"), false],
      ["k-maria", member("gm-t8", AMAL, level(3), "k-maria"), false],
      // I någon annans namn, redan borttaget, fel plats, fel avtal, arkiverad grupp.
      ["u-amira", member("gm-t9", AMAL, level(3), "u-sara"), false],
      ["u-amira", member("gm-t10", AMAL, level(3), "u-amira", { removedAt: at, removedBy: "u-amira" }), false],
      ["u-amira", member("gm-t11", AMAL, level(3), "u-amira", { slot: null }), false],
      ["u-amira", member("gm-t12", AMAL, level(3), "u-amira", { kind: "group", slot: null }), false],
      ["u-amira", member("gm-t13", AMAL, "grp-x-ny", "u-amira"), false],
      ["u-johan", member("gm-t14", AMAL, "grp-x-ny", "u-johan"), false],
      ["u-amira", member("gm-t15", AMAL, "grp-c-bot-g-host", "u-amira"), false],
      // Fria grupper finns inte längre (0035): de gamla är arkiverade, och ett nytt aktivt medlemskap i en grupp nekas.
      ["u-amira", member("gm-t16", AMAL, "grp-c-bot-g-mandag", "u-amira"), false],
      ["u-amira", member("gm-t17", AMAL, "grp-c-bot-vill-arbeta-deltid", "u-amira"), true],
      // Det skyddade ärendet (vilande spärr): samordnaren har bara "restricted"; namngiven huvudcoach och avtalsansvarig får.
      ["u-sara", member("gm-t18", SKYDDAD, "grp-c-bot-vill-arbeta-heltid", "u-sara"), false],
      ["u-erik", member("gm-t19", SKYDDAD, "grp-c-bot-vill-arbeta-heltid", "u-erik"), true],
      ["u-johan", member("gm-t20", SKYDDAD, "grp-c-bot-vill-arbeta-heltid", "u-johan"), true],
    ];
    for (const [userId, r, want] of cases) expect([userId, r.id, await both("grouping_members", userId, insertMember(r), r)]).toEqual([userId, r.id, { pg: want, mem: want }]);
  }, 60_000);

  it("ändra medlemskap: bara ta bort ett aktivt, i eget namn – inget annat ändras, inget återställs och ingen raderar", async () => {
    // Nadias tagg (Vill arbeta) – fria grupper finns inte längre (0035).
    const nadiaGroup = data.grouping_members.find((m) => m.caseId === NADIA && m.kind === "tag" && m.removedAt == null)!;
    const removed = data.grouping_members.find((m) => m.removedAt != null)!;
    const upd = (id: string, set: string) => `update public.grouping_members set ${set} where id = '${id}'`;
    const cases: [string, string, Tables["grouping_members"], boolean][] = [
      ["u-amira", upd(nadiaGroup.id, `removed_at = '${at}', removed_by = 'u-amira'`), { ...nadiaGroup, removedAt: at, removedBy: "u-amira" }, true],
      ["u-sara", upd(nadiaGroup.id, `removed_at = '${at}', removed_by = 'u-sara'`), { ...nadiaGroup, removedAt: at, removedBy: "u-sara" }, true],
      ["u-amira", upd(nadiaGroup.id, `removed_at = '${at}', removed_by = 'u-sara'`), { ...nadiaGroup, removedAt: at, removedBy: "u-sara" }, false],
      ["u-amira", upd(nadiaGroup.id, "grouping_id = 'grp-c-bot-vill-arbeta-deltid'"), { ...nadiaGroup, groupingId: "grp-c-bot-vill-arbeta-deltid" }, false],
      ["u-amira", upd(nadiaGroup.id, `added_by = 'u-sara'`), { ...nadiaGroup, addedBy: "u-sara" }, false],
      ["u-amira", upd(nadiaGroup.id, "id = id"), nadiaGroup, false],
      ["u-petra", upd(nadiaGroup.id, `removed_at = '${at}', removed_by = 'u-petra'`), { ...nadiaGroup, removedAt: at, removedBy: "u-petra" }, true],
      [SUPERVISOR, upd(nadiaGroup.id, `removed_at = '${at}', removed_by = 'u-petra'`), { ...nadiaGroup, removedAt: at, removedBy: "u-petra" }, false],
      ["u-karin", upd(nadiaGroup.id, `removed_at = '${at}', removed_by = 'u-karin'`), { ...nadiaGroup, removedAt: at, removedBy: "u-karin" }, false],
      ["u-robin", upd(nadiaGroup.id, `removed_at = '${at}', removed_by = 'u-robin'`), { ...nadiaGroup, removedAt: at, removedBy: "u-robin" }, false],
      ["u-sara", upd(removed.id, "removed_at = null, removed_by = null"), { ...removed, removedAt: null, removedBy: null }, false],
      ["u-sara", `delete from public.grouping_members where id = '${nadiaGroup.id}'`, nadiaGroup, false],
    ];
    for (const [userId, sql, r, want] of cases) expect([userId, sql, await both("grouping_members", userId, sql, r)]).toEqual([userId, sql, { pg: want, mem: want }]);
  }, 60_000);

  it("en nivå och ett värde per taggkategori per ärende – databasens unika index och minnets UNIQUE_KEYS stoppar en andra (också för servern)", async () => {
    const nadiaLevel = data.grouping_members.find((m) => m.caseId === NADIA && m.kind === "level" && m.removedAt == null)!;
    const nadiaTag = data.grouping_members.find((m) => m.caseId === NADIA && m.kind === "tag" && m.removedAt == null)!;
    const second = [
      member("gm-u1", NADIA, level(nadiaLevel.groupingId === level(2) ? 3 : 2), "u-amira"),
      member("gm-u2", NADIA, nadiaTag.groupingId === "grp-c-bot-vill-arbeta-deltid" ? "grp-c-bot-vill-arbeta-heltid" : "grp-c-bot-vill-arbeta-deltid", "u-amira"),
      member("gm-u3", NADIA, nadiaLevel.groupingId, "u-amira"),
    ];
    for (const r of second) {
      const pg = await asUser(db, null, (tx) => attempt(tx, insertMember(r)), { role: "service_role" });
      expect([r.id, pg]).toMatchObject([r.id, { ok: false, code: "23505" }]);
      const st = new MemoryStore<Tables>(JSON.parse(JSON.stringify(data)) as typeof data, UNIQUE_KEYS);
      expect(() => st.insertRow("grouping_members", r), r.id).toThrow(UniqueError);
    }
    // När den gamla nivån är borttagen går en ny bra – i samma transaktion i databasen och i minnet.
    const replace = member("gm-u4", NADIA, level(nadiaLevel.groupingId === level(2) ? 3 : 2), "u-amira");
    const pg = await asPersona(findPersona("u-amira"), async (tx) => ({
      remove: await attempt(tx, `update public.grouping_members set removed_at = '${at}', removed_by = 'u-amira' where id = '${nadiaLevel.id}'`, [], { keep: true }),
      add: await attempt(tx, insertMember(replace)),
    }));
    expect(pg).toEqual({ remove: { ok: true, rows: 1 }, add: { ok: true, rows: 1 } });
    const st = new MemoryStore<Tables>(JSON.parse(JSON.stringify(data)) as typeof data, UNIQUE_KEYS);
    st.updateRow("grouping_members", nadiaLevel.id, { removedAt: at, removedBy: "u-amira" });
    expect(() => st.insertRow("grouping_members", replace)).not.toThrow();
  }, 60_000);

  // En ny tagg (fria grupper finns inte längre – 0035).
  const grouping = (id: string, createdBy: string, patch: Partial<Tables["groupings"]> = {}): Tables["groupings"] => ({
    id, contractId: "c-bot", kind: "tag", category: "Körkort", name: "B-körkort", description: "", sortOrder: 9, createdAt: at, createdBy,
    updatedAt: null, updatedBy: null, archivedAt: null, archivedBy: null, ...patch,
  });
  const insertGrouping = (r: Tables["groupings"]) => insertSql("groupings", r as unknown as Record<string, unknown>);

  it("ny gruppering: skrivrollerna i eget namn – inte handledare, chef, ekonom eller kommunen; varken ändrad, arkiverad eller med fel form", async () => {
    const cases: [string, Tables["groupings"], boolean][] = [
      ["u-amira", grouping("g-t1", "u-amira"), true],
      ["u-sara", grouping("g-t2", "u-sara"), true],
      ["u-johan", grouping("g-t3", "u-johan"), true],
      ["u-robin", grouping("g-t4", "u-robin"), true],
      ["u-petra", grouping("g-t5", "u-petra"), true],
      [SUPERVISOR, grouping("g-t5b", "u-petra"), false],
      ["u-karin", grouping("g-t6", "u-karin"), false],
      ["u-lars", grouping("g-t7", "u-lars"), false],
      ["k-maria", grouping("g-t8", "k-maria"), false],
      ["u-amira", grouping("g-t9", "u-sara"), false],
      ["u-amira", grouping("g-t10", "u-amira", { archivedAt: at, archivedBy: "u-amira" }), false],
      ["u-amira", grouping("g-t11", "u-amira", { updatedAt: at, updatedBy: "u-amira" }), false],
      ["u-amira", grouping("g-t12", "u-amira", { category: null }), false],
      // Fria grupper finns inte längre (Karims beslut 2026-10-22, triggern groupings_no_free_groups).
      ["u-amira", grouping("g-t13", "u-amira", { kind: "group", category: null, name: "Tisdagsgruppen" }), false],
      ["u-robin", grouping("g-t13b", "u-robin", { kind: "group", category: null, name: "Tisdagsgruppen" }), false],
      ["u-amira", grouping("g-t14", "u-amira", { kind: "level", category: "Körkort" }), false],
      ["u-amira", grouping("g-t15", "u-amira", { name: "x".repeat(81) }), false],
      ["u-amira", grouping("g-t16", "u-amira", { name: "  " }), false],
      ["u-amira", grouping("g-t17", "u-amira", { contractId: "c-ny" }), false],
      ["u-johan", grouping("g-t18", "u-johan", { contractId: "c-ny" }), true],
    ];
    for (const [userId, r, want] of cases) expect([userId, r.id, await both("groupings", userId, insertGrouping(r), r)]).toEqual([userId, r.id, { pg: want, mem: want }]);
  }, 60_000);

  it("ändra gruppering: namn och beskrivning, arkivera och återställ i eget namn – avtal, typ, kategori och skapad ändras aldrig, ingen raderar", async () => {
    // Taggen Deltid (fria grupper finns inte längre – 0035; en gammal grupp återställs aldrig).
    const mandag = raw.get("groupings", "grp-c-bot-vill-arbeta-deltid")!;
    const host = raw.get("groupings", "grp-c-bot-g-host")!;
    const heltid = raw.get("groupings", "grp-c-bot-vill-arbeta-heltid")!;
    const upd = (id: string, set: string) => `update public.groupings set ${set} where id = '${id}'`;
    const cases: [string, string, Tables["groupings"], boolean][] = [
      ["u-sara", upd(mandag.id, `name = 'Måndagar', updated_at = '${at}', updated_by = 'u-sara'`), { ...mandag, name: "Måndagar", updatedAt: at, updatedBy: "u-sara" }, true],
      ["u-sara", upd(mandag.id, `name = 'Måndagar', updated_at = '${at}', updated_by = 'u-amira'`), { ...mandag, name: "Måndagar", updatedAt: at, updatedBy: "u-amira" }, false],
      ["u-amira", upd(mandag.id, `archived_at = '${at}', archived_by = 'u-amira'`), { ...mandag, archivedAt: at, archivedBy: "u-amira" }, true],
      ["u-amira", upd(mandag.id, `archived_at = '${at}', archived_by = 'u-sara'`), { ...mandag, archivedAt: at, archivedBy: "u-sara" }, false],
      ["u-sara", upd(host.id, "archived_at = null, archived_by = null"), { ...host, archivedAt: null, archivedBy: null }, false],
      ["u-sara", upd(mandag.id, "kind = 'level'"), { ...mandag, kind: "level" }, false],
      ["u-sara", upd(heltid.id, "category = 'Annan'"), { ...heltid, category: "Annan" }, false],
      ["u-sara", upd(mandag.id, "contract_id = 'c-ny'"), { ...mandag, contractId: "c-ny" }, false],
      ["u-sara", upd(mandag.id, `created_by = 'u-sara'`), { ...mandag, createdBy: "u-sara" }, false],
      ["u-sara", upd(mandag.id, "name = name"), mandag, false],
      ["u-petra", upd(mandag.id, `name = 'X', updated_at = '${at}', updated_by = 'u-petra'`), { ...mandag, name: "X", updatedAt: at, updatedBy: "u-petra" }, true],
      [SUPERVISOR, upd(mandag.id, `name = 'X', updated_at = '${at}', updated_by = 'u-petra'`), { ...mandag, name: "X", updatedAt: at, updatedBy: "u-petra" }, false],
      ["u-lars", upd(mandag.id, `name = 'X', updated_at = '${at}', updated_by = 'u-lars'`), { ...mandag, name: "X", updatedAt: at, updatedBy: "u-lars" }, false],
      ["u-sara", `delete from public.groupings where id = '${mandag.id}'`, mandag, false],
    ];
    for (const [userId, sql, r, want] of cases) expect([userId, sql, await both("groupings", userId, sql, r)]).toEqual([userId, sql, { pg: want, mem: want }]);
  }, 60_000);

  it("migrationen lägger in standardvärdena för befintliga avtal med samma id som testdatat – och kan köras igen", async () => {
    const sqlText = readFileSync(`${MIGRATIONS_DIR}/0031_grupper.sql`, "utf8");
    // Som postgres (migrationen skapar tabeller och funktioner) i en transaktion som rullas tillbaka.
    type G = { id: string; contract_id: string; kind: string; category: string | null; name: string; sort_order: number };
    let got: G[] = [];
    await db.transaction(async (tx) => {
      // Gruppaktiviteternas målgrupp och serierna pekar på nivåerna (0035) – de släpps först (transaktionen rullas tillbaka).
      await tx.query("update public.group_activities set series_id = null, series_slot = null, audience = 'manual', audience_level_id = null, audience_area_code = null");
      await tx.query("delete from public.group_activity_series");
      await tx.query("delete from public.grouping_members");
      await tx.query("delete from public.groupings");
      await tx.exec(sqlText);
      await tx.exec(sqlText);
      got = (await tx.query<G>("select id, contract_id, kind, category, name, sort_order from public.groupings order by contract_id, kind, sort_order")).rows;
      await tx.rollback();
    });
    const want = (contractId: string) => defaultGroupings(contractId, at).map((g) => ({ id: g.id, contract_id: contractId, kind: g.kind, category: g.category, name: g.name, sort_order: g.sortOrder }));
    const expected = ["c-bot", "c-ny"].flatMap(want).sort((a, b) => (a.contract_id + a.kind + a.sort_order < b.contract_id + b.kind + b.sort_order ? -1 : 1));
    expect(got).toEqual(expected);
  }, 60_000);
});

// ================================================================ Pulslänken (0016)
describe("fakturan per avtal och månad (0023): frysta rader – samma regler i RLS och policy.ts", () => {
  const lars = () => findPersona("u-lars");
  const open = () => data.invoice_drafts.find((d) => d.id === "inv-c-bot-2027-01-avtal")!;
  const paid = () => data.invoice_drafts.find((d) => d.month === "2026-11")!;
  const caseWithout = (draftId: string) => data.cases.find((c) => c.startDate && !data.invoice_lines.some((l) => l.invoiceDraftId === draftId && l.caseId === c.id))!;
  const line = (draftId: string, caseId: string): Tables["invoice_lines"] => ({
    id: `${draftId}:${caseId}`, invoiceDraftId: draftId, caseId, priceItemId: "pi-G", quantity: 1, unitPriceOre: 139800, vatRate: 25, description: "BOT-26-0001 · v. 1 2027",
    isoWeeks: ["2027-W01"], zeroAttendanceWeeks: [], note: "", bonusClaimId: null,
  });

  it("testdatat: en faktura per avtal och månad, tilläggsfakturan i december och frysta rader; körningen har ingen standardstatus längre", async () => {
    const r = await db.query<{ month: string; grouping_key: string; status: string; case_id: string | null }>(
      "select month, grouping_key, status, case_id from public.invoice_drafts where id like 'inv-c-bot-2026%' order by month, grouping_key",
    );
    expect(r.rows).toEqual([
      { month: "2026-09", grouping_key: "avtal", status: "paid", case_id: null }, { month: "2026-10", grouping_key: "avtal", status: "paid", case_id: null },
      { month: "2026-11", grouping_key: "avtal", status: "paid", case_id: null }, { month: "2026-12", grouping_key: "avtal", status: "sent", case_id: null },
      { month: "2026-12", grouping_key: "avtal-tillagg-2", status: "returned", case_id: null },
      // Bonusfakturan för december (beslut 2026-11-04): egen faktura, skild från den periodiska.
      { month: "2026-12", grouping_key: "bonus", status: "manual", case_id: null },
    ]);
    const cols = await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'billing_runs'");
    expect(cols.rows.map((c) => c.column_name)).not.toContain("default_invoice_status");
    const n = await db.query<{ n: number }>("select count(*)::int as n from public.invoice_lines");
    expect(n.rows[0].n).toBe(data.invoice_lines.length);
  });

  it("ekonomen lägger till och ändrar rader bara medan fakturan är underlag eller godkänd – aldrig på en skapad faktura", async () => {
    const onOpen = line(open().id, caseWithout(open().id).id);
    const onPaid = line(paid().id, caseWithout(paid().id).id);
    const frozenRow = data.invoice_lines.find((l) => l.invoiceDraftId === paid().id)!;
    const openRow = data.invoice_lines.find((l) => l.invoiceDraftId === open().id)!;
    const actor = actorOf(lars());
    const expected = {
      insertOpen: canWriteRow("invoice_lines", onOpen, actor, raw), insertPaid: canWriteRow("invoice_lines", onPaid, actor, raw),
      updateOpen: canWriteRow("invoice_lines", openRow, actor, raw), updatePaid: canWriteRow("invoice_lines", frozenRow, actor, raw),
    };
    expect(expected).toEqual({ insertOpen: true, insertPaid: false, updateOpen: true, updatePaid: false });
    const got = await asPersona(lars(), async (tx) => ({
      insertOpen: allowed(await attempt(tx, insertSql("invoice_lines", onOpen))),
      insertPaid: allowed(await attempt(tx, insertSql("invoice_lines", onPaid))),
      updateOpen: allowed(await attempt(tx, "update public.invoice_lines set note = 'Ändrad' where id = $1", [openRow.id])),
      updatePaid: allowed(await attempt(tx, "update public.invoice_lines set quantity = 99 where id = $1", [frozenRow.id])),
    }));
    expect(got).toEqual(expected);
    // Chef och avtalsansvarig läser fakturorna men skriver inga rader (belopp visas bara för ekonomen i appen – beslut 5).
    for (const userId of ["u-karin", "u-johan"]) {
      const p = findPersona(userId);
      expect(canWriteRow("invoice_lines", onOpen, actorOf(p), raw), userId).toBe(false);
      expect(await asPersona(p, async (tx) => allowed(await attempt(tx, insertSql("invoice_lines", onOpen)))), userId).toBe(false);
    }
  });

  it("en returnerad faktura görs om med raderna frysta på nytt; ta bort går bara medan fakturan får ändras (underlag, godkänd, returnerad)", async () => {
    const returned = data.invoice_drafts.find((d) => d.status === "returned")!;
    const retRow = data.invoice_lines.find((l) => l.invoiceDraftId === returned.id)!;
    const paidRow = data.invoice_lines.find((l) => l.invoiceDraftId === paid().id)!;
    const openRow = data.invoice_lines.find((l) => l.invoiceDraftId === open().id)!;
    const actor = actorOf(lars());
    const expected = {
      updateReturned: canWriteRow("invoice_lines", retRow, actor, raw), deleteOpen: canWriteRow("invoice_lines", openRow, actor, raw),
      deleteReturned: canWriteRow("invoice_lines", retRow, actor, raw), deletePaid: canWriteRow("invoice_lines", paidRow, actor, raw),
    };
    expect(expected).toEqual({ updateReturned: true, deleteOpen: true, deleteReturned: true, deletePaid: false });
    const got = await asPersona(lars(), async (tx) => ({
      updateReturned: allowed(await attempt(tx, "update public.invoice_lines set note = 'Rättad' where id = $1", [retRow.id])),
      deleteOpen: allowed(await attempt(tx, "delete from public.invoice_lines where id = $1", [openRow.id])),
      deleteReturned: allowed(await attempt(tx, "delete from public.invoice_lines where id = $1", [retRow.id])),
      deletePaid: allowed(await attempt(tx, "delete from public.invoice_lines where id = $1", [paidRow.id])),
    }));
    expect(got).toEqual(expected);
    // Chef, avtalsansvarig och admin tar aldrig bort rader.
    for (const userId of ["u-karin", "u-johan", "u-robin"]) {
      const p = findPersona(userId);
      expect(canWriteRow("invoice_lines", openRow, actorOf(p), raw), userId).toBe(false);
      expect(await asPersona(p, async (tx) => allowed(await attempt(tx, "delete from public.invoice_lines where id = $1", [openRow.id]))), userId).toBe(false);
    }
    const editable = await db.query<{ r: boolean }>("select mm.invoice_editable($1) as r", [returned.id]);
    expect(editable.rows[0].r).toBe(true);
  });

  it("unika nycklar: en periodisk faktura per avtal, månad och grupp; en rad per ärende och faktura; en kreditering gäller en faktura", async () => {
    const dup = await asUser(db, null, (tx) => attempt(tx, insertSql("invoice_drafts", { ...open(), id: "inv-x-dubblett" })), { role: "service_role" });
    expect(dup).toMatchObject({ ok: false, code: "23505" });
    const row = data.invoice_lines.find((l) => l.invoiceDraftId === paid().id)!;
    const twice = await asUser(db, null, (tx) => attempt(tx, insertSql("invoice_lines", { ...row, id: "il-x-dubblett" })), { role: "service_role" });
    expect(twice).toMatchObject({ ok: false, code: "23505" });
    const credit = { id: "ic-x", contractId: "c-bot", month: "2026-12", invoiceDraftId: null, caseId: null, creditedAt: "2027-02-01T09:00", creditedBy: "u-lars", buyerReference: null };
    const none = await asUser(db, null, (tx) => attempt(tx, insertSql("invoice_credits", credit)), { role: "service_role" });
    expect(none).toMatchObject({ ok: false, code: "23514" });
    const editable = await db.query<{ a: boolean; b: boolean; c: boolean }>(
      "select mm.invoice_editable($1) as a, mm.invoice_editable($2) as b, mm.invoice_editable('finns-inte') as c", [open().id, paid().id],
    );
    expect(editable.rows[0]).toEqual({ a: true, b: false, c: false });
  });
});

describe("bonusstegen på månadens faktura (0056, Karims beslut 2026-12-03): debitering och kreditering – samma regler i RLS, triggern och policy.ts", () => {
  const lars = () => findPersona("u-lars");
  const open = () => data.invoice_drafts.find((d) => d.id === "inv-c-bot-2027-01-avtal")!;
  const paid = () => data.invoice_drafts.find((d) => d.month === "2026-11" && d.kind === "periodic")!;
  const claim = (id: string) => data.bonus_claims.find((k) => k.id === id)!;
  const bonusLine = (draftId: string, id: string, quantity: number, rowId = `${draftId}:${claim(id).caseId}:${id}:${quantity}`): Tables["invoice_lines"] => ({
    id: rowId, invoiceDraftId: draftId, caseId: claim(id).caseId, priceItemId: "pi-bonus-1", quantity, unitPriceOre: 150000, vatRate: 25, description: "BOT · Bonussteg",
    isoWeeks: [], zeroAttendanceWeeks: [], note: "", bonusClaimId: id,
  });
  /** policy.ts med en extra rad i minnet – samma rad som before skriver i databasen (förbi triggern, som när raden frystes). */
  const rawWith = (extra: Tables["invoice_lines"]): RawAccess<Tables> => ({
    ...raw,
    get: ((t: TableName, id: string) => (t === "invoice_lines" && id === extra.id ? extra : raw.get(t, id))) as RawAccess<Tables>["get"],
    all: ((t: TableName) => (t === "invoice_lines" ? [...raw.all("invoice_lines"), extra] : raw.all(t))) as RawAccess<Tables>["all"],
  });
  const withFrozen = (row: Tables["invoice_lines"]) => async (tx: Tx) => {
    await tx.exec("set local session_replication_role = replica");
    await tx.exec(insertSql("invoice_lines", row));
    await tx.exec("set local session_replication_role = origin");
  };
  const asLars = <T,>(fn: (tx: Tx) => Promise<T>, before?: (tx: Tx) => Promise<void>) => asUser(db, authOf("u-lars"), fn, before ? { before } : {});
  const CLAIMS = ["bc-1", "bc-2", "bc-3", "bc-4", "bc-5", "bc-6"];

  it("bonusraderna (med belopp) på månadens faktura läses som veckoraderna – aldrig av coachen, samordnaren eller kommunen", async () => {
    const row = bonusLine(paid().id, "bc-2", 1, "frozen-read-bc-2");
    const readers: Record<string, boolean> = {};
    const expected: Record<string, boolean> = {};
    for (const userId of ["u-lars", "u-amira", "u-sara", "k-maria"]) {
      expected[userId] = canReadRow("invoice_lines", row, actorOf(findPersona(userId)), rawWith(row));
      readers[userId] = await asUser(db, authOf(userId), async (tx) =>
        (await tx.query<{ n: number }>("select count(*)::int as n from public.invoice_lines where id = $1", [row.id])).rows[0].n === 1, { before: withFrozen(row) });
    }
    expect(expected).toEqual({ "u-lars": true, "u-amira": false, "u-sara": false, "k-maria": false });
    expect(readers).toEqual(expected);
  });

  it("debitering: ett skickat eller godkänt anspråk – aldrig ett förslag, ett återtaget eller ett avslaget; antal 0 nekas", async () => {
    const actor = actorOf(lars());
    const expected = Object.fromEntries(CLAIMS.map((id) => [id, canWriteRow("invoice_lines", bonusLine(open().id, id, 1), actor, raw)]));
    // bc-1 förslag, bc-2 skickat, bc-3 godkänt, bc-4 återtaget, bc-5 avslaget, bc-6 skickat.
    expect(expected).toEqual({ "bc-1": false, "bc-2": true, "bc-3": true, "bc-4": false, "bc-5": false, "bc-6": true });
    const got = await asLars(async (tx) => {
      const out: Record<string, boolean> = {};
      for (const id of CLAIMS) out[id] = allowed(await attempt(tx, insertSql("invoice_lines", bonusLine(open().id, id, 1))));
      return out;
    });
    expect(got).toEqual(expected);
    expect(canWriteRow("invoice_lines", bonusLine(open().id, "bc-2", 0), actor, raw)).toBe(false);
    expect(await asLars(async (tx) => allowed(await attempt(tx, insertSql("invoice_lines", bonusLine(open().id, "bc-2", 0)))))).toBe(false);
  });

  it("kreditering: ett avslaget eller återtaget anspråk som är debiterat på en skapad faktura – aldrig utan debitering eller för ett skickat", async () => {
    const actor = actorOf(lars());
    for (const id of ["bc-4", "bc-5", "bc-6"]) {
      const credit = bonusLine(open().id, id, -1);
      const charge = bonusLine(paid().id, id, 1, `frozen-${id}`);
      const expected = { without: canWriteRow("invoice_lines", credit, actor, raw), with: canWriteRow("invoice_lines", credit, actor, rawWith(charge)) };
      expect(expected, id).toEqual({ without: false, with: id !== "bc-6" });
      const got = {
        without: await asLars(async (tx) => allowed(await attempt(tx, insertSql("invoice_lines", credit)))),
        with: await asLars(async (tx) => allowed(await attempt(tx, insertSql("invoice_lines", credit))), withFrozen(charge)),
      };
      expect(got, id).toEqual(expected);
    }
  });

  it("en returnerad faktura görs om med samma bonusrad – läget prövas inte igen; ett nytt tecken prövas", async () => {
    const actor = actorOf(lars());
    const returned = data.invoice_drafts.find((d) => d.status === "returned")!;
    const charge = bonusLine(returned.id, "bc-5", 1, "frozen-returned-bc-5");
    const expected = {
      same: canWriteRow("invoice_lines", { ...charge, note: "Görs om" }, actor, rawWith(charge)),
      flipped: canWriteRow("invoice_lines", { ...charge, quantity: -1 }, actor, rawWith(charge)),
    };
    expect(expected).toEqual({ same: true, flipped: false });
    const got = await asLars(async (tx) => ({
      same: allowed(await attempt(tx, "update public.invoice_lines set note = 'Görs om' where id = $1", [charge.id])),
      flipped: allowed(await attempt(tx, "update public.invoice_lines set quantity = -1 where id = $1", [charge.id])),
    }), withFrozen(charge));
    expect(got).toEqual(expected);
  });
});

describe("pulslänken: ett svar per länk (0016)", () => {
  const answered = data.pulse_responses[0];
  const open = data.pulse_invites.find((i) => i.id === "pi-demo")!;
  const insert = (id: string, inviteId: string, caseId: string) =>
    `insert into public.pulse_responses (id, invite_id, case_id, coach_id, occasion, language, answers, text, contact_requested, submitted_at)
     values ('${id}', '${inviteId}', '${caseId}', null, 'periodic', 'sv', '{"q1":5,"q2":5,"q3":5,"q4":"jobb","q5":"nej"}', '', false, '2027-02-01T09:30')`;

  it("unik nyckel på invite_id – testdatat har ett svar per länk, och det gamla indexet är borta", async () => {
    expect(new Set(data.pulse_responses.map((r) => r.inviteId)).size).toBe(data.pulse_responses.length);
    const r = await db.query<{ name: string; type: string; def: string }>(
      "select conname as name, contype as type, pg_get_constraintdef(oid) as def from pg_constraint where conrelid = 'public.pulse_responses'::regclass and contype = 'u'",
    );
    expect(r.rows).toEqual([{ name: "pulse_responses_invite_id_key", type: "u", def: "UNIQUE (invite_id)" }]);
    const idx = await db.query<{ n: string }>("select indexname as n from pg_indexes where schemaname = 'public' and tablename = 'pulse_responses' order by 1");
    expect(idx.rows.map((x) => x.n)).not.toContain("pulse_responses_invite_id_idx");
  });

  it("två svar på samma länk: det andra stoppas (23505) – även för service role (hanterarens systemsteg)", async () => {
    const res = await asUser(db, null, async (tx) => ({
      again: await attempt(tx, insert("pr-dubblett", answered.inviteId, answered.caseId)),
      first: await attempt(tx, insert("pr-ett", open.id, open.caseId), [], { keep: true }),
      second: await attempt(tx, insert("pr-tva", open.id, open.caseId)),
    }), { role: "service_role" });
    expect(res.again).toMatchObject({ ok: false, code: "23505" });
    expect(allowed(res.first)).toBe(true);
    expect(res.second).toMatchObject({ ok: false, code: "23505" });
  });

  it("testaren som deltagaren (RLS): första svaret på en oanvänd länk går igenom, det andra stoppas", async () => {
    const res = await asPersona(findPersona("deltagare"), async (tx) => ({
      first: await attempt(tx, insert("pr-d1", open.id, open.caseId), [], { keep: true }),
      second: await attempt(tx, insert("pr-d2", open.id, open.caseId)),
    }));
    expect(allowed(res.first)).toBe(true);
    expect(res.second).toMatchObject({ ok: false, code: "23505" });
  });
});

// ================================================================ Röstinspelning (0015)
describe("röstinspelning: länkar, röstmeddelanden och ljudfiler (0015)", () => {
  /** Flera testpersoner mot databasen per test – längre tidsgräns när hela testsviten körs parallellt. */
  const SLOW = 30_000;
  const protectedIds = new Set(data.persons.filter((p) => p.protectedIdentity).map((p) => p.id));
  const prot = () => data.cases.find((c) => protectedIds.has(c.personId) && c.leadCoachId)!;
  const caseOfTag = (tag: string) => data.cases.find((c) => c.id === data.demo_tags.find((t) => t.tag === tag)!.entityIds[0])!;
  const at = "2027-02-01T09:30";
  const linkRow = (id: string, caseId: string, createdBy: string): Tables["voice_links"] => ({
    id, caseId, tokenHash: `hash-${id}`, channel: "sms", language: "sv", sentAt: at, expiresAt: "2027-02-08T09:30", usedAt: null, createdBy,
  });
  const memWrite = <N extends TableName>(t: N, row: Tables[N], userId: string, r: RawAccess<Tables> = raw) => {
    const a = findPersona(userId).actor;
    const cur = r.get(t, row.id);
    return (!cur || canReadRow(t, cur, a, r)) && canWriteRow(t, row, a, r);
  };

  it("testdatat: Nadias och Yusufs röstmeddelanden, en oanvänd länk och inga länkar i skyddade ärenden", () => {
    const seed = seedData();
    expect(seed.participant_voice_notes.map((n) => [n.id, n.language, n.status, n.textOriginal !== null])).toEqual([["pvn-yusuf", "sv", "reviewed", false], ["pvn-nadia", "so", "new", true]]);
    expect(seed.voice_links.filter((l) => !l.usedAt).map((l) => l.id)).toEqual(["vl-demo"]);
    const protCases = new Set(seed.cases.filter((c) => protectedIds.has(c.personId)).map((c) => c.id));
    expect(seed.voice_links.some((l) => protCases.has(l.caseId)) || seed.participant_voice_notes.some((n) => protCases.has(n.caseId))).toBe(false);
    expect(seed.audio_uploads.every((u) => u.status === "deleted" && u.deletedAt)).toBe(true);
  }, SLOW);

  it("inga röstlänkar i skyddade ärenden – inte ens för namngiven huvudcoach eller avtalsansvarig", async () => {
    const c = prot();
    const insert = (row: Tables["voice_links"]) => insertSql("voice_links", row as unknown as Record<string, unknown>);
    for (const userId of [c.leadCoachId!, "u-johan"]) {
      const row = linkRow(`vl-t-${userId}`, c.id, userId);
      const res = await asPersona(findPersona(userId), (tx) => attempt(tx, insert(row)));
      expect(allowed(res), userId).toBe(false);
      expect(memWrite("voice_links", row, userId), userId).toBe(false);
    }
    // Samma coach i ett vanligt ärende: tillåtet i båda.
    const nadia = caseOfTag("nadia");
    const ok = linkRow("vl-t-nadia", nadia.id, "u-amira");
    expect(allowed(await asPersona(findPersona("u-amira"), (tx) => attempt(tx, insert(ok))))).toBe(true);
    expect(memWrite("voice_links", ok, "u-amira")).toBe(true);
  }, SLOW);

  it("kommunen läser granskade röstmeddelanden bara när avtalet säger det (customerVisibility.seesParticipantVoiceNotes)", async () => {
    const withFlag = (v: boolean): RawAccess<Tables> => ({
      ...raw,
      get: ((t: TableName, id: string) => {
        const row = raw.get(t as never, id) as unknown;
        if (t !== "contracts" || !row) return row;
        const k = row as Tables["contracts"];
        return { ...k, config: { ...k.config, customerVisibility: { ...k.config.customerVisibility!, seesParticipantVoiceNotes: v } } };
      }) as RawAccess<Tables>["get"],
    });
    const flagOn = async (tx: Tx) => {
      await tx.query(`update public.contracts set config = jsonb_set(config, '{customerVisibility,seesParticipantVoiceNotes}', 'true'::jsonb) where id = 'c-bot'`);
    };
    const pgNotes = (userId: string) =>
      asPersona(findPersona(userId), async (tx) => (await tx.query<{ id: string }>("select id from public.participant_voice_notes order by id")).rows.map((r) => r.id));
    const pgNotesOn = (userId: string) =>
      asUser(db, authOf(userId), async (tx) => (await tx.query<{ id: string }>("select id from public.participant_voice_notes order by id")).rows.map((r) => r.id), { before: flagOn });
    const memNotes = (userId: string, r: RawAccess<Tables>) =>
      data.participant_voice_notes.filter((n) => canReadRow("participant_voice_notes", n, findPersona(userId).actor, r)).map((n) => n.id).sort();
    for (const userId of ["k-maria", "k-omar", "k-ahmed", "u-lars"]) {
      expect(await pgNotes(userId), userId).toEqual([]);
      expect(memNotes(userId, withFlag(false)), userId).toEqual([]);
      const on = await pgNotesOn(userId);
      expect(on, userId).toEqual(memNotes(userId, withFlag(true)));
      // Bara granskade röstmeddelanden, bara i ärenden där kommunen har åtkomst – aldrig ekonomen.
      for (const id of on) expect(data.participant_voice_notes.find((n) => n.id === id)!.status).toBe("reviewed");
      if (userId === "u-lars") expect(on).toEqual([]);
    }
    expect(await pgNotesOn("k-maria")).toEqual(["pvn-x-maria", "pvn-yusuf"]);
  }, SLOW);

  it("granskningen ändrar bara status – aldrig deltagarens text eller samtycke – och görs i eget namn", async () => {
    const n = data.participant_voice_notes.find((x) => x.id === "pvn-nadia")!;
    const upd = (set: string) => `update public.participant_voice_notes set ${set} where id = 'pvn-nadia'`;
    const res = await asPersona(findPersona("u-amira"), async (tx) => ({
      review: await attempt(tx, upd(`status = 'reviewed', reviewed_by = 'u-amira', reviewed_at = '${at}'`)),
      text: await attempt(tx, upd("text_sv = 'Ändrad text'")),
      consent: await attempt(tx, upd("consent_text_version = 'annan'")),
      otherName: await attempt(tx, upd(`status = 'reviewed', reviewed_by = 'u-sara', reviewed_at = '${at}'`)),
      archive: await attempt(tx, upd("status = 'archived'")),
    }));
    expect(res.review).toMatchObject({ ok: true, rows: 1 });
    expect(res.archive).toMatchObject({ ok: true, rows: 1 });
    expect(res.text.ok).toBe(false);
    expect(res.consent.ok).toBe(false);
    expect(res.otherName.ok).toBe(false);
    expect(memWrite("participant_voice_notes", { ...n, status: "reviewed", reviewedBy: "u-amira", reviewedAt: at }, "u-amira")).toBe(true);
    expect(memWrite("participant_voice_notes", { ...n, status: "archived" }, "u-amira")).toBe(true);
    expect(memWrite("participant_voice_notes", { ...n, textSv: "Ändrad text" }, "u-amira")).toBe(false);
    expect(memWrite("participant_voice_notes", { ...n, consentTextVersion: "annan" }, "u-amira")).toBe(false);
    expect(memWrite("participant_voice_notes", { ...n, status: "reviewed", reviewedBy: "u-sara", reviewedAt: at }, "u-amira")).toBe(false);
    // Den vilande rollen handledare granskar också; ekonomen och kommunen aldrig.
    const petra = await asPersona(findPersona(SUPERVISOR), (tx) => attempt(tx, upd(`status = 'reviewed', reviewed_by = 'u-petra', reviewed_at = '${at}'`)));
    expect(petra).toMatchObject({ ok: true, rows: 1 });
    expect(memWrite("participant_voice_notes", { ...n, status: "reviewed", reviewedBy: "u-petra", reviewedAt: at }, SUPERVISOR)).toBe(true);
    for (const userId of ["u-lars", "k-maria"]) {
      const r = await asPersona(findPersona(userId), (tx) => attempt(tx, upd(`status = 'reviewed', reviewed_by = '${userId}', reviewed_at = '${at}'`)));
      expect(allowed(r), userId).toBe(false);
      expect(memWrite("participant_voice_notes", { ...n, status: "reviewed", reviewedBy: userId, reviewedAt: at }, userId), userId).toBe(false);
    }
    // Deltagaren skriver aldrig själv – hanteraren sparar via ctx.system efter tokenkontrollen.
    const newNote = { ...n, id: "pvn-t-ny" };
    const del = await asPersona(findPersona("deltagare"), (tx) => attempt(tx, insertSql("participant_voice_notes", newNote as unknown as Record<string, unknown>)));
    expect(allowed(del)).toBe(false);
    expect(memWrite("participant_voice_notes", newNote, "deltagare")).toBe(false);
  }, SLOW);

  it("ljudfilernas rader skrivs bara av systemet (ctx.audio) – läses av den som spelade in och den som arbetar i ärendet", async () => {
    const mehmet = data.audio_uploads.find((u) => u.id === "aud-mehmet")!;
    const fresh: Tables["audio_uploads"] = { ...mehmet, id: "aud-t-ny", status: "pending", deletedAt: null };
    for (const userId of ["u-amira", "k-maria", "u-robin"]) {
      const res = await asPersona(findPersona(userId), async (tx) => ({
        ins: await attempt(tx, insertSql("audio_uploads", { ...fresh, ownerId: userId } as unknown as Record<string, unknown>)),
        upd: await attempt(tx, "update public.audio_uploads set status = 'uploaded', deleted_at = null where id = 'aud-mehmet'"),
      }));
      expect(allowed(res.ins) || allowed(res.upd), userId).toBe(false);
      expect(memWrite("audio_uploads", { ...fresh, ownerId: userId }, userId), userId).toBe(false);
      expect(memWrite("audio_uploads", { ...mehmet, status: "uploaded", deletedAt: null }, userId), userId).toBe(false);
    }
    const service = await asUser(db, null, async (tx) => ({
      ins: await attempt(tx, insertSql("audio_uploads", fresh as unknown as Record<string, unknown>)),
      upd: await attempt(tx, "update public.audio_uploads set status = 'deleted', deleted_at = '2027-02-01T09:31' where id = 'aud-x-petra'"),
    }), { role: "service_role" });
    expect(service.ins).toMatchObject({ ok: true, rows: 1 });
    expect(service.upd).toMatchObject({ ok: true, rows: 1 });
    // Läsning: kommunens "Tala in" bara den själv; deltagarens gemensamma id ger ingen läsrätt.
    const ids = async (userId: string) => ({
      pg: await asPersona(findPersona(userId), async (tx) => (await tx.query<{ id: string }>("select id from public.audio_uploads order by id")).rows.map((r) => r.id)),
      mem: await memIds(findPersona(userId), "audio_uploads"),
    });
    const maria = await ids("k-maria");
    expect(maria.pg).toEqual(["aud-x-diktat", "aud-x-diktat-arende"]);
    expect(maria.mem).toEqual(maria.pg);
    const amira = await ids("u-amira");
    expect(amira.pg).toEqual(amira.mem);
    expect(amira.pg).toEqual(expect.arrayContaining(["aud-mehmet", "aud-pvn-nadia", "aud-pvn-yusuf", "aud-x-deltagare"]));
    expect(amira.pg).not.toContain("aud-x-diktat-arende");
    const del = await ids("deltagare");
    expect(del.pg).toEqual([]);
    expect(del.mem).toEqual([]);
  }, SLOW);
});

// ================================================================ Gruppaktiviteter och närvarons källa (0030)
describe("gruppaktiviteter och automatisk närvaro (0030): samma regler i RLS, triggern och policy.ts", () => {
  const ga = (id: string) => raw.get("group_activities", id)!;
  const memWrite = <N extends TableName>(t: N, row: Tables[N], userId: string) => {
    const a = actorOf(findPersona(userId));
    const cur = raw.get(t, row.id);
    return (!cur || canReadRow(t, cur, a, raw)) && canWriteRow(t, row, a, raw);
  };
  const pgWrite = async (userId: string, sql: string, params: unknown[] = []) => allowed(await asPersona(findPersona(userId), (tx) => attempt(tx, sql, params)));
  const at = "2027-02-01T09:30";
  const insertGroup = (id: string, contractId: string, createdBy: string, extra = "null, null, null, null") =>
    `insert into public.group_activities (id, contract_id, name, kind, starts_at, duration_min, location, responsible_id, created_by, created_at, updated_at, updated_by, cancelled_at, cancelled_by)
     values ('${id}', '${contractId}', 'Intervjuträning', 'annat', '2027-02-03T10:00', 60, 'Miljonbemanning Alby', null, '${createdBy}', '${at}', ${extra})`;
  const newGroup = (id: string, contractId: string, createdBy: string, patch: Partial<Tables["group_activities"]> = {}): Tables["group_activities"] => ({
    id, contractId, name: "Intervjuträning", kind: "annat", startsAt: "2027-02-03T10:00", durationMin: 60, location: "Miljonbemanning Alby", responsibleId: null, createdBy,
    createdAt: at, updatedAt: null, updatedBy: null, cancelledAt: null, cancelledBy: null, goal: null, goalVersion: 0, audience: "manual", audienceLevelId: null,
    audienceAreaCode: null, seriesId: null, notify: false, progressGoalIds: [], ...patch,
  });

  it("läsning per testperson: Miljonbemanning i avtalet utom ekonomen – aldrig kommunen", async () => {
    for (const p of personas) {
      const pg = await asPersona(p, async (tx) => (await tx.query<{ id: string }>("select id from public.group_activities order by id")).rows.map((r) => r.id));
      const mem = data.group_activities.filter((x) => canReadRow("group_activities", x, actorOf(p), raw)).map((x) => x.id).sort();
      expect(pg, personaKey(p)).toEqual(mem);
    }
    const memOf = (userId: string) => data.group_activities.filter((x) => canReadRow("group_activities", x, actorOf(findPersona(userId)), raw)).map((x) => x.id).sort();
    // Testdatat har nivåaktiviteterna och yrkesområdesträffarna (0035) i Botkyrka; ga-x-ny är i c-ny.
    const bot = data.group_activities.filter((g) => g.contractId === "c-bot").map((g) => g.id).sort();
    const all = data.group_activities.map((g) => g.id).sort();
    expect(bot).toEqual(expect.arrayContaining(["ga-x-bot", "ga-x-installd"]));
    for (const userId of ["u-amira", "u-petra", "u-sara", "u-karin"]) expect(memOf(userId), userId).toEqual(bot);
    // Avtalsansvarig Johan är medlem också i c-ny; admin ser alla avtal.
    expect(memOf("u-johan")).toEqual(all);
    expect(memOf("u-robin")).toEqual(all);
    for (const userId of ["u-lars", "k-maria", "k-omar"]) expect(memOf(userId), userId).toEqual([]);
  });

  it("ny gruppaktivitet: i eget namn av den som arbetar i ärendena – aldrig chef, admin, ekonom, kommunen, i någon annans namn, utanför avtalet eller redan inställd", async () => {
    const cases: [string, string, Tables["group_activities"], boolean][] = [
      ["u-amira", insertGroup("ga-t1", "c-bot", "u-amira"), newGroup("ga-t1", "c-bot", "u-amira"), true],
      ["u-sara", insertGroup("ga-t2", "c-bot", "u-sara"), newGroup("ga-t2", "c-bot", "u-sara"), true],
      ["u-petra", insertGroup("ga-t3", "c-bot", "u-petra"), newGroup("ga-t3", "c-bot", "u-petra"), true],
      ["u-amira", insertGroup("ga-t4", "c-bot", "u-sara"), newGroup("ga-t4", "c-bot", "u-sara"), false],
      ["u-amira", insertGroup("ga-t5", "c-ny", "u-amira"), newGroup("ga-t5", "c-ny", "u-amira"), false],
      ["u-karin", insertGroup("ga-t6", "c-bot", "u-karin"), newGroup("ga-t6", "c-bot", "u-karin"), false],
      ["u-robin", insertGroup("ga-t7", "c-bot", "u-robin"), newGroup("ga-t7", "c-bot", "u-robin"), false],
      ["u-lars", insertGroup("ga-t8", "c-bot", "u-lars"), newGroup("ga-t8", "c-bot", "u-lars"), false],
      ["k-maria", insertGroup("ga-t9", "c-bot", "k-maria"), newGroup("ga-t9", "c-bot", "k-maria"), false],
      ["u-amira", insertGroup("ga-t10", "c-bot", "u-amira", `null, null, '${at}', 'u-amira'`), newGroup("ga-t10", "c-bot", "u-amira", { cancelledAt: at, cancelledBy: "u-amira" }), false],
    ];
    for (const [userId, sql, row, want] of cases) {
      expect({ pg: await pgWrite(userId, sql), mem: memWrite("group_activities", row, userId) }, `${userId} ${row.id}`).toEqual({ pg: want, mem: want });
    }
  });

  it("ändra och ställa in: i eget namn; avtal, skapare och tid ändras aldrig; en inställd ändras inte; ingen raderar", async () => {
    const bot = ga("ga-x-bot");
    const gone = ga("ga-x-installd");
    const cases: [string, string, Tables["group_activities"], boolean][] = [
      ["u-petra", `update public.group_activities set location = 'Rum 2', updated_at = '${at}', updated_by = 'u-petra' where id = 'ga-x-bot'`, { ...bot, location: "Rum 2", updatedAt: at, updatedBy: "u-petra" }, true],
      ["u-sara", `update public.group_activities set cancelled_at = '${at}', cancelled_by = 'u-sara' where id = 'ga-x-bot'`, { ...bot, cancelledAt: at, cancelledBy: "u-sara" }, true],
      ["u-sara", `update public.group_activities set cancelled_at = '${at}', cancelled_by = 'u-amira' where id = 'ga-x-bot'`, { ...bot, cancelledAt: at, cancelledBy: "u-amira" }, false],
      ["u-amira", `update public.group_activities set updated_at = '${at}', updated_by = 'u-sara', name = 'X' where id = 'ga-x-bot'`, { ...bot, updatedAt: at, updatedBy: "u-sara", name: "X" }, false],
      ["u-amira", "update public.group_activities set contract_id = 'c-ny' where id = 'ga-x-bot'", { ...bot, contractId: "c-ny" }, false],
      ["u-amira", "update public.group_activities set created_by = 'u-sara' where id = 'ga-x-bot'", { ...bot, createdBy: "u-sara" }, false],
      ["u-amira", "update public.group_activities set name = name where id = 'ga-x-bot'", bot, false],
      ["u-amira", `update public.group_activities set name = 'Ny', updated_at = '${at}', updated_by = 'u-amira' where id = 'ga-x-installd'`, { ...gone, name: "Ny", updatedAt: at, updatedBy: "u-amira" }, false],
      ["u-karin", `update public.group_activities set name = 'Ny', updated_at = '${at}', updated_by = 'u-karin' where id = 'ga-x-bot'`, { ...bot, name: "Ny", updatedAt: at, updatedBy: "u-karin" }, false],
      ["u-lars", `update public.group_activities set name = 'Ny', updated_at = '${at}', updated_by = 'u-lars' where id = 'ga-x-bot'`, { ...bot, name: "Ny", updatedAt: at, updatedBy: "u-lars" }, false],
    ];
    for (const [userId, sql, row, want] of cases) {
      expect({ pg: await pgWrite(userId, sql), mem: memWrite("group_activities", row, userId) }, `${userId} ${sql}`).toEqual({ pg: want, mem: want });
    }
    for (const userId of ["u-amira", "u-johan", "u-robin"]) {
      expect(await pgWrite(userId, "delete from public.group_activities where id = 'ga-x-bot'"), userId).toBe(false);
      expect(canWriteRow("group_activities", bot, actorOf(findPersona(userId)), raw), userId).toBe(false);
    }
  });

  it("deltagarens tillfälle: tas bort av den som arbetar i ärendet (activities_delete) – aldrig ekonomen eller kommunen, och aldrig med närvaro (främmande nyckel)", async () => {
    expect(await pgWrite("u-amira", "delete from public.activities where id = 'a-x-grupp-maria'")).toBe(true);
    expect(await pgWrite("u-sara", "delete from public.activities where id = 'a-x-grupp-maria'")).toBe(true);
    expect(await pgWrite("u-lars", "delete from public.activities where id = 'a-x-grupp-maria'")).toBe(false);
    expect(await pgWrite("k-maria", "delete from public.activities where id = 'a-x-grupp-maria'")).toBe(false);
    // Tillfället med (automatisk) närvaro: databasen stoppar borttagningen.
    expect(await pgWrite("u-amira", "delete from public.activities where id = 'a-x-grupp-forra'")).toBe(false);
    // policy.ts: samma regel som skrivningen (workOn) – hanterarna nekar tillfällen med närvaro.
    const row = raw.get("activities", "a-x-grupp-maria")!;
    for (const [userId, want] of [["u-amira", true], ["u-sara", true], ["u-lars", false], ["k-maria", false]] as const) {
      expect(canWriteRow("activities", row, actorOf(findPersona(userId)), raw), userId).toBe(want);
    }
  });

  it("närvarons källa: användare skriver bara manuell närvaro – en automatisk rad som ändras blir manuell; bara servern skriver auto", async () => {
    const auto = raw.get("attendance", "at-x-auto")!;
    expect(auto.source).toBe("auto");
    const free = data.activities.find((a) => a.caseId === auto.caseId && !data.attendance.some((x) => x.activityId === a.id))!;
    const ins = (id: string, source: string) =>
      `insert into public.attendance (id, activity_id, case_id, status, reason, registered_by, registered_at, customer_notified_at, source)
       values ('${id}', '${free.id}', '${auto.caseId}', 'present', '', 'u-amira', '${at}', null, '${source}')`;
    const newAtt = (id: string, source: Tables["attendance"]["source"]): Tables["attendance"] => ({
      id, activityId: free.id, caseId: auto.caseId, status: "present", reason: "", registeredBy: "u-amira", registeredAt: at, customerNotifiedAt: null, source,
    });
    const cases: [string, string, Tables["attendance"], boolean][] = [
      ["u-amira", ins("at-t1", "manual"), newAtt("at-t1", "manual"), true],
      ["u-amira", ins("at-t2", "auto"), newAtt("at-t2", "auto"), false],
      ["u-amira", "update public.attendance set status = 'absent_invalid', source = 'manual' where id = 'at-x-auto'", { ...auto, status: "absent_invalid", source: "manual" }, true],
      ["u-amira", "update public.attendance set status = 'absent_invalid' where id = 'at-x-auto'", { ...auto, status: "absent_invalid" }, false],
      ["u-lars", "update public.attendance set status = 'absent_invalid', source = 'manual' where id = 'at-x-auto'", { ...auto, status: "absent_invalid", source: "manual" }, false],
    ];
    for (const [userId, sql, row, want] of cases) {
      expect({ pg: await pgWrite(userId, sql), mem: memWrite("attendance", row, userId) }, `${userId} ${sql}`).toEqual({ pg: want, mem: want });
    }
    // Servern (service role) skriver en automatisk rad – jobbet auto_attendance.
    const service = await asUser(db, null, (tx) => attempt(tx, ins("at-t3", "auto")), { role: "service_role" });
    expect(service).toMatchObject({ ok: true, rows: 1 });
    // Kontrollen i tabellen: bara manual och auto.
    const bad = await asUser(db, null, (tx) => attempt(tx, ins("at-t4", "maskin")), { role: "service_role" });
    expect(bad).toMatchObject({ ok: false, code: "23514" });
  });

  it("en rad per deltagare och gruppaktivitet: databasen och minnet stoppar en andra rad (23505) – deltagarens egna tillfällen omfattas inte", async () => {
    const amiraRow = raw.get("activities", "a-x-grupp-amira")!;
    const ins = (id: string, groupActivityId: string | null) =>
      `insert into public.activities (id, case_id, kind, starts_at, duration_min, location, note, group_activity_id)
       values ('${id}', '${amiraRow.caseId}', 'yrkesmoment', '2027-02-02T15:00', 60, 'Rum 2', '', ${groupActivityId ? `'${groupActivityId}'` : "null"})`;
    const pg = await asPersona(findPersona("u-amira"), async (tx) => ({
      dup: await attempt(tx, ins("a-t-dup", "ga-x-bot")),
      own1: await attempt(tx, ins("a-t-own1", null), [], { keep: true }),
      own2: await attempt(tx, ins("a-t-own2", null)),
    }));
    expect(pg.dup).toMatchObject({ ok: false, code: "23505" });
    expect(pg.own1).toMatchObject({ ok: true, rows: 1 });
    expect(pg.own2).toMatchObject({ ok: true, rows: 1 });
    // Minnet (UNIQUE_KEYS): samma nyckel, samma fel.
    const mem = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    expect(() => mem.insertRow("activities", { ...amiraRow, id: "a-t-dup", startsAt: "2027-02-02T15:00" })).toThrow(UniqueError);
    mem.insertRow("activities", { ...amiraRow, id: "a-t-own1", groupActivityId: null });
    mem.insertRow("activities", { ...amiraRow, id: "a-t-own2", groupActivityId: null });
    expect(mem.rows("activities").filter((a) => a.groupActivityId === "ga-x-bot" && a.caseId === amiraRow.caseId)).toHaveLength(1);
  });

  it("migrationen tål att köras igen (SQL Editor, t.ex. efter en avbruten körning) och ändrar då ingenting", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0030_gruppaktiviteter.sql`, "utf8");
    // Som i SQL Editor: ägaren (postgres) kör hela filen två gånger. Transaktionen rullas tillbaka.
    let res: { before: number; after: number; policies: number; triggers: number } | null = null;
    await db.transaction(async (tx) => {
      const before = (await tx.query<{ n: number }>("select (select count(*) from public.group_activities) + (select count(*) from public.attendance where source = 'auto') as n")).rows[0].n;
      await tx.exec(sql);
      await tx.exec(sql);
      const after = (await tx.query<{ n: number }>("select (select count(*) from public.group_activities) + (select count(*) from public.attendance where source = 'auto') as n")).rows[0].n;
      const policies = (await tx.query<{ n: number }>(
        "select count(*)::int as n from pg_policies where (tablename = 'group_activities') or (tablename = 'activities' and policyname = 'activities_delete') or (tablename = 'attendance' and policyname in ('attendance_insert', 'attendance_update'))",
      )).rows[0].n;
      const triggers = (await tx.query<{ n: number }>("select count(*)::int as n from pg_trigger where tgname = 'group_activities_protect_columns'")).rows[0].n;
      res = { before, after, policies, triggers };
      await tx.rollback();
    });
    expect(res).not.toBeNull();
    expect(res!.after).toEqual(res!.before);
    expect(res!.policies).toBe(6);
    expect(res!.triggers).toBe(1);
  });

  it("befintlig närvaro är manuell och kolumnen har standardvärdet manual (migrationen ändrar inga rader)", async () => {
    const r = await db.query<{ n: number }>("select count(*)::int as n from public.attendance where source = 'manual'");
    expect(r.rows[0].n).toBe(data.attendance.filter((a) => a.source === "manual").length);
    const def = await db.query<{ d: string }>("select column_default as d from information_schema.columns where table_name = 'attendance' and column_name = 'source'");
    expect(def.rows[0].d).toContain("manual");
  });
});

describe("gruppmål (0033): läsning och skrivning – samma regler i RLS, triggern och policy.ts", () => {
  const memWrite = (row: Tables["group_goal_results"], userId: string, rawAccess: RawAccess<Tables> = raw) => {
    const a = actorOf(findPersona(userId));
    const cur = rawAccess.get("group_goal_results", row.id);
    return (!cur || canReadRow("group_goal_results", cur, a, rawAccess)) && canWriteRow("group_goal_results", row, a, rawAccess);
  };
  const pgWrite = async (userId: string, sql: string) => allowed(await asPersona(findPersona(userId), (tx) => attempt(tx, sql)));
  const at = "2027-02-02T15:00";
  const mariaCaseId = raw.get("activities", "a-x-grupp-maria")!.caseId;
  const amiraCaseId = raw.get("activities", "a-x-grupp-amira")!.caseId;
  /** Ett ärende i avtalet som inte är inbjudet till Amiras aktivitet. */
  const notInvitedCaseId = data.cases.find((c) => c.contractId === "c-bot" && !data.activities.some((a) => a.groupActivityId === "ga-x-bot" && a.caseId === c.id))!.id;
  /** Deltagarens tillfälle i aktiviteten (ett id som inte finns när deltagaren inte är inbjuden). */
  const actOf = (groupActivityId: string, caseId: string) => data.activities.find((a) => a.groupActivityId === groupActivityId && a.caseId === caseId)?.id ?? "a-x-saknas";
  const ins = (id: string, groupActivityId: string, caseId: string, setBy: string, contractId = "c-bot", activityId = actOf(groupActivityId, caseId), goalVersion = 0) =>
    `insert into public.group_goal_results (id, contract_id, group_activity_id, case_id, activity_id, goal_version, achieved, set_by, set_at)
     values ('${id}', '${contractId}', '${groupActivityId}', '${caseId}', '${activityId}', ${goalVersion}, false, '${setBy}', '${at}')`;
  const row = (
    id: string, groupActivityId: string, caseId: string, setBy: string, contractId = "c-bot", activityId = actOf(groupActivityId, caseId), goalVersion = 0,
  ): Tables["group_goal_results"] => ({ id, contractId, groupActivityId, caseId, activityId, goalVersion, achieved: false, setBy, setAt: at });

  it("testdatat: Amiras aktivitet har ett mål, två deltagare är markerade och en har inget val (Klarade automatiskt)", () => {
    expect(raw.get("group_activities", "ga-x-bot")!.goal).toBe("Alla skriver ett CV");
    expect(data.group_goal_results.map((r) => [r.id, r.achieved])).toEqual([["ggr-x-amira", false], ["ggr-x-skyddad", false]]);
    expect(data.group_goal_results.some((r) => r.caseId === mariaCaseId)).toBe(false);
  });

  it("läsning per roll: Miljonbemanning utom ekonomen med full- eller teamåtkomst – aldrig kommunen eller ekonomen; skyddat ärende bara namngivna", async () => {
    for (const p of personas) {
      const pg = await asPersona(p, async (tx) => (await tx.query<{ id: string }>("select id from public.group_goal_results order by id")).rows.map((r) => r.id));
      const mem = data.group_goal_results.filter((x) => canReadRow("group_goal_results", x, actorOf(p), raw)).map((x) => x.id).sort();
      expect(pg, personaKey(p)).toEqual(mem);
    }
    const memOf = (key: string) => data.group_goal_results.filter((x) => canReadRow("group_goal_results", x, actorOf(findPersona(key)), raw)).map((x) => x.id).sort();
    for (const key of ["u-amira", "u-petra|coach", "u-sara", "u-karin", "u-robin"]) expect(memOf(key), key).toContain("ggr-x-amira");
    for (const key of ["u-lars", "k-maria", "k-omar"]) expect(memOf(key), key).toEqual([]);
    // Den vilande spärren: bara namngiven huvudcoach och avtalsansvarig ser valet i det skyddade ärendet.
    expect(memOf(SKYDDAD_CASE.leadCoachId!)).toContain("ggr-x-skyddad");
    expect(memOf("u-johan")).toContain("ggr-x-skyddad");
    for (const key of ["u-amira", "u-sara", "u-karin", "u-robin"]) expect(memOf(key), key).not.toContain("ggr-x-skyddad");
  });

  it("nytt val: den som arbetar i ärendet i eget namn, bara för en inbjuden deltagare i en aktivitet med mål som inte är inställd – aldrig chef, admin, ekonom eller kommunen", async () => {
    const cases: [string, string, Tables["group_goal_results"], boolean][] = [
      ["u-amira", ins("ggr-t1", "ga-x-bot", mariaCaseId, "u-amira"), row("ggr-t1", "ga-x-bot", mariaCaseId, "u-amira"), true],
      ["u-sara", ins("ggr-t2", "ga-x-bot", mariaCaseId, "u-sara"), row("ggr-t2", "ga-x-bot", mariaCaseId, "u-sara"), true],
      ["u-petra|coach", ins("ggr-t3", "ga-x-bot", mariaCaseId, "u-petra"), row("ggr-t3", "ga-x-bot", mariaCaseId, "u-petra"), true],
      [SUPERVISOR, ins("ggr-t3b", "ga-x-bot", mariaCaseId, "u-petra"), row("ggr-t3b", "ga-x-bot", mariaCaseId, "u-petra"), true],
      // I någon annans namn, fel avtal, inte inbjuden, inställd aktivitet.
      ["u-amira", ins("ggr-t4", "ga-x-bot", mariaCaseId, "u-sara"), row("ggr-t4", "ga-x-bot", mariaCaseId, "u-sara"), false],
      ["u-amira", ins("ggr-t5", "ga-x-bot", mariaCaseId, "u-amira", "c-ny"), row("ggr-t5", "ga-x-bot", mariaCaseId, "u-amira", "c-ny"), false],
      ["u-amira", ins("ggr-t6", "ga-x-installd", amiraCaseId, "u-amira"), row("ggr-t6", "ga-x-installd", amiraCaseId, "u-amira"), false],
      ["u-amira", ins("ggr-t7", "ga-x-bot", notInvitedCaseId, "u-amira"), row("ggr-t7", "ga-x-bot", notInvitedCaseId, "u-amira"), false],
      // Läsläge, ekonomen och kommunen.
      ["u-karin", ins("ggr-t8", "ga-x-bot", mariaCaseId, "u-karin"), row("ggr-t8", "ga-x-bot", mariaCaseId, "u-karin"), false],
      ["u-robin", ins("ggr-t9", "ga-x-bot", mariaCaseId, "u-robin"), row("ggr-t9", "ga-x-bot", mariaCaseId, "u-robin"), false],
      ["u-lars", ins("ggr-t10", "ga-x-bot", mariaCaseId, "u-lars"), row("ggr-t10", "ga-x-bot", mariaCaseId, "u-lars"), false],
      ["k-maria", ins("ggr-t11", "ga-x-bot", mariaCaseId, "k-maria"), row("ggr-t11", "ga-x-bot", mariaCaseId, "k-maria"), false],
    ];
    for (const [key, sql, r, want] of cases) {
      expect({ pg: await pgWrite(key, sql), mem: memWrite(r, key) }, `${key} ${r.id}`).toEqual({ pg: want, mem: want });
    }
  });

  it("aktiviteten utan mål: inget val kan sparas (triggern och policy.ts)", async () => {
    // Coachen tar bort målet och försöker sedan markera en deltagare – i samma transaktion.
    const pg = await asPersona(findPersona("u-amira"), async (tx) => {
      const clear = await attempt(tx, `update public.group_activities set goal = null, goal_version = 1, updated_at = '${at}', updated_by = 'u-amira' where id = 'ga-x-bot'`, [], { keep: true });
      return { clear, insert: await attempt(tx, ins("ggr-t12", "ga-x-bot", mariaCaseId, "u-amira")) };
    });
    expect(pg.clear).toMatchObject({ ok: true, rows: 1 });
    expect(pg.insert).toMatchObject({ ok: false, code: "23514" });
    const mem = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    const ga = mem.rows("group_activities").find((g) => g.id === "ga-x-bot")!;
    ga.goal = null;
    ga.goalVersion = 1;
    expect(memWrite(row("ggr-t12", "ga-x-bot", mariaCaseId, "u-amira"), "u-amira", mem.raw())).toBe(false);
  });

  it("målets version följer målet: ändras målet räknas den upp med ett, och bara då – för alla (triggern och policy.ts)", async () => {
    const bot = raw.get("group_activities", "ga-x-bot")!;
    const upd = (sets: string) => `update public.group_activities set ${sets}, updated_at = '${at}', updated_by = 'u-amira' where id = 'ga-x-bot'`;
    const cases: [string, string, Partial<Tables["group_activities"]>, boolean][] = [
      ["nytt mål, ny version", "goal = 'Alla gör en intervju', goal_version = 1", { goal: "Alla gör en intervju", goalVersion: 1 }, true],
      ["målet borttaget, ny version", "goal = null, goal_version = 1", { goal: null, goalVersion: 1 }, true],
      ["nytt mål, samma version", "goal = 'Alla gör en intervju'", { goal: "Alla gör en intervju" }, false],
      ["nytt mål, två steg", "goal = 'Alla gör en intervju', goal_version = 2", { goal: "Alla gör en intervju", goalVersion: 2 }, false],
      ["samma mål, ny version", "name = 'Nytt namn', goal_version = 1", { name: "Nytt namn", goalVersion: 1 }, false],
      ["samma mål, samma version", "name = 'Nytt namn'", { name: "Nytt namn" }, true],
    ];
    for (const [label, sets, patch, want] of cases) {
      const r = { ...bot, ...patch, updatedAt: at, updatedBy: "u-amira" };
      expect({ pg: await pgWrite("u-amira", upd(sets)), mem: canWriteRow("group_activities", r, actorOf(findPersona("u-amira")), raw) }, label).toEqual({ pg: want, mem: want });
    }
    const service = await asUser(db, null, (tx) => attempt(tx, "update public.group_activities set goal = 'Alla gör en intervju' where id = 'ga-x-bot'"), { role: "service_role" });
    expect(service).toMatchObject({ ok: false, code: "23514" });
  });

  it("ett val gäller målet och inbjudan det gjordes för: en annan version eller ett annat tillfälle nekas, ett gammalt val kan föras över", async () => {
    const cases: [string, string, Tables["group_goal_results"], boolean][] = [
      ["målets nuvarande version och tillfälle", ins("ggr-t20", "ga-x-bot", mariaCaseId, "u-amira"), row("ggr-t20", "ga-x-bot", mariaCaseId, "u-amira"), true],
      ["en annan version", ins("ggr-t21", "ga-x-bot", mariaCaseId, "u-amira", "c-bot", "a-x-grupp-maria", 1), row("ggr-t21", "ga-x-bot", mariaCaseId, "u-amira", "c-bot", "a-x-grupp-maria", 1), false],
      ["en annan deltagares tillfälle", ins("ggr-t22", "ga-x-bot", mariaCaseId, "u-amira", "c-bot", "a-x-grupp-amira"), row("ggr-t22", "ga-x-bot", mariaCaseId, "u-amira", "c-bot", "a-x-grupp-amira"), false],
      ["ett tillfälle i en annan aktivitet", ins("ggr-t23", "ga-x-bot", amiraCaseId, "u-amira", "c-bot", "a-x-grupp-forra"), row("ggr-t23", "ga-x-bot", amiraCaseId, "u-amira", "c-bot", "a-x-grupp-forra"), false],
    ];
    for (const [label, sql, r, want] of cases) {
      expect({ pg: await pgWrite("u-amira", sql), mem: memWrite(r, "u-amira") }, label).toEqual({ pg: want, mem: want });
    }
    // Coachen byter målet: Amiras val gäller det tidigare målet. Ett nytt val utan att föra över raden nekas; raden förs över till
    // det nya målet (samma tillfälle) – också med samma val; en ny rad för det tidigare målet nekas, för det nya tillåts.
    const pg = await asPersona(findPersona("u-amira"), async (tx) => {
      const change = await attempt(tx, `update public.group_activities set goal = 'Alla gör en intervju', goal_version = 1, updated_at = '${at}', updated_by = 'u-amira' where id = 'ga-x-bot'`, [], { keep: true });
      return {
        change,
        stale: await attempt(tx, `update public.group_goal_results set achieved = true, set_at = '${at}' where id = 'ggr-x-amira'`),
        moved: await attempt(tx, `update public.group_goal_results set goal_version = 1, set_at = '${at}' where id = 'ggr-x-amira'`),
        old: await attempt(tx, ins("ggr-t24", "ga-x-bot", mariaCaseId, "u-amira")),
        fresh: await attempt(tx, ins("ggr-t25", "ga-x-bot", mariaCaseId, "u-amira", "c-bot", "a-x-grupp-maria", 1)),
      };
    });
    expect(pg).toMatchObject({ change: { ok: true, rows: 1 }, stale: { ok: false }, moved: { ok: true, rows: 1 }, old: { ok: false }, fresh: { ok: true, rows: 1 } });
    const mem = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    Object.assign(mem.rows("group_activities").find((g) => g.id === "ga-x-bot")!, { goal: "Alla gör en intervju", goalVersion: 1 });
    const cur = mem.raw().get("group_goal_results", "ggr-x-amira")!;
    expect({
      stale: memWrite({ ...cur, achieved: true, setAt: at }, "u-amira", mem.raw()),
      moved: memWrite({ ...cur, goalVersion: 1, setAt: at }, "u-amira", mem.raw()),
      old: memWrite(row("ggr-t24", "ga-x-bot", mariaCaseId, "u-amira"), "u-amira", mem.raw()),
      fresh: memWrite(row("ggr-t25", "ga-x-bot", mariaCaseId, "u-amira", "c-bot", "a-x-grupp-maria", 1), "u-amira", mem.raw()),
    }).toEqual({ stale: false, moved: true, old: false, fresh: true });
  });

  it("deltagaren tas bort ur aktiviteten: valet försvinner med tillfället (on delete cascade) – också utan rätt att radera val", async () => {
    const pg = await asPersona(findPersona("u-amira"), async (tx) => {
      const del = await attempt(tx, "delete from public.activities where id = 'a-x-grupp-amira'", [], { keep: true });
      const left = (await tx.query<{ n: number }>("select count(*)::int as n from public.group_goal_results where id = 'ggr-x-amira'")).rows[0].n;
      return { del, left };
    });
    expect(pg).toEqual({ del: { ok: true, rows: 1 }, left: 0 });
  });

  it("ändra: bara valet, i eget namn – aktivitet, ärende och avtal ändras aldrig, en ändring utan nytt val nekas och ingen raderar", async () => {
    const cur = raw.get("group_goal_results", "ggr-x-amira")!;
    const cases: [string, string, Tables["group_goal_results"], boolean][] = [
      ["u-amira", `update public.group_goal_results set achieved = true, set_at = '${at}' where id = 'ggr-x-amira'`, { ...cur, achieved: true, setAt: at }, true],
      ["u-sara", `update public.group_goal_results set achieved = true, set_by = 'u-sara', set_at = '${at}' where id = 'ggr-x-amira'`, { ...cur, achieved: true, setBy: "u-sara", setAt: at }, true],
      ["u-sara", `update public.group_goal_results set achieved = true, set_at = '${at}' where id = 'ggr-x-amira'`, { ...cur, achieved: true, setAt: at }, false],
      ["u-amira", `update public.group_goal_results set set_at = '${at}' where id = 'ggr-x-amira'`, { ...cur, setAt: at }, false],
      ["u-amira", `update public.group_goal_results set activity_id = 'a-x-grupp-maria', set_at = '${at}' where id = 'ggr-x-amira'`, { ...cur, activityId: "a-x-grupp-maria", setAt: at }, false],
      ["u-amira", `update public.group_goal_results set achieved = true, case_id = '${mariaCaseId}' where id = 'ggr-x-amira'`, { ...cur, achieved: true, caseId: mariaCaseId }, false],
      ["u-karin", `update public.group_goal_results set achieved = true, set_by = 'u-karin' where id = 'ggr-x-amira'`, { ...cur, achieved: true, setBy: "u-karin" }, false],
      ["u-lars", `update public.group_goal_results set achieved = true, set_by = 'u-lars' where id = 'ggr-x-amira'`, { ...cur, achieved: true, setBy: "u-lars" }, false],
      ["k-maria", `update public.group_goal_results set achieved = true, set_by = 'k-maria' where id = 'ggr-x-amira'`, { ...cur, achieved: true, setBy: "k-maria" }, false],
    ];
    for (const [key, sql, r, want] of cases) {
      expect({ pg: await pgWrite(key, sql), mem: memWrite(r, key) }, `${key} ${sql}`).toEqual({ pg: want, mem: want });
    }
    for (const key of ["u-amira", "u-johan", "u-robin"]) {
      expect(await pgWrite(key, "delete from public.group_goal_results where id = 'ggr-x-amira'"), key).toBe(false);
      expect(canWriteRow("group_goal_results", cur, actorOf(findPersona(key)), raw), key).toBe(false);
    }
  });

  it("ett val per deltagare och aktivitet: databasen och minnet stoppar ett andra (23505), också för servern", async () => {
    const service = await asUser(db, null, (tx) => attempt(tx, ins("ggr-t13", "ga-x-bot", amiraCaseId, "u-amira")), { role: "service_role" });
    expect(service).toMatchObject({ ok: false, code: "23505" });
    const mem = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    expect(() => mem.insertRow("group_goal_results", row("ggr-t13", "ga-x-bot", amiraCaseId, "u-amira"))).toThrow(UniqueError);
  });

  it("gruppmålets längd: 1–300 tecken (btrim) – kontrollen i tabellen och policy.ts", async () => {
    const bot = raw.get("group_activities", "ga-x-bot")!;
    const set = (goal: string) => `update public.group_activities set goal = '${goal}', goal_version = 1, updated_at = '${at}', updated_by = 'u-amira' where id = 'ga-x-bot'`;
    for (const [goal, want] of [["Alla gör en intervju", true], ["   ", false], ["x".repeat(301), false], ["x".repeat(300), true]] as const) {
      const r = { ...bot, goal, goalVersion: 1, updatedAt: at, updatedBy: "u-amira" };
      expect({ pg: await pgWrite("u-amira", set(goal)), mem: canWriteRow("group_activities", r, actorOf(findPersona("u-amira")), raw) }, goal.slice(0, 10)).toEqual({ pg: want, mem: want });
    }
  });

  it("migrationen tål att köras igen och ändrar då ingenting", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0033_gruppmal.sql`, "utf8");
    let res: { before: number; after: number; policies: number; triggers: number } | null = null;
    await db.transaction(async (tx) => {
      const count = async () => (await tx.query<{ n: number }>("select (select count(*) from public.group_goal_results) + (select count(*) from public.group_activities where goal is not null) as n")).rows[0].n;
      const before = await count();
      await tx.exec(sql);
      await tx.exec(sql);
      const after = await count();
      const policies = (await tx.query<{ n: number }>("select count(*)::int as n from pg_policies where tablename = 'group_goal_results'")).rows[0].n;
      const triggers = (await tx.query<{ n: number }>("select count(*)::int as n from pg_trigger where tgname in ('group_goal_results_check', 'group_activities_goal_version')")).rows[0].n;
      res = { before, after, policies, triggers };
      await tx.rollback();
    });
    expect(res).not.toBeNull();
    expect(res!.after).toEqual(res!.before);
    expect(res!.policies).toBe(3);
    expect(res!.triggers).toBe(2);
  });
});

// ================================================================ Yrkesområden, nivåer och återkommande aktiviteter (0035)
describe("återkommande aktiviteter (0035): läsning och skrivning – samma regler i RLS, triggern och policy.ts", () => {
  const at = "2027-02-01T09:30";
  const pgWrite = async (userId: string, sql: string) => allowed(await asPersona(findPersona(userId), (tx) => attempt(tx, sql)));
  const memWrite = (row: Tables["group_activity_series"], userId: string) => {
    const a = actorOf(findPersona(userId));
    const cur = raw.get("group_activity_series", row.id);
    return (!cur || canReadRow("group_activity_series", cur, a, raw)) && canWriteRow("group_activity_series", row, a, raw);
  };
  const LEVEL_2 = "grp-c-bot-niva-2";
  const series = (id: string, createdBy: string, patch: Partial<Tables["group_activity_series"]> = {}): Tables["group_activity_series"] => ({
    id, contractId: "c-bot", name: "Jobbsök", kind: "annat", audience: "level", audienceLevelId: LEVEL_2, audienceAreaCode: null, weekdays: [2, 4], startTime: "10:00",
    durationMin: 90, location: "Miljonbemanning Alby", responsibleId: null, goal: null, startsOn: "2027-02-08", endsOn: null, notify: false, createdBy, createdAt: at,
    updatedAt: null, updatedBy: null, endedAt: null, endedBy: null, progressGoalIds: [], ...patch,
  });
  const insertSeries = (r: Tables["group_activity_series"]) => insertSql("group_activity_series", r as unknown as Record<string, unknown>);

  it("testdatat: en serie per nivå med tillfällen 14 dagar framåt och månadens yrkesområdesträffar – deltagarna inbjudna av målgruppen", () => {
    expect(data.group_activity_series.map((x) => [x.audienceLevelId, x.weekdays.length])).toEqual([1, 2, 3, 4, 5].map((n) => [`grp-c-bot-niva-${n}`, n === 5 ? 1 : 2]));
    const occ = data.group_activities.filter((g) => g.seriesId);
    expect(occ.length).toBeGreaterThan(5);
    expect(occ.every((g) => g.startsAt > "2027-02-01T09:12" && g.startsAt <= "2027-02-15T23:59")).toBe(true);
    expect(data.group_activities.filter((g) => g.audience === "area").map((g) => g.audienceAreaCode)).toEqual(["G", "F", "D"]);
    expect(data.activities.filter((a) => a.inviteSource === "audience").length).toBeGreaterThan(50);
  });

  it("läsning per testperson: Miljonbemanning i avtalet utom ekonomen – aldrig kommunen", async () => {
    for (const p of personas) {
      const pg = await asPersona(p, async (tx) => (await tx.query<{ id: string }>("select id from public.group_activity_series order by id")).rows.map((r) => r.id));
      const mem = data.group_activity_series.filter((x) => canReadRow("group_activity_series", x, actorOf(p), raw)).map((x) => x.id).sort();
      expect(pg, personaKey(p)).toEqual(mem);
    }
    const memOf = (userId: string) => data.group_activity_series.filter((x) => canReadRow("group_activity_series", x, actorOf(findPersona(userId)), raw)).length;
    for (const userId of ["u-amira", "u-sara", "u-karin", "u-robin"]) expect(memOf(userId), userId).toBe(5);
    for (const userId of ["u-lars", "k-maria", "k-omar"]) expect(memOf(userId), userId).toBe(0);
  }, 60_000);

  it("ny serie: i eget namn av den som arbetar i ärendena, med en nivå eller ett yrkesområde i avtalet och giltiga dagar och tid", async () => {
    const cases: [string, Tables["group_activity_series"], boolean][] = [
      ["u-amira", series("ser-t1", "u-amira"), true],
      ["u-sara", series("ser-t2", "u-sara", { audience: "area", audienceLevelId: null, audienceAreaCode: "G" }), true],
      ["u-amira", series("ser-t3", "u-sara"), false],
      ["u-karin", series("ser-t4", "u-karin"), false],
      ["u-robin", series("ser-t5", "u-robin"), false],
      ["u-lars", series("ser-t6", "u-lars"), false],
      ["k-maria", series("ser-t7", "k-maria"), false],
      ["u-amira", series("ser-t8", "u-amira", { contractId: "c-ny" }), false],
      ["u-amira", series("ser-t9", "u-amira", { endedAt: at, endedBy: "u-amira" }), false],
      // Målgruppen: alltid en nivå eller ett yrkesområde, och den ska finnas i avtalet.
      ["u-amira", series("ser-t10", "u-amira", { audience: "manual" as never, audienceLevelId: null }), false],
      ["u-amira", series("ser-t11", "u-amira", { audienceLevelId: "grp-c-bot-vill-arbeta-heltid" }), false],
      ["u-amira", series("ser-t12", "u-amira", { audience: "area", audienceLevelId: null, audienceAreaCode: "X" }), false],
      ["u-amira", series("ser-t13", "u-amira", { audienceAreaCode: "G" }), false],
      // Veckodagarna: 1–5, stigande, minst en, inga dubbletter; tiden HH:MM; sista dagen inte före första.
      ["u-amira", series("ser-t14", "u-amira", { weekdays: [] }), false],
      ["u-amira", series("ser-t15", "u-amira", { weekdays: [6] }), false],
      ["u-amira", series("ser-t16", "u-amira", { weekdays: [2, 2] }), false],
      ["u-amira", series("ser-t17", "u-amira", { weekdays: [4, 2] }), false],
      ["u-amira", series("ser-t18", "u-amira", { weekdays: [1, 2, 3, 4, 5] }), true],
      ["u-amira", series("ser-t19", "u-amira", { startTime: "25:00" }), false],
      ["u-amira", series("ser-t20", "u-amira", { endsOn: "2027-02-01" }), false],
    ];
    for (const [userId, r, want] of cases) {
      expect({ pg: await pgWrite(userId, insertSeries(r)), mem: memWrite(r, userId) }, `${userId} ${r.id}`).toEqual({ pg: want, mem: want });
    }
  }, 60_000);

  it("ändra och avsluta: namn, plats, ansvarig, gruppmål och meddelandet i eget namn – dagar, tid, typ och målgrupp aldrig; avslutad ändras inte; ingen raderar", async () => {
    const s0 = raw.get("group_activity_series", "ser-c-bot-niva-2")!;
    const upd = (set: string) => `update public.group_activity_series set ${set} where id = '${s0.id}'`;
    const cases: [string, string, Tables["group_activity_series"], boolean][] = [
      ["u-amira", upd(`name = 'Rutiner', updated_at = '${at}', updated_by = 'u-amira'`), { ...s0, name: "Rutiner", updatedAt: at, updatedBy: "u-amira" }, true],
      ["u-amira", upd(`notify = true, updated_at = '${at}', updated_by = 'u-amira'`), { ...s0, notify: true, updatedAt: at, updatedBy: "u-amira" }, true],
      ["u-amira", upd(`name = 'Rutiner', updated_at = '${at}', updated_by = 'u-sara'`), { ...s0, name: "Rutiner", updatedAt: at, updatedBy: "u-sara" }, false],
      ["u-amira", upd(`weekdays = array[1]::integer[], updated_at = '${at}', updated_by = 'u-amira'`), { ...s0, weekdays: [1], updatedAt: at, updatedBy: "u-amira" }, false],
      ["u-amira", upd(`start_time = '11:00', updated_at = '${at}', updated_by = 'u-amira'`), { ...s0, startTime: "11:00", updatedAt: at, updatedBy: "u-amira" }, false],
      ["u-amira", upd(`audience_level_id = 'grp-c-bot-niva-3', updated_at = '${at}', updated_by = 'u-amira'`), { ...s0, audienceLevelId: "grp-c-bot-niva-3", updatedAt: at, updatedBy: "u-amira" }, false],
      ["u-amira", upd(`kind = 'yrkesmoment', updated_at = '${at}', updated_by = 'u-amira'`), { ...s0, kind: "yrkesmoment", updatedAt: at, updatedBy: "u-amira" }, false],
      ["u-amira", upd(`ends_on = '2027-02-01', ended_at = '${at}', ended_by = 'u-amira'`), { ...s0, endsOn: "2027-02-01", endedAt: at, endedBy: "u-amira" }, false],
      ["u-amira", upd(`ends_on = '2027-02-09', ended_at = '${at}', ended_by = 'u-amira'`), { ...s0, endsOn: "2027-02-09", endedAt: at, endedBy: "u-amira" }, true],
      ["u-amira", upd(`ends_on = '2027-03-01'`), { ...s0, endsOn: "2027-03-01" }, false],
      ["u-amira", upd(`ended_at = '${at}', ended_by = 'u-sara'`), { ...s0, endedAt: at, endedBy: "u-sara" }, false],
      ["u-amira", upd("name = name"), s0, false],
      ["u-karin", upd(`name = 'X', updated_at = '${at}', updated_by = 'u-karin'`), { ...s0, name: "X", updatedAt: at, updatedBy: "u-karin" }, false],
      ["u-lars", upd(`name = 'X', updated_at = '${at}', updated_by = 'u-lars'`), { ...s0, name: "X", updatedAt: at, updatedBy: "u-lars" }, false],
    ];
    for (const [userId, sql, row, want] of cases) {
      expect({ pg: await pgWrite(userId, sql), mem: memWrite(row, userId) }, `${userId} ${sql}`).toEqual({ pg: want, mem: want });
    }
    // En avslutad serie ändras inte.
    const ended = { ...s0, endsOn: "2027-02-09", endedAt: at, endedBy: "u-amira" };
    const pg = await asPersona(findPersona("u-amira"), async (tx) => {
      await attempt(tx, upd(`ends_on = '2027-02-09', ended_at = '${at}', ended_by = 'u-amira'`), [], { keep: true });
      return allowed(await attempt(tx, upd(`name = 'Igen', updated_at = '${at}', updated_by = 'u-amira'`)));
    });
    const rawEnded: RawAccess<Tables> = { ...raw, get: ((t: TableName, id: string) => (t === "group_activity_series" && id === s0.id ? ended : raw.get(t as never, id))) as RawAccess<Tables>["get"] };
    expect({ pg, mem: canWriteRow("group_activity_series", { ...ended, name: "Igen", updatedAt: at, updatedBy: "u-amira" }, actorOf(findPersona("u-amira")), rawEnded) }).toEqual({ pg: false, mem: false });
    for (const userId of ["u-amira", "u-johan", "u-robin"]) {
      expect(await pgWrite(userId, `delete from public.group_activity_series where id = '${s0.id}'`), userId).toBe(false);
      expect(canWriteRow("group_activity_series", s0, actorOf(findPersona(userId)), raw), userId).toBe(false);
    }
  }, 60_000);
});

describe("målgrupp, serie och inbjudningens källa på gruppaktiviteterna (0035) – samma regler i RLS, triggrarna och policy.ts", () => {
  const at = "2027-02-01T09:30";
  const pgWrite = async (userId: string, sql: string) => allowed(await asPersona(findPersona(userId), (tx) => attempt(tx, sql)));
  const memWrite = <N extends TableName>(t: N, row: Tables[N], userId: string) => {
    const a = actorOf(findPersona(userId));
    const cur = raw.get(t, row.id);
    return (!cur || canReadRow(t, cur, a, raw)) && canWriteRow(t, row, a, raw);
  };
  const newGroup = (id: string, createdBy: string, patch: Partial<Tables["group_activities"]> = {}): Tables["group_activities"] => ({
    id, contractId: "c-bot", name: "Yrkesområdesträff", kind: "annat", startsAt: "2027-02-18T14:00", durationMin: 90, location: "Miljonbemanning Alby", responsibleId: null, createdBy,
    createdAt: at, updatedAt: null, updatedBy: null, cancelledAt: null, cancelledBy: null, goal: null, goalVersion: 0, audience: "manual", audienceLevelId: null,
    audienceAreaCode: null, seriesId: null, notify: false, progressGoalIds: [], ...patch,
  });
  const ins = (r: Tables["group_activities"]) => insertSql("group_activities", r as unknown as Record<string, unknown>);

  it("ny aktivitet: målgruppen ska finnas i avtalet; tillfällen i en serie skapas bara av servern", async () => {
    const cases: [string, Tables["group_activities"], boolean][] = [
      ["u-sara", newGroup("ga-t1", "u-sara", { audience: "area", audienceAreaCode: "G" }), true],
      ["u-amira", newGroup("ga-t2", "u-amira", { audience: "level", audienceLevelId: "grp-c-bot-niva-3" }), true],
      ["u-amira", newGroup("ga-t3", "u-amira", { audience: "area", audienceAreaCode: "X" }), false],
      ["u-amira", newGroup("ga-t4", "u-amira", { audience: "level", audienceLevelId: "grp-c-bot-vill-arbeta-deltid" }), false],
      ["u-amira", newGroup("ga-t5", "u-amira", { audience: "manual", audienceAreaCode: "G" }), false],
      ["u-amira", newGroup("ga-t6", "u-amira", { audience: "level" }), false],
      ["u-amira", newGroup("ga-t7", "u-amira", { audience: "level", audienceLevelId: "grp-c-bot-niva-2", seriesId: "ser-c-bot-niva-2" }), false],
    ];
    for (const [userId, r, want] of cases) {
      expect({ pg: await pgWrite(userId, ins(r)), mem: memWrite("group_activities", r, userId) }, `${userId} ${r.id}`).toEqual({ pg: want, mem: want });
    }
    // Servern (service role) skapar tillfället i serien.
    const occ = newGroup("ga-t8", "u-erik", { audience: "level", audienceLevelId: "grp-c-bot-niva-2", seriesId: "ser-c-bot-niva-2", startsAt: "2027-02-17T13:30" });
    expect(await asUser(db, null, (tx) => attempt(tx, ins(occ)), { role: "service_role" })).toMatchObject({ ok: true, rows: 1 });
  }, 60_000);

  it("ändra: serien ändras aldrig; målgruppen kan sättas på en aktivitet utan målgrupp", async () => {
    const bot = raw.get("group_activities", "ga-x-bot")!;
    const occ = data.group_activities.find((g) => g.seriesId === "ser-c-bot-niva-2")!;
    const cases: [string, string, Tables["group_activities"], boolean][] = [
      ["u-amira", `update public.group_activities set audience = 'level', audience_level_id = 'grp-c-bot-niva-3', updated_at = '${at}', updated_by = 'u-amira' where id = 'ga-x-bot'`,
        { ...bot, audience: "level", audienceLevelId: "grp-c-bot-niva-3", updatedAt: at, updatedBy: "u-amira" }, true],
      ["u-amira", `update public.group_activities set series_id = 'ser-c-bot-niva-2', updated_at = '${at}', updated_by = 'u-amira' where id = 'ga-x-bot'`,
        { ...bot, seriesId: "ser-c-bot-niva-2", updatedAt: at, updatedBy: "u-amira" }, false],
      ["u-amira", `update public.group_activities set series_id = null, updated_at = '${at}', updated_by = 'u-amira' where id = '${occ.id}'`,
        { ...occ, seriesId: null, updatedAt: at, updatedBy: "u-amira" }, false],
      ["u-amira", `update public.group_activities set location = 'Rum 3', updated_at = '${at}', updated_by = 'u-amira' where id = '${occ.id}'`,
        { ...occ, location: "Rum 3", updatedAt: at, updatedBy: "u-amira" }, true],
    ];
    for (const [userId, sql, row, want] of cases) {
      expect({ pg: await pgWrite(userId, sql), mem: memWrite("group_activities", row, userId) }, `${userId} ${sql}`).toEqual({ pg: want, mem: want });
    }
  }, 60_000);

  it("ett tillfälle per serie och starttid: databasen och minnet stoppar en dubblett (23505), också för servern", async () => {
    const occ = data.group_activities.find((g) => g.seriesId === "ser-c-bot-niva-2")!;
    const dup = { ...occ, id: "ga-t-dup" };
    // Tiderna i testdatat är Stockholms tid (seed.sql sätter tidszonen) – samma tidszon här, så att starttiden är samma tidpunkt.
    expect(await asUser(db, null, async (tx) => {
      await tx.exec("set local timezone to 'Europe/Stockholm'");
      return attempt(tx, ins(dup));
    }, { role: "service_role" })).toMatchObject({ ok: false, code: "23505" });
    const mem = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    expect(() => mem.insertRow("group_activities", dup)).toThrow(UniqueError);
    // Utan serie gäller ingen sådan regel (två aktiviteter samma tid går bra).
    mem.insertRow("group_activities", { ...dup, id: "ga-t-utan-1", seriesId: null, audience: "manual", audienceLevelId: null });
    mem.insertRow("group_activities", { ...dup, id: "ga-t-utan-2", seriesId: null, audience: "manual", audienceLevelId: null });
  });

  it("inbjudningens källa: användare skapar bara manual och ändrar aldrig källan – audience skriver bara servern; borttagning prövas som förut", async () => {
    // En rad som målgruppen bjöd in, i ett ärende som Amira arbetar i (inte det skyddade – vilande spärr).
    const audienceRow = data.activities.find((a) => a.inviteSource === "audience" && a.caseId !== SKYDDAD_CASE.id)!;
    const own = data.activities.find((a) => a.caseId === audienceRow.caseId && a.inviteSource === "manual" && !a.groupActivityId)!;
    const insAct = (id: string, source: string) =>
      `insert into public.activities (id, case_id, kind, starts_at, duration_min, location, note, group_activity_id, invite_source)
       values ('${id}', '${own.caseId}', 'möte', '2027-03-01T15:00', 60, 'Alby', '', null, '${source}')`;
    const newAct = (id: string, inviteSource: Tables["activities"]["inviteSource"]): Tables["activities"] => ({
      id, caseId: own.caseId, kind: "möte", startsAt: "2027-03-01T15:00", durationMin: 60, location: "Alby", note: "", groupActivityId: null, inviteSource,
    });
    const coach = "u-amira";
    const cases: [string, string, Tables["activities"], boolean][] = [
      [coach, insAct("a-t-src1", "manual"), newAct("a-t-src1", "manual"), true],
      [coach, insAct("a-t-src2", "audience"), newAct("a-t-src2", "audience"), false],
      [coach, `update public.activities set invite_source = 'manual' where id = '${audienceRow.id}'`, { ...audienceRow, inviteSource: "manual" }, false],
      [coach, `update public.activities set invite_source = 'audience' where id = '${own.id}'`, { ...own, inviteSource: "audience" }, false],
      [coach, `update public.activities set location = 'Rum 4' where id = '${audienceRow.id}'`, { ...audienceRow, location: "Rum 4" }, true],
    ];
    for (const [userId, sql, row, want] of cases) {
      expect({ pg: await pgWrite(userId, sql), mem: memWrite("activities", row, userId) }, `${userId} ${sql}`).toEqual({ pg: want, mem: want });
    }
    // Borttagning (ingen närvaro): den som arbetar i ärendet – också en rad som målgruppen bjöd in (inställd aktivitet).
    expect(await pgWrite(coach, `delete from public.activities where id = '${audienceRow.id}'`)).toBe(true);
    expect(canWriteRow("activities", audienceRow, actorOf(findPersona(coach)), raw)).toBe(true);
    // Servern skriver audience.
    expect(await asUser(db, null, (tx) => attempt(tx, insAct("a-t-src3", "audience")), { role: "service_role" })).toMatchObject({ ok: true, rows: 1 });
    // Kontrollen i tabellen: bara manual och audience.
    expect(await asUser(db, null, (tx) => attempt(tx, insAct("a-t-src4", "annat")), { role: "service_role" })).toMatchObject({ ok: false, code: "23514" });
  }, 60_000);

  it("fria grupper finns inte längre: en ny aktiv grupp, en återställd grupp och ett nytt aktivt medlemskap i en grupp nekas – också för servern", async () => {
    const service = <T>(fn: (tx: Tx) => Promise<T>) => asUser(db, null, fn, { role: "service_role" });
    const g = (id: string, archived: boolean) =>
      `insert into public.groupings (id, contract_id, kind, category, name, description, sort_order, created_at, created_by, updated_at, updated_by, archived_at, archived_by)
       values ('${id}', 'c-bot', 'group', null, 'Tisdagsgruppen', '', 9, '${at}', 'u-sara', null, null, ${archived ? `'${at}', 'system'` : "null, null"})`;
    expect(await service((tx) => attempt(tx, g("grp-t-aktiv", false)))).toMatchObject({ ok: false, code: "23514" });
    // Historik (arkiverad) går att läsa in.
    expect(await service((tx) => attempt(tx, g("grp-t-arkiv", true)))).toMatchObject({ ok: true, rows: 1 });
    expect(await service((tx) => attempt(tx, "update public.groupings set archived_at = null, archived_by = null where id = 'grp-c-bot-g-mandag'"))).toMatchObject({ ok: false, code: "23514" });
    const removed = data.grouping_members.find((m) => m.kind === "group" && m.removedAt != null)!;
    expect(await service((tx) => attempt(tx, `update public.grouping_members set removed_at = null, removed_by = null where id = '${removed.id}'`))).toMatchObject({ ok: false, code: "23514" });
  });

  it("migrationen tål att köras igen (SQL Editor) och ändrar då ingenting", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0035_yrkesomraden_nivaer.sql`, "utf8");
    type Snap = { groupings: string; members: string; policies: number; triggers: number };
    let res: { before: Snap; after: Snap } | null = null;
    await db.transaction(async (tx) => {
      const snap = async (): Promise<Snap> => ({
        groupings: (await tx.query<{ x: string }>("select string_agg(id || ':' || coalesce(archived_by, '-') || ':' || coalesce(archived_at::text, '-'), ',' order by id) as x from public.groupings")).rows[0].x,
        members: (await tx.query<{ x: string }>("select string_agg(id || ':' || coalesce(removed_at::text, '-'), ',' order by id) as x from public.grouping_members")).rows[0].x,
        policies: (await tx.query<{ n: number }>("select count(*)::int as n from pg_policies where tablename in ('group_activity_series', 'group_activities')")).rows[0].n,
        triggers: (await tx.query<{ n: number }>(
          "select count(*)::int as n from pg_trigger where tgname in ('groupings_no_free_groups', 'grouping_members_no_free_groups', 'group_activity_series_protect_columns', 'group_activities_audience', 'group_activity_series_audience', 'group_activities_series', 'activities_invite_source')",
        )).rows[0].n,
      });
      const before = await snap();
      await tx.exec(sql);
      await tx.exec(sql);
      res = { before, after: await snap() };
      await tx.rollback();
    });
    expect(res).not.toBeNull();
    expect(res!.after).toEqual(res!.before);
    expect(res!.after.policies).toBe(6);
    expect(res!.after.triggers).toBe(7);
  });
});

describe("byt yrkesområde (0036): läsning och skrivning – samma regler i RLS, triggern och policy.ts", () => {
  const LINNEA = "case-260163";
  const NADIA = "case-260143";
  // Ett nytt byte i Linneas ärende (D → C, nummer 2) – Linnea har D och yrkesspåret Restaurangbiträde sedan testdatats byte,
  // inget alternativ. Den 1 februari – fakturan från februari (bytesmånaden, Karims beslut 2026-12-02 – avtalets
  // billing.areaChangeFrom). Varje byte har en egen ny anteckning (note-<id>) av den som byter.
  // Tiden är testklockans (mm.app_now(): klockan står på 09.12 när blocket börjar – se beforeEach nedan).
  const at = "2027-02-01T09:12";
  const row = (id: string, changedBy: string, patch: Partial<Tables["case_area_changes"]> = {}): Tables["case_area_changes"] => ({
    id, contractId: "c-bot", caseId: LINNEA, fromArea: "D", toArea: "C", effectiveMonth: "2027-02", changedBy, changedAt: at, noteId: `note-${id}`, seq: 2,
    fromTrack: "Restaurangbiträde", toTrack: "", fromSecondaryArea: null, ...patch,
  });
  const ins = (r: Tables["case_area_changes"]) => insertSql("case_area_changes", r as unknown as Record<string, unknown>);
  /** Motiveringen till bytet: en ny anteckning av den som byter (eller det som patch säger), i bytets ärende. */
  const noteFor = (r: Tables["case_area_changes"], patch: Partial<Tables["case_notes"]> = {}): Tables["case_notes"] => ({
    id: `note-${r.id}`, contractId: "c-bot", caseId: r.caseId, authorId: r.changedBy, occurredOn: "2027-02-01", kind: "other", audience: "team",
    body: "Byte av yrkesområde: motivering.", createdAt: at, updatedAt: null, removedAt: null, removedBy: null, ...patch,
  });
  const insNote = (n: Tables["case_notes"]) => insertSql("case_notes", n as unknown as Record<string, unknown>);
  // Minnet med samma klocka som databasen (RawAccess.now – triggern jämför med mm.app_now()) och anteckningen för bytet.
  const clockedWith = (notes: Tables["case_notes"][] = []): RawAccess<Tables> => ({
    get: ((n: TableName, id: string) => (n === "case_notes" ? notes.find((x) => x.id === id) ?? raw.get("case_notes", id) : raw.get(n, id))) as RawAccess<Tables>["get"],
    all: ((n: TableName) => (n === "case_notes" ? [...raw.all("case_notes"), ...notes] : raw.all(n))) as RawAccess<Tables>["all"],
    now: () => at,
  });
  const memWrite = (r: Tables["case_area_changes"], key: string, notes: Tables["case_notes"][] = [noteFor(r)]) => canWriteRow("case_area_changes", r, actorOf(findPersona(key)), clockedWith(notes));
  /** Som testpersonen, med anteckningen (anteckningarna) inlagd först som postgres i samma transaktion. */
  const asPersonaWith = <T,>(key: string, notes: Tables["case_notes"][], fn: (tx: Tx) => Promise<T>): Promise<T> => {
    const p = findPersona(key);
    const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
    return asUser(db, authOf(p.actor.userId), fn, {
      before: async (tx) => {
        for (const n of notes) await tx.query(insNote(n));
        if (roles.size > 1) await chooseRole(p.actor.userId, p.actor.role)(tx);
      },
    });
  };
  const pgChange = async (key: string, r: Tables["case_area_changes"], notes: Tables["case_notes"][] = [noteFor(r)]) => allowed(await asPersonaWith(key, notes, (tx) => attempt(tx, ins(r))));
  const serviceChange = (r: Tables["case_area_changes"], notes: Tables["case_notes"][] = [noteFor(r)]) =>
    asUser(db, null, (tx) => attempt(tx, ins(r)), { role: "service_role", before: async (tx) => { for (const n of notes) await tx.query(insNote(n)); } });
  const pgWrite = async (key: string, sql: string) => allowed(await asPersona(findPersona(key), (tx) => attempt(tx, sql)));
  // Testklockan startar om på 09.12 (som när seeden lästes in) – blocket kan köras långt efter att databasen skapades. Tiderna i
  // raderna är Stockholms tid: samma tidszon som databasen har i drift (0001; en kopia av databasen i testet startar i UTC).
  beforeEach(async () => {
    await db.exec("set timezone to 'Europe/Stockholm'");
    await db.query(`update public.app_settings set value = to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') where key = 'clock_real_epoch'`);
  });

  it("testdatat: Linneas byte G → D den 27 januari med motiveringen i en anteckning, fakturan på D från januari (bytesmånaden)", () => {
    expect(data.case_area_changes).toEqual([expect.objectContaining({
      id: "cac-seed-linnea", caseId: LINNEA, fromArea: "G", toArea: "D", effectiveMonth: "2027-01", noteId: "note-byte-linnea", seq: 1,
      fromTrack: "Lagerarbetare – plock och pack", toTrack: "Restaurangbiträde", fromSecondaryArea: "D",
    })]);
    expect(raw.get("case_notes", "note-byte-linnea")?.caseId).toBe(LINNEA);
    expect(raw.get("cases", LINNEA)).toMatchObject({ primaryAreaCode: "D", vocationalTrack: "Restaurangbiträde", secondaryAreaCode: null });
  });

  it("läsning per roll: Miljonbemanning i avtalet, också ekonomen – aldrig kommunen", async () => {
    for (const p of personas) {
      const pg = await asPersona(p, async (tx) => (await tx.query<{ id: string }>("select id from public.case_area_changes order by id")).rows.map((r) => r.id));
      const mem = data.case_area_changes.filter((x) => canReadRow("case_area_changes", x, actorOf(p), raw)).map((x) => x.id).sort();
      expect(pg, personaKey(p)).toEqual(mem);
    }
    const memOf = (key: string) => data.case_area_changes.filter((x) => canReadRow("case_area_changes", x, actorOf(findPersona(key)), raw)).map((x) => x.id);
    for (const key of ["u-amira", "u-erik", "u-sara", "u-johan", "u-karin", "u-robin", "u-lars", SUPERVISOR]) expect(memOf(key), key).toEqual(["cac-seed-linnea"]);
    for (const key of ["k-maria", "k-omar", "deltagare"]) expect(memOf(key), key).toEqual([]);
  });

  it("nytt byte: coach, samordnare och avtalsansvarig i eget namn – aldrig chef, admin, ekonom, kommunen eller den vilande rollen handledare", async () => {
    const cases: [string, Tables["case_area_changes"], boolean][] = [
      ["u-amira", row("cac-t1", "u-amira"), true],
      ["u-erik", row("cac-t2", "u-erik"), true],
      ["u-sara", row("cac-t3", "u-sara"), true],
      ["u-johan", row("cac-t4", "u-johan"), true],
      ["u-amira", row("cac-t5", "u-sara"), false],
      ["u-karin", row("cac-t6", "u-karin"), false],
      ["u-robin", row("cac-t7", "u-robin"), false],
      ["u-lars", row("cac-t8", "u-lars"), false],
      ["k-maria", row("cac-t9", "k-maria"), false],
      [SUPERVISOR, row("cac-t10", "u-petra"), false],
    ];
    for (const [key, r, want] of cases) {
      expect({ pg: await pgChange(key, r), mem: memWrite(r, key) }, `${key} ${r.id}`).toEqual({ pg: want, mem: want });
    }
  });

  it("raden stämmer med ärendet: aktivt nytt yrkesområde i avtalet, skilt från det gamla, anteckningen i ärendet och avtalets månad (bytesmånaden) – för alla", async () => {
    const bad: [string, Tables["case_area_changes"]][] = [
      ["okänt yrkesområde", row("cac-b1", "u-amira", { toArea: "Z" })],
      ["samma yrkesområde", row("cac-b2", "u-amira", { toArea: "D" })],
      ["anteckning i ett annat ärende", row("cac-b3", "u-amira", { noteId: "note-nadia-samtal" })],
      ["månaden efter bytet (avtalet säger bytesmånaden)", row("cac-b4", "u-amira", { effectiveMonth: "2027-03" })],
      ["månaden före bytet", row("cac-b11", "u-amira", { effectiveMonth: "2027-01" })],
      ["fel avtal", row("cac-b5", "u-amira", { contractId: "c-ny" })],
      ["ärende i ett annat avtal än raden", row("cac-b6", "u-amira", { caseId: NADIA })],
    ];
    for (const [label, r] of bad) {
      expect({ pg: await pgChange("u-amira", r), mem: memWrite(r, "u-amira") }, label).toEqual({ pg: false, mem: false });
      const service = await serviceChange(r);
      expect(service.ok, `${label} (service role)`).toBe(false);
    }
    // Ett inaktivt yrkesområde i avtalet: nekas av triggern också för servern.
    const b7 = row("cac-b7", "u-amira");
    const inactive = async (tx: Tx) => {
      await tx.query(insNote(noteFor(b7)));
      await tx.query("update public.contract_areas set active = false where contract_id = 'c-bot' and code = 'C'");
    };
    const pg = await asUser(db, authOf("u-amira"), (tx) => attempt(tx, ins(b7)), { before: inactive });
    expect(pg).toMatchObject({ ok: false, code: "23514" });
    const mem = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    mem.rows("contract_areas").find((a) => a.contractId === "c-bot" && a.code === "C")!.active = false;
    mem.insertRow("case_notes", noteFor(b7));
    expect(canWriteRow("case_area_changes", b7, actorOf(findPersona("u-amira")), { ...mem.raw(), now: () => at })).toBe(false);
    // Fel nummer (inte nästa i ärendet) och en anteckning som redan är motivering till ett annat byte (unik): nekas för alla,
    // också servern.
    const reused = row("cac-b10", "u-amira", { noteId: "note-byte-linnea" });
    for (const [label, r] of [["nummer 1 igen", row("cac-b8", "u-amira", { seq: 1 })], ["nummer 3", row("cac-b9", "u-amira", { seq: 3 })], ["samma motivering igen", reused]] as const) {
      expect({ pg: await pgChange("u-amira", r), mem: memWrite(r, "u-amira") }, label).toEqual({ pg: false, mem: false });
      const service = await serviceChange(r);
      expect(service.ok, `${label} (service role)`).toBe(false);
    }
    expect(await serviceChange(reused)).toMatchObject({ ok: false, code: "23505" });
  });

  it("avtalets regel (billing.areaChangeFrom, Karims beslut 2026-12-02, 0049): next_month tar emot månaden efter och nekar bytesmånaden, utan nyckeln gäller bytesmånaden – samma i triggern och policy.ts, för inloggade och servern", async () => {
    type Rule = "next_month" | "change_month" | null;
    const contract = raw.get("contracts", "c-bot")!;
    /** Avtalets konfiguration med regeln (null = utan nyckeln). */
    const configWith = (rule: Rule) => {
      const { areaChangeFrom: _drop, ...billing } = contract.config.billing!;
      void _drop;
      return { ...contract.config, billing: rule ? { ...billing, areaChangeFrom: rule } : billing };
    };
    const setRule = (rule: Rule) => async (tx: Tx) => {
      await tx.query("update public.contracts set config = $1::jsonb where id = 'c-bot'", [JSON.stringify(configWith(rule))]);
    };
    const memWith = (r: Tables["case_area_changes"], rule: Rule) => {
      const base = clockedWith([noteFor(r)]);
      const k = { ...contract, config: configWith(rule) };
      const access: RawAccess<Tables> = {
        get: ((n: TableName, id: string) => (n === "contracts" && id === k.id ? k : base.get(n, id))) as RawAccess<Tables>["get"],
        all: ((n: TableName) => (n === "contracts" ? base.all("contracts").map((x) => (x.id === k.id ? k : x)) : base.all(n))) as RawAccess<Tables>["all"],
        now: base.now,
      };
      return canWriteRow("case_area_changes", r, actorOf(findPersona("u-amira")), access);
    };
    const roles = new Set(data.memberships.filter((m) => m.userId === "u-amira").map((m) => m.role));
    const pgWith = async (r: Tables["case_area_changes"], rule: Rule) => allowed(await asUser(db, authOf("u-amira"), (tx) => attempt(tx, ins(r)), {
      before: async (tx) => {
        await tx.query(insNote(noteFor(r)));
        await setRule(rule)(tx);
        if (roles.size > 1) await chooseRole("u-amira", "coach")(tx);
      },
    }));
    const serviceWith = async (r: Tables["case_area_changes"], rule: Rule) => allowed(await asUser(db, null, (tx) => attempt(tx, ins(r)), {
      role: "service_role", before: async (tx) => { await tx.query(insNote(noteFor(r))); await setRule(rule)(tx); },
    }));
    // Bytet den 1 februari: bytesmånaden februari, månaden efter mars.
    const cases: [string, Tables["case_area_changes"], Rule, boolean][] = [
      ["next_month: månaden efter", row("cac-r1", "u-amira", { effectiveMonth: "2027-03" }), "next_month", true],
      ["next_month: bytesmånaden", row("cac-r2", "u-amira", { effectiveMonth: "2027-02" }), "next_month", false],
      ["change_month: bytesmånaden", row("cac-r3", "u-amira", { effectiveMonth: "2027-02" }), "change_month", true],
      ["change_month: månaden efter", row("cac-r4", "u-amira", { effectiveMonth: "2027-03" }), "change_month", false],
      ["utan nyckeln: bytesmånaden", row("cac-r5", "u-amira", { effectiveMonth: "2027-02" }), null, true],
      ["utan nyckeln: månaden efter", row("cac-r6", "u-amira", { effectiveMonth: "2027-03" }), null, false],
    ];
    for (const [label, r, rule, want] of cases) {
      expect({ pg: await pgWith(r, rule), mem: memWith(r, rule), service: await serviceWith(r, rule) }, label).toEqual({ pg: want, mem: want, service: want });
    }
  });

  it("kedjan för inloggade: ingen påhittad historik – från ärendets nuvarande yrkesområde, inte äldre än det förra bytet, med aktuell tid", async () => {
    const bad: [string, Tables["case_area_changes"]][] = [
      // Ett byte "från A" ändrar vilket yrkesområde tidigare månader faktureras på (areaForMonth) – Linnea har D.
      ["från ett annat yrkesområde än ärendets", row("cac-k1", "u-amira", { fromArea: "A", toArea: "D" })],
      ["från det gamla yrkesområdet före förra bytet", row("cac-k2", "u-amira", { fromArea: "G" })],
      ["bakåtdaterat före förra bytet", row("cac-k3", "u-amira", { changedAt: "2027-01-20T10:00", effectiveMonth: "2027-01" })],
      ["bakåtdaterat i samma månad", row("cac-k4", "u-amira", { changedAt: "2027-02-01T08:00" })],
      ["framåtdaterat", row("cac-k5", "u-amira", { changedAt: "2027-02-01T10:00" })],
    ];
    for (const [label, r] of bad) {
      expect({ pg: await pgChange("u-amira", r), mem: memWrite(r, "u-amira") }, label).toEqual({ pg: false, mem: false });
    }
    const k1 = row("cac-k1", "u-amira", { fromArea: "A", toArea: "D" });
    const pg = await asPersonaWith("u-amira", [noteFor(k1)], (tx) => attempt(tx, ins(k1)));
    expect(pg).toMatchObject({ ok: false, code: "23514" });
    // Inom 10 minuter från klockan: giltigt.
    const near = row("cac-k6", "u-amira", { changedAt: "2027-02-01T09:15" });
    expect({ pg: await pgChange("u-amira", near), mem: memWrite(near, "u-amira") }).toEqual({ pg: true, mem: true });
  });

  it("bytet utgår från ärendets nuvarande yrkesspår och alternativ – annars nekas hela bytet (23514)", async () => {
    const bad: [string, Tables["case_area_changes"]][] = [
      ["ett annat yrkesspår än ärendets", row("cac-s1", "u-amira", { fromTrack: "Lagerarbetare – plock och pack" })],
      ["ett alternativ som ärendet inte har", row("cac-s2", "u-amira", { fromSecondaryArea: "G" })],
    ];
    for (const [label, r] of bad) {
      expect({ pg: await pgChange("u-amira", r), mem: memWrite(r, "u-amira") }, label).toEqual({ pg: false, mem: false });
      expect(await asPersonaWith("u-amira", [noteFor(r)], (tx) => attempt(tx, ins(r))), label).toMatchObject({ ok: false, code: "23514" });
    }
    // Ett avslutat ärende: nekas.
    const closed = row("cac-s3", "u-amira");
    const pg = await asUser(db, authOf("u-amira"), (tx) => attempt(tx, ins(closed)), {
      before: async (tx) => { await tx.query(insNote(noteFor(closed))); await tx.query(`update public.cases set status = 'closed' where id = '${LINNEA}'`); },
    });
    expect(pg).toMatchObject({ ok: false, code: "23514" });
  });

  it("motiveringen är en ny anteckning av den som byter: aldrig någon annans, en borttagen, en gammal eller en annan typ – samma i RLS och policy.ts", async () => {
    const r = (id: string) => row(id, "u-amira");
    const bad: [string, Tables["case_area_changes"], Tables["case_notes"]][] = [
      ["Saras anteckning", r("cac-n1"), noteFor(r("cac-n1"), { authorId: "u-sara" })],
      ["en borttagen anteckning", r("cac-n2"), noteFor(r("cac-n2"), { removedAt: at, removedBy: "u-amira" })],
      ["en gammal anteckning", r("cac-n3"), noteFor(r("cac-n3"), { createdAt: "2027-01-20T10:00" })],
      ["en kundkontakt", r("cac-n4"), noteFor(r("cac-n4"), { kind: "customer_contact", audience: "full" })],
    ];
    for (const [label, change, note] of bad) {
      expect({ pg: await pgChange("u-amira", change, [note]), mem: memWrite(change, "u-amira", [note]) }, label).toEqual({ pg: false, mem: false });
    }
    // En befintlig anteckning i ärendet (testdatat – Saras samtalsanteckning i Nadias ärende) kan inte göras till motivering av
    // någon annan, och blir alltså aldrig låst för sin författare.
    const sara = raw.get("case_notes", "note-nadia-samtal")!;
    expect(sara.authorId).not.toBe("u-erik");
    const hijack: Tables["case_area_changes"] = {
      ...row("cac-n5", "u-erik"), caseId: NADIA, fromArea: "G", toArea: "C", seq: 1, noteId: sara.id, fromTrack: raw.get("cases", NADIA)!.vocationalTrack,
    };
    expect({ pg: await pgChange("u-erik", hijack, []), mem: memWrite(hijack, "u-erik", []) }).toEqual({ pg: false, mem: false });
  });

  it("bytet och ärendet i samma transaktion: en enda sats ändrar ärendets yrkesområde, yrkesspår och alternativ – ett halvt byte kan inte bli kvar", async () => {
    const r = row("cac-t1", "u-amira", { toTrack: "Bygg – grund och arbetsmiljö" });
    const res = await asPersonaWith("u-amira", [noteFor(r)], async (tx) => {
      const change = await attempt(tx, ins(r), [], { keep: true });
      const after = (await tx.query<{ a: string; t: string; s: string | null }>(`select primary_area_code as a, vocational_track as t, secondary_area_code as s from public.cases_public where id = '${LINNEA}'`)).rows[0];
      return { change, after };
    });
    expect(res).toEqual({ change: { ok: true, rows: 1 }, after: { a: "C", t: "Bygg – grund och arbetsmiljö", s: null } });
    // Ett alternativt yrkesområde som blir det nya tas bort i samma sats.
    const viaSecondary = row("cac-t2", "u-amira", { fromSecondaryArea: "C" });
    const res2 = await asUser(db, authOf("u-amira"), async (tx) => {
      const change = await attempt(tx, ins(viaSecondary), [], { keep: true });
      const after = (await tx.query<{ a: string; s: string | null }>(`select primary_area_code as a, secondary_area_code as s from public.cases_public where id = '${LINNEA}'`)).rows[0];
      return { change, after };
    }, { before: async (tx) => { await tx.query(insNote(noteFor(viaSecondary))); await tx.query(`update public.cases set secondary_area_code = 'C' where id = '${LINNEA}'`); } });
    expect(res2).toEqual({ change: { ok: true, rows: 1 }, after: { a: "C", s: null } });
    // Servern (service role, t.ex. testdatat) skriver bara raden – ärendet ändras inte.
    const sys = await asUser(db, null, async (tx) => {
      await tx.query(insNote(noteFor(r)));
      await tx.query(ins(r));
      return (await tx.query<{ a: string }>(`select primary_area_code as a from public.cases where id = '${LINNEA}'`)).rows[0].a;
    }, { role: "service_role" });
    expect(sys).toBe("D");
  });

  it("ärendets yrkesområde ändras aldrig direkt efter bekräftelsen, och kommunen ändrar aldrig yrkesområdena efter mottagandet – samma i triggern och policy.ts", async () => {
    const cur = (id: string) => raw.get("cases", id)!;
    const memCase = (key: string, id: string, patch: Partial<Case>) => canWriteRow("cases", { ...cur(id), ...patch }, actorOf(findPersona(key)), raw);
    const cases: [string, string, string, Partial<Case>, boolean][] = [
      ["u-amira", LINNEA, "update public.cases set primary_area_code = 'C' where id = '${id}'", { primaryAreaCode: "C" }, false],
      ["u-sara", LINNEA, "update public.cases set primary_area_code = 'C' where id = '${id}'", { primaryAreaCode: "C" }, false],
      ["u-johan", NADIA, "update public.cases set primary_area_code = 'C', vocational_track = '' where id = '${id}'", { primaryAreaCode: "C", vocationalTrack: "" }, false],
      ["k-maria", NADIA, "update public.cases set primary_area_code = 'C' where id = '${id}' and primary_area_code = 'G'", { primaryAreaCode: "C" }, false],
      ["k-maria", NADIA, "update public.cases set secondary_area_code = 'C' where id = '${id}'", { secondaryAreaCode: "C" }, false],
      // Det alternativa yrkesområdet (Miljonbemanning) och kommunens kontaktuppgifter ändras som förut.
      ["u-sara", NADIA, "update public.cases set secondary_area_code = 'C' where id = '${id}'", { secondaryAreaCode: "C" }, true],
      ["k-maria", NADIA, "update public.cases set referrer_phone = '08-000 00 00' where id = '${id}'", { referrerPhone: "08-000 00 00" }, true],
    ];
    for (const [key, id, sql, patch, want] of cases) {
      expect({ pg: await pgWrite(key, sql.replace("${id}", id)), mem: memCase(key, id, patch) }, `${key} ${sql}`).toEqual({ pg: want, mem: want });
    }
    // Före bekräftelsen väljs yrkesområdet som förut (avropsinkorgen, accepten) – av Miljonbemanning, aldrig av kommunen.
    const waiting = data.cases.find((c) => c.status === "acknowledged" && c.contractId === "c-bot")!;
    expect({ pg: await pgWrite("u-sara", `update public.cases set primary_area_code = 'C' where id = '${waiting.id}'`), mem: memCase("u-sara", waiting.id, { primaryAreaCode: "C" }) }).toEqual({ pg: true, mem: true });
    if (waiting.referrerId) {
      const ref = personas.find((p) => p.actor.userId === waiting.referrerId);
      if (ref) {
        expect({ pg: await pgWrite(ref.actor.userId, `update public.cases set primary_area_code = 'C' where id = '${waiting.id}'`), mem: memCase(ref.actor.userId, waiting.id, { primaryAreaCode: "C" }) }).toEqual({ pg: false, mem: false });
      }
    }
    expect(await asPersona(findPersona("u-amira"), (tx) => attempt(tx, `update public.cases set primary_area_code = 'C' where id = '${LINNEA}'`))).toMatchObject({ ok: false, code: "42501" });

    // Statusen som spärren utgår från går inte runt: först statusen tillbaka, sedan yrkesområdet, sist statusen fram igen – varje
    // steg en egen sats (som PostgREST), i triggern och i policy.ts. Kommunen ändrar aldrig status; ett bekräftat ärende blir
    // aldrig en väntande eller avböjd beställning igen.
    const kommunCase = data.cases.find((c) => c.status === "active" && c.referrerId === "k-maria" && c.contractId === "c-bot")!;
    const coachCase = data.cases.find((c) => c.status === "active" && c.leadCoachId === "u-amira" && c.id !== LINNEA && c.contractId === "c-bot")!;
    const sqlOf = (patch: Partial<Case>) => Object.entries(patch).map(([k, v]) => `${snakeCase(k)} = ${v == null ? "null" : `'${String(v)}'`}`).join(", ");
    /** Stegen i tur och ordning: om varje steg gick igenom, och ärendets status och yrkesområden efteråt – i PG och i minnet. */
    const stepwise = async (key: string, caseId: string, steps: Partial<Case>[]) => {
      const pg = await asPersona(findPersona(key), async (tx) => {
        const ok: boolean[] = [];
        for (const st of steps) ok.push(allowed(await attempt(tx, `update public.cases set ${sqlOf(st)} where id = '${caseId}'`, [], { keep: true })));
        const end = (await tx.query<{ s: string; p: string | null; q: string | null }>(`select status as s, primary_area_code as p, secondary_area_code as q from public.cases_public where id = '${caseId}'`)).rows[0];
        return { ok, end: [end.s, end.p, end.q] };
      });
      const st = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
      const repo = new MemoryRepo<Tables>(st, actorOf(findPersona(key)), POLICIES);
      const ok: boolean[] = [];
      for (const x of steps) ok.push(await repo.table("cases").update(caseId, x).then(() => true, () => false));
      const end = st.getRow("cases", caseId)!;
      return { pg, mem: { ok, end: [end.status, end.primaryAreaCode, end.secondaryAreaCode] } };
    };
    const kc = kommunCase;
    expect(kc).toBeDefined();
    const kommunSteps = await stepwise("k-maria", kc.id, [{ status: "received" }, { primaryAreaCode: "C", secondaryAreaCode: "D" }, { status: "active" }]);
    expect(kommunSteps, "k-maria").toEqual({
      pg: { ok: [false, false, true], end: ["active", kc.primaryAreaCode, kc.secondaryAreaCode] },
      mem: { ok: [false, false, true], end: ["active", kc.primaryAreaCode, kc.secondaryAreaCode] },
    });
    const cc = coachCase;
    expect(cc).toBeDefined();
    for (const back of ["acknowledged", "received", "declined"] as const) {
      const coachSteps = await stepwise("u-amira", cc.id, [{ status: back }, { primaryAreaCode: "C" }, { status: "active" }]);
      expect(coachSteps, `u-amira ${back}`).toEqual({
        pg: { ok: [false, false, true], end: ["active", cc.primaryAreaCode, cc.secondaryAreaCode] },
        mem: { ok: [false, false, true], end: ["active", cc.primaryAreaCode, cc.secondaryAreaCode] },
      });
    }
    // Samma för samordnaren i ett avslutat ärende.
    const closedCase = data.cases.find((c) => c.status === "closed" && c.contractId === "c-bot" && c.primaryAreaCode)!;
    const closedSteps = await stepwise("u-sara", closedCase.id, [{ status: "acknowledged" }, { primaryAreaCode: closedCase.primaryAreaCode === "C" ? "D" : "C" }]);
    expect(closedSteps.pg.ok, "u-sara closed").toEqual([false, false]);
    expect(closedSteps.mem.ok, "u-sara closed").toEqual([false, false]);
    // Framåt som förut: Miljonbemanning bekräftar, startar och avslutar, och avböjer en väntande beställning. Kommunen ändrar
    // inte statusen i sin egen väntande beställning heller.
    const waitingOwn = data.cases.find((c) => c.status === "acknowledged" && c.referrerId === "k-maria" && c.contractId === "c-bot");
    const forward: [string, string, Partial<Case>[], boolean[]][] = [
      ["u-sara", waiting.id, [{ status: "confirmed" }, { status: "active" }, { status: "closed" }], [true, true, true]],
      ["u-sara", waiting.id, [{ status: "declined" }], [true]],
      ["u-amira", cc.id, [{ status: "closed" }], [true]],
      ...(waitingOwn ? [["k-maria", waitingOwn.id, [{ status: "declined" }], [false]] as [string, string, Partial<Case>[], boolean[]]] : []),
    ];
    for (const [key, id, steps, want] of forward) {
      const r = await stepwise(key, id, steps);
      expect({ pg: r.pg.ok, mem: r.mem.ok }, `${key} ${JSON.stringify(steps)}`).toEqual({ pg: want, mem: want });
    }
  });

  it("ett byte ändras och raderas aldrig – inte heller av den som gjorde det eller av avtalsansvarig", async () => {
    const cur = raw.get("case_area_changes", "cac-seed-linnea")!;
    for (const key of ["u-amira", "u-johan", "u-sara", "u-robin"]) {
      expect(await pgWrite(key, "update public.case_area_changes set to_area = 'C' where id = 'cac-seed-linnea'"), key).toBe(false);
      expect(await pgWrite(key, "delete from public.case_area_changes where id = 'cac-seed-linnea'"), key).toBe(false);
      expect(canWriteRow("case_area_changes", { ...cur, toArea: "C" }, actorOf(findPersona(key)), raw), key).toBe(false);
    }
  });

  it("hela bytet som SupabaseRepo skickar det: anteckningen och bytet – två begäranden, ärendet följer med bytet", async () => {
    for (const key of ["u-amira", "u-sara", "u-johan"]) {
      const r = row("cac-r1", key);
      const res = await asPersona(findPersona(key), async (tx) => ({
        note: await attempt(tx, insNote(noteFor(r)), [], { keep: true }),
        change: await attempt(tx, ins(r), [], { keep: true }),
        area: (await tx.query<{ a: string }>(`select primary_area_code as a from public.cases_public where id = '${LINNEA}'`)).rows[0].a,
      }));
      expect(res, key).toEqual({ note: { ok: true, rows: 1 }, change: { ok: true, rows: 1 }, area: "C" });
    }
  });

  it("inloggade läser fortfarande bara id direkt i public.cases – övriga kolumner via cases_public (0036 ger ingen ny läsrätt)", async () => {
    for (const key of ["u-amira", "k-maria"]) {
      const res = await asPersona(findPersona(key), (tx) => attempt(tx, "select primary_area_code from public.cases limit 1"));
      expect(res, key).toMatchObject({ ok: false, code: "42501" });
    }
    const r = await db.query<{ a: boolean; b: boolean }>("select has_column_privilege('authenticated', 'public.cases', 'primary_area_code', 'select') as a, has_column_privilege('authenticated', 'public.cases', 'person_id', 'select') as b");
    expect(r.rows[0]).toEqual({ a: false, b: false });
  });

  it("motiveringen är låst: ingen inloggad ändrar eller döljer anteckningen som ett byte pekar på – servern kan", async () => {
    const cur = raw.get("case_notes", "note-byte-linnea")!;
    expect(cur.authorId).toBe("u-amira");
    for (const key of ["u-amira", "u-sara", "u-johan"]) {
      expect(await pgWrite(key, "update public.case_notes set body = 'Ny text i anteckningen.', updated_at = '2027-02-01T09:12' where id = 'note-byte-linnea'"), key).toBe(false);
      expect(await pgWrite(key, `update public.case_notes set removed_at = '2027-02-01T09:12', removed_by = '${key}' where id = 'note-byte-linnea'`), key).toBe(false);
      expect(canWriteRow("case_notes", { ...cur, body: "Ny text i anteckningen.", updatedAt: at }, actorOf(findPersona(key)), raw), key).toBe(false);
      expect(canWriteRow("case_notes", { ...cur, removedAt: at, removedBy: key }, actorOf(findPersona(key)), raw), key).toBe(false);
    }
    // En vanlig anteckning i samma ärende ändras som förut.
    const other = data.case_notes.find((n) => n.authorId === "u-amira" && n.id !== "note-byte-linnea" && !n.removedAt)!;
    expect(await pgWrite("u-amira", `update public.case_notes set body = 'Ny text.' where id = '${other.id}'`)).toBe(true);
    const service = await asUser(db, null, (tx) => attempt(tx, "update public.case_notes set removed_at = '2027-02-01T09:12', removed_by = 'u-amira' where id = 'note-byte-linnea'"), { role: "service_role" });
    expect(service).toEqual({ ok: true, rows: 1 });
  });

  it("de sammansatta främmande nycklarna mot avtalets yrkesområden har var sitt index", async () => {
    const r = await db.query<{ indexname: string; indexdef: string }>("select indexname, indexdef from pg_indexes where tablename = 'case_area_changes' order by indexname");
    const defs = Object.fromEntries(r.rows.map((x) => [x.indexname, x.indexdef]));
    expect(defs.case_area_changes_from_area_idx).toMatch(/\(contract_id, from_area\)/);
    expect(defs.case_area_changes_to_area_idx).toMatch(/\(contract_id, to_area\)/);
  });

  it("monthly_assessments.prefill (0036): standard {} och alltid ett objekt", async () => {
    const r = await db.query<{ n: number }>("select count(*)::int as n from public.monthly_assessments where prefill = '{}'::jsonb");
    expect(r.rows[0].n).toBe(data.monthly_assessments.filter((m) => Object.keys(m.prefill).length === 0).length);
    const ma = data.monthly_assessments.find((m) => m.status === "draft" && m.month === "2027-01")!;
    expect(Object.keys(ma.prefill).length).toBeGreaterThan(0);
    const service = await asUser(db, null, (tx) => attempt(tx, "update public.monthly_assessments set prefill = '[]'::jsonb where id = $1", [ma.id]), { role: "service_role" });
    expect(service).toMatchObject({ ok: false, code: "23514" });
  });

  it("migrationen tål att köras igen och ändrar då ingenting", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0036_byt_yrkesomrade.sql`, "utf8");
    let res: { before: number; after: number; policies: number; triggers: number } | null = null;
    await db.transaction(async (tx) => {
      const count = async () => (await tx.query<{ n: number }>("select (select count(*) from public.case_area_changes) + (select count(*) from public.monthly_assessments where prefill <> '{}'::jsonb) as n")).rows[0].n;
      const before = await count();
      await tx.exec(sql);
      await tx.exec(sql);
      const after = await count();
      const policies = (await tx.query<{ n: number }>("select count(*)::int as n from pg_policies where tablename = 'case_area_changes'")).rows[0].n;
      const triggers = (await tx.query<{ n: number }>(
        "select count(*)::int as n from pg_trigger where tgname in ('case_area_changes_check', 'case_area_changes_apply', 'case_notes_area_change_lock', 'cases_area_guard')",
      )).rows[0].n;
      res = { before, after, policies, triggers };
      await tx.rollback();
    });
    expect(res).not.toBeNull();
    expect(res!.after).toEqual(res!.before);
    expect(res!.policies).toBe(2);
    expect(res!.triggers).toBe(4);
  });
});

describe("ändra startdatum (0038): läsning och skrivning – samma regler i RLS, triggrarna och policy.ts", () => {
  // BOT-27-0041 startade 1 februari (första mötet samma dag), planerat slut 9 april, inga registrerade tillfällen. Tiden är
  // testklockans (mm.app_now() står på 09.12 när blocket börjar – se beforeEach nedan).
  const NEW = "case-270041";
  const JAN = "case-270031";
  const at = "2027-02-01T09:12";
  const row = (id: string, changedBy: string, patch: Partial<Tables["case_start_changes"]> = {}): Tables["case_start_changes"] => ({
    id, contractId: "c-bot", caseId: NEW, fromDate: "2027-02-01", toDate: "2027-02-03", changedBy, changedAt: at, noteId: `note-${id}`, seq: 1, ...patch,
  });
  const ins = (r: Tables["case_start_changes"]) => insertSql("case_start_changes", r as unknown as Record<string, unknown>);
  /** Motiveringen: en ny anteckning av den som ändrar (eller det som patch säger), i ändringens ärende. */
  const noteFor = (r: Tables["case_start_changes"], patch: Partial<Tables["case_notes"]> = {}): Tables["case_notes"] => ({
    id: r.noteId, contractId: "c-bot", caseId: r.caseId, authorId: r.changedBy, occurredOn: "2027-02-01", kind: "other", audience: "team",
    body: "Ändrat startdatum: motivering.", createdAt: at, updatedAt: null, removedAt: null, removedBy: null, ...patch,
  });
  const insNote = (n: Tables["case_notes"]) => insertSql("case_notes", n as unknown as Record<string, unknown>);
  type Extra = { [N in TableName]?: Tables[N][] };
  /** Minnet med samma klocka som databasen och de extra raderna (anteckningar och det som before lägger in i databasen). */
  const memWith = (extra: Extra = {}): RawAccess<Tables> => {
    const s = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    for (const [t, rows] of Object.entries(extra)) for (const r of rows as never[]) s.insertRow(t as TableName, r);
    s.clock = () => at;
    return s.raw();
  };
  const memWrite = (r: Tables["case_start_changes"], key: string, notes: Tables["case_notes"][] = [noteFor(r)], extra: Extra = {}) =>
    canWriteRow("case_start_changes", r, actorOf(findPersona(key)), memWith({ ...extra, case_notes: [...(extra.case_notes ?? []), ...notes] }));
  /** Som testpersonen, med anteckningen (anteckningarna) och de extra raderna inlagda först som postgres i samma transaktion. */
  const asPersonaWith = <T,>(key: string, notes: Tables["case_notes"][], fn: (tx: Tx) => Promise<T>, extra: Extra = {}): Promise<T> => {
    const p = findPersona(key);
    const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
    return asUser(db, authOf(p.actor.userId), fn, {
      before: async (tx) => {
        for (const [t, rows] of Object.entries(extra)) for (const r of rows as Record<string, unknown>[]) await tx.query(insertSql(t as TableName, r));
        for (const n of notes) await tx.query(insNote(n));
        if (roles.size > 1) await chooseRole(p.actor.userId, p.actor.role)(tx);
      },
    });
  };
  const pgChange = async (key: string, r: Tables["case_start_changes"], notes: Tables["case_notes"][] = [noteFor(r)], extra: Extra = {}) =>
    allowed(await asPersonaWith(key, notes, (tx) => attempt(tx, ins(r)), extra));
  const serviceChange = (r: Tables["case_start_changes"], notes: Tables["case_notes"][] = [noteFor(r)]) =>
    asUser(db, null, (tx) => attempt(tx, ins(r)), { role: "service_role", before: async (tx) => { for (const n of notes) await tx.query(insNote(n)); } });
  const pgWrite = async (key: string, sql: string) => allowed(await asPersona(findPersona(key), (tx) => attempt(tx, sql)));
  const draft = (month: string, status: Tables["invoice_drafts"]["status"], groupingKey = "avtal"): Tables["invoice_drafts"] => ({
    id: `inv-c-bot-${month}-${groupingKey}-x`, billingRunId: null, contractId: "c-bot", month, kind: "periodic", caseId: null, groupingKey, buyerReference: null,
    purchaseOrderNumber: null, invoicedObject: "332026110", accruedOre: null, remainingOre: null, status, approvedBy: null, approvedAt: null, manualInvoiceNo: null,
    fortnoxDocumentNumber: null, fortnoxIdempotencyKey: null, fortnoxCreatedAt: null, syncedAt: null, registeredExternally: false,
  });
  const sqlFor = (template: string, id: string) => template.replace("{id}", id);
  // Testklockan startar om på 09.12 (som när seeden lästes in), i Stockholms tid – som blocket för byt yrkesområde.
  beforeEach(async () => {
    await db.exec("set timezone to 'Europe/Stockholm'");
    await db.query(`update public.app_settings set value = to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') where key = 'clock_real_epoch'`);
  });

  it("testdatat: BOT-27-0031 ändrades från 1 februari till 26 januari med motiveringen i en anteckning", () => {
    expect(data.case_start_changes).toEqual([expect.objectContaining({ id: "csc-seed-0031", caseId: JAN, fromDate: "2027-02-01", toDate: "2027-01-26", noteId: "note-startdatum-0031", seq: 1 })]);
    expect(raw.get("case_notes", "note-startdatum-0031")?.caseId).toBe(JAN);
    expect(raw.get("cases", JAN)?.startDate).toBe("2027-01-26");
  });

  it("läsning per roll: Miljonbemanning i avtalet utom ekonomen – aldrig kommunen", async () => {
    for (const p of personas) {
      const pg = await asPersona(p, async (tx) => (await tx.query<{ id: string }>("select id from public.case_start_changes order by id")).rows.map((r) => r.id));
      const mem = data.case_start_changes.filter((x) => canReadRow("case_start_changes", x, actorOf(p), raw)).map((x) => x.id).sort();
      expect(pg, personaKey(p)).toEqual(mem);
    }
    const memOf = (key: string) => data.case_start_changes.filter((x) => canReadRow("case_start_changes", x, actorOf(findPersona(key)), raw)).map((x) => x.id);
    for (const key of ["u-amira", "u-erik", "u-sara", "u-johan", "u-karin", "u-robin", SUPERVISOR]) expect(memOf(key), key).toEqual(["csc-seed-0031"]);
    for (const key of ["u-lars", "k-maria", "k-omar", "deltagare"]) expect(memOf(key), key).toEqual([]);
  });

  it("ny ändring: coach, samordnare och avtalsansvarig i eget namn – aldrig chef, admin, ekonom, kommunen eller den vilande rollen handledare", async () => {
    const cases: [string, Tables["case_start_changes"], boolean][] = [
      ["u-amira", row("csc-t1", "u-amira"), true],
      ["u-erik", row("csc-t2", "u-erik"), true],
      ["u-sara", row("csc-t3", "u-sara"), true],
      ["u-johan", row("csc-t4", "u-johan"), true],
      ["u-amira", row("csc-t5", "u-sara"), false],
      ["u-karin", row("csc-t6", "u-karin"), false],
      ["u-robin", row("csc-t7", "u-robin"), false],
      ["u-lars", row("csc-t8", "u-lars"), false],
      ["k-maria", row("csc-t9", "k-maria"), false],
      [SUPERVISOR, row("csc-t10", "u-petra"), false],
    ];
    for (const [key, r, want] of cases) {
      expect({ pg: await pgChange(key, r), mem: memWrite(r, key) }, `${key} ${r.id}`).toEqual({ pg: want, mem: want });
    }
  });

  it("raden stämmer med ärendet: avtalet, anteckningen i ärendet, nästa nummer och två olika datum – för alla, också servern", async () => {
    const bad: [string, Tables["case_start_changes"]][] = [
      ["fel avtal", row("csc-b1", "u-amira", { contractId: "c-ny" })],
      ["anteckning i ett annat ärende", row("csc-b2", "u-amira", { noteId: "note-nadia-samtal" })],
      ["nummer 2 utan nummer 1", row("csc-b3", "u-amira", { seq: 2 })],
      ["samma datum", row("csc-b4", "u-amira", { toDate: "2027-02-01" })],
    ];
    for (const [label, r] of bad) {
      const notes = r.noteId === "note-nadia-samtal" ? [] : [noteFor(r)];
      expect({ pg: await pgChange("u-amira", r, notes), mem: memWrite(r, "u-amira", notes) }, label).toEqual({ pg: false, mem: false });
      expect((await serviceChange(r, notes)).ok, `${label} (service role)`).toBe(false);
    }
    // En motivering används bara till en ändring (unik) – också för servern.
    const reused = row("csc-b5", "u-amira", { caseId: JAN, fromDate: "2027-01-26", toDate: "2027-01-27", seq: 2, noteId: "note-startdatum-0031" });
    expect({ pg: await pgChange("u-amira", reused, []), mem: memWrite(reused, "u-amira", []) }).toEqual({ pg: false, mem: false });
    expect(await serviceChange(reused, [])).toMatchObject({ ok: false, code: "23505" });
  });

  it("ärendet: det gamla startdatumet, pågår eller pausad, tidigast första mötet och senast planerat slut – annars nekas hela ändringen (23514)", async () => {
    const bad: [string, Tables["case_start_changes"]][] = [
      ["ett annat gammalt datum än ärendets", row("csc-c1", "u-amira", { fromDate: "2027-01-28" })],
      ["före första mötet", row("csc-c2", "u-amira", { toDate: "2027-01-31" })],
      ["efter planerat slut", row("csc-c3", "u-amira", { toDate: "2027-04-10" })],
    ];
    for (const [label, r] of bad) {
      expect({ pg: await pgChange("u-amira", r), mem: memWrite(r, "u-amira") }, label).toEqual({ pg: false, mem: false });
      expect(await asPersonaWith("u-amira", [noteFor(r)], (tx) => attempt(tx, ins(r))), label).toMatchObject({ ok: false, code: "23514" });
    }
    const last = row("csc-c4", "u-amira", { toDate: "2027-04-09" });
    expect({ pg: await pgChange("u-amira", last), mem: memWrite(last, "u-amira") }).toEqual({ pg: true, mem: true });
    // Ett avslutat ärende: nekas.
    const closed = row("csc-c5", "u-amira");
    const pg = await asUser(db, authOf("u-amira"), (tx) => attempt(tx, ins(closed)), {
      before: async (tx) => { await tx.query(insNote(noteFor(closed))); await tx.query(`update public.cases set status = 'closed' where id = '${NEW}'`); },
    });
    expect(pg).toMatchObject({ ok: false, code: "23514" });
  });

  it("fakturerad eller godkänd månad och manuell närvaro före det nya datumet stoppar – underlag, kreditering och automatisk närvaro gör det inte", async () => {
    const r = row("csc-f", "u-amira");
    const first = data.activities.find((a) => a.caseId === NEW && a.startsAt === "2027-02-01T13:00")!;
    const attendance = (source: "manual" | "auto"): Tables["attendance"] => ({
      id: "att-csc", activityId: first.id, caseId: NEW, status: "present", reason: "", registeredBy: "u-amira", registeredAt: "2027-02-01T09:00", customerNotifiedAt: null, source,
    });
    const run = (status: "draft" | "closed"): Tables["billing_runs"] => ({ id: "br-csc", contractId: "c-bot", month: "2027-02", status, createdBy: "u-lars", createdAt: at, closedAt: null, closedBy: null });
    const cases: [string, Extra, boolean][] = [
      ["godkänd", { invoice_drafts: [draft("2027-02", "approved")] }, false],
      ["manuellt fakturerad", { invoice_drafts: [draft("2027-02", "manual")] }, false],
      ["skickad", { invoice_drafts: [draft("2027-02", "sent")] }, false],
      ["returnerad", { invoice_drafts: [draft("2027-02", "returned")] }, false],
      ["tilläggsfaktura skapad", { invoice_drafts: [draft("2027-02", "fortnox_created", "avtal-tillagg-2")] }, false],
      ["stängd körning", { billing_runs: [run("closed")] }, false],
      ["manuell närvaro", { attendance: [attendance("manual")] }, false],
      ["underlag", { invoice_drafts: [draft("2027-02", "draft")] }, true],
      ["krediterad", { invoice_drafts: [draft("2027-02", "credited")] }, true],
      ["öppen körning", { billing_runs: [run("draft")] }, true],
      ["ett annat ärendes faktura (en faktura per ärende)", { invoice_drafts: [draft("2027-02", "sent", "case-260143")] }, true],
      ["automatisk närvaro", { attendance: [attendance("auto")] }, true],
      ["en fakturerad månad som ändringen inte rör", { invoice_drafts: [draft("2027-03", "sent")] }, true],
    ];
    for (const [label, extra, want] of cases) {
      expect({ pg: await pgChange("u-amira", r, [noteFor(r)], extra), mem: memWrite(r, "u-amira", [noteFor(r)], extra) }, label).toEqual({ pg: want, mem: want });
    }
  });

  // Granskningen 2026-10-29: en godkänd mötesrapport före det nya datumet och en lämnad eller godkänd rapport för en månad som blir
  // utan månadsrapport stoppar (checkInsBeforeStart, startChangeReportLock – mm.start_change_report_month).
  const checkIn = (status: "approved" | "draft"): Tables["check_ins"] => ({
    ...data.check_ins[0], id: "ci-csc", caseId: NEW, heldAt: "2027-02-01T13:00", status, approvedBy: status === "approved" ? "u-amira" : null, approvedAt: null, aiRunId: null,
  });
  const monthlyReport = (status: Tables["reports"]["status"], patch: Partial<Tables["reports"]> = {}): Tables["reports"] => ({
    ...data.reports.find((x) => x.kind === "monthly")!, id: "rep-csc", caseId: NEW, month: "2027-02", periodStart: "2027-02-01", periodEnd: "2027-02-28", status,
    superseded: false, previousId: null, correctionPending: null, supersededBy: null, supersededAt: null, snapshot: null, ...patch,
  });
  const assessment = (status: "approved" | "draft", patch: Partial<Tables["monthly_assessments"]> = {}): Tables["monthly_assessments"] => ({
    ...data.monthly_assessments[0], id: "ma-csc", caseId: NEW, month: "2027-02", status, ...patch,
  });

  it("godkänd mötesrapport före det nya datumet och en lämnad, granskad eller godkänd rapport eller bedömning för en månad som blir utan rapport stoppar – utkast gör det inte", async () => {
    // 1 → 25 februari: februari får 4 inskrivna dagar (Botkyrka: minst 11).
    const r = row("csc-g", "u-amira", { toDate: "2027-02-25" });
    const cases: [string, Extra, boolean][] = [
      ["godkänd mötesrapport", { check_ins: [checkIn("approved")] }, false],
      ["mötesrapport som utkast", { check_ins: [checkIn("draft")] }, true],
      ["lämnad februarirapport", { reports: [monthlyReport("delivered")] }, false],
      ["öppnad februarirapport", { reports: [monthlyReport("opened")] }, false],
      ["godkänd februarirapport", { reports: [monthlyReport("approved")] }, false],
      ["granskad februarirapport", { reports: [monthlyReport("reviewed")] }, false],
      ["ersatt lämnad rapport", { reports: [monthlyReport("delivered", { superseded: true })] }, true],
      ["februarirapport som utkast", { reports: [monthlyReport("draft")] }, true],
      ["godkänd bedömning", { monthly_assessments: [assessment("approved")] }, false],
      ["bedömning som utkast", { monthly_assessments: [assessment("draft")] }, true],
    ];
    for (const [label, extra, want] of cases) {
      expect({ pg: await pgChange("u-amira", r, [noteFor(r)], extra), mem: memWrite(r, "u-amira", [noteFor(r)], extra) }, label).toEqual({ pg: want, mem: want });
    }
    // 1 → 18 februari behåller februari (11 dagar): en lämnad rapport stoppar inte.
    const keep = row("csc-h", "u-amira", { toDate: "2027-02-18" });
    const extra = { reports: [monthlyReport("delivered")] };
    expect({ pg: await pgChange("u-amira", keep, [noteFor(keep)], extra), mem: memWrite(keep, "u-amira", [noteFor(keep)], extra) }).toEqual({ pg: true, mem: true });
  });

  it("månaderna utan månadsrapport: databasens mm.start_change_report_month svarar som startChangeReportLock", async () => {
    const reports = [monthlyReport("delivered", { id: "rep-csc-feb" }), monthlyReport("approved", { id: "rep-csc-mar", month: "2027-03" })];
    const assessments = [assessment("approved", { id: "ma-csc-apr", month: "2027-04" })];
    const ranges: [string, string, string | null][] = [
      ["2027-02-01", "2027-02-25", null], ["2027-02-01", "2027-02-18", null], ["2027-02-01", "2027-03-25", null], ["2027-02-25", "2027-02-01", null],
      ["2027-03-01", "2027-04-25", null], ["2027-04-01", "2027-04-25", null], ["2027-02-01", "2027-02-12", "2027-02-20"], ["2027-02-01", "2027-02-12", null],
    ];
    const lockData = { reports: [...data.reports, ...reports], assessments: [...data.monthly_assessments, ...assessments], minEnrolledDays: 11 };
    const want = ranges.map(([from, to, end]) => startChangeReportLock({ id: NEW, status: "active", startDate: from, endDate: end }, from, to, lockData)?.month ?? null);
    const got: (string | null)[] = [];
    await db.transaction(async (tx) => {
      for (const x of reports) await tx.query(insertSql("reports", x as unknown as Record<string, unknown>));
      for (const x of assessments) await tx.query(insertSql("monthly_assessments", x as unknown as Record<string, unknown>));
      for (const [from, to, end] of ranges) {
        got.push((await tx.query<{ m: string | null }>("select mm.start_change_report_month($1, 'c-bot', $2::date, $3::date, $4::date) as m", [NEW, from, to, end])).rows[0].m);
      }
      await tx.rollback();
    });
    expect(got).toEqual(want);
    // Facit: februari faller bort och är lämnad, mars faller bort och är godkänd, aprils bedömning är godkänd; ett slutdatum 20
    // februari ger 1–12 februari 9 dagar kvar.
    expect(want).toEqual(["2027-02", null, "2027-02", null, "2027-03", "2027-04", "2027-02", null]);
  });

  it("månaderna och spärren: databasens mm.start_change_locked_month svarar som startChangeMonths och startChangeLock", async () => {
    const extraDrafts = [draft("2027-03", "approved"), draft("2027-04", "draft")];
    const ranges: [string, string, string[]][] = [
      ["2026-12-01", "2026-12-08", []], ["2026-11-30", "2026-12-01", []], ["2026-11-25", "2026-11-30", []], ["2026-09-29", "2026-09-30", []],
      ["2027-01-26", "2027-02-02", []], ["2027-02-24", "2027-03-03", []], ["2027-02-24", "2027-03-03", ["2027-W09"]], ["2027-03-29", "2027-03-30", []],
      ["2026-12-29", "2027-01-05", []], ["2027-01-05", "2026-12-29", ["2026-W53"]],
    ];
    const c = { id: NEW, contractId: "c-bot" };
    const billing = { drafts: [...data.invoice_drafts, ...extraDrafts], lines: data.invoice_lines, runs: data.billing_runs };
    const want = ranges.map(([from, to, paused]) => startChangeLock(c, startChangeMonths(from, to, paused), billing)?.month ?? null);
    const got: (string | null)[] = [];
    await db.transaction(async (tx) => {
      for (const d of extraDrafts) await tx.query(insertSql("invoice_drafts", d as unknown as Record<string, unknown>));
      for (const [from, to, paused] of ranges) {
        got.push((await tx.query<{ m: string | null }>("select mm.start_change_locked_month($1, 'c-bot', $2::date, $3::date, $4::text[]) as m", [NEW, from, to, paused])).rows[0].m);
      }
      await tx.rollback();
    });
    expect(got).toEqual(want);
    // Facit: oktober–december är fakturerade i testdatat (två septemberdagar i vecka 40 hör till oktober), mars är godkänd här,
    // januari och april är underlag.
    expect(want).toEqual(["2026-12", "2026-12", "2026-11", "2026-10", null, "2027-03", null, null, "2026-12", null]);
  });

  it("ändringen och ärendet i samma transaktion: startdatumet och fasen ändras i samma sats – servern skriver bara raden", async () => {
    const r = row("csc-t1", "u-amira");
    const res = await asPersonaWith("u-amira", [noteFor(r)], async (tx) => {
      const change = await attempt(tx, ins(r), [], { keep: true });
      const after = (await tx.query<{ s: string; p: string | null }>(`select to_char(start_date, 'YYYY-MM-DD') as s, to_char(phase_since, 'YYYY-MM-DD') as p from public.cases_public where id = '${NEW}'`)).rows[0];
      return { change, after };
    });
    expect(res).toEqual({ change: { ok: true, rows: 1 }, after: { s: "2027-02-03", p: null } });
    // Fasen som var startdatumet följer med.
    const withPhase = await asUser(db, authOf("u-amira"), async (tx) => {
      const change = await attempt(tx, ins(r), [], { keep: true });
      const after = (await tx.query<{ p: string }>(`select to_char(phase_since, 'YYYY-MM-DD') as p from public.cases_public where id = '${NEW}'`)).rows[0].p;
      return { change, after };
    }, { before: async (tx) => { await tx.query(insNote(noteFor(r))); await tx.query(`update public.cases set phase_since = '2027-02-01' where id = '${NEW}'`); } });
    expect(withPhase).toEqual({ change: { ok: true, rows: 1 }, after: "2027-02-03" });
    const sys = await asUser(db, null, async (tx) => {
      await tx.query(insNote(noteFor(r)));
      await tx.query(ins(r));
      return (await tx.query<{ s: string }>(`select to_char(start_date, 'YYYY-MM-DD') as s from public.cases where id = '${NEW}'`)).rows[0].s;
    }, { role: "service_role" });
    expect(sys).toBe("2027-02-01");
  });

  it("ett satt startdatum ändras aldrig direkt, och bara coach, samordnare och avtalsansvarig sätter det – samma i triggern och policy.ts", async () => {
    const cur = (id: string) => raw.get("cases", id)!;
    const memCase = (key: string, id: string, patch: Partial<Case>) => canWriteRow("cases", { ...cur(id), ...patch }, actorOf(findPersona(key)), raw);
    const confirmed = data.cases.find((c) => c.status === "confirmed" && c.contractId === "c-bot" && !c.startDate)!;
    const cases: [string, string, string, Partial<Case>, boolean][] = [
      ["u-amira", NEW, "update public.cases set start_date = '2027-02-03' where id = '{id}'", { startDate: "2027-02-03" }, false],
      ["u-sara", NEW, "update public.cases set start_date = '2027-02-03' where id = '{id}'", { startDate: "2027-02-03" }, false],
      ["u-johan", NEW, "update public.cases set start_date = null where id = '{id}'", { startDate: null }, false],
      ["k-maria", NEW, "update public.cases set start_date = '2027-02-03' where id = '{id}'", { startDate: "2027-02-03" }, false],
      ["u-lars", NEW, "update public.cases set start_date = '2027-02-03' where id = '{id}'", { startDate: "2027-02-03" }, false],
      // Oförändrat startdatum och andra kolumner som förut.
      ["u-sara", NEW, "update public.cases set start_date = '2027-02-01', location = 'Tumba' where id = '{id}'", { startDate: "2027-02-01", location: "Tumba" }, true],
      ["k-maria", NEW, "update public.cases set referrer_phone = '08-000 00 00' where id = '{id}'", { referrerPhone: "08-000 00 00" }, true],
      // Startdatumet sätts när insatsen startar – av Miljonbemanning, aldrig av ekonomen.
      ["u-lars", confirmed.id, "update public.cases set start_date = '2027-02-03' where id = '{id}'", { startDate: "2027-02-03" }, false],
      ["u-amira", confirmed.id, "update public.cases set start_date = '2027-02-03', status = 'active' where id = '{id}'", { startDate: "2027-02-03", status: "active" }, true],
      // Ett bekräftat ärende som redan har ett startdatum (BOT-27-0042, 2 februari) startas med ett annat datum (granskningen
      // 2026-10-29) – av Miljonbemanning, aldrig av ekonomen.
      ["u-sara", "case-270042", "update public.cases set start_date = '2027-02-03', status = 'active' where id = '{id}'", { startDate: "2027-02-03", status: "active" }, true],
      ["u-lars", "case-270042", "update public.cases set start_date = '2027-02-03' where id = '{id}'", { startDate: "2027-02-03" }, false],
      // Spärren går inte runt via statusen: en startad insats blir aldrig ostartad igen.
      ["u-sara", NEW, "update public.cases set status = 'confirmed' where id = '{id}'", { status: "confirmed" }, false],
      ["u-sara", NEW, "update public.cases set status = 'paused' where id = '{id}'", { status: "paused" }, true],
    ];
    for (const [key, id, sql, patch, want] of cases) {
      expect({ pg: await pgWrite(key, sqlFor(sql, id)), mem: memCase(key, id, patch) }, `${key} ${sql}`).toEqual({ pg: want, mem: want });
    }
    expect(await asPersona(findPersona("u-amira"), (tx) => attempt(tx, `update public.cases set start_date = '2027-02-03' where id = '${NEW}'`))).toMatchObject({ ok: false, code: "42501" });
    // Ett nytt ärende har inget startdatum: kommunens beställning (eller samordnarens) med startdatum nekas – utan går den som förut.
    const tpl = data.cases.find((c) => c.referrerId === "k-maria" && c.status === "received") ?? data.cases.find((c) => c.referrerId === "k-maria")!;
    const person = { ...data.persons.find((x) => x.id === tpl.personId)!, id: "p-csc" };
    const order = (startDate: string | null): Case => ({
      ...tpl, id: "case-csc", caseNumber: "BOT-27-9999", personId: person.id, status: "received", leadCoachId: null, confirmedAt: null, firstMeetingAt: null, startDate,
      endDate: null, closedAt: null, endReason: null, phase: 0, phaseSince: null,
    });
    const insertCase = async (key: string, c: Case) => {
      const p = findPersona(key);
      const pg = allowed(await asUser(db, authOf(p.actor.userId), (tx) => attempt(tx, insertSql("cases", c as unknown as Record<string, unknown>)), {
        before: async (tx) => { await tx.query(insertSql("persons", person as unknown as Record<string, unknown>)); },
      }));
      return { pg, mem: canWriteRow("cases", c, actorOf(p), memWith({ persons: [person] })) };
    };
    expect(await insertCase("k-maria", order("2027-01-05")), "kommunen med startdatum").toEqual({ pg: false, mem: false });
    expect(await insertCase("u-sara", order("2027-01-05")), "samordnaren med startdatum").toEqual({ pg: false, mem: false });
    expect(await insertCase("k-maria", order(null)), "kommunen utan startdatum").toEqual({ pg: true, mem: true });
    const ref = confirmed.referrerId ? personas.find((p) => p.actor.userId === confirmed.referrerId && p.actor.role === "kommun_handlaggare") : undefined;
    if (ref) {
      expect({ pg: await pgWrite(personaKey(ref), `update public.cases set start_date = '2027-02-03' where id = '${confirmed.id}'`), mem: memCase(personaKey(ref), confirmed.id, { startDate: "2027-02-03" }) })
        .toEqual({ pg: false, mem: false });
    }
  });

  it("motiveringen är en ny anteckning av den som ändrar – och låst: ingen inloggad ändrar eller döljer den, servern kan", async () => {
    const r = (id: string) => row(id, "u-amira");
    const bad: [string, Tables["case_start_changes"], Tables["case_notes"]][] = [
      ["Saras anteckning", r("csc-n1"), noteFor(r("csc-n1"), { authorId: "u-sara" })],
      ["en borttagen anteckning", r("csc-n2"), noteFor(r("csc-n2"), { removedAt: at, removedBy: "u-amira" })],
      ["en gammal anteckning", r("csc-n3"), noteFor(r("csc-n3"), { createdAt: "2027-01-20T10:00" })],
      ["en kundkontakt", r("csc-n4"), noteFor(r("csc-n4"), { kind: "customer_contact", audience: "full" })],
    ];
    for (const [label, change, note] of bad) {
      expect({ pg: await pgChange("u-amira", change, [note]), mem: memWrite(change, "u-amira", [note]) }, label).toEqual({ pg: false, mem: false });
    }
    const cur = raw.get("case_notes", "note-startdatum-0031")!;
    expect(cur.authorId).toBe("u-amira");
    for (const key of ["u-amira", "u-sara", "u-johan"]) {
      expect(await pgWrite(key, "update public.case_notes set body = 'Ny text i anteckningen.', updated_at = '2027-02-01T09:12' where id = 'note-startdatum-0031'"), key).toBe(false);
      expect(await pgWrite(key, `update public.case_notes set removed_at = '2027-02-01T09:12', removed_by = '${key}' where id = 'note-startdatum-0031'`), key).toBe(false);
      expect(canWriteRow("case_notes", { ...cur, body: "Ny text i anteckningen.", updatedAt: at }, actorOf(findPersona(key)), raw), key).toBe(false);
      expect(canWriteRow("case_notes", { ...cur, removedAt: at, removedBy: key }, actorOf(findPersona(key)), raw), key).toBe(false);
    }
    const service = await asUser(db, null, (tx) => attempt(tx, "update public.case_notes set removed_at = '2027-02-01T09:12', removed_by = 'u-amira' where id = 'note-startdatum-0031'"), { role: "service_role" });
    expect(service).toEqual({ ok: true, rows: 1 });
  });

  it("med aktuell tid; en ändring ändras och raderas aldrig; hela ändringen som SupabaseRepo skickar den", async () => {
    for (const [label, changedAt] of [["bakåtdaterad", "2027-01-20T10:00"], ["framåtdaterad", "2027-02-01T10:00"]] as const) {
      const r = row("csc-k", "u-amira", { changedAt });
      const note = noteFor(r, { createdAt: changedAt });
      expect({ pg: await pgChange("u-amira", r, [note]), mem: memWrite(r, "u-amira", [note]) }, label).toEqual({ pg: false, mem: false });
    }
    const cur = raw.get("case_start_changes", "csc-seed-0031")!;
    for (const key of ["u-amira", "u-johan", "u-sara", "u-robin"]) {
      expect(await pgWrite(key, "update public.case_start_changes set to_date = '2027-01-27' where id = 'csc-seed-0031'"), key).toBe(false);
      expect(await pgWrite(key, "delete from public.case_start_changes where id = 'csc-seed-0031'"), key).toBe(false);
      expect(canWriteRow("case_start_changes", { ...cur, toDate: "2027-01-27" }, actorOf(findPersona(key)), raw), key).toBe(false);
    }
    // Anteckningen och ändringen – två begäranden, ärendet följer med ändringen.
    for (const key of ["u-amira", "u-sara", "u-johan"]) {
      const r = row("csc-r1", key);
      const res = await asPersona(findPersona(key), async (tx) => ({
        note: await attempt(tx, insNote(noteFor(r)), [], { keep: true }),
        change: await attempt(tx, ins(r), [], { keep: true }),
        start: (await tx.query<{ s: string }>(`select to_char(start_date, 'YYYY-MM-DD') as s from public.cases_public where id = '${NEW}'`)).rows[0].s,
      }));
      expect(res, key).toEqual({ note: { ok: true, rows: 1 }, change: { ok: true, rows: 1 }, start: "2027-02-03" });
    }
  });

  it("migrationen tål att köras igen och ändrar då ingenting", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0038_andra_startdatum.sql`, "utf8");
    // Bara servern läser faktureringen: inloggade kör inte spärrens funktion själva (den anropas av mm.apply_case_start_change).
    const priv = await db.query<{ locked: boolean; apply: boolean }>(
      "select has_function_privilege('authenticated', 'mm.start_change_locked_month(text, text, date, date, text[])', 'execute') as locked, has_function_privilege('authenticated', 'mm.apply_case_start_change(text)', 'execute') as apply",
    );
    expect(priv.rows[0]).toEqual({ locked: false, apply: true });
    let res: { before: number; after: number; policies: number; triggers: number } | null = null;
    await db.transaction(async (tx) => {
      const count = async () => (await tx.query<{ n: number }>("select count(*)::int as n from public.case_start_changes")).rows[0].n;
      const before = await count();
      await tx.exec(sql);
      await tx.exec(sql);
      const after = await count();
      const policies = (await tx.query<{ n: number }>("select count(*)::int as n from pg_policies where tablename = 'case_start_changes'")).rows[0].n;
      const triggers = (await tx.query<{ n: number }>(
        "select count(*)::int as n from pg_trigger where tgname in ('case_start_changes_check', 'case_start_changes_apply', 'case_notes_start_change_lock', 'cases_start_date_guard')",
      )).rows[0].n;
      res = { before, after, policies, triggers };
      await tx.rollback();
    });
    expect(res).not.toBeNull();
    expect(res!.after).toEqual(res!.before);
    expect(res!.policies).toBe(2);
    expect(res!.triggers).toBe(4);
  });
});

// ================================================================ Bonusstegen (0039, Karims beslut 2026-11-04)
describe("bonusanspråk och kommunens beslut (0039): läsning, övergångar och beslut – samma regler i RLS, triggrarna och policy.ts", () => {
  // Testklockan (mm.app_now()) står på 09.12 när blocket börjar – se beforeEach. Raderna i EXTRA: bc-1 förslag och bc-6 skickat
  // (steg 2) i Marias ärende, bc-5 avslaget, bc-2 skickat i Amiras ärende (också Marias), bc-3 godkänt i det skyddade ärendet, bc-4 återtaget.
  const at = "2027-02-01T09:12";
  const clocked: RawAccess<Tables> = { ...raw, now: () => at };
  const claim = (id: string) => data.bonus_claims.find((k) => k.id === id)!;
  const memRead = (t: "bonus_claims" | "bonus_claim_decisions", key: string) =>
    (data[t] as { id: string }[]).filter((x) => canReadRow(t, x as never, actorOf(findPersona(key)), raw)).map((x) => x.id).sort();
  const pgRead = (t: "bonus_claims" | "bonus_claim_decisions", key: string) =>
    asPersona(findPersona(key), async (tx) => (await tx.query<{ id: string }>(`select id from public.${t} order by id`)).rows.map((r) => r.id));
  const memUpdate = (id: string, patch: Partial<Tables["bonus_claims"]>, key: string) => {
    const cur = claim(id);
    const a = actorOf(findPersona(key));
    return canReadRow("bonus_claims", cur, a, raw) && canWriteRow("bonus_claims", { ...cur, ...patch }, a, clocked);
  };
  const lit = (v: unknown) => (v === null ? "null" : typeof v === "object" ? `'${JSON.stringify(v)}'::jsonb` : `'${String(v)}'`);
  const setSql = (patch: Record<string, unknown>) => Object.entries(patch).map(([k, v]) => `${quoteIdent(snakeCase(k))} = ${lit(v)}`).join(", ");
  const pgUpdate = async (id: string, patch: Partial<Tables["bonus_claims"]>, key: string) =>
    allowed(await asPersona(findPersona(key), (tx) => attempt(tx, `update public.bonus_claims set ${setSql(patch)} where id = '${id}'`)));
  const decision = (claimId: string, by: string, patch: Partial<Tables["bonus_claim_decisions"]> = {}): Tables["bonus_claim_decisions"] => {
    const k = claim(claimId);
    return { id: `bcd-t-${claimId}-${by}`, claimId, caseId: k.caseId, contractId: k.contractId, decision: "approved", note: null, via: "portal", decidedBy: by, recordedBy: by, decidedAt: at, ...patch };
  };
  const memDecide = (d: Tables["bonus_claim_decisions"], key: string) => canWriteRow("bonus_claim_decisions", d, actorOf(findPersona(key)), clocked);
  const pgDecide = async (d: Tables["bonus_claim_decisions"], key: string) =>
    allowed(await asPersona(findPersona(key), (tx) => attempt(tx, insertSql("bonus_claim_decisions", d as unknown as Record<string, unknown>))));
  beforeEach(async () => {
    await db.exec("set timezone to 'Europe/Stockholm'");
    await db.query(`update public.app_settings set value = to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') where key = 'clock_real_epoch'`);
  });

  it("läsning: Miljonbemanning i avtalet (också ekonomen) läser alla; kommunen bara skickade och beslutade i sina ärenden – aldrig förslag eller återtagna", async () => {
    for (const key of ["u-amira", "u-sara", "u-lars", "u-karin", "k-maria", "k-omar", "deltagare"]) {
      for (const t of ["bonus_claims", "bonus_claim_decisions"] as const) expect(await pgRead(t, key), `${key} ${t}`).toEqual(memRead(t, key));
    }
    expect(memRead("bonus_claims", "k-maria").filter((id) => id.startsWith("bc-"))).toEqual(["bc-2", "bc-5", "bc-6"]);
    expect(data.bonus_claims.filter((k) => memRead("bonus_claims", "k-maria").includes(k.id)).every((k) => ["submitted", "approved", "rejected"].includes(k.status))).toBe(true);
    expect(memRead("bonus_claims", "u-lars")).toEqual(data.bonus_claims.map((k) => k.id).sort());
  });

  it("ekonomen läser anspråken utan innehållet (bonus_claims_public) – underlaget, kommentaren och motiveringen bara för den som arbetar i ärendet och kommunen", async () => {
    type Row = { id: string; status: string; step: number; basis: string; snapshot: unknown; checklist: unknown; verification_kind: string | null; decision_note: string | null };
    const view = (key: string) =>
      asPersona(findPersona(key), async (tx) =>
        (await tx.query<Row>("select id, status, step, basis, snapshot, checklist, verification_kind, decision_note from public.bonus_claims_public where id in ('bc-5', 'bc-6') order by id")).rows);
    const lars = await view("u-lars");
    expect(lars.map((r) => [r.id, r.status, r.step])).toEqual([["bc-5", "rejected", 3], ["bc-6", "submitted", 2]]);
    for (const r of lars) expect({ basis: r.basis, snapshot: r.snapshot, checklist: r.checklist, verification_kind: r.verification_kind, decision_note: r.decision_note }).toEqual({ basis: "", snapshot: null, checklist: {}, verification_kind: null, decision_note: null });
    // Den som arbetar i ärendet och kommunen (skickade och beslutade) läser innehållet.
    for (const key of ["u-amira", "k-maria"]) {
      const rows = await view(key);
      expect(rows.map((r) => [r.id, r.basis, (r.snapshot as { v?: number } | null)?.v ?? null]), key).toEqual([["bc-5", "Kommentar", 1], ["bc-6", "Kommentar", 1]]);
    }
    // Direkt i tabellen: bara id, ärende, avtal, steg och läge – aldrig innehållet, för någon inloggad.
    for (const key of ["u-lars", "u-amira", "k-maria"]) {
      const got = await asPersona(findPersona(key), async (tx) => ({
        ok: await attempt(tx, "select id, case_id, contract_id, step, status from public.bonus_claims"),
        snapshot: await attempt(tx, "select snapshot from public.bonus_claims"),
        basis: await attempt(tx, "select basis from public.bonus_claims"),
      }));
      expect([got.ok.ok, got.snapshot.ok, got.basis.ok], key).toEqual([true, false, false]);
      expect(got.snapshot, key).toMatchObject({ code: "42501" });
    }
  });

  it("beloppet står aldrig på anspråket och inga dokument – för någon, också servern", async () => {
    expect(data.bonus_claims.every((k) => k.amountOre === null && k.evidencePaths.length === 0)).toBe(true);
    expect({ pg: await pgUpdate("bc-1", { amountOre: 150000 }, "u-amira"), mem: memUpdate("bc-1", { amountOre: 150000 }, "u-amira") }).toEqual({ pg: false, mem: false });
    const service = await asUser(db, null, (tx) => attempt(tx, "update public.bonus_claims set amount_ore = 150000 where id = 'bc-1'"), { role: "service_role" });
    expect(service).toMatchObject({ ok: false, code: "23514" });
  });

  it("övergångar: förslag ändras och skickas av den som arbetar i ärendet i eget namn – aldrig godkänt direkt, aldrig efter beslut", async () => {
    const send = { status: "submitted" as const, snapshot: { v: 1, claimId: "bc-1", step: 1 }, submittedAt: at, submittedBy: "u-amira" };
    const cases: [string, string, Partial<Tables["bonus_claims"]>, boolean][] = [
      ["kommentar i förslaget", "bc-1", { basis: "Ny kommentar" }, true],
      ["skicka i eget namn", "bc-1", send, true],
      ["skicka i någon annans namn", "bc-1", { ...send, submittedBy: "u-erik" }, false],
      ["skicka utan underlag", "bc-1", { ...send, snapshot: null }, false],
      ["skicka med gammal tid", "bc-1", { ...send, submittedAt: "2027-01-31T09:12" }, false],
      ["godkänna direkt", "bc-6", { status: "approved", customerDecision: "approved", decidedBy: "u-amira", decidedAt: at }, false],
      ["ändra ett skickat anspråks kommentar", "bc-6", { basis: "Ändrad" }, false],
      ["återta ett skickat", "bc-6", { status: "withdrawn", withdrawnAt: at, withdrawnBy: "u-amira" }, true],
      ["ändra ett avslaget", "bc-5", { basis: "Ändrad" }, false],
      ["återta ett avslaget", "bc-5", { status: "withdrawn", withdrawnAt: at, withdrawnBy: "u-amira" }, false],
      ["återuppliva ett återtaget", "bc-4", { status: "suggested", withdrawnAt: null, withdrawnBy: null }, false],
    ];
    for (const [label, id, patch, want] of cases) expect({ pg: await pgUpdate(id, patch, "u-amira"), mem: memUpdate(id, patch, "u-amira") }, label).toEqual({ pg: want, mem: want });
    // Bara den som arbetar i ärendet: inte ekonomen, chefen, admin eller kommunen.
    for (const key of ["u-lars", "u-karin", "u-robin", "k-maria"]) {
      expect({ pg: await pgUpdate("bc-1", { basis: "X" }, key), mem: memUpdate("bc-1", { basis: "X" }, key) }, key).toEqual({ pg: false, mem: false });
    }
  });

  it("kommunens beslut i portalen: eget skickat anspråk, en gång, i eget namn och med aktuell tid – och anspråket ändras i samma steg", async () => {
    const ok = decision("bc-6", "k-maria");
    expect({ pg: await pgDecide(ok, "k-maria"), mem: memDecide(ok, "k-maria") }).toEqual({ pg: true, mem: true });
    const cases: [string, Tables["bonus_claim_decisions"], string, boolean][] = [
      ["ett förslag", decision("bc-1", "k-maria"), "k-maria", false],
      ["ett redan beslutat", decision("bc-5", "k-maria"), "k-maria", false],
      ["en annan handläggares ärende", decision("bc-6", "k-omar"), "k-omar", false],
      ["i någon annans namn", decision("bc-6", "k-maria", { decidedBy: "k-omar", recordedBy: "k-maria" }), "k-maria", false],
      ["med gammal tid", decision("bc-6", "k-maria", { decidedAt: "2027-01-30T09:12" }), "k-maria", false],
      ["coachen i portalen", decision("bc-6", "u-amira"), "u-amira", false],
      ["ekonomen", decision("bc-6", "u-lars"), "u-lars", false],
    ];
    for (const [label, d, key, want] of cases) expect({ pg: await pgDecide(d, key), mem: memDecide(d, key) }, label).toEqual({ pg: want, mem: want });
    // Anspråket ändras av triggern – och ett andra beslut nekas (en rad per anspråk).
    const after = await asPersona(findPersona("k-maria"), async (tx) => {
      await tx.query(insertSql("bonus_claim_decisions", ok as unknown as Record<string, unknown>));
      const k = (await tx.query<{ status: string; customer_decision: string; decided_by: string }>("select status, customer_decision, decided_by from public.bonus_claims_public where id = 'bc-6'")).rows[0];
      const again = await attempt(tx, insertSql("bonus_claim_decisions", { ...ok, id: "bcd-t-igen", decision: "rejected" } as unknown as Record<string, unknown>));
      return { k, again };
    });
    expect(after.k).toEqual({ status: "approved", customer_decision: "approved", decided_by: "k-maria" });
    expect(after.again.ok).toBe(false);
    // Samma i minnet: beslutet ändrar anspråket (afterInsert) och ett andra beslut stoppas.
    const mem = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    mem.clock = () => at;
    const repo = new MemoryRepo<Tables>(mem, actorOf(findPersona("k-maria")), POLICIES);
    await repo.table("bonus_claim_decisions").insert(ok);
    expect(mem.raw().get("bonus_claims", "bc-6")).toMatchObject({ status: "approved", customerDecision: "approved", decidedBy: "k-maria" });
    await expect(repo.table("bonus_claim_decisions").insert({ ...ok, id: "bcd-t-igen", decision: "rejected" })).rejects.toBeTruthy();
  });

  it("beslut som kom med mejl: registreras bara av samordnare och avtalsansvarig, utan beslutsfattare och med anteckning", async () => {
    const mail = (by: string, patch: Partial<Tables["bonus_claim_decisions"]> = {}) => decision("bc-6", by, { via: "mejl", decidedBy: null, recordedBy: by, note: "Mejl från handläggaren.", ...patch });
    const cases: [string, Tables["bonus_claim_decisions"], string, boolean][] = [
      ["samordnaren", mail("u-sara"), "u-sara", true],
      ["avtalsansvarig", mail("u-johan"), "u-johan", true],
      ["coachen", mail("u-amira"), "u-amira", false],
      ["chefen", mail("u-karin"), "u-karin", false],
      ["utan anteckning", mail("u-sara", { note: null }), "u-sara", false],
      ["med beslutsfattare", mail("u-sara", { decidedBy: "u-sara" }), "u-sara", false],
      ["kommunen via mejl", mail("k-maria"), "k-maria", false],
    ];
    for (const [label, d, key, want] of cases) expect({ pg: await pgDecide(d, key), mem: memDecide(d, key) }, label).toEqual({ pg: want, mem: want });
  });

  it("beslutsloggen ändras och tas aldrig bort – för någon", async () => {
    for (const key of ["k-maria", "u-sara", "u-robin", "u-lars"]) {
      const got = await asPersona(findPersona(key), async (tx) => ({
        upd: await attempt(tx, "update public.bonus_claim_decisions set note = 'x' where id = 'bcd-bc-5'"),
        del: await attempt(tx, "delete from public.bonus_claim_decisions where id = 'bcd-bc-5'"),
      }));
      expect([allowed(got.upd), allowed(got.del)], key).toEqual([false, false]);
    }
  });

  it("ekonomen läser inte kommunens beslut (D1) och vyn speglas i minnet (D7): samma kolumner som bonus_claims_public för varje roll", async () => {
    expect(await pgRead("bonus_claim_decisions", "u-lars")).toEqual([]);
    expect(memRead("bonus_claim_decisions", "u-lars")).toEqual([]);
    type Cols = { id: string; basis: string; snapshot: unknown; checklist: unknown; verification_kind: string | null; decision_note: string | null };
    for (const key of ["u-lars", "u-amira", "k-maria"]) {
      const pg = await asPersona(findPersona(key), async (tx) =>
        (await tx.query<Cols>("select id, basis, snapshot, checklist, verification_kind, decision_note from public.bonus_claims_public order by id")).rows);
      const mem = (await new MemoryRepo<Tables>(store, actorOf(findPersona(key)), POLICIES).table("bonus_claims").list())
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map((k) => ({ id: k.id, basis: k.basis, snapshot: k.snapshot, checklist: k.checklist, verification_kind: k.verificationKind, decision_note: k.decisionNote }));
      expect(pg, key).toEqual(JSON.parse(JSON.stringify(mem)));
    }
  });

  it("varje ny rad har ett bonussteg och slaget följer steget (D2) – för inloggade och servern", async () => {
    const base = { ...claim("bc-1"), id: "bc-t-null", step: null as number | null, kind: "progression" as const, status: "suggested" as const, createdAt: at, basis: "" };
    const bad: [string, Tables["bonus_claims"]][] = [
      ["utan steg", base as Tables["bonus_claims"]],
      ["fel slag", { ...base, id: "bc-t-kind", step: 4 as number | null, kind: "progression" } as Tables["bonus_claims"]],
    ];
    for (const [label, r] of bad) {
      const pg = allowed(await asPersona(findPersona("u-amira"), (tx) => attempt(tx, insertSql("bonus_claims", r as unknown as Record<string, unknown>))));
      expect({ pg, mem: canWriteRow("bonus_claims", r, actorOf(findPersona("u-amira")), clocked) }, label).toEqual({ pg: false, mem: false });
      const service = await asUser(db, null, (tx) => attempt(tx, insertSql("bonus_claims", r as unknown as Record<string, unknown>)), { role: "service_role" });
      expect(service.ok, `${label} (service role)`).toBe(false);
    }
  });

  it("underlaget som skickas hör till anspråket (D4): version 1, anspråkets id och steg", async () => {
    const send = (snapshot: Record<string, unknown>) => ({ status: "submitted" as const, snapshot, submittedAt: at, submittedBy: "u-amira" });
    const cases: [string, Record<string, unknown>, boolean][] = [
      ["rätt underlag", { v: 1, claimId: "bc-1", step: 1 }, true],
      ["annat anspråks underlag", { v: 1, claimId: "bc-6", step: 1 }, false],
      ["fel steg", { v: 1, claimId: "bc-1", step: 3 }, false],
      ["fel version", { v: 2, claimId: "bc-1", step: 1 }, false],
      ["godtyckligt innehåll", { belopp: "1 500 kr" }, false],
      // Jämförs som jsonb (R2-4): versionen och steget är tal, som i policy.ts – texten "1" räcker inte.
      ["versionen som text", { v: "1", claimId: "bc-1", step: 1 }, false],
      ["steget som text", { v: 1, claimId: "bc-1", step: "1" }, false],
      ["båda som text", { v: "1", claimId: "bc-1", step: "1" }, false],
    ];
    for (const [label, snapshot, want] of cases) expect({ pg: await pgUpdate("bc-1", send(snapshot), "u-amira"), mem: memUpdate("bc-1", send(snapshot), "u-amira") }, label).toEqual({ pg: want, mem: want });
  });

  it("bara handläggaren som beställde beslutar i portalen (D3) – också med vidare synlighet för kommunen", async () => {
    const widen = "update public.contracts set config = jsonb_set(config, '{customerVisibility,scope}', '\"all\"') where id = 'c-bot'";
    const omarSees = await asUser(db, authOf("k-omar"), async (tx) => (await tx.query<{ id: string }>("select id from public.bonus_claims_public where id = 'bc-6'")).rows.length, {
      before: async (tx) => { await tx.exec(widen); },
    });
    expect(omarSees, "med synligheten all ser Omar Marias anspråk").toBe(1);
    const decideAs = (key: string) => asUser(db, authOf(key), (tx) => attempt(tx, insertSql("bonus_claim_decisions", decision("bc-6", key) as unknown as Record<string, unknown>)), {
      before: async (tx) => { await tx.exec(widen); },
    });
    const mem = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    const c = mem.rows("contracts").find((x) => x.id === "c-bot")!;
    (c.config as { customerVisibility: { scope: string } }).customerVisibility.scope = "all";
    const memRaw = { ...mem.raw(), now: () => at };
    expect(canReadRow("bonus_claims", claim("bc-6"), actorOf(findPersona("k-omar")), memRaw)).toBe(true);
    for (const [key, want] of [["k-omar", false], ["k-maria", true]] as const) {
      expect({ pg: allowed(await decideAs(key)), mem: canWriteRow("bonus_claim_decisions", decision("bc-6", key), actorOf(findPersona(key)), memRaw) }, key).toEqual({ pg: want, mem: want });
    }
  });

  it("ett avslag av bonussteg 3 återtar steg 4 och 5 som bygger på det (A1) – samma i Postgres och minnet", async () => {
    const S3 = "bonus-case-260027-3-1";
    const S5 = "bonus-case-260027-5-1";
    const d = decision(S3, "k-maria", { decision: "rejected", note: "För få timmar." });
    const pg = await asPersona(findPersona("k-maria"), async (tx) => {
      await tx.query(insertSql("bonus_claim_decisions", d as unknown as Record<string, unknown>));
      await tx.exec("reset role");
      return (await tx.query<{ id: string; status: string; withdrawn_by: string | null }>(`select id, status, withdrawn_by from public.bonus_claims where id in ('${S3}', '${S5}') order by id`)).rows;
    });
    expect(pg).toEqual([{ id: S3, status: "rejected", withdrawn_by: null }, { id: S5, status: "withdrawn", withdrawn_by: "system" }]);
    const mem = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    mem.clock = () => at;
    await new MemoryRepo<Tables>(mem, actorOf(findPersona("k-maria")), POLICIES).table("bonus_claim_decisions").insert(d);
    expect([S3, S5].map((id) => [mem.raw().get("bonus_claims", id)?.status, mem.raw().get("bonus_claims", id)?.withdrawnBy ?? null])).toEqual([["rejected", null], ["withdrawn", "system"]]);
  });

  it("append-only och oföränderligt för alla roller, också service role (D5)", async () => {
    const service = (sql: string) => asUser(db, null, (tx) => attempt(tx, sql), { role: "service_role" });
    // Besluten ändras och raderas aldrig.
    expect(await service("update public.bonus_claim_decisions set note = 'x' where id = 'bcd-bc-5'")).toMatchObject({ ok: false, code: "42501" });
    expect(await service("delete from public.bonus_claim_decisions where id = 'bcd-bc-5'")).toMatchObject({ ok: false, code: "42501" });
    // Ett beslut som inte går att lägga på anspråket stoppas också för servern – ett anspråk blir aldrig kvar som skickat.
    const onSuggested = decision("bc-1", "k-maria", { id: "bcd-t-service" });
    expect(await service(insertSql("bonus_claim_decisions", onSuggested as unknown as Record<string, unknown>))).toMatchObject({ ok: false, code: "23514" });
    // Ett beslutat eller återtaget anspråk ändras aldrig, och beslutet skrivs bara av mm.apply_bonus_decision.
    expect(await service("update public.bonus_claims set basis = 'x' where id = 'bc-5'")).toMatchObject({ ok: false, code: "42501" });
    expect(await service("update public.bonus_claims set basis = 'x' where id = 'bc-4'")).toMatchObject({ ok: false, code: "42501" });
    expect(await service(`update public.bonus_claims set status = 'approved', customer_decision = 'approved', decided_at = '${at}' where id = 'bc-6'`)).toMatchObject({ ok: false, code: "42501" });
    // Det servern gör på riktigt fungerar: ett nytt förslag (jobbet) och ett återtagande.
    expect(allowed(await service(`update public.bonus_claims set status = 'withdrawn', withdrawn_at = '${at}', withdrawn_by = 'system' where id = 'bc-6'`))).toBe(true);
    const free = data.cases.find((c) => c.contractId === "c-bot" && c.status === "active" && !data.bonus_claims.some((k) => k.caseId === c.id))!;
    const suggestion = { ...claim("bc-1"), id: "bc-t-auto", caseId: free.id, step: 1, kind: "progression" as const, source: "auto" as const, createdBy: "system", createdAt: at };
    expect(allowed(await service(insertSql("bonus_claims", suggestion as unknown as Record<string, unknown>)))).toBe(true);
    // Ett beslut som redan står på anspråket (testdatat läses in med beslutade anspråk och deras beslut) stoppas inte: seed.sql
    // går igenom triggern för varje beslut i testdatat när databasen byggs för de här testerna.
  });

  it("en anteckning med bara blanksteg räknas inte som motivering för ett mejlbeslut (D6)", async () => {
    const blank = decision("bc-6", "u-sara", { via: "mejl", decidedBy: null, recordedBy: "u-sara", note: "   " });
    expect({ pg: await pgDecide(blank, "u-sara"), mem: memDecide(blank, "u-sara") }).toEqual({ pg: false, mem: false });
  });

  it("fakturaraden (0056, Karims beslut 2026-12-03): en bonusrad på månadens faktura eller en bonusfaktura för ett skickat eller godkänt anspråk – aldrig ett förslag, antal 0 eller en rad utan anspråk på en bonusfaktura – också för servern", async () => {
    // Januaris öppna faktura (underlag) – ekonomen skriver rader på den; decembers bonusfaktura är skapad (bara servern skriver där).
    const open = data.invoice_drafts.find((d) => d.id === "inv-c-bot-2027-01-avtal")!;
    const bonusDraft = data.invoice_drafts.find((d) => d.kind === "bonus")!;
    const base = data.invoice_lines.find((l) => l.invoiceDraftId === bonusDraft.id)!;
    const row = (id: string, patch: Partial<Tables["invoice_lines"]>): Tables["invoice_lines"] => ({ ...base, id, ...patch });
    const onOpen: Record<string, Tables["invoice_lines"]> = {
      // Det godkända anspråket på månadens (periodiska) faktura – före 0056 bara på en bonusfaktura.
      approved: row("il-t-1", { invoiceDraftId: open.id }),
      // Ett skickat anspråk – före 0056 bara godkända.
      submitted: row("il-t-2", { invoiceDraftId: open.id, bonusClaimId: "bc-6", caseId: claim("bc-6").caseId }),
      suggested: row("il-t-3", { invoiceDraftId: open.id, bonusClaimId: "bc-1", caseId: claim("bc-1").caseId }),
      zero: row("il-t-4", { invoiceDraftId: open.id, quantity: 0 }),
    };
    const wantOpen = { approved: true, submitted: true, suggested: false, zero: false };
    // policy.ts och RLS + triggern för ekonomen: samma svar.
    const lars = actorOf(findPersona("u-lars"));
    expect(Object.fromEntries(Object.entries(onOpen).map(([k, r]) => [k, canWriteRow("invoice_lines", r, lars, raw)]))).toEqual(wantOpen);
    const asLars: Record<string, boolean> = {};
    for (const [k, r] of Object.entries(onOpen)) asLars[k] = allowed(await asPersona(findPersona("u-lars"), (tx) => attempt(tx, insertSql("invoice_lines", r as unknown as Record<string, unknown>))));
    expect(asLars).toEqual(wantOpen);
    // Triggern gäller också servern (service role), på båda fakturorna.
    const service = async (r: Tables["invoice_lines"]) => asUser(db, null, (tx) => attempt(tx, insertSql("invoice_lines", r as unknown as Record<string, unknown>)), { role: "service_role" });
    const all: Record<string, Tables["invoice_lines"]> = {
      ...onOpen,
      submittedOnBonus: row("il-t-5", { bonusClaimId: "bc-6", caseId: claim("bc-6").caseId }),
      noClaimOnBonus: row("il-t-6", { bonusClaimId: null }),
    };
    const got: Record<string, boolean> = {};
    for (const [k, r] of Object.entries(all)) {
      const res = await service(r);
      if (!res.ok) expect(res, k).toMatchObject({ code: "23514" });
      got[k] = res.ok;
    }
    expect(got).toEqual({ ...wantOpen, submittedOnBonus: true, noClaimOnBonus: false });
  });

  it("en faktura som registrerats från Fortnox (0056, Karims beslut 2026-12-03 I): ett förslag får debiteras där – aldrig ett avslaget; märkningen ändras aldrig – samma i RLS, triggern och policy.ts", async () => {
    const open = data.invoice_drafts.find((d) => d.id === "inv-c-bot-2027-01-avtal")!;
    const ext: Tables["invoice_drafts"] = { ...open, id: "inv-c-bot-2027-01-extern", groupingKey: "avtal-tillagg-9", registeredExternally: true, status: "draft" };
    const bonusDraft = data.invoice_drafts.find((d) => d.kind === "bonus")!;
    const base = data.invoice_lines.find((l) => l.invoiceDraftId === bonusDraft.id)!;
    const rejected = data.bonus_claims.find((k) => k.status === "rejected")!;
    const rows: Record<string, Tables["invoice_lines"]> = {
      suggested: { ...base, id: "il-ext-1", invoiceDraftId: ext.id, bonusClaimId: "bc-1", caseId: claim("bc-1").caseId },
      rejected: { ...base, id: "il-ext-2", invoiceDraftId: ext.id, bonusClaimId: rejected.id, caseId: rejected.caseId },
      suggestedOnOrdinary: { ...base, id: "il-ext-3", invoiceDraftId: open.id, bonusClaimId: "bc-1", caseId: claim("bc-1").caseId },
    };
    const want = { suggested: true, rejected: false, suggestedOnOrdinary: false };
    const lars = actorOf(findPersona("u-lars"));
    const mem = memWith({ invoice_drafts: [ext] });
    expect(Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, canWriteRow("invoice_lines", r, lars, mem.raw())]))).toEqual(want);
    const insertExt = async (tx: Tx) => {
      await tx.exec(insertSql("invoice_drafts", ext as unknown as Record<string, unknown>));
    };
    const pg: Record<string, boolean> = {};
    for (const [k, r] of Object.entries(rows)) {
      pg[k] = allowed(await asUser(db, authOf("u-lars"), (tx) => attempt(tx, insertSql("invoice_lines", r as unknown as Record<string, unknown>)), { before: insertExt }));
    }
    expect(pg).toEqual(want);
    // Märkningen ändras aldrig – en vanlig faktura blir inte registrerad (policy.ts guard och triggern, också för servern).
    expect(await memOk(system(memWith()).table("invoice_drafts").update(open.id, { registeredExternally: true }))).toBe(false);
    const flip = await asUser(db, null, (tx) => attempt(tx, `update public.invoice_drafts set registered_externally = true where id = '${open.id}'`), { role: "service_role" });
    expect(flip.ok).toBe(false);
  });

  // ---- Granskningsrunda 2: genvägen för testdata, flaggan, rättigheterna, underlaget och minnets vy och spärrar.
  const memOk = (p: Promise<unknown>) => p.then(() => true, () => false);
  const system = (s: MemoryStore<Tables>) => new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true });
  const memWith = (extra: Partial<{ [N in TableName]: Tables[N][] }> = {}) => {
    const d = structuredClone(data);
    for (const [t, rows] of Object.entries(extra)) (d[t as TableName] as unknown[]).push(...structuredClone(rows as unknown[]));
    const s = new MemoryStore<Tables>(d, UNIQUE_KEYS);
    s.clock = () => at;
    return s;
  };

  it("ett beslut som redan står på anspråket godtas bara när testdata läses in – aldrig för en inloggad (R2-1)", async () => {
    // Ett godkänt anspråk utan beslut i loggen (bara möjligt för servern) – kommunen får inte "ta över" det med ett eget beslut.
    const orphan: Tables["bonus_claims"] = {
      ...claim("bc-5"), id: "bc-t-orphan", status: "approved", customerDecision: "approved", decidedBy: "k-omar", decidedAt: at, snapshot: { v: 1, claimId: "bc-t-orphan", step: 3 },
    };
    const d: Tables["bonus_claim_decisions"] = {
      id: "bcd-t-orphan", claimId: orphan.id, caseId: orphan.caseId, contractId: orphan.contractId, decision: "approved", note: null, via: "portal", decidedBy: "k-maria", recordedBy: "k-maria", decidedAt: at,
    };
    const seedOrphan = async (tx: Tx) => { await tx.exec(insertSql("bonus_claims", orphan as unknown as Record<string, unknown>)); };
    const kommun = await asUser(db, authOf("k-maria"), (tx) => attempt(tx, insertSql("bonus_claim_decisions", d as unknown as Record<string, unknown>)), { before: seedOrphan });
    const service = await asUser(db, null, async (tx) => ({
      a: await attempt(tx, insertSql("bonus_claim_decisions", d as unknown as Record<string, unknown>), [], { keep: true }),
      k: (await tx.query<{ status: string; decided_by: string }>(`select status, decided_by from public.bonus_claims where id = '${orphan.id}'`)).rows[0],
    }), { role: "service_role", before: seedOrphan });
    expect(kommun).toMatchObject({ ok: false, code: "23514" });
    expect(service.a.ok).toBe(true);
    expect(service.k, "ingenting ändras på anspråket").toEqual({ status: "approved", decided_by: "k-omar" });
    // Minnet: kommunen nekas, systemet (som service role och seed) godtas och ändrar ingenting.
    const mem = memWith({ bonus_claims: [orphan] });
    const maria = actorOf(findPersona("k-maria"));
    expect({ pg: allowed(kommun), mem: await memOk(new MemoryRepo<Tables>(mem, maria, POLICIES).table("bonus_claim_decisions").insert(d)) }).toEqual({ pg: false, mem: false });
    expect(await memOk(system(mem).table("bonus_claim_decisions").insert(d))).toBe(true);
    expect(mem.raw().get("bonus_claims", orphan.id)).toMatchObject({ status: "approved", decidedBy: "k-omar" });
    // Regeln själv: genvägen bara för systemet (p_existing_ok i mm.apply_bonus_decision).
    const apply = POLICIES.bonus_claim_decisions!.afterInsert!;
    const memRaw = { ...memWith({ bonus_claims: [orphan] }).raw(), now: () => at };
    expect(() => apply(d, maria, memRaw, false)).toThrow();
    expect(apply(d, SYSTEM_ACTOR, memRaw, true)).toEqual([]);
  });

  it("kommunens beslut skrivs på anspråket bara när beslutet finns i loggen – flaggan räcker inte, inte heller för service role (R2-2)", async () => {
    const flag = "select set_config('mm.bonus_decision_apply', 'on', true)";
    const approve = (when: string) => `update public.bonus_claims set status = 'approved', customer_decision = 'approved', decided_by = 'k-maria', decided_at = '${when}' where id = 'bc-6'`;
    // Beslutet i loggen utan att triggern lägger det på anspråket (som mitt i mm.apply_bonus_decision).
    const row = decision("bc-6", "k-maria", { id: "bcd-t-side" });
    const sideload = async (tx: Tx) => {
      await tx.exec("set local session_replication_role = replica");
      await tx.exec(insertSql("bonus_claim_decisions", row as unknown as Record<string, unknown>));
      await tx.exec("set local session_replication_role = origin");
    };
    const service = <T,>(fn: (tx: Tx) => Promise<T>, before?: (tx: Tx) => Promise<void>) => asUser(db, null, fn, { role: "service_role", before });
    const noRow = await service(async (tx) => { await tx.query(flag); return attempt(tx, approve(at)); });
    const withRow = await service(async (tx) => {
      const noFlag = await attempt(tx, approve(at));
      await tx.query(flag);
      return { noFlag, same: await attempt(tx, approve(at)), otherTime: await attempt(tx, approve("2027-02-01T09:00")) };
    }, sideload);
    expect(noRow).toMatchObject({ ok: false, code: "42501" });
    expect(withRow.noFlag).toMatchObject({ ok: false, code: "42501" });
    expect(withRow.otherTime).toMatchObject({ ok: false, code: "42501" });
    expect(withRow.same.ok).toBe(true);
    // Inloggade med flaggan: aldrig (övergångarna för inloggade).
    for (const key of ["u-amira", "k-maria"]) {
      const got = await asPersona(findPersona(key), async (tx) => { await tx.query(flag); return attempt(tx, approve(at)); });
      expect(allowed(got), key).toBe(false);
    }
    // Minnet: systemet ändrar beslutets fält bara när beslutet med samma anspråk, beslut och tid finns.
    const patch = { status: "approved" as const, customerDecision: "approved" as const, decidedBy: "k-maria", decidedAt: at };
    expect(await memOk(system(memWith()).table("bonus_claims").update("bc-6", patch))).toBe(false);
    expect(await memOk(system(memWith({ bonus_claim_decisions: [row] })).table("bonus_claims").update("bc-6", patch))).toBe(true);
    expect(await memOk(system(memWith({ bonus_claim_decisions: [row] })).table("bonus_claims").update("bc-6", { ...patch, decidedAt: "2027-02-01T09:00" }))).toBe(false);
    for (const key of ["u-amira", "k-maria"]) {
      expect(await memOk(new MemoryRepo<Tables>(memWith({ bonus_claim_decisions: [row] }), actorOf(findPersona(key)), POLICIES).table("bonus_claims").update("bc-6", patch)), key).toBe(false);
    }
  });

  it("service role läser och skapar bara i beslutsloggen – ingen truncate (R2-3)", async () => {
    const grants = await db.query<{ p: string }>(
      "select string_agg(privilege_type, ',' order by privilege_type) as p from information_schema.role_table_grants where table_schema = 'public' and table_name = 'bonus_claim_decisions' and grantee = 'service_role'",
    );
    expect(grants.rows[0].p).toBe("INSERT,SELECT");
    for (const sql of ["truncate public.bonus_claim_decisions", "update public.bonus_claim_decisions set note = 'x'", "delete from public.bonus_claim_decisions"]) {
      expect(await asUser(db, null, (tx) => attempt(tx, sql), { role: "service_role" }), sql).toMatchObject({ ok: false, code: "42501" });
    }
    // "Läs in testdata på nytt" (mm.reset_test_data + on conflict do nothing) prövas i src/server/staging/load.test.ts.
  });

  it("ekonomen filtrerar på en dold kolumn och får ingenting – i vyn och i minnet (R2-5)", async () => {
    const pgCount = (key: string, where: string) =>
      asPersona(findPersona(key), async (tx) => (await tx.query<{ n: number }>(`select count(*)::int as n from public.bonus_claims_public where ${where}`)).rows[0].n);
    const repo = (key: string) => new MemoryRepo<Tables>(store, actorOf(findPersona(key)), POLICIES).table("bonus_claims");
    const filters: [string, Partial<Record<keyof Tables["bonus_claims"], unknown>>][] = [
      ["verification_kind = 'anställningsbevis'", { verificationKind: "anställningsbevis" }],
      ["basis = 'Kommentar'", { basis: "Kommentar" }],
    ];
    for (const [sql, where] of filters) {
      const w = where as never;
      const lars = { pg: await pgCount("u-lars", sql), count: await repo("u-lars").count(w), list: (await repo("u-lars").list(w)).length, first: await repo("u-lars").first(w), pick: (await repo("u-lars").pick(["id"], w)).length };
      expect(lars, sql).toEqual({ pg: 0, count: 0, list: 0, first: null, pick: 0 });
      // Den som arbetar i ärendet ser innehållet och träffar raderna – samma antal i vyn och i minnet.
      const amira = { pg: await pgCount("u-amira", sql), mem: await repo("u-amira").count(w) };
      expect(amira.pg, sql).toBeGreaterThan(0);
      expect(amira.mem, sql).toBe(amira.pg);
    }
  });

  it("systemet i minnet följer samma regler som service role: beslutade och återtagna anspråk ändras aldrig och beslutsloggen är append-only (R2-5)", async () => {
    const service = async (sql: string) => allowed(await asUser(db, null, (tx) => attempt(tx, sql), { role: "service_role" }));
    const free = data.cases.find((c) => c.contractId === "c-bot" && c.status === "active" && !data.bonus_claims.some((k) => k.caseId === c.id))!;
    const suggestion = { ...claim("bc-1"), id: "bc-t-auto", caseId: free.id, step: 1, kind: "progression" as const, source: "auto" as const, createdBy: "system", createdAt: at };
    const withdraw = { status: "withdrawn" as const, withdrawnAt: at, withdrawnBy: "system" };
    const cases: [string, string, (r: ReturnType<typeof system>) => Promise<unknown>, boolean][] = [
      ["ändra ett avslaget", "update public.bonus_claims set basis = 'x' where id = 'bc-5'", (r) => r.table("bonus_claims").update("bc-5", { basis: "x" }), false],
      ["ändra ett återtaget", "update public.bonus_claims set basis = 'x' where id = 'bc-4'", (r) => r.table("bonus_claims").update("bc-4", { basis: "x" }), false],
      ["återta ett godkänt", `update public.bonus_claims set status = 'withdrawn', withdrawn_at = '${at}', withdrawn_by = 'system' where id = 'bc-3'`, (r) => r.table("bonus_claims").update("bc-3", withdraw), false],
      ["godkänna direkt", `update public.bonus_claims set status = 'approved', customer_decision = 'approved', decided_at = '${at}' where id = 'bc-6'`,
        (r) => r.table("bonus_claims").update("bc-6", { status: "approved", customerDecision: "approved", decidedAt: at }), false],
      ["skriva kommunens motivering", "update public.bonus_claims set decision_note = 'x' where id = 'bc-6'", (r) => r.table("bonus_claims").update("bc-6", { decisionNote: "x" }), false],
      ["belopp på anspråket", "update public.bonus_claims set amount_ore = 150000 where id = 'bc-1'", (r) => r.table("bonus_claims").update("bc-1", { amountOre: 150000 }), false],
      ["ta bort ett beslutat (beslutet pekar på det)", "delete from public.bonus_claims where id = 'bc-5'", (r) => r.table("bonus_claims").remove("bc-5"), false],
      ["ändra ett beslut", "update public.bonus_claim_decisions set note = 'x' where id = 'bcd-bc-5'", (r) => r.table("bonus_claim_decisions").update("bcd-bc-5", { note: "x" }), false],
      ["ta bort ett beslut", "delete from public.bonus_claim_decisions where id = 'bcd-bc-5'", (r) => r.table("bonus_claim_decisions").remove("bcd-bc-5"), false],
      ["beslut på ett förslag", insertSql("bonus_claim_decisions", decision("bc-1", "k-maria", { id: "bcd-t-sys" }) as unknown as Record<string, unknown>),
        (r) => r.table("bonus_claim_decisions").insert(decision("bc-1", "k-maria", { id: "bcd-t-sys" })), false],
      // Det servern gör på riktigt fungerar: ett återtagande, ett nytt förslag (jobbet) och ett beslut som kom med mejl.
      ["återta ett skickat", `update public.bonus_claims set status = 'withdrawn', withdrawn_at = '${at}', withdrawn_by = 'system' where id = 'bc-6'`, (r) => r.table("bonus_claims").update("bc-6", withdraw), true],
      ["nytt förslag", insertSql("bonus_claims", suggestion as unknown as Record<string, unknown>), (r) => r.table("bonus_claims").insert(suggestion), true],
      ["beslut på ett skickat", insertSql("bonus_claim_decisions", decision("bc-6", "k-maria", { id: "bcd-t-sys" }) as unknown as Record<string, unknown>),
        (r) => r.table("bonus_claim_decisions").insert(decision("bc-6", "k-maria", { id: "bcd-t-sys" })), true],
    ];
    for (const [label, sql, run, want] of cases) {
      expect({ pg: await service(sql), mem: await memOk(run(system(memWith()))) }, label).toEqual({ pg: want, mem: want });
    }
  });
});

// ================================================================ Deltagaren kom inte till första mötet (0040, Karims beslut 2026-11-09)
describe("deltagaren kom inte till första mötet (0040): läsning och skrivning – samma regler i RLS, triggrarna och policy.ts", () => {
  // BOT-27-0043 (huvudcoach Erik, handläggare Omar): bekräftat, inget startdatum, första mötet fredag 29 januari kl. 14.00. EXTRA har
  // Eriks registrering för mötet (fmns-x-0043) – skrivtesterna börjar utan den (tömd som postgres i samma transaktion). Testklockan
  // (mm.app_now()) står på 09.12 när blocket börjar – se beforeEach.
  const CASE = "case-270043";
  const MEETING = "2027-01-29T14:00";
  const at = "2027-02-01T09:12";
  type Row = Tables["first_meeting_no_shows"];
  const row = (by: string, patch: Partial<Row> = {}): Row => ({
    id: `fmns-t-${by}`, caseId: CASE, contractId: "c-bot", meetingAt: MEETING, kind: "uteblev", reason: null, registeredBy: by, registeredAt: at, ...patch,
  });
  const ins = (r: Row) => insertSql("first_meeting_no_shows", r as unknown as Record<string, unknown>);
  /** Ärendet ändrat som postgres (samma i databasen och minnet). */
  type CasePrep = { sql: string; patch: Partial<Case> } | null;
  /** Före satsen, som postgres i samma transaktion: utan EXTRA:s registrering och med ärendet som prep säger. */
  const prepare = (prep: CasePrep) => async (tx: Tx) => {
    await tx.exec("truncate public.first_meeting_no_shows");
    if (prep) await tx.exec(prep.sql);
  };
  const asWith = <T,>(key: string, prep: CasePrep, fn: (tx: Tx) => Promise<T>): Promise<T> => {
    const p = findPersona(key);
    const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
    return asUser(db, authOf(p.actor.userId), fn, {
      before: async (tx) => {
        await prepare(prep)(tx);
        if (roles.size > 1) await chooseRole(p.actor.userId, p.actor.role)(tx);
      },
    });
  };
  const pgInsert = async (key: string, r: Row, prep: CasePrep = null) => allowed(await asWith(key, prep, (tx) => attempt(tx, ins(r))));
  const serviceInsert = (r: Row, prep: CasePrep = null) => asUser(db, null, (tx) => attempt(tx, ins(r)), { role: "service_role", before: prepare(prep) });
  /** Minnet med samma klocka som databasen, utan EXTRA:s registrering och med ärendet som prep säger. */
  const memStore = (prep: CasePrep = null) => {
    const d = structuredClone(data);
    d.first_meeting_no_shows = [];
    if (prep) Object.assign(d.cases.find((c) => c.id === CASE)!, prep.patch);
    const s = new MemoryStore<Tables>(d, UNIQUE_KEYS);
    s.clock = () => at;
    return s;
  };
  const memInsert = (key: string, r: Row, prep: CasePrep = null) => canWriteRow("first_meeting_no_shows", r, actorOf(findPersona(key)), memStore(prep).raw());
  const memOk = (p: Promise<unknown>) => p.then(() => true, () => false);
  const system = (s: MemoryStore<Tables>) => new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true }).table("first_meeting_no_shows");
  beforeEach(async () => {
    await db.exec("set timezone to 'Europe/Stockholm'");
    await db.query(`update public.app_settings set value = to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') where key = 'clock_real_epoch'`);
  });

  it("testdatat: BOT-27-0043 är bekräftat utan startdatum och mötet har varit; registreringen läses av Miljonbemanning – aldrig kommunen eller ekonomen", async () => {
    expect(data.cases.find((c) => c.id === CASE)).toMatchObject({ status: "confirmed", startDate: null, firstMeetingAt: MEETING, referrerId: "k-omar" });
    const pgRead = (key: string) => asPersona(findPersona(key), async (tx) => (await tx.query<{ id: string }>("select id from public.first_meeting_no_shows order by id")).rows.map((r) => r.id));
    const memRead = (key: string) => data.first_meeting_no_shows.filter((x) => canReadRow("first_meeting_no_shows", x, actorOf(findPersona(key)), raw)).map((x) => x.id);
    for (const key of ["u-erik", "u-amira", "u-sara", "u-johan", "u-karin", "u-robin", SUPERVISOR]) {
      expect({ pg: await pgRead(key), mem: memRead(key) }, key).toEqual({ pg: ["fmns-x-0043"], mem: ["fmns-x-0043"] });
    }
    for (const key of ["k-omar", "k-maria", "u-lars", "deltagare"]) expect({ pg: await pgRead(key), mem: memRead(key) }, key).toEqual({ pg: [], mem: [] });
  });

  it("skapa: den som arbetar i ärendet i eget namn – chef, admin, ekonom och kommunen (också handläggaren som beställde) nekas", async () => {
    const cases: [string, boolean][] = [
      ["u-erik", true], ["u-amira", true], ["u-sara", true], ["u-johan", true], [SUPERVISOR, true],
      ["u-karin", false], ["u-robin", false], ["u-lars", false], ["k-omar", false], ["k-maria", false],
    ];
    for (const [key, want] of cases) {
      const r = row(findPersona(key).actor.userId);
      expect({ pg: await pgInsert(key, r), mem: memInsert(key, r) }, key).toEqual({ pg: want, mem: want });
    }
  });

  it("nekas: i någon annans namn, fel avtal, ett annat möte, gammal tid, giltig frånvaro utan orsak eller med bara blanksteg, för lång orsak och okänt slag", async () => {
    const cases: [string, Row, boolean][] = [
      ["i någon annans namn", row("u-erik", { registeredBy: "u-amira" }), false],
      ["fel avtal", row("u-erik", { contractId: "c-ny" }), false],
      ["ett annat möte", row("u-erik", { meetingAt: "2027-01-28T14:00" }), false],
      ["gammal tid", row("u-erik", { registeredAt: "2027-01-31T09:12" }), false],
      ["giltig utan orsak", row("u-erik", { kind: "giltig", reason: null }), false],
      ["giltig med blanksteg", row("u-erik", { kind: "giltig", reason: "   " }), false],
      ["för lång orsak", row("u-erik", { reason: "x".repeat(301) }), false],
      ["okänt slag", row("u-erik", { kind: "sjuk" as never }), false],
      ["giltig med orsak", row("u-erik", { kind: "giltig", reason: "Sjuk enligt handläggaren." }), true],
      ["uteblev med 300 tecken", row("u-erik", { reason: "x".repeat(300) }), true],
    ];
    for (const [label, r, want] of cases) expect({ pg: await pgInsert("u-erik", r), mem: memInsert("u-erik", r) }, label).toEqual({ pg: want, mem: want });
  });

  it("bara ett bekräftat ärende utan startdatum vars första möte har varit – för inloggade och för servern", async () => {
    const preps: [string, CasePrep, Row][] = [
      ["mötet har inte varit", { sql: `update public.cases set first_meeting_at = '2027-02-01 10:00+01' where id = '${CASE}'`, patch: { firstMeetingAt: "2027-02-01T10:00" } },
        row("u-erik", { meetingAt: "2027-02-01T10:00" })],
      ["insatsen har startat", { sql: `update public.cases set status = 'active', start_date = '2027-01-29' where id = '${CASE}'`, patch: { status: "active", startDate: "2027-01-29" } }, row("u-erik")],
      ["bekräftat med startdatum", { sql: `update public.cases set start_date = '2027-02-01' where id = '${CASE}'`, patch: { startDate: "2027-02-01" } }, row("u-erik")],
      ["mötet har bokats om", { sql: `update public.cases set first_meeting_at = '2027-01-29 09:00+01' where id = '${CASE}'`, patch: { firstMeetingAt: "2027-01-29T09:00" } }, row("u-erik")],
    ];
    for (const [label, prep, r] of preps) {
      expect({ pg: await pgInsert("u-erik", r, prep), mem: memInsert("u-erik", r, prep) }, label).toEqual({ pg: false, mem: false });
      const service = await serviceInsert(r, prep);
      expect({ ok: service.ok, code: service.ok ? null : service.code, mem: await memOk(system(memStore(prep)).insert(r)) }, `${label} (servern)`).toEqual({ ok: false, code: "23514", mem: false });
    }
    // Det ombokade mötet kan registreras – av den inloggade och av servern.
    const rebooked = preps[3][1];
    const r = row("u-erik", { meetingAt: "2027-01-29T09:00" });
    expect({ pg: await pgInsert("u-erik", r, rebooked), mem: memInsert("u-erik", r, rebooked) }).toEqual({ pg: true, mem: true });
    expect((await serviceInsert(r, rebooked)).ok).toBe(true);
  });

  it("0047 (Karims beslut 2026-11-27): giltig frånvaro före mötets tid tillåts – uteblev bara när mötet har varit; för inloggade och servern", async () => {
    // Mötet bokat om till i eftermiddag (efter klockan 09.12): före mötets tid.
    const future: CasePrep = { sql: `update public.cases set first_meeting_at = '2027-02-01 14:00+01' where id = '${CASE}'`, patch: { firstMeetingAt: "2027-02-01T14:00" } };
    const before: [string, Row, boolean][] = [
      ["giltig före mötet", row("u-erik", { meetingAt: "2027-02-01T14:00", kind: "giltig", reason: "Ringde och kan inte komma." }), true],
      ["uteblev före mötet", row("u-erik", { meetingAt: "2027-02-01T14:00", kind: "uteblev" }), false],
      ["giltig före mötet utan orsak", row("u-erik", { meetingAt: "2027-02-01T14:00", kind: "giltig", reason: null }), false],
      ["giltig för ett annat möte", row("u-erik", { meetingAt: "2027-02-02T14:00", kind: "giltig", reason: "Kan inte." }), false],
    ];
    for (const [label, r, want] of before) {
      expect({ pg: await pgInsert("u-erik", r, future), mem: memInsert("u-erik", r, future) }, label).toEqual({ pg: want, mem: want });
      const service = await serviceInsert(r, future);
      expect({ ok: service.ok, mem: await memOk(system(memStore(future)).insert(r)) }, `${label} (servern)`).toEqual({ ok: want, mem: want });
    }
    // Efter mötets tid (fredag 29 januari kl. 14.00): båda slagen.
    for (const kind of ["uteblev", "giltig"] as const) {
      const r = row("u-erik", { kind, reason: kind === "giltig" ? "Sjuk enligt handläggaren." : null });
      expect({ pg: await pgInsert("u-erik", r), mem: memInsert("u-erik", r) }, kind).toEqual({ pg: true, mem: true });
      expect((await serviceInsert(r)).ok, `${kind} (servern)`).toBe(true);
    }
    // En giltig frånvaro före mötet spärrar startdatumet som förut (cases_start_date_no_show_guard): ärendet startar inte på mötet.
    const blocked = await asUser(db, null, async (tx) => {
      await tx.exec(ins(row("u-erik", { meetingAt: "2027-02-01T14:00", kind: "giltig", reason: "Kan inte komma." })));
      return attempt(tx, `update public.cases set status = 'active', start_date = '2027-02-01' where id = '${CASE}'`);
    }, { role: "service_role", before: prepare(future) });
    expect(blocked).toMatchObject({ ok: false, code: "23514" });
  });

  it("ett möte en gång: en andra registrering nekas (unikt index) – också för servern och i minnet", async () => {
    const got = await asWith("u-erik", null, async (tx) => ({
      first: await attempt(tx, ins(row("u-erik")), [], { keep: true }),
      again: await attempt(tx, ins(row("u-erik", { id: "fmns-t-igen", kind: "giltig", reason: "Ändrat sig." }))),
    }));
    expect(got.first.ok).toBe(true);
    expect(got.again).toMatchObject({ ok: false, code: "23505" });
    // EXTRA:s registrering finns redan: servern nekas också.
    expect(await asUser(db, null, (tx) => attempt(tx, ins(row("u-sara"))), { role: "service_role" })).toMatchObject({ ok: false, code: "23505" });
    const s = memStore();
    await new MemoryRepo<Tables>(s, actorOf(findPersona("u-erik")), POLICIES).table("first_meeting_no_shows").insert(row("u-erik"));
    await expect(new MemoryRepo<Tables>(s, actorOf(findPersona("u-sara")), POLICIES).table("first_meeting_no_shows").insert(row("u-sara"))).rejects.toBeInstanceOf(UniqueError);
  });

  it("append-only för inloggade: ingen ändrar, raderar eller tömmer tabellen – service role ändrar aldrig men raderar (gallring), ingen truncate", async () => {
    for (const key of ["u-erik", "u-sara", "u-robin", "k-omar", "u-lars"]) {
      const got = await asPersona(findPersona(key), async (tx) => ({
        upd: await attempt(tx, "update public.first_meeting_no_shows set kind = 'giltig', reason = 'x' where id = 'fmns-x-0043'"),
        del: await attempt(tx, "delete from public.first_meeting_no_shows where id = 'fmns-x-0043'"),
        trunc: await attempt(tx, "truncate public.first_meeting_no_shows"),
      }));
      expect([allowed(got.upd), allowed(got.del), allowed(got.trunc)], key).toEqual([false, false, false]);
    }
    const service = (sql: string) => asUser(db, null, (tx) => attempt(tx, sql), { role: "service_role" });
    expect(await service("update public.first_meeting_no_shows set reason = 'x' where id = 'fmns-x-0043'")).toMatchObject({ ok: false, code: "42501" });
    expect(await service("delete from public.first_meeting_no_shows where id = 'fmns-x-0043'")).toEqual({ ok: true, rows: 1 });
    expect(await service("truncate public.first_meeting_no_shows")).toMatchObject({ ok: false, code: "42501" });
    const grants = await db.query<{ grantee: string; p: string }>(
      "select grantee, string_agg(privilege_type, ',' order by privilege_type) as p from information_schema.role_table_grants where table_schema = 'public' and table_name = 'first_meeting_no_shows' and grantee in ('authenticated', 'service_role', 'anon') group by grantee order by grantee",
    );
    expect(grants.rows).toEqual([{ grantee: "authenticated", p: "INSERT,SELECT" }, { grantee: "service_role", p: "DELETE,INSERT,SELECT" }]);
    // Minnet: systemet ändrar inte (guard) men tar bort; den inloggade gör ingetdera.
    const s = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    expect(await memOk(system(s).update("fmns-x-0043", { reason: "x" }))).toBe(false);
    expect(await memOk(new MemoryRepo<Tables>(s, actorOf(findPersona("u-erik")), POLICIES).table("first_meeting_no_shows").remove("fmns-x-0043"))).toBe(false);
    expect(await memOk(system(s).remove("fmns-x-0043"))).toBe(true);
    expect(s.rows("first_meeting_no_shows")).toEqual([]);
  });

  it("felmeddelandena säger ingenting om ärendet till den som inte arbetar i det: ett och samma nekande (42501) oavsett ärende, möte och läge", async () => {
    // Ärendet som det är (bekräftat, mötet har varit), fel möte, ett pågående ärende och ett ärende som inte finns: kommunen,
    // ekonomen, chefen och admin får samma svar – annars kunde felkoden eller texten avslöja läget och mötets tid.
    const targets: [string, Partial<Row>][] = [
      ["rätt möte", {}], ["fel möte", { meetingAt: "2027-01-28T14:00" }], ["framtida möte", { meetingAt: "2027-03-01T10:00" }],
      ["pågående ärende", { caseId: "case-270041" }], ["finns inte", { caseId: "case-finns-inte" }],
    ];
    for (const key of ["k-maria", "k-omar", "u-lars", "u-karin", "u-robin"]) {
      const by = findPersona(key).actor.userId;
      const got = await asWith(key, null, async (tx) => {
        const out: Attempt[] = [];
        for (const [label, patch] of targets) out.push(await attempt(tx, ins(row(by, { id: `fmns-o-${label.replace(/\s/g, "-")}`, ...patch }))));
        return out;
      });
      for (const [i, [label]] of targets.entries()) {
        expect(got[i], `${key} ${label}`).toEqual({ ok: false, code: "42501", message: "Du kan inte registrera det i det här ärendet" });
        expect(memInsert(key, row(by, targets[i][1])), `${key} ${label} (minnet)`).toBe(false);
      }
    }
    // Den som arbetar i ärendet får som förut veta vad som inte stämmer.
    const erik = await asWith("u-erik", null, (tx) => attempt(tx, ins(row("u-erik", { meetingAt: "2027-01-28T14:00" }))));
    expect(erik).toMatchObject({ ok: false, code: "23514", message: "Mötet ska vara ärendets första möte" });
  });

  it("startdatumet sätts inte så länge det nuvarande första mötet är registrerat – för inloggade, för servern och med Ändra startdatum", async () => {
    // EXTRA:s registrering för fredag 29 januari kl. 14.00 finns (ingen truncate här) och är ärendets första möte.
    const upd = (day: string) => `update public.cases set status = 'active', start_date = '${day}' where id = '${CASE}'`;
    /** Det nya mötet samma dag kl. 16.00 (deltagaren kom), som postgres före satsen. */
    const REBOOK = `update public.cases set first_meeting_at = '2027-01-29 16:00+01' where id = '${CASE}'`;
    const erikRoles = new Set(data.memberships.filter((m) => m.userId === "u-erik").map((m) => m.role));
    const asErik = <T,>(prep: readonly string[], fn: (tx: Tx) => Promise<T>) => asUser(db, authOf("u-erik"), fn, {
      before: async (tx) => {
        for (const sql of prep) await tx.exec(sql);
        if (erikRoles.size > 1) await chooseRole("u-erik", "coach")(tx);
      },
    });
    const asService = <T,>(prep: readonly string[], fn: (tx: Tx) => Promise<T>) =>
      asUser(db, null, fn, { role: "service_role", before: async (tx) => { for (const sql of prep) await tx.exec(sql); } });
    const memUpdate = async (key: string | null, day: string, firstMeetingAt = MEETING) => {
      const s = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
      s.clock = () => at;
      s.updateRow("cases", CASE, { firstMeetingAt });
      const repo = key ? new MemoryRepo<Tables>(s, actorOf(findPersona(key)), POLICIES) : new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true });
      return memOk(repo.table("cases").update(CASE, { status: "active", startDate: day }));
    };
    // Det registrerade mötet är ärendets första möte: inget startdatum, vilken dag det än är.
    for (const day of ["2027-01-29", "2027-02-01"]) {
      const pg = await asErik([], (tx) => attempt(tx, upd(day)));
      const service = await asService([], (tx) => attempt(tx, upd(day)));
      expect({ pg: allowed(pg), service: allowed(service), mem: await memUpdate("u-erik", day), sys: await memUpdate(null, day) }, day).toEqual({ pg: false, service: false, mem: false, sys: false });
      expect([pg, service].map((x) => (x.ok ? null : x.code)), day).toEqual(["23514", "23514"]);
    }
    // Nytt första möte senare samma dag: insatsen kan starta samma dag – för coachen, servern och i minnet.
    const pg = await asErik([REBOOK], (tx) => attempt(tx, upd("2027-01-29")));
    const service = await asService([REBOOK], (tx) => attempt(tx, upd("2027-01-29")));
    expect({ pg: allowed(pg), service: allowed(service), mem: await memUpdate("u-erik", "2027-01-29", "2027-01-29T16:00"), sys: await memUpdate(null, "2027-01-29", "2027-01-29T16:00") })
      .toEqual({ pg: true, service: true, mem: true, sys: true });
    // Andra ändringar i ärendet påverkas inte (startdatumet ändras inte).
    expect(await asService([], (tx) => attempt(tx, `update public.cases set phase = 2 where id = '${CASE}'`))).toEqual({ ok: true, rows: 1 });
    // Kommunen och ekonomen nekas av spärren från 0038 (cases_start_date_guard körs först) – aldrig med registreringens regel.
    for (const key of ["k-omar", "u-lars"]) {
      const got = await asPersona(findPersona(key), (tx) => attempt(tx, `update public.cases set start_date = '2027-01-29' where id = '${CASE}'`));
      expect(got.ok ? null : got.message, key).not.toMatch(/deltagaren kom inte/i);
    }
    // Ändra startdatum (mm.apply_case_start_change ändrar startdatumet): insatsen startade 29 januari på mötet kl. 16.00. Är
    // ärendets första möte mötet kl. 14.00 som deltagaren inte kom till nekas ändringen av triggern på ärendet – annars går den.
    const STARTED = [`update public.cases set first_meeting_at = '2027-01-29 16:00+01', status = 'active', start_date = '2027-01-29' where id = '${CASE}'`];
    const MISSED = [...STARTED, `update public.cases set first_meeting_at = '2027-01-29 14:00+01' where id = '${CASE}'`];
    const change = (id: string): Tables["case_start_changes"] => ({
      id, contractId: "c-bot", caseId: CASE, fromDate: "2027-01-29", toDate: "2027-02-02", changedBy: "u-erik", changedAt: at, noteId: `note-${id}`, seq: 1,
    });
    const note = (x: Tables["case_start_changes"]): Tables["case_notes"] => ({
      id: x.noteId, contractId: "c-bot", caseId: CASE, authorId: "u-erik", occurredOn: "2027-02-01", kind: "other", audience: "team",
      body: "Ändrat startdatum: motivering.", createdAt: at, updatedAt: null, removedAt: null, removedBy: null,
    });
    const pgChange = (x: Tables["case_start_changes"], prep: readonly string[]) =>
      asErik([...prep, insertSql("case_notes", note(x) as unknown as Record<string, unknown>)], (tx) => attempt(tx, insertSql("case_start_changes", x as unknown as Record<string, unknown>)));
    const memChange = (x: Tables["case_start_changes"], firstMeetingAt: string) => {
      const s = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
      s.clock = () => at;
      s.updateRow("cases", CASE, { firstMeetingAt, status: "active", startDate: "2027-01-29" });
      s.insertRow("case_notes", note(x));
      return canWriteRow("case_start_changes", x, actorOf(findPersona("u-erik")), s.raw());
    };
    const bad = await pgChange(change("csc-fmns-1"), MISSED);
    expect({ pg: bad.ok ? null : bad.code, mem: memChange(change("csc-fmns-1"), MEETING) }).toEqual({ pg: "23514", mem: false });
    const good = await pgChange(change("csc-fmns-2"), STARTED);
    expect({ pg: allowed(good), mem: memChange(change("csc-fmns-2"), "2027-01-29T16:00") }).toEqual({ pg: true, mem: true });
  });

  it("migrationen tål att köras igen och ändrar då ingenting", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/0040_uteblivet_forsta_mote.sql`, "utf8");
    let res: { before: number; after: number; policies: number; triggers: number; checks: number } | null = null;
    await db.transaction(async (tx) => {
      const count = async () => (await tx.query<{ n: number }>("select count(*)::int as n from public.first_meeting_no_shows")).rows[0].n;
      const before = await count();
      await tx.exec(sql);
      await tx.exec(sql);
      const after = await count();
      const policies = (await tx.query<{ n: number }>("select count(*)::int as n from pg_policies where tablename = 'first_meeting_no_shows'")).rows[0].n;
      const triggers = (await tx.query<{ n: number }>(
        "select count(*)::int as n from pg_trigger where tgname in ('first_meeting_no_shows_check', 'first_meeting_no_shows_append_only', 'cases_start_date_no_show_guard')",
      )).rows[0].n;
      const checks = (await tx.query<{ n: number }>(
        "select count(*)::int as n from pg_constraint where conrelid = 'public.first_meeting_no_shows'::regclass and contype = 'c'",
      )).rows[0].n;
      res = { before, after, policies, triggers, checks };
      await tx.rollback();
    });
    expect(res).toEqual({ before: 1, after: 1, policies: 2, triggers: 3, checks: 2 });
  });
});

describe("starta insatsen före det bokade första mötet (Karims beslut 2026-11-09): inga nya regler i databasen – samma svar i RLS, triggrarna och policy.ts", () => {
  // BOT-27-0042 (huvudcoach Mats, handläggare Ahmed): bekräftat, första mötet tisdag 2 februari kl. 14.00 och orderbekräftelsen
  // rep-16614 levererad. Deltagaren kom måndag 1 februari: hanteraren arenden.caseStart startar insatsen och flyttar första mötet
  // i en och samma ändring av ärendet, och kommunen får en ny version av orderbekräftelsen. Inga nya regler behövs för det
  // (ändringen skrivs med ett villkor på statusen – läsrätten på cases.status kommer med 0041, se villkorade-andringar.test.ts) –
  // testerna visar att varje skrivning går för coach, samordnare och avtalsansvarig, och nekas för alla andra.
  const CASE = "case-270042";
  const at = "2027-02-01T09:12";
  const PATCH: Partial<Case> = {
    status: "active", startDate: "2027-02-01", firstMeetingAt: "2027-02-01T14:00", plannedStart: "2027-02-01", plannedEnd: "2027-03-12", plannedWeeks: 6, orderValueWeeks: 6,
    meetingDay: 0, meetingTime: "14:00", phase: 1, phaseSince: "2027-02-01",
  };
  const START = `update public.cases set status = 'active', start_date = '2027-02-01', first_meeting_at = '2027-02-01 14:00+01', planned_start = '2027-02-01',
    planned_end = '2027-03-12', planned_weeks = 6, order_value_weeks = 6, meeting_day = 0, meeting_time = '14:00', phase = 1, phase_since = '2027-02-01' where id = '${CASE}'`;
  const memStore = () => {
    const s = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    s.clock = () => at;
    return s;
  };
  const memOk = (p: Promise<unknown>) => p.then(() => true, () => false);
  const repoFor = (s: MemoryStore<Tables>, key: string) => new MemoryRepo<Tables>(s, actorOf(findPersona(key)), POLICIES);
  const pgWrite = async (key: string, sql: string, prep: readonly string[] = []) => {
    const p = findPersona(key);
    const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
    return asUser(db, authOf(p.actor.userId), (tx) => attempt(tx, sql), {
      before: async (tx) => {
        for (const x of prep) await tx.exec(x);
        if (roles.size > 1) await chooseRole(p.actor.userId, p.actor.role)(tx);
      },
    });
  };
  const WRITERS = ["u-mats", "u-amira", "u-sara", "u-johan"];
  const REFUSED = ["k-ahmed", "k-maria", "u-lars", "u-karin", "u-robin", SUPERVISOR];
  beforeEach(async () => {
    await db.exec("set timezone to 'Europe/Stockholm'");
    await db.query(`update public.app_settings set value = to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') where key = 'clock_real_epoch'`);
  });

  it("testdatat: BOT-27-0042 är bekräftat med första mötet tisdag 2 februari och en levererad orderbekräftelse", () => {
    expect(data.cases.find((c) => c.id === CASE)).toMatchObject({ status: "confirmed", firstMeetingAt: "2027-02-02T14:00", leadCoachId: "u-mats", referrerId: "k-ahmed", referredAt: "2027-01-27T14:00" });
    expect(data.reports.filter((r) => r.caseId === CASE && r.kind === "order_confirmation").map((r) => [r.id, r.status, r.version])).toEqual([["rep-16614", "delivered", 1]]);
  });

  it("ärendet: starten och det flyttade mötet i en enda ändring – coach, samordnare och avtalsansvarig; aldrig kommunen, ekonomen, chefen, admin eller den vilande rollen handledare", async () => {
    for (const key of WRITERS) {
      const pg = await pgWrite(key, START);
      expect({ pg: pg.ok ? pg.rows : pg.code, mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, PATCH)) }, key).toEqual({ pg: 1, mem: true });
    }
    for (const key of REFUSED) {
      const pg = await pgWrite(key, START);
      expect({ pg: allowed(pg), mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, PATCH)) }, key).toEqual({ pg: false, mem: false });
    }
    // Raden efter ändringen är den hanteraren skrev – läst av coachen via vyn (Stockholms tid).
    const after = await asUser(db, authOf("u-mats"), async (tx) => {
      await tx.exec(START);
      return (await tx.query<Record<string, unknown>>(
        `select status, start_date::text as start_date, to_char(first_meeting_at at time zone 'Europe/Stockholm', 'YYYY-MM-DD"T"HH24:MI') as first_meeting_at,
                planned_start::text as planned_start, planned_end::text as planned_end from public.cases_public where id = '${CASE}'`,
      )).rows[0];
    });
    expect(after).toEqual({ status: "active", start_date: "2027-02-01", first_meeting_at: "2027-02-01T14:00", planned_start: "2027-02-01", planned_end: "2027-03-12" });
  });

  it("det flyttade mötet får inte vara ett möte som deltagaren enligt en registrering inte kom till – för inloggade, servern och i minnet (triggern från 0040)", async () => {
    // Registreringen för måndag 1 februari kl. 14.00 läggs in som postgres (mötet var då ärendets första möte), och mötet bokas om
    // till tisdag igen. Flyttas mötet tillbaka till den registrerade tiden med starten nekas hela ändringen (23514).
    const noShow: Tables["first_meeting_no_shows"] = {
      id: "fmns-t-0042", caseId: CASE, contractId: "c-bot", meetingAt: "2027-02-01T14:00", kind: "uteblev", reason: null, registeredBy: "u-mats", registeredAt: at,
    };
    const prep = [
      `update public.cases set start_date = null where id = '${CASE}'`,
      `alter table public.first_meeting_no_shows disable trigger first_meeting_no_shows_check`,
      insertSql("first_meeting_no_shows", noShow as unknown as Record<string, unknown>),
      `alter table public.first_meeting_no_shows enable trigger first_meeting_no_shows_check`,
    ];
    const mem = (key: string | null, patch: Partial<Case>) => {
      const s = memStore();
      s.updateRow("cases", CASE, { startDate: null });
      s.insertRow("first_meeting_no_shows", noShow);
      const repo = key ? repoFor(s, key) : new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true });
      return memOk(repo.table("cases").update(CASE, patch));
    };
    const pg = await pgWrite("u-mats", START, prep);
    const service = await asUser(db, null, (tx) => attempt(tx, START), { role: "service_role", before: async (tx) => { for (const x of prep) await tx.exec(x); } });
    expect({ pg: pg.ok ? null : pg.code, service: service.ok ? null : service.code, mem: await mem("u-mats", PATCH), sys: await mem(null, PATCH) })
      .toEqual({ pg: "23514", service: "23514", mem: false, sys: false });
    // Ett senare klockslag samma dag går (deltagaren kom senare samma dag).
    const LATER = START.replace("2027-02-01 14:00+01", "2027-02-01 16:00+01");
    const ok = await pgWrite("u-mats", LATER, prep);
    expect({ pg: allowed(ok), mem: await mem("u-mats", { ...PATCH, firstMeetingAt: "2027-02-01T16:00" }) }).toEqual({ pg: true, mem: true });
  });

  it("orderbekräftelsen: den nya versionen skapas och den gamla märks ersatt av den som arbetar i ärendet – aldrig av kommunen eller ekonomen", async () => {
    const prev = data.reports.find((r) => r.id === "rep-16614")!;
    const next: Tables["reports"] = {
      ...prev, id: "rep-t-0042-v2", version: 2, previousId: prev.id, periodStart: "2027-02-01", periodEnd: "2027-02-01", approvedAt: at, deliveredAt: at, snapshot: null,
      superseded: false, supersededAt: null, supersededBy: null,
    };
    const insert = insertSql("reports", next as unknown as Record<string, unknown>);
    const supersede = `update public.reports set superseded = true, superseded_at = '2027-02-01 09:12+01', superseded_by = '${next.id}' where id = '${prev.id}'`;
    const memInsert = (key: string, by: string) => canWriteRow("reports", { ...next, approvedBy: by }, actorOf(findPersona(key)), memStore().raw());
    const memSupersede = (key: string) => {
      const s = memStore();
      s.insertRow("reports", next);
      return memOk(repoFor(s, key).table("reports").update(prev.id, { superseded: true, supersededAt: at, supersededBy: next.id }));
    };
    for (const key of WRITERS) {
      const by = findPersona(key).actor.userId;
      const sql = insertSql("reports", { ...next, approvedBy: by } as unknown as Record<string, unknown>);
      expect({ pg: allowed(await pgWrite(key, sql)), mem: memInsert(key, by) }, `${key} ny version`).toEqual({ pg: true, mem: true });
      const upd = await pgWrite(key, supersede, [insert]);
      expect({ pg: upd.ok ? upd.rows : upd.code, mem: await memSupersede(key) }, `${key} ersatt`).toEqual({ pg: 1, mem: true });
    }
    for (const key of ["k-ahmed", "k-maria", "u-lars", SUPERVISOR]) {
      const by = findPersona(key).actor.userId;
      const sql = insertSql("reports", { ...next, approvedBy: by } as unknown as Record<string, unknown>);
      expect({ pg: allowed(await pgWrite(key, sql)), mem: memInsert(key, by) }, `${key} ny version`).toEqual({ pg: false, mem: false });
      expect({ pg: allowed(await pgWrite(key, supersede, [insert])), mem: await memSupersede(key) }, `${key} ersatt`).toEqual({ pg: false, mem: false });
    }
  });

  it("tillfällena och statushistoriken skrivs av samma roller som förut", async () => {
    const act: Tables["activities"] = { id: "a-t-0042", caseId: CASE, kind: "möte", startsAt: "2027-02-01T14:00", durationMin: 60, location: "Miljonbemanning Alby", note: "", groupActivityId: null, inviteSource: "manual" };
    const hist = (by: string): Tables["case_status_history"] => ({
      id: `csh-t-0042-${by}`, caseId: CASE, fromStatus: "confirmed", toStatus: "active", fromCoach: null, toCoach: "u-mats", reason: "Insatsen startad", customerNotifiedAt: null, changedBy: by, changedAt: at,
    });
    // Tillfällen: den som arbetar i ärendet. Statushistoriken följer rätten att ändra ärendet (caseWriteById) – handläggaren som
    // beställde skriver raden när beställningen skapas, som förut; en annan handläggare och ekonomen (som inte ser personen) gör det inte.
    for (const [key, activity, history] of [["u-mats", true, true], ["u-amira", true, true], ["u-sara", true, true], ["k-ahmed", false, true], ["k-maria", false, false], ["u-karin", false, false]] as const) {
      const by = findPersona(key).actor.userId;
      const rawNow = memStore().raw();
      expect({ pg: allowed(await pgWrite(key, insertSql("activities", act as unknown as Record<string, unknown>))), mem: canWriteRow("activities", act, actorOf(findPersona(key)), rawNow) }, `${key} tillfälle`)
        .toEqual({ pg: activity, mem: activity });
      expect({
        pg: allowed(await pgWrite(key, insertSql("case_status_history", hist(by) as unknown as Record<string, unknown>))),
        mem: canWriteRow("case_status_history", hist(by), actorOf(findPersona(key)), rawNow),
      }, `${key} historik`).toEqual({ pg: history, mem: history });
    }
  });
});

describe("intagsansvarig tar emot nya beställningar (0041): samma regler i RLS, triggrarna och policy.ts", () => {
  // Karims beslut 2026-11-09: avtalets intagsansvarige (contracts.intake_coach_id – Amira i testdatat) tar emot nya beställningar
  // utan samordnarens OK. BOT-27-0050 (Marias mejlavrop em-101) väntar på svar. Hanteraren arenden.caseAccept skriver som den
  // inloggade: ärendet, teamet, statushistoriken och orderbekräftelsen – och som servern: avropsmejlet och notiserna. Varje
  // skrivning prövas här mot databasen och mot policy.ts.
  const CASE = "case-270050";
  const at = "2027-02-01T09:12";
  const PATCH: Partial<Case> = {
    status: "confirmed", confirmedAt: at, leadCoachId: "u-amira", plannedStart: "2027-02-08", firstMeetingAt: "2027-02-08T10:00", primaryAreaCode: "G", secondaryAreaCode: null,
    orderPeriodMonths: 6, plannedEnd: "2027-08-07", plannedWeeks: 26, orderValueWeeks: 26,
  };
  const ACCEPT = `update public.cases set status = 'confirmed', confirmed_at = '2027-02-01 09:12+01', lead_coach_id = 'u-amira', planned_start = '2027-02-08',
    first_meeting_at = '2027-02-08 10:00+01', primary_area_code = 'G', secondary_area_code = null, order_period_months = 6, planned_end = '2027-08-07', planned_weeks = 26,
    order_value_weeks = 26 where id = '${CASE}'`;
  const DECLINE = `update public.cases set status = 'declined', decline_reason = 'Fullt just nu', declined_at = '2027-02-01 09:12+01' where id = '${CASE}'`;
  const memStore = () => {
    const s = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    s.clock = () => at;
    return s;
  };
  const memOk = (p: Promise<unknown>) => p.then(() => true, () => false);
  const repoFor = (s: MemoryStore<Tables>, key: string) => new MemoryRepo<Tables>(s, actorOf(findPersona(key)), POLICIES);
  const systemRepo = (s: MemoryStore<Tables>) => new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true });
  const before = (key: string, prep: readonly string[] = []) => {
    const p = findPersona(key);
    const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
    return async (tx: Tx) => {
      for (const x of prep) await tx.exec(x);
      if (roles.size > 1) await chooseRole(p.actor.userId, p.actor.role)(tx);
    };
  };
  const pgWrite = (key: string, sql: string, prep: readonly string[] = []) =>
    asUser(db, authOf(findPersona(key).actor.userId), (tx) => attempt(tx, sql), { before: before(key, prep) });
  const service = (sql: string, prep: readonly string[] = []) =>
    asUser(db, null, (tx) => attempt(tx, sql), { role: "service_role", before: async (tx) => { for (const x of prep) await tx.exec(x); } });
  const sql = (t: TableName, row: object) => insertSql(t, row as Record<string, unknown>);
  const code = (a: Attempt) => (a.ok ? a.rows : a.code);
  /** Coacher som inte är intagsansvariga. */
  const OTHER_COACHES = ["u-erik", "u-mats"];
  /** Rollerna som aldrig tar emot eller avböjer: kommunen (också handläggaren som beställde), ekonomen, chefen, admin och den vilande rollen handledare. */
  const NEVER = ["k-maria", "k-ahmed", "u-lars", "u-karin", "u-robin", SUPERVISOR];
  beforeEach(async () => {
    await db.exec("set timezone to 'Europe/Stockholm'");
    await db.query(`update public.app_settings set value = to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') where key = 'clock_real_epoch'`);
  });

  it("testdatat: Amira är intagsansvarig i Botkyrkaavtalet – i minnet och i databasen – och BOT-27-0050 väntar på svar", async () => {
    expect(data.contracts.map((c) => [c.id, c.intakeCoachId])).toEqual([["c-bot", "u-amira"], ["c-ny", null]]);
    expect(data.memberships.some((m) => m.userId === "u-amira" && m.contractId === "c-bot" && m.role === "coach")).toBe(true);
    const pg = (await db.query<{ id: string; intake_coach_id: string | null }>("select id, intake_coach_id from public.contracts order by id")).rows;
    expect(pg).toEqual([{ id: "c-bot", intake_coach_id: "u-amira" }, { id: "c-ny", intake_coach_id: null }]);
    expect(data.cases.find((c) => c.id === CASE)).toMatchObject({ status: "acknowledged", referrerId: "k-maria", contractId: "c-bot", primaryAreaCode: "J" });
    expect(data.inbound_emails.filter((e) => e.caseId === CASE).map((e) => [e.id, e.status])).toEqual([["em-101", "acknowledged"]]);
  });

  it("ta emot: avtalets intagsansvarige, samordnaren och avtalsansvarig – aldrig en annan coach, kommunen, ekonomen, chefen, admin eller handledaren", async () => {
    for (const key of ["u-amira", "u-sara", "u-johan"]) {
      const pg = await pgWrite(key, ACCEPT);
      expect({ pg: code(pg), mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, PATCH)) }, key).toEqual({ pg: 1, mem: true });
    }
    // En annan coach har samma åtkomst till ärendet som förut (alla coacher arbetar i alla ärenden) – men tar inte emot det:
    // triggern cases_accept_guard svarar 42501. Det gäller också den som försöker hoppa över bekräftelsen.
    for (const key of OTHER_COACHES) {
      for (const status of ["confirmed", "active", "paused"] as const) {
        const pg = await pgWrite(key, ACCEPT.replace("status = 'confirmed'", `status = '${status}'`));
        expect({ pg: code(pg), mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, { ...PATCH, status })) }, `${key} ${status}`).toEqual({ pg: "42501", mem: false });
      }
    }
    for (const key of NEVER) {
      const pg = await pgWrite(key, ACCEPT);
      expect({ pg: allowed(pg), mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, PATCH)) }, key).toEqual({ pg: false, mem: false });
    }
    // Raden efter ändringen är den hanteraren skrev – läst av den intagsansvarige via vyn (Stockholms tid), och kommunens
    // handläggare ser sin beställning som bekräftad.
    const read = `select status, lead_coach_id, planned_start::text as planned_start, planned_end::text as planned_end, primary_area_code,
      to_char(first_meeting_at at time zone 'Europe/Stockholm', 'YYYY-MM-DD"T"HH24:MI') as first_meeting_at from public.cases_public where id = '${CASE}'`;
    const after = await asUser(db, authOf("u-amira"), async (tx) => {
      await tx.exec(ACCEPT);
      return (await tx.query<Record<string, unknown>>(read)).rows[0];
    });
    expect(after).toEqual({ status: "confirmed", lead_coach_id: "u-amira", planned_start: "2027-02-08", planned_end: "2027-08-07", primary_area_code: "G", first_meeting_at: "2027-02-08T10:00" });
  });

  it("utan intagsansvarig är allt som förut: bara samordnaren och avtalsansvarig tar emot – ingen coach", async () => {
    const prep = ["update public.contracts set intake_coach_id = null where id = 'c-bot'"];
    const mem = (key: string) => {
      const s = memStore();
      s.updateRow("contracts", "c-bot", { intakeCoachId: null });
      return memOk(repoFor(s, key).table("cases").update(CASE, PATCH));
    };
    for (const key of ["u-sara", "u-johan"]) expect({ pg: code(await pgWrite(key, ACCEPT, prep)), mem: await mem(key) }, key).toEqual({ pg: 1, mem: true });
    for (const key of ["u-amira", ...OTHER_COACHES]) expect({ pg: code(await pgWrite(key, ACCEPT, prep)), mem: await mem(key) }, key).toEqual({ pg: "42501", mem: false });
    // Byts personen gäller den nya direkt – och den förra tar inte längre emot.
    const swap = ["update public.contracts set intake_coach_id = 'u-erik' where id = 'c-bot'"];
    const memSwap = (key: string) => {
      const s = memStore();
      s.updateRow("contracts", "c-bot", { intakeCoachId: "u-erik" });
      return memOk(repoFor(s, key).table("cases").update(CASE, PATCH));
    };
    expect({ pg: code(await pgWrite("u-erik", ACCEPT, swap)), mem: await memSwap("u-erik") }).toEqual({ pg: 1, mem: true });
    expect({ pg: code(await pgWrite("u-amira", ACCEPT, swap)), mem: await memSwap("u-amira") }).toEqual({ pg: "42501", mem: false });
  });

  it("avböja: bara samordnaren och avtalsansvarig – aldrig den intagsansvarige eller någon annan", async () => {
    const patch: Partial<Case> = { status: "declined", declineReason: "Fullt just nu", declinedAt: at };
    for (const key of ["u-sara", "u-johan"]) {
      expect({ pg: code(await pgWrite(key, DECLINE)), mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, patch)) }, key).toEqual({ pg: 1, mem: true });
    }
    for (const key of ["u-amira", ...OTHER_COACHES]) {
      expect({ pg: code(await pgWrite(key, DECLINE)), mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, patch)) }, key).toEqual({ pg: "42501", mem: false });
    }
    for (const key of NEVER) {
      expect({ pg: allowed(await pgWrite(key, DECLINE)), mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, patch)) }, key).toEqual({ pg: false, mem: false });
    }
  });

  it("övriga ändringar av en väntande beställning prövas som förut – spärren gäller bara statusen", async () => {
    // Coachen (också en som inte är intagsansvarig) arbetar i ärendet: plats och bakgrund ändras, och en beställning som aldrig
    // togs emot kan avslutas – samma svar i databasen och i minnet.
    const cases: [string, string, Partial<Case>][] = [
      ["plats", `update public.cases set location = 'Miljonbemanning Alby' where id = '${CASE}'`, { location: "Miljonbemanning Alby" }],
      ["avslut", `update public.cases set status = 'closed', closed_at = '2027-02-01 09:12+01', end_date = '2027-02-01', end_reason = 'avbrott' where id = '${CASE}'`,
        { status: "closed", closedAt: at, endDate: "2027-02-01", endReason: "avbrott" as never }],
    ];
    for (const key of ["u-erik", "u-amira", "u-sara"]) {
      for (const [label, stmt, patch] of cases) {
        const pg = await pgWrite(key, stmt);
        expect({ pg: pg.ok ? pg.rows : pg.message, mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, patch)) }, `${key} ${label}`).toEqual({ pg: 1, mem: true });
      }
    }
    // Servern (service role) rörs inte av spärren – och i minnet gäller den inte systemet.
    expect({ pg: code(await service(ACCEPT)), mem: await memOk(systemRepo(memStore()).table("cases").update(CASE, PATCH)) }).toEqual({ pg: 1, mem: true });
  });

  it("allt hanteraren skriver som den intagsansvarige går igenom: ärendet, teamet, statushistoriken och orderbekräftelsen", async () => {
    const team: Tables["case_team"] = { id: `${CASE}:u-amira`, caseId: CASE, userId: "u-amira", role: "lead_coach" };
    const hist = (by: string): Tables["case_status_history"] => ({
      id: `csh-t-0050-${by}`, caseId: CASE, fromStatus: "acknowledged", toStatus: "confirmed", fromCoach: null, toCoach: "u-amira", reason: "Avrop accepterat", customerNotifiedAt: null, changedBy: by, changedAt: at,
    });
    const template = data.reports.find((r) => r.id === "rep-16614")!;
    const rep = (by: string): Tables["reports"] => ({
      ...template, id: `rep-t-0050-${by}`, caseId: CASE, version: 1, previousId: null, periodStart: "2027-02-01", periodEnd: "2027-02-01", status: "delivered", dueAt: "2027-02-02T08:41",
      approvedBy: by, approvedAt: at, deliveredAt: at, deliveredTo: ["k-maria"], snapshot: null, superseded: false, supersededAt: null, supersededBy: null,
    });
    const run = async (key: string) => {
      const by = findPersona(key).actor.userId;
      const steps = [ACCEPT, `delete from public.case_team where case_id = '${CASE}'`, sql("case_team", team), sql("case_status_history", hist(by)), sql("reports", rep(by))];
      const pg = await asUser(db, authOf(by), async (tx) => {
        const out: (number | string)[] = [];
        for (const s of steps) out.push(code(await attempt(tx, s, [], { keep: true })));
        return out;
      }, { before: before(key) });
      const s = memStore();
      const repo = repoFor(s, key);
      const mem = [
        await memOk(repo.table("cases").update(CASE, PATCH)),
        await memOk((async () => { for (const t of await repo.table("case_team").list({ caseId: CASE })) await repo.table("case_team").remove(t.id); })()),
        await memOk(repo.table("case_team").insert(team)),
        await memOk(repo.table("case_status_history").insert(hist(by))),
        await memOk(repo.table("reports").insert(rep(by))),
      ];
      return { pg, mem };
    };
    // Ärendet har inget team före accept: borttagningen berör inga rader (0) och är inget fel.
    expect(await run("u-amira")).toEqual({ pg: [1, 0, 1, 1, 1], mem: [true, true, true, true, true] });
    expect(await run("u-sara")).toEqual({ pg: [1, 0, 1, 1, 1], mem: [true, true, true, true, true] });
    // En annan coach: ärendet tas inte emot (42501). Det är hanterarens första skrivning – resten görs aldrig.
    const other = await run("u-erik");
    expect({ pg: other.pg[0], mem: other.mem[0] }).toEqual({ pg: "42501", mem: false });
  });

  it("avropsinkorgens mejl läser och ändrar coachen aldrig – inte heller den intagsansvarige; bokföringen gör servern", async () => {
    const upd = `update public.inbound_emails set status = 'accepted', handled_by = 'u-amira', handled_at = '2027-02-01 09:12+01' where case_id = '${CASE}'`;
    for (const key of ["u-amira", "u-erik"]) {
      const pg = await asUser(db, authOf(key), async (tx) => ({
        seen: (await tx.query<{ n: number }>("select count(*)::int as n from public.inbound_emails")).rows[0].n,
        update: code(await attempt(tx, upd)),
      }));
      const s = memStore();
      const repo = repoFor(s, key);
      const mem = { seen: await repo.table("inbound_emails").count(), update: (await memOk(repo.table("inbound_emails").update("em-101", { status: "accepted", handledBy: "u-amira", handledAt: at }))) ? 1 : 0 };
      expect({ pg, mem }, key).toEqual({ pg: { seen: 0, update: 0 }, mem: { seen: 0, update: 0 } });
    }
    // Samordnaren som förut, och servern åt den intagsansvarige.
    expect({ pg: code(await pgWrite("u-sara", upd)), mem: await memOk(repoFor(memStore(), "u-sara").table("inbound_emails").update("em-101", { status: "accepted", handledBy: "u-sara", handledAt: at })) })
      .toEqual({ pg: 1, mem: true });
    expect({ pg: code(await service(upd)), mem: await memOk(systemRepo(memStore()).table("inbound_emails").update("em-101", { status: "accepted", handledBy: "u-amira", handledAt: at })) })
      .toEqual({ pg: 1, mem: true });
  });

  it("notiserna skrivs bara av servern och läses bara av mottagaren: Ny beställning att ta emot och Ny deltagare mottagen", async () => {
    const notice = (id: string, recipientId: string, kind: Tables["user_notifications"]["kind"]): Tables["user_notifications"] => ({
      id, recipientId, kind, caseId: CASE, createdAt: at, channels: ["app"], title: kind === "new_order" ? "Ny beställning att ta emot – BOT-27-0050" : "Ny deltagare mottagen – BOT-27-0050",
      body: "Text utan personuppgifter", emailBody: "",
    });
    const toCoach = notice("un-t-new", "u-amira", "new_order");
    const toSara = notice("un-t-rec", "u-sara", "case_received");
    // Ingen inloggad skriver en notis – inte den som tar emot beställningen, inte samordnaren, inte admin.
    for (const key of ["u-amira", "u-sara", "u-robin", "k-maria"]) {
      for (const n of [toCoach, toSara]) {
        expect({ pg: allowed(await pgWrite(key, sql("user_notifications", n))), mem: canWriteRow("user_notifications", n, actorOf(findPersona(key)), memStore().raw()) }, `${key} ${n.kind}`)
          .toEqual({ pg: false, mem: false });
      }
    }
    for (const n of [toCoach, toSara]) expect(code(await service(sql("user_notifications", n))), n.kind).toBe(1);
    // Läsning: bara mottagaren ser sin notis.
    const prep = [sql("user_notifications", toCoach), sql("user_notifications", toSara)];
    for (const key of ["u-amira", "u-erik", "u-sara", "u-johan", "u-karin", "k-maria"]) {
      const p = findPersona(key);
      const pg = await asUser(db, authOf(p.actor.userId), async (tx) =>
        (await tx.query<{ id: string }>("select id from public.user_notifications where id in ('un-t-new', 'un-t-rec') order by id")).rows.map((r) => r.id), { before: before(key, prep) });
      const mem = [toCoach, toSara].filter((n) => canReadRow("user_notifications", n, actorOf(p), memStore().raw())).map((n) => n.id);
      expect({ pg, mem }, key).toEqual({ pg: mem, mem: key === "u-amira" ? ["un-t-new"] : key === "u-sara" ? ["un-t-rec"] : [] });
    }
    // Läsmarkeringen åt en annan användare (beställningen är besvarad) gör bara servern – en kollega märker aldrig någon annans notis.
    const read: Tables["notification_reads"] = { id: "u-amira:un-t-new", userId: "u-amira", notificationKey: "un-t-new", readAt: at };
    expect({ pg: allowed(await pgWrite("u-sara", sql("notification_reads", read), prep)), mem: canWriteRow("notification_reads", read, actorOf(findPersona("u-sara")), memStore().raw()) }).toEqual({ pg: false, mem: false });
    expect({ pg: allowed(await pgWrite("u-amira", sql("notification_reads", read), prep)), mem: canWriteRow("notification_reads", read, actorOf(findPersona("u-amira")), memStore().raw()) }).toEqual({ pg: true, mem: true });
    expect(code(await service(sql("notification_reads", read), prep))).toBe(1);
  });

  it("avtalet: bara systemadministratören utser, byter och tar bort intagsansvarig", async () => {
    const set = (id: string | null) => `update public.contracts set intake_coach_id = ${id ? `'${id}'` : "null"} where id = 'c-bot'`;
    const mem = (key: string, id: string | null) => memOk(repoFor(memStore(), key).table("contracts").update("c-bot", { intakeCoachId: id }));
    for (const id of ["u-erik", null]) {
      expect({ pg: code(await pgWrite("u-robin", set(id))), mem: await mem("u-robin", id) }, `admin ${id}`).toEqual({ pg: 1, mem: true });
      for (const key of ["u-sara", "u-johan", "u-amira", "u-erik", "u-karin", "u-lars", "k-maria", SUPERVISOR]) {
        expect({ pg: allowed(await pgWrite(key, set(id))), mem: await mem(key, id) }, `${key} ${id}`).toEqual({ pg: false, mem: false });
      }
    }
  });

  it("intagsansvarig har rollen coach i avtalet – för alla, också servern och systemet", async () => {
    const set = (contractId: string, id: string) => `update public.contracts set intake_coach_id = '${id}' where id = '${contractId}'`;
    // Samordnaren, ekonomen, chefen, kommunens handläggare och en person som inte finns: ingen av dem har rollen coach i avtalet.
    for (const id of ["u-sara", "u-lars", "u-karin", "k-maria", "u-finns-inte"]) {
      const s = memStore();
      expect({
        admin: code(await pgWrite("u-robin", set("c-bot", id))), service: code(await service(set("c-bot", id))),
        mem: await memOk(repoFor(s, "u-robin").table("contracts").update("c-bot", { intakeCoachId: id })),
        sys: await memOk(systemRepo(s).table("contracts").update("c-bot", { intakeCoachId: id })),
      }, id).toEqual({ admin: "23514", service: "23514", mem: false, sys: false });
    }
    // Rollen coach i ett annat avtal räcker inte: Amira har ingen roll i det andra avtalet (c-ny).
    expect({ service: code(await service(set("c-ny", "u-amira"))), sys: await memOk(systemRepo(memStore()).table("contracts").update("c-ny", { intakeCoachId: "u-amira" })) })
      .toEqual({ service: "23514", sys: false });
    // Ett nytt avtal: med en intagsansvarig utan roll i avtalet nekas raden, utan intagsansvarig går den.
    const ny = data.contracts.find((c) => c.id === "c-ny")!;
    const fresh = (intakeCoachId: string | null): Tables["contracts"] => ({ ...ny, id: "c-t-0041", contractNumber: "000000001", casePrefix: "NYT", intakeCoachId });
    expect({ service: code(await service(sql("contracts", fresh("u-amira")))), sys: await memOk(systemRepo(memStore()).table("contracts").insert(fresh("u-amira"))) }).toEqual({ service: "23514", sys: false });
    expect({ service: code(await service(sql("contracts", fresh(null)))), sys: await memOk(systemRepo(memStore()).table("contracts").insert(fresh(null))) }).toEqual({ service: 1, sys: true });
    // Kolumnen prövas bara när den sätts eller byts: andra ändringar av avtalet går även om medlemskapet har tagits bort utanför
    // appen (appen tömmer då kolumnen – admin.setStaffRoles och admin.setStaffActive).
    const prep = ["delete from public.memberships where user_id = 'u-amira' and contract_id = 'c-bot' and role = 'coach'"];
    const s = memStore();
    for (const m of s.raw().all("memberships").filter((x) => x.userId === "u-amira" && x.role === "coach")) s.removeRow("memberships", m.id);
    expect({ service: code(await service("update public.contracts set name = name || ' ' where id = 'c-bot'", prep)), sys: await memOk(systemRepo(s).table("contracts").update("c-bot", { name: "Botkyrka (nytt namn)" })) })
      .toEqual({ service: 1, sys: true });
    expect({ service: code(await service(set("c-bot", "u-amira"), prep)), sys: await memOk(systemRepo(s).table("contracts").update("c-bot", { intakeCoachId: "u-amira" })) }).toEqual({ service: 1, sys: true });
  });

  it("kommunen läser aldrig vem som är intagsansvarig – Miljonbemanning gör det (vyn contracts_public = project i policy.ts)", async () => {
    const read = async (key: string) => {
      const p = findPersona(key);
      const pg = await asPersona(p, async (tx) => ({
        rows: (await tx.query<{ intake_coach_id: string | null }>("select intake_coach_id from public.contracts_public where id = 'c-bot'")).rows.map((r) => r.intake_coach_id),
        filtered: (await tx.query<{ n: number }>("select count(*)::int as n from public.contracts_public where intake_coach_id = 'u-amira'")).rows[0].n,
      }));
      const repo = new MemoryRepo<Tables>(store, actorOf(p), POLICIES);
      const row = await repo.table("contracts").get("c-bot");
      const mem = { rows: row ? [row.intakeCoachId] : [], filtered: (await repo.table("contracts").list({ intakeCoachId: "u-amira" })).length };
      return { pg, mem };
    };
    for (const key of ["k-maria", "k-ahmed", "k-omar", "k-linda"]) expect(await read(key), key).toEqual({ pg: { rows: [null], filtered: 0 }, mem: { rows: [null], filtered: 0 } });
    for (const key of ["u-amira", "u-erik", "u-sara", "u-johan", "u-karin", "u-lars", "u-robin"]) {
      expect(await read(key), key).toEqual({ pg: { rows: ["u-amira"], filtered: 1 }, mem: { rows: ["u-amira"], filtered: 1 } });
    }
    // Vyn har tabellens kolumner i tabellens ordning – den nya sist.
    const cols = async (name: string) => (await db.query<{ c: string }>(
      "select column_name as c from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position", [name])).rows.map((r) => r.c);
    expect(await cols("contracts_public")).toEqual(await cols("contracts"));
    expect((await cols("contracts")).at(-1)).toBe("intake_coach_id");
  });

  it("mm.is_intake_coach: bara den utsedda, bara i sitt avtal och bara i rollen coach", async () => {
    const ask = (key: string, prep: readonly string[] = []) => asUser(db, authOf(findPersona(key).actor.userId), async (tx) =>
      (await tx.query<{ bot: boolean; ny: boolean }>("select mm.is_intake_coach('c-bot') as bot, mm.is_intake_coach('c-ny') as ny")).rows[0], { before: before(key, prep) });
    expect(await ask("u-amira")).toEqual({ bot: true, ny: false });
    for (const key of ["u-erik", "u-sara", "u-johan", "u-karin", "u-lars", "u-robin", "k-maria"]) expect(await ask(key), key).toEqual({ bot: false, ny: false });
    // Den som också har en annan roll och agerar i den (rollvalet, 0027) är inte intagsansvarig i den rollen – som i policy.ts
    // (isIntakeCoach: a.role === "coach").
    const twoRoles = [
      "insert into public.memberships (id, user_id, contract_id, role) values ('u-amira:c-bot:chef', 'u-amira', 'c-bot', 'chef')",
      "insert into public.role_choices (id, user_id, role, chosen_at) values ('u-amira', 'u-amira', 'chef', '2027-02-01T06:00') on conflict (id) do update set role = excluded.role",
    ];
    expect(await ask("u-amira", twoRoles)).toEqual({ bot: false, ny: false });
    const asChef = await pgWrite("u-amira", ACCEPT, twoRoles);
    const s = memStore();
    const chef = { ...actorOf(findPersona("u-amira")), role: "chef" as const };
    expect({ pg: allowed(asChef), mem: await memOk(new MemoryRepo<Tables>(s, chef, POLICIES).table("cases").update(CASE, PATCH)) }).toEqual({ pg: false, mem: false });
    // Anon kör inte funktionen.
    expect((await asUser(db, null, (tx) => attempt(tx, "select mm.is_intake_coach('c-bot')"))).ok).toBe(false);
  });

  it("en beställning som aldrig togs emot tas aldrig emot i efterhand: avslutad eller avböjd först och sedan pågående går inte – för någon", async () => {
    // Coachen får avsluta en väntande beställning (som förut). Utan spärren kunde hen sedan sätta den som pågående i ett andra
    // steg (granskningen 2026-11-10). Regeln gäller alla inloggade – ingen hanterare gör en sådan ändring.
    const states: [string, string, Partial<Case>][] = [
      ["avslutad", `update public.cases set status = 'closed', closed_at = '2027-02-01 09:12+01', end_date = '2027-02-01', end_reason = 'avbrott_deltagarens_val' where id = '${CASE}'`,
        { status: "closed", closedAt: at, endDate: "2027-02-01", endReason: "avbrott_deltagarens_val" }],
      ["avböjd", DECLINE, { status: "declined", declineReason: "Fullt just nu", declinedAt: at }],
    ];
    for (const [label, prep, from] of states) {
      for (const key of ["u-erik", "u-amira", "u-sara", "u-johan"]) {
        for (const status of ["confirmed", "active", "paused"] as const) {
          const pg = await pgWrite(key, `update public.cases set status = '${status}' where id = '${CASE}'`, [prep]);
          const mem = memStore();
          mem.updateRow("cases", CASE, from);
          expect({ pg: code(pg), mem: await memOk(repoFor(mem, key).table("cases").update(CASE, { status })) }, `${label} ${key} ${status}`).toEqual({ pg: "42501", mem: false });
        }
      }
    }
    // Servern (service role) rörs inte, och i minnet gäller spärren inte systemet.
    const sys = memStore();
    sys.updateRow("cases", CASE, states[0][2]);
    expect({ pg: code(await service(`update public.cases set status = 'active' where id = '${CASE}'`, [states[0][1]])), mem: await memOk(systemRepo(sys).table("cases").update(CASE, { status: "active" })) })
      .toEqual({ pg: 1, mem: true });
  });

  it("tiden för mottagandet (confirmed_at) ändras bara när beställningen tas emot – annars kunde den sättas först och spärren gås runt", async () => {
    const setAt = `update public.cases set confirmed_at = '2027-02-01 09:12+01' where id = '${CASE}'`;
    // I en väntande beställning, utan att ta emot den.
    for (const key of ["u-erik", "u-amira", "u-sara"]) {
      expect({ pg: code(await pgWrite(key, setAt)), mem: await memOk(repoFor(memStore(), key).table("cases").update(CASE, { confirmedAt: at })) }, key).toEqual({ pg: "42501", mem: false });
    }
    // I en beställning som avslutades utan att ha tagits emot (steg två i kringgåendet).
    const closeSql = `update public.cases set status = 'closed', closed_at = '2027-02-01 09:12+01', end_date = '2027-02-01', end_reason = 'avbrott_deltagarens_val' where id = '${CASE}'`;
    const closed = memStore();
    closed.updateRow("cases", CASE, { status: "closed", closedAt: at, endDate: "2027-02-01", endReason: "avbrott_deltagarens_val" });
    expect({ pg: code(await pgWrite("u-erik", setAt, [closeSql])), mem: await memOk(repoFor(closed, "u-erik").table("cases").update(CASE, { confirmedAt: at })) }).toEqual({ pg: "42501", mem: false });
    // I ett bekräftat ärende ändras och töms tiden inte i efterhand – men en ändring som lämnar den som den är går.
    const conf = data.cases.find((c) => c.status === "confirmed" && c.confirmedAt)!;
    for (const [label, stmt, patch] of [
      ["töm", `update public.cases set confirmed_at = null where id = '${conf.id}'`, { confirmedAt: null }],
      ["ändra", `update public.cases set confirmed_at = '2027-02-01 09:12+01' where id = '${conf.id}'`, { confirmedAt: at }],
    ] as const) {
      expect({ pg: code(await pgWrite("u-sara", stmt)), mem: await memOk(repoFor(memStore(), "u-sara").table("cases").update(conf.id, patch)) }, label).toEqual({ pg: "42501", mem: false });
    }
    expect({
      // Samma värde som står i raden (sessionens tidszon är Stockholm) – så som appen skickar värdet i en ändring.
      pg: code(await pgWrite("u-sara", `update public.cases set confirmed_at = '${(conf.confirmedAt as string).replace("T", " ")}', location = 'Miljonbemanning Alby' where id = '${conf.id}'`)),
      mem: await memOk(repoFor(memStore(), "u-sara").table("cases").update(conf.id, { confirmedAt: conf.confirmedAt, location: "Miljonbemanning Alby" })),
    }).toEqual({ pg: 1, mem: true });
    // Mottagandet sätter tiden (samma ändring som tar emot) – prövat ovan med ACCEPT. Servern rörs inte.
    expect(code(await service(setAt))).toBe(1);
  });

  it("avtalet är ärendets avtal före ändringen: den som är intagsansvarig i ett annat avtal kan inte flytta ärendet dit och ta emot det i samma ändring", async () => {
    // Erik får rollen coach i det andra avtalet (c-ny) och blir intagsansvarig där. I Botkyrkaavtalet är han en vanlig coach.
    const prep = [
      "insert into public.memberships (id, user_id, contract_id, role) values ('u-erik:c-ny:coach', 'u-erik', 'c-ny', 'coach')",
      "update public.contracts set intake_coach_id = 'u-erik' where id = 'c-ny'",
    ];
    const elsewhere = await asUser(db, authOf("u-erik"), async (tx) =>
      (await tx.query<{ bot: boolean; ny: boolean }>("select mm.is_intake_coach('c-bot') as bot, mm.is_intake_coach('c-ny') as ny")).rows[0], { before: before("u-erik", prep) });
    expect(elsewhere).toEqual({ bot: false, ny: true });
    const memErik = () => {
      const s = memStore();
      s.insertRow("memberships", { id: "u-erik:c-ny:coach", userId: "u-erik", contractId: "c-ny", role: "coach", customerUnit: null });
      s.updateRow("contracts", "c-ny", { intakeCoachId: "u-erik" });
      return new MemoryRepo<Tables>(s, { ...actorOf(findPersona("u-erik")), contractIds: ["c-bot", "c-ny"] }, POLICIES);
    };
    const MOVE = ACCEPT.replace("status = 'confirmed'", "status = 'confirmed', contract_id = 'c-ny'");
    expect({ pg: code(await pgWrite("u-erik", MOVE, prep)), mem: await memOk(memErik().table("cases").update(CASE, { ...PATCH, contractId: "c-ny" })) }).toEqual({ pg: "42501", mem: false });
    // Utan flytten tar han inte heller emot (han är inte intagsansvarig i ärendets avtal).
    expect({ pg: code(await pgWrite("u-erik", ACCEPT, prep)), mem: await memOk(memErik().table("cases").update(CASE, PATCH)) }).toEqual({ pg: "42501", mem: false });
  });

  it("ärendets avtal ändras aldrig av en inloggad – annars kunde ärendet flyttas till ett avtal där man är intagsansvarig och tas emot där i två steg", async () => {
    // Granskningen, runda 2. Erik får rollen coach i det andra avtalet (c-ny) och blir intagsansvarig där. Steg ett vore att
    // flytta ärendet dit, steg två att ta emot det. Ingen hanterare flyttar ett ärende mellan avtal.
    const prep = [
      "insert into public.memberships (id, user_id, contract_id, role) values ('u-erik:c-ny:coach', 'u-erik', 'c-ny', 'coach')",
      "update public.contracts set intake_coach_id = 'u-erik' where id = 'c-ny'",
    ];
    const memErik = () => {
      const s = memStore();
      s.insertRow("memberships", { id: "u-erik:c-ny:coach", userId: "u-erik", contractId: "c-ny", role: "coach", customerUnit: null });
      s.updateRow("contracts", "c-ny", { intakeCoachId: "u-erik" });
      return new MemoryRepo<Tables>(s, { ...actorOf(findPersona("u-erik")), contractIds: ["c-bot", "c-ny"] }, POLICIES);
    };
    const move = (id: string) => `update public.cases set contract_id = 'c-ny' where id = '${id}'`;
    expect({ pg: code(await pgWrite("u-erik", move(CASE), prep)), mem: await memOk(memErik().table("cases").update(CASE, { contractId: "c-ny" })) }).toEqual({ pg: "42501", mem: false });
    // Inte heller den som annars ändrar ärendet: avtalsansvarig Johan är medlem i båda avtalen, samordnaren och den
    // intagsansvarige i Botkyrkaavtalet – och inte i ett pågående ärende.
    const active = data.cases.find((c) => c.status === "active" && c.contractId === "c-bot")!;
    for (const key of ["u-johan", "u-sara", "u-amira"]) {
      for (const id of [CASE, active.id]) {
        expect({ pg: code(await pgWrite(key, move(id))), mem: await memOk(repoFor(memStore(), key).table("cases").update(id, { contractId: "c-ny" })) }, `${key} ${id}`).toEqual({ pg: "42501", mem: false });
      }
    }
    // Ett oförändrat avtal i ändringen går (appen skickar inte kolumnen, men värdet är detsamma).
    expect({
      pg: code(await pgWrite("u-sara", `update public.cases set contract_id = 'c-bot', location = 'Miljonbemanning Alby' where id = '${CASE}'`)),
      mem: await memOk(repoFor(memStore(), "u-sara").table("cases").update(CASE, { contractId: "c-bot", location: "Miljonbemanning Alby" })),
    }).toEqual({ pg: 1, mem: true });
    // Servern (service role) rörs inte – inläsningen av testdata och mejlinläsningen skriver som servern.
    expect({ pg: code(await service(move(CASE))), mem: await memOk(systemRepo(memStore()).table("cases").update(CASE, { contractId: "c-ny" })) }).toEqual({ pg: 1, mem: true });
  });

  it("tas profilen bort töms kolumnen (on delete set null) – som när testdatat läses in på nytt", async () => {
    const erik = data.profiles.find((p) => p.id === "u-erik")!;
    let res: { set: string | null; after: string | null } | null = null;
    await db.transaction(async (tx) => {
      const read = async () => (await tx.query<{ c: string | null }>("select intake_coach_id as c from public.contracts where id = 'c-bot'")).rows[0].c;
      await tx.exec(sql("profiles", { ...erik, id: "u-t-0041", email: "intag.test@miljonbemanning.example", fullName: "Test Testsson" }));
      await tx.exec(sql("memberships", { id: "u-t-0041:c-bot", userId: "u-t-0041", contractId: "c-bot", role: "coach", customerUnit: null }));
      await tx.exec("update public.contracts set intake_coach_id = 'u-t-0041' where id = 'c-bot'");
      const set = await read();
      await tx.exec("delete from public.memberships where user_id = 'u-t-0041'");
      await tx.exec("delete from public.profiles where id = 'u-t-0041'");
      res = { set, after: await read() };
      await tx.rollback();
    });
    expect(res).toEqual({ set: "u-t-0041", after: null });
  });

  it("migrationen tål att köras igen och ändrar då ingenting", async () => {
    const file = readFileSync(`${MIGRATIONS_DIR}/0041_intagsansvarig.sql`, "utf8");
    let res: Record<string, unknown> | null = null;
    await db.transaction(async (tx) => {
      const one = async <T,>(q: string) => (await tx.query<{ v: T }>(q)).rows[0].v;
      const state = async () => ({
        contracts: await one<string>("select string_agg(id || ':' || coalesce(intake_coach_id, '-'), ',' order by id) as v from public.contracts"),
        columns: await one<number>("select count(*)::int as v from information_schema.columns where table_schema = 'public' and table_name = 'contracts' and column_name = 'intake_coach_id'"),
        triggers: await one<number>("select count(*)::int as v from pg_trigger where tgname in ('contracts_intake_coach_check', 'cases_accept_guard')"),
        indexes: await one<number>("select count(*)::int as v from pg_indexes where indexname = 'contracts_intake_coach_id_idx'"),
        fks: await one<number>("select count(*)::int as v from pg_constraint where conrelid = 'public.contracts'::regclass and contype = 'f' and confrelid = 'public.profiles'::regclass and confdeltype = 'n'"),
        viewGrants: await one<string>("select string_agg(grantee || ':' || privilege_type, ',' order by grantee, privilege_type) as v from information_schema.role_table_grants where table_schema = 'public' and table_name = 'contracts_public' and grantee in ('anon', 'authenticated')"),
        // Läsrätten för villkorade ändringar av ärendet: id (0013) och status (0041) – inga andra kolumner, och ingenting för anon.
        caseColumns: await one<string>("select string_agg(grantee || ':' || column_name, ',' order by grantee, column_name) as v from information_schema.column_privileges where table_schema = 'public' and table_name = 'cases' and privilege_type = 'SELECT' and grantee in ('anon', 'authenticated')"),
        guard: await one<string>("select pg_get_triggerdef(oid) as v from pg_trigger where tgname = 'cases_accept_guard'"),
      });
      const before = await state();
      await tx.exec(file);
      await tx.exec(file);
      const after = await state();
      res = { before, same: JSON.stringify(after) === JSON.stringify(before), lock: await one<string>("select current_setting('lock_timeout') as v"), statement: await one<string>("select current_setting('statement_timeout') as v") };
      await tx.rollback();
    });
    expect(res).toEqual({
      before: {
        contracts: "c-bot:u-amira,c-ny:-", columns: 1, triggers: 2, indexes: 1, fks: 1, viewGrants: "authenticated:SELECT", caseColumns: "authenticated:id,authenticated:status",
        guard: "CREATE TRIGGER cases_accept_guard BEFORE UPDATE OF status, confirmed_at, contract_id ON public.cases FOR EACH ROW EXECUTE FUNCTION mm.guard_case_accept()",
      },
      same: true, lock: "0", statement: "0",
    });
  });
});

// ================================================================ Delmål för progressionerna (0043)
describe("delmål (0043): katalogen, läget per ärende och delmålen på tillfällena – samma regler i RLS, triggrarna och policy.ts", () => {
  // Testdatat: startlistan i Botkyrkaavtalet (pg-c-bot-01 … 25), Nadias lägen (Tränar automatiskt och Uppnått) och BOT-26-0002:s
  // uppnådda delmål. Före varje sats (som postgres i samma transaktion, och likadant i minnet): c-ny får Botkyrkas
  // progressionsområden och ett delmål (pg-x-ny), och delmål 02 är inaktiverat.
  const NADIA = "case-260143";
  const at = "2027-02-01T09:12";
  const G = (n: number) => `pg-c-bot-${String(n).padStart(2, "0")}`;
  const progression = requireOperational(data.contracts.find((c) => c.id === "c-bot")!.config).progression;
  const otherGoal: Tables["progress_goals"] = {
    id: "pg-x-ny", contractId: "c-ny", areaKey: "beredskap", label: "Har ett uppdaterat CV", sortOrder: 10, active: true, stepItems: [], createdBy: "system", createdAt: at,
    updatedBy: null, updatedAt: null,
  };
  /** Delmål som är inaktiverade före satsen (02, och de som testet lägger till). */
  const pgPrep = (inactive: readonly string[]) => async (tx: Tx) => {
    await tx.query("update public.contracts set config = jsonb_set(config, '{progression}', $1::jsonb, true) where id = 'c-ny'", [JSON.stringify(progression)]);
    await tx.exec(insertSql("progress_goals", otherGoal as unknown as Record<string, unknown>));
    await tx.query("update public.progress_goals set active = false where id = any ($1::text[])", [[G(2), ...inactive]]);
  };
  const memPrep = (d: typeof data, inactive: readonly string[]) => {
    (d.contracts.find((c) => c.id === "c-ny")!.config as unknown as Record<string, unknown>).progression = structuredClone(progression);
    d.progress_goals.push({ ...otherGoal });
    for (const g of d.progress_goals) if ([G(2), ...inactive].includes(g.id)) g.active = false;
  };
  const asKey = <T,>(key: string | null, inactive: readonly string[], fn: (tx: Tx) => Promise<T>): Promise<T> => {
    if (key === null) return asUser(db, null, fn, { role: "service_role", before: pgPrep(inactive) });
    const p = findPersona(key);
    const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
    return asUser(db, authOf(p.actor.userId), fn, {
      before: async (tx) => {
        await pgPrep(inactive)(tx);
        if (roles.size > 1) await chooseRole(p.actor.userId, p.actor.role)(tx);
      },
    });
  };
  /** Samma skrivning i minnet: repot för personen (eller systemet, bypass) – guard, skrivregeln och de unika nycklarna. */
  const mem = async (key: string | null, inactive: readonly string[], fn: (repo: MemoryRepo<Tables>) => Promise<unknown>) => {
    const d = structuredClone(data);
    memPrep(d, inactive);
    const s = new MemoryStore<Tables>(d, UNIQUE_KEYS);
    s.clock = () => at;
    const repo = key === null ? new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true }) : new MemoryRepo<Tables>(s, actorOf(findPersona(key)), POLICIES);
    return fn(repo).then(() => true, () => false);
  };
  const both = async (key: string | null, sql: string, fn: (repo: MemoryRepo<Tables>) => Promise<unknown>, inactive: readonly string[] = []) => ({
    pg: allowed(await asKey(key, inactive, (tx) => attempt(tx, sql))),
    mem: await mem(key, inactive, fn),
  });
  const yes = { pg: true, mem: true };
  const no = { pg: false, mem: false };

  it("testdatat: startlistan (25 delmål), delmålet för teknisk kompetens, uppdelningen (44 delmål), Nadias lägen och BOT-26-0002:s uppnådda delmål", () => {
    const startlist = Array.from({ length: 25 }, (_, i) => G(i + 1));
    expect(data.progress_goals.filter((g) => startlist.includes(g.id)).map((g) => g.contractId)).toEqual(startlist.map(() => "c-bot"));
    // Karims beslut 2026-12-01 (seed/decisions-2026-12-01.ts): pg-c-bot-27 räknas mot teknisk_kompetens i steg 2. Karims beslut
    // 2026-12-09 (seed/decisions-2026-12-09-delmal.ts): de 44 nya delmålen 29–72 – inga andra delmål.
    expect(data.progress_goals.filter((g) => g.contractId === "c-bot" && !startlist.includes(g.id)).map((g) => [g.id, g.areaKey, g.stepItems])).toEqual([
      ["pg-c-bot-27", "digital_sjalvstandighet", ["teknisk_kompetens"]],
      ...SPLIT_PROGRESS_GOALS_2026_12_09.map((g) => [G(g.n), g.areaKey, g.stepItems]),
    ]);
    expect(data.case_progress_goals.filter((r) => r.caseId === NADIA).map((r) => [r.goalId, r.status, r.source]).sort()).toEqual([
      [G(3), "training", "auto"], [G(5), "training", "auto"], [G(11), "achieved", "manual"], [G(20), "achieved", "manual"],
    ]);
    expect(data.case_progress_goals.filter((r) => r.caseId === "case-260002" && r.status === "achieved")).toHaveLength(5);
  });

  it("läsning: katalogen – Miljonbemanning i avtalet utom ekonomen; läget och de egna tillfällenas delmål – full- eller teamåtkomst; kommunen, ekonomen och deltagaren inget", async () => {
    type T = "progress_goals" | "case_progress_goals" | "activity_progress_goals" | "group_activities" | "group_activity_series";
    const read = (key: string, t: T) =>
      asPersona(findPersona(key), async (tx) => (await tx.query<{ id: string }>(`select id from public.${t} order by id`)).rows.map((r) => r.id));
    const memRead = (key: string, t: T) =>
      (data[t] as { id: string }[]).filter((x) => canReadRow(t, x as never, actorOf(findPersona(key)), raw)).map((x) => x.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    // Testdatat har delmål på Nadias två egna tillfällen (activity_progress_goals) – inte på tillfällena, som kommunen och ekonomen läser.
    expect(data.activity_progress_goals.filter((r) => r.caseId === NADIA)).toHaveLength(2);
    expect(await asPersona(findPersona("k-maria"), async (tx) => (await tx.query("select 1 from information_schema.columns where table_schema = 'public' and table_name = 'activities' and column_name like '%goal%'")).rows.length)).toBe(0);
    // Gruppaktiviteterna (med sina delmål): kommunen och ekonomen läser inga.
    for (const t of ["group_activities", "group_activity_series"] as const) {
      expect(data[t].filter((g) => g.progressGoalIds.length > 0).length, t).toBeGreaterThan(0);
      for (const key of ["u-lars", "k-maria", "k-omar", "deltagare"]) expect({ pg: await read(key, t), mem: memRead(key, t) }, `${key} ${t}`).toEqual({ pg: [], mem: [] });
    }
    for (const t of ["progress_goals", "case_progress_goals", "activity_progress_goals"] as const) {
      for (const key of ["u-amira", "u-erik", "u-sara", "u-johan", "u-karin", "u-robin", SUPERVISOR]) {
        const got = { pg: await read(key, t), mem: memRead(key, t) };
        expect(got.pg, `${key} ${t}`).toEqual(got.mem);
        expect(got.pg.length, `${key} ${t}`).toBeGreaterThan(0);
      }
      for (const key of ["u-lars", "k-maria", "k-omar", "deltagare"]) expect({ pg: await read(key, t), mem: memRead(key, t) }, `${key} ${t}`).toEqual({ pg: [], mem: [] });
    }
  });

  it("katalogen: bara avtalsansvarig och systemadministratören skriver – i eget namn, i avtalets progressionsområden, ingen tar bort", async () => {
    const goal = (by: string, patch: Partial<Tables["progress_goals"]> = {}): Tables["progress_goals"] => ({
      id: `pg-t-${by}`, contractId: "c-bot", areaKey: "digital_sjalvstandighet", label: "Använder BankID", sortOrder: 50, active: true, stepItems: ["ansokningshandlingar"],
      createdBy: by, createdAt: at, updatedBy: null, updatedAt: null, ...patch,
    });
    const ins = (key: string, g: Tables["progress_goals"]) => both(key, insertSql("progress_goals", g as unknown as Record<string, unknown>), (r) => r.table("progress_goals").insert(g));
    for (const [key, ok] of [["u-johan", true], ["u-robin", true], ["u-amira", false], ["u-sara", false], ["u-karin", false], ["u-lars", false], ["k-maria", false]] as const) {
      expect(await ins(key, goal(key)), key).toEqual(ok ? yes : no);
    }
    // I någon annans namn, ett område som inte finns bland avtalets progressionsområden (ett valfritt område räknas inte) och en okänd punkt.
    expect(await ins("u-johan", goal("u-johan", { createdBy: "u-sara" }))).toEqual(no);
    expect(await ins("u-johan", goal("u-johan", { areaKey: "halsa_funktionellt" }))).toEqual(no);
    expect(await ins("u-johan", goal("u-johan", { stepItems: ["okand" as never] }))).toEqual(no);
    // Ändra: namn, punkter och aktiv i eget namn – område och skapare ändras aldrig.
    const upd = (key: string, set: string, patch: Partial<Tables["progress_goals"]>) =>
      both(key, `update public.progress_goals set ${set} where id = '${G(1)}'`, (r) => r.table("progress_goals").update(G(1), patch));
    const mine = (by: string) => ({ sql: `, updated_by = '${by}', updated_at = '${at}'`, patch: { updatedBy: by, updatedAt: at } });
    expect(await upd("u-johan", `label = 'Kommer i tid fyra veckor i rad'${mine("u-johan").sql}`, { label: "Kommer i tid fyra veckor i rad", ...mine("u-johan").patch })).toEqual(yes);
    expect(await upd("u-robin", `active = false${mine("u-robin").sql}`, { active: false, ...mine("u-robin").patch })).toEqual(yes);
    expect(await upd("u-johan", "area_key = 'beredskap'", { areaKey: "beredskap" })).toEqual(no);
    expect(await upd("u-johan", "created_by = 'u-johan'", { createdBy: "u-johan" })).toEqual(no);
    expect(await upd("u-johan", `label = 'X'${mine("u-sara").sql}`, { label: "X", ...mine("u-sara").patch })).toEqual(no);
    expect(await upd("u-amira", `label = 'X'${mine("u-amira").sql}`, { label: "X", ...mine("u-amira").patch })).toEqual(no);
    for (const key of ["u-johan", "u-robin", null]) {
      expect(await both(key, `delete from public.progress_goals where id = '${G(1)}'`, (r) => r.table("progress_goals").remove(G(1))), String(key)).toEqual(no);
    }
  });

  it("punkten teknisk_kompetens i steg 2 (Karims beslut 2026-12-01, 0048): tas emot av kontrollen och policy.ts – en okänd punkt nekas fortfarande", async () => {
    const goal = (stepItems: string[]): Tables["progress_goals"] => ({
      id: "pg-t-teknisk", contractId: "c-bot", areaKey: "digital_sjalvstandighet", label: "Genomfört en kurs i kalkylprogram", sortOrder: 60, active: true,
      stepItems: stepItems as Tables["progress_goals"]["stepItems"], createdBy: "u-johan", createdAt: at, updatedBy: null, updatedAt: null,
    });
    const ins = (key: string | null, g: Tables["progress_goals"]) => both(key, insertSql("progress_goals", g as unknown as Record<string, unknown>), (r) => r.table("progress_goals").insert(g));
    const upd = (key: string | null, items: string[]) => {
      const by = key ?? "system";
      return both(key, `update public.progress_goals set step_items = array[${items.map((k) => `'${k}'`).join(", ")}]::text[], updated_by = '${by}', updated_at = '${at}' where id = '${G(11)}'`,
        (r) => r.table("progress_goals").update(G(11), { stepItems: items as Tables["progress_goals"]["stepItems"], updatedBy: by, updatedAt: at }));
    };
    // Lägga till och ändra: avtalsansvarig, systemadministratören och servern (systemet).
    expect(await ins("u-johan", goal(["teknisk_kompetens"]))).toEqual(yes);
    expect(await ins("u-johan", goal(["praktik", "teknisk_kompetens"]))).toEqual(yes);
    expect(await upd("u-johan", ["teknisk_kompetens"])).toEqual(yes);
    expect(await upd("u-robin", ["teknisk_kompetens", "utbildning"])).toEqual(yes);
    expect(await upd(null, ["teknisk_kompetens"])).toEqual(yes);
    // En okänd punkt – ensam eller med den nya – nekas för alla, också systemet. Den som inte skriver katalogen nekas som förut.
    expect(await ins("u-johan", goal(["teknisk"]))).toEqual(no);
    expect(await ins("u-johan", goal(["teknisk_kompetens", "okand"]))).toEqual(no);
    expect(await upd("u-johan", ["teknisk_kompetens", "okand"])).toEqual(no);
    expect(await upd(null, ["Teknisk_kompetens"])).toEqual(no);
    expect(await upd("u-amira", ["teknisk_kompetens"])).toEqual(no);
  });

  it("läget per ärende: den som arbetar i ärendet i eget namn och med källan manual – Tränar automatiskt bara systemet", async () => {
    const row = (by: string, patch: Partial<Tables["case_progress_goals"]> = {}): Tables["case_progress_goals"] => ({
      id: `cpg-t-${by}`, caseId: NADIA, contractId: "c-bot", goalId: G(24), status: "achieved", source: "manual", achievedOn: "2027-01-28", evidenceKind: null, evidenceId: null,
      setBy: by, setAt: at, ...patch,
    });
    const ins = (key: string | null, r: Tables["case_progress_goals"]) =>
      both(key, insertSql("case_progress_goals", r as unknown as Record<string, unknown>), (x) => x.table("case_progress_goals").insert(r));
    for (const [key, ok] of [["u-amira", true], ["u-erik", true], ["u-sara", true], ["u-johan", true], [SUPERVISOR, true], ["u-karin", false], ["u-robin", false], ["u-lars", false], ["k-maria", false]] as const) {
      expect(await ins(key, row(key.split("|")[0])), key).toEqual(ok ? yes : no);
    }
    // I någon annans namn, källan auto av en inloggad – och systemet (Tränar automatiskt).
    expect(await ins("u-amira", row("u-amira", { setBy: "u-erik" }))).toEqual(no);
    expect(await ins("u-amira", row("u-amira", { source: "auto", status: "training", achievedOn: null }))).toEqual(no);
    expect(await ins(null, row("system", { source: "auto", status: "training", achievedOn: null }))).toEqual(yes);
    // Ett delmål från ett annat avtal, ett inaktiverat delmål, fel avtal på raden och underlag från ett annat ärende – för alla, också systemet.
    expect(await ins("u-amira", row("u-amira", { goalId: "pg-x-ny" }))).toEqual(no);
    expect(await ins(null, row("system", { goalId: "pg-x-ny" }))).toEqual(no);
    expect(await ins("u-amira", row("u-amira", { goalId: G(2) }))).toEqual(no);
    expect(await ins("u-amira", row("u-amira", { contractId: "c-ny" }))).toEqual(no);
    const foreign = data.activities.find((a) => a.caseId !== NADIA)!;
    const own = data.activities.find((a) => a.caseId === NADIA)!;
    expect(await ins("u-amira", row("u-amira", { evidenceKind: "activity", evidenceId: foreign.id }))).toEqual(no);
    expect(await ins("u-amira", row("u-amira", { evidenceKind: "activity", evidenceId: own.id }))).toEqual(yes);
    // Uppnådda delmål i anteckningen (Karims beslut 2026-12-09): underlaget är anteckningen – bara en anteckning i ärendet.
    const ownNote = data.case_notes.find((n) => n.caseId === NADIA && !n.removedAt)!;
    const foreignNote = data.case_notes.find((n) => n.caseId !== NADIA)!;
    expect(await ins("u-amira", row("u-amira", { evidenceKind: "case_note", evidenceId: foreignNote.id }))).toEqual(no);
    expect(await ins("u-amira", row("u-amira", { evidenceKind: "case_note", evidenceId: ownNote.id }))).toEqual(yes);
    // Formen: Uppnått kräver dagen. Dagen ligger mellan startdatumet och i dag (för inloggade – systemet läser in testdata).
    expect(await ins("u-amira", row("u-amira", { achievedOn: null }))).toEqual(no);
    const nadiaStart = data.cases.find((c) => c.id === NADIA)!.startDate!;
    expect(await ins("u-amira", row("u-amira", { achievedOn: "2099-01-01" }))).toEqual(no);
    expect(await ins("u-amira", row("u-amira", { achievedOn: "2027-02-02" }))).toEqual(no);
    expect(await ins("u-amira", row("u-amira", { achievedOn: "1990-01-01" }))).toEqual(no);
    expect(await ins("u-amira", row("u-amira", { achievedOn: nadiaStart }))).toEqual(yes);
    // Kommunen och ekonomen: policyns nej (42501) – aldrig triggerns besked om delmålet (inaktiverat, ett annat avtal, underlaget).
    for (const key of ["k-maria", "u-lars"]) {
      for (const patch of [{ goalId: G(2) }, { goalId: "pg-x-ny" }, { contractId: "c-ny" }, { evidenceKind: "activity" as const, evidenceId: foreign.id }, {}]) {
        const r = row(key, patch);
        const res = await asKey(key, [], (tx) => attempt(tx, insertSql("case_progress_goals", r as unknown as Record<string, unknown>)));
        expect(res.ok ? null : { code: res.code, rls: /row-level security/.test(res.message) }, `${key} ${JSON.stringify(patch)}`).toEqual({ code: "42501", rls: true });
      }
    }
    // Den vilande spärren: i ett skyddat ärende sätter bara namngiven huvudcoach (Erik) ett läge – en coach utanför åtkomsten nekas.
    const prot = (by: string) => row(by, { id: `cpg-t-skyddad-${by}`, caseId: SKYDDAD_CASE.id, contractId: SKYDDAD_CASE.contractId, goalId: G(1) });
    expect(SKYDDAD_CASE.leadCoachId).toBe("u-erik");
    expect(await ins("u-erik", prot("u-erik"))).toEqual(yes);
    expect(await ins("u-amira", prot("u-amira"))).toEqual(no);
  });

  it("ändra och ta bort läget: i eget namn med källan manual – ärende, avtal och delmål ändras aldrig; kommunen och ekonomen inget", async () => {
    const auto = data.case_progress_goals.find((r) => r.caseId === NADIA && r.source === "auto")!;
    const upd = (key: string, set: string, patch: Partial<Tables["case_progress_goals"]>) =>
      both(key, `update public.case_progress_goals set ${set} where id = '${auto.id}'`, (r) => r.table("case_progress_goals").update(auto.id, patch));
    const achieve = (by: string) => ({
      sql: `status = 'achieved', source = 'manual', achieved_on = '2027-01-29', set_by = '${by}', set_at = '${at}'`,
      patch: { status: "achieved" as const, source: "manual" as const, achievedOn: "2027-01-29", setBy: by, setAt: at },
    });
    expect(await upd("u-amira", achieve("u-amira").sql, achieve("u-amira").patch)).toEqual(yes);
    expect(await upd("u-sara", achieve("u-sara").sql, achieve("u-sara").patch)).toEqual(yes);
    expect(await upd("u-amira", achieve("u-erik").sql, achieve("u-erik").patch)).toEqual(no);
    expect(await upd("u-amira", `goal_id = '${G(1)}', set_by = 'u-amira', source = 'manual'`, { goalId: G(1), setBy: "u-amira", source: "manual" })).toEqual(no);
    // Id:t ändras aldrig (bara i databasen – minnet och SupabaseRepo ändrar aldrig id).
    const idChange = await asKey("u-amira", [], (tx) => attempt(tx, `update public.case_progress_goals set id = 'cpg-t-nytt', ${achieve("u-amira").sql} where id = '${auto.id}'`));
    expect(idChange.ok ? null : idChange.code).toBe("42501");
    // Dagen för Uppnått: inte i framtiden och inte före startdatumet.
    expect(await upd("u-amira", achieve("u-amira").sql.replace("2027-01-29", "2027-03-01"), { ...achieve("u-amira").patch, achievedOn: "2027-03-01" })).toEqual(no);
    expect(await upd("u-amira", achieve("u-amira").sql.replace("2027-01-29", "2020-01-01"), { ...achieve("u-amira").patch, achievedOn: "2020-01-01" })).toEqual(no);
    for (const key of ["u-lars", "k-maria", "u-karin"]) expect(await upd(key, achieve(key).sql, achieve(key).patch), key).toEqual(no);
    // Ångra till Inte påbörjat: raden tas bort av den som arbetar i ärendet.
    const del = (key: string) => both(key, `delete from public.case_progress_goals where id = '${auto.id}'`, (r) => r.table("case_progress_goals").remove(auto.id));
    for (const [key, ok] of [["u-amira", true], ["u-sara", true], ["u-lars", false], ["k-maria", false], ["u-robin", false]] as const) expect(await del(key), key).toEqual(ok ? yes : no);
    // Ett läge per ärende och delmål – också för systemet.
    const dup: Tables["case_progress_goals"] = { ...auto, id: "cpg-t-dubblett" };
    expect(await both(null, insertSql("case_progress_goals", dup as unknown as Record<string, unknown>), (r) => r.table("case_progress_goals").insert(dup))).toEqual(no);
  });

  it("delmålen vid start (Karims beslut 2026-12-02): systemet skriver Uppnått med källan auto – inloggade aldrig; coachen ändrar och ångrar raden", async () => {
    // Ingen migration: 0043 tar emot källan auto från servern (service role) och prövar dagen bara för inloggade.
    const start = data.cases.find((c) => c.id === NADIA)!.startDate!;
    const startRow = (patch: Partial<Tables["case_progress_goals"]> = {}): Tables["case_progress_goals"] => ({
      id: `cpg-${NADIA}-${G(21)}`, caseId: NADIA, contractId: "c-bot", goalId: G(21), status: "achieved", source: "auto", achievedOn: start, evidenceKind: null, evidenceId: null,
      setBy: "system", setAt: at, ...patch,
    });
    const ins = (key: string | null, r: Tables["case_progress_goals"]) =>
      both(key, insertSql("case_progress_goals", r as unknown as Record<string, unknown>), (x) => x.table("case_progress_goals").insert(r));
    // Systemet (syncStartGoals): en ny rad Uppnått med källan auto och startdatumet.
    expect(await ins(null, startRow())).toEqual(yes);
    // En inloggad skriver aldrig källan auto – inte som systemet och inte i eget namn, också med rätt dag.
    for (const key of ["u-amira", "u-sara", "u-johan"]) {
      expect(await ins(key, startRow()), key).toEqual(no);
      expect(await ins(key, startRow({ setBy: key })), key).toEqual(no);
    }
    // Systemet: Tränar (automatiskt) blir Uppnått med källan auto. Samma sats nekas en inloggad.
    const training = data.case_progress_goals.find((r) => r.caseId === NADIA && r.source === "auto" && r.status === "training")!;
    const upgradeSql = `update public.case_progress_goals set status = 'achieved', source = 'auto', achieved_on = '${start}', evidence_kind = null, evidence_id = null, set_by = 'system', set_at = '${at}' where id = '${training.id}'`;
    const upgrade = { status: "achieved" as const, source: "auto" as const, achievedOn: start, evidenceKind: null, evidenceId: null, setBy: "system", setAt: at };
    expect(await both(null, upgradeSql, (r) => r.table("case_progress_goals").update(training.id, upgrade))).toEqual(yes);
    expect(await both("u-amira", upgradeSql, (r) => r.table("case_progress_goals").update(training.id, upgrade))).toEqual(no);

    // Raden som sattes vid start finns (skriven som postgres före satsen, som systemet gjorde – likadant i minnet).
    const auto = startRow();
    const seedAuto = async (tx: Tx) => {
      await pgPrep([])(tx);
      await tx.exec(insertSql("case_progress_goals", auto as unknown as Record<string, unknown>));
    };
    const withAuto = async (key: string | null, sql: string, fn: (repo: MemoryRepo<Tables>) => Promise<unknown>) => {
      let pg: Attempt;
      if (key === null) pg = await asUser(db, null, (tx) => attempt(tx, sql), { role: "service_role", before: seedAuto });
      else {
        const p = findPersona(key);
        const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
        pg = await asUser(db, authOf(p.actor.userId), (tx) => attempt(tx, sql), {
          before: async (tx) => {
            await seedAuto(tx);
            if (roles.size > 1) await chooseRole(p.actor.userId, p.actor.role)(tx);
          },
        });
      }
      const d = structuredClone(data);
      memPrep(d, []);
      d.case_progress_goals.push({ ...auto });
      const s = new MemoryStore<Tables>(d, UNIQUE_KEYS);
      s.clock = () => at;
      const repo = key === null ? new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true }) : new MemoryRepo<Tables>(s, actorOf(findPersona(key)), POLICIES);
      return { pg: allowed(pg), mem: await fn(repo).then(() => true, () => false) };
    };
    const upd = (key: string | null, set: string, patch: Partial<Tables["case_progress_goals"]>) =>
      withAuto(key, `update public.case_progress_goals set ${set} where id = '${auto.id}'`, (r) => r.table("case_progress_goals").update(auto.id, patch));
    // Coachens Ångra till Tränar: i eget namn och med källan manual (triggern kräver det) – det vanliga flödet går på en automatisk rad.
    const undo = (by: string) => ({
      sql: `status = 'training', source = 'manual', achieved_on = null, evidence_kind = null, evidence_id = null, set_by = '${by}', set_at = '${at}'`,
      patch: { status: "training" as const, source: "manual" as const, achievedOn: null, evidenceKind: null, evidenceId: null, setBy: by, setAt: at },
    });
    for (const key of ["u-amira", "u-sara", "u-johan"]) expect(await upd(key, undo(key).sql, undo(key).patch), key).toEqual(yes);
    // … men inte i någon annans namn, inte med källan kvar som auto, och inte alls för kommunen, ekonomen eller chefen.
    expect(await upd("u-amira", undo("system").sql, undo("system").patch)).toEqual(no);
    expect(await upd("u-amira", `achieved_on = '2027-01-29', set_at = '${at}'`, { achievedOn: "2027-01-29", setAt: at })).toEqual(no);
    for (const key of ["k-maria", "u-lars", "u-karin"]) expect(await upd(key, undo(key).sql, undo(key).patch), key).toEqual(no);
    // Coachens Ångra till Inte påbörjat: raden tas bort av den som arbetar i ärendet.
    const del = (key: string) => withAuto(key, `delete from public.case_progress_goals where id = '${auto.id}'`, (r) => r.table("case_progress_goals").remove(auto.id));
    for (const [key, ok] of [["u-amira", true], ["u-sara", true], ["k-maria", false], ["u-lars", false], ["u-robin", false]] as const) expect(await del(key), key).toEqual(ok ? yes : no);
    // Systemet flyttar raden till ett nytt startdatum (Ändra startdatum) – villkorat på läget.
    expect(await upd(null, `achieved_on = '2027-01-29', set_at = '${at}'`, { achievedOn: "2027-01-29", setAt: at })).toEqual(yes);
    // Kommunen och ekonomen läser aldrig raden.
    for (const key of ["k-maria", "u-lars"]) {
      const p = findPersona(key);
      const n = await asUser(db, authOf(p.actor.userId), async (tx) => (await tx.query("select id from public.case_progress_goals where id = $1", [auto.id])).rows.length, { before: seedAuto });
      expect(n, key).toBe(0);
    }
  });

  it("delmålen på tillfällena: i avtalet, aktiva när de läggs till, aldrig på en deltagares rad i en gruppaktivitet – för alla roller", async () => {
    const tagged = data.activity_progress_goals.find((r) => r.caseId === NADIA)!;
    const own = data.activities.find((a) => a.caseId === NADIA && !a.groupActivityId && !data.activity_progress_goals.some((r) => r.id === a.id))!;
    const grpRow = data.activities.find((a) => a.groupActivityId && data.cases.find((c) => c.id === a.caseId)?.contractId === "c-bot")!;
    const series = data.group_activity_series.find((s) => s.progressGoalIds.length > 0)!;
    const group = data.group_activities.find((g) => g.contractId === "c-bot" && !g.cancelledAt && !g.seriesId)!;
    const arr = (ids: readonly string[]) => `'{${ids.join(",")}}'`;
    // Ny rad (ett eget tillfälle utan delmål) och ändring av en rad som finns.
    const insOwn = (key: string | null, a: { id: string; caseId: string }, ids: string[], by = key ?? "system") => {
      const r: Tables["activity_progress_goals"] = { id: a.id, caseId: a.caseId, goalIds: ids, updatedBy: by, updatedAt: at };
      return both(key, insertSql("activity_progress_goals", r as unknown as Record<string, unknown>), (x) => x.table("activity_progress_goals").insert(r));
    };
    const updOwn = (key: string | null, ids: string[], inactive: string[] = [], by = key ?? "system") =>
      both(key, `update public.activity_progress_goals set goal_ids = ${arr(ids)}, updated_by = '${by}', updated_at = '${at}' where id = '${tagged.id}'`,
        (r) => r.table("activity_progress_goals").update(tagged.id, { goalIds: ids, updatedBy: by, updatedAt: at }), inactive);
    expect(await insOwn("u-amira", own, [G(5), G(15)])).toEqual(yes);
    expect(await insOwn("u-sara", own, [G(5)])).toEqual(yes);
    expect(await insOwn(null, own, [G(5)])).toEqual(yes);
    expect(await insOwn("u-amira", own, [G(5)], "u-erik")).toEqual(no);
    expect(await insOwn("u-amira", own, ["pg-x-ny"])).toEqual(no);
    expect(await insOwn(null, own, ["pg-x-ny"])).toEqual(no);
    expect(await insOwn("u-amira", own, [G(5), G(5)])).toEqual(no);
    expect(await insOwn("u-amira", own, [G(2)])).toEqual(no);
    expect(await insOwn("u-amira", own, Array.from({ length: 21 }, (_, i) => G(i + 1 === 2 ? 25 : i + 1)).slice(0, 21))).toEqual(no);
    // Fel ärende på raden, och en rad i en gruppaktivitet – för alla, också systemet.
    expect(await insOwn("u-amira", { id: own.id, caseId: "case-260002" }, [G(5)])).toEqual(no);
    expect(await insOwn("u-amira", grpRow, [G(1)])).toEqual(no);
    expect(await insOwn(null, grpRow, [G(1)])).toEqual(no);
    expect(await updOwn("u-amira", [G(5), G(15)])).toEqual(yes);
    // Ett inaktiverat delmål som redan stod får ligga kvar när ett nytt läggs till.
    expect(await updOwn("u-amira", [...tagged.goalIds, G(15)], [tagged.goalIds[0]])).toEqual(yes);
    expect(await updOwn("u-amira", [G(2)])).toEqual(no);
    expect(await updOwn("u-amira", [G(5)], [], "u-erik")).toEqual(no);
    // Kommunen, ekonomen och chefen skriver inte – och får bara policyns nej (42501), inget om katalogen (triggern prövar inte dem).
    for (const key of ["k-maria", "u-lars", "u-karin"]) {
      expect(await insOwn(key, own, [G(1)]), key).toEqual(no);
      expect(await updOwn(key, [G(1)]), key).toEqual(no);
      for (const ids of [[G(1)], [G(2)], ["pg-x-ny"], [G(1), G(1)]]) {
        const r: Tables["activity_progress_goals"] = { id: own.id, caseId: own.caseId, goalIds: ids, updatedBy: key, updatedAt: at };
        const res = await asKey(key, [], (tx) => attempt(tx, insertSql("activity_progress_goals", r as unknown as Record<string, unknown>)));
        expect(res.ok ? null : { code: res.code, rls: /row-level security/.test(res.message) }, `${key} ${ids.join(",")}`).toEqual({ code: "42501", rls: true });
      }
    }
    // Ingen inloggad tar bort raden – den försvinner med tillfället.
    for (const key of ["u-amira", "k-maria"]) expect(await both(key, `delete from public.activity_progress_goals where id = '${tagged.id}'`, (r) => r.table("activity_progress_goals").remove(tagged.id)), key).toEqual(no);
    const cascade = await asKey(null, [], async (tx) => {
      await tx.query("delete from public.case_progress_goals where evidence_id = $1", [tagged.id]);
      await tx.query("delete from public.attendance where activity_id = $1", [tagged.id]);
      const del = await attempt(tx, `delete from public.activities where id = '${tagged.id}'`, [], { keep: true });
      return { del: del.ok, left: (await tx.query("select 1 from public.activity_progress_goals where id = $1", [tagged.id])).rows.length };
    });
    expect(cascade).toEqual({ del: true, left: 0 });
    const updGroup = (key: string, ids: string[]) =>
      both(key, `update public.group_activities set progress_goal_ids = ${arr(ids)}, updated_at = '${at}', updated_by = '${key}' where id = '${group.id}'`,
        (r) => r.table("group_activities").update(group.id, { progressGoalIds: ids, updatedAt: at, updatedBy: key }));
    expect(await updGroup("u-amira", [G(20)])).toEqual(yes);
    expect(await updGroup("u-amira", ["pg-x-ny"])).toEqual(no);
    expect(await updGroup("u-lars", [G(20)])).toEqual(no);
    // En ny gruppaktivitet av den som inte får skapa dem (kommunen, ekonomen): policyns nej, inget om katalogen.
    for (const key of ["k-maria", "u-lars"]) {
      for (const ids of [[G(2)], ["pg-x-ny"]]) {
        const g = { ...group, id: `ga-t-${key}`, createdBy: key, createdAt: at, updatedAt: null, updatedBy: null, progressGoalIds: ids };
        const res = await asKey(key, [], (tx) => attempt(tx, insertSql("group_activities", g as unknown as Record<string, unknown>)));
        expect(res.ok ? null : { code: res.code, rls: /row-level security/.test(res.message) }, `${key} ${ids.join(",")}`).toEqual({ code: "42501", rls: true });
      }
    }
    const updSeries = (key: string, ids: string[]) =>
      both(key, `update public.group_activity_series set progress_goal_ids = ${arr(ids)}, updated_at = '${at}', updated_by = '${key}' where id = '${series.id}'`,
        (r) => r.table("group_activity_series").update(series.id, { progressGoalIds: ids, updatedAt: at, updatedBy: key }));
    expect(await updSeries("u-sara", [...series.progressGoalIds, G(19)])).toEqual(yes);
    expect(await updSeries("u-sara", [G(2)])).toEqual(no);
  });

  it("migrationen tål att köras igen (SQL Editor) och ändrar då ingenting – i nummerordning, med 0048 efter", async () => {
    const file = readFileSync(`${MIGRATIONS_DIR}/0043_delmal.sql`, "utf8");
    const after0048 = readFileSync(`${MIGRATIONS_DIR}/0048_teknisk_kompetens.sql`, "utf8");
    let res: Record<string, unknown> | null = null;
    // Karims beslut 2026-12-01: 0043 skapar kontrollen på punkterna utan teknisk_kompetens. Används punkten (testdatats pg-c-bot-27)
    // stoppas 0043 med 23514 och ändrar ingenting – som i SQL Editor, där hela filen är en transaktion (docs/DRIFT.md).
    const refused = await db.transaction(async (tx) => {
      const code = await tx.exec(file).then(() => null, (e: { code?: string }) => e.code ?? "error");
      await tx.rollback();
      return code;
    });
    expect(refused).toBe("23514");
    await db.transaction(async (tx) => {
      // Som före den manuella filen: inget delmål räknas mot den nya punkten.
      await tx.query("update public.progress_goals set step_items = array_remove(step_items, 'teknisk_kompetens') where 'teknisk_kompetens' = any (step_items)");
      const one = async <T,>(q: string) => (await tx.query<{ v: T }>(q)).rows[0].v;
      const state = async () => ({
        goals: await one<number>("select count(*)::int as v from public.progress_goals"),
        rows: await one<number>("select count(*)::int as v from public.case_progress_goals"),
        tagged: await one<number>("select count(*)::int as v from public.group_activities where cardinality(progress_goal_ids) > 0"),
        policies: await one<number>("select count(*)::int as v from pg_policies where tablename in ('progress_goals', 'case_progress_goals', 'activity_progress_goals')"),
        triggers: await one<number>("select count(*)::int as v from pg_trigger where tgname like '%progress_goal%'"),
        ownTags: await one<number>("select count(*)::int as v from public.activity_progress_goals"),
        activityColumns: await one<number>("select count(*)::int as v from information_schema.columns where table_schema = 'public' and table_name = 'activities' and column_name = 'progress_goal_ids'"),
        labelIndex: await one<number>("select count(*)::int as v from pg_indexes where indexname = 'progress_goals_label_key'"),
        ownGrants: await one<string>(
          "select string_agg(grantee || ':' || privilege_type, ',' order by grantee, privilege_type) as v from information_schema.role_table_grants where table_schema = 'public' and table_name = 'activity_progress_goals' and grantee in ('anon', 'authenticated', 'service_role')",
        ),
        grants: await one<string>(
          "select string_agg(grantee || ':' || privilege_type, ',' order by grantee, privilege_type) as v from information_schema.role_table_grants where table_schema = 'public' and table_name = 'case_progress_goals' and grantee in ('anon', 'authenticated', 'service_role')",
        ),
      });
      const before = await state();
      await tx.exec(file);
      await tx.exec(file);
      await tx.exec(after0048);
      const after = await state();
      res = {
        before, same: JSON.stringify(after) === JSON.stringify(before), lock: await one<string>("select current_setting('lock_timeout') as v"),
        teknisk: await one<boolean>("select pg_get_constraintdef(oid) like '%teknisk_kompetens%' as v from pg_constraint where conname = 'progress_goals_step_items_check'"),
      };
      await tx.rollback();
    });
    expect(res).toMatchObject({
      teknisk: true,
      before: {
        // 25 i startlistan, pg-c-bot-27 och uppdelningens 44 (Karims beslut 2026-12-09).
        goals: 70, policies: 10, triggers: 5, ownTags: 2, activityColumns: 0, labelIndex: 1,
        ownGrants: "authenticated:INSERT,authenticated:SELECT,authenticated:UPDATE,service_role:DELETE,service_role:INSERT,service_role:SELECT,service_role:UPDATE",
        grants: "authenticated:DELETE,authenticated:INSERT,authenticated:SELECT,authenticated:UPDATE,service_role:DELETE,service_role:INSERT,service_role:SELECT,service_role:UPDATE",
      },
      same: true, lock: "0",
    });
  });
});

describe("mötesrapporten och kartläggningen (0055): Annat hinder och Ta bort utkastet – samma regler i RLS, kontrollen och policy.ts", () => {
  // Testdatat: ett utkast till mötesrapport (ci-11916, AI-utkast i BOT-26-0130), Nadias godkända mötesrapporter och kartläggningar
  // som utkast (ia-14626 i BOT-27-0012) och godkända.
  const DRAFT = "ci-11916";
  const APPROVED = data.check_ins.find((x) => x.caseId === "case-260143" && x.status === "approved")!.id;
  const IA_DRAFT = "ia-14626";
  const IA_APPROVED = data.intake_assessments.find((x) => x.status === "approved")!.id;
  const asKey = <T,>(key: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    key === null ? asUser(db, null, fn, { role: "service_role" }) : asPersona(findPersona(key), fn);
  /** Samma skrivning i minnet: repot för personen (eller systemet, bypass) – guard och skrivregeln. */
  const mem = async (key: string | null, fn: (repo: MemoryRepo<Tables>) => Promise<unknown>) => {
    const s = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    const repo = key === null ? new MemoryRepo<Tables>(s, SYSTEM_ACTOR, POLICIES, { bypass: true }) : new MemoryRepo<Tables>(s, actorOf(findPersona(key)), POLICIES);
    return fn(repo).then((r) => r !== false, () => false);
  };
  const both = async (key: string | null, sql: string, fn: (repo: MemoryRepo<Tables>) => Promise<unknown>) => ({
    pg: allowed(await asKey(key, (tx) => attempt(tx, sql))),
    mem: await mem(key, fn),
  });
  const yes = { pg: true, mem: true };
  const no = { pg: false, mem: false };

  it("testdatat: ett utkast till mötesrapport utan avvikelse och utkast till kartläggning", () => {
    expect(data.check_ins.find((x) => x.id === DRAFT)).toMatchObject({ status: "draft" });
    expect(data.deviations.some((d) => d.checkInId === DRAFT)).toBe(false);
    expect(data.intake_assessments.find((x) => x.id === IA_DRAFT)).toMatchObject({ status: "draft" });
  });

  it("Ta bort utkastet: den som arbetar i ärendet tar bort ett utkast – aldrig en godkänd mötesrapport eller kartläggning, aldrig ekonomen eller kommunen", async () => {
    for (const key of ["u-amira", "u-erik", "u-sara", "u-johan"]) {
      expect([key, await both(key, `delete from public.check_ins where id = '${DRAFT}'`, (r) => r.table("check_ins").remove(DRAFT))]).toEqual([key, yes]);
      expect([key, await both(key, `delete from public.check_ins where id = '${APPROVED}'`, (r) => r.table("check_ins").remove(APPROVED))]).toEqual([key, no]);
      expect([key, await both(key, `delete from public.intake_assessments where id = '${IA_DRAFT}'`, (r) => r.table("intake_assessments").remove(IA_DRAFT))]).toEqual([key, yes]);
      expect([key, await both(key, `delete from public.intake_assessments where id = '${IA_APPROVED}'`, (r) => r.table("intake_assessments").remove(IA_APPROVED))]).toEqual([key, no]);
    }
    for (const key of ["u-lars", "k-maria", "k-omar", "deltagare"]) {
      expect([key, await both(key, `delete from public.check_ins where id = '${DRAFT}'`, (r) => r.table("check_ins").remove(DRAFT))]).toEqual([key, no]);
      expect([key, await both(key, `delete from public.intake_assessments where id = '${IA_DRAFT}'`, (r) => r.table("intake_assessments").remove(IA_DRAFT))]).toEqual([key, no]);
    }
    // Villkorad borttagning (removeIf på status = 'draft'): samma svar.
    expect(await both("u-amira", `delete from public.check_ins where id = '${DRAFT}' and status = 'draft'`, (r) => r.table("check_ins").removeIf(DRAFT, { status: "draft" }))).toEqual(yes);
  });

  it("Annat hinder: en text bara när Annat är valt, 1–200 tecken utan mellanslag först och sist – för alla, också systemet", async () => {
    const cur = data.check_ins.find((x) => x.id === DRAFT)!;
    const set = (key: string | null, obstacles: string[], other: string | null) =>
      both(
        key,
        `update public.check_ins set obstacles = ${sqlLiteral(obstacles, "text[]")}, other_obstacle = ${other === null ? "null" : sqlLiteral(other, "text")} where id = '${DRAFT}'`,
        (r) => r.table("check_ins").update(DRAFT, { obstacles, otherObstacle: other }),
      );
    for (const key of ["u-amira", null]) {
      expect([key, await set(key, ["Språk", "Annat"], "Barnomsorg på onsdagar")]).toEqual([key, yes]);
      expect([key, await set(key, ["Annat"], null)]).toEqual([key, yes]);
      expect([key, await set(key, ["Språk"], null)]).toEqual([key, yes]);
      expect([key, await set(key, ["Annat"], "x".repeat(200))]).toEqual([key, yes]);
      expect([key, await set(key, ["Språk"], "Barnomsorg")]).toEqual([key, no]);
      expect([key, await set(key, [], "Barnomsorg")]).toEqual([key, no]);
      expect([key, await set(key, ["Annat"], "")]).toEqual([key, no]);
      expect([key, await set(key, ["Annat"], " Barnomsorg")]).toEqual([key, no]);
      expect([key, await set(key, ["Annat"], "x".repeat(201))]).toEqual([key, no]);
    }
    expect(cur.otherObstacle ?? null).toBeNull();
  });

  it("en avvikelse som bara hör till ett utkast (granskningen 2026-12-02): den som arbetar i ärendet tar bort den – aldrig med en godkänd röd mötesrapport, en uppgift till kommunen eller utan mötesrapport", async () => {
    const base = data.deviations[0];
    const draftCase = data.check_ins.find((x) => x.id === DRAFT)!.caseId;
    const approved = data.check_ins.filter((x) => x.caseId === "case-260143" && x.status === "approved");
    const GREEN = approved.find((x) => x.id !== APPROVED)!.id;
    const dev = (id: string, checkInId: string | null, caseId: string): Tables["deviations"] => ({ ...base, id, caseId, checkInId, kind: checkInId ? "red_status" : "other", status: "open" });
    const devs = [
      dev("dev-x-utkast", DRAFT, draftCase), dev("dev-x-uppgift", DRAFT, draftCase), dev("dev-x-rod", APPROVED, "case-260143"), dev("dev-x-gron", GREEN, "case-260143"),
      dev("dev-x-egen", null, "case-260143"),
    ];
    const task: Tables["tasks"] = { ...data.tasks[0], id: "task-x-avvikelse", deviationId: "dev-x-uppgift", caseIds: [draftCase] };
    // Samma rader i databasen (före rollen, rullas tillbaka) och i minnet: APPROVED är en godkänd röd mötesrapport, GREEN en godkänd grön.
    const setup = async (tx: Tx) => {
      for (const r of devs) await tx.exec(insertSql("deviations", r as unknown as Record<string, unknown>));
      await tx.exec(insertSql("tasks", task as unknown as Record<string, unknown>));
      await tx.query("update public.check_ins set overall_status = case when id = $1 then 'red' else 'green' end where id in ($1, $2)", [APPROVED, GREEN]);
    };
    const pg = (key: string, id: string) => {
      const p = findPersona(key);
      const roles = new Set(data.memberships.filter((m) => m.userId === p.actor.userId).map((m) => m.role));
      const before = async (tx: Tx) => {
        await setup(tx);
        if (roles.size > 1) await chooseRole(p.actor.userId, p.actor.role)(tx);
      };
      return asUser(db, authOf(p.actor.userId), (tx) => attempt(tx, `delete from public.deviations where id = '${id}'`), { before }).then(allowed);
    };
    const mem = async (key: string, id: string) => {
      const d = structuredClone(data);
      d.deviations.push(...devs);
      d.tasks.push(task);
      d.check_ins = d.check_ins.map((x) => (x.id === APPROVED ? { ...x, overallStatus: "red" as const } : x.id === GREEN ? { ...x, overallStatus: "green" as const } : x));
      const repo = new MemoryRepo<Tables>(new MemoryStore<Tables>(d, UNIQUE_KEYS), actorOf(findPersona(key)), POLICIES);
      return repo.table("deviations").remove(id).then(() => true, () => false);
    };
    const both = async (key: string, id: string) => ({ pg: await pg(key, id), mem: await mem(key, id) });
    for (const key of ["u-amira", "u-erik"]) {
      expect([key, await both(key, "dev-x-utkast")]).toEqual([key, yes]);
      expect([key, await both(key, "dev-x-gron")]).toEqual([key, yes]);
      expect([key, await both(key, "dev-x-uppgift")]).toEqual([key, no]);
      expect([key, await both(key, "dev-x-rod")]).toEqual([key, no]);
      expect([key, await both(key, "dev-x-egen")]).toEqual([key, no]);
      expect([key, await both(key, "dev-14317")]).toEqual([key, no]);
    }
    for (const key of ["u-lars", "k-maria"]) expect([key, await both(key, "dev-x-utkast")]).toEqual([key, no]);
  });

  it("samtycket till AI återkallas (arenden.consentSet): den som får ändra samtycket får skriva både månadsbedömningen och planen – samma i RLS och policy.ts", async () => {
    // Återställningen av AI:s ifyllda plan (granskningen 2026-12-03) skriver planen före bedömningen och tar bort märkningen bara när
    // planen ändrats – här att samma roller får skriva båda tabellerna i ett ärende med samtycke (Mehmet, januari).
    const ma = data.monthly_assessments.find((m) => m.caseId === "case-260130" && m.month === "2027-01" && m.status === "draft")!;
    const plan = data.monthly_plans.find((p) => p.caseId === "case-260130" && p.month === "2027-01")!;
    expect(ma).toBeTruthy();
    expect(plan).toBeTruthy();
    const src = accessIndex(data);
    const mehmet = data.cases.find((c) => c.id === "case-260130")!;
    const keys = ["samordnare", "avtalsansvarig", "coach"].map((role) => personaKey(personas.find((p) => p.actor.role === role && caseAccessIn(mehmet, p.actor, src) === "full")!));
    for (const key of [...keys, "k-maria", personaKey(personas.find((p) => p.actor.role === "ekonom")!)]) {
      const p = findPersona(key);
      const pg = await asPersona(p, async (tx) => ({
        plan: allowed(await attempt(tx, "update public.monthly_plans set planned_activities = 'Söka två jobb.' where id = $1", [plan.id])),
        ma: allowed(await attempt(tx, "update public.monthly_assessments set summary = 'Närvaro i januari.', version = version + 1 where id = $1", [ma.id])),
      }));
      const mem = {
        plan: canWriteRow("monthly_plans", { ...plan, plannedActivities: "Söka två jobb." }, actorOf(p), raw),
        ma: canWriteRow("monthly_assessments", { ...ma, summary: "Närvaro i januari.", version: ma.version + 1 }, actorOf(p), raw),
      };
      const want = keys.includes(key);
      expect({ key, pg, mem }).toEqual({ key, pg: { plan: want, ma: want }, mem: { plan: want, ma: want } });
    }
  });

  it("policyerna och rättigheterna: check_ins_delete och intake_assessments_delete med status = 'draft' och mm.work_on", async () => {
    const r = await db.query<{ tablename: string; policyname: string; cmd: string; qual: string | null }>(
      "select tablename, policyname, cmd, qual from pg_policies where policyname in ('check_ins_delete', 'intake_assessments_delete') order by tablename",
    );
    expect(r.rows.map((x) => [x.tablename, x.policyname, x.cmd])).toEqual([["check_ins", "check_ins_delete", "DELETE"], ["intake_assessments", "intake_assessments_delete", "DELETE"]]);
    for (const x of r.rows) expect([x.policyname, x.qual]).toEqual([x.policyname, expect.stringMatching(/status = 'draft'[\s\S]*work_on\(case_id\)/)]);
    const d = await db.query<{ cmd: string; qual: string }>("select cmd, qual from pg_policies where policyname = 'deviations_delete'");
    expect(d.rows.map((x) => x.cmd)).toEqual(["DELETE"]);
    expect(d.rows[0].qual).toMatch(/check_in_id IS NOT NULL[\s\S]*'approved'[\s\S]*'red'[\s\S]*tasks[\s\S]*work_on\(case_id\)/);
  });
});

// ================================================================ Beställarrapporten (0057)
describe("beställarrapporten (0057, granskningen 2026-12-03): godkänns bara av avtalsansvarig och lämnas bara när den är godkänd – samma regler i RLS, triggern och policy.ts", () => {
  type Report = Tables["reports"];
  const DRAFT = data.reports.find((r) => r.kind === "customer_summary" && r.status === "draft" && !r.superseded)!;
  const DELIVERED = data.reports.find((r) => r.kind === "customer_summary" && r.status === "delivered" && !r.superseded)!;
  const at = "2027-02-01T09:30";
  type Step = { id: string; patch: Partial<Report> } | { insert: Report };
  const upd = (id: string, patch: Partial<Report>): Step => ({ id, patch });
  const sqlOf = (s: Step) =>
    "insert" in s
      ? insertSql("reports", s.insert as unknown as Record<string, unknown>)
      : `update public.reports set ${Object.entries(s.patch).map(([k, v]) => `${quoteIdent(snakeCase(k))} = ${sqlLiteral(v, (COLUMNS.reports as Record<string, SqlType>)[k])}`).join(", ")} where id = '${s.id}'`;
  /**
   * Stegen i tur och ordning som personen – i databasen i en transaktion (rullas tillbaka), i minnet i ett eget lager. setup: rapportens
   * läge innan personen börjar (som postgres respektive direkt i lagret), t.ex. godkänd av avtalsansvarig.
   */
  const run = async (key: string, steps: Step[], setup?: { id: string; patch: Partial<Report> }) => {
    const before = setup ? async (tx: Tx) => void (await tx.exec(sqlOf(upd(setup.id, setup.patch)))) : undefined;
    const pg = await asUser(db, authOf(key), async (tx) => {
      const out: boolean[] = [];
      for (const s of steps) out.push(allowed(await attempt(tx, sqlOf(s), [], { keep: true })));
      return out;
    }, before ? { before } : {});
    const s = new MemoryStore<Tables>(structuredClone(data), UNIQUE_KEYS);
    if (setup) s.updateRow("reports", setup.id, setup.patch);
    const repo = new MemoryRepo<Tables>(s, actorOf(findPersona(key)), POLICIES).table("reports");
    const mem: boolean[] = [];
    for (const st of steps) mem.push(await ("insert" in st ? repo.insert(st.insert) : repo.update(st.id, st.patch)).then(() => true, () => false));
    return { pg, mem };
  };
  const same = (xs: boolean[]) => ({ pg: xs, mem: xs });
  const deliver = (id: string) => upd(id, { status: "delivered", deliveredAt: at, deliveredTo: [] });
  const approve = (id: string, by: string) => upd(id, { status: "approved", approvedBy: by, approvedAt: at });
  const summary = (id: string) => upd(id, { summary: "Ändrad sammanfattning.", summaryAiUsed: false });

  it("testdatat: ett utkast och en lämnad beställarrapport, båda i Botkyrkaavtalet", () => {
    expect(DRAFT).toMatchObject({ contractId: "c-bot", approvedBy: null, deliveredAt: null });
    expect(DELIVERED).toMatchObject({ contractId: "c-bot", approvedBy: "u-johan" });
  });

  it("samordnaren lämnar aldrig ett utkast eller en granskad rapport och godkänner aldrig – i eget eller avtalsansvarigs namn", async () => {
    expect(await run("u-sara", [deliver(DRAFT.id)])).toEqual(same([false]));
    expect(await run("u-sara", [approve(DRAFT.id, "u-johan")])).toEqual(same([false]));
    expect(await run("u-sara", [approve(DRAFT.id, "u-sara")])).toEqual(same([false]));
    expect(await run("u-sara", [upd(DRAFT.id, { status: "reviewed" }), deliver(DRAFT.id)])).toEqual(same([true, false]));
  });

  it("avtalsansvarig skriver sammanfattningen, godkänner i eget namn och lämnar; samordnaren lämnar en godkänd rapport men byter aldrig texten", async () => {
    expect(await run("u-johan", [approve(DRAFT.id, "u-sara")])).toEqual(same([false]));
    expect(await run("u-johan", [summary(DRAFT.id), approve(DRAFT.id, "u-johan"), deliver(DRAFT.id)])).toEqual(same([true, true, true]));
    const approved = { id: DRAFT.id, patch: { status: "approved", approvedBy: "u-johan", approvedAt: at, summary: "Godkänd." } as Partial<Report> };
    expect(await run("u-sara", [summary(DRAFT.id), deliver(DRAFT.id)], approved)).toEqual(same([false, true]));
  });

  it("en lämnad rapport godkänns inte igen; rättelsen är ett utkast; slaget ändras aldrig; ersatt version och kvalitetsgranskning går som förut", async () => {
    expect(await run("u-johan", [approve(DELIVERED.id, "u-johan")])).toEqual(same([false]));
    const copy: Report = { ...DELIVERED, id: "rep-x-rattelse", version: 2, previousId: DELIVERED.id, snapshot: null };
    const draft: Report = { ...copy, status: "draft", approvedBy: null, approvedAt: null, deliveredAt: null };
    expect(await run("u-sara", [{ insert: copy }])).toEqual(same([false]));
    expect(await run("u-sara", [{ insert: draft }, upd(DELIVERED.id, { correctionPending: draft.id })])).toEqual(same([true, true]));
    expect(await run("u-sara", [upd(DRAFT.id, { kind: "weekly_attendance" })])).toEqual(same([false]));
    // Rättelsens orsak (rapporter.correctionNote) skrivs på det nya utkastet – aldrig på den lämnade rapporten.
    expect(await run("u-sara", [
      { insert: draft },
      upd(draft.id, { correctionReason: "Fel siffra.", correctedBy: "u-sara", correctedAt: at, qualityReviewedBy: null, qualityReviewedAt: null, snapshot: null }),
      upd(DELIVERED.id, { superseded: true, supersededAt: at, supersededBy: draft.id }),
      upd(DELIVERED.id, { qualityReviewedBy: "u-sara", qualityReviewedAt: at }),
    ])).toEqual(same([true, true, true, true]));
  });

  // Granskningen 2026-12-03, andra varvet: innehållet bakom avtalsansvarigs godkännande och det som lämnades.
  const snapshotOf = (id: string, summary: string): Report["snapshot"] => ({ reportId: id, takenAt: at, deliveredAt: at, model: { kind: "customer_summary", summary } });
  const forge = (id: string) => upd(id, { snapshot: snapshotOf(id, "Påhittad.") });
  const wipe = (id: string) => upd(id, { snapshot: null });
  const APPROVED = { id: DRAFT.id, patch: { status: "approved", approvedBy: "u-johan", approvedAt: at, summary: "Godkänd." } as Partial<Report> };
  const FROZEN = { id: DELIVERED.id, patch: { snapshot: snapshotOf(DELIVERED.id, "Lämnad.") } as Partial<Report> };

  it("samordnaren lämnar aldrig en egen ögonblicksbild eller en annan period under avtalsansvarigs godkännande", async () => {
    expect(await run("u-sara", [forge(DRAFT.id), deliver(DRAFT.id)], APPROVED)).toEqual(same([false, true]));
    expect(await run("u-sara", [upd(DRAFT.id, { month: "2027-02", periodStart: "2027-02-01", periodEnd: "2027-02-28" }), deliver(DRAFT.id)], APPROVED)).toEqual(same([false, true]));
    // Vilken rapport det är ändras aldrig, inte heller i ett utkast eller av avtalsansvarig; ögonblicksbilden skrivs bara av systemsteget.
    for (const key of ["u-sara", "u-johan"]) {
      for (const patch of [{ periodEnd: "2027-01-15" }, { caseId: data.cases[0].id }, { version: 2 }, { previousId: DELIVERED.id }] as Partial<Report>[]) {
        expect(await run(key, [upd(DRAFT.id, patch)])).toEqual(same([false]));
      }
      expect(await run(key, [forge(DRAFT.id)])).toEqual(same([false]));
    }
    // En ny rad (rättelsen) har ingen ögonblicksbild.
    const forgedDraft: Report = { ...DELIVERED, id: "rep-x-rattelse", version: 2, previousId: DELIVERED.id, status: "draft", approvedBy: null, approvedAt: null, deliveredAt: null, snapshot: snapshotOf("rep-x-rattelse", "Påhittad.") };
    expect(await run("u-sara", [{ insert: forgedDraft }])).toEqual(same([false]));
  });

  it("en lämnad rapports ögonblicksbild skrivs aldrig över eller töms, och en lämnad rapport förblir lämnad", async () => {
    for (const key of ["u-sara", "u-johan"]) {
      expect(await run(key, [forge(DELIVERED.id)], FROZEN)).toEqual(same([false]));
      expect(await run(key, [wipe(DELIVERED.id)], FROZEN)).toEqual(same([false]));
      for (const status of ["reviewed", "draft", "approved"] as const) {
        expect(await run(key, [upd(DELIVERED.id, { status })], FROZEN)).toEqual(same([false]));
      }
    }
    expect(await run("u-sara", [upd(DELIVERED.id, { status: "reviewed" }), wipe(DELIVERED.id)], FROZEN)).toEqual(same([false, false]));
  });

  it("triggern reports_customer_summary_guard finns på reports för insert och update", async () => {
    const r = await db.query<{ n: number }>("select count(*)::int as n from pg_trigger where tgname = 'reports_customer_summary_guard' and tgrelid = 'public.reports'::regclass");
    expect(r.rows[0].n).toBe(1);
  });
});
