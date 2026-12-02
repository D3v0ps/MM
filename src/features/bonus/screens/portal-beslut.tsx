"use client";
// Kommunens beslut om ett bonusanspråk (/portal/bonus/:claimId, SPEC §7.17, beslut 2026-11-04). En sak per skärm:
//   1. Läs underlaget (?steg saknas): vad Miljonbemanning begär och redovisningsunderlaget – också som PDF
//   2. Ditt beslut (?steg=beslut): Godkänn eller Avslå, med frivillig motivering
//   3. Bekräfta (?steg=bekrafta): en mening om vad som händer, Bekräfta beslutet
// Klarspråk, 18 px text (också i underlaget) och klickytor minst 44 × 44 px (portalens layout). Karims designregel (2026-11-11,
// 2026-11-27): ingen överrubrik, ingress eller hjälptext – frågan är etiketten, ett personnummer i motiveringen stoppas av
// servern med ett fel, och vad som händer står i bekräftelsen före beslutet. Underlagets avsnitt 1 har steget, deltagaren,
// ärendenumret och när det skickades, så de står inte en gång till ovanför. Beslutssteget har ärendenumret i rubriken, och
// det beslutade läget (utan underlaget) har deltagaren och ärendenumret som uppgifter under beskedet. Inga belopp och inga
// dokument: intygen skickas på annat sätt. Visningen av underlaget loggas en gång per sidbesök – också i kommunens vy.
import { useState } from "react";
import { useCommand, useQuery } from "@/shell/backend";
import { useReadOnly } from "@/shell/view-as";
import { pick, useQueryPatch } from "@/shell/url-state";
import { usePageTitle } from "@/shell/page-effects";
import { useUnsavedGuard } from "@/shell/guard";
import type { ScreenProps } from "@/shell/routes";
import { fmtDateFull } from "@/core/time";
import { Button, Card, ErrorNotice, Field, Kv, Loading, Notice, Row, Seg, Stack, TextArea, useAuditView } from "@/ui";
import { KomHead, KomPage } from "@/features/kommun/screens/parts";
import { auditView } from "@/features/session/api";
import { bonusDecide, bonusPortal, bonusUnderlag, type BonusPortalView } from "../api";
import { BonusStatusBadge } from "./kort-bonus";
import { UnderlagPaper, UnderlagPdfButton } from "./underlag";

/**
 * Underlaget i portalens 18 px (U31): papperet har 13–15 px för MB:s skärmar och PDF:en. Bara här, utan att ändra papperet eller
 * underlaget – `!` behövs eftersom papperets egna regler för tabeller och text har samma vikt.
 */
const PAPER_PORTAL =
  "[&_article]:text-portal! [&_table]:text-portal! [&_p]:text-portal! [&_.text-meta]:text-portal! [&_.text-small]:text-portal! [&_h2:not([data-paper-title])]:text-body!";

const STEPS = ["lasa", "beslut", "bekrafta"] as const;
type Decision = "approved" | "rejected";

export function PortalBonusScreen({ params, query }: ScreenProps) {
  const q = useQuery(bonusPortal, { claimId: params.claimId ?? "" });
  if (q.error) return <KomPage><ErrorNotice error={q.error} onRetry={() => void q.refetch()} /></KomPage>;
  if (q.data === undefined) return <KomPage><Loading /></KomPage>;
  if (q.data === null) {
    return (
      <KomPage narrow>
        <KomHead title="Progression och resultat" back={{ label: "Till startsidan", to: "/portal" }} />
        <Notice tone="info" title="Anspråket finns inte, eller så har du inte behörighet att se det." />
      </KomPage>
    );
  }
  return <Content key={q.data.claimId} v={q.data} step={pick(query, "steg", STEPS, "lasa")} />;
}

function Content({ v, step }: { v: BonusPortalView; step: (typeof STEPS)[number] }) {
  usePageTitle(`Progression och resultat ${v.caseNumber} · steg ${v.step}`);
  const view = useCommand(bonusUnderlag);
  const logView = useCommand(auditView);
  // Kommunens vy (Miljonbemanning, Karims beslut 2026-12-02): bara läsning – inget beslut och ingen nedladdning. Visningen loggas
  // ändå (CLAUDE.md punkt 3): med session.auditView och den som tittar som aktör, eftersom bonus.underlag nekas i vyn.
  const readOnly = useReadOnly();
  const canDecide = v.canDecide && !readOnly;
  useAuditView(`bonus:${v.claimId}`, () =>
    (readOnly
      ? logView.run({ action: "bonus_claim.underlag_viewed", entity: "bonus_claim", entityId: v.claimId })
      : view.run({ claimId: v.claimId, purpose: "view" })
    ).catch(() => undefined),
  );
  const patch = useQueryPatch();
  const [decision, setDecision] = useState<Decision | null>(null);
  const [note, setNote] = useState("");
  const [done, setDone] = useState<Decision | null>(null);
  const decide = useCommand(bonusDecide);
  const [error, setError] = useState<string | null>(null);
  useUnsavedGuard(!done && (decision !== null || note.trim() !== ""));
  const title = `Steg ${v.step} · ${v.label}`;
  const back = { label: "Till startsidan", to: "/portal" };
  const self = `/portal/bonus/${encodeURIComponent(v.claimId)}`;

  if (done || v.decision) {
    const d = done ?? v.decision?.decision;
    return (
      <KomPage narrow>
        <KomHead title={title} back={back} />
        {/* Just nu beslutat av handläggaren: "Du har …". Annars neutralt – en kollega kan ha beslutat, eller Miljonbemanning
            registrerat ett beslut som kom med mejl. */}
        <Notice
          tone="ok"
          title={
            done
              ? done === "approved" ? "Du har godkänt underlaget om progression och resultat" : "Du har avslagit underlaget om progression och resultat"
              : `Kommunen har ${d === "approved" ? "godkänt" : "avslagit"} underlaget om progression och resultat ${fmtDateFull(v.decision?.at)}`
          }
        >
          {done ? "Beslutet är sparat. Miljonbemanning får veta beslutet." : v.decision?.via === "mejl" ? "Beslut via mejl, registrerat av Miljonbemanning." : "Beslut i portalen."}
        </Notice>
        {/* Utan underlaget på sidan: vem beslutet gäller står här (överrubriken är borttagen, uppgifterna flyttade hit). */}
        <Kv items={[["Deltagare", v.participantName], ["Ärendenummer", v.caseNumber], !done && v.decision?.note ? ["Motivering", v.decision.note] : null]} />
        <Row>
          {!readOnly && <UnderlagPdfButton claimId={v.claimId} />}
          <Button kind="ghost" icon="arrow-right" to={`/portal/deltagare/${encodeURIComponent(v.caseId)}`}>Till deltagaren</Button>
        </Row>
      </KomPage>
    );
  }

  if (step === "beslut" && canDecide) {
    return (
      <KomPage narrow>
        <KomHead title={`Ditt beslut om steg ${v.step} för ${v.caseNumber}`} back={{ label: "Tillbaka till underlaget", to: self }} />
        <Card>
          <Stack>
            <Field label="Godkänner du underlaget om progression och resultat?" id="bonus-beslut">
              <Seg ariaLabel="Godkänner du underlaget om progression och resultat?" value={decision ?? ""} onValueChange={(x) => setDecision(x as Decision)} options={[{ value: "approved", label: "Godkänn" }, { value: "rejected", label: "Avslå" }]} />
            </Field>
            <Field label="Vill du skriva varför? (frivilligt)" id="bonus-motivering">
              <TextArea value={note} maxLength={1000} rows={3} onValueChange={setNote} />
            </Field>
            <Row>
              <Button kind="primary" iconRight="arrow-right" disabled={!decision} onClick={() => patch({ steg: "bekrafta" })}>
                Fortsätt
              </Button>
            </Row>
          </Stack>
        </Card>
      </KomPage>
    );
  }

  if (step === "bekrafta" && canDecide && decision) {
    const onConfirm = async () => {
      setError(null);
      const res = await decide.run({ claimId: v.claimId, decision, ...(note.trim() ? { note: note.trim() } : {}) }).catch(() => null);
      if (!res) return setError("Beslutet kunde inte sparas. Försök igen.");
      if (!res.ok) return setError(res.message || "Beslutet kunde inte sparas.");
      setDone(decision);
    };
    return (
      <KomPage narrow>
        <KomHead title="Bekräfta beslutet" back={{ label: "Ändra beslutet", to: `${self}?steg=beslut` }} />
        <Card>
          <Stack>
            <p className="m-0">
              Du {decision === "approved" ? "godkänner" : "avslår"} steg {v.step} ({v.label}) för {v.caseNumber}.
              {decision === "approved" ? " Miljonbemanning fakturerar steget på en egen faktura." : " Miljonbemanning får veta att anspråket är avslaget."}
            </p>
            {note.trim() && <Kv items={[["Din motivering", note.trim()]]} />}
            {error && <Notice tone="critical" title="Det gick inte">{error}</Notice>}
            <Row>
              {/* Ändra beslutet finns överst (tillbakaknappen) – ingen andra knapp för samma sak. */}
              <Button kind="primary" icon="check" pending={decide.pending} onClick={() => void onConfirm()}>
                Bekräfta beslutet
              </Button>
            </Row>
          </Stack>
        </Card>
      </KomPage>
    );
  }

  return (
    <KomPage>
      <KomHead title={title} back={back} actions={<BonusStatusBadge status={v.status} text={v.statusText} icon={v.icon} />} />
      {v.waitingForStep3 && <Notice tone="info" icon="clock" title="Beslutas när steg 3 är godkänt" />}
      {v.status === "submitted" && !v.waitingForStep3 && !v.canDecide && <Notice tone="info" title="Bara handläggaren som beställde insatsen kan besluta" />}
      <Row>
        {canDecide && (
          <Button kind="primary" iconRight="arrow-right" onClick={() => patch({ steg: "beslut" })}>
            Gå vidare till beslut
          </Button>
        )}
        {!readOnly && <UnderlagPdfButton claimId={v.claimId} />}
      </Row>
      <div className={PAPER_PORTAL}>
        <UnderlagPaper u={v.underlag} participantName={v.participantName} />
      </div>
    </KomPage>
  );
}
