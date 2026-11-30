// Rutter för området puls (Puls & kvalitetsmätningen, Karims beslut 2026-11-25):
//   /puls/:token?        deltagarens enkät via engångslänk (prototypens puls.svar). Publik – ingen inloggning.
//   /puls-och-kvalitet   utskicken med antal – samordnare, avtalsansvarig och chef (Min vardag).
import type { RouteDef } from "@/shell/routes";
import { CAMPAIGN_READERS } from "./api";
import { KvalitetScreen } from "./screens/kvalitet";
import { PulsScreen } from "./screens/puls";

export const routes: RouteDef[] = [
  { path: "/puls/:token?", title: "Puls & kvalitetsmätning", roles: ["deltagare"], area: "puls", screen: PulsScreen, public: true },
  { path: "/puls-och-kvalitet", title: "Puls & kvalitetsmätning", roles: CAMPAIGN_READERS, area: "mb", screen: KvalitetScreen },
];
