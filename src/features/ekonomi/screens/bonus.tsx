"use client";
// Bonusfakturorna (/ekonomi/bonus/:month?, beslut 2026-11-04): en faktura per avtal och månad för de bonusanspråk som kommunen
// godkände under månaden – skild från månadens periodiska faktura. Samma steg som de periodiska: beställarreferens (krävs),
// inköpsordernummer (bara kommunens 99-nummer), godkänn efter månadsskiftet, skapa i Fortnox eller markera som manuellt
// fakturerad. En rad per bonussteg; ett anspråk som taket redan har nått får ingen rad och visas som "Taket är nått". Bara
// ekonomen (belopp).
// Karims designregel (2026-11-11, 2026-11-27): ingen ingress eller hjälptext; reglerna (taket) står som data på fakturan.
// Månadsväljaren visar alltid den månad som visas – månaden i adressen, inte kalendermånaden (fynd: en månad utan
// bonusanspråk saknades i listan och väljaren visade då en annan månad än sidan; vid byte visade den förra månaden tills
// nästa svar kom).
import { useState } from "react";
import { useCommand, useQuery } from "@/shell/backend";
import { useNav } from "@/shell/nav";
import type { ScreenProps } from "@/shell/routes";
import { kr } from "@/core/format";
import { monthName } from "@/core/time";
import { Button, Card, Empty, ErrorNotice, Field, IconText, Input, Loading, Notice, Page, Row, Select, Stack, Table, toast, useConfirm } from "@/ui";
import { billingApproveInvoice, billingMarkManual, billingSendFortnox, ekoBonus, ekoReissue, type BonusBillingView } from "../api";
import { CheckIcons, InvStatus, InvoicePoForm, InvoiceRefForm, reissueConfirm, RoleNotice, WRAP } from "./parts";

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export function BonusFakturaScreen({ params }: ScreenProps) {
  const month = /^\d{4}-\d{2}$/.test(params.month ?? "") ? params.month : undefined;
  const q = useQuery(ekoBonus, month ? { month } : {}, { keepPrevious: true });
  const crumbs = [{ label: "Fakturering", to: "/ekonomi" }, { label: "Bonusfakturor" }];
  if (q.error) return <Page className={WRAP} title="Bonusfakturor" crumbs={crumbs}><ErrorNotice error={q.error} onRetry={() => void q.refetch()} /></Page>;
  if (!q.data) return <Page className={WRAP} title="Bonusfakturor" crumbs={crumbs}><Loading /></Page>;
  // Månaden i adressen styr väljaren direkt (keepPrevious visar förra månadens svar medan nästa hämtas).
  return <Content v={q.data} crumbs={crumbs} shown={month ?? q.data.month} />;
}

function Content({ v, crumbs, shown }: { v: BonusBillingView; crumbs: { label: string; to?: string }[]; shown: string | null }) {
  const nav = useNav();
  const title = v.month ? `Bonusfakturor ${monthName(v.month)}` : "Bonusfakturor";
  // Väljaren visar den månad som visas: månaderna med godkända anspråk, och den visade månaden om den saknas i listan.
  const months = shown && !v.months.includes(shown) ? [shown, ...v.months].sort().reverse() : v.months;
  return (
    <Page className={WRAP} title={title} crumbs={crumbs}>
      <RoleNotice canAct={v.canAct} />
      {!v.on && <Notice tone="info" title="Bonus är inte påslagen i avtalet" />}
      {months.length > 1 && (
        <div className="w-[260px] max-w-full">
          <Field label="Vilken månad godkände kommunen anspråken?" id="eko-bonus-manad">
            <Select value={shown ?? ""} onValueChange={(m) => nav.replace(`/ekonomi/bonus/${m}`)} options={months.map((m) => ({ value: m, label: cap(monthName(m)) }))} />
          </Field>
        </div>
      )}
      {v.month && v.monthOpen && <IconText icon="clock">{v.monthOpen}</IconText>}
      {v.invoices.length === 0 ? (
        <Card>
          <Empty icon="award" title="Inga bonusfakturor">
            {v.month ? `Kommunen har inte godkänt något bonusanspråk i ${monthName(v.month)}.` : "Kommunen har inte godkänt något bonusanspråk än."}
          </Empty>
        </Card>
      ) : (
        v.invoices.map((inv) => <BonusInvoice key={inv.id} v={v} inv={inv} />)
      )}
    </Page>
  );
}

function BonusInvoice({ v, inv }: { v: BonusBillingView; inv: BonusBillingView["invoices"][number] }) {
  const approve = useCommand(billingApproveInvoice);
  const fortnox = useCommand(billingSendFortnox);
  const manual = useCommand(billingMarkManual);
  const reissue = useCommand(ekoReissue);
  const confirm = useConfirm();
  const [no, setNo] = useState("");
  const month = inv.month;
  const canChange = v.canAct && !inv.created;
  const onApprove = async () => {
    const res = await approve.run({ month, invoiceId: inv.id }).catch(() => null);
    if (!res || !res.ok) return toast(res && !res.ok ? res.message || "Fakturan kunde inte godkännas." : "Fakturan kunde inte godkännas.", "error");
    toast(`${inv.title} är godkänd.`);
  };
  const onFortnox = async () => {
    const res = await fortnox.run({ month, invoiceIds: [inv.id] }).catch(() => null);
    if (!res || !res.ok) return toast(res && !res.ok ? res.message || "Fakturan kunde inte skapas." : "Fakturan kunde inte skapas.", "error");
    toast(res.created.length ? `${inv.title} är skapad i Fortnox.` : res.blocked.length ? "Fakturan är stoppad." : "Fakturan är inte godkänd än.");
  };
  // En returnerad bonusfaktura krediteras och görs om med samma bonussteg (ekonomi.reissue, samma som månadens faktura).
  const onReissue = async () => {
    if (!(await confirm(reissueConfirm(true)))) return;
    const res = await reissue.run({ month, invoiceId: inv.id }).catch(() => null);
    if (!res || !res.ok) return toast(res && !res.ok ? res.message || "Rätta beställarreferensen innan du skapar en ny faktura." : "Fakturan kunde inte göras om.", "error");
    toast(res.reissued ? `${inv.title} är krediterad och en ny faktura är skapad.` : `${inv.title} är krediterad. Inget återstod att fakturera.`);
  };
  const onManual = async () => {
    const res = await manual.run({ month, invoiceId: inv.id, invoiceNo: no.trim() }).catch(() => null);
    if (!res || !res.ok) return toast(res && !res.ok ? res.message || "Fakturan kunde inte markeras." : "Fakturan kunde inte markeras.", "error");
    toast(`${inv.title} är markerad som manuellt fakturerad med fakturanummer ${no.trim()}.`);
    setNo("");
  };
  return (
    <Card title={inv.title} icon="award" actions={<InvStatus status={inv.status} />} flush>
      <Stack className="px-[18px] py-4">
        <Row>
          <span>
            <b>{inv.lines.length}</b> {inv.lines.length === 1 ? "bonussteg" : "bonussteg"} · summa exkl. moms <b className="tabular-nums">{kr(inv.amountOre)}</b> · moms <b className="tabular-nums">{kr(inv.vatOre)}</b>
          </span>
          {v.capOre != null && <span>Tak per deltagare: {kr(v.capOre)}</span>}
          <span>
            Er referens: <b className="tabular-nums">{inv.buyerReference ?? "saknas"}</b>
          </span>
          {inv.manualInvoiceNo && <span>Fakturanummer {inv.manualInvoiceNo}</span>}
          {inv.fortnoxNo && <span>Fortnox nr {inv.fortnoxNo}</span>}
        </Row>
        {inv.checks.length > 0 && <CheckIcons checks={inv.checks} column />}
      </Stack>
      <Table
        caption={`Rader på ${inv.title.toLowerCase()}`}
        rows={inv.lines}
        rowKey={(l) => `${l.caseId}:${l.bonusStep ?? 0}`}
        empty="Fakturan har inga rader."
        columns={[
          { key: "text", label: "Radtext", render: (l) => <span className="tabular-nums">{l.lineText}</span> },
          { key: "step", label: "Bonussteg", render: (l) => (l.bonusLabel ? `${l.bonusStep} · ${l.bonusLabel}` : "–") },
          { key: "art", label: "Artikel", render: (l) => <span className="tabular-nums">{l.articleNo || "–"}</span> },
          { key: "amount", label: "Belopp exkl. moms", num: true, nowrap: true, render: (l) => kr(l.amountOre) },
          { key: "vat", label: "Moms", num: true, render: (l) => `${l.vatRate} %` },
          { key: "checks", label: "Anmärkning", render: (l) => (l.checks.length ? <CheckIcons checks={l.checks} column /> : "–") },
        ]}
      />
      {inv.capped.length > 0 && (
        <div className="border-t border-ljusgra px-[18px] py-3">
          <Notice tone="info" title="Taket är nått – faktureras inte">
            <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
              {inv.capped.map((x) => (
                <li key={x.claimId}>
                  {x.caseNumber} · Bonussteg {x.step} ({x.label}) · pris i prislistan {kr(x.priceOre)}
                </li>
              ))}
            </ul>
          </Notice>
        </div>
      )}
      {canChange && (
        <Stack className="border-t border-ljusgra px-[18px] py-4">
          <InvoiceRefForm inv={inv} rules={v.refRules} canAct={v.canAct} idSuffix={`bonus-${inv.id}`} />
          <InvoicePoForm inv={inv} rules={v.refRules} idSuffix={`bonus-${inv.id}`} />
          <Row>
            {inv.status !== "approved" && (
              <Button kind="secondary" icon="check" pending={approve.pending} disabled={!!v.monthOpen || inv.lines.length === 0} onClick={() => void onApprove()}>
                Godkänn fakturan
              </Button>
            )}
            {v.fortnox.connected && (
              <Button kind="primary" icon="send" pending={fortnox.pending} disabled={inv.status !== "approved" || inv.blocked} onClick={() => void onFortnox()}>
                Skapa i Fortnox
              </Button>
            )}
          </Row>
          <Row>
            <Field label="Vilket fakturanummer fick fakturan?" id={`eko-bonus-no-${inv.id}`}>
              <Input value={no} onValueChange={setNo} inputMode="numeric" maxLength={10} />
            </Field>
            <Button kind="ghost" icon="check" pending={manual.pending} disabled={!/^\d{3,10}$/.test(no.trim()) || !!v.monthOpen || inv.blocked} onClick={() => void onManual()}>
              Markera som manuellt fakturerad
            </Button>
          </Row>
          {inv.blocked && <IconText icon="x-circle">Stoppad</IconText>}
        </Stack>
      )}
      {inv.status === "returned" && (
        <div className="border-t border-ljusgra px-[18px] py-4">
          <Notice tone="warn" icon="reply" title="Fakturan är returnerad av kommunen">
            <div className="flex flex-col gap-2">
              {inv.blocked ? "Beställarreferensen behöver rättas." : "Referensen är rättad."}
              {v.canAct && inv.blocked && <InvoiceRefForm inv={inv} rules={v.refRules} canAct={v.canAct} idSuffix={`bonus-retur-${inv.id}`} />}
              {v.canAct && !inv.blocked && (
                <Row>
                  <Button kind="primary" icon="refresh" pending={reissue.pending} onClick={() => void onReissue()}>
                    Kreditera och skapa ny faktura
                  </Button>
                </Row>
              )}
            </div>
          </Notice>
        </div>
      )}
    </Card>
  );
}
