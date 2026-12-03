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
// Utökad efter granskningen 2026-12-03 inom samma kategorier ("Ligger på sjukhus", "Har diabetes", "Tar antidepressiva",
// "Alkoholproblem", "Har en funktionsnedsättning", "Sitter i häkte", "tandläkaren" …). Samma skäl som ovan styr formerna:
//   sjukhus        bara personliga fraser ("ligger på sjukhus", "inlagd på sjukhuset", "sjukhusvistelse") – en praktik eller ett jobb
//                  på ett sjukhus är arbete i vårdspåret
//   alkohol        bara problemen ("alkoholproblem", "alkoholberoende", "alkoholmissbruk") – "ansvarsfull alkoholservering" är en
//                  kurs i restaurangspåret
//   beroende       bara som substantiv ("ett beroende", "beroendet", "spelberoende") – "beroende på" och "beroende av körkort" är
//                  vanlig svenska
//   funktionsnedsättning och rehabilitering   bara om personen ("har en funktionsnedsättning", "behöver rehabilitering",
//                  "rehabiliteringsplanen") – ett boende för personer med funktionsnedsättning och en rehabiliteringsavdelning är
//                  arbetsplatser i vårdspåret
//   läkare         också sammansättningar framför ("tandläkaren", "distriktsläkare")
// Listan returnerar aldrig ordet till anroparen som text i loggar eller uppgifter – bara kategorin (koden sensitive).

/** Kategorierna i listan – för dokumentationen och testerna. */
export const SENSITIVE_CATEGORIES = ["hälsa", "diagnos", "medicin", "sjukskrivning", "läkare och vård", "belastningsregister och brott"] as const;
export type SensitiveCategory = (typeof SENSITIVE_CATEGORIES)[number];

/**
 * Orden per kategori. "stam*" = stammen med valfri böjning eller sammansättning efteråt (diagnos, diagnosen, diagnoser,
 * diagnostiserad). "*ord" = ordet med valfri sammansättning framför (tandläkaren). Ett mellanslag = en fras (ett eller flera
 * mellanslag i texten). Annars bara exakt de formerna.
 */
export const SENSITIVE_WORDS: Readonly<Record<SensitiveCategory, readonly string[]>> = {
  hälsa: [
    "hälsan", "hälsans", "ohälsa*", "hälsoproblem*", "hälsoskäl*", "hälsotillstånd*", "dålig hälsa", "sjuk", "sjuka", "sjukdom*", "sjukfrånvaro*",
    "sjukanmäl*", "ligger på sjukhus*", "låg på sjukhus*", "inlagd på sjukhus*", "inlades på sjukhus*", "sjukhusvistelse*", "akuten",
    "operation", "operationen", "operationer", "opererad*", "opereras", "behöver rehabilitering", "rehabiliteringen", "rehabiliteringsplan*",
    "rehabiliteringsmöte*",
    "missbruk*", "alkoholproblem*", "alkoholberoende*", "alkoholmissbruk*", "alkoholism", "alkoholist*", "ett beroende", "beroendet",
    "beroendeproblem*", "beroendevård*", "spelberoende*", "drogberoende*",
  ],
  diagnos: [
    "diagnos*", "adhd", "add", "autism*", "asperger*", "depression*", "deprimerad*", "ångest*", "ptsd", "psykisk*", "psykiatri*", "diabetes", "cancer*",
    "utmattning*", "utbränd*", "har en funktionsnedsättning", "har funktionsnedsättning*", "sin funktionsnedsättning", "funktionsnedsättningen",
    "har ett funktionshinder", "har funktionshinder", "sitt funktionshinder", "funktionshindret",
  ],
  medicin: ["medicin", "medicinen", "mediciner", "medicinerna", "medicinering*", "medicinerar", "läkemedel*", "antidepressiv*"],
  sjukskrivning: ["sjukskriv*", "sjukintyg*", "sjukpenning*", "sjukersättning*"],
  "läkare och vård": ["*läkare", "*läkaren", "*läkarens", "*läkarna", "läkarbesök*", "läkarintyg*", "läkartid*", "vårdcentral*", "vårdkontakt*", "psykolog*"],
  "belastningsregister och brott": [
    "belastningsregist*", "brott", "brottet", "brotten", "brottslig*", "brottsregist*", "dömd", "dömdes", "fängelse*", "kriminal*", "straffad*", "häkt*",
    "frivård*", "tingsrätt*", "åtal*", "polisen",
  ],
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Ett ord eller en fras som reguljärt uttryck: "*" först eller sist = valfria bokstäver där, mellanslag = ett eller flera blanktecken. */
const pattern = (w: string): string => {
  const pre = w.startsWith("*") ? "\\p{L}*" : "";
  const post = w.endsWith("*") ? "\\p{L}*" : "";
  const core = w.replace(/^\*|\*$/g, "").split(" ").map(escape).join("\\s+");
  return `${pre}${core}${post}`;
};
// Hela ord: ingen bokstav eller siffra direkt före eller efter (JavaScripts \b känner inte igen å, ä och ö).
const whole = (alternation: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, "iu");
const SENSITIVE_RE = whole(Object.values(SENSITIVE_WORDS).flat().map(pattern).join("|"));

/** Nämner texten något av de känsliga orden (SENSITIVE_WORDS)? */
export const hasSensitiveWords = (text: string | null | undefined): boolean => !!text && SENSITIVE_RE.test(text);

/** Kategorierna som texten träffar – för testerna. Aldrig ordet självt i en logg eller uppgift. */
export function sensitiveCategoriesIn(text: string | null | undefined): SensitiveCategory[] {
  if (!text) return [];
  return SENSITIVE_CATEGORIES.filter((k) => whole(SENSITIVE_WORDS[k].map(pattern).join("|")).test(text));
}
