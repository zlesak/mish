# language: cs
# Výpis a detail kvízů (M3-7: #26, #58, #91; desky KvizyVypis, KvizDetail, KvizStavy). Publikovaný kvíz ke kapitole je
# z warm-upu (seed:quiz, lib/seed-quiz.ts); koncepty a kvízy bez kapitoly si každý scénář vytvoří přes API jako "alice" a
# na konci smaže (steps/kvizy.steps.ts). Student koncept nevidí ani ve výpisu, ani přes adresu (D7).
@quizzes @stack
Požadavek: Výpis a publikování kvízů

  Scénář: Student filtruje kvízy podle kapitoly a koncept ve výpisu nevidí
    Pokud existuje koncept kvízu a publikovaný kvíz bez kapitoly od učitelky "alice"
    Když student "bart" otevře výpis kvízů
    Pak vidí ve výpisu ukázkový kvíz a publikovaný kvíz bez kapitoly
    A ve výpisu není koncept kvízu
    Když ve filtrech vybere kapitolu ukázkové kapitoly
    Pak vidí ve výpisu jen ukázkový kvíz

  Scénář: Student otevře koncept kvízu přes adresu a dostane stránku o nenačtení
    Pokud existuje koncept kvízu a publikovaný kvíz bez kapitoly od učitelky "alice"
    Když student "bart" otevře adresu konceptu kvízu
    Pak vidí chybovou stránku "quizzes:detail.error.title" s textem "quizzes:detail.error.missing"

  Scénář: Učitelka v Moje koncepty vidí jen své koncepty
    Pokud existuje koncept kvízu a publikovaný kvíz bez kapitoly od učitelky "alice"
    Když učitelka "alice" otevře výpis kvízů
    Pak vidí ve výpisu koncept kvízu se štítkem "Koncept"
    Když přepne výpis na Moje koncepty
    Pak vidí ve výpisu jen koncept kvízu

  Scénář: Učitelka kvíz publikuje, student ho uvidí, po zrušení publikování zmizí
    Pokud existuje koncept kvízu a publikovaný kvíz bez kapitoly od učitelky "alice"
    Když učitelka "alice" otevře detail konceptu kvízu
    A klikne na "Publikovat"
    Pak detail nabízí "Zrušit publikování"
    A student "bart" vidí kvíz ve výpisu a v detailu tlačítko "Spustit kvíz"
    Když učitelka "alice" klikne na "Zrušit publikování" a potvrdí dialog
    Pak detail nabízí "Publikovat"
    A student "bart" kvíz ve výpisu nevidí a detail ukáže stránku o nenačtení
