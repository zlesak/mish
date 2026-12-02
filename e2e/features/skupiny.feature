# language: cs
# Skupiny a zpřístupnění kapitoly (V11-8, #120; R60–R62, CRS-016…019; DoD #120 v řezu). Učitel "alice" v rozhraní založí
# skupinu, přidá "barta", kapitolu zpřístupní jen skupině (odebere „všem přihlášeným“); "bart" ji vidí, "erik" (v žádné
# skupině) ne; alice vygeneruje kód, "erik" se jím zapíše a kapitolu uvidí. Kapitolu i skupinu si každý scénář vytvoří
# sám (lib/groups.ts) a po sobě je smaže. Běží proti compose stacku, chromium.
@groups @stack
Požadavek: Skupiny a zpřístupnění kapitoly

  Scénář: Zpřístupnění skupině vidí její člen, jiný student ne, a kód pro zápis přidá dalšího
    Pokud učitel "alice" má vlastní publikovanou kapitolu
    Když založí skupinu na stránce Skupiny
    A přidá do skupiny studenta "bart"
    A v detailu kapitoly odebere zpřístupnění všem přihlášeným a zpřístupní ji jen té skupině
    Pak student "bart" kapitolu vidí
    A student "erik" kapitolu nevidí
    Když učitel "alice" vygeneruje skupině kód pro zápis
    A student "erik" se zapíše tím kódem
    Pak student "erik" kapitolu vidí

  Scénář: Nové stránky skupin nemají vážné nedostatky přístupnosti
    Pokud učitel "alice" má vlastní publikovanou kapitolu
    Když založí skupinu na stránce Skupiny
    Pak na stránkách Skupiny, detailu skupiny a Zapsat se kódem není vážný problém přístupnosti
    A v detailu kapitoly není vážný problém přístupnosti panelu Zpřístupnění
