// Tolkningen av mejl till avrop@ (beslut 4c): Word-mallens etiketter, fritext, svar med ärendenummer och övrigt.
import { describe, expect, it } from "vitest";
import { AREAS } from "@/data/seed/constants";
import {
  canCreateCase, DISTRICT_PREFIX_CONFIDENCE, DISTRICT_PREFIX_MIN, extractLabelled, findCaseNumber, looksLikeCancellation, ownText, parseArea, parseDistrict, parseInboundMail,
  parseOrderPeriod, parsePnr, parseSvDate, priorFromExtract, REQUIRED_ORDER_FIELDS, requiredOrderFields, unclearFields,
} from "./parse";
import { BOTKYRKA_CONFIG } from "@/core/config";

const PREFIX = { casePrefix: "BOT" };
/** Avtalets avtalsområden (testdatat: Botkyrka A–L) – yrkesområdet tolkas mot dem. */
const AREA_REFS = AREAS.map(([code, name]) => ({ code, name }));
const WITH_AREAS = { ...PREFIX, areas: AREA_REFS };

const TEMPLATE = `Hej!

Här kommer ett avrop enligt mallen.

1. Beställning och kontakt
Handläggare: Maria Ekdahl
Enhet: Arbetsmarknadsenheten Alby
Telefon: 08-530 610 00
E-post: maria.ekdahl@botkyrka.se
Önskat startdatum: 15 februari 2027
Omfattning: 6 månader

2. Deltagare
Förnamn: Diego
Efternamn: Morales
Personnummer: 19910412–1234
Telefon: 070-123 45 67
E-post: diego@example.invalid
Bostadsort: Alby
Föredragen kontaktväg: SMS

3. Bakgrundsinformation om deltagaren
Kartläggning genomförd: Ja
Bakgrundsinformation: Har arbetat i butik i Chile.
Vill gärna börja snart.

Med vänlig hälsning
Maria`;

describe("parseInboundMail – Word-mallens etiketter", () => {
  it("ett äldre mejl (bostadsort och kontaktväg, inget yrkesområde) tolkas som förut utan AI – yrkesområdet saknas", () => {
    const r = parseInboundMail({ subject: "Avrop – yrkesinriktad insats", bodyText: TEMPLATE }, WITH_AREAS);
    expect(r.kind).toBe("order");
    expect(r.parseMethod).toBe("template");
    expect(r.caseNumber).toBeNull();
    expect(r.extracted).toEqual({
      referrerName: "Maria Ekdahl", referrerUnit: "Arbetsmarknadsenheten Alby", referrerPhone: "08-530 610 00", referrerEmail: "maria.ekdahl@botkyrka.se",
      desiredStart: "2027-02-15", orderPeriod: "6", firstName: "Diego", lastName: "Morales", pnr: "19910412-1234", phone: "070-123 45 67",
      email: "diego@example.invalid", city: "Alby", preferredContact: "sms", priorAssessment: "ja", background: "Har arbetat i butik i Chile.\nVill gärna börja snart.",
    });
    expect(r.confidence.desiredStart).toBe(0.9);
    expect(r.confidence.firstName).toBe(1);
    // Yrkesområdet är obligatoriskt sedan 2026-10-09 – ordererkännandet frågar efter det. Ärendet kan ändå skapas.
    expect(r.missingFields).toEqual(["primaryArea"]);
    expect(canCreateCase(r.extracted)).toBe(true);
  });

  it("mallen sedan 2026-10-09: yrkesområdet (namn eller bokstav) blir avtalsområdets kod, ingen bostadsort eller kontaktväg", () => {
    const body = TEMPLATE.replace("Bostadsort: Alby\nFöredragen kontaktväg: SMS\n", "Yrkesområde (se listan under mallen): Lager och logistik\n").replace("Kartläggning genomförd: Ja", "Kartläggning genomförd: Nej");
    const r = parseInboundMail({ subject: "Avrop – ny insats", bodyText: body }, WITH_AREAS);
    expect(r.extracted).toMatchObject({ firstName: "Diego", primaryArea: "G", priorAssessment: "nej" });
    expect(r.extracted).not.toHaveProperty("city");
    expect(r.extracted).not.toHaveProperty("preferredContact");
    expect(r.confidence.primaryArea).toBe(1);
    expect(r.missingFields).toEqual([]);
    // Bokstaven går lika bra, och den gamla etiketten "Avtalsområde" tolkas fortfarande.
    expect(parseInboundMail({ subject: "Avrop", bodyText: body.replace("Lager och logistik", "g") }, WITH_AREAS).extracted.primaryArea).toBe("G");
    expect(parseInboundMail({ subject: "Avrop", bodyText: body.replace("Yrkesområde (se listan under mallen): Lager och logistik", "Avtalsområde: F Lokalvård") }, WITH_AREAS).extracted.primaryArea).toBe("F");
    // Ett yrkesområde som inte finns i avtalet saknas fortfarande, men det stod i mejlet: tomt med säkerheten 0 (gick inte att
    // tolka) – ordererkännandet säger att det inte gick att koppla till listan, inte att det saknas.
    const unknown = parseInboundMail({ subject: "Avrop", bodyText: body.replace("Lager och logistik", "Rymdteknik") }, WITH_AREAS);
    expect(unknown.extracted.primaryArea).toBe("");
    expect(unknown.confidence.primaryArea).toBe(0);
    expect(unknown.missingFields).toEqual(["primaryArea"]);
    expect(unclearFields(unknown.extracted, unknown.confidence)).toEqual(["primaryArea"]);
    // Ett mejl utan raden saknar uppgiften (inte otolkad).
    const none = parseInboundMail({ subject: "Avrop", bodyText: body.replace("Yrkesområde (se listan under mallen): Lager och logistik\n", "") }, WITH_AREAS);
    expect(none.extracted).not.toHaveProperty("primaryArea");
    expect(none.missingFields).toEqual(["primaryArea"]);
    expect(unclearFields(none.extracted, none.confidence)).toEqual([]);
  });

  it("\"Vård och omsorg\" finns inte i avtalets lista: otolkat, inte saknat (granskningen 2026-10-09)", () => {
    const body = TEMPLATE.replace("Bostadsort: Alby\nFöredragen kontaktväg: SMS\n", "Yrkesområde: Vård och omsorg\n");
    const r = parseInboundMail({ subject: "Avrop – ny insats", bodyText: body }, WITH_AREAS);
    expect(parseArea("Vård och omsorg", AREA_REFS)).toEqual({ code: "", exact: false });
    expect(r.extracted.primaryArea).toBe("");
    expect(r.missingFields).toEqual(["primaryArea"]);
    expect(unclearFields(r.extracted, r.confidence)).toEqual(["primaryArea"]);
    // En senare rad med ett giltigt område gäller.
    const later = parseInboundMail({ subject: "Avrop", bodyText: `${body}\nAvtalsområde: G\n` }, WITH_AREAS);
    expect(later.extracted.primaryArea).toBe("G");
    expect(later.missingFields).toEqual([]);
  });

  it("saknade uppgifter listas (startdatum och omfattning) och tabellceller 'Etikett<tab>värde' fungerar", () => {
    const r = parseInboundMail({ subject: "Beställning", bodyText: "Deltagare\nNamn\tAnna Berg\nPersonnummer\t950505-1111\nOrt\tTumba\n" }, PREFIX);
    expect(r.kind).toBe("order");
    expect(r.extracted).toMatchObject({ firstName: "Anna", lastName: "Berg", pnr: "950505-1111", city: "Tumba" });
    expect(r.missingFields).toEqual(["desiredStart", "orderPeriod", "primaryArea"]);
    expect(REQUIRED_ORDER_FIELDS).toContain("pnr");
    expect(REQUIRED_ORDER_FIELDS).toContain("primaryArea");
  });

  it("texten ur en bifogad Word-mall väger som brödtexten", () => {
    const r = parseInboundMail({ subject: "Avrop", bodyText: "Hej!\nSe bifogat avrop.\n/Linda", attachmentText: "Förnamn: Tesfaye\nEfternamn: Haile\nPersonnummer: 19880101-2222\nÖnskat startdatum: 2027-02-08\nOmfattning: 12 månader\nYrkesområde: K" }, PREFIX);
    expect(r.parseMethod).toBe("template");
    expect(r.extracted).toMatchObject({ firstName: "Tesfaye", lastName: "Haile", pnr: "19880101-2222", desiredStart: "2027-02-08", orderPeriod: "12", primaryArea: "K" });
    expect(r.missingFields).toEqual([]);
  });

  it("ett datum som inte går att tolka blir tomt och saknas", () => {
    const r = parseInboundMail({ subject: "Avrop", bodyText: "Förnamn: A\nEfternamn: B\nPersonnummer: 19880101-2222\nÖnskat startdatum: så snart som möjligt\nOmfattning: 6" }, PREFIX);
    expect(r.extracted.desiredStart).toBe("");
    expect(r.confidence.desiredStart).toBe(0);
    expect(r.missingFields).toEqual(["desiredStart", "primaryArea"]);
  });
});

describe("parseInboundMail – fritext, svar och övrigt", () => {
  it("fritext som ser ut som ett avrop: ingen tolkning (manual), personnumret som osäkert stöd, allt saknas", () => {
    const body = "Hej!\n\nJag skulle vilja anvisa Rasha Khalaf (19750312-5223) till en insats inom kök, ungefär sex månader.\n\nMvh Ahmed";
    const r = parseInboundMail({ subject: "Ny deltagare till er – kök", bodyText: body }, PREFIX);
    expect(r.kind).toBe("order");
    expect(r.parseMethod).toBe("manual");
    expect(r.extracted).toEqual({ pnr: "19750312-5223" });
    expect(r.confidence.pnr).toBe(0.5);
    expect(r.missingFields).toEqual(["desiredStart", "orderPeriod", "firstName", "lastName", "primaryArea"]);
    expect(canCreateCase(r.extracted)).toBe(false);
  });

  it("svar med ärendenumret i ämnesraden: komplettering med de etiketterade uppgifterna, citatet under räknas inte", () => {
    const body = "Hej,\nBeställarreferens: 55102938\nSlutdatum: 19 mars 2027\n\n/Ahmed\n\nFrån: avrop@miljonbemanning.se\nSkickat: fredag\nTack! Vi har tagit emot er beställning och gett den ärendenummer BOT-27-0049.\nFörnamn: Nej";
    const r = parseInboundMail({ subject: "SV: Vi har tagit emot er beställning – BOT-27-0049", bodyText: body }, PREFIX);
    expect(r).toMatchObject({ kind: "reply", caseNumber: "BOT-27-0049", linkedBy: "ärendenummer i ämnesraden", parseMethod: "template" });
    expect(r.extracted).toEqual({ buyerReference: "55102938", plannedEnd: "2027-03-19" });
    expect(r.missingFields).toEqual([]);
  });

  it("ärendenumret i texten (annat prefix än avtalets räknas inte)", () => {
    expect(findCaseNumber("Fråga", "Gäller bot-27-0012. Vilka dagar?", "BOT")).toEqual({ caseNumber: "BOT-27-0012", where: "body" });
    expect(findCaseNumber("Fråga", "Gäller KAM-27-0012.", "BOT")).toBeNull();
    const r = parseInboundMail({ subject: "Fråga om schema", bodyText: "Hej! Gäller BOT-27-0012. Vilka dagar är praktiken?" }, PREFIX);
    expect(r).toMatchObject({ kind: "reply", caseNumber: "BOT-27-0012", linkedBy: "ärendenummer i texten", extracted: {} });
  });

  it("avbrott via mejl utan ärendenummer är Övrigt – aldrig en ny beställning (beslut 2026-10-09)", () => {
    const other = { kind: "other", parseMethod: "manual", caseNumber: null, linkedBy: null, extracted: {}, confidence: {}, missingFields: [] };
    // Ämnet "Avbryta insatsen" och ordet "insats" gjorde det tidigare till en beställning med allt saknat.
    expect(parseInboundMail({ subject: "Avbryta insatsen", bodyText: "Deltagaren har fått jobb." }, PREFIX)).toEqual(other);
    expect(parseInboundMail({ subject: "Fråga", bodyText: "Hej! Vi vill avsluta insatsen för deltagaren. Hen har börjat studera." }, PREFIX)).toEqual(other);
    expect(looksLikeCancellation("Avbryta insatsen", "Deltagaren har fått jobb.")).toBe(true);
    // Med ärendenumret blir det ett svar om ärendet (mejllänken i portalen fyller i numret).
    expect(parseInboundMail({ subject: "Avbryta insatsen BOT-27-0012", bodyText: "Deltagaren har fått jobb." }, PREFIX)).toMatchObject({ kind: "reply", caseNumber: "BOT-27-0012" });
    // En ny beställning som nämner ett avbrott är fortfarande en beställning, och ett ifyllt avrop likaså.
    expect(looksLikeCancellation("Ny deltagare", "Hen fick avbryta sin utbildning och vill beställa en insats.")).toBe(false);
    expect(parseInboundMail({ subject: "Ny deltagare", bodyText: "Hen fick avbryta sin utbildning. Vi vill anvisa hen till en insats." }, PREFIX).kind).toBe("order");
    expect(parseInboundMail({ subject: "Avrop – ny insats", bodyText: TEMPLATE.replace("Har arbetat i butik i Chile.", "Fick avbryta sin utbildning.") }, PREFIX).kind).toBe("order");
    // "avslutat" (en avslutad utbildning) är inget avbrott.
    expect(looksLikeCancellation("Fråga", "Hen har avslutat gymnasiet.")).toBe(false);
  });

  it("ett mejl som varken är en beställning eller nämner ett ärende är Övrigt", () => {
    const r = parseInboundMail({ subject: "Lunch nästa vecka?", bodyText: "Hej! Ska vi ta en lunch och prata om samarbetet?" }, PREFIX);
    expect(r).toEqual({ kind: "other", parseMethod: "manual", caseNumber: null, linkedBy: null, extracted: {}, confidence: {}, missingFields: [] });
  });
});

describe("värden", () => {
  it("datum i olika skrivsätt", () => {
    expect(parseSvDate("2027-02-08")).toBe("2027-02-08");
    expect(parseSvDate("8 februari 2027")).toBe("2027-02-08");
    expect(parseSvDate("den 8 feb 2027")).toBe("2027-02-08");
    expect(parseSvDate("8/2 2027")).toBe("2027-02-08");
    expect(parseSvDate("8.2.2027")).toBe("2027-02-08");
    expect(parseSvDate("20270208")).toBe("2027-02-08");
    expect(parseSvDate("v. 6")).toBe("");
    expect(parseSvDate("2027-13-01")).toBe("");
  });
  it("omfattning, personnummer och citat", () => {
    expect(parseOrderPeriod("6 månader")).toBe("6");
    expect(parseOrderPeriod("12")).toBe("12");
    expect(parseOrderPeriod("Annan tidsperiod")).toBe("annan");
    expect(parseOrderPeriod("ett halvår")).toBe("");
    expect(parsePnr("19910412–1234")).toBe("19910412-1234");
    expect(parsePnr("910412 1234")).toBe("910412-1234");
    expect(parsePnr("12345")).toBe("");
    expect(ownText("Mitt svar\n\nFrån: någon <a@b.se>\nGammalt")).toBe("Mitt svar\n");
    expect(extractLabelled("Övrigt: inget").length).toBe(0);
  });
  it("yrkesområdet: avtalsområdets namn eller bokstav → koden (beslut 2026-10-09)", () => {
    const code = (raw: string) => parseArea(raw, AREA_REFS);
    expect(code("Lager och logistik")).toEqual({ code: "G", exact: true });
    expect(code("lager & logistik")).toEqual({ code: "G", exact: true });
    expect(code("G")).toEqual({ code: "G", exact: true });
    expect(code("g. Lager och logistik")).toEqual({ code: "G", exact: true });
    expect(code("Övrigt")).toEqual({ code: "L", exact: true });
    expect(code("Kök, restaurang och måltidsservice")).toEqual({ code: "D", exact: true });
    expect(code("Parti- och detaljhandel")).toEqual({ code: "J", exact: true });
    // Början av ett namn som bara passar ett område: en säker gissning (lägre säkerhet – samordnaren kontrollerar).
    expect(code("Lager")).toEqual({ code: "G", exact: false });
    // Bokstav och namn som inte hör ihop, eller något som inte finns i avtalet: tomt.
    expect(code("G Lokalvård").code).toBe("");
    expect(code("Vård").code).toBe("");
    expect(code("").code).toBe("");
    // Utan avtalets områden (äldre anrop): bara bokstaven.
    expect(parseArea("G Lager och logistik")).toEqual({ code: "G", exact: true });
    expect(parseArea("Lager och logistik").code).toBe("");
  });
  it("kartläggningen: ja och nej – \"vet inte\" i äldre mejl tolkas fortfarande", () => {
    const prior = (v: string) => priorFromExtract(parseInboundMail({ subject: "Avrop", bodyText: `Förnamn: A\nEfternamn: B\nKartläggning genomförd: ${v}` }, PREFIX).extracted.priorAssessment);
    expect(prior("Ja")).toBe("yes");
    expect(prior("Nej")).toBe("no");
    expect(prior("Vet inte")).toBe("unknown");
    expect(prior("vet ej")).toBe("unknown");
    expect(prior("Ja, hos Arbetsförmedlingen")).toBe("yes");
    expect(prior("Genomförd")).toBe("yes");
    expect(prior("Inte genomförd")).toBe("no");
    expect(prior("Nej")).toBe("no");
  });
});

describe("kommundelen (Karims beslut 2026-11-25)", () => {
  const DISTRICTS = BOTKYRKA_CONFIG.districts!.items.map((x) => ({ key: x.key, label: x.label }));
  const opts = { ...WITH_AREAS, districts: DISTRICTS };
  const mail = (line: string) => parseInboundMail({ subject: "Avrop", bodyText: `Förnamn: Test\nEfternamn: Testsson\nPersonnummer: 19900101-1234\n${line}` }, opts);

  it("Kommundel: Fittja – skiftläge och accenter spelar ingen roll, kolon, tabb och tankstreck skiljer etiketten från värdet", () => {
    for (const line of ["Kommundel: Fittja", "kommundel: FITTJA", "KOMMUNDEL:fittja", "Kommundel\tFittja", "Kommundel – Fittja", "Deltagarens kommundel: Fittja", "Kommundel (se listan under mallen): Fittja"]) {
      const r = mail(line);
      expect([r.extracted.homeDistrict, r.confidence.homeDistrict], line).toEqual(["fittja", 1]);
      expect(r.missingFields, line).not.toContain("homeDistrict");
    }
    expect(mail("Kommundel: Grodinge").extracted.homeDistrict).toBe("grodinge");
    expect(mail("Kommundel: VÅRSTA").extracted.homeDistrict).toBe("varsta");
    expect(mail("Kommundel: utanför botkyrka").extracted.homeDistrict).toBe("utanfor_botkyrka");
  });

  it("ett bindestreck är inget skiljetecken: raden blir ingen etikett", () => {
    const r = mail("Kommundel - Fittja");
    expect(r.extracted.homeDistrict).toBeUndefined();
    expect(r.missingFields).toContain("homeDistrict");
  });

  it("början av ett namn: minst tre tecken och bara en kommundel som passar – osäker (högst 0,6), så att inkorgen märker den", () => {
    expect(parseDistrict("Fit", DISTRICTS)).toEqual({ key: "fittja", exact: false });
    expect(parseDistrict("Storv", DISTRICTS)).toEqual({ key: "storvreten", exact: false });
    for (const v of ["G", "Gr", "T", "Tu", "", "  "]) expect(parseDistrict(v, DISTRICTS), v).toEqual({ key: "", exact: false });
    // "Tul" passar bara Tullinge; "Tu" är för kort (och passar både Tullinge och Tumba).
    expect(parseDistrict("Tul", DISTRICTS)).toEqual({ key: "tullinge", exact: false });
    expect(DISTRICT_PREFIX_MIN).toBe(3);
    const r = mail("Kommundel: Norsb");
    expect([r.extracted.homeDistrict, r.confidence.homeDistrict]).toEqual(["norsborg", DISTRICT_PREFIX_CONFIDENCE]);
    expect(DISTRICT_PREFIX_CONFIDENCE).toBeLessThanOrEqual(0.6);
    for (const v of ["G", "Gr", "T"]) expect(mail(`Kommundel: ${v}`).extracted.homeDistrict, v).toBe("");
  });

  it("en kommundel som inte finns i avtalet: tom med säkerheten 0 – saknas, och ordererkännandet säger att den inte gick att koppla", () => {
    const r = mail("Kommundel: Rinkeby");
    expect([r.extracted.homeDistrict, r.confidence.homeDistrict]).toEqual(["", 0]);
    expect(r.missingFields).toContain("homeDistrict");
    expect(unclearFields(r.extracted, r.confidence)).toContain("homeDistrict");
  });

  it("ett avtal utan kommundelar: raden tolkas inte och kommundelen frågas inte efter", () => {
    const r = parseInboundMail({ subject: "Avrop", bodyText: "Förnamn: Test\nEfternamn: Testsson\nPersonnummer: 19900101-1234\nKommundel: Fittja" }, WITH_AREAS);
    expect(r.extracted).not.toHaveProperty("homeDistrict");
    expect(r.missingFields).not.toContain("homeDistrict");
    expect(requiredOrderFields(undefined)).toEqual([...REQUIRED_ORDER_FIELDS]);
    expect(requiredOrderFields(DISTRICTS)).toEqual([...REQUIRED_ORDER_FIELDS, "homeDistrict"]);
  });
});
