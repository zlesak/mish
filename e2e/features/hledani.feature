# language: cs
# Hledání napříč kapitolami s úryvky (PV-11, #53; SRC-022, SRC-023, SRC-024). Učitelka "alice" má publikovanou
# kapitolu se slovem ve druhé podkapitole a koncept se stejným slovem. Student "bart" ve výpisu kapitol zapne Hledat v
# obsahu: najde jen publikovanou kapitolu s úryvkem a zvýrazněným slovem a z úryvku se dostane přímo do podkapitoly,
# kde čtečka slovo hledá. Koncept ani jeho text mu hledání neukáže; jeho autorka ho najde. Data si scénář vytvoří
# přes API (lib/search.ts) a po sobě je smaže. Běží proti compose stacku, chromium.
@search @stack
Požadavek: Hledání v obsahu kapitol s úryvky

  Scénář: Student najde slovo v obsahu a z úryvku otevře jeho podkapitolu se zvýrazněním
    Pokud učitelka "alice" má publikovanou kapitolu a koncept se stejným slovem v textu
    Když student "bart" ve výpisu kapitol hledá to slovo bez diakritiky v obsahu
    Pak vidí jen publikovanou kapitolu s úryvkem, ve kterém je slovo zvýrazněné
    A text konceptu ve výsledcích není
    Když otevře úryvek
    Pak je čtečka na druhé podkapitole a hledání v kapitole ukazuje první výskyt slova

  Scénář: Autorka najde i svůj koncept
    Pokud učitelka "alice" má publikovanou kapitolu a koncept se stejným slovem v textu
    Když učitelka "alice" ve výpisu kapitol hledá to slovo bez diakritiky v obsahu
    Pak vidí obě kapitoly a úryvek konceptu nese jeho vlastní slovo

  Scénář: Výsledky hledání v obsahu nemají vážné nedostatky přístupnosti
    Pokud učitelka "alice" má publikovanou kapitolu a koncept se stejným slovem v textu
    Když student "bart" ve výpisu kapitol hledá to slovo bez diakritiky v obsahu
    Pak na výsledcích hledání není vážný problém přístupnosti
