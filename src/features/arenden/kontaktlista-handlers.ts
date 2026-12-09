// Hanterare: kontaktlistan på /arenden (Karims beslut 2026-12-09, SPEC beslutsblocket 2026-12-09 och §9). Registreras via ./handlers.ts.
// "Exportera deltagare så att det går snabbt att få mejl + telefonnummer. Gärna om vi kan lägga till @sms.telavox.se efter deras
// telefonnummer för att enkelt kunna skicka ut sms." – och på frågan fil eller kopiera: "Båda".
//
// Roller: samordnare, avtalsansvarig och coach (CONTACT_LIST_ROLES) – aldrig kommunen, ekonomen, chefen eller systemadministratören
// (rollen i execute(); RLS på persons släpper igenom kommunen i egna ärenden, så rollistan och kravet på åtkomst full är spärren).
// Kommunens vy nekar kommandona (view_as_read_only).
// Urval: avtalet (läsaren är medlem, avtalet är aktivt och i drift), bekräftade, pågående och pausade insatser – aldrig mottagna,
// ordererkända, avslutade eller avböjda – och filtren yrkesområde, huvudcoach och Mina (huvudcoach eller i teamet), som körs här
// på servern. Bara ärenden med åtkomst full. Den vilande spärren för skyddade personuppgifter: en sådan person kommer aldrig med,
// inte heller för huvudcoachen eller avtalsansvarig (samma regel som SMS att skicka – inga SMS eller mejl till deltagaren).
// Ärendena, personerna, teamet och yrkesområdena läses med ctx.repo (RLS/policy.ts). ctx.system används bara i accessSourceFor för
// åtkomstens flaggor och id:n – aldrig för kontaktuppgifterna.
// Varje uttag loggas innan svaret – bara koder, antal och id:n, aldrig namn, nummer, adresser eller ärendenummer. Kastar loggningen
// lämnas ingenting ut. Inga deltagare (eller inga adresser att kopiera) ger "empty": ingenting lämnas ut och ingenting loggas.
// Filen byggs i minnet och lämnas ut som base64 – den sparas aldrig på servern (ingen lagring, inga jobb).
import { fail, ok } from "@/api/contract";
import type { Role } from "@/api/roles";
import { handleCommand, type Ctx } from "@/api/server";
import { caseAccessIn } from "@/core/access";
import { isOperational, requireOperational, telavoxSmsOn, type OperationalConfig } from "@/core/config";
import { bytesToBase64 } from "@/core/export/base64";
import { buildXlsx, XLSX_MIME } from "@/core/export/xlsx";
import { areaName, participantContactLabel } from "@/core/labels";
import { contactListFilename, contactRecipients, contactRows, contactSheet, type ContactRow } from "@/core/participant-contacts";
import { dayOf } from "@/core/time";
import type { CaseStatus, Contract } from "@/data/schema";
import { accessSourceFor } from "../rapporter/load";
import { caseContactsCopy, caseContactsFile, CONTACT_LIST_ROLES, type ContactListFilterInput, type ContactSelection } from "./api";

const ROLES: readonly Role[] = CONTACT_LIST_ROLES;
const NO_CONTRACT = "Avtalet finns inte eller så har du inte tillgång till det.";
const EMPTY = "Inga deltagare matchar valen.";
const EMPTY_EMAIL = "Ingen av deltagarna har en e-postadress.";
const EMPTY_TELAVOX = "Ingen av deltagarna har ett svenskt mobilnummer.";
const TELAVOX_OFF = "SMS via Telavox är inte påslaget i avtalet.";

/** Insatsernas status per urval. Mottagna, ordererkända, avslutade och avböjda finns aldrig med. */
const STATUSES: Record<ContactSelection, readonly CaseStatus[]> = {
  pagaende: ["active", "paused"],
  bekraftade: ["confirmed"],
  alla: ["confirmed", "active", "paused"],
};

/** Avtalet: det angivna eller läsarens första aktiva avtal i drift (samma som ärendelistans) – bara avtal där läsaren är medlem. */
async function contactContract(ctx: Ctx, contractId: string | undefined): Promise<{ contract: Contract; cfg: OperationalConfig } | null> {
  const ids = ctx.actor.contractIds;
  if (!ids.length) return null;
  const usable = (await ctx.repo.table("contracts").list({ id: { in: ids } }))
    .filter((c) => c.status === "active" && isOperational(c.config))
    .sort((a, b) => a.id.localeCompare(b.id));
  const contract = contractId ? usable.find((c) => c.id === contractId) : usable[0];
  return contract ? { contract, cfg: requireOperational(contract.config) } : null;
}

type Selected = { contract: Contract; telavox: boolean; rows: ContactRow[] };

/** Raderna för urvalet, eller null när avtalet inte går att använda. */
async function selectContacts(ctx: Ctx, p: ContactListFilterInput): Promise<Selected | null> {
  const chosen = await contactContract(ctx, p.contractId);
  if (!chosen) return null;
  const { contract, cfg } = chosen;
  const me = ctx.actor.userId;
  let cases = (await ctx.repo.table("cases").list({ contractId: contract.id, status: { in: [...STATUSES[p.selection]] } }))
    .filter((c) => !p.areaCode || c.primaryAreaCode === p.areaCode)
    .filter((c) => !p.leadCoachId || c.leadCoachId === p.leadCoachId);
  if (p.scope === "mina" && cases.length) {
    const team = await ctx.repo.table("case_team").pick(["caseId"], { caseId: { in: cases.map((c) => c.id) }, userId: me });
    const mine = new Set(team.map((t) => t.caseId));
    cases = cases.filter((c) => c.leadCoachId === me || mine.has(c.id));
  }
  // Åtkomsten per ärende (ctx.system bara för flaggor och id:n i accessSourceFor) – bara full, som deltagarkortets kontaktuppgifter.
  const src = cases.length ? await accessSourceFor(ctx, cases) : null;
  const full = src ? cases.filter((c) => caseAccessIn(c, ctx.actor, src) === "full") : [];
  const [persons, areas] = await Promise.all([
    full.length ? ctx.repo.table("persons").list({ id: { in: [...new Set(full.map((c) => c.personId))] } }) : [],
    ctx.repo.table("contract_areas").list({ contractId: contract.id }),
  ]);
  const personOf = new Map(persons.map((x) => [x.id, x]));
  const telavox = telavoxSmsOn(cfg);
  const sources = full.flatMap((c) => {
    const person = personOf.get(c.personId);
    // Vilande spärr: skyddade personuppgifter kommer aldrig med i kontaktlistan.
    if (!person || person.protectedIdentity) return [];
    return [{
      caseId: c.id, caseNumber: c.caseNumber, firstName: person.firstName, lastName: person.lastName, email: person.email ?? null, phone: person.phone ?? null,
      area: c.primaryAreaCode ? areaName(areas, c.primaryAreaCode) : "", contact: participantContactLabel(person),
    }];
  });
  return { contract, telavox, rows: contactRows(sources, { telavox }) };
}

/** Urvalets koder och id:n för revisionsloggen – aldrig värdena ur listan. */
const filterDetails = (p: ContactListFilterInput) => ({
  selection: p.selection, scope: p.scope, ...(p.areaCode ? { areaCode: p.areaCode } : {}), ...(p.leadCoachId ? { leadCoachId: p.leadCoachId } : {}),
});

handleCommand(caseContactsFile, { roles: ROLES, silent: true }, async (ctx, p) => {
  const sel = await selectContacts(ctx, p);
  if (!sel) return fail("forbidden", NO_CONTRACT);
  if (!sel.rows.length) return fail("empty", EMPTY);
  const { sheet, counts } = contactSheet(sel.rows, { telavox: sel.telavox });
  const bytes = await buildXlsx([sheet], { date: ctx.now() });
  const cfg = requireOperational(sel.contract.config);
  const filename = contactListFilename(cfg.casePrefix, dayOf(ctx.now()));
  // Logga innan filen lämnas ut. Telavox och antalen för mobilnummer bara när avtalet har nyckeln – utan den nämner loggen
  // aldrig Telavox (testmiljön och produktionen före Botkyrkas godkännande).
  await ctx.audit({
    action: "export.participant_contacts", entity: "contract", entityId: sel.contract.id, contractId: sel.contract.id,
    details: {
      format: "xlsx", ...filterDetails(p), rows: counts.rows, missingEmail: counts.missingEmail, missingPhone: counts.missingPhone,
      ...(sel.telavox ? { telavox: true, missingMobile: counts.missingMobile, duplicatePhone: counts.duplicatePhone } : {}), caseIds: sel.rows.map((r) => r.caseId),
    },
  });
  return ok({ filename, mime: XLSX_MIME, content: bytesToBase64(bytes), counts });
});

handleCommand(caseContactsCopy, { roles: ROLES, silent: true }, async (ctx, p) => {
  const sel = await selectContacts(ctx, p);
  if (!sel) return fail("forbidden", NO_CONTRACT);
  if (p.recipients === "telavox" && !sel.telavox) return fail("telavox_off", TELAVOX_OFF);
  if (!sel.rows.length) return fail("empty", EMPTY);
  const r = contactRecipients(sel.rows, p.recipients);
  if (!r.recipients) return fail("empty", p.recipients === "email" ? EMPTY_EMAIL : EMPTY_TELAVOX);
  // Logga innan adresserna lämnas ut – oavsett om kopieringen i webbläsaren lyckas.
  await ctx.audit({
    action: "export.participant_contacts_copied", entity: "contract", entityId: sel.contract.id, contractId: sel.contract.id,
    details: { channel: p.recipients, ...filterDetails(p), rows: r.recipients, missingAddress: r.missing, duplicateAddress: r.duplicates, caseIds: r.caseIds },
  });
  return ok({ text: r.text, recipients: r.recipients, missing: r.missing, duplicates: r.duplicates });
});
