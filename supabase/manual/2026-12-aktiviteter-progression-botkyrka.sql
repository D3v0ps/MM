-- ERSATT – KÖRS INTE. Aktiviteter före progressionsersättning i Botkyrkaavtalet (Karims beslut 2026-12-02) är borttaget.
--
-- Karims beslut 2026-12-03, G2 (svaret på SPEC §13 fråga 43): "Nej, delmålet räcker." Aktiviteterna i mötesrapporten krävs inte
-- längre för ett steg i incitamentsmodellen, och koden läser inte kopplingen bonus.stepItemActivities. Filen satte kopplingen; nu
-- vägrar den alltid och ändrar ingenting. supabase/manual/2026-12-incitamentsmodellen-faktura-botkyrka.sql tar bort kopplingen om
-- den finns (docs/DRIFT.md, "Incitamentsmodellen i faktureringen").
--
-- Aktivitetstyperna Branschkännedom och Teknisk kompetensutveckling i mötesrapporten finns kvar (Karims beslut 2026-12-02) – de är
-- kod och behöver ingen fil.

do $$
begin
  raise exception 'Filen är ersatt av Karims beslut 2026-12-03 (G2: delmålet räcker) och körs inte. Kör 2026-12-incitamentsmodellen-faktura-botkyrka.sql – se docs/DRIFT.md.';
end
$$;
