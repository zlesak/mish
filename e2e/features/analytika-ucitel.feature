# language: cs
# Analytika pro učitele (AN-5: #32, R75, R77; AN-020…AN-029): rozšířený přehled kvízu (kvalita otázek, studium a výsledek),
# „Dosah kapitoly“ v detailu kapitoly a „Problémové oblasti“ v detailu modelu. Kapitolu, kvíz a odevzdaný pokus studenta
# „bart“ vytvoří worker přes API (lib/quiz-results.ts, jako kvizy-vysledky.feature); sběr učebních událostí je v testovacím
# stacku vypnutý (R74), takže agregace jsou prázdné a ověřuje se, že práh a oprávnění drží na serveru: málo dat se neukáže
# (u dosahu ani počet, `learnerCount: null`, R91), cizí učitel i student dostanou 403 a cizí obsah nemá v rozhraní ani panel. Výjimka je sdílený seedovaný model: kvízy jiných
# funkcí jeho oblasti už zodpověděly, takže panel se u něj neočekává prázdný, ale shodný s odpovědí API.
@analytics @stack
Požadavek: Analytika pro učitele

  Scénář: Vlastník kapitoly vidí „Dosah kapitoly“ se zprávou, že je zatím málo dat
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "alice" otevře testovací kapitolu s kvízem
    Pak kapitola ukazuje „Dosah kapitoly“ se zprávou o málo datech a bez tabulky

  Scénář: Jiná učitelka u cizí kapitoly panel nemá a API jí dosah odmítne
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "dana" otevře testovací kapitolu s kvízem
    Pak kapitola nemá sekci "Dosah kapitoly"
    A dosah testovací kapitoly přes API vidí "alice" a "carol", ale "dana" a student "bart" dostanou 403

  Scénář: Vlastník modelu vidí „Problémové oblasti“, jiná učitelka ne
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "alice" otevře detail testovacího modelu
    Pak model ukazuje „Problémové oblasti“ shodně s tím, co vidí vlastník přes API
    Když uživatel "dana" otevře detail testovacího modelu
    Pak model nemá sekci "Problémové oblasti"
    A problémové oblasti testovacího modelu přes API vidí "alice" a "carol", ale "dana" a student "bart" dostanou 403

  Scénář: Přehled kvízu nese kvalitu otázek a studium a výsledek a pod prahem to řekne
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "alice" otevře přehled svého testovacího kvízu
    Pak přehled má „Kvalitu otázek“ se dvěma otázkami a s hlášením, že je málo studentů
    A přehled u „Studia a výsledku“ hlásí, že je zatím málo dat
    A porovnání studia a výsledku přes API vidí "alice" a "carol", ale "dana" a student "bart" dostanou 403 a bez dat nic neprozradí
