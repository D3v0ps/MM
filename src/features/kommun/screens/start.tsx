"use client";
// Handläggarens startsida i portalen (/portal) – prototypens kom.start. Uppgifter som väntar på beslut står överst, sedan de
// tre stora knapparna (huvudhandlingen Beställ ny insats), sedan olästa rapporter och meddelanden. Ingen annan navigering på
// sidan (portallayouten visar ingen meny här). Beslut 2026-10-09 ("Vi behöver inte visa så mycket till kommunens
// handläggare"): inga händelser och inga siffror under knapparna. Karims designregel (2026-11-11, 2026-11-27): ingen överrubrik,
// ingress eller text under knapparna, och inget märke "Ny" i listor som redan heter Att göra eller Olästa.
import { isUnitManager } from "@/api/roles";
import { useCommand, useQuery } from "@/shell/backend";
import { path } from "@/shell/nav";
import { useSession } from "@/shell/session";
import { useReadOnly } from "@/shell/view-as";
import { BigButton, BigButtons, Button, Card, ErrorNotice, List, ListItem, Loading, Notice, PerspectiveLink, useToast } from "@/ui";
import { kommunStart, kommunTaskDone, type KomStart, type KomTask } from "../api";
import { fDT, fullText } from "../texts";
import { KIND_ICON, KomHead, KomPage, LeadIcon, SubLine, reportPath } from "./parts";
import { CaseworkerPicker, useViewFilterParams } from "./visa";

/** "Miljonbemanning behöver ditt beslut om BOT-26-0148" */
export const taskTitle = (t: KomTask): string =>
  t.kind === "customer_decision" ? `Miljonbemanning behöver ditt beslut${t.caseNumber ? ` om ${t.caseNumber}` : ""}` : `Uppgift från Miljonbemanning${t.caseNumber ? ` om ${t.caseNumber}` : ""}`;

/** Markera en uppgift som klar (kom.taskDone) med samma besked som prototypen. */
export function useTaskDone() {
  const done = useCommand(kommunTaskDone);
  const toast = useToast();
  return async (t: KomTask) => {
    const res = await done.run({ taskId: t.id }).catch(() => null);
    if (res && res.ok) toast("Uppgiften är klar och är borttagen från listan.");
    else toast("Uppgiften kunde inte markeras som klar.", "error");
  };
}

const deltagarePath = (caseId: string, flik?: string) => path(`/portal/deltagare/${encodeURIComponent(caseId)}`, { flik });

export function PortalStartScreen() {
  // Kommunens enhetschef (Karims beslut 2026-12-02): startsidan från en handläggares håll, eller alla.
  const q = useQuery(kommunStart, useViewFilterParams(), { keepPrevious: true });
  if (q.error) return <ErrorNotice error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <Loading />;
  return <StartContent d={q.data} />;
}

function StartContent({ d }: { d: KomStart }) {
  const doneTask = useTaskDone();
  // Kommunens vy (Miljonbemanning, Karims beslut 2026-12-02): bara läsning – inga knappar som skriver.
  const readOnly = useReadOnly();
  const chef = isUnitManager(useSession().actor.role);
  const items = [...d.unreadMessages.map((m) => ({ key: m.id, msg: m, rep: null })), ...d.unreadReports.map((r) => ({ key: r.id, msg: null, rep: r }))];
  const shown = items.slice(0, 3);
  const todo = d.tasks.length + d.bonus.length;
  const nothing = todo + items.length === 0;
  const allUnread = path("/portal/rapporter", { filter: "olasta", flik: d.unreadReports.length === 0 ? "meddelanden" : null });
  return (
    <KomPage>
      <KomHead title={`Välkommen, ${d.firstName}`} />
      <CaseworkerPicker />
      {d.profileIncomplete && !readOnly && (
        <Notice tone="info" title="Ditt telefonnummer eller din enhet saknas">
          <span className="flex">
            <Button icon="user" to="/portal/mina-uppgifter">
              Fyll i dina uppgifter
            </Button>
          </span>
        </Notice>
      )}
      {todo > 0 && (
        <Card title={`Att göra (${todo})`} icon="flag" tone="red" flush>
          <List>
            {/* Bonusanspråk att besluta om (beslut 2026-11-04) – en rad per bonussteg, inga belopp. */}
            {d.bonus.map((b) => (
              <ListItem
                key={b.claimId}
                leading={<LeadIcon name="award" />}
                title={`Progression och resultat att besluta om – ${b.caseNumber}`}
                sub={`Steg ${b.step} · ${b.label}`}
              >
                {b.sentAt && <SubLine>{fDT(b.sentAt)}</SubLine>}
                <span className="mt-2 flex flex-wrap items-center gap-3">
                  <Button icon="file" to={`/portal/bonus/${encodeURIComponent(b.claimId)}`}>
                    {b.canDecide && !readOnly ? "Läs och besluta" : "Läs underlaget"} <span className="sr-only">om steg {b.step} för {b.caseNumber}</span>
                  </Button>
                </span>
              </ListItem>
            ))}
            {d.tasks.map((t) => (
              <ListItem
                key={t.id}
                leading={<LeadIcon name="flag" />}
                title={taskTitle(t)}
                sub={fullText(t.text)}
              >
                <SubLine>{fDT(t.createdAt)}</SubLine>
                <span className="mt-2 flex flex-wrap items-center gap-3">
                  {t.caseId && (
                    <Button icon="message" to={deltagarePath(t.caseId, "meddelanden")}>
                      {readOnly ? "Läs" : "Läs och svara"}
                    </Button>
                  )}
                  {!readOnly && (
                    <Button kind="ghost" icon="check" onClick={() => void doneTask(t)}>
                      Markera som klar
                    </Button>
                  )}
                </span>
              </ListItem>
            ))}
          </List>
        </Card>
      )}
      {/* Huvudhandlingen direkt efter uppgifterna som väntar på beslut – de olästa kommer efter (beslut D8, C6). */}
      <BigButtons ariaLabel="Vad vill du göra?">
        {!readOnly && <BigButton primary icon="file-plus" title="Beställ ny insats" to="/portal/bestall" />}
        <BigButton icon="users" title={chef ? "Deltagare" : "Mina deltagare"} to="/portal/deltagare" />
        <BigButton icon="mail" title="Rapporter och meddelanden" to="/portal/rapporter" />
      </BigButtons>
      {items.length > 0 && (
        <Card
          title={`Olästa rapporter och meddelanden (${items.length})`}
          icon="mail"
          flush
          foot={
            items.length > shown.length ? (
              <Button iconRight="arrow-right" to={allUnread}>
                Visa alla olästa ({items.length})
              </Button>
            ) : undefined
          }
        >
          <List>
            {shown.map((it) =>
              it.msg ? (
                <ListItem
                  key={it.key}
                  to={deltagarePath(it.msg.caseId, "meddelanden")}
                  chevron
                  leading={<LeadIcon name={it.msg.meeting ? "calendar" : "message"} />}
                  title={`${it.msg.meeting ? "Mötesförfrågan" : "Nytt meddelande"} om ${it.msg.caseNumber}`}
                  sub={`Från ${it.msg.senderLabel} · ${fDT(it.msg.createdAt)}`}
                />
              ) : it.rep ? (
                <ListItem
                  key={it.key}
                  to={reportPath(it.rep.id, "start")}
                  chevron
                  leading={<LeadIcon name={KIND_ICON[it.rep.kind] ?? "file"} />}
                  title={it.rep.title}
                  sub={it.rep.sub}
                >
                  <SubLine>Levererad {fDT(it.rep.deliveredAt)}</SubLine>
                </ListItem>
              ) : null,
            )}
          </List>
        </Card>
      )}
      {nothing && <Notice tone="ok" title="Du har inga uppgifter och inga olästa rapporter eller meddelanden." />}
      <div className="flex flex-wrap items-center gap-3">
        <PerspectiveLink role="samordnare" to="/min-vecka" label="Se startsidan hos Miljonbemanning" />
      </div>
    </KomPage>
  );
}
