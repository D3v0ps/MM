// @vitest-environment jsdom
// Mötet: "Deltagaren återkallar" (E2E-kapplöpningen 2026-12-09, rost.spec.ts). Efter ett lyckat återkallande byter sidan till
// Manuellt – men först när svaret och de omräknade frågorna har kommit. Medan det pågår är knappen upptagen och valet av
// indatasätt låst, så att ett val coachen gör under väntan aldrig skrivs över av det sena svaret. Hela vägen genom skärmen och
// hanterarna i minnesläget med testdatat; bara svaret på återkallandet hålls kvar tills testet släpper det.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/api/roles";
import { listPersonas } from "@/data/actors";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { DEMO_START } from "@/data/seed";
import { seedData } from "@/data/supabase/seed-rows";
import { BackendProvider, type Backend } from "@/shell/backend";
import { clearAllDrafts } from "@/shell/guard";
import { NavProvider, type LinkImpl, type Nav } from "@/shell/nav";
import { RuntimeProvider } from "@/shell/runtime";
import { SessionProvider, type Session } from "@/shell/session";
import { DownloadProvider } from "@/ui/download";
import "@/api/handlers";
import { consentSet } from "@/features/arenden/api";
import { AvstamningScreen } from "./screens/avstamning";

afterEach(() => {
  cleanup();
  clearAllDrafts();
});

const SEED = seedData();
const A: LinkImpl = ({ href, children, ...rest }) => (
  <a href={href} {...rest}>
    {children}
  </a>
);
// Elif: inget samtycke i testdatat.
const ELIF = "case-270003";

let rt: MemoryRuntime;
let actor: Actor;
/** Släpper svaret på återkallandet (kommandot har redan körts på servern). */
let releaseRevoke: (() => void) | null;
/** Antal återkallanden som skickats till servern. */
let revokeCalls: number;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
  actor = listPersonas(rt.raw()).find((x) => x.actor.userId === "u-amira" && x.actor.role === "coach")!.actor;
  releaseRevoke = null;
  revokeCalls = 0;
});

function show(caseId: string) {
  const p = listPersonas(rt.raw()).find((x) => x.actor.userId === "u-amira" && x.actor.role === "coach")!;
  const backend: Backend = {
    mode: "demo",
    query: async (key, params) => JSON.parse(JSON.stringify(await rt.run("query", key, params, actor))),
    command: async (key, params) => {
      const revoking = key === consentSet.key && (params as { value?: string }).value === "revoked";
      if (revoking) revokeCalls++;
      const res = JSON.parse(JSON.stringify(await rt.run("command", key, params, actor)));
      if (revoking) await new Promise<void>((r) => (releaseRevoke = r));
      return res;
    },
  };
  const nav: Nav = { path: `/avstamning/${caseId}`, query: new URLSearchParams(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), href: (to) => `#${to}` };
  const session: Session = { authenticated: true, actor, user: p.user };
  const wrap = (children: ReactNode) => (
    <RuntimeProvider mode="app">
      <BackendProvider backend={backend}>
        <DownloadProvider impl={async () => true}>
          <SessionProvider session={session}>
            <NavProvider nav={nav} LinkImpl={A}>
              {children}
            </NavProvider>
          </SessionProvider>
        </DownloadProvider>
      </BackendProvider>
    </RuntimeProvider>
  );
  return render(wrap(<AvstamningScreen params={{ caseId }} query={new URLSearchParams()} />));
}
const modeGroup = () => screen.getByRole("group", { name: "Indatasätt" });
const modeBtn = (name: "Manuellt" | "Med AI-stöd") => within(modeGroup()).getByRole("button", { name });

describe("mötet: deltagaren återkallar samtycket", () => {
  it("medan återkallandet pågår är knappen upptagen och indatasättet låst – ett sent svar skriver aldrig över coachens val", async () => {
    show(ELIF);
    fireEvent.click(await screen.findByRole("button", { name: "Med AI-stöd" }, { timeout: 8000 }));
    fireEvent.click(document.getElementById("cons-informed") as HTMLInputElement);
    fireEvent.click(screen.getByRole("button", { name: "Deltagaren säger ja" }));
    const revoke = await screen.findByRole("button", { name: "Deltagaren återkallar" }, { timeout: 8000 });
    expect(modeGroup().getAttribute("aria-busy")).toBeNull();

    fireEvent.click(revoke);
    await waitFor(() => expect(releaseRevoke).not.toBeNull());
    // Svaret har inte kommit: knappen och valet av indatasätt är upptagna, klick ignoreras.
    expect(revoke.getAttribute("aria-busy")).toBe("true");
    expect(modeGroup().getAttribute("aria-busy")).toBe("true");
    expect(modeBtn("Med AI-stöd").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(modeBtn("Manuellt"));
    expect(modeBtn("Med AI-stöd").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(revoke);
    expect(revokeCalls).toBe(1);

    // Svaret kommer: Manuellt, och valet är fritt igen.
    await act(async () => releaseRevoke!());
    await waitFor(() => expect(modeBtn("Manuellt").getAttribute("aria-pressed")).toBe("true"));
    expect(modeGroup().getAttribute("aria-busy")).toBeNull();
    expect(modeBtn("Med AI-stöd").getAttribute("aria-disabled")).toBeNull();

    // Coachens val efter svaret står kvar.
    fireEvent.click(modeBtn("Med AI-stöd"));
    expect(await screen.findByText("Deltagaren har återkallat sitt samtycke.")).toBeTruthy();
    expect(modeBtn("Med AI-stöd").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: "Deltagaren säger ja" })).toBeNull();
  });
});
