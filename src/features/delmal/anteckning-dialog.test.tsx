// @vitest-environment jsdom
// Dialogen Skriv anteckning med Uppnådda delmål (Karims beslut 2026-12-09, steg 0 – coachen väljer, ingen AI). Hela vägen genom
// skärmen och hanterarna i minnesläget med testdatat (demoklockan 1 februari 2027 kl. 09.12): coachen väljer ett delmål, dialogen
// prövar datumet mot insatsens start innan något sparas (felet vid Datum, dialogen står kvar) och kvittensen efter Spara. Bara
// påhittade uppgifter.
//   BOT-26-0143 (Nadia, huvudcoach Amira, beställd 8 dec 2026, start 14 dec 2026)
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/api/roles";
import { defaultGoalId, DEFAULT_PROGRESS_GOALS } from "@/core/progress-goals";
import { listPersonas, type Persona } from "@/data/actors";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { DEMO_START } from "@/data/seed";
import { seedData } from "@/data/supabase/seed-rows";
import { BackendProvider, type Backend } from "@/shell/backend";
import { clearAllDrafts } from "@/shell/guard";
import { NavProvider, type LinkImpl, type Nav } from "@/shell/nav";
import { RuntimeProvider } from "@/shell/runtime";
import { SessionProvider, type Session } from "@/shell/session";
import { ConfirmHost, Toaster } from "@/ui";
import { DownloadProvider } from "@/ui/download";
import "@/api/handlers";
import type { CaseCard } from "@/features/arenden/api";
import { NoteDialog } from "@/features/arenden/screens/kort-tidslinje";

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
const NADIA = "case-260143";
const G = (n: number) => defaultGoalId("c-bot", n);
const LABEL = (n: number) => DEFAULT_PROGRESS_GOALS.find((g) => g.n === n)!.label;
const BODY = "Samtal om veckan. Klarade hela passet i köket.";

let rt: MemoryRuntime;
let amira: Persona;
/** Frågorna som skärmen har fått svar på (i ordning). */
let answered: string[] = [];
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
  answered = [];
  amira = listPersonas(rt.raw()).find((x) => x.actor.userId === "u-amira" && x.actor.role === "coach")!;
});

async function show(caseId: string, onClose: () => void) {
  const actor: Actor = amira.actor;
  const card = JSON.parse(JSON.stringify(await rt.run("query", "arenden.kort", { caseId }, actor))) as CaseCard;
  const backend: Backend = {
    mode: "demo",
    query: async (key, params) => {
      const r = JSON.parse(JSON.stringify(await rt.run("query", key, params, actor)));
      answered.push(key);
      return r;
    },
    command: async (key, params) => JSON.parse(JSON.stringify(await rt.run("command", key, params, actor))),
  };
  const nav: Nav = { path: `/arenden/${caseId}`, query: new URLSearchParams(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), href: (to) => `#${to}` };
  const session: Session = { authenticated: true, actor, user: amira.user };
  const wrap = (children: ReactNode) => (
    <RuntimeProvider mode="app">
      <BackendProvider backend={backend}>
        <DownloadProvider impl={async () => true}>
          <SessionProvider session={session}>
            <NavProvider nav={nav} LinkImpl={A}>
              <ConfirmHost />
              <Toaster />
              {children}
            </NavProvider>
          </SessionProvider>
        </DownloadProvider>
      </BackendProvider>
    </RuntimeProvider>
  );
  return render(wrap(<NoteDialog card={card} note={null} presetKind="conversation" onClose={onClose} />));
}
const dialog = () => screen.findByRole("dialog", { name: "Skriv anteckning" });
const dateInput = (d: HTMLElement) => d.querySelector<HTMLInputElement>("#note-date")!;
const notes = () => rt.store.rows("case_notes").filter((n) => n.caseId === NADIA);
const goalRow = (n: number) => rt.store.rows("case_progress_goals").find((r) => r.caseId === NADIA && r.goalId === G(n)) ?? null;

describe("Skriv anteckning: Uppnådda delmål", () => {
  it("ett valt delmål och ett datum före insatsens start: felet vid Datum, dialogen står kvar och inget sparas – rätt datum sparar anteckningen och delmålet", async () => {
    const closed = vi.fn();
    await show(NADIA, closed);
    const d = await dialog();
    const picker = await within(d).findByTestId("uppnadda-delmal");
    expect(picker).toHaveProperty("textContent", expect.stringContaining("Uppnådda delmål"));
    fireEvent.change(d.querySelector("#note-body")!, { target: { value: BODY } });
    fireEvent.change(dateInput(d), { target: { value: "2026-12-10" } });
    fireEvent.click(within(picker).getByRole("button", { name: "Välj delmål" }));
    fireEvent.click(within(picker).getByLabelText(LABEL(7)));
    expect(picker.textContent).toContain("Uppnådda delmål (1)");
    const before = notes().length;
    fireEvent.click(within(d).getByRole("button", { name: "Spara anteckningen" }));
    expect(await within(d).findByText("Datumet kan inte vara före startdatumet 14 dec 2026.")).toBeTruthy();
    expect(dateInput(d).getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("dialog", { name: "Skriv anteckning" })).toBe(d);
    expect(closed).not.toHaveBeenCalled();
    expect(notes()).toHaveLength(before);
    expect(goalRow(7)).toBeNull();

    // Rätt datum: felet försvinner, anteckningen och delmålet sparas – kvittensen säger det.
    fireEvent.change(dateInput(d), { target: { value: "2027-01-29" } });
    expect(within(d).queryByText("Datumet kan inte vara före startdatumet 14 dec 2026.")).toBeNull();
    fireEvent.click(within(d).getByRole("button", { name: "Spara anteckningen" }));
    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Anteckningen är sparad. 1 delmål är uppnått.")).toBeTruthy();
    const saved = notes().find((n) => n.body === BODY);
    expect(saved).toMatchObject({ occurredOn: "2027-01-29", authorId: "u-amira" });
    expect(goalRow(7)).toMatchObject({ status: "achieved", source: "manual", achievedOn: "2027-01-29", evidenceKind: "case_note", evidenceId: saved?.id });
  });

  it("utan delmål gäller bara anteckningens regler: en anteckning från före starten sparas", async () => {
    const closed = vi.fn();
    await show(NADIA, closed);
    const d = await dialog();
    fireEvent.change(d.querySelector("#note-body")!, { target: { value: BODY } });
    fireEvent.change(dateInput(d), { target: { value: "2026-12-10" } });
    fireEvent.click(within(d).getByRole("button", { name: "Spara anteckningen" }));
    await waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Anteckningen är sparad.")).toBeTruthy();
    expect(notes().find((n) => n.body === BODY)?.occurredOn).toBe("2026-12-10");
  });

  it("ett delmål som redan är uppnått står inte i valet; startdatumet efter i dag visar inget val alls", async () => {
    await show(NADIA, vi.fn());
    const picker = await within(await dialog()).findByTestId("uppnadda-delmal");
    expect(within(picker).queryByLabelText(LABEL(20))).toBeNull();
    expect(within(picker).getByLabelText(LABEL(7))).toBeTruthy();
    cleanup();
    // Startdatumet flyttat till efter i dag (Ändra startdatum): anteckningen kan inte ha ett senare datum – inget delmål går att markera.
    rt.store.rows("cases").find((c) => c.id === NADIA)!.startDate = "2027-02-08";
    answered = [];
    await show(NADIA, vi.fn());
    const d = await dialog();
    await waitFor(() => expect(answered).toContain("delmal.arende"));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(d).queryByTestId("uppnadda-delmal")).toBeNull();
  });
});
