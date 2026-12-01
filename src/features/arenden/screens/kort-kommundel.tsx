"use client";
// Ändra kommundel på deltagarkortet (Karims beslut 2026-11-25): samordnaren, avtalsansvarig och coachen fyller i eller rättar
// deltagarens kommundel. Kommandot arenden.kommundel loggar bara att fältet ändrades – aldrig värdet.
import { useState } from "react";
import { useCommand } from "@/shell/backend";
import { Button, Field, Kv, Modal, Select, Stack, toast } from "@/ui";
import { caseSetHomeDistrict, type CaseCard } from "../api";

/** Dialogen Ändra kommundel. Visas bara när kortet har val att ändra (card.homeDistrict.options). */
export function DistrictModal({ card: c, onClose }: { card: CaseCard; onClose: () => void }) {
  const save = useCommand(caseSetHomeDistrict);
  const start = c.homeDistrict?.key ?? "";
  const [value, setValue] = useState(start);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!value) {
      setError("Välj deltagarens kommundel.");
      return;
    }
    const res = await save.run({ caseId: c.caseId, homeDistrict: value }).catch(() => null);
    if (!res || !res.ok) {
      if (res && !res.ok && res.error === "district") setError(res.message ?? "Välj en kommundel i listan.");
      else toast(res && !res.ok && res.message ? res.message : "Kommundelen kunde inte sparas.", "error");
      return;
    }
    toast(res.changed ? `Kommundelen för ${c.caseNumber} är sparad.` : "Inget ändrades.");
    onClose();
  };
  return (
    <Modal
      title="Ändra kommundel"
      onClose={onClose}
      dirty={value !== start}
      footer={
        <>
          <Button kind="ghost" onClick={onClose}>Avbryt</Button>
          <Button kind="primary" icon="check" pending={save.pending} onClick={() => void submit()}>Spara kommundelen</Button>
        </>
      }
    >
      <Stack>
        <Kv items={[["Ärende", <span key="n" className="font-bold tabular-nums">{c.caseNumber}</span>]]} />
        <Field id="arn-district" label="Kommundel" required error={error}>
          <Select
            id="arn-district"
            value={value}
            onValueChange={(v) => {
              setValue(v);
              setError(null);
            }}
            placeholder="Välj kommundel"
            options={[]}
            groups={c.homeDistrict?.options ?? []}
          />
        </Field>
      </Stack>
    </Modal>
  );
}
