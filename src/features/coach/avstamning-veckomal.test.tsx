// @vitest-environment jsdom
// Mötesrapportens veckomål (Karims beslut 2026-12-09): båda frågorna är valfria och ställs högst en gång per ISO-vecka, var fråga
// för sig – veckan räknas ur mötets dag. Har veckan redan ett svar visas det skrivskyddat. En fråga som inte ställs har inget
// AI-förslag att ta ställning till, ger ingen rad i ai_field_decisions och sparas tom. Hela vägen genom skärmen och hanterarna i
// minnesläget med testdatat (demoklockan 1 februari 2027 kl. 09.12). Bara påhittade uppgifter.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/api/roles";
import { listPersonas } from "@/data/actors";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { DEMO_START } from "@/data/seed";
import type { CheckIn } from "@/data/schema";
import { seedData } from "@/data/supabase/seed-rows";
import { BackendProvider, type Backend } from "@/shell/backend";
import { clearAllDrafts } from "@/shell/guard";
import { NavProvider, type LinkImpl, type Nav } from "@/shell/nav";
import { RuntimeProvider } from "@/shell/runtime";
import { SessionProvider, type Session } from "@/shell/session";
import { DownloadProvider } from "@/ui/download";
import "@/api/handlers";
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
const NADIA = "case-260143";
const MEHMET = "case-260130";
/** Mehmets mötesrapport från AI att granska (fredag 29 januari 2027, v. 4). */
const MEHMET_AI = "ci-11916";
/** BOT-27-0031: kartläggningen godkänd 30 januari 2027, ingen godkänd mötesrapport i testdatat. */
const JAN = "case-270031";
const INTAKE_QUESTION = "Nådde deltagaren målet ”Slutföra kartläggningen och välja yrkesspår”?";

let rt: MemoryRuntime;
let actor: Actor;
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
  actor = listPersonas(rt.raw()).find((x) => x.actor.userId === "u-amira" && x.actor.role === "coach")!.actor;
});

function show(caseId: string, checkInId?: string) {
  const p = listPersonas(rt.raw()).find((x) => x.actor.userId === "u-amira" && x.actor.role === "coach")!;
  const backend: Backend = {
    mode: "demo",
    query: async (key, params) => JSON.parse(JSON.stringify(await rt.run("query", key, params, actor))),
    command: async (key, params) => JSON.parse(JSON.stringify(await rt.run("command", key, params, actor))),
  };
  const query = new URLSearchParams(checkInId ? { avstamning: checkInId } : {});
  const nav: Nav = { path: `/avstamning/${caseId}`, query, push: vi.fn(), replace: vi.fn(), back: vi.fn(), href: (to) => `#${to}` };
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
  return render(wrap(<AvstamningScreen params={{ caseId }} query={query} />));
}
const ready = () => screen.findByRole("group", { name: "Samlad status" }, { timeout: 8000 });
const group = (name: string | RegExp) => screen.getByRole("group", { name });
const press = (g: HTMLElement, name: string | RegExp) => fireEvent.click(within(g).getByRole("button", { name }));
const approve = () => fireEvent.click(screen.getByRole("button", { name: "Godkänn mötesrapporten" }));
const approvedDone = () => screen.findByRole("heading", { level: 1, name: "Mötesrapporten är godkänd" }, { timeout: 8000 });
const checkIns = (caseId: string): CheckIn[] => rt.raw().all("check_ins").filter((x) => x.caseId === caseId);
const setDate = (day: string) => fireEvent.change(document.getElementById("ci-date") as HTMLInputElement, { target: { value: day } });
/** En godkänd mötesrapport med veckomålet (läggs direkt i minnet, som om den godkänts tidigare). */
function approvedMeeting(id: string, caseId: string, heldAt: string, goalStatus: CheckIn["goalStatus"], nextGoal: string) {
  const base = checkIns(caseId).find((x) => x.status === "approved")!;
  rt.store.insertRow("check_ins", { ...base, id, heldAt, goalStatus, nextGoal, approvedAt: heldAt, ai: null, aiRunId: null, version: 1 });
}
/** Fälten som AI-besluten för en körning gäller. */
const decidedFields = (aiRunId: string | null) => rt.raw().all("ai_field_decisions").filter((x) => x.aiRunId === aiRunId).map((x) => x.field).sort();

describe("veckomålet är valfritt", () => {
  it("frågorna är inte obligatoriska: mötesrapporten godkänns utan uppföljning och nytt veckomål och sparas tom", async () => {
    show(NADIA);
    await ready();
    const goal = document.getElementById("ci-goal") as HTMLElement;
    expect(goal.getAttribute("aria-label")).toMatch(/^Nådde deltagaren målet ”[^”]+”\?$/);
    expect(document.getElementById("ci-nextgoal")).not.toBeNull();
    expect(screen.queryByText("Välj om veckomålet är uppnått.")).toBeNull();
    press(group("Antal arbetsgivarkontakter"), "0");
    press(group("Samlad status"), /Grön/);
    approve();
    await approvedDone();
    const saved = checkIns(NADIA).filter((x) => x.status === "approved").sort((a, b) => (a.approvedAt! < b.approvedAt! ? 1 : -1))[0];
    expect(saved).toMatchObject({ heldAt: expect.stringMatching(/^2027-02-01T/), goalStatus: null, nextGoal: "" });
  });

  it("uppföljningen kan tömmas med ett andra klick", async () => {
    show(NADIA);
    await ready();
    const goal = document.getElementById("ci-goal") as HTMLElement;
    press(goal, "Ja");
    expect(within(goal).getByRole("button", { name: "Ja" }).getAttribute("aria-pressed")).toBe("true");
    press(goal, "Ja");
    expect(within(goal).getByRole("button", { name: "Ja" }).getAttribute("aria-pressed")).toBe("false");
  });
});

describe("högst en gång per ISO-vecka, var fråga för sig", () => {
  it("veckan har båda svaren: frågorna visas inte, veckans svar står skrivskyddat – ett datum i en annan vecka visar frågorna igen", async () => {
    approvedMeeting("ci-v05", NADIA, "2027-02-01T08:00", "partly", "Ringa två arbetsgivare");
    show(NADIA);
    await ready();
    expect(document.getElementById("ci-goal")).toBeNull();
    expect(document.getElementById("ci-nextgoal")).toBeNull();
    const term = (t: string) => screen.getAllByText(t, { selector: "dt" });
    expect(term("Veckomål uppnått")[0].nextElementSibling?.textContent).toBe("Delvis");
    expect(term("Veckomål")[0].nextElementSibling?.textContent).toBe("Ringa två arbetsgivare");
    setDate("2027-02-08");
    await waitFor(() => expect(document.getElementById("ci-goal")).not.toBeNull());
    expect(document.getElementById("ci-goal")?.getAttribute("aria-label")).toBe("Nådde deltagaren målet ”Ringa två arbetsgivare”?");
    expect(document.getElementById("ci-nextgoal")).not.toBeNull();
  });

  it("en uppföljning tidigare i veckan stoppar inte ett nytt mål; det godkänns med veckans svar orört", async () => {
    approvedMeeting("ci-v05", NADIA, "2027-02-01T08:00", "yes", "");
    show(NADIA);
    await ready();
    expect(document.getElementById("ci-goal")).toBeNull();
    expect(screen.getByText("Veckomål uppnått", { selector: "dt" }).nextElementSibling?.textContent).toBe("Ja");
    fireEvent.change(document.getElementById("ci-nextgoal") as HTMLInputElement, { target: { value: "Gå på en rekryteringsträff" } });
    press(group("Antal arbetsgivarkontakter"), "0");
    press(group("Samlad status"), /Grön/);
    approve();
    await approvedDone();
    const saved = checkIns(NADIA).find((x) => x.status === "approved" && x.nextGoal === "Gå på en rekryteringsträff");
    expect(saved).toMatchObject({ goalStatus: null });
  });
});

describe("AI-förslag för en fråga som inte ställs", () => {
  /** Ta ställning till de AI-förslag som visas (Acceptera), välj samlad status och godkänn. */
  async function acceptVisibleAndApprove() {
    for (const g of screen.getAllByRole("group", { name: /^AI-förslag för / })) {
      const accept = within(g).queryByRole("button", { name: "Acceptera" });
      if (accept && accept.getAttribute("aria-pressed") !== "true") fireEvent.click(accept);
    }
    press(group("Samlad status"), /Grön/);
    approve();
    await approvedDone();
  }

  it("veckan har redan svar: förslagen för veckomålet visas inte, stoppar inte godkännandet och loggas aldrig – fälten sparas tomma", async () => {
    approvedMeeting("ci-v04", MEHMET, "2027-01-26T10:00", "yes", "Veckans mål enligt tidigare möte");
    const aiRunId = checkIns(MEHMET).find((x) => x.id === MEHMET_AI)!.aiRunId;
    show(MEHMET, MEHMET_AI);
    await ready();
    expect(screen.queryByRole("group", { name: "AI-förslag för veckomål uppnått" })).toBeNull();
    expect(screen.queryByRole("group", { name: "AI-förslag för nytt veckomål" })).toBeNull();
    expect(screen.getAllByRole("group", { name: /^AI-förslag för / })).toHaveLength(6);
    await acceptVisibleAndApprove();
    expect(checkIns(MEHMET).find((x) => x.id === MEHMET_AI)).toMatchObject({ status: "approved", goalStatus: null, nextGoal: "" });
    const fields = decidedFields(aiRunId);
    expect(fields.length).toBeGreaterThan(0);
    expect(fields).not.toContain("goalStatus");
    expect(fields).not.toContain("nextGoal");
  });

  it("ett förslag som accepterats och sedan döljs av ett annat datum loggas inte och sparas inte", async () => {
    const aiRunId = checkIns(MEHMET).find((x) => x.id === MEHMET_AI)!.aiRunId;
    // En godkänd mötesrapport med båda svaren i v. 3 – mötet flyttas dit efter att förslagen accepterats.
    approvedMeeting("ci-v03", MEHMET, "2027-01-19T10:00", "no", "Ett mål i vecka 3");
    show(MEHMET, MEHMET_AI);
    await ready();
    for (const f of ["veckomål uppnått", "nytt veckomål"]) fireEvent.click(within(group(`AI-förslag för ${f}`)).getByRole("button", { name: "Acceptera" }));
    setDate("2027-01-21");
    await waitFor(() => expect(document.getElementById("ci-goal")).toBeNull());
    expect(document.getElementById("ci-nextgoal")).toBeNull();
    await acceptVisibleAndApprove();
    expect(checkIns(MEHMET).find((x) => x.id === MEHMET_AI)).toMatchObject({ status: "approved", goalStatus: null, nextGoal: "" });
    const fields = decidedFields(aiRunId);
    expect(fields).not.toContain("goalStatus");
    expect(fields).not.toContain("nextGoal");
  });
});

describe("kartläggningens Första veckomål följs upp på första mötet efter kartläggningen", () => {
  it("frågan har målet ur kartläggningen; svaret sparas och står skrivskyddat på nästa möte samma vecka", async () => {
    show(JAN);
    await ready();
    expect(document.getElementById("ci-goal")?.getAttribute("aria-label")).toBe(INTAKE_QUESTION);
    expect(document.getElementById("ci-nextgoal")).not.toBeNull();
    press(document.getElementById("ci-goal") as HTMLElement, "Ja");
    press(group("Antal arbetsgivarkontakter"), "0");
    press(group("Samlad status"), /Grön/);
    approve();
    await approvedDone();
    expect(checkIns(JAN).filter((x) => x.status === "approved")).toEqual([expect.objectContaining({ goalStatus: "yes", nextGoal: "" })]);
    cleanup();
    show(JAN);
    await ready();
    expect(document.getElementById("ci-goal")).toBeNull();
    expect(screen.getByText("Veckomål uppnått", { selector: "dt" }).nextElementSibling?.textContent).toBe("Ja");
    // Kartläggningens mål är inget svar på veckans Nytt veckomål.
    expect(document.getElementById("ci-nextgoal")).not.toBeNull();
  });

  it("AI-förslaget för veckomål uppnått gäller frågan om Första veckomål, tas ställning till och loggas", async () => {
    // Utan godkänd mötesrapport före AI-utkastet (29 januari) är kartläggningens mål (godkänd 12 december) det som följs upp.
    for (const x of checkIns(MEHMET).filter((x) => x.status === "approved")) rt.store.removeRow("check_ins", x.id);
    const aiRunId = checkIns(MEHMET).find((x) => x.id === MEHMET_AI)!.aiRunId;
    show(MEHMET, MEHMET_AI);
    await ready();
    expect(document.getElementById("ci-goal")?.getAttribute("aria-label")).toBe(INTAKE_QUESTION);
    expect(screen.getByRole("group", { name: "AI-förslag för veckomål uppnått" })).toBeTruthy();
    for (const g of screen.getAllByRole("group", { name: /^AI-förslag för / })) {
      const accept = within(g).queryByRole("button", { name: "Acceptera" });
      if (accept && accept.getAttribute("aria-pressed") !== "true") fireEvent.click(accept);
    }
    press(group("Samlad status"), /Grön/);
    approve();
    await approvedDone();
    const saved = checkIns(MEHMET).find((x) => x.id === MEHMET_AI)!;
    expect(saved.status).toBe("approved");
    expect(saved.goalStatus).not.toBeNull();
    expect(decidedFields(aiRunId)).toContain("goalStatus");
  });
});
