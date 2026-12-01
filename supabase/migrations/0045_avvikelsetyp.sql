-- 0045 Avvikelsens typ (Karims beslut 2026-11-25, SPEC §6.1, §7.6 och §7.12).
--
-- "Om man har över 20% ogiltig frånvaro så ska man dyka upp i avvikelser." och "Övriga avvikelser, där kan coachen klicka i
-- månadsrapporten". Beställarrapporten räknar avvikelserna per typ: ogiltig frånvaro över avtalets gräns för sig, övriga för sig.
--
-- 1. public.deviations.kind (text, inte null, standard 'other'): 'absence' = den automatiska avvikelsen vid ogiltig frånvaro över
--    avtalets gräns (skapas av servern i ett systemsteg, src/features/_shared/absence-deviation.ts), 'red_status' = avvikelsen
--    från en mötesrapport med Röd samlad status, 'other' = övriga (deltagarkortet och Övrig avvikelse i månadsbedömningen).
--    Standardvärdet gör att kod från före migrationen (som inte skickar kind) fortsätter att fungera – raden blir 'other'.
-- 2. Befintliga rader med en avstämning (check_in_id) får 'red_status' – bara rader som fortfarande har standardvärdet.
--
-- I appen sätter bara servern typen: kommandona tar aldrig emot den från klienten (zod tar bort fältet), Röd samlad status ger
-- 'red_status', en ny avvikelse från deltagarkortet ger 'other'. Policyerna (RLS) för public.deviations ändras inte –
-- kommunen läser fortfarande inga avvikelser (0044), och src/data/policy.ts är oförändrad.
--
-- Befintliga objekt i produktionen som ändras: tabellen public.deviations får en kolumn och en kontroll. Inga rader raderas, inga
-- policyer, rättigheter eller andra tabeller ändras. Idempotent (add column if not exists, drop constraint if exists före add
-- constraint, uppdateringen bara av rader med standardvärdet) – tål att köras igen i SQL Editor. Med psql alltid -1.
--
-- Driftordning (docs/DRIFT.md, "Ogiltig frånvaro över 20 %"): 0045 → koden → supabase/manual/2026-11-franvaro-avvikelse-botkyrka.sql.
--
-- Lås: kolumnen med ett fast standardvärde ändrar bara katalogen, men kontrollen läser tabellen under ett starkt lås
-- (AccessExclusiveLock) tills filen är klar – avvikelserna är få. Väntar en sats längre än 5 sekunder på ett lås avbryts körningen
-- (felkod 55P03) i stället för att andra frågor köar bakom den – kör då filen igen. Inställningen gäller bara den här körningen
-- (återställs sist i filen).
set lock_timeout = '5s';
set statement_timeout = '60s';

alter table public.deviations add column if not exists kind text not null default 'other';
alter table public.deviations drop constraint if exists deviations_kind_check;
alter table public.deviations add constraint deviations_kind_check check (kind in ('absence', 'red_status', 'other'));

-- Avvikelser från en mötesrapport med Röd samlad status (de har en avstämning) – bara rader som har standardvärdet.
update public.deviations set kind = 'red_status' where check_in_id is not null and kind = 'other';

reset lock_timeout;
reset statement_timeout;
