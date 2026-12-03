"use client";
// Kommunens vy (/kommunens-vy, Karims beslut 2026-12-02): systemadministratören och avtalsansvarig väljer en kommunanvändare i
// sina avtal och ser portalen som hen – bara läsning. Öppna loggas (portal.view_as) och skalet byter till portalen
// (src/shell/view-as.tsx). Karims designregel: ingen överrubrik, ingress eller hjälptext – tabellen och knappen säger det som behövs.
import { ROLE_LABEL } from "@/api/roles";
import { useCommand, useQuery } from "@/shell/backend";
import { useNav } from "@/shell/nav";
import { useSession } from "@/shell/session";
import { Badge, Button, Card, Empty, Page, QueryView, Stack, Table, toast } from "@/ui";
import { viewAsChoices, viewAsOpen, type ViewAsChoices, type ViewAsUser } from "../api";

export function KommunensVyScreen() {
  const q = useQuery(viewAsChoices, {});
  return <QueryView query={q}>{(d) => <Choices d={d} />}</QueryView>;
}

function Choices({ d }: { d: ViewAsChoices }) {
  const session = useSession();
  const nav = useNav();
  const open = useCommand(viewAsOpen);
  const start = async (u: ViewAsUser) => {
    const r = await open.run({ userId: u.userId }).catch(() => null);
    if (!r || !r.ok || !session.startViewAs) {
      toast((r && !r.ok && r.message) || "Kommunens vy kunde inte öppnas.", "error");
      return;
    }
    session.startViewAs({ actor: r.actor, user: r.user });
    nav.push("/portal");
  };
  return (
    <Page title="Kommunens vy">
      {d.contracts.length === 0 ? (
        <Card>
          <Empty icon="users" title="Inga kommunanvändare i dina avtal" />
        </Card>
      ) : (
        <Stack gap="lg">
          {d.contracts.map((c) => (
            <Card key={c.id} title={d.contracts.length > 1 ? `${c.customerName} – ${c.name}` : c.customerName} icon="building" flush>
              <Table
                caption={`Kommunens användare – ${c.customerName}`}
                rows={c.users.map((u) => ({ ...u, id: u.userId }))}
                columns={[
                  { key: "name", label: "Namn", render: (u) => <span className="font-bold">{u.name}</span> },
                  { key: "role", label: "Roll", render: (u) => ROLE_LABEL[u.role] },
                  { key: "unit", label: "Enhet", render: (u) => u.unit || "–" },
                  { key: "st", label: "Status", render: (u) => (u.active ? <Badge tone="blue" icon="check">Aktiv</Badge> : <Badge tone="grey" icon="lock">Spärrad</Badge>) },
                  {
                    key: "act", label: "Åtgärd",
                    render: (u) => (
                      <Button kind="primary" icon="eye" pending={open.pending} onClick={() => void start(u)}>
                        Öppna <span className="sr-only">kommunens vy som {u.name}</span>
                      </Button>
                    ),
                  },
                ]}
              />
            </Card>
          ))}
        </Stack>
      )}
    </Page>
  );
}
