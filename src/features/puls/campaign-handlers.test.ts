// Sidan Puls & kvalitetsmätning (puls.campaigns, Karims beslut 2026-11-25): bara samordnare, avtalsansvarig och chef, bara antal,
// strikt avgränsat till läsarens avtal. Testdatat har decemberutskicket (seed/decisions-2026-11-25-puls.ts). Påhittade uppgifter.
import { describe, expect, it } from "vitest";
import { ApiError } from "@/api/server";
import type { Contract } from "@/data/schema";
import { EMAIL_NOT_ALLOWED_REASON } from "@/features/_shared/messaging-port";
import { testRuntime } from "../admin/test-runtime";
import "./campaign-handlers";
import { pulseCampaignList } from "./api";

describe("puls.campaigns", () => {
  it("samordnare, avtalsansvarig och chef ser decemberutskicket med antalen – inga namn, adresser eller svar", async () => {
    const rt = testRuntime();
    for (const [id, role] of [["u-sara", "samordnare"], ["u-johan", "avtalsansvarig"], ["u-karin", "chef"]] as const) {
      const v = await rt.query(pulseCampaignList, {}, rt.as(id, role));
      expect(v.campaigns).toHaveLength(1);
      const c = v.campaigns[0];
      expect(c).toMatchObject({
        key: "2026-12", status: "done", sendAt: "2026-12-14T09:00", remindAt: "2026-12-21T09:00", validThrough: "2027-01-03",
        participants: 82, withoutEmail: 1, responses: 49,
        invite: { sent: 81, queued: 0, blocked: 0, failed: 0 }, reminder: { sent: 48, queued: 0, blocked: 0, failed: 0 },
      });
      expect(c.responseRate).toBeCloseTo(49 / 81);
      expect(JSON.stringify(v)).not.toMatch(/case-|BOT-|@|•/);
    }
  });

  it("andra roller får inte läsa sidan", async () => {
    const rt = testRuntime();
    for (const [id, role] of [["u-amira", "coach"], ["u-lars", "ekonom"], ["u-robin", "admin"], ["k-maria", "kommun_handlaggare"], ["deltagare", "deltagare"]] as const) {
      await expect(rt.query(pulseCampaignList, {}, rt.as(id, role)), role).rejects.toBeInstanceOf(ApiError);
    }
  });

  it("läget: Planerad före första mejlet, Pågår till och med sista dagen, Avslutad efter", async () => {
    for (const [at, status] of [["2026-12-14T08:59", "planned"], ["2026-12-14T09:00", "running"], ["2027-01-03T23:59", "running"], ["2027-01-04T00:00", "done"]] as const) {
      const rt = testRuntime(at);
      expect([at, (await rt.query(pulseCampaignList, {}, rt.as("u-sara", "samordnare"))).campaigns[0].status]).toEqual([at, status]);
    }
  });

  it("spärrlistan och misslyckade mejl räknas för sig; ett annat avtal med samma nyckel räknas aldrig med", async () => {
    const rt = testRuntime();
    const out = rt.rows("outbound_messages");
    const firstInvite = out.find((m) => m.template === "puls_kampanj")!;
    const firstReminder = out.find((m) => m.template === "puls_paminnelse")!;
    rt.store.updateRow("outbound_messages", firstInvite.id, { status: "suppressed", statusReason: EMAIL_NOT_ALLOWED_REASON, sentAt: null });
    rt.store.updateRow("outbound_messages", firstReminder.id, { status: "failed", statusReason: "Resend svarade 422 (validation_error)" });
    // Ett annat avtal med samma utskicksnyckel: dess länk, svar och mejl syns inte i Botkyrkas siffror.
    const bot = rt.rows("contracts")[0];
    rt.store.insertRow("contracts", { ...(structuredClone(bot) as Contract), id: "c-two", contractNumber: "999", casePrefix: "TVA" });
    const other = rt.rows("cases")[0];
    rt.store.insertRow("cases", { ...structuredClone(other), id: "case-two", contractId: "c-two", caseNumber: "TVA-26-0001" });
    rt.store.insertRow("pulse_invites", { id: "pi-2026-12-case-two", caseId: "case-two", tokenHash: "x", channel: "email", language: "sv", occasion: "campaign:2026-12", sentAt: "2026-12-14T09:00", expiresAt: "2027-01-03T23:59", usedAt: "2026-12-15T10:00" });
    rt.store.insertRow("outbound_messages", { ...structuredClone(firstInvite), id: "out-pi-2026-12-case-two-invite", caseId: "case-two", status: "sent" });
    const v = (await rt.query(pulseCampaignList, {}, rt.as("u-karin", "chef"))).campaigns[0];
    expect(v).toMatchObject({ participants: 82, responses: 49, invite: { sent: 80, queued: 0, blocked: 1, failed: 0 }, reminder: { sent: 47, queued: 0, blocked: 0, failed: 1 } });
  });
});
