# language: cs
# Sdílení kapitoly s jiným učitelem (ADR 0010, #393; CRS-034…038, R99–R103). Učitelka "alice" má publikovanou kapitolu,
# kterou žádný student sám číst nesmí (její jediné zpřístupnění patří prázdné skupině). V panelu „Spolupracovníci“ ji
# nasdílí učitelce "dana" s právem „Smí použít v kurzech“; "dana" ji dá do svého kurzu a kurz zpřístupní studentovi
# "bart", který ji pak v kurzu čte. Když "alice" sdílení zruší, zpřístupnění kurzu "dany" kapitolu přestane zahrnovat:
# "bart" o ni přijde (404), v kurzu "dany" kapitola zůstane, jen pro něj už není (R102).
# Data si scénář vytvoří přes API (lib/courses.ts) a po sobě je smaže. Běží proti compose stacku, chromium.
@courses @stack
Požadavek: Sdílení kapitoly s učitelem

  Scénář: Sdílená kapitola v cizím kurzu je studentovi přístupná, dokud ji vlastnice sdílí
    Pokud učitelka "alice" má publikovanou kapitolu, kterou žádný student sám číst nesmí
    Když učitelka "alice" kapitolu v panelu Spolupracovníci nasdílí učitelce "dana"
    A učitelka "dana" kapitolu dá do svého kurzu a kurz zpřístupní studentovi "bart"
    Pak student "bart" v kurzu učitelky "dana" kapitolu čte
    Když učitelka "alice" učitelku "dana" z panelu Spolupracovníci odebere
    Pak student "bart" kapitolu ztratí a v kurzu učitelky "dana" ji už nevidí
    A kapitola v kurzu učitelky "dana" zůstala
