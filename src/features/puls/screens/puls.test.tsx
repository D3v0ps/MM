// @vitest-environment jsdom
// Deltagarens sida i Puls & kvalitetsmätningen, fråga 6 (Karims beslut 2026-12-04: "skriv inget med personnummer"): etiketten är
// bara "Vill du skriva något?", ingen hjälptext, och ett personnummer i texten tas bort när svaret sparas – utan besked till
// deltagaren och utan att svaret stoppas. Hela vägen genom skärmen och hanterarna i minnesläget med testdatat. Påhittade uppgifter.
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listPersonas } from "@/data/actors";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { DEMO_START } from "@/data/seed";
import { seedData } from "@/data/supabase/seed-rows";
import { BackendProvider, type Backend } from "@/shell/backend";
import { NavProvider, type LinkImpl, type Nav } from "@/shell/nav";
import { RuntimeProvider } from "@/shell/runtime";
import { SessionProvider, type Session } from "@/shell/session";
import "@/api/handlers";
import { PulsScreen } from "./puls";

afterEach(cleanup);

const SEED = seedData();
const A: LinkImpl = ({ href, children, ...rest }) => (
  <a href={href} {...rest}>
    {children}
  </a>
);

let rt: MemoryRuntime;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});

function show() {
  const persona = listPersonas(rt.raw()).find((x) => x.actor.role === "deltagare")!;
  const backend: Backend = {
    mode: "demo",
    query: async (key, params) => JSON.parse(JSON.stringify(await rt.run("query", key, params, persona.actor))),
    command: async (key, params) => JSON.parse(JSON.stringify(await rt.run("command", key, params, persona.actor))),
  };
  const nav: Nav = { path: "/puls", query: new URLSearchParams(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), href: (to) => `#${to}` };
  const session: Session = { authenticated: true, actor: persona.actor, user: persona.user };
  return render(
    <RuntimeProvider mode="app">
      <BackendProvider backend={backend}>
        <SessionProvider session={session}>
          <NavProvider nav={nav} LinkImpl={A}>
            <PulsScreen params={{}} query={new URLSearchParams()} />
          </NavProvider>
        </SessionProvider>
      </BackendProvider>
    </RuntimeProvider>,
  );
}

const next = () => fireEvent.click(screen.getByRole("button", { name: "Nästa" }));

describe("Puls & kvalitetsmätningen: fråga 6", () => {
  it("etiketten är bara \"Vill du skriva något?\" utan hjälptext, och ett personnummer sparas som [borttaget] utan besked", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Börja" }, { timeout: 8000 }));
    for (let i = 0; i < 4; i++) {
      fireEvent.click(screen.getByRole("radio", { name: "4" }));
      next();
    }
    fireEvent.click(screen.getByRole("radio", { name: "Nej" }));
    next();

    const field = screen.getByLabelText("Vill du skriva något?") as HTMLTextAreaElement;
    expect(field.tagName).toBe("TEXTAREA");
    expect(document.querySelector("label[for='pulse-text']")?.textContent).toBe("Vill du skriva något?");
    // Ingen hjälptext och inget om personnummer på sidan.
    expect(field.getAttribute("aria-describedby")).toBeNull();
    expect(document.querySelectorAll("[id$='-help']")).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/personnummer/i);

    fireEvent.change(field, { target: { value: "Bra stöd. Mitt nummer är 850101-1234." } });
    fireEvent.click(screen.getByRole("button", { name: "Skicka svar" }));
    expect(await screen.findByText("Tack för dina svar!", undefined, { timeout: 8000 })).toBeTruthy();
    // Deltagaren får inget besked om att något togs bort.
    expect(document.body.textContent).not.toMatch(/borttaget|personnummer/i);
    await waitFor(() => expect(rt.raw().get("pulse_invites", "pi-demo")?.usedAt).toBeTruthy());
    const saved = rt.raw().all("pulse_responses").find((r) => r.inviteId === "pi-demo")!;
    expect(saved.text).toBe("Bra stöd. Mitt nummer är [borttaget].");
  });
});
