# language: cs
# Exit M3 (#22, docs/runbooks/m3-exit.md): celá cesta kvízů na staging-like stacku (infra/deploy/deploy.sh + seed
# scripts/seed, kterým vznikají i seed kvízy). Učitelka napíše kvíz se všemi šesti typy otázek včetně kliknutí do oblasti
# modelu, naváže ho na kapitolu a publikuje; student ho najde ve výpisu i v kapitole, vyplní po jedné otázce, zavře okno
# a pokračuje, otázku na model zodpoví klávesnicí a odešle s jednou nezodpovězenou; správné odpovědi uvidí až po
# povolení učitelkou. Skutečný minutový pokus (seed kvíz na čas) po vypršení uzavře server z uložených odpovědí, bez
# posouvání hodin. Učitelka vidí výsledky a přehled, jiná učitelka ne; model v kvízu nejde smazat; výsledek zůstane
# čitelný po smazání kvízu. Běží jen v projektu `exit` (Chromium, `--grep @exit-m3`), ne v běžné sadě: potřebuje seed
# data a trvá přes minutu čekáním na vypršení limitu.
@exit @exit-m3 @stack
Požadavek: Exit M3

  Scénář: Kvíz od napsání po výsledky studenta, vypršení limitu a smazání kvízu na staging-like stacku
    Pokud staging-like stack má seed data kvízů
    Když učitelka "alice" napíše kvíz se všemi šesti typy otázek, vazbou na kapitolu a modelem koule, a publikuje ho
    Pak student "bart" kvíz najde ve výpisu kvízů i v kapitole v sekci "Ověřte si znalosti"
    Když student "bart" zodpoví první dvě otázky, zavře okno a pokračuje
    A otázku na model zodpoví jen písmenem a klávesnicí a zbylé otázky kromě otevřené
    A kvíz odešle s jednou nezodpovězenou otázkou
    Pak vidí výsledek s nezodpovězenou otázkou 3 a bez správných odpovědí
    Když učitelka "alice" povolí studentům správné odpovědi
    Pak student "bart" ve výsledku vidí správné odpovědi
    Když student "bart" spustí kvíz na čas, zodpoví otázku a zavře okno
    Pak server pokus po vypršení minutového limitu uzavře a výsledek ho označí jako odeslaný po vypršení času
    A uložená odpověď je ve výsledku vyhodnocená
    Když učitelka "alice" otevře výsledky svého kvízu
    Pak vidí výsledek studenta "bart" a v přehledu kvízu úspěšnost všech šesti otázek
    A výsledek kvízu na čas je mezi výsledky učitelky "alice" označený jako po vypršení času
    A učitelka "dana" výsledky cizího kvízu nevidí a jeho přehled se nenačte
    A model koule nejde smazat, protože ho používá kvíz
    Když učitelka "alice" kvíz smaže
    Pak výsledek studenta "bart" zůstane čitelný
    A dokumentace ukáže návody ke kvízům učitelce "alice" i studentovi "bart" podle rolí
