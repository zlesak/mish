# language: cs
# Fulltextové hledání ve výpisu kapitol (SRC-007, SRC-008; #462: jediné hledání výpisu, bez přepínače a bez úryvků).
# Učitelka "alice" má publikovanou kapitolu se slovem jen v textu druhé podkapitoly (ne v názvu) a koncept se stejným
# slovem. Student "bart" slovo zadá do hledání ve výpisu kapitol bez diakritiky a najde jen publikovanou kapitolu;
# koncept mu hledání neukáže. Autorka najde obě a filtr výpisu výsledek dál zúží. Data si scénář vytvoří přes API
# (lib/search.ts) a po sobě je smaže. Běží proti compose stacku, chromium.
@search @stack
Požadavek: Hledání v textu kapitol ve výpisu

  Scénář: Student najde kapitolu podle slova, které je jen v jejím textu
    Pokud učitelka "alice" má publikovanou kapitolu a koncept se stejným slovem v textu
    Když student "bart" ve výpisu kapitol hledá to slovo bez diakritiky
    Pak ve výpisu vidí jen publikovanou kapitolu
    A koncept ve výpisu není
    Když otevře nalezenou kapitolu
    Pak je ve čtečce té kapitoly

  Scénář: Autorka najde i svůj koncept a filtr výsledek zúží
    Pokud učitelka "alice" má publikovanou kapitolu a koncept se stejným slovem v textu
    Když učitelka "alice" ve výpisu kapitol hledá to slovo bez diakritiky
    Pak ve výpisu vidí obě kapitoly
    Když zvolí zobrazit jen své koncepty
    Pak ve výpisu vidí jen koncept

  Scénář: Výpis kapitol s výsledkem hledání nemá vážné nedostatky přístupnosti
    Pokud učitelka "alice" má publikovanou kapitolu a koncept se stejným slovem v textu
    Když student "bart" ve výpisu kapitol hledá to slovo bez diakritiky
    Pak na výpisu kapitol není vážný problém přístupnosti
