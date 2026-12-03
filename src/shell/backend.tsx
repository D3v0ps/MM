"use client";
// Klientsidans väg in i API:t. Riktiga appen skickar anropen till /api/rpc, prototypen kör hanterarna direkt i webbläsaren.
// Skärmarna använder bara useQuery/useCommand och vet inte vilken backend som körs.
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { keepPreviousData, QueryClient, QueryClientProvider, useQuery as useTanstackQuery, useQueryClient } from "@tanstack/react-query";
import type { CommandDef, Invalidates, QueryDef } from "@/api/contract";

/**
 * Val per anrop. viewAs: kommunens vy (Karims beslut 2026-12-02) – anropet körs som kommunanvändaren med id:t, bara läsning
 * (src/api/view-as.ts). Servern prövar varje gång att den inloggade får det. Bara ett id – aldrig ett namn.
 */
export type QueryOpts = { viewAs?: string };
/** keepalive: anropet får slutföras även om sidan stängs (automatisk utkastsparning vid pagehide). */
export type CommandOpts = QueryOpts & { keepalive?: boolean };
export type Backend = {
  mode: "demo" | "app";
  query(key: string, params: unknown, opts?: QueryOpts): Promise<unknown>;
  command(key: string, payload: unknown, opts?: CommandOpts): Promise<unknown>;
};

/** Backend i kommunens vy: varje anrop bär målets id (src/shell/view-as.tsx). */
export function viewAsBackend(inner: Backend, userId: string): Backend {
  return {
    mode: inner.mode,
    query: (k, p) => inner.query(k, p, { viewAs: userId }),
    command: (k, p, o) => inner.command(k, p, { ...o, viewAs: userId }),
  };
}

export class BackendError extends Error {
  /** reason: vid 401 varför sessionen gick ut ("idle" = inaktiv, "max" = längsta tid) – från src/proxy.ts, visas på inloggningssidan. */
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly reason: string | null = null) {
    super(message);
  }
}

/** Transport för riktiga appen. */
export const httpBackend: Backend = {
  mode: "app",
  query: (key, params, opts) => rpc("query", key, params, opts),
  command: (key, payload, opts) => rpc("command", key, payload, opts),
};
async function rpc(kind: "query" | "command", key: string, input: unknown, opts?: CommandOpts) {
  const res = await fetch("/api/rpc", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind, key, input, ...(opts?.viewAs ? { viewAs: opts.viewAs } : {}) }),
    credentials: "same-origin",
    ...(opts?.keepalive ? { keepalive: true } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new BackendError(res.status, body.code ?? "error", body.message ?? "Något gick fel. Försök igen.", typeof body.reason === "string" ? body.reason : null);
  return body.result;
}

const BackendContext = createContext<Backend | null>(null);

export function BackendProvider({ backend, children }: { backend: Backend; children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Prototypen har all data lokalt; riktiga appen hämtar om efter 20 sekunder.
            staleTime: backend.mode === "demo" ? Infinity : 20_000,
            // Riktiga appen försöker en gång till vid nätverksfel – aldrig vid 401 (utloggad: sessionen hämtas om och appen
            // leder till inloggningen) eller 403 (nekat: samma svar igen).
            retry: (n, e) => backend.mode === "app" && n < 1 && !(e instanceof BackendError && (e.status === 401 || e.status === 403)),
            refetchOnWindowFocus: backend.mode === "app",
          },
        },
      }),
  );
  return (
    <BackendContext.Provider value={backend}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </BackendContext.Provider>
  );
}

export function useBackend(): Backend {
  const b = useContext(BackendContext);
  if (!b) throw new Error("BackendProvider saknas");
  return b;
}

/**
 * Läs data. `params` null = hämta inte ännu.
 * keepPrevious: visa föregående svar medan nästa hämtas (isPlaceholderData) – bara när samma ärende eller post visas och en
 * parameter ändras (filter, månad). Aldrig när man byter till ett annat ärende eller mejl.
 */
export function useQuery<P, R>(def: QueryDef<P, R>, params: P | null, opts?: { enabled?: boolean; keepPrevious?: boolean }) {
  const backend = useBackend();
  return useTanstackQuery({
    queryKey: [def.key, params],
    queryFn: () => backend.query(def.key, params) as Promise<R>,
    enabled: params !== null && opts?.enabled !== false,
    placeholderData: opts?.keepPrevious ? keepPreviousData : undefined,
  });
}

/** Förhämta en fråga (samma nyckel som useQuery). Hämtar inte om svaret redan finns och är färskt. */
export function usePrefetch() {
  const backend = useBackend();
  const qc = useQueryClient();
  return useCallback(
    <P, R>(def: QueryDef<P, R>, params: P) => {
      void qc.prefetchQuery({ queryKey: [def.key, params], queryFn: () => backend.query(def.key, params) as Promise<R> });
    },
    [backend, qc],
  );
}

/** Räkna om frågorna efter ett kommando: alla, inga eller de vars nyckel börjar med något av prefixen. */
async function invalidate(qc: ReturnType<typeof useQueryClient>, inv: Invalidates) {
  if (inv === "none") return;
  if (inv === "all") return qc.invalidateQueries();
  return qc.invalidateQueries({ predicate: (q) => typeof q.queryKey[0] === "string" && inv.some((p) => (q.queryKey[0] as string).startsWith(p)) });
}

/**
 * Kör ett kommando. Efter ett lyckat anrop räknas exakt de frågor om som kontraktet anger (CommandDef.invalidates –
 * grupperna i src/api/invalidation.ts, "none" för loggkommandon, "all" bara med motivering), om inte anroparen väljer en
 * egen mängd (opts.invalidate, t.ex. en smalare vid automatisk utkastsparning). Returnerar hanterarens resultat – affärsfel
 * kommer som { ok: false, error }.
 */
export function useCommand<P, R>(def: CommandDef<P, R>, opts?: { invalidate?: Invalidates }) {
  const backend = useBackend();
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const invalidates = opts?.invalidate ?? def.invalidates;
  const run = useCallback(
    async (payload: P, opts?: CommandOpts): Promise<R> => {
      setPending(true);
      setError(null);
      try {
        const res = (await backend.command(def.key, payload, opts)) as R;
        await invalidate(qc, invalidates);
        return res;
      } catch (e) {
        setError(e as Error);
        throw e;
      } finally {
        setPending(false);
      }
    },
    // invalidates är ett värde ur kontraktet (eller en konstant hos anroparen).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [backend, def.key, qc, typeof invalidates === "string" ? invalidates : invalidates.join("|")],
  );
  return useMemo(() => ({ run, pending, error }), [run, pending, error]);
}

/** Kör en fråga imperativt (t.ex. export). */
export function useQueryRunner() {
  const backend = useBackend();
  return useCallback(<P, R>(def: QueryDef<P, R>, params: P) => backend.query(def.key, params) as Promise<R>, [backend]);
}
