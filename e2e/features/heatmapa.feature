# language: cs
# Heatmapa výběrů oblastí (PV-9, #326; ADR 0009 R90; AN-066…AN-069): vlastník modelu v detailu modelu zapne „Zobrazit
# výběry studentů“ a vidí mapu 32 × 32 nad obrázkem textury oblastí a tabulku buněk; buňka jen při ≥ 5 různých
# studentech, počty jen v pásmech (5–9, 10–19, 20–49, 50+) a jen výběry před dnešní půlnocí (Europe/Prague), pod 5 jen
# „Zatím málo dat“ bez počtu; kontext kvízu je plánovaný (API 400). Každý scénář si přes API založí vlastní publikovaný model
# alice (nikdo na něj ještě neklikal) a na konci ho smaže.
#
# Testovací realm má jen dva studenty, takže buňku s ≥ 5 studenty dá jen seed se syntetickými studenty
# (perf/k6/create-users.sh, `seedAreaSelections` v e2e/lib/seed-analytics.ts, jako seed:analytics) a „zítřek“ jen posun
# času uložení těch výběrů v databázi stacku (`backdateAreaPicks`, e2e/lib/stack-db.ts): ten scénář běží jako exit
# (`--project=exit --grep @heatmapa`), běžná sada a CI ověří práh, oprávnění a odmítnutý kontext kvízu bez seedu.
@analytics @models @stack @heatmapa
Požadavek: Heatmapa výběrů oblastí v detailu modelu

  Scénář: Pod 5 studenty vlastník vidí jen „Zatím málo dat“; jiná učitelka sekci nemá a API odmítá
    Pokud učitelka "alice" má nový publikovaný model s texturou oblastí
    Když uživatel "alice" otevře detail nového modelu
    A zapne „Zobrazit výběry studentů“
    Pak heatmapa hlásí, že je zatím málo dat, bez počtu a bez tabulky
    A sekce heatmapy nemá vážné nálezy axe ve světlém ani tmavém režimu
    A heatmapu nového modelu přes API vidí "alice" a "carol", ale "dana" a student "bart" dostanou 403
    A kontext kvízu API odmítne jako plánovaný
    Když uživatel "dana" otevře detail nového modelu
    Pak detail modelu nemá sekci heatmapy

  @exit
  Scénář: Dnešní výběry až zítra; pak buňka s 5 studenty v pásmu 5–9 v mapě i v tabulce, buňka se 4 ne
    Pokud učitelka "alice" má nový publikovaný model s texturou oblastí
    A na texturu oblastí dnes kliklo 5 syntetických studentů v bodě 0,3 × 0,7 a 4 jiní v bodě 0,5 × 0,5
    Když uživatel "alice" otevře detail nového modelu
    A zapne „Zobrazit výběry studentů“
    Pak heatmapa hlásí, že je zatím málo dat, bez počtu a bez tabulky
    Když ty výběry přejdou denní uzávěrkou
    A uživatel "alice" otevře detail nového modelu
    A zapne „Zobrazit výběry studentů“
    Pak heatmapa ukazuje "5–9" studentů a jedinou buňku "sloupec 10, řádek 10" s oblastí "Severní pól" a "5–9" studenty
    A mapa má nad obrázkem textury stejnou buňku jako tabulka
    A sekce heatmapy nemá vážné nálezy axe ve světlém ani tmavém režimu
