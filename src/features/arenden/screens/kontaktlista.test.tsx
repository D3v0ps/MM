// @vitest-environment jsdom
// Kontaktlistan på Ärenden (Karims beslut 2026-12-09) genom skärmen: knappen bara för samordnare, avtalsansvarig och coach
// (inte i läsläget), dialogen med bara etiketter, Hämta Excel-fil och Kopiera mottagare – också när webbläsaren nekar
// kopieringen, då mottagarna står markerade i rutan Mottagare. Hela vägen genom hanterarna i minnesläget med testdatat.
// Påhittade uppgifter.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listPersonas, type Persona } from "@/data/actors";
import { createMemoryRuntime, demoClock, type MemoryRuntime } from "@/data/memory-runtime";
import { DEMO_START } from "@/data/seed";
import { seedData } from "@/data/supabase/seed-rows";
import { BackendProvider, type Backend } from "@/shell/backend";
import { clearAllDrafts } from "@/shell/guard";
import { NavProvider, type LinkImpl, type Nav } from "@/shell/nav";
import { RuntimeProvider } from "@/shell/runtime";
import { SessionProvider, type Session } from "@/shell/session";
import { DownloadProvider, type DownloadFile } from "@/ui/download";
import "@/api/handlers";
import { ArendenListaScreen } from "./lista";

const SEED = seedData();
const A: LinkImpl = ({ href, children, ...rest }) => (
  <a href={href} {...rest}>
    {children}
  </a>
);
const BUTTON = "Hämta kontaktlista";

let rt: MemoryRuntime;
const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
beforeEach(() => {
  rt = createMemoryRuntime({ data: structuredClone(SEED), clock: demoClock(DEMO_START) });
});
afterEach(() => {
  cleanup();
  clearAllDrafts();
  if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard);
  else delete (navigator as { clipboard?: unknown }).clipboard;
});

const persona = (userId: string, role: string): Persona => listPersonas(rt.raw()).find((x) => x.actor.userId === userId && x.actor.role === role)!;
const logs = () => rt.raw().all("audit_log").filter((l) => l.action.startsWith("export.participant_contacts"));

function show(p: Persona) {
  const downloads: DownloadFile[] = [];
  const backend: Backend = {
    mode: "demo",
    query: async (key, params) => JSON.parse(JSON.stringify(await rt.run("query", key, params, p.actor))),
    command: async (key, params) => JSON.parse(JSON.stringify(await rt.run("command", key, params, p.actor))),
  };
  const nav: Nav = { path: "/arenden", query: new URLSearchParams(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), href: (to) => `#${to}` };
  const session: Session = { authenticated: true, actor: p.actor, user: p.user };
  const wrap = (children: ReactNode) => (
    <RuntimeProvider mode="app">
      <BackendProvider backend={backend}>
        <DownloadProvider impl={async (f) => (downloads.push(f), true)}>
          <SessionProvider session={session}>
            <NavProvider nav={nav} LinkImpl={A}>
              {children}
            </NavProvider>
          </SessionProvider>
        </DownloadProvider>
      </BackendProvider>
    </RuntimeProvider>
  );
  render(wrap(<ArendenListaScreen params={{}} query={new URLSearchParams()} />));
  return { downloads };
}

/** Öppnar dialogen och returnerar den. */
async function open(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole("button", { name: BUTTON }, { timeout: 15000 }));
  return screen.findByRole("dialog");
}
const labels = (dialog: HTMLElement) => Array.from(dialog.querySelectorAll("label")).map((l) => l.textContent);

describe("kontaktlistan på Ärenden", () => {
  it("chefen (läsläge) har ingen knapp", async () => {
    show(persona("u-karin", "chef"));
    expect(await screen.findByText("Läsläge", {}, { timeout: 15000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: BUTTON })).toBeNull();
  });

  it("coachen: dialogen har bara etiketter och Visa; Hämta Excel-fil sparar filen och loggar uttaget", async () => {
    const { downloads } = show(persona("u-amira", "coach"));
    const dialog = await open();
    expect(labels(dialog)).toEqual(["Vilka deltagare", "Visa", "Yrkesområde", "Huvudcoach"]);
    // Inga hjälptexter (Karims designregel) och inga nummer eller adresser i länkar.
    expect(dialog.querySelectorAll("[id$='-help']")).toHaveLength(0);
    expect(dialog.querySelectorAll("a")).toHaveLength(0);
    // Utan Telavox i avtalet: inget val för SMS via Telavox.
    expect(within(dialog).queryByText(/Telavox/)).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Hämta Excel-fil" }));
    await waitFor(() => expect(downloads).toHaveLength(1), { timeout: 8000 });
    const [file] = downloads;
    expect(file.filename).toMatch(/^deltagare_bot_\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(file.mime).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(file.content).toBeInstanceOf(Uint8Array);
    expect(String.fromCharCode(...(file.content as Uint8Array).slice(0, 2))).toBe("PK");
    expect(await within(dialog).findByText(/^\d+ deltagare\./)).toBeTruthy();
    expect(logs().map((l) => l.action)).toEqual(["export.participant_contacts"]);
  });

  it("Kopiera mottagare när webbläsaren nekar kopieringen: mottagarna står markerade i rutan Mottagare", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("nekad"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    show(persona("u-sara", "samordnare"));
    const dialog = await open();
    // Samordnaren väljer inte Mina eller alla.
    expect(labels(dialog)).toEqual(["Vilka deltagare", "Yrkesområde", "Huvudcoach"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Kopiera mottagare" }));
    const box = (await within(dialog).findByLabelText("Mottagare", {}, { timeout: 8000 })) as HTMLTextAreaElement;
    expect(box.tagName).toBe("TEXTAREA");
    expect(box.readOnly).toBe(true);
    expect(writeText).toHaveBeenCalledWith(box.value);
    const list = box.value.split("; ");
    expect(list.length).toBeGreaterThan(1);
    for (const a of list) expect(a).toMatch(/^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]+$/);
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect([box.selectionStart, box.selectionEnd]).toEqual([0, box.value.length]);
    expect(await within(dialog).findByText(new RegExp(`^${list.length} mottagare\\.`))).toBeTruthy();
    expect(logs().map((l) => l.action)).toEqual(["export.participant_contacts_copied"]);
  });

  it("med SMS via Telavox i avtalet går mottagarna att kopiera som SMS via Telavox", async () => {
    const c = rt.raw().get("contracts", "c-bot")!;
    rt.store.updateRow("contracts", "c-bot", { config: { ...(c.config as object), participantContacts: { telavoxSms: true } } as never });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    show(persona("u-johan", "avtalsansvarig"));
    const dialog = await open();
    expect(labels(dialog)).toEqual(["Vilka deltagare", "Yrkesområde", "Huvudcoach", "Kopiera mottagare för"]);
    fireEvent.change(within(dialog).getByLabelText("Kopiera mottagare för"), { target: { value: "telavox" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Kopiera mottagare" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1), { timeout: 8000 });
    const text = writeText.mock.calls[0][0] as string;
    for (const a of text.split("; ")) expect(a).toMatch(/^07[02369]\d{7}@sms\.telavox\.se$/);
    expect(logs().map((l) => [l.action, l.details.channel])).toEqual([["export.participant_contacts_copied", "telavox"]]);
  });
});
