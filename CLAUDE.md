# Miljonmatch

Plattform för arbetsmarknadsinsatser. Repo: `miljonmatch`. Ägare: Miljonbemanning AB. Avtal nr 1 (pilot): Botkyrka kommun, avtal 332026110 (dnr AVN/2026:00048). Miljonmatch är kommunernas plattform – fler kommunavtal kan läggas till som konfiguration. Kammarkollegiet får en egen plattform (beslut 2026-10-06) – blandas aldrig ihop med Miljonmatch. Kommunen har två roller: handläggare – alla med en adress på avtalets kommundomän skapar konto själva och ser bara sina egna beställningar – och Kommunens enhetschef, som bara systemadministratören ger och som läser alla beställningar i avtalet men skriver bara i sina egna (Karims beslut 2026-12-02); beställarrapport och resultatfil tas fram och lämnas av MB (beslut 2026-10-07). Systemadministratören och avtalsansvarig ser portalen som en vald kommunanvändare i Kommunens vy – bara läsning, loggas (Karims beslut 2026-12-02). Hela kravspecen finns i `SPEC.md` (v0.2) – läs relevant avsnitt innan du bygger något nytt.

## Arbetssätt

- Planera innan du kodar. Föreslå plan (filer, migrationer, RLS, tester) och vänta på OK för allt som rör databas, behörigheter, AI, e-post/SMS eller fakturering.
- Små, avgränsade ändringar. En migration per ändring (Supabase CLI, `supabase/migrations/`). Uppdatera `SPEC.md` när ett beslut ändras.
- Bygg i fasordning enligt `SPEC.md` §12. AI-transkribering hör till fas 2: Botkyrka har godkänt inspelning, men varje deltagare måste ha ett registrerat samtycke innan något spelas in.
- Utveckling och staging använder bara påhittade testdata. Riktiga personuppgifter finns aldrig utanför produktion.

## Stack (låst)

- Next.js (App Router) + TypeScript strict, Tailwind, shadcn/ui med MB-tema, zod för all validering (formulär, API, AI-svar, avtalskonfiguration).
- Supabase (Postgres, Auth, Storage) i **eu-north-1 (Stockholm)**.
- Vercel: `vercel.json` ska innehålla `"regions": ["arn1"]`. Vercels standardregion är iad1 (USA) och får inte användas.
- All serverlogik som rör personuppgifter körs i Next.js på Vercel (arn1). Använd inte Supabase Edge Functions för persondata – de körs som standard i regionen närmast anroparen.
- Undvik Vercel-specifika lagringstjänster för persondata (t.ex. Blob och Edge Config). Appen ska kunna flyttas till annan drift utan omskrivning.
- PDF: `@react-pdf/renderer`. E-post, SMS och utringning: bara via `lib/notify/` (i koden `src/server/notify`). AI: bara via adaptern `lib/ai/` (SPEC §8) – anropa aldrig en AI-leverantör direkt från en feature. Aldrig Gemini via AI Studio-nyckel eller global endpoint.
- Bakgrundsjobb: tabellen `jobs` + route `/api/jobs/run` (skyddad med hemlig nyckel) som anropas av cron varje minut. Hämta jobb med `FOR UPDATE SKIP LOCKED`, idempotent, begränsat antal försök, felorsak sparas.

## Icke förhandlingsbart

1. **Row Level Security på varje tabell**, neka som standard. Behörighet = avtal + roll – den som har flera roller får summan av dem, aldrig mer (Karims beslut 2026-10-09; tills det är byggt gäller rollvalet i sidopanelen); tilldelningen (huvudcoach och team) styr bara notiser, mejl, påminnelser och kommunens kontakt – alla på Miljonbemanning ser och arbetar i alla ärenden i avtalet (beslut 2026-10-09), och alla coacher ser alla deltagare i Min vecka och Närvaro (Karims beslut 2026-11-11); kommunens handläggare ser bara sina egna, och Kommunens enhetschef läser alla i avtalet men skriver bara i sina egna (Karims beslut 2026-12-02, SPEC §4). Service role används bara server-side och aldrig för att kringgå RLS i vanliga användarflöden.
2. **Inga personuppgifter i loggar, felmeddelanden, URL:er, analysverktyg eller commit-historik.** Logga id:n. Personnummer krypteras på applikationsnivå (AES-256-GCM, nyckel i miljövariabel) och söks via HMAC-hash. Visas maskerat; "visa" loggas.
3. **Revisionslogg** (`audit_log`, append-only) för visning av deltagarkort, rapport och transkript, alla ändringar, exporter och AI-körningar.
4. **Avtalet är konfiguration.** Hårdkoda aldrig avtalsvärden (32 %, 35 %, priser, prefix BOT, deadlines, rapport- och faktureringsregler). Läs dem från `contracts.config`, validerat med ett zod-schema.
5. **AI fyller i – människan kan alltid ändra.** AI sätter aldrig samlad status, avslutsorsak eller resultat och godkänner aldrig något. **Månadsbedömningen fylls i automatiskt utifrån AI-utkasten (Karims beslut 2026-10-22 och 2026-12-02 – "Månadsbedömningen ska göras automatiskt utifrån AI utkasten", och på frågan om nivån: "Ja, text och nivå"):** varje progressionsområde står på nivå 0 med "Ingen förändring noterad denna månad." tills AI-utkastet fyller i det eller coachen väljer något annat. AI skriver in sin text och sin progressionsnivå 1–3 – nivå 1–3 bara med ett kontrollerat ordagrant citat ur månadens godkända mötesrapporter eller anteckningar, och allt bara med samtycke till AI – och skriver aldrig över något som coachen valt eller skrivit. Texten som går till kommunen har inga källhänvisningar; källorna (mötesrapport, anteckning, närvaro, kartläggning) syns internt. Kartläggningen är underlag för texten men aldrig belägg för en nivå. Samlad status hämtas från coachens senaste godkända mötesrapport och planen från veckomålet och förra månadens plan. Allt automatiskt och allt AI har fyllt i märks, loggas och kan ändras av coachen. **Månadsbedömningen godkänns automatiskt den 3:e arbetsdagen efter månadsskiftet (Karims beslut 2026-12-03 – "Ja, godkänn automatiskt varje månad", tidpunkten "3:e arbetsdagen")** – en regel i appen, inte ett AI-beslut. Coachen kan ändra och godkänna själv fram till dess. En bedömning godkänns aldrig automatiskt utan samlad status eller när kontrollen stoppar texten (t.ex. källhänvisningar, personnummer eller AI-text märkt "kontrollera") – då blir den en uppgift till huvudcoachen. **Månadsrapporten lämnas aldrig automatiskt till kommunen** (Karims beslut 2026-12-03 – "den ska aldrig lämnas automatiskt till kommunen. Vi ska kolla på den först och sen ha en knapp som säger att vi kan lämna den till kommunen"): Miljonbemanning läser rapporten och lämnar den med en knapp. Avslutsorsak och resultat är tomma tills en människa gjort ett aktivt val. AI placerar aldrig någon i en nivå och bedömer aldrig motivation – nivån (exakt en av fem) sätts av en människa i kartläggningen och höjs av en människa (Karims beslut 2026-10-09 och 2026-10-22). **Grupperna är yrkesområdena A–L** (Karims beslut 2026-10-22): deltagaren hamnar automatiskt i sitt yrkesområdes grupp, fria grupper finns inte, och huvudcoachen kan byta yrkesområde med en kort motivering – grupp och inbjudningar följer direkt, fakturan och kommunens rapporter från bytesmånaden (Karims beslut 2026-12-02, `billing.areaChangeFrom` i avtalskonfigurationen). Coachernas anteckningar får vara underlag för AI-utkastet till månadsbedömningen bara med registrerat samtycke till AI, med personnumren bortplockade och med anteckningen som källa. Fem automatiska standardval är Karims beslut och inga bedömningar: närvaro som saknas när dagen är slut registreras som närvarande, gruppmålet står som Klarade (2026-10-09), progressionsnivån står på 0 tills belägg finns (2026-10-22) och avtalets delmål vid start – individuell plan och förbättrade ansökningshandlingar, det som gås igenom på första mötet – står som Uppnått från startdatumet när insatsen startar (2026-12-02, `progression.goalsAchievedAtStart`), och månadsbedömningen godkänns den 3:e arbetsdagen efter månadsskiftet (2026-12-03). De märks som automatiska, loggas och ändras av coachen. **Gruppmålet är ett internt arbetsverktyg** – det blir aldrig deltagarens veckomål och påverkar aldrig progression, samlad status, rapporter, resultatfil, export eller faktura. Nivå, taggar, gruppaktiviteter och gruppmål visas aldrig för kommunen och skickas aldrig till AI.
6. **Rapporter byggs bara av godkända uppgifter** – aldrig direkt från råtranskript.
7. **Ljud raderas direkt efter lyckad transkribering** (senast efter 24 h vid fel). Råtranskript raderas när avstämningen godkänts, senast efter 30 dagar.
8. **Skyddade personuppgifter – borttaget ur appen (Karims beslut 2026-10-07, stämt av med Botkyrka 2026-10-08).** Frågan ställs inte och alla deltagare hanteras lika. Spärren i RLS och `src/data/policy.ts` för `protected_identity` ligger kvar vilande (kolumnen är alltid false) så att skyddet kan slås på igen utan ny migration. Ta inte bort spärren och bygg inget nytt som förutsätter att den är borta. **Rollen handledare är borttagen ur appen på samma sätt (Karims beslut 2026-10-09):** två jobbcoacher har rollen coach. Rollen och teamplatsen yrkesspecifik handledare ligger kvar vilande i databasen, RLS, `src/core/access.ts` och `src/data/policy.ts` (`DORMANT_ROLES` i `src/api/roles.ts`) så att den kan slås på igen utan migration. Ingen kan få rollen, och inga sidor, menyer eller testpersoner har den.
9. **E-post och SMS innehåller aldrig personuppgifter** – bara ärendenummer och länk till portalen. Inga rapporter som bilaga i vanlig e-post om inte avtalskonfigurationen uttryckligen tillåter det. **Meddelanden till deltagaren** (Karims beslut 2026-10-09 och 2026-11-11) – kallelsen till första mötet, inbjudan till aktiviteter, ändrad och inställd aktivitet och veckans tider, med e-post, SMS och utringning eller som SMS som coachen skickar själv från Min vecka (SMS att skicka) – innehåller bara tid, plats och Miljonbemannings telefonnummer: aldrig namn, personnummer, ärendenummer, aktivitetens namn eller vad insatsen gäller. Deltagarens adress eller nummer slås upp när utskicket skickas – eller visas bara för coachen i appen som markerbar text, aldrig i en länk – och står aldrig i utskicksloggen; ett SMS som coachen skickat själv sparas med status `sent_manually`, vem och när. **Kontaktlistan** (Karims beslut 2026-12-09 – "Exportera deltagare så att det går snabbt att få mejl + telefonnummer. Gärna om vi kan lägga till @sms.telavox.se efter deras telefonnummer för att enkelt kunna skicka ut sms.", och på frågan om Excel-fil eller lista att kopiera: "Båda") är undantaget från att adressen bara visas för coachen: samordnare, avtalsansvarig och coach kan ta ut deltagarnas e-post och telefonnummer – och adressen för SMS via Telavox när avtalet har `participantContacts.telavoxSms` – som mottagare att kopiera (Dold kopia) eller som Excel-fil. Aldrig personnummer. Varje uttag loggas med antal och id:n, och filen sparas aldrig på servern. SMS via Telavox är avstängt tills Telavox är godkänt som underbiträde och ett test-SMS har gått fram. Kontaktlistan ändrar inte vad meddelandena ovan får innehålla.
10. **Mejl är kommunens formella beställningskanal.** Mejlavropet via avrop@ ska alltid fungera fullt ut, även för kommunanvändare som aldrig loggar in i portalen.
11. **Fakturor:** en faktura per avtal och månad (beslut 2026-10-07; `billing.invoicePer` i avtalskonfigurationen kan växla tillbaka till en per ärende). I appen sparas raderna per ärende; på fakturan i Fortnox står en rad per artikel – avtalsområdets deltagarveckor och bonussteget – och specifikationen följer med som bilaga: ärendenummer, avtalsområde, veckor, antal veckor, à-pris och belopp per ärende, och progressionen per ärende och steg. Raden och rubriken heter bara Progression (Karims beslut 2026-12-03: "vi vill inte ha 200 rader där varje ärende är specat för sig", "Vi ska bara ha ärendenummer, avtalsområde, veckor, antal veckor, a´pris, beloppp", "det räcker med bara progression"). **Progressionen (bonusstegen) skickas till kommunen och faktureras automatiskt på samma faktura** så snart coachen registrerat det som uppfyller steget (delmålen eller händelsen) – coacherna skickar inga anspråk och ingen aktivitet behöver vara ikryssad (Karims beslut 2026-12-03: "Dem ska gå iväg i samma faktura", "Coacher ska inte skicka anspråk", "Om coacherna har sagt att det är gjort så är det gjort", "Nej, delmålet räcker"). Kommunen godkänner eller avslår fortfarande, och ett avslag krediteras. Beställarreferensen fylls i av MB (en per faktura) – den finns inte i kommunens formulär. Referensen (8–10 siffror, bara siffror) krävs och valideras innan en faktura får skapas. **Belopp i kronor syns bara för rollen ekonom** (beslut 2026-10-07, spärrat på servern; sedan Karims beslut 2026-10-09 alltid för den som har rollen ekonom, också med fler roller) – inga priser, ordervärden, viten eller kostnader för någon annan roll eller för kommunen. Våra egna nummer (ärendenummer) läggs aldrig i fältet för kundens inköpsordernummer – det fältet används bara för kommunens egna ordernummer (nio siffror som börjar med 99). Inga namn eller personnummer på fakturor.
12. Tid: `Europe/Stockholm`. Veckor enligt ISO 8601. Arbetsdagar räknas med svenska helgdagar (tabellen `holidays`). Belopp i öre (heltal), priser exkl. moms, momssats per artikel.

## Språk och ton

- All text som användare ser (UI, e-post, SMS, PDF) är på svenska och i klarspråk. Kommunens portal skrivs för ovana användare: korta meningar, inga förkortningar, en sak per skärm. Inga hjälptexter, taglines eller sekundära etiketter någonstans – behöver en skärm dem för att gå att förstå görs layouten eller etiketten om i stället (Karims designregel, beslut 2026-11-11 att den gäller även kommunportalen).
- Tabeller, kolumner, variabler och filnamn på engelska enligt ordlistan nedan. Kommentarer får vara på svenska.
- AI-genererad text är saklig, respektfull och funktionell. Inga diagnoser, inga spekulationer, inga omdömen om personlighet. Okänt skrivs "Framgår inte".

## Design – MB:s grafiska profil (inga andra färger)

- Färger: antracit `#1E252B`, röd `#FF0C01`, ljusgrå `#D1D3D3`, blå `#6BA2B9` samt vitt. Inget grönt. Logotypfilernas röda är `#ED2526`.
- Typsnitt: Montserrat (via `next/font`). Sidrubriker och sektionsetiketter i versaler, brödtext i normal skrift. Röd punkt som accent. Tahu (skript) används inte i appen.
- Kontrast (WCAG 2.1 AA): brödtext är alltid antracit på vitt (ca 15,5:1). Röd på vitt är ca 4,0:1 – bara stor/fet text, ikoner och knappytor. Blå på vitt är ca 2,8:1 – aldrig som text; använd blå som yta med antracit text (ca 5,5:1).
- Status visas alltid med text + ikon, aldrig bara färg. Mallarnas ord Grön/Gul/Röd skrivs ut som text; färgkodning: Grön → blå, Gul → ljusgrå, Röd → röd.
- Brödtext minst 16 px (kommunportalen 18 px). Klickytor minst 44 × 44 px. Allt ska fungera med tangentbord och skärmläsare.
- PDF-rapporter: logotyp överst, avtals- och ärendeinformation i högerställt block, rubriker i versaler.
- Förebild: coachens Min vecka (beslut 2026-10-06). Alla MB-roller börjar på en Min vecka i samma stil med sina egna uppgifter (kitet `src/ui/vecka.tsx`, reglerna i `src/ui/README.md`). Menyn: Min vardag för alla och en rollflik per roll som personen har – den som har flera roller ser alla sina flikar och en Min vecka med alla rollernas uppgifter, utan rollbyte (Karims beslut 2026-10-09; tills det är byggt högst en rollflik, den valda rollens).

## Ordlista (UI på svenska → kod på engelska)

| UI | Kod |
|---|---|
| avtal | contract |
| beställare / leverantör | customer / supplier (`organizations.kind`) |
| avtalsområde A–L | contract_area |
| yrkesområde (= avtalsområde A–L, deltagarens grupp) | contract_area (`cases.primary_area_code`) |
| byte av yrkesområde | case_area_changes |
| yrkesspår | vocational_track |
| avrop, beställning | referral / order (ett avrop blir ett ärende) |
| ordererkännande / orderbekräftelse | order_acknowledgement / order_confirmation |
| ärende, ärendenummer | case, case_number |
| beställarreferens | buyer_reference |
| inköpsordernummer (kommunens, 99…) | purchase_order_number |
| deltagare | participant (person + case) |
| huvudcoach | lead_coach |
| yrkesspecifik handledare (vilande sedan 2026-10-09) | vocational_supervisor |
| arbetsgivarmatchare | employer_matcher |
| SYV/metodstöd | guidance_counselor |
| kartläggning | intake_assessment |
| avstämning (vecka) | check_in |
| månadsbedömning, progressionsområde | monthly_assessment, progress_area |
| närvaro / frånvaro | attendance |
| automatiskt registrerad närvaro | `attendance.source = 'auto'` |
| deltagaren kom inte till första mötet (internt, aldrig närvaro eller faktura) | first_meeting_no_show (`first_meeting_no_shows`, kind 'uteblev' / 'giltig') |
| intagsansvarig (tar emot nya beställningar, en per avtal) | intake_coach (`contracts.intake_coach_id`) |
| Kommunens enhetschef (läser alla beställningar i avtalet, skriver bara i egna) | `kommun_enhetschef` (`CUSTOMER_ROLES`, `UNIT_MANAGER_ROLE`) |
| kommunens vy (MB ser portalen som en kommunanvändare, bara läsning) | view-as (`src/api/view-as.ts`, `/kommunens-vy`, `portal.view_as`) |
| kommunens avtalsansvarig (kontaktperson för avtalet) | `contracts.config.customerContact` |
| gruppaktivitet | group_activity (`group_activities`; deltagarens tillfälle `activities.group_activity_id`) |
| gruppmål | group_goal (`group_activities.goal`, `group_goal_results`) |
| återkommande aktivitet | group_activity_series |
| målgrupp för en gruppaktivitet (nivå eller yrkesområde) | audience (`group_activities.audience`) |
| nivå, tagg (gruppering); fri grupp (äldre – kind 'group' arkiverad 2026-10-22, deltagarens grupp är yrkesområdet) | level, tag, group (`groupings.kind`); taggkategori = category |
| placering i nivå, grupp eller tagg | grouping_member |
| massanteckningar | mass notes (`src/core/mass-notes.ts` – sparas som vanliga case_notes) |
| veckorapport (närvaro) | weekly_attendance_report |
| händelse, utfall | outcome_event |
| avslut, avslutsorsak | closure, end_reason |
| avvikelse (deltagarnivå) | deviation |
| avtalsavvikelse, varning, åtgärdsplan | contract_deviation, warning, action_plan |
| praktik/APL | placement |
| pulsmätning | pulse_survey |
| månadsrapport individ / slutrapport | monthly_report / final_report |
| beställarrapport (lämnas av MB) | customer_summary_report |
| bilaga (t.ex. kartläggning) | case_attachment |
| yrkeskompetensbevis | skills_certificate |
| bonusanspråk | bonus_claim |
| bonussteg 1–5 (aldrig "nivå") | bonus step (`bonus_claims.step`) |
| Progression och resultat, steg 1–5 (coacher och kommunen ser detta; bara ekonomen ser "bonus" och belopp, beslut 2026-11-11) | bonus_claim / bonus step |
| SMS att skicka (coachen kopierar och skickar själv) | `coach.smsAttSkicka`, `coach.smsMarkSent`, `outbound_messages.status = 'sent_manually'` |
| kontaktlista (Kopiera mottagare, Excel-fil, SMS via Telavox) | participant contacts (`arenden.kontaktlistaFil`, `arenden.kontaktlistaKopiera`, `participantContacts.telavoxSms`) |
| veckans tider (SMS varje fredag för nästa vecka) | weekly schedule (`weeklyScheduleMessage`) |
| delmål (konkreta mål under ett progressionsområde; katalog per avtal, ändras av avtalsansvarig och systemadministratör; kommunen ser dem aldrig) | progress_goal (`progress_goals`; deltagarens läge `case_progress_goals`) |
| tränar (sätts automatiskt vid närvaro på en märkt aktivitet) / uppnått (sätts av en människa – utom delmålen vid start, Karims beslut 2026-12-02) | `case_progress_goals.status` 'training' (source 'auto') / 'achieved' (source 'manual'; delmålen vid start 'auto') |
| delmål vid start (blir Uppnått automatiskt med startdatumet när insatsen startar; märkt automatiskt, ändras av coachen) | `progression.goalsAchievedAtStart` i avtalskonfigurationen |
| tränar delmål (märkning på ett tillfälle eller en gruppaktivitet) | `progress_goal_ids` på `group_activities`/`group_activity_series`; deltagarens egna tillfällen `activity_progress_goals.goal_ids` |
| punkt i steg 1–2 (uppfylls av delmål) | step item (`progress_goals.step_items`, `bonus.stepItemMin`) |
| bonusbeslut (kommunens godkännande eller avslag) | bonus_claim_decisions |
| redovisningsunderlag (bonus) | bonus claim snapshot (`bonus_claims.snapshot`) |
| fakturaunderlag | billing_basis |
| samtycke | consent |
| kontaktväg | preferred_contact |
| meddelande till deltagaren (kallelse, inbjudan) | `notifyParticipant` (mallarna kallelse, aktivitetsinbjudan, aktivitet_andrad, aktivitet_installd) |
| utringning | call (`outbound_messages.channel`) |
| skyddade personuppgifter | protected_identity |
| gallring | retention |

## Tester (krav innan merge)

- Enhetstester: resultatgrad och övriga KPI:er; debiterbara veckor (alla ISO-veckor med minst en inskriven dag, utom uppehåll) och veckans månadstillhörighet (torsdagsregeln); arbetsdagar/SLA-förfall; ärendenummer; validering av beställarreferens och inköpsordernummer; automatisk närvaro (skriver aldrig över en registrering, hoppar över helgdagar, uppehåll och skickade veckor, loggas); att nivå, grupper, taggar och gruppmål aldrig syns hos kommunen eller i rapporter, resultatfil, export eller faktura; automatisk förifyllning av månadsbedömningen (nivå 0 utan belägg, AI fyller i text och nivå 1–3 bara med kontrollerat citat och samtycke och aldrig över coachens val, kartläggningen är aldrig belägg för nivå, inga källhänvisningar i kommunens text, automatiskt godkännande den 3:e arbetsdagen – aldrig utan samlad status eller med text som kontrollen stoppar, aldrig över coachens val); progressionen skickas och faktureras automatiskt (aldrig två gånger, taket, avslag krediteras); fakturan följer yrkesområdet per månad; återkommande nivåaktiviteter (helgdagar, inställda tillfällen) och automatiska inbjudningar (manuella rörs aldrig).
- RLS-tester per roll: kommunens handläggare ser bara sina ärenden, Kommunens enhetschef läser alla ärenden i avtalet men skriver bara i sina egna, den som är ekonom men inte coach ser inga coachanteckningar, coachen ser alla ärenden i avtalet (inte bara tilldelade – beslut 2026-10-09), den som har rollen ekonom är den enda som ser belopp, kommunen och ekonomen ser inga gruppaktiviteter, nivåer, grupper, taggar eller gruppmål, och de vilande spärrarna – skyddade ärenden och rollen handledare – gäller fortfarande när de slås på.
- E2E: mejlavrop → ordererkännande med ärendenummer → orderbekräftelse → närvaro → veckorapport → månadsbedömning → månadsrapport-PDF → fakturaunderlag.

## Arkitektur – prototypen speglar riktiga appen

Läs `docs/ARKITEKTUR.md` innan du bygger något. Kort: skärmar, rutter, API-hanterare och domänlogik är **samma kod** i riktiga appen och i prototypen. Bara datalagret skiljer: prototypen och utvecklingsläget kör `MemoryRepo` (påhittade testdata, behörighet via `src/data/policy.ts` som speglar RLS), produktion kör Supabase med RLS. Prototypen byggs till en HTML-fil med `npm run demo:build` och publiceras som artefakt.

## Kommandon

- `npm run dev` – riktiga appen i utvecklingsläge (minnesläge med testdata, välj testperson i verktygsfältet)
- `npm run check` – typkontroll + lint + enhetstester (körs före varje commit)
- `npm run test` – enhetstester (Vitest)
- `npm run demo:build` – bygg prototypen till `dist-demo/index.html`
- `npm run build && npm run e2e` – E2E mot både prototypen och appen (Playwright)
- Supabase (`supabase db reset` + seed) och deploy läggs till när databasplanen är godkänd.

@AGENTS.md
