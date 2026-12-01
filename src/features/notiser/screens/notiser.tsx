"use client";
// Personliga notiser (/notiser, prototypens vy notiser i 05-notiser.js): tilldelning, påminnelse, eskalering och meddelande.
// Varje notis har exakt en mottagare. Coachen ser sina påminnelser men aldrig att ett ärende eskalerats till chefen –
// det styrs av vilka notiser hanteraren räknar fram för rollen, inte av skärmen.
// Karims designregel (2026-11-11, 2026-11-27): ingen överrubrik, ingress eller förklarande ruta ("Så fungerar påminnelserna").
// När påminnelserna skickas och att eskaleringen inte syns för coachen står som rader (Kv) – det är regler, ingen förklaring.
import { useState } from "react";
import { fmtDateTime } from "@/core/time";
import { useCommand, useQuery } from "@/shell/backend";
import { DemoOnly } from "@/shell/runtime";
import {
  Badge, Button, Card, Empty, focusPageHeading, focusSoon, Icon, Kv, List, ListItem, Page, PerspectiveLink, QueryView, Row, Seg, type BadgeTone, type IconName,
} from "@/ui";
import { notifList, notifRead, type NotifList, type NotifView } from "../api";

const KIND: Record<NotifView["kind"], { label: string; icon: IconName; tone: BadgeTone }> = {
  assignment: { label: "Tilldelning", icon: "user", tone: "bluetone" },
  progress_reminder: { label: "Påminnelse", icon: "bell", tone: "grey" },
  // Röd flagga (ikonen) är radens enda röda – märket är konturmärke.
  progress_escalation: { label: "Eskalering", icon: "flag", tone: "outline" },
  message: { label: "Meddelande", icon: "message", tone: "outline" },
  bonus_decision: { label: "Beslut om progression och resultat", icon: "award", tone: "bluetone" },
  // Intagsansvarig (Karims beslut 2026-11-09): en ny beställning att ta emot, och en deltagare som är mottagen. Bara i appen.
  new_order: { label: "Ny beställning", icon: "inbox", tone: "bluetone" },
  case_received: { label: "Mottagen", icon: "check-circle", tone: "outline" },
};
type Filter = "alla" | "olasta" | NotifView["kind"];

export function NotiserScreen() {
  const q = useQuery(notifList, {});
  const read = useCommand(notifRead);
  const unread = q.data?.items.filter((n) => !n.readAt) ?? [];
  return (
    <Page
      title="Notiser"
      actions={
        unread.length > 0 ? (
          <Button
            icon="check"
            pending={read.pending}
            onClick={async () => {
              await read.run({ ids: unread.map((n) => n.id) }).catch(() => null);
              // Knappen försvinner: fokus till sidans rubrik.
              requestAnimationFrame(() => focusPageHeading());
            }}
          >
            Markera alla som lästa
          </Button>
        ) : undefined
      }
    >
      <QueryView query={q}>{(d) => <NotiserContent d={d} onRead={(ids) => read.run({ ids })} />}</QueryView>
    </Page>
  );
}

const notifDomId = (id: string) => `notis-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`;

function NotiserContent({ d, onRead }: { d: NotifList; onRead: (ids: string[]) => Promise<unknown> }) {
  const [filter, setFilter] = useState<Filter>("alla");
  const [open, setOpen] = useState<string | null>(null);
  const all = d.items;
  const unread = all.filter((n) => !n.readAt);
  const list = all.filter((n) => filter === "alla" || (filter === "olasta" && !n.readAt) || n.kind === filter);
  const kinds = (Object.keys(KIND) as NotifView["kind"][]).filter((k) => all.some((n) => n.kind === k));
  // Läst: knappen försvinner – fokus till nästa notis (annars föregående, annars sidans rubrik).
  const markRead = async (n: NotifView) => {
    const i = list.findIndex((x) => x.id === n.id);
    const next = list[i + 1] ?? (filter === "olasta" ? list[i - 1] : undefined);
    await onRead([n.id]);
    if (next) focusSoon(notifDomId(next.id));
    else if (filter === "olasta") requestAnimationFrame(() => focusPageHeading());
    else focusSoon(notifDomId(n.id));
  };
  const target = (n: NotifView) => {
    if (!n.caseId) return null;
    const id = encodeURIComponent(n.caseId);
    if (n.kind === "progress_reminder") return { to: `/avstamning/${id}`, label: "Öppna mötet" };
    if (n.kind === "message") return { to: `/arenden/${id}?flik=meddelanden`, label: "Läs meddelandet" };
    // Ny beställning att ta emot: dialogen Ta emot öppnas på deltagarkortet (?taemot=1).
    if (n.kind === "new_order") return { to: `/arenden/${id}?taemot=1`, label: "Öppna beställningen" };
    return { to: `/arenden/${id}`, label: "Öppna ärendet" };
  };
  return (
    <>
      {(d.isCoach || d.isEscalationRole) && (
        <Kv
          items={[
            d.isCoach ? ["Påminnelser skickas", d.reminderSchedule] : null,
            // Att coachen inte ser eskaleringen är en behörighetsregel som mottagaren behöver veta – en rad, ingen ruta.
            d.isEscalationRole ? ["Eskaleras till dig", `Efter ${d.escalateAfterWeeks} veckor i rad utan progression – syns inte för coachen`] : null,
          ]}
        />
      )}
      <Row between>
        <Seg
          ariaLabel="Filter"
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: "alla", label: `Alla (${all.length})` },
            { value: "olasta", label: `Olästa (${unread.length})` },
            ...kinds.map((k) => ({ value: k, label: KIND[k].label, icon: KIND[k].icon })),
          ]}
        />
        {d.isEscalationRole && (
          <DemoOnly>
            <PerspectiveLink role="coach" to="/notiser" label="Se coachens notiser (Amira)" />
          </DemoOnly>
        )}
      </Row>
      <Card flush>
        {list.length === 0 ? (
          <Empty icon="bell" title="Inga notiser" />
        ) : (
          <List data-notif-list="">
            {list.map((n) => {
              const k = KIND[n.kind] ?? KIND.assignment;
              const isOpen = open === n.id;
              const go = target(n);
              const hasEmail = n.channels.includes("email");
              return (
                <ListItem
                  key={n.id}
                  id={notifDomId(n.id)}
                  tabIndex={-1}
                  marked={!n.readAt}
                  lead={<Icon name={k.icon} size="lg" className={n.kind === "progress_escalation" ? "text-rod" : undefined} />}
                  side={
                    go || !n.readAt ? (
                      <>
                        {go && (
                          // En riktig länk (ny flik med ctrl/cmd-klick). Notisen markeras som läst när den öppnas.
                          <Button iconRight="arrow-right" to={go.to} onClick={() => void onRead([n.id])}>
                            {go.label}
                          </Button>
                        )}
                        {!n.readAt && (
                          <Button kind="ghost" icon="check" onClick={() => void markRead(n)}>
                            Läst
                          </Button>
                        )}
                      </>
                    ) : undefined
                  }
                >
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={k.tone}>{k.label}</Badge>
                    {!n.readAt && <Badge tone="dark">Oläst</Badge>}
                    <span>{fmtDateTime(n.createdAt)}</span>
                  </span>
                  <span className="block font-bold">{n.title}</span>
                  <span className="block">{n.body}</span>
                  {/* Kanalerna är metadata (14 px, ikon + text) – inga märken. */}
                  <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-small text-text-muted">
                    <span>Kanaler:</span>
                    {n.channels.map((ch) => (
                      <span key={ch} className="inline-flex items-center gap-1">
                        <Icon name={ch === "email" ? "mail" : "bell"} className="flex-none" />
                        {ch === "email" ? "E-post" : "I appen"}
                      </span>
                    ))}
                    {hasEmail && (
                      <Button kind="ghost" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : n.id)}>
                        Visa e-postens text
                      </Button>
                    )}
                  </span>
                  {isOpen && (
                    <span className="flex items-start gap-2.5 rounded-mb border-[1.5px] border-dashed border-line-strong bg-vit px-3 py-2.5 text-text-muted">
                      <Icon name="mail" className="mt-1 flex-none" />
                      <span>
                        <b className="font-bold text-antracit">E-post (utan personuppgifter):</b> {n.emailBody}
                      </span>
                    </span>
                  )}
                </ListItem>
              );
            })}
          </List>
        )}
      </Card>
    </>
  );
}
