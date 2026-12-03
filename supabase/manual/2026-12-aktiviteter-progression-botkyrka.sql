-- Aktiviteter före progressionsersättning i Botkyrkaavtalet (Karims beslut 2026-12-02, SPEC §7.17).
--
-- "All progression ska speglas i aktiviteter, aktiviteter måste vara ikryssat innan det ens är möjligt att begära
-- progressionsersättning." En punkt i steg 1–2 räknas bara när minst en av punktens aktiviteter är ikryssad under Genomförda
-- aktiviteter i en godkänd mötesrapport (src/core/step-activities.ts). Kopplingen mellan punkterna och mötesrapportens aktivitetstyper
-- (bonus.stepItemActivities, Karims godkända koppling – samma som BOTKYRKA_CONFIG i src/core/config.ts) står i avtalskonfigurationen.
--
-- KÖRS EN GÅNG FÖR HAND i produktionen efter Karims ja – aldrig automatiskt. Ingen migration: filen ändrar avtalskonfigurationen
-- (data), inte schemat.
--
-- Ordning (docs/DRIFT.md, "Aktiviteter före progressionsersättning"):
--   1. Koden med regeln är driftsatt. ALDRIG före koden: bonusavsnittet valideras strikt (zod), så den äldre koden underkänner hela
--      avtalskonfigurationen med den nya nyckeln.
--   2. Den här filen. Tills den har körts gäller regeln inte i produktionen (som före beslutet).
--
-- Vad filen gör, i en transaktion:
--   - Vägrar (ingenting ändras) om det inte finns exakt ett avtal med avtalsnummer 332026110, om avtalet saknar bonusavsnittet
--     (2026-11-bonus-botkyrka.sql först) eller om kopplingen redan finns med andra värden (någon har ändrat den) – fråga Karim.
--     Kopplingen från 2026-12-02 (branschintroduktion och teknisk kompetens → Yrkesförberedande träning) är inte andra värden: den
--     uppdateras av 2026-12-incitamentsmodellen-faktura-botkyrka.sql.
--   - Sätter bonus.stepItemActivities till Karims godkända koppling – bara om den saknas. Sedan Karims beslut 2026-12-02 om
--     aktiviteterna som speglar progressionen: branschintroduktion → Branschkännedom, teknisk kompetens → Teknisk kompetensutveckling
--     eller Yrkesförberedande träning (samma som BOTKYRKA_CONFIG). Kräver koden med de två nya aktivitetstyperna.
--   - Skriver en rad i revisionsloggen (contract.config_updated) – bara avsnittet, antalet punkter och beslutets datum. Loggradens id
--     har körningens tid, så att varje verklig ändring loggas.
-- Filen tål att köras igen: en andra körning ändrar ingenting och skriver ingen ny rad i revisionsloggen.
--
-- Följder: förslag till steg 1–2 skapas bara när aktiviteterna är ikryssade (jobbet report_schedule och direkt när en mötesrapport
-- godkänns eller ett delmål markeras uppnått). Förslag som redan finns tas inte bort: saknas aktiviteten står det i granskningen
-- ("Aktiviteten … är inte ikryssad i någon godkänd mötesrapport.") och förslaget kan inte skickas förrän en godkänd mötesrapport har
-- aktiviteten (eller datumet när steget nåddes flyttas till efter den mötesrapporten). Skickade och beslutade anspråk ändras aldrig.
--
-- Återställning (före en återställning av koden – docs/DRIFT.md): ta bort nyckeln först, i en egen transaktion:
--   update public.contracts set config = config #- '{bonus,stepItemActivities}' where contract_number = '332026110';
--
-- Kontroll efteråt:
--   select config->'bonus'->'stepItemActivities' from public.contracts where contract_number = '332026110';   -- elva punkter
--   select action, details from public.audit_log where id like 'log-aktiviteter-2026-12-02-%' order by occurred_at desc;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
declare
  approved constant jsonb := '{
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
  }'::jsonb;
  -- Kopplingen som den här filen satte före Karims beslut om Branschkännedom (2026-12-02).
  earlier constant jsonb := '{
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
  }'::jsonb;
  cur jsonb;
begin
  if (select count(*) from public.contracts where contract_number = '332026110') <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer 332026110.';
  end if;
  if not exists (select 1 from public.contracts where contract_number = '332026110' and config ? 'bonus') then
    raise exception 'Avtalet 332026110 har inget bonusavsnitt – kör 2026-11-bonus-botkyrka.sql först.';
  end if;
  select config->'bonus'->'stepItemActivities' into cur from public.contracts where contract_number = '332026110';
  if cur is not null and cur <> approved and cur <> earlier then
    raise exception 'Kopplingen mellan punkterna och aktiviteterna finns redan med andra värden – ingenting ändras. Fråga Karim.';
  end if;
end
$$;

with upd as (
  update public.contracts k
     set config = jsonb_set(k.config, '{bonus,stepItemActivities}', '{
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
     }'::jsonb, true)
   where k.contract_number = '332026110'
     and k.config ? 'bonus'
     and k.config->'bonus'->'stepItemActivities' is null
  returning k.id
)
insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
select 'log-aktiviteter-2026-12-02-config-' || upd.id || '-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISSUS'), now(), 'system',
       'contract.config_updated', 'contract', upd.id, upd.id,
       jsonb_build_object('section', 'bonus.stepItemActivities', 'items', 11, 'decision', '2026-12-02')
  from upd
on conflict (id) do nothing;

commit;
