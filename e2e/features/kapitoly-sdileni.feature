# language: cs
# Sdílení kapitoly s jiným učitelem (ADR 0010, #393; CRS-034…038, R99–R103). Učitelka "alice" má publikovanou kapitolu,
# kterou žádný student sám číst nesmí (její jediné zpřístupnění patří prázdné skupině). V panelu „Spolupracovníci“ ji
# nasdílí učitelce "dana" s právem „Smí použít v kurzech“; "dana" ji dá do svého kurzu a kurz zpřístupní studentovi
# "bart", který ji pak v kurzu čte. Když "alice" sdílení zruší, zpřístupnění kurzu "dany" kapitolu přestane zahrnovat:
# "bart" o ni přijde (404), v kurzu "dany" kapitola zůstane, jen pro něj už není (R102).
# Druhý scénář je krok 2 (#394; CH-046, CH-048, O1, O3): "alice" dá "daně" v panelu právo „Upravovat“; "dana" kapitolu
# upraví a uloží, v historii verzí je u verze jméno, kdo ji uložil, publikovat ani smazat nesmí; po odebrání práva její
# další uložení server odmítne (403).
# Data si scénáře vytvoří přes API (lib/courses.ts) a po sobě je smažou. Běží proti compose stacku, chromium.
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

  Scénář: Spoluautorka kapitolu upraví, publikovat nesmí a po odebrání práva ji už neuloží
    Pokud učitelka "alice" má publikovanou kapitolu, kterou žádný student sám číst nesmí
    A učitelka "alice" kapitolu v panelu Spolupracovníci nasdílí učitelce "dana"
    Když učitelka "alice" učitelce "dana" v panelu Spolupracovníci změní právo na Upravovat
    A učitelka "dana" kapitolu v editoru přejmenuje a uloží
    A učitelka "alice" kapitolu uloží znovu
    Pak učitelka "dana" v historii verzí vidí, že jednu verzi uložila "Dana"
    A učitelka "dana" kapitolu nesmí publikovat ani smazat
    Když učitelka "alice" učitelce "dana" právo odebere
    Pak učitelka "dana" kapitolu už neuloží
