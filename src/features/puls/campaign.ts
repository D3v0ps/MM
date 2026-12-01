// Puls & kvalitetsmätningens utskick (Karims beslut 2026-11-25): mejl till avtalets deltagare med en engångslänk, en påminnelse
// till dem som inte svarat och samma länk till och med sista dagen. Körs av jobbet pulse_campaign (src/server/jobs/pulse-campaign.ts)
// med ctx.system (systemsteg, service role) – inte i minnesläget: prototypen har decemberutskicket som testdata
// (src/data/seed/decisions-2026-11-25-puls.ts), och golvet (testklockans start) stoppar utskick i prototypen och testmiljön.
//
// Fönstret: från sendAt (standard 09:00, campaignAt) dag sendOn till och med validThrough 23:59, bara 08.00–20.00 på vardagar som
// inte är helgdagar (tabellen holidays). En körning som missas (natt, helg, helgdag, driftstopp) tas igen vid nästa tillåtna körning.
// Mottagarna: avtalets ärenden som startat senast utskicksdagen och inte avslutats före den (samma regel som "Aktiva under
// månaden"), också ärenden med uppehåll. Skyddade personuppgifter får inget (vilande spärr, CLAUDE.md punkt 8).
// En länk per ärende och utskick: id "pi-<nyckel>-<ärende>", tillfället "campaign:<nyckel>". En deltagare utan e-postadress får en
// rad med kanalen none (räknas som deltagare, inte i svarsfrekvensen). Token = ctx.crypto.linkToken(länkens id) – samma länk vid
// varje försök, bara SHA-256 sparas, och länken gäller till och med sista dagen 23:59 med ett svar per länk.
// Mejlen har bestämda id:n ("out-<länkens id>-invite" och "-reminder"): finns id:t (23505) ligger mejlet redan i kön. Ett mejl
// räknas som skickat bara när utskicket har status sent. Mejl som spärrlistan stoppade (MM_EMAIL_ALLOWLIST) eller som misslyckades
// läggs i kön igen medan utskicket pågår – en spärrlista som tas bort 09.05 når ändå alla. Påminnelsen går bara till länkar vars
// första mejl är skickat, som inte är besvarade och vars ärende inte har avslutats sedan – tidigast remindOn och lika många dagar
// efter det första mejlet som mellan sendOn och remindOn (reminderDueAt), så ett första mejl som gick sent får ändå en påminnelse
// medan länken gäller.
// Högst PULSE_CAMPAIGN_BATCH mejl per körning; resten tas av ett fortsättningsjobb. Varje avtal för sig: länkarna filtreras på
// avtalets ärenden, så två avtal med samma nyckel påverkar aldrig varandra.
// Texten i mejlet: frågan, länken, sista dagen och Miljonbemannings telefonnummer – inga personuppgifter och inget ärendenummer.
// Adressen slås upp när mejlet skickas (src/server/notify/sender.ts) och sparas aldrig.
import type { Ctx } from "@/api/server";
import { campaignAt, pulseCampaigns, type ContractConfig, type PulseCampaign } from "@/core/config";
import { hasEmail } from "@/core/contact";
import { isSystemSendTime } from "@/core/group-series";
import { addDays, dayOf, diffDays, diffMinutes, fmtDateFull, weekday, WEEKDAYS, type LocalDateTime } from "@/core/time";
import { uniq } from "@/core/util";
import type { Case, PulseInvite } from "@/data/schema";
import { CONTACT_PHONE } from "@/features/_shared/contact";
import { EMAIL_NOT_ALLOWED_REASON } from "@/features/_shared/messaging-port";
import { pulseTokenHash } from "./token";

/** Högst så många mejl per körning (resten tas av ett fortsättningsjobb). */
export const PULSE_CAMPAIGN_BATCH = 150;
/** Mallarna (src/server/notify/templates.ts). */
export const CAMPAIGN_TEMPLATE = { invite: "puls_kampanj", reminder: "puls_paminnelse" } as const;
export type CampaignMailKind = keyof typeof CAMPAIGN_TEMPLATE;

export const campaignOccasion = (key: string): `campaign:${string}` => `campaign:${key}`;
export const campaignInviteId = (key: string, caseId: string): string => `pi-${key}-${caseId}`;
export const campaignMessageId = (inviteId: string, kind: CampaignMailKind): string => `out-${inviteId}-${kind}`;
/** Sista minuten länken gäller. */
export const campaignEnd = (c: Pick<PulseCampaign, "validThrough">): LocalDateTime => `${c.validThrough}T23:59`;

/** Får systemet skicka nu: vardag som inte är helgdag, 08.00–20.00 (Stockholms tid). */
export function sendWindowOpen(now: LocalDateTime, holidays: ReadonlySet<string>): boolean {
  return weekday(now) < 5 && !holidays.has(dayOf(now)) && isSystemSendTime(now);
}

/**
 * Vad som gäller för utskicket nu (fönstret för dag och tid prövas för sig): det första mejlet från sendAt till sista dagen,
 * påminnelsen från remindOn. Golvet (testklockans start i prototypen och testmiljön): ett utskick som börjar före golvet skickas
 * aldrig – testdatat har det.
 */
export function campaignPhase(c: PulseCampaign, now: LocalDateTime, floor: LocalDateTime | null): { invite: boolean; reminder: boolean } {
  const start = campaignAt(c, c.sendOn);
  if ((floor && start < floor) || now < start || now > campaignEnd(c)) return { invite: false, reminder: false };
  return { invite: true, reminder: !!c.remindOn && now >= campaignAt(c, c.remindOn) };
}

/**
 * När påminnelsen för en länk tidigast går: lika många dagar efter det första mejlet som mellan sendOn och remindOn (Botkyrka en
 * vecka), på utskickets klockslag och aldrig före remindOn. Ett första mejl som gick sent (spärrlistan togs bort efter
 * påminnelsens tid, ett misslyckat mejl som gick dagen efter, en adress som kom till) får sin påminnelse en vecka efter – inte
 * direkt efter och inte aldrig. null = utskicket har ingen påminnelse. Efter sista dagen skickas ingenting (campaignPhase).
 */
export function reminderDueAt(c: Pick<PulseCampaign, "sendOn" | "remindOn" | "sendAt">, firstSentAt: LocalDateTime): LocalDateTime | null {
  if (!c.remindOn) return null;
  const day = addDays(dayOf(firstSentAt), diffDays(c.sendOn, c.remindOn));
  return campaignAt(c, day > c.remindOn ? day : c.remindOn);
}

/** Planerad, pågår eller avslutad. */
export function campaignStatus(c: PulseCampaign, now: LocalDateTime): "planned" | "running" | "done" {
  return now < campaignAt(c, c.sendOn) ? "planned" : now <= campaignEnd(c) ? "running" : "done";
}

/** Behöver något avtal ett utskick nu? (Jobbet läggs bara då.) */
export function campaignsMaySend(configs: readonly (ContractConfig | null | undefined)[], now: LocalDateTime, holidays: ReadonlySet<string>, floor: LocalDateTime | null): boolean {
  if (!sendWindowOpen(now, holidays)) return false;
  return configs.some((cfg) => pulseCampaigns(cfg).some((c) => campaignPhase(c, now, floor).invite));
}

/**
 * Mottagarna: avtalets ärenden som startat senast utskicksdagen och inte avslutats före den (samma regel som "Aktiva under
 * månaden"). Ärenden med uppehåll kommer med. Sorterade på id.
 */
export function campaignRecipients(cases: readonly Case[], c: Pick<PulseCampaign, "sendOn">): Case[] {
  return cases
    .filter((x) => x.status !== "declined" && !!x.startDate && x.startDate <= c.sendOn && (!x.endDate || x.endDate >= c.sendOn))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** "söndag 3 januari 2027" */
const lastDayText = (day: string): string => `${WEEKDAYS[weekday(day)]} ${fmtDateFull(day)}`;

/**
 * Mejlets text (samma i det första mejlet och påminnelsen). Länken är en sökväg – servern gör den till en fullständig adress med
 * MM_APP_URL och sparar den maskerad i utskicksloggen. Inga personuppgifter, inget ärendenummer.
 */
export function campaignMailBody(token: string, c: Pick<PulseCampaign, "validThrough">): string {
  return [
    "Hej! Vad tycker du om Miljonbemanning? Svara på sex korta frågor. Det är frivilligt att svara.",
    `Svara här: /puls/${token}`,
    `Länken gäller till och med ${lastDayText(c.validThrough)}.`,
    ...(CONTACT_PHONE ? [`Frågor? Ring ${CONTACT_PHONE}.`] : []),
  ].join("\n\n");
}

/** Får mejlet läggas i kön igen? Bara när spärrlistan stoppade det (MM_EMAIL_ALLOWLIST) eller när det misslyckades. */
export const canRequeueCampaignMail = (row: { status: string; statusReason?: string | null }): boolean =>
  row.status === "failed" || (row.status === "suppressed" && row.statusReason === EMAIL_NOT_ALLOWED_REASON);

/** Ett mejl med bestämt id. body = hela texten med länkens sökväg och token. */
export type CampaignMail = { messageId: string; caseId: string; template: string; body: string };

/**
 * Utskickskön (servern: src/server/notify/queue.ts – queueFixedMail, requeueFixedMail, rekickFixedMail, liveSendMessageIds).
 * stamp = jobbets tidsstämpel: samma stämpel ger samma jobb-id, så en körning lägger aldrig två jobb för samma mejl.
 */
export type CampaignMailer = {
  /** Lägg mejlet i kön. "exists" = id:t fanns redan (23505) – mejlet ligger redan i kön. */
  queue(m: CampaignMail, stamp: string): Promise<"queued" | "exists">;
  /** Lägg ett stoppat (spärrlistan) eller misslyckat mejl i kön igen med hela texten. false = läget hade ändrats. */
  requeue(m: CampaignMail, stamp: string): Promise<boolean>;
  /** Ett nytt jobb för ett mejl som står i kön utan jobb. */
  rekick(m: CampaignMail, stamp: string): Promise<boolean>;
  /** Utskick som har ett jobb i kön eller som körs nu. */
  liveMessageIds(): Promise<Set<string>>;
};

export type CampaignRunOpts = { mailer: CampaignMailer; floor: LocalDateTime | null; limit?: number };
/** Utfallet: bara antal. more = fler mejl väntar (fortsättningsjobbet). */
export type CampaignRun = { invites: number; mails: number; reminders: number; requeued: number; more: boolean };

const isUnique = (e: unknown): boolean => !!e && typeof e === "object" && (e as { code?: unknown }).code === "23505";
/** Ett mejl i kön som saknar jobb räknas som förlorat först efter så här många minuter (det andra steget kan pågå just då). */
const LOST_AFTER_MINUTES = 5;

/** Kör utskicken som gäller nu i alla aktiva avtal. Idempotent: en ny körning lägger bara det som fattas. */
export async function runPulseCampaigns(ctx: Ctx, o: CampaignRunOpts): Promise<CampaignRun> {
  const s = ctx.system;
  const now = ctx.now();
  const limit = Math.max(1, o.limit ?? PULSE_CAMPAIGN_BATCH);
  const run: CampaignRun = { invites: 0, mails: 0, reminders: 0, requeued: 0, more: false };
  const holidays = new Set((await s.table("holidays").list({ date: dayOf(now) })).map((h) => h.date));
  if (!sendWindowOpen(now, holidays)) return run;
  const period = now.slice(0, 15);
  const today = dayOf(now);
  let live: Set<string> | null = null;
  const contracts = await s.table("contracts").list({ status: "active" }, { orderBy: "id" });
  for (const contract of contracts) {
    const active = pulseCampaigns(contract.config).filter((c) => campaignPhase(c, now, o.floor).invite);
    if (!active.length) continue;
    const cases = await s.table("cases").list({ contractId: contract.id });
    if (!cases.length) continue;
    const caseById = new Map(cases.map((c) => [c.id, c]));
    for (const c of active) {
      if (run.mails >= limit) {
        run.more = true;
        return run;
      }
      const before = { ...run };
      const occasion = campaignOccasion(c.key);
      const phase = campaignPhase(c, now, o.floor);
      const recipients = campaignRecipients(cases, c);
      const recipientIds = new Set(recipients.map((x) => x.id));
      const personIds = uniq(recipients.map((x) => x.personId));
      // ctx.system: bara om e-postadressen finns och den vilande spärren – adressen läses inte här.
      const persons = new Map(personIds.length ? (await s.table("persons").pick(["email", "protectedIdentity"], { id: { in: personIds } })).map((p) => [p.id, p]) : []);
      // Avtalets länkar i utskicket – filtrerade på avtalets ärenden (två avtal kan ha samma nyckel).
      const invites = new Map(
        (await s.table("pulse_invites").list({ caseId: { in: cases.map((x) => x.id) }, occasion })).map((i) => [i.id, i]),
      );
      // Utskicken i utskicket: mallarnas rader, sedan bara de bestämda id:na för avtalets länkar.
      const out = new Map(
        (await s.table("outbound_messages").pick(["status", "statusReason", "sentAt", "createdAt", "caseId"], { template: { in: Object.values(CAMPAIGN_TEMPLATE) } })).map((r) => [r.id, r]),
      );
      const mail = async (inv: PulseInvite, kind: CampaignMailKind): Promise<boolean> => {
        const messageId = campaignMessageId(inv.id, kind);
        const row = out.get(messageId);
        const m: CampaignMail = { messageId, caseId: inv.caseId, template: CAMPAIGN_TEMPLATE[kind], body: campaignMailBody(ctx.crypto.linkToken(inv.id), c) };
        if (!row) return (await o.mailer.queue(m, period)) === "queued";
        if (canRequeueCampaignMail(row)) {
          // Spärrlistan: igen nästa tiominutersperiod. Misslyckat: högst en gång om dagen (en adress som inte går att använda).
          const ok = await o.mailer.requeue(m, row.status === "failed" ? today : period);
          if (ok) run.requeued++;
          return ok;
        }
        if (row.status === "queued" && diffMinutes(row.createdAt, now) >= LOST_AFTER_MINUTES) {
          live ??= await o.mailer.liveMessageIds();
          if (!live.has(messageId)) return o.mailer.rekick(m, period);
        }
        return false;
      };

      // Det första mejlet: en länk per mottagare.
      for (const cs of recipients) {
        if (run.mails >= limit) {
          run.more = true;
          break;
        }
        const person = persons.get(cs.personId);
        if (!person || person.protectedIdentity) continue;
        const id = campaignInviteId(c.key, cs.id);
        const email = hasEmail(person.email);
        let inv = invites.get(id) ?? null;
        if (!inv) {
          const row: PulseInvite = {
            id, caseId: cs.id, tokenHash: email ? await pulseTokenHash(ctx.crypto.linkToken(id)) : null, channel: email ? "email" : "none", language: "sv",
            occasion, sentAt: now, expiresAt: campaignEnd(c), usedAt: null,
          };
          try {
            inv = await s.table("pulse_invites").insert(row);
            run.invites++;
          } catch (e) {
            if (!isUnique(e)) throw e;
            inv = await s.table("pulse_invites").get(id);
          }
          if (!inv) continue;
          invites.set(id, inv);
        } else if (inv.channel === "none" && email && !inv.usedAt) {
          // E-postadressen kom till efter utskicket: länken får token och mejlet går vid den här körningen.
          inv = await s.table("pulse_invites").update(id, { channel: "email", tokenHash: await pulseTokenHash(ctx.crypto.linkToken(id)) });
          invites.set(id, inv);
        }
        if (inv.channel !== "email" || inv.usedAt) continue;
        if (await mail(inv, "invite")) run.mails++;
      }

      // Påminnelsen: bara länkar vars första mejl är skickat (och har hunnit vara ute lika länge som mellan sendOn och remindOn –
      // reminderDueAt), som inte är besvarade och vars ärende är öppet.
      if (phase.reminder && c.remindOn && !run.more) {
        for (const inv of [...invites.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
          if (run.mails >= limit) {
            run.more = true;
            break;
          }
          if (inv.channel !== "email" || inv.usedAt || !recipientIds.has(inv.caseId)) continue;
          const cs = caseById.get(inv.caseId);
          const person = cs ? persons.get(cs.personId) : null;
          if (!cs || cs.status === "closed" || !person || person.protectedIdentity) continue;
          const first = out.get(campaignMessageId(inv.id, "invite"));
          if (!first || first.status !== "sent" || !first.sentAt) continue;
          const due = reminderDueAt(c, first.sentAt);
          if (!due || now < due) continue;
          if (await mail(inv, "reminder")) {
            run.mails++;
            run.reminders++;
          }
        }
      }

      const did = { invites: run.invites - before.invites, mails: run.mails - before.mails, reminders: run.reminders - before.reminders, requeued: run.requeued - before.requeued };
      if (did.invites || did.mails) {
        // Bara nyckeln och antalen – inga ärenden, namn eller adresser.
        await ctx.audit({ action: "pulse.campaign_sent", entity: "contract", entityId: contract.id, contractId: contract.id, details: { key: c.key, ...did } });
      }
    }
  }
  return run;
}
