# language: cs
# Prohlídka systému (#456): po prvním přihlášení přehled prohlídku nabídne (sama se nikdy nespustí), z nabídky účtu jde
# kdykoli spustit znovu. Prohlídka učitele jde po hlavní navigaci (Přehled · Modely · Kapitoly · Kvízy · Kurzy – nejdřív
# skupiny, pak kurz – a sdílení) a každý krok je nemodální dialog u svého cíle; axe kontroluje každý krok. Stav „viděno“
# je v prohlížeči (localStorage) pro uživatele a verzi prohlídky; sezení z warm-upu nese jen cookies, takže každý scénář
# začíná jako po prvním přihlášení. Scénáře nic nevytvářejí ani nemění (prohlídka data nemění); seznamy, na které kroky
# ukazují, plní základní seed (zveřejněné modely, kapitoly a kvízy čitelné všemi). Běží proti compose stacku.
@tour @stack
Požadavek: Prohlídka systému

  Scénář: Učitelka si nabízenou prohlídku spustí a projde ji celou
    Pokud je přihlášený uživatel "alice"
    A otevře stránku "/dashboard"
    Pak přehled nabízí prohlídku systému a ta se sama nespustila
    Když na přehledu prohlídku spustí
    Pak projde všechny kroky prohlídky učitele po hlavní navigaci a každý krok je bez porušení přístupnosti
    A po dokončení prohlídka zmizí a přehled ji už nenabízí

  Scénář: Student nabízenou prohlídku odmítne a znovu mu ji systém nenabídne
    Pokud je přihlášený uživatel "erik"
    A otevře stránku "/dashboard"
    Pak přehled nabízí prohlídku systému a ta se sama nespustila
    Když nabídku prohlídky odmítne
    Pak přehled prohlídku nenabízí
    Když otevře stránku "/dashboard"
    Pak přehled prohlídku nenabízí

  Scénář: Prohlídku jde spustit znovu z nabídky účtu a Escape ji ukončí
    Pokud je přihlášený uživatel "bart"
    A otevře stránku "/models"
    Když v nabídce účtu zvolí prohlídku systému
    Pak prohlídka začne uvítáním na přehledu a uvítání je bez porušení přístupnosti
    Když v prohlídce stiskne Escape
    Pak prohlídka skončí a fokus je zpátky na tlačítku účtu

  Scénář: Student projde svou prohlídku a každý krok je přístupný
    Pokud je přihlášený uživatel "erik"
    A otevře stránku "/dashboard"
    Pak přehled nabízí prohlídku systému a ta se sama nespustila
    Když na přehledu prohlídku spustí
    Pak projde kroky prohlídky "studenta" a každý krok je bez porušení přístupnosti
    A po dokončení prohlídka zmizí a přehled ji už nenabízí

  Scénář: Administrátorka projde prohlídku studenta a navíc kroky správy
    Pokud je přihlášený uživatel "carol"
    A otevře stránku "/dashboard"
    Pak přehled nabízí prohlídku systému a ta se sama nespustila
    Když na přehledu prohlídku spustí
    Pak projde kroky prohlídky "administrátorky" a každý krok je bez porušení přístupnosti
    A po dokončení prohlídka zmizí a přehled ji už nenabízí

  # #474: na telefonu (320 × 800 i 320 × 568) je nahoře informace o cookies i nabídka; navigace a účet jsou ve sbaleném
  # menu, takže se jejich kroky přeskočí a „Krok X z Y“ je nepočítá. Prohlídka pak běží na 320 × 568.
  Scénář: Na telefonu nabídku nezakrývá informace o cookies a počítadlo kroků počítá jen ukázané kroky
    Pokud je přihlášený uživatel "alice"
    A na telefonu otevře stránku "/dashboard"
    Pak nabídku prohlídky nezakrývá informace o cookies a jde ovládat
    Když na přehledu prohlídku spustí
    Pak projde prohlídku učitele na telefonu a „Krok X z Y“ počítá jen ukázané kroky tam i zpátky
