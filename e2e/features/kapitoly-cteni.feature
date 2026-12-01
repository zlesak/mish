# language: cs
# Čtení kapitoly studentem (M2-8: #48, #50, R25, R39; desky KDetail, KStavy). Kapitolu s modely vytvoří warm-up
# (seed:chapter, lib/seed-chapter.ts), koncept kapitoly si vytvoří každý worker (lib/chapters.ts); podkapitoly jsou
# nadpisy 1. úrovně (CH-015) a model podkapitoly se mění s ní. Běží proti compose stacku ve všech třech prohlížečích.
@chapters @stack
Požadavek: Čtení kapitoly

  Scénář: Student přejde na třetí podkapitolu pruhem postupu i přes Obsah kapitoly a obnovení ji zachová
    Pokud student "bart" otevře publikovanou testovací kapitolu
    A vidí podkapitolu 1 s modelem "hlavni"
    Když klikne v pruhu postupu na podkapitolu 3
    Pak vidí podkapitolu 3 s modelem "podkapitola"
    A adresa nese podkapitolu 3
    Když obnoví stránku kapitoly
    Pak vidí podkapitolu 3 s modelem "podkapitola"
    Když v Obsahu kapitoly vybere podkapitolu 2
    Pak vidí podkapitolu 2 s modelem "hlavni"
    A adresa nese podkapitolu 2

  Scénář: Koncept kapitoly student nevidí
    Pokud student "bart" otevře testovací koncept kapitoly
    Pak vidí stránku "chapters:reader.error.title" s textem "chapters:reader.error.missing"

  Scénář: Model podkapitoly v konceptu není dostupný, text jde číst dál
    Pokud student "bart" otevře publikovanou testovací kapitolu na podkapitole 4
    Pak vidí hlášku "chapters:reader.model.unavailable.title"
    A text podkapitoly 4 jde číst

  # Postup čtení (V11-4, #88, R56; CH-030, CH-031): vlastní publikovaná kapitola testu, aby postup nikdo jiný neměnil.
  # Podkapitoly jsou krátké, takže jejich konec je vidět hned po otevření; zápisy jdou nejvýš jednou za 10 s.
  Scénář: Student přečte dvě podkapitoly, odejde a kapitola se mu otevře na poslední i s postupem
    Pokud student "bart" otevře svou testovací kapitolu bez podkapitoly
    Pak vidí v ní podkapitolu 1
    Když v ní klikne v pruhu postupu na podkapitolu 2
    Pak server si pamatuje jako poslední podkapitolu 2 a přečtených 2
    Když odejde na výpis kapitol
    A znovu otevře svou testovací kapitolu bez podkapitoly
    Pak adresa nese svou podkapitolu 2
    A pruh postupu hlásí přečteno 2 z 3
    A podkapitoly 1 a 2 v pruhu postupu jsou označené jako přečtené
