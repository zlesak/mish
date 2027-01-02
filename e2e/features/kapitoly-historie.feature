# language: cs
# Historie verzí kapitoly (PV-13, zlesak/mish#54, R92; CH-042–CH-045): každé uložení obsahu odloží předchozí stav do
# historie (nejvýš 20 verzí, 180 dní). Na stránce historie (CH-081, CH-082) učitelka porovná dřívější verzi se
# současnou a obnoví ji po potvrzení; obnovení je další uložení (stav před ním zůstane v historii). Koncept si scénář
# vytvoří přes API a na konci smaže.
@chapters @stack
Požadavek: Historie verzí kapitoly

  Scénář: Učitelka v historii porovná dřívější verzi se současnou, pojmenuje ji a obnoví
    Pokud učitelka "alice" otevře svůj koncept kapitoly v editoru
    A kapitolu přejmenuje, uloží koncept a znovu otevře editor
    Když v editoru otevře historii verzí
    Pak seznam ukazuje verzi 1
    A porovnání ukazuje změnu názvu kapitoly jen ke čtení
    A stránka historie nemá vážné ani kritické chyby přístupnosti
    Když verzi 1 pojmenuje "Před přejmenováním"
    Pak seznam ukazuje, že verze "Před přejmenováním" se neodstraní
    Když verzi 1 obnoví a obnovení potvrdí
    Pak editor ukazuje původní název kapitoly
    A historie verzí ukazuje i přejmenovanou verzi
