// Användare och roller (profiles + memberships) -> Actor och testpersoner.
// Riktiga appen: aktören kommer från inloggningen (Microsoft för MB, e-postkod för kommunen) och medlemskapen i databasen.
// Prototypen och utvecklingsläget: välj testperson. Standardpersonerna per roll är den gamla prototypens MM.ROLES
// (prototyp/src/02-store.js); övriga användare i testdatat kan väljas med sin roll.
import { ROLES, type Actor, type Role } from "@/api/roles";
import type { SessionUser } from "@/shell/session";
import type { RawAccess } from "./memory";
import type { Membership, Profile, Tables } from "./schema";

export type Persona = { actor: Actor; user: SessionUser; isDefaultForRole: boolean; roleDescription: string };

export type PrototypeRole = {
  key: Role;
  /** Kort etikett i rollväljaren (prototypens label). */
  label: string;
  org: "mb" | "customer" | "participant";
  /** Standardperson för rollen. Deltagaren har ingen användare (pulslänk utan inloggning). */
  personaId: string | null;
  description: string;
};

/**
 * Rollerna i prototypens ordning, med standardperson och beskrivning (prototypens MM.ROLES). Rollen handledare är borttagen
 * (Karims beslut 2026-10-09, vilande i databasen) – ingen testperson har den.
 */
export const PROTOTYPE_ROLES: readonly PrototypeRole[] = [
  { key: "samordnare", label: "Samordnare", org: "mb", personaId: "u-sara", description: "Avropsinkorg med SLA-klocka, tilldelar coach, bokar start." },
  { key: "avtalsansvarig", label: "Avtalsansvarig", org: "mb", personaId: "u-johan", description: "Accepterar och avböjer avrop, avtalsavvikelser, godkänner beställarrapport." },
  { key: "coach", label: "Huvudcoach", org: "mb", personaId: "u-amira", description: "Min vecka: närvaro, avstämningar, månadsbedömningar och rapporter." },
  { key: "chef", label: "Chef och controller", org: "mb", personaId: "u-karin", description: "KPI:er mot mål, flaggor, prognos, avvikelser och revisionslogg." },
  { key: "ekonom", label: "Ekonom", org: "mb", personaId: "u-lars", description: "Fakturaunderlag per ärende och månad – inga anteckningar eller rapporter." },
  { key: "admin", label: "Systemadmin", org: "mb", personaId: "u-robin", description: "Avtalskonfiguration, användare, underbiträden och logg." },
  { key: "kommun_handlaggare", label: "Kommunens handläggare", org: "customer", personaId: "k-maria", description: "Beställer, läser rapporter och skickar meddelanden." },
  // Kommunens enhetschef (Karims beslut 2026-12-02): påhittad testperson, ser alla handläggares beställningar.
  { key: "kommun_enhetschef", label: "Kommunens enhetschef", org: "customer", personaId: "k-sanna", description: "Ser alla handläggares beställningar. Skriver och beslutar bara i sina egna." },
  { key: "deltagare", label: "Deltagare (Puls & kvalitetsmätning)", org: "participant", personaId: null, description: "Svarar på Puls & kvalitetsmätningen via engångslänk – ingen inloggning." },
];

export type PrototypePerspective = { key: "leverantor" | "kund" | "deltagare"; label: string; long: string; roles: Role[]; defaultRole: Role };
/** Perspektiven i prototypfältet (prototypens MM.PERSPECTIVES). */
export const PERSPECTIVES: readonly PrototypePerspective[] = [
  { key: "leverantor", label: "Leverantör", long: "Leverantörens perspektiv – Miljonbemanning", roles: ["samordnare", "avtalsansvarig", "coach", "chef", "ekonom", "admin"], defaultRole: "samordnare" },
  { key: "kund", label: "Kund", long: "Kundens perspektiv – Botkyrka kommun", roles: ["kommun_handlaggare", "kommun_enhetschef"], defaultRole: "kommun_handlaggare" },
  { key: "deltagare", label: "Deltagare", long: "Deltagarens perspektiv", roles: ["deltagare"], defaultRole: "deltagare" },
];

/** Deltagaren (pulslänk) har ingen användare och inga avtal – svaren tas emot via engångslänken. */
export const PARTICIPANT_USER_ID = "deltagare";

const roleDef = (role: Role) => PROTOTYPE_ROLES.find((r) => r.key === role);

function userOf(raw: RawAccess<Tables>, p: Profile): SessionUser {
  return { id: p.id, name: p.fullName, title: p.title, email: p.email, orgName: raw.get("organizations", p.organizationId)?.name ?? "", unit: p.customerUnit };
}

/**
 * Rollen en användare agerar i när ingen roll anges – samma regel som mm.current_role() i databasen (0027): den valda rollen
 * (role_choices) om ett medlemskap med den rollen finns, annars medlemskapet med lägst id. Null utan medlemskap.
 */
export function defaultRoleFor(raw: RawAccess<Tables>, userId: string): Role | null {
  const ms = raw.all("memberships").filter((m) => m.userId === userId);
  if (!ms.length) return null;
  const chosen = raw.get("role_choices", userId)?.role;
  if (chosen && ms.some((m) => m.role === chosen)) return chosen;
  return ms.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0].role;
}

/**
 * Aktören för en användare i en roll: avtal = medlemskapen med rollen. Null om användaren saknar rollen. Utan roll: den valda
 * rollen (defaultRoleFor, beslut 2026-10-08) – annars medlemskapet med lägst id, som mm.current_role() (0002/0027).
 * Enheten (synligheten "unit") tas bara från medlemskapet, som Miljonbemanning sätter – aldrig från profilen, som
 * handläggaren själv skriver i Mina uppgifter (beslut 2026-10-07, självregistrering). Samma regel i mm.current_unit (0026).
 */
export function actorFor(raw: RawAccess<Tables>, userId: string, role?: Role): Actor | null {
  if (userId === PARTICIPANT_USER_ID) return { userId, role: "deltagare", contractIds: [], customerUnit: null };
  const profile = raw.get("profiles", userId);
  if (!profile) return null;
  const ms = raw.all("memberships").filter((m) => m.userId === userId);
  const r = role ?? defaultRoleFor(raw, userId);
  const mine = ms.filter((m) => m.role === r);
  if (!r || !mine.length) return null;
  return { userId, role: r, contractIds: [...new Set(mine.map((m) => m.contractId))], customerUnit: mine[0].customerUnit ?? null };
}

/** Rollerna användaren har medlemskap för (dubbletter borttagna, i rollernas ordning i SPEC §4). */
export function ownRolesOf(raw: RawAccess<Tables>, userId: string): Role[] {
  const mine = new Set(raw.all("memberships").filter((m) => m.userId === userId).map((m) => m.role));
  return ROLES.filter((r) => mine.has(r));
}

function personaOf(raw: RawAccess<Tables>, p: Profile, role: Role, isDefaultForRole: boolean): Persona | null {
  const actor = actorFor(raw, p.id, role);
  if (!actor) return null;
  return { actor, user: userOf(raw, p), isDefaultForRole, roleDescription: roleDef(role)?.description ?? "" };
}

/**
 * Valbara testpersoner: först standardpersonen för varje roll i prototypens ordning (även deltagaren),
 * sedan övriga aktiva användare (MB-personal och kommunanvändare) med sin roll, i testdatats ordning.
 */
export function listPersonas(raw: RawAccess<Tables>): Persona[] {
  const out: Persona[] = [];
  const seen = new Set<string>();
  const add = (p: Persona | null) => {
    if (!p) return;
    const key = `${p.actor.userId}|${p.actor.role}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  };
  for (const def of PROTOTYPE_ROLES) {
    if (def.key === "deltagare") {
      add({
        actor: { userId: PARTICIPANT_USER_ID, role: "deltagare", contractIds: [], customerUnit: null },
        user: { id: PARTICIPANT_USER_ID, name: "Deltagare", title: def.label, email: "", orgName: "", unit: null },
        isDefaultForRole: true, roleDescription: def.description,
      });
      continue;
    }
    const p = def.personaId ? raw.get("profiles", def.personaId) : undefined;
    if (p) add(personaOf(raw, p, def.key, true));
  }
  const memberships = raw.all("memberships");
  const rolesOf = (userId: string) => [...new Set(memberships.filter((m: Membership) => m.userId === userId).map((m) => m.role))];
  for (const p of raw.all("profiles")) {
    if (!p.active) continue;
    for (const role of rolesOf(p.id)) add(personaOf(raw, p, role, false));
  }
  return out;
}

/** Testperson för en användare (och roll). Utan roll (eller tom roll från kakan): användarens valda roll (defaultRoleFor), annars första persona. */
export function personaFor(raw: RawAccess<Tables>, userId: string, role?: Actor["role"] | ""): Persona | null {
  const all = listPersonas(raw);
  const r = role || (userId === PARTICIPANT_USER_ID ? undefined : (defaultRoleFor(raw, userId) ?? undefined));
  return all.find((p) => p.actor.userId === userId && (!r || p.actor.role === r)) ?? all.find((p) => p.actor.userId === userId) ?? null;
}

/** Standardpersonen för en roll. */
export const defaultPersonaFor = (raw: RawAccess<Tables>, role: Role): Persona | null =>
  listPersonas(raw).find((p) => p.actor.role === role && p.isDefaultForRole) ?? null;
