-- 0048 Teknisk kompetens är en punkt i steg 2 (Karims beslut 2026-12-01, SPEC §7.17 och beslutet 2026-11-11 om delmål).
--
-- "Teknisk kompetens ska vara i steg två inte ett." Delmålet "Genomfört teknisk kompetensutveckling" (Digital självständighet) ska
-- räknas mot en punkt i steg 2 under Progression och resultat. Punkterna i steg 1–2 är en fast lista i koden (STEP1_ITEMS och
-- STEP2_ITEMS i src/data/schema.ts), och databasen tar bara emot kända punkter i progress_goals.step_items (kontrollen
-- progress_goals_step_items_check från 0043). Den nya punkten i steg 2 heter teknisk_kompetens ("Genomförd teknisk
-- kompetensutveckling").
--
-- Ändringen: bara kontrollen progress_goals_step_items_check skapas om, med teknisk_kompetens tillagd sist. Allt annat är som i
-- 0043: tabellen, kolumnerna, policyerna, rättigheterna, triggrarna och indexen är oförändrade. Kontrollen blir bara vidare – alla
-- rader som finns uppfyller den nya, och koden från före 0048 skriver aldrig den nya punkten (den filtrerar bort okända punkter).
-- Inga rader ändras. Delmålet sätts att räknas mot punkten med den manuella filen
-- supabase/manual/2026-12-teknisk-kompetens-botkyrka.sql, efter koden.
--
-- Speglas i src/data/policy.ts (progressGoalShape prövar punkterna mot STEP_ITEMS) och prövas i
-- src/data/supabase/rls-parity.test.ts och src/data/supabase/migration-0048.test.ts.
--
-- Driftordning (docs/DRIFT.md, "Teknisk kompetens i steg 2"): 0048 → koden → den manuella filen. 0048 FÖRE koden – den nya koden
-- erbjuder punkten i katalogen (Avtalet → Delmål), och utan 0048 nekar databasen den (23514).
-- Idempotent (drop constraint if exists före add constraint) – tål att köras igen i SQL Editor. Med psql alltid -1.
--
-- Lås: kontrollen läser tabellen under ett starkt lås (AccessExclusiveLock) tills filen är klar – katalogen har ett tjugotal rader
-- per avtal. Väntar en sats längre än 5 sekunder på ett lås avbryts körningen (felkod 55P03) i stället för att andra frågor köar
-- bakom den – kör då filen igen. Inställningen gäller bara den här körningen (återställs sist i filen).
set lock_timeout = '5s';
set statement_timeout = '60s';

-- Punkterna i steg 1–2 (STEP_ITEMS i src/data/schema.ts). Steg 2 har sedan Karims beslut 2026-12-01 teknisk_kompetens.
alter table public.progress_goals drop constraint if exists progress_goals_step_items_check;
alter table public.progress_goals add constraint progress_goals_step_items_check check (
  step_items <@ array['individuell_plan', 'ansokningshandlingar', 'branschintroduktion', 'arbetsgivarnara',
                      'praktik', 'validering', 'branschintyg', 'arbetsintervju', 'jobbspar', 'utbildning',
                      'teknisk_kompetens']::text[]
);

reset lock_timeout;
reset statement_timeout;
