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
