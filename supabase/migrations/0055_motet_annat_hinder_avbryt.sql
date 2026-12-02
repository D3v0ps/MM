-- 0055 Mötesrapporten: Annat hinder och Avbryt med Ta bort utkastet (Karims beslut 2026-12-02, SPEC §7.5 och §7.4).
--
-- "Hinder – när vi klickar annat så ska det komma upp en ruta för att skriva annat eller övrigt." och "Spara utkast automatiskt när
-- det kommer till möten, lägg in avbryt ruta under möten."
--
-- 1. check_ins.other_obstacle: coachens text när hindret Annat är valt ("Annat hinder", högst 200 tecken, utan blanksteg först och
--    sist). Null när Annat inte är valt – servern tömmer texten när Annat väljs bort (coach.checkinSave), och kontrollen
--    check_ins_other_obstacle_check stoppar en text utan Annat. Läses och skrivs med samma policyer som resten av mötesrapporten
--    (check_ins_select/insert/update från 0005: Miljonbemanning med full- eller teamåtkomst, aldrig ekonomen och aldrig kommunen).
--    Texten skickas aldrig till AI och citeras aldrig som belägg (approvedCheckIns i src/features/_shared/ai-port.ts tar inte med
--    den), och den kommer aldrig med i rapporter till kommunen (slutrapportens "Kvarstående hinder" förifylls bara med kategorierna).
-- 2. Ta bort ett utkast (Avbryt → Ta bort utkastet): check_ins_delete och intake_assessments_delete – bara ett utkast
--    (status = 'draft'), bara den som arbetar i ärendet (mm.work_on, samma regel som skrivningen). En godkänd mötesrapport eller
--    kartläggning tas aldrig bort. Hanterarna (coach.checkinDiscard, coach.intakeDiscard) tar bort villkorat på att raden
--    fortfarande är ett utkast i versionen som skärmen såg (en kollegas nyare ändringar tas aldrig bort), nekar en mötesrapport vars
--    avvikelse kommunen har fått en uppgift om (tasks.deviation_id) – annars tas avvikelsen bort med utkastet (punkt 3) – och loggar
--    bara id:n.
--    Tidigare saknades delete-rättigheten på tabellerna (0005 gav select, insert och update).
-- 3. En avvikelse som bara hör till ett utkast (granskningen 2026-12-02): deviations_delete – bara en avvikelse med check_in_id vars
--    mötesrapport inte är godkänd med röd samlad status, som kommunen inte har fått någon uppgift om (tasks.deviation_id), och bara
--    den som arbetar i ärendet (mm.work_on). coach.checkinSave tar bort den när utkastet inte är rött längre (också av en
--    autosparning, som skapade den) och coach.checkinDiscard med utkastet. Rapporterna tar bara med en avvikelse från en mötesrapport
--    när mötesrapporten är godkänd (src/features/rapporter/model.ts). Andra avvikelser tas aldrig bort.
--
-- Speglas i src/data/policy.ts (checkInGuard, draftRemoveGuard och deviationGuard: texten och borttagningen) och src/data/schema.ts (CheckIn.otherObstacle),
-- prövas i src/data/supabase/rls-parity.test.ts och src/data/supabase/migration-0055.test.ts.
--
-- Driftordning (docs/DRIFT.md, "Mötet: Annat hinder och Avbryt"): 0055 → koden. 0055 FÖRE koden – den nya koden skriver kolumnen.
-- Inga rader ändras (kolumnen är null i alla befintliga rader). Idempotent – tål att köras igen i SQL Editor. Med psql alltid -1.
--
-- Lås: tabellerna låses kort (AccessExclusiveLock) medan kolumnen och kontrollen läggs till. Väntar en sats längre än 5 sekunder
-- på ett lås avbryts körningen (felkod 55P03) i stället för att andra frågor köar bakom den – kör då filen igen. Inställningen gäller
-- bara den här körningen (återställs sist i filen).
set lock_timeout = '5s';
set statement_timeout = '60s';

-- ---------------------------------------------------------------- 1. Annat hinder
alter table public.check_ins add column if not exists other_obstacle text;
alter table public.check_ins drop constraint if exists check_ins_other_obstacle_check;
alter table public.check_ins add constraint check_ins_other_obstacle_check check (
  other_obstacle is null
  or (char_length(other_obstacle) between 1 and 200 and other_obstacle = btrim(other_obstacle) and 'Annat' = any(obstacles))
);

-- ---------------------------------------------------------------- 2. Ta bort ett utkast
-- policy.ts check_ins och intake_assessments: write (workOn) och guard (bara ett utkast tas bort).
grant delete on public.check_ins, public.intake_assessments to authenticated;
drop policy if exists check_ins_delete on public.check_ins;
create policy check_ins_delete on public.check_ins for delete to authenticated using (status = 'draft' and mm.work_on(case_id));
drop policy if exists intake_assessments_delete on public.intake_assessments;
create policy intake_assessments_delete on public.intake_assessments for delete to authenticated using (status = 'draft' and mm.work_on(case_id));

-- ---------------------------------------------------------------- 3. En avvikelse som bara hör till ett utkast
-- policy.ts deviations: write (workOn) och guard (deviationGuard).
grant delete on public.deviations to authenticated;
drop policy if exists deviations_delete on public.deviations;
create policy deviations_delete on public.deviations for delete to authenticated using (
  check_in_id is not null
  and not exists (select 1 from public.check_ins ci where ci.id = deviations.check_in_id and ci.status = 'approved' and ci.overall_status = 'red')
  and not exists (select 1 from public.tasks t where t.deviation_id = deviations.id)
  and mm.work_on(case_id)
);

reset lock_timeout;
reset statement_timeout;
