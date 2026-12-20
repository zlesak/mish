# language: cs
# Exit fáze Analytika učení (#29, PLAN-AN „Exit fáze“, docs/history/an-exit.md): na staging-like stacku se seed daty
# (scripts/seed) a se sběrem zapnutým (e2e/scripts/stack.sh zapíná `analytics.collect` i `analytics.client`). Prahy
# k ≥ 5 a ≥ 10 dá `seed:analytics` (e2e/lib/seed-analytics.ts): syntetičtí studenti testovacího realmu
# (perf/k6/create-users.sh) čtou kapitolu a vyplní kvíz přes skutečné API. Co API záměrně neukáže (pseudonym v databázi
# a v outboxu, R73), se čte jen pro čtení přímo z Monga stacku (e2e/lib/stack-db.ts, `docker exec`). Scénáře jsou na
# sobě nezávislé: každý si vlastní kapitolu a kvízy vytvoří a smaže, seed analytiky se jen čte. Běží jen v projektu
# `exit` (Chromium, `--grep @exit-an`), ne v běžné sadě.
#
# Výmaz (port `erase`, AN-004) nemá v nasazené aplikaci žádnou routu, spouští ho až operace výmazu z M4 (#110): ověřuje
# ho integrační test apps/api/tests/modules/analytics/analytics.test.ts, ne tento exit (docs/history/acceptance-an.md).
@exit @exit-an @analytics @stack
Požadavek: Exit Analytika učení

  Scénář: Seed analytiky je nad prahy a čísla nikoho neodhalí
    Pokud stack má seed analytiky
    Pak přehled kvízu analytiky má u každé otázky rozlišovací schopnost a nejčastější špatnou odpověď „tibie“
    A dosah kapitoly analytiky je nad prahem 5 studentů a nese jen počty
    A studium a výsledek kvízu analytiky ukazují obě skupiny jako pásma po 5 bodech

  Scénář: Student čte a vyplní kvíz; analytika zná jen jeho pseudonym
    Pokud učitelka "alice" má pro exit analytiky kapitolu se třemi podkapitolami a k ní dva kvízy s otázkou na model
    Když student "bart" v prohlížeči přečte dvě podkapitoly exit kapitoly
    A kvíz bez zobrazení správných odpovědí vyplní v přehrávači špatně a odešle
    A kvíz se zobrazením správných odpovědí odešle bez odpovědí
    Pak v analytice jsou jeho nové záznamy otevření kapitoly, dočtení dvou podkapitol, doby čtení a obou pokusů pod pseudonymem
    A žádný nový záznam analytiky ani učební událost v outboxu nenese jeho sub, jméno ani e-mail
    A „Data o mém učení“ v profilu mu ukazují záznamy každého z těchto druhů
    A „Moje studium“ mu doporučí exit kapitolu a oblast „Severní pól“ jmenuje jen u kvízu se zobrazením správných odpovědí

  Scénář: Učitelka vidí kvalitu otázek, dosah a studium jako tabulky; jiná učitelka nic z toho
    Pokud stack má seed analytiky
    Když uživatel "alice" otevře přehled kvízu analytiky
    Pak „Kvalita otázek“ má tři otázky s rozlišovací schopností, nezodpovězenými a došlým časem
    A podrobnosti otázky 2 ukazují „tibie“ mezi nejčastějšími špatnými odpověďmi
    A podrobnosti otázky 3 ukazují tabulku vybraných oblastí
    A „Studium a výsledek“ má tabulku obou skupin
    Když uživatel "alice" otevře kapitolu analytiky
    Pak „Dosah kapitoly“ má tabulku podkapitol s počty
    Když učitelka "alice" otevře novou kapitolu, kterou nikdo nečetl
    Pak „Dosah kapitoly“ hlásí, že je zatím málo dat
    Když uživatel "dana" otevře přehled kvízu analytiky
    Pak „Kvalita otázek“ se jí neukáže
    A přehled, dosah i studium a výsledek přes API dostane "dana" 403, "alice" a "carol" 200

  @exit-namitka
  Scénář: Student podá v profilu námitku a z prohlížeče se nic dalšího neuloží
    Pokud stack má seed analytiky
    Když student "erik" otevře svůj profil s daty o učení
    Pak vidí, co se o něm sbírá, po druzích se zdrojem a počtem
    Když zaškrtne námitku proti sběru
    A otevře kapitolu analytiky, přejde na další podkapitolu a stránka se skryje
    Pak prohlížeč neposlal žádnou dávku učebních událostí
    A dávka poslaná přímo na příjem dostane 202, ale nic se pod jeho pseudonymem neuloží
    Když v profilu námitku vezme zpět
    Pak přepínač námitky je nezaškrtnutý a sběr opět běží

  Scénář: Správkyně vyexportuje NDJSON xAPI s jinými pseudonymy, než má databáze
    Pokud stack má seed analytiky
    Když správkyně "carol" vyexportuje učební záznamy za poslední den
    Pak soubor je NDJSON xAPI 1.0.3 s účty místo jmen
    A žádný pseudonym v souboru není pseudonymem z databáze a žádný řádek nenese sub studenta
    A učitelka "alice" export nespustí ani nestáhne
