"use client";
// Inloggad användare. Riktiga appen: från inloggningen (Microsoft för MB, e-postkod för kommunen).
// Prototypen: från rollväljaren. Skärmarna läser bara useSession().
import { createContext, useContext, type ReactNode } from "react";
import type { Actor, Role } from "@/api/roles";
import type { FeedbackPort } from "@/features/synpunkter/api";

export type SessionUser = {
  id: string;
  name: string;
  title: string;
  email: string;
  orgName: string;
  unit?: string | null;
};
/** Valbar testperson (prototypen och utvecklingsläget). email fylls bara i av prototypen (snabbvalet på kommunens inloggning). */
export type PersonaOption = { userId: string; role: Role; name: string; title: string; isDefaultForRole?: boolean; email?: string };

/** Resultat av inloggningssteg. Felkoderna visas med text till användaren (aldrig om adressen finns eller inte). */
export type AuthResult =
  /** created = kontot skapades nu (självregistrering, beslut 2026-10-07) – inloggningen leder till Mina uppgifter. */
  | { ok: true; created?: boolean }
  | { ok: false; error: "invalid_email" | "not_invited" | "invalid_code" | "expired" | "too_many_attempts" | "rate_limited" | "error"; message: string };

/**
 * Inloggning med e-post och sexsiffrig kod (SPEC §4). Riktiga appen: Supabase Auth via /api/auth/*.
 * Prototypen: simulerad – koden visas i en förklaring och inloggningen byter testperson.
 * Microsoft-inloggning för MB-personal läggs till som ett eget steg (Entra) när appregistreringen finns.
 */
export type AuthPort = {
  kind: "demo" | "supabase";
  sendCode(email: string): Promise<AuthResult>;
  verifyCode(email: string, code: string): Promise<AuthResult>;
  signOut(): Promise<void>;
};

export type Session = {
  /** false = inte inloggad. Då finns bara publika sidor (inloggning och pulslänk); actor är en tom platshållare. */
  authenticated?: boolean;
  /**
   * Bara när authenticated är false: sessionen gick ut under besöket (401 från API:t). "idle" = 60 minuters inaktivitet,
   * "max" = längsta inloggningstid, "session" = okänt. App leder till inloggningen med ?utloggad=… så att sidan förklarar.
   */
  loggedOut?: "idle" | "max" | "session";
  actor: Actor;
  user: SessionUser;
  auth?: AuthPort;
  /** Staging: den inloggade testaren får agera som testpersoner (aldrig i produktion). */
  isTester?: boolean;
  /** Var appen körs: "memory" = prototypen och utvecklingsläget, "staging" = testmiljön, "production" = drift. */
  environment?: "memory" | "staging" | "production";
  /**
   * Bara testare i testmiljön: läs in testdatat på nytt (allt som testats nollställs, sidan laddas om när det är klart).
   * Löses bara vid fel – annars laddas sidan om.
   */
  reloadTestData?: () => Promise<{ ok: true } | { ok: false; message: string }>;
  /**
   * Bara testare i testmiljön: "Lämna synpunkt" och listan "Alla synpunkter" (src/features/synpunkter). Saknas för alla
   * andra, i produktion och i prototypen (prototypen har sin egen feedback i claude.ai).
   */
  feedback?: FeedbackPort;
  /**
   * Begränsad testare i testmiljön (src/api/tester-access.ts – räknas på servern): inga priser, belopp, fakturaunderlag,
   * interna mål eller avtalssidan. Menyn döljer Avtal och Ekonomi, startsidan byts och skärmarna visar "Visas inte för testare".
   * Saknas (false) för alla andra, i produktion och i prototypen.
   */
  hidesCommercial?: boolean;
  /** Bara prototypen och utvecklingsläget: testpersoner att välja mellan. */
  personas?: PersonaOption[];
  /**
   * Rollväxling för egna roller (beslut 2026-10-08): den inloggades roller (medlemskap). Fler än en ger rollväljaren i
   * sidopanelens huvud. Valet sparas på servern (session.vaxlaRoll) och chooseRole byter sedan vy: appen laddar om sidan,
   * prototypen byter persona. Saknas när en testare agerar som en testperson.
   */
  ownRoles?: Role[];
  chooseRole?: (role: Role) => Promise<void>;
  /**
   * Kommunens vy (Karims beslut 2026-12-02): Miljonbemanning ser portalen som en kommunanvändare – bara läsning. Då är actor och
   * user kommunanvändarens (från servern, kommunvy.oppna) och varje anrop bär hens id (src/shell/view-as.tsx). name = hens namn
   * för raden "Kommunens vy: …"; exit avslutar vyn (sidan byts av den som anropar).
   */
  viewAs?: { name: string; exit: () => void };
  /** Bara systemadministratören och avtalsansvarig: öppna kommunens vy med svaret från kommunvy.oppna. */
  startViewAs?: (target: { actor: Actor; user: SessionUser }) => void;
  /** Bara prototypen: byt roll/persona. */
  switchRole?: (role: Role, userId?: string) => void;
  signOut?: () => void;
};

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ session, children }: { session: Session; children: ReactNode }) {
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}
export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error("SessionProvider saknas");
  return s;
}
export const useRole = (): Role => useSession().actor.role;
export const useAuth = (): AuthPort | undefined => useSession().auth;
export const isAuthenticated = (s: Session): boolean => s.authenticated !== false;

/** Platshållare för en besökare som inte är inloggad. Rollen "deltagare" når bara publika sidor. */
export const ANONYMOUS: Pick<Session, "authenticated" | "actor" | "user"> = {
  authenticated: false,
  actor: { userId: "", role: "deltagare", contractIds: [] },
  user: { id: "", name: "", title: "", email: "", orgName: "" },
};
