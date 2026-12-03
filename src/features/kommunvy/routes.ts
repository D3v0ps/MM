// Rutter för området kommunvy – Kommunens vy (Karims beslut 2026-12-02). Själva vyn är portalens vanliga sidor (/portal/…) med
// kommunanvändarens session (src/shell/view-as.tsx) – här finns bara valet. Adressen har inga namn eller id:n.
import { VIEW_AS_ROLES } from "@/api/roles";
import type { RouteDef } from "@/shell/routes";
import { VIEW_AS_PATH } from "@/shell/view-as";
import { KommunensVyScreen } from "./screens/kommunens-vy";

export const routes: RouteDef[] = [{ path: VIEW_AS_PATH, title: "Kommunens vy", roles: VIEW_AS_ROLES, area: "mb", screen: KommunensVyScreen }];
