// Hanterare: Ändra kommundel på deltagarkortet (Karims beslut 2026-11-25). Kommunen anger deltagarens kommundel i beställningen;
// Miljonbemanning rättar eller fyller i den här (till exempel för pågående ärenden från före beslutet). Registreras via ./handlers.ts.
//   Vem:        samordnare, avtalsansvarig och coach med full åtkomst (personen läses via behörigheten) – i alla lägen, som triggern
//               cases_district_guard (0046). Kommunen, ekonomen, chefen och systemadministratören nekas av rollkontrollen.
//   Regler:     nyckeln ska finnas i avtalets lista (homeDistrictFrom); null = Uppgift saknas.
//   Logg:       case.updated med fields ["homeDistrict"] – aldrig värdet.
import { fail, ok } from "@/api/contract";
import { handleCommand } from "@/api/server";
import { contractOf } from "../_shared/context";
import { caseSetHomeDistrict, DISTRICT_EDITOR_ROLES } from "./api";
import { homeDistrictFrom } from "./order";

const NOT_FOUND = "Ärendet finns inte, eller så har du inte behörighet att se det.";

handleCommand(caseSetHomeDistrict, { roles: DISTRICT_EDITOR_ROLES }, async (ctx, p) => {
  const c = await ctx.repo.table("cases").get(p.caseId);
  if (!c) return fail("not_found", NOT_FOUND);
  // Personen läses via behörigheten: full åtkomst krävs (aldrig ett skyddat ärende för den som inte är namngiven).
  if (!(await ctx.repo.table("persons").get(c.personId))) return fail("forbidden", "Du kan inte ändra kommundelen i det här ärendet.");
  const { cfg } = await contractOf(ctx, c.contractId);
  const d = homeDistrictFrom(cfg, p.homeDistrict);
  if (!d.ok) return fail("district", d.message);
  if ((c.homeDistrict ?? null) === d.value) return ok({ changed: false });
  await ctx.repo.table("cases").update(c.id, { homeDistrict: d.value });
  await ctx.audit({ action: "case.updated", entity: "case", entityId: c.id, contractId: c.contractId, details: { fields: ["homeDistrict"] } });
  return ok({ changed: true });
});
