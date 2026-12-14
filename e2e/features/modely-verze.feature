# language: cs
# Verze modelu (PV-7, #231; ADR 0009 R88; MOD-031, MOD-032, CH-038): textury a oblasti mají trvalá id, takže náhrada
# souborů modelu otázky kvízu ani odkazy kapitol nerozbije, když oblast jen změní barvu; odebranou oblast učitelka
# v dialogu dopadů ručně přiřadí k nové. Každý scénář si přes API založí vlastní publikovaný model alice, kvíz s otázkou
# na oblast „Rovník“ a kapitolu s odkazem na ni (a kvíz s kapitolou na konci smaže); náhradu dělá skutečný formulář.
@models @stack
Požadavek: Verze modelu: oblasti přežijí náhradu souborů

  Pozadí:
    Pokud je přihlášený uživatel "alice"
    A má publikovaný model s kvízem a kapitolou, které ukazují na oblast "Rovník"

  Scénář: Přebarvená oblast se přepojí sama, otázka i odkaz zůstanou platné
    Když nahradí texturu oblastí a CSV, ve kterém má oblast "Rovník" jinou barvu
    Pak dialog dopadů ukáže oblast "Rovník" mezi přepojenými se změnou barvy a ostatní oblasti jedním počtem
    A dialog dopadů nemá vážné nálezy axe ve světlém ani tmavém režimu
    Když uloží změny modelu i tak
    Pak oblast "Rovník" má barvu "#ffff00" a své původní id
    A otázka kvízu je platná
    A odkaz v kapitole vybere ve čtečce oblast "Rovník"

  Scénář: Odebranou oblast učitelka přiřadí k nové, otázka i odkaz zůstanou platné
    Když nahradí texturu oblastí a CSV, ve kterém je místo oblasti "Rovník" oblast "Ekvátor" jiné barvy
    Pak dialog dopadů ukáže oblast "Rovník" mezi odebranými a kvíz s rozbitou otázkou
    Když v dialogu dopadů přiřadí oblast "Rovník" k nové oblasti "Ekvátor"
    Pak dialog dopadů už kvíz s rozbitou otázkou neukazuje
    A dialog dopadů nemá vážné nálezy axe ve světlém ani tmavém režimu
    Když uloží změny modelu i tak
    Pak otázka kvízu je platná
    A oblast "Ekvátor" má id, které měla oblast "Rovník"
    A odkaz v kapitole vybere ve čtečce oblast "Ekvátor"
