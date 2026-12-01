-- Puls & kvalitetsmätningen i Botkyrkaavtalet (Karims beslut 2026-11-25, SPEC §7.10): skalan 1–6 (nöjd 4–6),
-- decemberutskicket och nöjdhetens etikett.
--
-- KÖRS EN GÅNG FÖR HAND i produktionen – aldrig automatiskt. Ingen migration: filen ändrar avtalskonfigurationen
-- (contracts.config), inte schemat.
--
-- Ordning (docs/DRIFT.md, "Puls & kvalitetsmätning"):
--   1. Koden med Puls & kvalitetsmätningen är driftsatt. FÖRST koden: den äldre koden validerar avsnittet pulse strikt
--      (okända nycklar stoppas) – med de nya nycklarna slutar bland annat självregistreringen att fungera.
--   2. Den här filen, senast fredag 11 december.
--   3. Karim tar bort MM_EMAIL_ALLOWLIST i Vercel före måndag 14 december (och kontrollerar MM_APP_URL).
--
-- Vad filen gör, i en transaktion, i avtalet med avtalsnummer 332026110:
--   - Sätter skalan: pulse.scaleMax = 6 och pulse.satisfiedFrom = 4.
--   - Lägger till utskicket 2026-12 (eller ersätter det, om det redan finns): mejl måndag 14 december 09.00, påminnelse
--     måndag 21 december 09.00, länken gäller till och med söndag 3 januari. Andra utskick i avtalet lämnas orörda.
--   - Sätter nöjdhetens etikett: kpis[nojdhet].label = "Nöjdhet (andel 4–6)".
--   - Vägrar (ingenting ändras) om avtalet inte finns exakt en gång, om avsnittet pulse eller nyckeltalet nojdhet saknas, eller om
--     ett annat utskick i avtalet överlappar 14 december – 3 januari.
--   - Skriver en rad i revisionsloggen (contract.config_updated) – bara avsnittet, nyckeln och beslutet, inga personuppgifter.
-- Filen tål att köras igen: har avtalet redan värdena ändras ingenting och ingen ny rad skrivs i revisionsloggen.
--
-- Kontroll efteråt:
--   select config->'pulse' as pulse, (select k->>'label' from jsonb_array_elements(config->'kpis') k where k->>'key' = 'nojdhet') as label
--     from public.contracts where contract_number = '332026110';
--   select action, entity_id, details from public.audit_log where action = 'contract.config_updated' order by occurred_at desc limit 3;
--
-- Återställning (före en återställning av koden – docs/DRIFT.md): ta bort nycklarna igen, annars stoppar den äldre koden avtalet.
--   update public.contracts set config = config #- '{pulse,scaleMax}' #- '{pulse,satisfiedFrom}' #- '{pulse,campaigns}'
--    where contract_number = '332026110';

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

do $$
declare
  v_contract_number constant text := '332026110';
  v_campaign constant jsonb := '{"key": "2026-12", "sendOn": "2026-12-14", "sendAt": "09:00", "remindOn": "2026-12-21", "validThrough": "2027-01-03"}'::jsonb;
  v_label constant text := 'Nöjdhet (andel 4–6)';
  v_id text;
  v_old jsonb;
  v_pulse jsonb;
  v_campaigns jsonb;
  v_kpis jsonb;
  v_new jsonb;
begin
  if (select count(*) from public.contracts where contract_number = v_contract_number) <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer %.', v_contract_number;
  end if;
  select id, config into v_id, v_old from public.contracts where contract_number = v_contract_number for update;

  v_pulse := v_old -> 'pulse';
  if v_pulse is null or jsonb_typeof(v_pulse) <> 'object' then
    raise exception 'Avtalet saknar avsnittet pulse – ingenting ändras.';
  end if;
  v_kpis := v_old -> 'kpis';
  if v_kpis is null or jsonb_typeof(v_kpis) <> 'array' or not exists (select 1 from jsonb_array_elements(v_kpis) k where k ->> 'key' = 'nojdhet') then
    raise exception 'Avtalet saknar nyckeltalet nojdhet – ingenting ändras.';
  end if;

  -- Ett annat utskick som överlappar 14 december – 3 januari skulle ge deltagarna två länkar samtidigt.
  if exists (
    select 1 from jsonb_array_elements(coalesce(v_pulse -> 'campaigns', '[]'::jsonb)) c
     where c ->> 'key' <> v_campaign ->> 'key'
       and c ->> 'sendOn' <= v_campaign ->> 'validThrough'
       and c ->> 'validThrough' >= v_campaign ->> 'sendOn'
  ) then
    raise exception 'Ett annat utskick i avtalet överlappar 14 december – 3 januari – ingenting ändras.';
  end if;

  -- Utskicken: alla andra som de är, utskicket 2026-12 tillagt eller ersatt, sorterade på första dagen.
  select coalesce(jsonb_agg(c order by c ->> 'sendOn', c ->> 'key'), '[]'::jsonb) into v_campaigns
    from (
      select c from jsonb_array_elements(coalesce(v_pulse -> 'campaigns', '[]'::jsonb)) c where c ->> 'key' <> v_campaign ->> 'key'
      union all
      select v_campaign
    ) x(c);
  v_pulse := v_pulse || jsonb_build_object('scaleMax', 6, 'satisfiedFrom', 4, 'campaigns', v_campaigns);

  -- Nöjdhetens etikett – övriga nyckeltal oförändrade, i samma ordning.
  select jsonb_agg(case when k ->> 'key' = 'nojdhet' then k || jsonb_build_object('label', v_label) else k end order by n) into v_kpis
    from jsonb_array_elements(v_kpis) with ordinality as t(k, n);

  v_new := v_old || jsonb_build_object('pulse', v_pulse, 'kpis', v_kpis);
  if v_new = v_old then
    raise notice 'Avtalet har redan skalan, utskicket 2026-12 och etiketten – ingenting ändras.';
    return;
  end if;

  update public.contracts set config = v_new where id = v_id;
  -- Revisionsloggen: bara avsnittet, utskickets nyckel och beslutet.
  insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
  values ('log-puls-kvalitet-2026-12-' || gen_random_uuid()::text, now(), 'system', 'contract.config_updated', 'contract', v_id, v_id,
          jsonb_build_object('section', 'pulse', 'key', v_campaign ->> 'key', 'decision', '2026-11-25'));
end
$$;

commit;
