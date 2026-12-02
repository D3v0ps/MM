"use client";
// Avbryt i mötesformulären – mötesrapporten (/avstamning) och kartläggningen (/kartlaggning). Karims beslut 2026-12-02: "Spara utkast
// automatiskt när det kommer till möten, lägg in avbryt ruta under möten."
//
// Avbryt lämnar formuläret utan att skicka eller godkänna:
//   1. Det osparade sparas först som utkast (autosparningens flush – samma som när sidan lämnas).
//   2. Finns ett sparat utkast frågar dialogen: Behåll utkastet (förvalt – första knappen får fokus) eller Ta bort utkastet (bara
//      för ett utkast som aldrig har godkänts; servern tar bort villkorat och loggar bara id:n). Krysset och Esc stannar kvar.
//   3. Utan sparat utkast: gick det osparade inte att spara frågar vaktens dialog (Du har inte sparat – Stanna kvar / Lämna sidan),
//      annars lämnas sidan direkt.
// Sidan lämnas med leaveWithoutAsking – vakten frågar aldrig en gång till efter att Avbryt redan har frågat eller sparat. Tillbaka
// dit coachen kom ifrån: föregående sida när sidan öppnades inne i appen, annars deltagarkortet.
import { useState } from "react";
import { fmtTime } from "@/core/time";
import { confirmLeave, leaveWithoutAsking } from "@/shell/guard";
import { useNav } from "@/shell/nav";
import { Button, Modal } from "@/ui";

/** Lämna formuläret: tillbaka dit coachen kom ifrån (sidan öppnades i appen), annars deltagarkortet. Vakten frågar inte. */
export function useLeaveMeeting(caseId: string): () => void {
  const nav = useNav();
  return () =>
    leaveWithoutAsking(() => {
      if (nav.entry?.kind === "push") nav.back();
      else nav.push(`/arenden/${encodeURIComponent(caseId)}`);
    });
}

export type MeetingCancelProps = {
  caseId: string;
  /** "Avbryt mötesrapporten?" eller "Avbryt kartläggningen?" */
  title: string;
  /** Spara det osparade som utkast (autosparningens flush). true = allt är sparat. */
  flush: () => Promise<boolean>;
  /** Finns ett sparat utkast på servern nu (efter flush)? */
  hasDraft: () => boolean;
  /** Utkastet har aldrig godkänts och kan tas bort (annars bara Behåll utkastet). */
  canDiscard: () => boolean;
  /** Senaste sparningen (statusraden), för dialogen. */
  savedAt: string | null;
  /** Ta bort utkastet på servern. true = borttaget. Felet visar skärmen själv. */
  discard: () => Promise<boolean>;
  /** Glöm utkastminnet (efter Ta bort utkastet, eller när osparad text lämnas). */
  forget: () => void;
  /** Skärmen sparar eller skickar just nu. */
  pending?: boolean;
};

/** Knappen Avbryt och dialogen Behåll utkastet / Ta bort utkastet. */
export function MeetingCancel(p: MeetingCancelProps) {
  const leave = useLeaveMeeting(p.caseId);
  const [asking, setAsking] = useState<{ unsaved: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const onCancel = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await p.flush().catch(() => false);
      if (p.hasDraft()) {
        setAsking({ unsaved: !saved });
        return;
      }
      if (!saved && !(await confirmLeave())) return;
      p.forget();
      leave();
    } finally {
      setBusy(false);
    }
  };
  const keep = () => {
    setAsking(null);
    leave();
  };
  const remove = async () => {
    setRemoving(true);
    const ok = await p.discard().catch(() => false);
    setRemoving(false);
    if (!ok) {
      setAsking(null);
      return;
    }
    p.forget();
    setAsking(null);
    leave();
  };
  return (
    <>
      <Button kind="ghost" icon="x" pending={busy || p.pending} onClick={() => void onCancel()}>
        Avbryt
      </Button>
      {asking && (
        <Modal
          title={p.title}
          onClose={() => setAsking(null)}
          footer={
            <>
              <Button kind="primary" icon="file" onClick={keep}>
                Behåll utkastet
              </Button>
              {p.canDiscard() && (
                <Button kind="danger" icon="trash" pending={removing} onClick={() => void remove()}>
                  Ta bort utkastet
                </Button>
              )}
            </>
          }
        >
          {/* Läget – ingen förklaring: när utkastet sparades, eller att det som ändrats efter det inte sparas. */}
          <p className="m-0">
            {asking.unsaved
              ? `Det du har ändrat${p.savedAt ? ` sedan ${fmtTime(p.savedAt)}` : ""} sparas inte.`
              : p.savedAt
                ? `Utkast sparat ${fmtTime(p.savedAt)}.`
                : "Utkast sparat."}
          </p>
        </Modal>
      )}
    </>
  );
}
