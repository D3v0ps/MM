// Lägg ett utskick i kön: en rad i outbound_messages och – för e-post, SMS och samtal – ett jobb send_message som skickar det.
//   e-post  status queued + jobb (spärrar och sändning avgörs av jobbet, precis innan mejlet skickas)
//   SMS     kopplat (46elks): status queued + jobb. Annars status suppressed ("SMS-leverantör inte vald") – inget jobb
//   samtal  kopplat (46elks): status queued + jobb. Annars status suppressed ("Utringning inte kopplad") – inget jobb
//   brev    status manual – inget jobb
// Ämnesraden sätts här från mallkatalogen (templates.ts) och innehåller högst ärendenumret.
// Engångslänkar (deltagarens inspelningslänk /rost/<token>): sökvägen blir en fullständig adress med MM_APP_URL, och token
// sparas aldrig i outbound_messages.body ("/rost/•••••"). Ett mejl som ska skickas har hela texten i jobbets payload (body)
// tills det skickats eller stoppats – då tas den bort (sender.ts).
// Utskick till deltagare (kallelse, inbjudan): jobbets payload har också tid och plats (invitation) – aldrig adress eller namn.
import { absoluteLinks, maskLinkTokens } from "@/core/link-tokens";
import { addMinutes, type LocalDateTime } from "@/core/time";
import { EMAIL_NOT_ALLOWED_REASON } from "@/features/_shared/messaging-port";
import { canRequeueCampaignMail, type CampaignMail, type CampaignMailer } from "@/features/puls/campaign";
import { channelDecision, type PhoneChannels } from "./decision";
import { subjectFor, subjectNeedsCaseNumber } from "./templates";
import { CHANNEL, SEND_MESSAGE, type DeliveryStatus, type NotifyRepo, type QueuedMessage } from "./types";

export type QueueResult = { messageId: string; jobId: string | null; status: DeliveryStatus };

export type QueueOpts = {
  /** Appens adress (MM_APP_URL) – sökvägar till engångslänkar blir fullständiga adresser. */
  appUrl?: string | null;
  /** Kopplade telefonkanaler (46elks, phoneEnv i config.ts). Utelämnat = inga: SMS och samtal stoppas direkt. */
  phone?: PhoneChannels;
};

export async function queueMessage(
  system: NotifyRepo, msg: QueuedMessage, now: LocalDateTime, newId: (prefix: string) => string, opts: QueueOpts = {},
): Promise<QueueResult> {
  const channel = CHANNEL[msg.channel] ?? "email";
  // Texten som skickas (fullständiga länkar) och texten som sparas i utskicksloggen (utan token).
  const body = absoluteLinks(msg.body, opts.appUrl);
  const logged = maskLinkTokens(body);
  const caseId = msg.caseId ?? null;
  let subject = msg.subject ?? null;
  if (!subject && channel === "email") {
    // ctx.system (service role): bara ärendenumret läses, för ämnesraden.
    const caseNumber = caseId && subjectNeedsCaseNumber(msg.template) ? ((await system.table("cases").get(caseId))?.caseNumber ?? null) : null;
    subject = subjectFor(msg.template, logged, caseNumber);
  }
  const early = channelDecision(channel, opts.phone);
  const messageId = newId("out");
  await system.table("outbound_messages").insert({
    id: messageId,
    createdAt: now,
    channel,
    to: msg.to,
    template: msg.template,
    subject,
    body: logged,
    caseId,
    status: early ? early.action : "queued",
    sentAt: null,
    statusReason: early ? early.reason : null,
    providerMessageId: null,
  });
  if (early) return { messageId, jobId: null, status: early.action };

  const jobId = newId("job");
  await system.table("jobs").insert({
    id: jobId,
    kind: SEND_MESSAGE,
    // Hela texten bara när utskicksloggen har en maskerad länk – sender.ts tar bort den när utskicket är avgjort.
    // Utskick till deltagare: tid och plats (invitation), så att jobbet kan ge samordnaren uppgiften att ringa om det stoppas.
    payload: { messageId, ...(logged === body ? {} : { body }), ...(msg.invitation ? { invitation: { when: msg.invitation.when, place: msg.invitation.place } } : {}) },
    status: "queued",
    attempts: 0,
    runAfter: now,
    lastError: null,
    createdAt: now,
    createdBy: null,
    finishedAt: null,
  });
  return { messageId, jobId, status: "queued" };
}

// ---------------------------------------------------------------- Mejl med bestämt id (Puls & kvalitetsmätningen)
// Utskicken i Puls & kvalitetsmätningen (src/features/puls/campaign.ts, Karims beslut 2026-11-25) har bestämda id:n
// ("out-<länkens id>-invite", "-reminder"), så att en ny körning aldrig lägger samma mejl två gånger: ett id som redan finns
// (23505) betyder att mejlet redan ligger i kön. Jobbens id har en tidsstämpel ("job-<utskickets id>-<stämpel>"), så att samma
// körning inte lägger två jobb för samma mejl. Texten med token ligger bara i jobbets payload tills utskicket är avgjort.

/** Ett mejl till deltagaren med bestämt id. body = hela texten med engångslänkens sökväg (/puls/<token>). */
export type FixedMail = CampaignMail;

const isUnique = (e: unknown): boolean => !!e && typeof e === "object" && (e as { code?: unknown }).code === "23505";
/** Mottagaren i utskicksloggen – adressen slås upp när mejlet skickas och sparas aldrig (sender.ts). */
const PARTICIPANT_EMAIL = "deltagare (e-post)";

async function insertSendJob(system: NotifyRepo, jobId: string, messageId: string, body: string, now: LocalDateTime, runAfter: LocalDateTime): Promise<boolean> {
  try {
    await system.table("jobs").insert({
      id: jobId, kind: SEND_MESSAGE, payload: { messageId, body }, status: "queued", attempts: 0, runAfter, lastError: null, createdAt: now, createdBy: null, finishedAt: null,
    });
    return true;
  } catch (e) {
    if (isUnique(e)) return false;
    throw e;
  }
}

/** Lägg mejlet i kön med sitt bestämda id och ett jobb. "exists" = id:t fanns redan (23505) – mejlet ligger redan i kön. */
export async function queueFixedMail(system: NotifyRepo, m: FixedMail, now: LocalDateTime, appUrl: string | null, jobStamp: string): Promise<"queued" | "exists"> {
  const body = absoluteLinks(m.body, appUrl);
  try {
    await system.table("outbound_messages").insert({
      id: m.messageId, createdAt: now, channel: "email", to: PARTICIPANT_EMAIL, template: m.template, subject: subjectFor(m.template, body, null),
      body: maskLinkTokens(body), caseId: m.caseId, status: "queued", sentAt: null, statusReason: null, providerMessageId: null,
    });
  } catch (e) {
    if (isUnique(e)) return "exists";
    throw e;
  }
  await insertSendJob(system, `job-${m.messageId}-${jobStamp}`, m.messageId, body, now, now);
  return "queued";
}


/**
 * Lägg ett mejl som spärrlistan stoppade, eller som misslyckades, i kön igen – med ett nytt jobb och hela texten. Jobbet läggs först
 * (en minut fram, så att ingen jobbkörning hinner ta det innan utskicket står i kön igen); finns jobbet redan (samma stämpel)
 * händer ingenting. Därefter villkoras utskicket på att det fortfarande är stoppat eller misslyckat. true = i kön igen.
 */
export async function requeueFixedMail(system: NotifyRepo, m: FixedMail, now: LocalDateTime, appUrl: string | null, jobStamp: string): Promise<boolean> {
  const row = await system.table("outbound_messages").get(m.messageId);
  if (!row || !canRequeueCampaignMail(row)) return false;
  const body = absoluteLinks(m.body, appUrl);
  if (!(await insertSendJob(system, `job-${m.messageId}-${jobStamp}`, m.messageId, body, now, addMinutes(now, 1)))) return false;
  const was = row.status === "failed" ? { status: "failed" as const } : { status: "suppressed" as const, statusReason: EMAIL_NOT_ALLOWED_REASON };
  const done = await system.table("outbound_messages").updateIf(m.messageId, was, { status: "queued", statusReason: null, providerMessageId: null });
  return !!done;
}

/** Ett nytt jobb för ett mejl som står i kön utan jobb (jobbet försvann). true = jobbet lades nu. */
export async function rekickFixedMail(system: NotifyRepo, m: FixedMail, now: LocalDateTime, appUrl: string | null, jobStamp: string): Promise<boolean> {
  return insertSendJob(system, `job-${m.messageId}-${jobStamp}`, m.messageId, absoluteLinks(m.body, appUrl), now, now);
}

/** Utskick som har ett jobb i kön eller som körs nu (payload.messageId). */
export async function liveSendMessageIds(system: NotifyRepo): Promise<Set<string>> {
  const rows = await system.table("jobs").pickJson(["status"], { messageId: ["payload", "messageId"] }, { kind: SEND_MESSAGE, status: { in: ["queued", "running"] } });
  return new Set(rows.map((r) => r.messageId).filter((x): x is string => typeof x === "string"));
}

/** Utskickskön för Puls & kvalitetsmätningen (src/features/puls/campaign.ts) – service role, appens klocka och MM_APP_URL. */
export function campaignMailer(system: NotifyRepo, now: LocalDateTime, appUrl: string | null): CampaignMailer {
  return {
    queue: (m, stamp) => queueFixedMail(system, m, now, appUrl, stamp),
    requeue: (m, stamp) => requeueFixedMail(system, m, now, appUrl, stamp),
    rekick: (m, stamp) => rekickFixedMail(system, m, now, appUrl, stamp),
    liveMessageIds: () => liveSendMessageIds(system),
  };
}
