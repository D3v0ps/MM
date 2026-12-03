"use client";
// Kommunens vy i skalet (Karims beslut 2026-12-02): Miljonbemanning – systemadministratören och avtalsansvarig – ser portalen som
// en kommunanvändare. BARA LÄSNING. Samma i appen och prototypen.
//
//   ViewAsRoot   ligger runt appen (src/app/_shell/client-root.tsx, src/demo/main.tsx) i stället för BackendProvider och
//                SessionProvider. I kommunens vy är sessionens actor och user kommunanvändarens (från servern, kommunvy.oppna) och
//                varje anrop bär hens id (viewAsBackend) – servern prövar behörigheten vid varje anrop och nekar varje kommando
//                utom visningsloggen (src/api/view-as.ts). En egen frågecache för vyn (BackendProvider med egen nyckel).
//                Tillståndet finns bara i minnet: aldrig i adressen eller webblagringen, och en omladdning avslutar vyn –
//                portalens sidor leder då till valet (VIEW_AS_PATH, src/shell/app.tsx), inte till sidan om behörighet.
//   ViewAsBar    raden överst: "Kommunens vy: <namn>" och Avsluta. Ingen hjälptext (Karims designregel).
//   useReadOnly  portalens skärmar döljer allt som skriver (knappar, formulär) och kör inga kvittenser i vyn.
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { mayViewAs } from "@/api/roles";
import { Button } from "@/ui";
import { BackendProvider, viewAsBackend, type Backend } from "./backend";
import { useNav } from "./nav";
import { SessionProvider, useSession, type Session } from "./session";

/** Sidan där Miljonbemanning väljer kommunanvändare – dit leder Avsluta. */
export const VIEW_AS_PATH = "/kommunens-vy";

type Target = { actor: Session["actor"]; user: Session["user"] };

export function ViewAsRoot({ session, backend, children }: { session: Session; backend: Backend; children: ReactNode }) {
  const [target, setTarget] = useState<Target | null>(null);
  const exit = useCallback(() => setTarget(null), []);
  const s = useMemo<Session>(() => {
    if (!target) return { ...session, ...(mayViewAs(session.actor) ? { startViewAs: setTarget } : {}) };
    return {
      ...session,
      actor: target.actor,
      user: target.user,
      viewAs: { name: target.user.name, exit },
      // Inget som rör den inloggades egna konto i vyn: ingen rollväxling och ingen utloggning härifrån (Avsluta först).
      ownRoles: undefined,
      chooseRole: undefined,
      signOut: undefined,
      startViewAs: undefined,
    };
  }, [session, target, exit]);
  const b = useMemo(() => (target ? viewAsBackend(backend, target.actor.userId) : backend), [backend, target]);
  return (
    <BackendProvider key={target ? `kommunens-vy|${target.actor.userId}` : "egen"} backend={b}>
      <SessionProvider session={s}>{children}</SessionProvider>
    </BackendProvider>
  );
}

/** Portalen i kommunens vy: bara läsning – skärmarna döljer det som skriver och kör inga kvittenser. */
export const useReadOnly = (): boolean => !!useSession().viewAs;

/** Raden överst i kommunens vy: läget i text och Avsluta (tillbaka till valet). */
export function ViewAsBar() {
  const session = useSession();
  const nav = useNav();
  const v = session.viewAs;
  if (!v) return null;
  return (
    <div data-print="hide" role="region" aria-label="Kommunens vy" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b-2 border-antracit bg-bla px-4 py-2 text-body text-antracit">
      <span className="font-extrabold">Kommunens vy: {v.name}</span>
      <span className="ml-auto">
        <Button
          kind="secondary"
          icon="x"
          onClick={() => {
            v.exit();
            nav.push(VIEW_AS_PATH);
          }}
        >
          Avsluta
        </Button>
      </span>
    </div>
  );
}
