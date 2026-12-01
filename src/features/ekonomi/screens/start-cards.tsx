"use client";
// Ekonomens åtgärder och listan Att åtgärda (Fakturering, /ekonomi). Raderna räknas av invoiceTodos (../todo.ts) – samma rader
// som ekonomens Min vecka: en rad per faktura med alla anmärkningar och en knapp, och uppgifterna till ekonomen på egna rader.
// Karims designregel (fynd U32, 2026-11-27): samma stoppade beställarreferens stod förut på fyra ställen på Fakturering
// (ruta, körningskortet, uppgiften och kortet Fakturor som saknar beställarreferens) – nu står den på fakturans rad.
// Beslut 2026-10-07 (synpunkt #13): en faktura per avtal och månad – referensen fylls i per faktura.
import { useState, type ReactNode } from "react";
import { useCommand } from "@/shell/backend";
import { useNav } from "@/shell/nav";
import { useRuntime } from "@/shell/runtime";
import { slaStatus } from "@/core/sla";
import { todoSummary, whenText } from "@/core/todo";
import { BuildPhase, Button, TodoList, useConfirm, toast, type TodoItem, type TodoStatus } from "@/ui";
import { ekoReissue, ekoTaskDone, type BillingStartView, type ReturnedRow, type TaskView } from "../api";
import { plural, refInfo } from "../model";
import { invoiceTodos, type InvoiceTodoAction } from "../todo";
import { InvoiceRefModal, type RefInvoice } from "./parts";

/** Åtgärderna i listan: fyll i fakturans referens (dialogen), kreditera och skapa ny, markera uppgift som klar, öppna körningen. */
export type BillingActions = {
  canAct: boolean;
  openRef: (inv: { invoiceId: string; month: string; title: string; buyerReference: string | null }) => void;
  reissue: (inv: ReturnedRow) => Promise<void>;
  reissuePending: boolean;
  taskDone: (t: TaskView) => Promise<void>;
  taskDonePending: boolean;
  toRun: (month: string, extra?: Record<string, string>) => void;
  /** Dialogen för beställarreferensen (renderas av sidan). */
  modal: ReactNode;
};

/** Sökvägen till månadens fakturakörning, t.ex. runPath("2027-01", { filter: "godkannande" }) – för länkar och rutor. */
export function runPath(month: string, extra?: Record<string, string>): string {
  const qs = new URLSearchParams(extra).toString();
  return `/ekonomi/${month}${qs ? `?${qs}` : ""}`;
}

export function useBillingActions(v: BillingStartView): BillingActions {
  const nav = useNav();
  const demo = useRuntime() === "demo";
  const confirm = useConfirm();
  const reissueCmd = useCommand(ekoReissue);
  const taskDoneCmd = useCommand(ekoTaskDone);
  const [refModal, setRefModal] = useState<RefInvoice | null>(null);
  const reissue = async (inv: ReturnedRow) => {
    const r = await reissueCmd.run({ month: inv.month, invoiceId: inv.invoiceId });
    if (!r.ok) toast(r.message ?? "Rätta beställarreferensen innan du skapar en ny faktura.", "error");
    else if (!r.reissued) toast(`${inv.title} är krediterad. Inga veckor återstår att fakturera, så ingen ny faktura skapades.`);
    else toast(`${inv.title} är krediterad och en ny är skapad${demo ? " (simulerat)" : ""}.`);
  };
  const taskDone = async (t: TaskView) => {
    if (v.refInvoices.length) {
      const ok = await confirm({
        title: "Markera uppgiften som klar?",
        body: "Minst en faktura saknar fortfarande giltig beställarreferens. Vill du ändå markera uppgiften som klar?",
        confirmLabel: "Markera som klar",
      });
      if (!ok) return;
    }
    await taskDoneCmd.run({ taskId: t.id });
    toast("Uppgiften är markerad som klar.");
  };
  const toRun = (month: string, extra?: Record<string, string>) => nav.push(runPath(month, extra));
  return {
    canAct: v.canAct,
    openRef: (inv) =>
      setRefModal({
        id: inv.invoiceId, month: inv.month, title: inv.title, buyerReference: inv.buyerReference, ref: refInfo(inv.buyerReference, v.refRules),
        refSuggestions: v.refSuggestions[inv.invoiceId] ?? [],
      }),
    reissue,
    reissuePending: reissueCmd.pending,
    taskDone,
    taskDonePending: taskDoneCmd.pending,
    toRun,
    modal: refModal ? <InvoiceRefModal inv={refModal} rules={v.refRules} canAct={v.canAct} onClose={() => setRefModal(null)} /> : null,
  };
}

/** Statusen under tiden: försenad (röd varning), brådskar (röd klocka) eller snart (klocka) – text och ikon. */
const statusOf = (dueAt: string | null, now: string): TodoStatus | null => {
  if (!dueAt) return null;
  const s = slaStatus(dueAt.includes("T") ? dueAt : `${dueAt}T23:59`, null, { now });
  return s.tone === "over" ? { text: s.label, tone: "late" } : s.tone === "urgent" ? { text: s.label, tone: "urgent" } : s.tone === "soon" ? { text: s.label, tone: "soon" } : null;
};

/**
 * Att åtgärda: en rad per faktura med alla anmärkningar och en knapp (invoiceTodos). Tom lista = en rad "Inget att åtgärda".
 * now = serverns klocka (session.ping – demoklockan i prototypen).
 */
export function AttAtgarda({ v, a, now }: { v: BillingStartView; a: BillingActions; now: string }) {
  const rows = invoiceTodos(v, now);
  const sum = todoSummary(rows, now);
  const items: TodoItem[] = rows.map((r) => ({
    key: r.key,
    icon: r.action?.kind === "task" ? "inbox" : "file",
    when: r.dueAt ? `Senast ${whenText(r.dueAt, now)}` : undefined,
    status: statusOf(r.dueAt, now),
    title: r.title,
    notes: r.notes,
    action: r.action ? <InvoiceTodoButton act={r.action} title={r.title} a={a} /> : null,
    testId: r.invoiceId ? `atgarda-${r.invoiceId}` : r.key,
  }));
  return (
    <TodoList
      id="eko-att-atgarda"
      title="Att åtgärda"
      icon="card"
      summary={`${plural(sum.total, "sak", "saker")}${sum.late ? ` · ${sum.late} försenad${sum.late === 1 ? "" : "e"}` : ""}`}
      items={items}
      empty="Inget att åtgärda."
    />
  );
}

/** Radens knapp. Kommandona är desamma som på ekonomens Min vecka (useBillingActions). */
export function InvoiceTodoButton({ act, title, a }: { act: InvoiceTodoAction; title: string; a: BillingActions }) {
  const what = (
    <>
      {" "}
      <span className="sr-only">– {title}</span>
    </>
  );
  if (!a.canAct && act.kind !== "run" && act.kind !== "approve" && act.kind !== "bonus") return null;
  switch (act.kind) {
    case "ref":
      return (
        <Button kind="secondary" icon="edit" onClick={() => a.openRef(act)}>
          Fyll i referensen{what}
        </Button>
      );
    case "reissue":
      return (
        <>
          <Button kind="secondary" icon="refresh" pending={a.reissuePending} onClick={() => void a.reissue(act.row)}>
            Kreditera och skapa ny{what}
          </Button>
          {/* Knappen fungerar – bara prototypen visar utvecklingsfasen. */}
          <BuildPhase fas={2} />
        </>
      );
    case "approve":
      return (
        <Button kind="secondary" iconRight="arrow-right" to={runPath(act.month, { filter: "godkannande" })}>
          Godkänn veckorna{what}
        </Button>
      );
    case "run":
      return (
        <Button kind="secondary" iconRight="arrow-right" to={runPath(act.month)}>
          Öppna körningen{what}
        </Button>
      );
    case "bonus":
      return (
        <Button kind="secondary" iconRight="arrow-right" to={`/ekonomi/bonus/${act.month}`}>
          Öppna bonusfakturan{what}
        </Button>
      );
    case "task":
      return (
        <Button kind="secondary" icon="check" pending={a.taskDonePending} onClick={() => void a.taskDone(act.task)}>
          Markera som klar <span className="sr-only">– uppgiften från {act.task.fromName}</span>
        </Button>
      );
  }
}
