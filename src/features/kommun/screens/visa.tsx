"use client";
// Kommunens enhetschef (Karims beslut 2026-12-02): valet "Visa" – alla handläggares beställningar eller en handläggares, så att
// hon ser portalen från hens håll. Valet gäller startsidan, deltagarna och rapporterna och skickas som id till frågorna
// (handlaggare). Det finns bara i minnet för den inloggade (eller för kommunanvändaren i kommunens vy) – aldrig i adressen eller
// webblagringen – och visas bara för enhetschefen.
import { useSyncExternalStore } from "react";
import { isUnitManager } from "@/api/roles";
import { useQuery } from "@/shell/backend";
import { useSession } from "@/shell/session";
import { Field, Select } from "@/ui";
import { kommunCaseworkers } from "../api";

type State = { owner: string; value: string | null };
let state: State = { owner: "", value: null };
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = () => state;

/** Enhetschefens val: handläggarens id, eller null = alla handläggare. Alltid null för handläggaren. */
export function useCaseworkerFilter(): [string | null, (v: string | null) => void] {
  const { actor } = useSession();
  const s = useSyncExternalStore(subscribe, snapshot, snapshot);
  const value = isUnitManager(actor.role) && s.owner === actor.userId ? s.value : null;
  const set = (v: string | null) => {
    state = { owner: actor.userId, value: v };
    for (const l of listeners) l();
  };
  return [value, set];
}

/** Parametrarna till portalens frågor: { handlaggare } bara när enhetschefen valt en handläggare. */
export function useViewFilterParams(): { handlaggare?: string } {
  const [value] = useCaseworkerFilter();
  return value ? { handlaggare: value } : {};
}

const ALL = "alla";

/** "Visa: Alla handläggare / <namn>" – bara för kommunens enhetschef. */
export function CaseworkerPicker() {
  const { actor } = useSession();
  const chef = isUnitManager(actor.role);
  const [value, setValue] = useCaseworkerFilter();
  const q = useQuery(kommunCaseworkers, chef ? {} : null);
  if (!chef || !q.data?.length) return null;
  return (
    <Field id="kom-visa" label="Visa">
      <Select
        id="kom-visa"
        value={value ?? ALL}
        onValueChange={(v) => setValue(v === ALL ? null : v)}
        options={[{ value: ALL, label: "Alla handläggare" }, ...q.data.map((u) => ({ value: u.id, label: u.name }))]}
      />
    </Field>
  );
}
