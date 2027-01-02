# language: cs
# Přehled po přihlášení (V11-10: #63, R54, R55; NAV-005, QZ-047, ASM-065; PV-8: #233, NAV-010, CH-039). Stránka /dashboard je líná stránka shellu, úvodní
# stránka / zůstává veřejná. Každý blok má vlastní dotaz, skeleton, prázdný stav a chybu (chyby bloků pokrývají testy
# komponent s falešným API). Data obou rolí vytvoří worker přes API (lib/dashboard.ts) a po testu je smaže; učitelka alice
# správkyně s vlastními daty je carol (bez role učitele; má rozečtené a rozepsané jako student), erik je student, který ještě nic nečetl ani nevyplnil. Běží proti compose
# stacku v Chromiu; přístupnost kontroluje axe.
@dashboard @stack
Požadavek: Přehled po přihlášení

  Scénář: Návštěvník se přihlásí na úvodní stránce a skončí na přehledu
    Pokud nepřihlášený návštěvník otevře stránku "/"
    Když se přihlásí z menu účtu jako "bart"
    Pak je na přehledu
    A v hlavní navigaci je odkaz na přehled označený jako aktuální stránka

  Scénář: Správkyně má na přehledu své úkoly a pod nimi, co sama rozečetla a rozepsala, a naváže tam, kde skončila
    Pokud správkyně "carol" má rozečtenou kapitolu učitelky "alice" a rozepsaný pokus jejího kvízu
    Když uživatel "carol" otevře přehled
    Pak vidí blok „Správa“, rozečtené a rozepsané a žádné výsledky ani bloky učitele
    A v bloku „Pokračovat ve čtení“ je jeho kapitola s postupem 2 z 3
    A v bloku „Pokračovat ve čtení“ není jeho dočtená kapitola
    A v bloku „Kvízy k vyplnění“ je jeho rozepsaný kvíz
    A přehled nehlásí žádnou chybu bloku
    A stránka přehledu nemá závažné porušení přístupnosti
    Když klikne u své kapitoly na Pokračovat
    Pak otevře se jeho kapitola na poslední přečtené podkapitole
    Když uživatel "carol" otevře přehled
    A klikne u svého rozepsaného kvízu na Dokončit
    Pak otevře se jeho běžící pokus bez zahájení nového

  Scénář: Student, který ještě nic nečetl ani nevyplnil, vidí prázdné stavy bez chyby
    Pokud nepřihlášený návštěvník otevře stránku "/dashboard"
    Když se na přihlašovacím formuláři přihlásí jako "erik"
    Pak je na přehledu
    A bloky „Pokračovat ve čtení“ a „Poslední výsledky“ ukazují prázdný stav
    A má blok „Moje kurzy“
    A přehled nehlásí žádnou chybu bloku

  Scénář: Učitelka vidí jen své koncepty, kvíz k opravě a kvíz, který odevzdal student
    Pokud učitelka "alice" má koncept kvízu, kvíz s nálezem a kvíz, který odevzdal student, a učitelka "dana" má vlastní koncept
    Když uživatel "alice" otevře přehled
    Pak vidí čtyři bloky přehledu učitele včetně Moje kurzy a žádný blok studenta
    A „Moje koncepty“ ukazují její koncept kvízu a ne koncept "dana"
    A „Vyžaduje pozornost“ ukazuje její kvíz s nálezem a odkaz na jeho opravu
    A „Vyžaduje pozornost“ ukazuje celkový počet a odkaz na všechny kvízy s problémy
    Když klikne v bloku „Vyžaduje pozornost“ na odkaz na všechny kvízy s problémy
    Pak výpis kvízů je filtrovaný na kvízy s problémy a obsahuje její kvíz s nálezem
    Když uživatel "alice" otevře přehled
    A „Nově odevzdané kvízy“ ukazují kvíz, který odevzdal student, s průměrem a nejhorší otázkou
    A přehled nehlásí žádnou chybu bloku
    A stránka přehledu nemá závažné porušení přístupnosti

  Scénář: Na telefonu je první blok studenta v prvním zobrazení
    Když má okno telefonu 390 × 844
    A uživatel "erik" otevře přehled
    Pak blok "Pokračovat ve čtení" začíná v prvním zobrazení

  Scénář: Na telefonu jsou úkoly správkyně v prvním zobrazení
    Když má okno telefonu 390 × 844
    A uživatel "carol" otevře přehled
    Pak blok "Správa" začíná v prvním zobrazení

  Scénář: Na telefonu je první blok učitelky v prvním zobrazení
    Pokud učitelka "alice" má koncept kvízu, kvíz s nálezem a kvíz, který odevzdal student, a učitelka "dana" má vlastní koncept
    Když má okno telefonu 390 × 844
    A uživatel "alice" otevře přehled
    Pak blok "Vyžaduje pozornost" začíná v prvním zobrazení
