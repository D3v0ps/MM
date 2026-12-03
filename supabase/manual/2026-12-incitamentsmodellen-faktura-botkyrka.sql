-- Incitamentsmodellen i faktureringen i Botkyrkaavtalet (Karims beslut 2026-12-03, SPEC §7.15 och §7.17).
--
-- "Nej vi ska fakturera progressionen också. Precis som den är i incitamentsmodellen.", "När anspråket skickas", "Dem ska gå iväg i
-- samma faktura" och "Kartläggning + en månadsbedömning". Karims beslut 2026-12-02: "Bransch kännedom saknas från aktivitet men finns
-- i progression, dem ska spegla varandra." Samordnarens standard för SPEC §13 fråga 43 (öppen för Karim): ett steg 2 från en händelse
-- kräver händelsens aktivitet i en godkänd mötesrapport.
--
-- KÖRS EN GÅNG FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen ändrar avtalskonfigurationen (data), inte schemat.
--
-- Ordning (docs/DRIFT.md, "Incitamentsmodellen i faktureringen"):
--   1. Migration 0056 (supabase/migrations/0056_incitamentsmodellen_faktura.sql) är applicerad – annars nekar databasen bonusraderna
--      på månadens faktura. Filen vägrar utan den.
--   2. Koden med Karims beslut 2026-12-03 är driftsatt. ALDRIG före koden: bonusavsnittet valideras strikt (zod), så den äldre koden
--      underkänner hela avtalskonfigurationen med de nya nycklarna och aktivitetstyperna Branschkännedom och Teknisk kompetensutveckling.
--   3. Den här filen. Tills den har körts fakturerar produktionen som förut (egen bonusfaktura när kommunen godkänt).
--   Oktobers och novembers fakturor, som Karim fakturerade för hand, registreras av ekonomen som manuellt fakturerade i appen
--   (Fakturering → månaden → Markera som manuellt fakturerad, docs/DRIFT.md). Ordningen mot den här filen beror på Karims lista:
--   har listan med de bonussteg som skickades till kommunen i månaden registreras fakturan EFTER filen (stegen fryses då med veckorna
--   och faktureras aldrig igen); har listan bara veckorna registreras fakturan FÖRE filen (stegen hamnar då på en tilläggsfaktura för
--   månaden). Registreringen fryser appens rader – jämför dem med Karims lista först.
--
-- Vad filen gör, i en transaktion (bonus-avsnittet i avtalet med avtalsnummer 332026110):
--   - Vägrar (ingenting ändras) om migration 0056 inte är applicerad, om det inte finns exakt ett avtal med avtalsnumret, om avtalet
--     saknar ett påslaget bonusavsnitt (2026-11-bonus-botkyrka.sql först), om någon av nycklarna nedan redan har andra värden än de
--     väntade (någon har ändrat dem) – fråga Karim – eller om en bonusfaktura är godkänd men inte skapad (skapa den eller markera
--     den som manuellt fakturerad på Fakturering → Bonusfakturor först: efter filen har den inga rader och kan inte skapas).
--   - invoiceOn = "submitted" (faktureras när anspråket skickas) och separateInvoice = false (på månadens faktura).
--   - step1Evidence = { intakeApproved: true, minApprovedMonthly: 1 } (kartläggningen och en månadsbedömning).
--   - stepItemActivities: Karims koppling med branschintroduktion → Branschkännedom och teknisk kompetens → Teknisk
--     kompetensutveckling eller Yrkesförberedande träning. Tillåtet före: ingen koppling, kopplingen från 2026-12-02
--     (2026-12-aktiviteter-progression-botkyrka.sql) eller den nya.
--   - eventActivities: praktik → Praktik/APL, validering → Vägledning om studier och validering, yrkesbevis → Yrkesspecifika moment,
--     intervju → Intervjuträning eller Matchning mot arbetsgivare.
--   - Skriver en rad i revisionsloggen (contract.config_updated) när något ändras – bara avsnittet, nycklarna och beslutets datum, inga
--     belopp och inga personuppgifter. Loggradens id har körningens tid, så att varje verklig ändring loggas.
-- Filen tål att köras igen: en andra körning ändrar ingenting och skriver ingen ny rad i revisionsloggen.
--
-- Följder: anspråk som är skickade eller godkända och inte står på en skapad faktura (månadens faktura eller en bonusfaktura) faktureras
-- på månadens faktura för den månad de skickades – en månad som redan är fakturerad får en tilläggsfaktura. Ett fakturerat anspråk som
-- avslås eller återtas krediteras på nästa faktura. Inga anspråk, fakturor eller fakturarader ändras av filen.
--
-- Återställning (före en återställning av koden – docs/DRIFT.md), i en egen transaktion. Den äldre koden känner inte nycklarna och
-- inte aktivitetstyperna Branschkännedom och Teknisk kompetensutveckling, så kopplingen sätts tillbaka till den från 2026-12-02
-- (skriven här – aktivitetsfilen skriver sedan 2026-12-03 den nya):
--   update public.contracts set config = jsonb_set(jsonb_set(
--       config #- '{bonus,invoiceOn}' #- '{bonus,step1Evidence}' #- '{bonus,eventActivities}', '{bonus,separateInvoice}', 'true'),
--       '{bonus,stepItemActivities}', '{"individuell_plan": ["Kartläggning och individuell planering"],
--         "ansokningshandlingar": ["CV och ansökningar"], "branschintroduktion": ["Yrkesförberedande träning"],
--         "arbetsgivarnara": ["Studiebesök och arbetsplatsbesök", "Matchning mot arbetsgivare"], "praktik": ["Praktik/APL"],
--         "validering": ["Vägledning om studier och validering"], "utbildning": ["Vägledning om studier och validering"],
--         "jobbspar": ["Vägledning om studier och validering"], "branschintyg": ["Yrkesspecifika moment"],
--         "arbetsintervju": ["Intervjuträning", "Matchning mot arbetsgivare"], "teknisk_kompetens": ["Yrkesförberedande träning"]}'::jsonb)
--    where contract_number = '332026110';
--   Fanns ingen koppling före filen (ingen rad 'log-aktiviteter-2026-12-02-%' i revisionsloggen) tas den bort i stället:
--   config #- '{bonus,stepItemActivities}'. Mötesrapporter med Branschkännedom eller Teknisk kompetensutveckling ikryssade står kvar –
--   den äldre koden visar dem som de är men räknar dem inte. Fakturarader som redan är skapade ändras aldrig.
--
-- Kontroll efteråt:
--   select config->'bonus'->>'invoiceOn', config->'bonus'->>'separateInvoice', config->'bonus'->'step1Evidence',
--          config->'bonus'->'stepItemActivities'->'branschintroduktion', config->'bonus'->'eventActivities'
--     from public.contracts where contract_number = '332026110';      -- submitted, false, {intake…, 1}, ["Branschkännedom"], fyra händelser
--   select action, details from public.audit_log where id like 'log-incitament-2026-12-03-%' order by occurred_at desc;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create temporary table incitament_target on commit drop as
select
  '{
    "individuell_plan": ["Kartläggning och individuell planering"],
    "ansokningshandlingar": ["CV och ansökningar"],
    "branschintroduktion": ["Branschkännedom"],
    "arbetsgivarnara": ["Studiebesök och arbetsplatsbesök", "Matchning mot arbetsgivare"],
    "praktik": ["Praktik/APL"],
    "validering": ["Vägledning om studier och validering"],
    "utbildning": ["Vägledning om studier och validering"],
    "jobbspar": ["Vägledning om studier och validering"],
    "branschintyg": ["Yrkesspecifika moment"],
    "arbetsintervju": ["Intervjuträning", "Matchning mot arbetsgivare"],
    "teknisk_kompetens": ["Teknisk kompetensutveckling", "Yrkesförberedande träning"]
  }'::jsonb as step_items,
  -- Kopplingen från Karims beslut 2026-12-02 (2026-12-aktiviteter-progression-botkyrka.sql före den här filen).
  '{
    "individuell_plan": ["Kartläggning och individuell planering"],
    "ansokningshandlingar": ["CV och ansökningar"],
    "branschintroduktion": ["Yrkesförberedande träning"],
    "arbetsgivarnara": ["Studiebesök och arbetsplatsbesök", "Matchning mot arbetsgivare"],
    "praktik": ["Praktik/APL"],
    "validering": ["Vägledning om studier och validering"],
    "utbildning": ["Vägledning om studier och validering"],
    "jobbspar": ["Vägledning om studier och validering"],
    "branschintyg": ["Yrkesspecifika moment"],
    "arbetsintervju": ["Intervjuträning", "Matchning mot arbetsgivare"],
    "teknisk_kompetens": ["Yrkesförberedande träning"]
  }'::jsonb as step_items_20261202,
  '{
    "praktik_startad": ["Praktik/APL"],
    "validering_uppnadd": ["Vägledning om studier och validering"],
    "yrkesbevis": ["Yrkesspecifika moment"],
    "intervju_arbetsgivarkontakt": ["Intervjuträning", "Matchning mot arbetsgivare"]
  }'::jsonb as event_activities,
  '{"intakeApproved": true, "minApprovedMonthly": 1}'::jsonb as step1_evidence;

do $$
declare
  t record;
  b jsonb;
begin
  if not exists (
    select 1 from pg_trigger tr where tr.tgname = 'invoice_lines_bonus_check' and pg_get_triggerdef(tr.oid) like '%quantity%'
  ) then
    raise exception 'Migration 0056 (incitamentsmodellen i faktureringen) är inte applicerad – kör den först.';
  end if;
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  select config->'bonus' into b from public.contracts where contract_number = '332026110';
  if b is null or jsonb_typeof(b) <> 'object' or (b->>'enabled') is distinct from 'true' then
    raise exception 'Avtalet 332026110 har inget påslaget bonusavsnitt – kör 2026-11-bonus-botkyrka.sql först.';
  end if;
  select * into t from incitament_target;
  if b ? 'invoiceOn' and b->'invoiceOn' <> '"submitted"'::jsonb then
    raise exception 'bonus.invoiceOn har redan ett annat värde – ingenting ändras. Fråga Karim.';
  end if;
  if b ? 'step1Evidence' and b->'step1Evidence' <> t.step1_evidence then
    raise exception 'bonus.step1Evidence har redan andra värden – ingenting ändras. Fråga Karim.';
  end if;
  if b ? 'stepItemActivities' and b->'stepItemActivities' not in (t.step_items, t.step_items_20261202) then
    raise exception 'Kopplingen mellan punkterna och aktiviteterna har andra värden än Karims – ingenting ändras. Fråga Karim.';
  end if;
  if b ? 'eventActivities' and b->'eventActivities' <> t.event_activities then
    raise exception 'Händelsernas aktiviteter har redan andra värden – ingenting ändras. Fråga Karim.';
  end if;
  if exists (
    select 1 from public.invoice_drafts d join public.contracts k on k.id = d.contract_id
     where k.contract_number = '332026110' and d.kind = 'bonus' and d.status = 'approved'
  ) and (b->'separateInvoice') is distinct from 'false'::jsonb then
    raise exception 'En bonusfaktura är godkänd men inte skapad – skapa den eller markera den som manuellt fakturerad först. Ingenting ändras.';
  end if;
end
$$;

with t as (
  select * from incitament_target
), upd as (
  update public.contracts k
     set config = jsonb_set(k.config, '{bonus}', (k.config->'bonus') || jsonb_build_object(
           'invoiceOn', 'submitted',
           'separateInvoice', false,
           'step1Evidence', t.step1_evidence,
           'stepItemActivities', t.step_items,
           'eventActivities', t.event_activities
         ), true)
    from t
   where k.contract_number = '332026110'
     and (
       k.config->'bonus'->'invoiceOn' is distinct from '"submitted"'::jsonb
       or k.config->'bonus'->'separateInvoice' is distinct from 'false'::jsonb
       or k.config->'bonus'->'step1Evidence' is distinct from t.step1_evidence
       or k.config->'bonus'->'stepItemActivities' is distinct from t.step_items
       or k.config->'bonus'->'eventActivities' is distinct from t.event_activities
     )
  returning k.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-incitament-2026-12-03-config-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object(
         'section', 'bonus', 'keys', jsonb_build_array('invoiceOn', 'separateInvoice', 'step1Evidence', 'stepItemActivities', 'eventActivities'),
         'decision', '2026-12-03'
       )
  from upd
on conflict (id) do nothing;

commit;
