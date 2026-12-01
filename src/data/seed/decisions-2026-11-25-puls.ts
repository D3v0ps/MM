// Steg efter mappningen: Puls & kvalitetsmätningen i testdatat (Karims beslut 2026-11-25, påhittade uppgifter). Prototypens
// tillstånd (createProtoState) och generatorerna ändras inte, så slumpen och ordningen ligger kvar – paritetstestet mot den gamla
// prototypen jämför dem, och testerna som jämför med facit tar bort utskicket först (withoutPulseCampaign).
//
//   Decemberutskicket  som om jobbet pulse_campaign hade skickat det: en länk per mottagare (samma regel som jobbet,
//                      campaignRecipients – 82 deltagare), mejlet måndag 14 december 09.00 till de 81 med e-postadress (en saknar),
//                      påminnelsen måndag 21 december 09.00 till de 48 vars mejl gick, som inte hade svarat och vars ärende inte hade
//                      avslutats, och 49 svar (20 före påminnelsen, 29 efter). Svaren är v2 (skalan 1–6 i svaret) och neutrala:
//                      ingen vill bli kontaktad och inget lågt betyg på kontakten med coachen efter 1 januari – testdatats flaggor
//                      (samordnarens kontaktönskemål och chefens låga betyg) är oförändrade. Utskicksloggen har texten med maskerad
//                      token; länkarnas token är testdatats (TEST_PNR_CRYPTO.linkToken) och bara SHA-256 sparas.
//   Exempellänken      prototypens pulslänk (pi-demo) gäller till och med sista dagen 23.59, som utskickets länkar.
// Golvet (testklockans start 2027-02-01) gör att jobbet aldrig skickar utskicket på nytt i prototypen och testmiljön.
import { BOTKYRKA_CONFIG, campaignAt, pulseCampaigns } from "@/core/config";
import { hasEmail } from "@/core/contact";
import { maskLinkTokens } from "@/core/link-tokens";
import { addMinutes, type LocalDateTime } from "@/core/time";
import { campaignEnd, campaignInviteId, campaignMailBody, campaignMessageId, campaignOccasion, campaignRecipients, CAMPAIGN_TEMPLATE } from "@/features/puls/campaign";
import { sha256Hex } from "@/features/rost/sha256";
import type { Db, OutboundMessage, PulseAnswersV2, PulseInvite, PulseResponse } from "../schema";
import { TEST_PNR_CRYPTO } from "./pnr";

/** Utskicket i testdatat (avtalets decemberutskick). */
const CAMPAIGN = pulseCampaigns(BOTKYRKA_CONFIG).find((c) => c.key === "2026-12")!;
const CONTRACT = "c-bot";
const SUBJECT = { invite: "Vad tycker du om Miljonbemanning?", reminder: "Påminnelse: Vad tycker du om Miljonbemanning?" } as const;
/** Antal svar före påminnelsen och efter. */
const EARLY_ANSWERS = 20;
const LATE_ANSWERS = 29;

/** Deterministisk slump (mulberry32) – samma testdata varje gång. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pickWeighted = (r: () => number, w: [number, number][]): number => {
  const total = w.reduce((s, [, x]) => s + x, 0);
  let x = r() * total;
  for (const [v, n] of w) if ((x -= n) < 0) return v;
  return w[w.length - 1][0];
};

/** Utskickets rader i testdatat (för withoutPulseCampaign och testerna). */
export const isSeedCampaignRow = (id: string): boolean => id.startsWith(`pi-${CAMPAIGN.key}-`) || id.startsWith(`out-pi-${CAMPAIGN.key}-`) || id.startsWith(`pr-${CAMPAIGN.key}-`) || id.startsWith(`log-puls-${CAMPAIGN.key}-`);

/** Karims beslut 2026-11-25: decemberutskicket som om det hade skickats. */
export function applyDecisions20261125Puls(db: Db): void {
  const r = rng(20261214);
  const sendAt = campaignAt(CAMPAIGN, CAMPAIGN.sendOn);
  const remindAt = campaignAt(CAMPAIGN, CAMPAIGN.remindOn!);
  const occasion = campaignOccasion(CAMPAIGN.key);
  const persons = new Map(db.persons.map((p) => [p.id, p]));
  const recipients = campaignRecipients(db.cases.filter((c) => c.contractId === CONTRACT), CAMPAIGN).filter((c) => !persons.get(c.personId)?.protectedIdentity);
  const invites: PulseInvite[] = recipients.map((c) => {
    const id = campaignInviteId(CAMPAIGN.key, c.id);
    const email = hasEmail(persons.get(c.personId)?.email);
    return {
      id, caseId: c.id, tokenHash: email ? sha256Hex(TEST_PNR_CRYPTO.linkToken(id)) : null, channel: email ? "email" : "none", language: "sv", occasion,
      sentAt: sendAt, expiresAt: campaignEnd(CAMPAIGN), usedAt: null,
    };
  });
  const mail = (inv: PulseInvite, kind: "invite" | "reminder", at: LocalDateTime): OutboundMessage => ({
    id: campaignMessageId(inv.id, kind), createdAt: at, channel: "email", to: "deltagare (e-post)", template: CAMPAIGN_TEMPLATE[kind], subject: SUBJECT[kind],
    body: maskLinkTokens(campaignMailBody(TEST_PNR_CRYPTO.linkToken(inv.id), CAMPAIGN)), caseId: inv.caseId, status: "sent", sentAt: at, statusReason: null, providerMessageId: null,
  });
  const emailed = invites.filter((i) => i.channel === "email");
  // Ett mejl i taget, några sekunder isär – alla inom 09.00–09.03.
  const out: OutboundMessage[] = emailed.map((inv, i) => mail(inv, "invite", addMinutes(sendAt, Math.floor(i / 30))));
  const cases = new Map(db.cases.map((c) => [c.id, c]));
  const openAtReminder = emailed.filter((i) => {
    const c = cases.get(i.caseId);
    return !(c && c.closedAt && c.closedAt <= remindAt);
  });
  // Svar före påminnelsen: var tredje öppen länk (deterministiskt), högst EARLY_ANSWERS.
  const early = openAtReminder.filter((_, i) => i % 3 === 1).slice(0, EARLY_ANSWERS);
  const earlyIds = new Set(early.map((i) => i.id));
  const reminded = openAtReminder.filter((i) => !earlyIds.has(i.id));
  out.push(...reminded.map((inv, i) => mail(inv, "reminder", addMinutes(remindAt, Math.floor(i / 30)))));
  const late = reminded.filter((_, i) => i % 5 !== 2).slice(0, LATE_ANSWERS);

  const answer = (inv: PulseInvite, at: LocalDateTime): PulseResponse => {
    // Neutrala svar: kontakten med coachen 4–6 (inget lågt betyg), ingen vill bli kontaktad.
    const answers: PulseAnswersV2 = {
      v: 2, max: 6, satisfiedFrom: 4,
      q1: pickWeighted(r, [[6, 30], [5, 38], [4, 17], [3, 9], [2, 4], [1, 2]]),
      q2: pickWeighted(r, [[6, 40], [5, 40], [4, 20]]),
      q3: pickWeighted(r, [[6, 25], [5, 35], [4, 22], [3, 12], [2, 4], [1, 2]]),
      q4: pickWeighted(r, [[6, 20], [5, 30], [4, 25], [3, 15], [2, 6], [1, 4]]),
      q5: "nej",
    };
    inv.usedAt = at;
    const c = cases.get(inv.caseId);
    return {
      id: `pr-${inv.id.slice(3)}`, inviteId: inv.id, caseId: inv.caseId, coachId: c?.leadCoachId ?? null, occasion, language: "sv", answers, text: "",
      contactRequested: false, submittedAt: at,
    };
  };
  // Svarstider: före påminnelsen 14–20 december, efter påminnelsen 21 december – 3 januari (kvällar och dagtid).
  const timeIn = (from: LocalDateTime, days: number) => addMinutes(from, Math.floor(r() * days * 24 * 60));
  const responses = [
    ...early.map((inv) => answer(inv, timeIn(addMinutes(sendAt, 20), 6))),
    ...late.map((inv) => answer(inv, timeIn(addMinutes(remindAt, 20), 13))),
  ].sort((a, b) => (a.submittedAt < b.submittedAt ? -1 : a.submittedAt > b.submittedAt ? 1 : 0));

  db.pulse_invites.push(...invites);
  db.pulse_responses.push(...responses);
  db.outbound_messages.push(...out);
  // Revisionsloggen: en rad per körning med nyckeln och antalen (som jobbet) – inga ärenden, namn eller adresser.
  db.audit_log.push(
    { id: `log-puls-${CAMPAIGN.key}-invite`, occurredAt: sendAt, actorId: "system", action: "pulse.campaign_sent", entity: "contract", entityId: CONTRACT, contractId: CONTRACT,
      details: { key: CAMPAIGN.key, invites: invites.length, mails: emailed.length, reminders: 0, requeued: 0 } },
    { id: `log-puls-${CAMPAIGN.key}-reminder`, occurredAt: remindAt, actorId: "system", action: "pulse.campaign_sent", entity: "contract", entityId: CONTRACT, contractId: CONTRACT,
      details: { key: CAMPAIGN.key, invites: 0, mails: reminded.length, reminders: reminded.length, requeued: 0 } },
  );
  // Exempellänken gäller till och med sista dagen, som utskickets länkar.
  const demo = db.pulse_invites.find((i) => i.id === "pi-demo");
  if (demo) demo.expiresAt = `${demo.expiresAt.slice(0, 10)}T23:59`;
}

/**
 * Testdatat utan decemberutskicket – för jämförelser med den gamla prototypen (facit), som inte har det. Exempellänken får
 * tillbaka prototypens tid.
 */
export function withoutPulseCampaign(db: Db): Db {
  return {
    ...db,
    pulse_invites: db.pulse_invites.filter((i) => !isSeedCampaignRow(i.id)).map((i) => (i.id === "pi-demo" && i.expiresAt.endsWith("T23:59") ? { ...i, expiresAt: `${i.expiresAt.slice(0, 10)}T08:00` } : i)),
    pulse_responses: db.pulse_responses.filter((x) => !isSeedCampaignRow(x.id)),
    outbound_messages: db.outbound_messages.filter((x) => !isSeedCampaignRow(x.id)),
    audit_log: db.audit_log.filter((x) => !isSeedCampaignRow(x.id)),
  };
}
