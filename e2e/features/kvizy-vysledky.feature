# language: cs
# Výsledky kvízů (M3-10: #56, #48, #78, #91, R46, R49; deska KvizVysledky). Kvíz, kapitoly a odevzdaný pokus studenta
# "bart" si vytvoří worker přes API (lib/quiz-results.ts) a na konci smaže. Učitel vidí výsledky kvízů, které vlastní;
# jiný učitel ne (výpis je filtr, přehled je 403); správce čte vše (R49).
@quizzes @stack
Požadavek: Výsledky kvízů

  Scénář: Učitelka vidí výsledek studenta u svého kvízu a přehled kvízu
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "alice" otevře výsledky svého testovacího kvízu
    Pak ve výsledcích vidí výsledek studenta "bart" s 50 %
    Když otevře přehled kvízu z výsledku
    Pak přehled ukazuje 1 pokus, 1 studenta a průměr 50 %
    A přehled uvádí obě otázky s úspěšností 100 % a 0 %

  Scénář: Jiná učitelka výsledky cizího kvízu nevidí
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "dana" otevře výsledky svého testovacího kvízu
    Pak ve výsledcích není žádný výsledek
    Když otevře přehled testovacího kvízu přes adresu
    Pak přehled se nepodařilo načíst

  Scénář: Správce čte výsledky všech kvízů
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "carol" otevře výsledky svého testovacího kvízu
    Pak ve výsledcích vidí výsledek studenta "bart" s 50 %
    Když otevře přehled testovacího kvízu přes adresu
    Pak přehled ukazuje 1 pokus, 1 studenta a průměr 50 %

  Scénář: Student vidí jen své výsledky a cizí výsledek přes adresu nedostane
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "bart" otevře výsledky svého testovacího kvízu
    Pak ve výsledcích vidí výsledek bez sloupce Student s 50 %
    A student "bart" může číst svůj výsledek přes API a student "dana" ne

  Scénář: Student filtruje své výsledky podle kapitoly
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "bart" otevře své výsledky filtrované podle kapitoly kvízu
    Pak ve výsledcích vidí výsledek bez sloupce Student s 50 %
    A adresa nese filtr kapitoly

  Scénář: Kapitola ukazuje kvíz s posledním výsledkem a kapitola bez kvízů sekci nemá
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Když uživatel "bart" otevře testovací kapitolu s kvízem
    Pak kapitola nabízí v sekci "Ověřte si znalosti" testovací kvíz s posledním výsledkem 50 %
    Když uživatel "bart" otevře testovací kapitolu bez kvízů
    Pak kapitola nemá sekci "Ověřte si znalosti"

  # AN-4 (AN-020…AN-025, R75 1, R77): analysis of the questions comes with the overview from each student's first
  # attempt. One student is far below the thresholds (10 for discrimination, 5 for any detail), so the API gives the
  # shares only and names nobody; the UI of the teacher arrives with AN-5.
  Scénář: Přehled kvízu nese analýzu otázek z prvního pokusu a pod prahem nic neprozradí
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    Pak učitelka "alice" čte přehled kvízu přes API s analýzou z prvního pokusu bez detailů a bez osobních údajů
    A jiná učitelka "dana" čte přehled téhož kvízu přes API a dostane 403

  # PV-5 (#229, ADR 0009 R87, ASM-067, AN-064): Skupina a Kurz jen zužují výsledky a přehled, které učitel už vidí
  # (vlastník kvízu); vlastní skupina = její aktuální členové, cizí skupina je 404 jako neexistující (Q14 B), cizí kurz
  # 403. Skupiny a kurz si scénář založí přes API a na konci smaže.
  Scénář: Učitelka zúží výsledky a přehled kvízu na svou skupinu a svůj kurz
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    A učitelka "alice" má skupinu se studentem "bart", prázdnou skupinu a kurz zpřístupněný skupině se studentem
    Když uživatel "alice" otevře výsledky testovacího kvízu a ve Filtrech zvolí skupinu se studentem
    Pak ve výsledcích vidí výsledek studenta "bart" s 50 %
    A adresa nese filtr skupiny se studentem
    Když otevře výsledky testovacího kvízu zúžené na prázdnou skupinu
    Pak výsledky říkají, že studenti skupiny nebo kurzu zatím nic neodevzdali
    Když otevře výsledky testovacího kvízu zúžené na svůj kurz
    Pak ve výsledcích vidí výsledek studenta "bart" s 50 %
    Když otevře přehled testovacího kvízu zúžený na skupinu se studentem
    Pak přehled ukazuje 1 pokus, 1 studenta a průměr 50 %
    Když otevře přehled testovacího kvízu zúžený na prázdnou skupinu
    Pak přehled říká, že studenti skupiny nebo kurzu kvíz zatím nevyplnili

  Scénář: Skupina jiné učitelky ve filtru je jako neexistující a filtr nic nerozšíří
    Pokud student "bart" odevzdal kvíz učitelky "alice" s jednou správnou odpovědí ze dvou
    A učitelka "dana" má skupinu se studentem "bart"
    Pak učitelka "alice" s filtrem skupiny učitelky "dana" dostane přes API 404 u výsledků i přehledu a dopad studia je za celý kvíz
    A učitelka "dana" s filtrem své skupiny nevidí výsledek kvízu učitelky "alice" a přehled dostane 403
    Když uživatel "alice" otevře výsledky testovacího kvízu zúžené na skupinu učitelky "dana"
    Pak výsledky říkají, že skupinu nebo kurz z filtru nelze použít
