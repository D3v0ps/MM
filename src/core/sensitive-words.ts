// Ord om känsliga uppgifter i text som kommunen ska läsa (samordnarens standard 2026-12-03, öppen för Karim – SPEC §13 fråga 47).
//
// Varför: månadsbedömningen godkänns automatiskt den 3:e arbetsdagen (Karims beslut 2026-12-03). Då försvinner den enda mänskliga
// genomläsningen innan kommunen läser texten. Novembers AI-utkast citerade "Har problem med hälsan …", "Väntar på svar från
// läkaren" och "belastningsregister". En bedömning vars text nämner något av orden nedan godkänns därför inte automatiskt – den blir
// en uppgift till huvudcoachen, som läser och godkänner själv (src/features/_shared/auto-approve-holds.ts).
//
// Regeln: en liten, dokumenterad lista. Skiftlägesokänslig och på hela ord – ordet får inte ha en bokstav eller siffra direkt före
// (så "avbrott" är inget "brott"). Vissa ord tar alla böjningar (stammen + bokstäver), andra bara de uppräknade formerna.
// Bara personliga ord: yrkesområdet "Hälsa och sjukvård", spåret "Vård- och omsorgsassistent", "Service i vården", "lokalvård"
// och "vård och omsorg" är arbete, inte hälsa – därför finns inte "hälsa", "vård", "vården" eller "sjukvård" i listan, utan
// bestämd form ("hälsan") och sammansättningar som bara handlar om en person ("vårdcentralen", "läkarbesök").
// Listan returnerar aldrig ordet till anroparen som text i loggar eller uppgifter – bara kategorin (koden sensitive).

/** Kategorierna i listan – för dokumentationen och testerna. */
export const SENSITIVE_CATEGORIES = ["hälsa", "diagnos", "medicin", "sjukskrivning", "läkare och vård", "belastningsregister och brott"] as const;
export type SensitiveCategory = (typeof SENSITIVE_CATEGORIES)[number];

/**
 * Orden per kategori. "stam*" = stammen med valfri böjning eller sammansättning efteråt (diagnos, diagnosen, diagnoser,
 * diagnostiserad). Annars bara exakt de formerna.
 */
export const SENSITIVE_WORDS: Readonly<Record<SensitiveCategory, readonly string[]>> = {
  hälsa: ["hälsan", "hälsans", "ohälsa*", "hälsoproblem*", "hälsoskäl*", "hälsotillstånd*", "sjuk", "sjuka", "sjukdom*", "sjukfrånvaro*"],
  diagnos: ["diagnos*", "adhd", "add", "autism*", "asperger*", "depression*", "deprimerad*", "ångest*", "ptsd", "psykisk*", "psykiatri*"],
  medicin: ["medicin", "medicinen", "mediciner", "medicinerna", "medicinering*", "medicinerar", "läkemedel*"],
  sjukskrivning: ["sjukskriv*", "sjukintyg*", "sjukpenning*", "sjukersättning*"],
  "läkare och vård": ["läkare", "läkaren", "läkarens", "läkarna", "läkarbesök*", "läkarintyg*", "läkartid*", "vårdcentral*", "vårdkontakt*", "psykolog*"],
  "belastningsregister och brott": ["belastningsregist*", "brott", "brottet", "brotten", "brottslig*", "brottsregist*", "dömd", "dömdes", "fängelse*", "kriminal*", "straffad*"],
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const alternation = Object.values(SENSITIVE_WORDS)
  .flat()
  .map((w) => (w.endsWith("*") ? `${escape(w.slice(0, -1))}\\p{L}*` : escape(w)))
  .join("|");
// Hela ord: ingen bokstav eller siffra direkt före eller efter (JavaScripts \b känner inte igen å, ä och ö).
const SENSITIVE_RE = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, "iu");

/** Nämner texten något av de känsliga orden (SENSITIVE_WORDS)? */
export const hasSensitiveWords = (text: string | null | undefined): boolean => !!text && SENSITIVE_RE.test(text);

/** Kategorierna som texten träffar – för testerna. Aldrig ordet självt i en logg eller uppgift. */
export function sensitiveCategoriesIn(text: string | null | undefined): SensitiveCategory[] {
  if (!text) return [];
  return SENSITIVE_CATEGORIES.filter((k) =>
    SENSITIVE_WORDS[k].some((w) => new RegExp(`(?<![\\p{L}\\p{N}])${w.endsWith("*") ? `${escape(w.slice(0, -1))}\\p{L}*` : escape(w)}(?![\\p{L}\\p{N}])`, "iu").test(text)),
  );
}
