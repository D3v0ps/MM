-- Oktobers och novembers fakturor i Botkyrkaavtalet, som Karim skapade för hand i Fortnox (Karims beslut 2026-12-03, I och H3;
-- SPEC beslutsblocket 2026-12-03 och §7.15). Registrerar dem i appen så att veckorna och stegen på dem ALDRIG faktureras igen.
--
-- KÖRS EN GÅNG FÖR HAND i produktionen, aldrig automatiskt. Ingen migration: filen lägger in data (två fakturor med sina rader).
--
-- Ordning (docs/DRIFT.md, "Incitamentsmodellen i faktureringen"):
--   1. Migration 0056 (supabase/migrations/0056_incitamentsmodellen_faktura.sql) är applicerad – kolumnen
--      invoice_drafts.registered_externally och triggern som låter en registrerad faktura debitera ett förslag. Filen vägrar utan den.
--   2. Koden med Karims beslut 2026-12-03 är driftsatt.
--   3. Den här filen – när Karim har gett fakturanumren i Fortnox. FÖRE den manuella filen för avtalskonfigurationen
--      (2026-12-incitamentsmodellen-faktura-botkyrka.sql), så att stegen här aldrig hinner skickas och faktureras en gång till.
--
-- FYLL I HÄR (bara i kopian du kör – skriv aldrig värdena i repot eller i en commit):
--   v_no_okt / v_no_nov  fakturanumren i Fortnox för oktober och november (bara siffror).
--   v_er_referens        Er referens som den står på båda fakturorna i Fortnox: Botkyrkas kontaktperson Magdalena med för- och
--                        efternamn (Karims beslut 2026-12-03, H3 – "Lämna beställar referensen tom, vi ska skriva Magdalena i referens
--                        än så länge"). Ingen beställarreferens på 8–10 siffror: ekonomen ser "Beställarreferens saknas" på fakturorna.
-- Filen vägrar så länge något av de tre värdena inte är ifyllt.
--
-- Vad filen gör, i EN transaktion (avtalet med avtalsnummer 332026110):
--   - Oktober 2026: BOT-26-0007 v. 44 (avtalsområde F) och BOT-26-0008 v. 44 (A) – 2 veckor, 2 646 kr exkl. moms.
--   - November 2026: 26 ärenden, 66 veckor, 95 358 kr exkl. moms (listan nedan), och steg 2 (Stark progression) för BOT-26-0008,
--     0010, 0014, 0016, 0018, 0022 och 0024 – 7 × 3 000 kr. Anspråken slås upp på ärendet och steg 2 (aldrig ett hårdkodat id).
--   - Varje faktura sparas som månadens faktura (id inv-<avtal>-<månad>-avtal, grupp "avtal" – samma id:n som appen; har ekonomen
--     redan ett underlag eller en godkänd faktura för månaden i appen blir den nästa tillägg, avtal-tillagg-2, och underlaget räknas om
--     utan veckorna och stegen här) med registered_externally = true, raderna med appens id:n (<faktura>:<ärende> och
--     <faktura>:<ärende>:steg2), sist status manual med fakturanumret och Er referens. Revisionsloggen får billing.registered_external
--     med id:n och antal – aldrig referensen.
--   - Jämför med appens regel och VÄGRAR (ingenting ändras) vid avvikelse: avtalsområdet som gäller månaden (som areaForMonth – byten
--     av yrkesområde räknas), att varje vecka hör till månaden (torsdagsregeln), inte är pausad, ligger inom insatsen och inte står på en
--     annan skapad faktura, priset ur prislistan för veckan (samma pris hela månaden, inget exempelpris), att anspråket finns en gång,
--     räknas (förslag, skickat eller godkänt) och inte är fakturerat, stegets pris, och summorna ovan. Vägrar också om månaden redan har
--     en skapad, krediterad eller registrerad faktura i appen.
-- Tål att köras igen: en månad som redan är registrerad med samma fakturanummer hoppas över (ingenting ändras, ingen ny loggrad).
--
-- Kontroll efteråt:
--   select id, month, status, manual_invoice_no from public.invoice_drafts where registered_externally and month in ('2026-10', '2026-11') order by month;
--   select d.month, count(*) filter (where l.bonus_claim_id is null) as veckorader, sum(l.quantity) filter (where l.bonus_claim_id is null) as veckor,
--          count(*) filter (where l.bonus_claim_id is not null) as steg, sum(l.quantity * l.unit_price_ore) as ore
--     from public.invoice_lines l join public.invoice_drafts d on d.id = l.invoice_draft_id where d.registered_externally group by d.month order by d.month;
--   -- svarar 2026-10: 2 rader, 2 veckor, 0 steg, 264600 öre; 2026-11: 26 rader, 66 veckor, 7 steg, 11635800 öre.
--
-- Återställning (bara innan något annat har fakturerats för månaderna), i en egen transaktion som postgres:
--   set local session_replication_role = replica;
--   delete from public.invoice_lines where invoice_draft_id in (select id from public.invoice_drafts where registered_externally and month in ('2026-10', '2026-11'));
--   delete from public.invoice_drafts where registered_externally and month in ('2026-10', '2026-11');

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create temp table mf_plan (month text not null, case_number text not null, area text not null, weeks text[] not null) on commit drop;
insert into mf_plan (month, case_number, area, weeks) values
  ('2026-10', 'BOT-26-0007', 'F', array['2026-W44']),
  ('2026-10', 'BOT-26-0008', 'A', array['2026-W44']),
  ('2026-11', 'BOT-26-0007', 'F', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0008', 'A', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0009', 'G', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0010', 'B', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0011', 'L', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0012', 'L', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0013', 'D', array['2026-W45']),
  ('2026-11', 'BOT-26-0014', 'L', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0015', 'B', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0016', 'B', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0017', 'L', array['2026-W45', '2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0018', 'B', array['2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0019', 'F', array['2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0020', 'C', array['2026-W46', '2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0021', 'B', array['2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0022', 'B', array['2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0023', 'C', array['2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0024', 'D', array['2026-W48']),
  ('2026-11', 'BOT-26-0025', 'J', array['2026-W48']),
  ('2026-11', 'BOT-26-0026', 'A', array['2026-W48']),
  ('2026-11', 'BOT-26-0027', 'F', array['2026-W48']),
  ('2026-11', 'BOT-26-0028', 'L', array['2026-W48']),
  ('2026-11', 'BOT-26-0029', 'G', array['2026-W48']),
  ('2026-11', 'BOT-26-0030', 'A', array['2026-W48']),
  ('2026-11', 'BOT-26-0031', 'L', array['2026-W47', '2026-W48']),
  ('2026-11', 'BOT-26-0033', 'H', array['2026-W48']);

create temp table mf_steps (month text not null, case_number text not null, step integer not null) on commit drop;
insert into mf_steps (month, case_number, step) values
  ('2026-11', 'BOT-26-0008', 2), ('2026-11', 'BOT-26-0010', 2), ('2026-11', 'BOT-26-0014', 2), ('2026-11', 'BOT-26-0016', 2),
  ('2026-11', 'BOT-26-0018', 2), ('2026-11', 'BOT-26-0022', 2), ('2026-11', 'BOT-26-0024', 2);

do $$
declare
  -- ====================================================================================================================
  -- FYLL I HÄR (bara i kopian du kör). Ändra inget annat i filen.
  v_no_okt      constant text := 'ERSÄTT_MED_FAKTURANUMMER_OKTOBER';
  v_no_nov      constant text := 'ERSÄTT_MED_FAKTURANUMMER_NOVEMBER';
  v_er_referens constant text := 'ERSÄTT_MED_ER_REFERENS';
  -- ====================================================================================================================
  v_contract_number constant text := '332026110';
  -- Karims fakturor (öre exkl. moms): veckorna per månad, antalet veckor och stegen.
  v_expected constant jsonb := '{"2026-10": {"weeksOre": 264600, "weeks": 2, "steps": 0, "stepOre": 0},
                                 "2026-11": {"weeksOre": 9535800, "weeks": 66, "steps": 7, "stepOre": 300000}}';
  v_created constant text[] := array['fortnox_created', 'booked', 'sent', 'paid', 'manual', 'returned'];
  c record;
  m record;
  p record;
  s record;
  v_id text;
  v_no text;
  v_existing record;
  v_n integer;
  v_group text;
  v_case record;
  v_area text;
  v_mon date;
  v_item record;
  v_price bigint;
  v_item_id text;
  v_vat numeric;
  v_total bigint;
  v_weeks integer;
  v_claim record;
  v_step_code text;
  v_step_label text;
  v_step_item record;
  v_lines integer;
  v_run text;
begin
  -- ---- Förutsättningar
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'invoice_drafts' and column_name = 'registered_externally') then
    raise exception 'Migration 0056 (incitamentsmodellen i faktureringen) är inte applicerad – kör den först.';
  end if;
  if v_no_okt !~ '^\d{1,10}$' or v_no_nov !~ '^\d{1,10}$' then
    raise exception 'Fyll i fakturanumren i Fortnox för oktober och november (bara siffror) på raderna FYLL I HÄR innan filen körs.';
  end if;
  if v_no_okt = v_no_nov then
    raise exception 'Oktober och november har samma fakturanummer – kontrollera numren i Fortnox.';
  end if;
  if v_er_referens like 'ERSÄTT%' or btrim(v_er_referens) = '' or length(v_er_referens) > 80 or v_er_referens <> btrim(v_er_referens) then
    raise exception 'Fyll i Er referens (som på fakturorna i Fortnox) på raden FYLL I HÄR innan filen körs.';
  end if;
  if v_er_referens ~ '\d{6}[-+]?\d{4}' then
    raise exception 'Er referens får inte innehålla personnummer.';
  end if;
  if (select count(*) from public.contracts where contract_number = v_contract_number) <> 1 then
    raise exception 'Hittar inte exakt ett avtal med avtalsnummer %.', v_contract_number;
  end if;
  select id, config into c from public.contracts where contract_number = v_contract_number;
  select st ->> 'priceItemCode', st ->> 'label' into v_step_code, v_step_label
    from jsonb_array_elements(coalesce(c.config -> 'bonus' -> 'steps', '[]'::jsonb)) st where (st ->> 'step')::int = 2;

  for m in select key as month, value as exp from jsonb_each(v_expected) order by key loop
    v_no := case m.month when '2026-10' then v_no_okt else v_no_nov end;
    -- Redan registrerad (en andra körning): ingenting ändras.
    select id into v_existing from public.invoice_drafts
     where contract_id = c.id and month = m.month and kind = 'periodic' and registered_externally and status = 'manual' and manual_invoice_no = v_no;
    if found then
      raise notice 'Fakturan för % är redan registrerad med fakturanummer % – ingenting ändras.', m.month, v_no;
      continue;
    end if;
    -- En faktura i appen som är skapad, krediterad eller registrerad med ett annat nummer: vägra. Ett underlag eller en godkänd faktura
    -- som inte är skapad står kvar – den räknas om utan veckorna och stegen här (som när ekonomen registrerar i appen).
    if exists (
      select 1 from public.invoice_drafts where contract_id = c.id and month = m.month and kind = 'periodic'
         and (registered_externally or status not in ('draft', 'approved'))
    ) then
      raise exception 'Månaden % har redan en skapad eller registrerad faktura i appen. Ingenting ändras – fråga Karim.', m.month;
    end if;
    -- Fakturans grupp som i appen (billingRegisterExternal): nästa nummer i månadens grupp "avtal" – månadens faktura när månaden inte
    -- har något underlag, annars nästa tillägg.
    select coalesce(max(case when grouping_key = 'avtal' then 1 when grouping_key ~ '^avtal-tillagg-[0-9]+$' then substr(grouping_key, 15)::int end), 0) + 1
      into v_n from public.invoice_drafts where contract_id = c.id and month = m.month and kind = 'periodic';
    v_group := case when v_n <= 1 then 'avtal' else 'avtal-tillagg-' || v_n end;
    v_id := 'inv-' || c.id || '-' || m.month || '-' || v_group;

    -- ---- Veckorna: jämförs med appens regel.
    v_total := 0;
    v_weeks := 0;
    for p in select * from mf_plan where month = m.month order by case_number loop
      select * into v_case from public.cases where contract_id = c.id and case_number = p.case_number;
      if not found then raise exception '% finns inte i avtalet.', p.case_number; end if;
      if v_case.status not in ('confirmed', 'active', 'paused', 'closed') then
        raise exception '% är inte en bekräftad beställning (status %).', p.case_number, v_case.status;
      end if;
      -- Avtalsområdet som gäller månaden (areaForMonth): det senaste bytet som gäller från månaden, annars det gamla i det första bytet,
      -- annars ärendets.
      v_area := coalesce(
        (select ch.to_area from public.case_area_changes ch where ch.case_id = v_case.id and ch.effective_month <= m.month order by ch.seq desc, ch.changed_at desc, ch.id desc limit 1),
        (select ch.from_area from public.case_area_changes ch where ch.case_id = v_case.id order by ch.seq, ch.changed_at, ch.id limit 1),
        v_case.primary_area_code);
      if v_area is distinct from p.area then
        raise exception '%: avtalsområdet i % är % i appen men % på fakturan. Ingenting ändras – fråga Karim.', p.case_number, m.month, coalesce(v_area, 'inget'), p.area;
      end if;
      v_price := null;
      v_item_id := null;
      for i in 1 .. array_length(p.weeks, 1) loop
        if p.weeks[i] !~ '^\d{4}-W\d{2}$' then raise exception 'Fel veckoformat: %.', p.weeks[i]; end if;
        v_mon := to_date(p.weeks[i], 'IYYY-"W"IW');
        if i > 1 and v_mon <> to_date(p.weeks[i - 1], 'IYYY-"W"IW') + 7 then raise exception '%: veckorna ska vara i följd.', p.case_number; end if;
        -- Torsdagsregeln: veckan faktureras i månaden där torsdagen infaller.
        if to_char(v_mon + 3, 'YYYY-MM') <> m.month then raise exception '%: % hör inte till %.', p.case_number, p.weeks[i], m.month; end if;
        if p.weeks[i] = any (coalesce(v_case.paused_weeks, '{}')) then raise exception '%: % är pausad.', p.case_number, p.weeks[i]; end if;
        if least(v_case.start_date, v_case.planned_start) is null or least(v_case.start_date, v_case.planned_start) > v_mon + 6
           or (v_case.end_date is not null and v_case.end_date < v_mon) then
          raise exception '%: % ligger inte inom insatsen i appen.', p.case_number, p.weeks[i];
        end if;
        if exists (
          select 1 from public.invoice_lines l join public.invoice_drafts d on d.id = l.invoice_draft_id
           where l.case_id = v_case.id and l.bonus_claim_id is null and d.contract_id = c.id and d.status = any (v_created) and p.weeks[i] = any (l.iso_weeks)
        ) then
          raise exception '%: % står redan på en skapad faktura.', p.case_number, p.weeks[i];
        end if;
        -- Priset för veckan (prislistan, avtalsområdet): samma prisrad hela månaden och ett riktigt pris.
        select id, price_ore, vat_rate, example_only into v_item from public.price_items
         where contract_id = c.id and unit = 'participant_week' and area_code = p.area and valid_from <= v_mon and (valid_to is null or valid_to >= v_mon)
         order by valid_from desc limit 1;
        if not found or v_item.example_only or v_item.price_ore <= 0 then
          raise exception '%: prislistan har inget riktigt pris för avtalsområde % vecka %.', p.case_number, p.area, p.weeks[i];
        end if;
        if v_item_id is not null and v_item_id <> v_item.id then
          raise exception '%: priset ändrades under månaden – fråga Karim.', p.case_number;
        end if;
        v_item_id := v_item.id;
        v_price := v_item.price_ore;
        v_vat := v_item.vat_rate;
      end loop;
      v_total := v_total + v_price * array_length(p.weeks, 1);
      v_weeks := v_weeks + array_length(p.weeks, 1);
    end loop;
    if v_total <> (m.exp ->> 'weeksOre')::bigint or v_weeks <> (m.exp ->> 'weeks')::int then
      raise exception 'Veckorna i % blir % veckor och % öre i appen, men fakturan har % veckor och % öre. Ingenting ändras – fråga Karim.',
        m.month, v_weeks, v_total, m.exp ->> 'weeks', m.exp ->> 'weeksOre';
    end if;

    -- ---- Stegen: ett anspråk per ärende och steg som räknas och inte är fakturerat; stegets pris ur prislistan.
    if (m.exp ->> 'steps')::int > 0 then
      if v_step_code is null then raise exception 'Avtalet har inget bonussteg 2 i konfigurationen.'; end if;
      select id, price_ore, vat_rate, example_only into v_step_item from public.price_items
       where contract_id = c.id and unit = 'bonus_step' and code = v_step_code and valid_from <= (m.month || '-01')::date + interval '1 month' - interval '1 day'
         and (valid_to is null or valid_to >= (m.month || '-01')::date + interval '1 month' - interval '1 day')
       order by valid_from desc limit 1;
      if not found or v_step_item.example_only or v_step_item.price_ore <> (m.exp ->> 'stepOre')::bigint then
        raise exception 'Priset för steg 2 i prislistan är inte % öre som på fakturan. Ingenting ändras – fråga Karim.', m.exp ->> 'stepOre';
      end if;
      if (select count(*) from mf_steps where month = m.month) <> (m.exp ->> 'steps')::int then raise exception 'Fel antal steg i filen.'; end if;
      for s in select * from mf_steps where month = m.month order by case_number loop
        if (select count(*) from public.bonus_claims b join public.cases k on k.id = b.case_id
             where k.contract_id = c.id and k.case_number = s.case_number and b.step = s.step and b.status in ('suggested', 'submitted', 'approved')) <> 1 then
          raise exception '%: hittar inte exakt ett anspråk för steg % som räknas (förslag, skickat eller godkänt). Ingenting ändras – fråga Karim.', s.case_number, s.step;
        end if;
        select b.id, b.case_id into v_claim from public.bonus_claims b join public.cases k on k.id = b.case_id
         where k.contract_id = c.id and k.case_number = s.case_number and b.step = s.step and b.status in ('suggested', 'submitted', 'approved');
        if exists (
          select 1 from public.invoice_lines l join public.invoice_drafts d on d.id = l.invoice_draft_id
           where l.bonus_claim_id = v_claim.id and l.quantity > 0 and d.status = any (v_created)
        ) then
          raise exception '%: steg % står redan på en skapad faktura.', s.case_number, s.step;
        end if;
      end loop;
    end if;

    -- ---- Skriv: fakturan (underlag), raderna, sist status manuellt fakturerad.
    v_run := (select id from public.billing_runs where contract_id = c.id and month = m.month limit 1);
    insert into public.invoice_drafts (id, billing_run_id, contract_id, month, kind, case_id, grouping_key, buyer_reference, purchase_order_number, invoiced_object, status, registered_externally)
    values (v_id, v_run, c.id, m.month, 'periodic', null, v_group, null, '', v_contract_number, 'draft', true);
    for p in select * from mf_plan where month = m.month order by case_number loop
      select * into v_case from public.cases where contract_id = c.id and case_number = p.case_number;
      v_mon := to_date(p.weeks[1], 'IYYY-"W"IW');
      select id, price_ore, vat_rate into v_item from public.price_items
       where contract_id = c.id and unit = 'participant_week' and area_code = p.area and valid_from <= v_mon and (valid_to is null or valid_to >= v_mon)
       order by valid_from desc limit 1;
      insert into public.invoice_lines (id, invoice_draft_id, case_id, price_item_id, quantity, unit_price_ore, vat_rate, description, iso_weeks, zero_attendance_weeks, note, bonus_claim_id)
      values (
        v_id || ':' || v_case.id, v_id, v_case.id, v_item.id, array_length(p.weeks, 1), v_item.price_ore, v_item.vat_rate,
        p.case_number || ' · v. ' || case when array_length(p.weeks, 1) = 1 then ltrim(substr(p.weeks[1], 7), '0')
          else ltrim(substr(p.weeks[1], 7), '0') || '–' || ltrim(substr(p.weeks[array_length(p.weeks, 1)], 7), '0') end || ' ' || substr(p.weeks[1], 1, 4),
        p.weeks, '{}', 'Fakturerat i Fortnox med fakturanummer ' || v_no || '.', null);
    end loop;
    for s in select * from mf_steps where month = m.month order by case_number loop
      select b.id, b.case_id into v_claim from public.bonus_claims b join public.cases k on k.id = b.case_id
       where k.contract_id = c.id and k.case_number = s.case_number and b.step = s.step and b.status in ('suggested', 'submitted', 'approved');
      insert into public.invoice_lines (id, invoice_draft_id, case_id, price_item_id, quantity, unit_price_ore, vat_rate, description, iso_weeks, zero_attendance_weeks, note, bonus_claim_id)
      values (
        v_id || ':' || v_claim.case_id || ':steg' || s.step, v_id, v_claim.case_id, v_step_item.id, 1, v_step_item.price_ore, v_step_item.vat_rate,
        s.case_number || ' · Bonussteg ' || s.step || coalesce(' · ' || v_step_label, ''), '{}', '{}',
        'Bonussteg ' || s.step || coalesce(' (' || v_step_label || ')', '') || ' enligt incitamentsmodellen, fakturerat i Fortnox med fakturanummer ' || v_no || '.', v_claim.id);
    end loop;
    update public.invoice_drafts set status = 'manual', manual_invoice_no = v_no, buyer_reference = v_er_referens where id = v_id and status = 'draft';
    select count(*) into v_lines from public.invoice_lines where invoice_draft_id = v_id;
    if v_lines <> (select count(*) from mf_plan where month = m.month) + (m.exp ->> 'steps')::int then
      raise exception 'Fel antal rader på fakturan för % – ingenting ändras.', m.month;
    end if;
    -- Revisionsloggen: id:n och antal – aldrig Er referens.
    insert into public.audit_log (id, occurred_at, actor_id, action, entity, entity_id, contract_id, details)
    values ('log-manuella-fakturor-' || m.month || '-' || gen_random_uuid()::text, now(), 'system', 'billing.registered_external', 'invoice', v_id, c.id,
            jsonb_build_object('month', m.month, 'invoiceNo', v_no, 'cases', (select count(*) from mf_plan where month = m.month), 'weeks', v_weeks,
                               'steps', (m.exp ->> 'steps')::int, 'buyerReference', false, 'source', 'manual'));
  end loop;
end
$$;

commit;
