// Datainläsning för kommunens portal. Bara för hanterare – importeras aldrig av skärmar.
// Allt läses via ctx.repo (policyn i minnet, RLS i produktion) om inget annat står vid anropet.
// Behörighet och namn per ärende kommer från rapportområdets viewerFor (samma regler som caseAccess i src/core/access.ts).
import { isUnitManager } from "@/api/roles";
import type { Ctx } from "@/api/server";
import { DISTRICT_NOT_GIVEN, districtLabel, districtsOf, isOperational, type OperationalConfig, phaseName, requireOperational } from "@/core/config";
import { areaName, endReasonLabel, reportKindLabel } from "@/core/labels";
import { avropDue, firstMeetingDue } from "@/core/sla";
import type { Case, Contract, ContractArea, Message, Profile, Report } from "@/data/schema";
import { pendingCorrection, viewerFor, type Viewer } from "../rapporter/load";
import { confirmationMeetingAt } from "../rapporter/model";
import { deliveredOk } from "../rapporter/report-helpers";
import type { KomCase, KomMessage, KomReportRow } from "./api";
import { reportTitle, weekRangeText } from "./texts";

/** "Maria Ekdahls", "Lars Nyströms" – men "Hans Andersson" utan extra s (svensk genitiv). */
const genitive = (name: string): string => (/[sxz]$/i.test(name) ? name : `${name}s`);

/** Miljonbemanning i portalens texter ("Amira Haddad, Miljonbemanning"). */
const SUPPLIER_SHORT = "Miljonbemanning";

export type KomContext = {
  me: Profile | null;
  /** Kommunens namn (användarens organisation), t.ex. "Botkyrka kommun". */
  customerName: string;
  customerOrgId: string | null;
  contracts: Map<string, Contract>;
  cfg(contractId: string): OperationalConfig;
  /** Avtalet som beställningar görs i: det första aktiva avtalet med driftkonfiguration (samma som arenden.caseCreate). */
  active: Contract | null;
  areas: ContractArea[];
  profiles: Map<string, Profile>;
  name(userId: string | null | undefined): string;
};

/** Användaren, kommunen, avtalen och de användare som läsaren får se (MB-personal och kommunens användare i avtalet). */
export async function komContext(ctx: Ctx): Promise<KomContext> {
  const [me, contracts, areas, profiles] = await Promise.all([
    ctx.repo.table("profiles").get(ctx.actor.userId),
    ctx.repo.table("contracts").list(),
    ctx.repo.table("contract_areas").list(),
    ctx.repo.table("profiles").list(),
  ]);
  const org = me ? await ctx.repo.table("organizations").get(me.organizationId) : null;
  const byId = new Map(contracts.map((c) => [c.id, c]));
  const cfgs = new Map<string, OperationalConfig>();
  const cfg = (id: string): OperationalConfig => {
    let v = cfgs.get(id);
    if (!v) {
      const c = byId.get(id);
      if (!c) throw new Error(`Avtalet ${id} saknas eller är inte tillgängligt`);
      v = requireOperational(c.config);
      cfgs.set(id, v);
    }
    return v;
  };
  const active = ctx.actor.contractIds.map((id) => byId.get(id)).find((c) => !!c && c.status === "active" && isOperational(c.config)) ?? null;
  const pmap = new Map(profiles.map((p) => [p.id, p]));
  return {
    me, customerName: org?.name ?? "", customerOrgId: me?.organizationId ?? null,
    contracts: byId, cfg, active, areas, profiles: pmap,
    name: (id) => (id ? (pmap.get(id)?.fullName ?? "–") : "–"),
  };
}

/**
 * Ärenden som läsaren har åtkomst till (prototypens sel.visibleCases). Vilande spärr för skyddade personuppgifter
 * (beslut 2026-10-07): ett ärende där handläggaren bara skulle ha nivån restricted/none visas inte (fail-closed) – det
 * avgör viewerFor; här filtreras bara på avtalen. Före starten är raderna firstMeetingAt ärendets möte – det flyttade efter en
 * registrering. Kommunen ska se mötet ur orderbekräftelsen: skicka raderna genom confirmedMeetings och komCase.
 */
export async function visibleCases(ctx: Ctx): Promise<Case[]> {
  const cases = await ctx.repo.table("cases").list();
  return cases.filter((c) => ctx.actor.contractIds.includes(c.contractId));
}

/**
 * Första mötet som kommunen har i orderbekräftelsen, per ärende som inte har startat (Karims beslut 2026-11-27): bokas mötet om
 * efter att deltagaren inte kom flyttas bara mötet, och kommunen behåller orderbekräftelsen med det ursprungliga mötet – portalen
 * visar samma möte tills insatsen startar. Läses via behörigheten (kommunen läser orderbekräftelser som levererats till den).
 * Bara ärenden där den levererade orderbekräftelsen är fryst med mötet (confirmationMeetingAt) – annars visar orderbekräftelsen
 * ärendets möte, som portalen. Handläggaren som skapade kontot efter beställningen är mottagare sedan självregistreringen
 * (linkCasesToProfile).
 *
 * VARJE fråga där kommunen läser ett ärendes första möte måste gå via den här funktionen (komCase med meetings). Databasens väg
 * – vyn cases_public ur mm.visible_cases() och policy.ts/MemoryRepo som speglar den – visar fortfarande ärendets första möte, också
 * det flyttade: att maska det där är en databasändring som väntar på Karims besked (SPEC §7.4, öppen fråga från granskningen
 * 2026-11-30).
 */
export async function confirmedMeetings(ctx: Ctx, cases: readonly Case[]): Promise<Map<string, string | null>> {
  const open = cases.filter((c) => !c.startDate && c.firstMeetingAt);
  const out = new Map<string, string | null>();
  if (!open.length) return out;
  const reps = (await ctx.repo.table("reports").list({ caseId: { in: open.map((c) => c.id) }, kind: "order_confirmation" })).filter(deliveredOk);
  for (const c of open) {
    const r = reps.filter((x) => x.caseId === c.id).sort((a, b) => (b.version || 1) - (a.version || 1))[0];
    const at = r ? confirmationMeetingAt(r) : undefined;
    if (at !== undefined) out.set(c.id, at);
  }
  return out;
}

/**
 * Ärendet som kommunen ser det (namnet enligt behörigheten). Inget yrkesspår och ingen fas (beslut 2026-10-09) – listans
 * rad lägger till fasen med komPhase. meetings = första mötet ur orderbekräftelsen (confirmedMeetings) – före starten visas det i
 * stället för ärendets möte (Karims beslut 2026-11-27).
 */
export function komCase(c: Case, viewer: Viewer, k: KomContext, meetings?: ReadonlyMap<string, string | null>): KomCase {
  const cfg = k.cfg(c.contractId);
  const areas = k.areas.filter((a) => a.contractId === c.contractId);
  return {
    id: c.id, caseNumber: c.caseNumber, status: c.status, name: viewer.name(c),
    primaryAreaName: c.primaryAreaCode ? areaName(areas, c.primaryAreaCode) : null,
    secondaryAreaName: c.secondaryAreaCode ? areaName(areas, c.secondaryAreaCode) : null,
    homeDistrictName: districtsOf(cfg) ? districtLabel(cfg, c.homeDistrict) ?? DISTRICT_NOT_GIVEN : null,
    source: c.source,
    referredAt: c.referredAt, acknowledgedAt: c.acknowledgedAt, confirmedAt: c.confirmedAt, declinedAt: c.declinedAt, declineReason: c.declineReason,
    firstMeetingAt: meetings?.has(c.id) ? (meetings.get(c.id) ?? null) : c.firstMeetingAt, location: c.location, startDate: c.startDate, plannedStart: c.plannedStart,
    desiredStart: c.desiredStart,
    plannedEnd: c.plannedEnd, orderPeriodMonths: c.orderPeriodMonths, otherPeriod: !!c.orderPeriodReason, plannedWeeks: c.orderValueWeeks || c.plannedWeeks,
    endDate: c.endDate, endReasonLabel: c.endReason ? endReasonLabel(c.endReason) : null,
    avropDue: avropDue(c, cfg), firstMeetingDue: firstMeetingDue(c, cfg),
    referrerId: c.referrerId,
  };
}

/** Fasen för listans rad i Mina deltagare (bara listan – deltagarens sida visar ingen fas). */
export function komPhase(c: Case, k: KomContext): { phase: number; phaseName: string } {
  return { phase: c.phase, phaseName: phaseName(k.cfg(c.contractId), c.phase) };
}

export { viewerFor, type Viewer };

// ---------------------------------------------------------------- Meddelanden
/** Avsändaren som i prototypen: "Du", "Namn, Botkyrka kommun" eller "Namn, Miljonbemanning". */
export function senderLabel(k: KomContext, senderId: string): string {
  if (senderId === k.me?.id) return "Du";
  return `${k.name(senderId)}, ${fromCustomer(k, senderId) ? k.customerName : SUPPLIER_SHORT}`;
}
/** Meddelandet är skickat av någon hos kommunen. */
export const fromCustomer = (k: KomContext, senderId: string): boolean => !!k.customerOrgId && k.profiles.get(senderId)?.organizationId === k.customerOrgId;

/**
 * Meddelandet i portalen. reader = vems läsning som räknas (olästa): den inloggade – eller, för kommunens enhetschef i en annan
 * handläggares beställning, handläggaren som beställde (Karims beslut 2026-12-02: hon ser beställningen från hens håll).
 * null = ingen läser i portalen (beställningen saknar handläggare med konto).
 */
export function komMessage(k: KomContext, m: Message, reader: string | null = k.me?.id ?? ""): KomMessage {
  const me = k.me?.id ?? "";
  return {
    id: m.id, senderLabel: senderLabel(k, m.senderId), mine: m.senderId === me, fromCustomer: fromCustomer(k, m.senderId), meeting: m.kind === "meeting_request",
    createdAt: m.createdAt, body: m.body, unread: !!reader && m.senderId !== reader && !m.readBy.includes(reader), read: m.readBy.length > 0, readAt: m.readAt,
  };
}

// ---------------------------------------------------------------- Rapporter
/** Levererad och inte ersatt (prototypens deliveredOk) – regeln ligger i rapporternas hjälpare (samma för resultatfilen och rapportbyggaren). */
export { deliveredOk };

/**
 * Rapporten som rad i portalen. sub: veckorapport = veckan, beställarrapport = avtalet, övriga = ärendenummer och namn.
 * Kommunens enhetschef (Karims beslut 2026-12-02) ser rapporterna från mottagarens håll: oläst = inte öppnad av mottagaren.
 */
export async function reportRow(ctx: Ctx, r: Report, k: KomContext, caseOf: (id: string | null) => { caseNumber: string; name: string } | null): Promise<KomReportRow> {
  const me = ctx.actor.userId;
  const chef = isUnitManager(ctx.actor.role);
  let sub = "";
  if (r.kind === "weekly_attendance") sub = r.week ? `${weekRangeText(r.week)} · ${chef && !r.deliveredTo.includes(me) ? `${genitive(k.name(r.deliveredTo[0] ?? r.recipientUserId))} deltagare` : "alla dina deltagare"}` : "";
  else if (r.kind === "customer_summary") sub = `Hela avtalet med ${k.customerName}`;
  else {
    const c = caseOf(r.caseId);
    sub = c ? `${c.caseNumber} · ${c.name}` : "";
  }
  // Rättelse på gång: den nya versionen är ett utkast som kommunen inte får läsa – bara att den finns (rapporternas pendingCorrection).
  const correcting = !!r.correctionPending && !!(await pendingCorrection(ctx, r));
  return {
    id: r.id, kind: r.kind, title: reportTitle(r, reportKindLabel), sub, deliveredAt: r.deliveredAt, version: r.version || 1, openedAt: r.openedAt,
    unread: (chef || r.deliveredTo.includes(me)) && !r.openedAt, correcting,
  };
}
