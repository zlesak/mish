# language: cs
# Vyplňování kvízu studentem (M3-9: #89, #41, R44, R47, R48; desky Kvízy 3, 4, 7, 8). Kvíz si každý scénář založí
# přes API jako alice (lib/quiz-player-fixture.ts) nad seed modelem warm-upu; seed:quiz přijde s M3-7 stage 2.
# Skutečné vypršení minutového limitu (automatické odeslání i uzavření serverem) je ve specs/quiz-network.spec.ts
# (jen Chromium); tady je uzavření pokusu jinde, bez čekání na hodiny.
@quizzes @stack
Požadavek: Vyplnění kvízu

  Scénář: Student vyplní kvíz po jedné otázce, otázku na model zodpoví klávesnicí a odešle s nezodpovězenou otázkou
    Pokud učitelka "alice" publikovala kvíz se všemi typy otázek
    A student "bart" otevře vyplňování toho kvízu
    Pak vidí otázku 1 z 6 a postup "Zodpovězeno 0 z 6"
    A stránka nemá závažné chyby přístupnosti
    Když zodpoví otázky 1, 2, 4 a 5
    A otázku na model zodpoví jen klávesnicí písmenem "B"
    Pak čísla otázek ukazují nezodpovězenou jen otázku 3
    Když přejde na shrnutí
    Pak shrnutí vypisuje k doplnění jen otázku 3
    A shrnutí nemá závažné chyby přístupnosti
    Když kvíz opravdu odešle
    Pak vidí výsledek kvízu a hlášku "quiz-player:result.hiddenTitle"
    A stránka nemá závažné chyby přístupnosti
    A otázka 3 výsledku je "quiz-player:result.outcome.unanswered"

  Scénář: Odškrtnutá odpověď a neposunuté řazení zůstanou nezodpovězené (#250, #1000)
    Pokud učitelka "alice" publikovala kvíz se všemi typy otázek
    A student "bart" otevře vyplňování toho kvízu
    Když zodpoví otázky 1, 3 a 4
    A u otázky 2 zaškrtne a zase odškrtne možnost kliknutím na její text
    Pak otázka 2 je nezodpovězená ve stavu, v číslech i v postupu "Zodpovězeno 3 z 6"
    A stránka nemá závažné chyby přístupnosti
    Když přejde na shrnutí
    Pak shrnutí vypisuje k doplnění otázky "2, 5, 6"
    Když otevře otázku 5 a bez posunu přejde na další otázku
    A otázku na model zodpoví jen klávesnicí písmenem "B"
    A přejde na shrnutí
    Pak shrnutí vypisuje k doplnění jen otázky 2 a 5
    Když kvíz opravdu odešle
    Pak vidí výsledek kvízu a hlášku "quiz-player:result.hiddenTitle"
    A otázka 2 výsledku je "quiz-player:result.outcome.unanswered"

  Scénář: Po zavření okna student pokračuje se stejnými odpověďmi a čas běží dál
    Pokud učitelka "alice" publikovala kvíz se všemi typy otázek
    A student "bart" otevře vyplňování toho kvízu
    Když zodpoví otázky 1 a 2
    A zavře okno a kvíz otevře znovu
    Pak vidí nabídku pokračovat se zodpovězenými 2 z 6 otázek
    Když pokračuje v kvízu
    Pak otázky 1 a 2 mají uložené odpovědi a odpočet pokračuje

  Scénář: Pokus uzavřený mezitím jinde dovede studenta k výsledku
    Pokud učitelka "alice" publikovala kvíz se všemi typy otázek
    A student "bart" otevře vyplňování toho kvízu
    Když pokus mezitím skončí v jiném okně
    A student změní odpověď na otázku 1
    Pak vidí dialog "quiz-player:player.closed.title"
    Když otevře výsledek z dialogu
    Pak vidí výsledek kvízu a hlášku "quiz-player:result.hiddenTitle"

  Scénář: Na telefonu je otázka s modelem i listováním vidět bez rolování
    Pokud učitelka "alice" publikovala kvíz se všemi typy otázek
    A student "bart" na mobilu otevře vyplňování toho kvízu
    Když přejde na otázku 6
    Pak na výšku telefonu i tabletu je vidět otázka, model, listování a vybrané písmeno

  Scénář: Na mobilu je model nad písmeny a nic nepřetéká
    Pokud učitelka "alice" publikovala kvíz se všemi typy otázek
    A student "bart" na mobilu otevře vyplňování toho kvízu
    Když přejde na otázku 6
    Pak model je nad volbou písmen a stránka nepřetéká do šířky
    A stránka nemá závažné chyby přístupnosti
    Když přejde na shrnutí
    Pak stránka nepřetéká do šířky
