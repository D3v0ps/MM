// Kommunens vy (Karims beslut 2026-12-02): Miljonbemanning – systemadministratören och avtalsansvarig i avtalet – ser kommunens
// portal exakt som en vald kommunanvändare (handläggare eller enhetschef) ser den. BARA LÄSNING. Isomorf: samma kod i Next.js-
// servern (src/server/live.ts) och i minnesläget och prototypen (src/data/memory-runtime.ts). docs/ARKITEKTUR.md, "Kommunens vy".
//
// Mekanismen (aldrig en inloggning som kommunanvändaren, aldrig service role i stället för läsarens behörighet):
//   1. Aktören byggs på servern av målets medlemskap – snittet med läsarens avtal (viewAsActor). Från webbläsaren kommer bara
//      målets id; roll, avtal och enhet räknas fram här varje gång. Bara admin och avtalsansvarig, bara kommunens roller.
//   2. Portalens frågor körs med den aktören (ctx.actor) – samma hanterare, vy-modeller och skärmar som för kommunanvändaren.
//   3. VARJE rad som hanterarna läser med ctx.repo läses med LÄSARENS egen behörighet (RLS i drift, policy.ts i minnet) och
//      filtreras sedan genom SAMMA läsregler och läsvyer (src/data/policy.ts, read + project – spegeln av RLS) som för målet.
//      Resultatet är snittet av det läsaren och målet får se. Avtalet får kommunens version (customerSafeConfig, som vyn
//      contracts_public). Målets personliga rader som läsaren inte får läsa (sedd, notiser och lästa notiser, rollval, egna
//      inspelningar) blir därför tomma i vyn – de visar inget i portalen utom att händelser i ärendet räknas som osedda
//      (unseenEvents, som bara styr kvittensen "sedd", och den körs inte i vyn). Uppgifterna (tasks) läser admin och
//      avtalsansvarig redan i avtalets ärenden; i vyn bara de till målet – och uppgifter till kommunens roll bara när varje
//      ärende i uppgiften hör till målets avtal (en uppgift till en roll har inget avtal).
//   4. Service role läser i vyn bara två saker, och aldrig rader som visas i stället för läsarens behörighet:
//      a) uppslagen som läsreglerna behöver (ärendets avtal, beställare och huvudcoach, team, skyddade personuppgifter,
//         beställarens enhet och organisation, placeringarnas arbetsgivare) – bara id:n, flaggor och enheten, som RLS gör med
//         sina security definer-funktioner (mm.case_access_of). Ett uppslag i en tabell som inte är inläst ger "får inte läsa"
//         (fail-closed);
//      b) hanterarnas egna systemsteg (ctx.system, med en kommentar vid varje anrop – t.ex. dubblettkontrollen och "finns ärendet
//         i avtalet"), exakt som när kommunanvändaren själv anropar – och bara läsning (readOnlySystem).
//   5. Varje kommando nekas på servern (VIEW_AS_CODE) – utom session.auditView, som loggar visningen med läsaren som aktör och
//      details.viewAs = målets id. ctx.system får inte skriva, ctx.notify skickar inget (inga mejl, SMS eller notiser).
//   6. Revisionsloggen: portal.view_as (läsaren, målets id och avtalet) när vyn öppnas (kommunvy.oppna).
import { customerSafeConfig } from "@/core/config";
import type { RawAccess } from "@/data/memory";
import { POLICIES } from "@/data/policy";
import { applyOpts, checkJsonPaths, jsonAt, matches, pickFields, pickRow, type JsonPaths, type ListOpts, type Row, type Table, type Where } from "@/data/repo";
import type { AppRepo, Contract, TableName, Tables } from "@/data/schema";
import { isCustomerRole, mayViewAs, type Actor, type CustomerRole } from "./roles";
import { ApiError, type Ctx } from "./server";

/** Rollerna som får öppna kommunens vy (Karims beslut 2026-12-02) – definierade i roles.ts. */
export { mayViewAs, VIEW_AS_ROLES } from "./roles";

/** Felkoden och texten när något skrivs i kommunens vy. */
export const VIEW_AS_CODE = "view_as_read_only";
export const VIEW_AS_TEXT = "Kommunens vy går bara att läsa.";
/** Det enda kommandot som körs i kommunens vy: visningsloggen (case.view, report.view …) – med läsaren som aktör. */
export const VIEW_AS_COMMANDS: ReadonlySet<string> = new Set(["session.auditView"]);

const readOnly = (): never => {
  throw new ApiError(403, VIEW_AS_CODE, VIEW_AS_TEXT);
};

/**
 * Aktören för kommunanvändaren i läsarens avtal, eller null (läsaren har inte rollen, användaren finns inte eller har ingen
 * kommunroll i läsarens avtal). Läses med läsarens behörighet (profiler och medlemskap i avtalet). Enhetschef om hen har den
 * rollen i något av avtalen, annars handläggare; avtalen = medlemskapen med rollen; enheten = medlemskapets (som actorFor).
 */
export async function viewAsActor(base: Ctx, userId: string): Promise<Actor | null> {
  if (!mayViewAs(base.actor) || !userId) return null;
  const profile = await base.repo.table("profiles").get(userId);
  if (!profile) return null;
  const inMine = (contractId: string) => base.actor.role === "admin" || base.actor.contractIds.includes(contractId);
  const ms = (await base.repo.table("memberships").list({ userId })).filter((m) => isCustomerRole(m.role) && inMine(m.contractId));
  if (!ms.length) return null;
  const role: CustomerRole = ms.some((m) => m.role === "kommun_enhetschef") ? "kommun_enhetschef" : "kommun_handlaggare";
  const mine = ms.filter((m) => m.role === role).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    userId, role, contractIds: [...new Set(mine.map((m) => m.contractId))], customerUnit: mine[0].customerUnit ?? null,
    // En begränsad testare (testmiljön) förblir begränsad också i kommunens vy.
    ...(base.actor.testerId ? { testerId: base.actor.testerId } : {}),
  };
}

/**
 * Uppslagen för läsreglerna (punkt 4 a ovan), utan filter – som RLS:s security definer-funktioner. Bara de tabeller och kolumner som
 * läsreglerna för kommunens roller slår upp. En annan tabell ger ett fel, som filtret räknar som "får inte läsa".
 */
async function lookups(system: AppRepo, contractIds: readonly string[]): Promise<RawAccess<Tables>> {
  const ids = [...contractIds];
  const [contracts, cases] = await Promise.all([
    ids.length ? system.table("contracts").list({ id: { in: ids } }) : Promise.resolve([] as Contract[]),
    ids.length ? system.table("cases").pick(["contractId", "personId", "referrerId", "referrerUnit", "leadCoachId"], { contractId: { in: ids } }) : Promise.resolve([]),
  ]);
  const caseIds = cases.map((c) => c.id);
  const personIds = [...new Set(cases.map((c) => c.personId))];
  const referrers = [...new Set(cases.map((c) => c.referrerId).filter((x): x is string => !!x))];
  const [persons, team, profiles, placements] = await Promise.all([
    personIds.length ? system.table("persons").pick(["protectedIdentity"], { id: { in: personIds } }) : Promise.resolve([]),
    caseIds.length ? system.table("case_team").pick(["caseId", "userId"], { caseId: { in: caseIds } }) : Promise.resolve([]),
    referrers.length ? system.table("profiles").pick(["customerUnit", "organizationId"], { id: { in: referrers } }) : Promise.resolve([]),
    caseIds.length ? system.table("placements").pick(["caseId", "employerId"], { caseId: { in: caseIds } }) : Promise.resolve([]),
  ]);
  const tables: Partial<Record<TableName, readonly Row[]>> = { contracts, cases, persons, case_team: team, profiles, placements };
  const index = new Map<string, Map<string, Row>>();
  const all = (name: TableName): readonly Row[] => {
    const rows = tables[name];
    if (!rows) throw new Error(`Kommunens vy: uppslaget ${name} är inte inläst`);
    return rows;
  };
  return {
    all: ((name: TableName) => all(name)) as RawAccess<Tables>["all"],
    get: ((name: TableName, id: string) => {
      let m = index.get(name);
      if (!m) index.set(name, (m = new Map(all(name).map((r) => [r.id, r]))));
      return m.get(id);
    }) as RawAccess<Tables>["get"],
  };
}

/**
 * Uppgifterna i vyn (punkt 3): till målet, eller till målets roll bara när uppgiften har ärenden och alla hör till målets avtal
 * (uppslaget raw har bara ärendena i målets avtal). tasks har inget avtal – admin läser alla avtals uppgifter.
 */
const taskInView = (t: Tables["tasks"], target: Actor, raw: RawAccess<Tables>): boolean =>
  t.toId ? t.toId === target.userId : t.caseIds.length > 0 && t.caseIds.every((id) => raw.get("cases", id) !== undefined);

/** Repot i kommunens vy (punkt 3): läsarens rader genom målets läsregler och läsvyer. Skrivningar nekas. */
class ViewAsRepo {
  constructor(private readonly viewer: AppRepo, private readonly target: Actor, private readonly raw: RawAccess<Tables>) {}

  table<N extends TableName>(name: N): Table<Tables[N]> {
    type T = Tables[N];
    const policy = POLICIES[name];
    const source = this.viewer.table(name) as unknown as Table<T>;
    const { target, raw } = this;
    const canRead = (r: T): boolean => {
      if (!policy) return false;
      try {
        if (name === "tasks" && !taskInView(r as Tables["tasks"], target, raw)) return false;
        return policy.read(r as never, target, raw);
      } catch {
        return false; // uppslag som inte är inläst: får inte läsa (fail-closed)
      }
    };
    const shown = (r: T): T => {
      let out = policy?.project ? (policy.project(r as never, target, raw) as T) : r;
      // Kommunens version av avtalet: utan interna mål, viten och bonusens tak (vyn contracts_public, mm.customer_safe_config).
      if (name === "contracts" && isCustomerRole(target.role)) out = { ...(out as Contract), config: customerSafeConfig((out as Contract).config) } as T;
      return out;
    };
    // Tabeller med en läsvy (project) filtreras efter vyn, som i Postgres: hämta utan villkor, filtrera på den visade raden.
    const visible = async (where?: Where<T>): Promise<T[]> => {
      const rows = await source.list(policy?.project || name === "contracts" ? undefined : where);
      return rows.filter(canRead).map(shown).filter((r) => matches(r, where));
    };
    return {
      get: async (id) => {
        const r = await source.get(id);
        return r && canRead(r) ? shown(r) : null;
      },
      list: async (where, o?: ListOpts<T>) => applyOpts(await visible(where), o),
      pick: async <K extends keyof T & string>(fields: readonly K[], where?: Where<T>, o?: ListOpts<T>) => {
        const cols = pickFields(fields, o);
        return applyOpts(await visible(where), o).map((r) => pickRow(r, cols) as Pick<T, K | "id">);
      },
      pickJson: async <K extends keyof T & string, J extends JsonPaths<T>>(fields: readonly K[], json: J, where?: Where<T>, o?: ListOpts<T>) => {
        checkJsonPaths(json);
        const cols = pickFields(fields, o);
        return applyOpts(await visible(where), o).map(
          (r) => ({ ...pickRow(r, cols), ...Object.fromEntries(Object.entries(json).map(([alias, path]) => [alias, jsonAt(r, path)])) }) as Pick<T, K | "id"> & { [A in keyof J]: unknown },
        );
      },
      first: async (where, o) => applyOpts(await visible(where), { ...o, limit: 1 })[0] ?? null,
      count: async (where) => (await visible(where)).length,
      insert: async () => readOnly(),
      update: async () => readOnly(),
      updateIf: async () => readOnly(),
      remove: async () => readOnly(),
      removeIf: async () => readOnly(),
    };
  }
}

/** ctx.system i kommunens vy (punkt 4 b): hanterarnas systemsteg läser som förut, men skriver aldrig. */
function readOnlySystem(system: AppRepo): AppRepo {
  return {
    table: (name: TableName) => {
      const t = system.table(name) as unknown as Table<Row>;
      return { ...bind(t), insert: async () => readOnly(), update: async () => readOnly(), updateIf: async () => readOnly(), remove: async () => readOnly(), removeIf: async () => readOnly() };
    },
  } as unknown as AppRepo;
}
const bind = <T extends Row>(t: Table<T>): Pick<Table<T>, "get" | "list" | "pick" | "pickJson" | "first" | "count"> => ({
  get: (id) => t.get(id),
  list: (w, o) => t.list(w, o),
  pick: (f, w, o) => t.pick(f, w, o),
  pickJson: (f, j, w, o) => t.pickJson(f, j, w, o),
  first: (w, o) => t.first(w, o),
  count: (w) => t.count(w),
});

/**
 * Ctx i kommunens vy: målets aktör, läsarens rader genom målets regler, ingen skrivning, inga utskick, och loggen med läsaren som
 * aktör och details.viewAs = målets id.
 */
export async function viewAsCtx(base: Ctx, target: Actor): Promise<Ctx> {
  const raw = await lookups(base.system, target.contractIds);
  const repo = new ViewAsRepo(base.repo, target, raw) as unknown as AppRepo;
  return {
    ...base,
    actor: target,
    repo,
    system: readOnlySystem(base.system),
    audit: (e) => base.audit({ ...e, details: { ...(e.details ?? {}), viewAs: target.userId } }),
    notify: async () => readOnly(),
    jobs: undefined,
  };
}

/**
 * Kör en fråga – eller visningsloggen – i kommunens vy. Läsaren måste vara admin eller avtalsansvarig och målet en
 * kommunanvändare i läsarens avtal; annars 403. Alla andra kommandon nekas med VIEW_AS_CODE innan något körs.
 */
export async function executeViewAs(
  kind: "query" | "command",
  key: string,
  input: unknown,
  base: Ctx,
  targetUserId: string,
  run: (kind: "query" | "command", key: string, input: unknown, ctx: Ctx) => Promise<unknown>,
): Promise<unknown> {
  if (!mayViewAs(base.actor)) throw new ApiError(403, "forbidden", "Din roll har inte behörighet till det här.");
  if (kind === "command" && !VIEW_AS_COMMANDS.has(key)) throw new ApiError(403, VIEW_AS_CODE, VIEW_AS_TEXT);
  const target = await viewAsActor(base, targetUserId);
  if (!target) throw new ApiError(403, "forbidden", "Kommunanvändaren finns inte i dina avtal.");
  return run(kind, key, input, await viewAsCtx(base, target));
}

/** Målets id i ett anrop: bara bokstäver, siffror och - _ : . (som profilernas id) – aldrig namn eller adresser. */
export const VIEW_AS_ID = /^[A-Za-z0-9_:.-]{1,100}$/;
