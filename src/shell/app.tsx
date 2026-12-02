"use client";
// Appens skal: väljer rutt, kontrollerar roll och renderar skärmen i rätt layout.
// Används av både Next.js (src/app/client-root.tsx) och prototypen (src/demo/main.tsx).
import { Component, useEffect, type ErrorInfo, type ReactNode } from "react";
import { mayViewAs, ROLE_LABEL, ROLES } from "@/api/roles";
import { Button, Empty, Page, PerspectiveLink } from "@/ui";
import { useNav } from "./nav";
import { isAuthenticated, useSession } from "./session";
import { DemoOnly } from "./runtime";
import { isTesterHiddenPath, TESTER_HIDDEN_PAGE, TESTER_HIDDEN_TEXT } from "@/api/tester-access";
import { loginPathFor, resolveRoute, startPathFor, titleOf, type RouteDef, type RouteMatch } from "./routes";
import { LayoutFor } from "./layouts";
import { usePageEffects, usePageTitleOverride } from "./page-effects";
import { useRuntime } from "./runtime";
import { VIEW_AS_PATH } from "./view-as";

/** Vilken sida som visas: rutt + parametrar (keepMounted: bara rutten). Samma nyckel = samma skärm, bara query ändras. */
export const pageKeyOf = (m: RouteMatch): string => m.route.path + (m.route.keepMounted ? "" : JSON.stringify(m.params));

export function App({ routes }: { routes: readonly RouteDef[] }) {
  const nav = useNav();
  const session = useSession();
  const { actor } = session;
  const signedIn = isAuthenticated(session);
  const start = signedIn ? startPathFor(actor.role, session.hidesCommercial) : loginPathFor(nav.path);
  const match = resolveRoute(routes, nav.path);
  // Inte inloggad: bara publika sidor. Allt annat leder till rätt inloggning (portalen eller MB).
  const mustLogin = !signedIn && !(match && match.route.public);
  // Kommunens vy (Karims beslut 2026-12-02): utanför vyn leder portalens sidor systemadministratören och avtalsansvarig till
  // valet av kommunanvändare – t.ex. efter en omladdning, som avslutar vyn (vem som visas finns bara i minnet).
  const toViewAs = signedIn && !session.viewAs && mayViewAs(actor) && !!match && !match.route.public && match.route.area === "portal" && !match.route.roles.includes(actor.role);

  // Utloggad under besöket: inloggningssidan får orsaken (samma koder som src/proxy.ts sätter vid en omladdning).
  const loggedOut = signedIn ? undefined : session.loggedOut;
  useEffect(() => {
    if (nav.path === "/" || nav.path === "") nav.replace(start);
    else if (toViewAs) nav.replace(VIEW_AS_PATH);
    else if (mustLogin) {
      const reason = loggedOut === "idle" ? "inaktiv" : loggedOut === "max" ? "maxtid" : loggedOut === "session" ? "session" : null;
      nav.replace(`${loginPathFor(nav.path)}?till=${encodeURIComponent(nav.path)}${reason ? `&utloggad=${reason}` : ""}`);
    }
  }, [nav, start, mustLogin, loggedOut, toViewAs]);

  const hiddenForTester = signedIn && !!session.hidesCommercial && isTesterHiddenPath(nav.path);
  const title = hiddenForTester ? TESTER_HIDDEN_TEXT : match ? titleOf(match, nav.query) : "Sidan finns inte";
  const override = usePageTitleOverride();
  const query = nav.query.toString();
  useEffect(() => {
    document.title = `${override ?? title} – Miljonmatch`;
  }, [override, title, nav.path, query]);

  // Skroll, fokus och uppläsning vid sidbyte (och återställd skroll vid tillbaka/framåt).
  const runtime = useRuntime();
  const redirecting = nav.path === "/" || nav.path === "" || mustLogin || toViewAs;
  const pageKey = redirecting ? "" : match ? pageKeyOf(match) : `notfound:${nav.path}`;
  usePageEffects(nav, pageKey, title, runtime === "app");

  if (redirecting) return null;
  if (!match) {
    return (
      <LayoutFor match={notFoundMatch(nav.path)}>
        <Problem title="Sidan finns inte" text="Adressen leder inte till någon sida." start={start} />
      </LayoutFor>
    );
  }
  if (!match.route.public && !match.route.roles.includes(actor.role)) {
    return (
      <LayoutFor match={match}>
        <Problem title="Du har inte behörighet till den här sidan" text={`Din roll (${ROLE_LABEL[actor.role]}) har inte tillgång till sidan.`} start={start}>
          <DemoOnly>
            {/* Knapparna får radbrytas: "Visa som kommunens handläggare" ryms inte på en rad vid 400 px. */}
            <div className="mt-6 flex flex-wrap gap-3 [&_button]:whitespace-normal">
              {match.route.roles.map((r) => (
                <PerspectiveLink key={r} role={r} to={nav.path + (nav.query.toString() ? `?${nav.query}` : "")} label={`Visa som ${ROLE_LABEL[r].toLowerCase()}`} />
              ))}
            </div>
          </DemoOnly>
        </Problem>
      </LayoutFor>
    );
  }
  // Begränsad testare (testmiljön): avtalssidan och Ekonomi är stängda. Servern nekar dessutom frågorna bakom sidorna.
  if (hiddenForTester) {
    return (
      <LayoutFor match={match}>
        <Problem title={TESTER_HIDDEN_PAGE.replace(/\.$/, "")} text="Sidan visar priser, belopp eller avtalets villkor. De uppgifterna visas inte för testare." start={start} />
      </LayoutFor>
    );
  }
  return <Screen match={match} />;
}

function Screen({ match }: { match: RouteMatch }) {
  const nav = useNav();
  const S = match.route.screen;
  return (
    <LayoutFor match={match}>
      <ErrorBoundary key={pageKeyOf(match)}>
        <S params={match.params} query={nav.query} />
      </ErrorBoundary>
    </LayoutFor>
  );
}

/** Layout för en adress som inte finns: välj efter sökvägens början så att rätt navigering syns. */
/** "Sidan finns inte" i rätt layout: portalen, de publika länkarna (puls och deltagarens inspelningslänk /rost), prototypens sidor eller MB. */
export function notFoundMatch(p: string): RouteMatch {
  // /puls-och-kvalitet är personalens sida – bara /puls och /puls/… är deltagarens länk.
  const publicLink = p === "/puls" || p.startsWith("/puls/") || p === "/rost" || p.startsWith("/rost/");
  const area: RouteDef["area"] = p.startsWith("/portal") ? "portal" : publicLink ? "puls" : p.startsWith("/om") ? "om" : "mb";
  return { route: { path: p, title: "Sidan finns inte", roles: ROLES, area, screen: () => null }, params: {} };
}

/** Sidan finns inte, ingen behörighet eller stängd för testare: samma sidhuvud och tomma tillstånd som resten av appen. */
function Problem({ title, text, start, children }: { title: string; text: string; start: string; children?: ReactNode }) {
  return (
    // role="alert" runt hela sidan: rubriken och förklaringen läses upp tillsammans (testerna läser rubriken i alert-regionen).
    <div role="alert">
      <Page title={title}>
        <div className="rounded-card border border-ljusgra bg-vit">
          <Empty
            icon="lock"
            title={text}
            action={
              <Button kind="primary" icon="home" to={start}>
                Till startsidan
              </Button>
            }
          />
        </div>
        {children}
      </Page>
    </div>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    // Inga personuppgifter i loggar – bara felets namn och komponentstacken.
    console.error("Skärmen kunde inte visas", error.name, info.componentStack);
  }
  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="p-8">
          <h1 className="text-xl font-bold">Något gick fel när sidan skulle visas</h1>
          <p className="mt-2">Försök ladda om sidan. Om felet finns kvar, kontakta systemadministratören.</p>
        </div>
      );
    }
    return this.props.children;
  }
}
