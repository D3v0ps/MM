// Enda ingången till API:t från webbläsaren. Validerar indata och roll i execute(); loggar aldrig personuppgifter.
// Körläget (minnet eller Supabase) väljs i src/server/runtime.ts.
import { ApiError } from "@/api/server";
import { VIEW_AS_ID } from "@/api/view-as";
import { DataError } from "@/data/supabase";
import { runRpc } from "@/server/runtime";

/**
 * Röstjobben (transkribering) och utskicken körs med after() när svaret skickats – inom rutens tidsgräns. 60 sekunder
 * fungerar på alla Vercel-nivåer (en högre gräns stoppar driftsättningen på Hobby). Hinner jobbet inte klart tar
 * /api/jobs/run (cron varje minut) upp det igen efter fem minuter (src/server/jobs/runner.ts, STALE_MINUTES).
 */
export const maxDuration = 60;

export async function POST(request: Request) {
  let body: { kind?: string; key?: string; input?: unknown; viewAs?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ code: "invalid_json", message: "Ogiltig begäran." }, { status: 400 });
  }
  const { kind, key, input, viewAs } = body;
  if ((kind !== "query" && kind !== "command") || typeof key !== "string") {
    return Response.json({ code: "invalid_request", message: "Ogiltig begäran." }, { status: 400 });
  }
  // Kommunens vy (Karims beslut 2026-12-02): bara målets id – servern prövar behörigheten vid varje anrop (src/api/view-as.ts).
  if (viewAs !== undefined && (typeof viewAs !== "string" || !VIEW_AS_ID.test(viewAs))) {
    return Response.json({ code: "invalid_request", message: "Ogiltig begäran." }, { status: 400 });
  }
  try {
    const result = await runRpc(kind, key, input, viewAs);
    return Response.json({ result: result === undefined ? null : result });
  } catch (e) {
    if (e instanceof ApiError) {
      const status = e.code === "unauthenticated" ? 401 : e.status;
      return Response.json({ code: e.code, message: e.message }, { status });
    }
    // Bara nyckel och feltyp i loggen – aldrig indata. DataError innehåller bara tabell och felkod.
    console.error("rpc-fel", key, e instanceof DataError ? e.message : e instanceof Error ? e.name : "okänt");
    return Response.json({ code: "server_error", message: "Något gick fel. Försök igen." }, { status: 500 });
  }
}
