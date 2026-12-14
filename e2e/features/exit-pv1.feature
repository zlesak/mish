# language: cs
# Exit milníku „Po v1“ (PLAN-PV1 §5.1 kroky 2–9, docs/runbooks/pv1-exit.md, docs/acceptance-pv1.md) na staging-like
# stacku se seed daty (scripts/seed) a se sběrem analytiky zapnutým (e2e/scripts/stack.sh). Krok 1 (seed): teacher
# alice, skupina „Skupina (e2e)“ s bartem a seedovaný model dá warm-up (lib/seeding.ts); co realm se dvěma studenty dát
# nemůže, dá `seed:pv1` (e2e/lib/seed-pv1.ts): model s buňkou heatmapy, kterou vybralo 5 syntetických studentů
# (perf/k6/create-users.sh), a kapitolu, kterou otevřeli 4. Krok 10 (k6, p75 prvního zobrazení modelu) běží mimo
# Playwright (runbook, oddíl 5).
#
# Scénáře jsou na sobě nezávislé: kapitoly, kurzy, kvízy a modely si každý vytvoří přes API jako příslušná učitelka
# a na konci je smaže (i při pádu uprostřed); `seed:pv1` se jen čte. Co persona vidí, jde přes skutečné UI; kontroly,
# které UI záměrně neukáže (404 cizí skupiny, `learnerCount: null`, počet pseudonymů v databázi), jdou přes API nebo
# jen pro čtení do Monga stacku (lib/stack-db.ts). Běží jen v projektech `exit` (Chromium) a `exit-firefox` /
# `exit-webkit` (`--grep @exit-pv1`), ne v běžné sadě. Úklid neodkazovaného stromu modelu (MOD-027, krok 4 „po smazání
# výsledku“) nemá routu (výmaz výsledků je #110), ověřuje ho integrační test (acceptance-pv1.md).
#
# Jeden worker (`workers: 1` u projektů exit v playwright.config.ts): import z Moodle sdílí na bráně zónu `upload` (burst 5) s nahráváním souborů modelů, které
# souběžný scénář s náhradou textury pošle (#356). Proto je import první: warm-up po svém seedu na vyprázdnění zóny
# počká (lib/upload-zone.ts) a jeden worker pak scénáře pouští v tomto pořadí.
@exit @exit-pv1 @stack
Požadavek: Exit Po v1

  Scénář: Import knihy na konec kapitoly a obnova předchozí verze z historie
    Pokud učitelka "alice" otevře svůj koncept kapitoly v editoru
    Když v editoru importuje knihu z Moodle volbou "Přidat na konec"
    Pak souhrn importu říká, že na konec kapitoly přibyly 2 podkapitoly
    Když v souhrnu zvolí "Zobrazit v editoru"
    Pak editor ukazuje původní podkapitoly a za nimi podkapitoly knihy
    Když v editoru otevře historii verzí
    A si zobrazí verzi 1
    A verzi obnoví a obnovení potvrdí
    Pak editor ukazuje kapitolu bez podkapitol knihy a historie má i verzi s importem

  Scénář: Kurz zpřístupněný skupině vede studenta Další kapitolou; cizí kapitolu kurz nezpřístupní
    Pokud učitelka "alice" má kapitoly A, B a C jen pro sebe a z nich publikovaný kurz zpřístupněný skupině se studentem "bart"
    Když student "bart" otevře exit kurz z bloku Moje kurzy na přehledu
    A z exit kurzu otevře kapitolu A a na jejím konci zvolí Další kapitola
    Pak je na kapitole B exit kurzu
    A student "erik" exit kurz v Moje kurzy nemá a kurz ani kapitola A pro něj neexistují
    Když učitelka "dana" dá kapitolu A do svého kurzu se svou kapitolou a kurz zpřístupní studentovi "erik"
    Pak student "erik" v kurzu učitelky "dana" vidí jen její kapitolu a kapitola A pro něj dál neexistuje

  Scénář: Přebarvená a přejmenovaná oblast se přepojí, odebraná skončí ve „Vyžaduje pozornost“, výsledek drží svou verzi
    Pokud učitelka "alice" má publikovaný model, kvíz s otázkami na "Rovník" a "Jižní pól" a kapitolu s odkazy na "Severní pól" a "Jižní pól"
    Když v CSV přebarví oblast "Rovník", oblast "Severní pól" přejmenuje na "Sever" a nahradí texturu oblastí
    Pak dialog dopadů ukáže 2 automaticky přepojené oblasti a žádnou odebranou
    Když změny modelu uloží
    Pak oblasti "Rovník" a "Sever" mají svá původní id a kvíz je bez nálezů
    Když student "bart" exit kvíz vyplní v přehrávači písmeny oblastí "Rovník" a "Jižní pól" a odešle
    Pak vybraná oblast se v přehrávači zvýraznila a výsledek má plný počet bodů
    A odkaz v exit kapitole vybere studentovi "bart" ve čtečce oblast "Sever"
    Když učitelka "alice" nahradí texturu oblastí bez oblasti "Jižní pól"
    Pak dialog dopadů ukáže oblast "Jižní pól" mezi odebranými s exit kvízem a exit kapitolou
    Když změny modelu uloží
    Pak exit kvíz i exit kapitola jsou ve „Vyžaduje pozornost“ s celkovým počtem
    A výsledek studenta "bart" po další náhradě dál stáhne soubory své verze modelu

  Scénář: Výsledky a přehled kvízu zúžené na skupinu a kurz; cizí skupina je 404
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    A učitelka "alice" má skupinu se studentem "bart", prázdnou skupinu a kurz zpřístupněný skupině se studentem
    Když uživatel "alice" otevře výsledky testovacího kvízu a ve Filtrech zvolí skupinu se studentem
    Pak ve výsledcích vidí výsledek studenta "bart" s 50 %
    Když otevře výsledky testovacího kvízu zúžené na svůj kurz
    Pak ve výsledcích vidí výsledek studenta "bart" s 50 %
    Když otevře přehled testovacího kvízu zúžený na skupinu se studentem
    Pak přehled ukazuje 1 pokus, 1 studenta a průměr 50 %
    Když otevře přehled testovacího kvízu zúžený na svůj kurz
    Pak přehled ukazuje 1 pokus, 1 studenta a průměr 50 %
    A učitelka "dana" s filtrem skupiny učitelky "alice" dostane u výsledků 404

  Scénář: Heatmapa ukáže jen buňku s 5 studenty v mapě i tabulce; jiná učitelka ji nemá
    Pokud stack má seed Po v1
    Když uživatel "alice" otevře detail modelu heatmapy ze seedu
    A zapne „Zobrazit výběry studentů“
    Pak heatmapa ukazuje "5–9" studentů a jedinou buňku "sloupec 10, řádek 10" s oblastí "Severní pól" a "5–9" studenty
    A mapa má nad obrázkem textury stejnou buňku jako tabulka
    A sekce heatmapy nemá vážné nálezy axe ve světlém ani tmavém režimu
    Když uživatel "dana" otevře detail modelu heatmapy ze seedu
    Pak detail modelu nemá sekci heatmapy
    A heatmapu modelu ze seedu přes API vidí "alice" a "carol", ale "dana" a student "bart" dostanou 403

  Scénář: Student najde slovo v obsahu, úryvek ho dovede do podkapitoly; koncept mu hledání neukáže
    Pokud učitelka "alice" má publikovanou kapitolu a koncept se stejným slovem v textu
    Když student "bart" ve výpisu kapitol hledá to slovo bez diakritiky v obsahu
    Pak vidí jen publikovanou kapitolu s úryvkem, ve kterém je slovo zvýrazněné
    A text konceptu ve výsledcích není
    Když otevře úryvek
    Pak je čtečka na druhé podkapitole a hledání v kapitole ukazuje první výskyt slova

  Scénář: Smazání kapitoly vyjmenuje navázaný kvíz, kvíz se odpojí a zůstane
    Pokud učitelka "alice" má publikovanou kapitolu C s navázaným kvízem
    Když v editoru kapitoly C zvolí Smazat kapitolu
    Pak dialog smazání jmenuje navázaný kvíz, řekne, že se odpojí a zůstane, a že se smaže i historie
    Když smazání kapitoly potvrdí
    Pak kapitola C neexistuje a navázaný kvíz zůstal bez kapitoly

  Scénář: Anatomická orientace pojmenuje stěny kostky pohledů
    Pokud je přihlášený uživatel "alice"
    A nahraje model z OBJ, JPG a CSV jako koncept
    Když v úpravách modelu nastaví orientaci dopředu "+z" a nahoru "+y" a uloží
    Pak model má orientaci dopředu "+z" a nahoru "+y"
    A kostka pohledů v detailu modelu pojmenuje pohled z "+Z" "Anterior, Ant"

  Scénář: Dosah kapitoly se 4 čtenáři neprozradí ani jejich počet
    Pokud stack má seed Po v1
    Pak kapitolu se 4 čtenáři ze seedu mají v databázi právě 4 různé pseudonymy
    A dosah té kapitoly přes API vrátí "alice" i "carol" bez počtu čtenářů
    Když uživatel "alice" otevře kapitolu se 4 čtenáři ze seedu
    Pak kapitola ukazuje „Dosah kapitoly“ se zprávou o málo datech a bez tabulky
