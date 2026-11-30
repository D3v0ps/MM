// Hanteraren för sidan Puls & kvalitetsmätning (/puls-och-kvalitet, Karims beslut 2026-11-25): utskicken i avtalet med läge,
// datum och antal – samordnare, avtalsansvarig och chef. Registreras via src/api/handlers.ts – importeras aldrig av skärmar.
//
// ctx.system: sidan visar bara antal (deltagare, utan e-postadress, svar, mejl per läge) – inga rader, namn, adresser eller svar.
// Länkarna, svaren och utskicken filtreras strikt på avtalets ärenden och på utskickets bestämda id:n, så ett annat avtal (också
// med samma nyckel) räknas aldrig med. Samordnaren läser utskicksloggen själv; avtalsansvarig och chef får bara antalen.
import { ApiError, handleQuery, type Ctx } from "@/api/server";
import { campaignAt, isOperational, pulseCampaigns, type PulseCampaign } from "@/core/config";
import { isPulseSend } from "@/core/pulse";
import type { Contract, OutboundMessage, PulseInvite } from "@/data/schema";
import { EMAIL_NOT_ALLOWED_REASON } from "@/features/_shared/messaging-port";
import { pulseCampaignList, type CampaignMailCounts, type CampaignView } from "./api";
import { campaignMessageId, campaignOccasion, campaignStatus, CAMPAIGN_TEMPLATE, type CampaignMailKind } from "./campaign";

export const CAMPAIGN_READERS = ["samordnare", "avtalsansvarig", "chef"] as const;

/** Avtalet som sidan gäller: användarens första aktiva avtal där ärenden hanteras (som ledningsvyn). */
async function actorContract(ctx: Ctx): Promise<Contract> {
  for (const id of ctx.actor.contractIds) {
    const c = await ctx.repo.table("contracts").get(id);
    if (c && c.status === "active" && isOperational(c.config)) return c;
  }
  throw new ApiError(404, "no_contract", "Det finns inget aktivt avtal att visa.");
}

type OutRow = Pick<OutboundMessage, "id" | "status" | "statusReason">;
function mailCounts(rows: readonly (OutRow | undefined)[]): CampaignMailCounts {
  const c: CampaignMailCounts = { sent: 0, queued: 0, blocked: 0, failed: 0 };
  for (const r of rows) {
    if (!r) continue;
    if (r.status === "sent") c.sent++;
    else if (r.status === "queued") c.queued++;
    else if (r.status === "suppressed" && r.statusReason === EMAIL_NOT_ALLOWED_REASON) c.blocked++;
    else c.failed++;
  }
  return c;
}

function campaignView(c: PulseCampaign, invites: readonly PulseInvite[], answered: ReadonlySet<string>, out: ReadonlyMap<string, OutRow>, now: string): CampaignView {
  const sends = invites.filter(isPulseSend);
  const responses = invites.filter((i) => answered.has(i.id)).length;
  const rows = (kind: CampaignMailKind) => invites.filter((i) => i.channel === "email").map((i) => out.get(campaignMessageId(i.id, kind)));
  return {
    key: c.key,
    status: campaignStatus(c, now),
    sendAt: campaignAt(c, c.sendOn),
    remindAt: c.remindOn ? campaignAt(c, c.remindOn) : null,
    validThrough: c.validThrough,
    participants: invites.length,
    withoutEmail: invites.filter((i) => i.channel === "none").length,
    responses,
    responseRate: sends.length ? sends.filter((i) => answered.has(i.id)).length / sends.length : null,
    invite: mailCounts(rows("invite")),
    reminder: c.remindOn ? mailCounts(rows("reminder")) : null,
  };
}

handleQuery(pulseCampaignList, { roles: CAMPAIGN_READERS }, async (ctx) => {
  const contract = await actorContract(ctx);
  const campaigns = pulseCampaigns(contract.config);
  if (!campaigns.length) return { campaigns: [] };
  // ctx.system: bara antal lämnas ut (se ovan). Avtalets ärenden avgränsar allt.
  const caseIds = (await ctx.system.table("cases").pick(["contractId"], { contractId: contract.id })).map((c) => c.id);
  if (!caseIds.length) return { campaigns: campaigns.map((c) => campaignView(c, [], new Set(), new Map(), ctx.now())) };
  const occasions = campaigns.map((c) => campaignOccasion(c.key));
  const invites = await ctx.system.table("pulse_invites").list({ caseId: { in: caseIds }, occasion: { in: occasions } });
  const answered = new Set(
    invites.length ? (await ctx.system.table("pulse_responses").pick(["inviteId"], { inviteId: { in: invites.map((i) => i.id) } })).map((r) => r.inviteId) : [],
  );
  // Utskicken: mallarnas rader, sedan bara de bestämda id:na för avtalets länkar (campaignView slår upp per id).
  const out = new Map(
    (await ctx.system.table("outbound_messages").pick(["status", "statusReason"], { template: { in: Object.values(CAMPAIGN_TEMPLATE) } })).map((r) => [r.id, r]),
  );
  return {
    campaigns: campaigns.map((c) => campaignView(c, invites.filter((i) => i.occasion === campaignOccasion(c.key)), answered, out, ctx.now())),
  };
});
