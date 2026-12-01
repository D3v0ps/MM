// Kontrakt för området puls: Puls & kvalitetsmätningen (före 2026-11-25: pulsmätningen).
//
//   puls.link       -> PulseLinkView        deltagarens länk (/puls/:token?, publik): läget (öppen, använd, utgången eller saknas),
//                                           skalan och sista dagen – inga personuppgifter
//   puls.submit     (prototypens pulse.submit) svaret sparas (v2, skalan i svaret), länken förbrukas. "Ja" på fråga 5 blir en
//                   uppgift till samordnaren.
//   puls.campaigns  -> PulseCampaignsView   sidan Puls & kvalitetsmätning (/puls-och-kvalitet): utskicken i avtalet med antal –
//                                           samordnare, avtalsansvarig och chef (campaign-handlers.ts)
//
// Länken identifieras med sin token (sökvägen /puls/<token>); token lagras aldrig i klartext, bara som hash (pulse_invites.tokenHash).
// Utan token visas prototypens exempellänk (testdatat, demo_tags "pi-demo") – den finns inte i produktionsdatabasen.
// Deltagaren ser aldrig ärendenummer, namn eller coach. Länken skickas aldrig till skyddade ärenden (SPEC §7, CLAUDE.md punkt 8).
import { z } from "zod";
import { command, query, type Result } from "@/api/contract";
import { NAV, LOG, CASES, MGMT, START } from "@/api/invalidation";
import type { LocalDate, LocalDateTime } from "@/core/time";

export type PulseLinkState = "open" | "used" | "expired" | "missing";
export type PulseLinkView = {
  state: PulseLinkState;
  /** Skalans högsta värde för frågorna 1–4 (avtalets pulse.scaleMax, Botkyrka 6). */
  max: number;
  /** Länkens sista dag (gäller till och med 23.59). Null när länken saknas. */
  validThrough: LocalDate | null;
  /** Var insatsen hålls (kontoret, t.ex. "Alby") – visas i sidhuvudet. */
  location: string;
};
/** Token ur länken. Ett felaktigt format visas som "Länken fungerar inte" (inte som ett tekniskt fel). */
const TokenSchema = z.string().max(300);
export const pulseLink = query("puls.link", z.object({ token: TokenSchema.optional() })).returns<PulseLinkView>();

const Score = z.number().int().nullable();
export const pulseSubmit = command("puls.submit", z.object({
  token: TokenSchema.optional(),
  answers: z.object({
    q1: Score,
    q2: Score,
    q3: Score,
    q4: Score,
    q5: z.enum(["ja", "nej"]).nullable(),
  }),
  text: z.string().max(500),
}), { invalidates: ["puls.", MGMT, "kommun.chef", "coach.eventsPage", ...START, CASES, NAV, ...LOG] }).returns<Result<object, "not_found" | "used" | "expired" | "incomplete">>();

// ---------------------------------------------------------------- Sidan Puls & kvalitetsmätning (/puls-och-kvalitet)
/** Utskickets läge: Planerad (före första dagen), Pågår (till och med sista dagen), Avslutad. */
export type CampaignStatus = "planned" | "running" | "done";
/** Utskicken för ett mejl (det första eller påminnelsen) – bara antal. */
export type CampaignMailCounts = {
  /** Lämnade till e-postleverantören (outbound status sent). */
  sent: number;
  /** I kön. */
  queued: number;
  /** Stoppade av spärrlistan (MM_EMAIL_ALLOWLIST) – läggs i kön igen medan utskicket pågår. */
  blocked: number;
  /** Misslyckade eller stoppade av annat skäl (t.ex. en adress som inte går att använda). */
  failed: number;
};
export type CampaignView = {
  key: string;
  status: CampaignStatus;
  sendAt: LocalDateTime;
  remindAt: LocalDateTime | null;
  validThrough: LocalDate;
  /** Deltagare som fick en rad i utskicket (också de utan e-postadress). */
  participants: number;
  withoutEmail: number;
  responses: number;
  /** Svar delat med deltagare med e-postadress (null när ingen har fått länken). */
  responseRate: number | null;
  invite: CampaignMailCounts;
  reminder: CampaignMailCounts | null;
};
export type PulseCampaignsView = { campaigns: CampaignView[] };
/** Rollerna som läser sidan Puls & kvalitetsmätning (rutten, menyn och hanteraren). */
export const CAMPAIGN_READERS = ["samordnare", "avtalsansvarig", "chef"] as const;
export const pulseCampaignList = query("puls.campaigns", z.object({})).returns<PulseCampaignsView>();
