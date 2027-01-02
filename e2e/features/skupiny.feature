# language: cs
# Skupiny a zpřístupnění kapitoly a kurzu (V11-8, #120; R60–R62, CRS-005, CRS-016…019; DoD #120 v řezu). Skupiny jsou
# od #457 v remote courses (/courses/groups, /courses/join), učitel je od #1060 má v hlavní navigaci. Učitel "alice" tam
# založí skupinu, přidá "barta", kapitolu zpřístupní jen skupině (odebere „všem přihlášeným“); "bart" ji vidí, "erik"
# (v žádné skupině) ne; alice vygeneruje kód, "erik" se jím v Kurzech zapíše a kapitolu uvidí. Ve druhém scénáři alice
# skupině zpřístupní kurz v jeho editoru. Kapitolu, kurz i skupinu si každý scénář vytvoří sám (lib/groups.ts,
# lib/courses.ts) a po sobě je smaže. Běží proti compose stacku, chromium.
@groups @stack
Požadavek: Skupiny a zpřístupnění kapitoly a kurzu

  Scénář: Zpřístupnění skupině vidí její člen, jiný student ne, a kód pro zápis přidá dalšího
    Pokud učitel "alice" má vlastní publikovanou kapitolu
    Když v hlavní navigaci zvolí Skupiny a založí tam skupinu
    A přidá do skupiny studenta "bart"
    A v detailu kapitoly odebere zpřístupnění všem přihlášeným a zpřístupní ji jen té skupině
    Pak student "bart" kapitolu vidí
    A student "erik" kapitolu nevidí
    Když učitel "alice" vygeneruje skupině kód pro zápis
    A student "erik" se v Kurzech zapíše tím kódem v okně Zapsat se kódem
    Pak student "erik" kapitolu vidí

  Scénář: Učitel v Kurzech založí skupinu a zpřístupní jí kurz; člen kurz má v Moje kurzy, jiný student ne
    Pokud učitel "alice" má vlastní publikovaný kurz, jehož kapitolu žádný student sám číst nesmí
    Když v hlavní navigaci zvolí Skupiny a založí tam skupinu
    A přidá do skupiny studenta "bart"
    A v editoru kurzu zpřístupní kurz té skupině
    Pak student "bart" ten kurz v Kurzech má
    A student "erik" ten kurz v Kurzech nemá

  Scénář: Nové stránky skupin nemají vážné nedostatky přístupnosti
    Pokud učitel "alice" má vlastní publikovanou kapitolu
    Když v hlavní navigaci zvolí Skupiny a založí tam skupinu
    Pak na stránkách Skupiny, detailu skupiny a Zapsat se kódem není vážný problém přístupnosti
    A v detailu kapitoly není vážný problém přístupnosti panelu Zpřístupnění
