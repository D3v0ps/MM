// Testhjälp: avtalet utan bonus.autoSubmit – coachen granskar och skickar som före Karims beslut 2026-12-03 (G). Vägen finns kvar för
// avtal utan nyckeln; testerna som prövar Skicka, underlaget och kommunens beslut kör den. Det automatiska skickandet prövas i
// src/features/bonus/auto-skicka.test.ts.
import type { MemoryRuntime } from "@/data/memory-runtime";

export function coachSubmits(rt: Pick<MemoryRuntime, "store">, contractId = "c-bot"): void {
  const contract = rt.store.rows("contracts").find((c) => c.id === contractId);
  if (!contract) throw new Error(`Inget avtal ${contractId}`);
  const cfg = structuredClone(contract.config) as typeof contract.config & { bonus?: Record<string, unknown> };
  if (cfg.bonus) delete cfg.bonus.autoSubmit;
  rt.store.updateRow("contracts", contractId, { config: cfg });
}
