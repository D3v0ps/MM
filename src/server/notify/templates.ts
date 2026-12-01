// Mallarnas namn och ämnesrader – samma som prototypens mallkatalog (prototyp/src/views/admin.js, TEMPLATES).
// Själva texten kommer alltid från hanteraren (ctx.notify). Mallen ramar bara in den och sätter ämnesraden.
// Ämnesraden innehåller högst ärendenumret – aldrig namn, personnummer eller andra personuppgifter (CLAUDE.md punkt 9).

export type TemplateInfo = {
  /** Namnet i adminvyn (prototypens mallkatalog). */
  name: string;
  /** Ämnesrad. {arendenummer} ersätts med ärendenumret. Saknas ärendet används FALLBACK_SUBJECT. */
  subject: string;
  /** Vem mejlet är skrivet för. Deltagaren får ingen länk; för övriga avgör mottagarens domän länken (render.ts). */
  audience: "kommun" | "mb" | "mb_och_kommun" | "deltagare";
  /** false = ingen knapp och ingen länk i mejlet (inloggningskoden). */
  link?: false;
  /**
   * Knappen till engångslänken i texten (Puls & kvalitetsmätningen): etiketten. Länken tas ur texten – mejlet har ingen
   * inloggningslänk och ingen rad "Fungerar inte knappen?" (adressen står redan i texten).
   */
  button?: string;
};

const T = (name: string, subject: string, audience: TemplateInfo["audience"], opts: { link?: false; button?: string } = {}): TemplateInfo => ({ name, subject, audience, ...opts });

/**
 * Mallarna som skickas som e-post. SMS-mallarna (mötespåminnelse, pulslänk) har ingen ämnesrad. Inspelningslänken, kallelsen
 * och inbjudan till aktivitet kan gå flera vägar (SMS och samtal har ingen ämnesrad).
 */
export const TEMPLATES: Readonly<Record<string, TemplateInfo>> = {
  ordererkannande: T("Ordererkännande", "Vi har tagit emot er beställning – {arendenummer}", "kommun"),
  generisk_mottagningsbekraftelse: T("Generisk mottagningsbekräftelse", "Vi har tagit emot ditt mejl", "kommun"),
  orderbekraftelse: T("Orderbekräftelse", "Orderbekräftelse – {arendenummer}", "kommun"),
  ny_rapport: T("Ny rapport", "Ny rapport i portalen", "kommun"),
  nytt_meddelande: T("Nytt meddelande", "Nytt meddelande om {arendenummer}", "kommun"),
  // Kallelsen och inbjudan till aktivitet går till deltagaren med e-post, SMS och utringning (notifyParticipant,
  // src/features/_shared/participant-notify.ts). Texten: bara tid, plats och Miljonbemannings telefonnummer.
  kallelse: T("Kallelse till första möte", "Kallelse till första möte", "deltagare"),
  aktivitetsinbjudan: T("Inbjudan till aktivitet", "Inbjudan till aktivitet hos Miljonbemanning", "deltagare"),
  // Ändrad tid eller plats och inställd aktivitet (spår G): samma kanaler utom utringningen, samma textregel.
  aktivitet_andrad: T("Ändrad aktivitet", "Ändrad aktivitet hos Miljonbemanning", "deltagare"),
  aktivitet_installd: T("Inställd aktivitet", "Inställd aktivitet hos Miljonbemanning", "deltagare"),
  tilldelning_coach: T("Tilldelning till coach", "Nytt ärende i Miljonmatch", "mb"),
  paminnelse_progression: T("Påminnelse om progression", "Påminnelse från Miljonmatch", "mb"),
  eskalering_chef: T("Eskalering till chef", "Eskalering i Miljonmatch", "mb"),
  avbojt: T("Avböjt avrop", "Besked om beställning {arendenummer}", "kommun"),
  coachbyte: T("Byte av huvudcoach", "Ny huvudcoach för {arendenummer}", "kommun"),
  beslut_behovs: T("Beslut behövs från kommunen", "Ärende {arendenummer} behöver ert beslut", "kommun"),
  // Bonusanspråk skickat till kommunen (beslut 2026-11-04, src/features/bonus/handlers.ts): bara ärendenumret och länken till
  // portalen – aldrig namn, belopp eller vad anspråket gäller.
  bonusansprak: T("Progression och resultat att besluta om", "Underlag om progression och resultat att besluta om – {arendenummer}", "kommun"),
  atgardsplan_godkannande: T("Åtgärdsplan att godkänna", "Åtgärdsplan väntar på ert godkännande", "kommun"),
  atgardsplan_godkand: T("Åtgärdsplan godkänd", "Åtgärdsplan godkänd", "mb"),
  inbjudan_kommun: T("Inbjudan till portalen", "Inbjudan till Miljonbemannings portal", "kommun"),
  // Lägg till kollega (beslut 2026-10-08): adressen till appen blir mejlets knapp – inga personuppgifter i texten.
  inbjudan_personal: T("Inbjudan till kollega", "Du har fått ett konto i Miljonmatch", "mb"),
  // Deltagarens inspelningslänk (src/features/rost/handlers.ts): via föredragen kontaktväg, aldrig vid skyddade personuppgifter.
  // Texten innehåller bara länken – inget namn, inget ärendenummer. Länken blir en fullständig adress med MM_APP_URL (queue.ts),
  // och token sparas aldrig i utskicksloggen (src/core/link-tokens.ts).
  rostlank: T("Inspelningslänk till deltagaren", "Spela in ett meddelande till din coach", "deltagare"),
  // Puls & kvalitetsmätningen (Karims beslut 2026-11-25, src/features/puls/campaign.ts): bara e-post, till deltagaren. Texten har
  // bara frågan, länken, sista dagen och Miljonbemannings telefonnummer – inget namn, inget ärendenummer. Länken blir en
  // fullständig adress med MM_APP_URL (queue.ts) och en knapp; token sparas aldrig i utskicksloggen (src/core/link-tokens.ts).
  puls_kampanj: T("Puls & kvalitetsmätning", "Vad tycker du om Miljonbemanning?", "deltagare", { button: "Svara på frågorna" }),
  puls_paminnelse: T("Påminnelse om Puls & kvalitetsmätning", "Påminnelse: Vad tycker du om Miljonbemanning?", "deltagare", { button: "Svara på frågorna" }),
  // Inloggningskoden (src/server/auth/code-mail.ts): personalen och kommunens användare. Skickas direkt med Resend – inte via
  // kön – eftersom koden aldrig får sparas. Ingen länk (Safe Links förbrukar länkar). Utskicksloggen har texten utan koden.
  inloggningskod: T("Inloggningskod", "Din inloggningskod till Miljonmatch", "mb_och_kommun", { link: false }),
};

/** Mallnyckeln för inloggningskoden. */
export const LOGIN_CODE_TEMPLATE = "inloggningskod";

/** Portalvarianten av den generiska mottagningsbekräftelsen (samma mallnyckel, egen text och ämnesrad – som i prototypen). */
export const GENERIC_PORTAL_BODY = "Tack. Vi har tagit emot beställningen. Vi hör av oss enligt den säkra rutinen.";
const GENERIC_PORTAL_SUBJECT = "Vi har tagit emot er beställning";

/** Ämnesrad när mallen är okänd eller ärendenumret saknas. */
export const FALLBACK_SUBJECT = "Meddelande från Miljonmatch";

export const templateInfo = (key: string): TemplateInfo | null => TEMPLATES[key] ?? null;

/** Ämnesraden för ett utskick. Ärendenumret är det enda som får stå i den. */
export function subjectFor(template: string, body: string, caseNumber: string | null): string {
  if (template === "generisk_mottagningsbekraftelse" && body.trim() === GENERIC_PORTAL_BODY) return GENERIC_PORTAL_SUBJECT;
  const t = templateInfo(template);
  if (!t) return FALLBACK_SUBJECT;
  if (!t.subject.includes("{arendenummer}")) return t.subject;
  return caseNumber ? t.subject.replace("{arendenummer}", caseNumber) : FALLBACK_SUBJECT;
}

/** Behöver ämnesraden ärendenumret? (Då slås ärendet upp när utskicket läggs i kön.) */
export const subjectNeedsCaseNumber = (template: string): boolean => !!templateInfo(template)?.subject.includes("{arendenummer}");
