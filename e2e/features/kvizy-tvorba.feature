# language: cs
# Tvorba a úprava kvízu učitelkou (M3-8: #90, #58, #71, #72, #75, #41, #46; deska KvizEditor, KvizStavy). Modely z warm-upu
# (seed:model: publikovaná koule s oblastmi, seed:chapter: model v konceptu); kvíz a model, které si scénář vytvoří, se na
# konci smažou (lib/quiz-editor-fixture.ts).
@quizzes @stack
Požadavek: Tvorba kvízu

  Scénář: Učitelka vytvoří kvíz se všemi šesti typy otázek, publikuje ho a student dostane jen souhrn bez klíče
    Pokud učitelka "alice" otevře editor nového kvízu
    Když vyplní základ kvízu
    A vyplní první otázku s jednou správnou odpovědí
    A přidá otázku s více správnými odpověďmi
    A přidá otevřenou otázku s uznávanými odpověďmi "linea aspera" a "drsná čára"
    A přidá přiřazovací otázku se dvěma dvojicemi
    A přidá seřazovací otázku a třetí položku posune nahoru klávesnicí
    A přidá otázku na texturu s výchozím modelem a oblastí "Rovník"
    Pak Kontrola hlásí, že je kvíz vyplněný správně
    Když uloží a publikuje kvíz
    Pak je učitelka na stránce nového kvízu
    A student "bart" dostane souhrn kvízu bez otázek a bez klíče
    A uložený kvíz má šest otázek, klíč řazení v pořadí autora a otevřenou otázku bez rozlišení velikosti písmen

  Scénář: Učitelka upraví svůj koncept, klíč vidí v editoru a uložením se zachovají id položek
    Pokud učitelka "alice" otevře svůj koncept kvízu v editoru
    Pak v první otázce je správná druhá možnost
    Když přepíše název kvízu a přidá první otázce třetí možnost
    A uloží kvíz jako koncept
    Pak zůstane v editoru kvízu s uloženým konceptem
    A uložený kvíz má novou verzi a původní položky mají stejná id

  Scénář: Prázdný kvíz nejde uložit ani publikovat a Kontrola ukáže na pole, které chybí
    Pokud učitelka "alice" otevře editor nového kvízu
    Když zkusí kvíz publikovat
    Pak vidí, že kvíz nejde publikovat, a na server se nic neodeslalo
    Když v Kontrole zvolí první chybu
    Pak je v poli názvu kvízu kurzor

  Scénář: Kontrola nepustí publikovat kvíz s modelem v konceptu, uložit koncept ale dovolí
    Pokud učitelka "alice" otevře svůj koncept kvízu s modelem v konceptu v editoru
    Pak Kontrola hlásí u otázky 2, že je model koncept
    Když zkusí kvíz publikovat
    Pak vidí, že kvíz nejde publikovat, a na server se nic neodeslalo
    Když uloží kvíz jako koncept
    Pak zůstane v editoru kvízu s uloženým konceptem

  Scénář: Model, který se mezitím přestal publikovat, vrátí chybu serveru k otázce
    Pokud učitelka "alice" otevře koncept kvízu s vlastním publikovaným modelem v editoru
    A model mezitím přestane být publikovaný
    Když zkusí kvíz publikovat
    Pak se koncept uloží a editor u otázky 2 ukáže chybu serveru, že model je koncept

  Scénář: Přidání a odstranění otázky klávesnicí vrací kurzor na otázku
    Pokud učitelka "alice" otevře editor nového kvízu
    Když klávesnicí přidá otevřenou otázku
    Pak je kurzor v hlavičce otázky 2
    Když klávesnicí odstraní otázku 2
    Pak je kurzor v hlavičce otázky 1

  Scénář: Druhé uložení téhož kvízu ve dvou oknech dostane dialog o změně
    Pokud učitelka "alice" otevře svůj koncept kvízu v editoru ve dvou oknech
    Když v prvním okně přejmenuje kvíz a uloží koncept
    A ve druhém okně přejmenuje kvíz a uloží koncept
    Pak druhé okno ukáže dialog o změně kvízu "Kvíz se mezitím změnil"

  Scénář: Nápovědu k otevřené otázce, kterou učitelka napíše, student čte u pole odpovědi (#1045)
    Pokud učitelka "alice" otevře svůj koncept kvízu v editoru
    Když přidá otevřenou otázku s nápovědou "Odpovězte latinsky." a odpovědí "femur"
    A uloží a publikuje kvíz
    Pak je učitelka na stránce kvízu
    A student "bart" čte u otázky 2 nápovědu "Odpovězte latinsky." a odpoví "femur"
