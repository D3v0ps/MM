# Utskick och bakgrundsjobb

*Version 2026-10-02. Gäller supabase-läget (testmiljön och senare produktion). Prototypen och minnesläget sparar utskicken direkt i minnet och skickar inget.*

## Översikt

```
Hanterare ── ctx.notify({ channel, to, template, body, caseId })
                │
                ▼
src/server/notify  enqueueMessage()
   1. sparar utskicket i outbound_messages (status queued) och lägger jobbet send_message i jobs
   2. after(): när svaret har skickats körs jobben direkt – mejlet går iväg inom några sekunder
                │
                ▼
src/server/jobs    runJobs()  ◄── POST /api/jobs/run  ◄── pg_cron i Supabase, varje minut (tar det som blev kvar)
   mm.claim_jobs(n) → spärrar → mall → Resend (EU) eller 46elks (SMS och samtal) → status sent / suppressed / failed
```

- Texten i ett utskick kommer alltid från hanteraren och innehåller bara ärendenummer och "logga in" (CLAUDE.md punkt 9). Mallen ramar bara in texten och lägger till en knapp till portalen.
- **Undantag: inloggningskoden** går inte via kön. Appen tar fram koden hos Supabase Auth och skickar mejlet direkt med Resend, eftersom koden aldrig får sparas – inte heller i jobbets payload (avsnittet "Inloggningskoden" nedan).
- All logik körs i Next.js på Vercel (arn1). Supabase anropar bara `/api/jobs/run` – utan personuppgifter.
- Loggarna innehåller aldrig adresser, texter eller personnummer – bara feltyper och antal.

## Statusar i `outbound_messages`

| Status | Betyder | `status_reason` (exempel) |
|---|---|---|
| `queued` | Väntar på att skickas | – |
| `sent` | Lämnat till Resend eller 46elks. `sent_at` och `provider_message_id` (Resends eller 46elks id) sätts | – · `redirected` = testmiljön skickade mejlet till testaren i stället (`MM_EMAIL_REDIRECT_TO`) |
| `suppressed` | Stoppat med avsikt | `Testmiljön: mottagaren finns inte i MM_EMAIL_ALLOWLIST` · `Mottagaren saknar giltig e-postadress` · `SMS-leverantör inte vald` · `Utringning inte kopplad` · `Mottagaren saknar telefonnummer` · `Testmiljön: numret finns inte i MM_SMS_ALLOWLIST` · `Stoppat: texten ser ut att innehålla ett personnummer` |
| `manual` | Brev – skickas för hand | `Brev skickas manuellt` |
| `sent_manually` | SMS som coachen skickade själv från sin telefon och markerade som skickat på Min vecka (SMS att skicka, Karims beslut 2026-11-11). `sent_at` och `sent_by` (vem, migration 0042) sätts – aldrig numret | – |
| `failed` | Gick inte att skicka efter alla försök, eller leverantören avvisade det | `Resend svarade 422 (validation_error)` · `Telefonnumret har fel format` · `46elks svarade 400 (…)` · `Osäkert om utskicket gick iväg (avbrutet försök) – kontrollera i 46elks innan det skickas igen` |

Kanaler:
- **E-post** skickas via Resend.
- **SMS** och **utringning** (kanalen `call`, beslut 2026-10-09) skickas via 46elks när variablerna finns (`docs/DRIFT.md` avsnitt 13, `src/server/notify/elks.ts`). Annars sparas de med status `suppressed` och orsaken `SMS-leverantör inte vald` respektive `Utringning inte kopplad` – inget jobb läggs. Numret slås upp via ärendet precis innan utskicket skickas och normaliseras till `+46…`; testmiljön har samma spärr som e-posten (`MM_SMS_ALLOWLIST`, `MM_SMS_REDIRECT_TO`). 46elks har ingen nyckel mot dubbletter: utskicket markeras (`provider_message_id = 'pending'`) innan anropet, och ett avbrutet försök skickas aldrig igen automatiskt.
- **Till deltagare** (kallelse, inbjudan till aktivitet, inspelningslänk): mottagaren i utskicksloggen är bara en beskrivning (`deltagare (e-post)`, `deltagare (SMS)`, `deltagare (samtal)`). Adressen eller numret slås upp via ärendet med service role när utskicket skickas och lämnas aldrig ut. Kanalvalet för kallelse och inbjudan: `notifyParticipant` (`src/features/_shared/participant-notify.ts`).
- **Brev** (kallelse när deltagaren vill ha post): status `manual`.

## SMS som coachen skickar själv (SMS att skicka, Karims beslut 2026-11-11)

Så länge SMS till deltagare inte är kopplat (46elks, `docs/DRIFT.md` avsnitt 13) och e-post till deltagare stoppas av spärrlistan skickar coachen SMS:en själv. Coachens Min vecka har listorna **Veckans tider att skicka** och **SMS att skicka** (`src/features/_shared/sms-to-send.ts`, `src/features/coach/screens/sms-att-skicka.tsx`) – först coachens egna deltagare (huvudcoach eller i teamet), med **Visa alla** för resten (granskningen 2026-11-11):

- **Veckans tider** (mallen `veckoschema`): från fredag kl. 00.00 (Stockholms tid) för nästa ISO-vecka – måndag–torsdag den här veckan – och bara tills veckans första tillfälle börjar, högst en rad per deltagare i en pågående eller pausad insats med tillfällen i veckan (egna tillfällen och gruppaktiviteter, inte inställda, inte praktikdagar, inte en pausad vecka). Texten byggs av `weeklyScheduleMessage` i `src/features/_shared/participant-notify.ts` – bara veckodag, datum, klockslag, plats och Miljonbemannings telefonnummer ("nästa vecka" före veckans måndag, sedan "den här veckan"). Siffran vid Min vecka räknar alla veckans tider som en sak (`smsTaskCount`).
- **Meddelanden som inte kunde skickas** (`kallelse`, `aktivitetsinbjudan`, `aktivitet_andrad`, `aktivitet_installd`): samordnarens öppna uppgift att ringa deltagaren (`participant_contact`) och SMS:et i utskicksloggen med status `suppressed` eller `failed` för samma mall, tid och plats. Texten är exakt den som skulle ha skickats. Går meddelandet fram automatiskt blir det ingen rad. Inbjudan, ändrad och inställd aktivitet står bara tills aktivitetens tid har passerat; jobbet `report_schedule` stänger sedan uppgiften (`closeExpiredContactTasks`, "Aktivitetens tid har passerat."). Inbjudan och ändrad tid står bara när deltagaren har ett tillfälle på den tiden och platsen, och inte medan veckans tider har tillfället. Ta bort tillfälle, Ändra veckoplan och en gruppaktivitet som ersätter ett eget tillfälle stänger uppgifterna om de borttagna tillfällena. Ändra tid på en praktikdag skickar inget meddelande.
- **Markera som skickat** (`coach.smsMarkSent`): en rad i `outbound_messages` med kanalen `sms`, mottagaren `deltagare (SMS)`, status `sent_manually`, texten, ärendet, `sent_at` och `sent_by`. Id:t bestäms av raden (`out-hand-vecka-<ärende>-<vecka>` eller `out-hand-uppgift-<uppgift>`) – två samtidiga tryck ger en rad (primärnyckeln). Kommandot har det coachen såg – veckans tillfällen (id och tid) eller meddelandets id – och jämförs utan klockan, så en markering stoppas aldrig bara för att tiden har gått. Bara veckan som visas nu eller veckan före går att markera. Samordnarens uppgift för samma meddelande stängs (för veckans tider uppgifterna om en inbjudan eller ändrad tid som texten har med); klarmarkerar samordnaren uppgiften försvinner raden. Revisionsloggen: `outbound_message.sent_manually` med bara id:n, mallen och veckan.
- Numret visas bara i appen för coachen, som markerbar text med Kopiera numret – aldrig i en länk, aldrig i utskicksloggen, revisionsloggen eller loggarna. Efter Kopiera numret visas **Öppna SMS** (`sms:?body=<texten>`, `sms:&body=` på iPhone och iPad) – länken har bara texten.

## Spärren för mottagare (testmiljön)

- Bara adresser i `MM_EMAIL_ALLOWLIST` får mejl. I testmiljön står **bara testarnas hela adresser** i listan, med kommatecken emellan och inga mellanslag (`docs/DRIFT.md` avsnitt 11.1):
  `karim.khalil@miljonbemanning.se,ali.khalil@miljonbemanning.se,sara.salah@miljonbemanning.se,adam.abdalla@miljonbemanning.se,shafik.muwanga@miljonbemanning.se,moda.habib@miljonbemanning.se,yacine.laghmari@miljonbemanning.se`
  Skriv **aldrig** `@miljonbemanning.se` i listan: testdatat har påhittade adresser på den domänen (t.ex. `sara.lindqvist@miljonbemanning.se`), och de skulle då få appens mejl och inloggningskoder. Koden klarar även en domänpost (`@domän`), men använd den bara för en domän som inte har några adresser i testdatat.
- Spärren gäller **alltid** utom när databasen uttryckligen är produktion (`app_settings.environment = 'production'`) **och** listan är tom. En saknad miljörad räknas alltså som testmiljö – hellre inga mejl än mejl till testdatats adresser på riktiga domäner (t.ex. botkyrka.se).
- Allt som stoppas sparas ändå i `outbound_messages` med status `suppressed` och orsak, så att flödet går att följa.
- Spärren kontrolleras precis innan mejlet skickas. Samma lista styr inloggningskoderna (`src/server/auth`).
- I testmiljön börjar ämnesraden med `[Testmiljö]` och mejlet har en blå rad överst: "TESTMILJÖ – påhittade testdata".

Obs: i testmiljön går de flesta utskick till testpersoner (t.ex. handläggare på botkyrka.se) och stoppas därför. De syns i `outbound_messages`. Testarna får bara mejl som går till deras egna adresser – om inte `MM_EMAIL_REDIRECT_TO` är satt (nästa avsnitt).

Etiketterna för statusarna i adminvyns utskickslogg finns i `src/core/labels.ts` (`OUTBOUND_STATUS_LABEL`, `outboundStatusLabel`, `outboundReasonLabel`).

## Testarna ser appens mejl (`MM_EMAIL_REDIRECT_TO`, bara testmiljön)

- Sätt `MM_EMAIL_REDIRECT_TO` till en testares adress (t.ex. `karim.khalil@miljonbemanning.se`). Adressen måste också finnas i `MM_EMAIL_ALLOWLIST`.
- Mejl som spärrlistan annars skulle ha stoppat (till testpersoner) skickas i stället till den adressen. Status `sent`, orsak `redirected`. `to` i `outbound_messages` är fortfarande testpersonens adress.
- Överst i mejlet står en tydlig rad: "Testmiljö – det här mejlet skulle ha gått till kommunens handläggare på Botkyrka kommun." Raden visar roll och organisation (eller "deltagaren i ärende BOT-27-0049") – aldrig testpersonens adress eller namn. Knappen i mejlet är den mottagaren skulle ha fått (portalen för kommunen, appen för personalen).
- Kontrollen av personnummer och adressformat gäller som vanligt – sådana utskick stoppas, de skickas inte om.
- **Aldrig i produktion:** omdirigeringen gäller bara när `app_settings.environment = 'staging'`. I produktion, och i en databas utan miljörad, ignoreras variabeln. Lämna den tom i produktion.
- Inloggningskoderna omdirigeras **aldrig**: koden går bara till den som loggar in, och i testmiljön bara till adresserna i `MM_EMAIL_ALLOWLIST` (`src/server/auth/code-mail.ts`).

## Svarsadress (`MM_EMAIL_REPLY_TO`, `MM_EMAIL_PARTICIPANT_REPLY_TO`)

**Mejl till deltagare** (Puls & kvalitetsmätningen, kallelsen, inbjudningarna – Karims beslut 2026-11-25) får aldrig `MM_EMAIL_REPLY_TO` (avrop@) som svarsadress: bara den valfria `MM_EMAIL_PARTICIPANT_REPLY_TO`. Saknas den har mejlet ingen svarsadress och foten säger "Det går inte att svara på det." – utan raden "Svar går till avrop@…". Svarar en deltagare ändå till avrop@ maskeras länkarnas token i det inlästa mejlet (`maskLinkTokens`).


- Produktion: `avrop@miljonbemanning.se`. Då hamnar svar på ordererkännandet (och andra mejl) i avropsflödet – mejl är kommunens formella beställningskanal (CLAUDE.md punkt 10).
- Testmiljön: tom. Svar går då till avsändaren `notis@miljonmatch.se`, som inte tar emot e-post (miljonmatch.se har null-MX) – sätt en testares adress om ni vill se svaren.
- Skickas till Resend som `reply_to`.

## Kontroller före varje mejl

1. Kanal: SMS och samtal utan 46elks → `suppressed`, brev → `manual`. SMS och samtal med 46elks prövas mot telefonnumret (E.164, spärrlistan för nummer, personnummer i texten).
2. Texten och ämnesraden får inte innehålla något som ser ut som ett personnummer eller samordningsnummer (med eller utan sekel och bindestreck, rimligt datum). Annars `suppressed`. Ett tiosiffrigt nummer som ser ut som ett datum stoppas också – hellre ett stoppat utskick än ett personnummer i ett mejl.
3. Mottagaren måste vara en giltig e-postadress (hanterarna skriver ibland "kommunens chef" när adressen saknas; för `deltagare (e-post)` slås deltagarens adress upp via ärendet). Annars `suppressed`.
4. Spärrlistan (ovan).
5. Utskick till deltagare (kallelse, inbjudan till aktivitet): samtalet ringer bara när SMS:et eller mejlet i samma utskick har gått iväg (annars `suppressed`, "Inget SMS eller mejl gick iväg – samtalet ringdes inte"). Stoppas eller misslyckas SMS:et eller mejlet och inget annat skriftligt utskick gick, får samordnaren en uppgift att ringa deltagaren (`participantSendStopped`, jobbets payload har tid och plats). Kanalvalet (`notifyParticipant`) räknar redan e-post som spärrlistan stoppar och nummer som inte går att tolka som "ingen kanal".

## Mallar

### Layouten – samma för alla mejl (`src/server/notify/render.ts`, beslut 2026-10-02)
Förebilden är kodmejlet som granskades med användaren 2026-10-02. Notiserna och inloggningskoden har samma ram:
- Ljusgrå bakgrund (`#D1D3D3`) och ett vitt kort (högst 560 px brett) med en 4 px röd linje överst (`#FF0C01`).
- Ordmärket "Miljonbemanning" med röd punkt och "MILJONMATCH" under.
- Rubrik i 24 px (notiserna: ämnesraden, kodmejlet: "Här är din inloggningskod"), brödtext 16 px antracit på vitt.
- Knappen till portalen eller appen: antracit med vit text, 48 px hög, och länken som text under ("Fungerar inte knappen? Skriv in adressen i webbläsaren:"). Kodmejlet har ingen knapp och ingen länk.
- Antracit fot: "Miljonbemanning AB." och "Det här mejlet skickades automatiskt från Miljonmatch." följt av "Det går inte att svara på det." – eller, när `MM_EMAIL_REPLY_TO` är satt, "Svar går till avrop@miljonbemanning.se.". Notiserna har dessutom raden "Skriv inte personnummer eller andra personuppgifter i e-post. Använd ärendenumret."
- Testmiljön: överst i kortet raden om omdirigeringen (om `MM_EMAIL_REDIRECT_TO` används) och den blå banderollen "TESTMILJÖ – påhittade testdata. Mejlet går bara till testarna."; ämnesraden börjar med `[Testmiljö]`.
- Alltid HTML **och** ren text (multipart), förtext (preheader), `lang="sv"`, `role="presentation"` på layouttabellerna. Inga bilder, inga externa typsnitt (Montserrat om det finns, annars Arial), inga spårningspixlar. Bara MB:s färger – blå bara som yta eller kantlinje, aldrig som text.
- Förtexten för notiserna är första stycket, högst 110 tecken: längre text klipps efter sista hela meningen (om den räcker till minst halva längden), annars efter sista hela ordet med " …" – aldrig mitt i ett ord eller en adress (`preheaderOf`).
- Ärendenummer (BOT-27-0049) bryts aldrig över två rader.
- Får plats utan vågrät rullning från 320 px bredd (kodens ruta: 40 px kod med 8 px spärrning). `tests/e2e/mejl.spec.ts` kontrollerar 320, 360, 380 och 700 px och att knappen är minst 44 px hög.
- Outlook för Windows (Word-motorn) stöder inte `max-width` eller utfyllnad på länkar: kortet ligger i en villkorad tabell med fast bredd 560 px (`<!--[if mso]>`), och knappens cell får samma utfyllnad med `mso-padding-alt` – så knappen blir 48 px hög även där (där är bara texten klickbar). Inte provat i Outlook – byggt efter hur Word-motorn är dokumenterad.

### Notiserna (`templates.ts`)
- Knappen: Miljonbemannings personal (domänerna i `MM_STAFF_EMAIL_DOMAINS`) → `MM_APP_URL/`, alla andra → `MM_APP_URL/portal`. Deltagaren får ingen länk. Utan `MM_APP_URL` blir det ingen knapp.
- **Beslut 2026-10-07:** inga mejl till kommunens chef (rollen finns inte längre), och inget mejl när beställarrapporten lämnas – avtalsansvarig lämnar den till kommunen utanför Miljonmatch och registrerar det. Inget mejl innehåller belopp, priser eller ordervärden (`src/server/notify/notify.test.ts` kontrollerar hanterarnas riktiga utskick). Ett självregistrerat konto får bara inloggningskoden.
- Ämnesraderna kommer från prototypens mallkatalog och innehåller högst ärendenumret:

| Mall | Ämnesrad |
|---|---|
| `ordererkannande` | Vi har tagit emot er beställning – {ärendenummer} |
| `generisk_mottagningsbekraftelse` | Vi har tagit emot ditt mejl · portalvarianten: Vi har tagit emot er beställning – **skickas inte sedan 2026-10-07** (skyddade personuppgifter är borttagna ur appen) |
| `orderbekraftelse` | Orderbekräftelse – {ärendenummer} |
| `ny_rapport` | Ny rapport i portalen – månads- och slutrapporten. **Inte för veckorapporten om närvaro** sedan Karims beslut 2026-11-11 (avtalets `reportDelivery.weeklyAttendanceEmail`; saknas värdet skickas inget mejl) – handläggaren ser den som ny i portalen |
| `nytt_meddelande` | Nytt meddelande om {ärendenummer} |
| `tilldelning_coach` | Nytt ärende i Miljonmatch |
| `avbojt` | Besked om beställning {ärendenummer} |
| `coachbyte` | Ny huvudcoach för {ärendenummer} |
| `beslut_behovs` | Ärende {ärendenummer} behöver ert beslut |
| `atgardsplan_godkannande` | Åtgärdsplan väntar på ert godkännande – **används inte sedan 2026-10-07** (kommunens chef finns inte i portalen; avtalsansvarig registrerar godkännandet) |
| `atgardsplan_godkand` | Åtgärdsplan godkänd – **används inte sedan 2026-10-07** |
| `paminnelse_progression` | Påminnelse från Miljonmatch |
| `eskalering_chef` | Eskalering i Miljonmatch |
| `inbjudan_kommun` | Inbjudan till Miljonbemannings portal |
| `inbjudan_personal` | Du har fått ett konto i Miljonmatch – Lägg till kollega (beslut 2026-10-08): texten har inga personuppgifter, knappen går till appens adress (`loginLink`, personalens domän) |
| `kallelse` | Kallelse till första möte |
| `aktivitetsinbjudan` | Inbjudan till aktivitet hos Miljonbemanning (beslut 2026-10-09) |
| `aktivitet_andrad` | Ändrad aktivitet hos Miljonbemanning (spår G – e-post och SMS, ingen utringning). Också när ett eget tillfälle får ny tid med Ändra tid (`arenden.activityMove`) och när ett tillfälle i en återkommande aktivitet flyttas med seriens meddelande påslaget (Karims beslut 2026-11-11) |
| `aktivitet_installd` | Inställd aktivitet hos Miljonbemanning (spår G – e-post och SMS, ingen utringning) |
| `rostlank` | Spela in ett meddelande till din coach |
| `puls_kampanj` | Vad tycker du om Miljonbemanning? – Puls & kvalitetsmätningen (Karims beslut 2026-11-25): bara e-post till deltagaren, knappen "Svara på frågorna" (länken ur texten), ingen svarsadress utom `MM_EMAIL_PARTICIPANT_REPLY_TO`, inget ärendenummer |
| `puls_paminnelse` | Påminnelse: Vad tycker du om Miljonbemanning? – samma text och länk som `puls_kampanj` |
| `inloggningskod` | Din inloggningskod till Miljonmatch (skickas direkt, inte via kön – nästa avsnitt) |
| okänd mall eller saknat ärende | Meddelande från Miljonmatch |

**Deltagarens inspelningslänk (`rostlank`):** skickas via deltagarens föredragna kontaktväg och aldrig vid skyddade personuppgifter (hanteraren `rost.linkSend`). Texten innehåller bara länken – inget namn och inget ärendenummer. Hanteraren skriver sökvägen `/rost/<token>`; `queueMessage` gör den till en fullständig adress med `MM_APP_URL` (`https://www.miljonmatch.se/rost/<token>`). Token är behörigheten och sparas **aldrig** i `outbound_messages.body` – där står `…/rost/•••••` (`src/core/link-tokens.ts`, samma i minnesläget). Ett mejl som ska skickas har hela texten i jobbets `payload.body` tills utskicket är avgjort (skickat, stoppat eller misslyckat); då tas den bort. Mottagaren i utskicksloggen är `deltagare (SMS)`/`deltagare (e-post)`; adressen eller numret slås upp via ärendet när utskicket skickas (sedan 2026-10-09). SMS går när 46elks är kopplat.

### Inloggningskoden – appen skickar den själv (`src/server/auth/code-mail.ts`, beslut 2026-10-02)
Tidigare bad servern Supabase Auth skicka koden (`signInWithOtp`). Supabase använde då sin egen mall, som måste klistras in för hand – i testmiljön kom Supabases engelska standardmall med en länk i stället för koden, länken pekade på localhost och Microsofts länkskanner förbrukade den. Nu:
1. `POST /api/auth/code` svarar alltid likadant. Efter svaret (`after()`) prövas spärrarna (`eligibleForCode`: aktiv profil med roll, tillåten domän och – i testmiljön – adressen i `MM_EMAIL_ALLOWLIST`). En ny adress på avtalets kommundomän utan profil (självregistrering, beslut 2026-10-07 – `codeTarget` i `src/server/auth/service.ts`) får också en kod – högst 20 nya adresser per timme i hela appen och högst 3 per IP (unika adresser, hashade i `login_attempts`; plusadresser får ingen kod); profilen skapas först när koden verifierats. Hastighetsbegränsningen (5 koder per adress och 20 per IP på 15 minuter) är oförändrad. Dessutom finns ett **tak för hela appen: högst 30 kodmejl per timme**, oavsett adress och IP (`CODE_MAILS_PER_HOUR` i `src/server/auth/rate-limit.ts`). Supabase Auth har ingen spärr på `generateLink` och skickar inget mejl, så Supabases gräns för e-post (30 per timme) gäller inte längre – appens spärrar är de enda. Taket hindrar att någon som känner till många behöriga adresser tömmer Resend-kontots kvot (som notiserna delar) eller håller många giltiga koder i omlopp.
2. Servern ber Supabase Auth ta fram koden: `auth.admin.generateLink({ type: "magiclink", email })` med service role. Supabase skickar då **inget** mejl. Koden står i `properties.email_otp`; länken (`action_link`, `hashed_token`) används aldrig och skickas aldrig.
3. Mejlet skickas **direkt** med Resend (`RESEND_API_KEY`, avsändare `MM_EMAIL_FROM`, Idempotency-Key = radens id, ingen svarsadress – ett svar skulle citera koden). Det går bara till den som loggar in – aldrig omdirigerat med `MM_EMAIL_REDIRECT_TO`.
4. **Varför inte via kön:** kön sparar texten i `outbound_messages` och jobbets payload tills mejlet skickats. Koden sparas aldrig i appens databas, i jobbkön, i loggar eller i revisionsloggen – inte heller en kort stund. Den finns bara i mottagarens brevlåda och i Resends sändlogg: Resend sparar varje skickat mejl och visar det under *Emails*, så den som har åtkomst till Resends instrumentpanel kan se giltiga koder. Bara administratörer får ha åtkomst till Resend-kontot (`docs/DRIFT.md` avsnitt 4.1).
5. Spårbarhet och taket: raden i `outbound_messages` (mallen `inloggningskod`, mottagaren, ämnet) skrivs **innan** koden tas fram, med status `queued` och texten "Inloggningskod skickas (••••••) …". Sedan räknas raderna den senaste timmen (`queued`, `sent` och `failed`). Är de fler än taket blir raden `suppressed` ("Ingen inloggningskod skickades – taket för hela appen är nått.", orsaken "Taket är nått: högst 30 inloggningskoder per timme för hela appen") och ingen kod tas fram. Samtidiga anrop ser varandras rader, så taket kan aldrig passeras (vid många samtidiga anrop precis vid taket kan något stoppas fast taket inte är helt fullt). Annars blir raden `sent` – "Inloggningskod skickad (••••••). Koden sparas aldrig." – eller `failed` ("Inloggningskoden kunde inte skickas (••••••) …"). Går raden inte att skriva skickas ingen kod (taket kan då inte kontrolleras). Adminvyns utskickslogg visar den som "Inloggningskod". Ingen rad skrivs när spärren stoppar adressen eller kontot i Supabase Auth inte kunde skapas (då skickas ingen kod, och det som skrevs i fältet sparas inte).
6. Fel: `failed` med orsak – "Supabase Auth gav ingen kod (felkod)", "Supabase Auth gav en kod med fel format (Email OTP Length ska vara 6)", "E-post är inte konfigurerad (…)", "Resend svarade 422 (validation_error)" eller "Resend kunde inte nås …". Vercels logg har bara steg och felkoder (`inloggning skapa-konto …`, `inloggning skapa-kod …`, `inloggning skicka-kod resend`, `inloggning skicka-kod tak`, `inloggning utskickslogg …`). Inga nya försök – användaren ber om en ny kod.
7. Koden prövas som tidigare med `verifyOtp({ email, token, type: "email" })` (högst 5 försök per kod). Supabase Auth godtar koden från `generateLink` med typen `email`: den kontrollerar både bekräftelse- och återställningstoken (magic link) för adressen.

Mejlet: rubriken "Här är din inloggningskod", koden stort (40 px, monospace, bred spärrning) i en ljusgrå ruta, "Gäller i 10 minuter och kan användas en gång." (`CODE_VALID_MINUTES` i `src/server/auth/email.ts` – samma som *Email OTP Expiration* i Supabase Auth), "Har du inte bett om en kod? Då kan du strunta i det här mejlet. Ingen kan logga in utan koden." och en trygghetsruta med blå kantlinje: "Lämna aldrig ut koden till någon annan …". Ingen länk. Förtexten är "Din kod är … Den gäller i 10 minuter."

**Reserv:** `supabase/templates/otp.html` är samma mejl som Supabase-mall (`{{ .Token }}` i stället för koden). Den genereras från appens kodmejl (`npx tsx scripts/email/generate-otp-template.ts`, testet kontrollerar att de är lika) och används bara om någon återgår till att låta Supabase Auth skicka koden (*Authentication → Emails → Templates → Magic link* och *Confirm signup*, ämne `Din inloggningskod till Miljonmatch`, `docs/DRIFT.md` avsnitt 2.1).

## Miljövariabler

| Namn | Hemlig | Förklaring |
|---|---|---|
| `RESEND_API_KEY` | **ja** | Resends API-nyckel med bara sändrätt för domänen – för notiserna **och inloggningskoderna**. Saknas den (eller `MM_EMAIL_FROM`) står notiserna kvar i kön och jobbet försöker igen, och inga inloggningskoder skickas (`failed`, "E-post är inte konfigurerad") |
| `MM_EMAIL_FROM` | | Avsändare: `Miljonmatch <notis@miljonmatch.se>` (beslut 2026-10-01). Domänen måste vara verifierad i Resend |
| `MM_APP_URL` | | Appens adress utan `/` på slutet – knappen i mejlen |
| `MM_EMAIL_ALLOWLIST` | | Testmiljön: testarnas hela adresser som får mejl och inloggningskoder, kommatecken emellan – aldrig `@miljonbemanning.se` (avsnittet Spärren för mottagare och `docs/DRIFT.md` avsnitt 11.1). Tom i produktion |
| `MM_EMAIL_REDIRECT_TO` | | Bara testmiljön: testarens adress som får mejlen till testpersoner (måste finnas i `MM_EMAIL_ALLOWLIST`). Ignoreras i produktion |
| `MM_EMAIL_REPLY_TO` | | Svarsadress för notiserna (foten säger då vart svar går). Produktion: `avrop@miljonbemanning.se`. Tom i testmiljön. Kodmejlet har aldrig någon svarsadress |
| `MM_STAFF_EMAIL_DOMAINS` | | Personalens domäner (länk till appen i stället för portalen). Standard `miljonbemanning.se` |
| `MM_JOBS_SECRET` | **ja** | Nyckeln för `/api/jobs/run`, minst 16 tecken. Skapa med `openssl rand -base64 32`. Samma värde läggs i Supabase Vault (nedan) |

## Resend

Konto, domän och DNS: se `docs/DRIFT.md` avsnitt 2. Dessutom:
- *Domains → miljonmatch.se → Configuration*: stäng av **Click tracking** och **Open tracking**. Spårning skriver om länkarna och lägger in en pixel – det är ett analysverktyg och ska inte användas (CLAUDE.md).
- API-nyckeln för appen: *Sending access*, bara domänen `miljonmatch.se`.
- Resend hanterar mottagarnas e-postadresser (personuppgifter om kommunens och Miljonbemannings personal). Teckna Resends personuppgiftsbiträdesavtal (DPA) innan produktion.
- Resend sparar varje skickat mejl och visar det under *Emails* – även inloggningskoderna i klartext. Bara administratörer (med MFA) får ha åtkomst till Resend-kontot (`docs/DRIFT.md` avsnitt 4.1).
- Varje mejl skickas med huvudet `Idempotency-Key` = utskickets id. Ett nytt försök med samma utskick inom 24 timmar blir aldrig ett andra mejl.
- Appen pausar 0,5 sekunder mellan mejlen för att hålla sig under Resends gräns för anrop per sekund. Svar 429 (för många anrop eller kvoten slut) försöks igen senare.

## Bakgrundsjobb

- Tabellen `jobs` (supabase/migrations/0009). `mm.claim_jobs(n)` hämtar jobb med `FOR UPDATE SKIP LOCKED`, sätter status `running`, ökar `attempts` och sätter `started_at`. Två körningar tar aldrig samma jobb. Ett jobb som fastnat i `running` i mer än fem minuter (avbruten körning, t.ex. vid funktionens tidsgräns `maxDuration` 60 s) hämtas igen och tar upp arbetet på nytt. Avbröts även sista försöket ges jobbet upp (`failed`, "Jobbet avbröts innan det blev klart (serverns tidsgräns) – inga fler försök") – inget jobb blir kvar i `running`.
- Lyckat jobb → `done`. Fel som är värda att försöka igen (nätverk, 429, 5xx, saknad konfiguration) → `queued` igen efter 1, 5, 15 och 60 minuter. Efter fem försök, eller vid fel som inte hjälper att försöka igen (t.ex. 422), → `failed`. Felorsaken sparas i `last_error` (och för utskick i `outbound_messages.status_reason`) – bara fasta texter, aldrig Resends feltext eller adresser.
- Jobben är idempotenta: `send_message` skickar bara utskick med status `queued`.
- `POST /api/jobs/run` (skyddad med `Authorization: Bearer <MM_JOBS_SECRET>`) kör högst 20 jobb (`?limit=` 1–50) och slutar hämta nya efter cirka 20 sekunder. Svaret innehåller bara antal:
  ```json
  { "ok": true, "claimed": 2, "done": 2, "retried": 0, "failed": 0, "errors": 0, "outcomes": { "send_message:sent": 1, "send_message:suppressed": 1 } }
  ```
  Svarskoder: 401 fel nyckel · 503 `MM_JOBS_SECRET` saknas · 404 minnesläget.
- Tiden är appens tid: testtid i testmiljön (`app_settings`), riktig Stockholmstid i produktion.
- **Mejlinläsningen från avrop@** (`inbox_import`, beslut 4c 2026-10-08): läggs före varje jobbkörning med ett id per tvåminutersperiod (`job-inbox_import-2027-02-01T09:12`), hämtar olästa mejl i brevlådans Inkorg via Microsoft Graph, tolkar dem (`src/features/inkorg/parse.ts`), sparar dem i `inbound_emails` (idempotent på Message-ID), skapar ärende och ordererkännande när avropet går att tolka, sparar bilagorna och flyttar mejlet till mappen Inläst. Saknas inställningarna (`docs/DRIFT.md` avsnitt 12) gör jobbet ingenting (utfallet `inbox_import:not_configured`) och integrationsraden `graph` säger "inte kopplad". Läget (senaste körning, senaste fel, antal) står i `integrations.config` och visas på `/admin/integrationer`.

- **Puls & kvalitetsmätningen** (`pulse_campaign`, Karims beslut 2026-11-25, `src/features/puls/campaign.ts`, `src/server/jobs/pulse-campaign.ts`): läggs före varje jobbkörning bara när ett utskick i avtalet (`contracts.config.pulse.campaigns`) får skicka – från `sendAt` dag `sendOn` till och med `validThrough` 23.59, vardagar 08–20 som inte är helgdagar – och inget `pulse_campaign`-jobb står i kön eller körs; id per tiominutersperiod (`job-pulse_campaign-2026-12-14T09:0`). En länk per ärende och utskick (`pi-<nyckel>-<ärende>`), mejlen med bestämda id:n (`out-<länk>-invite`, `-reminder`, 23505 = redan i kön), högst 150 mejl per körning och sedan ett fortsättningsjobb (`…-1`). Mejl som spärrlistan stoppade läggs i kön igen nästa tiominutersperiod, misslyckade högst en gång om dagen. Påminnelsen (`-reminder`) går till länkar vars första mejl är skickat och som inte är besvarade, i öppna ärenden – tidigast `remindOn` och lika många dagar efter det första mejlet som mellan `sendOn` och `remindOn` (`reminderDueAt`), medan länken gäller. Utan `MM_APP_URL` misslyckas jobbet med orsaken och ingenting läggs i kön. Utfallet: `pulse_campaign:mails:81` (bara antal). Revisionsloggen: `pulse.campaign_sent` med nyckeln och antalen.

Kör jobben för hand (t.ex. för att testa):
```
curl -X POST -H "Authorization: Bearer $MM_JOBS_SECRET" https://www.miljonmatch.se/api/jobs/run
```

## Schemaläggning: pg_cron + pg_net i Supabase

Vercels gratisnivå (Hobby) kan bara köra cron en gång per dygn. Därför anropar databasen `/api/jobs/run` varje minut med `pg_cron` och `pg_net`. Anropet innehåller inga personuppgifter – bara nyckeln. Allt arbete görs i appen på Vercel (arn1).

Gör så här i *SQL Editor* i Supabase (testmiljön). Hemligheterna skrivs bara in i Supabase – aldrig i repot eller i chatten.

**1. Slå på tilläggen** (*Database → Extensions*: `pg_cron` och `pg_net`), eller:
```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;
```

**2. Spara adressen och nyckeln i Vault** (byt ut värdena):
```sql
select vault.create_secret('https://www.miljonmatch.se', 'mm_app_url', 'Appens adress för /api/jobs/run');
select vault.create_secret('<samma värde som MM_JOBS_SECRET i Vercel>', 'mm_jobs_secret', 'Nyckel för /api/jobs/run');
```

**3. Schemalägg anropet varje minut:**
```sql
select cron.schedule(
  'mm-jobs-run',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'mm_app_url') || '/api/jobs/run',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'mm_jobs_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  ) as request_id;
  $$
);
```

**4. Rensa körhistoriken** (pg_cron sparar en rad per körning, 1 440 per dygn):
```sql
select cron.schedule(
  'mm-cron-cleanup',
  '17 3 * * *',
  $$ delete from cron.job_run_details where end_time < now() - interval '7 days' $$
);
```

**5. Kontrollera** efter ett par minuter:
```sql
-- Körningarna i databasen
select status, return_message, start_time from cron.job_run_details
where jobid = (select jobid from cron.job where jobname = 'mm-jobs-run') order by start_time desc limit 5;
-- Svaren från appen (sparas i 6 timmar): status_code ska vara 200
select status_code, timed_out, error_msg, created from net._http_response order by created desc limit 5;
```

**Byta adress** (t.ex. när produktionen tar över `miljonmatch.se` och testmiljön flyttar till `test.miljonmatch.se`, SPEC §11):
```sql
select vault.update_secret((select id from vault.secrets where name = 'mm_app_url'), 'https://test.miljonmatch.se');
```
Byta nyckel: `vault.update_secret` för `mm_jobs_secret` och samma värde i Vercel (`MM_JOBS_SECRET`), sedan *Redeploy*.

**Stänga av:** `select cron.unschedule('mm-jobs-run');`

Att tänka på:
- pg_cron räknar i UTC. Det spelar ingen roll här – anropet sker varje minut och appen avgör själv vad klockan är (testtid eller Stockholmstid).
- Adressen måste vara Vercels produktionsadress eller den egna domänen. Förhandsversioner (Preview) skyddas av Vercel Authentication och svarar 401 till databasen.
- Produktion får ett eget schema i sitt eget Supabase-projekt, med produktionens adress och en egen nyckel.

## Jobb som kommer senare

(Mejlinläsningen från avrop@ finns sedan 2026-10-08 – se Bakgrundsjobb ovan.)

Alla körs av samma anrop varje minut. Appen lägger jobben när appens klocka passerar tiden (testtiden i testmiljön), med ett id per period (t.ex. `weekly_report:2027-W05`) så att de aldrig körs två gånger. Tider och regler läses från avtalskonfigurationen och de interna reglerna – de hårdkodas inte.

| Jobb | När | Vad |
|---|---|---|
| Påminnelse om närvaro | Måndag 08.00 (föregående vecka) och fredag (innevarande vecka) | Coacher som inte registrerat all närvaro får en påminnelse |
| Eskalering av närvaro | Måndag 10.00 | Förfallotiden för registrering (`veckorapport_registrering`) – samordnaren får en flagga |
| Veckorapport | Måndag 16.00 | Publicera veckorapporterna till kommunen (`veckorapport_publicering`). Inget mejl "Ny rapport" sedan 2026-11-11 (`reportDelivery.weeklyAttendanceEmail`) |
| Progressionsbevakning | Enligt interna regler (`reminderSchedule`, i dag måndag 08.00) | Påminnelse till coachen (`paminnelse_progression`), eskalering till chef efter två veckor i rad (`eskalering_chef`) |
| Mötespåminnelse | Dagen före kl. 18.00 | SMS – när 46elks är kopplat (jobbet finns inte ännu). Den äldre pulslänken (SMS vecka 2 och vid avslut) skickas inte – Puls & kvalitetsmätningen går med e-post i utskick (`pulse_campaign`, ovan) |
| Gallring | Varje natt | Ljud (senast 24 timmar), råtranskript (30 dagar), gamla `login_attempts`, avslutade jobb, utskickslogg enligt gallringsreglerna |

## Kontrollera utskicken

```sql
-- Senaste utskicken (status och orsak)
select created_at, channel, template, status, status_reason, sent_at from outbound_messages order by created_at desc limit 20;
-- Jobben
select kind, status, attempts, run_after, last_error from jobs order by created_at desc limit 20;
```
I Resend: *Emails* visar varje mejl som skickats och om det levererats – även inloggningskoderna i klartext (bara administratörer, öppna inte kodmejlen i onödan).

## Felsökning

| Problem | Kontrollera |
|---|---|
| Inga mejl alls, utskicken står som `queued` | `RESEND_API_KEY` och `MM_EMAIL_FROM` i Vercel, `jobs.last_error`, att pg_cron-jobbet körs (`net._http_response`) |
| Status `suppressed` med "finns inte i MM_EMAIL_ALLOWLIST" | Så ska det vara i testmiljön för alla utom testarna |
| `failed` med "Resend svarade 403 (validation_error)" | Domänen i `MM_EMAIL_FROM` är inte verifierad i Resend |
| `failed` med "Resend svarade 401 …" | Fel eller spärrad API-nyckel |
| `net._http_response` visar 401 | Nyckeln i Vault och `MM_JOBS_SECRET` i Vercel är olika – eller adressen pekar på en skyddad förhandsversion |
| `net._http_response` visar 503 | `MM_JOBS_SECRET` saknas i Vercel eller är kortare än 16 tecken |
| Mejlet hamnar i skräpposten | SPF (CNAME `send` → Resend) och DKIM (`resend._domainkey`) för miljonmatch.se – Resend → *Domains* ska visa *Verified* (`docs/DRIFT.md` avsnitt 4.2) – och DMARC-posten `_dmarc.miljonmatch.se` hos one.com |

## Kod

| Del | Fil |
|---|---|
| Lägga i kön (`ctx.notify`) och köra direkt med `after()` | `src/server/notify/index.ts`, `queue.ts` |
| Spärrar och personnummerkontroll | `src/server/notify/decision.ts`, `personnummer.ts` |
| Mallen (layouten för alla mejl) och ämnesraderna | `src/server/notify/render.ts`, `templates.ts` |
| Inloggningskoden (generateLink + Resend, utan kön) | `src/server/auth/code-mail.ts`, `service.ts` · reservmallen `supabase/templates/otp.html` (`scripts/email/generate-otp-template.ts`) |
| Resend | `src/server/notify/resend.ts` |
| Sändningen (jobbet `send_message`) | `src/server/notify/sender.ts` |
| Jobbkörningen, försök och väntetider | `src/server/jobs/runner.ts`, `registry.ts`, `store.ts`, `live.ts` |
| `POST /api/jobs/run` | `src/app/api/jobs/run/route.ts`, `src/server/jobs/auth.ts` |
| Tester | `src/server/notify/notify.test.ts`, `src/server/auth/code-mail.test.ts`, `src/server/jobs/jobs.test.ts`, `src/server/jobs/db.test.ts` (mot migrationerna i PGlite) |
