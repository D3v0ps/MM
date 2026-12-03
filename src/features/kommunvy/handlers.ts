// Hanterare för området kommunvy – Kommunens vy för Miljonbemanning (Karims beslut 2026-12-02). Registreras via
// src/api/handlers.ts. Läser med läsarens behörighet (ctx.repo): avtalen, kommunens användare i dem och deras medlemskap.
import { fail, ok } from "@/api/contract";
import { isCustomerRole, type CustomerRole } from "@/api/roles";
import { handleCommand, handleQuery } from "@/api/server";
import { VIEW_AS_ROLES, viewAsActor } from "@/api/view-as";
import { viewAsChoices, viewAsOpen, type ViewAsChoices, type ViewAsUser } from "./api";

handleQuery(viewAsChoices, { roles: VIEW_AS_ROLES }, async (ctx): Promise<ViewAsChoices> => {
  const a = ctx.actor;
  const contracts = (await ctx.repo.table("contracts").list()).filter((c) => a.role === "admin" || a.contractIds.includes(c.id));
  if (!contracts.length) return { contracts: [] };
  const [memberships, orgs] = await Promise.all([
    ctx.repo.table("memberships").list({ contractId: { in: contracts.map((c) => c.id) } }),
    ctx.repo.table("organizations").list(),
  ]);
  const customer = memberships.filter((m) => isCustomerRole(m.role));
  const ids = [...new Set(customer.map((m) => m.userId))];
  const profiles = new Map((ids.length ? await ctx.repo.table("profiles").list({ id: { in: ids } }) : []).map((p) => [p.id, p]));
  return {
    contracts: contracts
      .map((c) => {
        const roleOf = new Map<string, CustomerRole>();
        for (const m of customer.filter((x) => x.contractId === c.id)) {
          if (roleOf.get(m.userId) !== "kommun_enhetschef") roleOf.set(m.userId, m.role as CustomerRole);
        }
        const users = [...roleOf]
          .map(([userId, role]): ViewAsUser | null => {
            const p = profiles.get(userId);
            return p ? { userId, name: p.fullName, role, unit: p.customerUnit, active: p.active } : null;
          })
          .filter((u): u is ViewAsUser => !!u)
          .sort((x, y) => Number(y.role === "kommun_enhetschef") - Number(x.role === "kommun_enhetschef") || x.name.localeCompare(y.name, "sv"));
        return { id: c.id, name: c.name, customerName: orgs.find((o) => o.id === c.customerId)?.name ?? "", users };
      })
      .filter((c) => c.users.length > 0),
  };
});

/**
 * Öppna kommunens vy (tyst – flyttar inte demoklockan). Aktören byggs av kommunanvändarens medlemskap i läsarens avtal
 * (viewAsActor, samma funktion som varje anrop i vyn prövas med). Revisionsloggen: portal.view_as med läsaren som aktör,
 * kommunanvändarens id och avtalet – inga namn.
 */
handleCommand(viewAsOpen, { roles: VIEW_AS_ROLES, silent: true }, async (ctx, p) => {
  const actor = await viewAsActor(ctx, p.userId);
  const profile = actor ? await ctx.repo.table("profiles").get(actor.userId) : null;
  if (!actor || !profile) return fail("not_found", "Kommunanvändaren finns inte i dina avtal.");
  const org = await ctx.repo.table("organizations").get(profile.organizationId);
  await ctx.audit({
    action: "portal.view_as", entity: "profile", entityId: actor.userId, contractId: actor.contractIds[0] ?? null,
    details: { targetUserId: actor.userId, role: actor.role, contractIds: actor.contractIds },
  });
  return ok({
    actor,
    // Ingen e-postadress – skalet behöver bara namnet och enheten för raden "Kommunens vy: …" och portalens huvud.
    user: { id: actor.userId, name: profile.fullName, title: profile.title, email: "", orgName: org?.name ?? "", unit: profile.customerUnit },
  });
});
