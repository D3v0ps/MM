// Rutter för området puls: deltagarens Puls & kvalitetsmätning via engångslänk (prototypens puls.svar). Publik – ingen inloggning.
import type { RouteDef } from "@/shell/routes";
import { PulsScreen } from "./screens/puls";

export const routes: RouteDef[] = [{ path: "/puls/:token?", title: "Puls & kvalitetsmätning", roles: ["deltagare"], area: "puls", screen: PulsScreen, public: true }];
