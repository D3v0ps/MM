"use client";
// Kontaktlistan (Karims beslut 2026-12-09): deltagarnas e-post och telefonnummer som Excel-fil eller som mottagare att kopiera till
// fältet Dold kopia. Bara samordnare, avtalsansvarig och coach (modellens contactList). Servern väljer deltagarna, bygger filen och
// loggar varje uttag (arenden.kontaktlistaFil, arenden.kontaktlistaKopiera) – skärmen sparar filen eller kopierar texten.
// Inga nummer eller adresser i länkar. Kopieringen efter serveranropet kan nekas av webbläsaren – då står mottagarna kvar som
// markerbar text.
import { useState } from "react";
import { base64ToBytes } from "@/core/export/base64";
import { useCommand } from "@/shell/backend";
import { Button, Field, ModalCancelButton, Modal, Notice, Select, Stack, TextArea, toast, useDownload } from "@/ui";
import { caseContactsCopy, caseContactsFile, CASE_LIST_SCOPES, CONTACT_SELECTIONS, type CaseListModel, type ContactListCounts, type ContactSelection } from "../api";

const SELECTION_LABEL: Record<ContactSelection, string> = {
  pagaende: "Pågående och pausade",
  bekraftade: "Bekräftade som inte har startat",
  alla: "Bekräftade, pågående och pausade",
};
const FAILED = "Det gick inte att hämta kontaktlistan. Försök igen.";
const TEXT_ID = "kl-mottagare-text";
type Scope = (typeof CASE_LIST_SCOPES)[number];
type Recipients = "email" | "telavox";

/** Valen förifyllda från listans filter (yrkesområde, huvudcoach, Mina eller alla). Status: bekräftade → bekräftade, annars pågående. */
export type ContactListStart = { selection: ContactSelection; areaCode: string; leadCoachId: string; scope: Scope };

/** "42 deltagare. 3 saknar telefonnummer." – bara antal. */
function fileStatus(c: ContactListCounts, telavox: boolean): string {
  const parts = [`${c.rows} deltagare.`];
  if (c.missingPhone) parts.push(`${c.missingPhone} saknar telefonnummer.`);
  if (c.missingEmail) parts.push(`${c.missingEmail} saknar e-postadress.`);
  if (telavox && c.missingMobile) parts.push(`${c.missingMobile} har inget svenskt mobilnummer.`);
  if (telavox && c.duplicatePhone) parts.push(`${c.duplicatePhone} har samma mobilnummer som någon annan.`);
  return parts.join(" ");
}
/** "12 mottagare. 3 deltagare saknar e-postadress." – bara antal. */
function copyStatus(r: { recipients: number; missing: number; duplicates: number }, kind: Recipients): string {
  const parts = [`${r.recipients} mottagare.`];
  if (r.missing) parts.push(`${r.missing} deltagare saknar ${kind === "email" ? "e-postadress" : "svenskt mobilnummer"}.`);
  if (r.duplicates) parts.push(`${r.duplicates} deltagare har samma ${kind === "email" ? "adress" : "mobilnummer"} som någon annan.`);
  return parts.join(" ");
}

export function KontaktlistaDialog({ model, start, coachView, onClose }: { model: CaseListModel; start: ContactListStart; coachView: boolean; onClose: () => void }) {
  const cl = model.contactList;
  const file = useCommand(caseContactsFile);
  const copyCmd = useCommand(caseContactsCopy);
  const download = useDownload();
  const [selection, setSelection] = useState<ContactSelection>(start.selection);
  const [areaCode, setAreaCode] = useState(start.areaCode);
  const [leadCoachId, setLeadCoachId] = useState(start.leadCoachId);
  const [scope, setScope] = useState<Scope>(start.scope);
  const [recipients, setRecipients] = useState<Recipients>("email");
  const [status, setStatus] = useState<{ tone: "ok" | "critical"; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  if (!cl) return null;
  const busy = file.pending || copyCmd.pending;
  const input = () => ({
    contractId: cl.contractId, selection, scope: coachView ? scope : ("alla" as const), ...(areaCode ? { areaCode } : {}), ...(leadCoachId ? { leadCoachId } : {}),
  });
  const changed = (f: () => void) => {
    f();
    setStatus(null);
    setCopied(null);
  };

  const getFile = async () => {
    if (busy) return;
    setCopied(null);
    const r = await file.run(input()).catch(() => null);
    if (!r || !r.ok) {
      setStatus({ tone: "critical", text: (r && !r.ok && r.message) || FAILED });
      return;
    }
    const saved = await download(r.filename, base64ToBytes(r.content), r.mime);
    setStatus(saved === false ? { tone: "critical", text: "Filen sparades inte. Du kan hämta den igen." } : { tone: "ok", text: fileStatus(r.counts, cl.telavox) });
  };

  const copyRecipients = async () => {
    if (busy) return;
    const kind: Recipients = cl.telavox ? recipients : "email";
    const r = await copyCmd.run({ ...input(), recipients: kind }).catch(() => null);
    if (!r || !r.ok) {
      setCopied(null);
      setStatus({ tone: "critical", text: (r && !r.ok && r.message) || FAILED });
      return;
    }
    setCopied(r.text);
    setStatus({ tone: "ok", text: copyStatus(r, kind) });
    try {
      await navigator.clipboard.writeText(r.text);
      toast("Mottagarna är kopierade.");
    } catch {
      // Rutan med mottagarna visas efter nästa rendering – markera texten där.
      setTimeout(() => {
        const el = document.getElementById(TEXT_ID);
        if (el instanceof HTMLTextAreaElement) {
          el.focus();
          el.select();
        }
      }, 0);
      toast("Mottagarna kunde inte kopieras automatiskt. De är markerade – kopiera dem med Ctrl+C (Cmd+C på Mac).", "error");
    }
  };

  return (
    <Modal
      title="Kontaktlista"
      onClose={onClose}
      footer={
        <>
          <ModalCancelButton>Stäng</ModalCancelButton>
          <Button icon="copy" pending={copyCmd.pending} onClick={() => void copyRecipients()}>
            Kopiera mottagare
          </Button>
          <Button kind="primary" icon="download" pending={file.pending} onClick={() => void getFile()}>
            Hämta Excel-fil
          </Button>
        </>
      }
    >
      <Stack>
        <Field label="Vilka deltagare" id="kl-urval">
          <Select value={selection} onValueChange={(v) => changed(() => setSelection(v as ContactSelection))} options={CONTACT_SELECTIONS.map((v) => ({ value: v, label: SELECTION_LABEL[v] }))} />
        </Field>
        {coachView && (
          <Field label="Visa" id="kl-vilka">
            <Select value={scope} onValueChange={(v) => changed(() => setScope(v as Scope))} options={[{ value: "mina", label: "Mina ärenden" }, { value: "alla", label: "Alla ärenden i avtalet" }]} />
          </Field>
        )}
        <Field label="Yrkesområde" id="kl-omrade">
          <Select value={areaCode} onValueChange={(v) => changed(() => setAreaCode(v))} placeholder="Alla yrkesområden" options={model.areas.map((a) => ({ value: a.code, label: `${a.code} – ${a.name}` }))} />
        </Field>
        <Field label="Huvudcoach" id="kl-coach">
          <Select value={leadCoachId} onValueChange={(v) => changed(() => setLeadCoachId(v))} placeholder="Alla coacher" options={model.coaches.map((u) => ({ value: u.id, label: u.name }))} />
        </Field>
        {cl.telavox && (
          <Field label="Kopiera mottagare för" id="kl-mottagare">
            <Select value={recipients} onValueChange={(v) => changed(() => setRecipients(v as Recipients))} options={[{ value: "email", label: "E-post" }, { value: "telavox", label: "SMS via Telavox" }]} />
          </Field>
        )}
        {status && <Notice tone={status.tone} title={status.text} />}
        {copied && (
          <Field label="Mottagare" id={TEXT_ID}>
            <TextArea value={copied} readOnly rows={4} data-recipients="" onFocus={(e) => e.currentTarget.select()} />
          </Field>
        )}
      </Stack>
    </Modal>
  );
}
