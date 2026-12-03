// Kontrakt för området kommunvy – Kommunens vy för Miljonbemanning (Karims beslut 2026-12-02). Importeras av skärmar.
//
// Systemadministratören och avtalsansvarig väljer en kommunanvändare i sina avtal och ser portalen exakt som hen ser den – bara
// läsning. Själva vyn är portalens vanliga skärmar och frågor, körda på servern med kommunanvändarens aktör över det läsaren
// redan får läsa (src/api/view-as.ts, docs/ARKITEKTUR.md "Kommunens vy"). Här finns bara valet och öppnandet (som loggas).
import { z } from "zod";
import { command, query, type Result } from "@/api/contract";
import { LOG } from "@/api/invalidation";
import type { Actor, CustomerRole } from "@/api/roles";
import { IdSchema } from "../_shared/schemas";

/** En kommunanvändare att se portalen som. Bara namn, roll och enhet – aldrig e-postadress. */
export type ViewAsUser = { userId: string; name: string; role: CustomerRole; unit: string | null; active: boolean };
/** Kommunanvändarna per avtal (läsarens avtal – admin: alla). */
export type ViewAsChoices = { contracts: { id: string; name: string; customerName: string; users: ViewAsUser[] }[] };
export const viewAsChoices = query("kommunvy.anvandare", z.object({})).returns<ViewAsChoices>();

/**
 * Öppna kommunens vy som kommunanvändaren: servern bygger aktören av hens medlemskap i läsarens avtal och loggar portal.view_as
 * (läsaren, kommunanvändarens id och avtalet). Svaret är det skalet behöver för att visa portalen: aktören och namnet.
 */
export type ViewAsOpened = { actor: Actor; user: { id: string; name: string; title: string; email: string; orgName: string; unit: string | null } };
export const viewAsOpen = command("kommunvy.oppna", z.object({ userId: IdSchema }), { invalidates: [...LOG] }).returns<Result<ViewAsOpened, "not_found">>();
