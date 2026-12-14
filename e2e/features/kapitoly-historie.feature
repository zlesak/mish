# language: cs
# Historie verzí kapitoly (PV-13, zlesak/mish#54, R92; CH-042–CH-045): každé uložení obsahu odloží předchozí stav do
# historie (nejvýš 20 verzí, 180 dní). Učitelka si dřívější verzi prohlédne jen ke čtení a obnoví ji po potvrzení;
# obnovení je další uložení (stav před ním zůstane v historii). Koncept si scénář vytvoří přes API a na konci smaže.
@chapters @stack
Požadavek: Historie verzí kapitoly

  Scénář: Učitelka v historii najde dřívější verzi, prohlédne si ji a obnoví ji
    Pokud učitelka "alice" otevře svůj koncept kapitoly v editoru
    A kapitolu přejmenuje, uloží koncept a znovu otevře editor
    Když v editoru otevře historii verzí
    Pak seznam ukazuje verzi 1 s původním názvem kapitoly
    A dialog historie nemá vážné ani kritické chyby přístupnosti
    Když si zobrazí verzi 1
    Pak náhled ukazuje původní název a text kapitoly jen ke čtení
    A dialog historie nemá vážné ani kritické chyby přístupnosti
    Když verzi obnoví a obnovení potvrdí
    Pak editor ukazuje původní název kapitoly
    A historie verzí ukazuje i přejmenovanou verzi
